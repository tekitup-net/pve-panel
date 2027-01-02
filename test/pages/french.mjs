// TekitUp: the customer panel in French, in a real browser, with screenshots. Each line of the output is one check.
// PW_CHROMIUM_PATH=/path/to/chromium node test/pages/french.mjs [DIRECTORY_OF_THE_SCREENSHOTS]
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { startStack } from '../support/stack.mjs';
const out = process.argv[2] ?? mkdtempSync(`${tmpdir()}/pages-`);
const ok = (n, v, x = '') => { console.log(v ? 'OK   ' : 'FAIL ', n, x); if (!v) process.exitCode = 1; };
const st = await startStack({ env: { PANEL_NAME: 'TekitUp', SITES_DOMAIN: 'app.tekitup.fr', SITES_GATEWAY: '2a0c:b641:891:205::2', PORTS_HOST: '191.96.88.70', PORTS_MAX: '3', SUPPORT_EMAIL: 'support@example.com' } });
const c = await st.customerWith('lena@epitech.example');
const a = await st.adminSession();
const db = new DatabaseSync(st.dir + '/panel.db');
const b = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH, args: ['--no-sandbox'] });
const errs = [];
const shot = (p, n) => p.screenshot({ path: `${out}/${n}.png`, fullPage: true });
// Words that only an English sentence has. Not in the names of things (Looking glass, Docker) nor in what a person typed.
const ENGLISH = /\b(the|your|you|and|this|with|not|are|server|servers|delete|remove|loading|add|size|name|memory|settings|sharing|stopped|running|requests?)\b/i;
try {
  st.mock.vms.get(101).cfg = { cores: 2, sockets: 1, memory: 4096, ostype: 'l26', boot: 'order=virtio0', virtio0: 'proxmox-storage:1/a.qcow2,size=32G', ipconfig0: 'ip=10.40.20.5/24,gw=10.40.20.254,ip6=2a0c:b641:891:1::5/64,gw6=2a0c:b641:891:1::fe' };
  await a.put('/api/admin/vms/101', { userId: c.userId });
  const lang = () => db.prepare('SELECT lang FROM users WHERE id = ?').get(c.userId).lang;

  // A browser in French: nothing to choose.
  const h = await (await b.newContext({ viewport: { width: 1300, height: 900 }, locale: 'fr-FR' })).newPage();
  h.setDefaultTimeout(14000); h.on('pageerror', (e) => errs.push(String(e)));
  const french = async (what) => {
    const words = (await h.evaluate(() => document.querySelector('#detail, #login-view:not([hidden])').innerText)).replace(/\s+/g, ' ');
    const found = ENGLISH.exec(words);
    ok(`${what}: no English left`, !found, found ? `"${words.slice(Math.max(0, found.index - 40), found.index + 40)}"` : '');
  };
  await h.goto(st.customerUrl); await h.waitForSelector('#login-form [name=email]');
  ok('sign-in: in French for a browser in French', await h.textContent('#login-form h1') === 'Se connecter' && await h.getAttribute('html', 'lang') === 'fr'
    && (await h.locator('#login-form label:visible').allInnerTexts()).join() === 'E-mail,Mot de passe' && await h.textContent('#login-language') === 'English');
  await french('sign-in'); await shot(h, 'french-signin');
  await h.fill('[name=email]', 'lena@epitech.example'); await h.fill('[name=password]', 'wrong-password-here'); await h.keyboard.press('Enter');
  await h.waitForSelector('#login-error:text-is("E-mail ou mot de passe incorrect")'); ok('sign-in: what the server refuses is said in French', true);
  await h.fill('[name=password]', 'another-long-password'); await h.keyboard.press('Enter');

  await h.waitForSelector('#rules[open]');
  ok('rules: in French, with their seven points', await h.textContent('#rules h2') === 'Règles d\'utilisation' && await h.locator('#rules li').count() === 7
    && (await h.textContent('#rules li >> nth=1')) === 'Rien d\'illégal.' && await h.textContent('#rules [value=ok]') === 'J\'accepte' && !ENGLISH.test(await h.innerText('#rules')));
  await shot(h, 'french-rules'); await h.click('#rules [value=ok]');
  await h.waitForSelector('#nav-overview');
  ok('menu: in French', (await h.locator('#rack-actions .nav-item span:first-of-type').allInnerTexts()).join() === 'Serveurs,Runners CI,Sites web,Ports,Support'
    && await h.textContent('#theme') === 'Passer au thème sombre' && await h.textContent('#show-rules') === 'Règles d\'utilisation' && await h.textContent('#language') === 'English');
  await h.waitForSelector('.server-row'); await french('servers');
  ok('servers: the line of a server', /^1 serveur, [01] allumé\.$/.test(await h.textContent('.lede')) && /2 cœurs, 4\.0 Go de mémoire/.test(await h.textContent('.row-facts')), await h.textContent('.row-facts'));
  await h.waitForFunction(() => document.querySelector('#quota')?.innerText.includes('utilisés')); await shot(h, 'french-home');
  ok('the emails will follow: the account keeps the language', lang() === 'fr', String(lang()));

  await h.click('.server-row'); await h.waitForSelector('.tabs');
  ok('server: its tabs and its buttons', (await h.locator('.tabs .tab').allInnerTexts()).map((t) => t.trim()).join() === 'Aperçu,Snapshots,Console,Partage,Activité,Réglages'
    && (await h.locator('.power button').allInnerTexts()).map((t) => t.trim()).join() === 'Démarrer,Éteindre,Redémarrer,Arrêt forcé');
  await h.waitForSelector('.chart, #charts p'); await french('server, overview'); await shot(h, 'french-server');
  for (const [tab, wait] of [['snapshots', '#snap-form'], ['sharing', '#share-form'], ['activity', '#server-activity'], ['settings', '.danger-zone']]) {
    await h.click(`[data-tab=${tab}]`); await h.waitForSelector(wait); await french(`server, ${tab}`);
  }
  await shot(h, 'french-settings');

  await h.click('#nav-sites'); await h.waitForSelector('#site-form'); await french('websites');
  await h.fill('#site-form [name=name]', 'A'); await h.click('#site-form button');
  await h.waitForSelector('#site-error:text-matches("^Un nom a 3 à 30 lettres")'); ok('websites: a refusal of the server in French', true);
  await h.click('#nav-ports'); await h.waitForSelector('#port-form'); await french('ports');
  await h.fill('#port-form [name=target]', '22'); await h.click('#port-form button'); await h.waitForSelector('#detail tbody tr');
  ok('ports: the note after adding one', /^191\.96\.88\.70:20\d\d\d mène à votre serveur dans quelques secondes\.$/.test(await h.textContent('#toasts .toast')), await h.textContent('#toasts .toast'));
  await shot(h, 'french-ports');
  await h.click('[data-remove-port]'); await h.waitForSelector('#confirm[open]');
  ok('a confirmation: the question and its two buttons', /^Retirer 191\.96\.88\.70:20\d\d\d\u00a0\? Quelqu'un d'autre/.test(await h.textContent('#confirm-text'))
    && await h.textContent('#confirm [value=cancel]') === 'Annuler' && await h.textContent('#confirm-ok') === 'Retirer', await h.textContent('#confirm-text'));
  await h.click('#confirm [value=cancel]');
  await h.click('#nav-runners'); await h.waitForSelector('#runner-new'); await french('runners');
  await h.click('#nav-support'); await h.waitForSelector('#ticket-form'); await french('support'); await shot(h, 'french-support');
  await h.click('#nav-account'); await h.waitForSelector('#security .security-card'); await h.waitForSelector('#account-activity'); await french('account');

  await h.setViewportSize({ width: 390, height: 850 }); await h.click('#sidebar-toggle'); await h.click('#nav-overview'); await h.waitForSelector('.server-row');
  ok('phone: nothing overflows on the servers', await h.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); await shot(h, 'french-phone');
  await h.click('.server-row'); await h.waitForSelector('.tabs');
  ok('phone: nothing overflows on a server', await h.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); await shot(h, 'french-phone-server');
  await h.setViewportSize({ width: 1300, height: 900 });

  // The choice of the person wins over the browser, and stays.
  await h.click('#language'); await h.waitForSelector('#rack-actions .nav-item:has-text("Servers")');
  ok('English by choice: the page, the account, and the next visit', await h.getAttribute('html', 'lang') === 'en' && await h.textContent('#language') === 'Français'
    && await h.evaluate(() => localStorage.getItem('lang')) === 'en');
  await h.waitForFunction(() => true); await new Promise((r) => setTimeout(r, 300)); ok('English by choice: the account follows', lang() === 'en', String(lang()));

  // A browser in English, and the administration: nothing changes.
  const e = await (await b.newContext({ viewport: { width: 1300, height: 900 }, locale: 'en-US' })).newPage();
  await e.goto(st.customerUrl); await e.waitForSelector('#login-form [name=email]');
  ok('a browser in English: in English, and French is one click away', await e.textContent('#login-form h1') === 'Sign in' && await e.textContent('#login-language') === 'Français');
  await e.click('#login-language'); await e.waitForSelector('#login-form h1:text-is("Se connecter")'); ok('sign-in: French by choice', true);
  const ad = await (await b.newContext({ viewport: { width: 1300, height: 900 }, locale: 'fr-FR' })).newPage();
  await ad.goto(st.adminUrl); await ad.waitForSelector('#login-form [name=email]');
  ok('the administration stays in English', await ad.textContent('#login-form button[type=submit]') === 'Sign in' && await ad.getAttribute('html', 'lang') === 'en');
  ok('no error', !errs.length, errs.join());
} catch (e) { console.log('FAIL ', e.message.slice(0, 700)); process.exitCode = 1; } finally { await b.close(); db.close(); await st.stop(); }
