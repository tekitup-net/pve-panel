// TekitUp: what changes the server itself, away from the graphs. Only for its owner.
import type { FormEvent } from 'react';
import type { ServerDetail } from '../../../src/vms/detail.types.ts';
import { post } from '../../shared/api.ts';
import { Icon } from '../../shared/Icon.tsx';
import { api, fail, promptText } from '../../shared/ui.ts';
import { coresOf, gbOf } from './words.ts';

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
    const name = await promptText('Name of this server', { value: vm.name, hint: 'Only in this panel. Empty: its usual name.' });
    if (name === null) return;
    try {
      await api(`/api/vms/${vmid}`, { method: 'PATCH', body: { name } });
      await reload();
    } catch (err) { fail(err); }
  };
  const reinstall = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const [system, keys] = [String(f.get('system')), String(f.get('sshKeys'))];
    const sure = await promptText(`Erase this server and install ${systems?.[system]}?`, {
      hint: 'Nothing can be recovered. Type ERASE to confirm.', okLabel: 'Erase and reinstall', pattern: 'ERASE', danger: true,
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
          <h2>Name</h2>
          <p className="muted">{vm.name}</p>
        </div>
        <button className="btn" data-rename="" onClick={rename}>Rename…</button>
      </div>
      {vm.resizable && (
        <div className="setting">
          <div>
            <h2>Size</h2>
            <p className="muted">{vm.resizing ? 'Changing the size…' : `${coresOf(vm.cores)}, ${gbOf(vm.memoryMb ?? 0)} memory, ${vm.diskGb} GB disk. Nothing is erased when you change it.`}</p>
          </div>
          {!vm.resizing && systems && <button className="btn" data-resize="" onClick={resize}>Change size…</button>}
        </div>
      )}
      {systems && (
        <form className="danger-zone" id="reinstall-system" onSubmit={reinstall}>
          <div>
            <h2>Reinstall</h2>
            <p className="muted">Start again with a new system. Everything on the server is erased, snapshots too.
              Its addresses and its size stay. It takes a few minutes.</p>
            <label>System <select name="system">{Object.entries(systems).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
            {/* For a new system only: cloud-init reads the keys at the first start. */}
            <label>SSH public keys
              <textarea name="sshKeys" rows={3} maxLength={8000} spellCheck={false} placeholder="ssh-ed25519 AAAA… you@laptop" defaultValue={sshKeys} />
              <span className="hint">Optional, one per line. To connect with <span className="mono">ssh student@</span> and the address of the server.
                No key yet? Run <span className="mono">ssh-keygen</span> on your computer, and paste the file that ends with <span className="mono">.pub</span>.
                Kept here for your next reinstall.</span>
            </label>
          </div>
          <button className="btn danger"><Icon name="restart" /><span>Reinstall…</span></button>
        </form>
      )}
      {vm.deletable && (
        <div className="danger-zone">
          <div>
            <h2>Delete server</h2>
            <p className="muted">Permanently deletes the server, its disks and snapshots. {running ? 'Shut it down first.' : 'This cannot be undone.'}</p>
          </div>
          <button className="btn danger" data-delete-server="" disabled={running} onClick={remove}><Icon name="trash" /><span>Delete server</span></button>
        </div>
      )}
    </>
  );
}
