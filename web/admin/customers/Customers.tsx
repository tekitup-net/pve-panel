// The accounts: what each one uses, and one more behind "Add customer". A line opens the page of the account (Customer.tsx).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import type { AdminServer, AdminUser, DeletionPlan, StudentsAdded, UserCreated } from '../../../src/admin/admin.types.ts';
import { get, post } from '../../shared/api.ts';
import { api, confirmAction, fail, generatePassword, promptText, toast } from '../../shared/ui.js';
import { Icon } from '../../shared/Icon.tsx';
import { Head } from '../Head.tsx';
import { fresh, utc } from '../lists.ts';
import { Customer, Marks, quota, TwoFactor } from './Customer.tsx';
import { type Asked, Delete } from './Delete.tsx';
import { Dialog } from './Dialog.tsx';
import { Limits } from './Limits.tsx';
import { SignIn } from './SignIn.tsx';

export interface CustomersProps {
  /** The account whose page is open. null: the list. */
  id: number | null;
  /** The admin who looks at the page: they cannot delete themselves, nor stop being an admin. */
  me: number;
  /** The accounts as they are now: the menu counts those who are not members. */
  seenUsers(list: AdminUser[]): void;
  /** Opens the page Servers on the servers of this person. */
  showServers(email: string): void;
}

/** The account that was just added, said once above the list. password: only one that Generate wrote. */
interface Added { email: string; password: string | null; invited: boolean; inviteError: string | null }

const USERS = ['admin', 'users'];

