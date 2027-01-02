// The pages of the CI runners, in a real browser, with screenshots. Each line of the output is one check.
// PW_CHROMIUM_PATH=/path/to/chromium node test/pages/runners.mjs [DIRECTORY_OF_THE_SCREENSHOTS]
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { startStack, ADMIN } from '../support/stack.mjs';
const out = process.argv[2] ?? mkdtempSync(`${tmpdir()}/pages-`);
const ok = (n, v, x = '') => { console.log(v ? 'OK   ' : 'FAIL ', n, x); if (!v) process.exitCode = 1; };
const st = await startStack({ env: { PANEL_NAME: 'TekitUp' } });
const c = await st.customerWith('lena@epitech.example');
const a = await st.adminSession();
const db = new DatabaseSync(st.dir + '/panel.db');
const b = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH, args: ['--no-sandbox'] });
const errs = [];
const open = async (url, m, p, scheme = 'light') => {
  const pg = await (await b.newContext({ viewport: { width: 1300, height: 900 }, colorScheme: scheme })).newPage();
  pg.setDefaultTimeout(14000); pg.on('pageerror', (e) => errs.push(String(e)));
  await pg.goto(url); await pg.fill('[name=email]', m); await pg.fill('[name=password]', p); await pg.keyboard.press('Enter');
  return pg;
};
const shot = (p, n) => p.screenshot({ path: `${out}/${n}.png`, fullPage: true });
const vm = (address, body) => fetch(st.customerUrl + '/api/runner/state', { method: 'POST', headers: { 'x-forwarded-for': address, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const u = c.userId;
try {
  db.exec(`UPDATE users SET rules = '2026-12-27' WHERE id = ${u}`);
  await a.put('/api/admin/vms/101', { userId: u });
  const h = await open(st.customerUrl, 'lena@epitech.example', 'another-long-password');
  await h.waitForSelector('#nav-runners'); await shot(h, 'runners-menu');
  ok('menu: a Services block with Servers and CI runners', await h.locator('.side-label:has-text("Services")').count() === 1);
  await h.click('#nav-runners'); await h.waitForSelector('#runner-new :text("not on our list of members")');
  ok('not a member: no form', await h.locator('#runner-form').count() === 0); await shot(h, 'runners-notmember');

  db.exec("INSERT INTO students (email) VALUES ('lena@epitech.example')");
  await h.waitForSelector('#runner-new :text("not open for your account yet")'); ok('limit 0: service closed for this account', await h.locator('#runner-form').count() === 0);
  db.exec('UPDATE users SET max_runners = 1');
  await h.waitForSelector('#runner-form'); ok('opened by an admin: the form comes by itself', true);
  ok('GitHub: address of the repository, logos in place of names', /Repository/.test(await h.textContent('#runner-url-label')) && /New self-hosted runner/.test(await h.textContent('#runner-help')) && await h.locator('#runner-form .choice .choice-ico svg').count() === 4 && await h.locator('#runner-form .choice:has-text("Forgejo / Codeberg")').count() === 1);
  await shot(h, 'runners-empty');
  await h.click('label:has([name=forge][value=gitlab])');
  ok('GitLab: address of the instance and glrt- token', /Address/.test(await h.textContent('#runner-url-label')) && /glrt-/.test(await h.getAttribute('#runner-form [name=token]', 'placeholder')) && /New project runner/.test(await h.textContent('#runner-help')) && await h.locator('#runner-form [name=uuid], #runner-form [name=labels]').count() === 0);
  await shot(h, 'runners-gitlab');
  await h.click('label:has([name=forge][value=github])');
  await h.fill('#runner-form [name=url]', 'http://github.com/lena/project'); await h.fill('#runner-form [name=token]', 'A1B2C3D4E5F6G7H8I9J0K1L2M3N4O');
  await h.click('#runner-form button'); await h.waitForSelector('#runner-error:not(:empty)');
  ok('address without https: refused, with a sentence under its field', /must start with https/.test(await h.textContent('#runner-error')) && await h.locator('label:has([name=url]) #runner-error').count() === 1 && await h.getAttribute('#runner-form [name=url]', 'aria-invalid') === 'true'); await shot(h, 'runners-error');
  await h.type('#runner-form [name=url]', 'x'); ok('the sentence leaves when the person types', await h.locator('#runner-error').count() === 0 || await h.textContent('#runner-error') === '');
  await h.fill('#runner-form [name=url]', 'https://github.com/lena/project');
  await h.click('#runner-form button'); await h.waitForSelector('#runner-list .pill:has-text("Waiting for a machine")');
  ok('request: waiting, count in the menu', await h.textContent('#nav-runners .count') === '1');
  ok('quota: no form any more', /You have 1 of 1 runner\./.test(await h.textContent('#runner-new')));
  ok('the token never comes back to the browser', !JSON.stringify((await c.get('/api/runners')).json).includes('A1B2C3'));
  await shot(h, 'runners-asked');

  // provision-fr-mlh1 made the VM, then the VM says that the runner is registered.
  db.exec("UPDATE runners SET vmid = 1100, address = '2a0c:b641:891:1::42', state = 'starting'");
  await h.waitForSelector('#runner-list .pill:has-text("Starting")'); ok('VM made: starting, without reloading the page', true);
  ok('the VM says online', (await vm('2a0c:b641:891:1::42', { state: 'online' })).status === 204);
  await h.waitForSelector('#runner-list .pill-running:has-text("Online")'); ok('online, without reloading', true);

  ok('menu: the open service, and no list under the services', await h.getAttribute('#nav-runners', 'aria-current') === 'true' && await h.locator('.sidebar .unit, #list-label').count() === 0);
  ok('menu: a count on each service', await h.textContent('#nav-overview .count') === '1' && await h.textContent('#nav-runners .count') === '1');
  // The admin gives one more, and that one fails.
  const ad = await open(st.adminUrl, ADMIN.email, ADMIN.password);
  await ad.click('#nav-customers'); await ad.click('tr:has-text("lena@epitech.example") a'); await ad.click('[data-customer] [data-limits]');
  await ad.waitForSelector('#limits[open] [name=maxRunners]');
  ok('admin: the number of runners in Limits', await ad.inputValue('#limits [name=maxRunners]') === '1'); await shot(ad, 'runners-limits');
  await ad.fill('#limits [name=maxRunners]', '2'); await ad.click('#limits button[value=ok]'); await ad.waitForFunction(() => !document.querySelector('#limits').open);
  await h.waitForSelector('#runner-form'); ok('admin: saved', db.prepare('SELECT max_runners m FROM users WHERE id = ?').get(u).m === 2);
  await h.waitForSelector('#runner-form'); await h.click('label:has([name=forge][value=forgejo])');
  await h.fill('#runner-form [name=url]', 'https://codeberg.org'); await h.fill('#runner-form [name=token]', 'wrong-token-0123456789');
  await h.fill('#runner-form [name=uuid]', '33834eef"x: y'); await h.click('#runner-form button'); await h.waitForFunction(() => /UUID/.test(document.querySelector('#runner-error').textContent));
  ok('Forgejo: a UUID that is not one is refused', db.prepare("SELECT COUNT(*) n FROM runners WHERE forge = 'forgejo'").get().n === 0);
  await h.fill('#runner-form [name=uuid]', '33834eef-e758-48c4-a676-1745426747aa'); await h.fill('#runner-form [name=labels]', 'debian:docker://node:lts');
  await shot(h, 'runners-forgejo');
  await h.click('#runner-form button'); await h.waitForSelector('#runner-list tr:nth-child(2)');
  ok('Forgejo: the UUID and the labels are kept', db.prepare("SELECT uuid || ' ' || labels v FROM runners WHERE forge = 'forgejo'").get().v === '33834eef-e758-48c4-a676-1745426747aa debian:docker://node:lts');
  db.exec("UPDATE runners SET vmid = 1101, address = '2a0c:b641:891:1::43', state = 'starting' WHERE forge = 'forgejo'");
  await vm('2a0c:b641:891:1::43', { state: 'failed', error: 'su runner: Error: Failed to register runner: unregistered runner' });
  await h.waitForSelector('#runner-list .pill-failed'); ok('failure: the reason is shown', /Failed to register runner/.test(await h.textContent('#runner-list')));
  await shot(h, 'runners-list');
  await h.setViewportSize({ width: 390, height: 850 });
  ok('phone: nothing overflows', await h.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); await shot(h, 'runners-phone');
  await h.setViewportSize({ width: 1300, height: 900 });

  await h.locator('#runner-list tr:has-text("codeberg.org") [data-delete-runner]').click(); await h.waitForSelector('#confirm[open]'); await shot(h, 'runners-delete');
  await h.click('#confirm-ok'); await h.waitForSelector('#runner-list .pill:has-text("Deleting")');
  ok('deletion: asked to provision, the line stays', db.prepare("SELECT COUNT(*) n FROM runners WHERE state = 'deleting' AND token IS NULL").get().n === 1);
  db.exec("DELETE FROM runners WHERE state = 'deleting'");
  await h.waitForSelector('#runner-form'); ok('deleted: the line goes and the form returns', await h.locator('#runner-list tbody tr').count() === 1);
  // With room for one more, the form is new again after a start: the first forge, and nothing typed.
  db.exec('UPDATE users SET max_runners = 3'); await h.click('label:has([name=forge][value=gitlab])');
  await h.fill('#runner-form [name=url]', 'https://gitlab.com'); await h.fill('#runner-form [name=token]', 'glrt-0123456789abcdef');
  await h.click('#runner-form button'); await h.waitForSelector('#runner-list tr:nth-child(2)');
  ok('started with room left: the form is new again', await h.isChecked('[name=forge][value=github]') && await h.textContent('#runner-url-label') === 'Repository' && await h.inputValue('#runner-form [name=url]') === '');
  db.exec("DELETE FROM runners WHERE forge = 'gitlab'; UPDATE users SET max_runners = 2"); await h.waitForFunction(() => document.querySelectorAll('#runner-list tbody tr').length === 1);
  ok('script of the VM: served without a session', (await fetch(st.customerUrl + '/runner-setup.sh')).status === 200);

  await ad.click('[data-customer] [data-delete-user]'); await ad.waitForSelector('#delete-user[open]');
  ok('admin: deleting the account says that its runner goes too', /1 CI runner, deleted with its machine/.test((await ad.locator('#du-plan').innerText()).replace(/\s+/g, ' '))); await shot(ad, 'runners-delete-account');
  await ad.locator('#delete-user button[value=cancel]').click();

  await h.goto(st.customerUrl); await h.waitForSelector('#runner-list');
  ok('the panel opens again on the service used last', await h.getAttribute('#nav-runners', 'aria-current') === 'true');
  await h.click('#nav-overview'); await h.waitForSelector('h1:text-is("Servers")');
  ok('Servers: the menu says where we are', await h.getAttribute('#nav-overview', 'aria-current') === 'true' && await h.locator('.sidebar .unit').count() === 0);
  await shot(h, 'servers-page');
  const d = await open(st.customerUrl, 'lena@epitech.example', 'another-long-password', 'dark');
  await d.waitForSelector('#nav-runners'); await d.click('#nav-runners'); await d.waitForSelector('#runner-form'); await shot(d, 'runners-dark');
  ok('dark theme: the page opens', true);
  // Signed out with the page open: it stops asking the API, or each refusal would start the sign-in page again.
  let asked = 0; d.on('request', (r) => { if (r.url().endsWith('/api/runners')) asked += 1; });
  await d.click('#logout'); await d.waitForSelector('#login-form [name=email]:visible'); asked = 0; await d.waitForTimeout(6000);
  ok('signed out: the page asks nothing more', asked === 0, `${asked} requests`);
  ok('no error', !errs.length, errs.join());
} catch (e) { console.log('FAIL ', e.message.slice(0, 700)); process.exitCode = 1; } finally { await b.close(); db.close(); await st.stop(); }
