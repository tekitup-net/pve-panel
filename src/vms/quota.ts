// TekitUp: the quota of a person, over all their servers: what counts, and what is more than it.
import { ConflictException } from '@nestjs/common';
import { all } from '../db.js';
import { pve, guestPath, bootDiskKey, diskSizeGb } from '../pve.js';
import type { Account } from '../common/types.js';
import { guests, type Config, type ListedGuest } from './guests.js';
import type { Limits, Size } from './vms.types.js';

const MB = 1024 ** 2;
const GB = 1024 ** 3;

export function limitsOf(account: Account): Limits {
  return {
    servers: account.max_servers,
    cores: account.max_cores,
    memoryMb: account.max_memory_mb,
    diskGb: account.max_disk_gb,
  };
}

/** Total size of a server's disks in GB (VM disks, or a container's rootfs and mount points; CD and cloud-init drives excluded). */
function diskTotalGb(cfg: Config) {
  let total = 0;
  for (const [k, v] of Object.entries(cfg)) {
    if (!/^((scsi|virtio|sata|ide)\d+|rootfs|mp\d+)$/.test(k)) continue;
    if (/media=cdrom|cloudinit/.test(String(v))) continue;
    total += diskSizeGb(String(v)) || 0;
  }
  return Math.round(total);
}

/**
 * TekitUp: what a server counts in the quota. A running server that was made smaller keeps its old size until it
 * restarts: the larger of the two counts, or nobody would restart.
 */
export function countedSize(cfg: Config, guest?: ListedGuest) {
  const runs = guest?.status === 'running';
  return {
    cores: Math.max((Number(cfg.cores) || 1) * (Number(cfg.sockets) || 1), runs ? guest?.maxcpu ?? 0 : 0),
    memoryMb: Math.max(Number(cfg.memory) || 512, runs ? Math.round((guest?.maxmem ?? 0) / MB) : 0),
  };
}

/**
 * Resources a customer uses, over ALL their servers. Read from each server's configuration, which includes PENDING
 * changes (e.g. more memory waiting for a restart), so resizing several running servers can't exceed the quota.
 */
export async function usageOf(userId: number): Promise<Limits> {
  const rows = all<{ vmid: number }>('SELECT vmid FROM vms WHERE user_id = ?', userId);
  const listed = await guests();
  const usage = { servers: 0, cores: 0, memoryMb: 0, diskGb: 0 };
  await Promise.all(rows.map(async (row) => {
    usage.servers += 1;
    const guest = listed.get(row.vmid);
    if (!guest) return;
    try {
      const cfg = await pve.get<Config>(`${guestPath(guest)}/config`); // pending values included
      const counted = countedSize(cfg, guest);
      usage.cores += counted.cores;
      usage.memoryMb += counted.memoryMb;
      usage.diskGb += diskTotalGb(cfg);
    } catch {
      usage.cores += guest.maxcpu ?? 0;
      usage.memoryMb += Math.round((guest.maxmem ?? 0) / MB);
      usage.diskGb += Math.round((guest.maxdisk ?? 0) / GB);
    }
  }));
  return usage;
}

/** TekitUp: refuse a new server, or a new size for one that has the size "now", when it is more than the quota. */
export async function checkQuota(account: Account, size: Size, now: Size = { cores: 0, memoryMb: 0, diskGb: 0 }) {
  const [limits, usage] = [limitsOf(account), await usageOf(account.id)];
  const names = { cores: 'CPU cores', memoryMb: 'memory', diskGb: 'disk' };
  // Someone who has more than their quota may still make a server smaller.
  const over = (Object.keys(names) as (keyof Size)[]).filter((k) => size[k] > now[k] && usage[k] - now[k] + size[k] > limits[k]);
  if (over.length) throw new ConflictException(`This is more than your quota: ${over.map((k) => names[k]).join(', ')}`);
}

export const sizeOf = (cfg: Config): Size => ({
  cores: (Number(cfg.cores) || 1) * (Number(cfg.sockets) || 1),
  memoryMb: Number(cfg.memory) || 512,
  diskGb: Math.ceil(diskSizeGb(cfg[bootDiskKey(cfg) ?? ''] as string | undefined) || 0),
});
