// TekitUp: the page "Servers": the servers of a person, their quota, and the form that asks for one more.
// The panel only writes the request; provision-fr-mlh1 makes the server (see "how a request travels" in src/db.ts).
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import type { Account, Asked, Limits, NewServer, Quota, Server, Size } from '../../../src/vms/vms.types.ts';
import { get, post } from '../../shared/api.ts';
import { Icon } from '../../shared/Icon.tsx';
import { osIcon } from '../../shared/icons.ts';
import { bytes, fail, pct } from '../../shared/ui.ts';
import { MEMORY_STEPS_MB, OS_NAMES, coresOf, gbOf, statusOf, statusWord } from '../server/words.ts';
import { rich, t } from '../../shared/lang.ts';
import { toSupport } from '../support/link.tsx';

export interface HomeProps {
  servers: Server[];
  account: Account;
  /** The servers with an action of the person still running: "Working…". */
  busy: ReadonlySet<number>;
  /** The person asked for one more server: the form shows. */
  choosing: boolean;
  /** Just signed in: provision-fr-mlh1 gives a new account its server, or the choice of one, in a few seconds. */
  fresh: boolean;
  open(vmid: number): void;
  /** Shows the form. The panel reads the account more often while a person waits for it. */
  choose(): void;
  /** The request went to the API, which took it or refused it: the account is to read again. */
  sent(ok: boolean): Promise<void>;
}

const NOTHING: Limits = { servers: 0, cores: 0, memoryMb: 0, diskGb: 0 };

/** The logo of a system. Its drawing is ours (icons.ts) or a file of the branding folder, never what a person wrote. */
function OsTile({ os, cls, size }: { os: string | null; cls: string; size: number }) {
  return <span className={`os-tile ${cls}`} dangerouslySetInnerHTML={{ __html: osIcon(os, size) }} />;
}

