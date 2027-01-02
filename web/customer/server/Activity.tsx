// What was done to a server, newest first: for its owner. The panel wrote it down as it happened (audit() in src/db.ts).
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { ServerEvent } from '../../../src/vms/detail.types.ts';
import { get } from '../../shared/api.ts';
import { t } from '../../shared/lang.ts';
import { fail } from '../../shared/ui.ts';
import { Events } from '../Events.tsx';

// By the name that audit() gave the action. One that has no words here is not shown.
const WORDS: Record<string, string> = {
  power_start: t('Server started'), power_shutdown: t('Server shut down'), power_reboot: t('Server restarted'), power_stop: t('Server stopped'),
  admin_power_start: t('Server started'), admin_power_shutdown: t('Server shut down'), admin_power_reboot: t('Server restarted'), admin_power_stop: t('Server stopped'),
  snapshot_create: t('Snapshot taken'), snapshot_rollback: t('Rolled back to snapshot'), snapshot_delete: t('Snapshot deleted'),
  rescue_asked: t('Rescue mode started'),
  rescue_left: t('Rescue mode ended'),
  console_open: t('Console opened'), server_renamed: t('Renamed'), admin_vm_rename: t('Renamed'),
  reinstall_asked: t('Reinstall asked'), size_asked: t('New size asked'), delete_asked: t('Deletion asked'),
  share_add: t('Shared with'), share_remove: t('No longer shared with'),
  link_ask: t('Connection asked with server'), link_accept: t('Connected to server'), link_remove: t('Disconnected from server'),
  site_added: t('Website added'), site_removed: t('Website removed'), admin_site_removed: t('Website removed'),
  port_added: t('Port added'), port_removed: t('Port removed'), admin_port_removed: t('Port removed'),
  admin_vm_assign: t('Server given to you'), admin_vm_suspend: t('Suspended'), admin_vm_unsuspend: t('Suspension lifted'),
};

export function Activity({ vmid }: { vmid: number }) {
  const events = useQuery({ queryKey: ['activity', vmid], queryFn: () => get<ServerEvent[]>(`/api/vms/${vmid}/activity`), refetchOnWindowFocus: false });
  useEffect(() => { if (events.error) fail(events.error); }, [events.error]);
  if (!events.data) return <p className="muted">{t('Loading…')}</p>;
  return (
    <>
      <div className="section-head"><h2>{t('Activity')}</h2></div>
      <Events
        id="server-activity"
        lines={events.data.filter((e) => WORDS[e.action]).map((e) => ({
          what: WORDS[e.action], note: e.note, at: e.at,
          by: e.who === 'you' ? t('You') : e.who === 'us' ? t('An administrator') : e.email ?? '',
        }))}
      />
    </>
  );
}
