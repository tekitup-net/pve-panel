// The pages of the administration that are lists (Members, Gateway, Tickets, Activity) and About, in a real browser, with screenshots. Each line of the output is one check.
// PW_CHROMIUM_PATH=/path/to/chromium node test/pages/admin-lists.mjs [DIRECTORY_OF_THE_SCREENSHOTS]
import { mkdtempSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { startStack, ADMIN, sleep } from '../support/stack.mjs';
const out = process.argv[2] ?? mkdtempSync(`${tmpdir()}/pages-`);
const ok = (n, v, x = '') => { console.log(v ? 'OK   ' : 'FAIL ', n, x); if (!v) process.exitCode = 1; };
const version = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
// In place of GitHub: which release is the latest. The checks change the answer, and count how often it was asked.
const releases = { status: 200, tag: 'v99.1.0', delay: 0, asked: 0 };
const github = http.createServer(async (req, res) => {
  releases.asked += 1; await sleep(releases.delay);
  res.writeHead(releases.status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ tag_name: releases.tag, html_url: `https://example.com/releases/${releases.tag}`, published_at: '2026-12-01T10:00:00Z' }));
});
await new Promise((r) => github.listen(0, '127.0.0.1', r));
const st = await startStack({ env: { PANEL_NAME: 'TekitUp', SITES_DOMAIN: 'app.tekitup.fr', SITES_GATEWAY: '2a0c:b641:891:205::2', PORTS_HOST: '191.96.88.70',
  UPDATE_CHECK: 'true', UPDATE_CHECK_URL: `http://127.0.0.1:${github.address().port}/latest` } });
