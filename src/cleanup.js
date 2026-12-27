// Destroying servers and deleting customers completely (admin actions).

import { db, audit } from './db.js';
import { config } from './config.js';
import { pve, clusterGuests, guestPath, waitTask, invalidateGuestCache } from './pve.js';
import { removeNetwork, guestsUsingVnet } from './network.js';
import { syncGateway } from './vpn.js';
import { forgetServerBackups } from './backups.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { isCustom, isSuspended } from './routes/vms.js';

// TekitUp: how long the deletion of an account waits for provision-fr-mlh1, which answers in seconds.
const PROVISION_WAIT_MS = Number(process.env.PROVISION_WAIT_MS) || 10 * 60_000;

export class CleanupError extends Error {
  constructor(status, message) {
    super(message);
    this.statusCode = status;
    this.expose = true;
  }
}

/** Servers the panel must never destroy, whoever asks. */
export function isProtected(vmid, guest) {
  return vmid === config.vpn.gatewayVmid || !!guest?.template;
}

/**
 * Stops a server if needed, destroys it with its disks and snapshots, and
 * removes it from the panel. Resolves when Proxmox has finished.
 */
export async function destroyServer(actor, vmid) {
  const guest = (await clusterGuests(true)).get(vmid);
  if (isProtected(vmid, guest)) throw new CleanupError(403, `Server ${vmid} is protected and can't be deleted here`);

  if (guest) {
    const path = guestPath(guest);
    db.prepare("UPDATE vms SET state = 'deleting' WHERE vmid = ?").run(vmid);
    if (guest.status !== 'stopped') {
      await waitTask(guest.node, await pve.post(`${path}/status/stop`));
    }
    await waitTask(guest.node, await pve.del(path, { purge: 1, 'destroy-unreferenced-disks': 1 }));
  }
  db.prepare('DELETE FROM vms WHERE vmid = ?').run(vmid);
  db.prepare('DELETE FROM tasks WHERE vmid = ?').run(vmid);
  invalidateGuestCache();
  await forgetServerBackups(vmid, guest?.node);
  audit(actor, vmid, 'admin_server_deleted', { name: guest?.name ?? null });
}

/** What deleting this customer would remove (for the confirmation dialog). */
export async function deletionPlan(userId) {
  const servers = db.prepare('SELECT vmid, label, created_by_customer FROM vms WHERE user_id = ? ORDER BY vmid').all(userId);
  const network = db.prepare('SELECT vnet, idx FROM networks WHERE user_id = ?').get(userId);
  const devices = db.prepare('SELECT COUNT(*) AS n FROM vpn_devices WHERE user_id = ?').get(userId).n;
  // Servers in the customer's network that aren't theirs any more (e.g. reassigned
  // to an admin). They survive the deletion and keep the network in use.
  let othersInNetwork = [];
  if (network && config.network.enabled) {
    const own = new Set(servers.map((x) => x.vmid));
    const owners = new Map(db.prepare(`
      SELECT v.vmid, u.email FROM vms v JOIN users u ON u.id = v.user_id`).all().map((r) => [r.vmid, r.email]));
    othersInNetwork = (await guestsUsingVnet(network.vnet).catch(() => []))
      .filter((g) => !own.has(g.vmid))
      .map((g) => ({ ...g, owner: owners.get(g.vmid) ?? null }));
  }
  return {
    servers: servers.map((s) => ({ vmid: s.vmid, label: s.label, createdByCustomer: !!s.created_by_customer })),
    network: network ? { vnet: network.vnet, subnet: `${config.network.prefix}.${network.idx}.0/24` } : null,
    othersInNetwork,
    vpnDevices: devices,
    runners: db.prepare('SELECT COUNT(*) AS n FROM runners WHERE user_id = ?').get(userId).n, // TekitUp
  };
}

/**
 * Deletes a customer completely, in the background:
 *   1. their servers (stopped and destroyed in Proxmox; with keepAssigned,
 *      servers an admin assigned are only unassigned)
 *   2. their VPN devices (gateway re-synced)
 *   3. their VNet + subnet (SDN applied)
 *   4. the account itself
 * On failure the account stays, marked with the reason, and can be retried;
 * every step is safe to run again.
 */
