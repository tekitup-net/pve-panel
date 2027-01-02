// The page of one server: its state and its power buttons, then a tab for each thing to do with it.
// The API is src/vms/vms.controller.ts. The services that TekitUp does not use (remote access, backups, Windows updates,
// expiry, templates) are not here.
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import type { ServerDetail, ServerSummary, TaskStarted } from '../../../src/vms/detail.types.ts';
import { get, post } from '../../shared/api.ts';
import { Icon } from '../../shared/Icon.tsx';
import { osIcon } from '../../shared/icons.ts';
import { client } from '../../shared/client.ts';
import { api, bytes, confirmAction, duration, fail, promptText, toast } from '../../shared/ui.ts';
import { Activity } from './Activity.tsx';
import { Overview } from './Overview.tsx';
import { Resize } from './Resize.tsx';
import { Settings } from './Settings.tsx';
import { Sharing } from './Sharing.tsx';
import { Snapshots } from './Snapshots.tsx';
import { busy, runTask, useBusy } from './tasks.ts';
import { OS_NAMES, coresOf, statusOf, statusWord } from './words.ts';
import { fromServer, rich, t } from '../../shared/lang.ts';
import { toSupport } from '../support/link.tsx';

export interface ServerProps {
  /** Its line of the list of servers, as the panel read it last: a new object each time the list is read. */
  vm: ServerSummary;
  /** Changes when the person opens the server again: the page starts again on its first tab. */
  visit: number;
  /** The address of the person who is signed in. */
  me: string;
  /** The SSH keys the person gave last, for a reinstall. */
  sshKeys: string;
  /** Reads the list of servers and this server again, the account too with `account`. */
  reload(account?: boolean): Promise<void>;
  /** Reads the list of servers again, the account too with `account`, and shows it in place of this page. */
  home(account?: boolean): Promise<void>;
  /** Reads the list of servers again and opens this page again. */
  reopen(): Promise<void>;
  /** Shows the list of servers in place of this page. */
  back(): void;
}

type Tab = 'overview' | 'snapshots' | 'console' | 'sharing' | 'activity' | 'settings';

const POWER_CONFIRM: Record<string, [string, string]> = {
  reboot: [t('Restart this server? Running programs will be closed.'), t('Restart')],
  shutdown: [t('Shut down this server?'), t('Shut down')],
  stop: [t('Force stop cuts power immediately, like pulling the plug. Unsaved data may be lost.'), t('Force stop')],
};
/** What the page shows of a line of the list: when it changes, the server is read again. */
const lookOf = (v: ServerSummary) => `${v.state}/${v.status}/${v.progress}/${v.linkRequests}/${v.resizing}/${v.rescue}`;

const serverQuery = (vmid: number) => ({ queryKey: ['vm', vmid], queryFn: () => get<ServerDetail>(`/api/vms/${vmid}`) });
/** Reads a server, for the panel before it shows this page and for the page when the server changed. */
export const loadServer = (vmid: number) => client.fetchQuery(serverQuery(vmid));

export function Server(props: ServerProps) {
  return <Page key={`${props.vm.vmid}/${props.visit}`} {...props} />;
}

const Crumbs = ({ back }: Pick<ServerProps, 'back'>) => (
  <nav className="crumbs" aria-label={t('Breadcrumb')}>
    <button className="link-btn" data-open="overview" onClick={back}><Icon name="back" size={16} /><span>{t('Servers')}</span></button>
  </nav>
);

/** The drawings of the systems are ours (icons.ts), never something that a person wrote. */
const OsTile = ({ family, os }: { family: string | null; os: string | null }) => (
  <span className={`os-tile os-${family ?? 'other'} big`} dangerouslySetInnerHTML={{ __html: osIcon(os, 28) }} />
);

