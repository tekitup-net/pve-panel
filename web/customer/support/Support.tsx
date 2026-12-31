// TekitUp: requests to us and our answers, in place of a separate ticket system. The API is src/tickets/.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import type { Category, NewTicket, Ticket, TicketList, TicketThread } from '../../../src/tickets/tickets.types.ts';
import type { Server } from '../../../src/vms/vms.types.ts';
import { get, post } from '../../shared/api.ts';
import { CATEGORY_ICON } from '../../shared/categories.ts';
import { Icon } from '../../shared/Icon.tsx';
import { Messages } from '../../shared/Messages.tsx';
import { fail, toast } from '../../shared/ui.ts';
import { lang, t } from '../../shared/lang.ts';

export interface SupportProps {
  /** The request to show, or null for the list. */
  ticketId: number | null;
  servers: Server[];
  /** What the panel knew already: the list is on screen at once. */
  known: TicketList;
  /** Asks for a request, or for the list with null. */
  open(id: number | null): void;
  /** The list as it is now: the menu counts the answers to read. */
  seen(list: TicketList): void;
}

const EVERY = 10_000; // an answer shows by itself
const LIST = ['tickets'];
const NAMES: Record<Category, string> = { server: t('Server'), network: t('Network'), runner: t('Runner'), account: t('Account'), other: t('Other') };
/** In the line under a subject. 'other' says nothing: it is every request that has no category. */
const about = (ticket: Ticket) => (ticket.category === 'other' ? '' : ` · ${NAMES[ticket.category]}`);

