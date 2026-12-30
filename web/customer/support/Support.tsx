// TekitUp: requests to us and our answers, in place of a separate ticket system. The API is src/tickets/.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import type { Ticket, TicketList, TicketThread } from '../../../src/tickets/tickets.types.ts';
import type { Server } from '../../../src/vms/vms.types.ts';
import { get, post } from '../../shared/api.ts';
import { Icon } from '../../shared/Icon.tsx';
import { Messages } from '../../shared/Messages.tsx';
import { fail, toast } from '../../shared/ui.ts';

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

const when = (utc: string) => new Date(`${utc.replace(' ', 'T')}Z`)
  .toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function State({ ticket }: { ticket: Ticket }) {
  if (ticket.state === 'closed') return <span className="pill pill-closed">Closed</span>;
  return ticket.answered ? <span className="pill pill-busy">Answered</span> : <span className="pill">Open</span>;
}

export function Support({ ticketId, servers, known, open, seen }: SupportProps) {
  // With a request open, it is reading it that refreshes the list (see Thread): the list then says that it was read.
  const list = useQuery({ queryKey: LIST, queryFn: () => get<TicketList>('/api/tickets'), initialData: known, refetchInterval: ticketId ? false : EVERY });
  useEffect(() => seen(list.data), [list.data]);

  const nameOf = (ticket: Ticket) => (ticket.vmid ? servers.find((s) => s.vmid === ticket.vmid)?.name ?? `Server ${ticket.vmid}` : '');
  return ticketId
    ? <Thread key={ticketId} id={ticketId} nameOf={nameOf} open={open} />
    : <Requests list={list.data} servers={servers} nameOf={nameOf} open={open} />;
}

// ---- The list, and the form of a new request ----------------------------------

function Requests({ list, servers, nameOf, open }: { list: TicketList; servers: Server[]; nameOf(t: Ticket): string } & Pick<SupportProps, 'open'>) {
  const { tickets, max } = list;
  const full = tickets.filter((t) => t.state === 'open').length >= max;
  // The form waits behind the button, as for a new server. With no request yet, it is the page.
  const [asked, setAsked] = useState(false);
  const writing = !full && (asked || !tickets.length);
  return (
    <div className="detail-inner support">
      <div className="detail-head">
        <div>
          <h1>Support</h1>
          <p className="muted plan-line">Ask us here. We answer on this page and by email.</p>
        </div>
        {!full && !writing && <button className="btn primary" data-new-ticket="" onClick={() => setAsked(true)}><Icon name="plus" /><span>New request</span></button>}
      </div>
      {full && <p className="muted">You have {max} open requests. Close one to open another.</p>}
      {writing && <NewRequest servers={servers} open={open} cancel={tickets.length ? () => setAsked(false) : undefined} />}
      {tickets.length > 0 && (
        <ul className="rows">
          {tickets.map((t) => (
            <li key={t.id}>
              <a href={`#support-${t.id}`} data-ticket={t.id} className={t.unread ? 'ticket-row unread' : 'ticket-row'} onClick={(e) => { e.preventDefault(); open(t.id); }}>
                <span className="os-tile"><Icon name="mail" size={20} /></span>
                <span className="row-main">
                  <span className="row-name">{t.subject}</span>
                  <span className="row-facts">#{t.id}{nameOf(t) && ` · ${nameOf(t)}`} · {when(t.updatedAt)}</span>
                </span>
                <State ticket={t} />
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

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const typed = new FormData(form);
    const [subject, body] = [String(typed.get('subject')).trim(), String(typed.get('body')).trim()];
    if (!subject || !body) return sending.refuse('Write a subject and a message.');
    sending.send(async () => {
      const { id } = await post<{ id: number }>('/api/tickets', { subject, body, vmid: Number(typed.get('vmid')) || null });
      form.reset();
      toast('Request sent');
      await client.invalidateQueries({ queryKey: LIST });
      open(id);
    });
  };

  return (
    <SendingForm id="ticket-form" sending={sending} onSubmit={submit} cancel={cancel}>
      <h2 className="h2">New request</h2>
      <div className="pair">
        <label>
          Subject
          {/* Asked for with the button: the person writes at once. */}
          <input name="subject" required maxLength={120} autoFocus={!!cancel} />
        </label>
        <label>
          Server
          <select name="vmid">
            <option value="">None in particular</option>
            {servers.filter((s) => !s.sharedBy).map((s) => <option key={s.vmid} value={s.vmid}>{s.name}</option>)}
          </select>
        </label>
      </div>
      <label>
        Message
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

  if (!thread.data) return <div className="detail-inner support"><p className="muted">Loading…</p></div>;
  const { ticket, messages } = thread.data;

  const reply = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const body = String(new FormData(form).get('body')).trim();
    if (!body) return sending.refuse('Write a message.');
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
      <nav className="crumbs" aria-label="Breadcrumb">
        <button className="link-btn" data-support-back="" onClick={() => open(null)}><Icon name="back" size={16} /><span>Support</span></button>
      </nav>
      <div className="detail-head">
        <div>
          <h1>{ticket.subject}</h1>
          <p className="muted plan-line ticket-line"><State ticket={ticket} /><span>#{ticket.id}{name && ` · ${name}`}</span></p>
        </div>
        {ticket.state === 'open' && <button className="btn" data-ticket-close="" onClick={close}>Close request</button>}
      </div>
      <Messages lines={messages.map((m) => ({ staff: m.staff, who: m.staff ? 'Support' : 'You', at: when(m.createdAt), body: m.body }))} />
      <SendingForm id="ticket-reply" sending={sending} onSubmit={reply} hint={ticket.state === 'closed' ? 'Sending opens the request again.' : ''}>
        <label>
          Reply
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
        <button className="btn primary" disabled={sending.busy}>Send</button>
        {cancel && <button type="button" className="btn ghost" onClick={cancel}>Cancel</button>}
        {hint && <span className="hint">{hint}</span>}
      </div>
      <p id="ticket-error" className="form-error" role="alert">{sending.error}</p>
    </form>
  );
}
