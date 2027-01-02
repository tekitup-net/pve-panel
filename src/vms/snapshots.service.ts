// The snapshots of a server: only its owner makes, restores and deletes them.
import { setTimeout as sleep } from 'node:timers/promises';
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { config } from '../config.js';
import { pve } from '../pve.js';
import type { Account, SignedIn } from '../common/types.js';
import type { Snapshot, TaskStarted } from './detail.types.js';
import { notInRescue, ownedGuest, type Config, type Status } from './guests.js';
import { checkQuota, countedSize, sizeOf } from './quota.js';
import { startRestoring } from './requests.service.js';
import { ServersService } from './servers.service.js';

const SNAPSHOT_NAME = /^[A-Za-z][A-Za-z0-9_-]{1,39}$/;

/** A snapshot as Proxmox lists it. "current" is the server as it is now, not a snapshot. */
interface Listed { name: string; description?: string; snaptime?: number; vmstate?: number }

@Injectable()
export class SnapshotsService {
  constructor(private readonly servers: ServersService) {}

  async list(account: Account, vmid: string): Promise<Snapshot[]> {
    const { path } = await ownedGuest(account, vmid);
    const list = await pve.get<Listed[]>(`${path}/snapshot`);
    return list
      .filter((s) => s.name !== 'current')
      .map((s) => ({
        name: s.name,
        description: s.description ?? '',
        time: s.snaptime ?? null,
        includesRam: !!s.vmstate,
      }))
      .sort((a, b) => (b.time ?? 0) - (a.time ?? 0));
  }

  async create(req: SignedIn, vmid: string, ask: { name: string; description?: string; includeRam?: boolean }): Promise<TaskStarted> {
    const { row, guest, path } = await ownedGuest(req.account, vmid);
    notInRescue(row);
    const { name, description = '', includeRam = false } = ask;
    if (!SNAPSHOT_NAME.test(name)) {
      throw new BadRequestException('Snapshot names start with a letter and use only letters, numbers, - and _ (2–40 characters)');
    }
    const existing = (await pve.get<Listed[]>(`${path}/snapshot`)).filter((s) => s.name !== 'current');
    if (existing.length >= config.limits.maxSnapshots) {
      throw new ConflictException(`Your plan allows ${config.limits.maxSnapshots} snapshots. Delete one to create another.`);
    }
    // Saving RAM (vmstate) only exists for VMs and needs a running VM. It also
    // skips the guest-agent filesystem freeze, which can hang on some guests
    // (e.g. Windows VSS). The state file uses disk space equal to the used RAM.
    const params: { snapname: string; description: string; vmstate?: number } = { snapname: name, description };
    if (includeRam) {
      // Live status, not the few-seconds cache: the server may have just been started.
      const live = guest.type === 'qemu' ? (await pve.get<Status>(`${path}/status/current`)).status : null;
      if (live !== 'running') throw new BadRequestException('RAM can only be included for a running VM');
      params.vmstate = 1;
    }
    const upid = await pve.post(`${path}/snapshot`, params);
    return this.servers.recordTask(req, guest, upid, 'snapshot_create');
  }

  async rollback(req: SignedIn, vmid: string, name: string): Promise<TaskStarted> {
    const { row, guest, path } = await ownedGuest(req.account, vmid);
    notInRescue(row);
    if (!SNAPSHOT_NAME.test(name)) throw new BadRequestException('Invalid snapshot name');
    if (guest.type !== 'qemu') return this.servers.recordTask(req, guest, await pve.post(`${path}/snapshot/${name}/rollback`), 'snapshot_rollback');
    const over = startRestoring(req.account);
    let upid: unknown;
    try {
      // TekitUp: a snapshot brings back the size that the server had then, which may be more than the quota leaves now.
      const [cfg, then] = await Promise.all([pve.get<Config>(`${path}/config`), pve.get<Config>(`${path}/snapshot/${name}/config`)]);
      await checkQuota(req.account, sizeOf(then), { ...sizeOf(cfg), ...countedSize(cfg, guest) });
      upid = await pve.post(`${path}/snapshot/${name}/rollback`);
    } catch (err) {
      over();
      throw err;
    }
    void this.finished(guest.node, upid).finally(over);
    return this.servers.recordTask(req, guest, upid, 'snapshot_rollback');
  }

  /** Waits until Proxmox has finished a task: asked every second, for ten minutes at most. */
  private async finished(node: string, upid: unknown) {
    for (let i = 0; i < 600 && typeof upid === 'string'; i++) {
      await sleep(1000);
      const task = await pve.get<{ status: string }>(`/nodes/${encodeURIComponent(node)}/tasks/${encodeURIComponent(upid)}/status`).catch(() => null);
      if (task?.status === 'stopped') return;
    }
  }

  async remove(req: SignedIn, vmid: string, name: string): Promise<TaskStarted> {
    const { guest, path } = await ownedGuest(req.account, vmid);
    if (!SNAPSHOT_NAME.test(name)) throw new BadRequestException('Invalid snapshot name');
    const upid = await pve.del(`${path}/snapshot/${name}`);
    return this.servers.recordTask(req, guest, upid, 'snapshot_delete');
  }
}
