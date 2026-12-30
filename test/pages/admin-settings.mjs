// The tab Settings of the administration (message for customers, appearance, email) in a real browser, with screenshots. Each line of the output is one check.
// PW_CHROMIUM_PATH=/path/to/chromium node test/pages/admin-settings.mjs [DIRECTORY_OF_THE_SCREENSHOTS]
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { startStack, ADMIN, waitFor } from '../support/stack.mjs';
const out = process.argv[2] ?? mkdtempSync(`${tmpdir()}/pages-`);
const ok = (n, v, x = '') => { console.log(v ? 'OK   ' : 'FAIL ', n, x); if (!v) process.exitCode = 1; };
const st = await startStack({ env: { PANEL_NAME: 'TekitUp' }, mail: true });
const c = await st.customerWith('lena@epitech.example');
const a = await st.adminSession();
const db = new DatabaseSync(st.dir + '/panel.db');
const b = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH, args: ['--no-sandbox'] });
const errs = [];
const asked = []; // what the admin page asks the API
const rgb = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
try {
  db.exec(`UPDATE users SET rules = '2026-12-27' WHERE id = ${c.userId}`);
  const signIn = async (url, email, password, colorScheme = 'light') => {
    const pg = await (await b.newContext({ viewport: { width: 1300, height: 900 }, colorScheme })).newPage();
    pg.setDefaultTimeout(14000); pg.on('pageerror', (e) => errs.push(String(e)));
    await pg.goto(url); await pg.fill('[name=email]', email); await pg.fill('[name=password]', password); await pg.keyboard.press('Enter');
    return pg;
  };
  const ad = await signIn(st.adminUrl, ADMIN.email, ADMIN.password);
  ad.on('request', (r) => asked.push(`${r.method()} ${new URL(r.url()).pathname}`));
  const cu = await signIn(st.customerUrl, 'lena@epitech.example', 'another-long-password'); await cu.waitForSelector('#rack-actions .nav-item');
  const shot = (n) => ad.screenshot({ path: `${out}/${n}.png`, fullPage: true });
  const tab = (name) => ad.click(`#nav-${name}`);
  const text = async (sel) => (await ad.locator(sel).innerText()).replace(/\s+/g, ' ').trim();
  const toasted = (words, kind = '') => ad.waitForSelector(`#toasts .toast${kind}:text-is("${words}")`);
  const puts = (path) => asked.filter((r) => r === `PUT /api/admin/settings/${path}`).length;
  const scheme = (pg = ad) => pg.evaluate(() => document.documentElement.dataset.scheme);
  const card = (title) => `.settings-card:has(h2:has-text("${title}"))`;
  const setting = (key) => JSON.parse(db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? 'null');

  await tab('settings'); await ad.waitForSelector('.settings #email-form');
  const titles = (await ad.locator('.settings-card h2').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
  const kept = ['Message for customers None', 'Appearance', 'Email Not set up', 'Send a test email'];
  ok('settings: the message, the appearance, the email and its test, in this order', JSON.stringify(titles.filter((t) => kept.includes(t))) === JSON.stringify(kept)
    && await ad.locator('#email-test').isHidden(), titles.join(' | '));
  await shot('settings-empty');

  // ---- Message for customers
  ok('notice: none at first, and no more than 500 characters', await ad.inputValue('#notice-form textarea') === '' && await ad.getAttribute('#notice-form textarea', 'maxlength') === '500'
    && await ad.locator(`${card('Message for customers')} .pill.pill-running`).count() === 0 && await cu.locator('#site-notice').isHidden());
  await ad.fill('#notice-form textarea', '  Maintenance on 4 January <b>at 14:00</b>.\n'); await ad.click('#notice-form button');
  await toasted('Customers see the message within 10 seconds.');
  ok('notice: saved without the spaces around it, and said to be shown', await ad.inputValue('#notice-form textarea') === 'Maintenance on 4 January <b>at 14:00</b>.'
    && await text(`${card('Message for customers')} h2 .pill.pill-running`) === 'Shown' && setting('notice').text === 'Maintenance on 4 January <b>at 14:00</b>.');
  await cu.waitForSelector('#site-notice:not([hidden])');
  ok('notice: a customer sees it without reloading, as text', await cu.textContent('#site-notice') === 'Maintenance on 4 January <b>at 14:00</b>.' && await cu.locator('#site-notice b').count() === 0);
  await cu.screenshot({ path: `${out}/settings-notice-customer.png` });
  await tab('about'); await ad.waitForSelector('.about'); await tab('settings'); await ad.waitForSelector('#notice-form');
  ok('notice: still there when the tab opens again', await ad.inputValue('#notice-form textarea') === 'Maintenance on 4 January <b>at 14:00</b>.' && await text(`${card('Message for customers')} h2 .pill`) === 'Shown');
  ok('notice: no email is set up yet, so nothing offers to send one', await ad.locator('#notice-form [name=email]').count() === 0);
  await ad.fill('#notice-form textarea', ''); await ad.click('#notice-form button'); await toasted('The message is gone.');
  ok('notice: emptied, it is gone', await text(`${card('Message for customers')} h2 .pill`) === 'None' && await ad.locator(`${card('Message for customers')} .pill.pill-running`).count() === 0 && setting('notice').text === '');
  await cu.waitForSelector('#site-notice', { state: 'hidden' }); ok('notice: gone for the customer too', await cu.textContent('#site-notice') === '');

  // ---- Appearance
  const { schemes } = (await a.get('/api/admin/settings/appearance')).json;
  const checked = () => ad.locator('[data-scheme-pick][aria-checked="true"]').evaluateAll((els) => els.map((e) => e.dataset.schemePick).join());
  const buttons = async () => `${await ad.locator('[data-scheme-save]').isDisabled() ? 'save off' : 'save on'}, ${await ad.locator('[data-scheme-cancel]').isHidden() ? 'no cancel' : 'cancel'}, "${await ad.textContent('#scheme-note')}"`;
  ok('appearance: five schemes, the default one active', await text('.scheme-grid') === schemes.map((s) => `${s.name}${s.id === 'harbor' ? ' Active' : ''} ${s.description}`).join(' ')
    && schemes.length === 5 && await checked() === 'harbor' && await scheme() === 'harbor' && await buttons() === 'save off, no cancel, ""', await text('.scheme-grid'));
  ok('appearance: each tile is drawn in its own colours', JSON.stringify(await ad.locator('[data-scheme-pick]').evaluateAll((els) => els.map((e) =>
    [getComputedStyle(e.querySelector('.scheme-preview')).backgroundColor, getComputedStyle(e.querySelector('.sp-btn')).backgroundColor]))) === JSON.stringify(schemes.map((s) => [rgb(s.canvas), rgb(s.accent)])));
  await ad.click('[data-scheme-pick="forest"]');
  ok('appearance: a click shows the scheme on this page only', await scheme() === 'forest' && await checked() === 'forest' && await text('.scheme-tile:has(.pill)') === 'Harbor Active Blue on mint paper — the default'
    && await buttons() === 'save on, cancel, "Preview on this page only. Save to apply it everywhere."' && puts('appearance') === 0
    && (await (await fetch(`${st.customerUrl}/api/brand`)).json()).scheme === 'harbor', await buttons());
  await shot('settings-preview');
  await ad.click('[data-scheme-pick="harbor"]'); ok('appearance: the active one again, nothing to save', await scheme() === 'harbor' && await checked() === 'harbor' && await buttons() === 'save off, no cancel, ""', await buttons());
  await ad.click('[data-scheme-pick="ember"]'); await ad.click('[data-scheme-cancel]');
  ok('appearance: Cancel preview goes back', await scheme() === 'harbor' && await checked() === 'harbor' && await buttons() === 'save off, no cancel, ""', await buttons());
  await ad.click('[data-scheme-pick="orchid"]'); await tab('about'); await ad.waitForSelector('.about');
  ok('appearance: a preview does not outlive the tab', await scheme() === 'harbor');
  await tab('settings'); await ad.waitForSelector('.scheme-grid'); ok('appearance: nor is it there when the tab opens again', await checked() === 'harbor' && await buttons() === 'save off, no cancel, ""', await buttons());
  await ad.click('[data-scheme-pick="forest"]'); await ad.click('[data-scheme-save]');
  await toasted('Color scheme “Forest” is now used everywhere. Open pages pick it up when they reload.');
  ok('appearance: saved for everyone', await scheme() === 'forest' && await checked() === 'forest' && await text('.scheme-tile:has(.pill)') === 'Forest Active Green on sky paper'
    && await buttons() === 'save off, no cancel, ""' && puts('appearance') === 1 && setting('appearance').scheme === 'forest', await buttons());
  await cu.reload(); await cu.waitForSelector('#rack-actions .nav-item');
  const fresh = await (await b.newContext()).newPage(); await fresh.goto(st.customerUrl); await fresh.waitForSelector('#login-form [name=email]');
  await fresh.waitForFunction(() => document.documentElement.dataset.scheme === 'forest').catch(() => {});
  ok('appearance: the customer portal and its sign-in page have it after a reload', await scheme(cu) === 'forest' && await scheme(fresh) === 'forest', `${await scheme(cu)} ${await scheme(fresh)}`);
  await fresh.close();

  // ---- Email
  const field = (name) => ad.inputValue(`#email-form [name=${name}]`);
  const pill = () => text(`${card('Email')} >> nth=0 >> h2 .pill`);
  const warning = () => ad.textContent('#email-warning');
  const WARNING = 'Without encryption the SMTP password travels unencrypted. Use this only for a mail relay inside your own network.';
  const fill = async (values) => { for (const [name, value] of Object.entries(values)) await (name === 'security' ? ad.selectOption('#email-form [name=security]', value) : ad.fill(`#email-form [name=${name}]`, String(value))); };
  const save = () => ad.click('#email-form button.primary');
  ok('email: not set up, with the usual values proposed', await pill() === 'Not set up' && await field('host') === '' && await field('security') === 'starttls' && await field('port') === '587'
    && await field('username') === '' && await field('password') === '' && await ad.getAttribute('#email-form [name=password]', 'placeholder') === '' && await field('fromName') === 'TekitUp'
    && await field('fromAddress') === '' && await field('panelUrl') === '' && await ad.locator('#email-form [name=clearPassword], [data-email-remove]').count() === 0
    && !/Last changed/.test(await text('#email-form')) && await warning() === '');
  await save(); await ad.waitForTimeout(300);
  ok('email: nothing typed, nothing sent', await ad.locator('#email-form input:invalid').count() === 3 && puts('email') === 0);
  const ports = [];
  for (const security of ['tls', 'none', 'starttls']) { await fill({ security }); ports.push(await field('port')); }
  await fill({ port: 2525, security: 'tls' }); ports.push(await field('port'));
  ok('email: the encryption proposes its usual port, and leaves a port that was chosen', ports.join() === '465,25,587,2525', ports.join());
  await fill({ security: 'none' }); const quiet = await warning();
  await ad.click('#email-form [name=username]'); await ad.keyboard.type('panel', { delay: 30 }); const warned = await warning();
  await fill({ username: '' }); const quietAgain = await warning();
  await fill({ username: 'panel', security: 'starttls' });
  ok('email: a password without encryption is warned about, while typing', quiet === '' && warned === WARNING && quietAgain === '' && await warning() === '', `${quiet}|${warned}|${quietAgain}|${await warning()}`);
  await fill({ host: 'mail server', port: st.smtp.port, security: 'none', password: 'wrong-word', fromName: 'TekitUp panel', fromAddress: 'not-an-address', panelUrl: `${st.customerUrl}/` });
  await save(); await ad.waitForTimeout(300);
  ok('email: an address that is not one is not sent', await ad.locator('#email-form [name=fromAddress]:invalid').count() === 1 && puts('email') === 0);
  await fill({ fromAddress: 'panel@example.com' }); await save();
  const refused = await (await ad.waitForSelector('#toasts .toast.error')).textContent();
  ok('email: a server name that cannot be one is refused with the sentence, and what was typed stays', refused === 'body/host must match pattern "^[A-Za-z0-9.-]+$"' && await field('host') === 'mail server' && await field('password') === 'wrong-word' && await pill() === 'Not set up' && setting('email') === null, refused);
  await fill({ host: '127.0.0.1' }); await save(); await toasted('Email settings saved');
  await ad.waitForSelector('[data-email-remove]');
  ok('email: saved, said to be configured, with the day', await pill() === 'Configured' && /Last changed \S+/.test(await text('#email-form .row')) && await field('host') === '127.0.0.1' && await field('port') === String(st.smtp.port)
    && await field('security') === 'none' && await field('username') === 'panel' && await field('fromName') === 'TekitUp panel' && await warning() === WARNING, await text('#email-form .row'));
  ok('email: the address for links without its last slash', await field('panelUrl') === st.customerUrl);
  ok('email: the password is never shown again', await field('password') === '' && await ad.getAttribute('#email-form [name=password]', 'placeholder') === 'Stored; leave empty to keep it'
    && await ad.locator('#email-form [name=clearPassword]').isChecked() === false && !(await ad.content()).includes('wrong-word') && !JSON.stringify(setting('email')).includes('wrong-word'));
  ok('email: the test is offered, to the admin who is signed in', await ad.locator('#email-test').isVisible() && await ad.inputValue('#email-test [name=to]') === ADMIN.email);
  await shot('settings-configured');
  // What the button of the test said while the message was on its way.
  await ad.evaluate(() => { const button = document.querySelector('#email-test button'); window.said = []; new MutationObserver(() => window.said.push(`${button.textContent}/${button.disabled}`)).observe(button, { childList: true, characterData: true, subtree: true, attributes: true }); });
  await ad.click('#email-test button'); await ad.waitForSelector('#toasts .toast.error:has-text("Sending the email failed")');
  ok('email: a wrong password is said with the answer of the mail server', /535/.test(await ad.textContent('#toasts .toast.error:has-text("Sending the email failed")')) && st.smtp.messages.length === 0);
  ok('email: the button waits meanwhile, then is itself again', (await ad.evaluate(() => window.said)).includes('Sending…/true') && await text('#email-test button') === 'Send test email' && await ad.locator('#email-test button').isEnabled(), (await ad.evaluate(() => window.said)).join(' '));
  await fill({ password: 'mail-secret' }); await save(); await toasted('Email settings saved'); await ad.waitForFunction(() => document.querySelector('#email-form [name=password]').value === '');
  await ad.click('#email-test button'); await toasted(`Test email sent to ${ADMIN.email}`); await waitFor(() => st.smtp.messages.length === 1, { what: 'the test mail' });
  ok('email: the test message arrives, from the sender that was set', st.smtp.messages[0].to === ADMIN.email && /TekitUp panel.*panel@example\.com/.test(st.smtp.messages[0].from), JSON.stringify([st.smtp.messages[0].to, st.smtp.messages[0].from]));
  await ad.fill('#email-test [name=to]', 'someone@example.com'); await ad.click('#email-test button'); await toasted('Test email sent to someone@example.com'); await waitFor(() => st.smtp.messages.length === 2, { what: 'the second test mail' });
  ok('email: or to another address', st.smtp.messages[1].to === 'someone@example.com');
  await ad.fill('#email-test [name=to]', 'nobody'); await ad.click('#email-test button'); await ad.waitForTimeout(400);
  ok('email: a test to what is not an address is not sent', await ad.locator('#email-test [name=to]:invalid').count() === 1 && asked.filter((r) => r === 'POST /api/admin/settings/email/test').length === 3 && st.smtp.messages.length === 2);
  await fill({ fromName: 'TekitUp' }); await save(); await toasted('Email settings saved'); await ad.waitForFunction(() => document.querySelector('#email-test [name=to]').value.includes('@'));
  await ad.click('#email-test button'); await toasted(`Test email sent to ${ADMIN.email}`); await waitFor(() => st.smtp.messages.length === 3, { what: 'the third test mail' });
  ok('email: saved with the password left empty, the stored one is kept', /^"?TekitUp"? <panel@example\.com>$/.test(st.smtp.messages[2].from) && !!setting('email').password, st.smtp.messages[2].from);
  // ---- The message for customers by email too, now that the panel can send one
  await ad.waitForSelector('#notice-form [name=email]');
  ok('notice by email: the box is there once email is set up, and waits for a message', await ad.locator('#notice-form [name=email]').isDisabled());
  await ad.fill('#notice-form textarea', 'Maintenance on 4 January at 14:00.'); await ad.check('#notice-form [name=email]'); await shot('settings-notice-email');
  const noticePuts = puts('notice');
  await ad.click('#notice-form button'); await ad.waitForSelector('#confirm[open]');
  ok('notice by email: asked once more before it leaves', await ad.textContent('#confirm-text') === 'Send this message by email to every customer?' && await ad.textContent('#confirm-ok') === 'Send');
  await ad.click('#confirm [value=cancel]'); await ad.waitForFunction(() => !document.querySelector('#confirm').open);
  ok('notice by email: Cancel sends nothing and shows nothing', puts('notice') === noticePuts && setting('notice').text === '' && st.smtp.messages.length === 3);
  await ad.click('#notice-form button'); await ad.waitForSelector('#confirm[open]'); await ad.click('#confirm-ok');
  await toasted('Shown, and sent by email to 2 people.'); await waitFor(() => st.smtp.messages.length === 5, { what: 'the message by email' });
  ok('notice by email: every account gets it, and the box is empty for the next change', st.smtp.messages.slice(3).map((m) => m.to).sort().join() === `${ADMIN.email},lena@epitech.example`
    && st.smtp.messages[3].subject === '[TekitUp] Maintenance on 4 January at 14:00.' && !(await ad.isChecked('#notice-form [name=email]')) && setting('notice').text === 'Maintenance on 4 January at 14:00.');
  await ad.fill('#notice-form textarea', ''); await ad.click('#notice-form button'); await toasted('The message is gone.');
  ok('notice by email: emptying the message sends nothing', st.smtp.messages.length === 5);

  await ad.check('#email-form [name=clearPassword]'); await save(); await toasted('Email settings saved'); await ad.waitForSelector('#email-form [name=clearPassword]', { state: 'detached' });
  ok('email: the stored password can be removed', await ad.getAttribute('#email-form [name=password]', 'placeholder') === '' && !setting('email').password && await pill() === 'Configured');
  await ad.click('[data-email-remove]'); await ad.waitForSelector('#confirm[open]');
  ok('email: Remove asks first', await ad.textContent('#confirm-text') === 'Remove the email settings? Invitations can no longer be sent until email is set up again.' && await ad.textContent('#confirm-ok') === 'Remove');
  await ad.click('#confirm [value=cancel]'); await ad.waitForTimeout(300); ok('email: Cancel removes nothing', await pill() === 'Configured' && setting('email') !== null);
  await ad.click('[data-email-remove]'); await ad.click('#confirm-ok'); await toasted('Email settings removed'); await ad.waitForSelector('[data-email-remove]', { state: 'detached' });
  ok('email: removed, the form is as at first and the test is gone', await pill() === 'Not set up' && await field('host') === '' && await field('port') === '587' && await field('security') === 'starttls' && await field('username') === ''
    && await field('fromName') === 'TekitUp' && await ad.locator('#email-test').isHidden() && await warning() === '' && setting('email') === null);

  // ---- What it leaves in Activity
  await tab('activity'); await ad.waitForSelector('#audit-rows tr');
  const lines = (await ad.locator('#audit-rows tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
  const count = (what) => lines.filter((l) => l.includes(`${ADMIN.email} ${what}`)).length;
  ok('activity: each change with who made it, and only the tests that left', count('Changed the message for customers') === 4 && count('Changed the message for customers sent by email to 2 people') === 1 && count('Changed the color scheme') === 1 && count('Changed email settings') === 4
    && count('Sent test email') === 3 && count('Removed email settings') === 1, lines.filter((l) => /message for customers|color scheme|mail/i.test(l)).join(' | '));

  const dark = await signIn(st.adminUrl, ADMIN.email, ADMIN.password, 'dark');
  await dark.click('#nav-settings'); await dark.waitForSelector('.settings #email-form'); await dark.screenshot({ path: `${out}/settings-dark.png`, fullPage: true });
  ok('no error', !errs.length, errs.join());
} catch (e) { console.log('FAIL ', e.message.slice(0, 700)); process.exitCode = 1; } finally { await b.close(); db.close(); await st.stop(); }
