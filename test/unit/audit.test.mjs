import '../support/unit-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, purgeAudit } from '../../dist/db.js';

test('TekitUp: the audit log forgets where a connection came from after one year, and the line after five', () => {
  const add = db.prepare("INSERT INTO audit_log (action, detail, ip, created_at) VALUES (?, ?, '203.0.113.7', datetime('now', ?))");
  add.run('login', null, '-11 months');
  add.run('login', null, '-13 months');
  add.run('admin_user_delete', '{"email":"gone@example.com"}', '-59 months');
  add.run('admin_user_delete', '{"email":"long-gone@example.com"}', '-61 months');
  purgeAudit();
  assert.deepEqual(db.prepare('SELECT action, detail, ip FROM audit_log ORDER BY id').all().map((line) => ({ ...line })), [
    { action: 'login', detail: null, ip: '203.0.113.7' },
    { action: 'login', detail: null, ip: null },
    { action: 'admin_user_delete', detail: '{"email":"gone@example.com"}', ip: null },
  ]);
});

test('TekitUp: a support request goes one year after it was closed, with its messages; an open one stays', async () => {
  const { purgeTickets } = await import('../../dist/db.js');
  const user = db.prepare("INSERT INTO users (email, password_hash) VALUES ('old@example.com', 'x') RETURNING id").get().id;
  const add = db.prepare("INSERT INTO tickets (user_id, subject, state, created_at, closed_at) VALUES (?, ?, ?, datetime('now', '-2 years'), datetime('now', ?)) RETURNING id");
  for (const [subject, state, closed] of [['old and open', 'open', null], ['closed lately', 'closed', '-11 months'], ['closed long ago', 'closed', '-13 months']]) {
    db.prepare('INSERT INTO ticket_messages (ticket_id, author_id, body) VALUES (?, ?, ?)').run(add.get(user, subject, state, closed).id, user, 'Hello');
  }
  purgeTickets();
  assert.deepEqual(db.prepare('SELECT subject FROM tickets ORDER BY id').all().map((t) => t.subject), ['old and open', 'closed lately']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ticket_messages').get().n, 2);
});
