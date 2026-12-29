import bcrypt from 'bcryptjs';
import { db, audit } from '../db.js';
import { pve, clusterGuests, locateGuest, locateTemplate, invalidateGuestCache, guestPath } from '../pve.js';
import { startCustomerDeletion, deletionPlan, destroyServer, isProtected } from '../cleanup.js';
import { tailscaleOverview } from '../tailscale.js';
import { SCHEMES, currentNotice, currentScheme, setNotice, setScheme } from '../appearance.js';
import { updatesEnabled, setUpdatesEnabled } from '../winupdate.js';
import * as totp from '../totp.js';
import { deleteAllPasskeys } from '../passkeys.js';
import {
  expirySettings, saveExpirySettings, applyCustomerRule, setServerExpiry, extendServer, expiryInfo, runExpiry,
} from '../expiry.js';
import { versionInfo, updateStatus } from '../version.js';
import {
  GROUPS, runSetupCheck, lastSetupCheck, setupCheckSettings, saveSetupCheckSettings,
} from '../setupcheck.js';
import {
  emailSettings, emailConfigured, saveEmailSettings, deleteEmailSettings, sendMail, testMessage,
} from '../mail.js';
import { sendInvitation, unusablePassword, inviteState } from '../invite.js';
import { usageOf } from '../provision.js';
import { backupSettings, saveBackupSettings, backupStorages } from '../backups.js';
import { containerImages, containerStorages, forgetImageCache } from '../containers.js';
import { networkOf, allNetworks } from '../network.js';
import { adminOverview, removeDevice, syncGateway } from '../vpn.js';
import { config } from '../config.js';
import { isSuspended, isCustom } from './vms.js';
import { TICKETS, shape, write as writeTicket, setState as setTicketState } from './tickets.js';

const PASSWORD = { type: 'string', minLength: 12, maxLength: 200 };

function badRequest(reply, error) {
  return reply.code(400).send({ error });
}

