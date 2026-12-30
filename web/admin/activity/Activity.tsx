// The activity log: who did what, newest first.
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { AuditLine } from '../../../src/admin/admin.types.ts';
import { get } from '../../shared/api.ts';
import { fail } from '../../shared/ui.js';
import { Head } from '../Head.tsx';
import { fresh, utc } from '../lists.ts';

const ACTION_LABELS: Record<string, string> = {
  login: 'Signed in',
  login_failed: 'Failed sign-in',
  power_start: 'Started server',
  power_shutdown: 'Shut down server',
  power_reboot: 'Restarted server',
  power_stop: 'Force stopped server',
  snapshot_create: 'Took snapshot',
  snapshot_rollback: 'Rolled back snapshot',
  snapshot_delete: 'Deleted snapshot',
  console_open: 'Opened console',
  admin_user_create: 'Added user',
  admin_user_delete: 'Deleted user',
  admin_password_reset: 'Reset password',
  admin_grant: 'Granted admin rights',
  admin_revoke: 'Removed admin rights',
  admin_vm_assign: 'Assigned server',
  admin_vm_unassign: 'Unassigned server',
  admin_vm_rename: 'Renamed server',
  admin_vm_suspend: 'Suspended server',
  admin_vm_unsuspend: 'Lifted suspension',
  rules_accepted: 'Accepted the usage rules',
  admin_login: 'Signed in to administration',
  admin_login_failed: 'Failed administration sign-in',
  admin_limits: 'Changed limits',
  admin_template_offer: 'Offered template',
  admin_template_withdraw: 'Withdrew template',
  server_create_started: 'Started creating server',
  server_created: 'Created server',
  server_create_failed: 'Server creation failed',
  server_delete_started: 'Started deleting server',
  server_deleted: 'Deleted server',
  vpn_device_add: 'Added VPN device',
  admin_power_start: 'Started server (admin)',
  admin_power_shutdown: 'Shut down server (admin)',
  admin_power_reboot: 'Restarted server (admin)',
  admin_power_stop: 'Force stopped server (admin)',
  admin_server_deleted: 'Deleted server (admin)',
  admin_user_delete_started: 'Started deleting customer',
  admin_user_delete_failed: 'Deleting customer failed',
  admin_invite_sent: 'Sent invitation',
  server_resized: 'Changed server size',
  server_reinstall_started: 'Started reinstalling server',
  server_expired: 'Server expired and was stopped',
  server_expired_deleted: 'Expired server deleted',
  server_expiry_extended: 'Extended server expiry',
  server_expiry_set: 'Set server expiry',
  server_expiry_removed: 'Removed server expiry',
  admin_expiry_rule: 'Changed customer expiry rule',
  admin_expiry_settings: 'Changed expiry settings',
  admin_expiry_run: 'Ran expiry check',
  admin_backup_settings: 'Changed backup settings',
  admin_backup_limit: 'Changed backup limit',
  admin_vm_size: 'Changed size of the next server',
  admin_vm_count: 'Changed number of servers',
  size_asked: 'Asked to change the size of a server',
  delete_asked: 'Asked to delete a server',
  runner_asked: 'Asked for a CI runner',
  site_added: 'Gave a server a website name',
  site_removed: 'Removed a website name',
  port_added: 'Took a public port for a server',
  ticket_opened: 'Opened a support request',
  ticket_closed: 'Closed a support request',
  admin_ticket_answered: 'Answered a support request',
  admin_ticket_closed: 'Closed a support request',
  admin_ticket_reopened: 'Opened a support request again',
  port_removed: 'Gave a public port back',
  admin_site_removed: 'Removed a website name',
  admin_port_removed: 'Removed a public port',
  runner_delete_asked: 'Asked to delete a CI runner',
  runner_made: 'CI runner made',
  runner_deleted: 'CI runner deleted',
  admin_students_added: 'Added to the list of members',
  admin_student_removed: 'Removed from the list of members',
  server_renamed: 'Renamed a server',
  backup_create: 'Started a backup',
  backup_created: 'Backup made',
  backup_failed: 'Backup failed',
  backup_delete: 'Deleted a backup',
  backup_restore_started: 'Started a restore',
  backup_restored: 'Restored a backup',
  backup_restore_failed: 'Restore failed',
  backup_schedule: 'Changed automatic backups',
  backup_file_download: 'Downloaded a file from a backup',
  admin_setup_check: 'Ran the setup check',
  admin_setup_check_settings: 'Changed setup check alerts',
  admin_appearance: 'Changed the color scheme',
  admin_notice: 'Changed the message for customers',
  link_ask: 'Asked to connect a server to another one',
  link_accept: 'Accepted to connect a server to another one',
  link_remove: 'Ended or refused the connection of two servers',
  admin_winupdates: 'Changed Windows update setting',
  winupdate_started: 'Started Windows updates',
  winupdate_finished: 'Windows updates finished',
  winupdate_failed: 'Windows updates failed',
  server_reinstalled: 'Reinstalled server',
  server_reinstall_failed: 'Reinstalling server failed',
  invite_accepted: 'Accepted invitation, password set',
  admin_email_settings: 'Changed email settings',
  admin_email_settings_removed: 'Removed email settings',
  admin_email_test: 'Sent test email',
  twofa_enabled: 'Turned on two-factor authentication',
  twofa_disabled: 'Turned off two-factor authentication',
  twofa_recovery_codes: 'Created new recovery codes',
  admin_twofa_require: 'Required two-factor authentication',
  admin_twofa_unrequire: 'Made two-factor authentication optional',
  admin_twofa_reset: 'Reset two-factor authentication',
  passkey_added: 'Added a passkey',
  passkey_removed: 'Removed a passkey',
  admin_passkeys_removed: 'Removed passkeys of a user',
  cli_twofa_reset: 'Reset two-factor authentication (command line)',
  sso_login_failed: 'Failed single sign-on',
  admin_sso_login_failed: 'Failed single sign-on (administration)',
  sso_account_linked: 'Linked account to single sign-on',
  sso_account_created: 'Account created by single sign-on',
  admin_sso_unlink: 'Unlinked account from single sign-on',
  tailscale_connect_started: 'Started connecting to Tailscale',
  tailscale_connected: 'Connected to Tailscale',
  tailscale_connect_failed: 'Tailscale connection failed',
  tailscale_disconnected: 'Disconnected from Tailscale',
  vpn_device_remove: 'Removed VPN device',
  admin_vpn_device_remove: 'Removed VPN device',
};

