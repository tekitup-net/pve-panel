// The pages of the ports, and the list of the admin, in a real browser, with screenshots. Each line of the output is one check.
// PW_CHROMIUM_PATH=/path/to/chromium node test/pages/ports.mjs [DIRECTORY_OF_THE_SCREENSHOTS]
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { startStack, ADMIN } from '../support/stack.mjs';
const out = process.argv[2] ?? mkdtempSync(`${tmpdir()}/pages-`);
const ok = (n, v, x = '') => { console.log(v ? 'OK   ' : 'FAIL ', n, x); if (!v) process.exitCode = 1; };
const st = await startStack({ env: { PANEL_NAME: 'TekitUp', SITES_DOMAIN: 'app.tekitup.fr', SITES_GATEWAY: '2a0c:b641:891:205::2', PORTS_HOST: '191.96.88.70', PORTS_MAX: '3' } });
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
  await h.waitForSelector('#nav-ports'); ok('menu: four services', await h.locator('#rack-actions .nav-item').count() >= 4);
  await h.click('#nav-ports'); await h.waitForSelector(':text("You need a server first")'); ok('without a server: no form', true);
  await a.put('/api/admin/vms/101', { userId: c.userId });
  await h.reload(); await h.waitForSelector('#port-form'); ok('the page opens again on the service used last', await h.getAttribute('#nav-ports', 'aria-current') === 'true');
  await shot(h, 'ports-empty');
  await h.fill('#port-form [name=target]', '70000'); await h.click('#port-form button'); await h.waitForSelector('#port-error:not(:empty)');
  ok('impossible port: refused with a sentence', /1 to 65535/.test(await h.textContent('#port-error')));
  ok('the form: TCP first, UDP, or both', (await h.locator('#port-form [name=proto] option').allTextContents()).join() === 'TCP,UDP,TCP + UDP' && await h.inputValue('#port-form [name=proto]') === 'tcp');
  for (const [i, t, proto] of [[1, 22, 'tcp'], [2, 25565, 'both'], [3, 5432, 'udp']]) {
    await h.fill('#port-form [name=target]', String(t)); await h.selectOption('#port-form [name=proto]', proto); await h.click('#port-form button');
    await h.waitForFunction((n) => document.querySelectorAll('#detail tbody tr').length === n, i);
  }
  const first = await h.textContent('#detail tbody tr code');
  ok('address shown', /^191\.96\.88\.70:20\d\d\d$/.test(first), first);
  const shown = (await h.locator('#detail tbody tr').evaluateAll((rows) => rows.map((r) => `${r.cells[1].textContent} ${r.cells[3].textContent}`))).sort().join();
  ok('each port with its protocol', shown === 'TCP + UDP 25565,TCP 22,UDP 5432', shown);
  ok('count in the menu, and no list under the services', await h.textContent('#nav-ports .count') === '3' && await h.locator('.sidebar .unit, #list-label').count() === 0);
  await h.waitForSelector(':text("You have 3 of 3 ports")'); ok('three ports: no form any more', await h.locator('#port-form').count() === 0); await shot(h, 'ports-list');
  const map = await (await fetch(st.customerUrl + '/api/gateway/ports', { headers: { 'x-forwarded-for': '2a0c:b641:891:205::2' } })).text();
  ok('the gateway reads the list, with the protocol when it is not TCP', map.trim().split('\n').length === 3 && /^20\d\d\d 2a0c:b641:891:1::5 22$/m.test(map)
    && /^20\d\d\d 2a0c:b641:891:1::5 25565 both$/m.test(map) && /^20\d\d\d 2a0c:b641:891:1::5 5432 udp$/m.test(map), JSON.stringify(map));
  await h.setViewportSize({ width: 390, height: 850 }); ok('phone: nothing overflows', await h.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); await shot(h, 'ports-phone');
  await h.setViewportSize({ width: 1300, height: 900 });
  await h.locator('#detail tbody tr [data-remove-port]').first().click(); await h.waitForSelector('#confirm[open]'); await h.click('#confirm-ok');
  await h.waitForSelector('#port-form'); ok('port removed: the form returns', await h.locator('#detail tbody tr').count() === 2);
  await h.click('#nav-sites'); await h.waitForSelector('h1:text-is("Websites")'); ok('over to Websites', await h.getAttribute('#nav-sites', 'aria-current') === 'true' && /the certificate is yours/.test(await h.textContent('#site-form .hint')));
  await h.click('#nav-overview'); await h.waitForSelector('h1:text-is("Servers")'); ok('back to the servers', await h.getAttribute('#nav-overview', 'aria-current') === 'true');
  // The admin: an abuse report gives an address of the gateway, the Gateway tab gives the person.
  await c.post('/api/sites', { name: 'blog', vmid: 101 });
  const kept = (await c.get('/api/ports')).json.ports[0];
  const ad = await (await b.newContext({ viewport: { width: 1300, height: 900 }, colorScheme: 'light' })).newPage();
  ad.setDefaultTimeout(14000); ad.on('pageerror', (e) => errs.push(String(e)));
  await ad.goto(st.adminUrl); await ad.fill('[name=email]', ADMIN.email); await ad.fill('[name=password]', ADMIN.password); await ad.keyboard.press('Enter');
  await ad.click('#nav-gateway'); await ad.waitForSelector('#gateway-rows button');
  ok('admin: every name and port, with its count', await ad.locator('#gateway-rows tr').count() === 3 && await ad.textContent('#gateway-count') === '1 website, 2 ports');
  ok('admin: the name with its server and its owner', /blog\.app\.tekitup\.fr\s+Server 101\s+lena@epitech\.example/.test(await ad.locator('#gateway-rows tr').first().innerText()));
  await shot(ad, 'admin-gateway');
  await ad.fill('#gateway-filter', `191.96.88.70:${kept.port}`);
  ok('admin: the address of an abuse report finds one person', await ad.locator('#gateway-rows tr').count() === 1
    && (await ad.locator('#gateway-rows tr').innerText()).includes(`Server 101, port ${kept.target}`) && /lena@epitech\.example/.test(await ad.locator('#gateway-rows tr').innerText()));
  await ad.click('#gateway-rows button'); await ad.waitForSelector('#confirm[open]'); await ad.click('#confirm-ok'); await ad.waitForSelector('#gateway-rows :text("No address matches.")');
  ok('admin: Remove takes the port away', db.prepare('SELECT COUNT(*) AS n FROM ports WHERE port = ?').get(kept.port).n === 0 && await ad.textContent('#gateway-count') === '1 website, 1 port');
  await ad.click('#nav-activity'); await ad.waitForSelector(`tr:has-text("Removed a public port") :text("${kept.port} ${kept.target}")`);
  ok('admin: Activity says which port, and of which server', await ad.locator('tr:has-text("Gave a server a website name") :text-is("blog")').count() === 1);
  const d = await open('dark'); await d.waitForSelector('#nav-ports'); await d.click('#nav-ports'); await d.waitForSelector('#port-form'); await shot(d, 'ports-dark');
  ok('no error', !errs.length, errs.join());
} catch (e) { console.log('FAIL ', e.message.slice(0, 700)); process.exitCode = 1; } finally { await b.close(); db.close(); await st.stop(); }