function Page({ vm: listed, me, sshKeys, reload, home, reopen, back }: ServerProps) {
  const { vmid } = listed;
  const [tab, setTab] = useState<Tab>('overview');
  const [resizing, setResizing] = useState(false);
  const working = useBusy(vmid);
  // The panel reads the server before it shows the page, the page when the list says something new: never by itself.
  const detail = useQuery({ ...serverQuery(vmid), enabled: false });
  const vm = detail.data;
  // The last line that said "not ready". It stays on screen until the server is read again: what we have is from before.
  const [pending, setPending] = useState(listed.state === 'ready' ? null : listed);
  const seen = useRef(lookOf(listed));

  useEffect(() => {
    const changed = seen.current !== lookOf(listed);
    seen.current = lookOf(listed);
    if (listed.state !== 'ready') {
      setPending(listed);
      setTab('overview'); // where it opens when it is ready
    } else if (pending) {
      // Tried again each time the list is read, and said once if it fails.
      loadServer(vmid).then(() => setPending(null), changed ? fail : () => {});
    } else if (tab === 'sharing' && vm?.links) {
      // Somebody may ask for a connection, or accept ours, at any time.
      loadServer(vmid).catch(() => {});
    } else if (changed && !busy.has(vmid) && (tab === 'overview' || tab === 'settings') && (!vm || lookOf(vm) !== lookOf(listed))) {
      loadServer(vmid).catch(fail);
    }
  }, [listed]);

  const remove = async () => {
    const answer = await promptText(t('Type {vmid} to delete “{name}”', { vmid, name: listed.name }), {
      hint: t('The server, its disks and all snapshots are deleted permanently.'),
      okLabel: t('Delete server'),
      pattern: String(vmid),
      danger: true,
    });
    if (answer !== String(vmid)) return;
    try {
      const { removed } = await api(`/api/vms/${vmid}`, { method: 'DELETE' });
      toast(removed ? t('{name} removed', { name: listed.name }) : t('Deleting {name}', { name: listed.name }));
      await (removed ? home(true) : reload(true));
    } catch (err) { fail(err); }
  };

  if (pending) return <Pending vm={pending} back={back} />;
  if (!vm) return null;
  if (resizing) return <Resize vm={vm} reopen={reopen} />;

  const task = (request: () => Promise<TaskStarted>) => runTask(vmid, request, reload);
  const power = async (action: string) => {
    const sure = POWER_CONFIRM[action];
    if (sure && !(await confirmAction(...sure))) return;
    task(() => post<TaskStarted>(`/api/vms/${vmid}/power/${action}`));
  };

  const running = vm.status === 'running';
  const st = working ? 'busy' : running ? 'running' : 'stopped';
  const statusText = working ? t('Working…') : running ? t('Running for {time}', { time: duration(vm.uptime) }) : t('Stopped');
  const facts = [
    OS_NAMES[vm.distro ?? vm.os ?? ''],
    vm.cores ? coresOf(vm.cores) : null,
    vm.memoryMb ? t('{size} memory', { size: bytes(vm.memoryMb * 1024 * 1024) }) : null,
  ].filter(Boolean).join(', ');
  // Someone the server is shared with has less: no snapshots, no reinstall, nothing that erases the work of the owner.
  const tabs = ([
    ['overview', t('Overview'), 'chart'],
    ['snapshots', t('Snapshots'), 'camera'],
    ['console', t('Console'), 'terminal'],
    ['sharing', vm.linkRequests ? `${t('Sharing')} (${vm.linkRequests})` : t('Sharing'), 'users'],
    ['activity', t('Activity'), 'pulse'],
    ['settings', t('Settings'), 'gear'],
  ] satisfies [Tab, string, string][]).filter(([id]) => !vm.sharedBy || (id !== 'snapshots' && id !== 'activity' && id !== 'settings'));

  return (
    <div className="page">
      <Crumbs back={back} />
      <header className="server-head">
        <OsTile family={vm.osFamily} os={vm.distro ?? vm.osFamily} />
        <div className="server-title">
          <h1>{vm.name}</h1>
          <p className="state-line"><span className={`pill pill-${st}`}>{statusText}</span>{vm.rescue && <span className="pill pill-busy" id="rescue-pill">{t('Rescue mode')}</span>}<span className="muted">{facts}</span></p>
        </div>
        <div className="power" role="group" aria-label={t('Power')}>
          <button className="btn primary" data-power="start" disabled={running || working} onClick={() => power('start')}><Icon name="play" /><span>{t('Start')}</span></button>
          <button className="btn" data-power="shutdown" disabled={!running || working} onClick={() => power('shutdown')}><Icon name="power" /><span>{t('Shut down')}</span></button>
          <button className="btn" data-power="reboot" disabled={!running || working} onClick={() => power('reboot')}><Icon name="restart" /><span>{t('Restart')}</span></button>
          <button className="btn danger" data-power="stop" disabled={!running || working} onClick={() => power('stop')}><Icon name="stop" /><span>{t('Force stop')}</span></button>
        </div>
      </header>

      <div className="tabs" role="tablist">
        {tabs.map(([id, label, icon]) => (
          <button key={id} className="tab" role="tab" data-tab={id} aria-selected={tab === id} aria-label={label} title={label} data-count={(id === 'sharing' && vm.linkRequests) || undefined} onClick={() => setTab(id)}><Icon name={icon} size={16} /><span>{label}</span></button>
        ))}
      </div>
      <section id="tab-body">
        {tab === 'overview' && <Overview vm={vm} fresh={detail.dataUpdatedAt} power={power} />}
        {tab === 'snapshots' && <Snapshots vm={vm} working={working} task={task} />}
        {tab === 'console' && <Console vmid={vmid} running={running} fresh={detail.dataUpdatedAt} />}
        {tab === 'sharing' && <Sharing vm={vm} me={me} reload={reload} home={home} />}
        {tab === 'activity' && <Activity vmid={vmid} />}
        {tab === 'settings' && <Settings vm={vm} sshKeys={sshKeys} reload={reload} resize={() => setResizing(true)} remove={remove} />}
      </section>
    </div>
  );
}

