// What somebody who has a password, a copy of a session or a passkey of the other site must not get.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startStack, Session, ADMIN, totp } from '../support/stack.mjs';
import { SoftAuthenticator } from '../support/soft-authenticator.mjs';

const PANEL = 'https://panel.example.test';
const ADMIN_SITE = 'https://admin.panel.example.test';
const password = 'another-long-password';
let stack;
let boss;     // the first admin, signed in with their code
let bossKey;  // of their codes

before(async () => {
  stack = await startStack({ env: { PANEL_PUBLIC_URL: PANEL, ADMIN_PUBLIC_URL: ADMIN_SITE, ADMIN_REQUIRE_2FA: 'true', SIGNIN_RATE_LIMIT: '1000' } });
  boss = stack.admin();
  assert.deepEqual((await boss.post('/api/auth/login', ADMIN)).json, { twoFactor: 'setup' });
  bossKey = (await boss.post('/api/auth/2fa/setup')).json.key;
  assert.equal((await boss.post('/api/auth/2fa/activate', { code: totp(bossKey) })).status, 200);
});
after(() => stack?.stop());

async function member(email) {
  const made = await boss.post('/api/admin/users', { email, password });
  assert.equal(made.status, 201, made.text);
  const session = stack.customer();
  assert.equal((await session.post('/api/auth/login', { email, password })).status, 200);
  return Object.assign(session, { userId: made.json.id });
}
async function addPasskey(session, authenticator) {
  const asked = await session.post('/api/account/passkeys/options', {});
  assert.equal(asked.status, 200, asked.text);
  assert.equal((await session.post('/api/account/passkeys', { key: asked.json.key, response: authenticator.create(asked.json.options) })).status, 201);
}
const copyOf = (session) => Object.assign(new Session(session.base), { cookies: new Map(session.cookies) });

test('a passkey question of the members\' site is not answered on the administration', async () => {
  const mia = await member('mia@example.com');
  const phone = new SoftAuthenticator(PANEL);
  await addPasskey(mia, phone);
  assert.equal((await boss.patch(`/api/admin/users/${mia.userId}`, { isAdmin: true })).status, 200);

  const asked = await stack.customer().post('/api/auth/passkey/options');
  const thief = stack.admin();
  const answer = await thief.post('/api/auth/passkey/verify', { key: asked.json.key, response: phone.get(asked.json.options) });
  assert.equal(answer.status, 401, answer.text);
  assert.equal((await thief.get('/api/admin/users')).status, 401);
});

test('the password alone never sets up a second factor next to the one somebody has', async () => {
  const made = await boss.post('/api/admin/users', { email: 'noa@example.com', password, isAdmin: true });
  assert.equal(made.status, 201, made.text);
  const login = { email: 'noa@example.com', password };

  // A browser that had the password before Noa set her codes up: its five minutes must not set new ones up over hers.
  const early = stack.admin();
  assert.deepEqual((await early.post('/api/auth/login', login)).json, { twoFactor: 'setup' });
  const noa = stack.admin();
  await noa.post('/api/auth/login', login);
  const key = (await noa.post('/api/auth/2fa/setup')).json.key;
  assert.equal((await noa.post('/api/auth/2fa/activate', { code: totp(key) })).status, 200);
  assert.equal((await early.post('/api/auth/2fa/setup')).status, 401);
  assert.equal((await early.post('/api/auth/2fa/activate', { code: '000000' })).status, 401);

  // An admin does not turn the codes off where all admins must have them: the password alone would set them up again.
  assert.equal((await noa.get('/api/account/2fa')).json.required, true);
  assert.equal((await noa.post('/api/account/2fa/disable', { code: totp(key, 1) })).status, 403);

  // She has a passkey and lost her codes: the password alone is not let in to set new codes up.
  const stick = new SoftAuthenticator(ADMIN_SITE);
  await addPasskey(noa, stick);
  assert.equal((await boss.patch(`/api/admin/users/${made.json.id}`, { resetTotp: true })).status, 200);
  const thief = stack.admin();
  assert.equal((await thief.post('/api/auth/login', login)).status, 403);
  assert.equal((await thief.post('/api/auth/2fa/setup')).status, 401);
  const again = stack.admin();
  const asked = await again.post('/api/auth/passkey/options');
  assert.equal((await again.post('/api/auth/passkey/verify', { key: asked.json.key, response: stick.get(asked.json.options) })).status, 200);
});

test('a second step that waits is over when an admin sets a new password', async () => {
  const made = await boss.post('/api/admin/users', { email: 'ines@example.com', password, requireTotp: true });
  assert.equal(made.status, 201, made.text);
  const intruder = stack.customer();
  assert.deepEqual((await intruder.post('/api/auth/login', { email: 'ines@example.com', password })).json, { twoFactor: 'setup' });
  assert.equal((await boss.patch(`/api/admin/users/${made.json.id}`, { password: 'a-new-long-password' })).status, 200);
  assert.equal((await intruder.post('/api/auth/2fa/setup')).status, 401);
});

