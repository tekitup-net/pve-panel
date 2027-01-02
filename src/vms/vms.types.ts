// What the API says about the servers of a person, their account and their quota. The interface (web/) reads these
// types too, so both sides agree.

/** The size of a server. */
export interface Size {
  cores: number;
  memoryMb: number;
  diskGb: number;
}

/** The most that a person may have, or what they have now. */
export interface Limits extends Size {
  servers: number;
}

/** GET /api/quota. Not in the account: it reads the configuration of each server, so it is asked for less often. */
export interface Quota {
  limits: Limits;
  usage: Limits;
}

/** One line of GET /api/vms: a server of the person, or one that somebody shares with them. */
export interface Server {
  vmid: number;
  type: 'qemu' | 'lxc';
  name: string;
  /** Its name in Proxmox, null when Proxmox does not know it (yet). */
  hostname: string | null;
  os: 'windows' | 'linux' | null;
  distro: 'ubuntu' | 'debian' | 'almalinux' | 'nixos' | null;
  /** What the panel is doing with it. "suspended": by us, after an abuse report. */
  state: 'ready' | 'creating' | 'failed' | 'deleting' | 'suspended';
  /** What Proxmox says: "running", "stopped", or "unknown" when it does not answer for it. */
  status: string;
  /** A new size was asked and is not there yet. */
  resizing: boolean;
  /** The rescue system: asked, running on it, or asked to leave it. null: it starts on its own disk. */
  rescue: 'asked' | 'on' | 'leaving' | null;
  /** The address of its owner, when it is not this person. */
  sharedBy: string | null;
  /** How many servers of other people ask to talk to it. */
  linkRequests: number;
  error: string | null;
  progress: string | null;
  /** Share of its cores in use, 0 to 1. */
  cpu: number;
  cores: number | null;
  mem: number;
  maxmem: number | null;
  maxdisk: number | null;
  uptime: number;
  locked: string | null;
}

/** The server that provision-fr-mlh1 is making for the person. Without a size for a request older than the sizes. */
export interface Asked extends Partial<Size> {
  /** "debian" for "debian-13". */
  distro: string;
  /** "Debian 13". */
  system: string;
  cores: number;
}

/** GET /api/account, asked for every few seconds by an open page. */
export interface Account {
  limits: Limits;
  /** The systems to choose from, by id, when provision-fr-mlh1 offers a server; null otherwise. */
  systems: Record<string, string> | null;
  /** The name of the system that was chosen, while the server is made. */
  system: string | null;
  asked: Asked | null;
  /** The person may have one more server, and none of theirs is suspended. */
  room: boolean;
  /** We had no room for the server that they asked for. */
  full: boolean;
  /** Not in the list of members: no server is offered. */
  refused: boolean;
  /** Their public keys, one per line, for the next system. */
  sshKeys: string;
  /** Our message at the top of every page, '' for none. */
  notice: string;
  rulesAccepted: boolean;
  panelVersion: string | null;
  /** The language the person read the panel in last ('en', 'fr'), for our emails. null: not known yet. */
  lang: string | null;
}

/** POST /api/system: the system and the size of one more server. */
export interface NewServer extends Size {
  system: string;
  sshKeys?: string;
}
