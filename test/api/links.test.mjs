// TekitUp: two servers that may talk to each other, and the message for every customer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startStack } from '../support/stack.mjs';

let stack;
let lena;
let tom;
let admin;
let db;
const ask = (who, vmid, other) => who.post(`/api/vms/${vmid}/links`, { vmid: other });
const end = (who, vmid, other) => who.del(`/api/vms/${vmid}/links/${other}`);
const links = async (who, vmid) => (await who.get(`/api/vms/${vmid}`)).json.links;
const requests = async (who) => (await who.get('/api/vms')).json.map((v) => v.linkRequests);

before(async () => {
  stack = await startStack();
  lena = await stack.customerWith('lena@example.com');
  tom = await stack.customerWith('tom@example.com');
  admin = await stack.adminSession();
  await admin.put('/api/admin/vms/101', { userId: lena.userId });
  await admin.put('/api/admin/vms/102', { userId: tom.userId });
  db = new DatabaseSync(path.join(stack.dir, 'panel.db'));
});
after(async () => { db?.close(); await stack?.stop(); });

test('nothing is accepted before the other owner says yes', async () => {
  assert.equal((await ask(tom, 101, 102)).status, 404, 'not from the server of someone else');
  assert.equal((await ask(lena, 101, 101)).status, 400);
  assert.equal((await ask(lena, 101, 999)).status, 404);

  const asked = [{ vmid: 102, state: 'asked', owner: null }];
  assert.deepEqual((await ask(lena, 101, 102)).json.links, asked);
  assert.deepEqual((await ask(lena, 101, 102)).json.links, asked, 'asking again accepts nothing');
  assert.deepEqual([await requests(lena), await requests(tom)], [[0], [1]]);
  assert.deepEqual(await links(tom, 102), [{ vmid: 101, state: 'received', owner: 'lena@example.com' }]);
  assert.equal((await ask(lena, 102, 101)).status, 404, 'the asker cannot answer');
  assert.equal(db.prepare('SELECT accepted FROM vm_links').get().accepted, 0);

  assert.deepEqual((await ask(tom, 102, 101)).json.links, [{ vmid: 101, state: 'opening', owner: 'lena@example.com' }]);
  db.exec('UPDATE vm_links SET open = 1');
  assert.deepEqual(await links(lena, 101), [{ vmid: 102, state: 'open', owner: 'tom@example.com' }]);
  assert.deepEqual(await requests(tom), [0]);
});

test('either side ends it, someone it is shared with does not, and a new owner starts without', async () => {
  await lena.post('/api/vms/101/members', { email: 'tom@example.com' });
  assert.equal(await links(tom, 101), null);
  assert.equal((await end(tom, 101, 102)).status, 404);
  assert.deepEqual((await end(tom, 102, 101)).json.links, []);
  assert.deepEqual(await links(lena, 101), []);

  await ask(lena, 101, 102);
  await admin.put('/api/admin/vms/102', { userId: lena.userId });
  assert.deepEqual(await links(lena, 101), []);
  assert.deepEqual((await ask(lena, 101, 102)).json.links.map((l) => l.state), ['opening'], 'both are theirs: nobody to ask');
  await admin.put('/api/admin/vms/102', { userId: tom.userId });
  assert.deepEqual(await links(lena, 101), []);
});

test('a server has 5 links, and the requests of others do not fill it', async () => {
  const add = db.prepare("INSERT INTO vms (vmid, user_id) VALUES (?, ?)");
  for (let i = 0; i < 6; i++) add.run(9100 + i, tom.userId);
  for (let i = 0; i < 6; i++) db.prepare('INSERT INTO vm_links (asker, other) VALUES (?, 101)').run(9100 + i);
  for (let i = 0; i < 5; i++) assert.equal((await ask(lena, 101, 9100 + i)).status, 200);
  assert.equal((await ask(lena, 101, 9105)).status, 409);
  assert.equal((await ask(lena, 101, 102)).status, 409);
  add.run(9200, lena.userId);
  assert.equal((await ask(lena, 101, 9200)).status, 200, 'their own servers do not count');
});

test('only an admin writes the message, and every customer sees it', async () => {
  const notice = async (who) => (await who.get('/api/account')).json.notice;
  assert.equal(await notice(lena), '');
  assert.notEqual((await lena.put('/api/admin/settings/notice', { text: 'x' })).status, 200);
  assert.equal((await admin.put('/api/admin/settings/notice', { text: 'x'.repeat(501) })).status, 400);
  assert.equal((await admin.put('/api/admin/settings/notice', { text: ' Maintenance on 4 January ' })).json.text, 'Maintenance on 4 January');
  assert.deepEqual([await notice(lena), await notice(tom)], ['Maintenance on 4 January', 'Maintenance on 4 January']);
  await admin.put('/api/admin/settings/notice', { text: '' });
  assert.equal(await notice(lena), '');
});
