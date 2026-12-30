// The shell of the administration (the top bar, the tabs and their numbers, signing out, a session that ends) in a real browser, with screenshots.
// Each line of the output is one check. What a tab shows is for the tests of the tabs: admin-lists, admin-customers, admin-settings.
// PW_CHROMIUM_PATH=/path/to/chromium node test/pages/admin-shell.mjs [DIRECTORY_OF_THE_SCREENSHOTS]
import { mkdtempSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { startStack, ADMIN, totp } from '../support/stack.mjs';
const out = process.argv[2] ?? mkdtempSync(`${tmpdir()}/pages-`);
const ok = (n, v, x = '') => { console.log(v ? 'OK   ' : 'FAIL ', n, x); if (!v) process.exitCode = 1; };
const version = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
const PASSWORD = 'another-long-password', LENA = 'lena@epitech.example', ZOE = 'zoe@epitech.example', SECOND = 'second@example.com';
// In place of GitHub: which release is the latest. A check changes the answer.
const releases = { tag: 'v99.1.0' };
const github = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ tag_name: releases.tag, html_url: `https://example.com/releases/${releases.tag}`, published_at: '2026-12-01T10:00:00Z' }));
});
await new Promise((r) => github.listen(0, '127.0.0.1', r));
const st = await startStack({ env: { PANEL_NAME: 'TekitUp', SITES_DOMAIN: 'app.tekitup.fr', SITES_GATEWAY: '2a0c:b641:891:205::2', PORTS_HOST: '191.96.88.70',
  UPDATE_CHECK: 'true', UPDATE_CHECK_URL: `http://127.0.0.1:${github.address().port}/latest` } });
