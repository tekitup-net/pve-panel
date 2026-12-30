// The page "Your account": the security of the admin's own account.
import { Passkeys } from '../../shared/account/Passkeys.tsx';
import { TwoFactor } from '../../shared/account/TwoFactor.tsx';
import { Head } from '../Head.tsx';

export function Account({ email }: { email: string }) {
  return (
    <>
      <Head title="Your account" line={email} />
      <div id="admin-2fa"><TwoFactor email={email} /></div>
      <div id="admin-passkeys" className="account-section"><Passkeys /></div>
    </>
  );
}
