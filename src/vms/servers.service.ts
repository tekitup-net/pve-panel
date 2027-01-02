// The servers of a person: the list, one in detail, its power, its graphs, and the account they belong to.
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { db, audit, all, one } from '../db.js';
import { config } from '../config.js';
import { pve, guestPath, invalidateGuestCache, bootDiskKey, diskSizeGb } from '../pve.js';
import { versionInfo } from '../version.js';
import { currentNotice } from '../appearance.js';
import { diskMessage, emailConfigured, readyMessage, sendMail } from '../mail.js';
import type { Account, SignedIn } from '../common/types.js';
import {
  fixedIps, guests, hasSuspended, isCustom, isSuspended, ownedGuest, ownedRow, usableGuest, usableRows,
  type Config, type ListedGuest, type ServerRow, type Status,
} from './guests.js';
import type { ServerDetail, ServerEvent, TaskStarted, TaskState, UsagePoint } from './detail.types.js';
import { limitsOf, usageOf } from './quota.js';
import { SYSTEMS, systemName } from './requests.service.js';
import { linkRequests, linksOf, membersOf } from './sharing.service.js';
import type { Account as AccountInfo, Quota, Server } from './vms.types.js';

const endSetup = db.prepare('UPDATE vms SET setup = NULL WHERE vmid = ? AND setup IS NOT NULL');
const SETUP_SECONDS = 900; // then the server is shown as it is: its console is the only way to see what is wrong
const insertTask = db.prepare(
  'INSERT INTO tasks (upid, user_id, vmid, node, action) VALUES (?, ?, ?, ?, ?)'
);
const saveOstype = db.prepare('UPDATE vms SET ostype = ? WHERE vmid = ?');
const SYSTEM_OF = `SELECT os, vm_size, ssh_keys, rules, lang, (SELECT COUNT(*) FROM vms WHERE user_id = users.id) < max_servers AS room
  FROM users WHERE id = ?`;
// TekitUp: the date of the usage rules in web/customer/index.html. Change it with the text: everybody is asked again.
const RULES = '2026-12-27';

const POWER_ACTIONS = {
  qemu: ['start', 'shutdown', 'reboot', 'stop'],
  lxc: ['start', 'shutdown', 'reboot', 'stop'],
};
const TIMEFRAMES = ['hour', 'day', 'week', 'month'];

// TekitUp: the list of Proxmox is up to 10 s late. For a while after an action, ask the server itself.
const ACTED_MS = 3 * 60_000;
const acted = new Map<number, number>(); // vmid -> time of the last action

/**
 * TekitUp: 'ubuntu' | 'debian' | 'almalinux' | 'nixos' | null, kept in the column ostype. provision-fr-mlh1
 * writes the system in the notes of the VM. The older VMs say nothing: they are all Ubuntu.
 */
const DISTRO = /^(ubuntu|debian|almalinux|nixos)$/;
const systemType = (cfg: Config): string => (cfg.ostype && /^w/.test(cfg.ostype) ? cfg.ostype
  : /^System: (ubuntu|debian|almalinux|nixos)-/m.exec(cfg.description ?? '')?.[1] ?? 'ubuntu');

/** 'windows' | 'linux' | null. Proxmox ostypes: win* = Windows, l24/l26 = Linux, others unknown. */
function familyOf(ostype: string | null | undefined) {
  if (!ostype) return null;
  if (/^w/.test(ostype)) return 'windows';
  if (/^l2/.test(ostype) || DISTRO.test(ostype)) return 'linux';
  return null;
}

/** 'windows' | 'linux' | null: for the OS glyph in the interface. */
function osOf(row: ServerRow, ostype: string | null | undefined) {
  const known = familyOf(ostype ?? row.ostype);
  if (known) return known;
  return row.type === 'lxc' ? 'linux' : null;
}

// TekitUp: the VMs made before 26 December 2026 have the address of their owner in their name.
const nameOf = (guest?: ListedGuest) => (/-Microsoft-SSO(-\d+)?$/i.test(guest?.name ?? '') ? `vps-${guest?.vmid}` : guest?.name);

