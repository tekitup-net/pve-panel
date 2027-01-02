// TekitUp: what changes the server itself, away from the graphs. Only for its owner.
import type { FormEvent } from 'react';
import type { ServerDetail } from '../../../src/vms/detail.types.ts';
import { post } from '../../shared/api.ts';
import { Icon } from '../../shared/Icon.tsx';
import { api, confirmAction, fail, promptText } from '../../shared/ui.ts';
import { coresOf, gbOf } from './words.ts';
import { rich, t } from '../../shared/lang.ts';

interface Props {
  vm: ServerDetail;
  /** The SSH keys the person gave last. */
  sshKeys: string;
  /** Reads the list of servers and this server again, the account too with `account`. */
  reload(account?: boolean): Promise<void>;
  /** Shows the form of a new size. */
  resize(): void;
  /** Asks to delete the server. */
  remove(): void;
}

export function Settings({ vm, sshKeys, reload, resize, remove }: Props) {
  const { vmid, systems } = vm;
  const running = vm.status === 'running';

  const rename = async () => {
    const name = await promptText(t('Name of this server'), { value: vm.name, hint: t('Only in this panel. Empty: its usual name.'), okLabel: t('Save') });
    if (name === null) return;
    try {
      await api(`/api/vms/${vmid}`, { method: 'PATCH', body: { name } });
      await reload();
    } catch (err) { fail(err); }
  };
  const rescue = async (on: boolean) => {
    if (on && !(await confirmAction(t('Restart this server on the rescue system? Running programs will be closed.'), t('Restart in rescue mode')))) return;
    try {
      await post(`/api/vms/${vmid}/rescue`, { on });
      await reload();
    } catch (err) { fail(err); }
  };
  const reinstall = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const [system, keys] = [String(f.get('system')), String(f.get('sshKeys'))];
    const sure = await promptText(t('Erase this server and install {system}?', { system: systems?.[system] ?? '' }), {
      hint: t('Nothing can be recovered. Type ERASE to confirm.'), okLabel: t('Erase and reinstall'), pattern: 'ERASE', danger: true,
    });
    if (!sure) return;
    try {
      await post(`/api/vms/${vmid}/system`, { system, sshKeys: keys });
      await reload(true);
    } catch (err) { fail(err); }
  };

  return (
    <>
      <div className="setting">
        <div>
          <h2>{t('Name')}</h2>
          <p className="muted">{vm.name}</p>
        </div>
        <button className="btn" data-rename="" onClick={rename}>{t('Rename…')}</button>
      </div>
      {vm.resizable && (
        <div className="setting">
          <div>
            <h2>{t('Size')}</h2>
            <p className="muted">{vm.resizing ? t('Changing the size…') : t('{cores}, {memory} memory, {disk} GB disk. Nothing is erased when you change it.', { cores: coresOf(vm.cores), memory: gbOf(vm.memoryMb ?? 0), disk: vm.diskGb ?? 0 })}</p>
          </div>
          {!vm.resizing && systems && <button className="btn" data-resize="" onClick={resize}>{t('Change size…')}</button>}
        </div>
      )}
      {vm.resizable && vm.type === 'qemu' && (
        <div className="setting" id="rescue">
          <div>
            <h2>{t('Rescue mode')}</h2>
            <p className="muted">{{
              off: t('For a server that no longer starts: it starts on a rescue system, and its disk is not touched.'),
              asked: t('Starting the rescue system…'),
              on: t('This server runs a rescue system. Open its console: lsblk shows your disk, setkmap changes the keyboard.'),
              leaving: t('Starting on its own disk again…'),
            }[vm.rescue ?? 'off']}</p>
          </div>
          {!vm.rescue && <button className="btn" data-rescue="on" onClick={() => rescue(true)}>{t('Start in rescue mode…')}</button>}
          {(vm.rescue === 'asked' || vm.rescue === 'on') && <button className="btn" data-rescue="off" onClick={() => rescue(false)}>{t('Back to normal start')}</button>}
        </div>
      )}
      {systems && (
        <form className="danger-zone" id="reinstall-system" onSubmit={reinstall}>
          <div>
            <h2>{t('Reinstall')}</h2>
            <p className="muted">{t('Start again with a new system. Everything on the server is erased, snapshots too. Its addresses and its size stay. It takes a few minutes.')}</p>
            <label>{t('System')} <select name="system">{Object.entries(systems).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
            {/* For a new system only: cloud-init reads the keys at the first start. */}
            <label>{t('SSH public keys')}
              <textarea name="sshKeys" rows={3} maxLength={8000} spellCheck={false} placeholder="ssh-ed25519 AAAA… you@laptop" defaultValue={sshKeys} />
              <span className="hint">{rich('Optional, one per line. To connect with <m>ssh student@</m> and the address of the server. No key yet? Run <m>ssh-keygen</m> on your computer, and paste the file that ends with <m>.pub</m>. Kept here for your next reinstall.', { m: (s) => <span className="mono">{s}</span> })}</span>
            </label>
          </div>
          <button className="btn danger"><Icon name="restart" /><span>{t('Reinstall…')}</span></button>
        </form>
      )}
      {vm.deletable && (
        <div className="danger-zone">
          <div>
            <h2>{t('Delete server')}</h2>
            <p className="muted">{t('Permanently deletes the server, its disks and snapshots.')} {running ? t('Shut it down first.') : t('This cannot be undone.')}</p>
          </div>
          <button className="btn danger" data-delete-server="" disabled={running} onClick={remove}><Icon name="trash" /><span>{t('Delete server')}</span></button>
        </div>
      )}
    </>
  );
}
