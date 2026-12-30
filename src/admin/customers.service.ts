// The accounts as the administration sees and changes them, and the list of members.
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { db, audit, all, one, type User } from '../db.js';
import { clusterGuests, type Guest } from '../pve.js';
import * as totp from '../totp.js';
import { endSessions } from '../auth/sessions.js';
import { deleteAllPasskeys } from '../passkeys.js';
import { approvedMessage, emailConfigured, sendMail } from '../mail.js';
import { sendInvitation, unusablePassword, inviteState } from '../invite.js';
import type { SignedIn } from '../common/types.js';
import type { AdminUser, DeletionPlan, Student, StudentsAdded, UserCreated } from './admin.types.js';
import { startCustomerDeletion, deletionPlan } from './cleanup.js';

/** An account in the list, as the database gives it. */
type Listed = Pick<User, 'id' | 'email' | 'password_set' | 'invite_token_hash' | 'invite_expires' | 'invited_at'> & {
  isAdmin: number; createdAt: string;
  maxServers: number; maxRunners: number; maxCores: number; maxMemoryMb: number; maxDiskGb: number;
  deleting: number; deletionError: string | null; notListed: number | null;
  totpEnabled: number; totpRequired: number; ssoIssuer: string | null; ssoLinked: number;
  passkeyCount: number; servers: number;
};

export interface NewUser { email: string; password?: string; isAdmin?: boolean; requireTotp?: boolean; invite?: boolean }

const LIMITS = {
  maxServers: 'max_servers', maxRunners: 'max_runners', maxCores: 'max_cores',
  maxMemoryMb: 'max_memory_mb', maxDiskGb: 'max_disk_gb',
} as const;
type Limit = keyof typeof LIMITS;

export type UserChange = Partial<Record<Limit, number>> & {
  password?: string; isAdmin?: boolean; totpRequired?: boolean;
  resetTotp?: true; unlinkSso?: true; removePasskeys?: true;
};

@Injectable()
export class CustomersService {
  async list(): Promise<AdminUser[]> {
    const users = all<Listed>(`
      SELECT u.id, u.email, u.is_admin AS isAdmin, u.created_at AS createdAt,
             u.max_servers AS maxServers, u.max_runners AS maxRunners, u.max_cores AS maxCores,
             u.max_memory_mb AS maxMemoryMb, u.max_disk_gb AS maxDiskGb,
             u.deleting, u.deletion_error AS deletionError,
             u.os = 'refused' AND NOT EXISTS (SELECT 1 FROM students s WHERE s.email = lower(u.email)) AS notListed,
             u.totp_enabled AS totpEnabled, u.totp_required AS totpRequired,
             u.oidc_issuer AS ssoIssuer, u.oidc_subject IS NOT NULL AS ssoLinked,
             (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkeyCount,
             u.password_set, u.invite_token_hash, u.invite_expires, u.invited_at,
             COUNT(v.vmid) AS servers
      FROM users u LEFT JOIN vms v ON v.user_id = u.id
      GROUP BY u.id ORDER BY u.email
    `);
    // The list of the cluster, already in memory: enough here, and no question to Proxmox for each server.
    const guests = await clusterGuests().catch(() => new Map<number, Guest>());
    const used = new Map<number, NonNullable<AdminUser['usage']>>();
    for (const v of all<{ vmid: number; user_id: number }>('SELECT vmid, user_id FROM vms')) {
      const sum = used.get(v.user_id) ?? { servers: 0, cores: 0, memoryMb: 0, diskGb: 0 };
      const g = guests.get(v.vmid);
      sum.servers += 1;
      sum.cores += Number(g?.maxcpu ?? 0);
      sum.memoryMb += Math.round(Number(g?.maxmem ?? 0) / 2 ** 20);
      sum.diskGb += Math.round(Number(g?.maxdisk ?? 0) / 2 ** 30);
      used.set(v.user_id, sum);
    }
    // The columns of the invitation stay here: the page gets only what `invite` says of them.
    return users.map(({ password_set, invite_token_hash, invite_expires, invited_at, ...u }) => ({
      ...u,
      isAdmin: !!u.isAdmin,
      deleting: !!u.deleting,
      notListed: !!u.notListed, // TekitUp: provision-fr-mlh1 told them that they are not in the list of members
      totpEnabled: !!u.totpEnabled,
      totpRequired: !!u.totpRequired,
      ssoLinked: !!u.ssoLinked,
      invite: inviteState({ password_set, invite_token_hash, invite_expires, invited_at }),
      usage: used.get(u.id) ?? null,
    }));
  }

