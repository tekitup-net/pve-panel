// The administration: its sign-in, the top bar, the tabs with their numbers, and the page of the tab that is open.
import { useEffect, useState } from 'react';
import type { AboutInfo, AdminUser } from '../../src/admin/admin.types.ts';
import type { Me } from '../../src/auth/auth.types.ts';
import type { AdminTicket } from '../../src/tickets/tickets.types.ts';
import { get, post } from '../shared/api.ts';
import { client } from '../shared/client.ts';
import { Icon } from '../shared/Icon.tsx';
import { applyBrand, brandMark } from '../shared/icons.js';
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

const TABS = [
  ['servers', 'Servers', 'server'], ['users', 'Customers', 'users'], ['members', 'Members', 'check'], ['gateway', 'Gateway', 'network'], ['tickets', 'Tickets', 'mail'],
  ['activity', 'Activity', 'pulse'], ['account', 'Your account', 'user'], ['settings', 'Settings', 'gear'], ['about', 'About', 'info'],
] as const;
type Tab = (typeof TABS)[number][0];

const brand = applyBrand('Administration');

export function App() {
  // visit counts the times the sign-in was shown: each one starts again from the email and the password. 0: nobody is known yet.
  const [{ me, visit }, setWho] = useState<{ me: Me | null; visit: number }>({ me: null, visit: 0 });
  const [product, setProduct] = useState('');
  // Drawn once: icons.js itself swaps what [data-brand-mark] holds for the logo of the branding folder.
  const [mark] = useState(() => brandMark(28));
  const [about, setAbout] = useState<AboutInfo | null>(null);
  const [tab, setTab] = useState<Tab>('servers');
  // opened counts the clicks on a tab, shown is the click whose page may show: a click on the open tab starts its page again.
  const [opened, setOpened] = useState(0);
  const [shown, setShown] = useState(0);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [tickets, setTickets] = useState<AdminTicket[]>([]);
  // What the admin typed in a filter stays for the next time the tab opens.
  const [filter, setFilter] = useState('');
  const [memberFilter, setMemberFilter] = useState('');
  const [gatewayFilter, setGatewayFilter] = useState('');

  // A call while the sign-in is open changes nothing: a request that fails late must not empty what somebody types.
  const showLogin = () => {
    client.clear(); // the next admin must not see the passkeys and the second factor of the last one
    setWho((now) => (now.me || !now.visit ? { me: null, visit: now.visit + 1 } : now));
  };
  const open = (next: Tab) => { setTab(next); setOpened((n) => n + 1); };
  const start = (account: Me) => {
    setWho((now) => ({ ...now, me: account }));
    setOpened((n) => n + 1);
    get<AboutInfo>('/api/admin/about').then(setAbout, () => {});
  };
  const signOut = async () => {
    await post('/api/auth/logout').catch(() => {});
    showLogin();
  };

  useEffect(() => {
    brand.then(setProduct);
    setUnauthorizedHandler(showLogin);
    get<Me>('/api/auth/me').then(start, showLogin);
  }, []);

  // On every tab: the number that waits. The page comes after the answer: Tickets has its list at once.
  useEffect(() => {
    if (!opened) return;
    let last = true;
    get<AdminTicket[]>('/api/admin/tickets').then(setTickets, () => {}).then(() => { if (last) setShown(opened); });
    return () => { last = false; };
  }, [opened]);

  const page = (who: Me) => {
    switch (tab) {
      case 'servers': return <Servers filter={filter} keepFilter={setFilter} seenUsers={setUsers} />;
      case 'users': return <Customers me={who.id} seenUsers={setUsers} showServers={(email) => { setFilter(email); open('servers'); }} />;
      case 'members': return <Members filter={memberFilter} keepFilter={setMemberFilter} />;
      case 'gateway': return <Gateway filter={gatewayFilter} keepFilter={setGatewayFilter} />;
      case 'tickets': return <Tickets known={tickets} seen={setTickets} />;
      case 'activity': return <Activity />;
      case 'account': return <Account email={who.email} />;
      case 'settings': return <Settings me={who.email} />;
      case 'about': return <About onAbout={setAbout} />;
    }
  };

  // TekitUp: the people who signed in and are not in the list of students of provision-fr-mlh1.
  const notListed = users.filter((u) => u.notListed).length;
  // TekitUp: the support requests whose last message is not ours.
  const waiting = tickets.filter((t) => t.state === 'open' && !t.answered).length;
  const newer = about?.update.updateAvailable ? about.update.latest : null;
  return (
    <>
      <main id="login-view" className="login admin-login" hidden={!!me || !visit}>
        <div id="signin">{visit > 0 && <SignIn portal="admin" brand={brand} visit={visit} onSignedIn={start} />}</div>
      </main>
      <div id="app-view" className="shell admin-shell" hidden={!me}>
        <header className="topbar">
          <span className="brand"><span data-brand-mark="" dangerouslySetInnerHTML={{ __html: mark }} /><span data-brand="">{product}</span></span>
          <span className="admin-badge">Administration</span>
          <button
            id="version-badge"
            className={newer ? 'version-badge has-update' : 'version-badge'}
            hidden={!about}
            title={newer ? `Version ${newer.version} is available` : 'About this version'}
            onClick={() => open('about')}
          >
            {about && `v${about.version}`}
          </button>
          <span className="spacer" />
          <span id="account-email" className="muted">{me?.email}</span>
          <button id="logout" className="btn ghost" onClick={signOut}>Sign out</button>
        </header>
        <main id="admin-view" className="admin">
          {me && (
            <div className="admin-inner">
              <h1>Administration</h1>
              <div className="tabs" role="tablist">
                {TABS.map(([id, label, icon]) => (
                  <button key={id} className="tab" role="tab" data-admin-tab={id} aria-selected={tab === id} onClick={() => open(id)}>
                    <Icon name={icon} size={16} /><span>{label}</span>
                    {id === 'users' && notListed > 0 && <> <span className="tab-count" title="Not in the list of students">{notListed}</span></>}
                    {id === 'tickets' && waiting > 0 && <> <span className="tab-count" title="Waiting for an answer">{waiting}</span></>}
                  </button>
                ))}
              </div>
              <section id="admin-body">{shown === opened ? page(me) : <p className="muted">Loading…</p>}</section>
            </div>
          )}
        </main>
      </div>
    </>
  );
}
