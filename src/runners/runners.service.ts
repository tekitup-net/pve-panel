// TekitUp: CI runners, a service beside the servers.
//
// A runner is a VM that provision-fr-mlh1 makes for one person and one project. Nobody signs in to it,
// and nothing of it is shared: a job runs any code, with Docker, which is root on its machine.
// The panel never makes this VM. It writes the request down, provision-fr-mlh1 reads it (provisioning.py),
// and the VM itself asks here what to run. It is known by its IPv6 address, which the firewall of
// Proxmox does not let another VM take, and which reaches us without any translation.
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { db, audit, one } from '../db.js';
import { plain } from '../common/address.js';
import { Refusal } from '../common/errors.js';
import type { SignedIn } from '../common/types.js';
import type { Forge, NewRunner, Runner, RunnerList } from './runners.types.js';

/** What the person chooses, and what `url` is for it: the forge decides in web/customer/runner-setup.sh. */
export const FORGES = {
  github: { label: 'GitHub', url: 'repository' },
  gitlab: { label: 'GitLab', url: 'instance' },
  forgejo: { label: 'Forgejo or Codeberg', url: 'instance' },
  gitea: { label: 'Gitea', url: 'instance' },
} satisfies Record<Forge, { label: string; url: string }>;
// These two go into a shell script as they are: only what a shell reads as plain text.
const ADDRESS = /^https:\/\/[A-Za-z0-9.-]{1,100}(:[0-9]{1,5})?(\/[A-Za-z0-9._~/-]{0,200})?$/;
const TOKEN = /^[A-Za-z0-9_.:-]{8,300}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// At most ten of: a name, or name:type://image.
const LABEL = '[A-Za-z0-9_.-]{1,60}(:[A-Za-z0-9_.:/@-]{1,150})?';
const LABELS = new RegExp(`^${LABEL}(,${LABEL}){0,9}$`);
const SLOW = 20; // minutes: a runner that says nothing for so long did not manage

/** A row of the table runners. */
interface Row {
  id: number;
  user_id: number;
  forge: string;
  url: string;
  token: string | null;
  uuid: string | null;
  labels: string | null;
  vmid: number | null;
  address: string | null;
  state: string;
  error: string | null;
}
/** A runner in the list of its owner. slow: see SLOW. */
type Listed = Runner & { vmid: number | null; slow: number };

const mine = db.prepare(`
  SELECT id, forge, url, state, error, vmid, created_at AS createdAt,
         state = 'starting' AND created_at < datetime('now', '-${SLOW} minutes') AS slow
  FROM runners WHERE user_id = ? ORDER BY id`);
const isMember = db.prepare('SELECT 1 FROM students WHERE email = lower(?)');
const byAddress = db.prepare("SELECT * FROM runners WHERE address = ? AND state IN ('starting', 'online')");

@Injectable()
export class RunnersService {
  // ---- The person -----------------------------------------------------------

  list(account: SignedIn['account']): RunnerList {
    return {
      max: one<{ max_runners: number }>('SELECT max_runners FROM users WHERE id = ?', account.id)!.max_runners, // the session does not carry it
      member: !!isMember.get(account.email),
      runners: (mine.all(account.id) as unknown as Listed[]).map(({ slow, vmid, ...r }) => (slow
        ? { ...r, state: 'failed', error: `The runner did not answer in ${SLOW} minutes. Delete it and try again with a new token.` }
        : r)),
    };
  }

  ask(req: SignedIn, sent: NewRunner): { id: number } {
    const { forge, token } = sent;
    const url = sent.url.replace(/\/+$/, '');
    // Said in words, with the field that is wrong: the person reads it under this field.
    if (!ADDRESS.test(url)) throw new Refusal(400, 'The address must start with https:// and be the plain address of the project or of the forge, without ? or spaces.', { field: 'url' });
    if (!TOKEN.test(token)) throw new Refusal(400, 'This does not look like a registration token: copy only the token, without spaces or quotes.', { field: 'token' });
    // A forge that has no use for them never gets them: the form does not show the field.
    const uuid = (forge === 'forgejo' && sent.uuid?.trim()) || null;
    const labels = ((forge === 'forgejo' || forge === 'gitea') && sent.labels?.replace(/\s+/g, '')) || null;
    if (uuid && !UUID.test(uuid)) throw new Refusal(400, 'This does not look like a UUID: copy it as the forge shows it.', { field: 'uuid' });
    if (labels && !LABELS.test(labels)) throw new Refusal(400, 'Labels look like ubuntu-latest:docker://node:lts, with commas between them.', { field: 'labels' });
    if (!isMember.get(req.account.email)) {
      throw new ForbiddenException('Your account is not on our list of members. Ask us in Support to be added.');
    }
    // One statement: two requests at once cannot both pass the count.
    const made = db.prepare(`
      INSERT INTO runners (user_id, forge, url, token, uuid, labels)
      SELECT :user, :forge, :url, :token, :uuid, :labels
      WHERE (SELECT COUNT(*) FROM runners WHERE user_id = :user) < (SELECT max_runners FROM users WHERE id = :user)`)
      .run({ user: req.account.id, forge, url, token, uuid, labels });
    if (!made.changes) throw new ConflictException('You have all the runners of your quota. Delete one to start another.');
    audit(req, null, 'runner_asked', { forge, url });
    return { id: Number(made.lastInsertRowid) };
  }

  remove(req: SignedIn, id: number) {
    const row = one<Row>('SELECT * FROM runners WHERE id = ? AND user_id = ?', id, req.account.id);
    if (!row) throw new NotFoundException('Runner not found');
    // Always through provision-fr-mlh1, even before it answered: it may be making the VM right now. It deletes this line.
    db.prepare("UPDATE runners SET state = 'deleting', token = NULL, error = NULL WHERE id = ?").run(id);
    audit(req, row.vmid, 'runner_delete_asked', { forge: row.forge, url: row.url });
    return { deleting: true };
  }

  // ---- The VM of a runner, known by its address ------------------------------

  at(ip: string) {
    return byAddress.get(plain(ip)) as Row | undefined;
  }

  /** How it went, as the VM says it. */
  say(ip: string, sent: { state: 'online' | 'failed'; error?: string }) {
    const row = this.at(ip);
    if (!row) throw new NotFoundException('No runner at this address');
    const error = sent.state === 'failed' ? (sent.error || 'The runner could not be set up.').replace(/[^\x20-\x7e]/g, ' ') : null;
    // The token of the forge has done its work, or will not: it is not kept.
    db.prepare('UPDATE runners SET state = ?, error = ?, token = NULL WHERE id = ?').run(sent.state, error, row.id);
  }
}
