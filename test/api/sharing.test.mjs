// TekitUp: a customer shares a server, and the wait for the end of its setup.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startStack, waitFor } from '../support/stack.mjs';

let stack;
let lena;
let tom;
let eve;
let admin;
let db;
const ids = async (who) => (await who.get('/api/vms')).json.map((v) => v.vmid);
const share = (who, email) => who.post('/api/vms/101/members', { email });
const unshare = (who, email) => who.del(`/api/vms/101/members/${encodeURIComponent(email)}`);

before(async () => {
  stack = await startStack();
  lena = await stack.customerWith('lena@example.com');
  tom = await stack.customerWith('Tom@example.com');
  eve = await stack.customerWith('eve@example.com');
  admin = await stack.adminSession();
  assert.equal((await admin.put('/api/admin/vms/101', { userId: lena.userId })).status, 200);
  assert.equal((await admin.put('/api/admin/vms/102', { userId: tom.userId })).status, 200);
  db = new DatabaseSync(path.join(stack.dir, 'panel.db'));
});
after(async () => { db?.close(); await stack?.stop(); });

test('only the owner shares, and the other one can use the server but not erase it', async () => {
  assert.equal((await share(tom, 'tom@example.com')).status, 404);
  assert.equal((await share(lena, 'not an address')).status, 400);
  assert.equal((await share(lena, 'LENA@example.com')).status, 400);
  assert.deepEqual((await share(lena, 'tom@example.com')).json.members, ['tom@example.com']);
  assert.deepEqual((await share(lena, 'TOM@example.com')).json.members, ['tom@example.com'], 'only once');

  assert.deepEqual(await ids(tom), [102, 101], 'their own first');
  assert.deepEqual(await ids(eve), []);
  assert.equal((await tom.get('/api/vms')).json[1].sharedBy, 'lena@example.com');
  assert.equal((await lena.get('/api/vms')).json[0].sharedBy, null);

  assert.equal((await tom.post('/api/vms/101/power/start')).status, 200);
  await waitFor(async () => (await tom.get('/api/vms/101')).json?.status === 'running', { what: 'server running' });
  const seen = (await tom.get('/api/vms/101')).json;
  assert.equal(seen.members, null, 'not who else has it');
  assert.equal(seen.systems, null);
  assert.equal((await tom.get('/api/vms/101/rrd')).status, 200);
  await waitFor(async () => (await tom.post('/api/vms/101/console')).status === 200, { what: 'console', interval: 1500 });

  for (const [method, url, body] of [
    ['post', '/system', { system: 'debian-13' }], ['get', '/snapshots'], ['post', '/snapshots', { name: 'mine' }],
    ['post', '/snapshots/mine/rollback'], ['del', '/snapshots/mine'], ['post', '/members', { email: 'eve@example.com' }],
    ['post', '/reinstall', { templateId: 9000 }], ['post', '/resize', { cores: 4 }], ['get', '/backups'], ['get', '/tailscale'],
    ['del', ''], ['del', '/members/eve%40example.com'],
  ]) {
    assert.equal((await tom[method](`/api/vms/101${url}`, body)).status, 404, `${method} ${url}`);
  }
  assert.deepEqual((await lena.get('/api/vms/101')).json.members, ['tom@example.com']);
});

test('it ends when the owner removes someone, when they leave, and when the server changes hands', async () => {
  assert.deepEqual((await unshare(lena, 'Tom@Example.com')).json.members, []);
  assert.deepEqual(await ids(tom), [102]);
  assert.equal((await tom.post('/api/vms/101/console')).status, 404);

  await share(lena, 'tom@example.com');
  await share(lena, 'eve@example.com');
  assert.equal((await unshare(tom, 'eve@example.com')).status, 404, 'only themselves');
  assert.equal((await unshare(tom, 'tom@example.com')).status, 200);
  assert.deepEqual(await ids(tom), [102]);

  assert.deepEqual(await ids(eve), [101]);
  await admin.put('/api/admin/vms/101', { userId: tom.userId });
  assert.deepEqual([await ids(eve), await ids(lena), await ids(tom)], [[], [], [101, 102]]);
  await admin.put('/api/admin/vms/101', { userId: lena.userId });
});

test('someone without an account yet can be invited, up to a limit', async () => {
  await share(lena, 'late@example.com');
  const late = await stack.customerWith('Late@example.com');
  assert.deepEqual(await ids(late), [101]);
  for (let i = 0; i < 9; i++) assert.equal((await share(lena, `friend${i}@example.com`)).status, 200);
  assert.equal((await share(lena, 'one-more@example.com')).status, 409);
});