const c = await st.customerWith(LENA);
const api = await st.adminSession();
await api.post('/api/admin/users', { email: SECOND, password: PASSWORD, isAdmin: true });
const db = new DatabaseSync(st.dir + '/panel.db');
// Before the admin signs in: one request waits, and one person signed in who is not a member.
await c.post('/api/tickets', { subject: 'A question', body: 'How many servers may I have?' });
db.exec(`UPDATE users SET os = 'refused' WHERE id = ${c.userId}`);
const b = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH, args: ['--no-sandbox'] });
const errs = [];
const asked = []; // what the page asks the API
try {
  const ctx = await b.newContext({ viewport: { width: 1300, height: 900 }, colorScheme: 'light' });
  const ad = await ctx.newPage();
  ad.setDefaultTimeout(14000); ad.on('pageerror', (e) => errs.push(String(e))); ad.on('request', (r) => asked.push(`${r.method()} ${new URL(r.url()).pathname}`));
  const shot = (n) => ad.screenshot({ path: `${out}/${n}.png`, fullPage: true });
  const tab = (name) => ad.click(`[data-admin-tab="${name}"]`);
  const text = async (sel) => (await ad.locator(sel).innerText()).replace(/\s+/g, ' ').trim();
  const signIn = async (email, password) => { await ad.fill('[name=email]', email); await ad.fill('[name=password]', password); await ad.keyboard.press('Enter'); };
  const focused = () => ad.evaluate(() => document.activeElement?.getAttribute('name') ?? '');
  const marked = () => ad.locator('[data-admin-tab][aria-selected="true"]').evaluateAll((all) => all.map((t) => t.dataset.adminTab).join());
  // The numbers on the tabs, as "tab=number (title)".
  const numbers = () => ad.locator('.tab-count').evaluateAll((all) => all.map((n) => `${n.closest('[data-admin-tab]').dataset.adminTab}=${n.textContent} (${n.title})`).join(' '));
  const number = (name, n) => ad.waitForFunction(([t, want]) => (document.querySelector(`[data-admin-tab="${t}"] .tab-count`)?.textContent ?? '') === want, [name, n]);
  const dot = () => ad.evaluate(() => getComputedStyle(document.querySelector('#version-badge'), '::after').content !== 'none');
  // What shows that the page of a tab is open.
  const pages = { users: '#user-form', members: '#members-form', gateway: '#gateway-filter', tickets: '[data-ticket-open]', activity: '[data-refresh-audit]',
    account: '#admin-2fa', settings: '.settings', about: '.about-version', servers: '#vm-filter' };
  const open = async (name) => { await tab(name); await ad.waitForSelector(pages[name]); };

  // ---- Somebody who is not an administrator
  // The panel and the administration have the same host name here: the browser sends the session of the customer to both.
  await ctx.addCookies([...c.cookies].map(([name, value]) => ({ name, value, url: st.adminUrl })));
  await ad.goto(st.adminUrl); await ad.waitForSelector('#login-form:visible');
  ok('the session of a customer does not open the administration', await ad.locator('#app-view').isHidden() && await ad.locator('[data-admin-tab]').count() === 0);
  await signIn(LENA, PASSWORD); await ad.waitForSelector('#login-error:not(:empty)');
  ok('a customer cannot sign in there: a sentence, no tab, and nothing asked of the administration', await ad.textContent('#login-error') === 'Email or password is incorrect'
    && await ad.locator('#app-view').isHidden() && await ad.locator('[data-admin-tab]').count() === 0 && !asked.some((r) => r.includes('/api/admin/')), asked.join());

  // ---- The administration opens
  await signIn(ADMIN.email, ADMIN.password); await ad.waitForSelector(pages.servers); await ad.waitForSelector('#version-badge:visible'); await number('users', '1');
  ok('the top bar: the name of the panel with its mark, the version, who is signed in', await text('header.topbar') === `TekitUp Administration v${version}-dev ${ADMIN.email} Sign out`
    && await ad.locator('.topbar .brand [data-brand-mark] .brand-mark').count() === 1 && await ad.textContent('#account-email') === ADMIN.email
    && await ad.title() === 'Administration – TekitUp' && await ad.locator('#login-view').isHidden(), await text('header.topbar'));
  const names = await ad.locator('#admin-view .tabs[role="tablist"] > button.tab[role="tab"]').evaluateAll((all) => all.map((t) => `${t.dataset.adminTab}=${t.querySelector('svg.icon + span').textContent}`).join(' '));
  ok('the tabs, in order, each with an icon, and none for what the panel no longer has', await ad.textContent('#admin-view h1') === 'Administration' && await ad.locator('[data-admin-tab]').count() === 9
    && names === 'servers=Servers users=Customers members=Members gateway=Gateway tickets=Tickets activity=Activity account=Your account settings=Settings about=About', names);
  const states = await ad.locator('[data-admin-tab]').evaluateAll((all) => all.map((t) => t.getAttribute('aria-selected')).join());
  ok('Servers opens first, and its tab alone is marked', states === 'true,false,false,false,false,false,false,false,false' && await ad.locator(pages.servers).count() === 1, states);
  ok('the numbers are there from the start: who is not a member, what waits for an answer', await numbers() === 'users=1 (Not in the list of students) tickets=1 (Waiting for an answer)', await numbers());
  ok('the version has a dot when a release is newer', await ad.locator('#version-badge.has-update').count() === 1 && await dot() && await ad.getAttribute('#version-badge', 'title') === 'Version 99.1.0 is available');
  await shot('shell');

  // ---- Each tab opens its page
  let each = '';
  for (const name of Object.keys(pages)) {
    await open(name);
    const others = Object.entries(pages).filter(([other]) => other !== name).map(([, mark]) => mark).join();
    if (await marked() !== name || await ad.locator(others).count() !== 0) each += ` ${name}`;
  }
  ok('each tab opens its page, alone, and is the one that is marked', each === '', each);
  await open('account'); await ad.waitForSelector('#admin-2fa [data-enable]'); await ad.waitForSelector('#admin-passkeys [data-add-passkey]');
  ok('"Your account": two-factor and the passkeys of the admin', await text('#admin-2fa .twofa-title') === 'Two-factor authentication Off' && await text('#admin-passkeys .twofa-title') === 'Passkeys None');

  // ---- The numbers follow
  await c.post('/api/tickets', { subject: 'Another one', body: 'And a second server?' });
  const zoe = await st.customerWith(ZOE); db.exec(`UPDATE users SET os = 'refused' WHERE id = ${zoe.userId}`);
  await open('activity'); await number('tickets', '2');
  ok('a new request is counted at the next change of tab, whatever the tab', await marked() === 'activity');
  await open('servers'); await number('users', '2');
  ok('a new person who is not a member is counted when a page asks for the accounts', await numbers() === 'users=2 (Not in the list of students) tickets=2 (Waiting for an answer)', await numbers());
  await open('users'); await ad.click(`tr:has-text("${ZOE}") [data-approve]`); await ad.click('#confirm-ok'); await number('users', '1');
  await ad.click(`tr:has-text("${LENA}") [data-approve]`); await ad.click('#confirm-ok'); await number('users', '');
  ok('Customers: each approval is one less, and no number is left for nobody', await numbers() === 'tickets=2 (Waiting for an answer)', await numbers());
  asked.length = 0; await open('tickets'); await ad.waitForTimeout(300);
  ok('Tickets shows the list that was asked for its number: one request, not two', asked.filter((r) => r === 'GET /api/admin/tickets').length === 1, asked.join());
  await ad.click('[data-ticket-open="2"]'); await ad.fill('#ticket-answer [name=body]', 'Yes.'); await ad.click('#ticket-answer button[value=close]'); await number('tickets', '1');
  await ad.click('[data-ticket-open="1"]'); await ad.fill('#ticket-answer [name=body]', 'Four.'); await ad.click('#ticket-answer button.primary'); await number('tickets', '');
  ok('Tickets: each answer is one less, and no number is left for nothing', await numbers() === '', await numbers());

  // ---- What stays from one tab to the other
  await open('servers'); await ad.fill('#vm-filter', 'kept-s'); await open('members'); await ad.fill('#members-filter', 'kept-m'); await open('gateway'); await ad.fill('#gateway-filter', 'kept-g');
  await open('servers'); const s = await ad.inputValue('#vm-filter'); await open('members'); const m = await ad.inputValue('#members-filter'); await open('gateway');
  ok('the filters of Servers, Members and Gateway stay, each its own', `${s} ${m} ${await ad.inputValue('#gateway-filter')}` === 'kept-s kept-m kept-g');
  await open('members'); const before = await ad.textContent('#members-count'); await api.post('/api/admin/students', { emails: 'amy@epitech.example' });
  await tab('members'); await ad.waitForFunction((was) => document.querySelector('#members-count') && document.querySelector('#members-count').textContent !== was, before);
  ok('a click on the open tab asks its page again, and the filter stays', before === '(2)' && await ad.textContent('#members-count') === '(3)' && await ad.inputValue('#members-filter') === 'kept-m' && await marked() === 'members');

  // ---- The version
  await ad.click('#version-badge'); await ad.waitForSelector(pages.about);
  ok('the version of the top bar opens About', await marked() === 'about' && await ad.locator(pages.members).count() === 0);
  releases.tag = 'v0.0.1'; await ad.click('[data-check-updates]'); await ad.waitForSelector('.about-notice.ok');
  ok('the dot goes when About finds nothing newer', await ad.locator('#version-badge.has-update').count() === 0 && !(await dot()) && await ad.getAttribute('#version-badge', 'title') === 'About this version'
    && await ad.textContent('#version-badge') === `v${version}-dev`);

  // ---- A reload, and a session that ends while a tab is open
  await ad.reload(); await ad.waitForSelector(pages.servers);
  ok('a reload: still signed in, and Servers again', await ad.locator('#login-view').isHidden() && await marked() === 'servers' && await ad.textContent('#account-email') === ADMIN.email && await ad.inputValue('#vm-filter') === '');
  await open('members'); await ad.fill('#members-filter', 'amy'); await ctx.clearCookies();
  await tab('gateway'); await ad.waitForSelector('#login-form:visible'); await ad.waitForFunction(() => document.activeElement?.getAttribute('name') === 'email');
  await ad.keyboard.type('someone@example.com'); await ad.waitForTimeout(900);
  ok('a session that ended: the sign-in comes, once, and without an error', await ad.locator('#app-view').isHidden() && await ad.locator('#login-form').count() === 1 && await focused() === 'email'
    && await ad.inputValue('[name=email]') === 'someone@example.com' && await ad.locator('#toasts .toast.error').count() === 0);
  await signIn(ADMIN.email, ADMIN.password); await ad.waitForSelector(pages.gateway); const where = await marked(); await open('members');
  ok('signed in again: the tab that was asked for, and the filter as it was', where === 'gateway' && await ad.inputValue('#members-filter') === 'amy' && await ad.locator('#member-rows tr').count() === 1);

  // ---- Sign out, and the next person
  await open('users'); await ad.waitForSelector(`tr:has-text("${LENA}")`); await ad.waitForFunction(() => !document.querySelector('#toasts .toast')); asked.length = 0;
  await ad.click('#logout'); await ad.waitForSelector('#login-form:visible');
  ok('sign out: the sign-in, empty, and nothing of the last person to see', await ad.locator('#app-view').isHidden() && await ad.inputValue('[name=email]') === '' && await ad.inputValue('[name=password]') === ''
    && await focused() === 'email' && !(await ad.locator('body').innerText()).includes('@'), await text('body'));
  ok('sign out: the session is over', asked.includes('POST /api/auth/logout') && await ad.evaluate(() => fetch('/api/auth/me').then((r) => r.status)) === 401);
  await ad.reload(); await ad.waitForSelector('#login-form:visible');
  ok('sign out: a reload shows the sign-in too', await ad.locator('#app-view').isHidden() && await ad.locator('[data-admin-tab]').count() === 0);
  await signIn(SECOND, PASSWORD); await ad.waitForSelector('#app-view:visible'); await open('users'); await ad.waitForSelector(`tr:has-text("${SECOND}")`);
  ok('the next admin: their address in the top bar, and Customers knows who they are', await ad.textContent('#account-email') === SECOND && await text(`tr:has-text("${SECOND}") td >> nth=0`) === `${SECOND} (you)`
    && await text(`tr:has-text("${ADMIN.email}") td >> nth=0`) === ADMIN.email);
  const theirs = st.admin(); await theirs.post('/api/auth/login', { email: SECOND, password: PASSWORD });
  await theirs.post('/api/account/2fa/activate', { code: totp((await theirs.post('/api/account/2fa/setup')).json.key) });
  await open('account'); await ad.waitForSelector('#admin-2fa .twofa-title');
  ok('the next admin: "Your account" is their own security', await text('#admin-2fa .twofa-title') === 'Two-factor authentication On');
  await shot('shell-account');
  ok('no error', !errs.length, errs.join());
} catch (e) { console.log('FAIL ', e.message.slice(0, 700)); process.exitCode = 1; } finally { await b.close(); db.close(); await st.stop(); github.close(); }
