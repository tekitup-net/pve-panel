// Who may use which server, and what Proxmox says of it. Plain functions, not a NestJS service: the console
// (console/console.ts, a Fastify route) and the administration ask the same questions.
import { all, one, type Vm } from '../db.js';
import { clusterGuests, locateGuest, guestPath, type Guest } from '../pve.js';
import type { Account } from '../common/types.js';

/** A row of the table vms. owner_email: only for a server that is shared with the person who asks. */
export interface ServerRow extends Vm {
  type: 'qemu' | 'lxc';
  ostype: string | null;
  error: string | null;
  progress: string | null;
  reinstall: string | null;
  setup: number | null;
  resize: string | null;
  rescue: 'asked' | 'on' | 'leaving' | null;
  owner_email?: string | null;
}

/** A VM or a container, with the numbers that the list of the cluster gives of it. */
export interface ListedGuest extends Guest {
  tags?: string;
  ostype?: string;
  cpu?: number;
  maxcpu?: number;
  mem?: number;
  maxmem?: number;
  /** Bytes used: Proxmox knows it for a container only. */
  disk?: number;
  maxdisk?: number;
  uptime?: number;
  lock?: string;
}

/** The configuration of a VM or a container in Proxmox: the lines that the panel reads, among many others. */
export interface Config {
  cores?: number;
  sockets?: number;
  memory?: number | string;
  ostype?: string;
  description?: string;
  ipconfig0?: string;
  net0?: string;
  tags?: string;
  vga?: string;
  ciuser?: string;
  [line: string]: unknown;
}

/** What Proxmox says of a server at this moment. */
export interface Status { status: string; agent?: number; cpus?: number; maxmem?: number; disk?: number; maxdisk?: number; netin?: number; netout?: number }

export const guests = () => clusterGuests() as Promise<Map<number, ListedGuest>>;

// Errors with a status, not NestJS exceptions: the error handler of a Fastify route (the console) reads statusCode.
const refusal = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const notFound = () => refusal(404, 'Server not found');

// TekitUp: their own servers, and the ones shared with them, which have an owner_email.
const USABLE = `SELECT vms.*, CASE WHEN vms.user_id != me.id THEN owner.email END AS owner_email
  FROM vms JOIN users me ON me.id = ? JOIN users owner ON owner.id = vms.user_id
  WHERE (vms.user_id = me.id OR EXISTS (SELECT 1 FROM vm_members m WHERE m.vmid = vms.vmid AND m.email = me.email))`;

/**
 * The fixed addresses of a server, IPv6 first: known without the guest agent.
 * The tag ip-191.96.88.80 gives the public IPv4 that the firewall sends to it.
 */
export function fixedIps({ ipconfig0, tags }: { ipconfig0?: string; tags?: string }) {
  const [ip6, ip] = ['ip6', 'ip'].map((k) => new RegExp(`(?:^|,)${k}=([0-9a-f.:]+)/`, 'i').exec(ipconfig0 ?? '')?.[1]);
  const ips = [ip6, /(?:^|[;, ])ip-(\d+(?:\.\d+){3})(?=[;, ]|$)/.exec(tags ?? '')?.[1], ip];
  return ips.some(Boolean) ? ips.filter(Boolean) as string[] : null;
}

/** TekitUp: a VM made by hand has the tag "cust". provision-fr-mlh1 doesn't know it and can't make it again. */
export const isCustom = ({ tags }: { tags?: string }) => /(?:^|[;, ])cust(?=[;, ]|$)/.test(tags ?? '');

/** TekitUp: a VM kept after an abuse report has the tag "seizure", or an admin just suspended it here. Its owner sees it, and can do nothing with it. */
export const isSuspended = (guest: { tags?: string } | null | undefined, row?: { suspended: number } | null) => !!row?.suspended
  || /(?:^|[;, ])seizure(?=[;, ]|$)/.test(guest?.tags ?? '');

/** TekitUp: a snapshot keeps how the server starts: on the rescue system, it would keep the rescue CD for good. */
export function notInRescue(row: ServerRow) {
  if (row.rescue) throw refusal(409, 'Leave the rescue mode first');
}

/** TekitUp: who a suspended server is shared with, and what it is connected to, stay as they are. */
export async function unlessSuspended(row: ServerRow) {
  if (isSuspended((await guests()).get(row.vmid), row)) throw refusal(403, 'This server is suspended');
}

export async function hasSuspended(userId: number) {
  const listed = await guests();
  return all<{ vmid: number; suspended: number }>('SELECT vmid, suspended FROM vms WHERE user_id = ?', userId)
    .some((row) => isSuspended(listed.get(row.vmid), row));
}

/** The number of a server as an address gives it. One that cannot be a server is as unknown as one of somebody else. */
function vmidOf(given: string | number) {
  const vmid = Number(given);
  if (!Number.isInteger(vmid) || vmid < 100) throw notFound();
  return vmid;
}

/** The row of a server of this person, or nothing. */
export const ownedRow = (account: Account, vmid: string | number) => one<ServerRow>('SELECT * FROM vms WHERE vmid = ? AND user_id = ?', vmidOf(vmid), account.id);

/** The same, with the servers that are shared with this person. */
export const usableRow = (account: Account, vmid: string | number) => one<ServerRow>(`${USABLE} AND vms.vmid = ?`, account.id, vmidOf(vmid));

/** Every server that this person may use, their own first. */
export const usableRows = (account: Account) => all<ServerRow>(`${USABLE} ORDER BY owner_email IS NOT NULL, vms.vmid`, account.id);

/**
 * The single gate for every per-VM route: the VMID must be a positive
 * integer, belong to the signed-in user in OUR database, and exist in
 * the cluster. Unknown and not-owned both return 404 so customers can't
 * probe for other people's VMIDs.
 */
export async function ownedGuest(account: Account, vmid: string | number) {
  return readyGuest(ownedRow(account, vmid));
}

/** TekitUp: the same for what someone the server is shared with may do too: see it, its power and its console. */
export async function usableGuest(account: Account, vmid: string | number) {
  return readyGuest(usableRow(account, vmid));
}

async function readyGuest(row: ServerRow | undefined) {
  if (!row) throw notFound();
  if (row.state !== 'ready' || row.reinstall || row.setup || row.remove) {
    throw refusal(409, row.state === 'creating' || row.reinstall || row.setup
      ? 'This server is still being set up'
      : row.state === 'deleting' || row.remove ? 'This server is being deleted' : 'This server could not be set up');
  }
  const guest = await locateGuest(row.vmid) as ListedGuest;
  if (isSuspended(guest, row)) throw refusal(403, 'This server is suspended');
  return { row, guest, path: guestPath(guest) };
}
