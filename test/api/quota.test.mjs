// TekitUp: each person has a quota, and asks for new servers, new sizes and deletions. provision-fr-mlh1 does them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { startStack, waitFor } from '../support/stack.mjs';

let stack;
let lena;
let tom;
let admin;
let db;
const one = (sql, ...values) => ({ ...db.prepare(sql).get(...values) });
const user = (who) => one('SELECT os, vm_size FROM users WHERE id = ?', who.userId);
const row = (vmid) => one('SELECT resize, remove FROM vms WHERE vmid = ?', vmid);
const small = { system: 'debian-13', cores: 2, memoryMb: 4096, diskGb: 32 };
const create = async (who, size) => (await who.post('/api/system', { ...small, ...size })).status;
const resize = async (who, vmid, size) => (await who.post(`/api/vms/${vmid}/resize`, size)).status;

before(async () => {
  stack = await startStack();
  [lena, tom] = [await stack.customerWith('lena@example.com'), await stack.customerWith('tom@example.com')];
  admin = await stack.adminSession();
  db = new DatabaseSync(path.join(stack.dir, 'panel.db'));
  for (const vmid of [101, 102]) {
    stack.mock.vms.get(vmid).cfg = { cores: 2, sockets: 1, memory: 4096, ostype: 'l26', boot: 'order=virtio0', virtio0: `proxmox-storage:${vmid}/a.qcow2,size=32G` };
  }
});
after(async () => { db?.close(); await stack?.stop(); });

test('a new account has the usual quota, and an admin changes it', async () => {
  const usual = { servers: 5, cores: 4, memoryMb: 8192, diskGb: 80 };
  assert.deepEqual((await lena.get('/api/account')).json.limits, usual);
  assert.deepEqual((await lena.get('/api/quota')).json, { limits: usual, usage: { servers: 0, cores: 0, memoryMb: 0, diskGb: 0 } });
  await admin.patch(`/api/admin/users/${tom.userId}`, { maxServers: 1, maxCores: 8 });
  assert.deepEqual((await tom.get('/api/quota')).json.limits, { ...usual, servers: 1, cores: 8 });
  await admin.put('/api/admin/vms/102', { userId: tom.userId });
  const { usage } = (await admin.get('/api/admin/users')).json.find((u) => u.id === tom.userId);
  assert.deepEqual(usage, { servers: 1, cores: 2, memoryMb: 2048, diskGb: 10 });
  await admin.put('/api/admin/vms/102', { userId: null });
});

