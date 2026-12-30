// The console of a server: a WebSocket between the browser and Proxmox.
//
// These two routes stay plain Fastify routes, registered in main.ts, and are not a NestJS gateway: a gateway would
// need a second WebSocket server beside this one, and it cannot take the number of the session from the address.
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import WebSocket, { type Data } from 'ws';
import { audit } from '../db.js';
import { config } from '../config.js';
import { pve, guestPath, authHeader, tlsOptions, PveError } from '../pve.js';
import type { SignedIn } from '../common/types.js';
import { usableGuest, isCustom, fixedIps, type Config, type ListedGuest } from '../vms/guests.js';

/** What Proxmox answers when it opens a console: where to connect, and with which ticket. `user`: for a terminal. */
interface Proxy { port: number; ticket: string; user?: string }
/** The same for one person and one server, until their browser connects. */
interface Session { userId: number; guest: ListedGuest; port: number; ticket: string; login: string | null; expires: number }

// One-time console sessions. A session is created by the POST route and
// consumed by the first websocket connection that presents its id.
const sessions = new Map<string, Session>();
const SESSION_TTL_MS = 30_000;
// An open console is asked again this often whether its person may still use the server: unshared, suspended, given to
// somebody else, deleted, signed out. Not at each of these places: one that is forgotten would leave the console open.
const CHECK_MS = Math.max(200, Number(process.env.CONSOLE_CHECK_MS) || 5_000);

// TekitUp: a serial port has room for one terminal, a second one waits without a word.
// So the last window opened takes it from the one before. VMID: who has it, and how to end it.
const terminals = new Map<number, { end: () => void; email: string }>();

/** For someone who may not use the server any more. */
export function closeConsole(vmid: number, email: string) {
  const terminal = terminals.get(vmid);
  if (terminal?.email.toLowerCase() === email.toLowerCase()) terminal.end();
}

setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) if (s.expires < now) sessions.delete(id);
}, 10_000).unref();

export default async function consoleRoutes(app: FastifyInstance) {
  // Step 1: ask Proxmox for a VNC ticket
  app.post<{ Params: { vmid: string } }>('/api/vms/:vmid/console', {
    preHandler: app.authenticate,
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const { account } = req as SignedIn;
    const { guest } = await usableGuest(account, req.params.vmid);
    const { vmid } = guest;
    if (guest.status !== 'running') {
      return reply.code(409).send({ error: 'Start the server to open its console' });
    }

    // A VM whose screen is a serial port sends text: a real terminal instead of a picture.
    const cfg = await pve.get<Config>(`${guestPath(guest)}/config`);
    const terminal = /(^|,)(type=)?serial\d/.test(cfg.vga ?? '');
    const vnc = terminal
      ? await pve.post<Proxy>(`${guestPath(guest)}/termproxy`)
      : await pve.post<Proxy>(`${guestPath(guest)}/vncproxy`, { websocket: 1 });
    const id = crypto.randomBytes(24).toString('base64url');
    sessions.set(id, {
      userId: account.id,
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
  app.get<{ Params: { session: string } }>('/api/console/:session', {
    websocket: true,
    preHandler: app.authenticate,
  }, (client, req) => {
    const { account } = req as SignedIn;
    const s = sessions.get(req.params.session);
    sessions.delete(req.params.session);

    if (!s || s.userId !== account.id || s.expires < Date.now()) {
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
    const queue: [Data, boolean][] = [];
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

    // At once too: the session may be 30 seconds old.
    const check = () => (async () => {
      const now = await app.accountOf(req);
      // A refusal of the panel has a status under 500. Proxmox that does not answer, or refuses us, is not one: the console stays.
      const refused = !now || await usableGuest(now, s.guest.vmid).then(() => false, (err) => !(err instanceof PveError) && (err?.statusCode ?? 500) < 500);
      if (refused && client.readyState === WebSocket.OPEN) { client.close(4003, 'No access to this server any more'); closeBoth(); }
    })().catch((err) => req.log.warn({ err, vmid: s.guest.vmid }, 'console access check failed'));
    void check();
    const checks = setInterval(check, CHECK_MS);
    client.on('close', () => clearInterval(checks));

    if (s.login) {
      const { vmid } = s.guest;
      const end = () => { client.close(4002, 'Opened in another window'); closeBoth(); };
      terminals.get(vmid)?.end();
      terminals.set(vmid, { end, email: account.email });
      client.on('close', () => { if (terminals.get(vmid)?.end === end) terminals.delete(vmid); });
    }
  });
}
