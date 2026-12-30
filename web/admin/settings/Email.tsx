// How the panel sends email (SMTP), and a test message to check it end to end.
import { type FormEvent, useState } from 'react';
import type { EmailChange, EmailSettings, MailSecurity } from '../../../src/admin/settings.types.ts';
import { get, post } from '../../shared/api.ts';
import { Icon } from '../../shared/Icon.tsx';
import { api, confirmAction, fail, toast } from '../../shared/ui.js';
import { utc } from '../lists.ts';

const USUAL_PORT: Record<MailSecurity, number> = { starttls: 587, tls: 465, none: 25 };

// Plain SMTP with a password sends that password unencrypted
const plainWarning = (security: string, username: string) => (security === 'none' && username
  ? 'Without encryption the SMTP password travels unencrypted. Use this only for a mail relay inside your own network.'
  : '');

interface Props {
  email: EmailSettings;
  saved(now: EmailSettings): void;
}

function EmailForm({ email: e, saved }: Props) {
  const [warning, setWarning] = useState(plainWarning(e.security, e.username));
  const warn = (f: HTMLFormElement) => setWarning(plainWarning(f.security.value, f.username.value));

  const save = async (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const f = ev.currentTarget;
    if (!f.reportValidity()) return;
    const body: EmailChange = {
      host: f.host.value.trim(),
      port: Number(f.port.value),
      security: f.security.value,
      username: f.username.value.trim(),
      fromName: f.fromName.value.trim(),
      fromAddress: f.fromAddress.value.trim(),
      panelUrl: f.panelUrl.value.trim(),
    };
    if (f.clearPassword?.checked) body.password = '';
    else if (f.password.value) body.password = f.password.value;
    try {
      const now: EmailSettings = await api('/api/admin/settings/email', { method: 'PUT', body });
      toast('Email settings saved');
      saved(now);
    } catch (err) { fail(err); }
  };
  const remove = async () => {
    if (!await confirmAction('Remove the email settings? Invitations can no longer be sent until email is set up again.', 'Remove')) return;
    try {
      await api('/api/admin/settings/email', { method: 'DELETE' });
      const now = await get<EmailSettings>('/api/admin/settings/email');
      toast('Email settings removed');
      saved(now);
    } catch (err) { fail(err); }
  };

  return (
    <form id="email-form" className="email-form" noValidate onSubmit={save} onInput={(ev) => warn(ev.currentTarget)}>
      <div className="grid-3">
        <label>SMTP server <input name="host" required defaultValue={e.host} placeholder="smtp.example.com" autoComplete="off" /></label>
        <label>
          Encryption
          <select
            name="security"
            defaultValue={e.security}
            onChange={(ev) => {
              const f = ev.currentTarget.form!;
              // suggest the usual port when it's still one of the defaults
              if (Object.values(USUAL_PORT).includes(Number(f.port.value))) f.port.value = USUAL_PORT[ev.currentTarget.value as MailSecurity];
              warn(f);
            }}
          >
            <option value="starttls">STARTTLS (587)</option>
            <option value="tls">TLS (465)</option>
            <option value="none">None (internal relay only)</option>
          </select>
        </label>
        <label>Port <input name="port" type="number" min="1" max="65535" required defaultValue={e.port} /></label>
      </div>
      <div className="grid-2">
        <label>Username <input name="username" defaultValue={e.username} autoComplete="off" placeholder="often the sender address" /></label>
        <label>
          Password
          <input name="password" type="password" autoComplete="new-password" placeholder={e.hasPassword ? 'Stored; leave empty to keep it' : ''} />
          {e.hasPassword && <span className="hint"><label className="inline-check"><input type="checkbox" name="clearPassword" /> Remove the stored password</label></span>}
        </label>
      </div>
      <div className="grid-2">
        <label>Sender name <input name="fromName" defaultValue={e.fromName} maxLength={80} /></label>
        <label>Sender address <input name="fromAddress" type="email" required defaultValue={e.fromAddress} placeholder="panel@example.com" /></label>
      </div>
      <label>
        Panel address for links
        <input name="panelUrl" type="url" required defaultValue={e.panelUrl} placeholder="https://panel.example.com" />
        <span className="hint">The customer panel's address as users open it; invitation links point there.</span>
      </label>
      <p id="email-warning" className="form-error" role="alert">{warning}</p>
      <div className="row">
        <button className="btn primary">Save</button>
        {e.configured && <button type="button" className="btn danger" data-email-remove="" onClick={remove}>Remove email settings</button>}
        {e.updatedAt && <span className="muted small">Last changed {utc(e.updatedAt).toLocaleString()}</span>}
      </div>
    </form>
  );
}

function TestForm({ me }: { me: string }) {
  const [sending, setSending] = useState(false);

  const send = async (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const f = ev.currentTarget;
    if (!f.reportValidity()) return;
    const to: string = f.to.value.trim();
    setSending(true);
    try {
      await post('/api/admin/settings/email/test', { to });
      toast(`Test email sent to ${to}`);
    } catch (err) { fail(err); }
    setSending(false);
  };

  return (
    <form id="email-test" className="vpn-form" noValidate onSubmit={send}>
      <label>Send to <input name="to" type="email" required defaultValue={me} /></label>
      <button className="btn" disabled={sending}>{sending ? 'Sending…' : 'Send test email'}</button>
    </form>
  );
}

export function EmailCards({ email: e, me, saved }: Props & { me: string }) {
  // Each save gives new forms: the values as the server keeps them, an empty password field, the test to oneself again.
  const [round, setRound] = useState(0);

  return (
    <>
      <section className="security-card settings-card">
        <div className="settings-head">
          <h2 className="twofa-title"><span className="title-ico"><Icon name="mail" /></span>Email <span className={`pill ${e.configured ? 'pill-running' : ''}`}>{e.configured ? 'Configured' : 'Not set up'}</span></h2>
          <p className="muted">
            Used to send invitations to new users. Settings are stored in the panel's database; the
            password is kept encrypted and never shown again.
          </p>
        </div>
        <EmailForm key={round} email={e} saved={(now) => { saved(now); setRound(round + 1); }} />
      </section>

      <section className="security-card settings-card" hidden={!e.configured}>
        <div className="settings-head">
          <h2 className="twofa-title"><span className="title-ico"><Icon name="mail" /></span>Send a test email</h2>
          <p className="muted">Checks the settings end to end: connection, encryption, sign-in and delivery.</p>
        </div>
        <TestForm key={round} me={me} />
      </section>
    </>
  );
}
