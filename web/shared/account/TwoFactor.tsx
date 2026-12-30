// "Two-factor authentication" of one's own account: its state, turning it on and off, new recovery codes.
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { RecoveryCodes as Codes, TwoFactorSetup, TwoFactorState } from '../../../src/auth/auth.types.ts';
import { get, post } from '../api.ts';
import { confirmAction, fail, promptText, toast } from '../ui.ts';
import { RecoveryCodes, SetupWizard } from './Setup.tsx';
import { t } from '../lang.ts';

const askCode = (text: string, okLabel: string, danger = false): Promise<string | null> => promptText(text, {
  hint: t('The 6-digit code from your authenticator app, or a recovery code.'), okLabel, minLength: 6, danger,
});

export function TwoFactor({ email }: { email: string }) {
  // Asked each time the page opens, kept for nobody else: the next person to sign in here has another account.
  const state = useQuery({ queryKey: ['account', '2fa'], queryFn: () => get<TwoFactorState>('/api/account/2fa'), gcTime: 0, refetchOnWindowFocus: false });
  const [setting, setSetting] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  useEffect(() => { if (state.error) fail(state.error); }, [state.error]);
  // Back to the card, with the state as it is now.
  const card = () => { setSetting(false); setCodes(null); state.refetch(); };

  if (setting) {
    return (
      <SetupWizard
        title={t('Turn on two-factor authentication')}
        email={email}
        begin={() => post<TwoFactorSetup>('/api/account/2fa/setup')}
        activate={(code) => post<Codes>('/api/account/2fa/activate', { code })}
        onDone={() => { toast(t('Two-factor authentication is on')); card(); }}
        onCancel={card}
      />
    );
  }
  if (codes) return <RecoveryCodes codes={codes} email={email} continueLabel={t('Done')} onContinue={card} />;
  const s = state.data;
  if (state.isError) return null;
  if (!s || state.isFetching) return <p className="muted">{t('Loading…')}</p>;

  if (!s.enabled) {
    return (
      <section className="security-card">
        <div>
          <h2 className="twofa-title">{t('Two-factor authentication')} <span className="pill">{t('Off')}</span></h2>
          <p className="muted">{t('Protect your account with a code from your phone in addition to your password. Even if someone learns your password, they can\'t sign in without your phone.')}</p>
        </div>
        <button className="btn primary" data-enable="" onClick={() => setSetting(true)}>{t('Turn on')}</button>
      </section>
    );
  }

  const newCodes = async () => {
    const code = await askCode(t('Confirm with a code to create new recovery codes. The old ones stop working.'), t('Create new codes'));
    if (!code) return;
    try {
      setCodes((await post<Codes>('/api/account/2fa/recovery-codes', { code })).recoveryCodes);
    } catch (err) { fail(err); }
  };
  const turnOff = async () => {
    if (!(await confirmAction(t('Turn off two-factor authentication? Signing in will only need your password.'), t('Continue')))) return;
    const code = await askCode(t('Confirm with a code to turn off two-factor authentication.'), t('Turn off'), true);
    if (!code) return;
    try {
      await post('/api/account/2fa/disable', { code });
      toast(t('Two-factor authentication is off'));
      card();
    } catch (err) { fail(err); }
  };
  return (
    <section className="security-card">
      <div>
        <h2 className="twofa-title">{t('Two-factor authentication')} <span className="pill pill-running">{t('On')}</span></h2>
        <p className="muted">{t('Signing in needs your password and a code from your authenticator app.')}{s.required ? ` ${t('Your provider requires it for your account.')}` : ''}</p>
        <p className={`small ${s.recoveryCodesLeft <= 3 ? 'warn-text' : 'muted'}`}>{t('{n} of 10 recovery codes left.', { n: s.recoveryCodesLeft })}</p>
      </div>
      <div className="row">
        <button className="btn" data-codes="" onClick={newCodes}>{t('New recovery codes')}</button>
        {!s.required && <button className="btn danger" data-disable="" onClick={turnOff}>{t('Turn off')}</button>}
      </div>
    </section>
  );
}
