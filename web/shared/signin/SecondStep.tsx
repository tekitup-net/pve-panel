// The second step of a sign-in, after a right password or after single sign-on: a code of the authenticator app or
// a recovery code, or the set-up of two-factor for somebody who must have it and has none yet.
import { type FormEvent, useState } from 'react';
import type { Activated, Me, SecondStage, TwoFactorSetup } from '../../../src/auth/auth.types.ts';
import { CodeInput, SetupWizard } from '../account/Setup.tsx';
import { post } from '../api.ts';
import { toast } from '../ui.ts';
import { t } from '../lang.ts';

export interface SecondStepProps {
  stage: SecondStage;
  email: string;
  onSignedIn(account: Me): void;
  /** Back to the email and the password. */
  onRestart(): void;
}

export function SecondStep({ stage, email, onSignedIn, onRestart }: SecondStepProps) {
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);

  if (stage === 'setup') {
    return (
      <SetupWizard
        title={t('Set up two-factor authentication')}
        intro={t('Your account requires a second step when signing in. Set it up once now; it takes about a minute.')}
        email={email}
        begin={() => post<TwoFactorSetup>('/api/auth/2fa/setup')}
        activate={(code) => post<Activated>('/api/auth/2fa/activate', { code })}
        // The recovery codes were shown: they do not travel further with the account.
        onDone={({ id, email: address, isAdmin }) => onSignedIn({ id, email: address, isAdmin })}
        onCancel={onRestart}
      />
    );
  }

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const code = form.elements.namedItem('code') as HTMLInputElement;
    setError('');
    if (!form.reportValidity()) return;
    setSending(true);
    try {
      onSignedIn(await post<Me>('/api/auth/2fa/verify', { code: code.value.trim() }));
    } catch (err) {
      const { message } = err as Error;
      // The five minutes for the second step are over: the password again.
      if (message === t('The sign-in took too long. Please start again.')) { toast(message, 'error'); onRestart(); return; }
      setError(message);
      setSending(false);
      code.select();
    }
  };
  return (
    // A new form for the other kind of code: empty, without the error, with the focus.
    <form className="twofa" noValidate onSubmit={submit} key={String(recovery)}>
      <h2 className="twofa-title">{t('Two-factor authentication')}</h2>
      <p className="muted">{recovery
        ? t('Enter one of your recovery codes. Each code works once.')
        : t('Enter the 6-digit code from your authenticator app.')}</p>
      {recovery
        ? <input name="code" required autoComplete="off" spellCheck={false} className="code-input small-code" placeholder="xxxx-xxxx" aria-label={t('Recovery code')} autoFocus />
        : <CodeInput />}
      <p className="form-error" role="alert">{error}</p>
      <button className="btn primary wide" disabled={sending}>{t('Sign in')}</button>
      <div className="row twofa-links">
        <button type="button" className="link-btn" data-switch="" onClick={() => { setRecovery(!recovery); setError(''); }}>{recovery ? t('Use the authenticator app instead') : t('Use a recovery code instead')}</button>
        <button type="button" className="link-btn" data-back="" onClick={onRestart}>{t('Back')}</button>
      </div>
    </form>
  );
}
