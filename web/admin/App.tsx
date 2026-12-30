// The administration: its sign-in, the menu with its numbers, and the page that the address names.
import { useEffect, useRef, useState } from 'react';
import type { AboutInfo, AdminUser } from '../../src/admin/admin.types.ts';
import type { Me } from '../../src/auth/auth.types.ts';
import type { AdminTicket } from '../../src/tickets/tickets.types.ts';
import { get, post } from '../shared/api.ts';
import { Brand } from '../shared/Brand.tsx';
import { client } from '../shared/client.ts';
import { Entry } from '../shared/Entry.tsx';
import { Icon } from '../shared/Icon.tsx';
import { applyBrand, applyTheme, isDark } from '../shared/icons.js';
import { SignIn } from '../shared/signin/SignIn.tsx';
import { setUnauthorizedHandler } from '../shared/ui.js';
import { About } from './about/About.tsx';
import { Account } from './account/Account.tsx';
import { Activity } from './activity/Activity.tsx';
import { Customers } from './customers/Customers.tsx';
import { Gateway } from './gateway/Gateway.tsx';
import { Members } from './members/Members.tsx';
import { Servers } from './servers/Servers.tsx';
import { Settings } from './settings/Settings.tsx';
import { Tickets } from './tickets/Tickets.tsx';

const MENU = [
  ['servers', 'Servers', 'server'], ['customers', 'Customers', 'users'], ['members', 'Members', 'check'], ['gateway', 'Gateway', 'network'],
  ['tickets', 'Tickets', 'mail'], ['activity', 'Activity', 'pulse'], ['settings', 'Settings', 'gear'],
] as const;
type At = (typeof MENU)[number][0] | 'account' | 'about';
/** What the address names: a page, and for some the server, the account or the request that is open in it. */
interface View { at: At; id: number | null }

const HOME: View = { at: 'servers', id: null };
const addressOf = (view: View) => `#${view.at}${view.id ? `-${view.id}` : ''}`;
function viewOf(hash: string): View {
  const [, at, id] = /^#([a-z]+)(?:-(\d+))?$/.exec(hash) ?? [];
  return at === 'account' || at === 'about' || MENU.some(([page]) => page === at) ? { at: at as At, id: Number(id) || null } : HOME;
}

const brand = applyBrand('Administration');

