// TekitUp: a message at the top of the customer portal, for example before a maintenance.
import { type FormEvent, useState } from 'react';
import type { Notice, NoticeChange } from '../../../src/admin/settings.types.ts';
import { Icon } from '../../shared/Icon.tsx';
import { api, confirmAction, fail, toast } from '../../shared/ui.js';

/** canEmail: the panel can send email (the cards below). */
export function NoticeCard({ notice, canEmail, saved }: { notice: Notice; canEmail: boolean; saved(now: Notice): void }) {
  const [text, setText] = useState(notice.text);
  const [email, setEmail] = useState(false);

  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const byEmail = email && !!text.trim();
    if (byEmail && !await confirmAction('Send this message by email to every customer?', 'Send')) return;
    try {
      const now: Notice = await api('/api/admin/settings/notice', { method: 'PUT', body: { text, email: byEmail } satisfies NoticeChange });
      toast(now.emailed !== undefined ? `Shown, and sent by email to ${now.emailed} people.`
        : now.text ? 'Customers see the message within 10 seconds.' : 'The message is gone.');
      setEmail(false); // the next change is not sent again by itself
      saved(now);
      setText(now.text); // as the server keeps it: without the spaces around it
    } catch (err) { fail(err); }
  };

  return (
    <section className="security-card settings-card">
      <div className="settings-head">
        <h2 className="twofa-title"><span className="title-ico"><Icon name="info" /></span>Message for customers <span className={`pill ${notice.text ? 'pill-running' : ''}`}>{notice.text ? 'Shown' : 'None'}</span></h2>
        <p className="muted">
          Shown at the top of the panel to everyone, until you empty it.
        </p>
      </div>
      <form id="notice-form" className="email-form" onSubmit={save}>
        <label>
          Message{' '}
          <textarea
            name="text"
            rows={3}
            maxLength={500}
            placeholder="Maintenance on 4 January from 14:00 to 15:00. Your servers will have no Internet for a few minutes."
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        {canEmail && (
          <label className="check">
            <input type="checkbox" name="email" checked={email && !!text.trim()} disabled={!text.trim()} onChange={(e) => setEmail(e.target.checked)} />
            <span>Send it by email to everyone too</span>
          </label>
        )}
        <div className="row"><button className="btn primary">Save</button></div>
      </form>
    </section>
  );
}
