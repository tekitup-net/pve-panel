// The quota of a person, and how many CI runners they may have.
import { api, fail, toast } from '../../shared/ui.js';
import { Dialog, type ForUser } from './Dialog.tsx';

export const gb = (mb: number) => `${+(mb / 1024).toFixed(1)} GB`;

export function Limits({ user, close, reload }: ForUser) {
  const closed = async (value: string, form: FormData) => {
    close();
    if (value !== 'ok' || !user) return;
    try {
      await api(`/api/admin/users/${user.id}`, {
        method: 'PATCH',
        body: {
          maxRunners: Number(form.get('maxRunners')),
          maxCores: Number(form.get('maxCores')),
          maxMemoryMb: Math.round(Number(form.get('maxMemoryGb')) * 1024),
          maxDiskGb: Number(form.get('maxDiskGb')),
        },
      });
      toast(`Limits saved for ${user.email}`);
      await reload();
    } catch (err) { fail(err); }
  };
  const u = user?.usage;
  return (
    <Dialog id="limits" open={!!user} closed={closed}>
      {user && (
        <form method="dialog" id="limits-form" className="limits-form">
          <h2 id="limits-title" className="h2">Limits for {user.email}</h2>
          <h3 className="small-head">Quota</h3>
          <p className="muted small">For all their servers together. They choose the size of each one in the panel. A smaller quota
            changes nothing to the servers they have. We make at most 5 servers for a person, of 16 cores, 64 GB and 500 GB of disk each.</p>
          <div className="grid-3">
            <label>CPU cores <input name="maxCores" type="number" min="0" max="10000" required defaultValue={user.maxCores} /></label>
            <label>Memory (GB) <input name="maxMemoryGb" type="number" min="0" step="0.5" required defaultValue={+(user.maxMemoryMb / 1024).toFixed(1)} /></label>
            <label>Disk (GB) <input name="maxDiskGb" type="number" min="0" required defaultValue={user.maxDiskGb} /></label>
          </div>
          <p id="limits-usage" className="muted small">{u
            ? `In use now: ${u.servers} server${u.servers === 1 ? '' : 's'}, ${u.cores} cores, ${gb(u.memoryMb)} memory, ${u.diskGb} GB disk.`
            : `${user.servers} server${user.servers === 1 ? '' : 's'} assigned.`}</p>
          <h3 className="small-head">Self-service</h3>
          <label>CI runners <input name="maxRunners" type="number" min="0" max="20" required defaultValue={user.maxRunners} />{' '}
            <span className="hint">0: the service is closed for this person. Each runner is a machine of 2 cores and 4 GB, outside this quota.</span></label>
          <div className="row end">
            <button value="cancel" className="btn ghost" formNoValidate>Cancel</button>
            <button value="ok" className="btn primary">Save</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
