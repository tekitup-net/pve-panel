import crypto from 'node:crypto';
import WebSocket from 'ws';
import { audit } from '../db.js';
import { config } from '../config.js';
import { pve, guestPath, authHeader, tlsOptions } from '../pve.js';
import { usableGuest, isCustom, fixedIps } from './vms.js';

// One-time console sessions. A session is created by the POST route and
// consumed by the first websocket connection that presents its id.
const sessions = new Map();
const SESSION_TTL_MS = 30_000;

// TekitUp: a serial port has room for one terminal, a second one waits without a word.
// So the last window opened takes it from the one before. VMID: who has it, and how to end it.
const terminals = new Map();

/** For someone who may not use the server any more. */
export function closeConsole(vmid, email) {
  const terminal = terminals.get(vmid);
  if (terminal?.email.toLowerCase() === email.toLowerCase()) terminal.end();
}

setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) if (s.expires < now) sessions.delete(id);
}, 10_000).unref();

export default async function consoleRoutes(app) {
  // Step 1: ask Proxmox for a VNC ticket
  app.post('/api/vms/:vmid/console', {
    preHandler: app.authenticate,
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const { guest } = await usableGuest(req);
    const { vmid } = guest;
    if (guest.status !== 'running') {
      return reply.code(409).send({ error: 'Start the server to open its console' });
    }

    // A VM whose screen is a serial port sends text: a real terminal instead of a picture.
    const cfg = await pve.get(`${guestPath(guest)}/config`);
    const terminal = /(^|,)(type=)?serial\d/.test(cfg.vga ?? '');
    const vnc = terminal
      ? await pve.post(`${guestPath(guest)}/termproxy`)
      : await pve.post(`${guestPath(guest)}/vncproxy`, { websocket: 1 });
    const id = crypto.randomBytes(24).toString('base64url');
    sessions.set(id, {
      userId: req.account.id,
      guest,
      port: vnc.port,
      ticket: vnc.ticket,
      login: terminal ? `${vnc.user}:${vnc.ticket}\n` : null,
      expires: Date.now() + SESSION_TTL_MS,
    });
    audit(req, vmid, 'console_open');

    if (terminal) {
      // Where to connect with SSH, for the welcome message. A server made by hand has its own rules, and no message.
      const address = fixedIps(cfg)?.find((ip) => !ip.startsWith('10.')) ?? 'ADDRESS';
      return { session: id, terminal, name: guest.name, ssh: isCustom(cfg) ? null : `${cfg.ciuser ?? 'student'}@${address}`, nixos: /^System: nixos-/m.test(cfg.description ?? '') };
    }
    // noVNC uses the Proxmox ticket as the VNC password.
    return { session: id, password: vnc.ticket, name: guest.name };
  });

  // Step 2: browser websocket <-> Proxmox vncwebsocket
  app.get('/api/console/:session', {
    websocket: true,
    preHandler: app.authenticate,
  }, (client, req) => {
    const s = sessions.get(req.params.session);
    sessions.delete(req.params.session);

    if (!s || s.userId !== req.account.id || s.expires < Date.now()) {
      client.close(4001, 'Console session expired');
      return;
    }

    const upstreamUrl = new URL(`${config.pve.url}${'/api2/json'}${guestPath(s.guest)}/vncwebsocket`);
    upstreamUrl.protocol = upstreamUrl.protocol === 'http:' ? 'ws:' : 'wss:';
    upstreamUrl.searchParams.set('port', String(s.port));
    upstreamUrl.searchParams.set('vncticket', s.ticket);

    const upstream = new WebSocket(upstreamUrl, ['binary'], {
      headers: { Authorization: authHeader },
      ...tlsOptions,
    });

    // Anything the browser sends before Proxmox is ready is queued.
    const queue = [];
    client.on('message', (data, isBinary) => {
      if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
      else queue.push([data, isBinary]);
    });

    upstream.on('open', () => {
      if (s.login) upstream.send(s.login);
      for (const [data, isBinary] of queue) upstream.send(data, { binary: isBinary });
      queue.length = 0;
    });
    upstream.on('message', (data, isBinary) => {
      if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary });
    });

    const closeBoth = () => {
      if (client.readyState === WebSocket.OPEN) client.close();
      if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) {
        upstream.terminate();
      }
    };
    upstream.on('close', closeBoth);
    upstream.on('error', (err) => {
      req.log.warn({ err, vmid: s.guest.vmid }, 'console upstream error');
      closeBoth();
    });
    client.on('close', closeBoth);
    client.on('error', closeBoth);

    if (s.login) {
      const { vmid } = s.guest;
      const end = () => { client.close(4002, 'Opened in another window'); closeBoth(); };
      terminals.get(vmid)?.end();
      terminals.set(vmid, { end, email: req.account.email });
      client.on('close', () => { if (terminals.get(vmid)?.end === end) terminals.delete(vmid); });
    }
  });
}
