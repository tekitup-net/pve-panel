// The page of one server, tab by tab, in a real browser, with screenshots. Each line of the output is one check.
// PW_CHROMIUM_PATH=/path/to/chromium node test/pages/server.mjs [DIRECTORY_OF_THE_SCREENSHOTS]
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { startStack } from '../support/stack.mjs';

const out = process.argv[2] ?? mkdtempSync(`${tmpdir()}/pages-`);
const ok = (n, v, x = '') => { console.log(v ? 'OK   ' : 'FAIL ', n, x); if (!v) process.exitCode = 1; };
// As in production: none of the services that TekitUp does not use.
const st = await startStack({ env: { PANEL_NAME: 'TekitUp', MAX_SNAPSHOTS: '2', CUSTOMER_NETWORKS: 'false', VPN_ENABLED: 'false', TAILSCALE_ENABLED: 'false' } });
const [LENA, TOM, PASSWORD] = ['lena@epitech.example', 'tom@epitech.example', 'another-long-password'];
const lena = await st.customerWith(LENA);
const tom = await st.customerWith(TOM);
const a = await st.adminSession();
const db = new DatabaseSync(`${st.dir}/panel.db`);
const cfg = (o = {}) => ({ cores: 2, sockets: 1, memory: 4096, ostype: 'l26', boot: 'order=virtio0', virtio0: 'proxmox-storage:1/a.qcow2,size=32G', ...o });
const [one, two] = [st.mock.vms.get(101), st.mock.vms.get(102)];
one.cfg = cfg(); two.cfg = cfg();
// A public key as OpenSSH writes it: the type, then the key, each after its length.
const field = (b) => Buffer.concat([Buffer.from([0, 0, 0, b.length]), b]);
const KEY = `ssh-ed25519 ${Buffer.concat([field(Buffer.from('ssh-ed25519')), field(Buffer.alloc(32, 7))]).toString('base64')}`;

const b = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH, args: ['--no-sandbox'] });
const errs = [];
const open = async (email, scheme = 'light') => {
  const pg = await (await b.newContext({ viewport: { width: 1300, height: 1000 }, colorScheme: scheme })).newPage();
  pg.setDefaultTimeout(14000); pg.on('pageerror', (e) => errs.push(String(e)));
  await pg.goto(st.customerUrl); await pg.fill('[name=email]', email); await pg.fill('[name=password]', PASSWORD); await pg.keyboard.press('Enter');
  return pg;
};
const shot = (p, n) => p.screenshot({ path: `${out}/${n}.png`, fullPage: true });
const text = async (p, sel) => (await p.locator(sel).first().innerText()).replace(/\s+/g, ' ').trim();
const texts = async (p, sel) => (await p.locator(sel).allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
const said = (p, words, kind = '') => p.waitForSelector(`#toasts .toast${kind}:has-text("${words}")`);
/** The question of the dialog and the word on its button, then the answer. */
const asked = async (p, answer = 'ok') => {
  await p.waitForSelector('#confirm[open]');
  const seen = `${await p.textContent('#confirm-text')} [${await p.textContent('#confirm-ok')}]`;
  await p.click(answer === 'ok' ? '#confirm-ok' : '#confirm button[value=cancel]');
  await p.waitForSelector('#confirm:not([open])', { state: 'attached' });
  return seen;
};
const tab = async (p, name, wait) => { await p.click(`[data-tab=${name}]`); await p.waitForSelector(wait); };
const power = (p) => p.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-power]')].filter((x) => x.closest('.power')).map((x) => [x.dataset.power, !x.disabled])));
const row = (vmid) => db.prepare('SELECT * FROM vms WHERE vmid = ?').get(vmid);

