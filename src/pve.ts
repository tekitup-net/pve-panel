import fs from 'node:fs';
import { Agent, fetch, type RequestInit } from 'undici';
import { config } from './config.js';

const ca = config.pve.caFile ? fs.readFileSync(config.pve.caFile) : undefined;

export const tlsOptions = { rejectUnauthorized: config.pve.verifyTls, ca };
export const authHeader = `PVEAPIToken=${config.pve.tokenId}=${config.pve.tokenSecret}`;

const dispatcher = new Agent({ connect: tlsOptions });

export class PveError extends Error {
  constructor(readonly statusCode: number, message: string, readonly errors?: unknown) {
    super(message);
    this.name = 'PveError';
  }
}

/** What a call sends to Proxmox: a value that is undefined or null is left out. */
type Params = Record<string, unknown>;
/** What Proxmox answers when it refuses, and what it says when it does not. */
interface Answer { data?: unknown; message?: string; errors?: unknown }
/** Why a request did not reach Proxmox, for our log only. */
const cause = (err: any): string => err.cause?.code || err.cause?.message || err.message;

// Proxmox answers a different shape for each address: the caller says which one it expects.
async function request<T = any>(method: string, path: string, params?: Params): Promise<T> {
  const url = new URL(`${config.pve.url}/api2/json${path}`);
  const headers: Record<string, string> = { Authorization: authHeader };
  const init: RequestInit = { method, headers, dispatcher };

  if (params) {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null) continue;
      // Array parameters (e.g. agent exec "command") are sent as repeated keys.
      if (Array.isArray(v)) v.forEach((item) => body.append(k, String(item)));
      else body.append(k, String(v));
    }
    if (method === 'GET' || method === 'DELETE') {
      url.search = body.toString();
    } else {
      init.body = body.toString();
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }
  }

  let res;
  try {
    res = await fetch(url, init);
  } catch (err) {
    // Network/TLS failure: log the cause server-side, keep details out of the response.
    console.error('Proxmox unreachable:', cause(err));
    throw new PveError(503, 'The server platform is unreachable right now. Try again in a minute.');
  }
  const text = await res.text();
  let json: Answer | null = null;
  try { json = JSON.parse(text); } catch { /* non-JSON error body */ }

  if (!res.ok) {
    // Proxmox puts the human-readable reason in the status text,
    // e.g. "VM 101 not running".
    const message = json?.message || res.statusText || text || 'Proxmox request failed';
    throw new PveError(res.status, message.trim(), json?.errors);
  }
  return json?.data as T;
}

export const pve = {
  get: <T = any>(path: string, params?: Params) => request<T>('GET', path, params),
  post: <T = any>(path: string, params?: Params) => request<T>('POST', path, params),
  put: <T = any>(path: string, params?: Params) => request<T>('PUT', path, params),
  del: <T = any>(path: string, params?: Params) => request<T>('DELETE', path, params),
};

// ---- Guest lookup -------------------------------------------------------
// Guests can migrate between nodes, so the node is resolved on demand
// from /cluster/resources instead of being stored in our database.

/** A VM or a container, as the list of the cluster gives it. */
export interface Guest {
  vmid: number;
  node: string;
  type: 'qemu' | 'lxc';
  name?: string;
  status?: string;
  template?: number;
  /** As Proxmox writes them: names separated by ";". */
  tags?: string;
  [more: string]: unknown;
}

let cache = { at: 0, byId: new Map<number, Guest>() };

export async function clusterGuests(force = false) {
  if (!force && Date.now() - cache.at < 5000) return cache.byId;
  const list = await pve.get<Guest[]>('/cluster/resources', { type: 'vm' });
  const byId = new Map<number, Guest>();
  for (const r of list) byId.set(Number(r.vmid), r);
  cache = { at: Date.now(), byId };
  return byId;
}

export async function locateGuest(vmid: number) {
  let guest = (await clusterGuests()).get(vmid);
  if (!guest) guest = (await clusterGuests(true)).get(vmid);
  if (!guest || guest.template) throw Object.assign(new Error('Server not found'), { statusCode: 404 });
  return guest;
}

export function guestPath(guest: Pick<Guest, 'node' | 'type' | 'vmid'>) {
  return `/nodes/${encodeURIComponent(guest.node)}/${guest.type}/${guest.vmid}`;
}

export function invalidateGuestCache() {
  cache.at = 0;
}

// ---- Disk helpers -----------------------------------------------------------

/** Finds the key of the boot disk in a VM config, e.g. "scsi0". */
export function bootDiskKey(cfg: Record<string, unknown>) {
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  const order = /order=([^,\s]+)/.exec(text(cfg.boot))?.[1]?.split(';') ?? [];
  // containers: rootfs
  const candidates = [...order, text(cfg.bootdisk), 'scsi0', 'virtio0', 'sata0', 'ide0', 'rootfs'].filter(Boolean);
  for (const key of candidates) {
    const value = cfg[key];
    if (typeof value === 'string' && !value.includes('media=cdrom') && !value.includes('cloudinit')) {
      return key;
    }
  }
  return null;
}

/** "local-lvm:vm-101-disk-0,size=32G" -> 32 */
export function diskSizeGb(value: string | null | undefined) {
  const m = /size=(\d+(?:\.\d+)?)([KMGT]?)/.exec(value ?? '');
  if (!m) return 0;
  const n = Number(m[1]);
  return { K: n / 1024 ** 2, M: n / 1024, G: n, T: n * 1024, '': n / 1024 ** 3 }[m[2] as 'K' | 'M' | 'G' | 'T' | ''];
}
