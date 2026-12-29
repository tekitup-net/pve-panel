import {
  $, esc, api, toast, fail, confirmAction, promptText, generatePassword,
  bytes, pct, duration, SignedOut, setUnauthorizedHandler,
} from '/shared/ui.js';
import { icon, osIcon, brandMark, applyBrand, applyTheme, isDark } from '/shared/icons.js';
import { netMap } from '/netmap.js';
import { signInSecondStep, renderSecurity } from '/shared/twofa.js';
import { prepareSignIn, resumeSso } from '/shared/signin.js';
import { renderPasskeys } from '/shared/passkeys.js';

const brandReady = applyBrand();
document.querySelectorAll('[data-brand-mark]').forEach((el) => { el.innerHTML = brandMark(32); });

setUnauthorizedHandler(() => showLogin());

const OS_NAMES = {
  l26: 'Linux', l24: 'Linux 2.4', win11: 'Windows 11 / 2022+', win10: 'Windows 10 / 2016–2019',
  win8: 'Windows 8 / 2012', win7: 'Windows 7 / 2008 R2', other: 'Other',
  debian: 'Debian', ubuntu: 'Ubuntu', centos: 'CentOS', alpine: 'Alpine', fedora: 'Fedora',
  archlinux: 'Arch Linux', rocky: 'Rocky Linux', almalinux: 'AlmaLinux', opensuse: 'openSUSE', nixos: 'NixOS',
};

// ---------- state ----------------------------------------------------------
const state = {
  me: null,
  account: { canCreate: false },
  templates: null,       // loaded when the create form opens
  view: 'overview',      // 'overview' | 'server' | 'create' | 'vpn'
  vpnSummary: null,      // devices for the network map
  mapAnimated: false,    // the map draws itself in once per session
  vms: [],
  selected: null,        // vmid
  detail: null,
  tab: 'overview',
  timeframe: 'hour',
  busy: new Set(),       // vmids with a running task
};

// ---------- sign-in --------------------------------------------------------
function resetLogin() {
  const box = $('#login-2fa');
  box.hidden = true;
  box.innerHTML = '';
  $('#login-form').hidden = false;
  $('#login-form [name=email]').focus();
}

const signInReady = prepareSignIn($('#login-form'), {
  onSignedIn: (me) => { resetLogin(); startApp(me); },
});

async function showLogin() {
  clearInterval(state.poll);
  $('#app-view').hidden = true;
  $('#login-view').hidden = false;
  resetLogin();
  await signInReady;
  resumeSso({
    form: $('#login-form'),
    box: $('#login-2fa'),
    errorEl: $('#login-error'),
    onSignedIn: (me) => { resetLogin(); startApp(me); },
    onRestart: resetLogin,
  });
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const err = $('#login-error');
  err.textContent = '';
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    const email = form.email.value;
    const r = await api('/api/auth/login', {
      method: 'POST',
      body: { email, password: form.password.value },
    });
    form.reset();
    if (r.twoFactor) {
      // Password was right; now the code (or the forced 2FA setup)
      form.hidden = true;
      const box = $('#login-2fa');
      box.hidden = false;
      signInSecondStep(box, {
        stage: r.twoFactor,
        email,
        onSignedIn: (me) => { resetLogin(); startApp(me); },
        onRestart: resetLogin,
      });
    } else {
      startApp(r);
    }
  } catch (ex) {
    err.textContent = ex.message;
  } finally {
    button.disabled = false;
  }
});

const themeButton = $('#theme');
const nameTheme = () => { themeButton.textContent = isDark() ? 'Switch to light theme' : 'Switch to dark theme'; };
themeButton.addEventListener('click', () => { applyTheme(isDark() ? 'light' : 'dark'); nameTheme(); });
nameTheme();

$('#logout').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  state.selected = null;
  state.view = 'overview';
  state.mapAnimated = false;
  history.replaceState(null, '', location.pathname); // next sign-in starts on the overview
  showLogin();
});

// ---------- server list ----------------------------------------------------
/** What the lists show of a server: they are drawn again when it changes. */
const lookOf = (v) => `${v.state}/${v.status}/${v.progress}/${v.linkRequests}/${v.resizing}`;

function renderNotice() {
  $('#site-notice').textContent = state.account.notice ?? '';
  $('#site-notice').hidden = !state.account.notice;
}

async function loadList() {
  state.vms = await api('/api/vms');
  renderList();
}

const STATE_TEXT = { creating: 'Setting up…', deleting: 'Deleting…', failed: 'Setup failed', suspended: 'Suspended' };

/** 'running' | 'stopped' | 'busy' | 'failed' — drives colours everywhere. */
function statusOf(vm) {
  if (vm.state === 'failed' || vm.state === 'suspended') return 'failed';
  if (vm.state !== 'ready' || state.busy.has(vm.vmid)) return 'busy';
  return vm.status === 'running' ? 'running' : 'stopped';
}
const statusWord = (vm) => STATE_TEXT[vm.state]
  ?? (state.busy.has(vm.vmid) ? 'Working…' : vm.status === 'running' ? 'Running' : 'Stopped');

function renderList() {
  $('#rack-actions').innerHTML = [
    // TekitUp: the services, each with how many the person has. Under them, the list of the one that is open.
    `<button class="nav-item" id="nav-overview" aria-current="${!['runners', 'sites', 'ports', 'support', 'vpn', 'account'].includes(state.view)}">${icon('server')}<span>Servers</span><span class="count">${state.vms.length || ''}</span></button>`,
    `<button class="nav-item" id="nav-runners" aria-current="${state.view === 'runners'}">${icon('play')}<span>CI runners</span><span class="count">${state.runners?.runners.length || ''}</span></button>`,
    state.sites
      ? `<button class="nav-item" id="nav-sites" aria-current="${state.view === 'sites'}">${icon('globe')}<span>Websites</span><span class="count">${state.sites.sites.length || ''}</span></button>` : '',
    state.ports
      ? `<button class="nav-item" id="nav-ports" aria-current="${state.view === 'ports'}">${icon('network')}<span>Ports</span><span class="count">${state.ports.ports.length || ''}</span></button>` : '',
    state.account.canCreate
      ? `<button class="nav-item" id="new-server" aria-current="${state.view === 'create'}">${icon('plus')}<span>New server</span></button>` : '',
    // Not a service: where to ask us. The number is the answers to read, in red, or else the open requests.
    state.support
      ? `<button class="nav-item" id="nav-support" aria-current="${state.view === 'support'}">${icon('mail')}<span>Support</span>${unread()
        ? `<span class="count alert" title="Answers to read">${unread()}</span>`
        : `<span class="count">${state.support.tickets.filter((t) => t.state === 'open').length || ''}</span>`}</button>` : '',
    state.account.vpn?.enabled
      ? `<button class="nav-item" id="vpn-access" aria-current="${state.view === 'vpn'}">${icon('shield')}<span>VPN access</span></button>` : '',
  ].join('');

  const other = { runners: 'Your runners', sites: 'Your websites', ports: 'Your ports' }[state.view];
  $('#list-label').textContent = other ?? 'Your servers';
  $('#vm-list').hidden = !!other;
  $('#runner-units').hidden = !other;
  $('#runner-units').innerHTML = state.view === 'ports' ? state.ports.ports.map((p) => `
      <li>
        <div class="unit">
          <span class="unit-glyph">${icon('network', { size: 18 })}</span>
          <span class="unit-text"><span class="unit-name">${p.port}</span><span class="unit-meta">${esc(serverOf(p))}, port ${p.target}</span></span>
        </div>
      </li>`).join('') || '<li class="side-empty">No ports yet</li>' : state.view === 'sites' ? state.sites.sites.map((s) => `
      <li>
        <div class="unit">
          <span class="unit-glyph">${icon('globe', { size: 18 })}</span>
          <span class="unit-text"><span class="unit-name">${esc(s.name)}</span><span class="unit-meta">${esc(serverOf(s))}</span></span>
        </div>
      </li>`).join('') || '<li class="side-empty">No websites yet</li>' : (state.runners?.runners ?? []).map((r) => `
      <li>
        <div class="unit">
          <span class="unit-glyph status-${{ online: 'running', failed: 'failed' }[r.state] ?? 'busy'}">${osIcon(FORGES[r.forge]?.icons[0], 18)}<i class="led"></i></span>
          <span class="unit-text">
            <span class="unit-name">${esc(r.url.replace(/^https:\/\//, '').split('/').slice(-2).join('/'))}</span>
            <span class="unit-meta">${esc(RUNNER_STATE[r.state]?.[1] ?? r.state)}</span>
          </span>
        </div>
      </li>`).join('') || '<li class="side-empty">No runners yet</li>';

  const { asked } = state.account;
  $('#vm-list').innerHTML = state.vms.length || asked ? state.vms.map((vm) => `
      <li>
        <button class="unit" data-vmid="${vm.vmid}" aria-current="${state.view === 'server' && vm.vmid === state.selected}">
          <span class="unit-glyph status-${statusOf(vm)}">${osIcon(vm.distro ?? vm.os, 18)}<i class="led"></i></span>
          <span class="unit-text">
            <span class="unit-name">${esc(vm.name)}</span>
            <span class="unit-meta">${esc(statusWord(vm))}</span>
          </span>
        </button>
      </li>`).join('') + (asked ? `
      <li>
        <div class="unit waiting">
          <span class="unit-glyph status-busy">${osIcon(asked.distro, 18)}<i class="led"></i></span>
          <span class="unit-text"><span class="unit-name">New server</span><span class="unit-meta">Creating…</span></span>
        </div>
      </li>` : '')
    : '<li class="side-empty">No servers yet</li>';
}

$('#vm-list').addEventListener('click', (e) => {
  const btn = e.target.closest('.unit');
  if (btn) select(Number(btn.dataset.vmid));
});

// ---------- overview ---------------------------------------------------------
// TekitUp: the panel opens on the service that the person used last.
const lastService = (name) => { try { if (name) localStorage.setItem('service', name); return localStorage.getItem('service'); } catch { return null; } };

async function openHome() {
  lastService('servers');
  state.view = 'overview';
  state.selected = null;
  state.choosing = false;
  history.replaceState(null, '', location.pathname);
  renderList();
  renderHome();
  if (state.account.vpn?.enabled) {
    try {
      state.vpnSummary = await api('/api/vpn');
      if (state.view === 'overview') renderMap(false);
    } catch { /* the map simply shows no device count */ }
  }
}

function renderMap(animate) {
  const holder = $('#netmap-holder');
  if (!holder) return;
  holder.innerHTML = netMap({
    vms: state.vms,
    network: state.account.network,
    vpn: state.account.vpn?.enabled ? { enabled: true, devices: state.vpnSummary?.devices ?? [] } : null,
    busy: state.busy,
    animate,
  });
  // On narrow screens the map scrolls sideways; start centred on the hub.
  const card = holder.parentElement;
  if (card.scrollWidth > card.clientWidth) card.scrollLeft = (card.scrollWidth - card.clientWidth) / 2;
}

function serverRow(vm) {
  const st = statusOf(vm);
  const memShare = vm.maxmem ? vm.mem / vm.maxmem : 0;
  const ready = vm.state === 'ready' && vm.status === 'running';
  const facts = [
    OS_NAMES[vm.distro] ?? (vm.os === 'windows' ? 'Windows' : vm.os === 'linux' ? 'Linux' : null),
    vm.cores ? `${vm.cores} ${vm.cores === 1 ? 'core' : 'cores'}` : null,
    vm.maxmem ? `${bytes(vm.maxmem)} memory` : null,
    vm.maxdisk ? `${bytes(vm.maxdisk)} disk` : null,
  ].filter(Boolean).join(', ');
  return `
    <li>
      <button class="server-row" data-vmid="${vm.vmid}">
        <span class="os-tile os-${vm.os ?? 'other'}">${osIcon(vm.distro ?? vm.os, 22)}</span>
        <span class="row-main">
          <span class="row-name">${esc(vm.name)}</span>
          <span class="row-facts">${esc(vm.sharedBy ? `Shared by ${vm.sharedBy}` : facts || (vm.type === 'lxc' ? 'Container' : 'Virtual machine'))} ${expiryBadge(vm.expiry)}${
            vm.linkRequests ? '<span class="tag warn">Connection request</span>' : ''}</span>
        </span>
        <span class="pill pill-${st}">${esc(statusWord(vm))}</span>
        <span class="row-load" ${ready ? '' : 'hidden'}>
          <span class="load"><span class="load-label">CPU</span><span class="meter"><i style="width:${Math.min(100, (vm.cpu ?? 0) * 100)}%"></i></span><span class="load-val">${pct(vm.cpu)}</span></span>
          <span class="load"><span class="load-label">Memory</span><span class="meter"><i style="width:${Math.min(100, memShare * 100)}%"></i></span><span class="load-val">${pct(memShare)}</span></span>
        </span>
      </button>
    </li>`;
}

/** TekitUp: the server that provision-fr-mlh1 is making. The panel knows it only when it is there. */
const askedRow = ({ distro, system, cores, memoryMb, diskGb }) => `
    <li>
      <div class="server-row waiting" role="status">
        <span class="os-tile os-linux">${osIcon(distro, 22)}</span>
        <span class="row-main">
          <span class="row-name">New server</span>
          <span class="row-facts">${esc(system)}${cores ? `, ${cores} ${cores === 1 ? 'core' : 'cores'}, ${gbOf(memoryMb)} memory, ${diskGb} GB disk` : ''}. It takes a few minutes.</span>
        </span>
        <span class="pill pill-busy">Creating…</span>
      </div>
    </li>`;

/** TekitUp: the quota, with the server that is being made: it is not in the usage yet. */
function quotaCard() {
  const { limits, asked } = state.account;
  const usage = state.account.usage ?? state.usage;
  return [['CPU cores', 'cores', (n) => n], ['Memory', 'memoryMb', gbOf], ['Disk', 'diskGb', (n) => `${n} GB`]].map(([label, key, show]) => {
    const used = usage ? usage[key] + (asked?.[key] || 0) : 0;
    return `
      <div>
        <p><strong>${label}</strong><span>${usage ? `${show(used)} of ${show(limits[key])} used` : 'Loading…'}</span></p>
        <span class="meter"><i style="width:${Math.min(100, (used / limits[key]) * 100 || 0)}%"></i></span>
        <p class="muted">${usage ? `${show(Math.max(0, limits[key] - used))} available` : '&nbsp;'}</p>
      </div>`;
  }).join('');
}

async function refreshQuota() {
  if (!$('#quota')) return;
  await loadUsage().catch(() => {}); // the next redraw asks again
  if ($('#quota')) $('#quota').innerHTML = quotaCard();
  const button = $('[data-new-server]');
  if (button) Object.assign(button, { disabled: !!noNewServer(), title: noNewServer() });
}

const quotaUsed = (left) => left.servers < 1 || left.cores < 1 || left.memoryMb < 2048 || left.diskGb < 32;

/** TekitUp: why the button "New server" is grey, or ''. The quota just below it shows the numbers. */
function noNewServer() {
  const left = remaining();
  return state.account.system ? 'One at a time: wait until the new server is ready'
    : left.servers < 1 ? `You have ${state.account.limits.servers} servers, the most for one person`
    : quotaUsed(left) ? 'Your quota is used: make a server smaller, or delete one' : '';
}

/** TekitUp: provision-fr-mlh1 gives a new account its server, or the choice of one, in a few seconds. */
const isNew = () => Date.now() < state.newUntil;

function renderHome() {
  const running = state.vms.filter((v) => v.state === 'ready' && v.status === 'running').length;
  const n = state.vms.length;
  const own = state.vms.some((v) => !v.sharedBy);
  const lede = n && (own || !state.account.systems)
    ? `${n} server${n === 1 ? '' : 's'}, ${running} running.${
      own && state.account.full ? ' We had no room for the new one you asked for: try a smaller one, or contact us.' : ''}`
    : state.account.canCreate
      ? 'You have no servers yet. Create your first one; it is ready to use in a few minutes.'
      : state.account.systems ? 'Your server is waiting for you. Choose its system and its size.'
      : state.account.system ? `Your server with ${state.account.system} is being created. It appears here in a few minutes.`
      : state.account.refused ? 'You have no servers.'
      : isNew() ? 'One moment, we are getting your account ready…'
      : 'You have no servers yet. When your provider adds one to your account, it appears here.';

  const typed = $('#choose-system'); // a redraw keeps what is in the form
  const chosen = typed?.system?.value;
  if (!own) state.usage = null; // such as after deleting the last one
  const left = remaining();
  const blocked = quotaUsed(left);
  const why = noNewServer();
  // With a server already, behind the button "New server".
  const choose = !(own ? state.choosing : state.account.systems) ? '' : blocked || !state.account.systems ? `
        <div class="pending" id="choose-system">
          <p>${left.servers < 1 ? `You have ${state.account.limits.servers} servers, the most for one person.` : blocked ? 'Your quota is used.' : 'Getting ready…'}</p>
          <p class="muted">${blocked ? 'Make one of your servers smaller, delete one you no longer need, or contact us if you need more.'
            : 'This takes less than a minute. If it stays like this, contact us.'}</p>
        </div>` : state.account.systems ? `
        <form class="create-form" id="choose-system">
          <fieldset>
            <legend>System</legend>
            <div class="choices">${Object.entries(state.account.systems).map(([id, name], i) => `
              <label class="choice">
                <input type="radio" name="system" value="${esc(id)}" ${(chosen ? id === chosen : !i) ? 'checked' : ''}>
                <span class="os-tile choice-ico os-linux">${osIcon(id.split('-')[0], 18)}</span>
                <span><strong>${esc(name)}</strong></span>
              </label>`).join('')}
            </div>
            <p class="muted">Changing it later erases the server. Not sure? Keep Ubuntu.</p>
          </fieldset>
          <fieldset>
            <legend>Size</legend>
            <p class="muted">Left in your quota: ${left.cores} CPU cores,
              ${gbOf(left.memoryMb)} memory, ${left.diskGb} GB disk. You can change the size later, but a disk never gets smaller.</p>
            ${state.account.full ? '<p class="form-error" role="alert">We have no room left for the server you asked for. Try a smaller one, or contact us.</p>' : ''}
            <div class="grid-3">
              <label>CPU cores
                <input name="cores" type="number" min="1" max="${Math.min(16, left.cores)}" value="${esc(typed?.cores?.value ?? Math.min(2, left.cores))}" required></label>
              <label>Memory
                <select name="memoryMb">${MEMORY_STEPS_MB.filter((m) => m >= 2048 && m <= Math.min(65536, left.memoryMb)).map((m) =>
                  `<option value="${m}" ${m === Number(typed?.memoryMb?.value ?? Math.min(4096, left.memoryMb)) ? 'selected' : ''}>${gbOf(m)}</option>`).join('')}</select></label>
              <label>Disk (GB)
                <input name="diskGb" type="number" min="32" max="${Math.min(500, left.diskGb)}" value="${esc(typed?.diskGb?.value ?? 32)}" required></label>
            </div>
          </fieldset>
          <fieldset>
            <legend>Sign-in</legend>
            ${sshKeysField(typed?.sshKeys?.value)}
            <div><button class="btn primary">Create my server</button></div>
          </fieldset>
        </form>` : '';

  $('#detail').innerHTML = `
    <div class="page">
      <header class="page-head">
        <div>
          <h1>Servers</h1>
          <p class="lede">${lede}</p>
          ${state.account.refused && !n ? `<div class="notice warn" role="alert"><p><strong>Your account is not on our list of members.</strong>
            You cannot create a server yet. Ask us on Discord to be added: this page then offers you one.</p></div>` : ''}
        </div>
        ${own && state.account.room && !state.choosing ? `<button class="btn primary" data-new-server ${why ? `disabled title="${why}"` : ''}>${icon('plus')}<span>New server</span></button>` : ''}
        ${state.account.canCreate ? `<button class="btn primary" data-open-create>${icon('plus')}<span>New server</span></button>` : ''}
      </header>
      ${choose}
      ${state.account.limits && (own || state.account.asked) ? `
        <section>
          <h2 class="h2">Your quota</h2>
          <div class="quota" id="quota">${quotaCard()}</div>
        </section>` : ''}
      ${n || state.account.asked ? `
        <section class="server-list">
          <h2 class="h2">${icon('server', { size: 18, cls: 'head-icon' })}Servers</h2>
          <ul class="rows">${state.vms.map(serverRow).join('')}${state.account.asked ? askedRow(state.account.asked) : ''}</ul>
        </section>` : ''}
    </div>`;

  const animate = !state.mapAnimated;
  state.mapAnimated = true;
  renderMap(animate);
  refreshQuota();
}

