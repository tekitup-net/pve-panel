// The page "Account": who is signed in, and the security of their account.
import { useQuery } from '@tanstack/react-query';
import type { AccountEvent } from '../../../src/auth/auth.types.ts';
import { Passkeys } from '../../shared/account/Passkeys.tsx';
import { TwoFactor } from '../../shared/account/TwoFactor.tsx';
import { get } from '../../shared/api.ts';
import { rich, t, when } from '../../shared/lang.ts';
import { Events } from '../Events.tsx';

// By the name that audit() gave the action: the sign-ins, and what changed how one signs in.
const WORDS: Record<string, string> = {
  login: t('Signed in'), login_failed: t('Failed sign-in'), passkey_added: t('Passkey added'), passkey_removed: t('Passkey removed'),
  twofa_enabled: t('Two-factor authentication is on'), twofa_disabled: t('Two-factor authentication is off'), twofa_recovery_codes: t('New recovery codes'),
};

export interface AccountProps {
  email: string;
  /** The version of the panel, when customers may see it. */
  version?: string | null;
}

export function Account({ email, version }: AccountProps) {
  const events = useQuery({ queryKey: ['account-activity'], queryFn: () => get<AccountEvent[]>('/api/account/activity'), refetchOnWindowFocus: false });
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{t('Account')}</h1>
          <p className="lede">{t('Signed in as {email}.', { email })}</p>
        </div>
      </header>
      <div id="security"><TwoFactor email={email} /></div>
      <div id="passkeys" className="account-section"><Passkeys /></div>
      {events.data && (
        <div className="account-section">
          <div className="section-head"><h2>{t('Activity')}</h2></div>
          <Events id="account-activity" lines={events.data.filter((e) => WORDS[e.action]).map((e) => ({ what: WORDS[e.action], when: when(e.at), by: e.ip ?? '' }))} />
        </div>
      )}
      {version && (
        <section className="security-card about-panel">
          <div>
            <h2 className="twofa-title">{t('About this panel')}</h2>
            <p className="muted">{rich('You\'re using version <b>{version}</b>.', { b: (s) => <span className="mono">{s}</span> }, { version })}</p>
          </div>
        </section>
      )}
    </div>
  );
}
