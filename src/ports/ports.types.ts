// What the API says about ports. The interface (web/) reads these types too, so both sides agree.

/** Both: the same port of the gateway over TCP and over UDP, as some game servers need. */
export type Proto = 'tcp' | 'udp' | 'both';

export interface Port {
  /** The port of the gateway. */
  port: number;
  proto: Proto;
  vmid: number;
  /** The port of the server that it leads to. */
  target: number;
  /** The name of the server as the panel keeps it. */
  server: string;
}

export interface PortList {
  /** The public IPv4 address of the gateway. */
  host: string;
  /** How many ports one person may have. */
  max: number;
  ports: Port[];
}

/** What a person sends to get a port. */
export interface NewPort {
  vmid: number;
  target: number;
  /** TCP when it is not said. */
  proto?: Proto;
}

export interface PortAdded {
  port: number;
  host: string;
}