/** For a new system only: cloud-init reads the keys at the first start. */
const sshKeysField = (keys = state.account.sshKeys) => `
  <label>SSH public keys
    <textarea name="sshKeys" rows="3" maxlength="8000" spellcheck="false" placeholder="ssh-ed25519 AAAA… you@laptop">${esc(keys)}</textarea>
    <span class="hint">Optional, one per line. To connect with <span class="mono">ssh student@</span> and the address of the server.
      No key yet? Run <span class="mono">ssh-keygen</span> on your computer, and paste the file that ends with <span class="mono">.pub</span>.
      Kept here for your next reinstall.</span>
  </label>`;

$('#detail').addEventListener('submit', async (e) => {
  if (e.target.id === 'reinstall-system') {
    e.preventDefault();
    const { vmid } = state.detail;
    const system = e.target.system.value;
    const sshKeys = e.target.sshKeys.value;
    const sure = await promptText(`Erase this server and install ${state.detail.systems[system]}?`, {
      hint: 'Nothing can be recovered. Type ERASE to confirm.', okLabel: 'Erase and reinstall', pattern: 'ERASE', danger: true,
    });
    if (!sure) return;
    try {
      await api(`/api/vms/${vmid}/system`, { method: 'POST', body: { system, sshKeys } });
      state.account = await api('/api/account');
      await loadList();
      await loadDetail();
    } catch (ex) {
      fail(ex);
    }
    return;
  }
  if (e.target.id === 'share-form') {
    e.preventDefault();
    try {
      const body = { email: e.target.email.value.trim() };
      state.detail.members = (await api(`/api/vms/${state.selected}/members`, { method: 'POST', body })).members;
      renderTab();
    } catch (ex) { fail(ex); }
    return;
  }
  if (e.target.id === 'link-form') {
    e.preventDefault();
    if (await setLink('POST', '', { vmid: Number(e.target.vmid.value) })) e.target.reset();
    return;
  }
  if (e.target.id !== 'choose-system') return;
  e.preventDefault();
  const button = e.target.querySelector('button');
  button.disabled = true;
  try {
    const { system, sshKeys, cores, memoryMb, diskGb } = e.target;
    await api('/api/system', { method: 'POST', body: {
      system: system.value, sshKeys: sshKeys.value, cores: Number(cores.value), memoryMb: Number(memoryMb.value), diskGb: Number(diskGb.value),
    } });
    state.choosing = false;
  } catch (ex) {
    fail(ex);
    button.disabled = false;
  }
  state.account = await api('/api/account').catch(() => state.account);
  renderList();
  if (state.account.systems) return; // refused, such as a wrong key: the form stays, to correct it
  if (state.view === 'overview') renderHome();
});

async function select(vmid) {
  if (!state.vms.some((v) => v.vmid === vmid)) return openHome();
  state.view = 'server';
  state.selected = vmid;
  state.tab = 'overview';
  renderList();
  history.replaceState(null, '', `#${vmid}`);
  await loadDetail();
}

// ---------- detail ---------------------------------------------------------
async function loadDetail() {
  if (!state.selected || state.view !== 'server') return;
  const listed = state.vms.find((v) => v.vmid === state.selected);
  if (listed && listed.state !== 'ready') {
    renderPending(listed);
    return;
  }
  try {
    state.detail = await api(`/api/vms/${state.selected}`);
    renderDetail();
  } catch (err) { fail(err); }
}

const crumbs = () => `
  <nav class="crumbs" aria-label="Breadcrumb">
    <button class="link-btn" data-open="overview">${icon('back', { size: 16 })}<span>Servers</span></button>
  </nav>`;

function renderPending(vm) {
  const st = statusOf(vm);
  const body = {
    creating: `
      ${vm.progress ? `<p class="progress-step"><span class="spinner" aria-hidden="true"></span>${esc(vm.progress)}…</p>` : ''}
      <p>Your server is being installed and updated. This takes a few minutes. This page updates by itself.</p>
      <p class="muted">Then you can use its console, or connect with SSH.</p>`,
    suspended: `
      <p>We suspended this server because of how it was used. Nobody can start it, open it or change it${vm.sharedBy ? '' : ', and you cannot create another one'}.</p>
      <p>Its files are kept for now. To ask why or to reply, write to <a href="mailto:support@tekitup.net">support@tekitup.net</a> with the number ${vm.vmid}.</p>`,
    deleting: '<p class="progress-step"><span class="spinner" aria-hidden="true"></span>Deleting the server and its disks…</p>',
    failed: `
      <p>Setting up this server didn't work.</p>
      ${vm.error ? `<p class="error-box">${esc(vm.error)}</p>` : ''}
      <p class="muted">${vm.reinstallable && state.account.canCreate
        ? 'Reinstall it to try again, remove it, or contact support if it keeps happening.'
        : 'Remove it and try again, or contact support if it keeps happening.'}</p>
      <div class="row">
        ${vm.reinstallable && state.account.canCreate ? `<button class="btn" data-reinstall>${icon('restart')}<span>Reinstall</span></button>` : ''}
        ${vm.deletable ? `<button class="btn danger" data-delete-server>${icon('trash')}<span>Remove server</span></button>` : ''}
      </div>`,
  }[vm.state];
  $('#detail').innerHTML = `
    <div class="page">
      ${crumbs()}
      <header class="server-head">
        <span class="os-tile os-${vm.os ?? 'other'} big">${osIcon(vm.distro ?? vm.os, 28)}</span>
        <div class="server-title">
          <h1>${esc(vm.name)}</h1>
          <p class="state-line"><span class="pill pill-${st}">${esc(STATE_TEXT[vm.state])}</span></p>
        </div>
      </header>
      <div class="pending">${body}</div>
    </div>`;
}

function renderDetail() {
  const vm = state.detail;
  const busy = state.busy.has(vm.vmid);
  const running = vm.status === 'running';
  const st = busy ? 'busy' : running ? 'running' : 'stopped';
  const statusText = busy ? 'Working…' : running ? `Running for ${duration(vm.uptime)}` : 'Stopped';
  const facts = [
    OS_NAMES[vm.distro ?? vm.os] ?? null,
    vm.cores ? `${vm.cores} ${vm.cores === 1 ? 'core' : 'cores'}` : null,
    vm.memoryMb ? `${bytes(vm.memoryMb * 1024 * 1024)} memory` : null,
  ].filter(Boolean).join(', ');
  // Someone the server is shared with has less: no snapshots, no reinstall, nothing that erases the work of the owner.
  const tabs = [['overview', 'Overview', 'chart'], ...(vm.sharedBy ? [] : [['snapshots', 'Snapshots', 'camera']]), ['console', 'Console', 'terminal']];
  if (state.account.tailscale && vm.type !== 'lxc' && !vm.sharedBy) tabs.push(['remote', 'Remote access', 'link']);
  if (state.account.backups && !vm.sharedBy) tabs.push(['backups', 'Backups', 'archive']);
  if (vm.osFamily === 'windows' && !vm.sharedBy) tabs.push(['updates', 'Updates', 'download']);
  tabs.push(['sharing', vm.linkRequests ? `Sharing (${vm.linkRequests})` : 'Sharing', 'users']);
  if (!vm.sharedBy) tabs.push(['settings', 'Settings', 'gear']);

  $('#detail').innerHTML = `
    <div class="page">
      ${crumbs()}
      <header class="server-head">
        <span class="os-tile os-${vm.osFamily ?? 'other'} big">${osIcon(vm.distro ?? vm.osFamily, 28)}</span>
        <div class="server-title">
          <h1>${esc(vm.name)}</h1>
          <p class="state-line"><span class="pill pill-${st}">${statusText}</span><span class="muted">${esc(facts)}</span></p>
        </div>
        <div class="power" role="group" aria-label="Power">
          <button class="btn primary" data-power="start" ${running || busy || vm.expiry?.expired ? 'disabled' : ''}>${icon('play')}<span>Start</span></button>
          <button class="btn" data-power="shutdown" ${!running || busy ? 'disabled' : ''}>${icon('power')}<span>Shut down</span></button>
          <button class="btn" data-power="reboot" ${!running || busy ? 'disabled' : ''}>${icon('restart')}<span>Restart</span></button>
          <button class="btn danger" data-power="stop" ${!running || busy ? 'disabled' : ''}>${icon('stop')}<span>Force stop</span></button>
        </div>
      </header>
      ${expiryBanner(vm)}

      <div class="tabs" role="tablist">
        ${tabs.map(([id, label, ic]) => `
          <button class="tab" role="tab" data-tab="${id}" aria-selected="${state.tab === id}">${icon(ic, { size: 16 })}<span>${label}</span></button>`).join('')}
      </div>
      <section id="tab-body"></section>
    </div>`;

  renderTab();
}

function renderTab() {
  const body = $('#tab-body');
  if (state.tab === 'overview') renderOverview(body);
  if (state.tab === 'snapshots') renderSnapshots(body);
  if (state.tab === 'console') renderConsole(body);
  if (state.tab === 'sharing') renderSharing(body);
  if (state.tab === 'settings') renderSettings(body);
  if (state.tab === 'remote') renderRemote(body);
  if (state.tab === 'updates') renderUpdates(body);
  if (state.tab === 'backups') { state.browse = null; renderBackups(body); }
}

function renderOverview(body) {
  const vm = state.detail;
  const none = vm.type === 'qemu' && !vm.ips?.length ? 'Install the QEMU guest agent to show addresses' : 'None';
  const addresses = (family) => vm.ips?.filter((ip) => ip.includes(':') === (family === 6))
    .map((ip) => `<div><span class="mono">${esc(ip)}</span>${/^10\./.test(ip) ? ' <span class="muted">private, not reachable from the Internet</span>' : ''}</div>`)
    .join('') || `<span class="muted">${none}</span>`;
  // TekitUp: a server has a private IPv4 address unless we gave it a public one by hand (the tag ip-…).
  const askIpv4 = vm.ips?.some((ip) => !ip.includes(':') && !/^10\./.test(ip)) ? ''
    : '<div class="muted">For a public IPv4 address, ask us on Discord or at <a href="mailto:support@tekitup.net">support@tekitup.net</a>.</div>';

  body.innerHTML = `
    <dl class="specs">
      <div><dt>${specIcon('hash')}Server ID</dt><dd class="mono">${vm.vmid}</dd></div>
      <div><dt>${specIcon(vm.os === 'windows' ? 'windows' : 'linux')}Operating system</dt><dd>${esc(OS_NAMES[vm.distro ?? vm.os] ?? vm.os ?? '–')}${vm.type === 'lxc' ? ' <span class="muted">(container)</span>' : ''}</dd></div>
      <div><dt>${specIcon('cpu')}CPU cores</dt><dd>${vm.cores ?? '–'}</dd></div>
      <div><dt>${specIcon('memory')}Memory</dt><dd>${vm.memoryMb ? bytes(vm.memoryMb * 1024 * 1024) : bytes(vm.maxmem)}</dd></div>
      <div><dt>${specIcon('disk')}Disk</dt><dd>${bytes(vm.maxdisk)}</dd></div>
    </dl>
    <dl class="specs cols-2">
      <div><dt>${specIcon('globe')}IPv4</dt><dd>${addresses(4)}${askIpv4}</dd></div>
      <div><dt>${specIcon('globe')}IPv6</dt><dd>${addresses(6)}</dd></div>
    </dl>
    ${vm.pendingSize ? `
      <div class="notice warn size-pending">
        <p><strong>Size change waiting for a restart:</strong> ${esc(vm.pendingSize.cores)} ${vm.pendingSize.cores === 1 ? 'core' : 'cores'},
          ${esc(bytes(vm.pendingSize.memoryMb * 1024 * 1024))} memory. It takes effect when the server is restarted from this
          panel; a restart inside the server isn't enough.</p>
        <button class="btn" data-power="reboot">${icon('restart')}<span>Restart now</span></button>
      </div>` : ''}
    ${vm.resizing ? `<p class="progress-step size-row"><span class="spinner" aria-hidden="true"></span>Changing the size…</p>` : ''}
    ${vm.sizeRefused ? '<div class="notice warn size-pending"><p>We have no room left for the size you asked for. Try a smaller one, or contact us.</p></div>' : ''}

    <div class="section-head">
      <h2>${icon('chart', { size: 18, cls: 'head-icon' })}Usage</h2>
      <div class="segmented" role="group" aria-label="Time range">
        ${[['hour', '1 hour'], ['day', '1 day'], ['week', '1 week'], ['month', '1 month']].map(([tf, label]) =>
          `<button data-tf="${tf}" aria-pressed="${state.timeframe === tf}">${label}</button>`).join('')}
      </div>
    </div>
    <div class="charts" id="charts"><p class="muted">Loading graphs…</p></div>`;

  loadCharts();
}

/** TekitUp: what changes the server itself, away from the graphs. Only for its owner. */
function renderSettings(body) {
  const vm = state.detail;
  const canResize = vm.resizable && !vm.resizing && (state.account.canCreate || vm.systems);
  body.innerHTML = `
    <div class="setting">
      <div>
        <h2>Name</h2>
        <p class="muted">${esc(vm.name)}</p>
      </div>
      <button class="btn" data-rename>Rename…</button>
    </div>
    ${vm.resizable ? `
      <div class="setting">
        <div>
          <h2>Size</h2>
          <p class="muted">${vm.resizing ? 'Changing the size…' : `${vm.cores} ${vm.cores === 1 ? 'core' : 'cores'}, ${gbOf(vm.memoryMb)} memory, ${vm.diskGb} GB disk. Nothing is erased when you change it.`}</p>
        </div>
        ${canResize ? '<button class="btn" data-resize>Change size…</button>' : ''}
      </div>` : ''}
    ${vm.reinstallable && state.account.canCreate ? `
      <div class="danger-zone">
        <div>
          <h2>Reinstall</h2>
          <p class="muted">Start fresh with a new copy of an image. Everything on the server is erased, snapshots too;
            name, size and network address stay.</p>
        </div>
        <button class="btn danger" data-reinstall>${icon('restart')}<span>Reinstall…</span></button>
      </div>` : ''}
    ${vm.systems ? `
      <form class="danger-zone" id="reinstall-system">
        <div>
          <h2>Reinstall</h2>
          <p class="muted">Start again with a new system. Everything on the server is erased, snapshots too.
            Its addresses and its size stay. It takes a few minutes.</p>
          <label>System <select name="system">${Object.entries(vm.systems).map(([id, name]) =>
            `<option value="${esc(id)}">${esc(name)}</option>`).join('')}</select></label>
          ${sshKeysField()}
        </div>
        <button class="btn danger">${icon('restart')}<span>Reinstall…</span></button>
      </form>` : ''}
    ${vm.deletable ? `
      <div class="danger-zone">
        <div>
          <h2>Delete server</h2>
          <p class="muted">Permanently deletes the server, its disks and snapshots. ${vm.status === 'running'
            ? 'Shut it down first.' : 'This cannot be undone.'}</p>
        </div>
        <button class="btn danger" data-delete-server ${vm.status === 'running' ? 'disabled' : ''}>${icon('trash')}<span>Delete server</span></button>
      </div>` : ''}`;
}

