// TekitUp: requests to us and our answers, in place of a separate ticket system. The API is src/tickets/.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import type { Ticket, TicketList, TicketThread } from '../../../src/tickets/tickets.types.ts';
import { get, post } from '../../shared/api.ts';
import { Icon } from '../../shared/Icon.tsx';
import { fail, toast } from '../../shared/ui.js';

export interface Server {
  vmid: number;
  name: string;
  /** Somebody else's server, shared with this person: not theirs to ask about. */
  sharedBy?: string | null;
}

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

function Tag({ ticket }: { ticket: Ticket }) {
  if (ticket.state === 'closed') return <span className="tag">Closed</span>;
  return ticket.answered ? <span className="tag warn">Answered</span> : <span className="tag">Open</span>;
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
  const opened = tickets.filter((t) => t.state === 'open').length;
  return (
    <div className="detail-inner">
      <div className="detail-head">
        <div>
          <h1>Support</h1>
          <p className="muted plan-line">Ask us here. We answer on this page and by email.</p>
        </div>
      </div>
      {tickets.length ? (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Request</th><th>Server</th><th>State</th><th>Last message</th></tr></thead>
            <tbody>
              {tickets.map((t) => (
                <tr key={t.id}>
                  <td>
                    <a href={`#support-${t.id}`} data-ticket={t.id} className={t.unread ? 'unread' : undefined} onClick={(e) => { e.preventDefault(); open(t.id); }}>
                      {t.subject}
                    </a>
                  </td>
                  <td>{nameOf(t) || '–'}</td>
                  <td><Tag ticket={t} /></td>
                  <td>{when(t.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="muted">No requests yet.</p>}
      <h2 className="h2">New request</h2>
      {opened >= max
        ? <p className="muted">You have {opened} open requests. Close one to open another.</p>
        : <NewRequest servers={servers} open={open} />}
    </div>
  );
}

function NewRequest({ servers, open }: Pick<SupportProps, 'servers' | 'open'>) {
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
    <SendingForm id="ticket-form" sending={sending} onSubmit={submit}>
      <label>
        Subject
        <input name="subject" required maxLength={120} />
      </label>
      <label>
        Server
        <select name="vmid">
          <option value="">None in particular</option>
          {servers.filter((s) => !s.sharedBy).map((s) => <option key={s.vmid} value={s.vmid}>{s.name}</option>)}
        </select>
      </label>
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

  if (!thread.data) return <div className="detail-inner"><p className="muted">Loading…</p></div>;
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

  return (
    <div className="detail-inner">
      <nav className="crumbs" aria-label="Breadcrumb">
        <button className="link-btn" data-support-back="" onClick={() => open(null)}><Icon name="back" size={16} /><span>Support</span></button>
      </nav>
      <div className="detail-head">
        <div>
          <h1>{ticket.subject}</h1>
          <p className="muted plan-line ticket-line"><Tag ticket={ticket} /><span>{nameOf(ticket)}</span></p>
        </div>
        {ticket.state === 'open' && <button className="btn" data-ticket-close="" onClick={close}>Close request</button>}
      </div>
      <ol className="thread">
        {messages.map((m, n) => (
          <li key={n} className={m.staff ? 'msg staff' : 'msg'}>
            <p className="msg-head"><strong>{m.staff ? 'Support' : 'You'}</strong><span className="muted">{when(m.createdAt)}</span></p>
            <p className="msg-body">{m.body}</p>
          </li>
        ))}
      </ol>
      <SendingForm id="ticket-reply" sending={sending} onSubmit={reply}>
        <label>
          Reply
          <textarea name="body" className="msg-field" required maxLength={5000} rows={4} />
          {ticket.state === 'closed' && <span className="hint">Sending opens the request again.</span>}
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

function SendingForm({ id, sending, onSubmit, children }: { id: string; sending: ReturnType<typeof useSending>; onSubmit(e: FormEvent<HTMLFormElement>): void; children: ReactNode }) {
  return (
    <>
      <form id={id} className="runner-form" noValidate autoComplete="off" onSubmit={onSubmit}>
        {children}
        <div className="row"><button className="btn primary" disabled={sending.busy}>Send</button></div>
      </form>
      <p id="ticket-error" className="form-error" role="alert">{sending.error}</p>
    </>
  );
}
