// TekitUp: support requests, in place of a separate ticket system.
//
// A person writes to us from the panel, about one of their servers or not; we answer in the Tickets tab of the
// administration. Each side gets an email when the other wrote, if email is set up. A request is open or closed, and
// writing in a closed one opens it again. No attachments, no categories, no answers by email.
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { SQLInputValue } from 'node:sqlite';
import { db, audit } from '../db.js';
import { config } from '../config.js';
import { emailConfigured, sendMail, ticketMessage } from '../mail.js';
import type { SignedIn } from '../common/types.js';
import type {
  AdminTicket, AdminTicketThread, NewTicket, Ticket, TicketList, TicketMessage, TicketThread,
} from './tickets.types.js';

const MAX_OPEN = 5;

// answered: the last message is ours, so it is the person who has something to read. unread: and they have not opened it since.
const TICKETS = `SELECT t.id, t.subject, t.vmid, t.state, t.created_at AS createdAt, t.updated_at AS updatedAt,
  COALESCE((SELECT m.staff FROM ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1), 0) AS answered,
  COALESCE((SELECT m.staff AND m.id > t.read_id FROM ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1), 0) AS unread`;

/** SQLite has no booleans: what a row of TICKETS holds before shape(). */
type Listed<T extends Ticket = Ticket> = Omit<T, 'answered' | 'unread'> & { answered: number; unread: number };
/** What write() needs to know about a request. */
interface Written { id: number; user_id: number; subject: string; vmid: number | null }
/** A row of the table tickets. */
interface Row extends Written { state: Ticket['state'] }

const one = <T>(sql: string, ...values: SQLInputValue[]) => db.prepare(sql).get(...values) as T | undefined;
const all = <T>(sql: string, ...values: SQLInputValue[]) => db.prepare(sql).all(...values) as T[];
const shape = <T extends Ticket>(t: Listed<T>) => ({ ...t, answered: !!t.answered, unread: !!t.unread }) as T;
const message = <T extends { staff: number }>(m: T) => ({ ...m, staff: !!m.staff });
const missing = () => new NotFoundException('Request not found');

@Injectable()
export class TicketsService {
  // ---- The person ---------------------------------------------------------------

  list(userId: number): TicketList {
    return {
      max: MAX_OPEN,
      tickets: all<Listed>(`${TICKETS} FROM tickets t WHERE t.user_id = ? ORDER BY t.state = 'closed', t.updated_at DESC, t.id DESC`, userId).map(shape),
    };
  }

  open(req: SignedIn, ask: NewTicket): { id: number } {
    const vmid = ask.vmid ?? null;
    if (vmid && !one('SELECT 1 FROM vms WHERE vmid = ? AND user_id = ?', vmid, req.account.id)) {
      throw new NotFoundException('Server not found');
    }
    // One statement: two requests at once cannot both pass the count.
    const ticket = db.prepare(`INSERT INTO tickets (user_id, vmid, subject) SELECT :user, :vmid, :subject
      WHERE (SELECT COUNT(*) FROM tickets WHERE user_id = :user AND state = 'open') < :max RETURNING *`)
      .get({ user: req.account.id, vmid, subject: ask.subject.trim(), max: MAX_OPEN }) as Row | undefined;
    if (!ticket) throw new ConflictException(`You have ${MAX_OPEN} open requests. Close one to open another.`);
    this.write(req, ticket, ask.body, false);
    audit(req, vmid, 'ticket_opened', { ticket: ticket.id });
    return { id: ticket.id };
  }

  read(userId: number, id: number): TicketThread {
    const ticket = one<Listed>(`${TICKETS} FROM tickets t WHERE t.id = ? AND t.user_id = ?`, id, userId);
    if (!ticket) throw missing();
    // Opening a request reads it: the number in the menu goes.
    db.prepare('UPDATE tickets SET read_id = (SELECT COALESCE(MAX(id), 0) FROM ticket_messages WHERE ticket_id = ?) WHERE id = ?').run(ticket.id, ticket.id);
    return {
      ticket: { ...shape(ticket), unread: false },
      messages: all<TicketMessage & { staff: number }>('SELECT staff, body, created_at AS createdAt FROM ticket_messages WHERE ticket_id = ? ORDER BY id', ticket.id).map(message),
    };
  }

