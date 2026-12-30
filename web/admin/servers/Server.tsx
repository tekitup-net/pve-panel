// The page of one machine: whose it is, the name that its owner sees, and what an admin may do to it.
import { useState } from 'react';
import type { AdminServer, AdminUser } from '../../../src/admin/admin.types.ts';
import { Icon } from '../../shared/Icon.tsx';
import { Back } from '../Head.tsx';

export const POWER = {
  start: ['Starting', 'started'], shutdown: ['Shutting down', 'shut down'], reboot: ['Restarting', 'restarted'], stop: ['Stopping', 'stopped'],
} as const;
export type Action = keyof typeof POWER | 'suspend' | 'delete';

/** What a machine is, beyond running or not. In the list and on its page. */
export function Marks({ vm: v }: { vm: AdminServer }) {
  return (
    <>
      {v.type === 'lxc' && <> <span className="tag">container</span></>}
      {v.runner && <> <span className="tag" title={v.runner.url}>CI runner of {v.runner.email}</span></>}
      {v.status === 'missing' && <> <span className="tag warn">deleted in Proxmox</span></>}
      {v.state === 'creating' && <> <span className="tag">being created</span></>}
      {v.state === 'deleting' && <> <span className="tag">being deleted</span></>}
      {v.state === 'failed' && <> <span className="tag warn" title={v.error ?? ''}>{/^Deleting/.test(v.error ?? '') ? 'deleting failed' : 'setup failed'}</span></>}
      {(v.suspended || v.seized) && <> <span className="tag warn">suspended</span></>}
    </>
  );
}

interface ServerProps {
  vm: AdminServer;
  users: AdminUser[];
  assign(vm: AdminServer, userId: number | null, label: string): Promise<void>;
  run(vm: AdminServer, action: Action): void;
}

export function Server({ vm: v, users, assign, run }: ServerProps) {
  const [owner, setOwner] = useState(String(v.userId ?? ''));
  const [label, setLabel] = useState(v.label ?? '');
  const [saving, setSaving] = useState(false);
  const save = (userId: string) => { setSaving(true); assign(v, userId ? Number(userId) : null, label.trim()); };
  // Power, suspension and deletion: only for a server that somebody has, and that Proxmox still has.
  const theirs = v.userId !== null && v.status !== 'missing';
  const ready = v.state === 'ready';
  const on = v.status === 'running';
  const button = (action: Action, icon: string, words: string, danger = false) => (
    <button className={danger ? 'btn danger' : 'btn'} data-server-action={action} onClick={() => run(v, action)}><Icon name={icon} size={16} /><span>{words}</span></button>
  );
  return (
    <div data-server={v.vmid}>
      <Back to="servers" label="Servers" />
      <div className="detail-head">
        <div>
          <h1>{v.name || `Server ${v.vmid}`}</h1>
          <p className="muted plan-line fact-line">
            {v.status !== 'missing' && <span className={on ? 'pill pill-running' : 'pill'} data-status={v.status}>{on ? 'Running' : 'Stopped'}</span>}
            <span>#{v.vmid}{v.node && ` · ${v.node}`}</span>
            <Marks vm={v} />
          </p>
        </div>
      </div>
      {v.state === 'failed' && v.error && <div className="notice warn" role="status"><p>{v.error}</p></div>}
      <dl className="set-list">
        <div>
          <dt>Customer</dt>
          <dd>
            <select
              data-owner=""
              aria-label="Customer"
              disabled={saving || !!v.runner || (v.status === 'missing' && !v.userId)}
              value={owner}
              // Saved at once.
              onChange={(e) => { setOwner(e.target.value); save(e.target.value); }}
            >
              <option value="">Not assigned</option>
              {users.map((u) => <option key={u.id} value={u.id}>{u.email}</option>)}
            </select>
          </dd>
        </div>
        <div>
          <dt>Name shown to the customer</dt>
          <dd>
            <input
              data-label=""
              value={label}
              placeholder={v.name || `Server ${v.vmid}`}
              maxLength={80}
              aria-label="Name shown to the customer"
              disabled={saving || !v.userId}
              onChange={(e) => setLabel(e.target.value)}
              // Saved when the field is left with another name in it, and Enter leaves it.
              onBlur={() => { if (label !== (v.label ?? '')) save(owner); }}
              onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
            />
          </dd>
        </div>
        {theirs && ready && (
          <div>
            <dt>Power</dt>
            <dd className="row">
              {on ? <>{button('shutdown', 'power', 'Shut down')}{button('reboot', 'restart', 'Restart')}{button('stop', 'stop', 'Force stop')}</> : button('start', 'play', 'Start')}
            </dd>
          </div>
        )}
        {theirs && (
          <div>
            <dt>Suspension</dt>
            <dd className="row">{v.suspended ? button('suspend', 'shield', 'Lift suspension') : button('suspend', 'shield', 'Suspend', true)}</dd>
          </div>
        )}
        {theirs && (ready || v.state === 'failed') && (
          <div>
            <dt>Deletion</dt>
            <dd className="row">{button('delete', 'trash', 'Delete server', true)}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}
