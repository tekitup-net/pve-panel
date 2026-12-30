// TekitUp: the list that provision-fr-mlh1 reads: it makes servers for these people only.
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import type { Student, StudentsAdded } from '../../../src/admin/admin.types.ts';
import { get, post } from '../../shared/api.ts';
import { api, confirmAction, fail, toast } from '../../shared/ui.js';
import { fresh, utc } from '../lists.ts';

export interface MembersProps {
  /** What the filter holds: the administration keeps it while another tab is open. */
  filter: string;
  keepFilter(words: string): void;
}

export function Members({ filter, keepFilter }: MembersProps) {
  const students = useQuery({ queryKey: ['admin', 'students'], queryFn: () => get<Student[]>('/api/admin/students'), ...fresh });
  const [invalid, setInvalid] = useState<string[]>([]);
  useEffect(() => { if (students.error) fail(students.error); }, [students.error]);
  if (!students.data) return students.isError ? null : <p className="muted">Loading…</p>;

  const add = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    try {
      const done = await post<StudentsAdded>('/api/admin/students', { emails: String(new FormData(form).get('emails')) });
      await students.refetch({ throwOnError: true });
      form.reset();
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
  return (
    <>
      <h2 className="h2">Add members</h2>
      <form id="members-form" className="email-form" onSubmit={add}>
        <label>
          Email addresses
          <textarea name="emails" rows={5} required placeholder="One per line, or separated by commas or spaces" />
        </label>
        <p className="muted small" style={{ margin: 0 }}>Only the people of this list can create servers. Somebody else who signs in is told to ask us on Discord.</p>
        <div className="row"><button className="btn primary">Add to the list</button></div>
      </form>
      <div id="members-result">
        {invalid.length > 0 && (
          <div className="notice warn" role="alert">
            <p><strong>Left out, not an email address:</strong> {invalid.join(', ')}</p>
          </div>
        )}
      </div>
      <div className="section-head">
        <h2>Members <span className="muted" id="members-count" style={{ marginLeft: 6 }}>({students.data.length})</span></h2>
        <input
          type="search"
          id="members-filter"
          className="filter"
          placeholder="Filter by email"
          aria-label="Filter members"
          value={filter}
          onChange={(e) => keepFilter(e.target.value)}
        />
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Email</th><th>Added</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody id="member-rows">
            {rows.length ? rows.map((s) => (
              <tr key={s.email}>
                <td>{s.email}</td>
                <td className="muted">{utc(s.addedAt).toLocaleDateString()}</td>
                <td className="actions"><button className="btn danger" data-remove-member={s.email} onClick={() => remove(s.email)}>Remove</button></td>
              </tr>
            )) : <tr><td colSpan={3} className="muted">{students.data.length ? 'No member matches.' : 'The list is empty.'}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
