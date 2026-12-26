import { Readable } from 'node:stream';
import { db, audit } from '../db.js';
import { config } from '../config.js';
import {
  pve, clusterGuests, locateGuest, guestPath, invalidateGuestCache, bootDiskKey, diskSizeGb,
} from '../pve.js';
import {
  limitsOf, usageOf, countedSize, offeredTemplates, createServer, deleteServer, reinstallServer, resizeServer,
} from '../provision.js';
import { networkOf } from '../network.js';
import { vpnInfoFor } from '../vpn.js';
import { tailscaleStatus, connectTailscale, disconnectTailscale } from '../tailscale.js';
import { versionInfo } from '../version.js';
import { containerIps } from '../containers.js';
import { expiryInfo, expirySettings, customerExtend } from '../expiry.js';
import { updateInfo, startUpdates, refreshForServer } from '../winupdate.js';
import {
  backupInfo, backupsAvailableFor, startBackup, startRestore, deleteBackup, setSchedule, listFiles, downloadFile,
} from '../backups.js';
import { closeConsole } from './console.js';
import { currentNotice } from '../appearance.js';

const ownedByUser = db.prepare('SELECT * FROM vms WHERE vmid = ? AND user_id = ?');
// TekitUp: their own servers, and the ones shared with them, which have an owner_email.
const USABLE = `SELECT vms.*, CASE WHEN vms.user_id != me.id THEN owner.email END AS owner_email
  FROM vms JOIN users me ON me.id = ? JOIN users owner ON owner.id = vms.user_id
  WHERE (vms.user_id = me.id OR EXISTS (SELECT 1 FROM vm_members m WHERE m.vmid = vms.vmid AND m.email = me.email))`;
const usableByUser = db.prepare(`${USABLE} AND vms.vmid = ?`);
const listForUser = db.prepare(`${USABLE} ORDER BY owner_email IS NOT NULL, vms.vmid`);
const membersOf = db.prepare('SELECT email FROM vm_members WHERE vmid = ? ORDER BY email');
const MAX_MEMBERS = 10;
// TekitUp: the servers that this one may talk to, and the requests in both directions.
const linkRows = db.prepare(`SELECT l.asker, l.accepted, l.open, owner.email, vms.vmid
  FROM vm_links l JOIN vms ON vms.vmid = CASE WHEN l.asker = ?1 THEN l.other ELSE l.asker END JOIN users owner ON owner.id = vms.user_id
  WHERE ?1 IN (l.asker, l.other) ORDER BY vms.vmid`);
const linkRequests = db.prepare('SELECT COUNT(*) AS n FROM vm_links WHERE other = ? AND NOT accepted');
const MAX_LINKS = 5;
/** Whose server it is stays hidden from someone who only typed its number, until the answer. */
const linksOf = (vmid) => linkRows.all(vmid).map((l) => {
  const state = l.accepted ? (l.open ? 'open' : 'opening') : l.asker === vmid ? 'asked' : 'received';
  return { vmid: l.vmid, state, owner: state === 'asked' ? null : l.email };
});
const endSetup = db.prepare('UPDATE vms SET setup = NULL WHERE vmid = ?');
const SETUP_SECONDS = 900; // then the server is shown as it is: its console is the only way to see what is wrong
const insertTask = db.prepare(
  'INSERT INTO tasks (upid, user_id, vmid, node, action) VALUES (?, ?, ?, ?, ?)'
);
const findTask = db.prepare('SELECT * FROM tasks WHERE upid = ? AND user_id = ?');

// TekitUp: the student chooses, provision-fr-mlh1 makes the server. The same names are in its provision.py.
const SYSTEMS = { 'ubuntu-26.04': 'Ubuntu 26.04 LTS', 'debian-13': 'Debian 13', 'almalinux-10': 'AlmaLinux 10', 'nixos-26.11': 'NixOS 26.11' };
const systemOf = db.prepare(`SELECT os, vm_size, ssh_keys, rules, (SELECT COUNT(*) FROM vms WHERE user_id = users.id) < max_servers AS room
  FROM users WHERE id = ?`);
const saveKeys = db.prepare('UPDATE users SET ssh_keys = ? WHERE id = ?');
// One change of size at a time for each person, a new server or a new size: the quota does not see what is only asked.
const RESIZING = "(resize IS NOT NULL AND resize != 'full')";
const CREATING = `(os IS NOT NULL AND os NOT IN ('', 'full', 'refused') AND (SELECT COUNT(*) FROM vms WHERE user_id = users.id) < max_servers)`;
// Nor a server that is being reinstalled: it is not in Proxmox for a moment, then it has the small disk of its image.
const reinstalling = db.prepare('SELECT 1 FROM vms WHERE user_id = ? AND reinstall IS NOT NULL');
const busy = (account) => {
  if (reinstalling.get(account.id)) throw conflict('One of your servers is being reinstalled. Try again in a few minutes.');
};
const chooseSystem = db.prepare(`UPDATE users SET os = ?, vm_size = ? WHERE id = ? AND os IN ('', 'full')
  AND (SELECT COUNT(*) FROM vms WHERE user_id = users.id) < max_servers
  AND NOT EXISTS (SELECT 1 FROM vms WHERE user_id = users.id AND (${RESIZING} OR reinstall IS NOT NULL))`);
const askResize = db.prepare(`UPDATE vms SET resize = ?1 WHERE vmid = ?2 AND reinstall IS NULL AND NOT remove
  AND NOT EXISTS (SELECT 1 FROM vms o WHERE o.user_id = vms.user_id AND (${RESIZING.replaceAll('resize', 'o.resize')} OR o.reinstall IS NOT NULL))
  AND NOT EXISTS (SELECT 1 FROM users WHERE id = vms.user_id AND ${CREATING})`);
