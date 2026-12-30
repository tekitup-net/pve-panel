// TekitUp: an abuse report gives the address of the gateway, not the person: who has which name and which port.
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { GatewayList } from '../../../src/admin/admin.types.ts';
import { get } from '../../shared/api.ts';
import { api, confirmAction, fail, toast } from '../../shared/ui.js';
import { Head } from '../Head.tsx';
import { fresh } from '../lists.ts';

export interface GatewayProps {
  /** What the filter holds: the administration keeps it while another page is open. */
  filter: string;
  keepFilter(words: string): void;
}

const some = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

export function Gateway({ filter, keepFilter }: GatewayProps) {
  const gateway = useQuery({ queryKey: ['admin', 'gateway'], queryFn: () => get<GatewayList>('/api/admin/gateway'), ...fresh });
  useEffect(() => { if (gateway.error) fail(gateway.error); }, [gateway.error]);
  if (!gateway.data) return gateway.isError ? null : <p className="muted">Loading…</p>;

  const g = gateway.data;
  const all = [
    ...g.sites.map((s) => ({ address: `${s.name}.${g.domain}`, vmid: s.vmid, to: `Server ${s.vmid}`, email: s.email, path: `sites/${s.name}` })),
    ...g.ports.map((p) => ({ address: `${g.host}:${p.port}`, vmid: p.vmid, to: `Server ${p.vmid}, port ${p.target}${p.proto === 'tcp' ? '' : p.proto === 'udp' ? ' (UDP)' : ' (TCP + UDP)'}`, email: p.email, path: `ports/${p.port}` })),
  ];
  const rows = all.filter((r) => `${r.address} ${r.to} ${r.email}`.toLowerCase().includes(filter.trim().toLowerCase()));

  const remove = async ({ path, address }: (typeof all)[number]) => {
    if (!await confirmAction(`Remove ${address}? Its owner can add another one: to stop them, suspend the server.`, 'Remove')) return;
    try {
      await api(`/api/admin/${path}`, { method: 'DELETE' });
      await gateway.refetch({ throwOnError: true });
      toast(`${address} is removed`);
    } catch (err) { fail(err); }
  };

  return (
    <>
      <Head title="Gateway" line={<span id="gateway-count">{some(g.sites.length, 'website')}, {some(g.ports.length, 'port')}</span>}>
        <input
          type="search"
          id="gateway-filter"
          className="filter"
          placeholder="Filter by address, server or customer"
          aria-label="Filter addresses"
          value={filter}
          onChange={(e) => keepFilter(e.target.value)}
        />
      </Head>
      <div className="table-wrap">
        <table className="table stack">
          <thead><tr><th>Address</th><th>Leads to</th><th>Customer</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody id="gateway-rows">
            {rows.length ? rows.map((r) => (
              <tr key={r.path}>
                <td><code>{r.address}</code></td>
                <td><a href={`#servers-${r.vmid}`}>Server {r.vmid}</a>{r.to.slice(`Server ${r.vmid}`.length)}</td>
                <td>{r.email}</td>
                <td className="actions"><button className="btn danger" data-remove-address={r.path} data-address={r.address} onClick={() => remove(r)}>Remove</button></td>
              </tr>
            )) : <tr><td colSpan={4} className="muted">{all.length ? 'No address matches.' : 'Nothing yet.'}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