async function loadCharts() {
  const vmid = state.selected;
  try {
    const points = await api(`/api/vms/${vmid}/rrd?timeframe=${state.timeframe}`);
    if (vmid !== state.selected || state.tab !== 'overview') return;
    const el = $('#charts');
    if (!el) return;

    const maxmem = state.detail.maxmem || points.findLast((p) => p.maxmem)?.maxmem || 1;
    const rate = (n) => (n == null ? '–' : `${bytes(n)}/s`);
    const cpu = (x) => (x == null ? '–' : `${(x * 100).toFixed(x < 0.1 ? 1 : 0)}%`);
    drawCharts(el, points, [
      { title: 'CPU', unit: cpu, series: [['Used', 'cpu']], max: [0.1, 0.25, 0.5].find((m) => points.every((p) => (p.cpu ?? 0) <= m)) ?? 1 },
      { title: 'Memory', unit: bytes, series: [['Used', 'mem']], max: maxmem },
      { title: 'Network', unit: rate, series: [['Incoming', 'netin'], ['Outgoing', 'netout']] },
      { title: 'Disk', unit: rate, series: [['Read', 'diskread'], ['Written', 'diskwrite']] },
    ]);
  } catch (err) { fail(err); }
}

/** OS tile for an image choice: Windows, Linux, or a container. */
const imageIcon = (t) => {
  const os = t.setup === 'windows' ? 'windows' : 'linux';
  return `<span class="os-tile choice-ico os-${os}">${t.kind === 'container' ? icon('layers', { size: 18 }) : osIcon(os, 18)}</span>`;
};

/** A small tinted icon tile in front of a fact (server page). */
const specIcon = (name) => `<span class="spec-ico">${icon(name, { size: 18 })}</span>`;

/** The round value just above the highest one: 1, 2, 5, 10… of B, KB, MB or GB. */
function roundMax(highest) {
  const unit = 1024 ** Math.max(1, Math.floor(Math.log(Math.max(1, highest)) / Math.log(1024)));
  return unit * ([1, 2, 5, 10, 20, 50, 100, 200, 500].find((n) => n * unit >= highest) ?? 1024);
}

/** Minimal dependency-free SVG charts. The pointer, or the arrow keys, read the values of one moment. */
function drawCharts(el, points, charts) {
  const W = 300, H = 100, end = points.length - 1;
  if (end < 1) { el.innerHTML = '<p class="muted">No data yet.</p>'; return; }
  const longRange = ['week', 'month'].includes(state.timeframe);
  const at = (i, full) => new Date(points[i].time * 1000).toLocaleString('en-GB', full || longRange
    ? { day: 'numeric', month: 'short', ...(full && { hour: '2-digit', minute: '2-digit' }) } : { hour: '2-digit', minute: '2-digit' });
  const latest = (key) => points.findLast((p) => p[key] != null)?.[key];
  const color = (i) => `var(--chart-${'ab'[i]})`;

  el.innerHTML = charts.map(({ title, unit, series, max }) => {
    max ??= roundMax(Math.max(0, ...series.flatMap(([, key]) => points.map((p) => p[key] ?? 0))));
    const lines = series.map(([, key], i) => {
      // A gap in the data (the server was off) is a gap in the line.
      const parts = [];
      points.forEach((p, j) => {
        if (p[key] == null) return;
        if (!j || points[j - 1][key] == null) parts.push([]);
        parts.at(-1).push([(j / end) * W, H - Math.min(1, p[key] / max) * H]);
      });
      return parts.map((part) => {
        const line = part.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join('L');
        const area = series.length === 1 ? `<path d="M${part[0][0]},${H}L${line}L${part.at(-1)[0]},${H}Z" fill="${color(i)}" opacity="0.14"/>` : '';
        return `${area}<path d="M${line}" fill="none" stroke="${color(i)}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`;
      }).join('');
    }).join('');
    const now = series.map(([name, key]) => `${name} ${unit(latest(key))}`).join(', ');
    return `
      <figure class="chart">
        <h3>${title} ${series.length === 1 ? `<span>${unit(latest(series[0][1]))}${title === 'Memory' ? ` of ${bytes(max)}` : ''}</span>` : `<span class="legend">${
          series.map(([name, key], i) => `<span><i style="background:${color(i)}"></i>${name} <b>${unit(latest(key))}</b></span>`).join('')}</span>`}</h3>
        <div class="plot">
          <div class="plot-y" aria-hidden="true"><span>${unit(max)}</span><span>${unit(max / 2)}</span><span>0</span></div>
          <div class="plot-area" tabindex="0" role="img" aria-label="${title}. Now: ${now}">
            <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${lines}</svg>
            <div class="plot-cursor" hidden></div>
            <div class="plot-tip" role="status" hidden></div>
          </div>
          <div class="plot-x" aria-hidden="true">${[0, end >> 1, end].map((i) => `<span>${at(i)}</span>`).join('')}</div>
        </div>
      </figure>`;
  }).join('');

  const areas = [...el.querySelectorAll('.plot-area')];
  let shown = end;
  const show = (area, i) => {
    shown = Math.min(end, Math.max(0, i));
    for (const a of areas) {
      const [cursor, tip] = [a.querySelector('.plot-cursor'), a.querySelector('.plot-tip')];
      cursor.hidden = !area;
      tip.hidden = a !== area;
      cursor.style.left = `${(shown / end) * 100}%`;
    }
    if (!area) return;
    const { unit, series } = charts[areas.indexOf(area)];
    const tip = area.querySelector('.plot-tip');
    tip.innerHTML = `<div class="muted">${at(shown, true)}</div>${series.map(([name, key], n) =>
      `<div><i style="background:${color(n)}"></i><b>${unit(points[shown][key])}</b> ${name}</div>`).join('')}`;
    tip.style[shown > end / 2 ? 'right' : 'left'] = `calc(${(shown > end / 2 ? 1 - shown / end : shown / end) * 100}% + 10px)`;
    tip.style[shown > end / 2 ? 'left' : 'right'] = 'auto';
  };
  for (const area of areas) {
    const follow = (e) => {
      const box = area.getBoundingClientRect();
      show(area, Math.round(((e.clientX - box.left) / box.width) * end));
    };
    area.addEventListener('pointermove', follow);
    area.addEventListener('pointerdown', follow);
    area.addEventListener('pointerleave', () => show());
    area.addEventListener('focus', () => area.matches(':focus-visible') && show(area, end));
    area.addEventListener('blur', () => show());
    area.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (step) { e.preventDefault(); show(area, shown + step); }
    });
  }
}

async function renderSnapshots(body) {
  body.innerHTML = '<p class="muted">Loading snapshots…</p>';
  const vmid = state.selected;
  let snaps;
  try { snaps = await api(`/api/vms/${vmid}/snapshots`); } catch (err) { return fail(err); }
  if (vmid !== state.selected || state.tab !== 'snapshots') return;

  const busy = state.busy.has(vmid);
  const canRam = state.detail.type === 'qemu';
  const running = state.detail.status === 'running';
  body.innerHTML = `
    <div class="section-head"><h2>Snapshots</h2></div>
    ${snaps.length ? `
      <ul class="snap-list">
        ${snaps.map((s) => `
          <li>
            <div class="grow">
              <div class="mono">${esc(s.name)}</div>
              <div class="muted">${s.time ? new Date(s.time * 1000).toLocaleString() : ''}${s.includesRam ? ' – includes RAM' : ''}${s.description ? ` – ${esc(s.description)}` : ''}</div>
            </div>
            <button class="btn" data-rollback="${esc(s.name)}" ${busy ? 'disabled' : ''}>Roll back</button>
            <button class="btn danger" data-delsnap="${esc(s.name)}" ${busy ? 'disabled' : ''}>Delete</button>
          </li>`).join('')}
      </ul>` : '<p class="muted">No snapshots yet.</p>'}

    <form id="snap-form" class="snap-form">
      <label>Name <input name="name" required pattern="[A-Za-z][A-Za-z0-9_\\-]{1,39}" placeholder="before-upgrade"></label>
      <label>Note <input name="description" maxlength="200" placeholder="Optional"></label>
      <button class="btn primary" ${busy ? 'disabled' : ''}>Take snapshot</button>
      ${canRam ? `
        <label class="check">
          <input type="checkbox" name="includeRam" ${running ? 'checked' : ''} ${running ? '' : 'disabled'}>
          <span>Include RAM
            <span class="muted">${running
              ? 'Keeps what is running.'
              : 'Only while the server is running.'}</span>
          </span>
        </label>` : ''}
    </form>`;
}

function renderSharing(body) {
  const { members, sharedBy } = state.detail;
  body.innerHTML = sharedBy ? `
    <h2>Sharing</h2>
    <p>${esc(sharedBy)} shares this server with you. You can start it, stop it and use its console.</p>
    <button class="btn danger" data-unshare="${esc(state.me.email)}">Leave this server</button>` : `
    <h2>Sharing</h2>
    <p>They sign in to the panel and can start, stop and use this server. Only you can reinstall or share it.</p>
    <form class="with-button share-form" id="share-form">
      <input type="email" name="email" required maxlength="254" placeholder="first.last@epitech.eu" aria-label="Email address">
      <button class="btn primary">Share</button>
    </form>
    ${members.length ? `<ul class="members">${members.map((email) => `
      <li><span>${esc(email)}</span><button class="btn" data-unshare="${esc(email)}">Remove</button></li>`).join('')}</ul>`
      : '<p class="muted">Not shared with anybody.</p>'}
    <section class="links">
      <h2>Connected servers</h2>
      <p>Type the number of another server to connect the two over IPv6. Its owner must accept, and sees your email. This server is number <strong>${state.selected}</strong>.</p>
      <form class="with-button share-form" id="link-form">
        <input type="number" name="vmid" required min="100" placeholder="1042" aria-label="Number of the other server">
        <button class="btn primary">Connect</button>
      </form>
      <div id="link-list"></div>
    </section>`;
  if (!sharedBy) renderLinks();
}

function renderLinks() {
  const text = {
    asked: 'waiting for its owner to accept',
    received: 'wants to connect',
    opening: 'opening, this takes about a minute',
    open: 'connected',
  };
  $('#link-list').innerHTML = state.detail.links.length ? `<ul class="members">${state.detail.links.map((l) => `
    <li>
      <span><strong>Server ${l.vmid}</strong>${l.owner ? ` (${l.owner === state.me.email ? 'yours' : esc(l.owner)})` : ''}: ${text[l.state]}</span>
      <span class="row">
        ${l.state === 'received' ? `<button class="btn primary" data-link="${l.vmid}">Accept</button>` : ''}
        <button class="btn" data-unlink="${l.vmid}">${{ asked: 'Cancel', received: 'Refuse' }[l.state] ?? 'Disconnect'}</button>
      </span>
    </li>`).join('')}</ul>` : '<p class="muted">Not connected to any server.</p>';
}

/** Ask, accept or end a connection of the server on screen, and show what is left. */
async function setLink(method, path, body) {
  const vmid = state.selected;
  try {
    const { links } = await api(`/api/vms/${vmid}/links${path}`, { method, body });
    await loadList();
    if (vmid !== state.selected || state.tab !== 'sharing') return true;
    state.detail.links = links;
    state.detail.linkRequests = links.filter((l) => l.state === 'received').length;
    $('[data-tab="sharing"] span').textContent = state.detail.linkRequests ? `Sharing (${state.detail.linkRequests})` : 'Sharing';
    renderLinks();
    return true;
  } catch (ex) {
    fail(ex);
    return false;
  }
}

function renderConsole(body) {
  const running = state.detail.status === 'running';
  body.innerHTML = `
    <div class="section-head">
      <h2>Console</h2>
      ${running ? `<button class="btn" id="open-console">${icon('terminal')}<span>Open in a new window</span></button>` : ''}
    </div>
    ${running ? `<iframe class="console-frame" title="Console" src="/console.html?vmid=${state.selected}"></iframe>`
      : '<p class="muted">Start the server to open its console.</p>'}`;
}

// ---------- remote access (Tailscale) ---------------------------------------
async function renderRemote(body) {
  const vmid = state.selected;
  if (!body.querySelector('.ts')) body.innerHTML = '<p class="muted">Checking Tailscale…</p>';
  let ts;
  try { ts = await api(`/api/vms/${vmid}/tailscale`); } catch (err) { body.innerHTML = ''; return fail(err); }
  if (vmid !== state.selected || state.tab !== 'remote' || state.view !== 'server') return;
  const vm = state.detail;

  if (ts.state === 'installing' || ts.state === 'disconnecting') {
    body.innerHTML = `
      <div class="ts">
        <p class="progress-step"><span class="spinner" aria-hidden="true"></span>${esc(ts.progress ?? 'Working')}…</p>
        <p class="muted">${ts.state === 'installing'
          ? 'Tailscale is being installed and connected inside the server. This usually takes one to five minutes.'
          : 'The server is leaving your tailnet.'}</p>
      </div>`;
    clearTimeout(state.tsTimer);
    state.tsTimer = setTimeout(() => { if (state.tab === 'remote') renderRemote($('#tab-body')); }, 4000);
    return;
  }

  if (ts.state === 'connected') {
    const live = ts.live;
    const online = live?.online && live?.backend === 'Running';
    body.innerHTML = `
      <div class="ts">
        <dl class="specs cols-3">
          <div><dt>${specIcon('link')}Tailscale</dt><dd><span class="pill ${online ? 'pill-running' : ''}">${live
            ? (online ? 'Connected' : esc(live.backend === 'NeedsLogin' ? 'Signed out' : 'Offline'))
            : (vm.status === 'running' ? 'Status unknown' : 'Server stopped')}</span></dd></div>
          <div><dt>${specIcon('globe')}Tailscale address</dt><dd class="mono">${esc(live?.ip ?? ts.ip ?? '–')}</dd></div>
          <div><dt>${specIcon('server')}Name in your tailnet</dt><dd class="mono">${esc(live?.name ?? ts.hostname ?? '–')}</dd></div>
          <div class="wide"><dt>${specIcon('network')}Mode</dt><dd>${ts.mode === 'gateway'
            ? `Gateway to your private network <span class="mono">${esc(ts.subnet ?? '')}</span>`
            : 'Just this server'}</dd></div>
        </dl>
        ${ts.mode === 'gateway' && ts.routeApproved === false ? `
          <div class="notice warn">
            <p><strong>One step left:</strong> approve the route <span class="mono">${esc(ts.subnet)}</span> in your
              Tailscale admin console. Open <em>Machines</em>, choose <span class="mono">${esc(ts.hostname)}</span>,
              then <em>Edit route settings</em> and turn the route on.</p>
          </div>` : ''}
        <p class="muted ts-howto">${ts.mode === 'gateway'
          ? 'With Tailscale running on your device, all your servers in the private network are reachable at their private addresses.'
          : 'With Tailscale running on your device, reach this server by its Tailscale address or name, for example with Remote Desktop or SSH.'}</p>
        <div class="row">
          <button class="btn danger" data-ts-disconnect ${vm.status === 'running' ? '' : 'disabled'}>${icon('logout')}<span>Disconnect from Tailscale</span></button>
        </div>
      </div>`;
    return;
  }

  // none or failed: the connect form
  const blocked = !ts.running ? 'Start the server to connect it to Tailscale.'
    : !ts.agentConfigured ? 'The QEMU guest agent must be installed in the server and enabled in its options. Ask your provider if you are unsure.'
    : '';
  const defaultName = (vm.name || `server-${vm.vmid}`).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63);
  body.innerHTML = `
    <div class="ts">
      <h2 class="h2">Connect with Tailscale</h2>
      <p class="muted ts-lede">Use your own Tailscale account to reach ${esc(vm.name)} from your laptop or phone.
        This works in addition to the VPN of your provider.</p>
      ${ts.state === 'failed' && ts.error ? `<p class="error-box">${esc(ts.error)}</p>` : ''}
      ${blocked ? `<div class="notice warn"><p>${esc(blocked)}</p></div>` : ''}
      <form id="ts-form" class="ts-form" novalidate>
        <div class="choices" role="radiogroup" aria-label="What to connect">
          <label class="choice">
            <input type="radio" name="mode" value="server" checked>
            <span><strong>Just this server</strong>
            <span class="muted">Reach this server by its Tailscale name or address.</span></span>
          </label>
          <label class="choice">
            <input type="radio" name="mode" value="gateway" ${ts.gatewayPossible ? '' : 'disabled'}>
            <span><strong>Gateway to my private network</strong>
            <span class="muted">${ts.gatewayPossible
              ? `Reach all your servers in ${esc(ts.subnet)} through this server.`
              : 'Needs a Linux server in your private network.'}</span></span>
          </label>
        </div>
        <label>Auth key
          <input name="authKey" type="password" required autocomplete="off" spellcheck="false" placeholder="tskey-auth-…">
          <span class="hint">Create one in your Tailscale admin console under Settings, Keys. Don't use an
            ephemeral key: the server would disappear from your tailnet whenever it's offline.</span>
        </label>
        <label>Name in your tailnet
          <input name="hostname" required maxlength="63" pattern="[a-z0-9]([a-z0-9\\-]*[a-z0-9])?" value="${esc(defaultName)}">
        </label>
        <p id="ts-error" class="form-error" role="alert"></p>
        <div class="row">
          <button class="btn primary" ${blocked ? 'disabled' : ''}>${icon('link')}<span>Connect to Tailscale</span></button>
        </div>
      </form>
    </div>`;
}

$('#detail').addEventListener('submit', async (e) => {
  if (e.target.id !== 'ts-form') return;
  e.preventDefault();
  const form = e.target;
  const err = $('#ts-error');
  err.textContent = '';
  if (!form.reportValidity()) return;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    await api(`/api/vms/${state.selected}/tailscale`, {
      method: 'POST',
      body: {
        authKey: form.authKey.value.trim(),
        mode: form.querySelector('[name=mode]:checked').value,
        hostname: form.hostname.value.trim(),
      },
    });
    form.authKey.value = '';
    toast('Connecting to Tailscale');
    renderRemote($('#tab-body'));
  } catch (ex) {
    err.textContent = ex.message;
    button.disabled = false;
  }
});