const when = (utc: string) => new Date(`${utc.replace(' ', 'T')}Z`)
  .toLocaleString(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function State({ ticket }: { ticket: Ticket }) {
  if (ticket.state === 'closed') return <span className="pill pill-closed">{t('Closed')}</span>;
  return ticket.answered ? <span className="pill pill-busy">{t('Answered')}</span> : <span className="pill">{t('Open')}</span>;
}

export function Support({ ticketId, servers, known, open, seen }: SupportProps) {
  // With a request open, it is reading it that refreshes the list (see Thread): the list then says that it was read.
  const list = useQuery({ queryKey: LIST, queryFn: () => get<TicketList>('/api/tickets'), initialData: known, refetchInterval: ticketId ? false : EVERY });
  useEffect(() => seen(list.data), [list.data]);

  const nameOf = (ticket: Ticket) => (ticket.vmid ? servers.find((s) => s.vmid === ticket.vmid)?.name ?? t('Server {vmid}', { vmid: ticket.vmid }) : '');
  return ticketId
    ? <Thread key={ticketId} id={ticketId} nameOf={nameOf} open={open} />
    : <Requests list={list.data} servers={servers} nameOf={nameOf} open={open} />;
}

// ---- The list, and the form of a new request ----------------------------------

function Requests({ list, servers, nameOf, open }: { list: TicketList; servers: Server[]; nameOf(t: Ticket): string } & Pick<SupportProps, 'open'>) {
  const { tickets, max } = list;
  const full = tickets.filter((one) => one.state === 'open').length >= max;
  // The form waits behind the button, as for a new server. With no request yet, it is the page.
  const [asked, setAsked] = useState(false);
  const writing = !full && (asked || !tickets.length);
  return (
    <div className="detail-inner support">
      <div className="detail-head">
        <div>
          <h1>{t('Support')}</h1>
          <p className="muted plan-line">{t('Ask us here. We answer on this page and by email.')}</p>
        </div>
        {!full && !writing && <button className="btn primary" data-new-ticket="" onClick={() => setAsked(true)}><Icon name="plus" /><span>{t('New request')}</span></button>}
      </div>
      {full && <p className="muted">{t('You have {max} open requests. Close one to open another.', { max })}</p>}
      {writing && <NewRequest servers={servers} open={open} cancel={tickets.length ? () => setAsked(false) : undefined} />}
      {tickets.length > 0 && (
        <ul className="rows">
          {tickets.map((one) => (
            <li key={one.id}>
              <a href={`#support-${one.id}`} data-ticket={one.id} className={one.unread ? 'ticket-row unread' : 'ticket-row'} onClick={(e) => { e.preventDefault(); open(one.id); }}>
                <span className="os-tile"><Icon name={CATEGORY_ICON[one.category]} size={20} /></span>
                <span className="row-main">
                  <span className="row-name">{one.subject}</span>
                  <span className="row-facts">#{one.id}{about(one)}{nameOf(one) && ` · ${nameOf(one)}`} · {when(one.updatedAt)}</span>
                </span>
                <State ticket={one} />
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function NewRequest({ servers, open, cancel }: Pick<SupportProps, 'servers' | 'open'> & { cancel?: () => void }) {
  const client = useQueryClient();
  const sending = useSending();
  const [category, setCategory] = useState<Category | null>(null);
  // Only these two are about one server.
  const withServer = category === 'server' || category === 'network';

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const typed = new FormData(form);
    const [subject, body] = [String(typed.get('subject')).trim(), String(typed.get('body')).trim()];
    if (!subject || !body) return sending.refuse(t('Write a subject and a message.'));
    sending.send(async () => {
      const { id } = await post<{ id: number }>('/api/tickets', { subject, body, category: category ?? 'other', vmid: Number(typed.get('vmid')) || null } satisfies NewTicket);
      form.reset();
      toast(t('Request sent'));
      await client.invalidateQueries({ queryKey: LIST });
      open(id);
    });
  };

  return (
    <SendingForm id="ticket-form" sending={sending} onSubmit={submit} cancel={cancel}>
      <h2 className="h2">{t('New request')}</h2>
      <div className="choices" role="radiogroup" aria-label={t('Category')}>
        {(Object.keys(CATEGORY_ICON) as Category[]).map((id) => (
          <label key={id} className="choice">
            <input type="radio" name="category" value={id} onChange={() => setCategory(id)} />
            <span className="os-tile choice-ico os-linux"><Icon name={CATEGORY_ICON[id]} size={18} /></span>
            <span><strong>{NAMES[id]}</strong></span>
          </label>
        ))}
      </div>
      <div className={withServer ? 'pair' : undefined}>
        <label>
          {t('Subject')}
          {/* Asked for with the button: the person writes at once. */}
          <input name="subject" required maxLength={120} autoFocus={!!cancel} />
        </label>
        {withServer && (
          <label>
            {t('Server')}
            <select name="vmid">
              <option value="">{t('None in particular')}</option>
              {servers.filter((s) => !s.sharedBy).map((s) => <option key={s.vmid} value={s.vmid}>{s.name}</option>)}
            </select>
          </label>
        )}
      </div>
      <label>
        {t('Message')}
        <textarea name="body" className="msg-field" required maxLength={5000} rows={6} />
      </label>
    </SendingForm>
  );
}

// ---- One request: its messages, and the form of a reply --------------------------

function Thread({ id, nameOf, open }: { id: number; nameOf(t: Ticket): string } & Pick<SupportProps, 'open'>) {
  const client = useQueryClient();
  const sending = useSending();
  const thread = useQuery({ queryKey: ['ticket', id], queryFn: () => get<TicketThread>(`/api/tickets/${id}`), refetchInterval: EVERY });

  // Reading a request marks it read, on the server: the list, and the number of the menu with it, must hear of it.
  useEffect(() => { if (thread.dataUpdatedAt) client.invalidateQueries({ queryKey: LIST }); }, [thread.dataUpdatedAt]);
  // A request that does not exist, or is somebody else's: back to the list. A refresh that fails says nothing.
  useEffect(() => {
    if (!thread.isError || thread.data) return;
    fail(thread.error);
    client.removeQueries({ queryKey: ['ticket', id] });
    open(null);
  }, [thread.isError]);

  if (!thread.data) return <div className="detail-inner support"><p className="muted">{t('Loading…')}</p></div>;
  const { ticket, messages } = thread.data;

  const reply = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const body = String(new FormData(form).get('body')).trim();
    if (!body) return sending.refuse(t('Write a message.'));
    sending.send(async () => {
      await post(`/api/tickets/${id}/messages`, { body });
      form.reset();
      await thread.refetch();
    });
  };
  const close = () => post(`/api/tickets/${id}/close`).then(() => thread.refetch(), fail);

  const name = nameOf(ticket);
  return (
    <div className="detail-inner support">
      <nav className="crumbs" aria-label={t('Breadcrumb')}>
        <button className="link-btn" data-support-back="" onClick={() => open(null)}><Icon name="back" size={16} /><span>{t('Support')}</span></button>
      </nav>
      <div className="detail-head">
        <div>
          <h1>{ticket.subject}</h1>
          <p className="muted plan-line ticket-line"><State ticket={ticket} /><span>#{ticket.id}{about(ticket)}{name && ` · ${name}`}</span></p>
        </div>
        {ticket.state === 'open' && <button className="btn" data-ticket-close="" onClick={close}>{t('Close request')}</button>}
      </div>
      <Messages lines={messages.map((m) => ({ staff: m.staff, who: m.staff ? t('Support') : t('You'), at: when(m.createdAt), body: m.body }))} />
      <SendingForm id="ticket-reply" sending={sending} onSubmit={reply} hint={ticket.state === 'closed' ? t('Sending opens the request again.') : ''}>
        <label>
          {t('Reply')}
          <textarea name="body" className="msg-field" required maxLength={5000} rows={4} />
        </label>
      </SendingForm>
    </div>
  );
}

// ---- A form that sends -----------------------------------------------------------

/** The button waits while the form is sent, and what the server refuses is said under the form. */
function useSending() {
  const [error, refuse] = useState('');
  const [busy, setBusy] = useState(false);
  const send = (work: () => Promise<void>) => {
    refuse('');
    setBusy(true);
    work().catch((err: Error) => refuse(err.message)).finally(() => setBusy(false));
  };
  return { error, refuse, busy, send };
}

function SendingForm({ id, sending, onSubmit, cancel, hint, children }: {
  id: string; sending: ReturnType<typeof useSending>; onSubmit(e: FormEvent<HTMLFormElement>): void; cancel?: () => void; hint?: string; children: ReactNode;
}) {
  return (
    <form id={id} className="ticket-form" noValidate autoComplete="off" onSubmit={onSubmit}>
      {children}
      <div className="row">
        <button className="btn primary" disabled={sending.busy}>{t('Send')}</button>
        {cancel && <button type="button" className="btn ghost" onClick={cancel}>{t('Cancel')}</button>}
        {hint && <span className="hint">{hint}</span>}
      </div>
      <p id="ticket-error" className="form-error" role="alert">{sending.error}</p>
    </form>
  );
}