test('wrong codes are counted for the account, whatever the address', async () => {
  const zoe = await member('zoe@example.com');
  const key = (await zoe.post('/api/account/2fa/setup')).json.key;
  assert.equal((await zoe.post('/api/account/2fa/activate', { code: totp(key) })).status, 200);

  const guesser = stack.customer();
  assert.deepEqual((await guesser.post('/api/auth/login', { email: 'zoe@example.com', password })).json, { twoFactor: 'verify' });
  for (let i = 0; i < 5; i++) assert.equal((await guesser.post('/api/auth/2fa/verify', { code: '000000' })).status, 401);
  const right = await guesser.post('/api/auth/2fa/verify', { code: totp(key, 1) });
  assert.equal(right.status, 429, 'even the right code, after five wrong ones');
  assert.match(right.json.error, /Too many wrong codes/);
  assert.equal((await zoe.post('/api/account/2fa/recovery-codes', { code: totp(key, 1) })).status, 429, 'in a session of hers too');
});

test('signing out, a new password or a lost second factor end every session of the person', async () => {
  const lena = await member('lena@example.com');
  const copy = copyOf(lena);
  assert.equal((await copy.get('/api/auth/me')).status, 200);
  assert.equal((await lena.post('/api/auth/logout')).status, 204);
  assert.equal((await copy.get('/api/auth/me')).status, 401, 'the copy of a cookie does not outlive the sign-out');

  for (const change of [{ password: 'a-new-long-password' }, { removePasskeys: true }, { resetTotp: true }]) {
    const session = stack.customer();
    assert.equal((await session.post('/api/auth/login', { email: 'lena@example.com', password: change.password ? password : 'a-new-long-password' })).status, 200);
    assert.equal((await boss.patch(`/api/admin/users/${lena.userId}`, change)).status, 200);
    assert.equal((await session.get('/api/auth/me')).status, 401, JSON.stringify(Object.keys(change)));
  }

  // A session is its cookie: the same token in a header opens nothing.
  const session = stack.customer();
  await session.post('/api/auth/login', { email: 'lena@example.com', password: 'a-new-long-password' });
  const header = await fetch(`${stack.customerUrl}/api/auth/me`, { headers: { authorization: `Bearer ${session.cookies.get('panel_session')}` } });
  assert.equal(header.status, 401);
  assert.equal((await session.get('/api/auth/me')).status, 200);
});

test('many sign-ins at once are sent away and do not stop the panel', async () => {
  const tries = await Promise.all(Array.from({ length: 12 }, () => stack.customer().post('/api/auth/login', { email: 'lena@example.com', password: 'wrong-password-123' })));
  const answers = tries.map((r) => r.status);
  assert.ok(answers.includes(401), `some are checked: ${answers}`);
  assert.ok(answers.includes(429), `the ones that come while two are checked are sent away: ${answers}`);
  assert.equal((await stack.customer().post('/api/auth/login', { email: 'lena@example.com', password: 'a-new-long-password' })).status, 200);
});

test('a change is asked by a page of the panel itself, not by a site next door', async () => {
  const ask = (headers) => fetch(`${stack.customerUrl}/api/auth/logout`, { method: 'POST', headers }).then((r) => r.status);
  const host = new URL(stack.customerUrl).host;
  assert.equal(await ask({ 'sec-fetch-site': 'same-site', origin: `http://${host}` }), 403, 'a name under the same domain');
  assert.equal(await ask({ 'sec-fetch-site': 'cross-site' }), 403);
  assert.equal(await ask({ origin: 'https://status.example.net' }), 403, 'an old browser: only Origin');
  assert.equal(await ask({ origin: 'null' }), 403);
  for (const own of [{ 'sec-fetch-site': 'same-origin', origin: `http://${host}` }, { origin: `http://${host}` }, {}]) {
    assert.notEqual(await ask(own), 403, JSON.stringify(own));
  }
  // Reading is not a change: a link from elsewhere still opens the panel.
  assert.equal((await fetch(`${stack.customerUrl}/api/brand`, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 200);
});

test('a failed sign-in keeps what was typed only when it has the shape of an address', async () => {
  const db = new DatabaseSync(path.join(stack.dir, 'panel.db'));
  const kept = () => db.prepare("SELECT detail FROM audit_log WHERE action = 'login_failed' ORDER BY id DESC LIMIT 1").get().detail;
  await new Session(stack.customerUrl).post('/api/auth/login', { email: 'typo@example.com', password: 'x' });
  assert.equal(JSON.parse(kept()).email, 'typo@example.com');
  await new Session(stack.customerUrl).post('/api/auth/login', { email: 'My-Secret-Passw0rd', password: 'x' });
  assert.equal(kept(), null);
  db.close();
});
