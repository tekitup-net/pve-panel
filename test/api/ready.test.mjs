// TekitUp: the emails that the panel sends by itself: a server that is ready, even with nobody on the page, and the
// message for everybody when the admin asks. Each in the language of the person.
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
  stack = await startStack({ mail: true, env: { SETUP_CHECK_MS: '200', DISK_CHECK_MS: '200' } });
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

test('a disk that is nearly full: its page shows it, and its owner gets one email until it went down again', async () => {
  const GB = 2 ** 30;
  const fill = (used) => { stack.mock.vms.get(102).fsinfo = [{ mountpoint: '/boot', 'used-bytes': GB, 'total-bytes': GB }, { mountpoint: '/', 'used-bytes': used * GB, 'total-bytes': 10 * GB }]; };
  stack.smtp.messages.length = 0;
  assert.equal((await lena.get('/api/vms/102')).json.disk, null, 'nothing inside it tells');
  assert.equal((await lena.get('/api/vms/101')).json.disk, null, 'stopped');

  fill(5);
  assert.deepEqual((await lena.get('/api/vms/102')).json.disk, { used: 5 * GB, total: 10 * GB }, 'the root filesystem, not the fullest one');
  await sleep(700);
  assert.equal(stack.smtp.messages.length, 0, 'half full: no email');

  fill(9.5);
  await waitFor(() => stack.smtp.messages.length >= 1, { what: 'the email of the full disk' });
  fill(8.7); // still over 85%: it has not really gone down
  await sleep(700);
  fill(9.9);
  await sleep(700);
  assert.equal(stack.smtp.messages.length, 1, 'once');
  const [mail] = stack.smtp.messages;
  assert.deepEqual([mail.to, mail.subject], ['lena@example.com', '[PVE Panel] The disk of web is almost full']);
  assert.ok(mail.text.includes('It is 95% full.') && mail.text.includes(`${stack.customerUrl}/#102`) && mail.html.includes('Open the server'), mail.text);

  fill(4);
  await waitFor(() => db.prepare('SELECT disk_told FROM vms WHERE vmid = 102').get().disk_told === 0, { what: 'the disk that went down' });
  fill(9.2);
  await waitFor(() => stack.smtp.messages.length >= 2, { what: 'the email of the disk that is full again' });
  delete stack.mock.vms.get(102).fsinfo;
  stack.smtp.messages.length = 0;
});

test('the emails follow the language a person reads the panel in', async () => {
  assert.equal((await lena.get('/api/account')).json.lang, null, 'not known before the page said it');
  assert.equal((await lena.put('/api/language', { lang: 'de' })).status, 400);
  assert.equal((await lena.put('/api/language', { lang: 'fr' })).status, 204);
  assert.equal((await lena.get('/api/account')).json.lang, 'fr');
  stack.smtp.messages.length = 0;
  db.exec(`UPDATE vms SET setup = ${Math.floor(Date.now() / 1000) - 1000} WHERE vmid = 102`);
  await waitFor(() => stack.smtp.messages.length >= 1, { what: 'the email in French' });
  const [mail] = stack.smtp.messages;
  assert.equal(mail.subject, '[PVE Panel] web est prêt');
  assert.ok(mail.text.includes('Votre serveur est installé.') && mail.html.includes('Ouvrir le serveur') && mail.html.includes('Si le bouton ne marche pas'), mail.text);
});

test('somebody an admin approves is told by email, in their language, and nobody else is', async () => {
  const admin = await stack.adminSession();
  stack.smtp.messages.length = 0;
  // Many addresses pasted in Members, or somebody without an account: no email, whatever is asked.
  assert.equal((await admin.post('/api/admin/students', { emails: 'a@example.com b@example.com', tell: true })).json.told, false);
  assert.equal((await admin.post('/api/admin/students', { emails: 'nobody@example.com', tell: true })).json.told, false);
  await sleep(400);
  assert.equal(stack.smtp.messages.length, 0);

  // lena reads the panel in French since the test above.
  assert.deepEqual((await admin.post('/api/admin/students', { emails: 'Lena@Example.com', tell: true })).json, { added: 1, known: 0, invalid: [], told: true });
  await waitFor(() => stack.smtp.messages.length >= 1, { what: 'the email of the approval' });
  const [mail] = stack.smtp.messages;
  assert.deepEqual([mail.to, mail.subject], ['lena@example.com', '[PVE Panel] Votre compte est validé']);
  assert.ok(mail.html.includes('Ouvrir le panel') && mail.text.includes(stack.customerUrl), mail.text);
  // Already in the list: nothing is added, so nothing is sent again.
  assert.equal((await admin.post('/api/admin/students', { emails: 'lena@example.com', tell: true })).json.told, false);
  // Added from the page Members, where nobody asks for an email: none.
  assert.equal((await admin.del('/api/admin/students/lena@example.com')).status, 204);
  assert.equal((await admin.post('/api/admin/students', { emails: 'lena@example.com' })).json.told, false);
  await sleep(400);
  assert.equal(stack.smtp.messages.length, 1);
  stack.smtp.messages.length = 0;
});

test('the message for everybody goes by email only when the admin asks, to each in their language', async () => {
  const admin = await stack.adminSession();
  const text = 'Maintenance on 4 January from 14:00 to 15:00.\nYour servers <b>will</b> have no Internet for a few minutes.';
  stack.smtp.messages.length = 0;
  assert.deepEqual((await admin.put('/api/admin/settings/notice', { text })).json, { text }, 'shown, not sent');
  assert.deepEqual((await admin.put('/api/admin/settings/notice', { text: '  ', email: true })).json, { text: '' }, 'nothing to send');
  await sleep(500);
  assert.equal(stack.smtp.messages.length, 0);

  const sent = await admin.put('/api/admin/settings/notice', { text, email: true });
  assert.deepEqual(sent.json, { text, emailed: 2 }, 'lena and the admin');
  await waitFor(() => stack.smtp.messages.length >= 2, { what: 'the two emails' });
  await sleep(300);
  assert.equal(stack.smtp.messages.length, 2, 'one each');
  const to = (address) => stack.smtp.messages.find((m) => m.to === address);
  assert.equal(to('lena@example.com').subject, '[PVE Panel] Maintenance on 4 January from 14:00 to 15:00.', 'the first line');
  assert.ok(to('lena@example.com').html.includes('Message de PVE Panel') && to('lena@example.com').html.includes('Ouvrir le panel'));
  assert.ok(to('lena@example.com').html.includes('Your servers &lt;b&gt;will&lt;/b&gt; have no Internet') && to('lena@example.com').text.includes(stack.customerUrl), 'as text, with the address of the panel');
  assert.ok(to('admin@example.com').html.includes('Message from PVE Panel') && to('admin@example.com').html.includes('Open the panel'));
  assert.equal((await lena.get('/api/account')).json.notice, text);

  // Email that is not set up: said at once, and the message on the panel stays as it was.
  assert.equal((await admin.del('/api/admin/settings/email')).status, 204);
  const refused = await admin.put('/api/admin/settings/notice', { text: 'Another message', email: true });
  assert.equal(refused.status, 409, refused.text);
  assert.equal((await admin.get('/api/admin/settings/notice')).json.text, text);
});
