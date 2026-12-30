// Setting up two-factor authentication: the QR code with the first code, then the recovery codes. The account page
// shows it, and the sign-in of somebody who must have two-factor and has none yet.
import { type FormEvent, useEffect, useState } from 'react';
import type { RecoveryCodes as Codes, TwoFactorSetup } from '../../../src/auth/auth.types.ts';
import { fail, toast } from '../ui.ts';
import { t } from '../lang.ts';

/** The field for a code of the authenticator app. */
export function CodeInput() {
  return (
    <input
      name="code"
      required
      inputMode="numeric"
      autoComplete="one-time-code"
      className="code-input"
      maxLength={6}
      pattern="[0-9]{6}"
      placeholder="000000"
      aria-label={t('6-digit code')}
      autoFocus
    />
  );
}

function download(codes: string[], email: string) {
  const text = [t('Recovery codes for {email}', { email }), t('Each code works once. Keep them somewhere safe.'), '', ...codes, ''].join('\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: 'recovery-codes.txt' });
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

interface RecoveryCodesProps {
  codes: string[];
  email: string;
  continueLabel?: string;
  /** Once the person said that the codes are saved. */
  onContinue(): void;
}

/** New recovery codes: they are shown this once. */
export function RecoveryCodes({ codes, email, continueLabel = t('Continue'), onContinue }: RecoveryCodesProps) {
  const [saved, setSaved] = useState(false);
  const copy = () => navigator.clipboard?.writeText(codes.join('\n'))
    .then(() => toast(t('Recovery codes copied')))
    .catch(() => toast(t('Copy failed. Use Download instead.'), 'error'));
  return (
    <div className="twofa">
      <h2 className="twofa-title">{t('Save your recovery codes')}</h2>
      <p className="muted">{t('If you lose your phone, sign in with one of these codes instead of the 6-digit code. Each code works once. They won\'t be shown again.')}</p>
      <ul className="recovery-grid">{codes.map((c) => <li key={c} className="mono">{c}</li>)}</ul>
      <div className="row">
        <button type="button" className="btn" data-dl="" onClick={() => download(codes, email)}>{t('Download')}</button>
        <button type="button" className="btn" data-copy="" onClick={copy}>{t('Copy')}</button>
      </div>
      <label className="check saved-check">
        <input type="checkbox" data-saved="" onChange={(e) => setSaved(e.target.checked)} /><span>{t('I have saved these codes')}</span>
      </label>
      <button type="button" className="btn primary wide" data-continue="" disabled={!saved} onClick={onContinue}>{continueLabel}</button>
    </div>
  );
}

interface SetupWizardProps<Done extends Codes> {
  title: string;
  intro?: string;
  email: string;
  /** Asks the API for a new key. */
  begin(): Promise<TwoFactorSetup>;
  /** Sends the first code of the app: two-factor is on when the API accepts it. */
  activate(code: string): Promise<Done>;
  /** After the person saved the recovery codes. */
  onDone(result: Done): void;
  onCancel(): void;
}

export function SetupWizard<Done extends Codes>({ title, intro, email, begin, activate, onDone, onCancel }: SetupWizardProps<Done>) {
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  useEffect(() => {
    let left = false;
    begin().then((s) => { if (!left) setSetup(s); }, (err) => { if (!left) { fail(err); onCancel(); } });
    return () => { left = true; };
  }, []);

  if (done) return <RecoveryCodes codes={done.recoveryCodes} email={email} onContinue={() => onDone(done)} />;
  if (!setup) return <p className="muted">{t('Preparing…')}</p>;

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const code = form.elements.namedItem('code') as HTMLInputElement;
    setError('');
    if (!form.reportValidity()) return;
    setSending(true);
    try {
      setDone(await activate(code.value.trim()));
    } catch (err) {
      setError((err as Error).message);
      setSending(false);
      code.select();
    }
  };
  return (
    <form className="twofa" noValidate onSubmit={submit}>
      <h2 className="twofa-title">{title}</h2>
      {intro && <p className="muted">{intro}</p>}
      <ol className="twofa-steps">
        <li>{t('Install an authenticator app on your phone, for example Google Authenticator or Microsoft Authenticator.')}</li>
        <li>{t('In the app, add an account and scan this code.')}
          {/* The drawing comes from our own server (src/totp.ts), never from what a person wrote. */}
          <div className="twofa-qr" aria-label={t('QR code for your authenticator app')} dangerouslySetInnerHTML={{ __html: setup.qrSvg }} />
          <details className="twofa-manual"><summary>{t('Can\'t scan it? Enter the key by hand')}</summary>
            <p className="mono selectable">{setup.key}</p>
            <p className="muted small">{t('Type: time-based, 6 digits, every 30 seconds.')}</p>
          </details>
        </li>
        <li>{t('Enter the 6-digit code the app shows:')}
          <CodeInput />
        </li>
      </ol>
      <p className="form-error" role="alert">{error}</p>
      <div className="row">
        <button className="btn primary" disabled={sending}>{t('Turn on two-factor authentication')}</button>
        <button type="button" className="btn ghost" data-cancel="" onClick={onCancel}>{t('Cancel')}</button>
      </div>
    </form>
  );
}