function summarize(row: ServerRow, guest?: ListedGuest): Server {
  return {
    os: osOf(row, guest?.ostype),
    distro: DISTRO.test(row.ostype ?? '') ? row.ostype as Server['distro'] : null,
    vmid: row.vmid,
    type: row.type,
    state: isSuspended(guest, row) ? 'suspended' : row.remove ? 'deleting' : row.reinstall || row.setup ? 'creating' : row.state,
    resizing: !!row.resize && row.resize !== 'full',
    rescue: row.rescue ?? null,
    sharedBy: row.owner_email ?? null,
    linkRequests: row.owner_email ? 0 : linkRequests(row.vmid),
    error: row.state === 'failed' ? row.error : null,
    progress: row.reinstall ? `Reinstalling with ${systemName(row.reinstall)}` : row.setup ? 'Finishing setup' : row.state === 'creating' ? row.progress : null,
    name: row.label || nameOf(guest) || `Server ${row.vmid}`,
    hostname: guest?.name ?? null,
    status: guest?.status ?? 'unknown',
    cpu: guest?.cpu ?? 0,
    cores: guest?.maxcpu ?? null,
    mem: guest?.mem ?? 0,
    maxmem: guest?.maxmem ?? null,
    maxdisk: guest?.maxdisk ?? null,
    uptime: guest?.uptime ?? 0,
    locked: guest?.lock ?? null,
  };
}

/**
 * TekitUp: has cloud-init finished? It starts the guest agent at the very end (student-vendor.yaml). But an image
 * that comes with the agent lets it answer for a few seconds before cloud-init stops it. The server does not have
 * its name yet then: an agent that says another name does not count.
 */
async function setupDone(guest: ListedGuest) {
  const path = guestPath(guest);
  try {
    const host = String((await pve.get<{ result: { 'host-name': string } }>(`${path}/agent/get-host-name`)).result['host-name']).toLowerCase();
    const name = String(guest.name ?? '').toLowerCase();
    return !name || host === name || host.startsWith(`${name}.`);
  } catch (err) {
    // A token that may not ask for the name: any answer of the agent counts, as before.
    return (err as { statusCode?: number }).statusCode === 403 && !!await guestIps(path);
  }
}

/** What Proxmox gives for the network cards of a guest: the agent of a VM, or the container itself. */
interface Card { name: string; inet?: string; inet6?: string; 'ip-addresses'?: { 'ip-address'?: string }[] }
const local = (ip: string) => !ip || ip.startsWith('127.') || ip === '::1' || ip.toLowerCase().startsWith('fe80');

async function guestIps(path: string) {
  try {
    const data = await pve.get<{ result?: Card[] } | null>(`${path}/agent/network-get-interfaces`);
    const ips = [];
    for (const iface of data?.result ?? []) {
      if (iface.name === 'lo') continue;
      for (const a of iface['ip-addresses'] ?? []) {
        const ip = a['ip-address'];
        if (!ip || local(ip)) continue;
        ips.push(ip);
      }
    }
    return ips;
  } catch {
    return null; // guest agent not installed or not running
  }
}

/** IPv4/IPv6 addresses of a running container (from Proxmox, no agent needed). */
async function containerIps(path: string) {
  try {
    const list = await pve.get<Card[] | null>(`${path}/interfaces`);
    const ips: string[] = [];
    for (const i of list ?? []) {
      if (i.name === 'lo') continue;
      for (const a of [i.inet, i.inet6, ...(i['ip-addresses'] ?? []).map((x) => x['ip-address'])]) {
        const ip = String(a ?? '').split('/')[0];
        if (local(ip)) continue;
        if (!ips.includes(ip)) ips.push(ip);
      }
    }
    return ips;
  } catch {
    return null;
  }
}

/** How full the disk is: a container says it to Proxmox, and the agent of a VM reads its root filesystem. */
async function diskUse(type: string, path: string, self: { disk?: number; maxdisk?: number }) {
  if (type === 'lxc') return self.maxdisk ? { used: self.disk ?? 0, total: self.maxdisk } : null;
  try {
    const data = await pve.get<{ result?: { mountpoint: string; 'used-bytes'?: number; 'total-bytes'?: number }[] } | null>(`${path}/agent/get-fsinfo`);
    const root = data?.result?.find((f) => f.mountpoint === '/');
    return root?.['total-bytes'] ? { used: root['used-bytes'] ?? 0, total: root['total-bytes'] } : null;
  } catch {
    return null; // no agent, or one that does not know the question
  }
}

