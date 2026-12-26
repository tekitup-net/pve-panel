// TekitUp: ADMIN_REQUIRE_2FA, for admin pages that are on the Internet
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStack, ADMIN } from '../support/stack.mjs';

let stack;
before(async () => { stack = await startStack({ env: { ADMIN_REQUIRE_2FA: 'true' } }); });
after(async () => { await stack?.stop(); });

test('an admin without a second factor gets no session before they set one up', async () => {
  const admin = stack.admin();
  assert.deepEqual((await admin.post('/api/auth/login', ADMIN)).json, { twoFactor: 'setup' });
  assert.equal((await admin.get('/api/auth/me')).status, 401);
  assert.equal((await admin.get('/api/admin/users')).status, 401);
  assert.equal((await admin.post('/api/auth/login', { ...ADMIN, password: 'wrong-password-123' })).status, 401);
});