/** Who a line is about, and the few words that its detail adds to the action. */
function told(a: AuditLine) {
  let detail = '';
  let account: string | null = null; // TekitUp: of a deleted account, see cleanup.js
  try {
    const d = a.detail ? JSON.parse(a.detail) : null;
    const { account: gone = null, ...rest } = d ?? {};
    account = gone;
    // TekitUp: the lines that say whose a server, a runner, a name or a port was show all they hold.
    if (/^(server_deleted|runner_|site_|port_|admin_site_|admin_port_)/.test(a.action)) detail = Object.values(rest).join(' ');
    if (d?.email && (a.action.startsWith('admin_') || a.action.endsWith('login_failed'))) detail = d.email;
    if (d?.hostname) detail = d.hostname;
    if (d?.label && a.action.startsWith('admin_template')) detail = d.label;
    if (a.action === 'admin_notice' && d?.emailed !== undefined) detail = `sent by email to ${d.emailed} people`;
    if (d?.error) detail = d.error;
    if (d?.reason && a.action.includes('sso')) detail = d.reason;
    if (d?.passkey) detail = d.reason ? `passkey: ${d.reason}` : 'with a passkey';
  } catch { /* a detail that is not JSON adds nothing */ }
  return { who: a.email ?? account ?? '–', detail };
}

export function Activity() {
  const audit = useQuery({ queryKey: ['admin', 'audit'], queryFn: () => get<AuditLine[]>('/api/admin/audit?limit=200'), ...fresh });
  const [words, setWords] = useState('');
  useEffect(() => { if (audit.error) fail(audit.error); }, [audit.error]);
  if (!audit.data) return audit.isError ? null : <p className="muted">Loading…</p>;

  // What a line says, as it is on screen: the filter reads the person, the action, the server and the address.
  const lines = audit.data.map((a) => ({ a, ...told(a), what: ACTION_LABELS[a.action] ?? a.action }));
  const q = words.trim().toLowerCase();
  const rows = lines.filter((l) => !q || `${l.who} ${l.what} ${l.detail} ${l.a.vmid ?? ''} ${l.a.ip ?? ''}`.toLowerCase().includes(q));

  return (
    <>
      <Head title="Activity" line={<span id="audit-summary">The last {audit.data.length} events, newest first.</span>}>
        <input type="search" id="audit-filter" className="filter" placeholder="Filter by person, action, server or address" aria-label="Filter events" value={words} onChange={(e) => setWords(e.target.value)} />
        <button className="btn" data-refresh-audit="" onClick={() => audit.refetch()}>Refresh</button>
      </Head>
      <div className="table-wrap">
        <table className="table stack">
          <thead><tr><th>Time</th><th>Who</th><th>What</th><th>Server</th><th>IP address</th></tr></thead>
          <tbody id="audit-rows">
            {rows.length ? rows.map(({ a, who, what, detail }) => (
              <tr key={a.id} className={a.action.endsWith('_failed') ? 'row-warn' : undefined}>
                <td className="nowrap">{utc(a.createdAt).toLocaleString()}</td>
                <td>{who}</td>
                <td>{what}{detail && <>{' '}<span className="muted">{detail}</span></>}</td>
                <td className="mono">{a.vmid ?? ''}</td>
                <td className="mono muted">{a.ip ?? ''}</td>
              </tr>
            )) : <tr><td colSpan={5} className="muted">No event matches.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
