// The accounts: add one, see what each one uses, and what an admin may do with it.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, Fragment, useEffect, useState } from 'react';
import type { AdminServer, AdminUser, DeletionPlan, UserCreated } from '../../../src/admin/admin.types.ts';
import { get, post } from '../../shared/api.ts';
import { api, confirmAction, fail, generatePassword, promptText, toast } from '../../shared/ui.js';
import { fresh, utc } from '../lists.ts';
import { type Asked, Delete } from './Delete.tsx';
import { gb, Limits } from './Limits.tsx';
import { SignIn } from './SignIn.tsx';

export interface CustomersProps {
  /** The admin who looks at the page: they cannot delete themselves, nor stop being an admin. */
  me: number;
  /** The accounts as they are now: the tab counts those who are not members. */
  seenUsers(list: AdminUser[]): void;
  /** Opens the tab Servers on the servers of this person. */
  showServers(email: string): void;
}

/** The account that was just added, said once above the list. password: only one that Generate wrote. */
interface Added { email: string; password: string | null; invited: boolean; inviteError: string | null }

const USERS = ['admin', 'users'];

export function Customers({ me, seenUsers, showServers }: CustomersProps) {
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
  const [forms, setForms] = useState(0);
  const [sending, setSending] = useState<number | null>(null);
  const [limits, setLimits] = useState<AdminUser | null>(null);
  const [signIn, setSignIn] = useState<AdminUser | null>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  useEffect(() => { if (users.data) seenUsers(users.data); }, [users.data]);
  const error = users.error ?? email.error;
  useEffect(() => { if (error) fail(error); }, [error]);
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
  // TekitUp: the same list as the Members tab.
  const approve = async (u: AdminUser) => {
    if (!await confirmAction(`Add ${u.email} to the list of members? They can then create servers.`, 'Approve')) return;
    try {
      await post('/api/admin/students', { emails: u.email });
      change(u.id, { notListed: false });
      toast(`${u.email} is in the list of members`);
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
  const dismiss = <button className="btn ghost" data-dismiss-note="" onClick={() => setAdded(null)}>Dismiss</button>;

  return (
    <>
      <h2 className="h2">Add a customer</h2>
      <AddForm
        key={forms}
        canInvite={email.data.configured}
        done={async (account) => {
          await users.refetch({ throwOnError: true });
          setAdded(account);
          setForms((n) => n + 1);
        }}
      />
      {added?.inviteError ? (
        <div className="notice warn" role="status">
          <p>Added <strong>{added.email}</strong>, but the invitation couldn't be sent:{' '}
            {added.inviteError}</p>
          <p className="small">Fix the email settings, then use <strong>Resend invitation</strong> in the list below.</p>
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

      <h2 className="h2">Customers</h2>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Email</th><th>Role</th><th>2FA</th><th>Servers</th><th>Quota used</th><th>Added</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {users.data.map((u) => {
              const self = u.id === me;
              return (
                <Fragment key={u.id}>
                  <tr data-user={u.id}>
                    <td>
                      {u.email}
                      {self && <> <span className="muted">(you)</span></>}
                      {u.notListed && <> <span className="tag warn" title="They signed in and are not in the list of members: no server">not in the list</span></>}
                      {u.ssoLinked && <> <span className="tag" title="Linked to single sign-on">SSO</span></>}
                      {u.passkeyCount > 0 && <> <span className="tag" title={`${u.passkeyCount} passkey${u.passkeyCount > 1 ? 's' : ''}`}>Passkey</span></>}
                      {u.invite?.status === 'pending' ? <> <span className="tag" title={`Link valid until ${new Date(u.invite.expires).toLocaleString()}`}>Invitation pending</span></>
                        : u.invite?.status === 'expired' ? <> <span className="tag warn">Invitation expired</span></>
                          : u.invite?.status === 'sent' && <> <span className="tag">Invited</span></>}
                    </td>
                    <td>{u.isAdmin ? 'Administrator' : 'Customer'}</td>
                    <td>{u.totpEnabled ? <><span className="pill pill-running">On</span>{u.totpRequired && <> <span className="muted small">required</span></>}</>
                      : u.totpRequired ? <span className="pill pill-busy" title="Set up at the next sign-in">Required</span>
                        : <span className="pill">Off</span>}</td>
                    <td>{u.servers ? <button className="linklike" data-show-servers={u.email} onClick={() => showServers(u.email)}>{u.servers}</button> : '0'}</td>
                    <td className="small">{u.isAdmin && !u.servers ? <span className="muted">–</span>
                      : `${u.usage?.cores ?? 0}/${u.maxCores} cores, ${+((u.usage?.memoryMb ?? 0) / 1024).toFixed(1)}/${gb(u.maxMemoryMb)}, ${u.usage?.diskGb ?? 0}/${u.maxDiskGb} GB disk`}</td>
                    <td className="muted">{utc(u.createdAt).toLocaleDateString()}</td>
                    <td className="actions">
                      {u.deleting ? (u.deletionError ? (
                        <>
                          <span className="pill pill-failed" title={u.deletionError}>Deletion failed</span>{' '}
                          <button className="btn danger" data-delete-user="" onClick={() => askDelete(u)}>Retry</button>
                        </>
                      ) : <span className="pill pill-busy">Deleting…</span>) : (
                        <>
                          {u.invite && email.data.configured && <><button className="btn" data-resend-invite="" disabled={sending === u.id} onClick={() => resend(u)}>Resend invitation</button>{' '}</>}
                          {u.notListed && <><button className="btn primary" data-approve="" onClick={() => approve(u)}>Approve</button>{' '}</>}
                          <button className="btn" data-limits="" onClick={() => setLimits(u)}>Limits</button>{' '}
                          <button className="btn" data-twofa="" onClick={() => setSignIn(u)}>Sign-in</button>{' '}
                          <button className="btn" data-reset="" onClick={() => reset(u)}>Reset password</button>
                          {!self && <> <button className="btn" data-toggle-admin="" onClick={() => toggleAdmin(u)}>{u.isAdmin ? 'Remove admin' : 'Make admin'}</button></>}
                          {!self && <> <button className="btn danger" data-delete-user="" onClick={() => askDelete(u)}>Delete</button></>}
                        </>
                      )}
                    </td>
                  </tr>
                  {u.deleting && u.deletionError && <tr className="row-warn"><td colSpan={7} className="small">Deleting {u.email} stopped: {u.deletionError}</td></tr>}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <Limits user={limits} close={() => setLimits(null)} reload={reload} />
      <SignIn user={signIn} close={() => setSignIn(null)} reload={reload} />
      <Delete asked={asked} close={() => setAsked(null)} reload={reload} />
    </>
  );
}

/** The form above the list. It is made anew after each account, so it is empty again. */
function AddForm({ canInvite, done }: { canInvite: boolean; done(account: Added): Promise<void> }) {
  const [password, setPassword] = useState('');
  // The password that Generate wrote: shown as text, and said once more when the account is there.
  const [made, setMade] = useState('');
  const [invite, setInvite] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const email = String(form.get('email')).trim();
    setBusy(true);
    try {
      const r = await post<UserCreated>('/api/admin/users', {
        email, password: invite ? undefined : password, isAdmin: form.has('isAdmin'), requireTotp: form.has('requireTotp'), invite,
      });
      await done({ email, password: !invite && made === password ? password : null, invited: r.invited, inviteError: r.inviteError });
    } catch (err) {
      fail(err);
      setBusy(false);
    }
  };
  return (
    <form id="user-form" className="user-form" autoComplete="off" onSubmit={submit}>
      <label>Email <input name="email" type="email" required maxLength={254} /></label>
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
      <button className="btn primary" disabled={busy}>Add customer</button>
      <label className="check">
        <input type="checkbox" name="isAdmin" />
        <span>Administrator <span className="muted">Can open this area and manage all customers and servers.</span></span>
      </label>
      <label className="check">
        <input type="checkbox" name="invite" disabled={!canInvite} checked={invite} onChange={(e) => setInvite(e.target.checked)} />
        <span>Send an invitation email
          <span className="muted">{canInvite
            ? 'The user gets an email with the panel address and a personal link to set their own password (valid 3 days). No password needed here.'
            : 'Set up email in the Settings tab to invite users by email.'}</span>
        </span>
      </label>
      <label className="check">
        <input type="checkbox" name="requireTotp" />
        <span>Require two-factor authentication <span className="muted">The user sets up an authenticator app at the first sign-in, before they can do anything else.</span></span>
      </label>
    </form>
  );
}
