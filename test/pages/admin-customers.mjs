// The Servers and Customers tabs of the administration, with the dialogs Limits, Sign-in and Delete, in a real browser, with screenshots.
// Each line of the output is one check.
// PW_CHROMIUM_PATH=/path/to/chromium node test/pages/admin-customers.mjs [DIRECTORY_OF_THE_SCREENSHOTS]
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { startStack, ADMIN, waitFor } from '../support/stack.mjs';
const out = process.argv[2] ?? mkdtempSync(`${tmpdir()}/pages-`);
const ok = (n, v, x = '') => { console.log(v ? 'OK   ' : 'FAIL ', n, x); if (!v) process.exitCode = 1; };
const st = await startStack({ mail: true, env: { PANEL_NAME: 'TekitUp' } });
const LENA = 'lena@epitech.example';
const c = await st.customerWith(LENA);
const a = await st.adminSession();
const db = new DatabaseSync(st.dir + '/panel.db');
const b = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH, args: ['--no-sandbox'] });
const errs = [];
const asked = []; // what the page asks the API
const mail = (password) => a.put('/api/admin/settings/email', { host: '127.0.0.1', port: st.smtp.port, security: 'none', username: 'panel', password,
  fromName: 'TekitUp', fromAddress: 'panel@example.com', panelUrl: st.customerUrl });