// TekitUp: a full disk stops a server without a word. The owner is told once, and again only after it went back under 85%.
const FULL = 0.9;
const EASED = 0.85;
const tellDisk = db.prepare('UPDATE vms SET disk_told = ? WHERE vmid = ? AND disk_told != ?');
async function checkDisks() {
  if (!emailConfigured()) return;
  const rows = all<{ vmid: number; email: string; lang: string | null; name: string }>(
    "SELECT v.vmid, u.email, u.lang, COALESCE(v.label, 'Server ' || v.vmid) AS name FROM vms v JOIN users u ON u.id = v.user_id WHERE v.state = 'ready'");
  const listed = await guests();
  for (const r of rows) { // one at a time: nothing here is in a hurry
    const guest = listed.get(r.vmid);
    const disk = guest?.status === 'running' ? await diskUse(guest.type, guestPath(guest), guest) : null;
    if (!disk) continue;
    const share = disk.used / disk.total;
    if (share < EASED) tellDisk.run(0, r.vmid, 0);
    else if (share >= FULL && tellDisk.run(1, r.vmid, 1).changes) {
      sendMail({ to: r.email, ...diskMessage({ vmid: r.vmid, name: r.name, percent: Math.floor(share * 100), lang: r.lang }) }).catch(() => {});
    }
  }
}
setInterval(() => checkDisks().catch(() => {}), Number(process.env.DISK_CHECK_MS) || 30 * 60_000).unref();

/**
 * TekitUp: ends the setup of the servers whose system has finished, and tells each owner by email.
 * Asked by the page of the owner and by the clock below: whichever writes first sends the email, once.
 */
async function finishSetups(rows: ServerRow[], listed: Map<number, ListedGuest>) {
  await Promise.all(rows.filter((r) => r.setup && !r.reinstall).map(async (r) => {
    const guest = listed.get(r.vmid);
    if (Date.now() / 1000 - r.setup! < SETUP_SECONDS && !(guest && await setupDone(guest))) return;
    r.setup = null;
    if (!endSetup.run(r.vmid).changes || !emailConfigured()) return;
    const told = one<{ email: string; name: string; lang: string | null }>("SELECT u.email, u.lang, COALESCE(v.label, 'Server ' || v.vmid) AS name FROM vms v JOIN users u ON u.id = v.user_id WHERE v.vmid = ?", r.vmid);
    // Not awaited: the server is ready whatever the mail server says.
    if (told) sendMail({ to: told.email, ...readyMessage({ vmid: r.vmid, name: told.name, lang: told.lang }) }).catch(() => {});
  }));
}

// Nobody may be looking at the page when the system is done: the clock asks too. Most of the time no server is waiting.
setInterval(async () => {
  const rows = all<ServerRow>('SELECT * FROM vms WHERE setup IS NOT NULL AND reinstall IS NULL');
  if (rows.length) await guests().then((listed) => finishSetups(rows, listed)).catch(() => {});
}, Number(process.env.SETUP_CHECK_MS) || 30_000).unref();

@Injectable()
export class ServersService {
  /** All servers of the signed-in person. */
  async list(account: Account): Promise<Server[]> {
    const rows = usableRows(account);
    const listed = await guests();
    // First time a server shows up: read its OS type once (e.g. assigned Windows VMs).
    const unknown = rows.filter((r) => (!r.ostype || (r.type !== 'lxc' && /^(l2|other)/.test(r.ostype))) && r.state === 'ready' && listed.has(r.vmid));
    await Promise.allSettled(unknown.map(async (r) => {
      const cfg = await pve.get<Config>(`${guestPath(listed.get(r.vmid)!)}/config`);
      r.ostype = r.type === 'lxc' ? cfg.ostype ?? 'l26' : systemType(cfg);
      saveOstype.run(r.ostype, r.vmid);
    }));
    await finishSetups(rows, listed);
    return Promise.all(rows.map(async (row) => {
      const guest = listed.get(row.vmid);
      if (!guest || !(Date.now() - (acted.get(row.vmid) ?? 0) < ACTED_MS)) return summarize(row, guest);
      const now = await pve.get<Status>(`${guestPath(guest)}/status/current`).catch(() => guest);
      return summarize(row, { ...guest, status: now.status });
    }));
  }

