// TekitUp: ports, a service beside the servers. A port of our public IPv4 address for a port of one of their servers:
// what is not a website, for visitors without IPv6. The API is src/ports/ports.controller.ts.
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import type { NewPort, Port, PortAdded, PortList, Proto } from '../../../src/ports/ports.types.ts';
import type { Server } from '../../../src/vms/vms.types.ts';
import { get, post } from '../../shared/api.ts';
import { api, confirmAction, fail, toast } from '../../shared/ui.ts';
import { t } from '../../shared/lang.ts';

export interface PortsProps {
  servers: Server[];
  /** What the panel knew already: the page is on screen at once. */
  known: PortList;
  /** The list as it is now: the menu counts the ports. */
  seen(list: PortList): void;
}

const PROTO: Record<Proto, string> = { tcp: 'TCP', udp: 'UDP', both: 'TCP + UDP' }; // the same in French

export function Ports({ servers, known, seen }: PortsProps) {
  const list = useQuery({ queryKey: ['ports'], queryFn: () => get<PortList>('/api/ports'), initialData: known });
  useEffect(() => { seen(list.data); }, [list.data]);
  useEffect(() => { if (list.error) fail(list.error); }, [list.errorUpdatedAt]);
  const { host, max, ports } = list.data;
  const own = servers.filter((v) => !v.sharedBy && v.state === 'ready');
  /** The name of the server as the list of the servers shows it. */
  const serverOf = (port: Port) => servers.find((v) => v.vmid === port.vmid)?.name ?? port.server;

  const remove = async (port: number) => {
    if (!await confirmAction(t('Remove {address}? Somebody else can get this port after you.', { address: `${host}:${port}` }), t('Remove'))) return;
    try {
      await api(`/api/ports/${port}`, { method: 'DELETE' });
      await list.refetch();
    } catch (err) { fail(err); }
  };

  return (
    <div className="detail-inner">
      <div className="detail-head">
        <div>
          <h1>{t('Ports')}</h1>
          <p className="muted plan-line">{t('A public IPv4 port for your server.')}</p>
        </div>
      </div>
      {ports.length ? (
        <div className="table-wrap">
          <table className="table runner-table">
            <thead><tr><th>{t('Address')}</th><th>{t('Protocol')}</th><th>{t('Server')}</th><th>{t('Port')}</th><th><span className="sr-only">{t('Remove')}</span></th></tr></thead>
            <tbody>
              {ports.map((p) => (
                <tr key={p.port}>
                  <td><code>{host}:{p.port}</code></td>
                  <td>{PROTO[p.proto]}</td>
                  <td>{serverOf(p)}</td>
                  <td>{p.target}</td>
                  <td className="actions"><button className="btn danger" data-remove-port={p.port} onClick={() => remove(p.port)}>{t('Remove')}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="muted">{t('No ports yet.')}</p>}
      <h2 className="h2">{t('Add a port')}</h2>
      {ports.length >= max ? <p className="muted">{t('You have {n} of {max} ports. Remove one to add another.', { n: ports.length, max })}</p>
        : !own.length ? <p className="muted">{t('You need a server first.')}</p>
          : <PortForm servers={own} refresh={list.refetch} />}
    </div>
  );
}

function PortForm({ servers, refresh }: { servers: Server[]; refresh(): Promise<unknown> }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const typed = new FormData(form);
    setError('');
    setBusy(true);
    try {
      const { host, port } = await post<PortAdded>('/api/ports', { vmid: Number(typed.get('vmid')), target: Number(typed.get('target')), proto: typed.get('proto') as Proto } satisfies NewPort);
      toast(t('{address} leads to your server in a few seconds.', { address: `${host}:${port}` }));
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
      <form id="port-form" className="runner-form" noValidate autoComplete="off" onSubmit={submit}>
        <label>
          {t('Server')}
          <select name="vmid">{servers.map((v) => <option key={v.vmid} value={v.vmid}>{v.name}</option>)}</select>
        </label>
        <label>
          {t('Port of your server')}
          <input name="target" type="number" min="1" max="65535" required placeholder="22" />
        </label>
        <label>
          {t('Protocol')}
          <select name="proto">{(Object.keys(PROTO) as Proto[]).map((p) => <option key={p} value={p}>{PROTO[p]}</option>)}</select>
        </label>
        <div className="row"><button className="btn primary" disabled={busy}>{t('Add')}</button></div>
        <p className="hint">{t('Your server must answer on this port, over IPv6.')}</p>
      </form>
      <p id="port-error" className="form-error" role="alert">{error}</p>
    </>
  );
}
