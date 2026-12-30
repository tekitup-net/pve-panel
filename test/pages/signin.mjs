// Signing in and the security of one's own account, for the customer panel and the administration, in a real browser,
// with screenshots. Each line of the output is one check.
// PW_CHROMIUM_PATH=/path/to/chromium node test/pages/signin.mjs [DIRECTORY_OF_THE_SCREENSHOTS]
import crypto from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { startStack, ADMIN, totp, waitFor, sleep } from '../support/stack.mjs';
const out = process.argv[2] ?? mkdtempSync(`${tmpdir()}/pages-`);
const ok = (n, v, x = '') => { console.log(v ? 'OK   ' : 'FAIL ', n, x); if (!v) process.exitCode = 1; };
const PASSWORD = 'another-long-password';
const SSO_ERRORS = {
  not_found: "There's no account for this sign-in. Ask your provider to add you.",
  not_admin: "This account isn't an administrator.",
  email_unverified: "Your identity provider hasn't confirmed your email address, so it can't be matched to an account.",
  no_email: "The identity provider didn't share an email address. The email scope must be allowed for this app.",
  domain: "Single sign-on isn't allowed for your email domain.",
  linked_other: 'Your account is already linked to a different single sign-on identity. Ask your provider to unlink it.',
  denied: 'Sign-in was cancelled at the identity provider.',
  expired: "The sign-in couldn't be completed in this browser. Please try again. If it keeps happening, your administrator can see the reason in the activity log.",
  unavailable: 'Single sign-on is unavailable right now. Try again later.',
  failed: "Single sign-on didn't work. Please try again.",
};
const local = (url) => url.replace('127.0.0.1', 'localhost'); // passkeys need a name, and localhost is one
// A code works once. The next one of the same key is of a later 30-second step: the server takes a code one step early.
const lastStep = new Map();
async function code(key) {
  for (;;) {
    const step = Math.floor(Date.now() / 30_000);
    const next = [step, step + 1].find((s) => s > (lastStep.get(key) ?? 0));
    if (next) { lastStep.set(key, next); return totp(key, next - step); }
    await sleep(1000);
  }
}
// A session of the test stack signed with its key (test/support/stack.mjs), to have one that is an hour old.
const oldSession = (id, email, n) => {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: id, scope: 'customer', email, n, iat: now - 3600, exp: now + 3600 })}`;
  return `${body}.${crypto.createHmac('sha256', 'test-secret-test-secret-test-secret').update(body).digest('base64url')}`;
};

const b = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH, args: ['--no-sandbox'] });
const errs = [];
const open = async (url) => {
  const pg = await (await b.newContext({ viewport: { width: 1300, height: 900 }, colorScheme: 'light', permissions: ['clipboard-read', 'clipboard-write'] })).newPage();
  pg.setDefaultTimeout(14000); pg.on('pageerror', (e) => errs.push(String(e)));
  await pg.goto(url); await pg.waitForLoadState('networkidle');
  return pg;
};
const shot = (pg, n) => pg.screenshot({ path: `${out}/${n}.png`, fullPage: true });
const text = async (pg, sel) => (await pg.locator(sel).innerText()).replace(/\s+/g, ' ').trim();
const focused = (pg) => pg.evaluate(() => document.activeElement?.getAttribute('name') ?? document.activeElement?.id ?? '');
const toasted = (pg, words) => pg.waitForSelector(`#toasts .toast:text-is("${words}")`);
const quiet = (pg) => pg.waitForFunction(() => !document.querySelector('#toasts .toast')); // before a sentence that was said already
const signedOut = (pg) => pg.waitForSelector('#login-form:visible');
const signedIn = async (pg, email) => { await pg.waitForSelector('#app-view:visible'); return await pg.locator('#login-view').isHidden() && await pg.textContent('#account-email') === email; };
const signIn = async (pg, email, password) => {
  await signedOut(pg);
  if (await pg.locator('.password-btn').isVisible()) await pg.click('.password-btn');
  await pg.fill('#login-form [name=email]', email); await pg.fill('#login-form [name=password]', password); await pg.keyboard.press('Enter');
};
const signOut = async (pg) => { await pg.click('#logout'); await signedOut(pg); };
// What the panel answers to the person of this page: signing out ends their sessions everywhere, the one of the test too.
const asks = async (pg, path) => (await pg.request.get(new URL(path, pg.url()).href)).json();
const keyOf = async (pg) => (await pg.textContent('.twofa-manual .selectable')).trim();
const codes = (pg) => pg.locator('.recovery-grid li').allInnerTexts();
const typeCode = async (pg, value) => { await pg.fill('.twofa [name=code]', value); await pg.keyboard.press('Enter'); };
const askedFor = async (pg, value) => { await pg.waitForSelector('#prompt[open]'); await pg.fill('#prompt-input', value); await pg.click('#prompt-ok'); await pg.waitForSelector('#prompt[open]', { state: 'detached' }); };

