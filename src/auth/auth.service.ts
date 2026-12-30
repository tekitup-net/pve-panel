// What the routes of the sign-in share: the session they start, and the second step that waits in between.
import { Inject, Injectable } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config, type Scope } from '../config.js';
import { db, audit, one, type User } from '../db.js';
import { Refusal } from '../common/errors.js';
import type { Claim } from '../common/types.js';
import type { Me, SecondStage } from './auth.types.js';
import { SESSION_HOURS, sessionCookie } from './sessions.js';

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

  constructor(@Inject(SCOPE) readonly scope: Scope) {
    this.adminOnly = scope === 'admin';
    this.cookie = sessionCookie(scope);
    this.pendingCookie = `${this.cookie}_2fa`;
  }

  cookieOpts(maxAge: number) {
    return { path: '/', httpOnly: true, secure: config.cookieSecure, sameSite: 'strict', maxAge } as const;
  }

  /** The cookie of a session, in place of the one of the second step. */
  async sessionCookies(reply: FastifyReply, user: User) {
    const token = await reply.jwtSign({ sub: user.id, scope: this.scope, email: user.email });
    reply.clearCookie(this.pendingCookie, { path: '/' }).setCookie(this.cookie, token, this.cookieOpts(SESSION_HOURS * 3600));
  }

  /** `how`: the second factor that was given, for the activity log. */
  async startSession(req: FastifyRequest, reply: FastifyReply, user: User, how: 'code' | 'recovery' | 'passkey' | null) {
    await this.sessionCookies(reply, user);
    audit({ account: user, ip: req.ip }, null, this.adminOnly ? 'admin_login' : 'login', how === 'passkey' ? { passkey: true } : how ? { twoFactor: how } : null);
    return me(user);
  }

  /** The cookie of a second step, for 5 minutes: the first one was right. */
  pendingCookieFor(req: FastifyRequest, reply: FastifyReply, user: User, stage: SecondStage) {
    const token = req.server.jwt.sign({ sub: user.id, scope: `${this.scope}:2fa`, stage }, { expiresIn: '5m' });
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
      return user;
    } catch {
      return null;
    }
  }

  expired() {
    return new Refusal(401, 'The sign-in took too long. Please start again.', { restart: true });
  }
}
