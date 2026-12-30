// The snapshots of a server: take one, go back to one, delete one. Only for its owner.
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect } from 'react';
import type { ServerDetail, Snapshot, TaskStarted } from '../../../src/vms/detail.types.ts';
import { get, post } from '../../shared/api.ts';
import { api, confirmAction, fail } from '../../shared/ui.ts';

interface Props {
  vm: ServerDetail;
  /** A task runs on the server: nothing else can start. */
  working: boolean;
  /** Runs a task of Proxmox on the server to its end. */
  task(request: () => Promise<TaskStarted>): Promise<void>;
}

export function Snapshots({ vm, working, task }: Props) {
  const { vmid } = vm;
  const running = vm.status === 'running';
  const snaps = useQuery({ queryKey: ['snapshots', vmid], queryFn: () => get<Snapshot[]>(`/api/vms/${vmid}/snapshots`), refetchOnWindowFocus: false });
  useEffect(() => { if (snaps.error) fail(snaps.error); }, [snaps.error]);

  const run = (request: () => Promise<TaskStarted>) => task(request).then(() => snaps.refetch());
  const take = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = { name: String(f.get('name')).trim(), description: String(f.get('description')).trim(), includeRam: f.has('includeRam') };
    e.currentTarget.reset();
    run(() => post<TaskStarted>(`/api/vms/${vmid}/snapshots`, body));
  };
  const rollback = async (name: string) => {
    if (!(await confirmAction(`Roll back to "${name}"? Everything changed since that snapshot will be lost.`, 'Roll back'))) return;
    run(() => post<TaskStarted>(`/api/vms/${vmid}/snapshots/${encodeURIComponent(name)}/rollback`));
  };
  const remove = async (name: string) => {
    if (!(await confirmAction(`Delete snapshot "${name}"? This can't be undone.`, 'Delete'))) return;
    run(() => api(`/api/vms/${vmid}/snapshots/${encodeURIComponent(name)}`, { method: 'DELETE' }));
  };

  if (!snaps.data) return <p className="muted">Loading snapshots…</p>;
  return (
    <>
      <div className="section-head"><h2>Snapshots</h2></div>
      {snaps.data.length ? (
        <ul className="snap-list">
          {snaps.data.map((s) => (
            <li key={s.name}>
              <div className="grow">
                <div className="mono">{s.name}</div>
                <div className="muted">{s.time ? new Date(s.time * 1000).toLocaleString() : ''}{s.includesRam ? ' – includes RAM' : ''}{s.description ? ` – ${s.description}` : ''}</div>
              </div>
              <button className="btn" data-rollback={s.name} disabled={working} onClick={() => rollback(s.name)}>Roll back</button>
              <button className="btn danger" data-delsnap={s.name} disabled={working} onClick={() => remove(s.name)}>Delete</button>
            </li>
          ))}
        </ul>
      ) : <p className="muted">No snapshots yet.</p>}

      <form id="snap-form" className="snap-form" onSubmit={take}>
        <label>Name <input name="name" required pattern="[A-Za-z][A-Za-z0-9_\-]{1,39}" placeholder="before-upgrade" /></label>
        <label>Note <input name="description" maxLength={200} placeholder="Optional" /></label>
        <button className="btn primary" disabled={working}>Take snapshot</button>
        {vm.type === 'qemu' && (
          <label className="check">
            {/* A new box when the server starts or stops: ticked while it runs. */}
            <input key={String(running)} type="checkbox" name="includeRam" defaultChecked={running} disabled={!running} />
            <span>Include RAM <span className="muted">{running ? 'Keeps what is running.' : 'Only while the server is running.'}</span></span>
          </label>
        )}
      </form>
    </>
  );
}
