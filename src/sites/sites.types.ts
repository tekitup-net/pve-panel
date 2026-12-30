// What the API says about websites. The interface (web/) reads these types too, so both sides agree.

export interface Site {
  /** The name under the domain, without it. */
  name: string;
  vmid: number;
  /** The name of the server as the panel keeps it. */
  server: string;
  createdAt: string;
}

export interface SiteList {
  domain: string;
  /** How many names one person may have. */
  max: number;
  sites: Site[];
}

/** What a person sends to give a server a name. */
export interface NewSite {
  name: string;
  vmid: number;
}

export interface SiteAdded {
  name: string;
  /** The whole name, with the domain. */
  host: string;
}
