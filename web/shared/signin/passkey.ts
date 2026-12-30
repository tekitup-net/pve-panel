// Passkeys in the browser, with @simplewebauthn/browser (bundled with the interface).
import { browserSupportsWebAuthn, startAuthentication } from '@simplewebauthn/browser';
import type { Me, PasskeyQuestion } from '../../../src/auth/auth.types.ts';
import { post } from '../api.ts';
import { t } from '../lang.ts';

/** Can this browser use passkeys here (needs WebAuthn and a secure context)? */
export const passkeysSupported = () => window.isSecureContext && browserSupportsWebAuthn();

/** A sentence for what the browser refused, or null when the person cancelled: its own words for that do not help. */
export function friendly(err: unknown, sentence: string): string | null {
  const { name, message } = err as Partial<Error>;
  if (name === 'NotAllowedError' || name === 'AbortError') return null;
  if (name === 'InvalidStateError') return t('This device already has a passkey for your account.');
  if (name === 'SecurityError') return t('Passkeys need the panel to be opened by its domain name over https.');
  return t(sentence, { message: String(message ?? err) });
}

/** Sign-in with a passkey: the account that is now signed in, or null if the person cancelled. */
export async function signInWithPasskey(): Promise<Me | null> {
  const { options, key } = await post<PasskeyQuestion>('/api/auth/passkey/options');
  let response;
  try {
    response = await startAuthentication({ optionsJSON: options });
  } catch (err) {
    const sentence = friendly(err, "The passkey couldn't be used: {message}");
    if (sentence) throw new Error(sentence);
    return null;
  }
  return post<Me>('/api/auth/passkey/verify', { key, response });
}
