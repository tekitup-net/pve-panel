// TekitUp: ports, a service beside the servers, the CI runners and the websites.
//
// A server only has a public IPv6 address. Here its owner gets a port of the public IPv4 address of the gateway,
// which leads to a port of the server: for SSH from a network without IPv6, a game server, anything that is
// not a website. The gateway asks here which port goes where (gateway-fr-mlh1 in tiu-nix-config). TCP only.
import { randomInt } from 'node:crypto';
import { db, audit } from '../db.js';
import { config } from '../config.js';
import { pve, locateGuest, guestPath } from '../pve.js';
import { fixedIps } from './vms.js';
import { plain } from './sites.js';

const mine = db.prepare(`SELECT p.port, p.vmid, p.target, COALESCE(v.label, 'Server ' || p.vmid) AS server
  FROM ports p JOIN vms v ON v.vmid = p.vmid WHERE p.user_id = ? ORDER BY p.port`);

export default async function portRoutes(app) {
  const { host, first, last, max } = config.ports;
  if (!host) return; // the service is off: no route, and the pages do not show it
  const signedIn = { preHandler: app.authenticate };

  app.get('/api/ports', signedIn, async (req) => ({ host, max, ports: mine.all(req.account.id) }));

  app.post('/api/ports', {
    ...signedIn,
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object',
        required: ['vmid', 'target'],
        additionalProperties: false,
        properties: { vmid: { type: 'integer', minimum: 100 }, target: { type: 'integer' } },
      },
    },
  }, async (req, reply) => {
    const refuse = (code, error) => reply.code(code).send({ error });
    const { target } = req.body;
    if (target < 1 || target > 65535) return refuse(400, 'A port is a number from 1 to 65535.');
    const row = db.prepare('SELECT * FROM vms WHERE vmid = ? AND user_id = ?').get(req.body.vmid, req.account.id);
    if (!row) return refuse(404, 'Server not found');
    if (row.state !== 'ready' || row.remove) return refuse(409, 'This server is not ready');
    const guest = await locateGuest(row.vmid);
    const address = (fixedIps(await pve.get(`${guestPath(guest)}/config`)) ?? []).find((ip) => ip.includes(':'));
    if (!address) return refuse(409, 'This server has no public IPv6 address');
    // A port by chance, so that the one somebody just gave back does not go to the next person at once.
    // One statement: two requests at once cannot both pass the count, and a port is one line.
    const add = db.prepare(`INSERT OR IGNORE INTO ports (port, user_id, vmid, target, address)
      SELECT :port, :user, :vmid, :target, :address WHERE (SELECT COUNT(*) FROM ports WHERE user_id = :user) < :max`);
    for (let tries = 0; tries < 50; tries++) {
      const port = randomInt(first, last + 1);
      if (add.run({ port, user: req.account.id, vmid: row.vmid, target, address: plain(address), max }).changes) {
        audit(req, row.vmid, 'port_added', { port, target });
        return reply.code(201).send({ port, host });
      }
      if (db.prepare('SELECT COUNT(*) AS n FROM ports WHERE user_id = ?').get(req.account.id).n >= max) {
        return refuse(409, `You have ${max} ports. Remove one to add another.`);
      }
    }
    return refuse(503, 'All our ports are in use. Try again later.');
  });

  app.delete('/api/ports/:port', signedIn, async (req, reply) => {
    const gone = db.prepare('DELETE FROM ports WHERE port = ? AND user_id = ? RETURNING vmid, target').get(Number(req.params.port) || 0, req.account.id);
    if (!gone) return reply.code(404).send({ error: 'Port not found' });
    audit(req, gone.vmid, 'port_removed', { port: Number(req.params.port), target: gone.target });
    return reply.code(204).send();
  });

  // What the gateway asks, without a session: "port address target" lines. Only the gateway gets them.
  app.get('/api/gateway/ports', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { gateway } = config.sites;
    if (!gateway || plain(req.ip) !== plain(gateway)) return reply.code(404).send({ error: 'Not found' });
    const rows = db.prepare('SELECT p.port, p.address, p.target FROM ports p JOIN vms v ON v.vmid = p.vmid WHERE NOT v.suspended AND NOT v.remove ORDER BY p.port').all();
    return reply.type('text/plain').send(rows.map((r) => `${r.port} ${r.address} ${r.target}\n`).join(''));
  });
}