const guest = (vmid, more) => st.mock.vms.set(vmid, { vmid, node: 'pve1', type: 'qemu', name: `vm${vmid}`, pool: 'customers', status: 'stopped', maxcpu: 1, maxmem: 2 ** 30, maxdisk: 10 * 2 ** 30, cfg: { cores: 1, memory: 1024 }, ...more });
try {
  const context = await b.newContext({ viewport: { width: 1400, height: 900 }, colorScheme: 'light' });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const ad = await context.newPage();
  ad.setDefaultTimeout(14000); ad.on('pageerror', (e) => errs.push(String(e))); ad.on('request', (r) => asked.push(`${r.method()} ${new URL(r.url()).pathname}${new URL(r.url()).search}`));
  const shot = (n) => ad.screenshot({ path: `${out}/${n}.png`, fullPage: true });
  const tab = (name) => ad.click(`[data-admin-tab="${name}"]`);
  const text = async (sel) => (await ad.locator(sel).innerText()).replace(/\s+/g, ' ').trim();
  // A toast with exactly these words; it is taken away, so that the same words can be waited for again.
  const toasted = (words, kind = '') => ad.waitForFunction(([w, k]) => {
    const t = [...document.querySelectorAll('#toasts .toast')].find((x) => x.textContent === w && (!k || x.classList.contains(k)));
    t?.remove(); return !!t;
  }, [words, kind]);
  const since = (from, start) => asked.slice(from).filter((r) => r.startsWith(start)).length;
  // The day an account was made, as the browser writes it: the database keeps UTC.
  const dayOf = (email) => ad.evaluate((t) => new Date(`${t.replace(' ', 'T')}Z`).toLocaleDateString(), db.prepare('SELECT created_at FROM users WHERE email = ?').get(email).created_at);
  const servers = async () => { await tab('servers'); await ad.waitForSelector('#vm-rows tr'); };
  const customers = async () => { await tab('users'); await ad.waitForSelector('#user-form'); };
  const again = async () => { await customers(); await servers(); };
  const row = (vmid) => `#vm-rows tr[data-vmid="${vmid}"]`;
  const act = (vmid, action) => `${row(vmid)} [data-server-action="${action}"]`;
  const confirmSays = async () => { await ad.waitForSelector('#confirm[open]'); return [await ad.textContent('#confirm-text'), await ad.textContent('#confirm-ok')]; };
  const same = (got, want) => JSON.stringify(got) === JSON.stringify(want);
  await ad.goto(st.adminUrl); await ad.fill('[name=email]', ADMIN.email); await ad.fill('[name=password]', ADMIN.password); await ad.keyboard.press('Enter');

  // ---- Servers: the list
  await ad.waitForSelector('#vm-rows tr');
  ok('servers: the tab that opens first, with every machine that is not a template, by number', await ad.getAttribute('[data-admin-tab="servers"]', 'aria-selected') === 'true'
    && await ad.locator('#vm-rows tr').evaluateAll((rows) => rows.map((r) => r.dataset.vmid).join()) === '101,102,150'
    && await ad.textContent('#vm-summary') === '3 servers in the cluster, 0 assigned to customers.', await ad.textContent('#vm-summary'));
  ok('servers: number, name and node', await text(`${row(101)} td:nth-child(1)`) === '101' && await text(`${row(101)} td:nth-child(2)`) === 'web01' && await text(`${row(101)} td:nth-child(3)`) === 'pve1');
  ok('servers: a light says which ones run', await ad.locator(`${row(102)} .led.running`).count() === 1 && await ad.getAttribute(`${row(102)} .led`, 'title') === 'running'
    && await ad.locator(`${row(101)} .led.running`).count() === 0 && await ad.getAttribute(`${row(101)} .led`, 'title') === 'stopped');
  ok('servers: nobody has it: the customers to choose from, no name to give, no button', await ad.inputValue(`${row(101)} [data-owner]`) === ''
    && same(await ad.locator(`${row(101)} [data-owner] option`).allInnerTexts(), ['Not assigned', ADMIN.email, LENA])
    && await ad.locator(`${row(101)} [data-label]`).isDisabled() && await ad.getAttribute(`${row(101)} [data-label]`, 'placeholder') === 'web01'
    && await ad.locator(`${row(101)} td.actions button`).count() === 0);
  await shot('servers');

  // ---- Servers: the filter
  await ad.click('#vm-filter'); await ad.keyboard.type('WEB', { delay: 40 });
  ok('servers: the filter reads the name, whatever the case, and keeps the focus', await ad.locator('#vm-rows tr').count() === 1 && await ad.locator(row(101)).count() === 1
    && await ad.evaluate(() => document.activeElement.id) === 'vm-filter' && await ad.textContent('#vm-summary') === '3 servers in the cluster, 0 assigned to customers.');
  await ad.fill('#vm-filter', '15'); ok('servers: the filter reads the number', await ad.locator('#vm-rows tr').count() === 1 && await ad.locator(row(150)).count() === 1);
  await ad.fill('#vm-filter', 'nothing'); ok('servers: nothing matches', await text('#vm-rows') === 'No servers match “nothing”.');
  await again(); ok('servers: the filter is still there after another tab', await ad.inputValue('#vm-filter') === 'nothing' && await text('#vm-rows') === 'No servers match “nothing”.');
  await ad.fill('#vm-filter', '');

  // ---- Servers: give one to a person, name it
  await ad.selectOption(`${row(101)} [data-owner]`, { label: LENA }); await toasted(`Server 101 assigned to ${LENA}`);
  ok('servers: given to a person at once', db.prepare('SELECT user_id FROM vms WHERE vmid = 101').get()?.user_id === c.userId && await ad.inputValue(`${row(101)} [data-owner]`) === String(c.userId)
    && await ad.textContent('#vm-summary') === '3 servers in the cluster, 1 assigned to customers.' && await ad.locator(`${row(101)} [data-label]`).isEnabled());
  await again();
  ok('servers: a stopped server can start, be suspended or deleted, nothing else', await ad.locator(act(101, 'start')).isEnabled() && await ad.locator(act(101, 'shutdown')).isDisabled()
    && await ad.locator(act(101, 'reboot')).isDisabled() && await ad.locator(act(101, 'stop')).isDisabled() && await ad.locator(act(101, 'suspend')).isEnabled() && await ad.locator(act(101, 'delete')).isEnabled());
  ok('servers: each button says what it does, for a screen reader too', await ad.getAttribute(act(101, 'start'), 'title') === 'Start' && await ad.getAttribute(act(101, 'start'), 'aria-label') === 'Start web01'
    && await ad.getAttribute(act(101, 'shutdown'), 'title') === 'Shut down' && await ad.getAttribute(act(101, 'reboot'), 'title') === 'Restart' && await ad.getAttribute(act(101, 'stop'), 'title') === 'Force stop'
    && await ad.getAttribute(act(101, 'suspend'), 'title') === 'Suspend' && await ad.getAttribute(act(101, 'delete'), 'title') === 'Delete server'
    && await ad.locator(`${act(101, 'suspend')}.danger, ${act(101, 'delete')}.danger`).count() === 2 && await ad.locator(`${act(101, 'start')} svg`).count() === 1);
  await ad.fill(`${row(101)} [data-label]`, 'Blog <b>of lena</b>'); await ad.keyboard.press('Enter'); await toasted('Name saved');
  ok('servers: the name shown to the customer, saved with Enter, as typed', db.prepare('SELECT label FROM vms WHERE vmid = 101').get().label === 'Blog <b>of lena</b>'
    && await ad.inputValue(`${row(101)} [data-label]`) === 'Blog <b>of lena</b>' && await ad.locator(`${row(101)} b`).count() === 0);
  await ad.fill('#vm-filter', 'blog <B>'); ok('servers: the filter reads the name shown to the customer', await ad.locator('#vm-rows tr').count() === 1 && await ad.locator(row(101)).count() === 1);
  await ad.fill('#vm-filter', '');
  await ad.fill(`${row(101)} [data-label]`, ''); await ad.locator(`${row(101)} [data-label]`).blur(); await toasted('Name saved');
  ok('servers: the name taken away by leaving the field', db.prepare('SELECT label, user_id FROM vms WHERE vmid = 101').get().label === null && await ad.inputValue(`${row(101)} [data-label]`) === '');

  // ---- Servers: the machine of a CI runner, a container
  db.prepare("INSERT INTO runners (user_id, forge, url, vmid, state) VALUES (?, 'github', 'https://github.com/lena/app', 102, 'online')").run(c.userId);
  st.mock.vms.set(104, { vmid: 104, node: 'pve1', type: 'lxc', name: 'proxy', status: 'running', maxcpu: 1, maxmem: 2 ** 29, maxdisk: 8 * 2 ** 30, cfg: {} });
  await again(); await ad.waitForSelector(`${row(102)} .tag`);
  ok('servers: the machine of a CI runner says whose it is, and cannot be given', await text(`${row(102)} .tag`) === `CI runner of ${LENA}` && await ad.getAttribute(`${row(102)} .tag`, 'title') === 'https://github.com/lena/app'
    && await ad.locator(`${row(102)} [data-owner]`).isDisabled() && await ad.locator(`${row(102)} td.actions button`).count() === 0);
  ok('servers: a container is marked', await text(`${row(104)} .tag`) === 'container');
  await ad.fill('#vm-filter', 'LENA@'); ok('servers: the filter reads the customer, of a server and of a runner', await ad.locator('#vm-rows tr').evaluateAll((rows) => rows.map((r) => r.dataset.vmid).join()) === '101,102');
  await ad.fill('#vm-filter', ''); st.mock.vms.delete(104);

  // ---- Servers: start, shut down, restart, force stop
  let from = asked.length;
  await ad.click(act(101, 'start')); await toasted('Starting web01…');
  ok('servers: Start asks no question', await ad.locator('#confirm[open]').count() === 0);
  await toasted('web01 started'); await ad.waitForSelector(`${row(101)} .led.running`);
  ok('servers: started, and the buttons follow', since(from, 'GET /api/admin/tasks/') >= 1 && await ad.locator(act(101, 'start')).isDisabled() && await ad.locator(act(101, 'shutdown')).isEnabled()
    && await ad.locator(act(101, 'reboot')).isEnabled() && await ad.locator(act(101, 'stop')).isEnabled());
  from = asked.length; await ad.click(act(101, 'shutdown'));
  ok('servers: Shut down asks first, with the customer it touches', same(await confirmSays(), [`Shut down web01? The customer ${LENA} is affected.`, 'Shut down']));
  await ad.click('#confirm [value=cancel]'); await ad.waitForTimeout(300); ok('servers: Cancel does nothing', since(from, 'POST /api/admin/vms/101/power') === 0);
  await ad.click(act(101, 'shutdown')); await ad.click('#confirm-ok'); await toasted('Shutting down web01…'); await toasted('web01 shut down');
  await ad.waitForSelector(`${row(101)} .led:not(.running)`); ok('servers: shut down', st.mock.vms.get(101).status === 'stopped' && await ad.locator(act(101, 'start')).isEnabled());
  await ad.click(act(101, 'start')); await toasted('web01 started'); await ad.waitForSelector(`${row(101)} .led.running`);
  await ad.click(act(101, 'reboot'));
  ok('servers: Restart asks first', same(await confirmSays(), [`Restart web01? The customer ${LENA} is affected.`, 'Restart']));
  await ad.click('#confirm-ok'); await toasted('Restarting web01…'); await toasted('web01 restarted'); ok('servers: restarted', st.mock.vms.get(101).status === 'running');
  await ad.waitForSelector(`${act(101, 'stop')}:not([disabled])`); await ad.click(act(101, 'stop'));
  ok('servers: Force stop asks first, and says what can be lost', same(await confirmSays(), [`Force stop web01? This cuts power immediately; unsaved data in the server may be lost. The customer ${LENA} is affected.`, 'Force stop']));
  await ad.click('#confirm-ok'); await toasted('Stopping web01…'); await toasted('web01 stopped'); await ad.waitForSelector(`${row(101)} .led:not(.running)`);
  ok('servers: stopped', st.mock.vms.get(101).status === 'stopped');

  // ---- Servers: what a server in the making, failed or being deleted shows
  db.exec("UPDATE vms SET state = 'creating' WHERE vmid = 101");
  await ad.click(act(101, 'start')); await toasted('Wait until the current operation has finished', 'error');
  ok('servers: a refusal of the panel is said, and nothing changes', st.mock.vms.get(101).status === 'stopped' && await ad.locator(act(101, 'start')).isEnabled());
  await again();
  ok('servers: being created: only Suspend is left', await text(`${row(101)} .tag`) === 'being created' && await ad.locator(`${row(101)} td.actions button:not([disabled])`).evaluateAll((l) => l.map((x) => x.dataset.serverAction).filter((x) => x !== 'expiry').join()) === 'suspend');
  db.exec("UPDATE vms SET state = 'deleting' WHERE vmid = 101"); await again();
  ok('servers: being deleted', await text(`${row(101)} .tag`) === 'being deleted' && await ad.locator(act(101, 'delete')).isDisabled());
  db.exec("UPDATE vms SET state = 'failed', error = 'Deleting failed: the disk is <b>busy</b>' WHERE vmid = 101"); await again();
  ok('servers: a deletion that failed says why, and can be asked again', await text(`${row(101)} .tag.warn`) === 'deleting failed' && await ad.getAttribute(`${row(101)} .tag.warn`, 'title') === 'Deleting failed: the disk is <b>busy</b>'
    && await ad.locator(act(101, 'delete')).isEnabled() && await ad.locator(act(101, 'start')).isDisabled());
  db.exec("UPDATE vms SET error = 'the clone was refused' WHERE vmid = 101"); await again();
  ok('servers: a making that failed says why', await text(`${row(101)} .tag.warn`) === 'setup failed' && await ad.getAttribute(`${row(101)} .tag.warn`, 'title') === 'the clone was refused');
  db.exec("UPDATE vms SET state = 'ready', error = NULL WHERE vmid = 101"); await again();

  // ---- Servers: suspend, lift
  await ad.click(act(101, 'suspend'));
  ok('servers: Suspend asks first', same(await confirmSays(), [`Suspend web01? It is stopped at once. ${LENA} can do nothing with it and gets no other server. What they asked for it is cancelled.`, 'Suspend']));
  await ad.click('#confirm [value=cancel]'); await ad.waitForTimeout(300); ok('servers: Cancel suspends nothing', db.prepare('SELECT suspended FROM vms WHERE vmid = 101').get().suspended === 0);
  await ad.click(act(101, 'suspend')); await ad.click('#confirm-ok'); await toasted('web01 suspended'); await ad.waitForSelector(`${row(101)} .tag.warn`);
  ok('servers: suspended: marked, and the button now lifts', db.prepare('SELECT suspended FROM vms WHERE vmid = 101').get().suspended === 1 && await text(`${row(101)} .tag.warn`) === 'suspended'
    && await ad.getAttribute(act(101, 'suspend'), 'title') === 'Lift suspension' && await ad.locator(`${act(101, 'suspend')}.danger`).count() === 0);
  await shot('servers-suspended');
  await ad.click(act(101, 'suspend'));
  ok('servers: Lift suspension asks first, and recalls the tag of Proxmox', same(await confirmSays(), [`Lift the suspension of web01? ${LENA} gets it back only once you have also removed the tag "seizure" in Proxmox.`, 'Lift suspension']));
  await ad.click('#confirm-ok'); await toasted('Now remove the tag "seizure" of web01 in Proxmox'); await ad.waitForSelector(`${row(101)} .tag.warn`, { state: 'detached' });
  ok('servers: lifted', db.prepare('SELECT suspended FROM vms WHERE vmid = 101').get().suspended === 0 && await ad.getAttribute(act(101, 'suspend'), 'title') === 'Suspend');
  st.mock.vms.get(101).tags = 'seizure'; await again();
  ok('servers: the tag "seizure" of Proxmox alone marks it too', await text(`${row(101)} .tag.warn`) === 'suspended' && await ad.getAttribute(act(101, 'suspend'), 'title') === 'Suspend');
  st.mock.vms.get(101).tags = ''; await again();

  // ---- Servers: delete
  from = asked.length; await ad.click(act(101, 'delete')); await ad.waitForSelector('#prompt[open]');
  ok('servers: Delete asks for the number of the server', await ad.textContent('#prompt-text') === `Type 101 to delete “web01” of ${LENA}` && await ad.textContent('#prompt-ok') === 'Delete server'
    && await ad.textContent('#prompt-hint') === 'The server is stopped if needed and deleted with its disks and snapshots. The customer loses it immediately.' && await ad.locator('#prompt-ok.danger').count() === 1);
  await ad.fill('#prompt-input', '100'); await ad.click('#prompt-ok'); await ad.waitForTimeout(300);
  ok('servers: another number deletes nothing', await ad.locator('#prompt[open]').count() === 1 && since(from, 'DELETE ') === 0);
  await ad.fill('#prompt-input', '101'); await ad.click('#prompt-ok'); await toasted('Deleting web01');
  ok('servers: the deletion is asked, the panel deletes nothing itself', db.prepare('SELECT remove FROM vms WHERE vmid = 101').get().remove === 1 && st.mock.vms.has(101));
  db.exec('UPDATE vms SET remove = 0 WHERE vmid = 101'); st.mock.vms.get(101).status = 'running';
  await ad.click(act(101, 'delete')); await ad.fill('#prompt-input', '101'); await ad.click('#prompt-ok'); await toasted('Shut down the server before deleting it', 'error');
  ok('servers: a running server is not deleted', db.prepare('SELECT remove FROM vms WHERE vmid = 101').get().remove === 0);
  st.mock.vms.get(101).status = 'stopped';

  // ---- Servers: take one back, one that Proxmox no longer has, a customer who is gone
  await ad.selectOption(`${row(101)} [data-owner]`, ''); await toasted('Server 101 unassigned');
  ok('servers: taken back', !db.prepare('SELECT 1 FROM vms WHERE vmid = 101').get() && await ad.locator(`${row(101)} [data-label]`).isDisabled() && await ad.locator(`${row(101)} td.actions button`).count() === 0
    && await ad.textContent('#vm-summary') === '3 servers in the cluster, 0 assigned to customers.');
  guest(103); await a.put('/api/admin/vms/103', { userId: c.userId }); st.mock.vms.delete(103); await again();
  ok('servers: one that Proxmox no longer has still shows, without buttons', await text(`${row(103)} .tag.warn`) === 'deleted in Proxmox' && await text(`${row(103)} td:nth-child(3)`) === '–'
    && await ad.locator(`${row(103)} td.actions button`).count() === 0 && await ad.locator(`${row(103)} [data-owner]`).isEnabled() && await ad.textContent('#vm-summary') === '4 servers in the cluster, 1 assigned to customers.');
  await ad.selectOption(`${row(103)} [data-owner]`, ''); await toasted('Server 103 unassigned'); await ad.waitForSelector(row(103), { state: 'detached' });
  ok('servers: taken back, it leaves the list', await ad.textContent('#vm-summary') === '3 servers in the cluster, 0 assigned to customers.');
  const gone = (await a.post('/api/admin/users', { email: 'gone@epitech.example', password: 'another-long-password' })).json.id;
  await again(); db.prepare('DELETE FROM users WHERE id = ?').run(gone);
  await ad.selectOption(`${row(101)} [data-owner]`, { label: 'gone@epitech.example' }); await toasted('That customer no longer exists', 'error');
  await ad.waitForFunction((sel) => document.querySelector(sel).value === '' && !document.querySelector(sel).disabled, `${row(101)} [data-owner]`);
  ok('servers: a refusal puts the choice back', !db.prepare('SELECT 1 FROM vms WHERE vmid = 101').get());

  // ---- Customers: the list
  await a.put('/api/admin/vms/101', { userId: c.userId, label: 'Blog' });
  await customers();
  const who = (email) => `#admin-body tr[data-user]:has(td:first-child:has-text("${email}"))`;
  const cell = (email, n) => text(`${who(email)} td:nth-child(${n})`);
  const buttons = (email) => ad.locator(`${who(email)} td.actions button`).allInnerTexts();
  ok('customers: by address, with the role, the second factor and the day', await ad.locator('#admin-body tr[data-user] td:first-child').evaluateAll((l) => l.map((x) => x.textContent.trim().split(/\s/)[0]).join()) === `${ADMIN.email},${LENA}`
    && await cell(ADMIN.email, 1) === `${ADMIN.email} (you)` && await cell(ADMIN.email, 2) === 'Administrator' && await cell(LENA, 2) === 'Customer' && await cell(LENA, 3) === 'Off'
    && await text(`${who(LENA)} td:nth-last-child(2)`) === await dayOf(LENA), await text(`${who(LENA)} td:nth-last-child(2)`));
  ok('customers: how many servers, and how much of the quota they use', await cell(LENA, 4) === '1' && await cell(LENA, 5) === '2/4 cores, 4/8 GB, 20/80 GB disk' && await cell(ADMIN.email, 4) === '0' && await cell(ADMIN.email, 5) === '–', await cell(LENA, 5));
  ok('customers: what can be done with each one, and less with oneself', same(await buttons(LENA), ['Limits', 'Sign-in', 'Reset password', 'Make admin', 'Delete']) && same(await buttons(ADMIN.email), ['Limits', 'Sign-in', 'Reset password']));
  await shot('customers');
  await ad.click(`${who(LENA)} [data-show-servers]`); await ad.waitForSelector('#vm-rows tr');
  ok('customers: the number of servers leads to them', await ad.getAttribute('[data-admin-tab="servers"]', 'aria-selected') === 'true' && await ad.inputValue('#vm-filter') === LENA
    && await ad.locator('#vm-rows tr').evaluateAll((rows) => rows.map((r) => r.dataset.vmid).join()) === '101,102' && await ad.inputValue(`${row(101)} [data-label]`) === 'Blog');
  await ad.fill('#vm-filter', '');

  // ---- Customers: somebody who is not a member
  db.exec(`UPDATE users SET os = 'refused' WHERE id = ${c.userId}`); await customers(); await ad.waitForSelector(`${who(LENA)} [data-approve]`);
  ok('customers: somebody who is not in the list of members is marked and counted on the tab', await text(`${who(LENA)} .tag.warn`) === 'not in the list'
    && await ad.getAttribute(`${who(LENA)} .tag.warn`, 'title') === 'They signed in and are not in the list of members: no server' && await ad.textContent('[data-admin-tab="users"] .tab-count') === '1'
    && await ad.getAttribute('[data-admin-tab="users"] .tab-count', 'title') === 'Not in the list of students' && (await buttons(LENA))[0] === 'Approve');
  await ad.click(`${who(LENA)} [data-approve]`);
  ok('customers: Approve asks first', same(await confirmSays(), [`Add ${LENA} to the list of members? They can then create servers.`, 'Approve']));
  await ad.click('#confirm-ok'); await toasted(`${LENA} is in the list of members`); await ad.waitForSelector(`${who(LENA)} [data-approve]`, { state: 'detached' });
  ok('customers: approved: in the list of members, no mark and no number any more', db.prepare('SELECT COUNT(*) AS n FROM students WHERE email = ?').get(LENA).n === 1
    && await ad.locator(`${who(LENA)} .tag.warn`).count() === 0 && await ad.locator('[data-admin-tab="users"] .tab-count').count() === 0);
  db.exec(`UPDATE users SET os = NULL WHERE id = ${c.userId}`);

  // ---- Customers: add one with a password
  ok('customers: without email settings, no invitation', await ad.locator('#user-form [name=invite]').isDisabled() && (await text('#user-form label:has([name=invite])')).endsWith('Set up email in the Settings tab to invite users by email.'));
  from = asked.length; await ad.click('#user-form button.primary'); await ad.waitForTimeout(300);
  ok('customers: nothing typed, nothing sent', since(from, 'POST /api/admin/users') === 0 && await ad.locator('#user-form [name=email]:invalid').count() === 1);
  await ad.fill('#user-form [name=email]', 'zoe@epitech.example'); await ad.click('#user-form [name=password]'); await ad.keyboard.type('too-short'); await ad.click('#user-form button.primary'); await ad.waitForTimeout(300);
  ok('customers: a password of less than 12 characters is not sent', since(from, 'POST /api/admin/users') === 0);
  await ad.click('#user-form [data-generate]');
  const made = await ad.inputValue('#user-form [name=password]');
  ok('customers: Generate writes a password that can be read', /^[A-HJ-NP-Za-km-z2-9]{16}$/.test(made) && await ad.getAttribute('#user-form [name=password]', 'type') === 'text', made.length);
  await ad.click('#user-form button.primary'); await ad.waitForSelector('#admin-body .notice [data-copy-password]');
  ok('customers: added, and the generated password is shown once', await text('#admin-body .notice p') === `Added zoe@epitech.example. Their password is ${made}. Copy it now and send it securely; it won't be shown again.`
    && await text('#admin-body .notice .mono.selectable') === made && await ad.getAttribute('#admin-body .notice', 'role') === 'status' && await ad.locator(who('zoe@epitech.example')).count() === 1);
  ok('customers: the form is empty again', await ad.inputValue('#user-form [name=email]') === '' && await ad.inputValue('#user-form [name=password]') === '' && await ad.getAttribute('#user-form [name=password]', 'type') === 'password');
  ok('customers: that password opens the panel', (await st.customer().post('/api/auth/login', { email: 'zoe@epitech.example', password: made })).status === 200);
  await ad.click('[data-copy-password]'); await toasted('Password copied'); ok('customers: Copy password', await ad.evaluate(() => navigator.clipboard.readText()) === made);
  await shot('customers-added');
  await ad.click('[data-dismiss-note]'); await ad.waitForSelector('#admin-body .notice', { state: 'detached' }); ok('customers: Dismiss hides the password', !(await text('#admin-body')).includes(made));
  await ad.fill('#user-form [name=email]', 'Amy@Epitech.example'); await ad.fill('#user-form [name=password]', 'a-password-typed-by-hand'); await ad.check('#user-form [name=isAdmin]'); await ad.check('#user-form [name=requireTotp]');
  await ad.click('#user-form button.primary'); await ad.waitForSelector('#admin-body .notice');
  ok('customers: a typed password is not shown again', await text('#admin-body .notice p') === 'Added Amy@Epitech.example.' && await ad.locator('[data-copy-password]').count() === 0);
  const AMY = 'Amy@Epitech.example';
  ok('customers: an administrator, who must set up a second factor', await cell(AMY, 2) === 'Administrator' && await cell(AMY, 3) === 'Required' && await ad.getAttribute(`${who(AMY)} .pill-busy`, 'title') === 'Set up at the next sign-in'
    && same(await buttons(AMY), ['Limits', 'Sign-in', 'Reset password', 'Remove admin', 'Delete']) && await cell(AMY, 5) === '–');
  await tab('members'); await ad.waitForSelector('#member-rows tr'); await customers(); ok('customers: the note is gone after another tab', await ad.locator('#admin-body .notice').count() === 0);
  await ad.fill('#user-form [name=email]', 'zoe@epitech.example'); await ad.fill('#user-form [name=password]', 'a-password-typed-by-hand'); await ad.click('#user-form button.primary');
  await toasted('A user with this email already exists', 'error');
  ok('customers: an address that exists is refused, and what was typed stays', await ad.inputValue('#user-form [name=email]') === 'zoe@epitech.example' && await ad.inputValue('#user-form [name=password]') === 'a-password-typed-by-hand'
    && await ad.locator('#user-form button.primary').isEnabled() && await ad.locator('#admin-body .notice').count() === 0);

  // ---- Customers: invitations
  await mail('mail-secret'); await customers();
  ok('customers: with email settings, an invitation can be sent', await ad.locator('#user-form [name=invite]').isEnabled()
    && (await text('#user-form label:has([name=invite])')).endsWith('The user gets an email with the panel address and a personal link to set their own password (valid 3 days). No password needed here.'));
  await ad.check('#user-form [name=invite]');
  ok('customers: an invitation needs no password', await ad.locator('#pw-field').isHidden() && await ad.locator('#user-form [name=password]').isDisabled());
  await ad.uncheck('#user-form [name=invite]'); ok('customers: without it, the password is asked again', await ad.locator('#pw-field').isVisible() && await ad.locator('#user-form [name=password]:invalid').count() === 1);
  await ad.check('#user-form [name=invite]'); await ad.fill('#user-form [name=email]', 'max@epitech.example'); await ad.click('#user-form button.primary'); await ad.waitForSelector('#admin-body .notice');
  const MAX = 'max@epitech.example';
  ok('customers: invited by email', await text('#admin-body .notice p') === `Added ${MAX} and sent the invitation. The link is valid for 3 days.` && st.smtp.messages.length === 1 && st.smtp.messages[0].to === MAX
    && await ad.locator('#pw-field').isVisible());
  ok('customers: an invitation that waits is marked, and can be sent again', await text(`${who(MAX)} .tag`) === 'Invitation pending' && /^Link valid until \S/.test(await ad.getAttribute(`${who(MAX)} .tag`, 'title'))
    && (await buttons(MAX))[0] === 'Resend invitation' && (await buttons(LENA))[0] === 'Limits');
  await ad.click(`${who(MAX)} [data-resend-invite]`); await toasted(`Invitation sent to ${MAX}. Earlier links no longer work.`);
  ok('customers: sent again', st.smtp.messages.length === 2 && await ad.locator(`${who(MAX)} [data-resend-invite]`).isEnabled());
  await mail('wrong'); await ad.check('#user-form [name=invite]'); await ad.fill('#user-form [name=email]', 'bob@epitech.example'); await ad.click('#user-form button.primary'); await ad.waitForSelector('#admin-body .notice.warn');
  const BOB = 'bob@epitech.example';
  ok('customers: an invitation that could not be sent: the account is there, and the reason is said', (await text('#admin-body .notice.warn p:first-child')).startsWith(`Added ${BOB}, but the invitation couldn't be sent: `)
    && await text('#admin-body .notice.warn p.small') === 'Fix the email settings, then use Resend invitation in the list below.' && await ad.locator(who(BOB)).count() === 1 && st.smtp.messages.length === 2);
  await ad.click(`${who(BOB)} [data-resend-invite]`); await ad.waitForSelector('#toasts .toast.error');
  ok('customers: sending again fails the same way, and the button is there again', await ad.locator(`${who(BOB)} [data-resend-invite]`).isEnabled() && st.smtp.messages.length === 2);
  await mail('mail-secret');
  db.exec(`UPDATE users SET invite_expires = '2020-01-01T00:00:00.000Z' WHERE email = '${MAX}'; UPDATE users SET invite_token_hash = NULL, invited_at = datetime('now') WHERE email = '${BOB}'`); await customers();
  ok('customers: an invitation that ran out, and one for single sign-on only', await text(`${who(MAX)} .tag.warn`) === 'Invitation expired' && await text(`${who(BOB)} .tag`) === 'Invited');

  // ---- Customers: sign-in of a person (second factor, passkeys, single sign-on)
  const ZOE = 'zoe@epitech.example';
  const zoe = db.prepare('SELECT id FROM users WHERE email = ?').get(ZOE).id;
  const signIn = async (email) => { await ad.click(`${who(email)} [data-twofa]`); await ad.waitForSelector('#twofa-admin[open]'); };
  from = asked.length; await signIn(ZOE);
  ok('customers: Sign-in says where the second factor stands', await ad.textContent('#ta-title') === `Sign-in for ${ZOE}` && await text('#ta-state') === 'Off The user signs in with password only.'
    && !(await ad.isChecked('#twofa-admin [name=required]')) && await ad.locator('#ta-reset-box, #ta-passkey-box, #ta-sso-box').evaluateAll((l) => l.every((x) => !x.checkVisibility())));
  await shot('customers-signin');
  await ad.click('#twofa-admin [value=ok]'); await ad.waitForSelector('#twofa-admin[open]', { state: 'detached' }); await ad.waitForTimeout(300); ok('customers: Save with nothing changed changes nothing', since(from, 'PATCH ') === 0);
  await signIn(ZOE); await ad.check('#twofa-admin [name=required]'); await ad.click('#twofa-admin [value=ok]'); await toasted(`Two-factor authentication is now required for ${ZOE}`);
  await ad.waitForSelector(`${who(ZOE)} .pill-busy`); ok('customers: the second factor made required', await cell(ZOE, 3) === 'Required' && db.prepare('SELECT totp_required FROM users WHERE id = ?').get(zoe).totp_required === 1);
  await signIn(ZOE);
  ok('customers: required, and not set up yet', await text('#ta-state') === 'Required The user sets it up at the next sign-in.' && await ad.isChecked('#twofa-admin [name=required]'));
  await ad.uncheck('#twofa-admin [name=required]'); await ad.click('#twofa-admin [value=cancel]'); await ad.waitForTimeout(300); ok('customers: Cancel keeps it required', db.prepare('SELECT totp_required FROM users WHERE id = ?').get(zoe).totp_required === 1);
  await signIn(ZOE); await ad.uncheck('#twofa-admin [name=required]'); await ad.click('#twofa-admin [value=ok]'); await toasted(`Two-factor authentication is optional for ${ZOE}`);
  await ad.waitForSelector(`${who(ZOE)} .pill-busy`, { state: 'detached' }); ok('customers: optional again', await cell(ZOE, 3) === 'Off');
  db.prepare("UPDATE users SET totp_enabled = 1, totp_required = 1, totp_secret = 'x', oidc_issuer = 'https://login.example.com/v2', oidc_subject = 'zoe-1' WHERE id = ?").run(zoe);
  db.prepare("INSERT INTO passkeys (id, user_id, rp_id, public_key, name) VALUES ('key-1', ?, 'localhost', 'x', 'Phone'), ('key-2', ?, 'localhost', 'x', 'Laptop')").run(zoe, zoe);
  await customers();
  ok('customers: second factor on and required, passkeys and single sign-on are marked', await cell(ZOE, 3) === 'On required' && await ad.locator(`${who(ZOE)} .pill-running`).count() === 1
    && await ad.locator(`${who(ZOE)} td:first-child .tag`).evaluateAll((l) => l.map((x) => `${x.textContent.trim()}|${x.title}`).join()) === 'SSO|Linked to single sign-on,Passkey|2 passkeys');
  await signIn(ZOE);
  ok('customers: Sign-in shows what can be taken away', await text('#ta-state') === 'On The user has set it up.' && await ad.textContent('#ta-passkey-count') === '2 passkeys' && await ad.textContent('#ta-sso-issuer') === 'https://login.example.com/v2'
    && await ad.locator('#ta-reset, #ta-remove-passkeys, #ta-unlink').evaluateAll((l) => l.length === 3 && l.every((x) => x.checkVisibility())));
  await ad.click('#ta-remove-passkeys');
  ok('customers: Remove all passkeys asks first', same(await confirmSays(), [`Remove all passkeys of ${ZOE}? They then sign in with password or single sign-on and can add new passkeys.`, 'Remove']));
  await ad.click('#confirm [value=cancel]'); await ad.waitForTimeout(300); ok('customers: Cancel leaves the passkeys, and the dialog open', db.prepare('SELECT COUNT(*) AS n FROM passkeys').get().n === 2 && await ad.locator('#twofa-admin[open]').count() === 1);
  await ad.click('#ta-remove-passkeys'); await ad.click('#confirm-ok'); await toasted(`Passkeys removed for ${ZOE}`); await ad.waitForSelector(`${who(ZOE)} .tag[title$="passkeys"]`, { state: 'detached' });
  ok('customers: passkeys removed, the dialog closes', db.prepare('SELECT COUNT(*) AS n FROM passkeys').get().n === 0 && await ad.locator('#twofa-admin[open]').count() === 0);
  await signIn(ZOE); await ad.click('#ta-unlink');
  ok('customers: Unlink asks first', same(await confirmSays(), [`Unlink ${ZOE} from single sign-on? The next single sign-on links the account again by verified email, or is refused.`, 'Unlink']));
  await ad.click('#confirm-ok'); await toasted(`${ZOE} unlinked from single sign-on`); await ad.waitForSelector(`${who(ZOE)} .tag[title="Linked to single sign-on"]`, { state: 'detached' });
  ok('customers: unlinked', db.prepare('SELECT oidc_subject FROM users WHERE id = ?').get(zoe).oidc_subject === null);
  await signIn(ZOE); await ad.click('#ta-reset');
  ok('customers: Reset two-factor asks first', same(await confirmSays(), [`Reset two-factor authentication for ${ZOE}? Their authenticator app and recovery codes stop working.`, 'Reset']));
  await ad.click('#confirm-ok'); await toasted(`Two-factor authentication reset for ${ZOE}`); await ad.waitForSelector(`${who(ZOE)} .pill-running`, { state: 'detached' });
  ok('customers: reset: to set up again at the next sign-in, as it is required', await cell(ZOE, 3) === 'Required' && db.prepare('SELECT totp_enabled FROM users WHERE id = ?').get(zoe).totp_enabled === 0);
  db.prepare('UPDATE users SET totp_required = 0 WHERE id = ?').run(zoe);

  // ---- Customers: a new password, an administrator more or less
  await ad.click(`${who(ZOE)} [data-reset]`); await ad.waitForSelector('#prompt[open]');
  const proposed = await ad.inputValue('#prompt-input');
  ok('customers: Reset password proposes one', await ad.textContent('#prompt-text') === `New password for ${ZOE}` && await ad.textContent('#prompt-ok') === 'Reset password' && /^[A-HJ-NP-Za-km-z2-9]{16}$/.test(proposed)
    && await ad.textContent('#prompt-hint') === 'At least 12 characters. A random password is filled in; copy it before saving.');
  await ad.fill('#prompt-input', 'short'); await ad.click('#prompt-ok'); await ad.waitForTimeout(300); ok('customers: a short one is not saved', await ad.locator('#prompt[open]').count() === 1);
  await ad.fill('#prompt-input', 'a-new-password-for-zoe'); await ad.click('#prompt-ok'); await toasted(`Password reset for ${ZOE}`);
  ok('customers: the new password opens the panel, the old one does not', (await st.customer().post('/api/auth/login', { email: ZOE, password: 'a-new-password-for-zoe' })).status === 200
    && (await st.customer().post('/api/auth/login', { email: ZOE, password: made })).status === 401);
  await ad.click(`${who(ZOE)} [data-toggle-admin]`);
  ok('customers: Make admin asks first', same(await confirmSays(), [`Make ${ZOE} an administrator? They will be able to see and manage all customers and servers.`, 'Make admin']));
  await ad.click('#confirm-ok'); await toasted(`${ZOE} is now an administrator`);
  ok('customers: an administrator more', await cell(ZOE, 2) === 'Administrator' && await ad.textContent(`${who(ZOE)} [data-toggle-admin]`) === 'Remove admin' && db.prepare('SELECT is_admin FROM users WHERE id = ?').get(zoe).is_admin === 1);
  await ad.click(`${who(ZOE)} [data-toggle-admin]`);
  ok('customers: Remove admin asks first', same(await confirmSays(), [`Remove administrator rights from ${ZOE}?`, 'Remove admin']));
  await ad.click('#confirm-ok'); await toasted(`${ZOE} is now a customer`);
  ok('customers: a customer again', await cell(ZOE, 2) === 'Customer' && await ad.textContent(`${who(ZOE)} [data-toggle-admin]`) === 'Make admin');

  // ---- Limits
  const limits = async (email) => { await ad.click(`${who(email)} [data-limits]`); await ad.waitForSelector('#limits[open]'); };
  from = asked.length; await limits(LENA);
  ok('limits: the quota of the person, and what they use now', /^Limits( and expiry)? for lena@epitech\.example$/.test(await ad.textContent('#limits-title')) && await ad.inputValue('#limits [name=maxCores]') === '4'
    && await ad.inputValue('#limits [name=maxMemoryGb]') === '8' && await ad.inputValue('#limits [name=maxDiskGb]') === '80' && await ad.inputValue('#limits [name=maxRunners]') === '0'
    && await ad.textContent('#limits-usage') === 'In use now: 1 server, 2 cores, 4 GB memory, 20 GB disk.', await ad.textContent('#limits-usage'));
  ok('limits: no number of servers to choose', await ad.locator('#limits [name=maxServers]').isHidden());
  await shot('limits');
  await ad.fill('#limits [name=maxCores]', '-1'); await ad.click('#limits button[value=ok]'); await ad.waitForTimeout(300);
  ok('limits: a wrong number is not sent', await ad.locator('#limits[open]').count() === 1 && since(from, 'PATCH ') === 0 && await ad.locator('#limits [name=maxCores]:invalid').count() === 1);
  await ad.fill('#limits [name=maxCores]', '8'); await ad.fill('#limits [name=maxRunners]', '21'); await ad.click('#limits button[value=ok]'); await ad.waitForTimeout(300);
  ok('limits: more than 20 runners is not sent', await ad.locator('#limits[open]').count() === 1 && since(from, 'PATCH ') === 0);
  await ad.click('#limits button[value=cancel]'); await ad.waitForTimeout(300);
  ok('limits: Cancel saves nothing', since(from, 'PATCH ') === 0 && db.prepare('SELECT max_cores FROM users WHERE id = ?').get(c.userId).max_cores === 4);
  await limits(LENA);
  ok('limits: opened again, what was typed and not saved is gone', await ad.inputValue('#limits [name=maxCores]') === '4' && await ad.inputValue('#limits [name=maxRunners]') === '0');
  await ad.fill('#limits [name=maxCores]', '8'); await ad.fill('#limits [name=maxMemoryGb]', '12.5'); await ad.fill('#limits [name=maxDiskGb]', '120'); await ad.fill('#limits [name=maxRunners]', '2');
  await ad.click('#limits button[value=ok]');
  await ad.waitForFunction(() => [...document.querySelectorAll('#toasts .toast')].some((t) => /^Limits( and expiry)? saved for lena@epitech\.example$/.test(t.textContent)));
  await ad.waitForSelector(`${who(LENA)} td:nth-child(5):has-text("2/8 cores")`);
  const q = db.prepare('SELECT max_cores, max_memory_mb, max_disk_gb, max_runners, max_servers FROM users WHERE id = ?').get(c.userId);
  ok('limits: saved, and the list follows', q.max_cores === 8 && q.max_memory_mb === 12800 && q.max_disk_gb === 120 && q.max_runners === 2 && q.max_servers === 5 && await cell(LENA, 5) === '2/8 cores, 4/12.5 GB, 20/120 GB disk', await cell(LENA, 5));
  await limits(MAX);
  ok('limits: somebody without a server', await ad.textContent('#limits-usage') === '0 servers assigned.');
  await ad.fill('#limits [name=maxMemoryGb]', '200000'); await ad.click('#limits button[value=ok]'); await ad.waitForSelector('#toasts .toast.error');
  ok('limits: a refusal of the panel is said, and nothing is saved', db.prepare('SELECT max_memory_mb FROM users WHERE email = ?').get(MAX).max_memory_mb === 8192 && await ad.locator('#limits[open]').count() === 0);

  // ---- Customers: delete one
  const del = async (email) => { await ad.click(`${who(email)} [data-delete-user]`); await ad.waitForSelector('#delete-user[open]'); };
  from = asked.length; await del(BOB);
  ok('delete: the dialog says what goes, here nothing but the account', await ad.textContent('#du-title') === `Delete ${BOB}?` && (await text('#du-plan')).startsWith("This deletes the account and everything that belongs to it. It can't be undone. No servers")
    && await ad.locator('#du-keep-wrap').isHidden() && await ad.locator('#du-ok').isDisabled() && await ad.evaluate(() => document.activeElement.name) === 'confirm');
  await ad.keyboard.type('bob@'); await ad.keyboard.press('Enter'); await ad.waitForTimeout(300);
  ok('delete: a part of the address is not enough, with Enter either', await ad.locator('#delete-user[open]').count() === 1 && await ad.locator('#du-ok').isDisabled());
  await ad.fill('#delete-user [name=confirm]', ' BOB@epitech.example '); ok('delete: the whole address, whatever the case, frees the button', await ad.locator('#du-ok').isEnabled());
  await ad.click('#delete-user [value=cancel]'); await ad.waitForTimeout(300); ok('delete: Cancel deletes nobody', since(from, 'DELETE ') === 0 && await ad.locator(who(BOB)).count() === 1);
  await del(BOB);
  ok('delete: opened again, the address is to type again', await ad.inputValue('#delete-user [name=confirm]') === '' && await ad.locator('#du-ok').isDisabled());
  await ad.keyboard.type(BOB); await ad.keyboard.press('Enter'); await toasted(`Deleting ${BOB}`); await ad.waitForSelector(who(BOB), { state: 'detached' });
  ok('delete: deleted with Enter, and the list follows by itself', !db.prepare('SELECT 1 FROM users WHERE email = ?').get(BOB) && since(from, 'DELETE /api/admin/users/') === 1);
  // A person with a server and a runner: the servers that an admin gave may stay.
  guest(105); await a.put('/api/admin/vms/105', { userId: zoe, label: 'Wiki <i>' }); guest(106); await a.put('/api/admin/vms/106', { userId: zoe });
  db.prepare("INSERT INTO runners (user_id, forge, url, vmid, state) VALUES (?, 'gitlab', 'https://gitlab.com/zoe/app', NULL, 'asked')").run(zoe);
  db.exec('UPDATE vms SET suspended = 1 WHERE vmid = 105');
  await servers(); await customers(); await del(ZOE);
  ok('delete: the servers and the runners that go are listed', /2 servers you assigned: 105 Wiki <i> 106 vm106 1 CI runner, deleted with its machine\.$/.test(await text('#du-plan')) && await ad.locator('#du-plan i').count() === 0
    && await ad.locator('#du-keep-wrap').isVisible() && !(await ad.isChecked('#delete-user [name=keepAssigned]')), await text('#du-plan'));
  await shot('delete');
  await ad.fill('#delete-user [name=confirm]', ZOE); await ad.click('#du-ok'); await toasted(`Deleting ${ZOE}`); await ad.waitForSelector(`${who(ZOE)} .pill-failed`);
  ok('delete: a deletion that stops says why, and can be tried again', await text(`${who(ZOE)} .pill-failed`) === 'Deletion failed' && await ad.getAttribute(`${who(ZOE)} .pill-failed`, 'title') === 'Server 105 is suspended: lift the suspension first'
    && same(await buttons(ZOE), ['Retry']) && await text('#admin-body tr.row-warn') === `Deleting ${ZOE} stopped: Server 105 is suspended: lift the suspension first`
    && db.prepare('SELECT COUNT(*) AS n FROM vms WHERE user_id = ?').get(zoe).n === 2);
  await shot('delete-failed');
  db.exec('UPDATE vms SET suspended = 0 WHERE vmid = 105');
  await ad.click(`${who(ZOE)} [data-delete-user]`); await ad.waitForSelector('#delete-user[open]'); await ad.fill('#delete-user [name=confirm]', ZOE); await ad.click('#du-ok'); await toasted(`Deleting ${ZOE}`);
  await ad.waitForSelector(`${who(ZOE)} td.actions .pill-busy`);
  ok('delete: tried again: it waits for provision-fr-mlh1, without a button', await text(`${who(ZOE)} td.actions`) === 'Deleting…' && await ad.locator('#admin-body tr.row-warn').count() === 0
    && await waitFor(() => db.prepare('SELECT COUNT(*) AS n FROM vms WHERE user_id = ? AND remove = 1').get(zoe).n === 2, { what: 'the two deletions to be asked' }));
  db.prepare('DELETE FROM vms WHERE user_id = ?').run(zoe); db.prepare('DELETE FROM runners WHERE user_id = ?').run(zoe);
  await ad.waitForSelector(who(ZOE), { state: 'detached' });
  ok('delete: once the servers are gone, the account goes, and the list follows by itself', !db.prepare('SELECT 1 FROM users WHERE id = ?').get(zoe));
  db.prepare('DELETE FROM runners WHERE user_id = ?').run(c.userId);
  await del(LENA);
  ok('delete: one server, one line', /1 server you assigned: 101 Blog$/.test(await text('#du-plan')), await text('#du-plan'));
  await ad.check('#delete-user [name=keepAssigned]'); await ad.fill('#delete-user [name=confirm]', LENA); await ad.click('#du-ok'); await toasted(`Deleting ${LENA}`); await ad.waitForSelector(who(LENA), { state: 'detached' });
  ok('delete: with "keep the servers", the server stays in Proxmox', !db.prepare('SELECT 1 FROM users WHERE id = ?').get(c.userId) && st.mock.vms.has(101) && !db.prepare('SELECT 1 FROM vms WHERE vmid = 101').get());
  await servers(); await ad.waitForSelector(row(101));
  ok('servers: the server of a customer who is gone belongs to nobody', await ad.inputValue(`${row(101)} [data-owner]`) === '' && await ad.locator(`${row(101)} td.actions button`).count() === 0
    && !(await ad.locator(`${row(101)} [data-owner] option`).allInnerTexts()).includes(LENA));

  // ---- A phone, the dark theme
  await customers(); await ad.setViewportSize({ width: 390, height: 850 }); await shot('customers-phone'); await ad.setViewportSize({ width: 1400, height: 900 });
  const dark = await (await b.newContext({ viewport: { width: 1400, height: 900 }, colorScheme: 'dark' })).newPage();
  dark.setDefaultTimeout(14000); dark.on('pageerror', (e) => errs.push(String(e)));
  await dark.goto(st.adminUrl); await dark.fill('[name=email]', ADMIN.email); await dark.fill('[name=password]', ADMIN.password); await dark.keyboard.press('Enter');
  await dark.waitForSelector('#vm-rows tr'); await dark.screenshot({ path: `${out}/servers-dark.png`, fullPage: true });
  await dark.click('[data-admin-tab="users"]'); await dark.waitForSelector('#user-form'); await dark.screenshot({ path: `${out}/customers-dark.png`, fullPage: true });
  ok('no error', !errs.length, errs.join());
} catch (e) { console.log('FAIL ', e.message.slice(0, 700)); process.exitCode = 1; } finally { await b.close(); db.close(); await st.stop(); }
