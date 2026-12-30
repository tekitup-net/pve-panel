// The question before an account is deleted: everything that goes with it, and the address to type.
import { useEffect, useRef, useState } from 'react';
import type { AdminUser, DeletionPlan } from '../../../src/admin/admin.types.ts';
import { api, fail, toast } from '../../shared/ui.js';
import { Dialog } from './Dialog.tsx';

/** names: the names of Proxmox, for the servers that have no other name. */
export interface Asked { user: AdminUser; plan: DeletionPlan; names: Map<number, string> }

const typed = (words: FormDataEntryValue | null, email: string) => String(words ?? '').trim().toLowerCase() === email.toLowerCase();

export function Delete({ asked, close, reload }: { asked: Asked | null; close(): void; reload(): Promise<unknown> }) {
  const closed = async (value: string, form: FormData) => {
    close();
    if (!asked || value !== 'ok' || !typed(form.get('confirm'), asked.user.email)) return;
    try {
      await api(`/api/admin/users/${asked.user.id}${form.has('keepAssigned') ? '?keepAssigned=true' : ''}`, { method: 'DELETE' });
      toast(`Deleting ${asked.user.email}`);
      await reload();
    } catch (err) { fail(err); }
  };
  return <Dialog id="delete-user" open={!!asked} closed={closed}>{asked && <Form {...asked} />}</Dialog>;
}

function Form({ user, plan, names }: Asked) {
  const [words, setWords] = useState('');
  const confirm = useRef<HTMLInputElement>(null);
  useEffect(() => confirm.current?.focus(), []);
  const assigned = plan.servers;
  const item = (x: DeletionPlan['servers'][number]) => <li key={x.vmid}><span className="mono">{x.vmid}</span> {x.label || names.get(x.vmid) || ''}</li>;
  return (
    <form method="dialog" id="delete-user-form" className="limits-form">
      <h2 id="du-title" className="h2">Delete {user.email}?</h2>
      <div id="du-plan">
        <p>This deletes the account and everything that belongs to it. It can't be undone.</p>
        <ul className="plan-list">
          {assigned.length > 0 && <li><strong>{assigned.length} server{assigned.length > 1 ? 's' : ''} you assigned</strong>:<ul>{assigned.map(item)}</ul></li>}
          {plan.runners > 0 && <li><strong>{plan.runners} CI runner{plan.runners > 1 ? 's' : ''}</strong>, deleted with {plan.runners > 1 ? 'their machines' : 'its machine'}.</li>}
          {!plan.servers.length && !plan.runners && <li>No servers.</li>}
        </ul>
      </div>
      <label className="check" id="du-keep-wrap" hidden={!assigned.length}>
        <input type="checkbox" name="keepAssigned" />
        <span>Keep the servers you assigned
          <span className="muted">They are only unassigned and keep running.</span>
        </span>
      </label>
      <label>Type the customer's email to confirm{' '}
        <input
          name="confirm"
          autoComplete="off"
          spellCheck={false}
          ref={confirm}
          value={words}
          onChange={(e) => setWords(e.target.value)}
          // Enter would press the first button of the form, which is Cancel.
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            if (typed(words, user.email)) e.currentTarget.closest('dialog')?.close('ok');
          }}
        />
      </label>
      <div className="row end">
        <button value="cancel" className="btn ghost" formNoValidate>Cancel</button>
        <button value="ok" id="du-ok" className="btn danger" disabled={!typed(words, user.email)}>Delete customer</button>
      </div>
    </form>
  );
}
