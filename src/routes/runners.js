// TekitUp: CI runners, a service beside the servers.
//
// A runner is a VM that provision-fr-mlh1 makes for one person and one project. Nobody signs in to it,
// and nothing of it is shared: a job runs any code, with Docker, which is root on its machine.
// The panel never makes this VM. It writes the request down, provision-fr-mlh1 reads it (provisioning.py),
// and the VM itself asks here what to run. It is known by its IPv6 address, which the firewall of
// Proxmox does not let another VM take, and which reaches us without any translation.
import { db, audit } from '../db.js';

/** What the person chooses, and what `url` is for it: the forge decides in web/customer/runner-setup.sh. */
export const FORGES = {
  github: { label: 'GitHub', url: 'repository' },
  gitlab: { label: 'GitLab', url: 'instance' },
  forgejo: { label: 'Forgejo or Codeberg', url: 'instance' },
  gitea: { label: 'Gitea', url: 'instance' },
};
// These two go into a shell script as they are: only what a shell reads as plain text.
const URL = /^https:\/\/[A-Za-z0-9.-]{1,100}(:[0-9]{1,5})?(\/[A-Za-z0-9._~/-]{0,200})?$/;
const TOKEN = /^[A-Za-z0-9_.:-]{8,300}$/;
const SLOW = 20; // minutes: a runner that says nothing for so long did not manage

/** One way to write an IPv6 address: nginx and Python do not have to agree on it. */
function plain(address) {
  try {
    return new globalThis.URL(`http://[${address}]`).hostname.slice(1, -1);
  } catch {
    return String(address);
  }
}

const mine = db.prepare(`
  SELECT id, forge, url, state, error, vmid, created_at AS createdAt,
         state = 'starting' AND created_at < datetime('now', '-${SLOW} minutes') AS slow
  FROM runners WHERE user_id = ? ORDER BY id`);
const isMember = db.prepare('SELECT 1 FROM students WHERE email = lower(?)');
const byAddress = db.prepare("SELECT * FROM runners WHERE address = ? AND state IN ('starting', 'online')");

export default async function runnerRoutes(app) {
  const signedIn = { preHandler: app.authenticate };

  app.get('/api/runners', signedIn, async (req) => ({
    max: db.prepare('SELECT max_runners FROM users WHERE id = ?').get(req.account.id).max_runners, // the session does not carry it
    member: !!isMember.get(req.account.email),
    runners: mine.all(req.account.id).map(({ slow, vmid, ...r }) => (slow
      ? { ...r, state: 'failed', error: `The runner did not answer in ${SLOW} minutes. Delete it and try again with a new token.` }
      : r)),
  }));

  app.post('/api/runners', {
    ...signedIn,
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object',
        required: ['forge', 'url', 'token'],
        additionalProperties: false,
        properties: {
          forge: { type: 'string', enum: Object.keys(FORGES) },
          url: { type: 'string', maxLength: 400 },
          token: { type: 'string', maxLength: 400 },
        },
      },
    },
  }, async (req, reply) => {
    const { forge, token } = req.body;
    const url = req.body.url.replace(/\/+$/, '');
    // Said in words: the person reads it under the form.
    if (!URL.test(url)) return reply.code(400).send({ error: 'The address must start with https:// and be the plain address of the project or of the forge, without ? or spaces.' });
    if (!TOKEN.test(token)) return reply.code(400).send({ error: 'This does not look like a registration token: copy only the token, without spaces or quotes.' });
    if (!isMember.get(req.account.email)) {
      return reply.code(403).send({ error: 'Your account is not on our list of members. Ask us on Discord to be added.' });
    }
    // One statement: two requests at once cannot both pass the count.
    const made = db.prepare(`
      INSERT INTO runners (user_id, forge, url, token)
      SELECT :user, :forge, :url, :token
      WHERE (SELECT COUNT(*) FROM runners WHERE user_id = :user) < (SELECT max_runners FROM users WHERE id = :user)`)
      .run({ user: req.account.id, forge, url, token });
    if (!made.changes) return reply.code(409).send({ error: 'You have all the runners of your quota. Delete one to start another.' });
    audit(req, null, 'runner_asked', { forge, url });
    return reply.code(201).send({ id: Number(made.lastInsertRowid) });
  });

  app.delete('/api/runners/:id', signedIn, async (req, reply) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM runners WHERE id = ? AND user_id = ?').get(id, req.account.id);
    if (!row) return reply.code(404).send({ error: 'Runner not found' });
    // Always through provision-fr-mlh1, even before it answered: it may be making the VM right now. It deletes this line.
    db.prepare("UPDATE runners SET state = 'deleting', token = NULL, error = NULL WHERE id = ?").run(id);
    audit(req, row.vmid, 'runner_delete_asked', { forge: row.forge, url: row.url });
    return reply.code(202).send({ deleting: true });
  });

  // ---- what the VM of a runner asks, without a session ----
  const fromVm = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };

  // Plain lines, for a shell without a JSON reader. The token is given until the runner says how it went.
  app.get('/api/runner/config', fromVm, async (req, reply) => {
    const row = byAddress.get(plain(req.ip));
    if (!row?.token) return reply.code(404).type('text/plain').send('no runner is waiting at this address\n');
    return reply.type('text/plain').send(`FORGE=${row.forge}\nURL=${row.url}\nTOKEN=${row.token}\nNAME=tekitup-${row.id}\n`);
  });

  app.post('/api/runner/state', {
    ...fromVm,
    schema: {
      body: {
        type: 'object',
        required: ['state'],
        additionalProperties: false,
        properties: { state: { type: 'string', enum: ['online', 'failed'] }, error: { type: 'string', maxLength: 300 } },
      },
    },
  }, async (req, reply) => {
    const row = byAddress.get(plain(req.ip));
    if (!row) return reply.code(404).send({ error: 'No runner at this address' });
    const error = req.body.state === 'failed' ? (req.body.error || 'The runner could not be set up.').replace(/[^\x20-\x7e]/g, ' ') : null;
    // The token of the forge has done its work, or will not: it is not kept.
    db.prepare('UPDATE runners SET state = ?, error = ?, token = NULL WHERE id = ?').run(req.body.state, error, row.id);
    return reply.code(204).send();
  });
}