$('#detail').addEventListener('click', async (e) => {
  const t = e.target.closest('[data-ts-disconnect]');
  if (!t) return;
  if (!(await confirmAction('Disconnect this server from your tailnet? Devices can then no longer reach it through Tailscale.', 'Disconnect'))) return;
  try {
    const r = await api(`/api/vms/${state.selected}/tailscale`, { method: 'DELETE' });
    if (r.removedFromTailnet) {
      toast('Disconnected from Tailscale');
    } else if (r.removedFromTailnet === null) {
      toast(`Disconnected. If “${r.hostname}” still appears under Machines in your Tailscale admin console, remove it there.`, 'warn');
    } else {
      // Only the server side could be reset; the device is still listed in the tailnet.
      toast(`Disconnected. Also remove “${r.hostname}” under Machines in your Tailscale admin console; it stays listed there as offline.`, 'warn');
    }
    renderRemote($('#tab-body'));
  } catch (err) { fail(err); }
});

// ---------- actions --------------------------------------------------------
const POWER_CONFIRM = {
  reboot: ['Restart this server? Running programs will be closed.', 'Restart'],
  shutdown: ['Shut down this server?', 'Shut down'],
  stop: ['Force stop cuts power immediately, like pulling the plug. Unsaved data may be lost.', 'Force stop'],
};
const DONE_TEXT = {
  power_start: 'Server started', power_shutdown: 'Server shut down', power_reboot: 'Server restarted',
  power_stop: 'Server stopped', snapshot_create: 'Snapshot taken', snapshot_rollback: 'Rolled back to snapshot',
  snapshot_delete: 'Snapshot deleted',
};

async function runTask(vmid, request) {
  state.busy.add(vmid);
  renderList();
  if (vmid === state.selected) renderDetail();
  try {
    const { task } = await request();
    while (task) {
      await new Promise((r) => setTimeout(r, 1500));
      const s = await api(`/api/tasks/${encodeURIComponent(task)}`);
      if (s.done) {
        if (s.ok) toast(DONE_TEXT[s.action] ?? 'Done');
        else toast(`Task failed: ${s.message}`, 'error');
        break;
      }
    }
  } catch (err) {
    fail(err);
  } finally {
    state.busy.delete(vmid);
    await loadList().catch(() => {});
    if (vmid === state.selected) await loadDetail();
  }
}

$('#detail').addEventListener('click', async (e) => {
  const vmid = state.selected;
  const t = e.target.closest('button');
  if (!t) return;

  if (t.dataset.power) {
    const action = t.dataset.power;
    if (POWER_CONFIRM[action] && !(await confirmAction(...POWER_CONFIRM[action]))) return;
    runTask(vmid, () => api(`/api/vms/${vmid}/power/${action}`, { method: 'POST' }));
  }

  if (t.dataset.tab) {
    state.tab = t.dataset.tab;
    renderDetail();
  }

  if (t.dataset.tf) {
    state.timeframe = t.dataset.tf;
    renderTab();
  }

  if (t.dataset.rollback) {
    const name = t.dataset.rollback;
    if (!(await confirmAction(`Roll back to "${name}"? Everything changed since that snapshot will be lost.`, 'Roll back'))) return;
    runTask(vmid, () => api(`/api/vms/${vmid}/snapshots/${encodeURIComponent(name)}/rollback`, { method: 'POST' }))
      .then(() => { if (state.tab === 'snapshots') renderTab(); });
  }

  if (t.dataset.delsnap) {
    const name = t.dataset.delsnap;
    if (!(await confirmAction(`Delete snapshot "${name}"? This can't be undone.`, 'Delete'))) return;
    runTask(vmid, () => api(`/api/vms/${vmid}/snapshots/${encodeURIComponent(name)}`, { method: 'DELETE' }))
      .then(() => { if (state.tab === 'snapshots') renderTab(); });
  }

  if (t.dataset.unshare) {
    const email = t.dataset.unshare;
    const leaving = !!state.detail.sharedBy;
    if (!(await confirmAction(leaving ? 'Leave this server? Only its owner can share it with you again.' : `Stop sharing with ${email}? The SSH keys they added stay on the server.`, leaving ? 'Leave' : 'Remove'))) return;
    try {
      const { members } = await api(`/api/vms/${vmid}/members/${encodeURIComponent(email)}`, { method: 'DELETE' });
      if (leaving) { await loadList(); await openHome(); return; }
      state.detail.members = members;
      renderTab();
    } catch (ex) { fail(ex); }
  }

  if (t.dataset.link) {
    const other = Number(t.dataset.link);
    if (await confirmAction(`Connect to server ${other}? It will reach every port of this server.`, 'Accept')) setLink('POST', '', { vmid: other });
  }
  if (t.dataset.unlink) {
    const asked = ['asked', 'received'].includes(state.detail.links.find((l) => l.vmid === Number(t.dataset.unlink))?.state);
    if (asked || await confirmAction(`Disconnect from server ${t.dataset.unlink}? Its owner would have to accept again.`, 'Disconnect')) setLink('DELETE', `/${t.dataset.unlink}`);
  }

  if (t.id === 'open-console') {
    window.open(`/console.html?vmid=${vmid}`, `console-${vmid}`, 'width=1100,height=760');
  }
});

$('#detail').addEventListener('submit', (e) => {
  if (e.target.id !== 'snap-form') return;
  e.preventDefault();
  const vmid = state.selected;
  const f = e.target;
  const body = {
    name: f.querySelector('[name=name]').value.trim(),
    description: f.querySelector('[name=description]').value.trim(),
    includeRam: !!f.querySelector('[name=includeRam]:checked'),
  };
  runTask(vmid, () => api(`/api/vms/${vmid}/snapshots`, { method: 'POST', body }))
    .then(() => { if (state.tab === 'snapshots') renderTab(); });
});

// ---------- create a server --------------------------------------------------
const MEMORY_STEPS_MB = [512, 1024, 2048, 3072, 4096, 6144, 8192, 12288, 16384, 24576, 32768, 49152, 65536, 98304, 131072];

const gbOf = (mb) => `${+(mb / 1024).toFixed(1)} GB`;

/** TekitUp: how much of the quota is used. The page does not ask for it all the time, see /api/quota. */
async function loadUsage() {
  const quota = await api('/api/quota');
  state.usage = quota.usage;
  Object.assign(state.account, quota);
}

function remaining() {
  const limits = state.account.limits ?? { servers: 0, cores: 0, memoryMb: 0, diskGb: 0 };
  const usage = state.account.usage ?? state.usage ?? { servers: 0, cores: 0, memoryMb: 0, diskGb: 0 };
  return {
    servers: limits.servers - usage.servers,
    cores: limits.cores - usage.cores,
    memoryMb: limits.memoryMb - usage.memoryMb,
    diskGb: limits.diskGb - usage.diskGb,
  };
}

async function newServer() {
  try {
    await loadUsage();
    state.choosing = true;
    renderHome();
    $('#choose-system')?.querySelector('input')?.focus();
  } catch (err) { fail(err); }
}

async function renameServer(vm) {
  const name = await promptText('Name of this server', { value: vm.name, hint: 'Only in this panel. Empty: its usual name.' });
  if (name === null) return;
  try {
    await api(`/api/vms/${vm.vmid}`, { method: 'PATCH', body: { name } });
    await loadList();
    await loadDetail();
  } catch (err) { fail(err); }
}

async function openCreate() {
  state.view = 'create';
  history.replaceState(null, '', '#new');
  renderList();
  $('#detail').innerHTML = '<div class="detail-inner"><p class="muted">Loading…</p></div>';
  try {
    const [account, templates] = await Promise.all([api('/api/account'), api('/api/templates')]);
    state.account = account;
    state.templates = templates;
    if (state.view === 'create') renderCreate();
  } catch (err) { fail(err); }
}

