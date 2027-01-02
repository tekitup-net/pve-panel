// The customer panel around its pages: who is signed in, the menu, the address of each page, the usage rules, and
// what several pages share (the account, the list of servers, the numbers of the menu), which it reads again by itself.
import { useEffect, useRef, useState } from 'react';
import type { Me } from '../../src/auth/auth.types.ts';
import type { PortList } from '../../src/ports/ports.types.ts';
import type { RunnerList } from '../../src/runners/runners.types.ts';
import type { SiteList } from '../../src/sites/sites.types.ts';
import type { TicketList } from '../../src/tickets/tickets.types.ts';
import type { Account, Server } from '../../src/vms/vms.types.ts';
import { get, post } from '../shared/api.ts';
import { Brand } from '../shared/Brand.tsx';
import { Entry } from '../shared/Entry.tsx';
import { Icon } from '../shared/Icon.tsx';
import { applyTheme, isDark } from '../shared/icons.ts';
import { client } from '../shared/client.ts';
import { SignIn } from '../shared/signin/SignIn.tsx';
import { $, api, fail, setUnauthorizedHandler, toast } from '../shared/ui.ts';
import { Account as AccountPage } from './account/Account.tsx';
import { Ports } from './ports/Ports.tsx';
import { Runners } from './runners/Runners.tsx';
import { Server as ServerPage, loadServer } from './server/Server.tsx';
import { busy } from './server/tasks.ts';
import { Home } from './servers/Home.tsx';
import { Sites } from './sites/Sites.tsx';
import { Support } from './support/Support.tsx';
import { lang, setLang, t } from '../shared/lang.ts';

// ---- The pages and their addresses ---------------------------------------------

type View =
  | { at: 'overview' | 'runners' | 'sites' | 'ports' | 'account' }
  | { at: 'server'; vmid: number; visit: number }
  | { at: 'support'; ticket: number | null };

const HOME: View = { at: 'overview' };
let visits = 0;
/** A new visit each time: the page of a server starts again on its first tab. */
const serverView = (vmid: number): View => ({ at: 'server', vmid, visit: (visits += 1) });

const addressOf = (view: View) => (view.at === 'overview' ? location.pathname
  : view.at === 'server' ? `#${view.vmid}`
  : view.at === 'support' && view.ticket ? `#support-${view.ticket}`
  : `#${view.at}`);

// TekitUp: the panel opens on the service that the person used last.
// The message that this browser closed. Another message shows again: the choice is about one text.
const closedNotice = (text?: string) => { try { if (text) localStorage.setItem('notice-closed', text); return localStorage.getItem('notice-closed'); } catch { return text ?? null; } };
const lastService = (name?: string) => { try { if (name) localStorage.setItem('service', name); return localStorage.getItem('service'); } catch { return null; } };

/** The page that the address asks for, or without an address the service used last. `on`: the services that are on. */
function firstView(on: { sites: boolean; ports: boolean; support: boolean }): View {
  const hash = location.hash.slice(1);
  const wanted = hash || lastService();
  return wanted === 'runners' ? { at: 'runners' }
    : wanted === 'sites' && on.sites ? { at: 'sites' }
    : wanted === 'ports' && on.ports ? { at: 'ports' }
    : on.support && /^support(-\d+)?$/.test(hash) ? { at: 'support', ticket: Number(hash.slice(8)) || null }
    : hash === 'account' ? { at: 'account' }
    : serverView(Number(hash)); // not a server of theirs: the list of servers
}

// ---- The usage rules -------------------------------------------------------------

/** TekitUp: the usage rules (#rules of index.html), to accept before anything else, or to read again. Answers "ok", "out", or "" after Escape. */
function showRules(reading: boolean) {
  const dialog = $<HTMLDialogElement>('#rules');
  for (const button of dialog.querySelectorAll('button')) button.hidden = reading !== ('read' in button.dataset);
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise<string>((resolve) => { dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true }); });
}

// ---- Who is signed in --------------------------------------------------------------

