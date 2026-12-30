// Single sign-on from end to end, with an identity provider of our own. Most people sign in this way, and the two
// routes between the panel and the provider run nowhere else in the tests.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startStack } from '../support/stack.mjs';

// The public addresses of the two servers. The tests reach them as a reverse proxy would, with X-Forwarded-*.
const PANEL = 'panel.example';
const ADMIN = 'admin.panel.example';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');

/** A provider that signs in whoever `claims` says, if the panel proves that it started the sign-in (PKCE). */
async function startProvider() {
  const idp = { claims: {}, challenge: null, nonce: null };
  const server = http.createServer(async (req, res) => {
    const json = (body, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const { pathname } = new URL(req.url, idp.url);
    if (pathname === '/.well-known/openid-configuration') {
      return json({
        issuer: idp.url, authorization_endpoint: `${idp.url}/authorize`, token_endpoint: `${idp.url}/token`, jwks_uri: `${idp.url}/keys`,
        response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
      });
    }
    if (pathname === '/keys') return json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] });
    if (pathname === '/token') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const verifier = new URLSearchParams(body).get('code_verifier') ?? '';
      if (crypto.createHash('sha256').update(verifier).digest('base64url') !== idp.challenge) return json({ error: 'invalid_grant' }, 400);
      const now = Math.floor(Date.now() / 1000);
      const signed = `${b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' })}.${b64({ iss: idp.url, aud: 'panel', iat: now, exp: now + 300, nonce: idp.nonce, ...idp.claims })}`;
      return json({ access_token: 'at', token_type: 'Bearer', id_token: `${signed}.${crypto.sign('RSA-SHA256', Buffer.from(signed), privateKey).toString('base64url')}` });
    }
    return json({ error: 'not_found' }, 404);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  idp.url = `http://127.0.0.1:${server.address().port}`;
  idp.close = () => new Promise((r) => server.close(r));
  return idp;
}

let idp;
let stack;
let db;

/** A browser, as far as cookies go. */
class Browser {
  constructor(url, host) { Object.assign(this, { url, host, cookies: new Map() }); }

  async get(address, { cookies = true } = {}) {
    const headers = { 'x-forwarded-proto': 'https', 'x-forwarded-host': this.host };
    if (cookies && this.cookies.size) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(this.url + address, { headers, redirect: 'manual' });
    for (const line of res.headers.getSetCookie()) {
      const [name, value] = line.split(';')[0].split('=');
      if (value) this.cookies.set(name, value); else this.cookies.delete(name);
    }
    return { status: res.status, to: res.headers.get('location'), text: await res.text() };
  }

  /** The whole way: to the provider, which signs `claims` in, and back. `change`: what the way back carries instead. */
  async signIn(claims, change = (query) => query) {
    const start = await this.get('/api/auth/oidc/start');
    assert.equal(start.status, 302, start.text);
    const asked = new URL(start.to).searchParams;
    assert.equal(asked.get('redirect_uri'), `https://${this.host}/api/auth/oidc/callback`);
    Object.assign(idp, { claims, challenge: asked.get('code_challenge'), nonce: asked.get('nonce') });
    const back = await this.get(`/api/auth/oidc/callback?${change(new URLSearchParams({ code: 'c', state: asked.get('state') }))}`);
    // The panel answers a page that goes on by itself: where to?
    return { ...back, next: /content="0;url=([^"]+)"/.exec(back.text)?.[1] };
  }
}
const customer = () => new Browser(stack.customerUrl, PANEL);
const lena = { sub: 'lena-1', email: 'lena@example.com', email_verified: true };
const logged = (action) => db.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE action = ?').get(action).n;

before(async () => {
  idp = await startProvider();
  stack = await startStack({ env: {
    OIDC_ENABLED: 'true', OIDC_ISSUER: idp.url, OIDC_CLIENT_ID: 'panel', OIDC_ALLOW_INSECURE_HTTP: 'true', OIDC_AUTO_CREATE: 'true',
    PANEL_PUBLIC_URL: `https://${PANEL}`, ADMIN_PUBLIC_URL: `https://${ADMIN}`,
  } });
  db = new DatabaseSync(path.join(stack.dir, 'panel.db'));
});
after(async () => { db?.close(); await stack?.stop(); await idp?.close(); });