function renderCreate() {
  const left = remaining();
  const { limits } = state.account;
  const gb = (mb) => `${+(mb / 1024).toFixed(1)} GB`;
  const minDisk = Math.min(...state.templates.map((t) => t.minDiskGb));

  const blockers = [];
  if (left.servers < 1) blockers.push(`you already have ${limits.servers} of ${limits.servers} servers`);
  if (left.cores < 1) blockers.push('all CPU cores in your plan are in use');
  if (left.memoryMb < 512) blockers.push('less than 0.5 GB memory is left in your plan');
  if (state.templates.length && left.diskGb < minDisk) blockers.push(`less disk space is left (${left.diskGb} GB) than the smallest image needs`);

  const head = `
    <div class="detail-head"><div><h1>New server</h1>
      <p class="muted plan-line">Left in your plan: ${Math.max(0, left.servers)} of ${limits.servers} servers,
        ${Math.max(0, left.cores)} CPU cores, ${gb(Math.max(0, left.memoryMb))} memory, ${Math.max(0, left.diskGb)} GB disk.</p>
      ${state.account.networksEnabled ? `<p class="muted plan-line">${state.account.network
        ? `New servers join your private network <span class="mono">${esc(state.account.network.subnet)}</span> with internet access.`
        : 'Your servers get their own private network with internet access. It is set up with your first server.'}</p>` : ''}
    </div></div>`;

  if (!state.templates.length || blockers.length) {
    $('#detail').innerHTML = `
      <div class="detail-inner">${head}
        <div class="pending">
          <p>${state.templates.length
            ? `You can't create another server right now: ${esc(blockers.join('; '))}.`
            : 'No images are available to create servers from yet.'}</p>
          <p class="muted">${state.templates.length
            ? 'Delete a server you no longer need, or contact support to upgrade your plan.'
            : 'Contact support.'}</p>
        </div>
      </div>`;
    return;
  }

  const first = state.templates.find((t) => t.minDiskGb <= left.diskGb) ?? state.templates[0];
  const memOptions = MEMORY_STEPS_MB.filter((m) => m <= left.memoryMb);
  const defaultMem = memOptions.includes(2048) ? 2048 : memOptions[memOptions.length - 1];

  $('#detail').innerHTML = `
    <div class="detail-inner">${head}
      <form id="create-form" class="create-form" novalidate>
        <fieldset>
          <legend>Image</legend>
          <div class="choices">
            ${state.templates.map((t) => `
              <label class="choice">
                <input type="radio" name="templateId" value="${t.id}" ${t === first ? 'checked' : ''}
                       ${t.minDiskGb > left.diskGb ? 'disabled' : ''}>
                ${imageIcon(t)}
                <span><strong>${esc(t.name)}${t.kind === 'container' ? ' <span class="tag choice-tag">Container</span>' : ''}</strong>
                <span class="muted">Needs at least ${t.minDiskGb} GB disk</span></span>
              </label>`).join('')}
          </div>
        </fieldset>

        <fieldset>
          <legend>Size</legend>
          <div class="grid-3">
            <label>CPU cores
              <input name="cores" type="number" min="1" max="${left.cores}" value="${Math.min(2, left.cores)}" required>
            </label>
            <label>Memory
              <select name="memoryMb">
                ${memOptions.map((m) => `<option value="${m}" ${m === defaultMem ? 'selected' : ''}>${gb(m)}</option>`).join('')}
              </select>
            </label>
            <label>Disk (GB)
              <input name="diskGb" type="number" min="${first.minDiskGb}" max="${left.diskGb}"
                     value="${Math.min(Math.max(first.minDiskGb, 20), left.diskGb)}" required>
            </label>
          </div>
        </fieldset>

        <fieldset>
          <legend>Name and sign-in</legend>
          <div class="grid-2">
            <label>Hostname
              <input name="hostname" required maxlength="63" pattern="[a-z0-9]([a-z0-9\\-]*[a-z0-9])?"
                     placeholder="web01" autocomplete="off">
              <span class="hint" id="hostname-hint">Lowercase letters, numbers and hyphens.</span>
            </label>
            <label data-os="cloudinit">Username
              <input name="username" required maxlength="32" pattern="[a-z_][a-z0-9_\\-]*"
                     value="${esc(first.setup !== 'cloudinit' ? 'admin' : (first.defaultUser || 'admin'))}" autocomplete="off">
            </label>
            <div data-os="windows container" class="fixed-user">
              <span class="label">User</span>
              <span class="mono" id="windows-user"></span>
            </div>
          </div>
          <label>Password
            <span class="with-button">
              <input name="password" type="password" minlength="12" maxlength="200" autocomplete="new-password">
              <button type="button" class="btn" data-generate>Generate</button>
            </span>
            <span class="hint" data-os="cloudinit container">At least 12 characters. Leave empty if you only want to sign in with an SSH key.</span>
            <span class="hint" data-os="windows">At least 12 characters with three of: lowercase, uppercase, numbers, symbols.</span>
          </label>
          <label data-os="cloudinit container">SSH public keys
            <textarea name="sshKeys" rows="3" spellcheck="false" placeholder="ssh-ed25519 AAAA… you@laptop"></textarea>
            <span class="hint">Optional. One key per line.</span>
          </label>
        </fieldset>

        <p id="create-error" class="form-error" role="alert"></p>
        <div class="row">
          <button class="btn primary" id="create-submit">Create server</button>
          <button type="button" class="btn ghost" data-cancel-create>Cancel</button>
        </div>
      </form>
    </div>`;
  applyTemplateMode($('#create-form'), first);
}

const findTemplate = (value) => state.templates.find((t) => String(t.id) === String(value));

/** Shows the fields that apply to the chosen image: cloud-init, Windows or container. */
function applyTemplateMode(form, tpl) {
  const mode = tpl.setup;                 // cloudinit | windows | container
  const windows = mode === 'windows';
  form.querySelectorAll('[data-os]').forEach((el) => {
    const hide = !el.dataset.os.split(' ').includes(mode);
    el.hidden = hide;
    // Disabled fields are skipped by browser validation. Without this, a hidden
    // field with an invalid value blocks the form without any visible message.
    el.querySelectorAll('input, textarea, select').forEach((f) => { f.disabled = hide; });
  });
  form.username.required = mode === 'cloudinit';
  form.password.required = windows;
  if (form.hostname) {
    form.hostname.maxLength = windows ? 15 : 63;
    $('#hostname-hint').textContent = windows
      ? 'Lowercase letters, numbers and hyphens, at most 15 characters.'
      : 'Lowercase letters, numbers and hyphens.';
  }
  form.querySelector('#windows-user').textContent = mode === 'cloudinit' ? '' : tpl.defaultUser;
}

function onTemplateChange(form) {
  const tpl = findTemplate(form.templateId.value);
  if (!tpl) return;
  const disk = form.diskGb;
  disk.min = tpl.minDiskGb;
  if (Number(disk.value) < tpl.minDiskGb) disk.value = tpl.minDiskGb;
  if (!form.username.dataset.edited && tpl.setup === 'cloudinit') form.username.value = tpl.defaultUser || 'admin';
  applyTemplateMode(form, tpl);
}

// ---------- Windows updates --------------------------------------------------
const UPDATE_STEPS = {
  starting: 'Starting…', searching: 'Searching for updates…', downloading: 'Downloading updates…',
  installing: 'Installing updates…', restarting: 'Restarting to finish the updates…',
  'restart-required': 'Restart required', done: 'Finished', failed: 'Failed',
};
const ACTIVE_UPDATE = ['starting', 'searching', 'downloading', 'installing', 'restarting', 'restart-required'];

function updateList(items) {
  if (!items?.length) return '';
  return `<ul class="update-list">${items.map((u) => `<li><span class="mono">${esc(u.kb || '')}</span> ${esc(u.title)}</li>`).join('')}</ul>`;
}

async function renderUpdates(body) {
  const vmid = state.selected;
  if (!body.querySelector('.updates')) body.innerHTML = '<p class="muted">Checking…</p>';
  let info;
  try { info = await api(`/api/vms/${vmid}/updates`); } catch (err) { body.innerHTML = ''; return fail(err); }
  if (vmid !== state.selected || state.tab !== 'updates' || state.view !== 'server') return;
  const vm = state.detail;
  const r = info.run;
  clearTimeout(state.updTimer);

  if (!info.available) {
    body.innerHTML = `<div class="updates"><p class="muted">${info.enabled
      ? 'Updates through the panel are available for Windows servers.'
      : 'Installing Windows updates through the panel is switched off by your provider.'}</p></div>`;
    return;
  }

  if (r && ACTIVE_UPDATE.includes(r.state)) {
    const pct = r.total ? Math.round((r.current / r.total) * 100) : 0;
    const counting = ['downloading', 'installing'].includes(r.state) && r.total;
    body.innerHTML = `
      <div class="updates">
        <p class="progress-step">${r.state === 'restart-required' ? icon('restart') : '<span class="spinner" aria-hidden="true"></span>'}
          ${esc(UPDATE_STEPS[r.state])}${r.round > 1 && ['searching', 'downloading', 'installing'].includes(r.state) ? ` <span class="muted">(round ${esc(r.round)})</span>` : ''}</p>
        ${counting ? `<div class="bar update-bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
          <p class="muted small">${esc(r.message ?? '')}</p>` : r.message && r.state !== 'restart-required' ? `<p class="muted small">${esc(r.message)}</p>` : ''}
        ${r.state === 'restart-required' ? `
          <div class="notice warn update-restart">
            <p>Windows needs a restart to finish installing. The panel continues automatically after the restart.</p>
            <button class="btn" data-power="reboot">${icon('restart')}<span>Restart now</span></button>
          </div>` : `<p class="muted small">This can take 30 minutes or more. You can leave this page; the updates continue${r.autoRestart ? ', and the server restarts by itself when needed' : ''}.</p>`}
        ${r.installed?.length ? `<details class="update-details"><summary>Installed so far (${r.installed.length})</summary>${updateList(r.installed)}</details>` : ''}
      </div>`;
    state.updTimer = setTimeout(() => { if (state.tab === 'updates') renderUpdates($('#tab-body')); }, 4000);
    return;
  }

  const last = r ? `
    <div class="notice ${r.state === 'failed' ? 'warn' : ''} update-last">
      <p><strong>Last run ${esc(new Date(`${(r.finishedAt || r.startedAt).replace(' ', 'T')}Z`).toLocaleString())}:</strong>
        ${r.state === 'failed' ? esc(r.error || 'Windows Update failed.')
          : r.installed.length ? `${r.installed.length} update${r.installed.length === 1 ? '' : 's'} installed.` : 'Windows was already up to date.'}
        ${r.failed?.length ? ` ${r.failed.length} could not be installed.` : ''}
        ${r.snapshot ? ` Snapshot before updating: <span class="mono">${esc(r.snapshot)}</span>.` : ''}</p>
      ${r.installed.length || r.failed?.length ? `<details class="update-details"><summary>Details</summary>${updateList(r.installed)}${r.failed?.length ? `<p class="small warn-text">Not installed:</p>${updateList(r.failed)}` : ''}</details>` : ''}
    </div>` : '';
  const running = vm.status === 'running';
  body.innerHTML = `
    <div class="updates">
      <h2 class="h2">Windows updates</h2>
      <p class="muted updates-lede">Install the latest updates from Microsoft. Feature upgrades to a new Windows version and preview updates are never installed.</p>
      ${last}
      ${running ? '' : '<div class="notice warn"><p>Start the server to install updates.</p></div>'}
      <form id="update-form" class="update-form">
        <div class="choices" role="radiogroup" aria-label="Which updates">
          <label class="choice"><input type="radio" name="scope" value="security" checked>
            <span><strong>Security and critical updates</strong><span class="muted">Recommended. Includes the monthly cumulative update and Defender updates.</span></span></label>
          <label class="choice"><input type="radio" name="scope" value="all">
            <span><strong>All quality updates</strong><span class="muted">Also optional updates such as .NET improvements.</span></span></label>
        </div>
        <label class="check"><input type="checkbox" name="snapshot" checked>
          <span>Take a snapshot first <span class="muted">If an update causes problems, roll back to it under Snapshots.</span></span></label>
        <label class="check"><input type="checkbox" name="autoRestart" checked>
          <span>Restart automatically when needed <span class="muted">Otherwise the panel asks you to restart, and continues afterwards.</span></span></label>
        <div class="row">
          <button class="btn primary" ${running ? '' : 'disabled'}>${icon('download')}<span>Install updates</span></button>
        </div>
      </form>
    </div>`;
}

$('#detail').addEventListener('submit', async (e) => {
  if (e.target.id !== 'update-form') return;
  e.preventDefault();
  const f = e.target;
  const b = f.querySelector('.btn.primary');
  b.disabled = true;
  try {
    await api(`/api/vms/${state.selected}/updates`, {
      method: 'POST',
      body: { scope: f.scope.value, snapshot: f.snapshot.checked, autoRestart: f.autoRestart.checked },
    });
    toast('Installing Windows updates');
    renderUpdates($('#tab-body'));
  } catch (err) { fail(err); b.disabled = false; }
});

// ---------- backups ----------------------------------------------------------
const KIND_TEXT = { manual: 'Made by you', scheduled: 'Automatic', 'before-restore': 'Before a restore', provider: 'By your provider' };
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad2 = (n) => String(n).padStart(2, '0');
const enc = encodeURIComponent;

/** A schedule in the browser's time → UTC (what the panel stores). */
function scheduleToUtc(frequency, weekday, time) {
  const [h, m] = time.split(':').map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  if (frequency === 'weekly') d.setDate(d.getDate() + ((weekday - d.getDay() + 7) % 7));
  return { weekday: d.getUTCDay(), hour: d.getUTCHours(), minute: d.getUTCMinutes() };
}
function scheduleFromUtc(s) {
  const d = new Date();
  d.setUTCHours(s.hour, s.minute, 0, 0);
  if (s.frequency === 'weekly') d.setUTCDate(d.getUTCDate() + ((s.weekday - d.getUTCDay() + 7) % 7));
  return { weekday: d.getDay(), time: `${pad2(d.getHours())}:${pad2(d.getMinutes())}` };
}

async function renderBackups(body) {
  const vmid = state.selected;
  if (state.browse) return renderBrowse(body);
  if (!body.querySelector('.backups')) body.innerHTML = '<p class="muted">Loading backups…</p>';
  let b;
  try { b = await api(`/api/vms/${vmid}/backups`); } catch (err) { body.innerHTML = ''; return fail(err); }
  if (vmid !== state.selected || state.tab !== 'backups' || state.view !== 'server' || state.browse) return;
  clearTimeout(state.bkTimer);
  state.backups = b;
  if (!b.available) {
    body.innerHTML = '<div class="backups"><p class="muted">Backups are not available for your account. Ask your provider.</p></div>';
    return;
  }
  const j = b.job;
  const working = j && ['queued', 'running'].includes(j.state);
  const room = b.used < b.max;
  const sch = b.schedule ? { ...b.schedule, ...scheduleFromUtc(b.schedule) } : null;
  const freq = sch?.frequency ?? 'off';
  body.innerHTML = `
    <div class="backups">
      <div class="section-head backups-head">
        <div>
          <h2>Backups</h2>
          <p class="muted small">A backup is a full copy of the server, kept outside it. ${b.used} of ${b.max} backups made by you are in use.</p>
        </div>
        <button class="btn primary" data-backup-now ${working || !room ? 'disabled' : ''}>${icon('archive')}<span>Back up now</span></button>
      </div>
      ${b.error ? `<div class="notice warn"><p>${esc(b.error)}</p></div>` : ''}
      ${working ? `<div class="notice backup-progress"><p class="progress-step"><span class="spinner" aria-hidden="true"></span>
          ${esc(j.action === 'restore' ? `Restoring: ${j.step ?? 'starting'}` : (j.step ?? 'Backing up'))}…</p>
          <p class="muted small">${j.action === 'restore'
            ? 'The server is not usable until the restore has finished. You can leave this page.'
            : 'The server keeps running. You can leave this page; the backup continues.'}</p></div>` : ''}
      ${!working && j?.state === 'failed' ? `<div class="notice warn"><p><strong>The last ${j.action === 'restore' ? 'restore' : 'backup'} failed:</strong> ${esc(j.error ?? '')}</p></div>` : ''}
      ${!room && !working ? '<p class="muted small">All your backups for this server are in use. Delete one to make a new backup.</p>' : ''}
      ${b.backups.length ? `
        <ul class="snap-list backup-list">
          ${b.backups.map((x) => `
            <li data-backup="${esc(x.id)}">
              <div class="grow">
                <div><strong>${esc(new Date(x.time).toLocaleString())}</strong>
                  <span class="tag">${esc(KIND_TEXT[x.kind] ?? x.kind)}</span>
                  ${x.protected ? '<span class="tag">Protected</span>' : ''}
                  ${x.verified === 'failed' ? '<span class="tag warn">Verification failed</span>' : ''}</div>
                <div class="muted small">${x.size ? esc(bytes(x.size)) : ''}${x.verified === 'ok' ? ' · verified' : ''}</div>
              </div>
              ${b.fileRestore ? `<button class="btn" data-backup-browse ${working ? 'disabled' : ''}>${icon('folder', { size: 16 })}<span>Browse files</span></button>` : ''}
              ${b.restore ? `<button class="btn" data-backup-restore ${working ? 'disabled' : ''}>Restore</button>` : ''}
              ${x.deletable ? `<button class="btn danger" data-backup-delete ${working ? 'disabled' : ''}>Delete</button>` : ''}
            </li>`).join('')}
        </ul>` : '<p class="muted">No backups yet.</p>'}

      ${b.schedulesAllowed ? `
        <form id="backup-schedule" class="schedule-form">
          <h3 class="small-head">Automatic backups</h3>
          <div class="schedule-grid">
            <label>How often
              <select name="frequency">
                <option value="off" ${freq === 'off' ? 'selected' : ''}>Off</option>
                <option value="daily" ${freq === 'daily' ? 'selected' : ''}>Every day</option>
                <option value="weekly" ${freq === 'weekly' ? 'selected' : ''}>Every week</option>
              </select>
            </label>
            <label data-sched="weekly" ${freq === 'weekly' ? '' : 'hidden'}>Day
              <select name="weekday">${DAYS.map((d, i) => `<option value="${i}" ${(sch?.weekday ?? 0) === i ? 'selected' : ''}>${d}</option>`).join('')}</select>
            </label>
            <label data-sched="on" ${freq === 'off' ? 'hidden' : ''}>Time <input type="time" name="time" value="${esc(sch?.time ?? '03:00')}" required></label>
            <label data-sched="on" ${freq === 'off' ? 'hidden' : ''}>Keep the newest <input type="number" name="keep" min="1" max="${b.max}" value="${sch?.keep ?? Math.min(3, b.max)}" required></label>
            <button class="btn">Save</button>
          </div>
          <p class="muted small">${sch
            ? `Next automatic backup: <strong>${esc(new Date(sch.nextRunAt).toLocaleString())}</strong>. Older automatic backups are deleted; the ones you make yourself are kept.`
            : 'The newest automatic backups are kept; older ones are deleted. The ones you make yourself are never deleted automatically.'}
            Times are in your time zone.</p>
          ${sch?.lastError ? `<p class="small warn-text">Last automatic backup: ${esc(sch.lastError)}</p>` : ''}
        </form>` : ''}
    </div>`;
  if (working) state.bkTimer = setTimeout(() => { if (state.tab === 'backups') renderBackups($('#tab-body')); }, 3000);
}

async function renderBrowse(body) {
  const vmid = state.selected;
  const br = state.browse;
  const here = br.stack.at(-1);
  body.innerHTML = `
    <div class="backups">
      <div class="section-head">
        <div>
          <h2>Files in the backup of ${esc(new Date(br.time).toLocaleString())}</h2>
          <nav class="file-crumbs" aria-label="Folder">${br.stack.map((c, i) => (i === br.stack.length - 1
            ? `<span>${esc(c.name)}</span>` : `<button class="linklike" data-browse-up="${i}">${esc(c.name)}</button>`)).join('<span class="muted">/</span>')}</nav>
        </div>
        <button class="btn ghost" data-browse-close>${icon('back', { size: 16 })}<span>Back to backups</span></button>
      </div>
      <p class="muted"><span class="spinner" aria-hidden="true"></span> Opening the backup… The first time can take up to a minute.</p>
    </div>`;
  let entries;
  try {
    entries = await api(`/api/vms/${vmid}/backups/files?id=${enc(br.volid)}${here.path ? `&path=${enc(here.path)}` : ''}`);
  } catch (err) {
    if (state.browse !== br) return;
    body.querySelector('.backups > p').outerHTML = `<div class="notice warn"><p>${esc(err.message)}</p></div>`;
    return;
  }
  if (state.browse !== br || state.tab !== 'backups' || vmid !== state.selected) return;
  const link = (e, folder) => `/api/vms/${vmid}/backups/download?id=${enc(br.volid)}&path=${enc(e.path)}${folder ? '&folder=1' : ''}`;
  body.querySelector('.backups > p').outerHTML = entries.length ? `
    <ul class="snap-list file-list">
      ${entries.map((e, i) => `
        <li>
          <span class="file-icon">${icon(e.type === 'folder' ? 'folder' : 'file', { size: 18 })}</span>
          <div class="grow">
            ${e.type === 'folder' ? `<button class="linklike file-name" data-browse-into="${i}">${esc(e.name)}</button>` : `<span class="file-name">${esc(e.name)}</span>`}
            <div class="muted small">${e.type === 'file' && e.size !== null ? esc(bytes(e.size)) : ''}${e.mtime ? `${e.type === 'file' ? ' · ' : ''}${esc(new Date(e.mtime * 1000).toLocaleString())}` : ''}</div>
          </div>
          ${e.type === 'file' ? `<a class="btn" href="${link(e)}" download>${icon('download', { size: 16 })}<span>Download</span></a>` : ''}
          ${e.type === 'folder' && br.stack.length > 1 ? `<a class="btn" href="${link(e, true)}" download>${icon('download', { size: 16 })}<span>Download as .zip</span></a>` : ''}
        </li>`).join('')}
    </ul>` : '<p class="muted">This folder is empty.</p>';
  br.entries = entries;
}

function restoreDialog(backup) {
  const vm = state.detail;
  const b = state.backups;
  const dialog = $('#restore-dialog');
  const form = dialog.querySelector('form');
  $('#rs-text').innerHTML = `<strong>Everything on ${esc(vm.name)} is replaced</strong> by the backup of
    ${esc(new Date(backup.time).toLocaleString())}, including its snapshots. The server is stopped for the restore.`;
  const room = b.used < b.max;
  form.backupFirst.checked = room;
  form.backupFirst.disabled = !room;
  $('#rs-first-hint').textContent = room
    ? 'So you can go back if the restore isn\'t what you wanted. It uses one of your backups.'
    : 'Not possible: all your backups are in use. Delete one first if you want this.';
  form.start.checked = vm.status === 'running';
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'
      ? { backupFirst: form.backupFirst.checked, start: form.start.checked } : null), { once: true });
  });
}

$('#detail').addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t || state.tab !== 'backups') return;
  const vmid = state.selected;
  const body = $('#tab-body');
  const id = t.closest('[data-backup]')?.dataset.backup;
  const backup = state.backups?.backups.find((x) => x.id === id);

  if (t.hasAttribute('data-backup-now')) {
    t.disabled = true;
    try {
      await api(`/api/vms/${vmid}/backups`, { method: 'POST' });
      toast('Backup started');
    } catch (err) { fail(err); }
    renderBackups(body);
  }
  if (t.hasAttribute('data-backup-delete') && backup) {
    if (!(await confirmAction(`Delete the backup of ${new Date(backup.time).toLocaleString()}? This can't be undone.`, 'Delete'))) return;
    t.disabled = true;
    try {
      await api(`/api/vms/${vmid}/backups?id=${enc(id)}`, { method: 'DELETE' });
      toast('Backup deleted');
    } catch (err) { fail(err); }
    renderBackups(body);
  }
  if (t.hasAttribute('data-backup-restore') && backup) {
    const choice = await restoreDialog(backup);
    if (!choice) return;
    try {
      await api(`/api/vms/${vmid}/backups/restore`, { method: 'POST', body: { id, ...choice } });
      toast('Restore started');
      loadDetail();
    } catch (err) { fail(err); }
    renderBackups(body);
  }
  if (t.hasAttribute('data-backup-browse') && backup) {
    state.browse = { volid: id, time: backup.time, stack: [{ name: 'Backup', path: null }] };
    renderBrowse(body);
  }
  if (t.dataset.browseInto !== undefined && state.browse?.entries) {
    const entry = state.browse.entries[Number(t.dataset.browseInto)];
    state.browse.stack.push({ name: entry.name, path: entry.path });
    renderBrowse(body);
  }
  if (t.dataset.browseUp !== undefined && state.browse) {
    state.browse.stack = state.browse.stack.slice(0, Number(t.dataset.browseUp) + 1);
    renderBrowse(body);
  }
  if (t.hasAttribute('data-browse-close')) {
    state.browse = null;
    renderBackups(body);
  }
});

$('#detail').addEventListener('change', (e) => {
  if (e.target.name !== 'frequency' || !e.target.closest('#backup-schedule')) return;
  const f = e.target.closest('#backup-schedule');
  f.querySelectorAll('[data-sched="on"]').forEach((el) => { el.hidden = e.target.value === 'off'; });
  f.querySelector('[data-sched="weekly"]').hidden = e.target.value !== 'weekly';
});

$('#detail').addEventListener('submit', async (e) => {
  if (e.target.id !== 'backup-schedule') return;
  e.preventDefault();
  const f = e.target;
  const frequency = f.frequency.value;
  const body = frequency === 'off' ? { frequency }
    : { frequency, keep: Number(f.keep.value), ...scheduleToUtc(frequency, Number(f.weekday.value), f.time.value) };
  if (frequency === 'daily') delete body.weekday;
  try {
    await api(`/api/vms/${state.selected}/backups/schedule`, { method: 'PUT', body });
    toast(frequency === 'off' ? 'Automatic backups are off' : 'Automatic backups saved');
    renderBackups($('#tab-body'));
  } catch (err) { fail(err); }
});

// ---------- expiry -----------------------------------------------------------
const fmtDay = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
const daysLeft = (iso) => Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000));

/** Short badge for lists: "Expires in 5 days" / "Expired". */
function expiryBadge(e) {
  if (!e) return '';
  if (e.expired) return '<span class="tag warn">Expired</span>';
  const d = daysLeft(e.expiresAt);
  return d <= 14 ? `<span class="tag ${d <= 3 ? 'warn' : ''}">Expires in ${d} day${d === 1 ? '' : 's'}</span>` : '';
}

/** Banner on the server page. */
function expiryBanner(vm) {
  const e = vm.expiry;
  if (!e) return '';
  const extend = e.canExtend
    ? `<button class="btn" data-extend>${icon('clock')}<span>Extend by ${e.extendDays} days</span></button>` : '';
  if (e.expired) {
    return `
      <div class="notice warn expiry-banner">
        <p><strong>This server expired on ${esc(fmtDay(e.expiredAt))} and was stopped.</strong>
          ${e.deleteAt ? `It will be deleted with all its data on <strong>${esc(fmtDay(e.deleteAt))}</strong>.` : 'Its data is kept until your provider decides.'}
          ${e.canExtend ? '' : 'Contact your provider if you still need it.'}</p>
        ${extend}
      </div>`;
  }
  const d = daysLeft(e.expiresAt);
  return `
    <div class="notice ${d <= 7 ? 'warn' : ''} expiry-banner">
      <p>${icon('clock', { size: 16 })} This server expires on <strong>${esc(fmtDay(e.expiresAt))}</strong>
        (in ${d} day${d === 1 ? '' : 's'}). It is then stopped${e.canExtend ? '' : '; contact your provider to extend it'}.</p>
      ${extend}
    </div>`;
}

async function extendExpiry() {
  const vm = state.detail;
  if (!vm?.expiry) return;
  if (!(await confirmAction(`Extend ${vm.name} by ${vm.expiry.extendDays} days? You can do this once; after that, contact your provider.`, 'Extend'))) return;
  try {
    const r = await api(`/api/vms/${vm.vmid}/extend`, { method: 'POST' });
    toast(`${vm.name} now expires on ${fmtDay(r.expiresAt)}`);
    await loadList();
    select(vm.vmid);
  } catch (err) { fail(err); }
}

