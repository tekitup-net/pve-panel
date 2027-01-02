import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

fs.mkdirSync(path.dirname(path.resolve(config.dbPath)), { recursive: true });

// Node's built-in SQLite: no native build step needed on any platform.
export const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

/** One row, or every row, of a query: SQLite does not say what a row holds, the caller does. */
export const one = <T>(sql: string, ...values: SQLInputValue[]) => db.prepare(sql).get(...values) as T | undefined;
export const all = <T>(sql: string, ...values: SQLInputValue[]) => db.prepare(sql).all(...values) as T[];

/** A row of the table users: the columns that the code in TypeScript reads. SQLite has no booleans: 0 or 1. */
export interface User {
  id: number;
  email: string;
  password_hash: string;
  is_admin: number;
  max_servers: number;
  max_cores: number;
  max_memory_mb: number;
  max_disk_gb: number;
  max_runners: number;
  deleting: number;
  totp_secret: string | null;
  totp_pending: string | null;
  totp_enabled: number;
  totp_required: number;
  session_no: number;
  totp_last_step: number | null;
  recovery_codes: string | null;
  oidc_issuer: string | null;
  oidc_subject: string | null;
  password_set: number;
  invite_token_hash: string | null;
  invite_expires: string | null;
  invited_at: string | null;
  webauthn_user_id: string | null;
}

