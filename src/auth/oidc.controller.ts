// Single sign-on: the two routes between the panel and the identity provider. What they check is in ../oidc.ts.
// This controller only exists in an application where single sign-on is on (auth.module.ts).
import { Controller, Get, Req, Res } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { audit } from '../db.js';
import * as oidc from '../oidc.js';
import { Public } from '../common/session.guard.js';
import type { Claim } from '../common/types.js';
import * as passkeys from '../passkeys.js';
import { perMinute } from './auth.controller.js';
import { AuthService } from './auth.service.js';

// NestJS gives a reply its status before the method runs, and Fastify keeps a status that is set when it redirects:
// without the code said here, the browser would get 200 and stay where it is.
const FOUND = 302;

@Controller('api/auth/oidc')
export class OidcController {
  private readonly txCookie: string;
  // Lax, not Strict: the provider sends the browser back cross-site, and the
  // transaction cookie must come along. It lives 10 minutes and is used once.
  private readonly txOpts = {
    path: '/api/auth/oidc', httpOnly: true, secure: config.cookieSecure, sameSite: 'lax', maxAge: 600,
  } as const;
  private readonly publicOrigin: string;

  constructor(private readonly auth: AuthService) {
    this.txCookie = `${auth.cookie}_oidc`;
    this.publicOrigin = new URL(config.oidc.publicUrl[auth.scope]).origin;
  }

  // Continue on our own site with a same-site navigation, so the Strict
  // session cookie is sent (it isn't on a redirect chain started elsewhere).
  private continueTo(reply: FastifyReply, target: string) {
    reply
      .header('Cache-Control', 'no-store')
      .type('text/html')
      .send(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="refresh" content="0;url=${target}"><title>Signing in…</title></head>
<body style="font-family:system-ui,sans-serif;padding:40px">Signing in… <a href="${target}">Continue</a></body></html>`);
  }

  private fail(req: FastifyRequest, reply: FastifyReply, code: string, detail: unknown) {
    req.log.warn({ code, detail }, 'single sign-on failed');
    audit(req, null, this.auth.adminOnly ? 'admin_sso_login_failed' : 'sso_login_failed', { reason: code, detail: String(detail ?? '').slice(0, 300) });
    this.continueTo(reply.clearCookie(this.txCookie, { path: this.txOpts.path }), `/?sso_error=${encodeURIComponent(code)}`);
  }

  @Public()
  @Get('start')
  @RouteConfig(perMinute(20))
  async start(@Req() req: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    const { scope } = this.auth;
    const { publicOrigin } = this;
    // The sign-in cookie must be set on the same address the provider sends
    // the browser back to. If the panel was opened under another address
    // (IP instead of name, other port, tunnel), start again on the right one.
    const here = `${req.protocol}://${req.host}`;
    if (here.toLowerCase() !== publicOrigin.toLowerCase()) {
      req.log.info({ here, publicOrigin }, 'single sign-on started on another address; moving to the configured one');
      reply.redirect(`${publicOrigin}/api/auth/oidc/start`, FOUND);
      return;
    }
    try {
      const { url, tx } = await oidc.startLogin(scope);
      const token = req.server.jwt.sign({ scope: `${scope}:oidc`, ...tx }, { expiresIn: '10m' });
      reply.header('Cache-Control', 'no-store').setCookie(this.txCookie, token, this.txOpts).redirect(url, FOUND);
    } catch (err) {
      this.fail(req, reply, 'unavailable', (err as Error).message);
    }
  }

  @Public()
  @Get('callback')
  @RouteConfig(perMinute(20))
  async callback(@Req() req: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    const { scope, adminOnly } = this.auth;
    const query = req.query as Record<string, string>;
    let tx: oidc.Transaction;
    const raw = req.cookies[this.txCookie];
    try {
      const claim = req.server.jwt.verify<Claim>(raw ?? '');
      if (claim.scope !== `${scope}:oidc`) throw new Error('wrong scope');
      tx = claim as oidc.Transaction;
    } catch (err) {
      const { message } = err as Error;
      // Say precisely why, for the activity log and the panel log.
      const why = !raw
        ? `the browser brought no sign-in cookie to ${req.protocol}://${req.host}. Usual causes: the sign-in `
          + 'was started under another address than the configured public URL, the browser blocks cookies, '
          + `or COOKIE_SECURE=true on a plain-http address other than localhost`
        : /expired/i.test(message) ? 'the sign-in took longer than 10 minutes'
        : `the sign-in cookie was not valid (${message})`;
      return this.fail(req, reply, 'expired', why);
    }
    reply.clearCookie(this.txCookie, { path: this.txOpts.path });

    if (query.error) {
      return this.fail(req, reply, query.error === 'access_denied' ? 'denied' : 'failed',
        `${query.error}: ${query.error_description ?? ''}`);
    }

    let claims: oidc.Claims;
    try {
      claims = await oidc.finishLogin(scope, query, tx);
    } catch (err) {
      return this.fail(req, reply, 'failed', (err as Error).message);
    }

    let result: ReturnType<typeof oidc.resolveAccount>;
    try {
      result = oidc.resolveAccount(claims, { adminOnly });
    } catch (err) {
      const { code, message } = err as oidc.SsoError;
      return this.fail(req, reply, code ?? 'failed', `${message} (sub ${claims.sub}, email ${claims.email ?? '-'})`);
    }
    const { user, linked, created } = result;
    const actor = { account: user, ip: req.ip };
    if (created) audit(actor, null, 'sso_account_created', { email: user.email, issuer: claims.iss });
    if (linked) audit(actor, null, 'sso_account_linked', { email: user.email, issuer: claims.iss });

    // The panel's own 2FA still applies, unless the provider confirmed MFA.
    const stage = oidc.secondStep(user, claims, { adminOnly });
    if (stage) {
      // As with a password: somebody with a passkey has a second factor, and nothing else sets codes up next to it.
      if (stage === 'setup' && passkeys.hasPasskeyHere(scope, req, user.id)) return this.fail(req, reply, 'passkey', `${user.email} has a passkey and no codes`);
      this.auth.pendingCookieFor(req, reply, user, stage);
      return this.continueTo(reply, '/?sso=2fa');
    }

    await this.auth.sessionCookies(reply, user);
    audit(actor, null, adminOnly ? 'admin_login' : 'login', { sso: true, idpMfa: oidc.idpUsedMfa(claims) });
    return this.continueTo(reply, '/');
  }
}