/** A server that is made, deleted, suspended, or that could not be made: only what the list says of it. */
function Pending({ vm, back }: { vm: ServerSummary } & Pick<ServerProps, 'back'>) {
  return (
    <div className="page">
      <Crumbs back={back} />
      <header className="server-head">
        <OsTile family={vm.os} os={vm.distro ?? vm.os} />
        <div className="server-title">
          <h1>{vm.name}</h1>
          <p className="state-line"><span className={`pill pill-${statusOf(vm, false)}`}>{statusWord(vm, false)}</span></p>
        </div>
      </header>
      <div className="pending">
        {vm.state === 'creating' && (
          <>
            {vm.progress && <p className="progress-step"><span className="spinner" aria-hidden="true" />{fromServer(vm.progress)}…</p>}
            <p>{t('Your server is being installed and updated. This takes a few minutes. This page updates by itself.')}</p>
            <p className="muted">{t('Then you can use its console, or connect with SSH.')}</p>
          </>
        )}
        {vm.state === 'suspended' && (
          <>
            <p>{vm.sharedBy ? t('We suspended this server because of how it was used. Nobody can start it, open it or change it.')
              : t('We suspended this server because of how it was used. Nobody can start it, open it or change it, and you cannot create another one.')}</p>
            <p>{rich('Its files are kept for now. To ask why or to reply, write to us in <a>Support</a>.', { a: toSupport })}</p>
          </>
        )}
        {vm.state === 'deleting' && <p className="progress-step"><span className="spinner" aria-hidden="true" />{t('Deleting the server and its disks…')}</p>}
        {vm.state === 'failed' && (
          <>
            <p>{t('Setting up this server didn\'t work.')}</p>
            {vm.error && <p className="error-box">{fromServer(vm.error)}</p>}
            <p className="muted">{rich('Remove it and try again, or ask us in <a>Support</a> if it keeps happening.', { a: toSupport })}</p>
          </>
        )}
      </div>
    </div>
  );
}

/** `fresh` changes when a task is over: the console connects again, as a restart cuts it. */
function Console({ vmid, running, fresh }: { vmid: number; running: boolean; fresh: number }) {
  return (
    <>
      <div className="section-head">
        <h2>{t('Console')}</h2>
        {running && (
          <button className="btn" id="open-console" onClick={() => window.open(`/console.html?vmid=${vmid}`, `console-${vmid}`, 'width=1100,height=760')}>
            <Icon name="terminal" /><span>{t('Open in a new window')}</span>
          </button>
        )}
      </div>
      {running ? <iframe key={fresh} className="console-frame" title={t('Console')} src={`/console.html?vmid=${vmid}`} />
        : <p className="muted">{t('Start the server to open its console.')}</p>}
    </>
  );
}
