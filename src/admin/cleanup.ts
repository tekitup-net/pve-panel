// Deleting customers completely (admin action).
import { setTimeout as sleep } from 'node:timers/promises';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { db, audit, all, one, type User, type Vm } from '../db.js';
import { clusterGuests, type Guest } from '../pve.js';
import { isCustom, isSuspended } from '../vms/guests.js';
import type { SignedIn } from '../common/types.js';
import type { DeletionPlan } from './admin.types.js';

// TekitUp: how long the deletion of an account waits for provision-fr-mlh1, which answers in seconds.
const PROVISION_WAIT_MS = Number(process.env.PROVISION_WAIT_MS) || 10 * 60_000;

/** What deleting this customer would remove (for the confirmation dialog). */
export function deletionPlan(userId: number): DeletionPlan {
  return {
    servers: all<Pick<Vm, 'vmid' | 'label'>>('SELECT vmid, label FROM vms WHERE user_id = ? ORDER BY vmid', userId),
    runners: one<{ n: number }>('SELECT COUNT(*) AS n FROM runners WHERE user_id = ?', userId)!.n, // TekitUp
  };
}

/**
 * Deletes a customer completely, in the background:
 *   1. their servers and their CI runners (provision-fr-mlh1 deletes them in Proxmox; with keepAssigned,
 *      the servers are only unassigned)
 *   2. the account itself
 * On failure the account stays, marked with the reason, and can be retried;
 * every step is safe to run again.
 */
export function startCustomerDeletion(req: SignedIn, userId: number, { keepAssigned = false } = {}) {
  const user = one<Pick<User, 'id' | 'email' | 'deleting'> & { deletion_error: string | null }>(
    'SELECT id, email, deleting, deletion_error FROM users WHERE id = ?', userId);
  if (!user) throw new NotFoundException('User not found');
  if (user.deleting && !user.deletion_error) throw new ConflictException('This customer is already being deleted');

  db.prepare('UPDATE users SET deleting = 1, deletion_error = NULL WHERE id = ?').run(userId);
  audit(req, null, 'admin_user_delete_started', { email: user.email, keepAssigned });
  const actor = { account: { id: req.account.id }, ip: req.ip };

  (async () => {
    try {
      const servers = all<Pick<Vm, 'vmid' | 'suspended'> & { reinstall: string | null }>('SELECT vmid, suspended, reinstall FROM vms WHERE user_id = ?', userId);
      // TekitUp: the panel may not delete a VM in Proxmox. As when its owner asks, provision-fr-mlh1 does it, with
      // its own checks and its lines in the audit log. Nothing starts if it would refuse one server: an account
      // must not stay half deleted.
      const asked = keepAssigned ? [] : servers;
      const guests = asked.length ? await clusterGuests(true) : new Map<number, Guest>();
      for (const s of asked) {
        const guest = guests.get(s.vmid);
        if (isSuspended(guest, s)) throw new Error(`Server ${s.vmid} is suspended: lift the suspension first`);
        if (guest && isCustom({ tags: guest.tags })) throw new Error(`Server ${s.vmid} was made by hand: delete it in Proxmox first`);
        if (s.reinstall !== null) throw new Error(`Server ${s.vmid} is being reinstalled: wait until it is done`);
      }
      for (const s of servers) {
        if (keepAssigned) {
          db.prepare('DELETE FROM vms WHERE vmid = ?').run(s.vmid);
          audit(actor, s.vmid, 'admin_vm_unassign');
        } else {
          const ask = db.prepare("UPDATE vms SET remove = 1, resize = NULL, state = 'ready', error = NULL WHERE vmid = ? AND NOT remove");
          if (ask.run(s.vmid).changes) audit(actor, s.vmid, 'delete_asked');
        }
      }
      // Its CI runners too: without the account nobody could delete them, and their VMs would run for nobody.
      for (const r of all<{ id: number; vmid: number | null; forge: string; url: string }>("SELECT id, vmid, forge, url FROM runners WHERE user_id = ? AND state != 'deleting'", userId)) {
        db.prepare("UPDATE runners SET state = 'deleting', token = NULL, error = NULL WHERE id = ?").run(r.id);
        audit(actor, r.vmid, 'runner_delete_asked', { forge: r.forge, url: r.url });
      }
      const left = db.prepare('SELECT (SELECT COUNT(*) FROM vms WHERE user_id = :id) + (SELECT COUNT(*) FROM runners WHERE user_id = :id) AS n');
      const until = Date.now() + PROVISION_WAIT_MS;
      while ((left.get({ id: userId }) as { n: number }).n) {
        if (Date.now() > until) throw new Error('provision-fr-mlh1 has not deleted the servers and the runners yet. Retry to go on.');
        await sleep(1000);
      }

      // TekitUp: the number of a deleted account goes to the next new one. Its lines of the audit log keep its
      // address in place of the number: they still say whose a server, a name or a port was, months later, and
      // they are never shown as the lines of the next person.
      db.prepare("UPDATE audit_log SET user_id = NULL, detail = json_set(COALESCE(detail, '{}'), '$.account', ?) WHERE user_id = ?").run(user.email, userId);
      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
      audit(actor, null, 'admin_user_delete', { email: user.email });
    } catch (err) {
      const { message } = err as Error;
      db.prepare('UPDATE users SET deletion_error = ? WHERE id = ?').run(String(message).slice(0, 500), userId);
      audit(actor, null, 'admin_user_delete_failed', { email: user.email, error: message });
    }
  })();
}
