// TekitUp: the support requests of the panel (src/tickets/): those that wait for us first.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import type { AdminTicket, AdminTicketThread, Ticket } from '../../../src/tickets/tickets.types.ts';
import { get, post } from '../../shared/api.ts';
import { Icon } from '../../shared/Icon.tsx';
import { fail, toast } from '../../shared/ui.js';
import { fresh, utc } from '../lists.ts';

export interface TicketsProps {
  /** What the administration knew already, for the number on the tab: the list is on screen at once. */
  known: AdminTicket[];
  /** The list as it is now: the tab counts those that wait for an answer. */
  seen(list: AdminTicket[]): void;
}

const LIST = ['admin', 'tickets'];

function Tag({ ticket }: { ticket: Ticket }) {
  if (ticket.state === 'closed') return <span className="tag">Closed</span>;
  return ticket.answered ? <span className="tag">Answered</span> : <span className="tag warn">Waiting for us</span>;
}

export function Tickets({ known, seen }: TicketsProps) {
  const client = useQueryClient();
  const [id, setId] = useState<number | null>(null);
  const list = useQuery({ queryKey: LIST, queryFn: () => get<AdminTicket[]>('/api/admin/tickets'), initialData: known, refetchOnMount: false, ...fresh });
  const thread = useQuery({ queryKey: ['admin', 'ticket', id], queryFn: () => get<AdminTicketThread>(`/api/admin/tickets/${id}`), enabled: id !== null, ...fresh });
  useEffect(() => seen(list.data), [list.data]);
  useEffect(() => {
    if (!thread.error) return;
    fail(thread.error);
    if (!thread.data) setId(null);
  }, [thread.error]);

  // Asking the list again is what makes the number on the tab follow.
  const refresh = () => client.invalidateQueries({ queryKey: LIST });
  const open = (ticket: number) => { setId(ticket); refresh(); };
  // The list stays on screen until the request has come.
  if (id === null || !thread.data) return <Requests tickets={list.data} open={open} />;

  const { ticket: t, messages } = thread.data;
  // The list first: the number on the tab is right when the request shows again, and the list is when it returns.
  const again = async () => {
    await refresh();
    await thread.refetch({ throwOnError: true });
  };
  const back = () => refresh().then(() => setId(null));
  const answer = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const close = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === 'close';
    const body = String(new FormData(form).get('body')).trim();
    if (!body) return;
    try {
      await post(`/api/admin/tickets/${id}/messages`, { body, close });
      toast(close ? 'Answer sent, request closed' : 'Answer sent');
      if (close) return back();
      form.reset();
      await again();
    } catch (err) { fail(err); }
  };
  const moveTo = (state: Ticket['state']) => post(`/api/admin/tickets/${id}/state`, { state }).then(again).catch(fail);
  const other = t.state === 'closed' ? 'open' : 'closed';

  return (
    <>
      <div className="section-head">
        <button className="link-btn" data-ticket-back="" onClick={back}><Icon name="back" size={16} /><span>Tickets</span></button>
        <button className="btn" data-ticket-state={other} onClick={() => moveTo(other)}>{t.state === 'closed' ? 'Open again' : 'Close'}</button>
      </div>
      <h2 className="h2">#{t.id} {t.subject}</h2>
      <p className="muted ticket-line"><Tag ticket={t} /><span>{t.email}{t.vmid ? `, server ${t.vmid}` : ''}</span></p>
      <ol className="thread">
        {messages.map((m, n) => (
          <li key={n} className={m.staff ? 'msg staff' : 'msg'}>
            <p className="msg-head"><strong>{m.author ?? (m.staff ? 'Support' : 'Deleted account')}</strong><span className="muted">{utc(m.createdAt).toLocaleString()}</span></p>
            <p className="msg-body">{m.body}</p>
          </li>
        ))}
      </ol>
      <form id="ticket-answer" className="runner-form" noValidate autoComplete="off" onSubmit={answer}>
        <label>
          Answer
          <textarea name="body" className="msg-field" required maxLength={5000} rows={5} />
        </label>
        <div className="row">
          <button className="btn primary" value="">Send</button>
          <button className="btn" value="close">Send and close</button>
        </div>
      </form>
    </>
  );
}

function Requests({ tickets, open }: { tickets: AdminTicket[]; open(id: number): void }) {
  const opened = tickets.filter((t) => t.state === 'open');
  return (
    <>
      <div className="section-head">
        <p className="muted" style={{ margin: 0 }}>{opened.filter((t) => !t.answered).length} waiting for an answer, {opened.length} open</p>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Request</th><th>Customer</th><th>Server</th><th>State</th><th>Last message</th></tr></thead>
          <tbody>
            {tickets.length ? tickets.map((t) => (
              <tr key={t.id}>
                <td><button className="link-btn ticket-link" data-ticket-open={t.id} onClick={() => open(t.id)}>#{t.id} {t.subject}</button></td>
                <td>{t.email}</td>
                <td>{t.vmid ?? '–'}</td>
                <td><Tag ticket={t} /></td>
                <td>{utc(t.updatedAt).toLocaleString()}</td>
              </tr>
            )) : <tr><td colSpan={5} className="muted">Nothing yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