/** A row of the table vms, in the same way. */
export interface Vm {
  vmid: number;
  user_id: number;
  label: string | null;
  state: 'ready' | 'creating' | 'failed' | 'deleting';
  remove: number;
  suspended: number;
}

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY,
    email         TEXT UNIQUE NOT NULL COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    is_admin      INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Which customer owns which guest. This table is the source of truth
  -- for every permission check in the panel.
  CREATE TABLE IF NOT EXISTS vms (
    vmid    INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type    TEXT NOT NULL DEFAULT 'qemu' CHECK (type IN ('qemu', 'lxc')),
    label   TEXT
  );

  -- Tasks started through the panel, so users can only poll their own.
  CREATE TABLE IF NOT EXISTS tasks (
    upid       TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    vmid       INTEGER NOT NULL,
    node       TEXT NOT NULL,
    action     TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS audit_log (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER,
    vmid       INTEGER,
    action     TEXT NOT NULL,
    detail     TEXT,
    ip         TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// ---- Migrations for existing databases -----------------------------------
function addColumn(table: string, column: string, definition: string) {
  const columns = all<{ name: string }>(`PRAGMA table_info(${table})`).map((c) => c.name);
  if (columns.includes(column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  return true;
}

// Self-service server creation (off unless an admin enables it per customer)
addColumn('users', 'can_create', 'INTEGER NOT NULL DEFAULT 0');
// The number that the sessions of a person carry. One more, and they are all over: signing out, a new password, a
// second factor that an admin removed.
addColumn('users', 'session_no', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'max_servers', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'max_cores', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'max_memory_mb', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'max_disk_gb', 'INTEGER NOT NULL DEFAULT 0');

// ready | creating | failed | deleting
addColumn('vms', 'state', "TEXT NOT NULL DEFAULT 'ready'");
addColumn('vms', 'error', 'TEXT');
addColumn('vms', 'created_by_customer', 'INTEGER NOT NULL DEFAULT 0');
addColumn('vms', 'spec', 'TEXT'); // JSON: requested { cores, memoryMb, diskGb }

// TekitUp: nothing reads the tables templates, networks, vpn_devices, tailscale, winupdates, backups, backup_jobs,
// backup_schedules and ct_templates any more, nor the columns of expiry. They stay: the version before still starts on this database.
// Templates customers may create servers from
db.exec(`
  CREATE TABLE IF NOT EXISTS templates (
    vmid     INTEGER PRIMARY KEY,
    label    TEXT NOT NULL,
    storage  TEXT,               -- target storage for the full clone; NULL = template's storage
    ci_user  TEXT,               -- suggested login user
    ipconfig TEXT NOT NULL DEFAULT 'ip=dhcp'
  );
`);

// How a template is prepared after cloning: cloud-init (Linux) or guest agent (Windows)
addColumn('templates', 'setup', "TEXT NOT NULL DEFAULT 'cloudinit'");
// Human-readable step shown to the customer while a server is being set up
addColumn('vms', 'progress', 'TEXT');

// One private network (SDN VNet + /24) per customer. If a customer is deleted the
// row stays (user_id NULL) so the subnet isn't handed out again while servers use it.
db.exec(`
  CREATE TABLE IF NOT EXISTS networks (
    vnet       TEXT PRIMARY KEY,
    user_id    INTEGER UNIQUE REFERENCES users(id) ON DELETE SET NULL,
    idx        INTEGER UNIQUE NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// VPN devices. Only the public key is stored; the private key is shown once.
db.exec(`
  CREATE TABLE IF NOT EXISTS vpn_devices (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    public_key TEXT UNIQUE NOT NULL,
    host       INTEGER NOT NULL,     -- last octet of the device address
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (user_id, host)
  );
`);

// Tailscale on customer servers (the customer's own tailnet). No keys stored.
db.exec(`
  CREATE TABLE IF NOT EXISTS tailscale (
    vmid       INTEGER PRIMARY KEY REFERENCES vms(vmid) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mode       TEXT NOT NULL CHECK (mode IN ('server', 'gateway')),
    state      TEXT NOT NULL,          -- installing | connected | failed | disconnecting
    progress   TEXT,
    error      TEXT,
    hostname   TEXT,
    ts_ip      TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Two-factor authentication (TOTP). Secrets encrypted, recovery codes hashed.
addColumn('users', 'totp_secret', 'TEXT');
addColumn('users', 'totp_pending', 'TEXT');           // during enrolment, until confirmed
addColumn('users', 'totp_enabled', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'totp_required', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'totp_last_step', 'INTEGER');      // last used time step (no replay)
addColumn('users', 'recovery_codes', 'TEXT');         // JSON array of SHA-256 hashes

// Single sign-on: the account is linked to the provider's stable identity
// (issuer + subject), not to the email address, which can change.
addColumn('users', 'oidc_issuer', 'TEXT');
addColumn('users', 'oidc_subject', 'TEXT');
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS users_oidc_identity
  ON users (oidc_issuer, oidc_subject) WHERE oidc_subject IS NOT NULL`);

// Deleting a customer is a background job (servers, VPN, network, then the account)
addColumn('users', 'deleting', 'INTEGER NOT NULL DEFAULT 0');
// TekitUp: how a request travels. The panel only writes what a person asks. provision-fr-mlh1 reads it over SSH
// (provisioning.py in tiu-nix-config), does it in Proxmox, then writes the answer. All of it is in these columns:
//   users.os        NULL: nothing asked. '': provision-fr-mlh1 offers a server, the person sees the form.
//                   'debian-13': the system they chose, the server is being made. 'full': there was no room for it,
//                   the form again. 'refused': not in the list of students of provision-fr-mlh1, the person is told.
//                   NULL again once the server is in "vms".
//   users.vm_size   "cores MB GB" chosen with the system, for that server.
//   users.ssh_keys  the public keys for the next system, one per line.
//   vms.reinstall   the system asked for this server, until it is made again.
//   vms.setup       when a new system started (Unix time), until cloud-init is done with it.
//   vms.resize      "cores MB GB" asked for this server, until it is done. 'full': there was no room for this size.
//   vms.remove      1: the owner asked to delete it. The row goes away when it is done.
//   vms.rescue      'asked': the owner wants it started on the rescue system. 'on': it runs on it.
//                   'leaving': the owner wants it on its own disk again. NULL once it is.
//   vms.suspended   1: an admin suspended it, for an abuse report. Its owner can do nothing with it, at once.
//                   provision-fr-mlh1 stops it and gives it the tag "seizure". Stays 1 until the admin lifts it here,
//                   and the tag stays until they remove it in Proxmox: the panel alone cannot give a server back.
//   vm_links        accepted: both owners want it. open: the firewall lets them through.
// One at a time for each person, a new server or a new size: CREATING and RESIZING in vms/requests.service.ts.
addColumn('users', 'os', 'TEXT');
// TekitUp: CI runners, see runners/. vmid and address: set by provision-fr-mlh1 when the VM exists.
// state: asked, starting, online, failed, deleting. token: from the forge, erased as soon as the runner has used it.
// 0: the service is not open for this person. An admin opens it under Limits.
addColumn('users', 'max_runners', 'INTEGER NOT NULL DEFAULT 0');
db.exec(`CREATE TABLE IF NOT EXISTS runners (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  forge TEXT NOT NULL, url TEXT NOT NULL, token TEXT,
  vmid INTEGER, address TEXT,
  state TEXT NOT NULL DEFAULT 'asked', error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
// uuid: a recent Forgejo gives one with the token. labels: what the jobs ask for with runs-on, the choice of the person.
addColumn('runners', 'uuid', 'TEXT');
addColumn('runners', 'labels', 'TEXT');
// TekitUp: websites, see sites/. A name leads to the IPv6 address that its server had when the name was made.
db.exec(`CREATE TABLE IF NOT EXISTS sites (
  name TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  vmid INTEGER NOT NULL REFERENCES vms(vmid) ON DELETE CASCADE,
  address TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
// TekitUp: ports, see ports/. A port of the gateway leads to a port of the IPv6 address that its server had then.
db.exec(`CREATE TABLE IF NOT EXISTS ports (
  port INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  vmid INTEGER NOT NULL REFERENCES vms(vmid) ON DELETE CASCADE,
  target INTEGER NOT NULL,
  address TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
addColumn('ports', 'proto', "TEXT NOT NULL DEFAULT 'tcp'"); // tcp, udp, or both on the same port
// TekitUp: support requests, see tickets/. vmid: the server it is about, a plain number so that the request
// outlives the server. staff: 1 for an answer of ours, whose author the person is not told.
db.exec(`CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  vmid INTEGER,
  subject TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closed_at TEXT
);
CREATE TABLE IF NOT EXISTS ticket_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  staff INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
// The last message that the person saw, for the number in the menu: an answer of ours after it is unread.
addColumn('tickets', 'read_id', 'INTEGER NOT NULL DEFAULT 0');
// What the request is about, as the person chose it: see Category in tickets/tickets.types.ts.
addColumn('tickets', 'category', "TEXT NOT NULL DEFAULT 'other'");
// TekitUp: the list of members, kept in the Members tab. provision-fr-mlh1 reads it and makes servers for these people only.
db.exec('CREATE TABLE IF NOT EXISTS students (email TEXT PRIMARY KEY, added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');
addColumn('vms', 'reinstall', 'TEXT');
addColumn('users', 'ssh_keys', 'TEXT');
addColumn('users', 'vm_size', 'TEXT');
addColumn('vms', 'suspended', 'INTEGER NOT NULL DEFAULT 0');
// TekitUp: the usage rules that this person accepted: RULES in vms/servers.service.ts. NULL: none yet.
addColumn('users', 'rules', 'TEXT');
addColumn('users', 'deletion_error', 'TEXT');
addColumn('users', 'lang', 'TEXT'); // TekitUp: 'fr' for who reads the panel in French: our emails follow

// Proxmox OS type of each server (e.g. "win11", "l26"), remembered so lists and
// the network map can show the right OS glyph without reading every config.
addColumn('vms', 'ostype', 'TEXT');

// Settings changed in the admin interface (e.g. email), as JSON per key
db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Invitations: the user sets their own password through a one-time link.
// Only a SHA-256 hash of the token is stored.
addColumn('users', 'password_set', 'INTEGER NOT NULL DEFAULT 1');
addColumn('users', 'invite_token_hash', 'TEXT');
addColumn('users', 'invite_expires', 'TEXT');
addColumn('users', 'invited_at', 'TEXT');

// Passkeys (WebAuthn). The public key is stored, never a secret. The user handle
// stored in passkeys is a random value per account, not the email address.
addColumn('users', 'webauthn_user_id', 'TEXT');
db.exec(`
  CREATE TABLE IF NOT EXISTS passkeys (
    id           TEXT PRIMARY KEY,                 -- credential ID (base64url)
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    rp_id        TEXT NOT NULL,                    -- domain it belongs to
    public_key   TEXT NOT NULL,                    -- COSE public key (base64url)
    counter      INTEGER NOT NULL DEFAULT 0,
    transports   TEXT,                             -- JSON array
    device_type  TEXT,                             -- singleDevice | multiDevice (synced)
    backed_up    INTEGER NOT NULL DEFAULT 0,
    name         TEXT NOT NULL,
    created_at   TEXT NOT NULL DEFAULT (datetime('now')),
    last_used_at TEXT
  );
  CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys(user_id);
`);

// Expiry (opt-in per customer): servers are reminded, stopped at expiry, kept for
// a grace period, then deleted (customer-created servers only).
addColumn('users', 'expiry_mode', 'TEXT');                 // NULL | after_creation | fixed_date
addColumn('users', 'expiry_days', 'INTEGER');              // for after_creation
addColumn('users', 'expiry_date', 'TEXT');                 // YYYY-MM-DD, for fixed_date
addColumn('users', 'expiry_self_extend', 'INTEGER NOT NULL DEFAULT 0');
addColumn('vms', 'expires_at', 'TEXT');                    // ISO time, NULL = never
addColumn('vms', 'expiry_set_at', 'TEXT');                 // when the date was set (for reminders)
addColumn('vms', 'expiry_manual', 'INTEGER NOT NULL DEFAULT 0'); // set by hand, not by the customer rule
addColumn('vms', 'expired_at', 'TEXT');                    // stopped by expiry; grace period runs from here
addColumn('vms', 'expiry_notified', 'TEXT');               // JSON: emails already sent
addColumn('vms', 'self_extended', 'INTEGER NOT NULL DEFAULT 0');

// Windows updates started through the panel (one row per run)
db.exec(`
  CREATE TABLE IF NOT EXISTS winupdates (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    vmid         INTEGER NOT NULL REFERENCES vms(vmid) ON DELETE CASCADE,
    user_id      INTEGER NOT NULL,
    run_id       TEXT NOT NULL,
    scope        TEXT NOT NULL,
    auto_restart INTEGER NOT NULL DEFAULT 1,
    snapshot     TEXT,
    state        TEXT NOT NULL,
    status_json  TEXT,
    error        TEXT,
    started_at   TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at  TEXT
  );
  CREATE INDEX IF NOT EXISTS winupdates_vm ON winupdates(vmid);
`);

// Backups (Proxmox Backup Server through the Proxmox VE API).
// assigned_at: since when the server belongs to its current customer. Customers
// only see backups made after it, so a reused VMID or a reassigned server never
// shows the previous owner's backups. Kept current by triggers on every insert
// and owner change (admin interface, CLI, self-service creation).
addColumn('vms', 'assigned_at', 'TEXT');
addColumn('vms', 'setup', 'INTEGER'); // TekitUp: see "how a request travels"
addColumn('vms', 'rescue', 'TEXT'); // TekitUp: the same
addColumn('vms', 'disk_told', 'INTEGER NOT NULL DEFAULT 0'); // TekitUp: the owner was told that the disk is nearly full
// TekitUp: who else may use a server. By address, so that someone who never signed in can be invited.
db.exec(`
  CREATE TABLE IF NOT EXISTS vm_members (
    vmid  INTEGER NOT NULL REFERENCES vms(vmid) ON DELETE CASCADE,
    email TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY (vmid, email)
  );
  CREATE TRIGGER IF NOT EXISTS vm_members_of_owner AFTER UPDATE OF user_id ON vms WHEN NEW.user_id IS NOT OLD.user_id
  BEGIN DELETE FROM vm_members WHERE vmid = NEW.vmid; END;

  -- TekitUp: servers that may talk to each other. provision-fr-mlh1 changes the firewall, then says "open".
  CREATE TABLE IF NOT EXISTS vm_links (
    asker    INTEGER NOT NULL REFERENCES vms(vmid) ON DELETE CASCADE,
    other    INTEGER NOT NULL REFERENCES vms(vmid) ON DELETE CASCADE,
    accepted INTEGER NOT NULL DEFAULT 0,
    open     INTEGER NOT NULL DEFAULT 0,
    CHECK (asker != other)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS vm_links_pair ON vm_links(min(asker, other), max(asker, other));
  CREATE TRIGGER IF NOT EXISTS vm_links_of_owner AFTER UPDATE OF user_id ON vms WHEN NEW.user_id IS NOT OLD.user_id
  BEGIN DELETE FROM vm_links WHERE NEW.vmid IN (asker, other); END;
  -- Its names and its ports too: they were asked by the person who had it, and count in their number.
  CREATE TRIGGER IF NOT EXISTS sites_ports_of_owner AFTER UPDATE OF user_id ON vms WHEN NEW.user_id IS NOT OLD.user_id
  BEGIN DELETE FROM sites WHERE vmid = NEW.vmid; DELETE FROM ports WHERE vmid = NEW.vmid; END;
`);
addColumn('vms', 'remove', 'INTEGER NOT NULL DEFAULT 0'); // TekitUp: see "how a request travels", as "resize" below
// Of a new account. How many servers is not a choice: the size of all of them together is. The 5 are MAX_SERVERS in provision.py.
const QUOTA = { servers: 5, cores: 4, memoryMb: 8192, diskGb: 80 };
// Before the quotas, how many servers a person could have: 1 before this column existed.
const hadCount = one("SELECT 1 FROM pragma_table_info('users') WHERE name = 'vm_count'");
db.exec('BEGIN IMMEDIATE');
if (addColumn('vms', 'resize', 'TEXT')) {
  // The first start with quotas. Nobody has less than what an admin gave them before.
  const give = db.prepare('UPDATE users SET max_cores = ?, max_memory_mb = ?, max_disk_gb = ? WHERE id = ?');
  for (const u of all<{ id: number; vm_size: string | null }>('SELECT id, vm_size FROM users WHERE NOT can_create')) {
    const [cores, memoryMb, diskGb] = (u.vm_size ?? '0 0 0').split(' ').map(Number);
    give.run(Math.max(QUOTA.cores, cores), Math.max(QUOTA.memoryMb, memoryMb), Math.max(QUOTA.diskGb, diskGb), u.id);
  }
  // The system of the server they have would now make a second one that nobody asked for.
  db.exec(`UPDATE users SET os = NULL WHERE (SELECT COUNT(*) FROM vms WHERE user_id = users.id) >= ${hadCount ? 'vm_count' : 1}`);
}
db.exec('COMMIT');
if (hadCount) db.exec('ALTER TABLE users DROP COLUMN vm_count');
db.exec(`
  UPDATE users SET max_servers = ${QUOTA.servers} WHERE NOT can_create;
  DROP TRIGGER IF EXISTS users_quota;
  CREATE TRIGGER users_quota AFTER INSERT ON users WHEN NEW.max_servers = 0
  BEGIN UPDATE users SET max_servers = ${QUOTA.servers}, max_cores = ${QUOTA.cores}, max_memory_mb = ${QUOTA.memoryMb}, max_disk_gb = ${QUOTA.diskGb}
    WHERE id = NEW.id; END;
`);
addColumn('users', 'max_backups', 'INTEGER');               // per server; NULL = default from the settings
db.exec(`
  UPDATE vms SET assigned_at = COALESCE(
    (SELECT strftime('%Y-%m-%dT%H:%M:%SZ', MAX(a.created_at)) FROM audit_log a
      WHERE a.vmid = vms.vmid AND a.action IN ('server_create_started', 'admin_vm_assign')),
    strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
  WHERE assigned_at IS NULL;
  CREATE TRIGGER IF NOT EXISTS vms_assigned_on_insert AFTER INSERT ON vms WHEN NEW.assigned_at IS NULL
  BEGIN UPDATE vms SET assigned_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE vmid = NEW.vmid; END;
  CREATE TRIGGER IF NOT EXISTS vms_assigned_on_owner AFTER UPDATE OF user_id ON vms WHEN NEW.user_id IS NOT OLD.user_id
  BEGIN UPDATE vms SET assigned_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE vmid = NEW.vmid; END;

  -- Backups made through the panel (customers may delete these; schedules rotate them)
  CREATE TABLE IF NOT EXISTS backups (
    volid      TEXT PRIMARY KEY,                 -- e.g. pbs:backup/vm/101/2026-10-30T19:00:00Z
    vmid       INTEGER NOT NULL,
    user_id    INTEGER NOT NULL,
    storage    TEXT NOT NULL,
    kind       TEXT NOT NULL,                    -- manual | scheduled | before-restore
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
  );
  CREATE INDEX IF NOT EXISTS backups_vm ON backups(vmid);

  -- Backup and restore runs (queued, run in the background, resumed after a restart)
  CREATE TABLE IF NOT EXISTS backup_jobs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    vmid        INTEGER NOT NULL,
    user_id     INTEGER NOT NULL,
    action      TEXT NOT NULL,                   -- backup | restore
    kind        TEXT,                            -- for backups: manual | scheduled
    options     TEXT,                            -- JSON (restore: volid, backupFirst, start)
    state       TEXT NOT NULL,                   -- queued | running | done | failed
    step        TEXT,                            -- shown to the customer
    upid        TEXT,
    node        TEXT,
    volid       TEXT,
    error       TEXT,
    started_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    finished_at TEXT
  );
  CREATE INDEX IF NOT EXISTS backup_jobs_vm ON backup_jobs(vmid);

  -- Automatic backups per server (times in UTC; the browser converts)
  CREATE TABLE IF NOT EXISTS backup_schedules (
    vmid        INTEGER PRIMARY KEY REFERENCES vms(vmid) ON DELETE CASCADE,
    user_id     INTEGER NOT NULL,
    frequency   TEXT NOT NULL,                   -- daily | weekly
    weekday     INTEGER,                         -- 0 = Sunday (UTC), weekly only
    hour        INTEGER NOT NULL,
    minute      INTEGER NOT NULL,
    keep        INTEGER NOT NULL,
    next_run_at TEXT NOT NULL,
    last_run_at TEXT,
    last_error  TEXT
  );
`);

// Container images (LXC templates, e.g. local:vztmpl/debian-13-standard_….tar.zst)
// customers can create containers from. A file on a node-local storage exists
// per node, so the node is part of the key.
db.exec(`
  CREATE TABLE IF NOT EXISTS ct_templates (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    volid       TEXT NOT NULL,
    node        TEXT NOT NULL,
    label       TEXT NOT NULL,
    storage     TEXT NOT NULL,                  -- where the container's disk is created
    min_disk_gb INTEGER NOT NULL DEFAULT 4,
    bridge      TEXT NOT NULL DEFAULT 'vmbr0',  -- used when customer networks are off
    nesting     INTEGER NOT NULL DEFAULT 1,     -- needed by systemd in current distributions
    UNIQUE (volid, node)
  );
`);

// The deletion of a customer does not survive a restart; don't leave the account stuck forever.
db.exec(`
  UPDATE users SET deletion_error = 'Interrupted because the panel restarted. Retry to continue.'
  WHERE deleting = 1 AND deletion_error IS NULL;
`);

const insertAudit = db.prepare(
  'INSERT INTO audit_log (user_id, vmid, action, detail, ip) VALUES (?, ?, ?, ?, ?)'
);

/** Who did something, for the activity log: a request, or anything that says whose account and from which address. */
export interface Actor { account?: { id: number } | null; ip: string }

export function audit(req: Actor, vmid: number | null | undefined, action: string, detail: object | null = null) {
  insertAudit.run(
    req.account?.id ?? null,
    vmid ?? null,
    action,
    detail ? JSON.stringify(detail) : null,
    req.ip
  );
}

// TekitUp: what French law asks of a host (article L. 34-1, II bis, of the "code des postes et des communications
// électroniques"): where a connection came from for one year, who somebody was for five years after the account
// ended. The line of the deletion of an account carries its address, so five years for every line is enough.
export function purgeAudit() {
  db.exec(`UPDATE audit_log SET ip = NULL WHERE ip IS NOT NULL AND created_at < datetime('now', '-1 year');
           DELETE FROM audit_log WHERE created_at < datetime('now', '-5 years')`);
}

// TekitUp: a support request and its messages go one year after it was closed. An open one stays.
export function purgeTickets() {
  db.exec("DELETE FROM tickets WHERE state = 'closed' AND closed_at < datetime('now', '-1 year')");
}
const purge = () => { purgeAudit(); purgeTickets(); };
purge();
setInterval(purge, 24 * 3600_000).unref();