const askRemove = db.prepare('UPDATE vms SET remove = 1, resize = NULL WHERE vmid = ? AND reinstall IS NULL');
const rename = db.prepare('UPDATE vms SET label = ? WHERE vmid = ?');
const askReinstall = db.prepare('UPDATE vms SET reinstall = ? WHERE vmid = ? AND reinstall IS NULL');
// The same maximum as provision-fr-mlh1. A new disk has at least 32 GB: a reinstall never makes a smaller one.
const SIZE = {
  cores: { type: 'integer', minimum: 1, maximum: 16 },
  memoryMb: { type: 'integer', minimum: 2048, maximum: 65536 },
  diskGb: { type: 'integer', minimum: 32, maximum: 500 },
};
const SYSTEM_BODY = {
  type: 'object',
  required: ['system'],
  additionalProperties: false,
  properties: { system: { type: 'string', enum: Object.keys(SYSTEMS) }, sshKeys: { type: 'string', maxLength: 8000 } },
};
const NEW_SERVER_BODY = {
  ...SYSTEM_BODY,
  required: ['system', ...Object.keys(SIZE)],
  properties: { ...SYSTEM_BODY.properties, ...SIZE },
};

const conflict = (message) => Object.assign(new Error(message), { statusCode: 409 });

/** TekitUp: refuse a new server, or a new size for one that has the size "now", when it is more than the quota. */
async function checkQuota(account, size, now = { cores: 0, memoryMb: 0, diskGb: 0 }) {
  const [limits, usage] = [limitsOf(account), await usageOf(account.id)];
  const names = { cores: 'CPU cores', memoryMb: 'memory', diskGb: 'disk' };
  // Someone who has more than their quota may still make a server smaller.
  const over = Object.keys(names).filter((k) => size[k] > now[k] && usage[k] - now[k] + size[k] > limits[k]);
  if (over.length) throw conflict(`This is more than your quota: ${over.map((k) => names[k]).join(', ')}`);
}

/**
 * TekitUp: the public keys of a student, one per line. A key cut short would only fail later, in Proxmox.
 * The comment is left out: Proxmox writes it as it is in the YAML of cloud-init, where "a: b" breaks everything.
 */
