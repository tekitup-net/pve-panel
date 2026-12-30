// What the tab Settings of the administration reads and sends. Pure types: the server and the interface share them.

/** The message at the top of the customer portal, '' for none. */
export interface Notice {
  text: string;
}

/** A colour scheme that an admin may choose for everyone. */
export interface Scheme {
  id: string;
  name: string;
  description: string;
  /** The colour of the actions and the tint of the paper, light variant. */
  accent: string;
  canvas: string;
}

export interface Appearance {
  /** The id of the scheme in use. */
  scheme: string;
  schemes: Scheme[];
}

export type MailSecurity = 'tls' | 'starttls' | 'none';

/** The email settings as the administration shows them: never the password, only whether one is stored. */
export interface EmailSettings {
  configured: boolean;
  host: string;
  port: number;
  security: MailSecurity;
  username: string;
  hasPassword: boolean;
  fromName: string;
  fromAddress: string;
  panelUrl: string;
  /** A time of the database (UTC, without a zone), null when nothing was ever saved. */
  updatedAt: string | null;
}

/** What Save sends. password: left out keeps the stored one, '' removes it. */
export interface EmailChange {
  host: string;
  port: number;
  security: MailSecurity;
  username?: string;
  password?: string;
  fromName?: string;
  fromAddress: string;
  panelUrl: string;
}