test('the sign-in page offers it, and a sign-in started at another address moves to the public one', async () => {
  const options = JSON.parse((await customer().get('/api/auth/options')).text);
  assert.deepEqual(options.oidc, { enabled: true, label: 'Sign in with single sign-on', startUrl: `https://${PANEL}/api/auth/oidc/start` });
  const elsewhere = await new Browser(stack.customerUrl, 'other.example').get('/api/auth/oidc/start');
  assert.equal(elsewhere.status, 302);
  assert.equal(elsewhere.to, `https://${PANEL}/api/auth/oidc/start`);
});

test('a new person signs in at the provider and has an account and a session', async () => {
  const browser = customer();
  const back = await browser.signIn(lena);
  assert.equal(back.status, 200);
  assert.equal(back.next, '/');
  assert.deepEqual([...browser.cookies.keys()], ['panel_session'], 'the cookie of the way there is gone');
  const me = JSON.parse((await browser.get('/api/auth/me')).text);
  assert.equal(me.email, 'lena@example.com');
  assert.equal(me.isAdmin, false);
  assert.equal(db.prepare('SELECT oidc_subject FROM users WHERE id = ?').get(me.id).oidc_subject, 'lena-1');
  assert.equal(logged('sso_account_created'), 1);
  assert.deepEqual(JSON.parse(db.prepare("SELECT detail FROM audit_log WHERE action = 'login' AND user_id = ?").get(me.id).detail), { sso: true, idpMfa: false });

  // The second time the account is known by what the provider calls the person, whatever the address says.
  assert.equal((await customer().signIn({ ...lena, email: 'renamed@example.com' })).next, '/');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users WHERE is_admin = 0').get().n, 1);
});

test('a way back that the panel did not start gives no session', async () => {
  // Another browser: it has no cookie of the way there.
  const browser = customer();
  const start = await browser.get('/api/auth/oidc/start');
  const state = new URL(start.to).searchParams.get('state');
  const other = await browser.get(`/api/auth/oidc/callback?code=c&state=${state}`, { cookies: false });
  assert.match(other.text, /content="0;url=\/\?sso_error=expired"/);

  // An answer for another sign-in, a refusal of the person at the provider, a provider that the panel cannot prove itself to.
  assert.equal((await customer().signIn(lena, () => 'code=c&state=another')).next, '/?sso_error=failed');
  assert.equal((await customer().signIn(lena, () => 'error=access_denied')).next, '/?sso_error=denied');
  const forged = customer();
  const way = await forged.get('/api/auth/oidc/start');
  Object.assign(idp, { claims: lena, challenge: 'not-the-one-of-the-panel' });
  assert.match((await forged.get(`/api/auth/oidc/callback?code=c&state=${new URL(way.to).searchParams.get('state')}`)).text, /sso_error=failed/);
  assert.equal(forged.cookies.size, 0);
  assert.equal(logged('sso_login_failed'), 4);
});

test('an address that the provider did not confirm, and a person who is not an admin on the administration', async () => {
  assert.equal((await customer().signIn({ sub: 'tom-1', email: 'tom@example.com', email_verified: false })).next, '/?sso_error=email_unverified');
  const admin = new Browser(stack.adminUrl, ADMIN);
  assert.equal((await admin.signIn(lena)).next, '/?sso_error=not_admin');
  assert.equal(admin.cookies.size, 0);
  assert.equal((await admin.get('/api/auth/me')).status, 401);
});

test('the second factor of the panel comes after the provider, and there is no session before it', async () => {
  db.exec("UPDATE users SET totp_required = 1 WHERE oidc_subject = 'lena-1'");
  const browser = customer();
  assert.equal((await browser.signIn(lena)).next, '/?sso=2fa');
  assert.deepEqual([...browser.cookies.keys()], ['panel_session_2fa']);
  assert.equal((await browser.get('/api/auth/me')).status, 401);
  assert.deepEqual(JSON.parse((await browser.get('/api/auth/2fa/pending')).text), { stage: 'setup', email: 'lena@example.com' });
  // The provider says that it asked two factors itself: the panel takes its word.
  const trusted = customer();
  assert.equal((await trusted.signIn({ ...lena, amr: ['pwd', 'otp'] })).next, '/');
  assert.deepEqual([...trusted.cookies.keys()], ['panel_session']);
  // She has a passkey and no codes: the provider alone does not set codes up next to it.
  db.prepare("INSERT INTO passkeys (id, user_id, rp_id, public_key, counter, name) SELECT 'k1', id, ?, 'x', 0, 'Key' FROM users WHERE oidc_subject = 'lena-1'").run(PANEL);
  const alone = customer();
  assert.equal((await alone.signIn(lena)).next, '/?sso_error=passkey');
  assert.deepEqual([...alone.cookies.keys()], []);
  db.exec('DELETE FROM passkeys');
});