function publicKeys(text) {
  const refuse = (error) => { throw Object.assign(new Error(error), { statusCode: 400 }); };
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

/**
 * The fixed addresses of a server, IPv6 first: known without the guest agent.
 * The tag ip-191.96.88.80 gives the public IPv4 that the firewall sends to it.
 */
export function fixedIps({ ipconfig0, tags }) {
  const [ip6, ip] = ['ip6', 'ip'].map((k) => new RegExp(`(?:^|,)${k}=([0-9a-f.:]+)/`, 'i').exec(ipconfig0 ?? '')?.[1]);
  const ips = [ip6, /(?:^|[;, ])ip-(\d+(?:\.\d+){3})(?=[;, ]|$)/.exec(tags ?? '')?.[1], ip];
  return ips.some(Boolean) ? ips.filter(Boolean) : null;
}

/** TekitUp: a VM made by hand has the tag "cust". provision-fr-mlh1 doesn't know it and can't make it again. */
export const isCustom = ({ tags }) => /(?:^|[;, ])cust(?=[;, ]|$)/.test(tags ?? '');

/** TekitUp: a VM kept after an abuse report has the tag "seizure", or an admin just suspended it here. Its owner sees it, and can do nothing with it. */
export const isSuspended = (guest, row) => !!row?.suspended || /(?:^|[;, ])seizure(?=[;, ]|$)/.test(guest?.tags ?? '');
// TekitUp: the date of the usage rules in web/customer/index.html. Change it with the text: everybody is asked again.
const RULES = '2026-12-25';

/** TekitUp: who a suspended server is shared with, and what it is connected to, stay as they are. */
async function unlessSuspended(row) {
  if (isSuspended((await clusterGuests()).get(row.vmid), row)) throw Object.assign(new Error('This server is suspended'), { statusCode: 403 });
}

async function hasSuspended(userId) {
  const guests = await clusterGuests();
  return db.prepare('SELECT vmid, suspended FROM vms WHERE user_id = ?').all(userId).some((row) => isSuspended(guests.get(row.vmid), row));
}

const POWER_ACTIONS = {
  qemu: ['start', 'shutdown', 'reboot', 'stop'],
  lxc: ['start', 'shutdown', 'reboot', 'stop'],
};
const TIMEFRAMES = ['hour', 'day', 'week', 'month'];
const SNAPSHOT_NAME = /^[A-Za-z][A-Za-z0-9_-]{1,39}$/;
// A VM template (its VMID) or a container image ("ct-<id>")
const TEMPLATE_ID = { anyOf: [{ type: 'integer', minimum: 100 }, { type: 'string', pattern: '^ct-[0-9]{1,9}$' }] };

function notFound() {
  const err = new Error('Server not found');
  err.statusCode = 404;
  return err;
}

/**
 * The single gate for every per-VM route: the VMID must be a positive
 * integer, belong to the signed-in user in OUR database, and exist in
 * the cluster. Unknown and not-owned both return 404 so customers can't
 * probe for other people's VMIDs.
 */
async function ownedGuest(req) {
  return readyGuest(ownedByUser.get(vmidOf(req), req.account.id));
}

/** TekitUp: the same for what someone the server is shared with may do too: see it, its power and its console. */
export async function usableGuest(req) {
  return readyGuest(usableByUser.get(req.account.id, vmidOf(req)));
}

function vmidOf(req) {
  const vmid = Number(req.params.vmid);
  if (!Number.isInteger(vmid) || vmid < 100) throw notFound();
  return vmid;
}

async function readyGuest(row) {
  if (!row) throw notFound();
  if (row.state !== 'ready' || row.reinstall || row.setup || row.remove) {
    const err = new Error(row.state === 'creating' || row.reinstall || row.setup
      ? 'This server is still being set up'
      : row.state === 'deleting' || row.remove ? 'This server is being deleted' : 'This server could not be set up');
    err.statusCode = 409;
    throw err;
  }
  const guest = await locateGuest(row.vmid);
  if (isSuspended(guest, row)) throw Object.assign(new Error('This server is suspended'), { statusCode: 403 });
  return { row, guest, path: guestPath(guest) };
}

// TekitUp: the list of Proxmox is up to 10 s late. For a while after an action, ask the server itself.
const ACTED_MS = 3 * 60_000;
const acted = new Map(); // vmid -> time of the last action

function recordTask(req, guest, upid, action) {
  acted.set(guest.vmid, Date.now());
  const isTask = typeof upid === 'string' && upid.startsWith('UPID:');
  if (isTask) insertTask.run(upid, req.account.id, guest.vmid, guest.node, action);
  audit(req, guest.vmid, action);
  invalidateGuestCache();
  // Only real Proxmox task IDs go back to the browser (it polls them).
  return { task: isTask ? upid : null };
}

const templateSetup = db.prepare('SELECT setup FROM templates WHERE vmid = ?');

/** 'windows' | 'linux' | null — for the OS glyph in the interface. */
const saveOstype = db.prepare('UPDATE vms SET ostype = ? WHERE vmid = ?');

/** 'windows' | 'linux' | null. Proxmox ostypes: win* = Windows, l24/l26 = Linux, others unknown. */
function familyOf(ostype) {
  if (!ostype) return null;
  if (/^w/.test(ostype)) return 'windows';
  if (/^l2/.test(ostype) || DISTRO.test(ostype)) return 'linux';
  return null;
}

/**
 * TekitUp: 'ubuntu' | 'debian' | 'almalinux' | 'nixos' | null, kept in the column ostype. provision-fr-mlh1
 * writes the system in the notes of the VM. The older VMs say nothing: they are all Ubuntu.
 */
const DISTRO = /^(ubuntu|debian|almalinux|nixos)$/;
const systemType = (cfg) => (/^w/.test(cfg.ostype ?? '') ? cfg.ostype
  : /^System: (ubuntu|debian|almalinux|nixos)-/m.exec(cfg.description ?? '')?.[1] ?? 'ubuntu');

function osOf(row, ostype) {
  const known = familyOf(ostype ?? row.ostype);
  if (known) return known;
  const tpl = row.spec ? JSON.parse(row.spec).template : null;
  const setup = tpl ? templateSetup.get(tpl)?.setup : null;
  if (setup) return setup === 'windows' ? 'windows' : 'linux';
  return row.type === 'lxc' ? 'linux' : null;
}

const SSH_KEY_ERROR = 'One of the SSH keys is not in OpenSSH format (ssh-ed25519 AAAA… or ssh-rsa AAAA…)';
function badSshKeys(keys) {
  if (!keys?.trim()) return false;
  return keys.trim().split(/\r?\n/)
    .some((l) => l.trim() && !/^(ssh-(rsa|ed25519|dss)|ecdsa-sha2-|sk-)\S*\s+\S+/.test(l.trim()));
}

// TekitUp: the VMs made before 26 December 2026 have the address of their owner in their name.
const nameOf = (guest) => (/-Microsoft-SSO(-\d+)?$/i.test(guest?.name) ? `vps-${guest.vmid}` : guest?.name);

function summarize(row, guest) {
  return {
    os: osOf(row, guest?.ostype),
    distro: DISTRO.test(row.ostype) ? row.ostype : null,
    vmid: row.vmid,
    type: row.type,
    state: isSuspended(guest, row) ? 'suspended' : row.remove ? 'deleting' : row.reinstall || row.setup ? 'creating' : row.state,
    resizing: !!row.resize && row.resize !== 'full',
    sharedBy: row.owner_email ?? null,
    linkRequests: row.owner_email ? 0 : linkRequests.get(row.vmid).n,
    error: row.state === 'failed' ? row.error : null,
    progress: row.reinstall ? `Reinstalling with ${SYSTEMS[row.reinstall]}` : row.setup ? 'Finishing setup' : row.state === 'creating' ? row.progress : null,
    deletable: !!row.created_by_customer && !row.owner_email,
    reinstallable: !!row.created_by_customer && !row.owner_email,
    expiry: expiryInfo(row, expirySettings()),
    name: row.label || nameOf(guest) || (row.spec && JSON.parse(row.spec).hostname) || `Server ${row.vmid}`,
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
async function setupDone(guest) {
  const path = guestPath(guest);
  try {
    const host = String((await pve.get(`${path}/agent/get-host-name`)).result['host-name']).toLowerCase();
    const name = String(guest.name ?? '').toLowerCase();
    return !name || host === name || host.startsWith(`${name}.`);
  } catch (err) {
    // A token that may not ask for the name: any answer of the agent counts, as before.
    return err.statusCode === 403 && !!await guestIps(path);
  }
}

async function guestIps(path) {
  try {
    const data = await pve.get(`${path}/agent/network-get-interfaces`);
    const ips = [];
    for (const iface of data?.result ?? []) {
      if (iface.name === 'lo') continue;
      for (const a of iface['ip-addresses'] ?? []) {
        const ip = a['ip-address'];
        if (!ip || ip.startsWith('127.') || ip === '::1' || ip.toLowerCase().startsWith('fe80')) continue;
        ips.push(ip);
      }
    }
    return ips;
  } catch {
    return null; // guest agent not installed or not running
  }
}

/** TekitUp: a server that provision-fr-mlh1 can change, with its configuration. */
async function ourServer(req) {
  const { row, guest, path } = await ownedGuest(req);
  // The status from the server itself: the list of Proxmox is late, see "acted".
  const [cfg, { status }] = await Promise.all([pve.get(`${path}/config`), pve.get(`${path}/status/current`)]);
  if (isCustom(cfg) || guest.type !== 'qemu') throw conflict('This server was made for you by hand. Ask us to change it.');
  return { row, cfg, status, guest };
}

const sizeOf = (cfg) => ({
  cores: (Number(cfg.cores) || 1) * (Number(cfg.sockets) || 1),
  memoryMb: Number(cfg.memory) || 512,
  diskGb: Math.ceil(diskSizeGb(cfg[bootDiskKey(cfg)]) || 0),
});

async function askForSize(req) {
  const { row, cfg, guest } = await ourServer(req);
  const now = sizeOf(cfg);
  const next = Object.fromEntries(Object.keys(now).map((k) => [k, req.body[k] ?? now[k]]));
  for (const [k, { minimum, maximum }] of Object.entries(SIZE)) {
    if (next[k] !== now[k] && (next[k] < minimum || next[k] > maximum)) throw conflict('A server has 1 to 16 CPU cores, 2 to 64 GB of memory, and 32 to 500 GB of disk');
  }
  if (next.diskGb < now.diskGb) throw conflict(`Disks can only grow; this one has ${now.diskGb} GB`);
  busy(req.account);
  await checkQuota(req.account, next, { ...now, ...countedSize(cfg, guest) });
  if (!askResize.run(Object.values(next).join(' '), row.vmid).changes) throw conflict('Another change is not finished yet. Try again in a few minutes.');
  audit(req, row.vmid, 'size_asked', { before: now, after: next });
  return { asked: true };
}

export default async function vmRoutes(app) {
  app.addHook('preHandler', app.authenticate);

  // All servers of the signed-in customer
  app.get('/api/vms', async (req) => {
    const rows = listForUser.all(req.account.id);
    const guests = await clusterGuests();
    // First time a server shows up: read its OS type once (e.g. assigned Windows VMs).
    const unknown = rows.filter((r) => (!r.ostype || (r.type !== 'lxc' && /^(l2|other)/.test(r.ostype))) && r.state === 'ready' && guests.has(r.vmid));
    await Promise.allSettled(unknown.map(async (r) => {
      const cfg = await pve.get(`${guestPath(guests.get(r.vmid))}/config`);
      r.ostype = r.type === 'lxc' ? cfg.ostype ?? 'l26' : systemType(cfg);
      saveOstype.run(r.ostype, r.vmid);
    }));
    await Promise.all(rows.filter((r) => r.setup && !r.reinstall).map(async (r) => {
      const guest = guests.get(r.vmid);
      if (Date.now() / 1000 - r.setup < SETUP_SECONDS && !(guest && await setupDone(guest))) return;
      endSetup.run(r.vmid);
      r.setup = null;
    }));
    return Promise.all(rows.map(async (row) => {
      const guest = guests.get(row.vmid);
      if (!guest || !(Date.now() - acted.get(row.vmid) < ACTED_MS)) return summarize(row, guest);
      const now = await pve.get(`${guestPath(guest)}/status/current`).catch(() => guest);
      return summarize(row, { ...guest, status: now.status });
    }));
  });

  // ---- Self-service creation ---------------------------------------------

  app.get('/api/account', async (req) => {
    const a = req.account;
    const network = networkOf(a.id);
    const vpn = vpnInfoFor(a.id);
    const tailscale = config.tailscale.enabled;
    // Version number only; commit, build date and update status stay admin-only.
    const panelVersion = config.showVersionToCustomers ? versionInfo.version : null;
    const backups = backupsAvailableFor(a.id);
    const { os, vm_size: size, ssh_keys: sshKeys, room: left, rules } = systemOf.get(a.id);
    const room = left && !(await hasSuspended(a.id).catch(() => false)); // refused below, even when Proxmox did not answer
    const [cores, memoryMb, diskGb] = (size ?? '').split(' ').map(Number);
    const asked = room && SYSTEMS[os] ? { distro: os.split('-')[0], system: SYSTEMS[os], cores, memoryMb, diskGb } : null;
    const choice = { systems: room && (os === '' || os === 'full') ? SYSTEMS : null, system: (room && SYSTEMS[os]) || null, asked, room: !!room, full: os === 'full', refused: os === 'refused', limits: limitsOf(a), sshKeys: sshKeys ?? '', notice: currentNotice(), rulesAccepted: rules === RULES };
    if (!a.can_create) return { canCreate: false, network, vpn, tailscale, panelVersion, backups, ...choice };
    return {
      canCreate: true,
      limits: limitsOf(a),
      usage: await usageOf(a.id),
      network,
      networksEnabled: config.network.enabled,
      vpn,
      tailscale,
      panelVersion,
      backups,
      notice: choice.notice,
      rulesAccepted: choice.rulesAccepted,
    };
  });

  app.post('/api/rules', async (req) => {
    db.prepare('UPDATE users SET rules = ? WHERE id = ?').run(RULES, req.account.id);
    audit(req, null, 'rules_accepted', { rules: RULES });
    return { rulesAccepted: true };
  });

  // Not in /api/account, which each open page asks for all the time: this reads the configuration of each server.
  app.get('/api/quota', async (req) => ({ limits: limitsOf(req.account), usage: await usageOf(req.account.id) }));

  app.post('/api/system', {
    schema: { body: NEW_SERVER_BODY },
  }, async (req, reply) => {
    const { system, cores, memoryMb, diskGb } = req.body;
    const keys = publicKeys(req.body.sshKeys ?? '');
    if (await hasSuspended(req.account.id)) throw conflict('One of your servers is suspended: you cannot create another one');
    busy(req.account);
    await checkQuota(req.account, { cores, memoryMb, diskGb });
    if (!chooseSystem.run(system, `${cores} ${memoryMb} ${diskGb}`, req.account.id).changes) {
      throw conflict('You have all the servers of your quota, or another change is not finished yet');
    }
    saveKeys.run(keys, req.account.id);
    audit(req, null, 'system_chosen', { system, cores, memoryMb, diskGb });
    return reply.code(202).send({ system: SYSTEMS[req.body.system] });
  });

  app.post('/api/vms/:vmid/system', {
    schema: { body: SYSTEM_BODY },
  }, async (req, reply) => {
    const { row, path } = await ownedGuest(req);
    if (isCustom(await pve.get(`${path}/config`))) {
      return reply.code(409).send({ error: 'This server was made for you by hand. Ask us to reinstall it.' });
    }
    saveKeys.run(publicKeys(req.body.sshKeys ?? ''), req.account.id);
    askReinstall.run(req.body.system, row.vmid);
    audit(req, row.vmid, 'reinstall_asked', { system: req.body.system });
    return reply.code(202).send({ started: true });
  });

  app.get('/api/templates', async (req, reply) => {
    if (!req.account.can_create) return reply.code(403).send({ error: 'Creating servers is not enabled for your account' });
    return offeredTemplates();
  });

  app.post('/api/vms', {
    config: { rateLimit: { max: 15, timeWindow: '10 minutes' } },
    schema: {
      body: {
        type: 'object',
        required: ['hostname', 'templateId', 'cores', 'memoryMb', 'diskGb'],
        additionalProperties: false,
        properties: {
          hostname: { type: 'string', pattern: '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$' },
          templateId: TEMPLATE_ID,
          cores: { type: 'integer', minimum: 1, maximum: 128 },
          memoryMb: { type: 'integer', minimum: 512, maximum: 1048576 },
          diskGb: { type: 'integer', minimum: 1, maximum: 65536 },
          username: { type: 'string', pattern: '^[a-z_][a-z0-9_-]{0,31}$' },
          password: { type: 'string', minLength: 12, maxLength: 200 },
          sshKeys: { type: 'string', maxLength: 16000 },
        },
      },
    },
  }, async (req, reply) => {
    const spec = { ...req.body };
    if (badSshKeys(spec.sshKeys)) return reply.code(400).send({ error: SSH_KEY_ERROR });
    const vmid = await createServer(req, spec);
    return reply.code(202).send({ vmid });
  });

  // Reinstall: fresh copy of an image, same ID, name, size and network address
  app.post('/api/vms/:vmid/reinstall', {
    config: { rateLimit: { max: 10, timeWindow: '1 hour' } },
    schema: {
      body: {
        type: 'object',
        required: ['templateId'],
        additionalProperties: false,
        properties: {
          templateId: TEMPLATE_ID,
          username: { type: 'string', pattern: '^[a-z_][a-z0-9_-]{0,31}$' },
          password: { type: 'string', minLength: 12, maxLength: 200 },
          sshKeys: { type: 'string', maxLength: 16000 },
        },
      },
    },
  }, async (req, reply) => {
    const vmid = Number(req.params.vmid);
    const row = Number.isInteger(vmid) ? ownedByUser.get(vmid, req.account.id) : null;
    if (!row) throw notFound();
    if (badSshKeys(req.body.sshKeys)) return reply.code(400).send({ error: SSH_KEY_ERROR });
    await reinstallServer(req, row, { ...req.body });
    return reply.code(202).send({ started: true });
  });

  // ---- Windows updates ---------------------------------------------------------
  app.get('/api/vms/:vmid/updates', async (req) => {
    const vmid = Number(req.params.vmid);
    const row = Number.isInteger(vmid) ? ownedByUser.get(vmid, req.account.id) : null;
    if (!row) throw notFound();
    await refreshForServer(row);            // fresh progress while someone watches
    return updateInfo(row);
  });

  app.post('/api/vms/:vmid/updates', {
    config: { rateLimit: { max: 10, timeWindow: '1 hour' } },
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          scope: { type: 'string', enum: ['security', 'all'] },
          snapshot: { type: 'boolean' },
          autoRestart: { type: 'boolean' },
        },
      },
    },
  }, async (req, reply) => {
    const vmid = Number(req.params.vmid);
    const row = Number.isInteger(vmid) ? ownedByUser.get(vmid, req.account.id) : null;
    if (!row) throw notFound();
    return reply.code(202).send(await startUpdates(req, row, req.body));
  });

  // The customer's one self-service extension (if allowed for them)
  app.post('/api/vms/:vmid/extend', { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } }, async (req) => {
    const vmid = Number(req.params.vmid);
    const row = Number.isInteger(vmid) ? ownedByUser.get(vmid, req.account.id) : null;
    if (!row) throw notFound();
    return customerExtend(req, row);
  });

  // Resize within the plan: cores, memory, disk (grow only)
  app.post('/api/vms/:vmid/resize', {
    config: { rateLimit: { max: 20, timeWindow: '1 hour' } },
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          cores: { type: 'integer', minimum: 1, maximum: 128 },
          memoryMb: { type: 'integer', minimum: 512, maximum: 1024 * 1024 },
          diskGb: { type: 'integer', minimum: 1, maximum: 64 * 1024 },
          restart: { type: 'boolean' },
        },
      },
    },
  }, async (req) => {
    const vmid = Number(req.params.vmid);
    const row = Number.isInteger(vmid) ? ownedByUser.get(vmid, req.account.id) : null;
    if (!row) throw notFound();
    if (!row.created_by_customer) return askForSize(req);
    return resizeServer(req, row, req.body);
  });

  app.delete('/api/vms/:vmid', {
    config: { rateLimit: { max: 10, timeWindow: '10 minutes' } },
  }, async (req, reply) => {
    const vmid = Number(req.params.vmid);
    const row = Number.isInteger(vmid) ? ownedByUser.get(vmid, req.account.id) : null;
    if (!row) throw notFound();
    if (!row.created_by_customer) {
      const { status } = await ourServer(req);
      if (status !== 'stopped') throw conflict('Shut down the server before deleting it');
      if (!askRemove.run(row.vmid).changes) throw conflict('Wait until the current operation has finished');
      audit(req, row.vmid, 'delete_asked');
      return reply.code(202).send({ removed: false });
    }
    if (row.state === 'creating' || row.state === 'deleting') {
      return reply.code(409).send({ error: 'Wait until the current operation has finished' });
    }
    const result = await deleteServer(req, row);
    return reply.code(202).send(result);
  });

  // ---- Backups (Proxmox Backup Server) ----------------------------------------
  const VOLID = { type: 'string', minLength: 3, maxLength: 300, pattern: '^[A-Za-z0-9][\\w.-]*:[\\w./:+-]+$' };
  const FILEPATH = { type: 'string', maxLength: 8192, pattern: '^[A-Za-z0-9+/=]*$' };

  app.get('/api/vms/:vmid/backups', async (req) => {
    const { row, guest } = await ownedGuest(req);
    return backupInfo(row, guest);
  });

  app.post('/api/vms/:vmid/backups', { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req, reply) => {
    const { row, guest } = await ownedGuest(req);
    return reply.code(202).send(await startBackup(req, row, guest));
  });

  app.delete('/api/vms/:vmid/backups', {
    config: { rateLimit: { max: 30, timeWindow: '10 minutes' } },
    schema: { querystring: { type: 'object', required: ['id'], properties: { id: VOLID } } },
  }, async (req, reply) => {
    const { row, guest } = await ownedGuest(req);
    await deleteBackup(req, row, guest, req.query.id);
    return reply.code(204).send();
  });

  app.post('/api/vms/:vmid/backups/restore', {
    config: { rateLimit: { max: 5, timeWindow: '1 hour' } },
    schema: {
      body: {
        type: 'object', required: ['id'], additionalProperties: false,
        properties: { id: VOLID, backupFirst: { type: 'boolean' }, start: { type: 'boolean' } },
      },
    },
  }, async (req, reply) => {
    const { row, guest } = await ownedGuest(req);
    return reply.code(202).send(await startRestore(req, row, guest, { volid: req.body.id, backupFirst: req.body.backupFirst, start: req.body.start }));
  });

  app.put('/api/vms/:vmid/backups/schedule', {
    schema: {
      body: {
        type: 'object', required: ['frequency'], additionalProperties: false,
        properties: {
          frequency: { type: 'string', enum: ['off', 'daily', 'weekly'] },
          weekday: { type: 'integer', minimum: 0, maximum: 6 },
          hour: { type: 'integer', minimum: 0, maximum: 23 },
          minute: { type: 'integer', minimum: 0, maximum: 59 },
          keep: { type: 'integer', minimum: 1, maximum: 100 },
        },
        if: { properties: { frequency: { enum: ['daily', 'weekly'] } } },
        then: { required: ['hour', 'minute', 'keep'] },
      },
    },
  }, async (req) => {
    const { row } = await ownedGuest(req);
    return { schedule: setSchedule(req, row, req.body) };
  });

  // Files inside a backup (PBS file restore)
  app.get('/api/vms/:vmid/backups/files', {
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    schema: { querystring: { type: 'object', required: ['id'], properties: { id: VOLID, path: FILEPATH } } },
  }, async (req) => {
    const { row, guest } = await ownedGuest(req);
    return listFiles(row, guest, req.query.id, req.query.path);
  });

  app.get('/api/vms/:vmid/backups/download', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: {
      querystring: {
        type: 'object', required: ['id', 'path'],
        properties: { id: VOLID, path: { ...FILEPATH, minLength: 1 }, folder: { type: 'string', enum: ['0', '1'] } },
      },
    },
  }, async (req, reply) => {
    const { row, guest } = await ownedGuest(req);
    const isFolder = req.query.folder === '1';
    const { res, filename } = await downloadFile(row, guest, req.query.id, req.query.path, isFolder);
    audit(req, row.vmid, 'backup_file_download', { backup: req.query.id, file: Buffer.from(req.query.path, 'base64').toString('utf8').slice(0, 300) });
    reply.header('Content-Type', isFolder ? 'application/zip' : 'application/octet-stream');
    reply.header('Content-Disposition', `attachment; filename="${filename.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    reply.header('Cache-Control', 'no-store');
    const length = res.headers.get('content-length');
    if (length) reply.header('Content-Length', length);
    return reply.send(Readable.fromWeb(res.body));
  });

  // ---- Tailscale (the customer's own tailnet) --------------------------------
  app.get('/api/vms/:vmid/tailscale', async (req) => tailscaleStatus(req, Number(req.params.vmid)));

  app.post('/api/vms/:vmid/tailscale', {
    config: { rateLimit: { max: 10, timeWindow: '10 minutes' } },
    schema: {
      body: {
        type: 'object',
        required: ['authKey', 'mode', 'hostname'],
        additionalProperties: false,
        properties: {
          authKey: { type: 'string', maxLength: 220 },
          mode: { type: 'string', enum: ['server', 'gateway'] },
          hostname: { type: 'string', maxLength: 63 },
        },
      },
    },
  }, async (req, reply) => {
    await connectTailscale(req, Number(req.params.vmid), req.body);
    return reply.code(202).send({ started: true });
  });

  app.delete('/api/vms/:vmid/tailscale', async (req) => disconnectTailscale(req, Number(req.params.vmid)));

  // Detail view
  app.get('/api/vms/:vmid', async (req) => {
    const { row, guest, path } = await usableGuest(req);
    const [status, cfg] = await Promise.all([
      pve.get(`${path}/status/current`),
      pve.get(`${path}/config`),
    ]);
    const ostype = guest.type === 'lxc' ? cfg.ostype : systemType(cfg);
    if (ostype && ostype !== row.ostype) saveOstype.run(ostype, row.vmid);
    row.ostype = ostype ?? row.ostype;

    const ips = status.status !== 'running' ? null
      : guest.type === 'lxc' ? await containerIps(path)
        : status.agent ? await guestIps(path) : null;

    // CPU/memory changes that wait for a restart by Proxmox
    let pendingSize = null;
    if (status.status === 'running' && guest.type === 'qemu') {
      const pending = await pve.get(`${path}/pending`).catch(() => []);
      const p = Object.fromEntries(pending.filter((e) => e.pending !== undefined).map((e) => [e.key, e.pending]));
      if (p.cores !== undefined || p.memory !== undefined || p.sockets !== undefined) {
        pendingSize = {
          cores: (Number(p.cores ?? cfg.cores) || 1) * (Number(p.sockets ?? cfg.sockets) || 1),
          memoryMb: Number(p.memory ?? cfg.memory) || null,
        };
      }
    }

    return {
      ...summarize(row, { ...guest, ...status, maxcpu: status.cpus ?? guest.maxcpu }),
      os: cfg.ostype ?? null,          // raw Proxmox ostype, e.g. "win11", "l26"
      osFamily: osOf(row, ostype),  // 'windows' | 'linux' | null
      // for the reinstall form: current image and disk size
      templateId: row.spec ? JSON.parse(row.spec).template ?? null : null,
      diskGb: (() => { const k = bootDiskKey(cfg); return k ? Math.ceil(diskSizeGb(cfg[k])) : null; })(),
      // What the server runs with now (config would show pending values)
      memoryMb: status.status === 'running' && status.maxmem ? Math.round(status.maxmem / 2 ** 20) : (Number(cfg.memory) || null),
      cores: status.status === 'running' && status.cpus ? status.cpus : (Number(cfg.cores) || 1) * (Number(cfg.sockets) || 1),
      ipconfig: cfg.ipconfig0 ?? cfg.net0 ?? null,
      ips: fixedIps(cfg) ?? ips,
      systems: isCustom(cfg) || row.owner_email ? null : SYSTEMS,
      members: row.owner_email ? null : membersOf.all(row.vmid).map((m) => m.email),
      links: row.owner_email ? null : linksOf(row.vmid),
      pendingSize,
      resizable: !row.owner_email && (!!row.created_by_customer || !isCustom(cfg)),
      deletable: !row.owner_email && (!!row.created_by_customer || !isCustom(cfg)),
      sizeRefused: row.resize === 'full',
      netin: status.netin ?? 0,
      netout: status.netout ?? 0,
    };
  });

  // TekitUp: the name in the panel only. provision-fr-mlh1 knows the server by its name in Proxmox.
  app.patch('/api/vms/:vmid', {
    schema: {
      body: { type: 'object', required: ['name'], additionalProperties: false, properties: { name: { type: 'string', maxLength: 40 } } },
    },
  }, async (req) => {
    const { row } = await ownedGuest(req);
    const name = req.body.name.replace(/\s+/g, ' ').trim();
    rename.run(name || null, row.vmid);
    audit(req, row.vmid, 'server_renamed', { name });
    return { name };
  });

  // TekitUp: share a server with someone else
  app.post('/api/vms/:vmid/members', {
    config: { rateLimit: { max: 20, timeWindow: '1 hour' } },
    schema: {
      body: {
        type: 'object',
        required: ['email'],
        additionalProperties: false,
        properties: { email: { type: 'string', format: 'email', maxLength: 254 } },
      },
    },
  }, async (req, reply) => {
    const row = ownedByUser.get(vmidOf(req), req.account.id);
    if (!row) throw notFound();
    await unlessSuspended(row);
    const email = req.body.email.toLowerCase();
    if (email === req.account.email.toLowerCase()) return reply.code(400).send({ error: 'This server is already yours' });
    if (membersOf.all(row.vmid).length >= MAX_MEMBERS) {
      return reply.code(409).send({ error: `A server can be shared with ${MAX_MEMBERS} people. Remove someone first.` });
    }
    db.prepare('INSERT OR IGNORE INTO vm_members (vmid, email) VALUES (?, ?)').run(row.vmid, email);
    audit(req, row.vmid, 'share_add', { email });
    return { members: membersOf.all(row.vmid).map((m) => m.email) };
  });

  // The owner removes anybody, the others only themselves.
  app.delete('/api/vms/:vmid/members/:email', async (req) => {
    const row = usableByUser.get(req.account.id, vmidOf(req));
    const { email } = req.params;
    if (!row || (row.owner_email && email.toLowerCase() !== req.account.email.toLowerCase())) throw notFound();
    await unlessSuspended(row);
    db.prepare('DELETE FROM vm_members WHERE vmid = ? AND email = ?').run(row.vmid, email);
    closeConsole(row.vmid, email);
    audit(req, row.vmid, 'share_remove', { email });
    return { members: row.owner_email ? null : membersOf.all(row.vmid).map((m) => m.email) };
  });

  // TekitUp: ask to connect a server to another one, or accept what the other one asked
  app.post('/api/vms/:vmid/links', {
    config: { rateLimit: { max: 20, timeWindow: '1 hour' } },
    schema: {
      body: {
        type: 'object',
        required: ['vmid'],
        additionalProperties: false,
        properties: { vmid: { type: 'integer', minimum: 100 } },
      },
    },
  }, async (req, reply) => {
    const row = ownedByUser.get(vmidOf(req), req.account.id);
    if (!row) throw notFound();
    await unlessSuspended(row);
    const other = req.body.vmid;
    if (other === row.vmid) return reply.code(400).send({ error: 'This is the number of this server. Type the number of the other one.' });
    if (!db.prepare('SELECT 1 FROM vms WHERE vmid = ?').get(other)) return reply.code(404).send({ error: 'No server has this number' });
    const links = linksOf(row.vmid);
    const known = links.find((l) => l.vmid === other);
    if (!known || known.state === 'received') {
      const mine = !!ownedByUser.get(other, req.account.id);
      // Requests from others don't count: nobody can fill the list of someone else.
      // Nor do their own servers, which are connected to each other when they are made.
      if (!mine && links.filter((l) => l.state !== 'received' && l.owner !== req.account.email).length >= MAX_LINKS) {
        return reply.code(409).send({ error: `A server can be connected to ${MAX_LINKS} servers of other people. Remove one first.` });
      }
      if (known) {
        db.prepare('UPDATE vm_links SET accepted = 1 WHERE asker = ? AND other = ?').run(other, row.vmid);
      } else {
        db.prepare('INSERT INTO vm_links (asker, other, accepted) VALUES (?, ?, ?)').run(row.vmid, other, mine ? 1 : 0);
      }
      audit(req, row.vmid, known ? 'link_accept' : 'link_ask', { other });
    }
    return { links: linksOf(row.vmid) };
  });

  // Either side ends it: cancel, refuse or disconnect.
  app.delete('/api/vms/:vmid/links/:other', async (req) => {
    const row = ownedByUser.get(vmidOf(req), req.account.id);
    if (!row) throw notFound();
    await unlessSuspended(row);
    const other = Number(req.params.other);
    if (db.prepare('DELETE FROM vm_links WHERE (asker = ?1 AND other = ?2) OR (asker = ?2 AND other = ?1)').run(row.vmid, other).changes) {
      audit(req, row.vmid, 'link_remove', { other });
    }
    return { links: linksOf(row.vmid) };
  });

  // Power actions
  app.post('/api/vms/:vmid/power/:action', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const { row, guest, path } = await usableGuest(req);
    const { action } = req.params;
    if (!POWER_ACTIONS[guest.type].includes(action)) {
      return reply.code(400).send({ error: `Unsupported action "${action}"` });
    }
    if (row.expired_at && ['start', 'reboot'].includes(action)) {
      return reply.code(403).send({ error: 'This server has expired. Extend it to use it again.' });
    }
    const upid = await pve.post(`${path}/status/${action}`);
    return recordTask(req, guest, upid, `power_${action}`);
  });

  // Usage graphs
  app.get('/api/vms/:vmid/rrd', async (req, reply) => {
    const { path } = await usableGuest(req);
    const timeframe = req.query.timeframe ?? 'hour';
    if (!TIMEFRAMES.includes(timeframe)) {
      return reply.code(400).send({ error: 'timeframe must be hour, day, week or month' });
    }
    const data = await pve.get(`${path}/rrddata`, { timeframe, cf: 'AVERAGE' });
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
  });

  // Snapshots
  app.get('/api/vms/:vmid/snapshots', async (req) => {
    const { path } = await ownedGuest(req);
    const list = await pve.get(`${path}/snapshot`);
    return list
      .filter((s) => s.name !== 'current')
      .map((s) => ({
        name: s.name,
        description: s.description ?? '',
        time: s.snaptime ?? null,
        includesRam: !!s.vmstate,
      }))
      .sort((a, b) => (b.time ?? 0) - (a.time ?? 0));
  });

  app.post('/api/vms/:vmid/snapshots', {
    config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string', maxLength: 40 },
          description: { type: 'string', maxLength: 200 },
          includeRam: { type: 'boolean' },
        },
      },
    },
  }, async (req, reply) => {
    const { guest, path } = await ownedGuest(req);
    const { name, description = '', includeRam = false } = req.body;
    if (!SNAPSHOT_NAME.test(name)) {
      return reply.code(400).send({
        error: 'Snapshot names start with a letter and use only letters, numbers, - and _ (2–40 characters)',
      });
    }
    const existing = (await pve.get(`${path}/snapshot`)).filter((s) => s.name !== 'current');
    if (existing.length >= config.limits.maxSnapshots) {
      return reply.code(409).send({
        error: `Your plan allows ${config.limits.maxSnapshots} snapshots. Delete one to create another.`,
      });
    }
    // Saving RAM (vmstate) only exists for VMs and needs a running VM. It also
    // skips the guest-agent filesystem freeze, which can hang on some guests
    // (e.g. Windows VSS). The state file uses disk space equal to the used RAM.
    const params = { snapname: name, description };
    if (includeRam) {
      // Live status, not the few-seconds cache: the server may have just been started.
      const live = guest.type === 'qemu' ? (await pve.get(`${path}/status/current`)).status : null;
      if (live !== 'running') {
        return reply.code(400).send({ error: 'RAM can only be included for a running VM' });
      }
      params.vmstate = 1;
    }
    const upid = await pve.post(`${path}/snapshot`, params);
    return recordTask(req, guest, upid, 'snapshot_create');
  });

  app.post('/api/vms/:vmid/snapshots/:name/rollback', async (req, reply) => {
    const { guest, path } = await ownedGuest(req);
    if (!SNAPSHOT_NAME.test(req.params.name)) return reply.code(400).send({ error: 'Invalid snapshot name' });
    if (guest.type === 'qemu') {
      // TekitUp: a snapshot brings back the size that the server had then, which may be more than the quota leaves now.
      const [cfg, then] = await Promise.all([pve.get(`${path}/config`), pve.get(`${path}/snapshot/${req.params.name}/config`)]);
      await checkQuota(req.account, sizeOf(then), { ...sizeOf(cfg), ...countedSize(cfg, guest) });
    }
    const upid = await pve.post(`${path}/snapshot/${req.params.name}/rollback`);
    return recordTask(req, guest, upid, 'snapshot_rollback');
  });

  app.delete('/api/vms/:vmid/snapshots/:name', async (req, reply) => {
    const { guest, path } = await ownedGuest(req);
    if (!SNAPSHOT_NAME.test(req.params.name)) return reply.code(400).send({ error: 'Invalid snapshot name' });
    const upid = await pve.del(`${path}/snapshot/${req.params.name}`);
    return recordTask(req, guest, upid, 'snapshot_delete');
  });

  // Task progress — only for tasks this user started through the panel
  app.get('/api/tasks/:upid', async (req) => {
    const task = findTask.get(req.params.upid, req.account.id);
    if (!task) throw notFound();
    const status = await pve.get(
      `/nodes/${encodeURIComponent(task.node)}/tasks/${encodeURIComponent(task.upid)}/status`
    );
    return {
      done: status.status === 'stopped',
      ok: status.status === 'stopped' ? status.exitstatus === 'OK' : null,
      message: status.exitstatus ?? null,
      action: task.action,
    };
  });
}
