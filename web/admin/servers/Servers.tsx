// Every machine of the cluster, and whose it is. A line opens the page of the server (Server.tsx), where an admin acts on it.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import type { AdminServer, AdminUser, Assigned, TaskState } from '../../../src/admin/admin.types.ts';
import { get, post } from '../../shared/api.ts';
import { api, confirmAction, fail, promptText, toast } from '../../shared/ui.js';
import { Head } from '../Head.tsx';
import { fresh } from '../lists.ts';
import { type Action, Marks, POWER, Server } from './Server.tsx';

export interface ServersProps {
  /** The server whose page is open. null: the list. */
  id: number | null;
  /** What the filter holds: the administration keeps it while another page is open, and puts there the customer whose servers were asked for. */
  filter: string;
  keepFilter(words: string): void;
  /** The accounts as they are now: the menu counts those who are not members. */
  seenUsers(list: AdminUser[]): void;
}

const VMS = ['admin', 'vms'];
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

export function Servers({ id, filter, keepFilter, seenUsers }: ServersProps) {
  const client = useQueryClient();
  const vms = useQuery({ queryKey: VMS, queryFn: () => get<AdminServer[]>('/api/admin/vms'), ...fresh });
  const users = useQuery({ queryKey: ['admin', 'users'], queryFn: () => get<AdminUser[]>('/api/admin/users'), ...fresh });
  // After each change the page of the server is drawn from the list again: what was typed and not saved goes.
  const [saves, setSaves] = useState(0);
  const watching = useRef<ReturnType<typeof setInterval>>(undefined);
  useEffect(() => () => clearInterval(watching.current), []);
  useEffect(() => { if (users.data) seenUsers(users.data); }, [users.data]);
  const error = vms.error ?? users.error;
  useEffect(() => { if (error) fail(error); }, [error]);
  const open = id === null ? undefined : vms.data?.find((v) => v.vmid === id);
  // A server that is gone while its page is open, such as one that was deleted or taken back: the list.
  useEffect(() => { if (id !== null && vms.data && !open) location.replace('#servers'); }, [id, vms.data, open]);
  const reload = () => Promise.all([vms.refetch(), users.refetch()]);
  // A page that opens, and the list after it: as they are now. Not when the menu opens the list: it was just asked.
  const opening = useRef(true);
  useEffect(() => {
    if (!opening.current) reload();
    opening.current = false;
  }, [id]);
  if (!vms.data || !users.data) return error ? null : <p className="muted">Loading…</p>;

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

  if (id !== null) return open ? <Server key={`${open.vmid}/${open.userId}/${open.label}/${saves}`} vm={open} users={users.data} assign={assign} run={run} /> : null;

  const q = filter.trim().toLowerCase();
  const rows = vms.data.filter((v) => !q
    || String(v.vmid).includes(q)
    || v.name.toLowerCase().includes(q)
    || (v.owner ?? v.runner?.email ?? '').toLowerCase().includes(q)
    || (v.label ?? '').toLowerCase().includes(q));
  return (
    <>
      <Head title="Servers" line={<span id="vm-summary">{vms.data.length} servers in the cluster, {vms.data.filter((v) => v.userId).length} assigned to customers.</span>}>
        <input
          type="search"
          id="vm-filter"
          className="filter"
          placeholder="Filter by ID, name or customer"
          aria-label="Filter servers"
          value={filter}
          onChange={(e) => keepFilter(e.target.value)}
        />
      </Head>
      <div className="table-wrap">
        <table className="table open-rows stack">
          <thead><tr><th>ID</th><th>Server</th><th>Customer</th><th className="wide-only">Node</th></tr></thead>
          <tbody id="vm-rows">
            {rows.length ? rows.map((v) => (
              <tr key={v.vmid} data-vmid={v.vmid} onClick={() => { location.hash = `#servers-${v.vmid}`; }}>
                <td className="mono">{v.vmid}</td>
                <td>
                  <span className={v.status === 'running' ? 'led running' : 'led'} title={v.status} />
                  {' '}<a href={`#servers-${v.vmid}`}>{v.name || `Server ${v.vmid}`}</a>
                  {v.label && <> <span className="muted">{v.label}</span></>}
                  <Marks vm={v} />
                </td>
                <td>{v.owner ?? <span className="muted">–</span>}</td>
                <td className="muted wide-only">{v.node ?? '–'}</td>
              </tr>
            )) : <tr><td colSpan={4} className="muted">No servers match “{filter}”.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
