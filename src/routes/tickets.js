// TekitUp: support requests, in place of a separate ticket system.
//
// A person writes to us from the panel, about one of their servers or not; we answer in the Tickets tab of the
// administration (routes/admin.js). Each side gets an email when the other wrote, if email is set up. A request is
// open or closed, and writing in a closed one opens it again. No attachments, no categories, no answers by email.
import { db, audit } from '../db.js';
import { config } from '../config.js';
import { emailConfigured, sendMail, ticketMessage } from '../mail.js';

const MAX_OPEN = 5;
const line = { type: 'string', maxLength: 120, pattern: '^[^\\r\\n]*\\S[^\\r\\n]*$' }; // one line, not blank: it goes in the subject of an email
const body = { type: 'string', maxLength: 5000, pattern: '\\S' };

// answered: the last message is ours, so it is the person who has something to read. unread: and they have not opened it since.
export const TICKETS = `SELECT t.id, t.subject, t.vmid, t.state, t.created_at AS createdAt, t.updated_at AS updatedAt,
  COALESCE((SELECT m.staff FROM ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1), 0) AS answered,
  COALESCE((SELECT m.staff AND m.id > t.read_id FROM ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1), 0) AS unread`;
export const shape = (t) => ({ ...t, answered: !!t.answered, unread: !!t.unread });

/** A message in a request: it opens a closed one again, and the other side is told by email. */
export function write(req, ticket, text, staff) {
  db.prepare('INSERT INTO ticket_messages (ticket_id, author_id, staff, body) VALUES (?, ?, ?, ?)').run(ticket.id, req.account.id, staff ? 1 : 0, text.trim());
  setState(ticket.id, 'open');
  const owner = db.prepare('SELECT email FROM users WHERE id = ?').get(ticket.user_id).email;
  const to = staff ? owner : config.support.email;
  if (!to || !emailConfigured()) return;
  // Not awaited: the message is kept whatever the mail server says.
  sendMail({ to, ...ticketMessage({ id: ticket.id, subject: ticket.subject, body: text.trim(), staff, from: owner, vmid: ticket.vmid }) })
    .catch((err) => req.log.warn({ err: err.message, ticket: ticket.id }, 'ticket email not sent'));
}

export function setState(id, state) {
  db.prepare(`UPDATE tickets SET state = ?, updated_at = CURRENT_TIMESTAMP,
    closed_at = CASE WHEN ? = 'closed' THEN CURRENT_TIMESTAMP END WHERE id = ?`).run(state, state, id);
}

export default async function ticketRoutes(app) {
  const signedIn = { preHandler: app.authenticate };
  const few = { rateLimit: { max: 20, timeWindow: '1 minute' } };
  const own = (req) => db.prepare('SELECT * FROM tickets WHERE id = ? AND user_id = ?').get(Number(req.params.id) || 0, req.account.id);
  const missing = (reply) => reply.code(404).send({ error: 'Request not found' });

  app.get('/api/tickets', signedIn, async (req) => ({
    max: MAX_OPEN,
    tickets: db.prepare(`${TICKETS} FROM tickets t WHERE t.user_id = ? ORDER BY t.state = 'closed', t.updated_at DESC, t.id DESC`).all(req.account.id).map(shape),
  }));

  app.post('/api/tickets', {
    ...signedIn,
    config: few,
    schema: {
      body: {
        type: 'object',
        required: ['subject', 'body'],
        additionalProperties: false,
        properties: { subject: line, body, vmid: { type: ['integer', 'null'], minimum: 100 } },
      },
    },
  }, async (req, reply) => {
    const vmid = req.body.vmid ?? null;
    if (vmid && !db.prepare('SELECT 1 FROM vms WHERE vmid = ? AND user_id = ?').get(vmid, req.account.id)) {
      return reply.code(404).send({ error: 'Server not found' });
    }
    // One statement: two requests at once cannot both pass the count.
    const ticket = db.prepare(`INSERT INTO tickets (user_id, vmid, subject) SELECT :user, :vmid, :subject
      WHERE (SELECT COUNT(*) FROM tickets WHERE user_id = :user AND state = 'open') < :max RETURNING *`)
      .get({ user: req.account.id, vmid, subject: req.body.subject.trim(), max: MAX_OPEN });
    if (!ticket) return reply.code(409).send({ error: `You have ${MAX_OPEN} open requests. Close one to open another.` });
    write(req, ticket, req.body.body, false);
    audit(req, vmid, 'ticket_opened', { ticket: ticket.id });
    return reply.code(201).send({ id: ticket.id });
  });

  app.get('/api/tickets/:id', signedIn, async (req, reply) => {
    const ticket = db.prepare(`${TICKETS} FROM tickets t WHERE t.id = ? AND t.user_id = ?`).get(Number(req.params.id) || 0, req.account.id);
    if (!ticket) return missing(reply);
    // Opening a request reads it: the number in the menu goes.
    db.prepare('UPDATE tickets SET read_id = (SELECT COALESCE(MAX(id), 0) FROM ticket_messages WHERE ticket_id = ?) WHERE id = ?').run(ticket.id, ticket.id);
    return {
      ticket: { ...shape(ticket), unread: false },
      messages: db.prepare('SELECT staff, body, created_at AS createdAt FROM ticket_messages WHERE ticket_id = ? ORDER BY id').all(ticket.id).map((m) => ({ ...m, staff: !!m.staff })),
    };
  });

  app.post('/api/tickets/:id/messages', {
    ...signedIn,
    config: few,
    schema: { body: { type: 'object', required: ['body'], additionalProperties: false, properties: { body } } },
  }, async (req, reply) => {
    const ticket = own(req);
    if (!ticket) return missing(reply);
    write(req, ticket, req.body.body, false);
    return reply.code(201).send();
  });

  app.post('/api/tickets/:id/close', signedIn, async (req, reply) => {
    const ticket = own(req);
    if (!ticket) return missing(reply);
    if (ticket.state !== 'closed') {
      setState(ticket.id, 'closed');
      audit(req, ticket.vmid, 'ticket_closed', { ticket: ticket.id });
    }
    return reply.code(204).send();
  });
}
