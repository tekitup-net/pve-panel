/** One way to write an IPv6 address: nginx, Python and Proxmox do not have to agree on it. */
export function plain(address: string): string {
  try {
    return new URL(`http://[${address}]`).hostname.slice(1, -1);
  } catch {
    return String(address);
  }
}
