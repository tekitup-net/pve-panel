// Signing in and out: password, second step (a code, or setting the codes up first), passkey. Single sign-on is in
// oidc.controller.ts, what a signed-in person changes of their own sign-in in account.controller.ts.
import {
  BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Post, Req, Res, UnauthorizedException,
} from '@nestjs/common';
import { RouteConfig, RouteSchema } from '@nestjs/platform-fastify';
import bcrypt from 'bcryptjs';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { db, audit, type User } from '../db.js';
import * as totp from '../totp.js';
import { oidcEnabledFor } from '../oidc.js';
import { checkInvitation, acceptInvitation } from '../invite.js';
import * as passkeys from '../passkeys.js';
import { Public } from '../common/session.guard.js';
import type { SignedIn } from '../common/types.js';
import { AuthService, checkCodeTries, countCode, me } from './auth.service.js';
import { endSessions } from './sessions.js';
import type {
  Activated, Invitation, InvitationAccepted, Me, PasskeyQuestion, PendingStep, SignedIn as SignInAnswer, SignInOptions, TwoFactorSetup,
} from './auth.types.js';

// Password sign-ins per minute and address. Only the test suite raises it (all
// browser tests sign in from 127.0.0.1 within a minute).
const SIGNIN_LIMIT = Math.max(1, Number(process.env.SIGNIN_RATE_LIMIT) || 10);
export const perMinute = (max: number) => ({ rateLimit: { max, timeWindow: '1 minute' } });

// Compared against when the email is unknown, so response time
// doesn't reveal which accounts exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

const findByEmail = db.prepare('SELECT * FROM users WHERE email = ?');
/** A body that is one code. */
export const oneCode = (maxLength: number) => ({ body: { type: 'object', required: ['code'], properties: { code: { type: 'string', maxLength } } } });
export const keyBody = { type: 'string', minLength: 20, maxLength: 64, pattern: '^[A-Za-z0-9_-]+$' };

