// The sign-in page of the customer panel and of the administration: email and password, a passkey, single sign-on,
// then the second step; and what the provider of single sign-on sends back ("/?sso_error=…", "/?sso=2fa").
import { type FormEvent, useEffect, useRef, useState } from 'react';
import type { Me, PendingStep, SecondStage, SignedIn, SignInOptions } from '../../../src/auth/auth.types.ts';
import { get, post } from '../api.ts';
import { Brand } from '../Brand.tsx';
import { toast } from '../ui.ts';
import { Invitation } from './Invitation.tsx';
import { passkeysSupported, signInWithPasskey } from './passkey.ts';
import { SecondStep } from './SecondStep.tsx';
import { t } from '../lang.ts';

const SSO_ERRORS: Record<string, string> = {
  not_found: t("There's no account for this sign-in. Ask your provider to add you."),
  not_admin: t("This account isn't an administrator."),
  email_unverified: t("Your identity provider hasn't confirmed your email address, so it can't be matched to an account."),
  no_email: t("The identity provider didn't share an email address. The email scope must be allowed for this app."),
  domain: t("Single sign-on isn't allowed for your email domain."),
  linked_other: t('Your account is already linked to a different single sign-on identity. Ask your provider to unlink it.'),
  denied: t('Sign-in was cancelled at the identity provider.'),
  passkey: t('This account signs in with its passkey.'),
  expired: t("The sign-in couldn't be completed in this browser. Please try again. If it keeps happening, your administrator can see the reason in the activity log."),
  unavailable: t('Single sign-on is unavailable right now. Try again later.'),
  failed: t("Single sign-on didn't work. Please try again."),
};

// Until the API says which ways to sign in there are, and if it cannot say: a password.
let known: SignInOptions = { password: true, passkeys: false, oidc: { enabled: false } };
// Asked when the page loads, not when the sign-in opens: it then opens with the right buttons.
const asked = get<SignInOptions>('/api/auth/options').then((options) => (known = options), () => known);

export interface SignInProps {
  portal: 'customer' | 'admin';
  /** The product name, once the API gave it (applyBrand of icons.ts). */
  brand: Promise<string>;
  /** How many times the page was shown: each time starts again from the email and the password. */
  visit: number;
  /** The token of an invitation link, already taken out of the address bar (customer panel, first visit). */
  invitation?: string | null;
  onSignedIn(account: Me): void;
}

export function SignIn(props: SignInProps) {
  const [options, setOptions] = useState(known);
  // "Sign in with a password" was clicked: its fields stay for the next visits.
  const [typing, setTyping] = useState(false);
  useEffect(() => { asked.then(setOptions); }, []);
  return <Visit key={props.visit} {...props} options={options} typing={typing} type={() => setTyping(true)} />;
}

type Step =
  | { at: 'form'; email?: string } // email: of the invitation that was just accepted
  | { at: 'second'; stage: SecondStage; email: string }
  | { at: 'invitation'; token: string };

// What followed single sign-on is in the address when the page loads: it is read once.
let resumed = false;