test('a seized server is shown, and nobody can use it', async () => {
  const vm = stack.mock.vms.get(101);
  db.prepare("UPDATE users SET os = '' WHERE id = ?").run(lena.userId);
  assert.ok((await lena.get('/api/account')).json.systems);
  db.prepare("INSERT OR IGNORE INTO vm_members (vmid, email) VALUES (101, 'tom@example.com')").run();
  vm.tags = 'owner-lena;seizure';
  const seen = async (who) => (await who.get('/api/vms')).json.find((v) => v.vmid === 101).state;
  await waitFor(async () => await seen(lena) === 'suspended', { what: 'the suspended server' });
  assert.equal(await seen(tom), 'suspended', 'also for someone it is shared with');
  const size = { system: 'debian-13', cores: 1, memoryMb: 2048, diskGb: 32 };
  for (const [who, answer] of [
    [lena, await lena.get('/api/vms/101')], [lena, await lena.post('/api/vms/101/power/start')], [tom, await tom.post('/api/vms/101/power/start')],
    [lena, await lena.post('/api/vms/101/console')], [tom, await tom.post('/api/vms/101/console')], [lena, await lena.del('/api/vms/101')],
    [lena, await lena.post('/api/vms/101/system', { system: 'debian-13' })], [lena, await lena.post('/api/vms/101/resize', { cores: 1 })],
    [lena, await lena.post('/api/vms/101/snapshots', { name: 'before' })], [lena, await lena.get('/api/vms/101/snapshots')],
    [lena, await share(lena, 'new@example.com')], [lena, await unshare(lena, 'tom@example.com')],
    [lena, await lena.post('/api/vms/101/links', { vmid: 102 })], [lena, await lena.del('/api/vms/101/links/102')],
  ]) assert.equal(answer.status, 403, `${who.userId}: ${JSON.stringify(answer.json)}`);
  const account = (await lena.get('/api/account')).json;
  assert.deepEqual([account.systems, account.room], [null, false]);
  assert.equal((await lena.post('/api/system', size)).status, 409);
  vm.tags = 'not-seizure';
  await waitFor(async () => await seen(lena) === 'ready', { what: 'the server given back' });
  db.prepare('UPDATE users SET os = NULL WHERE id = ?').run(lena.userId);
  db.prepare("DELETE FROM vm_members WHERE vmid = 101 AND email = 'tom@example.com'").run();
});

test('an admin suspends a server: at once, and what its owner asked before is not done later', async () => {
  const seen = async (who) => (await who.get('/api/vms')).json.find((v) => v.vmid === 101).state;
  const suspend = (who, vmid, suspended) => who.put(`/api/admin/vms/${vmid}/suspended`, { suspended });
  db.prepare("INSERT OR IGNORE INTO vm_members (vmid, email) VALUES (101, 'tom@example.com')").run();
  db.prepare("UPDATE vms SET resize = '1 2048 32' WHERE vmid = 101").run();
  assert.notEqual((await suspend(lena, 101, true)).status, 200);
  assert.equal((await suspend(admin, 9999, true)).status, 404);
  assert.equal((await suspend(admin, 101, true)).status, 200);
  assert.deepEqual({ ...db.prepare('SELECT suspended, resize FROM vms WHERE vmid = 101').get() }, { suspended: 1, resize: null });
  assert.deepEqual([await seen(lena), await seen(tom)], ['suspended', 'suspended']);
  for (const who of [lena, tom]) assert.equal((await who.post('/api/vms/101/power/start')).status, 403);
  assert.equal((await lena.get('/api/account')).json.room, false, 'and no other server');
  const listed = (await admin.get('/api/admin/vms')).json.find((v) => v.vmid === 101);
  assert.deepEqual([listed.suspended, listed.seized], [true, false]);
  assert.equal((await suspend(admin, 101, false)).status, 200);
  assert.equal(await seen(lena), 'ready');
  db.prepare("DELETE FROM vm_members WHERE vmid = 101 AND email = 'tom@example.com'").run();
});

test('everybody accepts the usage rules once, and again when they change', async () => {
  const accepted = async (who) => (await who.get('/api/account')).json.rulesAccepted;
  assert.deepEqual([await accepted(lena), await accepted(eve)], [false, false]);
  assert.equal((await lena.post('/api/rules', {})).status, 200);
  assert.deepEqual([await accepted(lena), await accepted(eve)], [true, false]);
  db.prepare("UPDATE users SET rules = 'an older text' WHERE id = ?").run(lena.userId);
  assert.equal(await accepted(lena), false);
});

test('a new system is "being set up" until its guest agent answers with the name of the server, 15 minutes at most', async () => {
  const setup = (seconds) => db.prepare('UPDATE vms SET setup = ? WHERE vmid = 102').run(Math.floor(Date.now() / 1000) - seconds);
  const state = async () => (await tom.get('/api/vms')).json.find((v) => v.vmid === 102);
  await tom.post('/api/vms/102/power/stop');
  await waitFor(async () => (await tom.get('/api/vms/102')).json?.status === 'stopped', { what: 'server stopped' });

  setup(60);
  assert.deepEqual([(await state()).state, (await state()).progress], ['creating', 'Finishing setup']);
  assert.equal((await tom.post('/api/vms/102/console')).status, 409);
  assert.equal((await tom.post('/api/vms/102/power/start')).status, 409);
  setup(901);
  assert.equal((await state()).state, 'ready');

  // The agent that comes with an image answers before cloud-init stops it: the server still has the name of the image.
  const vm = stack.mock.vms.get(102);
  vm.hostname = 'localhost.localdomain';
  await tom.post('/api/vms/102/power/start');
  setup(10);
  await waitFor(async () => (await state()).status === 'running', { what: 'server started' });
  await new Promise((done) => setTimeout(done, 2500)); // the agent of the mock answers 2 seconds after the start
  assert.equal((await state()).state, 'creating', 'the agent answers, but with the name of the image');
  vm.hostname = `${vm.name}.example.com`;
  await waitFor(async () => (await state()).state === 'ready', { what: 'the agent answers with the name of the server' });
  assert.equal((await tom.get('/api/vms/102')).status, 200);
});
