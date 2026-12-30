// TekitUp: websites, a service beside the servers. A name under our domain for one of their servers: the gateway sends
// ports 80 and 443 to it, for visitors without IPv6 too. The API is src/sites/sites.controller.ts.
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import type { NewSite, Site, SiteAdded, SiteList } from '../../../src/sites/sites.types.ts';
import type { Server } from '../../../src/vms/vms.types.ts';
import { get, post } from '../../shared/api.ts';
import { api, confirmAction, fail, toast } from '../../shared/ui.ts';

export interface SitesProps {
  servers: Server[];
  /** What the panel knew already: the page is on screen at once. */
  known: SiteList;
  /** The list as it is now: the menu counts the names. */
  seen(list: SiteList): void;
}

export function Sites({ servers, known, seen }: SitesProps) {
  const list = useQuery({ queryKey: ['sites'], queryFn: () => get<SiteList>('/api/sites'), initialData: known });
  useEffect(() => { seen(list.data); }, [list.data]);
  useEffect(() => { if (list.error) fail(list.error); }, [list.errorUpdatedAt]);
  const { domain, max, sites } = list.data;
  const own = servers.filter((v) => !v.sharedBy && v.state === 'ready');
  /** The name of the server as the list of the servers shows it. */
  const serverOf = (site: Site) => servers.find((v) => v.vmid === site.vmid)?.name ?? site.server;

  const remove = async (name: string) => {
    if (!await confirmAction(`Remove ${name}.${domain}? Anybody can take this name after you.`, 'Remove')) return;
    try {
      await api(`/api/sites/${encodeURIComponent(name)}`, { method: 'DELETE' });
      await list.refetch();
    } catch (err) { fail(err); }
  };

  return (
    <div className="detail-inner">
      <div className="detail-head">
        <div>
          <h1>Websites</h1>
          <p className="muted plan-line">A name for your server, for visitors with IPv4 or IPv6.</p>
        </div>
      </div>
      {sites.length ? (
        <div className="table-wrap">
          <table className="table runner-table">
            <thead><tr><th>Name</th><th>Server</th><th><span className="sr-only">Remove</span></th></tr></thead>
            <tbody>
              {sites.map((s) => (
                <tr key={s.name}>
                  {/* In http: it answers before the person has a certificate, and their server redirects once it has one. */}
                  <td><a href={`http://${s.name}.${domain}`} target="_blank" rel="noopener">{s.name}.{domain}</a></td>
                  <td>{serverOf(s)}</td>
                  <td className="actions"><button className="btn danger" data-remove-site={s.name} onClick={() => remove(s.name)}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="muted">No websites yet.</p>}
      <h2 className="h2">Add a name</h2>
      {sites.length >= max ? <p className="muted">You have {sites.length} of {max} names. Remove one to add another.</p>
        : !own.length ? <p className="muted">You need a server first.</p>
          : <SiteForm domain={domain} servers={own} refresh={list.refetch} />}
    </div>
  );
}

function SiteForm({ domain, servers, refresh }: { domain: string; servers: Server[]; refresh(): Promise<unknown> }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const typed = new FormData(form);
    setError('');
    setBusy(true);
    try {
      const { host } = await post<SiteAdded>('/api/sites', { name: String(typed.get('name')), vmid: Number(typed.get('vmid')) } satisfies NewSite);
      toast(`${host} leads to your server in a few seconds.`);
      form.reset();
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <form id="site-form" className="runner-form" noValidate autoComplete="off" onSubmit={submit}>
        <label>
          Name
          <span className="with-button site-name">
            <input name="name" required minLength={3} maxLength={30} pattern="[a-z0-9][a-z0-9\-]+[a-z0-9]" spellCheck={false} placeholder="my-project" />
            <span className="muted">.{domain}</span>
          </span>
        </label>
        <label>
          Server
          <select name="vmid">{servers.map((v) => <option key={v.vmid} value={v.vmid}>{v.name}</option>)}</select>
        </label>
        <div className="row"><button className="btn primary" disabled={busy}>Add</button></div>
        <p className="hint">Your server must answer on port 80, over IPv6. For HTTPS, the certificate is yours, on port 443.</p>
      </form>
      <p id="site-error" className="form-error" role="alert">{error}</p>
    </>
  );
}
