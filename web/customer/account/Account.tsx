// The page "Account": who is signed in, and the security of their account.
import { Passkeys } from '../../shared/account/Passkeys.tsx';
import { TwoFactor } from '../../shared/account/TwoFactor.tsx';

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
          <h1>Account</h1>
          <p className="lede">Signed in as {email}.</p>
        </div>
      </header>
      <div id="security"><TwoFactor email={email} /></div>
      <div id="passkeys" className="account-section"><Passkeys /></div>
      {version && (
        <section className="security-card about-panel">
          <div>
            <h2 className="twofa-title">About this panel</h2>
            <p className="muted">You're using version <span className="mono">{version}</span>.</p>
          </div>
        </section>
      )}
    </div>
  );
}