export function App() {
  // visit counts the times the sign-in was shown: each one starts again from the email and the password. 0: nobody is known yet.
  const [{ me, visit }, setWho] = useState<{ me: Me | null; visit: number }>({ me: null, visit: 0 });
  const [about, setAbout] = useState<AboutInfo | null>(null);
  const [view, setView] = useState(() => viewOf(location.hash));
  // opened counts the times a page was asked for, shown is the one whose page may show: the menu on the open page starts it again.
  const [opened, setOpened] = useState(0);
  const [shown, setShown] = useState(0);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [tickets, setTickets] = useState<AdminTicket[]>([]);
  // What the admin typed in a filter stays for the next time the page opens.
  const [filter, setFilter] = useState('');
  const [memberFilter, setMemberFilter] = useState('');
  const [gatewayFilter, setGatewayFilter] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [dark, setDark] = useState(isDark);
  const now = useRef(view);
  now.current = view;

  // A call while the sign-in is open changes nothing: a request that fails late must not empty what somebody types.
  const showLogin = () => {
    client.clear(); // the next admin must not see the passkeys and the second factor of the last one
    setWho((was) => (was.me || !was.visit ? { me: null, visit: was.visit + 1 } : was));
  };
  // The menu. Every change of page goes through the address, so the Back button of the browser works.
  const go = (at: At) => {
    if (at === now.current.at) setOpened((n) => n + 1);
    if (addressOf({ at, id: null }) !== location.hash) location.hash = addressOf({ at, id: null });
  };
  const start = (account: Me) => {
    setWho((was) => ({ ...was, me: account }));
    setOpened((n) => n + 1);
    get<AboutInfo>('/api/admin/about').then(setAbout, () => {});
  };
  const signOut = async () => {
    await post('/api/auth/logout').catch(() => {});
    history.replaceState(null, '', location.pathname); // the next admin starts from the first page
    setView(HOME);
    showLogin();
  };

  useEffect(() => {
    setUnauthorizedHandler(showLogin);
    get<Me>('/api/auth/me').then(start, showLogin);
    // The menu, a line of a list, a link, the Back button. Another page is asked again; inside a page, its list is there already.
    const follow = () => {
      const next = viewOf(location.hash);
      if (next.at !== now.current.at) setOpened((n) => n + 1);
      setView(next);
    };
    addEventListener('hashchange', follow);
    return () => removeEventListener('hashchange', follow);
  }, []);

  // On every page: the number that waits. The page comes after the answer: Tickets has its list at once.
  useEffect(() => {
    if (!opened) return;
    let last = true;
    get<AdminTicket[]>('/api/admin/tickets').then(setTickets, () => {}).then(() => { if (last) setShown(opened); });
    return () => { last = false; };
  }, [opened]);

  const page = (who: Me) => {
    switch (view.at) {
      case 'servers': return <Servers id={view.id} filter={filter} keepFilter={setFilter} seenUsers={setUsers} />;
      case 'customers': return <Customers id={view.id} me={who.id} seenUsers={setUsers} showServers={(email) => { setFilter(email); location.hash = '#servers'; }} />;
      case 'members': return <Members filter={memberFilter} keepFilter={setMemberFilter} />;
      case 'gateway': return <Gateway filter={gatewayFilter} keepFilter={setGatewayFilter} />;
      case 'tickets': return <Tickets id={view.id} known={tickets} seen={setTickets} />;
      case 'activity': return <Activity />;
      case 'account': return <Account email={who.email} />;
      case 'settings': return <Settings me={who.email} />;
      case 'about': return <About onAbout={setAbout} />;
    }
  };

  // TekitUp: the people who signed in and are not in the list of members of provision-fr-mlh1.
  const notListed = users.filter((u) => u.notListed).length;
  // TekitUp: the support requests whose last message is not ours.
  const waiting = tickets.filter((t) => t.state === 'open' && !t.answered).length;
  const number = (at: At) => (at === 'customers' && notListed ? { count: notListed, alert: 'Not in the list of members' }
    : at === 'tickets' && waiting ? { count: waiting, alert: 'Waiting for an answer' } : {});
  const newer = about?.update.updateAvailable ? about.update.latest : null;
  return (
    <>
      <main id="login-view" className="login admin-login" hidden={!!me || !visit}>
        <div id="signin">{visit > 0 && <SignIn portal="admin" brand={brand} visit={visit} onSignedIn={start} />}</div>
      </main>
      <div id="app-view" className={menuOpen ? 'shell nav-open' : 'shell'} hidden={!me}>
        {/* On a phone, choosing something in the menu closes it. */}
        <aside className="sidebar" onClick={(e) => { if ((e.target as Element).closest('.nav-item, .side-foot button')) setMenuOpen(false); }}>
          <div className="side-top">
            <div className="brand"><Brand brand={brand} size={32} /><span className="tag">Admin</span></div>
            <button id="sidebar-toggle" className="icon-btn side-toggle" aria-label="Menu" aria-expanded={menuOpen} aria-controls="side-nav" onClick={() => setMenuOpen(!menuOpen)}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
            </button>
          </div>
          <div id="side-nav" className="side-nav">
            <h2 className="side-label">Manage</h2>
            <nav className="nav" aria-label="Administration">
              {me && MENU.map(([at, label, icon]) => <Entry key={at} id={`nav-${at}`} icon={icon} label={label} current={view.at === at} open={() => go(at)} {...number(at)} />)}
            </nav>
            <div className="side-foot">
              <button id="nav-account" className="account-btn" title="Your account" aria-current={view.at === 'account'} onClick={() => go('account')}>
                <Icon name="user" size={16} /><span id="account-email" className="account">{me?.email}</span>
              </button>
              <button id="logout" className="link-btn" onClick={signOut}>Sign out</button>
              <button id="theme" className="link-btn" onClick={() => { applyTheme(isDark() ? 'light' : 'dark'); setDark(isDark()); }}>
                {dark ? 'Switch to light theme' : 'Switch to dark theme'}
              </button>
              <button
                id="nav-about"
                className={newer ? 'link-btn panel-version has-update' : 'link-btn panel-version'}
                hidden={!about}
                title={newer ? `Version ${newer.version} is available` : 'About this version'}
                aria-current={view.at === 'about'}
                onClick={() => go('about')}
              >
                {about && `Version ${about.version}`}
              </button>
            </div>
          </div>
        </aside>
        <main id="admin-view" className="main">
          {me && <section id="admin-body" className="detail-inner">{shown === opened ? page(me) : <p className="muted">Loading…</p>}</section>}
        </main>
      </div>
    </>
  );
}