test('a new server: only when it is offered, once, and inside the quota', async () => {
  assert.equal(await create(lena), 409, 'not offered yet');
  // provision-fr-mlh1 says that she is not in the list: the panel tells her, and still offers nothing.
  db.exec(`UPDATE users SET os = 'refused' WHERE id = ${lena.userId}`);
  const told = (await lena.get('/api/account')).json;
  assert.deepEqual([told.refused, told.systems, told.system, told.asked], [true, null, null, null]);
  assert.equal(await create(lena), 409, 'not in the list');
  assert.deepEqual((await admin.get('/api/admin/users')).json.filter((u) => u.notListed).map((u) => u.id), [lena.userId], 'the admin sees who');
  // The list of members is kept in the panel: many at once, whatever separates them. provision-fr-mlh1 reads it.
  const members = async () => (await admin.get('/api/admin/students')).json.map((s) => s.email);
  const hers = one(`SELECT email FROM users WHERE id = ${lena.userId}`).email;
  assert.equal((await lena.post('/api/admin/students', { emails: hers })).status >= 400, true, 'not by herself');
  const added = (await admin.post('/api/admin/students', { emails: `A@Epitech.eu\nb@epitech.eu, a@epitech.eu;not-an-address x@y ${hers}` })).json;
  assert.deepEqual(added, { added: 3, known: 0, invalid: ['not-an-address', 'x@y'], told: false });
  assert.deepEqual(await members(), ['a@epitech.eu', 'b@epitech.eu', hers].sort());
  assert.deepEqual((await admin.post('/api/admin/students', { emails: 'b@epitech.eu c@epitech.eu' })).json, { added: 1, known: 1, invalid: [], told: false });
  assert.equal((await admin.get('/api/admin/users')).json.find((u) => u.id === lena.userId).notListed, false, 'in the list: no longer shown as missing');
  assert.equal(await create(lena), 409, 'until provision offers');
  assert.equal((await admin.del(`/api/admin/students/${encodeURIComponent(hers)}`)).status, 204);
  assert.equal((await admin.del(`/api/admin/students/${encodeURIComponent(hers)}`)).status, 404);
  assert.deepEqual(await members(), ['a@epitech.eu', 'b@epitech.eu', 'c@epitech.eu']);
  assert.equal((await admin.get('/api/admin/users')).json.find((u) => u.id === lena.userId).notListed, true);
  db.exec(`UPDATE users SET os = '' WHERE id = ${lena.userId}`);
  for (const wrong of [{ cores: 5 }, { memoryMb: 12288 }, { diskGb: 81 }]) assert.equal(await create(lena, wrong), 409, JSON.stringify(wrong));
  for (const wrong of [{ cores: 0 }, { cores: 1.5 }, { memoryMb: 1024 }, { diskGb: 31 }, { diskGb: '40 1' }, { cores: undefined }, { system: 'windows' }]) {
    assert.equal(await create(lena, wrong), 400, JSON.stringify(wrong));
  }
  assert.deepEqual(user(lena), { os: '', vm_size: null });
  assert.equal(await create(lena, { cores: 3 }), 202);
  assert.deepEqual(user(lena), { os: 'debian-13', vm_size: '3 4096 32' });
  assert.deepEqual((await lena.get('/api/account')).json.asked, { distro: 'debian', system: 'Debian 13', cores: 3, memoryMb: 4096, diskGb: 32 });
  assert.equal(await create(lena), 409, 'one at a time');

  // It is there: the next one only has what is left.
  await admin.put('/api/admin/vms/101', { userId: lena.userId });
  db.exec(`UPDATE users SET os = '' WHERE id = ${lena.userId}`);
  assert.equal((await lena.get('/api/quota')).json.usage.cores, 2);
  assert.equal(await create(lena, { cores: 3 }), 409);
  // There was no room for it: they are told, and may choose again.
  db.exec(`UPDATE users SET os = 'full' WHERE id = ${lena.userId}`);
  const { full, systems, system } = (await lena.get('/api/account')).json;
  assert.deepEqual([full, !!systems, system], [true, true, null]);
  assert.equal(await create(lena), 202);

  await admin.put('/api/admin/vms/102', { userId: tom.userId });
  db.exec(`UPDATE users SET os = '' WHERE id = ${tom.userId}`);
  assert.equal(await create(tom), 409, 'their only server is there');
  assert.equal((await tom.get('/api/account')).json.systems, null);
});

test('a new size: inside the quota, a disk only grows, and one change at a time', async () => {
  assert.equal(await resize(lena, 101, { cores: 1 }), 409, 'a new server is on its way');
  db.exec(`UPDATE users SET os = NULL WHERE id = ${lena.userId}`);
  assert.equal(await resize(tom, 101, { cores: 1 }), 404);
  for (const wrong of [{ cores: 5 }, { memoryMb: 1024 }, { memoryMb: 10240 }, { diskGb: 31 }, { diskGb: 81 }]) {
    assert.equal(await resize(lena, 101, wrong), 409, JSON.stringify(wrong));
  }
  assert.equal(row(101).resize, null);
  assert.equal(await resize(lena, 101, { cores: 4, diskGb: 80 }), 200);
  assert.equal(row(101).resize, '4 4096 80');
  assert.equal((await lena.get('/api/vms')).json[0].resizing, true);
  assert.equal(await resize(lena, 101, { cores: 1 }), 409);
  db.exec(`UPDATE users SET os = '' WHERE id = ${lena.userId}`);
  assert.equal(await create(lena), 409, 'the quota does not count the new size yet');
  db.exec("UPDATE vms SET resize = 'full'");
  assert.equal((await lena.get('/api/vms/101')).json.sizeRefused, true);
  assert.equal(await resize(lena, 101, { memoryMb: 2048 }), 200);

  // Someone who has more than their quota may give some back.
  db.exec('UPDATE vms SET resize = NULL');
  Object.assign(stack.mock.vms.get(101).cfg, { cores: 10, memory: 32768 });
  assert.equal(await resize(lena, 101, { cores: 8 }), 200);
  db.exec('UPDATE vms SET resize = NULL');
  assert.equal(await resize(lena, 101, { cores: 8, diskGb: 81 }), 409);
  Object.assign(stack.mock.vms.get(101).cfg, { cores: 2, memory: 4096 });
});