export function startCustomerDeletion(req, userId, { keepAssigned = false, keepNetwork = false } = {}) {
  const user = db.prepare('SELECT id, email, deleting, deletion_error FROM users WHERE id = ?').get(userId);
  if (!user) throw new CleanupError(404, 'User not found');
  if (user.deleting && !user.deletion_error) throw new CleanupError(409, 'This customer is already being deleted');

  db.prepare('UPDATE users SET deleting = 1, deletion_error = NULL WHERE id = ?').run(userId);
  audit(req, null, 'admin_user_delete_started', { email: user.email, keepAssigned, keepNetwork });
  const actor = { account: { id: req.account.id }, ip: req.ip };

  (async () => {
    try {
      const servers = db.prepare('SELECT vmid, created_by_customer, suspended, reinstall FROM vms WHERE user_id = ?').all(userId);
      // TekitUp: the panel may not delete a VM in Proxmox. As when its owner asks, provision-fr-mlh1 does it, with
      // its own checks and its lines in the audit log. Nothing starts if it would refuse one server: an account
      // must not stay half deleted.
      const asked = servers.filter((s) => !s.created_by_customer && !keepAssigned);
      const guests = asked.length ? await clusterGuests(true) : new Map();
      for (const s of asked) {
        const guest = guests.get(s.vmid);
        if (isSuspended(guest, s)) throw new Error(`Server ${s.vmid} is suspended: lift the suspension first`);
        if (guest && isCustom(guest)) throw new Error(`Server ${s.vmid} was made by hand: delete it in Proxmox first`);
        if (s.reinstall !== null) throw new Error(`Server ${s.vmid} is being reinstalled: wait until it is done`);
      }
      for (const s of servers) {
        if (keepAssigned && !s.created_by_customer) {
          db.prepare('DELETE FROM vms WHERE vmid = ?').run(s.vmid);
          audit(actor, s.vmid, 'admin_vm_unassign');
        } else if (!s.created_by_customer) {
          const ask = db.prepare("UPDATE vms SET remove = 1, resize = NULL, state = 'ready', error = NULL WHERE vmid = ? AND NOT remove");
          if (ask.run(s.vmid).changes) audit(actor, s.vmid, 'delete_asked');
        } else {
          await destroyServer(actor, s.vmid);
        }
      }
      // Its CI runners too: without the account nobody could delete them, and their VMs would run for nobody.
      for (const r of db.prepare("SELECT id, vmid, forge, url FROM runners WHERE user_id = ? AND state != 'deleting'").all(userId)) {
        db.prepare("UPDATE runners SET state = 'deleting', token = NULL, error = NULL WHERE id = ?").run(r.id);
        audit(actor, r.vmid, 'runner_delete_asked', { forge: r.forge, url: r.url });
      }
      const left = db.prepare('SELECT (SELECT COUNT(*) FROM vms WHERE user_id = :id) + (SELECT COUNT(*) FROM runners WHERE user_id = :id) AS n');
      const until = Date.now() + PROVISION_WAIT_MS;
      while (left.get({ id: userId }).n) {
        if (Date.now() > until) throw new Error('provision-fr-mlh1 has not deleted the servers and the runners yet. Retry to go on.');
        await sleep(1000);
      }

      const hadDevices = db.prepare('DELETE FROM vpn_devices WHERE user_id = ?').run(userId).changes > 0;
      if (hadDevices && config.vpn.enabled) await syncGateway();

      if (config.network.enabled && !keepNetwork) await removeNetwork(userId);
      // With keepNetwork the VNet stays in Proxmox; its row stays too (without an
      // owner) so its address range isn't handed to another customer.

      // TekitUp: the number of a deleted account goes to the next new one. Its lines of the audit log keep its
      // address in place of the number: they still say whose a server, a name or a port was, months later, and
      // they are never shown as the lines of the next person.
      db.prepare("UPDATE audit_log SET user_id = NULL, detail = json_set(COALESCE(detail, '{}'), '$.account', ?) WHERE user_id = ?").run(user.email, userId);
      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
      audit(actor, null, 'admin_user_delete', { email: user.email });
    } catch (err) {
      db.prepare('UPDATE users SET deletion_error = ? WHERE id = ?').run(String(err.message).slice(0, 500), userId);
      audit(actor, null, 'admin_user_delete_failed', { email: user.email, error: err.message });
    }
  })();
}
