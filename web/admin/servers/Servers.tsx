// Every machine of the cluster: whose it is, the name that its owner sees, and what an admin may do to it.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import type { AdminServer, AdminUser, Assigned, TaskState } from '../../../src/admin/admin.types.ts';
import { get, post } from '../../shared/api.ts';
import { Icon } from '../../shared/Icon.tsx';
import { api, confirmAction, fail, promptText, toast } from '../../shared/ui.js';
import { fresh } from '../lists.ts';

export interface ServersProps {
  /** What the filter holds: the administration keeps it while another tab is open, and puts there the customer whose servers were asked for. */
  filter: string;
  keepFilter(words: string): void;
  /** The accounts as they are now: the tab Customers counts those who are not members. */
  seenUsers(list: AdminUser[]): void;
}

const VMS = ['admin', 'vms'];
const POWER = {
  start: ['Starting', 'started'], shutdown: ['Shutting down', 'shut down'], reboot: ['Restarting', 'restarted'], stop: ['Stopping', 'stopped'],
} as const;
type Action = keyof typeof POWER | 'suspend' | 'delete';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Up to 90 seconds for a task of Proxmox. null: it is still running. */
async function waitForTask(upid: string | null) {
  for (let i = 0; i < 60 && upid; i += 1) {
    await sleep(1500);
    const s = await get<TaskState>(`/api/admin/tasks/${encodeURIComponent(upid)}`);
    if (s.done) return s;
  }
  return null;
}

