// "Passkeys" of one's own account: the list, adding one on this device, renaming, removing.
import { startRegistration } from '@simplewebauthn/browser';
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { NewPasskeyQuestion, Passkey, PasskeyAdded, PasskeyList } from '../../../src/auth/auth.types.ts';
import { get, post } from '../api.ts';
import { friendly, passkeysSupported } from '../signin/passkey.ts';
import { api, confirmAction, fail, promptText, toast } from '../ui.ts';
import { lang, t } from '../lang.ts';

// A name to propose, e.g. "Windows", "iPhone", "Mac"
function deviceName() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/Mac OS X/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Linux/.test(ua)) return 'Linux';
  return t('Passkey');
}

const when = (time: string | null) => (time ? new Date(`${time.replace(' ', 'T')}Z`).toLocaleDateString(lang) : t('never'));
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
      if (!/password|mot de passe/i.test(asked.message)) return fail(asked); // the server asks for the password again
      const password: string | null = await promptText(t('Confirm with your password to add a passkey.'), {
        type: 'password', okLabel: t('Continue'), minLength: 1,
        hint: t('You signed in a while ago. This makes sure it is really you.'),
      });
      if (!password) return;
      try { asked = await post<NewPasskeyQuestion>('/api/account/passkeys/options', { password }); } catch (err) { return fail(err); }
    }
    let response;
    try {
      response = await startRegistration({ optionsJSON: asked.options });
    } catch (err) {
      const sentence = friendly(err, "The passkey couldn't be created: {message}");
      if (sentence) toast(sentence, 'error');
      return;
    }
    const name: string | null = await promptText(t('Name this passkey'), {
      value: deviceName(), okLabel: t('Save'), minLength: 1,
      hint: t('So you can tell your passkeys apart, e.g. "Laptop" or "YubiKey".'),
    });
    try {
      const added = await post<PasskeyAdded>('/api/account/passkeys', { key: asked.key, response, name: name || deviceName() });
      toast(t('Passkey “{name}” added. Next time, choose “Sign in with a passkey”.', { name: added.name }));
      list.refetch();
    } catch (err) { fail(err); }
  };
  const rename = async (p: Passkey) => {
    const name: string | null = await promptText(t('New name for this passkey'), { value: p.name, okLabel: t('Save'), minLength: 1 });
    if (!name) return;
    try { await api(one(p.id), { method: 'PATCH', body: { name } }); list.refetch(); } catch (err) { fail(err); }
  };
  const remove = async (p: Passkey) => {
    if (!(await confirmAction(t('Remove the passkey “{name}”? You can no longer sign in with it.', { name: p.name }), t('Remove')))) return;
    try { await api(one(p.id), { method: 'DELETE' }); toast(t('Passkey removed')); list.refetch(); } catch (err) { fail(err); }
  };

  return (
    <section className="security-card passkeys-card">
      <div>
        <h2 className="twofa-title">{t('Passkeys')} {passkeys.length ? <span className="pill pill-running">{passkeys.length}</span> : <span className="pill">{t('None')}</span>}</h2>
        <p className="muted">{t('Sign in with your fingerprint, face, device PIN or a security key instead of a password and code. Passkeys can\'t be phished: they only work on this panel\'s address.')}</p>
        {!available ? <p className="small warn-text">{t('Passkeys need the panel to be opened by its domain name over https (or on localhost).')}</p>
          : !passkeysSupported() && <p className="small warn-text">{t('This browser can’t use passkeys here.')}</p>}
        {passkeys.length > 0 && (
          <ul className="passkey-list">
            {passkeys.map((p) => (
              <li key={p.id} data-passkey={p.id}>
                <div>
                  <strong>{p.name}</strong>
                  <span className="muted small">{p.synced ? t('Synced passkey') : t('This device or security key')} · {t('added {date}', { date: when(p.createdAt) })} · {t('last used {date}', { date: when(p.lastUsedAt) })}</span>
                </div>
                <div className="row">
                  <button className="btn ghost" data-rename-passkey="" onClick={() => rename(p)}>{t('Rename')}</button>
                  <button className="btn danger" data-remove-passkey="" onClick={() => remove(p)}>{t('Remove')}</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="row"><button className="btn primary" data-add-passkey="" disabled={!(available && passkeysSupported())} onClick={add}>{t('Add a passkey')}</button></div>
    </section>
  );
}
