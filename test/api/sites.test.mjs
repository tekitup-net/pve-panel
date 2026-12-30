// TekitUp: websites. A person gives a name to one of their servers, and only the gateway reads which name goes where.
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
const GATEWAY = '2a0c:b641:891:205::2';
const cfg = (n) => ({ cores: 2, sockets: 1, memory: 4096, ostype: 'l26', boot: 'order=virtio0', virtio0: `proxmox-storage:${n}/a.qcow2,size=32G`,
  ipconfig0: `ip=10.40.20.${n}/24,gw=10.40.20.254,ip6=2a0c:b641:891:1:0:0:0:${n}/64,gw6=2a0c:b641:891:1::1` });
const from = (address) => fetch(`${stack.customerUrl}/api/gateway/sites`, { headers: { 'x-forwarded-for': address } });

before(async () => {
  stack = await startStack({ env: { SITES_DOMAIN: 'sites.example', SITES_GATEWAY: GATEWAY, SITES_MAX: '2' } });
  [lena, tom] = [await stack.customerWith('lena@example.com'), await stack.customerWith('tom@example.com')];
  admin = await stack.adminSession();
  db = new DatabaseSync(path.join(stack.dir, 'panel.db'));
  stack.mock.vms.get(101).cfg = cfg(11);
  stack.mock.vms.get(102).cfg = { ...cfg(12), ipconfig0: 'ip=10.40.20.12/24,gw=10.40.20.254' };
  await admin.put('/api/admin/vms/101', { userId: lena.userId });
  await admin.put('/api/admin/vms/102', { userId: tom.userId });
});
after(async () => { db?.close(); await stack?.stop(); });

test('a person names their own server, within their count', async () => {
  assert.deepEqual((await lena.get('/api/sites')).json, { domain: 'sites.example', max: 2, sites: [] });
  for (const [name, status] of [['ab', 400], ['-blog', 400], ['a_b', 400], ['x'.repeat(31), 400], ['admin', 409], ['Panel', 409]]) {
    assert.equal((await lena.post('/api/sites', { name, vmid: 101 })).status, status, name);
  }
  assert.equal((await lena.post('/api/sites', { name: 'blog', vmid: 102 })).status, 404, 'not the server of somebody else');
  assert.equal((await tom.post('/api/sites', { name: 'blog', vmid: 102 })).status, 409, 'a server without IPv6');
  const made = await lena.post('/api/sites', { name: ' My-Blog ', vmid: 101 });
  assert.deepEqual([made.status, made.json], [201, { name: 'my-blog', host: 'my-blog.sites.example' }]);
  stack.mock.vms.get(102).cfg = cfg(12);
  assert.match((await tom.post('/api/sites', { name: 'my-blog', vmid: 102 })).json.error, /taken/);
  assert.equal((await lena.post('/api/sites', { name: 'api2', vmid: 101 })).status, 201);
  assert.match((await lena.post('/api/sites', { name: 'third', vmid: 101 })).json.error, /You have 2 names/);
  assert.deepEqual((await lena.get('/api/sites')).json.sites.map((s) => [s.name, s.vmid]), [['api2', 101], ['my-blog', 101]]);
  assert.deepEqual((await tom.get('/api/sites')).json.sites, []);
  assert.equal((await tom.del('/api/sites/my-blog')).status, 404, 'not the name of somebody else');
});

test('only the gateway reads which name goes where, and a suspended or deleted server has no name', async () => {
  assert.equal((await tom.post('/api/sites', { name: 'shop', vmid: 102 })).status, 201);
  assert.equal((await from('203.0.113.7')).status, 404);
  assert.equal((await from('2a0c:b641:891:205::3')).status, 404);
  assert.equal((await tom.get('/api/gateway/sites')).status, 404, 'a session is not the gateway');
  const all = 'api2.sites.example 2a0c:b641:891:1::11\nmy-blog.sites.example 2a0c:b641:891:1::11\nshop.sites.example 2a0c:b641:891:1::12\n';
  assert.equal(await (await from('2a0c:b641:891:205:0:0:0:2')).text(), all);
  db.exec('UPDATE vms SET suspended = 1 WHERE vmid = 102');
  assert.doesNotMatch(await (await from(GATEWAY)).text(), /shop/);
  assert.equal((await tom.post('/api/sites', { name: 'more', vmid: 102 })).status, 403, 'no new name for a suspended server');
  db.exec('UPDATE vms SET suspended = 0 WHERE vmid = 102');
  assert.equal((await lena.del('/api/sites/api2')).status, 204);
  // provision-fr-mlh1 deleted the server: its names go with it.
  db.exec('PRAGMA foreign_keys = ON; DELETE FROM vms WHERE vmid = 101');
  assert.equal(await (await from(GATEWAY)).text(), 'shop.sites.example 2a0c:b641:891:1::12\n');

  // An abuse report gives a name: an admin sees whose it is and takes it away. A customer does neither.
  assert.deepEqual((await admin.get('/api/admin/gateway')).json,
    { domain: 'sites.example', host: '', sites: [{ name: 'shop', vmid: 102, email: 'tom@example.com' }], ports: [] });
  assert.equal((await tom.get('/api/admin/gateway')).status, 404);
  assert.equal((await tom.del('/api/admin/sites/shop')).status, 404);
  assert.equal((await admin.del('/api/admin/sites/shop')).status, 204);
  assert.equal((await admin.del('/api/admin/sites/shop')).status, 404);
  assert.equal(await (await from(GATEWAY)).text(), '');
  assert.equal(db.prepare("SELECT vmid FROM audit_log WHERE action = 'admin_site_removed'").get().vmid, 102);

  // A server given to somebody else leaves its names and its ports behind: they were not asked by its new owner.
  assert.equal((await tom.post('/api/sites', { name: 'again', vmid: 102 })).status, 201);
  db.prepare("INSERT INTO ports (port, user_id, vmid, target, address) VALUES (20001, ?, 102, 22, '2a0c:b641:891:1::12')").run(tom.userId);
  assert.equal((await admin.put('/api/admin/vms/102', { userId: lena.userId })).status, 200);
  assert.deepEqual([db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, db.prepare('SELECT COUNT(*) AS n FROM ports').get().n], [0, 0]);
  assert.equal(await (await from(GATEWAY)).text(), '');
});

test('without a domain the service does not exist', async () => {
  const off = await startStack();
  try {
    const sam = await off.customerWith('sam@example.com');
    assert.equal((await sam.get('/api/sites')).status, 404);
    assert.equal((await fetch(`${off.customerUrl}/api/gateway/sites`, { headers: { 'x-forwarded-for': GATEWAY } })).status, 404);
  } finally { await off.stop(); }
});