export function App({ brand, invitation }: {
  /** The product name, once the API gave it (applyBrand of icons.ts). */
  brand: Promise<string>;
  /** The token of an invitation link, already taken out of the address bar. */
  invitation: string | null;
}) {
  // me: not known until the API said who is signed in. visit: how many times the sign-in page was opened.
  const [session, setSession] = useState<{ me?: Me | null; visit: number }>(invitation ? { me: null, visit: 1 } : { visit: 0 });
  const { me, visit } = session;

  // Opening the sign-in page starts it again from the email and the password. A call while it is open changes
  // nothing: a request that was on its way when the session ended must not empty what somebody types.
  const showLogin = () => {
    client.clear(); // the next person must not see what the pages knew
    setSession((now) => (now.me === null ? now : { me: null, visit: now.visit + 1 }));
  };
  // The panel shows with the product name and the own icons of the systems, not before.
  const start = async (account: Me) => { await brand; setSession((now) => ({ ...now, me: account })); };
  const signOut = async () => {
    await post('/api/auth/logout').catch(() => {});
    history.replaceState(null, '', location.pathname); // the next sign-in does not open the page of this person
    showLogin();
  };

  useEffect(() => {
    setUnauthorizedHandler(showLogin); // any 401 outside the sign-in: the session ended
    if (!invitation) get<Me>('/api/auth/me').then(start, showLogin);
  }, []);

  return (
    <>
      <main id="login-view" className="login" hidden={me !== null}>
        <section className="login-art" aria-hidden="true">
          <div className="login-brand"><Brand brand={brand} size={32} /><span className="tag">Beta</span></div>
          <svg className="login-graphic" viewBox="0 0 420 320">
            <g className="lg-edges">
              <path d="M210 160L90 80M210 160L330 70M210 160L350 210M210 160L200 280M210 160L70 230" />
              <path className="lg-dash" d="M210 160L210 30" />
            </g>
            <circle className="lg-hub" cx="210" cy="160" r="30" />
            <circle className="lg-node run" cx="90" cy="80" r="16" />
            <circle className="lg-node run" cx="330" cy="70" r="16" />
            <circle className="lg-node" cx="350" cy="210" r="16" />
            <circle className="lg-node run" cx="200" cy="280" r="16" />
            <circle className="lg-node" cx="70" cy="230" r="16" />
            <rect className="lg-vpn" x="176" y="14" width="68" height="30" rx="15" />
          </svg>
        </section>
        <section className="login-panel">
          {/* It stays once it was opened: what "Sign in with a password" showed is there for the next visit. */}
          <div id="signin">
            {visit > 0 && <SignIn portal="customer" brand={brand} visit={visit} invitation={visit === 1 ? invitation : null} onSignedIn={start} />}
          </div>
          <button id="login-language" className="link-btn" lang={lang === 'fr' ? 'en' : 'fr'} onClick={() => setLang(lang === 'fr' ? 'en' : 'fr')}>{lang === 'fr' ? 'English' : 'Français'}</button>
        </section>
      </main>
      {me && <Panel me={me} brand={brand} signOut={signOut} />}
    </>
  );
}

// ---- The panel of somebody who is signed in ----------------------------------------

// Until the API gave the account, and if it does not: nothing to offer, the rules to accept.
const UNKNOWN: Account = {
  limits: { servers: 0, cores: 0, memoryMb: 0, diskGb: 0 }, systems: null, system: null, asked: null, room: false, full: false,
  refused: false, sshKeys: '', notice: '', rulesAccepted: false, panelVersion: null, lang: null,
};

const unread = (list: TicketList | null) => list?.tickets.filter((t) => t.unread).length ?? 0;