  async account(a: Account): Promise<AccountInfo> {
    // Version number only; commit, build date and update status stay admin-only.
    const panelVersion = config.showVersionToCustomers ? versionInfo.version : null;
    const { os, vm_size: size, ssh_keys: sshKeys, room: left, rules, lang } = one<{ os: string | null; vm_size: string | null; ssh_keys: string | null; rules: string | null; lang: string | null; room: number }>(SYSTEM_OF, a.id)!;
    const room = left && !(await hasSuspended(a.id).catch(() => false)); // refused below, even when Proxmox did not answer
    const [cores, memoryMb, diskGb] = (size ?? '').split(' ').map(Number);
    const system = systemName(os);
    const asked = room && system ? { distro: os!.split('-')[0], system, cores, memoryMb, diskGb } : null;
    return { panelVersion, systems: room && (os === '' || os === 'full') ? SYSTEMS : null, system: (room && system) || null, asked, room: !!room, full: os === 'full', refused: os === 'refused', limits: limitsOf(a), sshKeys: sshKeys ?? '', notice: currentNotice(), rulesAccepted: rules === RULES, lang };
  }

  acceptRules(req: SignedIn) {
    db.prepare('UPDATE users SET rules = ? WHERE id = ?').run(RULES, req.account.id);
    audit(req, null, 'rules_accepted', { rules: RULES });
    return { rulesAccepted: true };
  }

  // Not in the account, which each open page asks for all the time: this reads the configuration of each server.
  async quota(account: Account): Promise<Quota> {
    return { limits: limitsOf(account), usage: await usageOf(account.id) };
  }

  /** One server, for its own page. */
  async detail(account: Account, vmid: string): Promise<ServerDetail> {
    const { row, guest, path } = await usableGuest(account, vmid);
    const [status, cfg] = await Promise.all([
      pve.get<Status>(`${path}/status/current`),
      pve.get<Config>(`${path}/config`),
    ]);
    const ostype = guest.type === 'lxc' ? cfg.ostype : systemType(cfg);
    if (ostype && ostype !== row.ostype) saveOstype.run(ostype, row.vmid);
    row.ostype = ostype ?? row.ostype;

    const inside = status.status === 'running' && (guest.type === 'lxc' || !!status.agent);
    const [ips, disk] = !inside ? [null, null] : await Promise.all([
      guest.type === 'lxc' ? containerIps(path) : guestIps(path),
      diskUse(guest.type, path, status),
    ]);

    // CPU/memory changes that wait for a restart by Proxmox
    let pendingSize = null;
    if (status.status === 'running' && guest.type === 'qemu') {
      const pending = await pve.get<{ key: string; pending?: unknown }[]>(`${path}/pending`).catch(() => []);
      const p = Object.fromEntries(pending.filter((e) => e.pending !== undefined).map((e) => [e.key, e.pending]));
      if (p.cores !== undefined || p.memory !== undefined || p.sockets !== undefined) {
        pendingSize = {
          cores: (Number(p.cores ?? cfg.cores) || 1) * (Number(p.sockets ?? cfg.sockets) || 1),
          memoryMb: Number(p.memory ?? cfg.memory) || null,
        };
      }
    }

    const bootDisk = bootDiskKey(cfg);
    return {
      ...summarize(row, { ...guest, ...status, maxcpu: status.cpus ?? guest.maxcpu }),
      os: cfg.ostype ?? null,          // raw Proxmox ostype, e.g. "win11", "l26"
      osFamily: osOf(row, ostype),  // 'windows' | 'linux' | null
      diskGb: bootDisk ? Math.ceil(diskSizeGb(cfg[bootDisk] as string)) : null,
      // What the server runs with now (config would show pending values)
      memoryMb: status.status === 'running' && status.maxmem ? Math.round(status.maxmem / 2 ** 20) : (Number(cfg.memory) || null),
      cores: status.status === 'running' && status.cpus ? status.cpus : (Number(cfg.cores) || 1) * (Number(cfg.sockets) || 1),
      ipconfig: cfg.ipconfig0 ?? cfg.net0 ?? null,
      ips: fixedIps(cfg) ?? ips,
      systems: isCustom(cfg) || row.owner_email ? null : SYSTEMS,
      members: row.owner_email ? null : membersOf(row.vmid),
      links: row.owner_email ? null : linksOf(row.vmid),
      pendingSize,
      resizable: !row.owner_email && !isCustom(cfg),
      deletable: !row.owner_email && !isCustom(cfg),
      sizeRefused: row.resize === 'full',
      disk,
      netin: status.netin ?? 0,
      netout: status.netout ?? 0,
    };
  }