// ---- Passwords only: the customer panel and the administration
const st = await startStack({ mail: true, env: { PANEL_NAME: 'TekitUp', SIGNIN_RATE_LIMIT: '300' } });
const db = new DatabaseSync(st.dir + '/panel.db');
const rulesRead = () => db.exec("UPDATE users SET rules = '2026-12-27'"); // not the subject here
let s2;
try {
  const a = await st.adminSession();
  await a.put('/api/admin/settings/email', { host: '127.0.0.1', port: st.smtp.port, security: 'none', username: 'panel', password: 'mail-secret',
    fromName: 'TekitUp', fromAddress: 'panel@example.com', panelUrl: st.customerUrl });
  const lena = await st.customerWith('lena@epitech.example'); rulesRead();
  const invited = async (email, more = {}) => {
    const r = await a.post('/api/admin/users', { email, invite: true, ...more }); rulesRead();
    const mail = await waitFor(() => st.smtp.messages.find((m) => m.to === email), { what: 'the invitation' });
    return { id: r.json.id, token: /#invite=([A-Za-z0-9_-]+)/.exec(mail.text)[1] };
  };

  // The sign-in page
  const h = await open(st.customerUrl); await signedOut(h);
  ok('customer: the page asks an email and a password, nothing else', await h.textContent('#login-form h1') === 'Sign in' && await h.locator('#login-form [name=email]').isVisible()
    && await h.locator('#login-form [name=password]').isVisible() && await h.locator('.passkey-btn, .sso-btn, .password-btn, .or-divider').count() === 0);
  ok('customer: the email field has the focus', await focused(h) === 'email');
  await shot(h, 'signin');
  await signIn(h, 'lena@epitech.example', 'not-the-password'); await h.waitForSelector('#login-error:not(:empty)');
  ok('customer: a wrong password is refused with a sentence', await h.textContent('#login-error') === 'Email or password is incorrect' && await h.locator('#app-view').isHidden());
  ok('customer: the email stays typed and the button works again', await h.inputValue('#login-form [name=email]') === 'lena@epitech.example' && await h.locator('#login-form button[type=submit]').isEnabled());
  await shot(h, 'signin-wrong');
  await signIn(h, 'nobody@epitech.example', PASSWORD); await h.waitForFunction(() => document.querySelector('#login-error').textContent !== '');
  ok('customer: an unknown email gets the same sentence', await h.textContent('#login-error') === 'Email or password is incorrect');
  await signIn(h, 'lena@epitech.example', PASSWORD);
  ok('customer: the right password opens the panel', await signedIn(h, 'lena@epitech.example'));
  ok('customer: no error and no password left on the hidden page', await h.evaluate(() => (document.querySelector('#login-error')?.textContent ?? '') === '' && (document.querySelector('#login-form [name=password]')?.value ?? '') === ''));

  // The account page, on an address that is not a name
  await h.click('#nav-account'); await h.waitForSelector('#security [data-enable]'); await h.waitForSelector('#passkeys [data-add-passkey]');
  ok('account: who is signed in', await h.textContent('#detail h1') === 'Account' && await text(h, '#detail .lede') === 'Signed in as lena@epitech.example.');
  ok('account: two-factor is off, with a button to turn it on', await text(h, '#security .twofa-title') === 'Two-factor authentication Off' && await h.locator('#security [data-codes], #security [data-disable]').count() === 0);
  ok('account: no passkey on a bare address, and why', await text(h, '#passkeys .twofa-title') === 'Passkeys None' && await h.locator('#passkeys [data-add-passkey]').isDisabled()
    && /Passkeys need the panel to be opened by its domain name over https \(or on localhost\)\./.test(await text(h, '#passkeys .warn-text')));
  await shot(h, 'account');

  // Two-factor: turning it on
  await h.click('#security [data-enable]'); await h.waitForSelector('#security .twofa-qr svg');
  ok('two-factor: the set-up shows a QR code, the key, and takes the focus', await h.textContent('#security .twofa-title') === 'Turn on two-factor authentication'
    && /^([A-Z2-7]{4} ){7}[A-Z2-7]{4}$/.test(await keyOf(h)) && await focused(h) === 'code' && await h.locator('#security .twofa-steps li').count() === 3);
  await shot(h, 'twofa-setup');
  await h.click('#security [data-cancel]'); await h.waitForSelector('#security [data-enable]');
  ok('two-factor: Cancel returns to the card, still off', await text(h, '#security .twofa-title') === 'Two-factor authentication Off');
  await h.click('#security [data-enable]'); await h.waitForSelector('#security .twofa-qr svg');
  const key = await keyOf(h);
  const before = (await lena.get('/api/account/2fa')).json;
  await typeCode(h, '12'); await h.waitForTimeout(300);
  ok('two-factor: two digits are not sent', await h.textContent('#security .form-error') === '' && await h.locator('#security .twofa-qr').count() === 1);
  await typeCode(h, '000000'); await h.waitForSelector('#security .form-error:not(:empty)');
  ok('two-factor: a wrong first code is refused with a sentence', await h.textContent('#security .form-error') === 'That code is not correct. Enter the 6-digit code your app shows now.'
    && await h.locator('#security .twofa .btn.primary').isEnabled() && before.enabled === false);
  await typeCode(h, await code(key)); await h.waitForSelector('#security .recovery-grid');
  const first = await codes(h);
  ok('two-factor: ten recovery codes, shown once', await h.textContent('#security .twofa-title') === 'Save your recovery codes' && first.length === 10 && first.every((c) => /^[a-z0-9]{4}(-[a-z0-9]{4})+$/.test(c)), first[0]?.replace(/[a-z0-9]/g, 'x'));
  ok('two-factor: Continue waits for "I have saved these codes"', await h.locator('#security [data-continue]').isDisabled() && await h.textContent('#security [data-continue]') === 'Continue');
  await shot(h, 'twofa-codes');
  await h.click('#security [data-copy]'); await toasted(h, 'Recovery codes copied');
  ok('two-factor: Copy puts the codes in the clipboard', await h.evaluate(() => navigator.clipboard.readText()) === first.join('\n'));
  const [file] = await Promise.all([h.waitForEvent('download'), h.click('#security [data-dl]')]);
  const saved = readFileSync(await file.path(), 'utf8');
  ok('two-factor: Download gives a text file with the codes', file.suggestedFilename() === 'recovery-codes.txt' && saved.startsWith('Recovery codes for lena@epitech.example\nEach code works once. Keep them somewhere safe.\n\n') && first.every((c) => saved.includes(`\n${c}\n`)));
  await h.check('#security [data-saved]'); await h.click('#security [data-continue]'); await toasted(h, 'Two-factor authentication is on'); await h.waitForSelector('#security [data-disable]');
  ok('two-factor: on, with the codes that are left', await text(h, '#security .twofa-title') === 'Two-factor authentication On' && /10 of 10 recovery codes left\./.test(await text(h, '#security')) && await h.locator('#security .recovery-grid').count() === 0);
  await shot(h, 'account-twofa');

  // Signing out, and the second step
  await signOut(h);
  ok('sign out: back to the sign-in page, the panel hidden', await h.locator('#app-view').isHidden() && await focused(h) === 'email');
  await signIn(h, 'lena@epitech.example', PASSWORD); await h.waitForSelector('#login-2fa .twofa [name=code]');
  ok('second step: the code is asked in place of the form', await h.locator('#login-form').isHidden() && await h.textContent('#login-2fa .twofa-title') === 'Two-factor authentication'
    && await text(h, '#login-2fa .twofa .muted') === 'Enter the 6-digit code from your authenticator app.' && await focused(h) === 'code' && await h.locator('#app-view').isHidden());
  await shot(h, 'second-step');
  await typeCode(h, '000000'); await h.waitForSelector('#login-2fa .form-error:not(:empty)');
  ok('second step: a wrong code is refused with a sentence', await h.textContent('#login-2fa .form-error') === 'That code is not correct. Check the time on your phone and try the newest code.' && await h.locator('#login-2fa .btn.primary').isEnabled());
  await h.click('#login-2fa [data-switch]'); await h.waitForSelector('#login-2fa [name=code][placeholder="xxxx-xxxx"]');
  ok('second step: a recovery code can be typed instead', await text(h, '#login-2fa .twofa .muted') === 'Enter one of your recovery codes. Each code works once.' && await h.textContent('#login-2fa [data-switch]') === 'Use the authenticator app instead'
    && await h.textContent('#login-2fa .form-error') === '' && await focused(h) === 'code');
  await shot(h, 'second-step-recovery');
  await h.click('#login-2fa [data-switch]'); await h.waitForSelector('#login-2fa [name=code][placeholder="000000"]');
  ok('second step: and back to the app code', await h.textContent('#login-2fa [data-switch]') === 'Use a recovery code instead');
  await h.click('#login-2fa [data-back]'); await signedOut(h);
  ok('second step: Back returns to the form', await h.locator('#login-2fa').isHidden() && await h.locator('#login-2fa .twofa').count() === 0 && await focused(h) === 'email');
  await signIn(h, 'lena@epitech.example', PASSWORD); await h.waitForSelector('#login-2fa .twofa [name=code]'); await typeCode(h, await code(key));
  ok('second step: the code of the app opens the panel', await signedIn(h, 'lena@epitech.example') && await h.locator('#login-2fa .twofa').count() === 0);
  await signOut(h); await signIn(h, 'lena@epitech.example', PASSWORD); await h.waitForSelector('#login-2fa [data-switch]'); await h.click('#login-2fa [data-switch]');
  await h.waitForSelector('#login-2fa [name=code][placeholder="xxxx-xxxx"]'); await typeCode(h, first[0]);
  ok('second step: a recovery code opens the panel', await signedIn(h, 'lena@epitech.example'));
  await h.click('#nav-account'); await h.waitForSelector('#security [data-disable]');
  ok('account: one recovery code less', /9 of 10 recovery codes left\./.test(await text(h, '#security')));
  await signOut(h); await signIn(h, 'lena@epitech.example', PASSWORD); await h.waitForSelector('#login-2fa .twofa [name=code]');
  await h.context().clearCookies(); await typeCode(h, '123456'); await toasted(h, 'The sign-in took too long. Please start again.'); await signedOut(h);
  ok('second step: too late, the person starts again', await h.locator('#login-2fa').isHidden() && await h.locator('#app-view').isHidden());

  // After single sign-on, the provider sends the browser back to "/?sso=2fa" or "/?sso_error=…"
  const pending = st.customer(); await pending.post('/api/auth/login', { email: 'lena@epitech.example', password: PASSWORD });
  await h.context().addCookies([{ name: 'panel_session_2fa', value: pending.cookies.get('panel_session_2fa'), url: st.customerUrl, httpOnly: true, sameSite: 'Strict' }]);
  await h.goto(`${st.customerUrl}/?sso=2fa`); await h.waitForSelector('#login-2fa .twofa [name=code]');
  ok('after single sign-on: the second step is asked, and the address is clean', await h.locator('#login-form').isHidden() && await h.evaluate(() => location.search) === '');
  await h.click('#login-2fa [data-switch]'); await h.waitForSelector('#login-2fa [name=code][placeholder="xxxx-xxxx"]'); await typeCode(h, first[1]);
  ok('after single sign-on: the code opens the panel', await signedIn(h, 'lena@epitech.example'));
  await signOut(h); await h.goto(`${st.customerUrl}/?sso=2fa`); await h.waitForSelector('#login-error:not(:empty)');
  ok('after single sign-on: nothing pending, a sentence and the form', await h.textContent('#login-error') === SSO_ERRORS.expired && await h.locator('#login-form').isVisible() && await h.locator('#login-2fa').isHidden());
  for (const [name, sentence] of [...Object.entries(SSO_ERRORS), ['something_else', SSO_ERRORS.failed]]) {
    await h.goto(`${st.customerUrl}/?sso_error=${name}#account`); await h.waitForSelector('#login-error:not(:empty)');
    ok(`after single sign-on: the sentence for "${name}"`, await h.textContent('#login-error') === sentence && await h.evaluate(() => location.search + location.hash) === '#account' && await h.locator('#login-form').isVisible());
  }
  await shot(h, 'sso-error');

  // Two-factor: new codes, turning it off, and when we require it
  await h.goto(st.customerUrl); await signIn(h, 'lena@epitech.example', PASSWORD); await h.waitForSelector('#login-2fa .twofa [name=code]'); await typeCode(h, await code(key));
  await h.waitForSelector('#app-view:visible'); await h.click('#nav-account'); await h.waitForSelector('#security [data-codes]');
  await h.click('#security [data-codes]'); await h.waitForSelector('#prompt[open]');
  ok('new codes: a code is asked first', await h.textContent('#prompt-text') === 'Confirm with a code to create new recovery codes. The old ones stop working.' && await h.textContent('#prompt-ok') === 'Create new codes'
    && await h.textContent('#prompt-hint') === 'The 6-digit code from your authenticator app, or a recovery code.');
  await h.click('#prompt button[value=cancel]'); await h.waitForTimeout(300);
  ok('new codes: Cancel changes nothing', await h.locator('#security .recovery-grid').count() === 0 && (await asks(h, '/api/account/2fa')).recoveryCodesLeft === 8);
  await h.click('#security [data-codes]'); await askedFor(h, '000000'); await toasted(h, 'That code is not correct');
  ok('new codes: a wrong code is refused', await h.locator('#security .recovery-grid').count() === 0);
  await h.click('#security [data-codes]'); await askedFor(h, first[2]); await h.waitForSelector('#security .recovery-grid');
  const second = await codes(h);
  ok('new codes: ten other codes, to save before "Done"', second.length === 10 && !second.some((c) => first.includes(c)) && await h.textContent('#security [data-continue]') === 'Done' && await h.locator('#security [data-continue]').isDisabled());
  await h.check('#security [data-saved]'); await h.click('#security [data-continue]'); await h.waitForSelector('#security [data-disable]');
  ok('new codes: the card again, ten left', /10 of 10 recovery codes left\./.test(await text(h, '#security')));
  await h.click('#security [data-disable]'); await h.waitForSelector('#confirm[open]');
  ok('turning off: asked twice', await h.textContent('#confirm-text') === 'Turn off two-factor authentication? Signing in will only need your password.' && await h.textContent('#confirm-ok') === 'Continue');
  await h.click('#confirm button[value=cancel]'); await h.waitForTimeout(300);
  ok('turning off: Cancel keeps it on', await h.locator('#prompt[open]').count() === 0 && (await asks(h, '/api/account/2fa')).enabled === true);
  await h.click('#security [data-disable]'); await h.click('#confirm-ok'); await h.waitForSelector('#prompt[open]');
  ok('turning off: a code is asked, on a red button', await h.textContent('#prompt-text') === 'Confirm with a code to turn off two-factor authentication.' && await h.textContent('#prompt-ok') === 'Turn off' && await h.getAttribute('#prompt-ok', 'class') === 'btn danger');
  await quiet(h); await askedFor(h, first[3]); await toasted(h, 'That code is not correct');
  ok('turning off: an old recovery code is refused', (await asks(h, '/api/account/2fa')).enabled === true);
  await h.click('#security [data-disable]'); await h.click('#confirm-ok'); await askedFor(h, second[0]); await toasted(h, 'Two-factor authentication is off'); await h.waitForSelector('#security [data-enable]');
  ok('turning off: off', await text(h, '#security .twofa-title') === 'Two-factor authentication Off' && (await asks(h, '/api/account/2fa')).enabled === false);
  await a.patch(`/api/admin/users/${lena.userId}`, { totpRequired: true });
  await signOut(h); await signIn(h, 'lena@epitech.example', PASSWORD); await h.waitForSelector('#login-2fa .twofa-qr svg');
  ok('required: the set-up comes before the panel', await h.textContent('#login-2fa .twofa-title') === 'Set up two-factor authentication' && await h.locator('#login-form').isHidden() && await h.locator('#app-view').isHidden()
    && await text(h, '#login-2fa .twofa > .muted') === 'Your account requires a second step when signing in. Set it up once now; it takes about a minute.' && await focused(h) === 'code');
  await shot(h, 'required-setup');
  await h.click('#login-2fa [data-cancel]'); await signedOut(h);
  ok('required: Cancel returns to the form, nobody is signed in', await h.locator('#login-2fa').isHidden() && (await st.customer().get('/api/auth/me')).status === 401 && await h.locator('#app-view').isHidden());
  await signIn(h, 'lena@epitech.example', PASSWORD); await h.waitForSelector('#login-2fa .twofa-qr svg');
  const key2 = await keyOf(h); await typeCode(h, await code(key2)); await h.waitForSelector('#login-2fa .recovery-grid');
  ok('required: the recovery codes come before the panel too', (await codes(h)).length === 10 && await h.textContent('#login-2fa [data-continue]') === 'Continue' && await h.locator('#app-view').isHidden() && key2 !== key);
  await h.check('#login-2fa [data-saved]'); await h.click('#login-2fa [data-continue]');
  ok('required: then the panel opens', await signedIn(h, 'lena@epitech.example') && await h.locator('#login-2fa .twofa').count() === 0);
  await h.click('#nav-account'); await h.waitForSelector('#security [data-codes]');
  ok('required: the account page says so and has no "Turn off"', /Your provider requires it for your account\./.test(await text(h, '#security')) && await h.locator('#security [data-disable]').count() === 0);
  await shot(h, 'account-required');
  await h.context().clearCookies(); await h.click('#nav-account'); await signedOut(h);
  ok('a session that ended: the sign-in page comes back', await h.locator('#app-view').isHidden() && await focused(h) === 'email');

  // Passkeys, on a name, with an authenticator that Chromium plays
  const k = await open(local(st.customerUrl)); await signedOut(k);
  const cdp = await k.context().newCDPSession(k); await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  ok('passkey: offered above the password, on a name', await text(k, '#login-form .passkey-btn') === 'Sign in with a passkey' && await text(k, '#login-form .or-divider') === 'or with your password'
    && await k.evaluate(() => { const f = document.querySelector('#login-form'); const at = (s) => [...f.querySelectorAll('*')].indexOf(f.querySelector(s)); return at('.passkey-btn') < at('.or-divider') && at('.or-divider') < at('[name=email]'); }));
  await shot(k, 'signin-passkey');
  await k.click('.passkey-btn'); await k.waitForFunction(() => !document.querySelector('.passkey-btn').disabled); await k.waitForTimeout(300);
  ok('passkey: without one, nothing happens and nothing is said', await k.textContent('#login-error') === '' && await k.locator('#app-view').isHidden());
  db.exec(`UPDATE users SET totp_required = 0, totp_enabled = 0 WHERE id = ${lena.userId}`); // the password alone again
  await signIn(k, 'lena@epitech.example', PASSWORD); await k.waitForSelector('#app-view:visible');
  await k.context().addCookies([{ name: 'panel_session', value: oldSession(lena.userId, 'lena@epitech.example', db.prepare('SELECT session_no FROM users WHERE id = ?').get(lena.userId).session_no), url: local(st.customerUrl), httpOnly: true, sameSite: 'Strict' }]);
  await k.reload(); await k.waitForSelector('#app-view:visible'); await k.click('#nav-account'); await k.waitForSelector('#passkeys [data-add-passkey]:enabled');
  ok('passkey: can be added on a name', await k.locator('#passkeys .warn-text').count() === 0 && await text(k, '#passkeys .twofa-title') === 'Passkeys None');
  await k.click('#passkeys [data-add-passkey]'); await k.waitForSelector('#prompt[open]');
  ok('passkey: an old session must give the password first', await k.textContent('#prompt-text') === 'Confirm with your password to add a passkey.' && await k.getAttribute('#prompt-input', 'type') === 'password'
    && await k.textContent('#prompt-ok') === 'Continue' && await k.textContent('#prompt-hint') === 'You signed in a while ago. This makes sure it is really you.');
  await askedFor(k, 'not-the-password'); await toasted(k, 'The password is not correct');
  ok('passkey: a wrong password adds nothing', (await asks(k, '/api/account/passkeys')).passkeys.length === 0);
  await k.click('#passkeys [data-add-passkey]'); await askedFor(k, PASSWORD); await k.waitForSelector('#prompt[open] #prompt-text:text-is("Name this passkey")');
  ok('passkey: a name is proposed', await k.inputValue('#prompt-input') === 'Linux' && await k.getAttribute('#prompt-input', 'type') === 'text' && await k.textContent('#prompt-hint') === 'So you can tell your passkeys apart, e.g. "Laptop" or "YubiKey".');
  await askedFor(k, 'Laptop'); await toasted(k, 'Passkey “Laptop” added. Next time, choose “Sign in with a passkey”.'); await k.waitForSelector('#passkeys [data-passkey]');
  const today = await k.evaluate(() => new Date().toLocaleDateString());
  ok('passkey: in the list, with its name and its dates', await text(k, '#passkeys .twofa-title') === 'Passkeys 1' && await text(k, '#passkeys [data-passkey] strong') === 'Laptop'
    && await text(k, '#passkeys [data-passkey] .muted') === `This device or security key · added ${today} · last used never`, await text(k, '#passkeys [data-passkey] .muted'));
  await shot(k, 'account-passkey');
  await k.click('#passkeys [data-rename-passkey]'); await k.waitForSelector('#prompt[open]');
  ok('passkey: Rename proposes the name it has', await k.textContent('#prompt-text') === 'New name for this passkey' && await k.inputValue('#prompt-input') === 'Laptop');
  await askedFor(k, 'Work <b>laptop</b>'); await k.waitForSelector('#passkeys [data-passkey] strong:text-is("Work <b>laptop</b>")');
  ok('passkey: renamed, as typed, without HTML', await k.locator('#passkeys [data-passkey] b').count() === 0);
  await signOut(k); await k.click('.passkey-btn');
  ok('passkey: signs in without an email or a password', await signedIn(k, 'lena@epitech.example'));
  await k.click('#nav-account'); await k.waitForSelector('#passkeys [data-passkey]');
  ok('passkey: the day it was used last', await text(k, '#passkeys [data-passkey] .muted') === `This device or security key · added ${today} · last used ${today}`);
  await k.click('#passkeys [data-add-passkey]'); await toasted(k, 'This device already has a passkey for your account.');
  ok('passkey: a fresh session adds without the password, and the same device twice is refused', await k.locator('#passkeys [data-passkey]').count() === 1 && await k.locator('#prompt[open]').count() === 0);
  await k.click('#passkeys [data-remove-passkey]'); await k.waitForSelector('#confirm[open]');
  ok('passkey: Remove asks first', await k.textContent('#confirm-text') === 'Remove the passkey “Work <b>laptop</b>”? You can no longer sign in with it.' && await k.textContent('#confirm-ok') === 'Remove');
  await k.click('#confirm-ok'); await toasted(k, 'Passkey removed'); await k.waitForSelector('#passkeys [data-passkey]', { state: 'detached' });
  ok('passkey: removed', await text(k, '#passkeys .twofa-title') === 'Passkeys None' && (await asks(k, '/api/account/passkeys')).passkeys.length === 0);

  // The invitation link
  const mia = await invited('mia@example.com', { requireTotp: true });
  const i = await open(`${st.customerUrl}/#invite=${mia.token}`); await i.waitForSelector('#invite-form');
  ok('invitation: a password is asked for the invited address', await i.textContent('#login-2fa .twofa-title') === 'Set your password' && await text(i, '#invite-form strong') === 'mia@example.com'
    && await i.inputValue('#invite-form [name=username]') === 'mia@example.com' && await i.locator('#login-form').isHidden() && await focused(i) === 'password');
  ok('invitation: the token left the address bar at once', await i.evaluate(() => location.href) === `${st.customerUrl}/`);
  ok('invitation: two-factor is announced when it will be asked', /At your first sign-in you'll also set up two-factor authentication/.test(await text(i, '#invite-form')));
  await shot(i, 'invitation');
  await i.fill('#invite-form [name=password]', 'a-good-long-passphrase'); await i.fill('#invite-form [name=password2]', 'another-long-passphrase'); await i.keyboard.press('Enter'); await i.waitForSelector('#invite-form .form-error:not(:empty)');
  ok('invitation: two passwords that differ', await i.textContent('#invite-form .form-error') === "The two passwords don't match.");
  await i.fill('#invite-form [name=password]', 'short'); await i.fill('#invite-form [name=password2]', 'short'); await i.keyboard.press('Enter'); await i.waitForTimeout(300);
  ok('invitation: a short password is not sent', await i.locator('#invite-form').count() === 1 && (await st.customer().post('/api/invite/check', { token: mia.token })).json.valid === true);
  await i.fill('#invite-form [name=password]', 'a-good-long-passphrase'); await i.fill('#invite-form [name=password2]', 'a-good-long-passphrase'); await i.keyboard.press('Enter');
  await toasted(i, 'Your password is set. Sign in now.'); await signedOut(i);
  ok('invitation: then the sign-in form, with the address filled in', await i.inputValue('#login-form [name=email]') === 'mia@example.com' && await focused(i) === 'password' && await i.textContent('#login-error') === '' && await i.locator('#login-2fa').isHidden());
  await i.fill('#login-form [name=password]', 'a-good-long-passphrase'); await i.keyboard.press('Enter'); await i.waitForSelector('#login-2fa .twofa-qr svg');
  ok('invitation: the new password signs in', await i.textContent('#login-2fa .twofa-title') === 'Set up two-factor authentication');
  const used = await open(`${st.customerUrl}/#invite=${mia.token}`); await used.waitForSelector('#login-2fa [data-to-signin]');
  ok('invitation: a link works once', await used.textContent('#login-2fa .twofa-title') === 'This link is not valid' && /It may have been used already or replaced by a newer invitation\./.test(await text(used, '#login-2fa')) && await used.locator('#login-form').isHidden());
  await shot(used, 'invitation-used');
  await used.click('[data-to-signin]'); await signedOut(used);
  ok('invitation: "Go to sign-in" shows the form', await used.locator('#login-2fa').isHidden() && await focused(used) === 'email');
  const noah = await invited('noah@example.com');
  const plain = await open(`${st.customerUrl}/#invite=${noah.token}`); await plain.waitForSelector('#invite-form');
  ok('invitation: no word about two-factor when it is not asked', !/two-factor/.test(await text(plain, '#invite-form')));
  db.prepare("UPDATE users SET invite_expires = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(noah.id);
  const late = await open(`${st.customerUrl}/#invite=${noah.token}`); await late.waitForSelector('#login-2fa [data-to-signin]');
  ok('invitation: after three days, it says so', await late.textContent('#login-2fa .twofa-title') === 'This invitation has expired' && /Invitation links work for 3 days\. Ask your provider to send a new one\./.test(await text(late, '#login-2fa')));

  // The administration
  const ad = await open(st.adminUrl); await signedOut(ad);
  ok('admin: the page asks an email and a password', await ad.textContent('#login-form h1') === 'Administration' && await ad.locator('.passkey-btn, .sso-btn, .password-btn, .or-divider').count() === 0 && await focused(ad) === 'email');
  await shot(ad, 'admin-signin');
  await signIn(ad, ADMIN.email, 'not-the-password'); await ad.waitForSelector('#login-error:not(:empty)');
  ok('admin: a wrong password is refused with a sentence', await ad.textContent('#login-error') === 'Email or password is incorrect' && await ad.locator('#app-view').isHidden());
  await signIn(ad, 'lena@epitech.example', PASSWORD); await ad.waitForTimeout(600);
  ok('admin: a customer gets the same sentence', await ad.textContent('#login-error') === 'Email or password is incorrect' && await ad.locator('#app-view').isHidden());
  await signIn(ad, ADMIN.email, ADMIN.password);
  ok('admin: the right password opens the administration', await signedIn(ad, ADMIN.email) && await ad.locator('#side-nav .nav-item').count() > 0);
  await ad.click('#nav-account'); await ad.waitForSelector('#admin-2fa [data-enable]'); await ad.waitForSelector('#admin-passkeys [data-add-passkey]');
  ok('admin: "Your account" has two-factor and the passkeys', await text(ad, '#admin-2fa .twofa-title') === 'Two-factor authentication Off' && await text(ad, '#admin-passkeys .twofa-title') === 'Passkeys None' && await ad.locator('#admin-passkeys [data-add-passkey]').isDisabled());
  await shot(ad, 'admin-account');
  await ad.click('#admin-2fa [data-enable]'); await ad.waitForSelector('#admin-2fa .twofa-qr svg'); await ad.click('#admin-2fa [data-cancel]'); await ad.waitForSelector('#admin-2fa [data-enable]');
  ok('admin: the set-up opens there and Cancel closes it', await ad.locator('#admin-2fa .twofa-qr').count() === 0);
  await ad.click('#nav-members'); await ad.waitForSelector('#member-rows'); await ad.click('#nav-account'); await ad.waitForSelector('#admin-2fa [data-enable]');
  ok('admin: the page opens again after another one', await ad.locator('#admin-passkeys [data-add-passkey]').count() === 1);
  await signOut(ad);
  ok('admin: sign out', await ad.locator('#app-view').isHidden() && await focused(ad) === 'email');

  // ---- Single sign-on beside the passwords, a second factor for every admin, and few tries
  s2 = await startStack({ env: { PANEL_NAME: 'TekitUp', ADMIN_REQUIRE_2FA: 'true', SIGNIN_RATE_LIMIT: '12', PASSWORD_LOGIN_CUSTOMER: 'false', OIDC_ENABLED: 'true', OIDC_ISSUER: 'https://login.example.test',
    OIDC_CLIENT_ID: 'panel', OIDC_BUTTON_LABEL: 'Sign in with Example', PANEL_PUBLIC_URL: 'https://panel.example.test', ADMIN_PUBLIC_URL: 'https://admin.example.test' } });
  const c2 = await open(s2.customerUrl); await c2.waitForSelector('#login-form .sso-btn');
  ok('single sign-on only: one button, with our words, to the address of the panel', await text(c2, '.sso-btn') === 'Sign in with Example' && await c2.getAttribute('.sso-btn', 'href') === 'https://panel.example.test/api/auth/oidc/start'
    && await c2.locator('.password-btn, .or-divider').count() === 0);
  ok('single sign-on only: the passkey button comes first, a public address being set', await c2.evaluate(() => [...document.querySelectorAll('#login-form .btn')].filter((x) => !x.hidden).map((x) => x.classList[1]).join()) === 'passkey-btn,sso-btn');
  ok('single sign-on only: no field for a password', await c2.locator('#login-form [name=email]').isHidden() && await c2.locator('#login-form [name=password]').isHidden() && await c2.locator('#login-form button[type=submit]').isHidden());
  await shot(c2, 'sso-only');
  const a2 = await open(s2.adminUrl); await a2.waitForSelector('#login-form .sso-btn');
  ok('admin with both: the button of single sign-on, the password behind a click', await text(a2, '.sso-btn') === 'Sign in with Example' && await a2.getAttribute('.sso-btn', 'href') === 'https://admin.example.test/api/auth/oidc/start'
    && await text(a2, '.password-btn') === 'Sign in with a password' && await a2.locator('#login-form [name=email]').isHidden() && await a2.locator('#login-form button[type=submit]').isHidden()
    && await a2.evaluate(() => [...document.querySelectorAll('#login-form .btn')].filter((x) => !x.hidden).map((x) => x.classList[1]).join()) === 'passkey-btn,sso-btn,ghost');
  await shot(a2, 'sso-and-password');
  await a2.click('.password-btn'); await a2.waitForSelector('#login-form [name=email]:visible');
  ok('admin with both: the click shows the fields and takes the focus', await a2.locator('.password-btn').count() === 0 && await a2.locator('#login-form [name=password]').isVisible() && await a2.locator('#login-form button[type=submit]').isVisible() && await focused(a2) === 'email');
  await signIn(a2, ADMIN.email, ADMIN.password); await a2.waitForSelector('#login-2fa .twofa-qr svg');
  ok('admin, second factor for all: the set-up comes before the administration', await a2.textContent('#login-2fa .twofa-title') === 'Set up two-factor authentication' && await a2.locator('#app-view').isHidden());
  const key3 = await keyOf(a2); await typeCode(a2, await code(key3)); await a2.waitForSelector('#login-2fa .recovery-grid');
  const third = await codes(a2); await a2.check('#login-2fa [data-saved]'); await a2.click('#login-2fa [data-continue]');
  ok('admin, second factor for all: then the administration opens', await signedIn(a2, ADMIN.email));
  await signOut(a2); await signIn(a2, ADMIN.email, ADMIN.password); await a2.waitForSelector('#login-2fa .twofa [name=code]'); await typeCode(a2, await code(key3));
  ok('admin, second factor for all: the code at each sign-in', await signedIn(a2, ADMIN.email));
  await a2.click('#nav-account'); await a2.waitForSelector('#admin-2fa [data-codes]');
  ok('admin, second factor for all: their account page shows it on', await text(a2, '#admin-2fa .twofa-title') === 'Two-factor authentication On');
  await signOut(a2);
  const waiting = s2.admin(); await waiting.post('/api/auth/login', ADMIN);
  await a2.context().addCookies([{ name: 'panel_admin_session_2fa', value: waiting.cookies.get('panel_admin_session_2fa'), url: s2.adminUrl, httpOnly: true, sameSite: 'Strict' }]);
  await a2.goto(`${s2.adminUrl}/?sso=2fa`); await a2.waitForSelector('#login-2fa [data-switch]'); await a2.click('#login-2fa [data-switch]'); await a2.waitForSelector('#login-2fa [name=code][placeholder="xxxx-xxxx"]'); await typeCode(a2, third[0]);
  ok('admin after single sign-on: the second step, then the administration', await signedIn(a2, ADMIN.email) && await a2.evaluate(() => location.search) === '');
  await signOut(a2);
  let said = '';
  for (let n = 0; n < 14 && !/Rate limit/.test(said); n += 1) {
    await signIn(a2, ADMIN.email, 'not-the-password'); await a2.waitForFunction((was) => { const now = document.querySelector('#login-error').textContent; return now && (now !== was || !document.querySelector('#login-form button[type=submit]').disabled); }, said);
    await a2.waitForSelector('#login-form button[type=submit]:enabled'); said = await a2.textContent('#login-error');
  }
  ok('too many tries: a sentence says to wait', /^Rate limit exceeded, retry in \d+ (seconds?|minutes?)$/.test(said), said);
  await shot(a2, 'too-many');

  ok('no error', !errs.length, errs.join());
} catch (e) { console.log('FAIL ', e.message.slice(0, 700)); process.exitCode = 1; } finally { await b.close(); db.close(); await st.stop(); await s2?.stop(); }
