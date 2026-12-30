// The link of an invitation: the invited person sets their own password. The shell took the token out of the
// address bar before this is shown; it stays in the memory of the page until the password is set.
import { type FormEvent, useEffect, useState } from 'react';
import type { Invitation as Check, InvitationAccepted } from '../../../src/auth/auth.types.ts';
import { post } from '../api.ts';

export interface InvitationProps {
  token: string;
  /** The password is set: the person signs in with this address. */
  onAccepted(email: string): void;
  onToSignIn(): void;
}

export function Invitation({ token, onAccepted, onToSignIn }: InvitationProps) {
  const [check, setCheck] = useState<Check | null>(null);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  useEffect(() => {
    post<Check>('/api/invite/check', { token }).then(setCheck, () => setCheck({ valid: false, reason: 'invalid' }));
  }, [token]);

  if (!check) return <p className="muted">Checking your invitation…</p>;
  if (!check.valid) {
    const expired = check.reason === 'expired';
    return (
      <div className="twofa">
        <h2 className="twofa-title">{expired ? 'This invitation has expired' : 'This link is not valid'}</h2>
        <p className="muted">{expired
          ? 'Invitation links work for 3 days. Ask your provider to send a new one.'
          : 'It may have been used already or replaced by a newer invitation. Ask your provider for a new one, or sign in if you have already set your password.'}</p>
        <button className="btn primary wide" data-to-signin="" onClick={onToSignIn}>Go to sign-in</button>
      </div>
    );
  }

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const typed = new FormData(form);
    setError('');
    if (!form.reportValidity()) return;
    if (typed.get('password') !== typed.get('password2')) {
      setError("The two passwords don't match.");
      return;
    }
    setSending(true);
    try {
      onAccepted((await post<InvitationAccepted>('/api/invite/accept', { token, password: typed.get('password') })).email);
    } catch (err) {
      setError((err as Error).message);
      setSending(false);
    }
  };
  return (
    <form className="twofa" id="invite-form" noValidate onSubmit={submit}>
      <h2 className="twofa-title">Set your password</h2>
      <p className="muted">Welcome! Choose a password for <strong>{check.email}</strong>. You'll use it with this email to sign in.</p>
      {/* For the password manager: which account this password belongs to. */}
      <input type="email" name="username" defaultValue={check.email} autoComplete="username" hidden />
      <label>New password
        <input name="password" type="password" required minLength={12} maxLength={200} autoComplete="new-password" autoFocus />
        <span className="hint">At least 12 characters. A passphrase of several words works well.</span>
      </label>
      <label>Repeat the password
        <input name="password2" type="password" required minLength={12} maxLength={200} autoComplete="new-password" />
      </label>
      {check.requireTotp && <p className="muted small">At your first sign-in you'll also set up two-factor authentication with an authenticator app.</p>}
      <p className="form-error" role="alert">{error}</p>
      <button className="btn primary wide" disabled={sending}>Set password</button>
    </form>
  );
}