test('the quota counts a server that is reinstalled, one made smaller but not restarted, and the snapshot of a bigger one', async () => {
  const vm = stack.mock.vms.get(101);
  const used = async () => { const { cores, memoryMb } = (await lena.get('/api/quota')).json.usage; return `${cores} ${memoryMb}`; };
  const rollback = async () => (await lena.post('/api/vms/101/snapshots/big/rollback')).status;

  db.exec("UPDATE vms SET reinstall = 'debian-13' WHERE vmid = 101");
  assert.equal(await create(lena), 409, 'while it is reinstalled, it is not in Proxmox for a moment');
  db.exec('UPDATE vms SET reinstall = NULL');

  // 4 cores and 8 GB, with a snapshot. Then made smaller: until it restarts, it runs with the old size.
  Object.assign(vm.cfg, { cores: 4, memory: 8192 });
  Object.assign(vm, { status: 'running', maxcpu: 4, maxmem: 8 * 2 ** 30 });
  assert.ok((await lena.post('/api/vms/101/snapshots', { name: 'big' })).status < 300);
  await waitFor(() => vm.snaps?.length === 1, { what: 'the snapshot' });
  Object.assign(vm.cfg, { cores: 1, memory: 2048 });
  await waitFor(async () => await used() === '4 8192', { what: 'the server in the list' });
  assert.equal(await create(lena, { cores: 1, memoryMb: 2048 }), 409, 'what it gives back is not free yet');
  assert.equal(await resize(lena, 101, { cores: 4, memoryMb: 8192 }), 200, 'back to the size it runs with');
  db.exec('UPDATE vms SET resize = NULL');
  vm.status = 'stopped';
  await waitFor(async () => await used() === '1 2048', { what: 'the restart' });

  // Another server takes what is free: the snapshot of the big one does not come back.
  const owner = one('SELECT user_id FROM vms WHERE vmid = 102').user_id;
  await admin.put('/api/admin/vms/102', { userId: lena.userId });
  assert.equal(await used(), '3 6144');
  assert.equal(await rollback(), 409);
  await (owner ? admin.put('/api/admin/vms/102', { userId: owner }) : admin.del('/api/admin/vms/102'));
  // A snapshot that brings a size back is a change of size like the others: one at a time.
  db.exec("UPDATE users SET os = 'debian-13' WHERE id = " + lena.userId);
  assert.equal(await rollback(), 409, 'a new server is on its way, and the quota does not see it yet');
  db.exec("UPDATE users SET os = '' WHERE id = " + lena.userId);
  db.exec("UPDATE vms SET resize = '1 2048 32' WHERE vmid = 101");
  assert.equal(await rollback(), 409, 'a new size is on its way');
  db.exec('UPDATE vms SET resize = NULL');
  assert.equal(await rollback(), 200);
  assert.deepEqual([await rollback(), await create(lena, { cores: 1, memoryMb: 2048 }), await resize(lena, 101, { diskGb: 33 })], [409, 409, 409], 'until Proxmox has finished');
  await waitFor(() => vm.cfg.cores === 4, { what: 'the rollback' });
  await waitFor(async () => await resize(lena, 101, { diskGb: 33 }) === 200, { what: 'the end of the rollback, for the panel' });
  db.exec('UPDATE vms SET resize = NULL');
  Object.assign(vm.cfg, { cores: 2, memory: 4096 });
  Object.assign(vm, { maxcpu: 2, maxmem: 4 * 2 ** 30, snaps: [] });
});

