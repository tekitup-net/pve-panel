// The first tab of a server: what it is, its addresses, and how much it works.
import { useState } from 'react';
import type { ServerDetail } from '../../../src/vms/detail.types.ts';
import { Icon } from '../../shared/Icon.tsx';
import { bytes } from '../../shared/ui.ts';
import { Charts, type Timeframe } from './Charts.tsx';
import { OS_NAMES, coresOf } from './words.ts';
import { rich, t } from '../../shared/lang.ts';
import { toSupport } from '../support/link.tsx';

const RANGES: [Timeframe, string][] = [['hour', t('1 hour')], ['day', t('1 day')], ['week', t('1 week')], ['month', t('1 month')]];
// The time range asked last: it stays from one server to the next.
let asked: Timeframe = 'hour';

/** A small tinted icon tile in front of a fact. */
const SpecIcon = ({ name }: { name: string }) => <span className="spec-ico"><Icon name={name} /></span>;

/** `fresh` changes when the server was read again. */
export function Overview({ vm, fresh, power }: { vm: ServerDetail; fresh: number; power(action: string): void }) {
  const [timeframe, setTimeframe] = useState(asked);
  // A server that is off has no agent to ask: the reason is not the agent.
  const none = vm.type !== 'qemu' || vm.ips?.length ? t('None')
    : vm.status === 'running' ? t('Install the QEMU guest agent to show addresses') : t('Start the server to see its addresses');
  const addresses = (family: 4 | 6) => {
    const ips = vm.ips?.filter((ip) => ip.includes(':') === (family === 6)) ?? [];
    if (!ips.length) return <span className="muted">{none}</span>;
    return ips.map((ip) => (
      <div key={ip}><span className="mono">{ip}</span>{/^10\./.test(ip) && <> <span className="muted">{t('private, not reachable from the Internet')}</span></>}</div>
    ));
  };
  // The unit once when both have the same, "12 of 31 GB": the cell is narrow.
  const [used, max] = vm.disk ? [bytes(vm.disk.used), bytes(vm.disk.total)] : [];
  const diskUsed = used?.split(' ')[1] === max?.split(' ')[1] ? used?.split(' ')[0] : used;
  // TekitUp: a server has a private IPv4 address unless we gave it a public one by hand (the tag ip-…).
  const publicIpv4 = vm.ips?.some((ip) => !ip.includes(':') && !/^10\./.test(ip));

  return (
    <>
      <dl className="specs">
        <div><dt><SpecIcon name="hash" />{t('Server ID')}</dt><dd className="mono">{vm.vmid}</dd></div>
        <div>
          <dt><SpecIcon name={vm.os === 'windows' ? 'windows' : 'linux'} />{t('System')}</dt>
          <dd>{OS_NAMES[vm.distro ?? vm.os ?? ''] ?? vm.os ?? '–'}{vm.type === 'lxc' && <> <span className="muted">{t('(container)')}</span></>}</dd>
        </div>
        <div><dt><SpecIcon name="cpu" />{t('CPU cores')}</dt><dd>{vm.cores ?? '–'}</dd></div>
        <div><dt><SpecIcon name="memory" />{t('Memory')}</dt><dd>{vm.memoryMb ? bytes(vm.memoryMb * 1024 * 1024) : bytes(vm.maxmem)}</dd></div>
        <div>
          <dt><SpecIcon name="disk" />{t('Disk')}</dt>
          {vm.disk ? (
            <dd id="disk-use">
              {t('{used} of {max}', { used: diskUsed!, max: max! })}
              <span className={vm.disk.used >= vm.disk.total * 0.9 ? 'meter high' : 'meter'}><i style={{ width: `${Math.min(100, (vm.disk.used / vm.disk.total) * 100)}%` }} /></span>
            </dd>
          ) : <dd>{bytes(vm.maxdisk)}</dd>}
        </div>
      </dl>
      <dl className="specs cols-2">
        <div>
          <dt><SpecIcon name="globe" />IPv4</dt>
          <dd>
            {addresses(4)}
            {!publicIpv4 && <div className="muted">{rich('For a public IPv4 address, ask us in <a>Support</a>.', { a: toSupport })}</div>}
          </dd>
        </div>
        <div><dt><SpecIcon name="globe" />IPv6</dt><dd>{addresses(6)}</dd></div>
      </dl>
      {vm.pendingSize && (
        <div className="notice warn size-pending">
          <p>{rich('<b>Size change waiting for a restart:</b> {cores}, {memory} memory. It takes effect when the server is restarted from this panel; a restart inside the server isn\'t enough.',
            { b: (s) => <strong>{s}</strong> }, { cores: coresOf(vm.pendingSize.cores), memory: bytes((vm.pendingSize.memoryMb ?? 0) * 1024 * 1024) })}</p>
          <button className="btn" data-power="reboot" onClick={() => power('reboot')}><Icon name="restart" /><span>{t('Restart now')}</span></button>
        </div>
      )}
      {vm.resizing && <p className="progress-step size-row"><span className="spinner" aria-hidden="true" />{t('Changing the size…')}</p>}
      {vm.sizeRefused && <div className="notice warn size-pending"><p>{rich('We have no room left for the size you asked for. Try a smaller one, or ask us in <a>Support</a>.', { a: toSupport })}</p></div>}

      <div className="section-head">
        <h2><Icon name="chart" cls="head-icon" />{t('Usage')}</h2>
        <div className="segmented" role="group" aria-label={t('Time range')}>
          {RANGES.map(([tf, label]) => (
            <button key={tf} data-tf={tf} aria-pressed={timeframe === tf} onClick={() => { asked = tf; setTimeframe(tf); }}>{label}</button>
          ))}
        </div>
      </div>
      <Charts vmid={vm.vmid} timeframe={timeframe} maxmem={vm.maxmem} fresh={fresh} />
    </>
  );
}
