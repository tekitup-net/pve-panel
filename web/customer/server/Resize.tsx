// The form of a new size for a server that provision-fr-mlh1 made: more or less CPU and memory, a larger disk.
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import type { Quota, ServerDetail, Size } from '../../../src/vms/detail.types.ts';
import { get, post } from '../../shared/api.ts';
import { Icon } from '../../shared/Icon.tsx';
import { confirmAction, fail, toast } from '../../shared/ui.ts';
import { MEMORY_STEPS_MB, coresOf, gbOf } from './words.ts';
import { t } from '../../shared/lang.ts';

// What provision-fr-mlh1 accepts for one server.
const MOST: Size = { cores: 16, memoryMb: 65536, diskGb: 500 };
const LEAST_MEMORY_MB = 2048;

/** `reopen` shows the page of the server again, with what changed. */
export function Resize({ vm, reopen }: { vm: ServerDetail; reopen(): Promise<void> }) {
  // Never a quota from before: other servers may have changed.
  const quota = useQuery({ queryKey: ['quota'], queryFn: () => get<Quota>('/api/quota'), gcTime: 0, refetchOnWindowFocus: false });
  useEffect(() => { if (quota.error) fail(quota.error); }, [quota.error]);
  // The size when the form opened: a size that waits for a restart counts, the quota includes it.
  const [cur] = useState<Size>(() => ({
    cores: vm.pendingSize?.cores ?? vm.cores,
    memoryMb: vm.pendingSize?.memoryMb ?? vm.memoryMb ?? 0,
    diskGb: vm.diskGb ?? 0,
  }));
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);

  if (!quota.data) return <div className="detail-inner"><p className="muted">{t('Loading…')}</p></div>;
  const { limits, usage } = quota.data;
  const max = {
    cores: Math.max(cur.cores, Math.min(MOST.cores, limits.cores - usage.cores + cur.cores)),
    memoryMb: Math.max(cur.memoryMb, Math.min(MOST.memoryMb, limits.memoryMb - usage.memoryMb + cur.memoryMb)),
    diskGb: Math.max(cur.diskGb, Math.min(MOST.diskGb, limits.diskGb - usage.diskGb + cur.diskGb)),
  };
  const steps = [...new Set([...MEMORY_STEPS_MB, cur.memoryMb])].sort((a, b) => a - b)
    .filter((m) => m >= Math.min(LEAST_MEMORY_MB, cur.memoryMb) && m <= max.memoryMb);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    setError('');
    if (!form.reportValidity()) return;
    const f = new FormData(form);
    const asked: Size = { cores: Number(f.get('cores')), memoryMb: Number(f.get('memoryMb')), diskGb: Number(f.get('diskGb')) };
    const body: Partial<Size> = {};
    if (asked.cores !== cur.cores) body.cores = asked.cores;
    if (asked.memoryMb !== cur.memoryMb) body.memoryMb = asked.memoryMb;
    if (asked.diskGb !== cur.diskGb) body.diskGb = asked.diskGb;
    if (!Object.keys(body).length) { setError(t('Nothing changed.')); return; }
    if (body.diskGb && !(await confirmAction(t('Grow the disk to {n} GB? Disks can\'t be made smaller again.', { n: asked.diskGb }), t('Grow disk')))) return;
    setSending(true);
    try {
      const { asked: later } = await post<{ asked?: boolean }>(`/api/vms/${vm.vmid}/resize`, body);
      toast(later ? t('Changing the size. This takes about a minute.') : t('Size changed.'));
      await reopen();
    } catch (err) {
      setError((err as Error).message);
      setSending(false);
    }
  };

  return (
    <div className="detail-inner">
      <button className="link-btn" data-back-to-server="" onClick={() => reopen()}><Icon name="back" size={16} /><span>{vm.name}</span></button>
      <div className="detail-head">
        <div>
          <h1>{t('Change size of {name}', { name: vm.name })}</h1>
          <p className="muted plan-line">{t('Now: {cores}, {memory} memory, {disk} GB disk.', { cores: coresOf(cur.cores), memory: gbOf(cur.memoryMb), disk: cur.diskGb })}{' '}
            {t('Your quota allows this server up to {cores} cores, {memory} memory and {disk} GB disk.', { cores: max.cores, memory: gbOf(max.memoryMb), disk: max.diskGb })}</p>
        </div>
      </div>
      <form id="resize-form" className="create-form" noValidate onSubmit={submit}>
        <fieldset>
          <legend>{t('New size')}</legend>
          <div className="grid-3">
            <label>{t('CPU cores')}
              <input name="cores" type="number" min="1" max={max.cores} defaultValue={cur.cores} required />
            </label>
            <label>{t('Memory')}
              <select name="memoryMb" defaultValue={cur.memoryMb}>
                {steps.map((m) => <option key={m} value={m}>{gbOf(m)}{m === cur.memoryMb ? ` ${t('(now)')}` : ''}</option>)}
              </select>
            </label>
            <label>{t('Disk (GB)')}
              <input name="diskGb" type="number" min={cur.diskGb} max={max.diskGb} defaultValue={cur.diskGb} required />
              <span className="hint">{t('Can only grow; this can\'t be undone.')}</span>
            </label>
          </div>
          <p className="muted small">{vm.status === 'running'
            ? t('Nothing is erased. The new CPU and memory wait until you restart the server in this panel, when you want.')
            : t('The server is stopped; the new size applies when you start it.')}</p>
          <p className="muted small">{t('Linux cloud images use new disk space automatically after the next restart.')}</p>
        </fieldset>
        <p id="resize-error" className="form-error" role="alert">{error}</p>
        <div className="row">
          <button className="btn primary" id="resize-submit" disabled={sending}>{t('Apply')}</button>
          <button type="button" className="btn ghost" data-back-to-server="" onClick={() => reopen()}>{t('Cancel')}</button>
        </div>
      </form>
    </div>
  );
}
