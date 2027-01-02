// TekitUp: the activity of a server, for its owner, and of an account: read from what audit() wrote (src/db.ts).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startStack, ADMIN } from '../support/stack.mjs';

let stack;
let lena;
let tom;
let db;
const wrote = (userId, vmid, action, detail, at = 'now') => db
  .prepare('INSERT INTO audit_log (user_id, vmid, action, detail, ip, created_at) VALUES (?, ?, ?, ?, ?, datetime(?))')
  .run(userId, vmid, action, detail ? JSON.stringify(detail) : null, '203.0.113.9', at);

before(async () => {
  stack = await startStack();
  [lena, tom] = [await stack.customerWith('lena@example.com'), await stack.customerWith('tom@example.com')];
  db = new DatabaseSync(path.join(stack.dir, 'panel.db'));
  // The number 101 was the server of somebody else before: a number is used again after a deletion.
  db.prepare("INSERT INTO audit_log (user_id, vmid, action, detail, created_at) VALUES (?, 101, 'server_renamed', ?, datetime('now', '-2 days'))")
    .run(tom.userId, JSON.stringify({ name: 'of-the-owner-before' }));
  await (await stack.adminSession()).put('/api/admin/vms/101', { userId: lena.userId });
});
after(async () => { db?.close(); await stack?.stop(); });

test('the owner reads what was done to their server since it is theirs, and an administrator has no name', async () => {
  assert.equal((await lena.patch('/api/vms/101', { name: 'web' })).status, 200);
  wrote(tom.userId, 101, 'power_start');                 // someone the server is shared with
  wrote(lena.userId, 101, 'ticket_opened', { ticket: 1 }); // Support has its own page
  wrote(lena.userId, 102, 'power_stop');                 // another server
  const { status, json } = await lena.get('/api/vms/101/activity');
  assert.equal(status, 200);
  assert.deepEqual(json.map((e) => [e.action, e.who, e.email, e.note]), [
    ['power_start', 'other', 'tom@example.com', null],
    ['server_renamed', 'you', null, 'web'],
    ['admin_vm_assign', 'us', null, null],
  ]);
  assert.match(json[0].at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  const said = JSON.stringify(json);
  assert.ok(!said.includes(ADMIN.email) && !said.includes('of-the-owner-before') && !said.includes('203.0.113.9'), said);
  assert.equal((await tom.get('/api/vms/101/activity')).status, 404, 'not the server of somebody else');
  assert.equal((await lena.get('/api/vms/999/activity')).status, 404);
});

test('a person reads the sign-ins of their own account, with the address', async () => {
  wrote(tom.userId, null, 'login_failed', { email: 'tom@example.com', twoFactor: true });
  wrote(tom.userId, null, 'rules_accepted');             // not about signing in
  const mine = (await lena.get('/api/account/activity')).json;
  assert.ok(mine.length >= 1 && mine.every((e) => e.action === 'login' && e.ip), JSON.stringify(mine));
  const his = (await tom.get('/api/account/activity')).json;
  assert.deepEqual([his[0].action, his[0].ip, his.some((e) => e.action === 'rules_accepted')], ['login_failed', '203.0.113.9', false]);
  assert.ok(!JSON.stringify(mine).includes('203.0.113.9'), 'not what happened on another account');
});
