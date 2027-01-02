// What a signed-in person changes of their own sign-in: passkeys and two-factor authentication.
import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Param, Patch, Post, Req,
} from '@nestjs/common';
import { RouteConfig, RouteSchema } from '@nestjs/platform-fastify';
import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import { config } from '../config.js';
import { all, audit, one } from '../db.js';
import * as totp from '../totp.js';
import * as passkeys from '../passkeys.js';
import { Refusal } from '../common/errors.js';
import type { SignedIn } from '../common/types.js';
import { keyBody, oneCode, perMinute } from './auth.controller.js';
import { AuthService, checkCodeTries, countCode } from './auth.service.js';
import type { AccountEvent, NewPasskeyQuestion, PasskeyAdded, PasskeyList, RecoveryCodes, TwoFactorSetup, TwoFactorState } from './auth.types.js';

// Adding a passkey needs a recent sign-in (or the password), so a stolen session
// can't quietly register the attacker's passkey.
const RECENT_SIGN_IN_S = 15 * 60;

@Controller('api/account')
export class AccountController {
  constructor(private readonly auth: AuthService) {}

  // ---- What happened on this account ---------------------------------------------
  // The sign-ins and what changed how one signs in, with the address: so that a person sees a visit that is not theirs.
  @Get('activity')
  activity(@Req() req: SignedIn): AccountEvent[] {
    return all<AccountEvent>(`
      SELECT created_at AS at, action, ip FROM audit_log
      WHERE user_id = ? AND action IN ('login', 'login_failed', 'passkey_added', 'passkey_removed', 'twofa_enabled', 'twofa_disabled', 'twofa_recovery_codes')
      ORDER BY id DESC LIMIT 20`, req.account.id);
  }

  // ---- Passkeys ---------------------------------------------------------------
  @Get('passkeys')
  passkeys(@Req() req: SignedIn): PasskeyList {
    return {
      available: passkeys.relyingParty(this.auth.scope, req).usable,
      passkeys: passkeys.listPasskeys(req.account.id),
    };
  }

  @Post('passkeys/options')
  @HttpCode(200)
  @RouteConfig(perMinute(10))
  @RouteSchema({ body: { type: 'object', properties: { password: { type: 'string', maxLength: 200 } } } })
  async passkeyOptions(@Req() req: SignedIn, @Body() sent?: { password?: string }): Promise<NewPasskeyQuestion> {
    const recent = req.user.iat && Date.now() / 1000 - req.user.iat < RECENT_SIGN_IN_S;
    if (!recent) {
      const ok = sent?.password
        && await this.auth.passwordIs(sent.password, one<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ?', req.account.id)!.password_hash);
      if (!ok) {
        throw new Refusal(403, sent?.password ? 'The password is not correct' : 'Confirm with your password to add a passkey', { needPassword: true });
      }
    }
    return passkeys.registrationOptions(this.auth.scope, req, req.account);
  }

  @Post('passkeys')
  @RouteConfig(perMinute(10))
  @RouteSchema({
    body: {
      type: 'object',
      required: ['key', 'response'],
      properties: { key: keyBody, response: { type: 'object' }, name: { type: 'string', maxLength: 60 } },
    },
  })
  async addPasskey(@Req() req: SignedIn, @Body() sent: { key: string; response: RegistrationResponseJSON; name?: string }): Promise<PasskeyAdded> {
    const added = await passkeys.finishRegistration(this.auth.scope, req.account, sent.key, sent.response, sent.name);
    audit(req, null, 'passkey_added', { name: added.name, synced: added.synced });
    return added;
  }

  @Patch('passkeys/:id')
  @RouteSchema({ body: { type: 'object', required: ['name'], properties: { name: { type: 'string', maxLength: 60 } } } })
  renamePasskey(@Req() req: SignedIn, @Param('id') id: string, @Body() sent: { name: string }) {
    passkeys.renamePasskey(req.account.id, id, sent.name);
    return { ok: true };
  }

  @Delete('passkeys/:id')
  @HttpCode(204)
  removePasskey(@Req() req: SignedIn, @Param('id') id: string): void {
    passkeys.deletePasskey(req.account.id, id);
    audit(req, null, 'passkey_removed');
  }

  // ---- Two-factor authentication ----------------------------------------------
  @Get('2fa')
  twoFactor(@Req() req: SignedIn): TwoFactorState {
    return totp.twoFactorState(req.account.id);
  }

  @Post('2fa/setup')
  @HttpCode(200)
  setup(@Req() req: SignedIn): Promise<TwoFactorSetup> {
    this.onTheirSite(req);
    if (totp.twoFactorState(req.account.id).enabled) throw new ConflictException('Two-factor authentication is already on');
    return totp.beginSetup(req.account.id);
  }

  @Post('2fa/activate')
  @HttpCode(200)
  @RouteConfig(perMinute(10))
  @RouteSchema(oneCode(10))
  activate(@Req() req: SignedIn, @Body() sent: { code: string }): RecoveryCodes {
    this.onTheirSite(req);
    const codes = totp.activate(req.account.id, String(sent.code).replace(/\s/g, ''));
    if (!codes) throw new BadRequestException('That code is not correct. Enter the 6-digit code your app shows now.');
    audit(req, null, 'twofa_enabled');
    return { recoveryCodes: codes };
  }

  @Post('2fa/disable')
  @HttpCode(200)
  @RouteConfig(perMinute(10))
  @RouteSchema(oneCode(20))
  disable(@Req() req: SignedIn, @Body() sent: { code: string }) {
    const state = totp.twoFactorState(req.account.id);
    if (state.required) throw new ForbiddenException('Your provider requires two-factor authentication for your account');
    this.code(req.account.id, sent.code);
    totp.reset(req.account.id);
    audit(req, null, 'twofa_disabled');
    return { enabled: false };
  }

  /**
   * The codes of an admin open the administration: where every admin must have a second factor, they are set up there,
   * after it. Here, a session of single sign-on alone would set them up.
   */
  private onTheirSite(req: SignedIn) {
    if (req.account.is_admin && config.auth.adminTotp && !this.auth.adminOnly) throw new ForbiddenException('An administrator sets this up on the administration.');
  }

  /** A code of the second factor, for something that needs it again. Wrong ones count like at the sign-in. */
  private code(userId: number, code: string) {
    checkCodeTries(userId);
    const right = !!totp.verify(userId, code);
    countCode(userId, right);
    if (!right) throw new BadRequestException('That code is not correct');
  }

  @Post('2fa/recovery-codes')
  @HttpCode(200)
  @RouteConfig(perMinute(10))
  @RouteSchema(oneCode(20))
  recoveryCodes(@Req() req: SignedIn, @Body() sent: { code: string }): RecoveryCodes {
    this.code(req.account.id, sent.code);
    audit(req, null, 'twofa_recovery_codes');
    return { recoveryCodes: totp.newRecoveryCodesFor(req.account.id) };
  }
}