export function Home({ servers, account, busy, choosing, fresh, open, choose, sent }: HomeProps) {
  const n = servers.length;
  const running = servers.filter((v) => v.state === 'ready' && v.status === 'running').length;
  const own = servers.some((v) => !v.sharedBy);
  const card = own || !!account.asked;

  // Reading the quota reads the configuration of each server: only when the list or the offer changed, not every 10 s.
  const look = [
    ...servers.map((v) => [v.vmid, v.state, v.status, v.progress, v.linkRequests, v.resizing, v.rescue].join('/')),
    !!account.systems, account.system, account.room, account.full, account.refused,
  ].join();
  const quota = useQuery({
    queryKey: ['quota', look], queryFn: () => get<Quota>('/api/quota'), enabled: card, placeholderData: keepPreviousData,
  });
  const usage = card ? quota.data?.usage : undefined;
  const limits = (card ? quota.data?.limits : undefined) ?? account.limits;
  // Somebody without a server of their own uses nothing, such as after deleting the last one.
  const used = (own && usage) || NOTHING;
  const left = {
    servers: limits.servers - used.servers,
    cores: limits.cores - used.cores,
    memoryMb: limits.memoryMb - used.memoryMb,
    diskGb: limits.diskGb - used.diskGb,
  };
  const blocked = left.servers < 1 || left.cores < 1 || left.memoryMb < 2048 || left.diskGb < 32;
  // Why the button "New server" is grey, or ''. The quota just below it shows the numbers.
  const why = account.system ? t('One at a time: wait until the new server is ready')
    : left.servers < 1 ? t('You have {n} servers, the most for one person', { n: limits.servers })
    : blocked ? t('Your quota is used: make a server smaller, or delete one') : '';

  const lede = n && (own || !account.systems)
    ? `${n === 1 ? t('1 server, {running} running.', { running }) : t('{n} servers, {running} running.', { n, running })}${
      own && account.full ? ` ${t('We had no room for the new one you asked for: try a smaller one, or ask us in Support.')}` : ''}`
    : account.systems ? t('Your server is waiting for you. Choose its system and its size.')
    : account.system ? t('Your server with {system} is being created. It appears here in a few minutes.', { system: account.system })
    : account.refused ? t('You have no servers.')
    : fresh ? t('One moment, we are getting your account ready…')
    : t('You have no servers yet. When your provider adds one to your account, it appears here.');

  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (choosing) page.current?.querySelector<HTMLInputElement>('#choose-system input')?.focus();
  }, [choosing]);

  async function newServer() {
    try {
      await quota.refetch({ throwOnError: true }); // the form says what is left now
      choose();
    } catch (err) { fail(err); }
  }

  return (
    <div className="page" ref={page}>
      <header className="page-head">
        <div>
          <h1>{t('Servers')}</h1>
          <p className="lede">{lede}</p>
          {account.refused && !n ? (
            <div className="notice warn" role="alert">
              <p>{rich('<b>Your account is not on our list of members.</b> You cannot create a server yet. Ask us in <a>Support</a> to be added: this page then offers you one.', { b: (s) => <strong>{s}</strong>, a: toSupport })}</p>
            </div>
          ) : null}
        </div>
        {own && account.room && !choosing ? (
          <button className="btn primary" data-new-server="" disabled={!!why} title={why || undefined} onClick={newServer}>
            <Icon name="plus" /><span>{t('New server')}</span>
          </button>
        ) : null}
      </header>
      {/* With a server already, behind the button "New server". */}
      {!(own ? choosing : account.systems) ? null : blocked || !account.systems ? (
        <div className="pending" id="choose-system">
          <p>{left.servers < 1 ? t('You have {n} servers, the most for one person.', { n: limits.servers }) : blocked ? t('Your quota is used.') : t('Getting ready…')}</p>
          <p className="muted">{blocked ? rich('Make one of your servers smaller, delete one you no longer need, or ask us in <a>Support</a> if you need more.', { a: toSupport })
            : rich('This takes less than a minute. If it stays like this, tell us in <a>Support</a>.', { a: toSupport })}</p>
        </div>
      ) : <NewServerForm systems={account.systems} left={left} full={account.full} sshKeys={account.sshKeys} sent={sent} />}
      {card ? (
        <section>
          <h2 className="h2">{t('Your quota')}</h2>
          <QuotaCard limits={limits} usage={usage} asked={account.asked} />
        </section>
      ) : null}
      {n || account.asked ? (
        <section className="server-list">
          <h2 className="h2"><Icon name="server" size={18} cls="head-icon" />{t('Servers')}</h2>
          <ul className="rows">
            {servers.map((vm) => <Row key={vm.vmid} vm={vm} busy={busy.has(vm.vmid)} open={open} />)}
            {account.asked ? <AskedRow asked={account.asked} /> : null}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function Row({ vm, busy, open }: { vm: Server; busy: boolean; open(vmid: number): void }) {
  const memShare = vm.maxmem ? vm.mem / vm.maxmem : 0;
  const facts = [
    vm.distro ? OS_NAMES[vm.distro] : vm.os === 'windows' ? 'Windows' : vm.os === 'linux' ? 'Linux' : null,
    vm.cores ? coresOf(vm.cores) : null,
    vm.maxmem ? t('{size} memory', { size: bytes(vm.maxmem) }) : null,
    vm.maxdisk ? t('{size} disk', { size: bytes(vm.maxdisk) }) : null,
  ].filter(Boolean).join(', ');
  return (
    <li>
      <button className="server-row" data-vmid={vm.vmid} onClick={() => open(vm.vmid)}>
        <OsTile os={vm.distro ?? vm.os} cls={`os-${vm.os ?? 'other'}`} size={22} />
        <span className="row-main">
          <span className="row-name">{vm.name}</span>
          <span className="row-facts">
            {vm.sharedBy ? t('Shared by {owner}', { owner: vm.sharedBy }) : facts || (vm.type === 'lxc' ? t('Container') : t('Virtual machine'))}
            {vm.linkRequests ? <>{' '}<span className="tag warn">{t('Connection request')}</span></> : null}
          </span>
        </span>
        <span className={`pill pill-${statusOf(vm, busy)}`}>{statusWord(vm, busy)}</span>
        <span className="row-load" hidden={!(vm.state === 'ready' && vm.status === 'running')}>
          <Load label="CPU" share={vm.cpu} />
          <Load label={t('Memory')} share={memShare} />
        </span>
      </button>
    </li>
  );
}

function Load({ label, share }: { label: string; share: number }) {
  return (
    <span className="load">
      <span className="load-label">{label}</span>
      <span className="meter"><i style={{ width: `${Math.min(100, share * 100)}%` }} /></span>
      <span className="load-val">{pct(share)}</span>
    </span>
  );
}

/** The server that provision-fr-mlh1 is making. The panel knows it only when it is there. */
function AskedRow({ asked: { distro, system, cores, memoryMb = 0, diskGb } }: { asked: Asked }) {
  return (
    <li>
      <div className="server-row waiting" role="status">
        <OsTile os={distro} cls="os-linux" size={22} />
        <span className="row-main">
          <span className="row-name">{t('New server')}</span>
          <span className="row-facts">
            {cores ? t('{system}, {cores}, {memory} memory, {disk} GB disk. It takes a few minutes.', { system: system ?? '', cores: coresOf(cores), memory: gbOf(memoryMb), disk: diskGb ?? 0 })
              : t('{system}. It takes a few minutes.', { system: system ?? '' })}
          </span>
        </span>
        <span className="pill pill-busy">{t('Creating…')}</span>
      </div>
    </li>
  );
}

const QUOTA: [string, keyof Size, (n: number) => string | number][] = [
  [t('CPU cores'), 'cores', (n) => n], [t('Memory'), 'memoryMb', gbOf], [t('Disk'), 'diskGb', (n) => t('{n} GB', { n })],
];

/** The quota, with the server that is being made: it is not in the usage yet. */
function QuotaCard({ limits, usage, asked }: { limits: Limits; usage: Limits | undefined; asked: Asked | null }) {
  return (
    <div className="quota" id="quota">
      {QUOTA.map(([label, key, show]) => {
        const used = usage ? usage[key] + (asked?.[key] || 0) : 0;
        return (
          <div key={key}>
            <p><strong>{label}</strong><span>{usage ? t('{used} of {max} used', { used: show(used), max: show(limits[key]) }) : t('Loading…')}</span></p>
            <span className="meter"><i style={{ width: `${Math.min(100, (used / limits[key]) * 100 || 0)}%` }} /></span>
            <p className="muted">{usage ? t('{n} available', { n: show(Math.max(0, limits[key] - used)) }) : '\u00a0'}</p>
          </div>
        );
      })}
    </div>
  );
}

/** For a new system only: cloud-init reads the keys at the first start. */
export function SshKeysField({ keys }: { keys: string }) {
  return (
    <label>{t('SSH public keys')}
      <textarea name="sshKeys" rows={3} maxLength={8000} spellCheck={false} placeholder="ssh-ed25519 AAAA… you@laptop" defaultValue={keys} />
      <span className="hint">{rich('Optional, one per line. To connect with <m>ssh student@</m> and the address of the server. No key yet? Run <m>ssh-keygen</m> on your computer, and paste the file that ends with <m>.pub</m>. Kept here for your next reinstall.', { m: (s) => <span className="mono">{s}</span> })}</span>
    </label>
  );
}

// The fields keep what the person typed when the page is given new values: only their limits follow the quota.
function NewServerForm({ systems, left, full, sshKeys, sent }: {
  systems: Record<string, string>; left: Size; full: boolean; sshKeys: string;
} & Pick<HomeProps, 'sent'>) {
  const [sending, setSending] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const field = new FormData(e.currentTarget);
    const body: NewServer = {
      system: String(field.get('system')),
      sshKeys: String(field.get('sshKeys')),
      cores: Number(field.get('cores')),
      memoryMb: Number(field.get('memoryMb')),
      diskGb: Number(field.get('diskGb')),
    };
    setSending(true);
    let ok = true;
    try {
      await post('/api/system', body);
    } catch (err) {
      // Refused, such as a wrong key: the form stays, to correct it.
      fail(err);
      setSending(false);
      ok = false;
    }
    await sent(ok);
  }

  return (
    <form className="create-form" id="choose-system" onSubmit={submit}>
      <fieldset>
        <legend>{t('System')}</legend>
        <div className="choices">
          {Object.entries(systems).map(([id, name], i) => (
            <label className="choice" key={id}>
              <input type="radio" name="system" value={id} defaultChecked={!i} />
              <OsTile os={id.split('-')[0]} cls="choice-ico os-linux" size={18} />
              <span><strong>{name}</strong></span>
            </label>
          ))}
        </div>
        <p className="muted">{t('Changing it later erases the server. Not sure? Keep Ubuntu.')}</p>
      </fieldset>
      <fieldset>
        <legend>{t('Size')}</legend>
        <p className="muted">{t('Left in your quota: {cores} CPU cores, {memory} memory, {disk} GB disk. You can change the size later, but a disk never gets smaller.', { cores: left.cores, memory: gbOf(left.memoryMb), disk: left.diskGb })}</p>
        {full ? <p className="form-error" role="alert">{rich('We have no room left for the server you asked for. Try a smaller one, or ask us in <a>Support</a>.', { a: toSupport })}</p> : null}
        <div className="grid-3">
          <label>{t('CPU cores')}
            <input name="cores" type="number" min={1} max={Math.min(16, left.cores)} defaultValue={Math.min(2, left.cores)} required /></label>
          <label>{t('Memory')}
            <select name="memoryMb" defaultValue={Math.min(4096, left.memoryMb)}>
              {/* A new server may have 2 to 64 GB. */}
              {MEMORY_STEPS_MB.filter((m) => m >= 2048 && m <= Math.min(65536, left.memoryMb)).map((m) => <option key={m} value={m}>{gbOf(m)}</option>)}
            </select></label>
          <label>{t('Disk (GB)')}
            <input name="diskGb" type="number" min={32} max={Math.min(500, left.diskGb)} defaultValue={32} required /></label>
        </div>
      </fieldset>
      <fieldset>
        <legend>{t('Sign-in')}</legend>
        <SshKeysField keys={sshKeys} />
        <div><button className="btn primary" disabled={sending}>{t('Create my server')}</button></div>
      </fieldset>
    </form>
  );
}
