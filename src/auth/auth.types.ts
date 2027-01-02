// What the API answers about signing in and the security of one's own account. The server makes these shapes, the
// interface reads them: one definition for both.
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/server';

/** Who is signed in: GET /api/auth/me, and what every finished sign-in answers. */
export interface Me {
  id: number;
  email: string;
  isAdmin: boolean;
}

/** verify: a code is asked. setup: two-factor is required and not set up yet. */
export type SecondStage = 'verify' | 'setup';

/** POST /api/auth/login: the session, or which second step waits (a cookie of five minutes holds for whom). */
export type SignedIn = Me | { twoFactor: SecondStage };

/** GET /api/auth/options: the ways to sign in that this interface offers. */
export interface SignInOptions {
  password: boolean;
  passkeys: boolean;
  oidc: { enabled: true; label: string; startUrl: string } | { enabled: false };
}

/** GET /api/auth/2fa/pending: the second step that waits after single sign-on. */
export interface PendingStep {
  stage: SecondStage;
  email: string;
}

/** POST …/2fa/setup: the key for the authenticator app, grouped by four to be typed, and its QR code as SVG. */
export interface TwoFactorSetup {
  key: string;
  qrSvg: string;
}

/** The recovery codes, shown once: POST /api/account/2fa/activate and /api/account/2fa/recovery-codes. */
export interface RecoveryCodes {
  recoveryCodes: string[];
}

/** POST /api/auth/2fa/activate: required two-factor is set up, and the person is signed in. */
export type Activated = Me & RecoveryCodes;

/** GET /api/account/2fa. required: we ask it of this account, the person cannot turn it off. */
/** GET /api/account/activity: a sign-in, or a change to how this account signs in. */
export interface AccountEvent {
  /** UTC, as SQLite writes it. */
  at: string;
  action: string;
  /** The address it came from. */
  ip: string | null;
}

export interface TwoFactorState {
  enabled: boolean;
  required: boolean;
  recoveryCodesLeft: number;
}

/** POST /api/auth/passkey/options. key: names the challenge, to send back with the answer of the device. */
export interface PasskeyQuestion {
  options: PublicKeyCredentialRequestOptionsJSON;
  key: string;
}

/** POST /api/account/passkeys/options. */
export interface NewPasskeyQuestion {
  options: PublicKeyCredentialCreationOptionsJSON;
  key: string;
}

/** One passkey of the account. Times are UTC, without a zone. */
export interface Passkey {
  id: string;
  name: string;
  domain: string;
  deviceType: string | null;
  backedUp: boolean;
  /** Kept by a password manager on several devices, not on one device or security key. */
  synced: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

/** GET /api/account/passkeys. available: this address may have passkeys (a name over https, or localhost). */
export interface PasskeyList {
  available: boolean;
  passkeys: Passkey[];
}

/** POST /api/account/passkeys. */
export interface PasskeyAdded {
  id: string;
  name: string;
  synced: boolean;
}

/** POST /api/invite/check. */
export type Invitation =
  | { valid: true; email: string; requireTotp: boolean }
  | { valid: false; reason: 'invalid' | 'expired' };

/** POST /api/invite/accept: the password is set, the person signs in with this address. */
export interface InvitationAccepted {
  email: string;
}