const c = await st.customerWith('lena@epitech.example');
const db = new DatabaseSync(st.dir + '/panel.db');
const b = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH, args: ['--no-sandbox'] });
const errs = [];
const asked = []; // what the page asks the API
try {
  const ad = await (await b.newContext({ viewport: { width: 1300, height: 900 }, colorScheme: 'light' })).newPage();
  ad.setDefaultTimeout(14000); ad.on('pageerror', (e) => errs.push(String(e))); ad.on('request', (r) => asked.push(`${r.method()} ${new URL(r.url()).pathname}${new URL(r.url()).search}`));
  const shot = (n) => ad.screenshot({ path: `${out}/${n}.png`, fullPage: true });
  const tab = (name) => ad.click(`#nav-${name}`);
  const hash = () => new URL(ad.url()).hash;
  // The number of a line of the menu, '' when it has none.
  const number = async (name) => (await ad.locator(`#nav-${name} .count.alert`).count() ? ad.textContent(`#nav-${name} .count.alert`) : '');
  const text = async (sel) => (await ad.locator(sel).innerText()).replace(/\s+/g, ' ').trim();
  const toasted = (words) => ad.waitForSelector(`#toasts .toast:text-is("${words}")`);
  const today = () => ad.evaluate(() => new Date().toLocaleDateString());
  await ad.goto(st.adminUrl); await ad.fill('[name=email]', ADMIN.email); await ad.fill('[name=password]', ADMIN.password); await ad.keyboard.press('Enter');

  // ---- Members
  await tab('members'); await ad.waitForSelector('#member-rows tr');
  ok('members: an empty list says so, and the form waits behind its button', await text('#member-rows') === 'The list is empty.' && await text('#admin-body .plan-line') === '0 people may create servers.'
    && await ad.textContent('#admin-body h1') === 'Members' && await ad.locator('#members-form').count() === 0);
  const adding = async () => { await ad.click('[data-add-members]'); await ad.waitForSelector('#add-members[open] textarea'); };
  const posts = () => asked.filter((r) => r.startsWith('POST /api/admin/students')).length;
  await adding();
  ok('members: Add members opens the form, the cursor in its field', await ad.textContent('#members-form h2') === 'Add members' && await ad.evaluate(() => document.activeElement.name) === 'emails');
  await ad.click('#members-form button.primary'); await ad.waitForTimeout(300);
  ok('members: nothing typed, nothing sent', await ad.locator('#members-form textarea:invalid').count() === 1 && posts() === 0 && await ad.locator('#add-members[open]').count() === 1);
  await ad.fill('#members-form textarea', 'zoe@epitech.example, Bob@Epitech.example\nnot-an-address; amy@epitech.example'); await ad.click('#members-form button.primary');
  await toasted('3 added'); await ad.waitForSelector('#members-result .notice.warn');
  ok('members: many at once, what is not an address is named, and the form is gone', await text('#members-result') === 'Left out, not an email address: not-an-address' && await ad.textContent('#members-count') === '3'
    && await ad.locator('#add-members[open]').count() === 0);
  ok('members: in order, in small letters, with the day', await text('#member-rows') === `amy@epitech.example ${await today()} Remove bob@epitech.example ${await today()} Remove zoe@epitech.example ${await today()} Remove`, await text('#member-rows'));
  await shot('members');
  await adding(); ok('members: the field is empty again', await ad.inputValue('#members-form textarea') === ''); await shot('members-add');
  await ad.fill('#members-form textarea', 'late@epitech.example'); await ad.click('#members-form button:has-text("Cancel")'); await ad.waitForTimeout(300);
  ok('members: Cancel adds nobody', await ad.locator('#add-members[open]').count() === 0 && posts() === 1 && await ad.textContent('#members-count') === '3');
  await adding(); ok('members: what was typed before Cancel is gone', await ad.inputValue('#members-form textarea') === '');
  await ad.fill('#members-form textarea', 'amy@epitech.example max@epitech.example'); await ad.click('#members-form button.primary'); await toasted('1 added, 1 already in the list');
  await ad.waitForFunction(() => document.querySelector('#members-count').textContent === '4');
  ok('members: somebody known is counted apart, and the old warning goes', await ad.locator('#members-result .notice').count() === 0);
  await ad.click('#members-filter'); await ad.keyboard.type('BOB', { delay: 40 });
  ok('members: the filter keeps the focus while typing, whatever the case', await ad.inputValue('#members-filter') === 'BOB' && await ad.evaluate(() => document.activeElement.id) === 'members-filter'
    && await ad.locator('#member-rows tr').count() === 1 && await ad.textContent('#members-count') === '4');
  await ad.fill('#members-filter', 'nobody'); ok('members: nobody matches', await text('#member-rows') === 'No member matches.');
  await tab('gateway'); await ad.waitForSelector('#gateway-rows tr'); await tab('members'); await ad.waitForSelector('#member-rows tr');
  ok('members: the filter is still there after another page', await ad.inputValue('#members-filter') === 'nobody' && await text('#member-rows') === 'No member matches.');
  await ad.fill('#members-filter', '');
  await ad.click('[data-remove-member="bob@epitech.example"]'); await ad.waitForSelector('#confirm[open]');
  ok('members: Remove asks first', await ad.textContent('#confirm-text') === 'Remove bob@epitech.example from the list of members? Their servers stay, but they can no longer create, reinstall, resize or delete one.'
    && await ad.textContent('#confirm-ok') === 'Remove');
  await ad.click('#confirm [value=cancel]'); await ad.waitForTimeout(300); ok('members: Cancel removes nobody', await ad.locator('#member-rows tr').count() === 4);
  await ad.click('[data-remove-member="bob@epitech.example"]'); await ad.click('#confirm-ok'); await toasted('bob@epitech.example is no longer in the list');
  ok('members: removed from the list', await ad.textContent('#members-count') === '3' && await ad.locator('#member-rows tr').count() === 3
    && db.prepare("SELECT COUNT(*) AS n FROM students WHERE email = 'bob@epitech.example'").get().n === 0);

  // ---- Gateway
  await tab('gateway'); await ad.waitForSelector('#gateway-rows tr');
  ok('gateway: nothing yet', await text('#gateway-rows') === 'Nothing yet.' && await ad.textContent('#gateway-count') === '0 websites, 0 ports');
  db.exec(`UPDATE users SET rules = '2026-12-27' WHERE id = ${c.userId}`);
  st.mock.vms.get(101).cfg = { cores: 2, sockets: 1, memory: 4096, ostype: 'l26', boot: 'order=virtio0', virtio0: 'proxmox-storage:1/a.qcow2,size=32G', ipconfig0: 'ip=10.40.20.5/24,gw=10.40.20.254,ip6=2a0c:b641:891:1::5/64,gw6=2a0c:b641:891:1::1' };
  const a = await st.adminSession(); await a.put('/api/admin/vms/101', { userId: c.userId });
  await c.post('/api/sites', { name: 'blog', vmid: 101 }); await c.post('/api/ports', { vmid: 101, target: 22 }); await c.post('/api/ports', { vmid: 101, target: 8080 });
  const ports = (await c.get('/api/ports')).json.ports; // the gateway chose them at random
  const [p22, p8080] = [22, 8080].map((target) => ports.find((p) => p.target === target).port);
  await tab('gateway'); await ad.waitForSelector('#gateway-rows button');
  ok('gateway: names first, then ports, each with its server and its owner', await text('#gateway-rows') === ['blog.app.tekitup.fr Server 101', ...ports.map((p) => `191.96.88.70:${p.port} Server 101, port ${p.target}`)].map((r) => `${r} lena@epitech.example Remove`).join(' ')
    && ports[0].port < ports[1].port, await text('#gateway-rows'));
  ok('gateway: the count, and each line leads to its server', await ad.textContent('#gateway-count') === '1 website, 2 ports' && await ad.locator('#gateway-rows a[href="#servers-101"]').count() === 3); await shot('gateway');
  await ad.click('#gateway-filter'); await ad.keyboard.type(`191.96.88.70:${p8080}`, { delay: 20 });
  ok('gateway: the address of an abuse report finds one line, the focus stays', await ad.locator('#gateway-rows tr').count() === 1 && (await text('#gateway-rows')).includes('port 8080')
    && await ad.evaluate(() => document.activeElement.id) === 'gateway-filter' && await ad.textContent('#gateway-count') === '1 website, 2 ports');
  await ad.fill('#gateway-filter', 'SERVER 101, PORT 22'); ok('gateway: the filter reads where it leads to, whatever the case', await ad.locator('#gateway-rows tr').count() === 1 && (await text('#gateway-rows')).includes(`:${p22} `));
  await ad.fill('#gateway-filter', 'lena@'); ok('gateway: the filter reads the customer', await ad.locator('#gateway-rows tr').count() === 3);
  await ad.fill('#gateway-filter', 'nothing-like-it'); ok('gateway: no address matches', await text('#gateway-rows') === 'No address matches.');
  await tab('members'); await ad.waitForSelector('#member-rows tr'); await tab('gateway'); await ad.waitForSelector('#gateway-rows tr');
  ok('gateway: the filter is still there after another page', await ad.inputValue('#gateway-filter') === 'nothing-like-it' && await text('#gateway-rows') === 'No address matches.');
  await ad.fill('#gateway-filter', '');
  await ad.click('[data-remove-address="sites/blog"]'); await ad.waitForSelector('#confirm[open]');
  ok('gateway: Remove asks first', await ad.textContent('#confirm-text') === 'Remove blog.app.tekitup.fr? Its owner can add another one: to stop them, suspend the server.' && await ad.textContent('#confirm-ok') === 'Remove');
  await ad.click('#confirm [value=cancel]'); await ad.waitForTimeout(300); ok('gateway: Cancel removes nothing', await ad.locator('#gateway-rows tr').count() === 3);
  await ad.click('[data-remove-address="sites/blog"]'); await ad.click('#confirm-ok'); await toasted('blog.app.tekitup.fr is removed');
  await ad.waitForFunction(() => document.querySelector('#gateway-count').textContent === '0 websites, 2 ports');
  ok('gateway: the name is removed', db.prepare('SELECT COUNT(*) AS n FROM sites').get().n === 0 && await ad.locator('#gateway-rows tr').count() === 2);
  await ad.click(`[data-remove-address="ports/${p22}"]`); await ad.click('#confirm-ok'); await toasted(`191.96.88.70:${p22} is removed`);
  await ad.waitForFunction(() => document.querySelector('#gateway-count').textContent === '0 websites, 1 port');
  ok('gateway: the port is removed, one port without an s', db.prepare('SELECT COUNT(*) AS n FROM ports WHERE port = ?').get(p22).n === 0);

  // ---- Tickets
  await tab('tickets'); await ad.waitForSelector('#ticket-rows');
  ok('tickets: nothing yet, and no number in the menu', await text('#ticket-rows') === 'Nothing yet.' && await text('#ticket-summary') === '0 waiting for an answer, 0 open'
    && await number('tickets') === '');
  await c.post('/api/tickets', { subject: 'Port 22 is <b>closed</b>', body: 'I cannot reach my server.\nSince this morning.', vmid: 101 });
  await sleep(1100); await c.post('/api/tickets', { subject: 'A question', body: 'How many servers may I have?' }); // a second apart: the newest is first
  await tab('tickets'); await ad.waitForSelector('[data-ticket-open]');
  ok('tickets: how many wait, in the menu and above the list', await number('tickets') === '2' && await ad.getAttribute('#nav-tickets .count.alert', 'title') === 'Waiting for an answer'
    && await text('#ticket-summary') === '2 waiting for an answer, 2 open');
  // When a request last changed, as the page writes it.
  const when = (id) => ad.evaluate((at) => new Date(`${at.replace(' ', 'T')}Z`).toLocaleString(), db.prepare('SELECT updated_at AS at FROM tickets WHERE id = ?').get(id).at);
  ok('tickets: the newest first, with who, which server, the state and when', await text('#ticket-rows') === `A question #2 · lena@epitech.example · ${await when(2)} Waiting for us Port 22 is <b>closed</b> #1 · lena@epitech.example · server 101 · ${await when(1)} Waiting for us`
    && await ad.locator('#ticket-rows .pill-busy').count() === 2 && await ad.locator('#ticket-rows b').count() === 0, await text('#ticket-rows'));
  await shot('tickets');
  await ad.click('[data-ticket-open="1"]'); await ad.waitForSelector('#ticket-answer');
  ok('tickets: a request has its page, with who asks and about which server', await ad.textContent('#admin-body h1') === 'Port 22 is <b>closed</b>' && await text('.ticket-line') === 'Waiting for us #1 · lena@epitech.example · server 101'
    && await ad.getAttribute('.ticket-line a', 'href') === '#servers-101' && await ad.textContent('[data-ticket-state="closed"]') === 'Close' && hash() === '#tickets-1');
  ok('tickets: the message on two lines, with its author', await ad.locator('.msg-body').innerText() === 'I cannot reach my server.\nSince this morning.' && await ad.textContent('.msg-head strong') === 'lena@epitech.example'
    && await ad.locator('.msg.staff').count() === 0);
  await ad.click('#ticket-answer button.primary'); await ad.waitForTimeout(300);
  ok('tickets: an empty answer is not sent', !asked.some((r) => r.startsWith('POST /api/admin/tickets')) && await ad.locator('.thread .msg').count() === 1);
  await ad.fill('#ticket-answer [name=body]', 'Your firewall blocks it.\nRun: ufw allow 22'); await ad.click('#ticket-answer button.primary'); await toasted('Answer sent'); await ad.waitForSelector('.msg.staff');
  ok('tickets: the answer, with who wrote it, and the field empty again', await ad.textContent('.msg.staff .msg-head strong') === ADMIN.email && await ad.locator('.msg.staff .msg-body').innerText() === 'Your firewall blocks it.\nRun: ufw allow 22'
    && await ad.inputValue('#ticket-answer [name=body]') === '');
  ok('tickets: answered, and one less in the menu', await text('.ticket-line') === 'Answered #1 · lena@epitech.example · server 101' && await ad.locator('.ticket-line .pill-busy').count() === 0
    && await number('tickets') === '1');
  await shot('ticket');
  await ad.click('[data-ticket-state="closed"]'); await ad.waitForSelector('[data-ticket-state="open"]');
  ok('tickets: Close', await ad.textContent('[data-ticket-state="open"]') === 'Open again' && await text('.ticket-line') === 'Closed #1 · lena@epitech.example · server 101' && await ad.locator('.ticket-line .pill-closed').count() === 1 && db.prepare('SELECT state FROM tickets WHERE id = 1').get().state === 'closed');
  await ad.click('[data-ticket-state="open"]'); await ad.waitForSelector('[data-ticket-state="closed"]');
  ok('tickets: Open again', await text('.ticket-line') === 'Answered #1 · lena@epitech.example · server 101' && db.prepare('SELECT state FROM tickets WHERE id = 1').get().state === 'open');
  await ad.reload(); await ad.waitForSelector('#ticket-answer');
  ok('tickets: a reload stays on the request', await ad.textContent('#admin-body h1') === 'Port 22 is <b>closed</b>' && await ad.locator('.thread .msg').count() === 2);
  await ad.click('#admin-body [data-back]'); await ad.waitForSelector('[data-ticket-open]');
  ok('tickets: back to the list, the one that waits first', /^A question #2 .* Waiting for us Port 22 .* #1 .* Answered$/.test(await text('#ticket-rows')) && await text('#ticket-summary') === '1 waiting for an answer, 2 open' && hash() === '#tickets',
    await text('#ticket-rows'));
  await ad.goBack(); await ad.waitForSelector('#ticket-answer'); await ad.goForward(); await ad.waitForSelector('[data-ticket-open]');
  ok('tickets: the Back button of the browser shows the request again', await ad.locator('#ticket-answer').count() === 0);
  await ad.click('[data-ticket-open="2"]'); await ad.waitForSelector('#ticket-answer');
  ok('tickets: a request about no server', await text('.ticket-line') === 'Waiting for us #2 · lena@epitech.example' && await ad.locator('.ticket-line a').count() === 0);
  await ad.fill('#ticket-answer [name=body]', 'Five.'); await ad.click('#ticket-answer button[value=close]'); await toasted('Answer sent, request closed'); await ad.waitForSelector('[data-ticket-open]');
  ok('tickets: Send and close returns to the list', /^Port 22 .* #1 .* Answered A question #2 .* Closed$/.test(await text('#ticket-rows')) && await text('#ticket-summary') === '0 waiting for an answer, 1 open'
    && await number('tickets') === '' && hash() === '#tickets' && db.prepare('SELECT state FROM tickets WHERE id = 2').get().state === 'closed', await text('#ticket-rows'));
  await ad.click('[data-ticket-open="2"]'); await ad.waitForSelector('#ticket-answer'); await tab('tickets'); await ad.waitForSelector('[data-ticket-open]');
  ok('tickets: the menu shows the list again', await ad.locator('#ticket-answer').count() === 0 && hash() === '#tickets');
  await ad.goto(`${st.adminUrl}/#tickets-999`); await ad.reload(); await ad.waitForSelector('[data-ticket-open]'); await ad.waitForFunction(() => location.hash === '#tickets');
  ok('tickets: a request that is not there: the list', await ad.locator('#ticket-answer').count() === 0);
  await tab('members'); await ad.waitForSelector('#member-rows tr'); await c.post('/api/tickets/1/messages', { body: 'It still does not work.' });
  await tab('gateway'); await ad.waitForSelector('#nav-tickets .count.alert');
  ok('tickets: on another page too, the number follows', await number('tickets') === '1');
  db.exec('UPDATE ticket_messages SET author_id = NULL WHERE ticket_id = 1'); await tab('tickets'); await ad.click('[data-ticket-open="1"]'); await ad.waitForSelector('#ticket-answer');
  ok('tickets: a message whose author is gone', await ad.textContent('.msg:not(.staff) .msg-head strong') === 'Deleted account' && await ad.textContent('.msg.staff .msg-head strong') === 'Support' && await ad.locator('.thread .msg').count() === 3);
  await ad.click('.ticket-line a'); await ad.waitForSelector('[data-server="101"]');
  ok('tickets: the server of a request opens its page', hash() === '#servers-101'); await ad.goBack(); await ad.waitForSelector('#ticket-answer');
  // A phone: no page is wider than the screen, and the menu folds.
  await ad.setViewportSize({ width: 390, height: 850 });
  const fits = () => ad.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  ok('phone: the request fits', await fits()); await shot('ticket-phone');
  let wide = '';
  for (const [name, mark] of [['servers', '#vm-rows tr'], ['customers', '#user-rows tr'], ['members', '#member-rows tr'], ['gateway', '#gateway-rows tr'], ['tickets', '[data-ticket-open]'], ['activity', '#audit-rows tr'], ['settings', '.settings'], ['about', '.about-version']]) {
    await ad.click('#sidebar-toggle'); await tab(name); await ad.waitForSelector(mark);
    if (!await fits() || await ad.locator('#side-nav').isVisible()) wide += ` ${name}`;
  }
  ok('phone: every page fits, and choosing one folds the menu', wide === '', wide); await shot('about-phone');
  await ad.setViewportSize({ width: 1300, height: 900 });

  // ---- Activity
  await st.customer().post('/api/auth/login', { email: 'nobody@epitech.example', password: 'not-the-password' });
  const line = db.prepare('INSERT INTO audit_log (user_id, vmid, action, detail, ip) VALUES (NULL, ?, ?, ?, ?)');
  line.run(101, 'made_up_action', '{"account":"gone@epitech.example","error":"boom"}', '192.0.2.7');
  line.run(null, 'login', '{"passkey":true}', '192.0.2.8'); line.run(null, 'login_failed', '{"passkey":true,"reason":"unknown key"}', '192.0.2.8');
  line.run(null, 'sso_login_failed', '{"reason":"domain","detail":"x"}', null); line.run(102, 'server_deleted', '{"account":"gone@epitech.example","name":"vps-102","owner":"lena"}', null);
  line.run(null, 'tailscale_connected', '{"hostname":"web01"}', null); line.run(null, 'power_start', 'not json', null);
  await tab('activity'); await ad.waitForSelector('#audit-rows tr');
  const rows = await ad.locator('#audit-rows tr').count();
  const row = (words) => text(`#audit-rows tr:has-text("${words}") >> nth=0`);
  ok('activity: how many events, the newest first', await text('#audit-summary') === `The last ${rows} events, newest first.` && (await text('#audit-rows tr >> nth=0')).includes('Started server'));
  ok('activity: a line that is not JSON shows without a detail', /^\S.* – Started server$/.test(await row('Started server')), await row('Started server'));
  ok('activity: a failed sign-in, in colour, with the address that was typed', /– Failed sign-in nobody@epitech\.example \S+$/.test(await row('nobody@epitech.example'))
    && await ad.locator('#audit-rows tr.row-warn:has-text("nobody@epitech.example") td:nth-child(3) .muted').innerText() === 'nobody@epitech.example');
  ok('activity: who, of an account that is gone, the error, the server and the address', (await row('made_up_action')).endsWith('gone@epitech.example made_up_action boom 101 192.0.2.7'), await row('made_up_action'));
  ok('activity: a passkey', (await row('Signed in with a passkey')).endsWith('– Signed in with a passkey 192.0.2.8') && (await row('passkey: unknown key')).endsWith('– Failed sign-in passkey: unknown key 192.0.2.8'));
  ok('activity: why single sign-on failed, in colour', (await row('Failed single sign-on')).endsWith('– Failed single sign-on domain') && await ad.locator('#audit-rows tr.row-warn:has-text("Failed single sign-on")').count() === 1);
  ok('activity: a deleted server says all it holds, a host name alone', (await row('Deleted server')).endsWith('gone@epitech.example Deleted server vps-102 lena 102') && (await row('Connected to Tailscale')).endsWith('– Connected to Tailscale web01'));
  ok('activity: what the admin did here, with who', (await row('Removed from the list of members')).includes(`${ADMIN.email} Removed from the list of members bob@epitech.example`)
    && (await row('Added to the list of members')).includes(`${ADMIN.email} Added to the list of members`) && (await row('Removed a website name')).includes(`${ADMIN.email} Removed a website name blog 101`));
  ok('activity: only the failures are in colour', await ad.locator('#audit-rows tr.row-warn').count() === 3);
  await shot('activity');
  await ad.click('#audit-filter'); await ad.keyboard.type('192.0.2.8', { delay: 20 });
  ok('activity: the filter reads the address, and keeps the focus', await ad.locator('#audit-rows tr').count() === 2 && await ad.evaluate(() => document.activeElement.id) === 'audit-filter' && await text('#audit-summary') === `The last ${rows} events, newest first.`);
  await ad.fill('#audit-filter', 'FAILED SIGN-IN'); ok('activity: the filter reads the action, whatever the case', await ad.locator('#audit-rows tr').count() === 2 && await ad.locator('#audit-rows tr.row-warn').count() === 2);
  await ad.fill('#audit-filter', 'gone@epitech.example'); ok('activity: the filter reads the person', await ad.locator('#audit-rows tr').count() === 2);
  await ad.fill('#audit-filter', 'vps-102'); ok('activity: the filter reads the detail', await ad.locator('#audit-rows tr').count() === 1);
  await ad.fill('#audit-filter', 'nothing-like-it'); ok('activity: no event matches', await text('#audit-rows') === 'No event matches.');
  await ad.fill('#audit-filter', '');
  await st.customer().post('/api/auth/login', { email: 'later@epitech.example', password: 'not-the-password' }); await ad.waitForTimeout(400);
  ok('activity: a new event waits for Refresh', await ad.locator('#audit-rows tr:has-text("later@epitech.example")').count() === 0);
  await ad.click('[data-refresh-audit]'); await ad.waitForSelector('#audit-rows tr:has-text("later@epitech.example")');
  ok('activity: Refresh shows it, first', (await text('#audit-rows tr >> nth=0')).includes('later@epitech.example') && await text('#audit-summary') === `The last ${rows + 1} events, newest first.`);

  // ---- About
  ok('about: the menu says that a release is newer', await ad.textContent('#nav-about') === `Version ${version}-dev` && await ad.getAttribute('#nav-about', 'title') === 'Version 99.1.0 is available'
    && await ad.locator('#nav-about.has-update').count() === 1);
  const before = releases.asked;
  await tab('about'); await ad.waitForSelector('.about-version');
  ok('about: the version, and that it is not a release', await ad.textContent('.about-version') === `v${version}-dev` && await text('.about-head .pill.pill-busy') === 'Development build');
  ok('about: a newer release, with its day and a link', await text('.about .notice.warn.about-notice') === `Version 99.1.0 is available, released ${await ad.evaluate(() => new Date('2026-12-01T10:00:00Z').toLocaleDateString())}. See what's new.`
    && await ad.getAttribute('.about-notice a', 'href') === 'https://example.com/releases/v99.1.0' && await ad.getAttribute('.about-notice a', 'target') === '_blank' && await ad.getAttribute('.about-notice a', 'rel') === 'noopener noreferrer');
  const specs = await text('.about dl.specs.cols-3');
  ok('about: what runs', new RegExp(`^Version ${version}-dev Commit – Built – Running since \\S.* \\(\\d+ min\\) Node\\.js ${process.version.replace(/\./g, '\\.')} Source github\\.com/sebastianflint/pve-panel$`).test(specs), specs);
  ok('about: when it was checked, without asking GitHub again', /^Check for updates now Last checked \S/.test(await text('.about > .row')) && releases.asked === before);
  await shot('about');
  Object.assign(releases, { tag: 'v0.0.1', delay: 700 }); await ad.click('[data-check-updates]'); await ad.waitForTimeout(150);
  ok('about: the button waits while GitHub is asked', await ad.locator('[data-check-updates]').isDisabled() && await ad.textContent('[data-check-updates]') === 'Checking…');
  await ad.waitForSelector('.about-notice.ok');
  ok('about: Check now asks GitHub: nothing newer', releases.asked === before + 1 && await text('.about-notice') === "You're running the latest release." && await ad.locator('.about-notice.warn').count() === 0
    && await ad.textContent('[data-check-updates]') === 'Check for updates now' && await ad.locator('[data-check-updates]').isEnabled());
  ok('about: the menu follows', await ad.locator('#nav-about.has-update').count() === 0 && await ad.getAttribute('#nav-about', 'title') === 'About this version');
  Object.assign(releases, { status: 500, delay: 0 }); await ad.click('[data-check-updates]'); await ad.waitForSelector('.about-notice:has-text("Couldn\'t check")');
  ok('about: GitHub fails: said, with the reason', await text('.about-notice') === "Couldn't check for updates. GitHub answered 500" && await ad.locator('.about-notice.warn, .about-notice.ok').count() === 0);
  releases.status = 404; await ad.click('[data-check-updates]'); await ad.waitForSelector('.about-notice:has-text("no releases")');
  ok('about: no release yet', await text('.about-notice') === 'no releases published yet (or the repository is private)');
  ok('about: nothing on how to update another kind of install', !/docker|portainer|compose/i.test(await text('.about')));
  await tab('members'); await ad.waitForSelector('#member-rows tr'); await ad.click('#nav-about'); await ad.waitForSelector('.about-version');
  ok('about: the version of the menu opens the page', await ad.getAttribute('#nav-about', 'aria-current') === 'true' && hash() === '#about' && await ad.textContent('#admin-body h1') === 'About');

  // A page that was left must not go on asking the API, also when the window gets the focus again.
  await tab('account'); await ad.waitForSelector('#admin-2fa'); await ad.waitForTimeout(400); asked.length = 0;
  await ad.evaluate(() => { window.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); }); await ad.waitForTimeout(600);
  ok('a page that was left asks nothing more', !asked.some((r) => /\/api\/admin\/(students|gateway|audit|about|tickets)/.test(r)), asked.join());
  ok('no error', !errs.length, errs.join());
} catch (e) { console.log('FAIL ', e.message.slice(0, 700)); process.exitCode = 1; } finally { await b.close(); db.close(); await st.stop(); github.close(); }
