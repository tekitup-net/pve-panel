import '../support/unit-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, purgeAudit } from '../../src/db.js';

test('TekitUp: the audit log forgets where a connection came from after one year, and the line after five', () => {
  const add = db.prepare("INSERT INTO audit_log (action, detail, ip, created_at) VALUES (?, ?, '203.0.113.7', datetime('now', ?))");
  add.run('login', null, '-11 months');
  add.run('login', null, '-13 months');
  add.run('admin_user_delete', '{"email":"gone@example.com"}', '-59 months');
  add.run('admin_user_delete', '{"email":"long-gone@example.com"}', '-61 months');
  purgeAudit();
  assert.deepEqual(db.prepare('SELECT action, detail, ip FROM audit_log ORDER BY id').all().map((line) => ({ ...line })), [
    { action: 'login', detail: null, ip: '203.0.113.7' },
    { action: 'login', detail: null, ip: null },
    { action: 'admin_user_delete', detail: '{"email":"gone@example.com"}', ip: null },
  ]);
});