@Controller('api/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  @RouteConfig(perMinute(SIGNIN_LIMIT))
  @RouteSchema({
    body: {
      type: 'object',
      required: ['email', 'password'],
      properties: {
        email: { type: 'string', maxLength: 254 },
        password: { type: 'string', maxLength: 200 },
      },
    },
  })
  async login(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply, @Body() sent: { email: string; password: string }): Promise<SignInAnswer> {
    const { scope, adminOnly } = this.auth;
    if (!config.auth.password[scope]) {
      throw new ForbiddenException('Signing in with a password is turned off. Use single sign-on.');
    }
    const { email, password } = sent;
    const user = findByEmail.get(email.trim()) as User | undefined;
    const ok = await this.auth.passwordIs(password, user?.password_hash ?? DUMMY_HASH);

    // Non-admins get the same answer as a wrong password on the admin port. So do admins on
    // the customer port: it is public, and nobody should guess their password there.
    if (!user || !ok || user.deleting || adminOnly !== !!user.is_admin) {
      // What was typed is kept only when it has the shape of an address, as the page asks: it may be a password in the wrong field.
      audit(req, null, adminOnly ? 'admin_login_failed' : 'login_failed', /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ? { email } : null);
      throw new UnauthorizedException('Email or password is incorrect');
    }
    if (user.totp_enabled) return this.auth.pending(req, reply, user, 'verify');
    if (user.totp_required || (adminOnly && config.auth.adminTotp)) {
      // Somebody with a passkey has a second factor already: the password alone must not add codes next to it.
      if (passkeys.hasPasskeyHere(scope, req, user.id)) throw new ForbiddenException('This account signs in with its passkey.');
      return this.auth.pending(req, reply, user, 'setup');
    }
    return this.auth.startSession(req, reply, user, null);
  }

  // Second step: authenticator code or recovery code
  @Public()
  @Post('2fa/verify')
  @HttpCode(200)
  @RouteConfig(perMinute(10))
  @RouteSchema(oneCode(20))
  async verify(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply, @Body() sent: { code: string }): Promise<Me> {
    const user = this.auth.pendingUser(req, 'verify');
    if (!user) throw this.auth.expired();
    checkCodeTries(user.id);
    const how = totp.verify(user.id, sent.code);
    countCode(user.id, !!how);
    if (!how) {
      audit({ account: user, ip: req.ip }, null, this.auth.adminOnly ? 'admin_login_failed' : 'login_failed', { email: user.email, twoFactor: true });
      throw new UnauthorizedException('That code is not correct. Check the time on your phone and try the newest code.');
    }
    return this.auth.startSession(req, reply, user, how);
  }

  // Required 2FA not set up yet: enrol before the first session
  @Public()
  @Post('2fa/setup')
  @HttpCode(200)
  @RouteConfig(perMinute(10))
  setup(@Req() req: FastifyRequest): Promise<TwoFactorSetup> {
    const user = this.auth.pendingUser(req, 'setup');
    if (!user) throw this.auth.expired();
    return totp.beginSetup(user.id);
  }

  @Public()
  @Post('2fa/activate')
  @HttpCode(200)
  @RouteConfig(perMinute(10))
  @RouteSchema(oneCode(10))
  async activate(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply, @Body() sent: { code: string }): Promise<Activated> {
    const user = this.auth.pendingUser(req, 'setup');
    if (!user) throw this.auth.expired();
    const codes = totp.activate(user.id, String(sent.code).replace(/\s/g, ''));
    if (!codes) throw new BadRequestException('That code is not correct. Enter the 6-digit code your app shows now.');
    const actor = { account: user, ip: req.ip };
    audit(actor, null, 'twofa_enabled');
    await this.auth.sessionCookies(reply, user);
    audit(actor, null, this.auth.adminOnly ? 'admin_login' : 'login', { twoFactor: 'setup' });
    return { ...me(user), recoveryCodes: codes };
  }

  @Public()
  @Get('options')
  options(@Req() req: FastifyRequest): SignInOptions {
    const { scope } = this.auth;
    return {
      password: config.auth.password[scope],
      passkeys: passkeys.relyingParty(scope, req).usable,
      oidc: oidcEnabledFor(scope)
        ? { enabled: true, label: config.oidc.label, startUrl: `${config.oidc.publicUrl[scope]}/api/auth/oidc/start` }
        : { enabled: false },
    };
  }

  // Which second step is waiting (after single sign-on redirected back)
  @Public()
  @Get('2fa/pending')
  waiting(@Req() req: FastifyRequest): PendingStep {
    for (const stage of ['verify', 'setup'] as const) {
      const user = this.auth.pendingUser(req, stage);
      if (user) return { stage, email: user.email };
    }
    throw this.auth.expired();
  }

  @Public()
  @Post('passkey/options')
  @HttpCode(200)
  @RouteConfig(perMinute(20))
  passkeyOptions(@Req() req: FastifyRequest): Promise<PasskeyQuestion> {
    return passkeys.authenticationOptions(this.auth.scope, req);
  }

  // Signature-based, so nothing to guess: a looser limit than for passwords.
  @Public()
  @Post('passkey/verify')
  @HttpCode(200)
  @RouteConfig(perMinute(30))
  @RouteSchema({ body: { type: 'object', required: ['key', 'response'], properties: { key: keyBody, response: { type: 'object' } } } })
  async passkey(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() sent: { key: string; response: AuthenticationResponseJSON },
  ): Promise<Me> {
    const { adminOnly } = this.auth;
    let user: User;
    try {
      user = await passkeys.finishAuthentication(this.auth.scope, sent.key, sent.response);
    } catch (err) {
      audit(req, null, adminOnly ? 'admin_login_failed' : 'login_failed', { passkey: true, reason: (err as Error).message });
      throw err;
    }
    if (adminOnly && !user.is_admin) {
      audit({ account: user, ip: req.ip }, null, 'admin_login_failed', { passkey: true, reason: 'not an administrator' });
      throw new UnauthorizedException('This passkey was not accepted. Use a passkey registered for this panel.');
    }
    // Passkeys always require biometrics or a PIN on the device: that's two factors,
    // so the TOTP step (and a "2FA required" setting) is satisfied.
    return this.auth.startSession(req, reply, user, 'passkey');
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply): Promise<void> {
    // Everywhere, not only in this browser: a copy of the cookie must not outlive the sign-out.
    const account = await req.server.accountOf(req);
    if (account) endSessions(account.id);
    reply.clearCookie(this.auth.cookie, { path: '/' }).clearCookie(this.auth.pendingCookie, { path: '/' });
  }

  @Get('me')
  me(@Req() req: SignedIn): Me {
    return me(req.account);
  }
}

// ---- Invitations: set your own password (customer portal) -------------------
const tokenBody = { type: 'string', minLength: 40, maxLength: 60, pattern: '^[A-Za-z0-9_-]+$' };

@Controller('api/invite')
export class InviteController {
  @Public()
  @Post('check')
  @HttpCode(200)
  @RouteConfig(perMinute(20))
  @RouteSchema({ body: { type: 'object', required: ['token'], properties: { token: tokenBody } } })
  check(@Body() sent: { token: string }): Invitation {
    return checkInvitation(sent.token);
  }

  @Public()
  @Post('accept')
  @HttpCode(200)
  @RouteConfig(perMinute(10))
  @RouteSchema({
    body: {
      type: 'object',
      required: ['token', 'password'],
      properties: { token: tokenBody, password: { type: 'string', minLength: 12, maxLength: 200 } },
    },
  })
  accept(@Req() req: FastifyRequest, @Body() sent: { token: string; password: string }): Promise<InvitationAccepted> {
    return acceptInvitation(req, sent.token, sent.password);
  }
}
