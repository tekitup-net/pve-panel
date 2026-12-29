// The pages of the websites, in a real browser, with screenshots. Each line of the output is one check.
// PW_CHROMIUM_PATH=/path/to/chromium node test/pages/sites.mjs [DIRECTORY_OF_THE_SCREENSHOTS]
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { startStack } from '../support/stack.mjs';
const out = process.argv[2] ?? mkdtempSync(`${tmpdir()}/pages-`);
const ok = (n, v, x = '') => { console.log(v ? 'OK   ' : 'FAIL ', n, x); if (!v) process.exitCode = 1; };
const st = await startStack({ env: { PANEL_NAME: 'TekitUp', SITES_DOMAIN: 'app.tekitup.fr', SITES_GATEWAY: '2a0c:b641:891:205::2' } });
const c = await st.customerWith('lena@epitech.example');
const a = await st.adminSession();
const db = new DatabaseSync(st.dir + '/panel.db');
const b = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH, args: ['--no-sandbox'] });
const errs = [];
const open = async (scheme = 'light') => {
  const pg = await (await b.newContext({ viewport: { width: 1300, height: 900 }, colorScheme: scheme })).newPage();
  pg.setDefaultTimeout(14000); pg.on('pageerror', (e) => errs.push(String(e)));
  await pg.goto(st.customerUrl); await pg.fill('[name=email]', 'lena@epitech.example'); await pg.fill('[name=password]', 'another-long-password'); await pg.keyboard.press('Enter');
  return pg;
};
const shot = (p, n) => p.screenshot({ path: `${out}/${n}.png`, fullPage: true });
try {
  db.exec(`UPDATE users SET rules = '2026-12-27' WHERE id = ${c.userId}`);
  st.mock.vms.get(101).cfg = { cores: 2, sockets: 1, memory: 4096, ostype: 'l26', boot: 'order=virtio0', virtio0: 'proxmox-storage:1/a.qcow2,size=32G', ipconfig0: 'ip=10.40.20.5/24,gw=10.40.20.254,ip6=2a0c:b641:891:1::5/64,gw6=2a0c:b641:891:1::1' };
  const h = await open();
  await h.waitForSelector('#nav-sites'); ok('menu: three services', await h.locator('#rack-actions .nav-item').count() >= 3);
  await h.click('#nav-sites'); await h.waitForSelector(':text("You need a server first")'); ok('without a server: no form', true); await shot(h, 'sites-noserver');
  await a.put('/api/admin/vms/101', { userId: c.userId });
  await h.reload(); await h.waitForSelector('#site-form'); ok('the page opens again on the service used last', await h.getAttribute('#nav-sites', 'aria-current') === 'true');
  await shot(h, 'sites-empty');
  await h.fill('#site-form [name=name]', 'admin'); await h.click('#site-form button'); await h.waitForSelector('#site-error:not(:empty)');
  ok('kept name: refused with a sentence', /kept/.test(await h.textContent('#site-error')));
  await h.fill('#site-form [name=name]', 'Mon-Projet'); await h.click('#site-form button');
  await h.waitForSelector('#detail a[href="http://mon-projet.app.tekitup.fr"]'); ok('name added: link and count', await h.textContent('#nav-sites .count') === '1');
  ok('menu: the open service, and no list under the services', await h.getAttribute('#nav-sites', 'aria-current') === 'true' && await h.locator('.sidebar .unit, #list-label').count() === 0);
  for (const n of ['api', 'blog']) { if (n !== 'api') { await h.fill('#site-form [name=name]', n); await h.click('#site-form button'); await h.waitForSelector(`#detail a[href="http://${n}.app.tekitup.fr"]`); } }
  await h.fill('#site-form [name=name]', 'docs'); await h.click('#site-form button'); await h.waitForSelector('#detail a[href="http://docs.app.tekitup.fr"]');
  await h.waitForSelector(':text("You have 3 of 3 names")'); ok('three names: no form any more', await h.locator('#site-form').count() === 0); await shot(h, 'sites-list');
  const map = await (await fetch(st.customerUrl + '/api/gateway/sites', { headers: { 'x-forwarded-for': '2a0c:b641:891:205::2' } })).text();
  ok('the gateway reads the list', map === 'blog.app.tekitup.fr 2a0c:b641:891:1::5\ndocs.app.tekitup.fr 2a0c:b641:891:1::5\nmon-projet.app.tekitup.fr 2a0c:b641:891:1::5\n', JSON.stringify(map));
  await h.setViewportSize({ width: 390, height: 850 }); ok('phone: nothing overflows', await h.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); await shot(h, 'sites-phone');
  await h.setViewportSize({ width: 1300, height: 900 });
  await h.locator('tr:has-text("docs.app.tekitup.fr") [data-remove-site]').click(); await h.waitForSelector('#confirm[open]'); await h.click('#confirm-ok');
  await h.waitForSelector('#site-form'); ok('name removed: the form returns', await h.locator('#detail a[href="http://docs.app.tekitup.fr"]').count() === 0);
  await h.click('#nav-overview'); await h.waitForSelector('h1:text-is("Servers")'); ok('back to the servers', await h.getAttribute('#nav-overview', 'aria-current') === 'true');
  const d = await open('dark'); await d.waitForSelector('#nav-sites'); await d.click('#nav-sites'); await d.waitForSelector('#site-form'); await shot(d, 'sites-dark');
  ok('no error', !errs.length, errs.join());
} catch (e) { console.log('FAIL ', e.message.slice(0, 700)); process.exitCode = 1; } finally { await b.close(); db.close(); await st.stop(); }
