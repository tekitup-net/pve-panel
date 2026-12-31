// TekitUp: the support requests of the panel (src/tickets/): those that wait for us first.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import type { AdminTicket, AdminTicketThread, Category, Ticket } from '../../../src/tickets/tickets.types.ts';
import { get, post } from '../../shared/api.ts';
import { CATEGORY_ICON } from '../../shared/categories.ts';
import { Icon } from '../../shared/Icon.tsx';
import { Messages } from '../../shared/Messages.tsx';
import { fail, toast } from '../../shared/ui.js';
import { Back, Head } from '../Head.tsx';
import { fresh, utc } from '../lists.ts';

export interface TicketsProps {
  /** The request whose page is open. null: the list. */
  id: number | null;
  /** What the administration knew already, for the number of the menu: the list is on screen at once. */
  known: AdminTicket[];
  /** The list as it is now: the menu counts those that wait for an answer. */
  seen(list: AdminTicket[]): void;
}

const LIST = ['admin', 'tickets'];
const CATEGORIES = Object.keys(CATEGORY_ICON) as Category[];
const named = (category: Category) => category[0].toUpperCase() + category.slice(1);
/** In the line under a subject. 'other' says nothing: it is every request that has no category. */
const about = (ticket: Ticket) => (ticket.category === 'other' ? '' : ` · ${named(ticket.category)}`);

/** The colour is for what waits for us, as "Answered" is for the person in the panel. */
function State({ ticket }: { ticket: Ticket }) {
  if (ticket.state === 'closed') return <span className="pill pill-closed">Closed</span>;
  return ticket.answered ? <span className="pill">Answered</span> : <span className="pill pill-busy">Waiting for us</span>;
}

export function Tickets({ id, known, seen }: TicketsProps) {
  const client = useQueryClient();
  const list = useQuery({ queryKey: LIST, queryFn: () => get<AdminTicket[]>('/api/admin/tickets'), initialData: known, refetchOnMount: false, ...fresh });
  const thread = useQuery({ queryKey: ['admin', 'ticket', id], queryFn: () => get<AdminTicketThread>(`/api/admin/tickets/${id}`), enabled: id !== null, ...fresh });
  useEffect(() => seen(list.data), [list.data]);
  useEffect(() => {
    if (!thread.error) return;
    fail(thread.error);
    if (!thread.data) location.replace('#tickets'); // a request that is not there: the list
  }, [thread.error]);

  // Asking the list again is what makes the number of the menu follow.
  const refresh = () => client.invalidateQueries({ queryKey: LIST });
  // Opening a request, and coming back from it: the list as it is now. Not when the page opens: the menu just asked for it.
  const opening = useRef(true);
  useEffect(() => {
    if (!opening.current) refresh();
    opening.current = false;
  }, [id]);
  // The list stays on screen until the request has come.
  if (id === null || !thread.data || thread.data.ticket.id !== id) return <Requests tickets={list.data} />;

  const { ticket: t, messages } = thread.data;
  // The list first: the number of the menu is right when the request shows again, and the list is when it returns.
  const again = async () => {
    await refresh();
    await thread.refetch({ throwOnError: true });
  };
  const back = () => { location.hash = '#tickets'; };
  const answer = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const close = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === 'close';
    const body = String(new FormData(form).get('body')).trim();
    if (!body) return;
    try {
      await post(`/api/admin/tickets/${id}/messages`, { body, close });
      toast(close ? 'Answer sent, request closed' : 'Answer sent');
      if (close) {
        await refresh(); // the list is right when it shows
        return back();
      }
      form.reset();
      await again();
    } catch (err) { fail(err); }
  };
  const moveTo = (state: Ticket['state']) => post(`/api/admin/tickets/${id}/state`, { state }).then(again).catch(fail);
  const other = t.state === 'closed' ? 'open' : 'closed';

  return (
    <div className="support">
      <Back to="tickets" label="Tickets" />
      <div className="detail-head">
        <div>
          <h1>{t.subject}</h1>
          <p className="muted plan-line ticket-line fact-line">
            <State ticket={t} />
            <span>#{t.id}{about(t)} · {t.email}{t.vmid && <> · <a href={`#servers-${t.vmid}`}>server {t.vmid}</a></>}</span>
          </p>
        </div>
        <button className="btn" data-ticket-state={other} onClick={() => moveTo(other)}>{t.state === 'closed' ? 'Open again' : 'Close'}</button>
      </div>
      <Messages lines={messages.map((m) => ({ staff: m.staff, who: m.author ?? (m.staff ? 'Support' : 'Deleted account'), at: utc(m.createdAt).toLocaleString(), body: m.body }))} />
      <form id="ticket-answer" className="ticket-form" noValidate autoComplete="off" onSubmit={answer}>
        <label>
          Answer
          <textarea name="body" className="msg-field" required maxLength={5000} rows={5} />
        </label>
        <div className="row">
          <button className="btn primary" value="">Send</button>
          <button className="btn" value="close">Send and close</button>
        </div>
      </form>
    </div>
  );
}

function Requests({ tickets }: { tickets: AdminTicket[] }) {
  const opened = tickets.filter((t) => t.state === 'open');
  const [only, setOnly] = useState<Category | null>(null);
  const shown = only ? tickets.filter((t) => t.category === only) : tickets;
  return (
    <div className="support">
      <Head title="Tickets" line={<span id="ticket-summary">{opened.filter((t) => !t.answered).length} waiting for an answer, {opened.length} open</span>} />
      {tickets.length > 0 && (
        <div className="segmented" role="group" aria-label="Category">
          {[null, ...CATEGORIES].map((c) => (
            <button key={c ?? 'all'} type="button" data-ticket-filter={c ?? 'all'} aria-pressed={only === c} onClick={() => setOnly(c)}>{c ? named(c) : 'All'}</button>
          ))}
        </div>
      )}
      {shown.length ? (
        <ul className="rows" id="ticket-rows">
          {shown.map((t) => (
            <li key={t.id}>
              <a className="ticket-row" href={`#tickets-${t.id}`} data-ticket-open={t.id}>
                <span className="os-tile"><Icon name={CATEGORY_ICON[t.category]} size={20} /></span>
                <span className="row-main">
                  <span className="row-name">{t.subject}</span>
                  <span className="row-facts">#{t.id}{about(t)} · {t.email}{t.vmid ? ` · server ${t.vmid}` : ''} · {utc(t.updatedAt).toLocaleString()}</span>
                </span>
                <State ticket={t} />
              </a>
            </li>
          ))}
        </ul>
      ) : <p className="muted" id="ticket-rows">Nothing yet.</p>}
    </div>
  );
}
