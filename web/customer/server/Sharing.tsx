// Who else can use a server, and the servers it is connected to over IPv6.
import type { FormEvent } from 'react';
import type { ServerDetail, ServerLink } from '../../../src/vms/detail.types.ts';
import { post } from '../../shared/api.ts';
import { api, confirmAction, fail } from '../../shared/ui.ts';

interface Props {
  vm: ServerDetail;
  /** The address of the person who is signed in. */
  me: string;
  /** Reads the list of servers and this server again. */
  reload(): Promise<void>;
  /** Reads the list of servers again and shows it: this server is not theirs any more. */
  home(): Promise<void>;
}

const LINK_TEXT: Record<ServerLink['state'], string> = {
  asked: 'waiting for its owner to accept',
  received: 'wants to connect',
  opening: 'opening, this takes about a minute',
  open: 'connected',
};

export function Sharing({ vm, me, reload, home }: Props) {
  const { vmid } = vm;

  const unshare = async (email: string) => {
    const leaving = !!vm.sharedBy;
    if (!(await confirmAction(leaving ? 'Leave this server? Only its owner can share it with you again.' : `Stop sharing with ${email}? The SSH keys they added stay on the server.`, leaving ? 'Leave' : 'Remove'))) return;
    try {
      await api(`/api/vms/${vmid}/members/${encodeURIComponent(email)}`, { method: 'DELETE' });
      await (leaving ? home() : reload());
    } catch (err) { fail(err); }
  };
  if (vm.sharedBy) {
    return (
      <>
        <h2>Sharing</h2>
        <p>{vm.sharedBy} shares this server with you. You can start it, stop it and use its console.</p>
        <button className="btn danger" data-unshare={me} onClick={() => unshare(me)}>Leave this server</button>
      </>
    );
  }

  /** Shares, asks, accepts or ends, then shows what is left. A refusal leaves what was typed. */
  const change = async (request: () => Promise<unknown>, form?: HTMLFormElement) => {
    try {
      await request();
      await reload();
      form?.reset();
    } catch (err) { fail(err); }
  };
  const share = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const email = String(new FormData(e.currentTarget).get('email')).trim();
    change(() => post(`/api/vms/${vmid}/members`, { email }), e.currentTarget);
  };
  const connect = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const other = Number(new FormData(e.currentTarget).get('vmid'));
    change(() => post(`/api/vms/${vmid}/links`, { vmid: other }), e.currentTarget);
  };
  const accept = async (other: number) => {
    if (await confirmAction(`Connect to server ${other}? It will reach every port of this server.`, 'Accept')) change(() => post(`/api/vms/${vmid}/links`, { vmid: other }));
  };
  const disconnect = async (link: ServerLink) => {
    const asked = link.state === 'asked' || link.state === 'received';
    if (asked || await confirmAction(`Disconnect from server ${link.vmid}? Its owner would have to accept again.`, 'Disconnect')) {
      change(() => api(`/api/vms/${vmid}/links/${link.vmid}`, { method: 'DELETE' }));
    }
  };

  const members = vm.members ?? [];
  const links = vm.links ?? [];
  return (
    <>
      <h2>Sharing</h2>
      <p>They sign in to the panel and can start, stop and use this server. Only you can reinstall or share it.</p>
      <form className="with-button share-form" id="share-form" onSubmit={share}>
        <input type="email" name="email" required maxLength={254} placeholder="first.last@epitech.eu" aria-label="Email address" />
        <button className="btn primary">Share</button>
      </form>
      {members.length ? (
        <ul className="members">
          {members.map((email) => <li key={email}><span>{email}</span><button className="btn" data-unshare={email} onClick={() => unshare(email)}>Remove</button></li>)}
        </ul>
      ) : <p className="muted">Not shared with anybody.</p>}
      <section className="links">
        <h2>Connected servers</h2>
        <p>Type the number of another server to connect the two over IPv6. Its owner must accept, and sees your email. This server is number <strong>{vmid}</strong>.</p>
        <form className="with-button share-form" id="link-form" onSubmit={connect}>
          <input type="number" name="vmid" required min="100" placeholder="1042" aria-label="Number of the other server" />
          <button className="btn primary">Connect</button>
        </form>
        <div id="link-list">
          {links.length ? (
            <ul className="members">
              {links.map((l) => (
                <li key={l.vmid}>
                  <span><strong>Server {l.vmid}</strong>{l.owner ? ` (${l.owner === me ? 'yours' : l.owner})` : ''}: {LINK_TEXT[l.state]}</span>
                  <span className="row">
                    {l.state === 'received' && <button className="btn primary" data-link={l.vmid} onClick={() => accept(l.vmid)}>Accept</button>}
                    <button className="btn" data-unlink={l.vmid} onClick={() => disconnect(l)}>{l.state === 'asked' ? 'Cancel' : l.state === 'received' ? 'Refuse' : 'Disconnect'}</button>
                  </span>
                </li>
              ))}
            </ul>
          ) : <p className="muted">Not connected to any server.</p>}
        </div>
      </section>
    </>
  );
}
