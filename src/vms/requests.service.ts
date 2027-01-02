// TekitUp: what a person asks and provision-fr-mlh1 does: a new server, another system, another size, a deletion.
// The panel only writes the request in the database (see "how a request travels" in db.ts).
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { db, audit, one } from '../db.js';
import { pve } from '../pve.js';
import type { Account, SignedIn } from '../common/types.js';
import { hasSuspended, isCustom, ownedGuest, type Config, type Status } from './guests.js';
import { checkQuota, countedSize, sizeOf } from './quota.js';
import type { NewServer, Size } from './vms.types.js';

// TekitUp: the student chooses, provision-fr-mlh1 makes the server. The same names are in its provision.py.
export const SYSTEMS = { 'ubuntu-26.04': 'Ubuntu 26.04 LTS', 'debian-13': 'Debian 13', 'almalinux-10': 'AlmaLinux 10', 'nixos-26.11': 'NixOS 26.11' };
export type System = keyof typeof SYSTEMS;
/** The name of a system for a person, when `os` is one of them. */
export const systemName = (os: string | null): string | undefined => (SYSTEMS as Record<string, string>)[os ?? ''];

// The same maximum as provision-fr-mlh1. A new disk has at least 32 GB: a reinstall never makes a smaller one.
export const SIZE = {
  cores: { type: 'integer', minimum: 1, maximum: 16 },
  memoryMb: { type: 'integer', minimum: 2048, maximum: 65536 },
  diskGb: { type: 'integer', minimum: 32, maximum: 500 },
};

const saveKeys = db.prepare('UPDATE users SET ssh_keys = ? WHERE id = ?');
// One change of size at a time for each person, a new server or a new size: the quota does not see what is only asked.
const RESIZING = "(resize IS NOT NULL AND resize != 'full')";
const CREATING = `(os IS NOT NULL AND os NOT IN ('', 'full', 'refused') AND (SELECT COUNT(*) FROM vms WHERE user_id = users.id) < max_servers)`;
const chooseSystem = db.prepare(`UPDATE users SET os = ?, vm_size = ? WHERE id = ? AND os IN ('', 'full')
  AND (SELECT COUNT(*) FROM vms WHERE user_id = users.id) < max_servers
  AND NOT EXISTS (SELECT 1 FROM vms WHERE user_id = users.id AND (${RESIZING} OR reinstall IS NOT NULL))`);
const askResize = db.prepare(`UPDATE vms SET resize = ?1 WHERE vmid = ?2 AND reinstall IS NULL AND NOT remove
  AND NOT EXISTS (SELECT 1 FROM vms o WHERE o.user_id = vms.user_id AND (${RESIZING.replaceAll('resize', 'o.resize')} OR o.reinstall IS NOT NULL))
  AND NOT EXISTS (SELECT 1 FROM users WHERE id = vms.user_id AND ${CREATING})`);
const askRemove = db.prepare('UPDATE vms SET remove = 1, resize = NULL WHERE vmid = ? AND reinstall IS NULL');
// Not while the rescue system is coming or going: provision-fr-mlh1 would then start the new system on the rescue CD.
const askReinstall = db.prepare("UPDATE vms SET reinstall = ? WHERE vmid = ? AND reinstall IS NULL AND (rescue IS NULL OR rescue = 'on')");
const askRescue = db.prepare("UPDATE vms SET rescue = 'asked' WHERE vmid = ? AND rescue IS NULL");
const leaveRescue = db.prepare("UPDATE vms SET rescue = 'leaving' WHERE vmid = ? AND rescue IN ('asked', 'on')");

const changing = db.prepare(`SELECT 1 FROM users WHERE id = ?1 AND (${CREATING} OR EXISTS (SELECT 1 FROM vms WHERE user_id = ?1 AND ${RESIZING}))`);
// The people with a snapshot that is being restored: the quota sees its size only when Proxmox has finished.
const restoring = new Set<number>();
const restored = new Map<number, number>(); // how many each person started, since the panel started
const unfinished = () => new ConflictException('Another change is not finished yet. Try again in a few minutes.');

// Nor a server that is being reinstalled: it is not in Proxmox for a moment, then it has the small disk of its image.
function busy(account: Account) {
  if (one('SELECT 1 FROM vms WHERE user_id = ? AND reinstall IS NOT NULL', account.id)) {
    throw new ConflictException('One of your servers is being reinstalled. Try again in a few minutes.');
  }
  if (restoring.has(account.id)) throw unfinished();
}

/**
 * Around the quota of a new server or a new size: call it before, and what it returns after, with nothing awaited
 * before the request is written. A restoration that ran in between, even one that is over, changed what was read.
 */
function quiet(account: Account) {
  busy(account);
  const before = restored.get(account.id);
  return () => {
    busy(account);
    if (restored.get(account.id) !== before) throw unfinished();
  };
}

/**
 * A snapshot brings back the size that the server had: a change of size like the others, one at a time for each person,
 * or two of them at once each pass a quota that does not see the other. Returns what to call when it is over.
 */
export function startRestoring(account: Account) {
  busy(account);
  if (changing.get(account.id)) throw unfinished();
  restoring.add(account.id);
  restored.set(account.id, (restored.get(account.id) ?? 0) + 1);
  return () => void restoring.delete(account.id);
}

