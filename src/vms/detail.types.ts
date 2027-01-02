// What the API answers about one server, for its page (web/customer/server/). The routes are in vms.controller.ts.
import type { Server } from './vms.types.js';

export type { Quota, Size } from './vms.types.js';

/** What the list and the detail both say of a server. Its page needs no more while it is made, deleted or suspended. */
export interface ServerSummary extends Omit<Server, 'os'> {
  /** In the list: 'linux', 'windows' or null. In the detail: the system type of Proxmox, such as "l26". */
  os: string | null;
}

/** A server that this one is connected to, or that asks for it. `owner` stays null until the other side accepted. */
export interface ServerLink {
  vmid: number;
  state: 'asked' | 'received' | 'opening' | 'open';
  owner: string | null;
}

/** GET /api/vms/:vmid */
export interface ServerDetail extends ServerSummary {
  osFamily: 'windows' | 'linux' | null;
  /** What the server runs with now. A size that waits for a restart is in pendingSize. */
  cores: number;
  memoryMb: number | null;
  diskGb: number | null;
  /** The line of Proxmox that holds its fixed addresses, or else the one of its network card. */
  ipconfig: string | null;
  /** null: the server is stopped, or nothing inside it tells its addresses. */
  ips: string[] | null;
  /** The systems it can be reinstalled with, id to name. null: we made it by hand, or it is somebody else's. */
  systems: Record<string, string> | null;
  /** Who it is shared with. null for somebody it is shared with. */
  members: string[] | null;
  links: ServerLink[] | null;
  pendingSize: { cores: number; memoryMb: number | null } | null;
  resizable: boolean;
  /** Never for somebody it is shared with, nor for a server that we made by hand. */
  deletable: boolean;
  /** We had no room for the size that was asked. */
  sizeRefused: boolean;
  /** Bytes used and in all on its root filesystem. null: it is stopped, or nothing inside it tells. */
  disk: { used: number; total: number } | null;
  /** Bytes received and sent since it started. */
  netin: number;
  netout: number;
}

/** GET /api/vms/:vmid/rrd: one moment of the graphs. null: the server was off. */
export interface UsagePoint {
  /** Unix time, in seconds. */
  time: number;
  cpu: number | null;
  mem: number | null;
  maxmem: number | null;
  netin: number | null;
  netout: number | null;
  diskread: number | null;
  diskwrite: number | null;
}

/** GET /api/vms/:vmid/activity: something that was done to a server, for its owner. */
export interface ServerEvent {
  /** UTC, as SQLite writes it: 2027-01-02 11:30:00. */
  at: string;
  action: string;
  /** us: an administrator, never named. other: someone the server is shared with. */
  who: 'you' | 'us' | 'other';
  /** Only of `other`. */
  email: string | null;
  /** What it was about: a name, a port, a system. */
  note: string | null;
}

/** GET /api/vms/:vmid/snapshots */
export interface Snapshot {
  name: string;
  description: string;
  /** Unix time, in seconds. */
  time: number | null;
  includesRam: boolean;
}

/** What starting something in Proxmox answers. null: nothing to wait for. */
export interface TaskStarted {
  task: string | null;
}

/** GET /api/tasks/:upid */
export interface TaskState {
  done: boolean;
  ok: boolean | null;
  message: string | null;
  /** What was asked, such as "power_start". */
  action: string;
}
