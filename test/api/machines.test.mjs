// TekitUp: what the other machines run to talk to the panel (machines/), against the tables that the panel really makes.
// A column that changes its name in src/db.ts breaks an order here, and not the servers of the members.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { startStack } from '../support/stack.mjs';

const python = spawnSync('python3', ['--version']).status === 0;
let stack;
let db;
let lena;

/** One order, as provision-fr-mlh1 gives it over SSH. */
function order(words) {
  const done = spawnSync('python3', ['-I', 'machines/provisioning.py', path.join(stack.dir, 'panel.db')], { env: { ...process.env, SSH_ORIGINAL_COMMAND: words }, encoding: 'utf8' });
  return { ok: done.status === 0, lines: done.stdout.split('\n').filter(Boolean), error: done.stderr.trim().split('\n').pop() };
}
const answer = (words) => { const done = order(words); assert.ok(done.ok, `${words}: ${done.error}`); return done.lines; };

before(async () => {
  stack = await startStack();
  lena = await stack.customerWith('lena@example.com');
  db = new DatabaseSync(path.join(stack.dir, 'panel.db'));
});
after(async () => { db?.close(); await stack?.stop(); });

test('the orders of the provisioning work on the tables of the panel', { skip: !python && 'python3 is not installed' }, () => {
  db.prepare('UPDATE users SET max_servers = 1 WHERE id = ?').run(lena.userId); // one server: with it, nothing is left to wait for
  // Somebody who waits is offered the choice, chooses, and gets their server.
  assert.deepEqual(answer('list'), ['lena@example.com -']);
  answer('offer lena@example.com');
  assert.deepEqual(answer('list'), ['lena@example.com ?']);
  db.prepare("UPDATE users SET os = 'debian-13', vm_size = '2 4096 32', ssh_keys = 'ssh-ed25519 AAAA lena' WHERE id = ?").run(lena.userId);
  assert.deepEqual([answer('list'), answer('size lena@example.com'), answer('keys lena@example.com')], [['lena@example.com debian-13'], ['2 4096 32'], ['ssh-ed25519 AAAA lena']]);
  answer('assign 1001 lena@example.com');
  assert.deepEqual([answer('servers lena@example.com'), answer('list')], [['1001'], []]);
  const server = () => db.prepare('SELECT user_id, reinstall, resize, remove, setup IS NOT NULL AS setup FROM vms WHERE vmid = 1001').get();
  assert.deepEqual({ ...server() }, { user_id: lena.userId, reinstall: null, resize: null, remove: 0, setup: 1 });
  assert.equal(order('assign 1001 lena@example.com').error, 'refused: the VM is taken, or the student is unknown or has enough');

  // What the owner asks for a server that exists, and the answers that close each request.
  db.exec("UPDATE vms SET reinstall = 'almalinux-10', resize = '4 8192 64', suspended = 1 WHERE vmid = 1001");
  assert.deepEqual([answer('list'), answer('changes'), answer('suspended')], [['lena@example.com almalinux-10 1001'], ['lena@example.com 1001 4 8192 64'], ['1001']]);
  answer('reinstalled 1001');
  answer('full 1001');
  assert.deepEqual({ ...server() }, { user_id: lena.userId, reinstall: null, resize: 'full', remove: 0, setup: 1 });
  answer('resized 1001');
  assert.equal(server().resize, null);
  // The rescue system: asked, there, left. An answer that comes after the owner changed their mind changes nothing.
  const rescue = () => db.prepare('SELECT rescue FROM vms WHERE vmid = 1001').get().rescue;
  db.exec("UPDATE vms SET rescue = 'asked' WHERE vmid = 1001");
  assert.deepEqual(answer('changes'), ['lena@example.com 1001 rescue on']);
  answer('rescued 1001 off');
  assert.equal(rescue(), 'asked');
  answer('rescued 1001 on');
  assert.deepEqual([rescue(), answer('changes')], ['on', []]);
  db.exec("UPDATE vms SET rescue = 'leaving' WHERE vmid = 1001");
  assert.deepEqual(answer('changes'), ['lena@example.com 1001 rescue off']);
  answer('rescued 1001 on');
  assert.equal(rescue(), 'leaving');
  answer('rescued 1001 off');
  assert.equal(rescue(), null);
  assert.equal(order('rescued 1001 maybe').error, 'refused: the state is on or off');
  // A new system starts on its own disk, whatever was there before.
  db.exec("UPDATE vms SET rescue = 'on', reinstall = 'debian-13' WHERE vmid = 1001");
  answer('reinstalled 1001');
  assert.equal(rescue(), null);

  // The list of members, the links, the runners.
  db.exec("INSERT INTO students (email) VALUES ('lena@example.com')");
  db.exec(`INSERT INTO vms (vmid, user_id) VALUES (1002, ${lena.userId}); INSERT INTO vm_links (asker, other, accepted) VALUES (1002, 1001, 1)`);
  assert.deepEqual([answer('students'), answer('links')], [['lena@example.com'], ['1002 1001 0']]);
  answer('linked 1002 1001');
  assert.deepEqual(answer('links'), ['1002 1001 1']);
  db.exec(`INSERT INTO runners (user_id, forge, url, token) VALUES (${lena.userId}, 'github', 'https://github.com/lena/project', 'token'), (${lena.userId}, 'github', 'https://github.com/lena/other', 'token')`);
  const [first, second] = db.prepare('SELECT id FROM runners ORDER BY id').all().map((row) => row.id);
  assert.deepEqual(answer('runners'), [`${first} lena@example.com asked`, `${second} lena@example.com asked`]);
  answer(`runner-made ${first} 1005 2a0c:b641:891:1:0:0:0:5`);
  answer(`runner-failed ${second} All our runners are in use.`);
  assert.deepEqual(db.prepare('SELECT state, vmid, address, error FROM runners ORDER BY id').all().map((row) => ({ ...row })),
    [{ state: 'starting', vmid: 1005, address: '2a0c:b641:891:1::5', error: null }, { state: 'failed', vmid: null, address: null, error: 'All our runners are in use.' }]);
  db.exec("UPDATE runners SET state = 'deleting'");
  answer(`runner-deleted ${first}`);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM runners').get().n, 1);

  // A deleted server takes its links with it, and the audit log keeps whose it was.
  db.exec('UPDATE vms SET remove = 1 WHERE vmid = 1002');
  assert.deepEqual(answer('changes'), ['lena@example.com 1002 delete']);
  answer('deleted 1002');
  assert.deepEqual([db.prepare('SELECT COUNT(*) AS n FROM vms').get().n, db.prepare('SELECT COUNT(*) AS n FROM vm_links').get().n], [1, 0]);
  assert.deepEqual(db.prepare("SELECT action FROM audit_log WHERE action IN ('vm_creator_assign', 'server_deleted', 'runner_made', 'runner_deleted') ORDER BY id").all().map((row) => row.action),
    ['vm_creator_assign', 'runner_made', 'runner_deleted', 'server_deleted']);

  // The state to wait on changes when something is asked, and "refuse" and "full" tell the person.
  const state = answer('wait')[0];
  assert.match(state, /^[0-9a-f]{64}$/);
  db.prepare('UPDATE users SET max_servers = 2 WHERE id = ?').run(lena.userId);
  assert.notEqual(answer(`wait ${state}`)[0], state);
  answer('refuse lena@example.com');
  assert.deepEqual(answer('list'), ['lena@example.com !']);
  db.prepare("UPDATE users SET os = 'debian-13' WHERE id = ?").run(lena.userId);
  answer('full lena@example.com');
  assert.equal(db.prepare('SELECT os FROM users WHERE id = ?').get(lena.userId).os, 'full');
});

