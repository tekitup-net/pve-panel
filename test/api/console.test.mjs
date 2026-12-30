// The console: who its WebSocket lets in, what it carries from Proxmox, and when it closes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startStack, waitFor } from '../support/stack.mjs';

let stack;
let lena;
let tom;

before(async () => {
  stack = await startStack({ env: { CONSOLE_CHECK_MS: '300' } });
  lena = await stack.customerWith('lena@example.com');
  tom = await stack.customerWith('tom@example.com');
  const admin = await stack.adminSession();
  assert.equal((await admin.put('/api/admin/vms/102', { userId: lena.userId })).status, 200); // 102 runs
});
after(() => stack?.stop());

/** Connects as the browser of this person does: what Proxmox said, and how it ended. */
function open(who, session) {
  const ws = new WebSocket(`${stack.customerUrl.replace('http', 'ws')}/api/console/${session}`, {
    headers: { cookie: [...who.cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
  });
  const said = [];
  ws.on('message', (data) => said.push(String(data)));
  const closed = new Promise((resolve) => {
    ws.on('close', (code, reason) => resolve(`${code} ${reason}`));
    ws.on('error', (err) => resolve(err.message));
  });
  return { ws, said, closed };
}
async function sessionOf(who) {
  const r = await who.post('/api/vms/102/console');
  assert.equal(r.status, 200, r.text);
  return r.json.session;
}
const hears = (window, text) => waitFor(() => window.said.join('').includes(text), { timeout: 5000, interval: 50, what: text });

test('a console session opens once, for the person who asked for it, and with their sign-in', async () => {
  assert.equal(await open(lena, 'no-such-session').closed, '4001 Console session expired');
  assert.equal(await open(stack.customer(), await sessionOf(lena)).closed, 'Unexpected server response: 401');
  assert.equal(await open(tom, await sessionOf(lena)).closed, '4001 Console session expired');

  const session = await sessionOf(lena);
  const screen = open(lena, session);
  await hears(screen, 'RFB 003.008');
  assert.equal(await open(lena, session).closed, '4001 Console session expired', 'the same session a second time');
  screen.ws.close();
  await screen.closed;
});

test('the last window takes the terminal, and someone who is removed loses it', async () => {
  stack.mock.vms.get(102).cfg.vga = 'serial0';
  const first = open(lena, await sessionOf(lena));
  await hears(first, 'starting serial terminal');
  const second = open(lena, await sessionOf(lena));
  assert.equal(await first.closed, '4002 Opened in another window');
  await hears(second, 'starting serial terminal');

  assert.equal((await lena.post('/api/vms/102/members', { email: 'tom@example.com' })).status, 200);
  const shared = open(tom, await sessionOf(tom));
  assert.equal(await second.closed, '4002 Opened in another window');
  await hears(shared, 'starting serial terminal');
  assert.equal((await lena.del('/api/vms/102/members/tom@example.com')).status, 200);
  assert.equal(await shared.closed, '4002 Opened in another window');
});

test('a console closes when its person may not use the server any more', async () => {
  const admin = await stack.adminSession();
  const gone = '4003 No access to this server any more';
  delete stack.mock.vms.get(102).cfg.vga; // a screen, which no other test closes

  let screen = open(lena, await sessionOf(lena));
  await hears(screen, 'RFB 003.008');
  assert.equal((await admin.put('/api/admin/vms/102/suspended', { suspended: true })).status, 200);
  assert.equal(await screen.closed, gone, 'suspended');
  assert.equal((await admin.put('/api/admin/vms/102/suspended', { suspended: false })).status, 200);

  assert.equal((await lena.post('/api/vms/102/members', { email: 'tom@example.com' })).status, 200);
  screen = open(tom, await sessionOf(tom));
  await hears(screen, 'RFB 003.008');
  assert.equal((await lena.del('/api/vms/102/members/tom@example.com')).status, 200);
  assert.equal(await screen.closed, gone, 'not shared any more');

  screen = open(lena, await sessionOf(lena));
  await hears(screen, 'RFB 003.008');
  assert.equal((await admin.put('/api/admin/vms/102', { userId: tom.userId })).status, 200);
  assert.equal(await screen.closed, gone, 'given to somebody else');

  screen = open(tom, await sessionOf(tom));
  await hears(screen, 'RFB 003.008');
  const cookies = new Map(tom.cookies);
  assert.equal((await tom.post('/api/auth/logout')).status, 204);
  assert.equal(await screen.closed, gone, 'signed out');
  tom.cookies = cookies;
});