function Panel({ me, brand, signOut }: { me: Me; brand: Promise<string>; signOut(): void }) {
  const [account, setAccount] = useState(UNKNOWN);
  const [closed, setClosed] = useState(() => closedNotice());
  const [servers, setServers] = useState<Server[]>([]);
  // The lists of the services, for the numbers of the menu and for their pages. null: the service is off.
  const [runners, setRunners] = useState<RunnerList | null>(null);
  const [sites, setSites] = useState<SiteList | null>(null);
  const [ports, setPorts] = useState<PortList | null>(null);
  const [support, setSupport] = useState<TicketList | null>(null);
  // view: what the menu and the address say, once the lists are read. page: what is drawn, a server only once it is read.
  const [view, setView] = useState<View | null>(null);
  const [page, setPage] = useState<View | null>(null);
  // The person asked for one more server: the form shows.
  const [choosing, setChoosing] = useState(false);
  // TekitUp: provision-fr-mlh1 gives a new account its server, or the choice of one, in a few seconds.
  const [fresh, setFresh] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dark, setDark] = useState(isDark);
  // The values of now, for what runs later than the render that started it: the refresh, the end of a request.
  const now = useRef({ account, servers, support, view, choosing, fresh });
  now.current = { account, servers, support, view, choosing, fresh };

  /** Opens a page. That of a server only once what it needs first is read: the page it replaces stays until then. */
  async function go(wanted: View, list = now.current.servers) {
    const vm = wanted.at === 'server' ? list.find((v) => v.vmid === wanted.vmid) : undefined;
    const next = wanted.at === 'server' && !vm ? HOME : wanted; // not a server of theirs: the list of servers
    if (next.at === 'overview') {
      setChoosing(false);
      client.invalidateQueries({ queryKey: ['quota'] }); // read again at each visit, also when the page is there already
    }
    // Chosen again in the menu: the list as the server has it now.
    if (next.at === 'sites' || next.at === 'ports') client.invalidateQueries({ queryKey: [next.at] });
    if (next.at !== 'server' && next.at !== 'support' && next.at !== 'account') lastService(next.at === 'overview' ? 'servers' : next.at);
    history.replaceState(null, '', addressOf(next));
    setView(next);
    if (vm?.state === 'ready') {
      try { await loadServer(vm.vmid); } catch (err) { return fail(err); }
      if (now.current.view !== next) return;
    }
    setPage(next);
  }

  /** After a change to a server: the account too with `account`, then the list of servers. */
  const reread = async (account?: boolean) => {
    if (account) setAccount(await get<Account>('/api/account'));
    const list = await get<Server[]>('/api/vms');
    setServers(list);
    return list;
  };
  /** And the server itself, for its page, when it is still the one that is open. */
  const reload = async (vmid: number, account?: boolean) => {
    const vm = (await reread(account)).find((v) => v.vmid === vmid);
    const { view } = now.current;
    if (vm?.state === 'ready' && view?.at === 'server' && view.vmid === vmid) await loadServer(vmid).catch(fail);
  };

  /** The API took the request for a server, or refused it: either way the account says what is offered now. */
  const sent = async (ok: boolean) => {
    if (ok) setChoosing(false);
    await get<Account>('/api/account').then(setAccount, () => {});
  };

  // The requests as they are now: the page Support says so while it is open, the refresh elsewhere.
  const seenSupport = (list: TicketList) => {
    if (unread(list) > unread(now.current.support)) toast(t('Support answered your request'));
    setSupport(list);
  };

  // The start: the usage rules before anything else, then the lists, then the page that the address asks for.
  useEffect(() => {
    let alive = true;
    (async () => {
      let account = await get<Account>('/api/account').catch(() => UNKNOWN);
      if (!alive) return;
      setAccount(account);
      // The emails we send follow the language of the page.
      if (account !== UNKNOWN && account.lang !== lang) api('/api/language', { method: 'PUT', body: { lang } }).catch(() => {});
      while (!account.rulesAccepted) {
        const answer = await showRules(false); // Escape does not skip them: they open again
        if (!alive) return;
        if (answer === 'out') return signOut();
        if (answer !== 'ok') continue;
        try { account = { ...account, ...await post<Pick<Account, 'rulesAccepted'>>('/api/rules') }; } catch (err) { fail(err); }
        setAccount(account);
      }
      const list = await get<Server[]>('/api/vms').catch((err) => { fail(err); return []; });
      const runners = await get<RunnerList>('/api/runners').catch(() => null);
      const sites = await get<SiteList>('/api/sites').catch(() => null);
      const ports = await get<PortList>('/api/ports').catch(() => null);
      const support = await get<TicketList>('/api/tickets').catch(() => null);
      if (!alive) return;
      setServers(list); setRunners(runners); setSites(sites); setPorts(ports); setSupport(support);
      go(firstView({ sites: !!sites, ports: !!ports, support: !!support }), list);
    })();
    return () => {
      alive = false;
      $<HTMLDialogElement>('#rules').close(); // a session that ends while they are open: not over the sign-in page
    };
  }, []);

  // The refresh: every 10 s, every 5 s while a server is made or deleted, every second while the person waits for
  // the form. Never while the tab is hidden, nor while the last one is not over.
  const started = !!view;
  // A link from one page to another (<a href="#support">), or the Back button after it: the address changed without the menu.
  const on = { sites: !!sites, ports: !!ports, support: !!support };
  useEffect(() => {
    if (!started) return;
    const follow = () => { go(firstView(on)); };
    addEventListener('hashchange', follow);
    return () => removeEventListener('hashchange', follow);
  }, [started, on.sites, on.ports, on.support]);
  useEffect(() => {
    if (!started) return;
    let alive = true;
    let tick = 0;
    let asking = false;
    const refresh = async () => {
      await get<Server[]>('/api/vms').then(setServers, () => {});
      await get<Account>('/api/account').then(setAccount, () => {});
      // An answer shows by itself, and the menu says so on every page. The page Support asks by itself.
      const { support, view } = now.current;
      if (alive && support && view?.at !== 'support') get<TicketList>('/api/tickets').then((list) => { if (alive) seenSupport(list); }, () => {});
    };
    const timer = setInterval(async () => {
      if (document.hidden || asking) return;
      tick += 1;
      const { account, servers, choosing, fresh } = now.current;
      const pending = account.asked || servers.some((v) => v.state === 'creating' || v.state === 'deleting');
      const form = !account.systems && !account.asked && (choosing || (fresh && !servers.length));
      if (tick % (form ? 1 : pending ? 5 : 10)) return;
      asking = true;
      try { await refresh(); } finally { asking = false; }
    }, 1_000);
    const young = setTimeout(() => setFresh(false), 60_000);
    return () => { alive = false; clearInterval(timer); clearTimeout(young); };
  }, [started]);

  // A server that is gone while it is open, such as one that is deleted: back to the servers.
  useEffect(() => {
    if (view?.at === 'server' && !servers.some((v) => v.vmid === view.vmid)) go(HOME);
  }, [servers]);

  const vm = page?.at === 'server' ? servers.find((v) => v.vmid === page.vmid) : undefined;
  return (
    <div id="app-view" className={menuOpen ? 'shell nav-open' : 'shell'}>
      <p id="site-notice" className="site-notice" role="status" hidden={!account.notice || account.notice === closed}>
        {account.notice}
        <button className="icon-btn" aria-label={t('Close')} onClick={() => setClosed(closedNotice(account.notice))}><Icon name="close" size={16} /></button>
      </p>
      {/* On a phone, choosing something in the menu closes it. */}
      <aside className="sidebar" onClick={(e) => { if ((e.target as Element).closest('.nav-item')) setMenuOpen(false); }}>
        <div className="side-top">
          <div className="brand"><Brand brand={brand} size={32} /><span className="tag">Beta</span></div>
          <button id="sidebar-toggle" className="icon-btn side-toggle" aria-label={t('Menu')} aria-expanded={menuOpen} aria-controls="side-nav" onClick={() => setMenuOpen(!menuOpen)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
          </button>
        </div>
        <div id="side-nav" className="side-nav">
          {/* TekitUp: one line for each service. What each holds is on its page, not in the menu. */}
          <h2 className="side-label">{t('Services')}</h2>
          <nav id="rack-actions" className="nav" aria-label={t('Services')}>
            {view && (
              <>
                <Entry id="nav-overview" icon="server" label={t('Servers')} count={servers.length} current={view.at === 'overview' || view.at === 'server'} open={() => go(HOME)} />
                <Entry id="nav-runners" icon="play" label={t('CI runners')} count={runners?.runners.length} current={view.at === 'runners'} open={() => go({ at: 'runners' })} />
                {sites && <Entry id="nav-sites" icon="globe" label={t('Websites')} count={sites.sites.length} current={view.at === 'sites'} open={() => go({ at: 'sites' })} />}
                {ports && <Entry id="nav-ports" icon="network" label={t('Ports')} count={ports.ports.length} current={view.at === 'ports'} open={() => go({ at: 'ports' })} />}
                {/* Not a service: where to ask us. The number is the answers to read, in red, or else the open requests. */}
                {support && (
                  <Entry
                    id="nav-support" icon="mail" label={t('Support')} current={view.at === 'support'} open={() => go({ at: 'support', ticket: null })}
                    count={unread(support) || support.tickets.filter((t) => t.state === 'open').length} alert={unread(support) ? t('Answers to read') : undefined}
                  />
                )}
              </>
            )}
          </nav>
          <div className="side-foot">
            <nav className="side-links" aria-label={t('Network tools')}>
              <a href="https://status.tekitup.net" target="_blank" rel="noopener">Status</a>
              <a href="https://weathermap.tekitup.net" target="_blank" rel="noopener">Weathermap</a>
              <a href="https://smokeping.tekitup.net" target="_blank" rel="noopener">Smokeping</a>
              <a href="https://lg.tekitup.net" target="_blank" rel="noopener">{t('Looking glass')}</a>
            </nav>
            <button id="nav-account" className="account-btn" title={t('Account and security')} onClick={() => go({ at: 'account' })}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="8.5" r="3.5" /><path d="M5 19.5c1-3.3 3.8-5 7-5s6 1.7 7 5" /></svg>
              <span id="account-email" className="account">{me.email}</span>
            </button>
            <button id="logout" className="link-btn" onClick={signOut}>{t('Sign out')}</button>
            <button id="theme" className="link-btn" onClick={() => { applyTheme(isDark() ? 'light' : 'dark'); setDark(isDark()); }}>
              {dark ? t('Switch to light theme') : t('Switch to dark theme')}
            </button>
            {/* TekitUp: the name of the other language, in that language. */}
            <button id="language" className="link-btn" lang={lang === 'fr' ? 'en' : 'fr'} onClick={() => setLang(lang === 'fr' ? 'en' : 'fr')}>{lang === 'fr' ? 'English' : 'Français'}</button>
            <button id="show-rules" className="link-btn" onClick={() => showRules(true)}>{t('Usage rules')}</button>
            <span id="panel-version" className="panel-version" hidden={!account.panelVersion}>{account.panelVersion ? t('Version {version}', { version: account.panelVersion }) : ''}</span>
          </div>
        </div>
      </aside>

      <main id="detail" className="main" aria-live="polite">
        {page?.at === 'overview' && (
          <Home
            servers={servers} account={account} busy={busy} choosing={choosing} fresh={fresh}
            open={(vmid) => go(serverView(vmid))} choose={() => setChoosing(true)} sent={sent}
          />
        )}
        {/* After a change, the page of a server asks for the list again, and for the account too with `account`. */}
        {vm && page?.at === 'server' && (
          <ServerPage
            vm={vm} visit={page.visit} me={me.email} sshKeys={account.sshKeys}
            reload={(account) => reload(vm.vmid, account)}
            home={async (account) => go(HOME, await reread(account))}
            reopen={async () => go(serverView(vm.vmid), await reread())}
            back={() => go(HOME)}
          />
        )}
        {page?.at === 'runners' && <Runners seen={setRunners} />}
        {page?.at === 'sites' && sites && <Sites servers={servers} known={sites} seen={setSites} />}
        {page?.at === 'ports' && ports && <Ports servers={servers} known={ports} seen={setPorts} />}
        {page?.at === 'support' && support && (
          <Support ticketId={page.ticket} servers={servers} known={support} open={(ticket) => go({ at: 'support', ticket })} seen={seenSupport} />
        )}
        {page?.at === 'account' && <AccountPage email={me.email} version={account.panelVersion} />}
      </main>
    </div>
  );
}