test('the owner renames and deletes, someone it is shared with does not', async () => {
  await lena.post('/api/vms/101/members', { email: 'tom@example.com' });
  const shared = (await tom.get('/api/vms/101')).json;
  assert.deepEqual([shared.deletable, shared.resizable], [false, false]);
  assert.equal((await tom.patch('/api/vms/101', { name: 'x' })).status, 404);
  assert.equal((await tom.del('/api/vms/101')).status, 404);

  assert.equal((await lena.patch('/api/vms/101', { name: '  k3s   server ' })).json.name, 'k3s server');
  assert.equal((await lena.get('/api/vms')).json[0].name, 'k3s server');
  await lena.patch('/api/vms/101', { name: '' });
  assert.notEqual((await lena.get('/api/vms')).json[0].name, '');

  const vm = stack.mock.vms.get(101);
  const usual = vm.name;
  vm.name = 'lena-example-com-Microsoft-SSO-2';
  await waitFor(async () => (await lena.get('/api/vms')).json[0].name === 'vps-101', { what: 'the short name' });
  vm.name = usual;
  vm.late = 'stopped'; // the list of Proxmox is a few seconds late
  await lena.post('/api/vms/101/power/start');
  await waitFor(async () => (await lena.get('/api/vms')).json[0].status === 'running', { what: 'the real status in the list' });
  assert.equal((await lena.del('/api/vms/101')).status, 409);
  vm.late = 'running';
  await lena.post('/api/vms/101/power/stop');
  await waitFor(async () => (await lena.get('/api/vms')).json[0].status === 'stopped', { what: 'the real status in the list' });
  vm.cfg.tags = 'cust';
  assert.equal((await lena.del('/api/vms/101')).status, 409, 'made by hand');
  assert.equal(await resize(lena, 101, { cores: 1 }), 409, 'made by hand');
  // An admin asks the same way: the panel may not delete a VM in Proxmox, where its last try failed.
  assert.equal((await admin.del('/api/admin/vms/101/server')).status, 409, 'made by hand');
  vm.cfg.tags = '';
  db.exec("UPDATE vms SET state = 'failed', error = 'Deleting failed' WHERE vmid = 101");
  assert.equal((await admin.get('/api/admin/vms')).json.find((v) => v.vmid === 101).error, 'Deleting failed', 'the admin sees why');
  assert.equal((await admin.del('/api/admin/vms/101/server')).status, 202);
  assert.deepEqual(one('SELECT remove, state, error FROM vms WHERE vmid = 101'), { remove: 1, state: 'ready', error: null });
  assert.ok(stack.mock.vms.has(101), 'the panel itself erases nothing');
  db.exec('UPDATE vms SET remove = 0 WHERE vmid = 101');
  assert.equal(row(101).remove, 0);
  assert.equal((await lena.del('/api/vms/101')).status, 202);
  assert.equal(row(101).remove, 1);
  assert.ok(stack.mock.vms.has(101), 'the panel itself erases nothing');
  assert.equal((await lena.get('/api/vms')).json[0].state, 'deleting');
  for (const answer of [await lena.post('/api/vms/101/power/start'), await lena.get('/api/vms/101')]) assert.equal(answer.status, 409);
});

test('the first start with quotas: nobody loses what they had, and nobody gets a server they did not ask for', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-'));
  const file = path.join(dir, 'panel.db');
  const start = () => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', "await import('./dist/db.js')"],
    { env: { ...process.env, JWT_SECRET: 'x'.repeat(40), PVE_URL: stack.mock.url, PVE_TOKEN_ID: 'a@pve!b', PVE_TOKEN_SECRET: 'x', DOTENV_CONFIG_PATH: path.join(dir, 'none'), DB_PATH: file }, encoding: 'utf8' });
  start();
  const old = new DatabaseSync(file);
  old.exec(`DROP TRIGGER users_quota; ALTER TABLE vms DROP COLUMN resize; ALTER TABLE vms DROP COLUMN remove;
    ALTER TABLE users ADD COLUMN vm_count INTEGER NOT NULL DEFAULT 1;
    INSERT INTO users (id, email, password_hash, os, vm_size, vm_count, max_servers) VALUES
      (1, 'one', '', 'debian-13', '16 32768 400', 1, 2), (2, 'waits', '', 'almalinux-10', NULL, 1, 0), (3, 'second', '', 'debian-13', NULL, 3, 0);
    INSERT INTO vms (vmid, user_id) VALUES (1, 1), (3, 3);`);
  start();
  const read = () => old.prepare('SELECT os, max_servers AS s, max_cores AS c, max_memory_mb AS m, max_disk_gb AS d FROM users ORDER BY id').all().map((u) => Object.values(u));
  const wanted = [[null, 5, 16, 32768, 400], ['almalinux-10', 5, 4, 8192, 80], ['debian-13', 5, 4, 8192, 80]];
  assert.deepEqual(read(), wanted);
  assert.ok(!old.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'vm_count'), 'the old column is gone');
  old.exec("UPDATE users SET max_servers = 2, max_cores = 9, os = 'debian-13' WHERE id = 1");
  start();
  assert.deepEqual(read()[0], ['debian-13', 5, 9, 32768, 400], 'the rest only once');
  old.close();
  fs.rmSync(dir, { recursive: true });
});