  reply(req: SignedIn, id: number, text: string): void {
    this.write(req, this.own(req, id), text, false);
  }

  close(req: SignedIn, id: number): void {
    const ticket = this.own(req, id);
    if (ticket.state === 'closed') return;
    this.setState(ticket.id, 'closed');
    audit(req, ticket.vmid, 'ticket_closed', { ticket: ticket.id });
  }

  // ---- Us, in the administration ------------------------------------------------

  /** The open ones first, and first of all those that wait for us. */
  everyones(): AdminTicket[] {
    return all<Listed<AdminTicket>>(`${TICKETS}, u.email FROM tickets t JOIN users u ON u.id = t.user_id
      ORDER BY t.state = 'closed', answered, t.updated_at DESC, t.id DESC LIMIT 500`).map(shape);
  }

  thread(id: number): AdminTicketThread {
    const ticket = this.anyones(id);
    return {
      ticket: shape(ticket),
      messages: all<TicketMessage & { staff: number; author: string | null }>(`SELECT m.staff, m.body, m.created_at AS createdAt, a.email AS author
        FROM ticket_messages m LEFT JOIN users a ON a.id = m.author_id WHERE m.ticket_id = ? ORDER BY m.id`, ticket.id).map(message),
    };
  }

  answer(req: SignedIn, id: number, text: string, close: boolean): void {
    const ticket = this.anyones(id);
    this.write(req, ticket, text, true);
    if (close) this.setState(ticket.id, 'closed');
    audit(req, ticket.vmid, 'admin_ticket_answered', { ticket: ticket.id, email: ticket.email, closed: close });
  }

  moveTo(req: SignedIn, id: number, state: Ticket['state']): void {
    const ticket = this.anyones(id);
    if (ticket.state === state) return;
    this.setState(ticket.id, state);
    audit(req, ticket.vmid, state === 'closed' ? 'admin_ticket_closed' : 'admin_ticket_reopened', { ticket: ticket.id, email: ticket.email });
  }

  // ---- Shared ---------------------------------------------------------------------

  /** The request of this person, or 404: somebody else's does not exist for them. */
  private own(req: SignedIn, id: number): Row {
    const ticket = one<Row>('SELECT * FROM tickets WHERE id = ? AND user_id = ?', id, req.account.id);
    if (!ticket) throw missing();
    return ticket;
  }

  private anyones(id: number): Listed<AdminTicket> & Written {
    const ticket = one<Listed<AdminTicket> & Written>(`${TICKETS}, t.user_id, u.email FROM tickets t JOIN users u ON u.id = t.user_id WHERE t.id = ?`, id);
    if (!ticket) throw missing();
    return ticket;
  }

  /** A message in a request: it opens a closed one again, and the other side is told by email. */
  private write(req: SignedIn, ticket: Written, text: string, staff: boolean): void {
    db.prepare('INSERT INTO ticket_messages (ticket_id, author_id, staff, body) VALUES (?, ?, ?, ?)').run(ticket.id, req.account.id, staff ? 1 : 0, text.trim());
    this.setState(ticket.id, 'open');
    const owner = one<{ email: string }>('SELECT email FROM users WHERE id = ?', ticket.user_id)!.email;
    const to = staff ? owner : config.support.email;
    if (!to || !emailConfigured()) return;
    // Not awaited: the message is kept whatever the mail server says.
    sendMail({ to, ...ticketMessage({ id: ticket.id, subject: ticket.subject, body: text.trim(), staff, from: owner, vmid: ticket.vmid }) })
      .catch((err: Error) => req.log.warn({ err: err.message, ticket: ticket.id }, 'ticket email not sent'));
  }

  private setState(id: number, state: Ticket['state']): void {
    db.prepare(`UPDATE tickets SET state = ?, updated_at = CURRENT_TIMESTAMP,
      closed_at = CASE WHEN ? = 'closed' THEN CURRENT_TIMESTAMP END WHERE id = ?`).run(state, state, id);
  }
}