// ---------- resize -----------------------------------------------------------
async function openResize() {
  const vm = state.detail;
  if (!vm) return;
  state.view = 'resize';
  $('#detail').innerHTML = '<div class="detail-inner"><p class="muted">Loading…</p></div>';
  try {
    state.account = await api('/api/account'); // fresh plan usage
    await loadUsage();
    if (state.view === 'resize') renderResize(vm);
  } catch (err) { fail(err); }
}

function renderResize(vm) {
  const { limits, usage } = state.account;
  const gb = (mb) => `${+(mb / 1024).toFixed(1)} GB`;
  const windows = vm.osFamily === 'windows';
  // This server's configured size (a pending change counts; usage includes it)
  const cur = {
    cores: vm.pendingSize?.cores ?? vm.cores,
    memoryMb: vm.pendingSize?.memoryMb ?? vm.memoryMb,
    diskGb: vm.diskGb,
  };
  const max = {
    cores: limits.cores - usage.cores + cur.cores,
    memoryMb: limits.memoryMb - usage.memoryMb + cur.memoryMb,
    diskGb: limits.diskGb - usage.diskGb + cur.diskGb,
  };
  if (vm.systems) { // made by provision-fr-mlh1, with its maximum
    max.cores = Math.min(max.cores, 16);
    max.memoryMb = Math.min(max.memoryMb, 65536);
    max.diskGb = Math.min(max.diskGb, 500);
  }
  const minMem = windows || vm.systems ? 2048 : 512;
  const steps = [...new Set([...MEMORY_STEPS_MB, cur.memoryMb])].sort((a, b) => a - b)
    .filter((m) => m >= Math.min(minMem, cur.memoryMb) && m <= Math.max(max.memoryMb, cur.memoryMb));
  const running = vm.status === 'running';

  $('#detail').innerHTML = `
    <div class="detail-inner">
      <button class="link-btn" data-back-to-server>${icon('back', { size: 16 })}<span>${esc(vm.name)}</span></button>
      <div class="detail-head"><div><h1>Change size of ${esc(vm.name)}</h1>
        <p class="muted plan-line">Now: ${cur.cores} ${cur.cores === 1 ? 'core' : 'cores'}, ${gb(cur.memoryMb)} memory, ${cur.diskGb} GB disk.
          Your quota allows this server up to ${Math.max(max.cores, cur.cores)} cores, ${gb(Math.max(max.memoryMb, cur.memoryMb))} memory and ${Math.max(max.diskGb, cur.diskGb)} GB disk.</p>
      </div></div>
      <form id="resize-form" class="create-form" novalidate>
        <fieldset>
          <legend>New size</legend>
          <div class="grid-3">
            <label>CPU cores
              <input name="cores" type="number" min="1" max="${Math.max(max.cores, cur.cores)}" value="${cur.cores}" required>
            </label>
            <label>Memory
              <select name="memoryMb">
                ${steps.map((m) => `<option value="${m}" ${m === cur.memoryMb ? 'selected' : ''}>${gb(m)}${m === cur.memoryMb ? ' (now)' : ''}</option>`).join('')}
              </select>
              ${windows ? '<span class="hint">Windows needs at least 2 GB.</span>' : ''}
            </label>
            <label>Disk (GB)
              <input name="diskGb" type="number" min="${cur.diskGb}" max="${Math.max(max.diskGb, cur.diskGb)}" value="${cur.diskGb}" required>
              <span class="hint">Can only grow; this can't be undone.</span>
            </label>
          </div>
          ${running && vm.systems ? `<p class="muted small">Nothing is erased. The new CPU and memory wait until you restart the server
            in this panel, when you want.</p>` : running ? `
            <label class="check">
              <input type="checkbox" name="restart" checked>
              <span>Restart the server now
                <span class="muted">New CPU and memory settings take effect only when the panel restarts the server.
                  Without this, they wait for the next restart. A larger disk works right away.</span>
              </span>
            </label>` : '<p class="muted small">The server is stopped; the new size applies when you start it.</p>'}
          ${windows ? '<p class="muted small">For Windows, the panel also extends drive C: into the new disk space while the server is running.</p>'
            : '<p class="muted small">Linux cloud images use new disk space automatically after the next restart.</p>'}
        </fieldset>
        <p id="resize-error" class="form-error" role="alert"></p>
        <div class="row">
          <button class="btn primary" id="resize-submit">Apply</button>
          <button type="button" class="btn ghost" data-back-to-server>Cancel</button>
        </div>
      </form>
    </div>`;
  state.resizeFrom = cur;
}

async function submitResize(form) {
  const err = $('#resize-error');
  err.textContent = '';
  if (!form.reportValidity()) return;
  const cur = state.resizeFrom;
  const body = {};
  const cores = Number(form.cores.value);
  const memoryMb = Number(form.memoryMb.value);
  const diskGb = Number(form.diskGb.value);
  if (cores !== cur.cores) body.cores = cores;
  if (memoryMb !== cur.memoryMb) body.memoryMb = memoryMb;
  if (diskGb !== cur.diskGb) body.diskGb = diskGb;
  if (!Object.keys(body).length) { err.textContent = 'Nothing changed.'; return; }
  if (body.diskGb && !(await confirmAction(`Grow the disk to ${diskGb} GB? Disks can't be made smaller again.`, 'Grow disk'))) return;
  body.restart = !!form.restart?.checked;
  const button = $('#resize-submit');
  button.disabled = true;
  try {
    const vmid = state.detail.vmid;
    const r = await api(`/api/vms/${vmid}/resize`, { method: 'POST', body });
    const notes = [r.asked ? 'Changing the size. This takes about a minute.' : r.restartTask ? 'Restarting to apply the new size.' : r.pendingRestart ? 'CPU and memory take effect at the next restart from the panel.' : 'Size changed.'];
    let kind;
    if (r.windowsDisk === 'extended') notes.push('Drive C: was extended.');
    if (r.windowsDisk === 'blocked') { notes.push("Windows can't extend drive C: because another partition (usually Recovery) sits behind it. Extend it in Disk Management after moving that partition."); kind = 'warn'; }
    if (r.windowsDisk === 'not-running' || r.windowsDisk === 'failed') { notes.push('Extend drive C: in Windows Disk Management to use the new space.'); kind = 'warn'; }
    toast(notes.join(' '), kind);
    await loadList();
    select(vmid);
  } catch (ex) {
    err.textContent = ex.message;
    button.disabled = false;
  }
}

// ---------- reinstall --------------------------------------------------------
async function openReinstall() {
  const listed = state.vms.find((v) => v.vmid === state.selected);
  const vm = state.detail?.vmid === state.selected ? { ...listed, ...state.detail } : listed;
  if (!vm) return;
  state.detail = vm;
  state.view = 'reinstall';
  $('#detail').innerHTML = '<div class="detail-inner"><p class="muted">Loading…</p></div>';
  try {
    state.templates = await api('/api/templates');
    if (state.view === 'reinstall') renderReinstall(vm);
  } catch (err) { fail(err); }
}

function renderReinstall(vm) {
  const name = vm.name;
  // a container is reinstalled from a container image, a VM from a VM template
  state.templates = state.templates.filter((t) => (t.kind === 'container') === (vm.type === 'lxc'));
  const fits = (t) => !vm.diskGb || t.minDiskGb <= vm.diskGb;
  const current = state.templates.find((t) => t.id === vm.templateId && fits(t));
  const first = current ?? state.templates.find(fits);
  const head = `
    <button class="link-btn" data-back-to-server>${icon('back', { size: 16 })}<span>${esc(name)}</span></button>
    <div class="detail-head"><div><h1>Reinstall ${esc(name)}</h1></div></div>`;

  if (!first) {
    $('#detail').innerHTML = `<div class="detail-inner">${head}
      <div class="pending"><p>No image fits this server's disk (${esc(vm.diskGb)} GB).</p>
      <p class="muted">Contact support.</p></div></div>`;
    return;
  }

  $('#detail').innerHTML = `
    <div class="detail-inner">${head}
      <div class="notice warn reinstall-notice">
        <p><strong>Everything on ${esc(name)} will be erased</strong>, including all snapshots${state.account.tailscale ? ' and any Tailscale connection' : ''}.
          The server keeps its name, ID${vm.cores ? `, size (${esc(vm.cores)} ${vm.cores === 1 ? 'core' : 'cores'}, ${esc(bytes(vm.maxmem))} memory,
          ${esc(vm.diskGb)} GB disk)` : ', size'} and usually its network address. It is stopped for the reinstall.</p>
      </div>
      <form id="reinstall-form" class="create-form" novalidate>
        <fieldset>
          <legend>Image</legend>
          <div class="choices">
            ${state.templates.map((t) => `
              <label class="choice">
                <input type="radio" name="templateId" value="${t.id}" ${t === first ? 'checked' : ''} ${fits(t) ? '' : 'disabled'}>
                ${imageIcon(t)}
                <span><strong>${esc(t.name)}</strong>
                <span class="muted">${t.id === vm.templateId ? 'Current image' : fits(t) ? `Needs at least ${t.minDiskGb} GB disk` : `Needs ${t.minDiskGb} GB, more than this server has`}</span></span>
              </label>`).join('')}
          </div>
        </fieldset>

        <fieldset>
          <legend>New sign-in</legend>
          <div class="grid-2">
            <label data-os="cloudinit">Username
              <input name="username" required maxlength="32" pattern="[a-z_][a-z0-9_\\-]*"
                     value="${esc(first.setup !== 'cloudinit' ? 'admin' : (first.defaultUser || 'admin'))}" autocomplete="off">
            </label>
            <div data-os="windows container" class="fixed-user">
              <span class="label">User</span>
              <span class="mono" id="windows-user"></span>
            </div>
          </div>
          <label>Password
            <span class="with-button">
              <input name="password" type="password" minlength="12" maxlength="200" autocomplete="new-password">
              <button type="button" class="btn" data-generate>Generate</button>
            </span>
            <span class="hint" data-os="cloudinit container">At least 12 characters. Leave empty if you only want to sign in with an SSH key.</span>
            <span class="hint" data-os="windows">At least 12 characters with three of: lowercase, uppercase, numbers, symbols.</span>
          </label>
          <label data-os="cloudinit container">SSH public keys
            <textarea name="sshKeys" rows="3" spellcheck="false" placeholder="ssh-ed25519 AAAA… you@laptop"></textarea>
            <span class="hint">Optional. One key per line.</span>
          </label>
        </fieldset>

        <fieldset>
          <legend>Confirm</legend>
          <label><span>Type <span class="mono">${esc(name)}</span> to confirm</span>
            <input name="confirm" required autocomplete="off" spellcheck="false">
          </label>
        </fieldset>

        <p id="reinstall-error" class="form-error" role="alert"></p>
        <div class="row">
          <button class="btn danger" id="reinstall-submit" disabled>Erase and reinstall</button>
          <button type="button" class="btn ghost" data-back-to-server>Cancel</button>
        </div>
      </form>
    </div>`;
  const form = $('#reinstall-form');
  applyTemplateMode(form, first);
  form.confirm.addEventListener('input', () => {
    $('#reinstall-submit').disabled = form.confirm.value.trim() !== name;
  });
}

async function submitReinstall(form) {
  const err = $('#reinstall-error');
  err.textContent = '';
  if (form.confirm.value.trim() !== state.detail?.name) return;
  if (!form.reportValidity()) return;
  const tpl = findTemplate(form.templateId.value);
  const windows = tpl?.setup === 'windows';
  const body = { templateId: tpl.id };
  if (form.password.value) body.password = form.password.value;
  if (!windows) {
    if (tpl.setup === 'cloudinit') body.username = form.username.value.trim();
    if (form.sshKeys.value.trim()) body.sshKeys = form.sshKeys.value.trim();
  }
  const button = $('#reinstall-submit');
  button.disabled = true;
  try {
    const vmid = state.detail.vmid;
    await api(`/api/vms/${vmid}/reinstall`, { method: 'POST', body });
    toast(`Reinstalling ${state.detail.name}`);
    await loadList();
    select(vmid);
  } catch (ex) {
    err.textContent = ex.message;
    button.disabled = false;
  }
}

async function submitCreate(form) {
  const err = $('#create-error');
  err.textContent = '';
  if (!form.reportValidity()) {
    // Safety net: never fail silently, even if the browser can't point at the field.
    const bad = [...form.querySelectorAll('input, select, textarea')].find((f) => !f.disabled && !f.checkValidity());
    const label = bad?.closest('label')?.firstChild?.textContent?.trim() || bad?.name || 'a field';
    err.textContent = `Check ${label}: ${bad?.validationMessage || 'the value is not valid'}`;
    return;
  }
  const tpl = findTemplate(form.templateId.value);
  const windows = tpl?.setup === 'windows';
  const password = form.password.value;
  const sshKeys = windows ? '' : form.sshKeys.value.trim();
  if (!password && !sshKeys) {
    err.textContent = windows
      ? 'Set a password for the Administrator account.'
      : 'Set a password or add an SSH key so you can sign in to the server.';
    return;
  }
  const body = {
    templateId: tpl.id,
    hostname: form.hostname.value.trim(),
    ...(tpl.setup === 'cloudinit' ? { username: form.username.value.trim() } : {}),
    cores: Number(form.cores.value),
    memoryMb: Number(form.memoryMb.value),
    diskGb: Number(form.diskGb.value),
    ...(password ? { password } : {}),
    ...(sshKeys ? { sshKeys } : {}),
  };
  const button = $('#create-submit');
  button.disabled = true;
  try {
    const { vmid } = await api('/api/vms', { method: 'POST', body });
    toast(`Setting up ${body.hostname}`);
    state.account = await api('/api/account');
    await loadList();
    await select(vmid);
  } catch (ex) {
    err.textContent = ex.message;
    button.disabled = false;
  }
}

async function deleteServer(vm) {
  const answer = await promptText(`Type ${vm.vmid} to delete “${vm.name}”`, {
    hint: 'The server, its disks and all snapshots are deleted permanently.',
    okLabel: 'Delete server',
    pattern: String(vm.vmid),
    danger: true,
  });
  if (answer !== String(vm.vmid)) return;
  try {
    const { removed } = await api(`/api/vms/${vm.vmid}`, { method: 'DELETE' });
    toast(removed ? `${vm.name} removed` : `Deleting ${vm.name}`);
    state.account = await api('/api/account');
    await loadList();
    if (removed) {
      await openHome();
    } else {
      await loadDetail();
    }
  } catch (err) { fail(err); }
}

// Map nodes, server rows and "back" links: open a server or a view.
function openTarget(el) {
  if (el.dataset.vmid) return select(Number(el.dataset.vmid));
  if (el.dataset.open === 'overview') return openHome();
  if (el.dataset.open === 'vpn') return openVpn();
}
$('#detail').addEventListener('click', (e) => {
  const el = e.target.closest('[data-vmid], [data-open]');
  if (el && $('#detail').contains(el)) openTarget(el);
});
$('#detail').addEventListener('keydown', (e) => {
  // SVG map nodes aren't buttons; give them button keys.
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const el = e.target.closest('.map-node[data-vmid], .map-node[data-open]');
  if (!el) return;
  e.preventDefault();
  openTarget(el);
});

$('#sidebar-toggle').addEventListener('click', () => {
  const open = $('#app-view').classList.toggle('nav-open');
  $('#sidebar-toggle').setAttribute('aria-expanded', String(open));
});
// Close the mobile menu after choosing something in it.
$('.sidebar').addEventListener('click', (e) => {
  if (e.target.closest('.nav-item, .unit')) {
    $('#app-view').classList.remove('nav-open');
    $('#sidebar-toggle').setAttribute('aria-expanded', 'false');
  }
});

$('#rack-actions').addEventListener('click', (e) => {
  if (e.target.closest('#nav-overview')) openHome();
  if (e.target.closest('#new-server')) openCreate();
  if (e.target.closest('#vpn-access')) openVpn();
  if (e.target.closest('#nav-runners')) openRunners();
  if (e.target.closest('#nav-sites')) openSites();
  if (e.target.closest('#nav-ports')) openPorts();
  if (e.target.closest('#nav-support')) openSupport();
});

// ---------- CI runners (TekitUp) ----------------------------------------------
// A service beside the servers: a machine of ours that runs the jobs of one project, and that nobody signs in to.
// url: what the forge wants, see web/customer/runner-setup.sh.
// icons: their logos, in web/shared/icons.js. help: where the forge gives the token.
const FORGES = {
  github: { label: 'GitHub', icons: ['github'], url: 'Repository', example: 'https://github.com/you/project', token: 'Registration token',
    help: 'Settings → Actions → Runners → New self-hosted runner' },
  gitlab: { label: 'GitLab', icons: ['gitlab'], url: 'Address', example: 'https://gitlab.com', token: 'glrt-…',
    help: 'Settings → CI/CD → Runners → New project runner' },
  forgejo: { label: 'Forgejo / Codeberg', icons: ['forgejo', 'codeberg'], url: 'Address', example: 'https://codeberg.org', token: 'Registration token',
    help: 'Settings → Actions → Runners → Create new runner' },
  gitea: { label: 'Gitea', icons: ['gitea'], url: 'Address', example: 'https://gitea.com', token: 'Registration token',
    help: 'Settings → Actions → Runners → Create new runner' },
};
const forgeLogo = (forge, size) => `<span class="forge-logo" title="${esc(FORGES[forge]?.label ?? forge)}">${(FORGES[forge]?.icons ?? []).map((i) => osIcon(i, size)).join('')}<span class="sr-only">${esc(FORGES[forge]?.label ?? forge)}</span></span>`;
const RUNNER_STATE = {
  asked: ['pill-busy', 'Waiting for a machine…'], starting: ['pill-busy', 'Starting, a few minutes…'], online: ['pill-running', 'Online'],
  failed: ['pill-failed', 'Failed'], deleting: ['pill-busy', 'Deleting…'],
};

async function openRunners() {
  lastService('runners');
  state.view = 'runners';
  history.replaceState(null, '', '#runners');
  renderList();
  $('#detail').innerHTML = '<div class="detail-inner"><p class="muted">Loading…</p></div>';
  await loadRunners(true);
}

