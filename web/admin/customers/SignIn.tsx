// How a person signs in: the second factor asked or not, and what to take away after a lost phone or a lost key.
import { api, confirmAction, fail, toast } from '../../shared/ui.js';
import { Dialog, type ForUser } from './Dialog.tsx';

export function SignIn({ user, close, reload }: ForUser) {
  const closed = async (value: string, form: FormData) => {
    close();
    if (!user) return;
    const required = form.has('required');
    if (value === 'ok' && required !== user.totpRequired) {
      try {
        await api(`/api/admin/users/${user.id}`, { method: 'PATCH', body: { totpRequired: required } });
        toast(required ? `Two-factor authentication is now required for ${user.email}` : `Two-factor authentication is optional for ${user.email}`);
      } catch (err) { fail(err); }
    }
    // reset: one of the three buttons below took something away.
    if (value === 'ok' || value === 'reset') await reload();
  };
  const take = async (dialog: HTMLDialogElement, question: string, okLabel: string, body: object, done: string) => {
    if (!user || !await confirmAction(question, okLabel)) return;
    try {
      await api(`/api/admin/users/${user.id}`, { method: 'PATCH', body });
      toast(done);
      dialog.close('reset');
    } catch (err) { fail(err); }
  };
  return (
    <Dialog id="twofa-admin" open={!!user} closed={closed}>
      {user && (
        <form method="dialog" id="twofa-admin-form" className="limits-form">
          <h2 id="ta-title" className="h2">Sign-in for {user.email}</h2>
          <h3 className="small-head">Two-factor authentication</h3>
          <p id="ta-state">{user.totpEnabled ? <><span className="pill pill-running">On</span> The user has set it up.</>
            : user.totpRequired ? <><span className="pill pill-busy">Required</span> The user sets it up at the next sign-in.</>
              : <><span className="pill">Off</span> The user signs in with password only.</>}</p>
          <label className="check">
            <input type="checkbox" name="required" defaultChecked={user.totpRequired} />
            <span>Require two-factor authentication
              <span className="muted">If it isn't set up yet, the user has to set it up at the next sign-in before doing anything else.</span>
            </span>
          </label>
          <div id="ta-passkey-box" className="reset-box" hidden={!user.passkeyCount}>
            <p className="small muted">Has <strong id="ta-passkey-count">{user.passkeyCount} passkey{user.passkeyCount === 1 ? '' : 's'}</strong>. If a device was lost, remove them; the
              user then signs in another way and can add new passkeys.</p>
            <button
              type="button"
              className="btn"
              id="ta-remove-passkeys"
              onClick={(e) => take(e.currentTarget.closest('dialog')!, `Remove all passkeys of ${user.email}? They then sign in with password or single sign-on and can add new passkeys.`, 'Remove',
                { removePasskeys: true }, `Passkeys removed for ${user.email}`)}
            >Remove all passkeys</button>
          </div>
          <div id="ta-sso-box" className="reset-box" hidden={!user.ssoLinked}>
            <p className="small muted">Linked to single sign-on (<span id="ta-sso-issuer" className="mono">{user.ssoIssuer ?? ''}</span>). Unlink if the
              person's identity at the provider changed; the next sign-on links again by verified email.</p>
            <button
              type="button"
              className="btn"
              id="ta-unlink"
              onClick={(e) => take(e.currentTarget.closest('dialog')!, `Unlink ${user.email} from single sign-on? The next single sign-on links the account again by verified email, or is refused.`, 'Unlink',
                { unlinkSso: true }, `${user.email} unlinked from single sign-on`)}
            >Unlink single sign-on</button>
          </div>
          <div id="ta-reset-box" className="reset-box" hidden={!user.totpEnabled}>
            <p className="small muted">Lost phone and recovery codes? Resetting removes two-factor authentication from the
              account. If it's required, the user sets it up again at the next sign-in. Only do this after
              confirming who is asking.</p>
            <button
              type="button"
              className="btn danger"
              id="ta-reset"
              onClick={(e) => take(e.currentTarget.closest('dialog')!, `Reset two-factor authentication for ${user.email}? Their authenticator app and recovery codes stop working.`, 'Reset',
                { resetTotp: true }, `Two-factor authentication reset for ${user.email}`)}
            >Reset two-factor authentication</button>
          </div>
          <div className="row end">
            <button value="cancel" className="btn ghost" formNoValidate>Cancel</button>
            <button value="ok" className="btn primary">Save</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
