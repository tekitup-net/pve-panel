// The four tools of the command line, as "npm run" starts them: from dist/scripts, on the database of the panel.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { startMockPve } from '../support/mock-pve.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let mock;
let dir;
before(async () => { mock = await startMockPve(); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pve-panel-scripts-')); });
after(async () => { await mock?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// Not spawnSync: the fake Proxmox lives in this process and must answer meanwhile.
const run = (script, ...args) => new Promise((done) => {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', `dist/scripts/${script}.js`, ...args], {
    cwd: root,
    env: {
      PATH: process.env.PATH, DOTENV_CONFIG_PATH: path.join(dir, 'no-such.env'), JWT_SECRET: 'x'.repeat(40), PVE_URL: mock.url,
      PVE_TOKEN_ID: 'panel@pve!panel', PVE_TOKEN_SECRET: 'x', DB_PATH: path.join(dir, 'panel.db'), UPDATE_CHECK: 'false',
    },
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('exit', (code) => done({ code, out }));
});

test('create an account, give it a server, remove its second factor, copy the database', async () => {
  assert.match((await run('create-user', 'lena@example.com', 'short')).out, /at least 12 characters/);
  assert.match((await run('create-user', 'lena@example.com', 'a-long-enough-password', '--require-2fa')).out, /Created customer lena@example.com \(id 1\)/);
  const again = await run('create-user', 'lena@example.com', 'a-long-enough-password');
  assert.deepEqual([again.code, again.out.trim()], [1, 'lena@example.com already exists']);

  assert.equal((await run('assign-vm', '101', 'nobody@example.com')).code, 1);
  assert.match((await run('assign-vm', '101', 'lena@example.com', 'My server')).out, /Assigned qemu 101 \(web01, node pve1\) to lena@example.com/);

  assert.match((await run('reset-2fa', 'lena@example.com')).out, /removed for lena@example.com\. It is required for this account/);

  const copy = path.join(dir, 'copy.db');
  assert.match((await run('backup-db', copy)).out, /Backup written to/);
  assert.match((await run('backup-db', copy)).out, /already exists/);
  const db = new DatabaseSync(copy);
  assert.deepEqual({ ...db.prepare('SELECT user_id, type, label FROM vms WHERE vmid = 101').get() }, { user_id: 1, type: 'qemu', label: 'My server' });
  assert.equal(db.prepare("SELECT ip FROM audit_log WHERE action = 'cli_twofa_reset'").get().ip, 'cli');
  db.close();
});
