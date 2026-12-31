// The pages of the support requests, for a person and for the admin, in a real browser, with screenshots. Each line of the output is one check.
// PW_CHROMIUM_PATH=/path/to/chromium node test/pages/tickets.mjs [DIRECTORY_OF_THE_SCREENSHOTS]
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
const page = async (url, email, password, scheme = 'light') => {
  const pg = await (await b.newContext({ viewport: { width: 1300, height: 900 }, colorScheme: scheme })).newPage();
  pg.setDefaultTimeout(14000); pg.on('pageerror', (e) => errs.push(String(e)));
  await pg.goto(url); await pg.fill('[name=email]', email); await pg.fill('[name=password]', password); await pg.keyboard.press('Enter');
  return pg;
};
const shot = (p, n) => p.screenshot({ path: `${out}/${n}.png`, fullPage: true });
try {
  db.exec(`UPDATE users SET rules = '2026-12-27' WHERE id = ${c.userId}`);
  await a.put('/api/admin/vms/101', { userId: c.userId });
  const h = await page(st.customerUrl, 'lena@epitech.example', 'another-long-password');
  await h.waitForSelector('#nav-support'); ok('menu: Support, without a number', await h.textContent('#nav-support .count') === '');
  await h.click('#nav-support'); await h.waitForSelector('#ticket-form');
  ok('no request yet: the form is the page, with nothing to cancel', await h.locator('.ticket-row, [data-new-ticket]').count() === 0 && await h.locator('#ticket-form button').count() === 1);
  ok('what it is about: five cards, none chosen, and no server asked yet', (await h.locator('#ticket-form .choice').allInnerTexts()).map((x) => x.trim()).join() === 'Server,Network,Runner,Account,Other'
    && await h.locator('#ticket-form input:checked').count() === 0 && await h.locator('#ticket-form [name=vmid]').count() === 0);
  await shot(h, 'support-empty');
  await h.click('#ticket-form button'); await h.waitForSelector('#ticket-error:not(:empty)');
  ok('empty form: refused with a sentence', await h.textContent('#ticket-error') === 'Write a subject and a message.');
  await h.click('#ticket-form .choice:has-text("Account")');
  ok('Account: no server to choose', await h.locator('#ticket-form input:checked').getAttribute('value') === 'account' && await h.locator('#ticket-form [name=vmid]').count() === 0);
  await h.click('#ticket-form .choice:has-text("Server")'); await h.waitForSelector('#ticket-form [name=vmid]');
  await h.fill('#ticket-form [name=subject]', 'Port 22 is <b>closed</b>'); await h.selectOption('#ticket-form [name=vmid]', '101'); await shot(h, 'support-form');
  await h.fill('#ticket-form [name=body]', 'I cannot reach my server.\nSince this morning.'); await h.click('#ticket-form button');
  await h.waitForSelector('.thread .msg'); ok('sent: the request opens', await h.textContent('#detail h1') === 'Port 22 is <b>closed</b>' && await h.locator('#detail h1 b').count() === 0);
  ok('address of the request', new URL(h.url()).hash === '#support-1' && await h.textContent('#nav-support .count') === '1');
  ok('the message, on two lines', await h.locator('.msg-body').innerText() === 'I cannot reach my server.\nSince this morning.' && await h.textContent('.msg-head strong') === 'You');

  // The admin sees it wait, and answers.
  const ad = await page(st.adminUrl, ADMIN.email, ADMIN.password);
  await ad.waitForSelector('#nav-tickets .count.alert'); ok('admin: one request waits, in the menu', await ad.textContent('#nav-tickets .count.alert') === '1');
  await ad.click('#nav-tickets'); await ad.waitForSelector('[data-ticket-open]');
  ok('admin: who, which server, and that it waits', /#1 · Server · lena@epitech\.example · server 101 · \S.*\s+Waiting for us/.test(await ad.locator('#ticket-rows li').innerText()), await ad.locator('#ticket-rows li').innerText());
  await shot(ad, 'admin-tickets');
  await ad.click('[data-ticket-open]'); await ad.waitForSelector('#ticket-answer');
  await h.fill('#ticket-reply [name=body]', 'I am typing this while'); // what the person types must stay when the answer arrives
  await ad.fill('#ticket-answer [name=body]', 'Your firewall blocks it.\nRun: ufw allow 22'); await ad.click('#ticket-answer button.primary');
  await ad.waitForSelector('.msg.staff'); ok('admin: the answer, with who wrote it', await ad.textContent('.msg.staff .msg-head strong') === ADMIN.email
    && await ad.locator('#nav-tickets .count.alert').count() === 0);
  await shot(ad, 'admin-ticket');

  await h.waitForSelector('.msg.staff', { timeout: 14000 }); ok('the answer shows by itself, signed Support', await h.textContent('.msg.staff .msg-head strong') === 'Support');
  ok('what the person was typing is still there', await h.inputValue('#ticket-reply [name=body]') === 'I am typing this while');
  await shot(h, 'support-ticket');
  await h.fill('#ticket-reply [name=body]', 'It works, thank you.'); await h.click('#ticket-reply button');
  await h.waitForFunction(() => document.querySelectorAll('.thread .msg').length === 3); ok('reply sent, field emptied', await h.inputValue('#ticket-reply [name=body]') === '');
  await h.click('[data-ticket-close]'); await h.waitForSelector('.ticket-line :text-is("Closed")');
  ok('closed: no Close button, and a word on what a reply does', await h.locator('[data-ticket-close]').count() === 0 && await h.locator('.hint:text("Sending opens the request again.")').count() === 1);
  await h.click('[data-support-back]'); await h.waitForSelector('.ticket-row');
  ok('list: the request, its number, what it is about, its server and its state', /^Port 22 is <b>closed<\/b>\s+#1 · Server · web01 · .+\s+Closed$/.test(await h.locator('.ticket-row').innerText()), await h.locator('.ticket-row').innerText());
  ok('with a request, the form waits behind a button', await h.locator('#ticket-form').count() === 0);
  await h.click('[data-new-ticket]'); await h.waitForSelector('#ticket-form');
  ok('New request: the form, ready to write, and no second button', await h.evaluate(() => document.activeElement?.name) === 'subject' && await h.locator('[data-new-ticket]').count() === 0);
  await h.fill('#ticket-form [name=subject]', 'Not sent'); await h.click('#ticket-form button:text-is("Cancel")');
  ok('Cancel: the list alone again', await h.locator('#ticket-form').count() === 0 && await h.locator('[data-new-ticket]').count() === 1 && await h.locator('.ticket-row').count() === 1);
  await c.post('/api/tickets', { subject: 'A public IPv4 address', body: 'For a game server.' });
  await a.post('/api/admin/tickets/2/messages', { body: 'Done: 191.96.88.80.' });
  await h.waitForSelector('.ticket-row:has-text("Answered")', { timeout: 14000 }); ok('list: an answer shows by itself', await h.textContent('#nav-support .count') === '1');
  await h.waitForSelector('#toasts :text("Support answered your request")');
  ok('an answer to read: the number in red, the request marked, and a word', await h.textContent('#nav-support .count.alert') === '1' && await h.locator('a.unread[data-ticket="2"]').count() === 1);
  await shot(h, 'support-list');
  await h.setViewportSize({ width: 390, height: 850 }); ok('phone: nothing overflows', await h.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); await shot(h, 'support-phone');
  await h.setViewportSize({ width: 1300, height: 900 });
  await h.click('[data-ticket="2"]'); await h.waitForSelector('.msg.staff'); await h.waitForSelector('#nav-support .count:not(.alert)');
  ok('opened: read, the number is the open requests again', await h.textContent('#nav-support .count') === '1'); await h.reload(); await h.waitForSelector('.msg.staff');
  ok('the address of a request opens it again', await h.textContent('#detail h1') === 'A public IPv4 address');
  await h.goto(`${st.customerUrl}/#support-99`); await h.reload(); await h.waitForSelector('.ticket-row'); ok('a request that is not theirs: back to the list', new URL(h.url()).hash === '#support');
  await h.click('#nav-overview'); await h.waitForSelector('#detail h1:text-is("Servers")'); await a.post('/api/admin/tickets/2/messages', { body: 'One more thing: it is in the Overview tab.' });
  await h.waitForSelector('#nav-support .count.alert', { timeout: 14000 }); ok('on another page too: the number in red and a word', await h.locator('#toasts :text("Support answered your request")').count() === 1); await shot(h, 'support-notified');

  // The admin closes, opens again, and the log says who did what.
  await ad.click('#nav-tickets'); await ad.waitForSelector('[data-ticket-open="2"]'); await ad.click('[data-ticket-open="2"]'); await ad.waitForSelector('#ticket-answer');
  await ad.fill('#ticket-answer [name=body]', 'Tell us if it does not work.'); await ad.click('#ticket-answer button[value=close]'); await ad.waitForSelector('#ticket-rows li');
  ok('admin: Send and close returns to the list', db.prepare('SELECT state FROM tickets WHERE id = 2').get().state === 'closed' && await ad.locator('#ticket-rows li').count() === 2);
  await ad.click('[data-ticket-open="1"]'); await ad.waitForSelector('[data-ticket-state="open"]'); await ad.click('[data-ticket-state="open"]'); await ad.waitForSelector('[data-ticket-state="closed"]');
  ok('admin: Open again', db.prepare('SELECT state FROM tickets WHERE id = 1').get().state === 'open');
  await ad.click('#nav-activity'); await ad.waitForSelector('tr:has-text("Answered a support request")');
  ok('admin: Activity keeps who answered', await ad.locator('tr:has-text("Opened a support request again")').count() === 1); await shot(ad, 'admin-activity');
  const d = await page(st.customerUrl, 'lena@epitech.example', 'another-long-password', 'dark'); await d.waitForSelector('#nav-support'); await d.click('#nav-support');
  await d.waitForSelector('[data-ticket="2"]'); await d.click('[data-ticket="2"]'); await d.waitForSelector('.msg.staff'); await shot(d, 'support-dark');
  ok('no error', !errs.length, errs.join());
} catch (e) { console.log('FAIL ', e.message.slice(0, 700)); process.exitCode = 1; } finally { await b.close(); db.close(); await st.stop(); }
