// TekitUp: the list that provision-fr-mlh1 reads: it makes servers for these people only.
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import type { Student, StudentsAdded } from '../../../src/admin/admin.types.ts';
import { get, post } from '../../shared/api.ts';
import { Icon } from '../../shared/Icon.tsx';
import { api, confirmAction, fail, toast } from '../../shared/ui.js';
import { Dialog } from '../customers/Dialog.tsx';
import { Head } from '../Head.tsx';
import { fresh, utc } from '../lists.ts';

export interface MembersProps {
  /** What the filter holds: the administration keeps it while another page is open. */
  filter: string;
  keepFilter(words: string): void;
}

export function Members({ filter, keepFilter }: MembersProps) {
  const students = useQuery({ queryKey: ['admin', 'students'], queryFn: () => get<Student[]>('/api/admin/students'), ...fresh });
  const [invalid, setInvalid] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  useEffect(() => { if (students.error) fail(students.error); }, [students.error]);
  if (!students.data) return students.isError ? null : <p className="muted">Loading…</p>;

  const add = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    try {
      const done = await post<StudentsAdded>('/api/admin/students', { emails: String(new FormData(form).get('emails')) });
      await students.refetch({ throwOnError: true });
      form.closest('dialog')?.close();
      setInvalid(done.invalid);
      toast(`${done.added} added${done.known ? `, ${done.known} already in the list` : ''}`);
    } catch (err) { fail(err); }
  };
  const remove = async (email: string) => {
    if (!await confirmAction(`Remove ${email} from the list of members? Their servers stay, but they can no longer create, reinstall, resize or delete one.`, 'Remove')) return;
    try {
      await api(`/api/admin/students/${encodeURIComponent(email)}`, { method: 'DELETE' });
      await students.refetch({ throwOnError: true });
      toast(`${email} is no longer in the list`);
    } catch (err) { fail(err); }
  };

  const rows = students.data.filter((s) => s.email.includes(filter.trim().toLowerCase()));
  const n = students.data.length;
  return (
    <>
      <Head title="Members" line={<><span id="members-count">{n}</span> {n === 1 ? 'person' : 'people'} may create servers.</>}>
        <input
          type="search"
          id="members-filter"
          className="filter"
          placeholder="Filter by email"
          aria-label="Filter members"
          value={filter}
          onChange={(e) => keepFilter(e.target.value)}
        />
        <button className="btn primary" data-add-members="" onClick={() => setAdding(true)}><Icon name="plus" /><span>Add members</span></button>
      </Head>
      <div id="members-result">
        {invalid.length > 0 && (
          <div className="notice warn" role="alert">
            <p><strong>Left out, not an email address:</strong> {invalid.join(', ')}</p>
          </div>
        )}
      </div>
      <div className="table-wrap">
        <table className="table stack">
          <thead><tr><th>Email</th><th className="wide-only">Added</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody id="member-rows">
            {rows.length ? rows.map((s) => (
              <tr key={s.email}>
                <td>{s.email}</td>
                <td className="muted wide-only">{utc(s.addedAt).toLocaleDateString()}</td>
                <td className="actions"><button className="btn danger" data-remove-member={s.email} onClick={() => remove(s.email)}>Remove</button></td>
              </tr>
            )) : <tr><td colSpan={3} className="muted">{n ? 'No member matches.' : 'The list is empty.'}</td></tr>}
          </tbody>
        </table>
      </div>
      <Dialog id="add-members" open={adding} closed={() => setAdding(false)}>
        {adding && (
          <form id="members-form" className="limits-form" onSubmit={add}>
            <h2 className="h2">Add members</h2>
            <label>
              Email addresses
              <textarea name="emails" rows={8} required autoFocus placeholder="One per line, or separated by commas or spaces" />
            </label>
            <div className="row end">
              <button type="button" className="btn ghost" onClick={(e) => e.currentTarget.closest('dialog')?.close()}>Cancel</button>
              <button className="btn primary">Add to the list</button>
            </div>
          </form>
        )}
      </Dialog>
    </>
  );
}