export function Customers({ id, me, seenUsers, showServers }: CustomersProps) {
  const client = useQueryClient();
  const users = useQuery({
    queryKey: USERS,
    queryFn: () => get<AdminUser[]>('/api/admin/users'),
    ...fresh,
    // An account is deleted in the background: the list follows it until it is gone or it stopped.
    refetchInterval: (q) => (q.state.data?.some((u) => u.deleting && !u.deletionError) ? 3000 : false),
  });
  const email = useQuery({ queryKey: ['admin', 'settings', 'email'], queryFn: () => get<{ configured: boolean }>('/api/admin/settings/email'), ...fresh });
  const [added, setAdded] = useState<Added | null>(null);
  const [adding, setAdding] = useState(false);
  const [words, setWords] = useState('');
  const [sending, setSending] = useState<number | null>(null);
  const [limits, setLimits] = useState<AdminUser | null>(null);
  const [signIn, setSignIn] = useState<AdminUser | null>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  useEffect(() => { if (users.data) seenUsers(users.data); }, [users.data]);
  const error = users.error ?? email.error;
  useEffect(() => { if (error) fail(error); }, [error]);
  const open = id === null ? undefined : users.data?.find((u) => u.id === id);
  // An account that is gone while its page is open, such as one that was deleted: the list.
  useEffect(() => { if (id !== null && users.data && !open) location.replace('#customers'); }, [id, users.data, open]);
  // What was said once about a new account, with its password, is not said again on the way back.
  useEffect(() => { if (id !== null) setAdded(null); }, [id]);
  // A page that opens, and the list after it: as they are now. Not when the menu opens the list: it was just asked.
  const opening = useRef(true);
  useEffect(() => {
    if (!opening.current) users.refetch();
    opening.current = false;
  }, [id]);
  if (!users.data || !email.data) return error ? null : <p className="muted">Loading…</p>;

  const reload = () => users.refetch();
  // For what the answer of the API does not change: the list is not asked again.
  const change = (id: number, to: Partial<AdminUser>) => client.setQueryData<AdminUser[]>(USERS, (list) => list?.map((u) => (u.id === id ? { ...u, ...to } : u)));
  const patch = (u: AdminUser, body: object) => api(`/api/admin/users/${u.id}`, { method: 'PATCH', body });

  const resend = async (u: AdminUser) => {
    setSending(u.id);
    try {
      await post(`/api/admin/users/${u.id}/invite`);
      toast(`Invitation sent to ${u.email}. Earlier links no longer work.`);
      await reload();
    } catch (err) { fail(err); }
    setSending(null);
  };
  // TekitUp: the same list as the page Members.
  const approve = async (u: AdminUser) => {
    if (!await confirmAction(`Add ${u.email} to the list of members? They can then create servers.`, 'Approve')) return;
    try {
      const { told } = await post<StudentsAdded>('/api/admin/students', { emails: u.email, tell: true });
      change(u.id, { notListed: false });
      toast(`${u.email} is in the list of members${told ? ', and told by email' : ''}`);
    } catch (err) { fail(err); }
  };
  const reset = async (u: AdminUser) => {
    const password = await promptText(`New password for ${u.email}`, {
      value: generatePassword(),
      hint: 'At least 12 characters. A random password is filled in; copy it before saving.',
      okLabel: 'Reset password',
      minLength: 12,
    });
    if (!password) return;
    try {
      await patch(u, { password });
      toast(`Password reset for ${u.email}`);
    } catch (err) { fail(err); }
  };
  const toggleAdmin = async (u: AdminUser) => {
    const make = !u.isAdmin;
    const question = make ? `Make ${u.email} an administrator? They will be able to see and manage all customers and servers.` : `Remove administrator rights from ${u.email}?`;
    if (!await confirmAction(question, make ? 'Make admin' : 'Remove admin')) return;
    try {
      await patch(u, { isAdmin: make });
      change(u.id, { isAdmin: make });
      toast(make ? `${u.email} is now an administrator` : `${u.email} is now a customer`);
    } catch (err) { fail(err); }
  };
  const askDelete = async (user: AdminUser) => {
    try {
      const [plan, vms] = await Promise.all([
        get<DeletionPlan>(`/api/admin/users/${user.id}/deletion-plan`),
        get<AdminServer[]>('/api/admin/vms').catch((): AdminServer[] => []),
      ]);
      setAsked({ user, plan, names: new Map(vms.map((v) => [v.vmid, v.name])) });
    } catch (err) { fail(err); }
  };
  const copy = (password: string) => navigator.clipboard?.writeText(password)
    .then(() => toast('Password copied'))
    .catch(() => toast('Copy failed. Select the password and copy it manually.', 'error'));
  const dialogs = (
    <>
      <Limits user={limits} close={() => setLimits(null)} reload={reload} />
      <SignIn user={signIn} close={() => setSignIn(null)} reload={reload} />
      <Delete asked={asked} close={() => setAsked(null)} reload={reload} />
    </>
  );
  if (id !== null) {
    return open ? (
      <>
        <Customer
          user={open} self={open.id === me} canInvite={email.data.configured} sending={sending === open.id}
          approve={approve} resend={resend} reset={reset} toggleAdmin={toggleAdmin} askDelete={askDelete}
          limits={setLimits} signIn={setSignIn} showServers={showServers}
        />
        {dialogs}
      </>
    ) : null;
  }

  const dismiss = <button className="btn ghost" data-dismiss-note="" onClick={() => setAdded(null)}>Dismiss</button>;
  const q = words.trim().toLowerCase();
  const rows = users.data.filter((u) => u.email.toLowerCase().includes(q));
  return (
    <>
      <Head title="Customers" line={<span id="user-summary">{users.data.length} account{users.data.length === 1 ? '' : 's'}, {users.data.filter((u) => u.isAdmin).length} with administrator rights.</span>}>
        <input type="search" id="user-filter" className="filter" placeholder="Filter by email" aria-label="Filter customers" value={words} onChange={(e) => setWords(e.target.value)} />
        <button className="btn primary" data-add-user="" onClick={() => setAdding(true)}><Icon name="plus" /><span>Add customer</span></button>
      </Head>
      {added?.inviteError ? (
        <div className="notice warn" role="status">
          <p>Added <strong>{added.email}</strong>, but the invitation couldn't be sent:{' '}
            {added.inviteError}</p>
          <p className="small">Fix the email settings, then use <strong>Resend invitation</strong> on the page of the account.</p>
          <div className="row">{dismiss}</div>
        </div>
      ) : added?.invited ? (
        <div className="notice" role="status">
          <p>Added <strong>{added.email}</strong> and sent the invitation. The link is valid for 3 days.</p>
          <div className="row">{dismiss}</div>
        </div>
      ) : added && (
        <div className="notice" role="status">
          <p>Added <strong>{added.email}</strong>.
            {added.password && <> Their password is <span className="mono selectable">{added.password}</span>. Copy it now and send it securely; it won't be shown again.</>}</p>
          <div className="row">
            {added.password && <button className="btn" data-copy-password="" onClick={() => copy(added.password ?? '')}>Copy password</button>}
            {dismiss}
          </div>
        </div>
      )}
      <div className="table-wrap">
        <table className="table open-rows stack">
          <thead><tr><th>Email</th><th>Role</th><th className="wide-only">2FA</th><th className="wide-only">Servers</th><th className="wide-only">Quota used</th><th className="wide-only">Added</th><th><span className="sr-only">To do</span></th></tr></thead>
          <tbody id="user-rows">
            {rows.length ? rows.map((u) => (
              <tr key={u.id} data-user={u.id} onClick={(e) => { if (!(e.target as Element).closest('button')) location.hash = `#customers-${u.id}`; }}>
                <td>
                  <a href={`#customers-${u.id}`}>{u.email}</a>
                  {u.id === me && <> <span className="muted">(you)</span></>}
                  <Marks user={u} />
                </td>
                <td>{u.isAdmin ? 'Administrator' : 'Customer'}</td>
                <td className="wide-only"><TwoFactor user={u} /></td>
                <td className="wide-only">{u.servers ? <button className="linklike" data-show-servers={u.email} onClick={() => showServers(u.email)}>{u.servers}</button> : '0'}</td>
                <td className="small wide-only">{quota(u) ?? <span className="muted">–</span>}</td>
                <td className="muted wide-only">{utc(u.createdAt).toLocaleDateString()}</td>
                <td className="actions">
                  {u.deleting ? (u.deletionError ? <span className="pill pill-failed" title={u.deletionError}>Deletion failed</span> : <span className="pill pill-busy">Deleting…</span>)
                    : u.notListed && <button className="btn primary" data-approve="" onClick={() => approve(u)}>Approve</button>}
                </td>
              </tr>
            )) : <tr><td colSpan={7} className="muted">No customer matches.</td></tr>}
          </tbody>
        </table>
      </div>
      <Dialog id="add-user" open={adding} closed={() => setAdding(false)}>
        {adding && (
          <AddForm
            canInvite={email.data.configured}
            done={async (account) => {
              await users.refetch({ throwOnError: true });
              setAdded(account);
            }}
          />
        )}
      </Dialog>
      {dialogs}
    </>
  );
}

/** The form of the dialog "Add customer". It is made anew each time the dialog opens, and stays with what was typed when the panel refuses. */
function AddForm({ canInvite, done }: { canInvite: boolean; done(account: Added): Promise<void> }) {
  const [password, setPassword] = useState('');
  // The password that Generate wrote: shown as text, and said once more when the account is there.
  const [made, setMade] = useState('');
  const [invite, setInvite] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const dialog = e.currentTarget.closest('dialog');
    const form = new FormData(e.currentTarget);
    const email = String(form.get('email')).trim();
    setBusy(true);
    try {
      const r = await post<UserCreated>('/api/admin/users', {
        email, password: invite ? undefined : password, isAdmin: form.has('isAdmin'), requireTotp: form.has('requireTotp'), invite,
      });
      await done({ email, password: !invite && made === password ? password : null, invited: r.invited, inviteError: r.inviteError });
      dialog?.close();
    } catch (err) {
      fail(err);
      setBusy(false);
    }
  };
  return (
    <form id="user-form" className="limits-form" autoComplete="off" onSubmit={submit}>
      <h2 className="h2">Add a customer</h2>
      <label>Email <input name="email" type="email" required maxLength={254} autoFocus /></label>
      <label id="pw-field" hidden={invite}>Password{' '}
        <span className="with-button">
          <input
            name="password"
            type={made ? 'text' : 'password'}
            required={!invite}
            disabled={invite}
            minLength={12}
            maxLength={200}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button type="button" className="btn" data-generate="" onClick={() => { const pw = generatePassword(); setPassword(pw); setMade(pw); }}>Generate</button>
        </span>
      </label>
      <label className="check">
        <input type="checkbox" name="invite" disabled={!canInvite} checked={invite} onChange={(e) => setInvite(e.target.checked)} />
        <span>Send an invitation email
          <span className="muted">{canInvite ? 'They choose their own password with a link, valid 3 days.' : 'Set up email in Settings first.'}</span>
        </span>
      </label>
      <label className="check">
        <input type="checkbox" name="requireTotp" />
        <span>Require two-factor authentication <span className="muted">Set up at the first sign-in.</span></span>
      </label>
      <label className="check">
        <input type="checkbox" name="isAdmin" />
        <span>Administrator <span className="muted">Manages all customers and servers.</span></span>
      </label>
      <div className="row end">
        <button type="button" className="btn ghost" onClick={(e) => e.currentTarget.closest('dialog')?.close()}>Cancel</button>
        <button className="btn primary" disabled={busy}>Add customer</button>
      </div>
    </form>
  );
}
