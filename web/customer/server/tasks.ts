// What Proxmox does for a while (start, stop, snapshot…): the server is busy until it is over.
import { useEffect, useState } from 'react';
import type { TaskStarted, TaskState } from '../../../src/vms/detail.types.ts';
import { get } from '../../shared/api.ts';
import { fail, toast } from '../../shared/ui.ts';

/** The servers with a task that is not over. The list of servers reads it too, to say "Working…". */
export const busy = new Set<number>();
const watchers = new Set<() => void>();
const tell = () => watchers.forEach((watcher) => watcher());

/** For the page of a server: busy until runTask says that what the task changed is read. */
export function useBusy(vmid: number) {
  const [is, setIs] = useState(busy.has(vmid));
  useEffect(() => {
    const watcher = () => setIs(busy.has(vmid));
    watchers.add(watcher);
    return () => { watchers.delete(watcher); };
  }, [vmid]);
  return is;
}

const DONE_TEXT: Record<string, string> = {
  power_start: 'Server started', power_shutdown: 'Server shut down', power_reboot: 'Server restarted',
  power_stop: 'Server stopped', snapshot_create: 'Snapshot taken', snapshot_rollback: 'Rolled back to snapshot',
  snapshot_delete: 'Snapshot deleted',
};

/** Asks Proxmox for something and waits for its end, saying how it went. `after` reads what the task changed. */
export async function runTask(vmid: number, request: () => Promise<TaskStarted>, after: () => Promise<void>) {
  busy.add(vmid);
  tell();
  try {
    const { task } = await request();
    while (task) {
      await new Promise((r) => setTimeout(r, 1500));
      const s = await get<TaskState>(`/api/tasks/${encodeURIComponent(task)}`);
      if (!s.done) continue;
      if (s.ok) toast(DONE_TEXT[s.action] ?? 'Done');
      else toast(`Task failed: ${s.message}`, 'error');
      break;
    }
  } catch (err) {
    fail(err);
  } finally {
    // The list says at once that it is over; the page only with the new state, never with the old one.
    busy.delete(vmid);
    await after().catch(fail);
    tell();
  }
}
