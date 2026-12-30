// What the API of the administration answers. The interface (web/admin/) reads these types too, so both sides agree.

/** A member: provision-fr-mlh1 makes servers for the people of this list only. */
export interface Student {
  email: string;
  addedAt: string;
}

/** What adding many addresses at once did. invalid: the words that are not an email address. */
export interface StudentsAdded {
  added: number;
  known: number;
  invalid: string[];
}

/** Who has which website name and which port of the gateway. */
export interface GatewayList {
  /** The names are made under it, the ports are on this address. */
  domain: string;
  host: string;
  sites: { name: string; vmid: number; email: string }[];
  ports: { port: number; target: number; vmid: number; email: string }[];
}

/** One line of the activity log. */
export interface AuditLine {
  id: number;
  vmid: number | null;
  action: string;
  /** JSON, as audit() wrote it. */
  detail: string | null;
  ip: string | null;
  createdAt: string;
  /** null: nobody was signed in, or the account is gone. */
  email: string | null;
}

export interface Release {
  version: string;
  url: string;
  publishedAt: string;
  name: string;
}

/** Is there a newer release? checked false: it could not be asked, and reason says why. */
export interface UpdateStatus {
  checked: boolean;
  reason?: string;
  latest?: Release | null;
  updateAvailable?: boolean;
  checkedAt?: string;
}

/** Which version runs. */
export interface AboutInfo {
  version: string;
  isRelease: boolean;
  commit: string | null;
  buildDate: string | null;
  repoUrl: string | null;
  commitUrl: string | null;
  releaseUrl: string | null;
  node: string;
  startedAt: string;
  uptimeSeconds: number;
  update: UpdateStatus;
}

/** A machine of the cluster, with who has it. */
export interface AdminServer {
  vmid: number;
  /** In Proxmox. Empty when Proxmox no longer has the machine. */
  name: string;
  node: string | null;
  type: 'qemu' | 'lxc' | null;
  /** As Proxmox says it, or "missing": the panel still gives it to somebody, and Proxmox no longer has it. */
  status?: string;
  userId: number | null;
  owner: string | null;
  /** The name that its owner sees. */
  label: string | null;
  /** Of the panel: ready, creating, failed, deleting. null: nobody has it. */
  state: string | null;
  error: string | null;
  /** An admin suspended it here. seized: it has the tag "seizure" in Proxmox. */
  suspended: boolean;
  seized: boolean;
  /** The CI runner that this machine is: it cannot be the server of somebody. */
  runner?: { vmid: number; email: string; forge: string; url: string } | null;
}

/** What giving a server to a person answers. */
export interface Assigned {
  vmid: number;
  userId: number;
  owner: string;
  label: string | null;
  type: 'qemu' | 'lxc';
}

/** How far a task of Proxmox is. ok and message: once it is done. */
export interface TaskState {
  done: boolean;
  ok: boolean | null;
  message: string | null;
}

/** An account, as the tab Customers lists it. */
export interface AdminUser {
  id: number;
  email: string;
  isAdmin: boolean;
  createdAt: string;
  /** How many servers they may have. The Limits dialog has no field for it. */
  maxServers: number;
  maxRunners: number;
  maxCores: number;
  maxMemoryMb: number;
  maxDiskGb: number;
  /** How many servers they have, and what these take of the quota. usage null: no server. */
  servers: number;
  usage: { servers: number; cores: number; memoryMb: number; diskGb: number } | null;
  /** Being deleted in the background. deletionError: it stopped, and an admin may try again. */
  deleting: boolean;
  deletionError: string | null;
  /** They signed in and provision-fr-mlh1 found them in no list of members. */
  notListed: boolean;
  totpEnabled: boolean;
  totpRequired: boolean;
  ssoLinked: boolean;
  ssoIssuer: string | null;
  passkeyCount: number;
  /** null: they have a password. sent: invited for single sign-on only, no link to wait for. */
  invite: { status: 'pending' | 'expired'; expires: string } | { status: 'sent' } | null;
}

/** What adding an account answers. inviteError: the account is there, the invitation could not be sent. */
export interface UserCreated {
  id: number;
  email: string;
  isAdmin: boolean;
  invited: boolean;
  inviteError: string | null;
}

/** What deleting an account would take away, for the question before. */
export interface DeletionPlan {
  servers: { vmid: number; label: string | null }[];
  runners: number;
}