/** "4 8192 64" -> { cores: 4, memoryGb: 8, diskGb: 64 } */
export default async function adminRoutes(app) {
  app.addHook('preHandler', app.requireAdmin);

  // ---- Users ------------------------------------------------------------

  app.get('/api/admin/users', async () => {
    const users = db.prepare(`
      SELECT u.id, u.email, u.is_admin AS isAdmin, u.created_at AS createdAt,
             u.can_create AS canCreate, u.max_servers AS maxServers, u.max_runners AS maxRunners, u.max_cores AS maxCores,
             u.max_memory_mb AS maxMemoryMb, u.max_disk_gb AS maxDiskGb,
             u.deleting, u.deletion_error AS deletionError,
             u.os = 'refused' AND NOT EXISTS (SELECT 1 FROM students s WHERE s.email = lower(u.email)) AS notListed,
             u.totp_enabled AS totpEnabled, u.totp_required AS totpRequired,
             u.oidc_issuer AS ssoIssuer, u.oidc_subject IS NOT NULL AS ssoLinked,
             (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkeyCount,
             u.expiry_mode AS expiryMode, u.expiry_days AS expiryDays, u.expiry_date AS expiryDate,
             u.expiry_self_extend AS expirySelfExtend, u.max_backups AS maxBackups,
             u.password_set, u.invite_token_hash, u.invite_expires, u.invited_at,
             COUNT(v.vmid) AS servers
      FROM users u LEFT JOIN vms v ON v.user_id = u.id
      GROUP BY u.id ORDER BY u.email
    `).all();
    // The list of the cluster, already in memory: enough here, and no question to Proxmox for each server.
    const guests = await clusterGuests().catch(() => new Map());
    const used = new Map();
    for (const v of db.prepare('SELECT vmid, user_id FROM vms').all()) {
      const sum = used.get(v.user_id) ?? { servers: 0, cores: 0, memoryMb: 0, diskGb: 0 };
      const g = guests.get(v.vmid);
      sum.servers += 1;
      sum.cores += g?.maxcpu ?? 0;
      sum.memoryMb += Math.round((g?.maxmem ?? 0) / 2 ** 20);
      sum.diskGb += Math.round((g?.maxdisk ?? 0) / 2 ** 30);
      used.set(v.user_id, sum);
    }
    return Promise.all(users.map(async (u) => ({
      ...u,
      isAdmin: !!u.isAdmin,
      canCreate: !!u.canCreate,
      deleting: !!u.deleting,
      notListed: !!u.notListed, // TekitUp: provision-fr-mlh1 told them that they are not in the list of members
      totpEnabled: !!u.totpEnabled,
      totpRequired: !!u.totpRequired,
      ssoLinked: !!u.ssoLinked,
      invite: inviteState(u),
      password_set: undefined, invite_token_hash: undefined, invite_expires: undefined, invited_at: undefined,
      usage: u.canCreate ? await usageOf(u.id).catch(() => null) : used.get(u.id) ?? null,
      network: networkOf(u.id),
    })));
  });

  app.post('/api/admin/users', {
    schema: {
      body: {
        type: 'object',
        required: ['email'],
        properties: {
          email: { type: 'string', format: 'email', maxLength: 254 },
          password: PASSWORD,
          isAdmin: { type: 'boolean' },
          requireTotp: { type: 'boolean' },
          invite: { type: 'boolean' },
        },
      },
    },
  }, async (req, reply) => {
    const { email, password, isAdmin = false, requireTotp = false, invite = false } = req.body;
    const clean = email.trim();
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(clean)) {
      return reply.code(409).send({ error: 'A user with this email already exists' });
    }
    if (invite && !emailConfigured()) {
      return badRequest(reply, 'Email is not configured yet (Settings tab), so no invitation can be sent');
    }
    if (!invite && !password) return badRequest(reply, 'Set a password, or send an invitation email instead');

    // Invited users choose their own password through the link.
    const hash = invite ? unusablePassword() : await bcrypt.hash(password, 12);
    const { lastInsertRowid } = db.prepare(
      'INSERT INTO users (email, password_hash, is_admin, totp_required, password_set) VALUES (?, ?, ?, ?, ?)',
    ).run(clean, hash, isAdmin ? 1 : 0, requireTotp ? 1 : 0, invite ? 0 : 1);
    const id = Number(lastInsertRowid);
    audit(req, null, 'admin_user_create', { email: clean, isAdmin, requireTotp, invite });

    let inviteError = null;
    if (invite) {
      try { await sendInvitation(req, id); } catch (err) { inviteError = err.message; }
    }
    // The account exists either way; a failed invitation can be resent from the list.
    return reply.code(201).send({ id, email: clean, isAdmin, invited: invite && !inviteError, inviteError });
  });

  app.post('/api/admin/users/:id/invite', {
    config: { rateLimit: { max: 20, timeWindow: '10 minutes' } },
  }, async (req, reply) => {
    if (!emailConfigured()) return badRequest(reply, 'Email is not configured yet (Settings tab)');
    await sendInvitation(req, Number(req.params.id));
    return { sent: true };
  });

  // ---- Settings: email ----------------------------------------------------------
  app.get('/api/admin/settings/email', async () => emailSettings());

  app.put('/api/admin/settings/email', {
    schema: {
      body: {
        type: 'object',
        required: ['host', 'port', 'security', 'fromAddress', 'panelUrl'],
        additionalProperties: false,
        properties: {
          host: { type: 'string', minLength: 1, maxLength: 253, pattern: '^[A-Za-z0-9.-]+$' },
          port: { type: 'integer', minimum: 1, maximum: 65535 },
          security: { type: 'string', enum: ['tls', 'starttls', 'none'] },
          username: { type: 'string', maxLength: 254 },
          password: { type: 'string', maxLength: 500 },
          fromName: { type: 'string', maxLength: 80 },
          fromAddress: { type: 'string', format: 'email', maxLength: 254 },
          panelUrl: { type: 'string', maxLength: 300, pattern: '^https?://[^\\s/]+' },
        },
      },
    },
  }, async (req) => {
    saveEmailSettings(req.body);
    audit(req, null, 'admin_email_settings', { host: req.body.host, port: req.body.port, security: req.body.security });
    return emailSettings();
  });

  app.delete('/api/admin/settings/email', async (req, reply) => {
    deleteEmailSettings();
    audit(req, null, 'admin_email_settings_removed');
    return reply.code(204).send();
  });

  app.post('/api/admin/settings/email/test', {
    config: { rateLimit: { max: 10, timeWindow: '10 minutes' } },
    schema: { body: { type: 'object', required: ['to'], properties: { to: { type: 'string', format: 'email', maxLength: 254 } } } },
  }, async (req) => {
    await sendMail({ to: req.body.to, ...testMessage(req.body.to) });
    audit(req, null, 'admin_email_test', { to: req.body.to });
    return { sent: true };
  });

  // Reset password and/or change admin rights
  app.patch('/api/admin/users/:id', {
    schema: {
      body: {
        type: 'object',
        minProperties: 1,
        additionalProperties: false,
        properties: {
          password: PASSWORD,
          isAdmin: { type: 'boolean' },
          canCreate: { type: 'boolean' },
          maxServers: { type: 'integer', minimum: 0, maximum: 1000 },
          maxRunners: { type: 'integer', minimum: 0, maximum: 20 },
          maxCores: { type: 'integer', minimum: 0, maximum: 10000 },
          maxMemoryMb: { type: 'integer', minimum: 0, maximum: 100 * 1024 * 1024 },
          maxDiskGb: { type: 'integer', minimum: 0, maximum: 1000 * 1024 },
          totpRequired: { type: 'boolean' },
          resetTotp: { type: 'boolean', const: true },
          unlinkSso: { type: 'boolean', const: true },
          removePasskeys: { type: 'boolean', const: true },
          expiryMode: { type: ['string', 'null'], enum: ['after_creation', 'fixed_date', null] },
          expiryDays: { type: 'integer', minimum: 1, maximum: 3650 },
          expiryDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
          expirySelfExtend: { type: 'boolean' },
          maxBackups: { type: ['integer', 'null'], minimum: 0, maximum: 100 },
        },
      },
    },
  }, async (req, reply) => {
    const id = Number(req.params.id);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!user) return reply.code(404).send({ error: 'User not found' });

    const { password, isAdmin } = req.body;
    if (isAdmin === false && id === req.account.id) {
      return badRequest(reply, "You can't remove your own admin rights");
    }
    if (password) {
      const hash = await bcrypt.hash(password, 12);
      db.prepare(`UPDATE users SET password_hash = ?, password_set = 1, invite_token_hash = NULL, invite_expires = NULL
                  WHERE id = ?`).run(hash, id);
      audit(req, null, 'admin_password_reset', { email: user.email });
    }
    if (typeof isAdmin === 'boolean') {
      db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(isAdmin ? 1 : 0, id);
      audit(req, null, isAdmin ? 'admin_grant' : 'admin_revoke', { email: user.email });
    }
    if ('maxBackups' in req.body) {
      db.prepare('UPDATE users SET max_backups = ? WHERE id = ?').run(req.body.maxBackups, id);
      audit(req, null, 'admin_backup_limit', { email: user.email, maxBackups: req.body.maxBackups });
    }
    if (typeof req.body.totpRequired === 'boolean') {
      db.prepare('UPDATE users SET totp_required = ? WHERE id = ?').run(req.body.totpRequired ? 1 : 0, id);
      audit(req, null, req.body.totpRequired ? 'admin_twofa_require' : 'admin_twofa_unrequire', { email: user.email });
    }
    if ('expiryMode' in req.body || 'expirySelfExtend' in req.body) {
      const mode = 'expiryMode' in req.body ? req.body.expiryMode : user.expiry_mode;
      if (mode === 'after_creation' && !(req.body.expiryDays ?? user.expiry_days)) return badRequest(reply, 'Set the number of days');
      if (mode === 'fixed_date' && !(req.body.expiryDate ?? user.expiry_date)) return badRequest(reply, 'Set the end date');
      db.prepare(`UPDATE users SET expiry_mode = ?, expiry_days = ?, expiry_date = ?, expiry_self_extend = ? WHERE id = ?`).run(
        mode ?? null,
        mode === 'after_creation' ? (req.body.expiryDays ?? user.expiry_days) : null,
        mode === 'fixed_date' ? (req.body.expiryDate ?? user.expiry_date) : null,
        (req.body.expirySelfExtend ?? !!user.expiry_self_extend) ? 1 : 0,
        id,
      );
      applyCustomerRule(id);
      audit(req, null, 'admin_expiry_rule', { email: user.email, mode: mode ?? 'none', days: req.body.expiryDays, date: req.body.expiryDate });
    }
    if (req.body.removePasskeys) {
      const n = deleteAllPasskeys(id);   // lost device: the user signs in another way and adds new ones
      audit(req, null, 'admin_passkeys_removed', { email: user.email, count: n });
    }
    if (req.body.unlinkSso) {
      // The next single sign-on links again by verified email (or is refused).
      db.prepare('UPDATE users SET oidc_issuer = NULL, oidc_subject = NULL WHERE id = ?').run(id);
      audit(req, null, 'admin_sso_unlink', { email: user.email });
    }
    if (req.body.resetTotp) {
      // Lost phone and recovery codes: 2FA is removed; if required, the user
      // sets it up again at the next sign-in.
      totp.reset(id);
      audit(req, null, 'admin_twofa_reset', { email: user.email });
    }

    const limitFields = {
      canCreate: 'can_create', maxServers: 'max_servers', maxRunners: 'max_runners', maxCores: 'max_cores',
      maxMemoryMb: 'max_memory_mb', maxDiskGb: 'max_disk_gb',
    };
    const changed = Object.keys(limitFields).filter((k) => k in req.body);
    if (changed.length) {
      const sets = changed.map((k) => `${limitFields[k]} = ?`).join(', ');
      const values = changed.map((k) => (typeof req.body[k] === 'boolean' ? (req.body[k] ? 1 : 0) : req.body[k]));
      db.prepare(`UPDATE users SET ${sets} WHERE id = ?`).run(...values, id);
      audit(req, null, 'admin_limits', { email: user.email, ...Object.fromEntries(changed.map((k) => [k, req.body[k]])) });
    }
    return { id, email: user.email };
  });

  // TekitUp: the list of members. provision-fr-mlh1 reads it, and makes servers for these people only.
  app.get('/api/admin/students', async () => db.prepare('SELECT email, added_at AS addedAt FROM students ORDER BY email').all());

  // Many at once: one address per line, or separated by commas, semicolons or spaces.
  app.post('/api/admin/students', {
    schema: { body: { type: 'object', required: ['emails'], additionalProperties: false,
      properties: { emails: { type: 'string', maxLength: 200_000 } } } },
  }, async (req) => {
    const words = [...new Set(req.body.emails.toLowerCase().split(/[\s,;]+/).filter(Boolean))];
    // These words go into the tags and the names of Proxmox: provision-fr-mlh1 checks them the same way.
    const invalid = words.filter((word) => !/^[a-z0-9._+-]{1,64}@[a-z0-9.-]{1,64}\.[a-z]{2,24}$/.test(word));
    const add = db.prepare('INSERT OR IGNORE INTO students (email) VALUES (?)');
    let added = 0;
    db.exec('BEGIN');
    try {
      for (const word of words) if (!invalid.includes(word)) added += Number(add.run(word).changes);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    if (added) audit(req, null, 'admin_students_added', added === 1 && words.length === 1 ? { email: words[0] } : { count: added });
    return { added, known: words.length - invalid.length - added, invalid };
  });

  app.delete('/api/admin/students/:email', async (req, reply) => {
    const email = req.params.email.toLowerCase();
    if (!db.prepare('DELETE FROM students WHERE email = ?').run(email).changes) return reply.code(404).send({ error: 'Not in the list' });
    audit(req, null, 'admin_student_removed', { email });
    return reply.code(204).send();
  });

  // TekitUp: who has which website name and which port of the gateway (routes/sites.js, routes/ports.js).
  // An abuse report gives the address of the gateway, not the person: this list does.
  app.get('/api/admin/gateway', async () => ({
    domain: config.sites.domain,
    host: config.ports.host,
    sites: db.prepare('SELECT s.name, s.vmid, u.email FROM sites s JOIN users u ON u.id = s.user_id ORDER BY s.name').all(),
    ports: db.prepare('SELECT p.port, p.target, p.vmid, u.email FROM ports p JOIN users u ON u.id = p.user_id ORDER BY p.port').all(),
  }));

  // TekitUp: support requests (routes/tickets.js). The open ones first, and first of all those that wait for us.
  app.get('/api/admin/tickets', async () => db.prepare(`${TICKETS}, u.email FROM tickets t JOIN users u ON u.id = t.user_id
    ORDER BY t.state = 'closed', answered, t.updated_at DESC, t.id DESC LIMIT 500`).all().map(shape));

  const ticketOf = (req) => db.prepare(`${TICKETS}, t.user_id, u.email FROM tickets t JOIN users u ON u.id = t.user_id WHERE t.id = ?`).get(Number(req.params.id) || 0);

  app.get('/api/admin/tickets/:id', async (req, reply) => {
    const ticket = ticketOf(req);
    if (!ticket) return reply.code(404).send({ error: 'Request not found' });
    return {
      ticket: shape(ticket),
      messages: db.prepare(`SELECT m.staff, m.body, m.created_at AS createdAt, a.email AS author
        FROM ticket_messages m LEFT JOIN users a ON a.id = m.author_id WHERE m.ticket_id = ? ORDER BY m.id`).all(ticket.id).map((m) => ({ ...m, staff: !!m.staff })),
    };
  });

  app.post('/api/admin/tickets/:id/messages', {
    schema: {
      body: {
        type: 'object',
        required: ['body'],
        additionalProperties: false,
        properties: { body: { type: 'string', maxLength: 5000, pattern: '\\S' }, close: { type: 'boolean' } },
      },
    },
  }, async (req, reply) => {
    const ticket = ticketOf(req);
    if (!ticket) return reply.code(404).send({ error: 'Request not found' });
    writeTicket(req, ticket, req.body.body, true);
    if (req.body.close) setTicketState(ticket.id, 'closed');
    audit(req, ticket.vmid, 'admin_ticket_answered', { ticket: ticket.id, email: ticket.email, closed: !!req.body.close });
    return reply.code(201).send();
  });

  app.post('/api/admin/tickets/:id/state', {
    schema: { body: { type: 'object', required: ['state'], additionalProperties: false, properties: { state: { enum: ['open', 'closed'] } } } },
  }, async (req, reply) => {
    const ticket = ticketOf(req);
    if (!ticket) return reply.code(404).send({ error: 'Request not found' });
    if (ticket.state !== req.body.state) {
      setTicketState(ticket.id, req.body.state);
      audit(req, ticket.vmid, req.body.state === 'closed' ? 'admin_ticket_closed' : 'admin_ticket_reopened', { ticket: ticket.id, email: ticket.email });
    }
    return reply.code(204).send();
  });

  app.delete('/api/admin/sites/:name', async (req, reply) => {
    const gone = db.prepare('DELETE FROM sites WHERE name = ? RETURNING vmid').get(req.params.name);
    if (!gone) return reply.code(404).send({ error: 'Name not found' });
    audit(req, gone.vmid, 'admin_site_removed', { name: req.params.name });
    return reply.code(204).send();
  });

  app.delete('/api/admin/ports/:port', async (req, reply) => {
    const gone = db.prepare('DELETE FROM ports WHERE port = ? RETURNING vmid, target').get(Number(req.params.port) || 0);
    if (!gone) return reply.code(404).send({ error: 'Port not found' });
    audit(req, gone.vmid, 'admin_port_removed', { port: Number(req.params.port), target: gone.target });
    return reply.code(204).send();
  });

  // What deleting a customer would remove (shown in the confirmation dialog)
  app.get('/api/admin/users/:id/deletion-plan', async (req, reply) => {
    const id = Number(req.params.id);
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) return reply.code(404).send({ error: 'User not found' });
    return deletionPlan(id);
  });

  // Deletes the customer completely in the background: servers, VPN devices,
  // private network, account. ?keepAssigned=true only unassigns servers an
  // admin assigned (servers the customer created are always deleted).
  app.delete('/api/admin/users/:id', async (req, reply) => {
    const id = Number(req.params.id);
    if (id === req.account.id) return badRequest(reply, "You can't delete your own account");
    startCustomerDeletion(req, id, {
      keepAssigned: req.query.keepAssigned === 'true',
      keepNetwork: req.query.keepNetwork === 'true',
    });
    return reply.code(202).send({ started: true });
  });

  // ---- Server assignments ---------------------------------------------

  // Every guest in the cluster, with its current owner (if any)
  app.get('/api/admin/vms', async () => {
    const owners = new Map(
      db.prepare(`SELECT v.*, u.email FROM vms v JOIN users u ON u.id = v.user_id`)
        .all().map((r) => [r.vmid, r])
    );
    // TekitUp: the VM of a CI runner belongs to nobody here. The admin sees whose it is, and cannot give it as a server.
    const runners = new Map(db.prepare(`SELECT r.vmid, u.email, r.forge, r.url FROM runners r JOIN users u ON u.id = r.user_id WHERE r.vmid IS NOT NULL`)
      .all().map((r) => [r.vmid, { ...r }]));
    const expSettings = expirySettings();
    const guests = await clusterGuests(true);
    const list = [...guests.values()]
      .filter((g) => !g.template)
      .map((g) => {
        const o = owners.get(Number(g.vmid));
        return {
          vmid: Number(g.vmid), name: g.name ?? '', node: g.node, type: g.type, status: g.status,
          userId: o?.user_id ?? null, owner: o?.email ?? null, label: o?.label ?? null,
          state: o?.state ?? null, error: o?.error ?? null, createdByCustomer: !!o?.created_by_customer,
          expiry: o ? expiryInfo(o, expSettings) : null, expiryManual: !!o?.expiry_manual,
          suspended: !!o?.suspended, seized: isSuspended(g), runner: runners.get(Number(g.vmid)) ?? null,
        };
      });
    // Assignments whose guest no longer exists in the cluster (deleted in PVE)
    for (const [vmid, o] of owners) {
      if (!guests.has(vmid)) {
        list.push({ vmid, name: '', node: null, type: null, status: 'missing',
          userId: o.user_id, owner: o.email, label: o.label,
          state: o.state, error: o.error ?? null, createdByCustomer: !!o.created_by_customer,
          expiry: expiryInfo(o, expSettings), expiryManual: !!o.expiry_manual, suspended: !!o.suspended, seized: false });
      }
    }
    return list.sort((a, b) => a.vmid - b.vmid);
  });

  app.put('/api/admin/vms/:vmid', {
    schema: {
      body: {
        type: 'object',
        required: ['userId'],
        properties: { userId: { type: 'integer' }, label: { type: 'string', maxLength: 80 } },
      },
    },
  }, async (req, reply) => {
    const vmid = Number(req.params.vmid);
    const user = db.prepare('SELECT id, email FROM users WHERE id = ?').get(req.body.userId);
    if (!user) return badRequest(reply, 'That customer no longer exists');
    // TekitUp: it holds what lets it run the jobs of its owner.
    if (db.prepare('SELECT 1 FROM runners WHERE vmid = ?').get(vmid)) return badRequest(reply, 'This VM is a CI runner: it cannot be the server of somebody');
    const guest = await locateGuest(vmid);
    const label = req.body.label?.trim() || null;
    const previous = db.prepare('SELECT user_id FROM vms WHERE vmid = ?').get(vmid);
    db.prepare(`
      INSERT INTO vms (vmid, user_id, type, label) VALUES (?, ?, ?, ?)
      ON CONFLICT(vmid) DO UPDATE SET user_id = excluded.user_id, type = excluded.type, label = excluded.label
    `).run(vmid, user.id, guest.type, label);
    invalidateGuestCache();
    const renamedOnly = previous?.user_id === user.id;
    if (!renamedOnly) {
      db.prepare(`UPDATE vms SET expires_at = NULL, expiry_set_at = NULL, expiry_manual = 0, expired_at = NULL,
                  expiry_notified = NULL, self_extended = 0 WHERE vmid = ?`).run(vmid);
      applyCustomerRule(user.id);       // e.g. the customer's fixed end date
    }
    audit(req, vmid, renamedOnly ? 'admin_vm_rename' : 'admin_vm_assign', { email: user.email, label });
    return { vmid, userId: user.id, owner: user.email, label, type: guest.type };
  });

  // ---- Expiry ------------------------------------------------------------------
  // Set a date (ISO or YYYY-MM-DD), extend by days, or remove (expiresAt: null).
  // TekitUp: for an abuse report. The owner is blocked at once; provision-fr-mlh1 stops the server and gives it the
  // tag "seizure", which only an admin removes, in Proxmox.
  app.put('/api/admin/vms/:vmid/suspended', {
    schema: { body: { type: 'object', required: ['suspended'], additionalProperties: false, properties: { suspended: { type: 'boolean' } } } },
  }, async (req, reply) => {
    const vmid = Number(req.params.vmid);
    const { suspended } = req.body;
    // What its owner asked before is not done later, when the server is given back.
    const forget = suspended ? ', reinstall = NULL, resize = NULL, remove = 0' : '';
    if (!db.prepare(`UPDATE vms SET suspended = ?${forget} WHERE vmid = ?`).run(suspended ? 1 : 0, vmid).changes) {
      return reply.code(404).send({ error: 'This server is not assigned to a customer' });
    }
    audit(req, vmid, suspended ? 'admin_vm_suspend' : 'admin_vm_unsuspend');
    return { suspended };
  });

  app.put('/api/admin/vms/:vmid/expiry', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          expiresAt: { type: ['string', 'null'], maxLength: 40 },
          extendDays: { type: 'integer', minimum: 1, maximum: 3650 },
        },
      },
    },
  }, async (req, reply) => {
    const vmid = Number(req.params.vmid);
    const row = db.prepare('SELECT * FROM vms WHERE vmid = ?').get(vmid);
    if (!row) return reply.code(404).send({ error: 'Only servers assigned to a customer can expire' });
    if (req.body.extendDays) {
      const at = extendServer(vmid, req.body.extendDays);
      audit(req, vmid, 'server_expiry_extended', { by: 'admin', days: req.body.extendDays, expiresAt: at });
    } else if ('expiresAt' in req.body) {
      const value = req.body.expiresAt
        ? (/^\d{4}-\d{2}-\d{2}$/.test(req.body.expiresAt) ? new Date(`${req.body.expiresAt}T23:59:59`).toISOString() : req.body.expiresAt)
        : null;
      if (value && Date.parse(value) <= Date.now()) return badRequest(reply, 'Choose a date in the future');
      setServerExpiry(vmid, value);
      audit(req, vmid, value ? 'server_expiry_set' : 'server_expiry_removed', { expiresAt: value });
    } else {
      return badRequest(reply, 'Nothing to change');
    }
    const updated = db.prepare('SELECT * FROM vms WHERE vmid = ?').get(vmid);
    return { vmid, expiry: expiryInfo(updated), expiryManual: !!updated.expiry_manual };
  });

  // ---- Settings: appearance (color scheme for everyone) -----------------------
  app.get('/api/admin/settings/appearance', async () => ({ scheme: currentScheme(), schemes: SCHEMES }));

  app.put('/api/admin/settings/appearance', {
    schema: { body: { type: 'object', required: ['scheme'], additionalProperties: false, properties: { scheme: { type: 'string', maxLength: 30 } } } },
  }, async (req) => {
    const scheme = setScheme(req.body.scheme);
    audit(req, null, 'admin_appearance', { scheme });
    return { scheme, schemes: SCHEMES };
  });

  // ---- Settings: a message for every customer (TekitUp) -------------------------
  app.get('/api/admin/settings/notice', async () => ({ text: currentNotice() }));

  app.put('/api/admin/settings/notice', {
    schema: { body: { type: 'object', required: ['text'], additionalProperties: false, properties: { text: { type: 'string', maxLength: 500 } } } },
  }, async (req) => {
    const text = setNotice(req.body.text);
    audit(req, null, 'admin_notice', { text });
    return { text };
  });

  // ---- Settings: Windows updates through the panel -----------------------------
  app.get('/api/admin/settings/backups', async () => ({ settings: backupSettings(), storages: await backupStorages() }));
  app.put('/api/admin/settings/backups', {
    schema: {
      body: {
        type: 'object', additionalProperties: false,
        properties: {
          enabled: { type: 'boolean' },
          storage: { type: 'string', maxLength: 100, pattern: '^[A-Za-z0-9._-]*$' },
          maxPerServer: { type: 'integer', minimum: 1, maximum: 100 },
          schedules: { type: 'boolean' },
          keepAfterDelete: { type: 'boolean' },
        },
      },
    },
  }, async (req) => {
    const settings = saveBackupSettings(req.body);
    audit(req, null, 'admin_backup_settings', settings);
    return settings;
  });

  app.get('/api/admin/settings/winupdates', async () => ({ enabled: updatesEnabled() }));
  app.put('/api/admin/settings/winupdates', {
    schema: { body: { type: 'object', required: ['enabled'], additionalProperties: false, properties: { enabled: { type: 'boolean' } } } },
  }, async (req) => {
    setUpdatesEnabled(req.body.enabled);
    audit(req, null, 'admin_winupdates', { enabled: req.body.enabled });
    return { enabled: updatesEnabled() };
  });

  app.get('/api/admin/settings/expiry', async () => expirySettings());

  app.put('/api/admin/settings/expiry', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          reminderDays: { type: 'array', maxItems: 5, items: { type: 'integer', minimum: 1, maximum: 365 } },
          graceDays: { type: 'integer', minimum: 0, maximum: 365 },
          selfExtendDays: { type: 'integer', minimum: 1, maximum: 365 },
          pauseDeletions: { type: 'boolean' },
          adminSummary: { type: 'boolean' },
        },
      },
    },
  }, async (req) => {
    const saved = saveExpirySettings(req.body);
    audit(req, null, 'admin_expiry_settings', req.body);
    return saved;
  });

  // Run the expiry check now (it also runs every few minutes by itself)
  app.post('/api/admin/expiry/run', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const summary = await runExpiry({ log: req.log });
    audit(req, null, 'admin_expiry_run', { stopped: summary.stopped?.length ?? 0, deleted: summary.deleted?.length ?? 0 });
    return summary;
  });

  // ---- Acting on customer servers ------------------------------------------
  // Only servers assigned to a customer; the VPN gateway and templates never.
  async function customerServer(req) {
    const vmid = Number(req.params.vmid);
    const row = db.prepare('SELECT * FROM vms WHERE vmid = ?').get(vmid);
    if (!row) {
      const err = new Error('Only servers assigned to a customer can be managed here');
      err.statusCode = 404;
      throw err;
    }
    const guest = await locateGuest(vmid);
    if (isProtected(vmid, guest)) {
      const err = new Error('This server is protected');
      err.statusCode = 403;
      throw err;
    }
    return { row, guest };
  }

  app.post('/api/admin/vms/:vmid/power/:action', async (req, reply) => {
    const { row, guest } = await customerServer(req);
    const { action } = req.params;
    if (!['start', 'shutdown', 'reboot', 'stop'].includes(action)) {
      return reply.code(400).send({ error: `Unsupported action "${action}"` });
    }
    if (row.state !== 'ready') return reply.code(409).send({ error: 'Wait until the current operation has finished' });
    const upid = await pve.post(`${guestPath(guest)}/status/${action}`);
    invalidateGuestCache();
    audit(req, guest.vmid, `admin_power_${action}`);
    return { task: typeof upid === 'string' && upid.startsWith('UPID:') ? upid : null };
  });

  // Stops (if needed) and destroys the server with its disks, in the background.
  app.delete('/api/admin/vms/:vmid/server', async (req, reply) => {
    const { row, guest } = await customerServer(req);
    if (row.state === 'creating' || row.state === 'deleting') {
      return reply.code(409).send({ error: 'Wait until the current operation has finished' });
    }
    // TekitUp: the panel may not delete a VM in Proxmox. As for its owner, it asks provision-fr-mlh1.
    if (!row.created_by_customer) {
      // The list of Proxmox is a few seconds late: ask the server itself.
      const [now, cfg] = await Promise.all([pve.get(`${guestPath(guest)}/status/current`), pve.get(`${guestPath(guest)}/config`)]);
      if (now.status !== 'stopped') return reply.code(409).send({ error: 'Shut down the server before deleting it' });
      if (isCustom(cfg)) return reply.code(409).send({ error: 'This server was made by hand: delete it in Proxmox' });
      const asked = db.prepare("UPDATE vms SET remove = 1, resize = NULL, state = 'ready', error = NULL WHERE vmid = ? AND reinstall IS NULL").run(row.vmid);
      if (!asked.changes) return reply.code(409).send({ error: 'Wait until the current operation has finished' });
      audit(req, row.vmid, 'delete_asked');
      return reply.code(202).send({ started: true });
    }
    const actor = { account: { id: req.account.id }, ip: req.ip };
    destroyServer(actor, guest.vmid).catch((err) => {
      db.prepare("UPDATE vms SET state = 'failed', error = ? WHERE vmid = ?")
        .run(`Deleting failed: ${err.message}`.slice(0, 500), guest.vmid);
    });
    return reply.code(202).send({ started: true });
  });

  // Progress of any task (admins see all)
  app.get('/api/admin/tasks/:upid', async (req, reply) => {
    const upid = req.params.upid;
    if (!/^UPID:[^:]+:/.test(upid)) return reply.code(400).send({ error: 'Not a task id' });
    const node = upid.split(':')[1];
    const s = await pve.get(`/nodes/${encodeURIComponent(node)}/tasks/${encodeURIComponent(upid)}/status`);
    return { done: s.status === 'stopped', ok: s.status === 'stopped' ? s.exitstatus === 'OK' : null, message: s.exitstatus ?? null };
  });

  app.delete('/api/admin/vms/:vmid', async (req, reply) => {
    const vmid = Number(req.params.vmid);
    db.prepare('DELETE FROM vms WHERE vmid = ?').run(vmid);
    audit(req, vmid, 'admin_vm_unassign');
    return reply.code(204).send();
  });

  // ---- Templates for self-service creation --------------------------------

  app.get('/api/admin/templates', async () => {
    const rows = new Map(db.prepare('SELECT * FROM templates').all().map((t) => [t.vmid, t]));
    const guests = await clusterGuests(true);
    const templates = [...guests.values()].filter((g) => g.template && g.type === 'qemu');

    // Storages that can hold VM disks, per node, for the target-storage field
    const nodes = [...new Set(templates.map((t) => t.node))];
    const storages = {};
    await Promise.all(nodes.map(async (node) => {
      try {
        const list = await pve.get(`/nodes/${encodeURIComponent(node)}/storage`, { content: 'images', enabled: 1 });
        storages[node] = list.map((st) => st.storage).sort();
      } catch {
        storages[node] = [];
      }
    }));

    const list = templates.map((g) => {
      const row = rows.get(Number(g.vmid));
      return {
        vmid: Number(g.vmid), name: g.name ?? '', node: g.node,
        offered: !!row, label: row?.label ?? '', storage: row?.storage ?? '',
        ciUser: row?.ci_user ?? '', ipconfig: row?.ipconfig ?? 'ip=dhcp',
        setup: row?.setup ?? (/^win/.test(g.name ?? '') ? 'windows' : 'cloudinit'),
      };
    }).sort((a, b) => a.vmid - b.vmid);
    // Container images (CT templates): every image file, and whether it is offered
    const offeredCt = db.prepare('SELECT * FROM ct_templates').all();
    const [images, ctStorages] = await Promise.all([containerImages({ force: true }), containerStorages()]);
    const containers = images.map((i) => {
      const row = offeredCt.find((r) => r.volid === i.volid && (i.shared || r.node === i.node));
      return {
        volid: i.volid, node: i.node, file: i.file, size: i.size, shared: i.shared,
        offered: !!row, id: row?.id ?? null, label: row?.label ?? '', storage: row?.storage ?? '',
        minDiskGb: row?.min_disk_gb ?? 4, bridge: row?.bridge ?? 'vmbr0', nesting: row ? !!row.nesting : true,
      };
    });
    // offered images whose file is gone (deleted in Proxmox)
    const missing = offeredCt.filter((r) => !containers.some((c) => c.id === r.id))
      .map((r) => ({ volid: r.volid, node: r.node, id: r.id, label: r.label, missing: true }));
    return {
      templates: list, storages,
      containers, missingContainers: missing, containerStorages: ctStorages, networksEnabled: config.network.enabled,
    };
  });

  // ---- Container images (LXC) offered to customers ------------------------------
  app.put('/api/admin/ct-templates', {
    schema: {
      body: {
        type: 'object', additionalProperties: false,
        required: ['volid', 'node', 'label', 'storage'],
        properties: {
          volid: { type: 'string', maxLength: 300, pattern: '^[A-Za-z0-9][\\w.-]*:vztmpl/[\\w.+-]+$' },
          node: { type: 'string', maxLength: 64, pattern: '^[A-Za-z0-9.-]+$' },
          label: { type: 'string', minLength: 1, maxLength: 80 },
          storage: { type: 'string', maxLength: 100, pattern: '^[A-Za-z0-9._-]+$' },
          minDiskGb: { type: 'integer', minimum: 1, maximum: 1024 },
          bridge: { type: 'string', maxLength: 32, pattern: '^[A-Za-z0-9._-]+$' },
          nesting: { type: 'boolean' },
        },
      },
    },
  }, async (req, reply) => {
    const b = req.body;
    const image = (await containerImages({ force: true })).find((i) => i.volid === b.volid && (i.shared || i.node === b.node));
    if (!image) return badRequest(reply, `The image ${b.volid} doesn't exist on ${b.node}`);
    if (!((await containerStorages())[b.node] ?? []).includes(b.storage)) {
      return badRequest(reply, `The storage ${b.storage} can't hold containers on ${b.node} (content "Container" needed)`);
    }
    db.prepare(`
      INSERT INTO ct_templates (volid, node, label, storage, min_disk_gb, bridge, nesting) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(volid, node) DO UPDATE SET label = excluded.label, storage = excluded.storage,
        min_disk_gb = excluded.min_disk_gb, bridge = excluded.bridge, nesting = excluded.nesting
    `).run(b.volid, b.node, b.label.trim(), b.storage, b.minDiskGb ?? 4, b.bridge ?? 'vmbr0', b.nesting === false ? 0 : 1);
    const row = db.prepare('SELECT id FROM ct_templates WHERE volid = ? AND node = ?').get(b.volid, b.node);
    forgetImageCache();
    audit(req, null, 'admin_template_offer', { label: b.label, image: b.volid, node: b.node });
    return { id: row.id };
  });

  app.delete('/api/admin/ct-templates/:id', async (req, reply) => {
    const row = db.prepare('SELECT * FROM ct_templates WHERE id = ?').get(Number(req.params.id));
    if (!row) return reply.code(404).send({ error: 'Not offered' });
    db.prepare('DELETE FROM ct_templates WHERE id = ?').run(row.id);
    audit(req, null, 'admin_template_withdraw', { label: row.label, image: row.volid });
    return reply.code(204).send();
  });

  app.put('/api/admin/templates/:vmid', {
    schema: {
      body: {
        type: 'object',
        required: ['label'],
        additionalProperties: false,
        properties: {
          label: { type: 'string', minLength: 1, maxLength: 80 },
          storage: { type: 'string', maxLength: 100 },
          ciUser: { type: 'string', maxLength: 32 },
          ipconfig: { type: 'string', maxLength: 200 },
          setup: { type: 'string', enum: ['cloudinit', 'windows'] },
        },
      },
    },
  }, async (req) => {
    const vmid = Number(req.params.vmid);
    await locateTemplate(vmid);
    const { label, storage, ciUser, ipconfig, setup = 'cloudinit' } = req.body;
    db.prepare(`
      INSERT INTO templates (vmid, label, storage, ci_user, ipconfig, setup) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(vmid) DO UPDATE SET label = excluded.label, storage = excluded.storage,
        ci_user = excluded.ci_user, ipconfig = excluded.ipconfig, setup = excluded.setup
    `).run(vmid, label.trim(), storage?.trim() || null, ciUser?.trim() || null,
      ipconfig?.trim() || 'ip=dhcp', setup);
    audit(req, vmid, 'admin_template_offer', { label });
    return { vmid };
  });

  app.delete('/api/admin/templates/:vmid', async (req, reply) => {
    const vmid = Number(req.params.vmid);
    db.prepare('DELETE FROM templates WHERE vmid = ?').run(vmid);
    audit(req, vmid, 'admin_template_withdraw');
    return reply.code(204).send();
  });

  // ---- VPN ------------------------------------------------------------------
  app.get('/api/admin/vpn', async () => ({
    ...(await adminOverview()),
    tailscale: { enabled: config.tailscale.enabled, servers: tailscaleOverview() },
  }));

  app.delete('/api/admin/vpn/devices/:id', async (req, reply) => {
    await removeDevice(req, Number(req.params.id), { asAdmin: true });
    return reply.code(204).send();
  });

  app.post('/api/admin/vpn/sync', async () => {
    await syncGateway();
    return { ok: true };
  });

  // ---- Version / updates ------------------------------------------------------
  app.get('/api/admin/about', async (req) => ({
    ...versionInfo,
    uptimeSeconds: Math.round(process.uptime()),
    update: await updateStatus({ force: req.query.refresh === '1' }),
  }));

  // ---- Setup check (read-only checks of Proxmox and the panel's configuration) ---------
  app.get('/api/admin/setup-check', async () => ({
    groups: GROUPS, settings: setupCheckSettings(), result: lastSetupCheck(),
  }));

  app.post('/api/admin/setup-check/run', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const result = await runSetupCheck({ requestIp: req.ip, log: req.log });
    audit(req, null, 'admin_setup_check', result.summary);
    return { groups: GROUPS, settings: setupCheckSettings(), result };
  });

  app.put('/api/admin/setup-check/settings', {
    schema: {
      body: { type: 'object', additionalProperties: false, required: ['notify'], properties: { notify: { type: 'boolean' } } },
    },
  }, async (req) => {
    const settings = saveSetupCheckSettings(req.body);
    audit(req, null, 'admin_setup_check_settings', settings);
    return settings;
  });

  // ---- Networks -------------------------------------------------------------
  app.get('/api/admin/networks', async () => allNetworks());

  // ---- Activity ---------------------------------------------------------

  app.get('/api/admin/audit', async (req) => {
    const limit = Math.min(Number(req.query.limit) || 200, 500);
    return db.prepare(`
      SELECT a.id, a.vmid, a.action, a.detail, a.ip, a.created_at AS createdAt, u.email
      FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
      ORDER BY a.id DESC LIMIT ?
    `).all(limit);
  });
}
