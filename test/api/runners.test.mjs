// TekitUp: CI runners. The panel writes the request down, provision-fr-mlh1 makes the VM, and the VM asks what to run.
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
const github = { forge: 'github', url: 'https://github.com/lena/project/', token: 'AAAAAAAABBBBBBBBCCCCCCCC' };
const forgejo = { forge: 'forgejo', url: 'https://codeberg.org', token: 'd4fe2db46a4c6bdc434a9ce3378d9a1489c1b30e', uuid: '33834EEF-e758-48c4-a676-1745426747aa', labels: 'ubuntu-latest:docker://node:lts, self-hosted:host' };
const rows = () => db.prepare('SELECT id, user_id, forge, url, token, state, error FROM runners ORDER BY id').all().map((r) => ({ ...r }));
/** What the VM of a runner sends: nginx gives its address, and the panel believes the first one. */
const vm = (address, p, body) => fetch(stack.customerUrl + p, {
  method: body ? 'POST' : 'GET',
  headers: { 'x-forwarded-for': address, ...(body ? { 'content-type': 'application/json' } : {}) },
  body: body && JSON.stringify(body),
});

before(async () => {
  stack = await startStack();
  [lena, tom] = [await stack.customerWith('lena@example.com'), await stack.customerWith('tom@example.com')];
  admin = await stack.adminSession();
  db = new DatabaseSync(path.join(stack.dir, 'panel.db'));
  db.exec("INSERT INTO students (email) VALUES ('lena@example.com')");
});
after(async () => { db?.close(); await stack?.stop(); });

test('a member asks for a runner inside their own count, and sees only theirs', async () => {
  // The service is closed until an admin opens it for a person.
  assert.deepEqual((await lena.get('/api/runners')).json, { max: 0, member: true, runners: [] });
  db.prepare('UPDATE users SET max_runners = 1').run();
  assert.equal((await tom.post('/api/runners', github)).status, 403, 'not in the list of members');
  // Not more than 10 requests a minute from one address: the count of this file stays under it.
  for (const bad of [{ url: 'http://github.com/a/b' }, { url: 'https://github.com/a/$(id);reboot' }, { token: "x';id;'" }, { forge: 'svn' },
    { ...forgejo, labels: "a:docker://b';id;'" }]) {
    assert.equal((await lena.post('/api/runners', { ...github, ...bad })).status, 400, JSON.stringify(bad));
  }
  const both = await Promise.all([lena.post('/api/runners', github), lena.post('/api/runners', github)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409], 'two at once: one');
  assert.deepEqual(rows().map(({ id, ...r }) => r),
    [{ user_id: lena.userId, forge: 'github', url: 'https://github.com/lena/project', token: github.token, state: 'asked', error: null }]);
  const [seen] = (await lena.get('/api/runners')).json.runners;
  assert.deepEqual([seen.forge, seen.url, seen.state, 'token' in seen, 'vmid' in seen], ['github', 'https://github.com/lena/project', 'asked', false, false]);
  assert.deepEqual((await tom.get('/api/runners')).json.runners, []);
  assert.equal((await tom.del(`/api/runners/${seen.id}`)).status, 404, 'not the runner of somebody else');

  // The admin gives her one more.
  assert.equal((await admin.patch(`/api/admin/users/${lena.userId}`, { maxRunners: 2 })).status, 200);
  assert.equal((await admin.get('/api/admin/users')).json.find((u) => u.id === lena.userId).maxRunners, 2);
  // A UUID and labels are kept for the forges that use them, and dropped for the others.
  assert.equal((await lena.post('/api/runners', forgejo)).status, 201);
  assert.deepEqual({ ...db.prepare("SELECT uuid, labels FROM runners WHERE forge = 'forgejo'").get() }, { uuid: forgejo.uuid, labels: 'ubuntu-latest:docker://node:lts,self-hosted:host' });
});

