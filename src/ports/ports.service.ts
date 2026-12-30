// TekitUp: ports, a service beside the servers, the CI runners and the websites.
//
// A server only has a public IPv6 address. Here its owner gets a port of the public IPv4 address of the gateway,
// which leads to a port of the server: for SSH from a network without IPv6, a game server, anything that is
// not a website. The gateway asks here which port goes where (gateway-fr-mlh1 in tiu-nix-config). TCP, UDP or both.
import { randomInt } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { db, audit, all, one, type Vm } from '../db.js';
import { config } from '../config.js';
import { pve, locateGuest, guestPath } from '../pve.js';
import { fixedIps, isSuspended } from '../vms/guests.js';
import { plain } from '../common/address.js';
import { Refusal } from '../common/errors.js';
import type { SignedIn } from '../common/types.js';
import type { NewPort, Port, PortAdded, PortList } from './ports.types.js';

const mine = db.prepare(`SELECT p.port, p.proto, p.vmid, p.target, COALESCE(v.label, 'Server ' || p.vmid) AS server
  FROM ports p JOIN vms v ON v.vmid = p.vmid WHERE p.user_id = ? ORDER BY p.port`);

@Injectable()
export class PortsService {
  list(userId: number): PortList {
    const { host, max } = config.ports;
    return { host, max, ports: mine.all(userId) as unknown as Port[] };
  }

  async add(req: SignedIn, ask: NewPort): Promise<PortAdded> {
    const { host, first, last, max } = config.ports;
    const { target, proto = 'tcp' } = ask;
    if (target < 1 || target > 65535) throw new BadRequestException('A port is a number from 1 to 65535.');
    const row = one<Vm>('SELECT * FROM vms WHERE vmid = ? AND user_id = ?', ask.vmid, req.account.id);
    if (!row) throw new NotFoundException('Server not found');
    if (row.state !== 'ready' || row.remove) throw new ConflictException('This server is not ready');
    const guest = await locateGuest(row.vmid);
    if (isSuspended(guest, row)) throw new ForbiddenException('This server is suspended');
    const address = (fixedIps(await pve.get(`${guestPath(guest)}/config`)) ?? []).find((ip) => ip?.includes(':'));
    if (!address) throw new ConflictException('This server has no public IPv6 address');
    // A port by chance, so that the one somebody just gave back does not go to the next person at once.
    // One statement: two requests at once cannot both pass the count, and a port is one line.
    const add = db.prepare(`INSERT OR IGNORE INTO ports (port, user_id, vmid, target, address, proto)
      SELECT :port, :user, :vmid, :target, :address, :proto WHERE (SELECT COUNT(*) FROM ports WHERE user_id = :user) < :max`);
    for (let tries = 0; tries < 50; tries++) {
      const port = randomInt(first, last + 1);
      if (add.run({ port, user: req.account.id, vmid: row.vmid, target, address: plain(address), proto, max }).changes) {
        audit(req, row.vmid, 'port_added', { port, target, proto });
        return { port, host };
      }
      if (one<{ n: number }>('SELECT COUNT(*) AS n FROM ports WHERE user_id = ?', req.account.id)!.n >= max) {
        throw new ConflictException(`You have ${max} ports. Remove one to add another.`);
      }
    }
    throw new Refusal(503, 'All our ports are in use. Try again later.');
  }

  remove(req: SignedIn, port: number) {
    const gone = one<{ vmid: number; target: number }>('DELETE FROM ports WHERE port = ? AND user_id = ? RETURNING vmid, target', port, req.account.id);
    if (!gone) throw new NotFoundException('Port not found');
    audit(req, gone.vmid, 'port_removed', { port, target: gone.target });
  }

  /** "port address target" lines, with "udp" or "both" as a fourth word. TCP has none: a gateway from before UDP still follows these lines. */
  forGateway(): string {
    const rows = all<{ port: number; address: string; target: number; proto: string }>('SELECT p.port, p.address, p.target, p.proto FROM ports p JOIN vms v ON v.vmid = p.vmid WHERE NOT v.suspended AND NOT v.remove ORDER BY p.port');
    return rows.map((r) => `${r.port} ${r.address} ${r.target}${r.proto === 'tcp' ? '' : ` ${r.proto}`}\n`).join('');
  }
}
