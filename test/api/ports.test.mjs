// TekitUp: ports. A person gets a port of the gateway for a port of one of their servers, and only the gateway reads which goes where.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startStack } from '../support/stack.mjs';

let stack;
let lena;
let tom;
let db;
const GATEWAY = '2a0c:b641:891:205::2';
const cfg = (n) => ({ cores: 2, sockets: 1, memory: 4096, ostype: 'l26', boot: 'order=virtio0', virtio0: `proxmox-storage:${n}/a.qcow2,size=32G`,
  ipconfig0: `ip=10.40.20.${n}/24,gw=10.40.20.254,ip6=2a0c:b641:891:1:0:0:0:${n}/64,gw6=2a0c:b641:891:1::1` });
const from = (address) => fetch(`${stack.customerUrl}/api/gateway/ports`, { headers: { 'x-forwarded-for': address } });

before(async () => {
  // Three ports in all, two for one person.
  stack = await startStack({ env: { PORTS_HOST: '203.0.113.70', PORTS_FIRST: '20000', PORTS_LAST: '20002', PORTS_MAX: '2', SITES_GATEWAY: GATEWAY } });
  [lena, tom] = [await stack.customerWith('lena@example.com'), await stack.customerWith('tom@example.com')];
  const admin = await stack.adminSession();
  db = new DatabaseSync(path.join(stack.dir, 'panel.db'));
  stack.mock.vms.get(101).cfg = cfg(11);
  stack.mock.vms.get(102).cfg = cfg(12);
  await admin.put('/api/admin/vms/101', { userId: lena.userId });
  await admin.put('/api/admin/vms/102', { userId: tom.userId });
});
after(async () => { db?.close(); await stack?.stop(); });

test('a person gets ports for their own server, within their count, and the gateway alone reads them', async () => {
  assert.deepEqual((await lena.get('/api/ports')).json, { host: '203.0.113.70', max: 2, ports: [] });
  for (const [body, status] of [[{ vmid: 101, target: 0 }, 400], [{ vmid: 101, target: 65536 }, 400], [{ vmid: 102, target: 22 }, 404], [{ vmid: 101 }, 400], [{ vmid: 101, target: 22, proto: 'sctp' }, 400]]) {
    assert.equal((await lena.post('/api/ports', body)).status, status, JSON.stringify(body));
  }
  const ssh = await lena.post('/api/ports', { vmid: 101, target: 22 });
  assert.equal(ssh.status, 201);
  assert.ok(ssh.json.port >= 20000 && ssh.json.port <= 20002 && ssh.json.host === '203.0.113.70', JSON.stringify(ssh.json));
  const game = await lena.post('/api/ports', { vmid: 101, target: 25565, proto: 'both' });
  assert.equal(game.status, 201);
  assert.notEqual(game.json.port, ssh.json.port);
  assert.match((await lena.post('/api/ports', { vmid: 101, target: 80 })).json.error, /You have 2 ports/);
  assert.deepEqual((await lena.get('/api/ports')).json.ports.map((p) => `${p.target} ${p.proto}`).sort(), ['22 tcp', '25565 both'], 'TCP when it is not said');
  assert.deepEqual((await tom.get('/api/ports')).json.ports, []);
  assert.equal((await tom.del(`/api/ports/${ssh.json.port}`)).status, 404, 'not the port of somebody else');

  // The last free port goes to Tom, and then there is none.
  const last = await tom.post('/api/ports', { vmid: 102, target: 22, proto: 'udp' });
  assert.equal(last.status, 201);
  assert.equal(new Set([ssh.json.port, game.json.port, last.json.port]).size, 3);
  assert.equal((await tom.post('/api/ports', { vmid: 102, target: 23 })).status, 503);

  assert.equal((await from('203.0.113.7')).status, 404);
  assert.equal((await tom.get('/api/gateway/ports')).status, 404, 'a session is not the gateway');
  const lines = (await (await from(GATEWAY)).text()).trim().split('\n').sort();
  // TCP keeps three words: a gateway from before UDP still follows it.
  assert.deepEqual(lines, [`${ssh.json.port} 2a0c:b641:891:1::11 22`, `${game.json.port} 2a0c:b641:891:1::11 25565 both`, `${last.json.port} 2a0c:b641:891:1::12 22 udp`].sort());

  db.exec('UPDATE vms SET suspended = 1 WHERE vmid = 102');
  assert.doesNotMatch(await (await from(GATEWAY)).text(), /::12 /);
  db.exec('UPDATE vms SET suspended = 0 WHERE vmid = 102');
  assert.equal((await lena.del(`/api/ports/${game.json.port}`)).status, 204);
  // provision-fr-mlh1 deleted the server: its ports go with it.
  db.exec('PRAGMA foreign_keys = ON; DELETE FROM vms WHERE vmid = 101');
  assert.equal(await (await from(GATEWAY)).text(), `${last.json.port} 2a0c:b641:891:1::12 22 udp\n`);

  // An abuse report gives a port of the gateway: an admin sees whose it is and takes it away. A customer does neither.
  const admin = await stack.adminSession();
  assert.deepEqual((await admin.get('/api/admin/gateway')).json,
    { domain: '', host: '203.0.113.70', sites: [], ports: [{ port: last.json.port, proto: 'udp', target: 22, vmid: 102, email: 'tom@example.com' }] });
  assert.equal((await tom.del(`/api/admin/ports/${last.json.port}`)).status, 404);
  assert.equal((await admin.del(`/api/admin/ports/${last.json.port}`)).status, 204);
  assert.equal((await admin.del(`/api/admin/ports/${last.json.port}`)).status, 404);
  assert.equal(await (await from(GATEWAY)).text(), '');
});

test('without an address the service does not exist', async () => {
  const off = await startStack();
  try {
    const sam = await off.customerWith('sam@example.com');
    assert.equal((await sam.get('/api/ports')).status, 404);
  } finally { await off.stop(); }
});
