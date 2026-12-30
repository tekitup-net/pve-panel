// TekitUp: CI runners, a service beside the servers: a machine of ours that runs the jobs of one project, and that
// nobody signs in to. The API is src/runners/runners.controller.ts.
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import type { Forge, NewRunner, RunnerList } from '../../../src/runners/runners.types.ts';
import { get, post } from '../../shared/api.ts';
import { osIcon } from '../../shared/icons.ts';
import { api, confirmAction, esc, fail, toast } from '../../shared/ui.ts';

export interface RunnersProps {
  /** The list as it is now: the menu counts the runners. */
  seen(list: RunnerList): void;
}

const EVERY = 5_000; // a runner comes online by itself

interface ForgeInfo { label: string; icons: string[]; url: string; example: string; token: string; help: string }
// url: what the forge wants, see web/customer/runner-setup.sh.
// icons: their logos, in web/shared/icons.ts. help: where the forge gives the token.
const FORGES: Record<Forge, ForgeInfo> = {
  github: { label: 'GitHub', icons: ['github'], url: 'Repository', example: 'https://github.com/you/project', token: 'Registration token',
    help: 'Settings → Actions → Runners → New self-hosted runner' },
  gitlab: { label: 'GitLab', icons: ['gitlab'], url: 'Address', example: 'https://gitlab.com', token: 'glrt-…',
    help: 'Settings → CI/CD → Runners → New project runner' },
  forgejo: { label: 'Forgejo / Codeberg', icons: ['forgejo', 'codeberg'], url: 'Address', example: 'https://codeberg.org', token: 'Registration token',
    help: 'Settings → Actions → Runners → Create new runner' },
  gitea: { label: 'Gitea', icons: ['gitea'], url: 'Address', example: 'https://gitea.com', token: 'Registration token',
    help: 'Settings → Actions → Runners → Create new runner' },
};
// provision-fr-mlh1 writes the state: one that this page does not know yet shows as it is.
const STATES: Record<string, [look: string, words: string]> = {
  asked: ['pill-busy', 'Waiting for a machine…'], starting: ['pill-busy', 'Starting, a few minutes…'], online: ['pill-running', 'Online'],
  failed: ['pill-failed', 'Failed'], deleting: ['pill-busy', 'Deleting…'],
};

/** The logos of a forge as icons.ts draws them, and its name for who does not see them. */
function ForgeLogo({ forge }: { forge: Forge }) {
  const known: ForgeInfo | undefined = FORGES[forge];
  const label = known?.label ?? forge;
  const drawn = `${(known?.icons ?? []).map((i) => osIcon(i, 22)).join('')}<span class="sr-only">${esc(label)}</span>`;
  return <span className="forge-logo" title={label} dangerouslySetInnerHTML={{ __html: drawn }} />;
}

export function Runners({ seen }: RunnersProps) {
  const list = useQuery({ queryKey: ['runners'], queryFn: () => get<RunnerList>('/api/runners'), refetchInterval: EVERY });
  useEffect(() => { if (list.data) seen(list.data); }, [list.data]);
  useEffect(() => { if (list.error) fail(list.error); }, [list.errorUpdatedAt]);

  if (!list.data) return <div className="detail-inner"><p className="muted">Loading…</p></div>;
  const { runners, max, member } = list.data;

  const remove = async (id: number) => {
    if (!await confirmAction('Delete this runner? Its machine is erased. Remove it in your forge too: it stays there as "offline".', 'Delete')) return;
    try {
      await api(`/api/runners/${id}`, { method: 'DELETE' });
      await list.refetch();
    } catch (err) { fail(err); }
  };

  return (
    <div className="detail-inner">
      <div className="detail-head">
        <div>
          <h1>CI runners</h1>
          <p className="muted plan-line">Your own CI machine: 2 cores, 4 GB, 30 GB disk, Docker.</p>
        </div>
      </div>
      <div id="runner-list">
        {runners.length ? (
          <div className="table-wrap">
            <table className="table runner-table">
              <thead><tr><th>Forge</th><th>Project</th><th>State</th><th>Started</th><th><span className="sr-only">Delete</span></th></tr></thead>
              <tbody>
                {runners.map((r) => (
                  <tr key={r.id}>
                    <td><ForgeLogo forge={r.forge} /></td>
                    <td className="mono">{r.url.replace(/^https:\/\//, '')}</td>
                    <td>
                      <span className={`pill ${STATES[r.state]?.[0] ?? ''}`}>{STATES[r.state]?.[1] ?? r.state}</span>
                      {r.error && <div className="small muted">{r.error}</div>}
                    </td>
                    <td className="muted">{new Date(`${r.createdAt.replace(' ', 'T')}Z`).toLocaleDateString()}</td>
                    <td className="actions">
                      {r.state !== 'deleting' && <button className="btn danger" data-delete-runner={r.id} onClick={() => remove(r.id)}>Delete</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="muted">No runners yet.</p>}
      </div>
      <h2 className="h2">Start a runner</h2>
      <div id="runner-new">
        {!member ? <p className="muted">Your account is not on our list of members: ask us in <a href="#support">Support</a> to be added.</p>
          : !max ? <p className="muted">CI runners are not open for your account yet: ask us in <a href="#support">Support</a>.</p>
            : runners.length >= max ? <p className="muted">You have {runners.length} of {max} runner{max === 1 ? '' : 's'}. Delete one to start another.</p>
              : <RunnerForm refresh={list.refetch} />}
      </div>
    </div>
  );
}

// The list refreshes around this form without touching it: someone may be typing a token.
function RunnerForm({ refresh }: { refresh(): Promise<unknown> }) {
  const [forge, setForge] = useState<Forge>('github');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { url, example, token, help } = FORGES[forge];

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    setError('');
    if (!form.reportValidity()) return;
    const typed = new FormData(form);
    setBusy(true);
    try {
      await post('/api/runners', { forge, url: String(typed.get('url')).trim(), token: String(typed.get('token')).trim() } satisfies NewRunner);
      toast('The runner is starting. It is online in a few minutes.');
      form.reset();
      setForge('github');
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <form id="runner-form" className="runner-form" noValidate autoComplete="off" onSubmit={submit}>
        <div className="choices" role="radiogroup" aria-label="Forge">
          {(Object.keys(FORGES) as Forge[]).map((id, i) => (
            <label key={id} className="choice">
              <input type="radio" name="forge" value={id} defaultChecked={!i} onChange={() => setForge(id)} />
              <span className="os-tile choice-ico os-linux" dangerouslySetInnerHTML={{ __html: osIcon(FORGES[id].icons[0], 18) }} />
              <span><strong>{FORGES[id].label}</strong></span>
            </label>
          ))}
        </div>
        <label>
          <span id="runner-url-label">{url}</span>
          <input name="url" type="url" required maxLength={300} spellCheck={false} placeholder={example} />
        </label>
        <label>
          Token
          <input name="token" required maxLength={300} spellCheck={false} autoComplete="off" placeholder={token} />
          <span className="hint" id="runner-help">{help}</span>
        </label>
        <div className="row"><button className="btn primary" disabled={busy}>Start the runner</button></div>
        <p className="hint">For private projects only.</p>
      </form>
      <p id="runner-error" className="form-error" role="alert">{error}</p>
    </>
  );
}
