// TekitUp: CI runners, a service beside the servers: a machine of ours that runs the jobs of one project, and that
// nobody signs in to. The API is src/runners/runners.controller.ts.
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import type { Forge, NewRunner, RunnerList } from '../../../src/runners/runners.types.ts';
import { get, post } from '../../shared/api.ts';
import { osIcon } from '../../shared/icons.ts';
import { api, confirmAction, esc, fail, toast } from '../../shared/ui.ts';
import { rich, t, when } from '../../shared/lang.ts';
import { toSupport } from '../support/link.tsx';

export interface RunnersProps {
  /** The list as it is now: the menu counts the runners. */
  seen(list: RunnerList): void;
}

const EVERY = 5_000; // a runner comes online by itself

// help: the menus of the forge, as the forge names them.
interface ForgeInfo { label: string; icons: string[]; url: string; example: string; token: string; help: string }
// url: what the forge wants, see web/customer/runner-setup.sh.
// icons: their logos, in web/shared/icons.ts. help: where the forge gives the token.
const FORGES: Record<Forge, ForgeInfo> = {
  github: { label: 'GitHub', icons: ['github'], url: t('Repository'), example: 'https://github.com/you/project', token: t('Registration token'),
    help: 'Settings → Actions → Runners → New self-hosted runner' },
  gitlab: { label: 'GitLab', icons: ['gitlab'], url: t('Address'), example: 'https://gitlab.com', token: 'glrt-…',
    help: 'Settings → CI/CD → Runners → New project runner' },
  forgejo: { label: 'Forgejo / Codeberg', icons: ['forgejo', 'codeberg'], url: t('Address'), example: 'https://codeberg.org', token: t('Registration token'),
    help: 'Settings → Actions → Runners → Create new runner' },
  gitea: { label: 'Gitea', icons: ['gitea'], url: t('Address'), example: 'https://gitea.com', token: t('Registration token'),
    help: 'Settings → Actions → Runners → Create new runner' },
};
// provision-fr-mlh1 writes the state: one that this page does not know yet shows as it is.
const STATES: Record<string, [look: string, words: string]> = {
  asked: ['pill-busy', t('Waiting for a machine…')], starting: ['pill-busy', t('Starting, a few minutes…')], online: ['pill-running', t('Online')],
  failed: ['pill-failed', t('Failed')], deleting: ['pill-busy', t('Deleting…')],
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

  if (!list.data) return <div className="detail-inner"><p className="muted">{t('Loading…')}</p></div>;
  const { runners, max, member } = list.data;

  const remove = async (id: number) => {
    if (!await confirmAction(t('Delete this runner? Its machine is erased. Remove it in your forge too: it stays there as "offline".'), t('Delete'))) return;
    try {
      await api(`/api/runners/${id}`, { method: 'DELETE' });
      await list.refetch();
    } catch (err) { fail(err); }
  };

  return (
    <div className="detail-inner">
      <div className="detail-head">
        <div>
          <h1>{t('CI runners')}</h1>
          <p className="muted plan-line">{t('Your own CI machine: 2 cores, 4 GB, 30 GB disk, Docker.')}</p>
        </div>
      </div>
      <div id="runner-list">
        {runners.length ? (
          <div className="table-wrap">
            <table className="table runner-table">
              <thead><tr><th>{t('Forge')}</th><th>{t('Project')}</th><th>{t('State')}</th><th>{t('Started')}</th><th><span className="sr-only">{t('Delete')}</span></th></tr></thead>
              <tbody>
                {runners.map((r) => (
                  <tr key={r.id}>
                    <td><ForgeLogo forge={r.forge} /></td>
                    <td className="mono">{r.url.replace(/^https:\/\//, '')}</td>
                    <td>
                      <span className={`pill ${STATES[r.state]?.[0] ?? ''}`}>{STATES[r.state]?.[1] ?? r.state}</span>
                      {r.error && <div className="small muted">{r.error}</div>}
                    </td>
                    <td className="muted">{when(r.createdAt)}</td>
                    <td className="actions">
                      {r.state !== 'deleting' && <button className="btn danger" data-delete-runner={r.id} onClick={() => remove(r.id)}>{t('Delete')}</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="muted">{t('No runners yet.')}</p>}
      </div>
      <h2 className="h2">{t('Start a runner')}</h2>
      <div id="runner-new">
        {!member ? <p className="muted">{rich('Your account is not on our list of members: ask us in <a>Support</a> to be added.', { a: toSupport })}</p>
          : !max ? <p className="muted">{rich('CI runners are not open for your account yet: ask us in <a>Support</a>.', { a: toSupport })}</p>
            : runners.length >= max ? <p className="muted">{max === 1 ? t('You have 1 of 1 runner. Delete one to start another.') : t('You have {n} of {max} runners. Delete one to start another.', { n: runners.length, max })}</p>
              : <RunnerForm refresh={list.refetch} />}
      </div>
    </div>
  );
}

// The list refreshes around this form without touching it: someone may be typing a token.
function RunnerForm({ refresh }: { refresh(): Promise<unknown> }) {
  const [forge, setForge] = useState<Forge>('github');
  // field: the one that the server refused. The sentence goes under it, and leaves as soon as the person types.
  const [error, setError] = useState<{ text: string; field?: string }>({ text: '' });
  const under = (field: string) => error.field === field && <span id="runner-error" className="form-error" role="alert">{error.text}</span>;
  const [busy, setBusy] = useState(false);
  const { url, example, token, help } = FORGES[forge];

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    setError({ text: '' });
    if (!form.reportValidity()) return;
    const typed = new FormData(form);
    setBusy(true);
    try {
      const field = (name: string) => String(typed.get(name) ?? '').trim();
      await post('/api/runners', { forge, url: field('url'), token: field('token'), uuid: field('uuid') || undefined, labels: field('labels') || undefined } satisfies NewRunner);
      toast(t('The runner is starting. It is online in a few minutes.'));
      form.reset();
      setForge('github');
      await refresh();
    } catch (err) {
      setError({ text: (err as Error).message, field: (err as { more?: { field?: string } }).more?.field });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <form id="runner-form" className="runner-form" noValidate autoComplete="off" onSubmit={submit} onInput={() => error.text && setError({ text: '' })}>
        <div className="choices" role="radiogroup" aria-label={t('Forge')}>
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
          <input name="url" type="url" required maxLength={300} spellCheck={false} placeholder={example} aria-invalid={error.field === 'url' || undefined} />
          {under('url')}
        </label>
        <label>
          {t('Token')}
          <input name="token" required maxLength={300} spellCheck={false} autoComplete="off" placeholder={token} aria-invalid={error.field === 'token' || undefined} />
          {under('token')}
          <span className="hint" id="runner-help">{help}</span>
        </label>
        {forge === 'forgejo' && (
          <label>
            UUID
            <input name="uuid" maxLength={36} spellCheck={false} autoComplete="off" placeholder="33834eef-e758-48c4-a676-1745426747aa" aria-invalid={error.field === 'uuid' || undefined} />
            {under('uuid')}
            <span className="hint">{t('Leave empty if your forge gives only a token.')}</span>
          </label>
        )}
        {(forge === 'forgejo' || forge === 'gitea') && (
          <label>
            {t('Labels')}
            <input name="labels" maxLength={300} spellCheck={false} placeholder="ubuntu-latest:docker://node:lts" aria-invalid={error.field === 'labels' || undefined} />
            {under('labels')}
          </label>
        )}
        <div className="row"><button className="btn primary" disabled={busy}>{t('Start the runner')}</button></div>
        <p className="hint">{t('For private projects only.')}</p>
      </form>
      {!error.field && <p id="runner-error" className="form-error" role="alert">{error.text}</p>}
    </>
  );
}
