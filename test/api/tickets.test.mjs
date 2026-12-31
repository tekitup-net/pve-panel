// TekitUp: support requests. A person writes to us from the panel, we answer in the administration, and each side gets an email.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startStack, waitFor, ADMIN } from '../support/stack.mjs';

let stack;
let lena;
let tom;
let admin;
let db;
const mailTo = (to, re) => waitFor(() => stack.smtp.messages.find((m) => m.to === to && re.test(m.subject)), { timeout: 5000, what: `an email to ${to}` });

before(async () => {
  stack = await startStack({ mail: true, env: { SUPPORT_EMAIL: 'support@example.com' } });
  [lena, tom] = [await stack.customerWith('lena@example.com'), await stack.customerWith('tom@example.com')];
  admin = await stack.adminSession();
  db = new DatabaseSync(path.join(stack.dir, 'panel.db'));
  await admin.put('/api/admin/settings/email', {
    host: '127.0.0.1', port: stack.smtp.port, security: 'none', username: 'panel', password: 'mail-secret',
    fromName: 'PVE Panel', fromAddress: 'panel@example.com', panelUrl: stack.customerUrl,
  });
  await admin.put('/api/admin/vms/101', { userId: lena.userId });
  await admin.put('/api/admin/vms/102', { userId: tom.userId });
});
after(async () => { db?.close(); await stack?.stop(); });