/** whole: the form too. Without it only the list is drawn again: someone may be typing a token. */
async function loadRunners(whole = false) {
  try {
    const before = JSON.stringify(state.runners);
    state.runners = await api('/api/runners');
    if (state.view !== 'runners') return;
    if (whole || !$('#runner-list')) renderRunners();
    else if (before !== JSON.stringify(state.runners)) { renderRunnerList(); renderRunnerForm(); }
    if (before !== JSON.stringify(state.runners)) renderList(); // their number, in the menu
  } catch (err) { fail(err); }
}

function renderRunners() {
  $('#detail').innerHTML = `
    <div class="detail-inner">
      <div class="detail-head"><div>
        <h1>CI runners</h1>
        <p class="muted plan-line">Your own CI machine: 2 cores, 4 GB, 30 GB disk, Docker.</p>
      </div></div>
      <div id="runner-list"></div>
      <h2 class="h2">Start a runner</h2>
      <div id="runner-new"></div>
    </div>`;
  renderRunnerList();
  renderRunnerForm();
}

function renderRunnerList() {
  const { runners } = state.runners;
  $('#runner-list').innerHTML = runners.length ? `
    <div class="table-wrap">
      <table class="table runner-table">
        <thead><tr><th>Forge</th><th>Project</th><th>State</th><th>Started</th><th><span class="sr-only">Delete</span></th></tr></thead>
        <tbody>
          ${runners.map((r) => `
            <tr>
              <td>${forgeLogo(r.forge, 22)}</td>
              <td class="mono">${esc(r.url.replace(/^https:\/\//, ''))}</td>
              <td><span class="pill ${RUNNER_STATE[r.state]?.[0] ?? ''}">${esc(RUNNER_STATE[r.state]?.[1] ?? r.state)}</span>
                ${r.error ? `<div class="small muted">${esc(r.error)}</div>` : ''}</td>
              <td class="muted">${new Date(`${r.createdAt.replace(' ', 'T')}Z`).toLocaleDateString()}</td>
              <td class="actions">${r.state === 'deleting' ? '' : `<button class="btn danger" data-delete-runner="${r.id}">Delete</button>`}</td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>` : '<p class="muted">No runners yet.</p>';
}

function renderRunnerForm() {
  const { runners, max, member } = state.runners;
  if (!member) {
    $('#runner-new').innerHTML = '<p class="muted">Your account is not on our list of members: ask us on Discord to be added.</p>';
  } else if (!max) {
    $('#runner-new').innerHTML = '<p class="muted">CI runners are not open for your account yet: ask us on Discord.</p>';
  } else if (runners.length >= max) {
    $('#runner-new').innerHTML = `<p class="muted">You have ${runners.length} of ${max} runner${max === 1 ? '' : 's'}. Delete one to start another.</p>`;
  } else if (!$('#runner-form')) {
    $('#runner-new').innerHTML = `
      <form id="runner-form" class="runner-form" novalidate autocomplete="off">
        <div class="choices" role="radiogroup" aria-label="Forge">
          ${Object.entries(FORGES).map(([id, f], i) => `
            <label class="choice">
              <input type="radio" name="forge" value="${id}" ${i ? '' : 'checked'}>
              <span class="os-tile choice-ico os-linux">${osIcon(f.icons[0], 18)}</span>
              <span><strong>${esc(f.label)}</strong></span>
            </label>`).join('')}
        </div>
        <label><span id="runner-url-label"></span>
          <input name="url" type="url" required maxlength="300" spellcheck="false">
        </label>
        <label>Token
          <input name="token" required maxlength="300" spellcheck="false" autocomplete="off">
          <span class="hint" id="runner-help"></span>
        </label>
        <div class="row"><button class="btn primary">Start the runner</button></div>
        <p class="hint">For private projects only.</p>
      </form>
      <p id="runner-error" class="form-error" role="alert"></p>`;
    showForge();
  }
}

function showForge() {
  const form = $('#runner-form');
  const forge = FORGES[form.forge.value];
  $('#runner-url-label').textContent = forge.url;
  form.url.placeholder = forge.example;
  form.token.placeholder = forge.token;
  $('#runner-help').textContent = forge.help;
}

$('#detail').addEventListener('change', (e) => { if (e.target.closest('#runner-form') && e.target.name === 'forge') showForge(); });
$('#detail').addEventListener('submit', async (e) => {
  if (e.target.id !== 'runner-form') return;
  e.preventDefault();
  const form = e.target;
  const err = $('#runner-error');
  err.textContent = '';
  if (!form.reportValidity()) return;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    await api('/api/runners', { method: 'POST', body: { forge: form.forge.value, url: form.url.value.trim(), token: form.token.value.trim() } });
    toast('The runner is starting. It is online in a few minutes.');
    await loadRunners(true);
  } catch (error) {
    err.textContent = error.message;
    button.disabled = false;
  }
});
$('#detail').addEventListener('click', async (e) => {
  const id = e.target.closest('[data-delete-runner]')?.dataset.deleteRunner;
  if (!id) return;
  if (!await confirmAction('Delete this runner? Its machine is erased. Remove it in your forge too: it stays there as "offline".', 'Delete')) return;
  try {
    await api(`/api/runners/${id}`, { method: 'DELETE' });
    await loadRunners(true);
  } catch (err) { fail(err); }
});

// ---------- websites (TekitUp) --------------------------------------------------
// A name under our domain for one of their servers: the gateway sends ports 80 and 443 to it, for visitors without IPv6 too.
/** The name of the server as the menu of the servers shows it. */
const serverOf = (site) => state.vms.find((v) => v.vmid === site.vmid)?.name ?? site.server;

async function openSites() {
  lastService('sites');
  state.view = 'sites';
  history.replaceState(null, '', '#sites');
  renderList();
  renderSites();
  await loadSites();
}

async function loadSites() {
  try {
    state.sites = await api('/api/sites');
    renderList();
    if (state.view === 'sites') renderSites();
  } catch (err) { fail(err); }
}

// The links are in http: it answers before the person has a certificate, and their server redirects once it has one.
function renderSites() {
  const { domain, max, sites } = state.sites;
  const servers = state.vms.filter((v) => !v.sharedBy && v.state === 'ready');
  $('#detail').innerHTML = `
    <div class="detail-inner">
      <div class="detail-head"><div>
        <h1>Websites</h1>
        <p class="muted plan-line">A name for your server, for visitors with IPv4 or IPv6.</p>
      </div></div>
      ${sites.length ? `
        <div class="table-wrap">
          <table class="table runner-table">
            <thead><tr><th>Name</th><th>Server</th><th><span class="sr-only">Remove</span></th></tr></thead>
            <tbody>
              ${sites.map((s) => `
                <tr>
                  <td><a href="http://${esc(s.name)}.${esc(domain)}" target="_blank" rel="noopener">${esc(s.name)}.${esc(domain)}</a></td>
                  <td>${esc(serverOf(s))}</td>
                  <td class="actions"><button class="btn danger" data-remove-site="${esc(s.name)}">Remove</button></td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>` : '<p class="muted">No websites yet.</p>'}
      <h2 class="h2">Add a name</h2>
      ${sites.length >= max ? `<p class="muted">You have ${sites.length} of ${max} names. Remove one to add another.</p>`
    : !servers.length ? '<p class="muted">You need a server first.</p>' : `
        <form id="site-form" class="runner-form" novalidate autocomplete="off">
          <label>Name
            <span class="with-button site-name"><input name="name" required minlength="3" maxlength="30" pattern="[a-z0-9][a-z0-9\\-]+[a-z0-9]" spellcheck="false" placeholder="my-project"><span class="muted">.${esc(domain)}</span></span>
          </label>
          <label>Server
            <select name="vmid">${servers.map((v) => `<option value="${v.vmid}">${esc(v.name)}</option>`).join('')}</select>
          </label>
          <div class="row"><button class="btn primary">Add</button></div>
          <p class="hint">Your server must answer on port 80, over IPv6. For HTTPS, the certificate is yours, on port 443.</p>
        </form>
        <p id="site-error" class="form-error" role="alert"></p>`}
    </div>`;
}

$('#detail').addEventListener('submit', async (e) => {
  if (e.target.id !== 'site-form') return;
  e.preventDefault();
  const form = e.target;
  const err = $('#site-error');
  err.textContent = '';
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    const { host } = await api('/api/sites', { method: 'POST', body: { name: form.name.value, vmid: Number(form.vmid.value) } });
    toast(`${host} leads to your server in a few seconds.`);
    await loadSites();
  } catch (error) {
    err.textContent = error.message;
    button.disabled = false;
  }
});
$('#detail').addEventListener('click', async (e) => {
  const name = e.target.closest('[data-remove-site]')?.dataset.removeSite;
  if (!name) return;
  if (!await confirmAction(`Remove ${name}.${state.sites.domain}? Anybody can take this name after you.`, 'Remove')) return;
  try {
    await api(`/api/sites/${encodeURIComponent(name)}`, { method: 'DELETE' });
    await loadSites();
  } catch (err) { fail(err); }
});

// ---------- ports (TekitUp) -----------------------------------------------------
// A port of our public IPv4 address for a port of one of their servers: what is not a website, for visitors without IPv6.
async function openPorts() {
  lastService('ports');
  state.view = 'ports';
  history.replaceState(null, '', '#ports');
  renderList();
  renderPorts();
  await loadPorts();
}

async function loadPorts() {
  try {
    state.ports = await api('/api/ports');
    renderList();
    if (state.view === 'ports') renderPorts();
  } catch (err) { fail(err); }
}

function renderPorts() {
  const { host, max, ports } = state.ports;
  const servers = state.vms.filter((v) => !v.sharedBy && v.state === 'ready');
  $('#detail').innerHTML = `
    <div class="detail-inner">
      <div class="detail-head"><div>
        <h1>Ports</h1>
        <p class="muted plan-line">A public IPv4 port for your server.</p>
      </div></div>
      ${ports.length ? `
        <div class="table-wrap">
          <table class="table runner-table">
            <thead><tr><th>Address</th><th>Server</th><th>Port</th><th><span class="sr-only">Remove</span></th></tr></thead>
            <tbody>
              ${ports.map((p) => `
                <tr>
                  <td><code>${esc(host)}:${p.port}</code></td>
                  <td>${esc(serverOf(p))}</td>
                  <td>${p.target}</td>
                  <td class="actions"><button class="btn danger" data-remove-port="${p.port}">Remove</button></td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>` : '<p class="muted">No ports yet.</p>'}
      <h2 class="h2">Add a port</h2>
      ${ports.length >= max ? `<p class="muted">You have ${ports.length} of ${max} ports. Remove one to add another.</p>`
    : !servers.length ? '<p class="muted">You need a server first.</p>' : `
        <form id="port-form" class="runner-form" novalidate autocomplete="off">
          <label>Server
            <select name="vmid">${servers.map((v) => `<option value="${v.vmid}">${esc(v.name)}</option>`).join('')}</select>
          </label>
          <label>Port of your server
            <input name="target" type="number" min="1" max="65535" required placeholder="22">
          </label>
          <div class="row"><button class="btn primary">Add</button></div>
          <p class="hint">TCP only. Your server must answer on this port, over IPv6.</p>
        </form>
        <p id="port-error" class="form-error" role="alert"></p>`}
    </div>`;
}

$('#detail').addEventListener('submit', async (e) => {
  if (e.target.id !== 'port-form') return;
  e.preventDefault();
  const form = e.target;
  const err = $('#port-error');
  err.textContent = '';
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    const { host, port } = await api('/api/ports', { method: 'POST', body: { vmid: Number(form.vmid.value), target: Number(form.target.value) } });
    toast(`${host}:${port} leads to your server in a few seconds.`);
    await loadPorts();
  } catch (error) {
    err.textContent = error.message;
    button.disabled = false;
  }
});
$('#detail').addEventListener('click', async (e) => {
  const port = e.target.closest('[data-remove-port]')?.dataset.removePort;
  if (!port) return;
  if (!await confirmAction(`Remove ${state.ports.host}:${port}? Somebody else can get this port after you.`, 'Remove')) return;
  try {
    await api(`/api/ports/${port}`, { method: 'DELETE' });
    await loadPorts();
  } catch (err) { fail(err); }
});

// ---------- support (TekitUp) ---------------------------------------------------
// Requests to us and our answers, in place of a separate ticket system: routes/tickets.js.
const when = (utc) => new Date(`${utc.replace(' ', 'T')}Z`).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const ticketTag = (t) => (t.state === 'closed' ? '<span class="tag">Closed</span>'
  : t.answered ? '<span class="tag warn">Answered</span>' : '<span class="tag">Open</span>');
const unread = () => state.support?.tickets.filter((t) => t.unread).length ?? 0;
const ticketServer = (t) => (t.vmid ? state.vms.find((v) => v.vmid === t.vmid)?.name ?? `Server ${t.vmid}` : '');

async function openSupport(id = null) {
  state.view = 'support';
  state.ticketId = id;
  state.ticket = null;
  history.replaceState(null, '', id ? `#support-${id}` : '#support');
  renderList();
  renderSupport();
  await loadSupport();
}

// quiet: the refresh of every 10 s, which says nothing when it fails and draws nothing when nothing changed.
async function loadSupport(quiet = false) {
  const id = state.ticketId;
  try {
    // The request first: opening it reads it, and the list that follows says so.
    const ticket = id ? await api(`/api/tickets/${id}`) : null;
    const now = [await api('/api/tickets'), ticket];
    if (id !== state.ticketId || state.view !== 'support') return; // the person went elsewhere meanwhile
    if (JSON.stringify(now) === JSON.stringify([state.support, state.ticket])) return;
    [state.support, state.ticket] = now;
    renderList();
    renderSupport();
  } catch (err) {
    if (quiet) return;
    fail(err);
    if (id && id === state.ticketId) openSupport();
  }
}

// Every 10 s, on every page: the number of the menu, and a word when we answered.
async function pollSupport() {
  const before = unread();
  if (state.view === 'support') await loadSupport(true);
  else state.support = await api('/api/tickets').catch(() => state.support);
  if (unread() !== before) renderList();
  if (unread() > before) toast('Support answered your request');
}

function renderSupport() {
  // What the person is typing stays when an answer arrives and the page is drawn again.
  const fields = () => [...$('#detail').querySelectorAll('#ticket-form [name], #ticket-reply [name]')];
  const key = (el) => `${el.form.id}/${el.name}`;
  const typed = new Map(fields().map((el) => [key(el), el.value]));
  const focus = fields().includes(document.activeElement) ? key(document.activeElement) : null;

  const { tickets, max } = state.support;
  const open = tickets.filter((t) => t.state === 'open').length;
  const t = state.ticket?.ticket;
  $('#detail').innerHTML = !state.ticketId ? `
    <div class="detail-inner">
      <div class="detail-head"><div>
        <h1>Support</h1>
        <p class="muted plan-line">Ask us here. We answer on this page and by email.</p>
      </div></div>
      ${tickets.length ? `
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Request</th><th>Server</th><th>State</th><th>Last message</th></tr></thead>
            <tbody>
              ${tickets.map((x) => `
                <tr>
                  <td><a href="#support-${x.id}" data-ticket="${x.id}" class="${x.unread ? 'unread' : ''}">${esc(x.subject)}</a></td>
                  <td>${esc(ticketServer(x)) || '–'}</td>
                  <td>${ticketTag(x)}</td>
                  <td>${when(x.updatedAt)}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>` : '<p class="muted">No requests yet.</p>'}
      <h2 class="h2">New request</h2>
      ${open >= max ? `<p class="muted">You have ${open} open requests. Close one to open another.</p>` : `
        <form id="ticket-form" class="runner-form" novalidate autocomplete="off">
          <label>Subject
            <input name="subject" required maxlength="120">
          </label>
          <label>Server
            <select name="vmid"><option value="">None in particular</option>${state.vms.filter((v) => !v.sharedBy).map((v) => `<option value="${v.vmid}">${esc(v.name)}</option>`).join('')}</select>
          </label>
          <label>Message
            <textarea name="body" class="msg-field" required maxlength="5000" rows="6"></textarea>
          </label>
          <div class="row"><button class="btn primary">Send</button></div>
        </form>
        <p id="ticket-error" class="form-error" role="alert"></p>`}
    </div>` : !t ? '<div class="detail-inner"><p class="muted">Loading…</p></div>' : `
    <div class="detail-inner">
      <nav class="crumbs" aria-label="Breadcrumb">
        <button class="link-btn" data-support-back>${icon('back', { size: 16 })}<span>Support</span></button>
      </nav>
      <div class="detail-head">
        <div>
          <h1>${esc(t.subject)}</h1>
          <p class="muted plan-line ticket-line">${ticketTag(t)}<span>${esc(ticketServer(t))}</span></p>
        </div>
        ${t.state === 'open' ? '<button class="btn" data-ticket-close>Close request</button>' : ''}
      </div>
      <ol class="thread">
        ${state.ticket.messages.map((m) => `
          <li class="msg${m.staff ? ' staff' : ''}">
            <p class="msg-head"><strong>${m.staff ? 'Support' : 'You'}</strong><span class="muted">${when(m.createdAt)}</span></p>
            <p class="msg-body">${esc(m.body)}</p>
          </li>`).join('')}
      </ol>
      <form id="ticket-reply" class="runner-form" novalidate autocomplete="off">
        <label>Reply
          <textarea name="body" class="msg-field" required maxlength="5000" rows="4"></textarea>
          ${t.state === 'closed' ? '<span class="hint">Sending opens the request again.</span>' : ''}
        </label>
        <div class="row"><button class="btn primary">Send</button></div>
      </form>
      <p id="ticket-error" class="form-error" role="alert"></p>
    </div>`;

  for (const el of fields()) {
    if (typed.get(key(el))) el.value = typed.get(key(el));
    if (key(el) === focus) el.focus();
  }
}

$('#detail').addEventListener('submit', async (e) => {
  const form = e.target;
  if (form.id !== 'ticket-form' && form.id !== 'ticket-reply') return;
  e.preventDefault();
  const err = $('#ticket-error');
  err.textContent = '';
  const text = form.body.value.trim();
  if (!text || (form.subject && !form.subject.value.trim())) {
    err.textContent = form.subject ? 'Write a subject and a message.' : 'Write a message.';
    return;
  }
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    if (form.id === 'ticket-form') {
      const { id } = await api('/api/tickets', { method: 'POST', body: { subject: form.subject.value.trim(), body: text, vmid: Number(form.vmid.value) || null } });
      form.reset();
      toast('Request sent');
      await openSupport(id);
    } else {
      await api(`/api/tickets/${state.ticketId}/messages`, { method: 'POST', body: { body: text } });
      form.reset();
      await loadSupport();
    }
  } catch (error) {
    err.textContent = error.message;
    button.disabled = false;
  }
});
$('#detail').addEventListener('click', async (e) => {
  const link = e.target.closest('[data-ticket]');
  if (link) {
    e.preventDefault();
    openSupport(Number(link.dataset.ticket));
  } else if (e.target.closest('[data-support-back]')) {
    openSupport();
  } else if (e.target.closest('[data-ticket-close]')) {
    try {
      await api(`/api/tickets/${state.ticketId}/close`, { method: 'POST' });
      await loadSupport();
    } catch (err) { fail(err); }
  }
});

// ---------- VPN access -------------------------------------------------------
function ago(unixSeconds) {
  if (unixSeconds == null) return 'unknown';
  if (!unixSeconds) return 'Never';
  const s = Math.max(0, Date.now() / 1000 - unixSeconds);
  if (s < 180) return 'Connected now';
  if (s < 3600) return `${Math.round(s / 60)} minutes ago`;
  if (s < 86400) return `${Math.round(s / 3600)} hours ago`;
  return new Date(unixSeconds * 1000).toLocaleDateString();
}

async function openVpn() {
  state.view = 'vpn';
  state.newDevice = null;
  history.replaceState(null, '', '#vpn');
  renderList();
  $('#detail').innerHTML = '<div class="detail-inner"><p class="muted">Loading…</p></div>';
  await loadVpn();
}

async function loadVpn() {
  try {
    state.vpn = await api('/api/vpn');
    if (state.view === 'vpn') renderVpn();
  } catch (err) { fail(err); }
}

function renderVpn() {
  const v = state.vpn;
  const nd = state.newDevice;
  const full = v.devices.length >= v.maxDevices;

  const newDevice = nd ? `
    <section class="new-device" aria-labelledby="nd-title">
      <h2 id="nd-title">“${esc(nd.device.name)}” is ready to connect</h2>
      <p><strong>This is the only time the key for this device is shown.</strong>
        Download the file or scan the code now. If you lose it, remove the device and add it again.</p>
      <div class="nd-grid">
        <div class="qr" aria-label="QR code with the VPN configuration">${nd.qrSvg}</div>
        <div>
          <ol class="steps">
            <li>Install the WireGuard app on the device (wireguard.com/install).</li>
            <li><strong>Phone:</strong> tap “+”, then “Scan from QR code”.<br>
                <strong>Computer:</strong> “Import tunnel(s) from file” and choose the downloaded file.</li>
            <li>Activate the tunnel. Your servers are now reachable at their private addresses (${esc(v.network)}).</li>
          </ol>
          <div class="row">
            <button class="btn primary" data-download-conf>Download configuration</button>
            <button class="btn ghost" data-dismiss-device>Done</button>
          </div>
        </div>
      </div>
      <details><summary>Show configuration as text</summary><pre class="conf">${esc(nd.config)}</pre></details>
    </section>` : '';

  $('#detail').innerHTML = `
    <div class="detail-inner">
      <div class="detail-head"><div>
        <h1>VPN access</h1>
        <p class="muted plan-line">Connect your computer or phone securely to your private network
          <span class="mono">${esc(v.network)}</span>, for example to use Remote Desktop or SSH on your servers.
          Only traffic to your servers goes through the VPN.</p>
      </div></div>

      ${newDevice}

      <h2 class="h2">Your devices</h2>
      ${v.devices.length ? `
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Device</th><th>VPN address</th><th>Last connected</th><th><span class="sr-only">Remove</span></th></tr></thead>
            <tbody>
              ${v.devices.map((d) => `
                <tr>
                  <td>${esc(d.name)}</td>
                  <td class="mono">${esc(d.address)}</td>
                  <td>${d.lastHandshake && Date.now() / 1000 - d.lastHandshake < 180
                    ? '<span class="led running"></span> ' : ''}${esc(ago(d.lastHandshake))}</td>
                  <td class="actions"><button class="btn danger" data-remove-device="${d.id}" data-name="${esc(d.name)}">Remove</button></td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>` : '<p class="muted">No devices yet. Add your laptop or phone below.</p>'}

      <h2 class="h2">Add a device</h2>
      ${full ? `<p class="muted">You have ${v.maxDevices} of ${v.maxDevices} devices. Remove one to add another.</p>` : `
        <form id="vpn-form" class="vpn-form" novalidate>
          <label>Device name
            <input name="name" required maxlength="40" pattern="[\\w .()\\-]+" placeholder="e.g. Office laptop" autocomplete="off">
          </label>
          <button class="btn primary">Add device</button>
        </form>
        <p id="vpn-error" class="form-error" role="alert"></p>`}
    </div>`;
}

$('#detail').addEventListener('submit', async (e) => {
  if (e.target.id !== 'vpn-form') return;
  e.preventDefault();
  const form = e.target;
  const err = $('#vpn-error');
  err.textContent = '';
  if (!form.reportValidity()) return;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    state.newDevice = await api('/api/vpn/devices', { method: 'POST', body: { name: form.name.value.trim() } });
    toast(`${state.newDevice.device.name} added`);
    state.vpn = await api('/api/vpn');
    renderVpn();
  } catch (ex) {
    err.textContent = ex.message;
    button.disabled = false;
  }
});

$('#detail').addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t || state.view !== 'vpn') return;

  if (t.hasAttribute('data-download-conf')) {
    const nd = state.newDevice;
    const file = `${nd.device.name.replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '') || 'vpn'}.conf`;
    const url = URL.createObjectURL(new Blob([nd.config], { type: 'text/plain' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: file });
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  if (t.hasAttribute('data-dismiss-device')) {
    state.newDevice = null; // drop the private key from memory
    renderVpn();
  }

  if (t.dataset.removeDevice) {
    if (!(await confirmAction(`Remove “${t.dataset.name}”? It can no longer connect to your network.`, 'Remove'))) return;
    try {
      await api(`/api/vpn/devices/${t.dataset.removeDevice}`, { method: 'DELETE' });
      toast(`${t.dataset.name} removed`);
      state.vpn = await api('/api/vpn');
      renderVpn();
    } catch (err) { fail(err); }
  }
});

$('#detail').addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.hasAttribute('data-open-create')) openCreate();
  if (t.hasAttribute('data-new-server')) newServer();
  if (t.hasAttribute('data-rename')) renameServer(state.detail);
  if (t.hasAttribute('data-cancel-create')) openHome();
  if (t.hasAttribute('data-generate')) {
    const input = t.closest('form').password;
    input.value = generatePassword();
    input.type = 'text';
  }
  if (t.hasAttribute('data-extend')) { extendExpiry(); return; }
  if (t.hasAttribute('data-reinstall')) openReinstall();
  if (t.hasAttribute('data-resize')) openResize();
  if (t.hasAttribute('data-back-to-server') && state.detail) select(state.detail.vmid);
  if (t.hasAttribute('data-delete-server')) {
    const vm = state.vms.find((v) => v.vmid === state.selected);
    if (vm) deleteServer(state.detail?.vmid === vm.vmid ? { ...vm, ...state.detail, name: vm.name } : vm);
  }
});

$('#detail').addEventListener('change', (e) => {
  const reinstall = e.target.closest('#reinstall-form');
  if (reinstall && e.target.name === 'templateId') {
    const tpl = findTemplate(e.target.value);
    if (tpl && !reinstall.username.dataset.edited && tpl.setup === 'cloudinit') reinstall.username.value = tpl.defaultUser || 'admin';
    if (tpl) applyTemplateMode(reinstall, tpl);
    return;
  }
  const form = e.target.closest('#create-form');
  if (!form) return;
  if (e.target.name === 'templateId') onTemplateChange(form);
});
$('#detail').addEventListener('input', (e) => {
  if (e.target.name === 'username') e.target.dataset.edited = '1';
});
$('#detail').addEventListener('submit', (e) => {
  if (e.target.id === 'reinstall-form') {
    e.preventDefault();
    submitReinstall(e.target);
    return;
  }
  if (e.target.id === 'resize-form') {
    e.preventDefault();
    submitResize(e.target);
    return;
  }
  if (e.target.id !== 'create-form') return;
  e.preventDefault();
  submitCreate(e.target);
});

// ---------- account ----------------------------------------------------------
function openAccount() {
  state.view = 'account';
  state.selected = null;
  history.replaceState(null, '', '#account');
  renderList();
  $('#detail').innerHTML = `
    <div class="page">
      <header class="page-head">
        <div>
          <h1>Account</h1>
          <p class="lede">Signed in as ${esc(state.me.email)}.</p>
        </div>
      </header>
      <div id="security"></div>
      <div id="passkeys" class="account-section"></div>
      ${state.account.panelVersion ? `
        <section class="security-card about-panel">
          <div>
            <h2 class="twofa-title">About this panel</h2>
            <p class="muted">You're using version <span class="mono">${esc(state.account.panelVersion)}</span>.</p>
          </div>
        </section>` : ''}
    </div>`;
  renderSecurity($('#security'), { email: state.me.email });
  renderPasskeys($('#passkeys'));
}
$('#nav-account').addEventListener('click', openAccount);

// ---------- boot -----------------------------------------------------------
/** TekitUp: the usage rules, to accept before anything else, or to read again. Answers "ok", "out", or "" after Escape. */
function showRules(reading) {
  const dialog = $('#rules');
  for (const button of dialog.querySelectorAll('button')) button.hidden = reading !== ('read' in button.dataset);
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => { dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true }); });
}
$('#show-rules').addEventListener('click', () => showRules(true));