test('the VM of a runner gets its token at its own address only, until it says how it went', async () => {
  const [first, second] = rows();
  assert.equal((await vm('2a0c:b641:891:1::42', '/api/runner/config')).status, 404, 'no VM yet');
  // provision-fr-mlh1 made the VMs, and Python does not write an address as nginx does.
  db.prepare("UPDATE runners SET vmid = 1100, address = '2a0c:b641:891:1::42', state = 'starting' WHERE id = ?").run(first.id);
  db.prepare("UPDATE runners SET vmid = 1101, address = '2a0c:b641:891:1::43', state = 'starting' WHERE id = ?").run(second.id);
  assert.equal((await vm('2a0c:b641:891:1::44', '/api/runner/config')).status, 404, 'another address');
  // The admin sees whose runner a VM is, and cannot give it to somebody as a server.
  db.prepare('UPDATE runners SET vmid = 102 WHERE id = ?').run(second.id);
  assert.deepEqual((await admin.get('/api/admin/vms')).json.find((v) => v.vmid === 102).runner, { vmid: 102, email: 'lena@example.com', forge: 'forgejo', url: 'https://codeberg.org' });
  assert.equal((await admin.put('/api/admin/vms/102', { userId: tom.userId })).status, 400);
  assert.equal((await fetch(`${stack.customerUrl}/runner-setup.sh`)).status, 200, 'the VM downloads it without a session');
  assert.equal((await vm('203.0.113.7', '/api/runner/config')).status, 404);
  assert.equal(await (await vm('2a0c:b641:891:1:0:0:0:42', '/api/runner/config')).text(),
    `FORGE=github\nURL=https://github.com/lena/project\nTOKEN=${github.token}\nNAME=tekitup-${first.id}\nUUID=\nLABELS=\n`);
  assert.equal(await (await vm('2a0c:b641:891:1::43', '/api/runner/config')).text(),
    `FORGE=forgejo\nURL=https://codeberg.org\nTOKEN=${forgejo.token}\nNAME=tekitup-${second.id}\nUUID=${forgejo.uuid}\nLABELS=ubuntu-latest:docker://node:lts,self-hosted:host\n`);

  assert.equal((await vm('2a0c:b641:891:1::44', '/api/runner/state', { state: 'online' })).status, 404);
  assert.equal((await vm('2a0c:b641:891:1::42', '/api/runner/state', { state: 'gone' })).status, 400);
  assert.equal((await vm('2a0c:b641:891:1::42', '/api/runner/state', { state: 'online' })).status, 204);
  assert.equal((await vm('2a0c:b641:891:1::43', '/api/runner/state', { state: 'failed', error: 'the forge refused the token\u0007' })).status, 204);
  assert.deepEqual(rows().map((r) => [r.state, r.token, r.error]), [['online', null, null], ['failed', null, 'the forge refused the token ']]);
  assert.equal((await vm('2a0c:b641:891:1::42', '/api/runner/config')).status, 404, 'the token is not kept');
  assert.deepEqual((await lena.get('/api/runners')).json.runners.map((r) => [r.state, r.error]), [['online', null], ['failed', 'the forge refused the token ']]);
});

test('a runner that says nothing is shown as failed, and a deletion is left to provision-fr-mlh1', async () => {
  const [first, second] = rows();
  db.prepare("UPDATE runners SET state = 'starting', created_at = datetime('now', '-21 minutes') WHERE id = ?").run(first.id);
  const [slow] = (await lena.get('/api/runners')).json.runners;
  assert.equal(slow.state, 'failed');
  assert.match(slow.error, /did not answer in 20 minutes/);
  assert.equal((await lena.del(`/api/runners/${second.id}`)).status, 202);
  assert.deepEqual(rows().map((r) => r.state), ['starting', 'deleting'], 'the line stays until the VM is gone');
  assert.equal((await lena.post('/api/runners', github)).status, 409, 'it still counts until then');
  assert.equal((await vm('2a0c:b641:891:1::43', '/api/runner/state', { state: 'online' })).status, 404, 'a runner being deleted does not come back');
});