test('a person opens a request about their own server, and nobody else reads it', async () => {
  assert.deepEqual((await lena.get('/api/tickets')).json, { max: 5, tickets: [] });
  const ask = { subject: 'Port 22 is closed', body: 'I cannot reach my server.\nSince this morning.', vmid: 101 };
  for (const [change, status] of [[{ subject: '   ' }, 400], [{ subject: 'two\nlines' }, 400], [{ body: ' \n ' }, 400], [{ body: 'x'.repeat(5001) }, 400], [{ vmid: 102 }, 404]]) {
    assert.equal((await lena.post('/api/tickets', { ...ask, ...change })).status, status, JSON.stringify(change));
  }
  const made = await lena.post('/api/tickets', ask);
  assert.equal(made.status, 201, made.text);
  const { id } = made.json;

  const [mine] = (await lena.get('/api/tickets')).json.tickets;
  assert.deepEqual({ id: mine.id, subject: mine.subject, category: mine.category, vmid: mine.vmid, state: mine.state, answered: mine.answered },
    { id, subject: ask.subject, category: 'other', vmid: 101, state: 'open', answered: false });
  assert.deepEqual((await lena.get(`/api/tickets/${id}`)).json.messages.map((m) => [m.staff, m.body]), [[false, ask.body]]);

  assert.deepEqual((await tom.get('/api/tickets')).json.tickets, []);
  assert.equal((await tom.get(`/api/tickets/${id}`)).status, 404);
  assert.equal((await tom.post(`/api/tickets/${id}/messages`, { body: 'me too' })).status, 404);
  assert.equal((await tom.post(`/api/tickets/${id}/close`)).status, 404);
  assert.equal((await stack.customer().get('/api/tickets')).status, 401, 'not without a session');
  assert.equal((await lena.get('/api/admin/tickets')).status, 404, 'the administration is another address');

  const mail = await mailTo('support@example.com', /#1\] Port 22 is closed$/);
  assert.match(mail.text, /Request from lena@example\.com, server 101/);
  assert.match(mail.text, /Since this morning\./);
});

test('we answer in the administration: the person reads it, without the name of who wrote', async () => {
  const [waiting] = (await admin.get('/api/admin/tickets')).json;
  assert.deepEqual([waiting.email, waiting.subject, waiting.state, waiting.answered], ['lena@example.com', 'Port 22 is closed', 'open', false]);
  assert.equal((await admin.post('/api/admin/tickets/1/messages', { body: '  ' })).status, 400);
  assert.equal((await admin.post('/api/admin/tickets/99/messages', { body: 'Hello' })).status, 404);
  assert.equal((await admin.post('/api/admin/tickets/1/messages', { body: 'Your firewall blocks it: run "ufw allow 22".' })).status, 201);

  assert.equal((await lena.get('/api/tickets')).json.tickets[0].unread, true, 'an answer to read');
  const seen = (await lena.get('/api/tickets/1')).json;
  assert.equal(seen.ticket.answered, true);
  assert.deepEqual((({ answered, unread }) => ({ answered, unread }))((await lena.get('/api/tickets')).json.tickets[0]), { answered: true, unread: false }, 'read once opened');
  assert.equal((await admin.get('/api/admin/tickets/1')).status, 200);
  assert.equal(db.prepare('SELECT read_id FROM tickets WHERE id = 1').get().read_id, 2, 'our reading it does not count as theirs');
  assert.deepEqual(seen.messages[1], { staff: true, body: 'Your firewall blocks it: run "ufw allow 22".', createdAt: seen.messages[1].createdAt });
  assert.deepEqual((await admin.get('/api/admin/tickets/1')).json.messages.map((m) => m.author), ['lena@example.com', ADMIN.email]);

  const mail = await mailTo('lena@example.com', /#1\] Port 22 is closed$/);
  assert.match(mail.text, /ufw allow 22/);
  assert.ok(mail.text.includes(`${stack.customerUrl}/#support-1`), mail.text);
});

test('a reply opens a closed request again, and we can answer and close at once', async () => {
  assert.equal((await lena.post('/api/tickets/1/messages', { body: 'It works, thank you.' })).status, 201);
  assert.equal((await lena.get('/api/tickets')).json.tickets[0].answered, false, 'our turn again');
  assert.equal((await lena.post('/api/tickets/1/close')).status, 204);
  assert.equal((await lena.get('/api/tickets')).json.tickets[0].state, 'closed');
  assert.equal((await lena.post('/api/tickets/1/messages', { body: 'One more thing.' })).status, 201);
  assert.equal((await lena.get('/api/tickets')).json.tickets[0].state, 'open');

  assert.equal((await admin.post('/api/admin/tickets/1/messages', { body: 'Done.', close: true })).status, 201);
  assert.deepEqual((({ state, answered, unread }) => ({ state, answered, unread }))((await lena.get('/api/tickets')).json.tickets[0]), { state: 'closed', answered: true, unread: true }, 'closed, and still to read');
  assert.equal((await admin.post('/api/admin/tickets/1/state', { state: 'open' })).status, 204);
  assert.equal((await admin.post('/api/admin/tickets/1/state', { state: 'lost' })).status, 400);
  assert.equal((await lena.get('/api/tickets')).json.tickets[0].state, 'open');
  assert.deepEqual(db.prepare("SELECT action FROM audit_log WHERE action LIKE '%ticket%' ORDER BY id").all().map((l) => l.action),
    ['ticket_opened', 'admin_ticket_answered', 'ticket_closed', 'admin_ticket_answered', 'admin_ticket_reopened']);
});

test('five open requests at most, and they go with the account', async () => {
  for (let n = 2; n <= 5; n++) assert.equal((await lena.post('/api/tickets', { subject: `Question ${n}`, body: 'Hello' })).status, 201);
  assert.match((await lena.post('/api/tickets', { subject: 'Question 6', body: 'Hello' })).json.error, /You have 5 open requests/);
  assert.equal((await lena.post('/api/tickets/5/close')).status, 204);
  assert.equal((await lena.post('/api/tickets', { subject: 'Question 6', body: 'Hello' })).status, 201);
  assert.equal((await tom.post('/api/tickets', { subject: 'No server', body: 'Hello', category: 'bgp' })).status, 400, 'a category of ours only');
  assert.equal((await tom.post('/api/tickets', { subject: 'No server', body: 'Hello', vmid: null, category: 'account' })).status, 201, 'the count is for each person');
  // What it is about: the person and we read it, and our email says it before the subject.
  assert.equal((await tom.get('/api/tickets')).json.tickets[0].category, 'account');
  assert.equal((await admin.get('/api/admin/tickets/7')).json.ticket.category, 'account');
  assert.deepEqual((await admin.get('/api/admin/tickets')).json.filter((t) => t.category !== 'other').map((t) => t.id), [7]);
  await mailTo('support@example.com', /#7\] Account: No server$/);

  db.exec(`PRAGMA foreign_keys = ON; DELETE FROM users WHERE id = ${lena.userId}`);
  assert.deepEqual(db.prepare('SELECT COUNT(*) AS n FROM tickets').get().n, 1);
  assert.deepEqual(db.prepare('SELECT DISTINCT ticket_id FROM ticket_messages').all().map((m) => m.ticket_id), [7]);
});

// Last in this file: it uses up what one address may write in a minute.
test('one address writes twenty messages a minute at most', async () => {
  const sent = [];
  for (let n = 0; n < 25; n++) sent.push((await tom.post('/api/tickets/7/messages', { body: `Again ${n}` })).status);
  assert.equal(sent[0], 201, sent.join(' '));
  assert.equal(sent.at(-1), 429, sent.join(' '));
  assert.equal((await tom.get('/api/tickets')).status, 200, 'reading is not counted');
});
