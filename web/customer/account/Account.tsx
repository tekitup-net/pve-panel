// The page "Account": who is signed in, and the security of their account.
import { Passkeys } from '../../shared/account/Passkeys.tsx';
import { TwoFactor } from '../../shared/account/TwoFactor.tsx';
import { rich, t } from '../../shared/lang.ts';

export interface AccountProps {
  email: string;
  /** The version of the panel, when customers may see it. */
  version?: string | null;
}

export function Account({ email, version }: AccountProps) {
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