test('nothing else than an order with its words reaches the database', { skip: !python && 'python3 is not installed' }, () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  for (const words of ['', 'drop', 'students now', 'changes SELECT', 'assign x lena@example.com', 'resized 1 2', 'runner-failed 1', 'linked 1', 'list; DROP TABLE users']) {
    const done = order(words);
    assert.ok(!done.ok && done.error.startsWith('refused: assign VMID EMAIL, changes, '), `${words}: ${done.error}`);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, before);
});

test('the gateway follows only lines that lead to a server of a member', { skip: !python && 'python3 is not installed' }, () => {
  const lists = (words, lines) => spawnSync('python3', ['-I', 'machines/gateway-lists.py', ...words], { input: lines.join('\n'), encoding: 'utf8' });
  const sites = lists(['sites', 'app.example.org', '2a0c:b641:891:1::/64'], ['blog.app.example.org 2a0c:b641:891:1::5', 'admin.app.example.org 2a0c:b641:891:205::2', 'x.other.org 2a0c:b641:891:1::6',
    'zone.app.example.org 2a0c:b641:891:1::5%eth0', 'router.app.example.org 2a0c:b641:891:1::1']);
  assert.equal(sites.stdout, 'blog.app.example.org 2a0c:b641:891:1::5;\n');
  assert.equal(sites.stderr.trim().split('\n').length, 4);
  const lines = ['20001 2a0c:b641:891:1::5 22', '20002 2a0c:b641:891:1::5 53 udp', '20003 2a0c:b641:891:1::5 443 both', '19999 2a0c:b641:891:1::5 22', '20001 2a0c:b641:891:1::6 80', '20004 10.30.10.1 22', '20005 2a0c:b641:891:1::5%eth0 22', '20006 2a0c:b641:891:1::1 22 both', ''];
  const ports = lists(['ports', '20000', '20999', '2a0c:b641:891:1::/64'], lines);
  assert.deepEqual(ports.stdout.match(/listen \d+;/g), ['listen 20001;', 'listen 20003;']);
  assert.equal(lists(['udp', '20000', '20999', '2a0c:b641:891:1::/64'], lines).stdout, '20002 2a0c:b641:891:1::5 53\n20003 2a0c:b641:891:1::5 443\n');
});