async function startApp(me) {
  await brandReady; // product name and own OS icons before the first render
  state.me = me;
  $('#login-view').hidden = true;
  $('#app-view').hidden = false;
  $('#account-email').textContent = me.email;

  state.account = await api('/api/account').catch(() => ({ canCreate: false }));
  const pv = $('#panel-version');
  pv.hidden = !state.account.panelVersion;
  pv.textContent = state.account.panelVersion ? `Version ${state.account.panelVersion}` : '';
  renderNotice();
  while (!state.account.rulesAccepted) {
    const answer = await showRules(false);
    if (answer === 'out') { $('#logout').click(); return; }
    if (answer === 'ok') await api('/api/rules', { method: 'POST' }).then((r) => Object.assign(state.account, r), fail);
  }
  await loadList().catch(fail);
  state.runners = await api('/api/runners').catch(() => null); // TekitUp: their number, in the menu
  state.sites = await api('/api/sites').catch(() => null); // null: the service is off
  state.ports = await api('/api/ports').catch(() => null);
  state.support = await api('/api/tickets').catch(() => null);
  renderList();
  state.newUntil = Date.now() + 60_000;
  setTimeout(() => { if (state.view === 'overview' && !state.vms.length && !state.account.systems) renderHome(); }, 60_100);

  if (location.hash === '#new' && state.account.canCreate) {
    await openCreate();
  } else if (location.hash === '#runners' || (!location.hash && lastService() === 'runners')) {
    openRunners();
  } else if (state.sites && (location.hash === '#sites' || (!location.hash && lastService() === 'sites'))) {
    openSites();
  } else if (state.ports && (location.hash === '#ports' || (!location.hash && lastService() === 'ports'))) {
    openPorts();
  } else if (state.support && /^#support(-\d+)?$/.test(location.hash)) {
    openSupport(Number(location.hash.slice(9)) || null);
  } else if (location.hash === '#account') {
    openAccount();
  } else if (location.hash === '#vpn' && state.account.vpn?.enabled) {
    await openVpn();
  } else {
    const fromHash = Number(location.hash.slice(1));
    if (state.vms.some((v) => v.vmid === fromHash)) await select(fromHash);
    else await openHome();
  }

  // Every 10 s normally, every 5 s while a server is being created or deleted, every second while a person waits for the form.
  clearInterval(state.poll);
  let tick = 0;
  let asking = false;
  const refresh = async () => {
    const { systems, asked } = state.account;
    const pending = asked || state.vms.some((v) => v.state === 'creating' || v.state === 'deleting');
    const form = !systems && !asked && (state.choosing || (isNew() && !state.vms.length));
    if (tick % (form ? 1 : pending ? 5 : 10)) return;

    const before = new Map(state.vms.map((v) => [v.vmid, lookOf(v)]));
    await loadList().catch(() => {});
    const offer = () => `${!!state.account.systems}/${state.account.system}/${state.account.room}/${state.account.full}/${state.account.refused}`;
    const offered = offer();
    state.account = await api('/api/account').catch(() => state.account);
    renderNotice();
    if (offered !== offer()) renderList();

    if (state.view === 'runners' && tick % 5 === 0) loadRunners();
    if (state.support) pollSupport(); // an answer shows by itself, and the menu says so on every page
    if (state.view === 'overview') {
      // Redraw only when something visible changed (keeps keyboard focus otherwise).
      const after = state.vms.map((v) => `${v.vmid}/${lookOf(v)}`).join();
      if (after !== [...before].map(([id, v]) => `${id}/${v}`).join() || offered !== offer()) renderHome();
      return;
    }
    if (state.view !== 'server' || !state.selected) return;

    const now = state.vms.find((v) => v.vmid === state.selected);
    if (!now) {
      // e.g. finished deleting
      openHome();
      return;
    }
    const changed = before.get(now.vmid) !== lookOf(now);
    if (now.state !== 'ready') state.tab = 'overview'; // where it opens when it is ready
    if (changed && !state.busy.has(now.vmid) && (now.state !== 'ready' || state.tab === 'overview' || state.tab === 'settings')) loadDetail();
    else if (state.tab === 'sharing' && state.detail?.links && now.state === 'ready') {
      // Only the list: someone may be typing in the forms.
      const detail = await api(`/api/vms/${now.vmid}`).catch(() => null);
      if (detail?.vmid === state.selected && state.tab === 'sharing') { state.detail.links = detail.links; renderLinks(); }
    }
    else if (tick % 60 === 0 && state.tab === 'overview' && !$('.plot-tip:not([hidden])')) loadCharts(); // Proxmox has a new point each minute
  };
  state.poll = setInterval(async () => {
    if (document.hidden || asking) return;
    tick += 1;
    asking = true;
    try { await refresh(); } finally { asking = false; }
  }, 1_000);
}

// ---------- invitation link (#invite=<token>) --------------------------------
// The token is after "#", so it never reaches the server's logs; it's sent in
// the request body and removed from the address bar right away.
async function showInvitation(token) {
  history.replaceState(null, '', location.pathname);
  $('#app-view').hidden = true;
  $('#login-view').hidden = false;
  $('#login-form').hidden = true;
  const box = $('#login-2fa');
  box.hidden = false;
  box.innerHTML = '<p class="muted">Checking your invitation…</p>';

  let check;
  try { check = await api('/api/invite/check', { method: 'POST', body: { token } }); } catch { check = { valid: false }; }
  if (!check.valid) {
    box.innerHTML = `
      <div class="twofa">
        <h2 class="twofa-title">${check.reason === 'expired' ? 'This invitation has expired' : 'This link is not valid'}</h2>
        <p class="muted">${check.reason === 'expired'
          ? 'Invitation links work for 3 days. Ask your provider to send a new one.'
          : 'It may have been used already or replaced by a newer invitation. Ask your provider for a new one, or sign in if you have already set your password.'}</p>
        <button class="btn primary wide" data-to-signin>Go to sign-in</button>
      </div>`;
    box.querySelector('[data-to-signin]').onclick = () => showLogin();
    return;
  }

  box.innerHTML = `
    <form class="twofa" id="invite-form" novalidate>
      <h2 class="twofa-title">Set your password</h2>
      <p class="muted">Welcome! Choose a password for <strong>${esc(check.email)}</strong>. You'll use it with this email to sign in.</p>
      <input type="email" name="username" value="${esc(check.email)}" autocomplete="username" hidden>
      <label>New password
        <input name="password" type="password" required minlength="12" maxlength="200" autocomplete="new-password">
        <span class="hint">At least 12 characters. A passphrase of several words works well.</span>
      </label>
      <label>Repeat the password
        <input name="password2" type="password" required minlength="12" maxlength="200" autocomplete="new-password">
      </label>
      ${check.requireTotp ? '<p class="muted small">At your first sign-in you\'ll also set up two-factor authentication with an authenticator app.</p>' : ''}
      <p class="form-error" role="alert"></p>
      <button class="btn primary wide">Set password</button>
    </form>`;
  const form = box.querySelector('#invite-form');
  form.password.focus();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const err = form.querySelector('.form-error');
    err.textContent = '';
    if (!form.reportValidity()) return;
    if (form.password.value !== form.password2.value) {
      err.textContent = "The two passwords don't match.";
      return;
    }
    const b = form.querySelector('.btn.primary');
    b.disabled = true;
    try {
      const r = await api('/api/invite/accept', { method: 'POST', body: { token, password: form.password.value } });
      showLogin();
      $('.password-btn')?.click();
      $('#login-form [name=email]').value = r.email;
      $('#login-form [name=password]').focus();
      $('#login-error').textContent = '';
      toast('Your password is set. Sign in now.');
    } catch (ex) {
      err.textContent = ex.message;
      b.disabled = false;
    }
  };
}

const inviteToken = /^#invite=([A-Za-z0-9_-]{40,60})$/.exec(location.hash)?.[1];
if (inviteToken) {
  showInvitation(inviteToken);
} else {
  api('/api/auth/me').then(startApp).catch((err) => {
    if (!(err instanceof SignedOut)) showLogin();
  });
}
