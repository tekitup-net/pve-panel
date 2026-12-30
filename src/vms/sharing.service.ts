// TekitUp: who else may use a server, and which servers of other people it may talk to.
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { db, audit, all, one } from '../db.js';
import { closeConsole } from '../console/console.js';
import type { SignedIn } from '../common/types.js';
import type { ServerLink } from './detail.types.js';
import { ownedRow, usableRow, unlessSuspended } from './guests.js';

const MAX_MEMBERS = 10;
const MAX_LINKS = 5;

/** The addresses of the people a server is shared with. */
export const membersOf = (vmid: number) => all<{ email: string }>('SELECT email FROM vm_members WHERE vmid = ? ORDER BY email', vmid).map((m) => m.email);

// TekitUp: the servers that this one may talk to, and the requests in both directions.
const LINKS = `SELECT l.asker, l.accepted, l.open, owner.email, vms.vmid
  FROM vm_links l JOIN vms ON vms.vmid = CASE WHEN l.asker = ?1 THEN l.other ELSE l.asker END JOIN users owner ON owner.id = vms.user_id
  WHERE ?1 IN (l.asker, l.other) ORDER BY vms.vmid`;

/** Whose server it is stays hidden from someone who only typed its number, until the answer. */
export const linksOf = (vmid: number): ServerLink[] => all<{ asker: number; accepted: number; open: number; email: string; vmid: number }>(LINKS, vmid).map((l) => {
  const state = l.accepted ? (l.open ? 'open' : 'opening') : l.asker === vmid ? 'asked' : 'received';
  return { vmid: l.vmid, state, owner: state === 'asked' ? null : l.email };
});

/** How many servers ask to talk to this one, for the list of servers. */
export const linkRequests = (vmid: number) => one<{ n: number }>('SELECT COUNT(*) AS n FROM vm_links WHERE other = ? AND NOT accepted', vmid)!.n;

@Injectable()
export class SharingService {
  async addMember(req: SignedIn, vmid: string, given: string) {
    const row = ownedRow(req.account, vmid);
    if (!row) throw new NotFoundException('Server not found');
    await unlessSuspended(row);
    const email = given.toLowerCase();
    if (email === req.account.email.toLowerCase()) throw new BadRequestException('This server is already yours');
    if (membersOf(row.vmid).length >= MAX_MEMBERS) {
      throw new ConflictException(`A server can be shared with ${MAX_MEMBERS} people. Remove someone first.`);
    }
    db.prepare('INSERT OR IGNORE INTO vm_members (vmid, email) VALUES (?, ?)').run(row.vmid, email);
    audit(req, row.vmid, 'share_add', { email });
    return { members: membersOf(row.vmid) };
  }

  // The owner removes anybody, the others only themselves.
  async removeMember(req: SignedIn, vmid: string, email: string) {
    const row = usableRow(req.account, vmid);
    if (!row || (row.owner_email && email.toLowerCase() !== req.account.email.toLowerCase())) throw new NotFoundException('Server not found');
    await unlessSuspended(row);
    db.prepare('DELETE FROM vm_members WHERE vmid = ? AND email = ?').run(row.vmid, email);
    closeConsole(row.vmid, email);
    audit(req, row.vmid, 'share_remove', { email });
    return { members: row.owner_email ? null : membersOf(row.vmid) };
  }

  /** Asks to connect a server to another one, or accepts what the other one asked. */
  async link(req: SignedIn, vmid: string, other: number) {
    const row = ownedRow(req.account, vmid);
    if (!row) throw new NotFoundException('Server not found');
    await unlessSuspended(row);
    if (other === row.vmid) throw new BadRequestException('This is the number of this server. Type the number of the other one.');
    if (!one('SELECT 1 FROM vms WHERE vmid = ?', other)) throw new NotFoundException('No server has this number');
    const links = linksOf(row.vmid);
    const known = links.find((l) => l.vmid === other);
    if (!known || known.state === 'received') {
      const mine = !!ownedRow(req.account, other);
      // Requests from others don't count: nobody can fill the list of someone else.
      // Nor do their own servers, which are connected to each other when they are made.
      if (!mine && links.filter((l) => l.state !== 'received' && l.owner !== req.account.email).length >= MAX_LINKS) {
        throw new ConflictException(`A server can be connected to ${MAX_LINKS} servers of other people. Remove one first.`);
      }
      if (known) {
        db.prepare('UPDATE vm_links SET accepted = 1 WHERE asker = ? AND other = ?').run(other, row.vmid);
      } else {
        db.prepare('INSERT INTO vm_links (asker, other, accepted) VALUES (?, ?, ?)').run(row.vmid, other, mine ? 1 : 0);
      }
      audit(req, row.vmid, known ? 'link_accept' : 'link_ask', { other });
    }
    return { links: linksOf(row.vmid) };
  }

  // Either side ends it: cancel, refuse or disconnect.
  async unlink(req: SignedIn, vmid: string, other: number) {
    const row = ownedRow(req.account, vmid);
    if (!row) throw new NotFoundException('Server not found');
    await unlessSuspended(row);
    if (db.prepare('DELETE FROM vm_links WHERE (asker = ?1 AND other = ?2) OR (asker = ?2 AND other = ?1)').run(row.vmid, other).changes) {
      audit(req, row.vmid, 'link_remove', { other });
    }
    return { links: linksOf(row.vmid) };
  }
}
