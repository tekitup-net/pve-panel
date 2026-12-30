// What the routes of the sign-in share: the session they start, and the second step that waits in between.
import { HttpException, Inject, Injectable } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config, type Scope } from '../config.js';
import { db, audit, one, type User } from '../db.js';
import { Refusal } from '../common/errors.js';
import type { Claim } from '../common/types.js';
import type { Me, SecondStage } from './auth.types.js';
import { SESSION_HOURS, sessionCookie } from './sessions.js';

// Wrong codes of the second step, counted for the account and not for the address: with many addresses, six digits are
// guessed. In memory, for both sites: a restart forgets them, and that is one more window of five tries.
const CODE_TRIES = 5;
const CODE_WINDOW_MS = 15 * 60_000;
const wrongCodes = new Map<number, { tries: number; until: number }>();

/** Refuses when this account gave too many wrong codes. Call it before the code is looked at. */
export function checkCodeTries(userId: number) {
  const wrong = wrongCodes.get(userId);
  if (wrong && wrong.until < Date.now()) wrongCodes.delete(userId);
  else if (wrong && wrong.tries >= CODE_TRIES) {
    throw new Refusal(429, 'Too many wrong codes. Try again in 15 minutes.');
  }
}

/** After a code: a wrong one counts, a right one forgets the wrong ones. */
export function countCode(userId: number, right: boolean) {
  if (right) return void wrongCodes.delete(userId);
  const wrong = wrongCodes.get(userId) ?? { tries: 0, until: Date.now() + CODE_WINDOW_MS };
  wrongCodes.set(userId, { ...wrong, tries: wrong.tries + 1 });
}

// A password is checked on the thread that serves everything, a fifth of a second each: only so many at once on each
// site, or checks from a few dozen addresses stop the panel and the administration for everybody.
const CHECKS_AT_ONCE = 2;

/** Which of the two applications this is: each has its own AuthModule. */
export const SCOPE = Symbol('scope');

const findByEmail = db.prepare('SELECT * FROM users WHERE email = ?');

/** What the pages know of who is signed in. */
export const me = (u: Pick<User, 'id' | 'email' | 'is_admin'>): Me => ({ id: u.id, email: u.email, isAdmin: !!u.is_admin });

@Injectable()
export class AuthService {
  readonly adminOnly: boolean;
  readonly cookie: string;
  readonly pendingCookie: string;
  private checking = 0;

  constructor(@Inject(SCOPE) readonly scope: Scope) {
    this.adminOnly = scope === 'admin';
    this.cookie = sessionCookie(scope);
    this.pendingCookie = `${this.cookie}_2fa`;
  }

  /** Whether this is the password of this hash. Every check of a password goes through here. */
  async passwordIs(password: string, hash: string) {
    if (this.checking >= CHECKS_AT_ONCE) throw new HttpException('Too many people are signing in right now. Try again in a moment.', 429);
    this.checking += 1;
    try {
      return await bcrypt.compare(password, hash);
    } finally {
      this.checking -= 1;
    }
  }

  cookieOpts(maxAge: number) {
    return { path: '/', httpOnly: true, secure: config.cookieSecure, sameSite: 'strict', maxAge } as const;
  }

  /** The cookie of a session, in place of the one of the second step. */
  async sessionCookies(reply: FastifyReply, user: User) {
    const token = await reply.jwtSign({ sub: user.id, scope: this.scope, email: user.email, n: this.sessionNo(user) });
    reply.clearCookie(this.pendingCookie, { path: '/' }).setCookie(this.cookie, token, this.cookieOpts(SESSION_HOURS * 3600));
  }

  /** The number that the sessions of this person carry now. Read now: the row in hand may be old. */
  private sessionNo(user: Pick<User, 'id'>) {
    return one<{ n: number }>('SELECT session_no AS n FROM users WHERE id = ?', user.id)!.n;
  }

  /** `how`: the second factor that was given, for the activity log. */
  async startSession(req: FastifyRequest, reply: FastifyReply, user: User, how: 'code' | 'recovery' | 'passkey' | null) {
    await this.sessionCookies(reply, user);
    audit({ account: user, ip: req.ip }, null, this.adminOnly ? 'admin_login' : 'login', how === 'passkey' ? { passkey: true } : how ? { twoFactor: how } : null);
    return me(user);
  }

  /** The cookie of a second step, for 5 minutes: the first one was right. */
  pendingCookieFor(req: FastifyRequest, reply: FastifyReply, user: User, stage: SecondStage) {
    const token = req.server.jwt.sign({ sub: user.id, scope: `${this.scope}:2fa`, stage, n: this.sessionNo(user) }, { expiresIn: '5m' });
    reply.setCookie(this.pendingCookie, token, this.cookieOpts(300));
  }

  /** Password was right; the second step is pending for 5 minutes. */
  pending(req: FastifyRequest, reply: FastifyReply, user: User, stage: SecondStage) {
    this.pendingCookieFor(req, reply, user, stage);
    return { twoFactor: stage };
  }

  /** Who is at this second step, or null. */
  pendingUser(req: FastifyRequest, stage: SecondStage): User | null {
    try {
      const claim = req.server.jwt.verify<Claim>(req.cookies[this.pendingCookie] ?? '');
      if (claim.scope !== `${this.scope}:2fa` || claim.stage !== stage) return null;
      const user = findByEmail.get(one<{ email: string }>('SELECT email FROM users WHERE id = ?', claim.sub ?? null)?.email ?? '') as User | undefined;
      if (!user || user.deleting || (this.adminOnly && !user.is_admin)) return null;
      // A second step that waited while an admin set a new password is over, like the sessions.
      if ((claim.n ?? 0) !== this.sessionNo(user)) return null;
      // A cookie of before the codes were set up must not set them up again, over the ones of the owner.
      if (stage === 'setup' && user.totp_enabled) return null;
      return user;
    } catch {
      return null;
    }
  }

  expired() {
    return new Refusal(401, 'The sign-in took too long. Please start again.', { restart: true });
  }
}