export function Servers({ filter, keepFilter, seenUsers }: ServersProps) {
  const client = useQueryClient();
  const vms = useQuery({ queryKey: VMS, queryFn: () => get<AdminServer[]>('/api/admin/vms'), ...fresh });
  const users = useQuery({ queryKey: ['admin', 'users'], queryFn: () => get<AdminUser[]>('/api/admin/users'), ...fresh });
  // After each change of a row every row is drawn from the list again: what was typed and not saved goes.
  const [saves, setSaves] = useState(0);
  const watching = useRef<ReturnType<typeof setInterval>>(undefined);
  useEffect(() => () => clearInterval(watching.current), []);
  useEffect(() => { if (users.data) seenUsers(users.data); }, [users.data]);
  const error = vms.error ?? users.error;
  useEffect(() => { if (error) fail(error); }, [error]);
  if (!vms.data || !users.data) return error ? null : <p className="muted">Loading…</p>;

  const reload = () => Promise.all([vms.refetch(), users.refetch()]);
  const change = (vmid: number, to: Partial<AdminServer> | null) => client.setQueryData<AdminServer[]>(VMS, (list) => (
    to ? list?.map((v) => (v.vmid === vmid ? { ...v, ...to } : v)) : list?.filter((v) => v.vmid !== vmid)));

  // Saved at once. The list is not asked again: nothing else changed.
  const assign = async (vm: AdminServer, userId: number | null, label: string) => {
    try {
      if (!userId) {
        await api(`/api/admin/vms/${vm.vmid}`, { method: 'DELETE' });
        toast(`Server ${vm.vmid} unassigned`);
        // One that Proxmox no longer has was only listed to be taken back.
        change(vm.vmid, vm.status === 'missing' ? null : { userId: null, owner: null, label: null });
      } else {
        const res: Assigned = await api(`/api/admin/vms/${vm.vmid}`, { method: 'PUT', body: label ? { userId, label } : { userId } });
        toast(vm.userId !== userId ? `Server ${vm.vmid} assigned to ${res.owner}` : 'Name saved');
        change(vm.vmid, { userId, owner: res.owner, label: res.label, state: vm.state ?? 'ready' });
      }
    } catch (err) { fail(err); }
    setSaves((n) => n + 1);
  };

  const run = async (vm: AdminServer, action: Action) => {
    if (action === 'suspend') {
      // TekitUp
      const text = vm.suspended
        ? `Lift the suspension of ${vm.name}? ${vm.owner} gets it back only once you have also removed the tag "seizure" in Proxmox.`
        : `Suspend ${vm.name}? It is stopped at once. ${vm.owner} can do nothing with it and gets no other server. What they asked for it is cancelled.`;
      if (!await confirmAction(text, vm.suspended ? 'Lift suspension' : 'Suspend')) return;
      try {
        await api(`/api/admin/vms/${vm.vmid}/suspended`, { method: 'PUT', body: { suspended: !vm.suspended } });
        toast(vm.suspended ? `Now remove the tag "seizure" of ${vm.name} in Proxmox` : `${vm.name} suspended`);
        await reload();
      } catch (err) { fail(err); }
      return;
    }
    if (action === 'delete') {
      const answer = await promptText(`Type ${vm.vmid} to delete “${vm.name}” of ${vm.owner}`, {
        hint: 'The server is stopped if needed and deleted with its disks and snapshots. The customer loses it immediately.',
        okLabel: 'Delete server', pattern: String(vm.vmid), danger: true,
      });
      if (answer !== String(vm.vmid)) return;
      try {
        await api(`/api/admin/vms/${vm.vmid}/server`, { method: 'DELETE' });
        toast(`Deleting ${vm.name}`);
        await reload();
        // Every 3 s until the panel is done with it, 3 minutes at most.
        clearInterval(watching.current);
        const until = Date.now() + 180_000;
        watching.current = setInterval(async () => {
          if (Date.now() > until) return clearInterval(watching.current);
          const [now] = await reload();
          if (!now.data?.some((x) => x.vmid === vm.vmid && x.state === 'deleting')) clearInterval(watching.current);
        }, 3000);
      } catch (err) { fail(err); }
      return;
    }
    if (action !== 'start') {
      const question = { shutdown: `Shut down ${vm.name}?`, reboot: `Restart ${vm.name}?`,
        stop: `Force stop ${vm.name}? This cuts power immediately; unsaved data in the server may be lost.` }[action];
      const okLabel = { shutdown: 'Shut down', reboot: 'Restart', stop: 'Force stop' }[action];
      if (!await confirmAction(`${question} The customer ${vm.owner} is affected.`, okLabel)) return;
    }
    try {
      const { task } = await post<{ task: string | null }>(`/api/admin/vms/${vm.vmid}/power/${action}`);
      toast(`${POWER[action][0]} ${vm.name}…`);
      const result = await waitForTask(task);
      if (result && !result.ok) toast(`${vm.name}: ${result.message}`, 'error');
      else if (result) toast(`${vm.name} ${POWER[action][1]}`);
      await reload();
    } catch (err) { fail(err); }
  };

  const q = filter.trim().toLowerCase();
  const rows = vms.data.filter((v) => !q
    || String(v.vmid).includes(q)
    || v.name.toLowerCase().includes(q)
    || (v.owner ?? v.runner?.email ?? '').toLowerCase().includes(q)
    || (v.label ?? '').toLowerCase().includes(q));
  return (
    <>
      <div className="section-head">
        <p className="muted" style={{ margin: 0 }} id="vm-summary">{vms.data.length} servers in the cluster, {vms.data.filter((v) => v.userId).length} assigned to customers.</p>
        <input
          type="search"
          id="vm-filter"
          className="filter"
          placeholder="Filter by ID, name or customer"
          aria-label="Filter servers"
          value={filter}
          onChange={(e) => keepFilter(e.target.value)}
        />
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr>
            <th>ID</th><th>Name in Proxmox</th><th>Node</th><th>Customer</th><th>Name shown to customer</th><th><span className="sr-only">Actions</span></th>
          </tr></thead>
          <tbody id="vm-rows">
            {rows.length
              ? rows.map((v) => <Row key={`${v.vmid}/${v.userId}/${v.label}/${saves}`} vm={v} users={users.data} assign={assign} run={run} />)
              : <tr><td colSpan={6} className="muted">No servers match “{filter}”.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="muted small">Changes save immediately. Customers see a server as soon as it's assigned to them.</p>
    </>
  );
}

interface RowProps {
  vm: AdminServer;
  users: AdminUser[];
  assign(vm: AdminServer, userId: number | null, label: string): Promise<void>;
  run(vm: AdminServer, action: Action): void;
}

function Row({ vm: v, users, assign, run }: RowProps) {
  const [owner, setOwner] = useState(String(v.userId ?? ''));
  const [label, setLabel] = useState(v.label ?? '');
  const [saving, setSaving] = useState(false);
  const save = (userId: string) => { setSaving(true); assign(v, userId ? Number(userId) : null, label.trim()); };
  return (
    <tr data-vmid={v.vmid}>
      <td className="mono">{v.vmid}</td>
      <td>
        <span className={v.status === 'running' ? 'led running' : 'led'} title={v.status} />
        {' '}{v.name || <span className="muted">–</span>}
        {v.type === 'lxc' && <> <span className="tag">container</span></>}
        {v.runner && <> <span className="tag" title={v.runner.url}>CI runner of {v.runner.email}</span></>}
        {v.status === 'missing' && <> <span className="tag warn">deleted in Proxmox</span></>}
        {v.state === 'creating' && <> <span className="tag">being created</span></>}
        {v.state === 'deleting' && <> <span className="tag">being deleted</span></>}
        {v.state === 'failed' && <> <span className="tag warn" title={v.error ?? ''}>{/^Deleting/.test(v.error ?? '') ? 'deleting failed' : 'setup failed'}</span></>}
        {(v.suspended || v.seized) && <> <span className="tag warn">suspended</span></>}
      </td>
      <td className="muted">{v.node ?? '–'}</td>
      <td>
        <select
          data-owner=""
          aria-label={`Customer for server ${v.vmid}`}
          disabled={saving || !!v.runner || (v.status === 'missing' && !v.userId)}
          value={owner}
          onChange={(e) => { setOwner(e.target.value); save(e.target.value); }}
        >
          <option value="">Not assigned</option>
          {users.map((u) => <option key={u.id} value={u.id}>{u.email}</option>)}
        </select>
      </td>
      <td>
        <input
          data-label=""
          value={label}
          placeholder={v.name || `Server ${v.vmid}`}
          maxLength={80}
          aria-label={`Name shown to customer for server ${v.vmid}`}
          disabled={saving || !v.userId}
          onChange={(e) => setLabel(e.target.value)}
          // Saved when the field is left with another name in it, and Enter leaves it.
          onBlur={() => { if (label !== (v.label ?? '')) save(owner); }}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        />
      </td>
      <td className="actions">{v.userId !== null && v.status !== 'missing' && <Actions vm={v} run={run} />}</td>
    </tr>
  );
}

/** Power, suspension and deletion, only for a server that somebody has. */
function Actions({ vm, run }: { vm: AdminServer; run(vm: AdminServer, action: Action): void }) {
  const idle = vm.state === 'ready' || vm.state === 'failed';
  const ready = vm.state === 'ready';
  const on = vm.status === 'running';
  const button = (action: Action, icon: string, label: string, enabled: boolean, danger = false) => (
    <button className={danger ? 'icon-btn act danger' : 'icon-btn act'} data-server-action={action} title={label} aria-label={`${label} ${vm.name}`} disabled={!enabled} onClick={() => run(vm, action)}>
      <Icon name={icon} size={17} />
    </button>
  );
  return (
    <span className="act-group">
      {button('start', 'play', 'Start', ready && !on)}
      {button('shutdown', 'power', 'Shut down', ready && on)}
      {button('reboot', 'restart', 'Restart', ready && on)}
      {button('stop', 'stop', 'Force stop', ready && on)}
      {button('suspend', 'shield', vm.suspended ? 'Lift suspension' : 'Suspend', true, !vm.suspended)}
      {button('delete', 'trash', 'Delete server', idle, true)}
    </span>
  );
}
