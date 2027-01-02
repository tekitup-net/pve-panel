// TekitUp: the rescue mode. The panel only writes the request: provision-fr-mlh1 restarts the server on a rescue CD.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startStack } from '../support/stack.mjs';

let stack;
let lena;
let tom;
let db;
const rescue = () => db.prepare('SELECT rescue FROM vms WHERE vmid = 101').get().rescue;

before(async () => {
  stack = await startStack();
  [lena, tom] = [await stack.customerWith('lena@example.com'), await stack.customerWith('tom@example.com')];
  db = new DatabaseSync(path.join(stack.dir, 'panel.db'));
  await (await stack.adminSession()).put('/api/admin/vms/101', { userId: lena.userId });
});
after(async () => { db?.close(); await stack?.stop(); });

test('the owner starts their server on the rescue system and leaves it, and nothing else changes it meanwhile', async () => {
  assert.equal((await tom.post('/api/vms/101/rescue', { on: true })).status, 404);
  assert.equal((await lena.post('/api/vms/101/rescue', { on: 'yes' })).status, 400);
  assert.equal((await lena.post('/api/vms/101/rescue', { on: false })).status, 409, 'it is not on it');
  assert.equal(rescue(), null);

  assert.equal((await lena.post('/api/vms/101/rescue', { on: true })).status, 202);
  assert.equal((await lena.post('/api/vms/101/rescue', { on: true })).status, 409, 'asked once');
  assert.equal(rescue(), 'asked');
  assert.equal((await lena.get('/api/vms/101')).json.rescue, 'asked');
  assert.equal((await lena.get('/api/vms')).json.find((v) => v.vmid === 101).rescue, 'asked');
  // While it comes: no new system, which provision-fr-mlh1 would start on the rescue CD. And never a snapshot.
  const reinstall = await lena.post('/api/vms/101/system', { system: 'debian-13' });
  assert.equal(reinstall.status, 409, JSON.stringify(reinstall.json));
  const snapshot = await lena.post('/api/vms/101/snapshots', { name: 'before' });
  assert.deepEqual([snapshot.status, snapshot.json.error], [409, 'Leave the rescue mode first']);

  // Back to its own disk: also before the rescue system is there, for a request that never ends.
  assert.equal((await lena.post('/api/vms/101/rescue', { on: false })).status, 202);
  assert.equal(rescue(), 'leaving');
  assert.equal((await lena.post('/api/vms/101/rescue', { on: false })).status, 409);
  assert.equal((await lena.post('/api/vms/101/rescue', { on: true })).status, 409, 'not before it has left');

  // On it, a new system may be asked: the new server starts on its own disk.
  db.exec("UPDATE vms SET rescue = 'on' WHERE vmid = 101");
  assert.equal((await lena.post('/api/vms/101/system', { system: 'debian-13' })).status, 202);
  assert.deepEqual(db.prepare("SELECT action FROM audit_log WHERE vmid = 101 AND action LIKE 'rescue%' ORDER BY id").all().map((row) => row.action), ['rescue_asked', 'rescue_left']);
});
