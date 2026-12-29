import '../support/unit-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../../dist/db.js';
import { idpUsedMfa, resolveAccount, secondStep } from '../../dist/oidc.js';
import { config } from '../../dist/config.js';

const ISS = 'https://id.example.com';
const addUser = (email, isAdmin = 0) => Number(db.prepare(
  "INSERT INTO users (email, password_hash, is_admin) VALUES (?, 'x', ?)").run(email, isAdmin).lastInsertRowid);

test('multi-factor rule (amr): mfa, two methods or a hardware key', () => {
  assert.equal(idpUsedMfa({ amr: ['pwd'] }), false);
  assert.equal(idpUsedMfa({ amr: ['otp'] }), false);
  assert.equal(idpUsedMfa({ amr: [] }), false);
  assert.equal(idpUsedMfa({}), false);
  assert.equal(idpUsedMfa({ amr: ['pwd', 'mfa'] }), true);
  assert.equal(idpUsedMfa({ amr: ['pwd', 'otp'] }), true);
  assert.equal(idpUsedMfa({ amr: ['hwk'] }), true);
});

test('first sign-in links by verified email, later ones by issuer + subject', () => {
  const id = addUser('lena@example.com');
  const first = resolveAccount({ iss: ISS, sub: 'sub-lena', email: 'Lena@Example.com', email_verified: true }, { adminOnly: false });
  assert.equal(first.user.id, id);
  assert.equal(first.linked, true);
  // email changed at the provider: the stable link still finds the account
  const again = resolveAccount({ iss: ISS, sub: 'sub-lena', email: 'lena.new@example.com', email_verified: true }, { adminOnly: false });
  assert.equal(again.user.id, id);
  assert.equal(again.linked, false);
});

test('refuses unverified email, unknown users, other identities and non-admins on the admin port', () => {
  addUser('bob@example.com');
  assert.throws(() => resolveAccount({ iss: ISS, sub: 'b1', email: 'bob@example.com', email_verified: false }, { adminOnly: false }),
    (e) => e.code === 'email_unverified');
  assert.throws(() => resolveAccount({ iss: ISS, sub: 'x', email: 'nobody@example.com', email_verified: true }, { adminOnly: false }),
    (e) => e.code === 'not_found');
  resolveAccount({ iss: ISS, sub: 'b1', email: 'bob@example.com', email_verified: true }, { adminOnly: false });
  assert.throws(() => resolveAccount({ iss: ISS, sub: 'someone-else', email: 'bob@example.com', email_verified: true }, { adminOnly: false }),
    (e) => e.code === 'linked_other');
  assert.throws(() => resolveAccount({ iss: ISS, sub: 'b1', email: 'bob@example.com', email_verified: true }, { adminOnly: true }),
    (e) => e.code === 'not_admin');
});

// TekitUp
test('with ADMIN_REQUIRE_2FA an admin gives the code of the panel after the provider, whatever its factors', () => {
  const mfa = { amr: ['mfa'] };
  const [none, required, enabled] = [{}, { totp_required: 1 }, { totp_enabled: 1, totp_required: 1 }];
  // Without the setting, as before: the factors of the provider are enough, and nothing is asked of an account that has no code.
  assert.deepEqual([none, required, enabled].map((u) => secondStep(u, {}, { adminOnly: true })), [null, 'setup', 'verify']);
  assert.deepEqual([none, required, enabled].map((u) => secondStep(u, mfa, { adminOnly: true })), [null, null, null]);
  config.auth.adminTotp = true;
  try {
    assert.deepEqual([none, required, enabled].map((u) => secondStep(u, mfa, { adminOnly: true })), ['setup', 'setup', 'verify']);
    assert.deepEqual([none, required, enabled].map((u) => secondStep(u, mfa, { adminOnly: false })), [null, null, null], 'students as before');
  } finally {
    config.auth.adminTotp = false;
  }
});

test('an admin who is a student too signs in on the customer port with the provider, and keeps their account', () => {
  const id = addUser('both@example.com', 1);
  const claims = { iss: ISS, sub: 'both1', email: 'both@example.com', email_verified: true };
  assert.equal(resolveAccount(claims, { adminOnly: false }).user.id, id);
  assert.equal(resolveAccount(claims, { adminOnly: true }).user.id, id);
});
