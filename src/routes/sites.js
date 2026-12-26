// TekitUp: websites, a service beside the servers and the CI runners.
//
// A server only has a public IPv6 address, which many visitors cannot reach. Here its owner gives it a name:
// NAME.<SITES_DOMAIN> leads to the gateway, a machine of ours with a public IPv4 address, and the gateway
// sends ports 80 and 443 to the IPv6 address of the server, as they come. HTTPS is not opened on the way:
// the certificate stays on the server. The gateway asks here which name goes where (gateway-fr-mlh1 in tiu-nix-config).
import { db, audit } from '../db.js';
import { config } from '../config.js';
import { pve, locateGuest, guestPath } from '../pve.js';
import { fixedIps } from './vms.js';

const NAME = /^[a-z0-9]([a-z0-9-]{1,28}[a-z0-9])$/; // 3 to 30, what a DNS label allows
// Names that would pass for ours, or for a sign-in page.
const KEPT = new Set(['www', 'mail', 'smtp', 'imap', 'pop', 'ftp', 'ns1', 'ns2', 'dns', 'api', 'admin', 'panel', 'noc', 'status', 'support',
  'abuse', 'security', 'postmaster', 'webmaster', 'login', 'signin', 'auth', 'sso', 'account', 'accounts', 'tekitup', 'epitech', 'microsoft', 'office']);

/** One way to write an IPv6 address: see routes/runners.js. */
const plain = (address) => { try { return new URL(`http://[${address}]`).hostname.slice(1, -1); } catch { return String(address); } };

const mine = db.prepare(`SELECT s.name, s.vmid, COALESCE(v.label, 'Server ' || s.vmid) AS server, s.created_at AS createdAt
  FROM sites s JOIN vms v ON v.vmid = s.vmid WHERE s.user_id = ? ORDER BY s.name`);

export default async function siteRoutes(app) {
  const { domain, gateway, max } = config.sites;
  if (!domain) return; // the service is off: no route, and the pages do not show it
  const signedIn = { preHandler: app.authenticate };

  app.get('/api/sites', signedIn, async (req) => ({ domain, max, sites: mine.all(req.account.id) }));

  app.post('/api/sites', {
    ...signedIn,
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } }, // enough to look for a free name
    schema: {
      body: {
        type: 'object',
        required: ['name', 'vmid'],
        additionalProperties: false,
        properties: { name: { type: 'string', maxLength: 64 }, vmid: { type: 'integer', minimum: 100 } },
      },
    },
  }, async (req, reply) => {
    const name = req.body.name.trim().toLowerCase();
    const refuse = (code, error) => reply.code(code).send({ error });
    if (!NAME.test(name)) return refuse(400, 'A name has 3 to 30 letters, digits or hyphens, and does not start or end with a hyphen.');
    if (KEPT.has(name)) return refuse(409, 'This name is kept. Choose another one.');
    const row = db.prepare('SELECT * FROM vms WHERE vmid = ? AND user_id = ?').get(req.body.vmid, req.account.id);
    if (!row) return refuse(404, 'Server not found');
    if (row.state !== 'ready' || row.remove) return refuse(409, 'This server is not ready');
    // Where the gateway sends: the address that Proxmox gave the server, which it keeps when it is reinstalled.
    const guest = await locateGuest(row.vmid);
    const address = (fixedIps(await pve.get(`${guestPath(guest)}/config`)) ?? []).find((ip) => ip.includes(':'));
    if (!address) return refuse(409, 'This server has no public IPv6 address');
    // One statement: two requests at once cannot both pass the count, and a name is one line.
    const made = db.prepare(`INSERT OR IGNORE INTO sites (name, user_id, vmid, address)
      SELECT :name, :user, :vmid, :address WHERE (SELECT COUNT(*) FROM sites WHERE user_id = :user) < :max`)
      .run({ name, user: req.account.id, vmid: row.vmid, address: plain(address), max });
    if (!made.changes) {
      return db.prepare('SELECT 1 FROM sites WHERE name = ?').get(name)
        ? refuse(409, 'This name is taken.')
        : refuse(409, `You have ${max} names. Remove one to add another.`);
    }
    audit(req, row.vmid, 'site_added', { name });
    return reply.code(201).send({ name, url: `https://${name}.${domain}` });
  });

  app.delete('/api/sites/:name', signedIn, async (req, reply) => {
    const gone = db.prepare('DELETE FROM sites WHERE name = ? AND user_id = ? RETURNING vmid').get(String(req.params.name).toLowerCase(), req.account.id);
    if (!gone) return reply.code(404).send({ error: 'Name not found' });
    audit(req, gone.vmid, 'site_removed', { name: req.params.name });
    return reply.code(204).send();
  });

  // What the gateway asks, without a session: "name address" lines. Only the gateway gets them: who has which name
  // is public, but not the list of all the servers.
  app.get('/api/gateway/sites', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!gateway || plain(req.ip) !== plain(gateway)) return reply.code(404).send({ error: 'Not found' });
    // Not the server that an admin suspended, nor one that is being deleted.
    const rows = db.prepare('SELECT s.name, s.address FROM sites s JOIN vms v ON v.vmid = s.vmid WHERE NOT v.suspended AND NOT v.remove ORDER BY s.name').all();
    return reply.type('text/plain').send(rows.map((r) => `${r.name}.${domain} ${r.address}\n`).join(''));
  });
}
