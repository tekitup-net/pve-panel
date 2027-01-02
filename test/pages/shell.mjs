// What is around the pages of the customer panel (the menu, the addresses, the theme, the notice, the rules, signing
// out, the refresh) in a real browser, with screenshots. Each line of the output is one check.
// PW_CHROMIUM_PATH=/path/to/chromium node test/pages/shell.mjs [DIRECTORY_OF_THE_SCREENSHOTS]
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { startStack } from '../support/stack.mjs';
const out = process.argv[2] ?? mkdtempSync(`${tmpdir()}/pages-`);
const ok = (n, v, x = '') => { console.log(v ? 'OK   ' : 'FAIL ', n, x); if (!v) process.exitCode = 1; };
const st = await startStack({ env: { PANEL_NAME: 'TekitUp', SITES_DOMAIN: 'app.tekitup.fr', SITES_GATEWAY: '2a0c:b641:891:205::2', PORTS_HOST: '191.96.88.70' } });
const LENA = 'lena@epitech.example', NOOR = 'noor@epitech.example';
const c = await st.customerWith(LENA);
const n = await st.customerWith(NOOR);
const a = await st.adminSession();
const db = new DatabaseSync(st.dir + '/panel.db');
const b = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH, args: ['--no-sandbox'] });
const errs = [];
const open = async (scheme = 'light') => {
  const pg = await (await b.newContext({ viewport: { width: 1300, height: 900 }, colorScheme: scheme })).newPage();
  pg.setDefaultTimeout(14000); pg.on('pageerror', (e) => errs.push(String(e)));
  return pg;
};
const signIn = async (pg, email) => { await pg.fill('[name=email]', email); await pg.fill('[name=password]', 'another-long-password'); await pg.keyboard.press('Enter'); };
try {
  // Lena has one server and something of every service; Noor has nothing, and has not read the rules.
  db.exec(`UPDATE users SET rules = '2026-12-27' WHERE id = ${c.userId}`);
  const cfg = { cores: 2, sockets: 1, memory: 4096, ostype: 'l26', boot: 'order=virtio0', virtio0: 'proxmox-storage:1/a.qcow2,size=32G', ipconfig0: 'ip=10.40.20.5/24,gw=10.40.20.254,ip6=2a0c:b641:891:1::5/64,gw6=2a0c:b641:891:1::1' };
  st.mock.vms.get(101).cfg = cfg; st.mock.vms.get(102).cfg = cfg;
  await a.put('/api/admin/vms/101', { userId: c.userId });
  db.exec(`INSERT INTO runners (user_id, forge, url, state) VALUES (${c.userId}, 'github', 'https://github.com/you/one', 'online'), (${c.userId}, 'gitlab', 'https://gitlab.com', 'asked');
    INSERT INTO sites (name, user_id, vmid, address) VALUES ('blog', ${c.userId}, 101, '2a0c:b641:891:1::5');
    INSERT INTO ports (port, user_id, vmid, target, address) VALUES (20001, ${c.userId}, 101, 25565, '2a0c:b641:891:1::5'), (20002, ${c.userId}, 101, 5432, '2a0c:b641:891:1::5'), (20003, ${c.userId}, 101, 6379, '2a0c:b641:891:1::5')`);
  await c.post('/api/tickets', { subject: 'A question', body: 'Hello' });
  const account = (await c.get('/api/account')).json;
  const name = Object.fromEntries((await a.get('/api/admin/vms')).json.map((v) => [v.vmid, v.name]));

  const h = await open();
  const asked = []; // what the page asks the API, and when
  h.on('request', (r) => asked.push({ at: Date.now(), what: `${r.method()} ${new URL(r.url()).pathname}` }));
  const shot = (name) => h.screenshot({ path: `${out}/${name}.png`, fullPage: true });
  const titled = (title, pg = h) => pg.waitForSelector(`#detail h1:text-is("${title}")`);
  const hash = (pg = h) => new URL(pg.url()).hash;
  const menu = (pg = h) => pg.$$eval('#rack-actions .nav-item', (els) => els.map((e) => `${e.id}: ${[...e.querySelectorAll('span')].map((s) => s.textContent).join(' ').trim()}`).join(', '));
  const current = () => h.$$eval('#rack-actions .nav-item', (els) => els.filter((e) => e.getAttribute('aria-current') === 'true').map((e) => e.id).join());
  // A page that loads at this address, with the session of before.
  const at = async (address, title) => { await h.goto('about:blank'); await h.goto(`${st.customerUrl}/${address}`); await titled(title); };
  const signedOut = async () => { await h.waitForSelector('[name=email]'); return await h.locator('#app-view').isHidden() && await h.locator('#detail > *').count() === 0; };
  // The time between two readings of the list of servers, in ms, since `from`.
  const rhythm = (from) => asked.filter((r) => r.at >= from && r.what === 'GET /api/vms').map((r, i, all) => r.at - all[i - 1]?.at).slice(1);
  const every = (from, seconds) => { const gaps = rhythm(from); return gaps.length > 0 && gaps.every((g) => Math.abs(g - seconds * 1000) < 1500); };

  // ---- The menu
  await h.goto(st.customerUrl); await signIn(h, LENA); await titled('Servers');
  ok('menu: the services in order, each with how many the person has', await menu() === 'nav-overview: Servers 1, nav-runners: CI runners 2, nav-sites: Websites 1, nav-ports: Ports 3, nav-support: Support 1', await menu());
  ok('menu: who is signed in', await h.textContent('#account-email') === LENA);
  ok('version: under the menu', await h.locator('#panel-version').isVisible() && await h.textContent('#panel-version') === `Version ${account.panelVersion}` && !!account.panelVersion);
  ok('notice: none, nothing shown', await h.locator('#site-notice').isHidden());
  await shot('shell');
  for (const [id, title, address] of [['nav-runners', 'CI runners', '#runners'], ['nav-sites', 'Websites', '#sites'], ['nav-ports', 'Ports', '#ports'], ['nav-support', 'Support', '#support'], ['nav-overview', 'Servers', '']]) {
    await h.click(`#${id}`); await titled(title);
    ok(`menu: ${title} opens, is marked, and has its address`, await current() === id && hash() === address, `${await current()} ${hash()}`);
  }
  await h.click('#nav-account'); await titled('Account');
  await h.waitForSelector('#account-activity li');
  ok('account: its sign-ins, with the address', /^Signed in .+ – [0-9a-f.:]+$/.test((await h.locator('#account-activity li').first().innerText()).replace(/\s+/g, ' ').trim()), await h.locator('#account-activity li').first().innerText());
  ok('menu: the address of the person opens their account, and no service is marked', hash() === '#account' && await current() === '' && (await h.textContent('#detail .lede')).includes(LENA));

  // ---- The addresses
  for (const [address, title, marked] of [['#runners', 'CI runners', 'nav-runners'], ['#sites', 'Websites', 'nav-sites'], ['#ports', 'Ports', 'nav-ports'], ['#support', 'Support', 'nav-support'],
    ['#support-1', 'A question', 'nav-support'], ['#account', 'Account', ''], ['#101', name[101], 'nav-overview']]) {
    await at(address, title);
    ok(`address ${address}: its page, and the address stays`, await current() === marked && hash() === address, `${await current()} ${hash()}`);
  }
  // A link from a page to another one (here: how to ask for a public IPv4), and the Back button after it.
  await h.click('.specs a[href="#support"]'); await titled('Support');
  ok('a link to Support in a page: the page Support, marked in the menu', await current() === 'nav-support' && hash() === '#support', `${await current()} ${hash()}`);
  await h.goBack(); await titled(name[101]);
  ok('Back after it: the page it came from', await current() === 'nav-overview' && hash() === '#101', `${await current()} ${hash()}`);
  for (const address of ['#999', '#nowhere']) {
    await at(address, 'Servers');
    ok(`address ${address}, which is nothing: the servers, and the address goes`, await current() === 'nav-overview' && hash() === '' && await h.locator('.server-row').count() === 1);
  }
  await h.click('#nav-ports'); await titled('Ports'); await h.click('#nav-support'); await titled('Support'); await h.click('#nav-account'); await titled('Account');
  await at('', 'Ports');
  ok('no address: the service used last, which Support and the account are not', await current() === 'nav-ports' && hash() === '#ports');
  await h.click('#nav-overview'); await titled('Servers');

  // ---- The menu on a phone
  const expanded = () => h.getAttribute('#sidebar-toggle', 'aria-expanded');
  await h.setViewportSize({ width: 390, height: 850 });
  ok('phone: the menu is closed', await h.locator('#rack-actions').isHidden() && await expanded() === 'false');
  await h.click('#sidebar-toggle');
  ok('phone: the button opens it', await h.locator('#nav-runners').isVisible() && await h.locator('#logout').isVisible() && await expanded() === 'true');
  await shot('phone-menu');
  await h.click('#sidebar-toggle');
  ok('phone: and closes it', await h.locator('#rack-actions').isHidden() && await expanded() === 'false');
  await h.click('#sidebar-toggle'); await h.click('#nav-runners'); await titled('CI runners');
  ok('phone: a choice closes it', await h.locator('#rack-actions').isHidden() && await expanded() === 'false');
  await h.setViewportSize({ width: 1300, height: 900 }); await h.click('#nav-overview'); await titled('Servers');

  // ---- The theme
  const ground = () => h.evaluate(() => getComputedStyle(document.querySelector('#app-view')).backgroundColor);
  const light = await ground();
  ok('theme: the button offers the other one', await h.textContent('#theme') === 'Switch to dark theme');
  await h.click('#theme'); const dark = await ground();
  ok('theme: dark at once, and the button offers light', dark !== light && await h.textContent('#theme') === 'Switch to light theme', `${light} ${dark}`);
  await shot('dark');
  await at('', 'Servers');
  ok('theme: kept after a reload', await ground() === dark && await h.textContent('#theme') === 'Switch to light theme');
  await h.click('#theme');
  ok('theme: and back', await ground() === light && await h.textContent('#theme') === 'Switch to dark theme');

  // ---- The rules, to read again
  const before = asked.length;
  const rulesClosed = () => h.waitForFunction(() => !document.querySelector('#rules').open);
  await h.click('#show-rules'); await h.waitForSelector('#rules[open]');
  ok('rules to read again: Close, and nothing to accept', await h.locator('#rules [value=read]').isVisible() && await h.locator('#rules [data-accept]:visible').count() === 0);
  await h.click('#rules [value=read]'); await rulesClosed();
  await h.click('#show-rules'); await h.waitForSelector('#rules[open]'); await h.keyboard.press('Escape'); await rulesClosed(); await h.waitForTimeout(300);
  ok('rules to read again: Close and Escape close them, and nothing is sent', await h.locator('#rules[open]').count() === 0 && await h.locator('#app-view').isVisible()
    && !asked.slice(before).some((r) => r.what.startsWith('POST')));

  // ---- The notice for everybody, and the refresh of every 10 s
  const notice = (text) => a.put('/api/admin/settings/notice', { text });
  await notice('Maintenance on Monday'); await h.waitForSelector('#site-notice:text-is("Maintenance on Monday")');
  ok('notice: comes by itself on an open page', await h.locator('#site-notice').isVisible());
  await shot('notice');
  await at('#runners', 'CI runners');
  ok('notice: there when a page opens, whatever the page', await h.locator('#site-notice').isVisible() && await h.textContent('#site-notice') === 'Maintenance on Monday');
  await h.click('#site-notice button'); await h.waitForSelector('#site-notice', { state: 'hidden' });
  await at('', 'CI runners'); await h.click('#nav-overview'); await titled('Servers');
  ok('notice: closed with its cross, and it stays closed on the next page', await h.locator('#site-notice').isHidden());
  const quiet = Date.now();
  await notice('Maintenance is over'); await h.waitForSelector('#site-notice:text-is("Maintenance is over")');
  ok('notice: another message shows again after a closed one', await h.locator('#site-notice').isVisible());
  await notice(''); await h.waitForFunction(() => document.querySelector('#site-notice').hidden);
  ok('notice: goes when there is none', await h.textContent('#site-notice') === '');
  ok('refresh: every 10 s when nothing is expected', every(quiet, 10), rhythm(quiet).join());

  // ---- A server that appears and disappears, and the refresh of every 5 s
  const rows = () => h.locator('.server-row').count();
  const servers = () => h.textContent('#nav-overview .count');
  await a.put('/api/admin/vms/102', { userId: c.userId }); db.exec("UPDATE vms SET state = 'creating', progress = 'Installing' WHERE vmid = 102");
  await h.waitForSelector('.server-row[data-vmid="102"]:has-text("Setting up")');
  ok('a server that appears: in the list and in the number of the menu, by itself', await rows() === 2 && await servers() === '2');
  const making = Date.now(); await h.waitForTimeout(11500);
  ok('refresh: every 5 s while a server is made', every(making, 5), rhythm(making).join());
  db.exec('DELETE FROM vms WHERE vmid = 102'); await h.waitForSelector('.server-row[data-vmid="102"]', { state: 'detached' });
  ok('a server that disappears: out of the list and of the number', await rows() === 1 && await servers() === '1');
  await a.put('/api/admin/vms/102', { userId: c.userId }); await h.waitForSelector('.server-row[data-vmid="102"]');
  await h.click('.server-row[data-vmid="102"]'); await titled(name[102]);
  ok('a server: its page has its address', hash() === '#102' && await current() === 'nav-overview');
  db.exec('DELETE FROM vms WHERE vmid = 102'); await titled('Servers');
  ok('a server that disappears while its page is open: the servers come back', hash() === '' && await rows() === 1 && await servers() === '1');

  // ---- Nothing is asked while nobody looks
  await h.evaluate(() => Object.defineProperty(document, 'hidden', { value: true, configurable: true }));
  await h.waitForTimeout(1500); const away = Date.now(); await h.waitForTimeout(12000);
  ok('refresh: nothing while the tab is hidden', !asked.some((r) => r.at >= away && r.what.startsWith('GET /api/')), asked.filter((r) => r.at >= away).map((r) => r.what).join());
  await h.evaluate(() => { delete document.hidden; });
  await h.waitForRequest((r) => new URL(r.url()).pathname === '/api/vms');
  ok('refresh: again when the tab shows', true);

  // ---- A session that ends while a page is open
  await at('#runners', 'CI runners');
  await h.context().clearCookies();
  ok('session ended: the sign-in comes, and the page goes', await signedOut());
  await h.fill('[name=email]', LENA); await h.waitForTimeout(1500); const gone = Date.now(); await h.waitForTimeout(11000);
  ok('session ended: the sign-in comes once, what is typed stays', await h.inputValue('[name=email]') === LENA);
  ok('session ended: nothing asks the API behind the sign-in', !asked.some((r) => r.at >= gone && r.what.includes('/api/')), asked.filter((r) => r.at >= gone).map((r) => r.what).join());
  await h.fill('[name=password]', 'another-long-password'); await h.keyboard.press('Enter'); await titled('CI runners');
  ok('session ended: signing in again opens the same page', hash() === '#runners' && await current() === 'nav-runners');

  // ---- Signing out, and the next person
  await h.click('#nav-overview'); await h.click('.server-row[data-vmid="101"]'); await titled(name[101]);
  await h.click('#logout');
  ok('sign out: the sign-in, nothing of the page behind it, and no address', await signedOut() && hash() === '' && await h.inputValue('[name=email]') === '');
  await signIn(h, NOOR); await h.waitForSelector('#rules[open]');
  ok('the next person: the rules before anything else', await h.textContent('#account-email') === NOOR && await h.locator('#rules [value=read]').isHidden()
    && await h.locator('#detail > *').count() === 0);
  await h.click('#rules [value=out]');
  ok('rules: Sign out leaves without accepting', await signedOut() && db.prepare('SELECT rules FROM users WHERE id = ?').get(n.userId).rules === null);
  await signIn(h, NOOR); await h.waitForSelector('#rules[open]'); await h.click('#rules [value=ok]'); await titled('Servers');
  ok('the next person starts on the servers, with a menu of their own', hash() === '' && await current() === 'nav-overview'
    && await menu() === 'nav-overview: Servers, nav-runners: CI runners, nav-sites: Websites, nav-ports: Ports, nav-support: Support', await menu());
  await shot('next-person');
  await h.click('#nav-sites'); await titled('Websites'); const sites = await h.innerText('#detail');
  await h.click('#nav-support'); await titled('Support');
  ok('the next person sees nothing that the last one had', !sites.includes('blog') && !(await h.innerText('#detail')).includes('A question') && await rows() === 0);

  // ---- Services that are off, no version to show, and a computer in dark
  const d = await open('dark');
  const off = (r) => r.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"Not found"}' });
  await d.route('**/api/sites', off); await d.route('**/api/ports', off);
  await d.route('**/api/account', async (r) => { const real = await r.fetch(); await r.fulfill({ response: real, json: { ...await real.json(), panelVersion: null } }); });
  await d.goto(`${st.customerUrl}/#sites`); await signIn(d, LENA); await titled('Servers', d);
  ok('a service that is off: not in the menu', await menu(d) === 'nav-overview: Servers 1, nav-runners: CI runners 2, nav-support: Support 1', await menu(d));
  ok('a service that is off: its address opens the servers', hash(d) === '');
  ok('version: nothing when customers may not see it', await d.locator('#panel-version').isHidden() && await d.textContent('#panel-version') === '');
  ok('theme: the one of the computer until the person chooses', await d.textContent('#theme') === 'Switch to light theme'
    && await d.evaluate(() => getComputedStyle(document.querySelector('#app-view')).backgroundColor) === dark);

  ok('no error', !errs.length, errs.join());
} catch (e) { console.log('FAIL ', e.message.slice(0, 600)); process.exitCode = 1; } finally { await b.close(); db.close(); await st.stop(); }