/**
 * TekitUp: the public keys of a student, one per line. A key cut short would only fail later, in Proxmox.
 * The comment is left out: Proxmox writes it as it is in the YAML of cloud-init, where "a: b" breaks everything.
 */
function publicKeys(text: string) {
  const refuse = (error: string): never => { throw new BadRequestException(error); };
  if (/PRIVATE KEY/.test(text)) refuse('This is a private key: keep it secret. Paste the public one, from the file that ends with .pub');
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const [, type, key] = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-(?:ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com)\s+([A-Za-z0-9+/]+={0,2})(?:\s|$)/.exec(line) ?? [];
    const blob = Buffer.from(key ?? '', 'base64');
    // Fields one after the other, each with its length, and the first one is the type.
    let end = 0;
    let fields = 0;
    while (end + 4 <= blob.length) { end += 4 + blob.readUInt32BE(end); fields++; }
    if (fields < 2 || end !== blob.length || blob.toString('latin1', 4, 4 + blob.readUInt32BE(0)) !== type) {
      refuse('An SSH key is not complete, or not in the OpenSSH format (ssh-ed25519 AAAA…). One key per line.');
    }
    return `${type} ${key}`;
  }).join('\n');
}

@Injectable()
export class RequestsService {
  async newServer(req: SignedIn, ask: NewServer) {
    const { system, cores, memoryMb, diskGb } = ask;
    const keys = publicKeys(ask.sshKeys ?? '');
    if (await hasSuspended(req.account.id)) throw new ConflictException('One of your servers is suspended: you cannot create another one');
    const still = quiet(req.account);
    await checkQuota(req.account, { cores, memoryMb, diskGb });
    still();
    if (!chooseSystem.run(system, `${cores} ${memoryMb} ${diskGb}`, req.account.id).changes) {
      throw new ConflictException('You have all the servers of your quota, or another change is not finished yet');
    }
    saveKeys.run(keys, req.account.id);
    audit(req, null, 'system_chosen', { system, cores, memoryMb, diskGb });
    return { system: SYSTEMS[system as System] }; // one of them: the route checked it
  }

  async reinstall(req: SignedIn, vmid: string, ask: { system: System; sshKeys?: string }) {
    const { row, path } = await ownedGuest(req.account, vmid);
    if (isCustom(await pve.get<Config>(`${path}/config`))) {
      throw new ConflictException('This server was made for you by hand. Ask us in Support to reinstall it.');
    }
    const keys = publicKeys(ask.sshKeys ?? '');
    if (!askReinstall.run(ask.system, row.vmid).changes) throw unfinished();
    saveKeys.run(keys, req.account.id);
    audit(req, row.vmid, 'reinstall_asked', { system: ask.system });
    return { started: true };
  }

  /** Resize within the quota: cores, memory, disk (grow only). */
  async resize(req: SignedIn, vmid: string, ask: Partial<Size>) {
    const { row, cfg, guest } = await this.ourServer(req.account, vmid);
    const now = sizeOf(cfg);
    const next: Size = { cores: ask.cores ?? now.cores, memoryMb: ask.memoryMb ?? now.memoryMb, diskGb: ask.diskGb ?? now.diskGb };
    for (const k of ['cores', 'memoryMb', 'diskGb'] as const) {
      const { minimum, maximum } = SIZE[k];
      if (next[k] !== now[k] && (next[k] < minimum || next[k] > maximum)) throw new ConflictException('A server has 1 to 16 CPU cores, 2 to 64 GB of memory, and 32 to 500 GB of disk');
    }
    if (next.diskGb < now.diskGb) throw new ConflictException(`Disks can only grow; this one has ${now.diskGb} GB`);
    const still = quiet(req.account);
    await checkQuota(req.account, next, { ...now, ...countedSize(cfg, guest) });
    still();
    if (!askResize.run(`${next.cores} ${next.memoryMb} ${next.diskGb}`, row.vmid).changes) throw unfinished();
    audit(req, row.vmid, 'size_asked', { before: now, after: next });
    return { asked: true };
  }

  /** Start it on the rescue system, or on its own disk again. provision-fr-mlh1 changes how it starts, and restarts it. */
  async rescue(req: SignedIn, vmid: string, on: boolean) {
    const { row } = await this.ourServer(req.account, vmid);
    if (!(on ? askRescue : leaveRescue).run(row.vmid).changes) throw unfinished();
    audit(req, row.vmid, on ? 'rescue_asked' : 'rescue_left');
    return { asked: true };
  }

  async remove(req: SignedIn, vmid: string) {
    const { row, status } = await this.ourServer(req.account, vmid);
    if (status !== 'stopped') throw new ConflictException('Shut down the server before deleting it');
    if (!askRemove.run(row.vmid).changes) throw new ConflictException('Wait until the current operation has finished');
    audit(req, row.vmid, 'delete_asked');
    return { removed: false };
  }

  /** TekitUp: a server that provision-fr-mlh1 can change, with its configuration. */
  private async ourServer(account: Account, vmid: string) {
    const { row, guest, path } = await ownedGuest(account, vmid);
    // The status from the server itself: the list of Proxmox is late, see "acted" in servers.service.ts.
    const [cfg, { status }] = await Promise.all([pve.get<Config>(`${path}/config`), pve.get<Status>(`${path}/status/current`)]);
    if (isCustom(cfg) || guest.type !== 'qemu') throw new ConflictException('This server was made for you by hand. Ask us in Support to change it.');
    return { row, cfg, status, guest };
  }
}