  async create(req: SignedIn, { email, password, isAdmin = false, requireTotp = false, invite = false }: NewUser): Promise<UserCreated> {
    const clean = email.trim();
    if (one('SELECT 1 FROM users WHERE email = ?', clean)) throw new ConflictException('A user with this email already exists');
    if (invite && !emailConfigured()) {
      throw new BadRequestException('Email is not configured yet (Settings tab), so no invitation can be sent');
    }
    if (!invite && !password) throw new BadRequestException('Set a password, or send an invitation email instead');

    // Invited users choose their own password through the link.
    const hash = invite ? unusablePassword() : await bcrypt.hash(password!, 12);
    const { lastInsertRowid } = db.prepare(
      'INSERT INTO users (email, password_hash, is_admin, totp_required, password_set) VALUES (?, ?, ?, ?, ?)',
    ).run(clean, hash, isAdmin ? 1 : 0, requireTotp ? 1 : 0, invite ? 0 : 1);
    const id = Number(lastInsertRowid);
    audit(req, null, 'admin_user_create', { email: clean, isAdmin, requireTotp, invite });

    let inviteError: string | null = null;
    if (invite) {
      try { await sendInvitation(req, id); } catch (err) { inviteError = (err as Error).message; }
    }
    // The account exists either way; a failed invitation can be resent from the list.
    return { id, email: clean, isAdmin, invited: invite && !inviteError, inviteError };
  }

  async invite(req: SignedIn, id: number) {
    if (!emailConfigured()) throw new BadRequestException('Email is not configured yet (Settings tab)');
    await sendInvitation(req, id);
    return { sent: true };
  }

  /** Reset password, change admin rights, the second factor, the limits. */
  async change(req: SignedIn, id: number, sent: UserChange) {
    const user = one<User>('SELECT * FROM users WHERE id = ?', id);
    if (!user) throw new NotFoundException('User not found');

    const { password, isAdmin } = sent;
    if (isAdmin === false && id === req.account.id) throw new BadRequestException("You can't remove your own admin rights");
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
    if (typeof sent.totpRequired === 'boolean') {
      db.prepare('UPDATE users SET totp_required = ? WHERE id = ?').run(sent.totpRequired ? 1 : 0, id);
      audit(req, null, sent.totpRequired ? 'admin_twofa_require' : 'admin_twofa_unrequire', { email: user.email });
    }
    if (sent.removePasskeys) {
      const n = deleteAllPasskeys(id);   // lost device: the user signs in another way and adds new ones
      audit(req, null, 'admin_passkeys_removed', { email: user.email, count: n });
    }
    if (sent.unlinkSso) {
      // The next single sign-on links again by verified email (or is refused).
      db.prepare('UPDATE users SET oidc_issuer = NULL, oidc_subject = NULL WHERE id = ?').run(id);
      audit(req, null, 'admin_sso_unlink', { email: user.email });
    }
    if (sent.resetTotp) {
      // Lost phone and recovery codes: 2FA is removed; if required, the user
      // sets it up again at the next sign-in.
      totp.reset(id);
      audit(req, null, 'admin_twofa_reset', { email: user.email });
    }

    // Whoever was signed in as this person is out: this is how an admin throws an intruder out.
    if (password || sent.removePasskeys || sent.resetTotp || isAdmin === false) endSessions(id);

    const changed = (Object.keys(LIMITS) as Limit[]).filter((k) => k in sent);
    if (changed.length) {
      const sets = changed.map((k) => `${LIMITS[k]} = ?`).join(', ');
      db.prepare(`UPDATE users SET ${sets} WHERE id = ?`).run(...changed.map((k) => sent[k]!), id);
      audit(req, null, 'admin_limits', { email: user.email, ...Object.fromEntries(changed.map((k) => [k, sent[k]])) });
    }
    return { id, email: user.email };
  }

  /** What deleting a customer would remove (shown in the confirmation dialog). */
  deletionPlan(id: number): DeletionPlan {
    if (!one('SELECT 1 FROM users WHERE id = ?', id)) throw new NotFoundException('User not found');
    return deletionPlan(id);
  }

  /**
   * Deletes the customer completely in the background: servers, CI runners, account.
   * keepAssigned only unassigns the servers: they stay in Proxmox.
   */
  remove(req: SignedIn, id: number, keepAssigned: boolean) {
    if (id === req.account.id) throw new BadRequestException("You can't delete your own account");
    startCustomerDeletion(req, id, { keepAssigned });
    return { started: true };
  }

  // TekitUp: the list of members. provision-fr-mlh1 reads it, and makes servers for these people only.
  members(): Student[] {
    return all<Student>('SELECT email, added_at AS addedAt FROM students ORDER BY email');
  }

  /** Many at once: one address per line, or separated by commas, semicolons or spaces. */
  addMembers(req: SignedIn, emails: string, tell = false): StudentsAdded {
    const words = [...new Set(emails.toLowerCase().split(/[\s,;]+/).filter(Boolean))];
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
    // "Approve": one person, who has an account here. Never the many addresses that an admin pastes in Members.
    const person = tell && added === 1 && words.length === 1 && emailConfigured()
      ? one<{ email: string; lang: string | null }>('SELECT email, lang FROM users WHERE lower(email) = ? AND deleting = 0', words[0]) : undefined;
    if (person) sendMail({ to: person.email, ...approvedMessage({ lang: person.lang }) }).catch(() => {});
    return { added, known: words.length - invalid.length - added, invalid, told: !!person };
  }

  removeMember(req: SignedIn, address: string) {
    const email = address.toLowerCase();
    if (!db.prepare('DELETE FROM students WHERE email = ?').run(email).changes) throw new NotFoundException('Not in the list');
    audit(req, null, 'admin_student_removed', { email });
  }
}
