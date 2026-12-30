// The page of one account: what it uses, its limits, how it signs in, and what an admin may do with it.
import type { AdminUser } from '../../../src/admin/admin.types.ts';
import { Back } from '../Head.tsx';
import { utc } from '../lists.ts';
import { gb } from './Limits.tsx';

/** What an account is, beyond its role. In the list and on its page. */
export function Marks({ user: u }: { user: AdminUser }) {
  return (
    <>
      {u.notListed && <> <span className="tag warn" title="They signed in and are not in the list of members: no server">not in the list</span></>}
      {u.ssoLinked && <> <span className="tag" title="Linked to single sign-on">SSO</span></>}
      {u.passkeyCount > 0 && <> <span className="tag" title={`${u.passkeyCount} passkey${u.passkeyCount > 1 ? 's' : ''}`}>Passkey</span></>}
      {u.invite?.status === 'pending' ? <> <span className="tag" title={`Link valid until ${new Date(u.invite.expires).toLocaleString()}`}>Invitation pending</span></>
        : u.invite?.status === 'expired' ? <> <span className="tag warn">Invitation expired</span></>
          : u.invite?.status === 'sent' && <> <span className="tag">Invited</span></>}
    </>
  );
}

/** Where the second factor of an account stands. */
export function TwoFactor({ user: u }: { user: AdminUser }) {
  return u.totpEnabled ? <><span className="pill pill-running">On</span>{u.totpRequired && <> <span className="muted small">required</span></>}</>
    : u.totpRequired ? <span className="pill pill-busy" title="Set up at the next sign-in">Required</span>
      : <span className="pill">Off</span>;
}

/** What the servers of a person take of their quota. null: an administrator without a server, who has no quota to speak of. */
export const quota = (u: AdminUser) => (u.isAdmin && !u.servers ? null
  : `${u.usage?.cores ?? 0}/${u.maxCores} cores, ${+((u.usage?.memoryMb ?? 0) / 1024).toFixed(1)}/${gb(u.maxMemoryMb)}, ${u.usage?.diskGb ?? 0}/${u.maxDiskGb} GB disk`);

interface CustomerProps {
  user: AdminUser;
  /** The admin who looks at the page: they cannot delete themselves, nor stop being an admin. */
  self: boolean;
  /** The panel can send email: an invitation can be sent again. sending: it is being sent. */
  canInvite: boolean;
  sending: boolean;
  approve(u: AdminUser): void;
  resend(u: AdminUser): void;
  reset(u: AdminUser): void;
  toggleAdmin(u: AdminUser): void;
  askDelete(u: AdminUser): void;
  limits(u: AdminUser): void;
  signIn(u: AdminUser): void;
  showServers(email: string): void;
}

export function Customer({ user: u, self, canInvite, sending, approve, resend, reset, toggleAdmin, askDelete, limits, signIn, showServers }: CustomerProps) {
  return (
    <div data-customer={u.id}>
      <Back to="customers" label="Customers" />
      <div className="detail-head">
        <div>
          <h1>{u.email}</h1>
          <p className="muted plan-line fact-line">
            <span>{u.isAdmin ? 'Administrator' : 'Customer'}{self && ' (you)'} · added {utc(u.createdAt).toLocaleDateString()}</span>
            <Marks user={u} />
          </p>
        </div>
        {u.notListed && !u.deleting && <button className="btn primary" data-approve="" onClick={() => approve(u)}>Approve</button>}
      </div>
      {u.deleting ? (
        u.deletionError ? (
          <div className="notice warn" role="status">
            <p><strong>Deleting stopped.</strong> {u.deletionError}</p>
            <div className="row"><button className="btn danger" data-delete-user="" onClick={() => askDelete(u)}>Retry</button></div>
          </div>
        ) : <p><span className="pill pill-busy">Deleting…</span></p>
      ) : (
        <dl className="set-list">
          <div>
            <dt>Servers</dt>
            <dd className="row">
              <span data-fact="servers">{u.servers}{quota(u) && u.servers > 0 && <span className="muted"> · {quota(u)}</span>}</span>
              {u.servers > 0 && <button className="btn" data-show-servers={u.email} onClick={() => showServers(u.email)}>Show servers</button>}
            </dd>
          </div>
          <div>
            <dt>Limits</dt>
            <dd className="row">
              <span data-fact="limits">{u.maxCores} cores, {gb(u.maxMemoryMb)}, {u.maxDiskGb} GB disk · {u.maxRunners} CI runner{u.maxRunners === 1 ? '' : 's'}</span>
              <button className="btn" data-limits="" onClick={() => limits(u)}>Change</button>
            </dd>
          </div>
          <div>
            <dt>Sign-in</dt>
            <dd className="row">
              <span data-fact="twofa">Two-factor authentication <TwoFactor user={u} /></span>
              <button className="btn" data-twofa="" onClick={() => signIn(u)}>Change</button>
            </dd>
          </div>
          <div>
            <dt>Password</dt>
            <dd className="row">
              <button className="btn" data-reset="" onClick={() => reset(u)}>Reset password</button>
              {u.invite && canInvite && <button className="btn" data-resend-invite="" disabled={sending} onClick={() => resend(u)}>Resend invitation</button>}
            </dd>
          </div>
          {!self && (
            <div>
              <dt>Role</dt>
              <dd className="row">
                <span data-fact="role">{u.isAdmin ? 'Administrator' : 'Customer'}</span>
                <button className="btn" data-toggle-admin="" onClick={() => toggleAdmin(u)}>{u.isAdmin ? 'Remove admin' : 'Make admin'}</button>
              </dd>
            </div>
          )}
          {!self && (
            <div>
              <dt>Deletion</dt>
              <dd className="row"><button className="btn danger" data-delete-user="" onClick={() => askDelete(u)}>Delete customer</button></dd>
            </div>
          )}
        </dl>
      )}
    </div>
  );
}
