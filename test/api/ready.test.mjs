// TekitUp: the owner is told by email when the system of a server is done, even with nobody on the page.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startStack, waitFor, sleep } from '../support/stack.mjs';

let stack;
let lena;
let db;
const setup = (vmid) => db.prepare('SELECT setup FROM vms WHERE vmid = ?').get(vmid).setup;

before(async () => {
  stack = await startStack({ mail: true, env: { SETUP_CHECK_MS: '200' } });
  lena = await stack.customerWith('lena@example.com');
  const admin = await stack.adminSession();
  db = new DatabaseSync(path.join(stack.dir, 'panel.db'));
  await admin.put('/api/admin/settings/email', {
    host: '127.0.0.1', port: stack.smtp.port, security: 'none', username: 'panel', password: 'mail-secret',
    fromName: 'PVE Panel', fromAddress: 'panel@example.com', panelUrl: stack.customerUrl,
  });
  await admin.put('/api/admin/vms/101', { userId: lena.userId });
  await admin.put('/api/admin/vms/102', { userId: lena.userId });
  stack.smtp.messages.length = 0;
});
after(async () => { db?.close(); await stack?.stop(); });

test('a setup that ends: one email to the owner, and none while it goes on', async () => {
  const now = Math.floor(Date.now() / 1000);
  db.exec(`UPDATE vms SET setup = ${now} WHERE vmid = 101`);                        // just started: it goes on
  db.exec(`UPDATE vms SET setup = ${now - 1000}, label = 'web' WHERE vmid = 102`);  // past its 15 minutes: done
  await waitFor(() => stack.smtp.messages.length >= 1, { what: 'the email of the clock, with nobody on the page' });
  await sleep(700); // a few more rounds of the clock
  assert.equal(stack.smtp.messages.length, 1, 'once');
  const [mail] = stack.smtp.messages;
  assert.equal(mail.to, 'lena@example.com');
  assert.equal(mail.subject, '[PVE Panel] web is ready');
  assert.ok(mail.text.includes(`${stack.customerUrl}/#102`) && mail.html.includes('Open the server'), mail.text);
  assert.equal(setup(102), null);
  assert.equal(setup(101), now, 'the other server is still being set up');

  // The page of the owner ends a setup too: whichever of the two is first, one email.
  db.exec(`UPDATE vms SET setup = ${now - 1000} WHERE vmid = 101`);
  await Promise.all([lena.get('/api/vms'), lena.get('/api/vms')]);
  await waitFor(() => stack.smtp.messages.length >= 2, { what: 'the second email' });
  await sleep(700);
  assert.equal(stack.smtp.messages.length, 2);
  assert.match(stack.smtp.messages[1].subject, /^\[PVE Panel\] .+ is ready$/);
  assert.equal(setup(101), null);
});