  // TekitUp: what was done to a server, for its owner, from what audit() wrote. Only since the server is theirs:
  // a number is used again after a deletion. An administrator is never named. Requests to Support have their own page.
  activity(account: Account, vmid: string): ServerEvent[] {
    const row = ownedRow(account, vmid) as (ServerRow & { assigned_at: string | null }) | undefined;
    if (!row) throw new NotFoundException('Server not found');
    return all<{ at: string; action: string; detail: string | null; user_id: number | null; email: string | null; is_admin: number | null }>(`
      SELECT a.created_at AS at, a.action, a.detail, a.user_id, u.email, u.is_admin
      FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.vmid = ? AND a.action NOT LIKE '%ticket%' AND (? IS NULL OR a.created_at >= datetime(?))
      ORDER BY a.id DESC LIMIT 50`, row.vmid, row.assigned_at, row.assigned_at)
      .map(({ at, action, detail, user_id, email, is_admin }) => {
        const who = user_id === account.id ? 'you' : action.startsWith('admin_') || is_admin || !email ? 'us' : 'other';
        const about = detail && who !== 'us' ? JSON.parse(detail) as Record<string, unknown> : {};
        const note = [about.name, about.email, about.port, about.system, about.other].find((v) => typeof v === 'string' || typeof v === 'number');
        return { at, action, who, email: who === 'other' ? email : null, note: note == null ? null : String(note).slice(0, 80) };
      });
  }

  // TekitUp: the name in the panel only. provision-fr-mlh1 knows the server by its name in Proxmox.
  async rename(req: SignedIn, vmid: string, given: string) {
    const { row } = await ownedGuest(req.account, vmid);
    const name = given.replace(/\s+/g, ' ').trim();
    db.prepare('UPDATE vms SET label = ? WHERE vmid = ?').run(name || null, row.vmid);
    audit(req, row.vmid, 'server_renamed', { name });
    return { name };
  }

  async power(req: SignedIn, vmid: string, action: string): Promise<TaskStarted> {
    const { guest, path } = await usableGuest(req.account, vmid);
    if (!POWER_ACTIONS[guest.type].includes(action)) throw new BadRequestException(`Unsupported action "${action}"`);
    const upid = await pve.post(`${path}/status/${action}`);
    return this.recordTask(req, guest, upid, `power_${action}`);
  }

  /** The usage graphs. */
  async charts(account: Account, vmid: string, timeframe = 'hour'): Promise<UsagePoint[]> {
    const { path } = await usableGuest(account, vmid);
    if (!TIMEFRAMES.includes(timeframe)) throw new BadRequestException('timeframe must be hour, day, week or month');
    const data = await pve.get<({ time: number } & Record<string, number | undefined>)[]>(`${path}/rrddata`, { timeframe, cf: 'AVERAGE' });
    return data.map((p) => ({
      time: p.time,
      cpu: p.cpu ?? null,
      mem: p.mem ?? null,
      maxmem: p.maxmem ?? null,
      netin: p.netin ?? null,
      netout: p.netout ?? null,
      diskread: p.diskread ?? null,
      diskwrite: p.diskwrite ?? null,
    }));
  }

  /** What a task of Proxmox became: only for tasks this person started through the panel. */
  async task(account: Account, upid: string): Promise<TaskState> {
    const task = one<{ upid: string; node: string; action: string }>('SELECT * FROM tasks WHERE upid = ? AND user_id = ?', upid, account.id);
    if (!task) throw new NotFoundException('Server not found');
    const status = await pve.get<{ status: string; exitstatus?: string }>(
      `/nodes/${encodeURIComponent(task.node)}/tasks/${encodeURIComponent(task.upid)}/status`
    );
    return {
      done: status.status === 'stopped',
      ok: status.status === 'stopped' ? status.exitstatus === 'OK' : null,
      message: status.exitstatus ?? null,
      action: task.action,
    };
  }

  /** Writes down what a person did to a server. The page follows the task that Proxmox started for it, if any. */
  recordTask(req: SignedIn, guest: ListedGuest, upid: unknown, action: string): TaskStarted {
    acted.set(guest.vmid, Date.now());
    const isTask = typeof upid === 'string' && upid.startsWith('UPID:');
    if (isTask) insertTask.run(upid, req.account.id, guest.vmid, guest.node, action);
    audit(req, guest.vmid, action);
    invalidateGuestCache();
    // Only real Proxmox task IDs go back to the browser (it polls them).
    return { task: isTask ? upid : null };
  }
}
