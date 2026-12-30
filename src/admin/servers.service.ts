// Every guest of the cluster, whose it is, and what the administration does with the servers of the persons.
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { db, audit, all, one, type Vm } from '../db.js';
import { pve, clusterGuests, locateGuest, invalidateGuestCache, guestPath } from '../pve.js';
import { isSuspended, isCustom } from '../vms/guests.js';
import type { SignedIn } from '../common/types.js';
import type { TaskStarted } from '../vms/detail.types.js';
import type { AdminServer, Assigned, TaskState } from './admin.types.js';

/** A server of a person, with who it is. */
type Owned = Vm & { email: string; error: string | null };
type Runner = { vmid: number; email: string; forge: string; url: string };

@Injectable()
export class ServersService {
  /** Every guest in the cluster, with its current owner (if any). */
  async list(): Promise<AdminServer[]> {
    const owners = new Map(all<Owned>('SELECT v.*, u.email FROM vms v JOIN users u ON u.id = v.user_id').map((r) => [r.vmid, r]));
    // TekitUp: the VM of a CI runner belongs to nobody here. The admin sees whose it is, and cannot give it as a server.
    const runners = new Map(all<Runner>(
      'SELECT r.vmid, u.email, r.forge, r.url FROM runners r JOIN users u ON u.id = r.user_id WHERE r.vmid IS NOT NULL',
    ).map((r) => [r.vmid, { ...r }]));
    const guests = await clusterGuests(true);
    const list: AdminServer[] = [...guests.values()]
      .filter((g) => !g.template)
      .map((g) => {
        const o = owners.get(Number(g.vmid));
        return {
          vmid: Number(g.vmid), name: g.name ?? '', node: g.node, type: g.type, status: g.status,
          userId: o?.user_id ?? null, owner: o?.email ?? null, label: o?.label ?? null,
          state: o?.state ?? null, error: o?.error ?? null,
          suspended: !!o?.suspended, seized: isSuspended(g), runner: runners.get(Number(g.vmid)) ?? null,
        };
      });
    // Assignments whose guest no longer exists in the cluster (deleted in PVE)
    for (const [vmid, o] of owners) {
      if (!guests.has(vmid)) {
        list.push({ vmid, name: '', node: null, type: null, status: 'missing',
          userId: o.user_id, owner: o.email, label: o.label,
          state: o.state, error: o.error ?? null, suspended: !!o.suspended, seized: false });
      }
    }
    return list.sort((a, b) => a.vmid - b.vmid);
  }

  async assign(req: SignedIn, vmid: number, sent: { userId: number; label?: string }): Promise<Assigned> {
    const user = one<{ id: number; email: string }>('SELECT id, email FROM users WHERE id = ?', sent.userId);
    if (!user) throw new BadRequestException('That customer no longer exists');
    // TekitUp: it holds what lets it run the jobs of its owner.
    if (one('SELECT 1 FROM runners WHERE vmid = ?', vmid)) throw new BadRequestException('This VM is a CI runner: it cannot be the server of somebody');
    const guest = await locateGuest(vmid);
    const label = sent.label?.trim() || null;
    const previous = one<{ user_id: number }>('SELECT user_id FROM vms WHERE vmid = ?', vmid);
    db.prepare(`
      INSERT INTO vms (vmid, user_id, type, label) VALUES (?, ?, ?, ?)
      ON CONFLICT(vmid) DO UPDATE SET user_id = excluded.user_id, type = excluded.type, label = excluded.label
    `).run(vmid, user.id, guest.type, label);
    invalidateGuestCache();
    const renamedOnly = previous?.user_id === user.id;
    audit(req, vmid, renamedOnly ? 'admin_vm_rename' : 'admin_vm_assign', { email: user.email, label });
    return { vmid, userId: user.id, owner: user.email, label, type: guest.type };
  }

  unassign(req: SignedIn, vmid: number) {
    db.prepare('DELETE FROM vms WHERE vmid = ?').run(vmid);
    audit(req, vmid, 'admin_vm_unassign');
  }

  // TekitUp: for an abuse report. The owner is blocked at once; provision-fr-mlh1 stops the server and gives it the
  // tag "seizure", which only an admin removes, in Proxmox.
  suspend(req: SignedIn, vmid: number, suspended: boolean) {
    // What its owner asked before is not done later, when the server is given back.
    const forget = suspended ? ', reinstall = NULL, resize = NULL, remove = 0' : '';
    if (!db.prepare(`UPDATE vms SET suspended = ?${forget} WHERE vmid = ?`).run(suspended ? 1 : 0, vmid).changes) {
      throw new NotFoundException('This server is not assigned to a customer');
    }
    audit(req, vmid, suspended ? 'admin_vm_suspend' : 'admin_vm_unsuspend');
    return { suspended };
  }

  /** Only servers assigned to a customer. */
  private async customerServer(vmid: number) {
    const row = one<Vm & { reinstall: string | null }>('SELECT * FROM vms WHERE vmid = ?', vmid);
    if (!row) throw new NotFoundException('Only servers assigned to a customer can be managed here');
    return { row, guest: await locateGuest(vmid) };
  }

  async power(req: SignedIn, vmid: number, action: string): Promise<TaskStarted> {
    const { row, guest } = await this.customerServer(vmid);
    if (!['start', 'shutdown', 'reboot', 'stop'].includes(action)) throw new BadRequestException(`Unsupported action "${action}"`);
    if (row.state !== 'ready') throw new ConflictException('Wait until the current operation has finished');
    const upid = await pve.post(`${guestPath(guest)}/status/${action}`);
    invalidateGuestCache();
    audit(req, guest.vmid, `admin_power_${action}`);
    return { task: typeof upid === 'string' && upid.startsWith('UPID:') ? upid : null };
  }

  async remove(req: SignedIn, vmid: number) {
    const { row, guest } = await this.customerServer(vmid);
    if (row.state === 'creating' || row.state === 'deleting') throw new ConflictException('Wait until the current operation has finished');
    // TekitUp: the panel may not delete a VM in Proxmox. As for its owner, it asks provision-fr-mlh1.
    // The list of Proxmox is a few seconds late: ask the server itself.
    const [now, cfg] = await Promise.all([pve.get(`${guestPath(guest)}/status/current`), pve.get(`${guestPath(guest)}/config`)]);
    if (now.status !== 'stopped') throw new ConflictException('Shut down the server before deleting it');
    if (isCustom(cfg)) throw new ConflictException('This server was made by hand: delete it in Proxmox');
    const asked = db.prepare("UPDATE vms SET remove = 1, resize = NULL, state = 'ready', error = NULL WHERE vmid = ? AND reinstall IS NULL").run(row.vmid);
    if (!asked.changes) throw new ConflictException('Wait until the current operation has finished');
    audit(req, row.vmid, 'delete_asked');
    return { started: true };
  }

  /** Progress of any task (admins see all). */
  async task(upid: string): Promise<TaskState> {
    if (!/^UPID:[^:]+:/.test(upid)) throw new BadRequestException('Not a task id');
    const node = upid.split(':')[1];
    const s = await pve.get<{ status: string; exitstatus?: string }>(`/nodes/${encodeURIComponent(node)}/tasks/${encodeURIComponent(upid)}/status`);
    return { done: s.status === 'stopped', ok: s.status === 'stopped' ? s.exitstatus === 'OK' : null, message: s.exitstatus ?? null };
  }
}