try {
  db.exec("UPDATE users SET rules = '2026-12-27'");
  await a.put('/api/admin/vms/101', { userId: lena.userId });
  await a.put('/api/admin/vms/102', { userId: tom.userId });
  const h = await open(LENA);
  await h.click('.server-row'); await h.waitForSelector('#charts .chart');

  // ---- The head and the overview
  ok('opens on the overview, with its number in the address', h.url().endsWith('#101') && await h.getAttribute('[data-tab=overview]', 'aria-selected') === 'true');
  ok('head: name, state, system and size', await text(h, '.server-title h1') === 'web01' && /^Stopped ?Ubuntu, 2 cores, 4\.0 GB memory$/.test(await text(h, '.state-line')), await text(h, '.state-line'));
  ok('tabs of the owner', (await texts(h, '[data-tab]')).join() === 'Overview,Snapshots,Console,Sharing,Activity,Settings', (await texts(h, '[data-tab]')).join());
  ok('stopped: only Start can be clicked', JSON.stringify(await power(h)) === '{"start":true,"shutdown":false,"reboot":false,"stop":false}', JSON.stringify(await power(h)));
  ok('facts of the server', /Server ID 101 System Ubuntu CPU cores 2 Memory 4\.0 GB Disk 20 GB/.test(await text(h, '.specs')), await text(h, '.specs'));
  ok('no address yet, and how to get a public IPv4', /IPv4 Start the server to see its addresses ?For a public IPv4 address, ask us in Support\. IPv6 Start the server to see its addresses/.test(await text(h, '.specs.cols-2')), await text(h, '.specs.cols-2'));
  const heads = await texts(h, '.chart h3');
  ok('four graphs with the last value', heads.length === 4 && heads[0] === 'CPU 40%' && heads[1] === 'Memory 954 MB of 4.0 GB' && /^Network ?Incoming 100 B\/s ?Outgoing 50 B\/s$/.test(heads[2]) && /^Disk ?Read – ?Written –$/.test(heads[3]), heads.join(' | '));
  ok('graph: a round scale, and words for a screen reader', (await texts(h, '.chart:first-child .plot-y span')).join() === '50%,25%,0' && await h.getAttribute('.plot-area', 'aria-label') === 'CPU. Now: Used 40%');
  ok('time range: one hour first', (await texts(h, '.segmented [aria-pressed=true]')).join() === '1 hour');
  await shot(h, 'server-overview');

  const area = h.locator('.plot-area').first();
  const box = await area.boundingBox();
  await h.mouse.move(box.x + box.width - 1, box.y + box.height / 2);
  await h.waitForSelector('.chart:first-child .plot-tip:not([hidden])');
  ok('pointer on a graph: its values of that moment, and a line on every graph', /40% Used$/.test(await text(h, '.plot-tip:not([hidden])')) && await h.locator('.plot-tip:not([hidden])').count() === 1 && await h.locator('.plot-cursor:not([hidden])').count() === 4, await text(h, '.plot-tip:not([hidden])'));
  await h.mouse.move(box.x + 1, box.y + box.height / 2);
  ok('pointer at the start: the first value', /0\.0% Used$/.test(await text(h, '.plot-tip:not([hidden])')), await text(h, '.plot-tip:not([hidden])'));
  await shot(h, 'server-tip');
  await h.mouse.move(box.x + box.width / 2, box.y - 60);
  ok('pointer away: nothing left', await h.locator('.plot-tip:not([hidden]), .plot-cursor:not([hidden])').count() === 0);
  await h.locator('[data-tf=month]').focus(); await h.keyboard.press('Tab');
  await h.waitForSelector('.chart:first-child .plot-tip:not([hidden])');
  const first = await text(h, '.plot-tip:not([hidden])');
  await h.keyboard.press('ArrowLeft');
  const second = await text(h, '.plot-tip:not([hidden])');
  await h.keyboard.press('ArrowRight'); await h.keyboard.press('ArrowRight');
  ok('keyboard: the last value first, the arrows step through the others', /40% Used$/.test(first) && /30% Used$/.test(second) && /40% Used$/.test(await text(h, '.plot-tip:not([hidden])')), `${first} | ${second}`);
  await h.keyboard.press('Tab');
  ok('keyboard: the next graph takes over', await h.locator('.plot-tip:not([hidden])').count() === 1 && /Used$/.test(await text(h, '.chart:nth-child(2) .plot-tip:not([hidden])')));
  const day = h.waitForRequest((r) => r.url().endsWith('/api/vms/101/rrd?timeframe=day'));
  await h.click('[data-tf=day]'); await day; await h.waitForSelector('#charts .chart');
  ok('time range: one day asked and marked', (await texts(h, '.segmented [aria-pressed=true]')).join() === '1 day' && await h.locator('.plot-tip:not([hidden])').count() === 0);

  // ---- Power
  await h.click('.power [data-power=start]');
  await h.waitForSelector('.state-line .pill-busy:text-is("Working…")');
  ok('start: no question, and no button while it works', Object.values(await power(h)).every((on) => !on));
  await said(h, 'Server started'); await h.waitForSelector('.state-line .pill-running');
  ok('started: said, and the other buttons can be clicked', /^Running for 10m ?Ubuntu/.test(await text(h, '.state-line')) && JSON.stringify(await power(h)) === '{"start":false,"shutdown":true,"reboot":true,"stop":true}', await text(h, '.state-line'));
  ok('after a task: the time range stays', (await texts(h, '.segmented [aria-pressed=true]')).join() === '1 day');
  await h.click('.power [data-power=reboot]');
  const restart = await asked(h, 'cancel');
  await h.waitForTimeout(400);
  ok('restart: asked first, and Cancel does nothing', restart === 'Restart this server? Running programs will be closed. [Restart]' && await h.locator('.pill-busy').count() === 0, restart);
  await h.click('.power [data-power=reboot]'); await asked(h); await said(h, 'Server restarted');
  ok('restart: done after the answer', true);

  // ---- Snapshots
  await tab(h, 'snapshots', '#snap-form');
  ok('snapshots: none yet, and the memory can be kept while it runs', await h.locator(':text("No snapshots yet.")').count() === 1 && await h.isChecked('[name=includeRam]') && await h.isEnabled('[name=includeRam]') && /Include RAM ?Keeps what is running\./.test(await text(h, '#snap-form .check')));
  await h.fill('#snap-form [name=name]', '1bad'); await h.click('#snap-form button'); await h.waitForTimeout(400);
  ok('snapshot: a wrong name is not sent', await h.locator('#snap-form [name=name]:invalid').count() === 1 && await h.locator('.pill-busy').count() === 0);
  await h.fill('#snap-form [name=name]', 'before-upgrade'); await h.fill('#snap-form [name=description]', 'first try'); await h.click('#snap-form button');
  await h.waitForSelector('#snap-form button[disabled]');
  ok('snapshot: no second one while the first is taken', await h.locator('.pill-busy').count() === 1);
  await said(h, 'Snapshot taken'); await h.waitForSelector('.snap-list li');
  ok('snapshot taken: its name, its date, its note, and the form is empty again', /^before-upgrade .*\d.* – includes RAM – first try ?Roll back ?Delete$/.test(await text(h, '.snap-list li')) && await h.inputValue('#snap-form [name=name]') === '' && await h.inputValue('#snap-form [name=description]') === '', await text(h, '.snap-list li'));
  await h.fill('#snap-form [name=name]', 'second'); await h.uncheck('[name=includeRam]'); await h.click('#snap-form button');
  await said(h, 'Snapshot taken'); await h.waitForFunction(() => document.querySelectorAll('.snap-list li').length === 2);
  ok('second snapshot, without the memory', (await texts(h, '.snap-list li')).some((t) => /^second /.test(t) && !/includes RAM/.test(t)) && one.snaps.length === 2);
  await shot(h, 'server-snapshots');
  await h.fill('#snap-form [name=name]', 'third'); await h.click('#snap-form button');
  await said(h, 'Your plan allows 2 snapshots. Delete one to create another.', '.error');
  await h.waitForSelector('#snap-form button:not([disabled])');
  ok('snapshots: not more than the limit', await h.locator('.snap-list li').count() === 2 && one.snaps.length === 2);
  await h.click('[data-rollback="before-upgrade"]');
  const back = await asked(h);
  await said(h, 'Rolled back to snapshot');
  ok('roll back: asked, then done', back === 'Roll back to "before-upgrade"? Everything changed since that snapshot will be lost. [Roll back]', back);
  await h.waitForSelector('[data-delsnap="second"]:not([disabled])'); await h.click('[data-delsnap="second"]');
  const gone = await asked(h);
  await said(h, 'Snapshot deleted'); await h.waitForFunction(() => document.querySelectorAll('.snap-list li').length === 1);
  ok('delete a snapshot: asked, then done', gone === 'Delete snapshot "second"? This can\'t be undone. [Delete]' && one.snaps.length === 1, gone);

  // ---- Console
  await tab(h, 'console', 'iframe.console-frame');
  ok('console: in the page while the server runs', await h.getAttribute('iframe.console-frame', 'src') === '/console.html?vmid=101' && await h.getAttribute('iframe.console-frame', 'title') === 'Console');
  const [pop] = await Promise.all([h.context().waitForEvent('page'), h.click('#open-console')]);
  ok('console: in a window of its own', pop.url().endsWith('/console.html?vmid=101'), pop.url());
  await pop.close();
  await h.click('.power [data-power=shutdown]');
  const down = await asked(h);
  await said(h, 'Server shut down'); await h.waitForSelector(':text("Start the server to open its console.")');
  ok('shut down: asked, and the console closes with it', down === 'Shut down this server? [Shut down]' && await h.locator('iframe.console-frame, #open-console').count() === 0 && await h.getAttribute('[data-tab=console]', 'aria-selected') === 'true', down);
  await tab(h, 'snapshots', '#snap-form');
  ok('snapshot of a stopped server: no memory to keep', !await h.isChecked('[name=includeRam]') && await h.isDisabled('[name=includeRam]') && /Only while the server is running\./.test(await text(h, '#snap-form .check')));

  // ---- Sharing
  await tab(h, 'sharing', '#share-form');
  ok('sharing: with nobody, connected to nothing', await h.locator(':text("Not shared with anybody.")').count() === 1 && await h.locator('#link-list :text("Not connected to any server.")').count() === 1 && /This server is number 101\./.test(await text(h, '.links')));
  await h.fill('#share-form [name=email]', LENA); await h.click('#share-form button'); await said(h, 'This server is already yours', '.error');
  ok('sharing: not with oneself, and the address stays to correct it', await h.inputValue('#share-form [name=email]') === LENA);
  await h.fill('#share-form [name=email]', TOM); await h.click('#share-form button'); await h.waitForSelector('ul.members li');
  ok('shared: the person is listed, and the form is empty again', await text(h, 'ul.members li') === `${TOM} Remove` && await h.inputValue('#share-form [name=email]') === '');
  await shot(h, 'server-sharing');

  const t = await open(TOM);
  await t.waitForSelector(`.server-row:has-text("Shared by ${LENA}")`);
  await t.click(`.server-row:has-text("Shared by ${LENA}")`); await t.waitForSelector('#charts .chart');
  ok('shared with me: no snapshots, no settings', (await texts(t, '[data-tab]')).join() === 'Overview,Console,Sharing' && JSON.stringify(await power(t)) === '{"start":true,"shutdown":false,"reboot":false,"stop":false}', (await texts(t, '[data-tab]')).join());
  await tab(t, 'sharing', '[data-unshare]');
  ok('shared with me: who shares it, and a way out', (await text(t, '#tab-body')).startsWith(`Sharing ${LENA} shares this server with you. You can start it, stop it and use its console. Leave this server`) && await t.locator('#share-form, #link-form').count() === 0, await text(t, '#tab-body'));
  await shot(t, 'server-shared');
  await h.click('ul.members [data-unshare]');
  const stop = await asked(h);
  await h.waitForSelector(':text("Not shared with anybody.")');
  ok('stop sharing: asked, then done', stop === `Stop sharing with ${TOM}? The SSH keys they added stay on the server. [Remove]`, stop);
  await t.waitForSelector('h1:text-is("Servers")');
  ok('no longer shared: the other person is back on their servers', await t.locator('.server-row').count() === 1);
  await h.fill('#share-form [name=email]', TOM); await h.click('#share-form button'); await h.waitForSelector('ul.members li');
  await t.waitForSelector(`.server-row:has-text("Shared by ${LENA}")`);
  await t.click(`.server-row:has-text("Shared by ${LENA}")`); await tab(t, 'sharing', '[data-unshare]'); await t.click('[data-unshare]');
  const leave = await asked(t);
  await t.waitForSelector('h1:text-is("Servers")');
  ok('leave a shared server: asked, then back on my servers', leave === 'Leave this server? Only its owner can share it with you again. [Leave]' && await t.locator('.server-row').count() === 1 && db.prepare('SELECT COUNT(*) AS n FROM vm_members').get().n === 0, leave);

  // ---- Connected servers
  await t.click('.server-row'); await tab(t, 'sharing', '#link-form'); await t.fill('#link-form [name=vmid]', '55');
  await tab(h, 'overview', '#charts .chart'); await tab(h, 'sharing', '#link-form');
  await h.fill('#link-form [name=vmid]', '101'); await h.click('#link-form button'); await said(h, 'This is the number of this server. Type the number of the other one.', '.error');
  await h.fill('#link-form [name=vmid]', '999'); await h.click('#link-form button'); await said(h, 'No server has this number', '.error');
  ok('connect: a wrong number stays to correct it', await h.inputValue('#link-form [name=vmid]') === '999');
  await h.fill('#link-form [name=vmid]', '102'); await h.click('#link-form button'); await h.waitForSelector('#link-list li');
  ok('connect: asked, the owner is not said yet', await text(h, '#link-list li') === 'Server 102: waiting for its owner to accept Cancel' && await h.inputValue('#link-form [name=vmid]') === '');
  await h.click('[data-unlink="102"]'); await h.waitForSelector('#link-list :text("Not connected to any server.")');
  ok('connect: cancelled without a question', await h.locator('#confirm[open]').count() === 0 && db.prepare('SELECT COUNT(*) AS n FROM vm_links').get().n === 0);
  await h.fill('#link-form [name=vmid]', '102'); await h.click('#link-form button'); await h.waitForSelector('#link-list li');
  await t.waitForSelector('#link-list li');
  ok('a request shows by itself, with who asks, and what I was typing stays', await text(t, '#link-list li') === `Server 101 (${LENA}): wants to connect Accept Refuse` && await t.inputValue('#link-form [name=vmid]') === '55', await text(t, '#link-list li'));
  await t.click('[data-open=overview]'); await t.click('.server-row'); await t.waitForSelector('#charts .chart');
  ok('a request to answer: counted on the tab', (await texts(t, '[data-tab]')).join() === 'Overview,Snapshots,Console,Sharing (1),Activity,Settings', (await texts(t, '[data-tab]')).join());
  await tab(t, 'sharing', '#link-list li'); await t.click('[data-unlink="101"]'); await t.waitForSelector('#link-list :text("Not connected to any server.")');
  ok('refuse: without a question, and the tab counts nothing', await t.locator('#confirm[open]').count() === 0 && await text(t, '[data-tab=sharing]') === 'Sharing');
  await h.waitForSelector('#link-list :text("Not connected to any server.")');
  ok('refused: the one who asked sees it by itself', true);
  await h.fill('#link-form [name=vmid]', '102'); await h.click('#link-form button'); await h.waitForSelector('#link-list li');
  await t.waitForSelector('[data-link="101"]'); await t.click('[data-link="101"]');
  const accept = await asked(t);
  await t.waitForSelector('#link-list li:has-text("opening")');
  ok('accept: asked, then the firewall opens', accept === 'Connect to server 101? It will reach every port of this server. [Accept]' && await text(t, '#link-list li') === `Server 101 (${LENA}): opening, this takes about a minute Disconnect`, await text(t, '#link-list li'));
  db.exec('UPDATE vm_links SET open = 1');
  await h.waitForSelector('#link-list li:has-text("connected")');
  ok('connected: both see it by themselves', await text(h, '#link-list li') === `Server 102 (${TOM}): connected Disconnect`, await text(h, '#link-list li'));
  await shot(h, 'server-connected');
  await h.click('[data-unlink="102"]');
  const cut = await asked(h);
  await h.waitForSelector('#link-list :text("Not connected to any server.")');
  ok('disconnect: asked, then done', cut === 'Disconnect from server 102? Its owner would have to accept again. [Disconnect]' && db.prepare('SELECT COUNT(*) AS n FROM vm_links').get().n === 0, cut);
  await t.close();

  // ---- Settings
  await tab(h, 'settings', '[data-rename]');
  const settings = await text(h, '#tab-body');
  ok('settings: name, size, rescue, reinstall, delete', /^Name web01 Rename… Size 2 cores, 4 GB memory, 32 GB disk\. Nothing is erased when you change it\. Change size… Rescue mode For a server that no longer starts: it starts on a rescue system, and its disk is not touched\. Start in rescue mode… Reinstall .* Delete server Permanently deletes the server, its disks and snapshots\. This cannot be undone\. Delete server$/.test(settings) && await h.isEnabled('[data-delete-server]'), settings);
  ok('reinstall: the four systems, and no key yet', (await texts(h, '#reinstall-system option')).join() === 'Ubuntu 26.04 LTS,Debian 13,AlmaLinux 10,NixOS 26.11' && await h.inputValue('#reinstall-system [name=sshKeys]') === '');
  await shot(h, 'server-settings');

  // ---- Rescue mode: the panel writes the request, and shows what provision-fr-mlh1 answers
  await h.click('[data-rescue=on]');
  ok('rescue: asked first', await asked(h) === 'Restart this server on the rescue system? Running programs will be closed. [Restart in rescue mode]');
  await h.waitForSelector('#rescue-pill');
  ok('rescue: said while it starts, with a way back', await text(h, '#rescue') === 'Rescue mode Starting the rescue system… Back to normal start' && row(101).rescue === 'asked', await text(h, '#rescue'));
  db.exec("UPDATE vms SET rescue = 'on' WHERE vmid = 101");
  await h.waitForSelector('#rescue :text("This server runs a rescue system")');
  ok('rescue: on it, where to look', await text(h, '#rescue') === 'Rescue mode This server runs a rescue system. Open its console: lsblk shows your disk, setkmap changes the keyboard. Back to normal start' && await text(h, '#rescue-pill') === 'Rescue mode');
  await shot(h, 'server-rescue');
  await h.click('[data-rescue=off]'); await h.waitForSelector('#rescue :text("Starting on its own disk again…")');
  ok('rescue: the way back is asked at once, and then nothing to click', row(101).rescue === 'leaving' && await h.locator('[data-rescue]').count() === 0);
  db.exec('UPDATE vms SET rescue = NULL WHERE vmid = 101');
  await h.waitForSelector('[data-rescue=on]');
  ok('rescue: over, its tag is gone', await h.locator('#rescue-pill').count() === 0);
  await h.click('[data-rename]'); await h.waitForSelector('#prompt[open]');
  ok('rename: the name of now, to change', await h.textContent('#prompt-text') === 'Name of this server' && await h.inputValue('#prompt-input') === 'web01' && await h.textContent('#prompt-hint') === 'Only in this panel. Empty: its usual name.');
  await h.fill('#prompt-input', 'box'); await h.click('#prompt-ok'); await h.waitForSelector('.server-title h1:text-is("box")');
  ok('renamed: said in the head and in the settings, which stay open', await h.getAttribute('[data-tab=settings]', 'aria-selected') === 'true' && await text(h, '.setting p') === 'box');
  await h.click('[data-rename]'); await h.waitForSelector('#prompt[open]'); await h.fill('#prompt-input', ''); await h.click('#prompt-ok'); await h.waitForSelector('.server-title h1:text-is("web01")');
  ok('rename to nothing: its usual name', row(101).label === null);
  // What was done to it, in words, the newest first: the two renames of just now, and who did them.
  await tab(h, 'activity', '#server-activity li');
  const done = await texts(h, '#server-activity li');
  ok('activity: what was done, by whom, newest first', / Renamed You$/.test(done[0]) && / Renamed box You$/.test(done[1]) && done.some((l) => / An administrator$/.test(l)) && await h.locator('#server-activity h3').count() === 1, done.slice(0, 3).join(' | '));
  ok('activity: no name of an administrator, no raw action', !done.join().includes('admin@') && !/[a-z]_[a-z]/.test(done.join()), done.join(' | '));
  await shot(h, 'activity'); await tab(h, 'settings', '.danger-zone');

  await h.click('[data-resize]'); await h.waitForSelector('#resize-form');
  ok('size: where we are, and what a stopped server does with it', /^web01 Change size of web01 Now: 2 cores, 4 GB memory, 32 GB disk\./.test(await text(h, '.detail-inner')) && /The server is stopped; the new size applies when you start it\./.test(await text(h, '#resize-form')) && await h.getAttribute('[name=diskGb]', 'min') === '32' && await text(h, '[name=memoryMb] option:checked') === '4 GB (now)', await text(h, '.detail-inner'));
  await h.click('#resize-submit'); await h.waitForSelector('#resize-error:not(:empty)');
  ok('size: nothing changed, nothing sent', await h.textContent('#resize-error') === 'Nothing changed.' && row(101).resize === null);
  await h.fill('[name=diskGb]', '40'); await h.click('#resize-submit');
  const grow = await asked(h, 'cancel');
  await h.waitForTimeout(400);
  ok('size: a larger disk is asked twice, and Cancel sends nothing', grow === 'Grow the disk to 40 GB? Disks can\'t be made smaller again. [Grow disk]' && row(101).resize === null && await h.locator('#resize-form').count() === 1, grow);
  await shot(h, 'server-resize');
  await h.click('#resize-form [data-back-to-server]'); await h.waitForSelector('#charts .chart');
  ok('size: Cancel returns to the server, on its first tab', await h.getAttribute('[data-tab=overview]', 'aria-selected') === 'true' && h.url().endsWith('#101'));

  await tab(h, 'settings', '#reinstall-system');
  await h.selectOption('#reinstall-system [name=system]', 'debian-13'); await h.fill('#reinstall-system [name=sshKeys]', `${KEY} lena@laptop`);
  await h.click('#reinstall-system button'); await h.waitForSelector('#prompt[open]');
  ok('reinstall: a word to type first', await h.textContent('#prompt-text') === 'Erase this server and install Debian 13?' && await h.textContent('#prompt-hint') === 'Nothing can be recovered. Type ERASE to confirm.' && await h.textContent('#prompt-ok') === 'Erase and reinstall' && await h.locator('#prompt-ok.danger').count() === 1);
  await h.fill('#prompt-input', 'erase'); await h.click('#prompt-ok'); await h.waitForTimeout(400);
  ok('reinstall: another word is not enough', await h.locator('#prompt[open]').count() === 1 && row(101).reinstall === null);
  await h.click('#prompt button[value=cancel]'); await h.waitForTimeout(400);
  ok('reinstall: Cancel erases nothing, and the form keeps what was chosen', row(101).reinstall === null && await h.inputValue('#reinstall-system [name=system]') === 'debian-13' && (await h.inputValue('#reinstall-system [name=sshKeys]')).startsWith(KEY));
  await h.click('#reinstall-system button'); await h.waitForSelector('#prompt[open]'); await h.fill('#prompt-input', 'ERASE'); await h.click('#prompt-ok');
  await h.waitForSelector('.pending .progress-step');
  ok('reinstall asked: the system and the key are kept for provision-fr-mlh1', row(101).reinstall === 'debian-13' && db.prepare('SELECT ssh_keys FROM users WHERE id = ?').get(lena.userId).ssh_keys === KEY);
  ok('while it is made: what happens, and nothing to click', await text(h, '.state-line') === 'Setting up…' && /^Reinstalling with Debian 13… Your server is being installed and updated\. This takes a few minutes\. This page updates by itself\. Then you can use its console, or connect with SSH\.$/.test(await text(h, '.pending')) && await h.locator('[data-tab], [data-power]').count() === 0, await text(h, '.pending'));
  await shot(h, 'server-pending');
  await h.waitForTimeout(6500); // a reinstall takes minutes: the page asked at least once while it lasted
  db.exec('UPDATE vms SET reinstall = NULL WHERE vmid = 101');
  await h.waitForSelector('#charts .chart');
  ok('made: the page comes back by itself, on its first tab', await h.getAttribute('[data-tab=overview]', 'aria-selected') === 'true');
  await tab(h, 'settings', '#reinstall-system');
  ok('reinstall again: the key is there', await h.inputValue('#reinstall-system [name=sshKeys]') === KEY);
  db.exec("UPDATE vms SET state = 'failed', error = 'No space <left>' WHERE vmid = 101");
  await h.waitForSelector('.pending .error-box');
  ok('failed: said with the reason, as text', await text(h, '.state-line') === 'Setup failed' && await text(h, '.pending') === 'Setting up this server didn\'t work. No space <left> Remove it and try again, or ask us in Support if it keeps happening.' && await h.locator('[data-tab], [data-power], [data-reinstall]').count() === 0, await text(h, '.pending'));
  db.exec("UPDATE vms SET state = 'ready', error = NULL WHERE vmid = 101");
  await h.waitForSelector('#charts .chart');

  // ---- A size that waits for a restart, and what changes without us
  one.status = 'running';
  await h.waitForSelector('.state-line .pill-running');
  ok('started from elsewhere: the page says so by itself', JSON.stringify(await power(h)) === '{"start":false,"shutdown":true,"reboot":true,"stop":true}');
  one.cfg = cfg({ cores: 4 }); one.pending = { cores: 4 }; // as Proxmox holds a change of a running server
  await h.click('[data-open=overview]'); await h.waitForSelector('h1:text-is("Servers")');
  ok('back to the servers: no number in the address any more', !h.url().includes('#'));
  await h.click('.server-row'); await h.waitForSelector('.size-pending');
  ok('a new size that waits: said, with a button to restart', /^Size change waiting for a restart: 4 cores, 4\.0 GB memory\. It takes effect when the server is restarted from this panel; a restart inside the server isn't enough\. Restart now$/.test(await text(h, '.size-pending')), await text(h, '.size-pending'));
  await tab(h, 'settings', '[data-delete-server]');
  ok('delete: not while it runs', await h.isDisabled('[data-delete-server]') && /Shut it down first\.$/.test(await text(h, '.danger-zone:last-child p')));
  await tab(h, 'overview', '.size-pending');
  await h.click('.size-pending [data-power=reboot]');
  const again = await asked(h);
  await said(h, 'Server restarted'); await h.waitForSelector('.size-pending', { state: 'detached' });
  ok('restart now: asked, then the new size is there', again === 'Restart this server? Running programs will be closed. [Restart]' && /CPU cores 4/.test(await text(h, '.specs')), await text(h, '.specs'));
  await h.click('.power [data-power=stop]');
  const plug = await asked(h);
  await said(h, 'Server stopped'); await h.waitForSelector('.state-line .pill-stopped');
  ok('force stop: asked with what it risks', plug === 'Force stop cuts power immediately, like pulling the plug. Unsaved data may be lost. [Force stop]', plug);
  await tab(h, 'settings', '[data-delete-server]:not([disabled])'); await h.click('[data-delete-server]'); await h.waitForSelector('#prompt[open]');
  ok('delete: the number to type', await h.textContent('#prompt-text') === 'Type 101 to delete “web01”' && await h.textContent('#prompt-hint') === 'The server, its disks and all snapshots are deleted permanently.' && await h.textContent('#prompt-ok') === 'Delete server');
  await h.fill('#prompt-input', '102'); await h.click('#prompt-ok'); await h.waitForTimeout(400);
  ok('delete: another number is not enough', await h.locator('#prompt[open]').count() === 1 && row(101).remove === 0);
  await h.click('#prompt button[value=cancel]'); await h.waitForTimeout(400);
  ok('delete: Cancel deletes nothing', row(101).remove === 0 && await h.locator('[data-delete-server]').count() === 1);

  // ---- Two servers of the same person, the address, a phone, the dark theme
  await a.put('/api/admin/vms/102', { userId: lena.userId });
  await h.reload(); await h.waitForSelector('#charts .chart');
  ok('the address of a server opens its page', await text(h, '.server-title h1') === 'web01' && h.url().endsWith('#101'));
  await tab(h, 'sharing', '#link-form'); await h.fill('#link-form [name=vmid]', '102'); await h.click('#link-form button'); await h.waitForSelector('#link-list li');
  ok('two servers of mine: connected without asking anybody', await text(h, '#link-list li') === 'Server 102 (yours): opening, this takes about a minute Disconnect', await text(h, '#link-list li'));
  await h.setViewportSize({ width: 390, height: 850 });
  ok('phone: nothing overflows on Sharing', await h.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await tab(h, 'overview', '#charts .chart');
  ok('phone: nothing overflows on the overview', await h.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  ok('phone: the six tabs fit, as icons with their name to read aloud, and the buttons are two by two', await h.evaluate(() => { const tabs = document.querySelector('.tabs'); const b = [...document.querySelectorAll('.power button')].map((e) => Math.round(e.getBoundingClientRect().top)); return tabs.scrollWidth <= tabs.clientWidth && b[0] === b[1] && b[2] === b[3] && b[0] < b[2]; })
    && await h.getAttribute('[data-tab=activity]', 'aria-label') === 'Activity' && !(await h.isVisible('[data-tab=activity] span')) && await h.isVisible('[data-tab=overview] span')); await shot(h, 'server-phone');
  await tab(h, 'settings', '[data-rename]');
  ok('phone: nothing overflows on the settings', await h.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const d = await open(LENA, 'dark'); await d.click('.server-row:has-text("web01")'); await d.waitForSelector('#charts .chart'); await shot(d, 'server-dark');

  // ---- How full the disk is: what the agent inside a running server tells
  const GB = 2 ** 30;
  const at = async (p, wait = '#disk-use') => { await p.goto(`${st.customerUrl}/#102`); await p.reload(); await p.waitForSelector(wait); };
  await at(d, '#charts .chart');
  ok('disk: only its size while nothing inside tells', /Disk 10 GB$/.test(await text(d, '.specs')) && await d.locator('#disk-use').count() === 0, await text(d, '.specs'));
  two.fsinfo = [{ mountpoint: '/', 'used-bytes': 12 * GB, 'total-bytes': 31 * GB }];
  await at(d);
  ok('disk: how full, with a bar', await text(d, '#disk-use') === '12 of 31 GB' && (await d.locator('#disk-use .meter:not(.high) i').getAttribute('style')).startsWith('width: 38.7'), await text(d, '#disk-use'));
  await shot(d, 'server-disk');
  two.fsinfo[0]['used-bytes'] = 29 * GB;
  await at(d, '#disk-use .meter.high');
  ok('disk: nearly full, the bar says it', await text(d, '#disk-use') === '29 of 31 GB'); await shot(d, 'server-disk-dark');
  await at(h, '#disk-use .meter.high');
  ok('phone: nothing overflows with the bar', await h.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); await shot(h, 'server-disk-phone');
  const f = await (await b.newContext({ viewport: { width: 1300, height: 1000 }, locale: 'fr-FR' })).newPage();
  f.on('pageerror', (e) => errs.push(String(e)));
  await f.goto(st.customerUrl); await f.fill('[name=email]', LENA); await f.fill('[name=password]', PASSWORD); await f.keyboard.press('Enter'); await f.waitForSelector('.server-row');
  await at(f);
  ok('disk: in French', await text(f, '#disk-use') === '29 sur 31 Go', await text(f, '#disk-use')); await shot(f, 'server-disk-french');
  ok('no error', !errs.length, errs.join());
} catch (e) { console.log('FAIL ', e.message.slice(0, 700)); process.exitCode = 1; } finally { await b.close(); db.close(); await st.stop(); }