function Visit({ portal, brand, invitation, onSignedIn, options, typing, type }: SignInProps & { options: SignInOptions; typing: boolean; type(): void }) {
  const [step, setStep] = useState<Step>(invitation ? { at: 'invitation', token: invitation } : { at: 'form' });
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [asking, setAsking] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (step.at !== 'form') return;
    const field = (name: string) => form.current?.elements.namedItem(name) as HTMLInputElement;
    if (!step.email) return field('email').focus();
    field('email').value = step.email;
    field('password').focus();
  }, [step, typing]);

  useEffect(() => {
    if (resumed) return;
    resumed = true;
    const params = new URLSearchParams(location.search);
    const failed = params.get('sso_error');
    const second = params.get('sso') === '2fa';
    if (!failed && !second) return;
    history.replaceState(null, '', location.pathname + location.hash);
    if (failed) return setError(Object.hasOwn(SSO_ERRORS, failed) ? SSO_ERRORS[failed] : SSO_ERRORS.failed);
    get<PendingStep>('/api/auth/2fa/pending').then((waits) => setStep({ at: 'second', ...waits }), () => setError(SSO_ERRORS.expired));
  }, []);

  // Nothing of the sign-in stays behind the panel: no code, no second step.
  const signedIn = (account: Me) => { setStep({ at: 'form' }); setError(''); onSignedIn(account); };
  const restart = () => setStep({ at: 'form' });

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fields = e.currentTarget;
    const email = String(new FormData(fields).get('email'));
    setError('');
    setSending(true);
    try {
      const answer = await post<SignedIn>('/api/auth/login', { email, password: new FormData(fields).get('password') });
      fields.reset();
      if ('twoFactor' in answer) setStep({ at: 'second', stage: answer.twoFactor, email });
      else signedIn(answer);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  };
  const withPasskey = async () => {
    setError('');
    setAsking(true);
    try {
      const account = await signInWithPasskey();
      if (account) signedIn(account);
    } catch (err) {
      setError((err as Error).message);
    }
    setAsking(false);
  };

  const sso = options.oidc.enabled ? options.oidc : null;
  const passkey = options.passkeys && passkeysSupported();
  // With single sign-on, a password is for the few: its fields wait for a click.
  const behind = !!sso && options.password && !typing;
  const hide = !options.password || behind;
  return (
    <>
      <form id="login-form" className="login-box" noValidate hidden={step.at !== 'form'} ref={form} onSubmit={submit}>
        <Head portal={portal} brand={brand} />
        <h1>{portal === 'admin' ? 'Administration' : t('Sign in')}</h1>
        {passkey && (
          <button type="button" className="btn passkey-btn wide" disabled={asking} onClick={withPasskey}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5 1.3 0 2.5.3 3.5.9" /><circle cx="17.5" cy="13.5" r="2.5" /><path d="M17.5 16v5l1.5-1.2M17.5 18.6l1.3 1" /></svg>
            <span>{t('Sign in with a passkey')}</span>
          </button>
        )}
        {sso && (
          <a className="btn sso-btn wide primary" href={sso.startUrl}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 4.5h4.5v15H14" /><path d="M10 8l4 4-4 4M14 12H4.5" /></svg>
            <span>{sso.label}</span>
          </a>
        )}
        {behind && <button type="button" className="btn ghost wide password-btn" onClick={type}>{t('Sign in with a password')}</button>}
        {!sso && passkey && options.password && <div className="or-divider" role="separator"><span>{t('or with your password')}</span></div>}
        <label hidden={hide}>{t('Email')}
          <input name="email" type="email" autoComplete="username" required />
        </label>
        <label hidden={hide}>{t('Password')}
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        <p id="login-error" className="form-error" role="alert">{error}</p>
        <button type="submit" className={portal === 'admin' ? 'btn primary' : 'btn primary wide'} hidden={hide} disabled={sending}>{t('Sign in')}</button>
      </form>
      <div id="login-2fa" className="login-box" hidden={step.at === 'form'}>
        {step.at === 'second' && <SecondStep stage={step.stage} email={step.email} onSignedIn={signedIn} onRestart={restart} />}
        {step.at === 'invitation' && (
          <Invitation
            token={step.token}
            onToSignIn={restart}
            onAccepted={(email) => { type(); setStep({ at: 'form', email }); toast(t('Your password is set. Sign in now.')); }}
          />
        )}
      </div>
    </>
  );
}

/** The logo and the product name above the form. */
function Head({ portal, brand }: Pick<SignInProps, 'portal' | 'brand'>) {
  return portal === 'admin'
    ? <div className="login-brand" style={{ color: 'var(--ink)' }}><Brand brand={brand} size={28} /></div>
    : <div className="login-brand small"><Brand brand={brand} size={32} /><span className="tag">Beta</span></div>;
}
