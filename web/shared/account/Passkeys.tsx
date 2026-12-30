// "Passkeys" of one's own account: the list, adding one on this device, renaming, removing.
import { startRegistration } from '@simplewebauthn/browser';
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { NewPasskeyQuestion, Passkey, PasskeyAdded, PasskeyList } from '../../../src/auth/auth.types.ts';
import { get, post } from '../api.ts';
import { friendly, passkeysSupported } from '../signin/passkey.ts';
import { api, confirmAction, fail, promptText, toast } from '../ui.ts';

// A name to propose, e.g. "Windows", "iPhone", "Mac"
function deviceName() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/Mac OS X/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Linux/.test(ua)) return 'Linux';
  return 'Passkey';
}

const when = (time: string | null) => (time ? new Date(`${time.replace(' ', 'T')}Z`).toLocaleDateString() : 'never');
const one = (id: string) => `/api/account/passkeys/${encodeURIComponent(id)}`;

export function Passkeys() {
  // Asked each time the page opens, kept for nobody else: the next person to sign in here has another account.
  const list = useQuery({ queryKey: ['account', 'passkeys'], queryFn: () => get<PasskeyList>('/api/account/passkeys'), gcTime: 0, refetchOnWindowFocus: false });
  useEffect(() => { if (list.error) fail(list.error); }, [list.error]);
  if (!list.data) return null;
  const { available, passkeys } = list.data;

  const add = async () => {
    // A session of more than 15 minutes must show the password again: a stolen session cannot add its own passkey.
    let asked = await post<NewPasskeyQuestion>('/api/account/passkeys/options', {}).catch((err: Error) => err);
    if (asked instanceof Error) {
      if (!/password/i.test(asked.message)) return fail(asked);
      const password: string | null = await promptText('Confirm with your password to add a passkey.', {
        type: 'password', okLabel: 'Continue', minLength: 1,
        hint: 'You signed in a while ago. This makes sure it is really you.',
      });
      if (!password) return;
      try { asked = await post<NewPasskeyQuestion>('/api/account/passkeys/options', { password }); } catch (err) { return fail(err); }
    }
    let response;
    try {
      response = await startRegistration({ optionsJSON: asked.options });
    } catch (err) {
      const sentence = friendly(err, 'be created');
      if (sentence) toast(sentence, 'error');
      return;
    }
    const name: string | null = await promptText('Name this passkey', {
      value: deviceName(), okLabel: 'Save', minLength: 1,
      hint: 'So you can tell your passkeys apart, e.g. "Laptop" or "YubiKey".',
    });
    try {
      const added = await post<PasskeyAdded>('/api/account/passkeys', { key: asked.key, response, name: name || deviceName() });
      toast(`Passkey “${added.name}” added. Next time, choose “Sign in with a passkey”.`);
      list.refetch();
    } catch (err) { fail(err); }
  };
  const rename = async (p: Passkey) => {
    const name: string | null = await promptText('New name for this passkey', { value: p.name, minLength: 1 });
    if (!name) return;
    try { await api(one(p.id), { method: 'PATCH', body: { name } }); list.refetch(); } catch (err) { fail(err); }
  };
  const remove = async (p: Passkey) => {
    if (!(await confirmAction(`Remove the passkey “${p.name}”? You can no longer sign in with it.`, 'Remove'))) return;
    try { await api(one(p.id), { method: 'DELETE' }); toast('Passkey removed'); list.refetch(); } catch (err) { fail(err); }
  };

  return (
    <section className="security-card passkeys-card">
      <div>
        <h2 className="twofa-title">Passkeys {passkeys.length ? <span className="pill pill-running">{passkeys.length}</span> : <span className="pill">None</span>}</h2>
        <p className="muted">Sign in with your fingerprint, face, device PIN or a security key instead of a password and code.
          Passkeys can't be phished: they only work on this panel's address.</p>
        {!available ? <p className="small warn-text">Passkeys need the panel to be opened by its domain name over https (or on localhost).</p>
          : !passkeysSupported() && <p className="small warn-text">This browser can’t use passkeys here.</p>}
        {passkeys.length > 0 && (
          <ul className="passkey-list">
            {passkeys.map((p) => (
              <li key={p.id} data-passkey={p.id}>
                <div>
                  <strong>{p.name}</strong>
                  <span className="muted small">{p.synced ? 'Synced passkey' : 'This device or security key'} · added {when(p.createdAt)} · last used {when(p.lastUsedAt)}</span>
                </div>
                <div className="row">
                  <button className="btn ghost" data-rename-passkey="" onClick={() => rename(p)}>Rename</button>
                  <button className="btn danger" data-remove-passkey="" onClick={() => remove(p)}>Remove</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="row"><button className="btn primary" data-add-passkey="" disabled={!(available && passkeysSupported())} onClick={add}>Add a passkey</button></div>
    </section>
  );
}
