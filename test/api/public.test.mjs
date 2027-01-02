// A route written with NestJS asks for a session unless its method says @Public() (src/common/session.guard.ts).
// Here is the list of the routes that say so: a route that becomes public is a line to add here, on purpose.
// Every other route answers 401 without a session, on both servers.
import '../support/unit-env.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStack } from '../support/stack.mjs';

// Everything on, so that every controller is in its application.
Object.assign(process.env, {
  OIDC_ENABLED: 'true', OIDC_ISSUER: 'https://idp.example', OIDC_CLIENT_ID: 'panel',
  PANEL_PUBLIC_URL: 'https://panel.example', ADMIN_PUBLIC_URL: 'https://admin.panel.example',
  SITES_DOMAIN: 'app.example', PORTS_HOST: '203.0.113.70',
});
const { CustomerModule, AdminModule } = await import('../../dist/app.module.js');

// Signing in, on both servers.
const SIGN_IN = [
  'POST /api/auth/login', 'POST /api/auth/2fa/verify', 'POST /api/auth/2fa/setup', 'POST /api/auth/2fa/activate',
  'GET /api/auth/options', 'GET /api/auth/2fa/pending', 'POST /api/auth/passkey/options', 'POST /api/auth/passkey/verify',
  'POST /api/auth/logout', 'GET /api/auth/oidc/start', 'GET /api/auth/oidc/callback',
];
// The link of an invitation, and what machines of ours ask: they are known by their address.
const CUSTOMER_ONLY = [
  'POST /api/invite/check', 'POST /api/invite/accept',
  'GET /api/gateway/sites', 'GET /api/gateway/ports', 'GET /api/runner/config', 'POST /api/runner/state',
];

const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];

/** Every route of an application, as NestJS knows them: { route: "GET /api/…", open }. */
function routes(module) {
  const found = [];
  const walk = (m) => {
    const type = m.module ?? m;
    for (const part of [...(Reflect.getMetadata('imports', type) ?? []), ...(m.imports ?? [])]) walk(part);
    for (const controller of [...(Reflect.getMetadata('controllers', type) ?? []), ...(m.controllers ?? [])]) {
      for (const name of Object.getOwnPropertyNames(controller.prototype)) {
        const handler = controller.prototype[name];
        const method = Reflect.getMetadata('method', handler);
        if (method === undefined) continue;
        const address = `/${Reflect.getMetadata('path', controller)}/${Reflect.getMetadata('path', handler)}`.replace(/\/+/g, '/').replace(/\/$/, '');
        found.push({ route: `${METHODS[method]} ${address}`, open: !!Reflect.getMetadata('public', handler) });
      }
    }
  };
  walk(module);
  return found;
}
const open = (module) => routes(module).filter((r) => r.open).map((r) => r.route).sort();
const closed = (module) => routes(module).filter((r) => !r.open).map((r) => r.route);

let stack;
before(async () => { stack = await startStack({ env: { SITES_DOMAIN: 'app.example', PORTS_HOST: '203.0.113.70' } }); });
after(() => stack?.stop());

test('the routes that answer without a session are these, and no other', () => {
  assert.deepEqual(open(CustomerModule), [...SIGN_IN, ...CUSTOMER_ONLY].sort());
  assert.deepEqual(open(AdminModule), [...SIGN_IN].sort());
  assert.ok(closed(CustomerModule).includes('GET /api/auth/me') && closed(AdminModule).includes('GET /api/admin/tickets'), 'the list is read from the modules');
});

test('every other route asks for a session, on both servers', async () => {
  for (const [module, url] of [[CustomerModule, stack.customerUrl], [AdminModule, stack.adminUrl]]) {
    const asked = closed(module);
    assert.ok(asked.length > 10, `${asked.length} routes`);
    for (const route of asked) {
      const [method, address] = route.split(' ');
      const body = method === 'GET' || method === 'DELETE' ? undefined : '{}';
      const res = await fetch(url + address.replace(/:\w+/g, '1'), { method, body, headers: body ? { 'content-type': 'application/json' } : {} });
      // Fastify reads the body before anything else, as it always did: a body that the route does not accept is 400.
      const refused = body ? [400, 401] : [401];
      assert.ok(refused.includes(res.status), `${route} without a session: ${res.status}`);
      if (res.status === 401) assert.deepEqual(await res.json(), { error: 'Sign in to continue' });
    }
  }
});

// In production every file is dated 1970 (Nix store): with an ETag or a date, a browser kept the page of the old version.
test('a browser never keeps the page, and keeps for good the files named after their content', async () => {
  for (const url of [stack.customerUrl, stack.adminUrl]) {
    const page = await fetch(`${url}/`, { headers: { 'if-none-match': 'W/"cd1-3e8"', 'if-modified-since': new Date().toUTCString() } });
    assert.deepEqual([page.status, page.headers.get('cache-control'), page.headers.get('etag'), page.headers.get('last-modified')], [200, 'no-cache', null, null]);
    const [script] = (await page.text()).match(/\/assets\/[\w.-]+\.js/);
    const file = await fetch(url + script);
    assert.deepEqual([file.status, file.headers.get('cache-control'), file.headers.get('etag')], [200, 'public, max-age=31536000, immutable', null]);
  }
  assert.equal((await fetch(`${stack.customerUrl}/runner-setup.sh`)).headers.get('cache-control'), 'no-cache', 'the script of a runner too');
});
