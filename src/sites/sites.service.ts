// TekitUp: websites, a service beside the servers and the CI runners.
//
// A server only has a public IPv6 address, which many visitors cannot reach. Here its owner gives it a name:
// NAME.<SITES_DOMAIN> leads to the gateway, a machine of ours with a public IPv4 address, and the gateway
// sends ports 80 and 443 to the IPv6 address of the server, as they come. HTTPS is not opened on the way:
// the certificate stays on the server. The gateway asks here which name goes where (gateway-fr-mlh1 in tiu-nix-config).
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { db, audit, all, one, type Vm } from '../db.js';
import { config } from '../config.js';
import { pve, locateGuest, guestPath } from '../pve.js';
import { fixedIps, isSuspended } from '../vms/guests.js';
import { plain } from '../common/address.js';
import type { SignedIn } from '../common/types.js';
import type { NewSite, Site, SiteAdded, SiteList } from './sites.types.js';

const NAME = /^[a-z0-9]([a-z0-9-]{1,28}[a-z0-9])$/; // 3 to 30, what a DNS label allows
// Names that would pass for ours, or for a sign-in page.
const KEPT = new Set(['www', 'mail', 'smtp', 'imap', 'pop', 'ftp', 'ns1', 'ns2', 'dns', 'api', 'admin', 'panel', 'noc', 'status', 'support',
  'abuse', 'security', 'postmaster', 'webmaster', 'login', 'signin', 'auth', 'sso', 'account', 'accounts', 'tekitup', 'epitech', 'microsoft', 'office']);

const mine = db.prepare(`SELECT s.name, s.vmid, COALESCE(v.label, 'Server ' || s.vmid) AS server, s.created_at AS createdAt
  FROM sites s JOIN vms v ON v.vmid = s.vmid WHERE s.user_id = ? ORDER BY s.name`);

/** The gateway is known by its address: nobody else reads what it asks. */
export function onlyGateway(ip: string) {
  const { gateway } = config.sites;
  if (!gateway || plain(ip) !== plain(gateway)) throw new NotFoundException('Not found');
}

@Injectable()
export class SitesService {
  list(userId: number): SiteList {
    const { domain, max } = config.sites;
    return { domain, max, sites: mine.all(userId) as unknown as Site[] };
  }

  async add(req: SignedIn, ask: NewSite): Promise<SiteAdded> {
    const { domain, max } = config.sites;
    const name = ask.name.trim().toLowerCase();
    if (!NAME.test(name)) throw new BadRequestException('A name has 3 to 30 letters, digits or hyphens, and does not start or end with a hyphen.');
    if (KEPT.has(name)) throw new ConflictException('This name is kept. Choose another one.');
    const row = one<Vm>('SELECT * FROM vms WHERE vmid = ? AND user_id = ?', ask.vmid, req.account.id);
    if (!row) throw new NotFoundException('Server not found');
    if (row.state !== 'ready' || row.remove) throw new ConflictException('This server is not ready');
    // Where the gateway sends: the address that Proxmox gave the server, which it keeps when it is reinstalled.
    const guest = await locateGuest(row.vmid);
    if (isSuspended(guest, row)) throw new ForbiddenException('This server is suspended');
    const address = (fixedIps(await pve.get(`${guestPath(guest)}/config`)) ?? []).find((ip) => ip?.includes(':'));
    if (!address) throw new ConflictException('This server has no public IPv6 address');
    // One statement: two requests at once cannot both pass the count, and a name is one line.
    const made = db.prepare(`INSERT OR IGNORE INTO sites (name, user_id, vmid, address)
      SELECT :name, :user, :vmid, :address WHERE (SELECT COUNT(*) FROM sites WHERE user_id = :user) < :max`)
      .run({ name, user: req.account.id, vmid: row.vmid, address: plain(address), max });
    if (!made.changes) {
      throw new ConflictException(one('SELECT 1 FROM sites WHERE name = ?', name)
        ? 'This name is taken.'
        : `You have ${max} names. Remove one to add another.`);
    }
    audit(req, row.vmid, 'site_added', { name });
    return { name, host: `${name}.${domain}` };
  }

  remove(req: SignedIn, name: string) {
    const gone = one<{ vmid: number }>('DELETE FROM sites WHERE name = ? AND user_id = ? RETURNING vmid', String(name).toLowerCase(), req.account.id);
    if (!gone) throw new NotFoundException('Name not found');
    audit(req, gone.vmid, 'site_removed', { name });
  }

  /** "name address" lines. Who has which name is public, but not the list of all the servers. */
  forGateway(): string {
    // Not the server that an admin suspended, nor one that is being deleted.
    const rows = all<{ name: string; address: string }>('SELECT s.name, s.address FROM sites s JOIN vms v ON v.vmid = s.vmid WHERE NOT v.suspended AND NOT v.remove ORDER BY s.name');
    return rows.map((r) => `${r.name}.${config.sites.domain} ${r.address}\n`).join('');
  }
}
