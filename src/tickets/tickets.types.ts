// What the API says about support requests. The interface (web/) reads these types too, so both sides agree.

/** What a request is about. The person chooses it; without a choice it is 'other'. */
export type Category = 'server' | 'network' | 'runner' | 'account' | 'other';

export interface Ticket {
  id: number;
  subject: string;
  category: Category;
  vmid: number | null;
  state: 'open' | 'closed';
  createdAt: string;
  updatedAt: string;
  /** The last message is ours, so it is the person who has something to read. */
  answered: boolean;
  /** And they have not opened it since. */
  unread: boolean;
}

export interface TicketMessage {
  staff: boolean;
  body: string;
  createdAt: string;
}

export interface TicketList {
  max: number;
  tickets: Ticket[];
}

export interface TicketThread {
  ticket: Ticket;
  messages: TicketMessage[];
}

/** What a person sends to open a request. */
export interface NewTicket {
  subject: string;
  body: string;
  category?: Category;
  vmid?: number | null;
}

export interface NewMessage {
  body: string;
}

// ---- The administration: the same, with who wrote ----------------------------

export interface AdminTicket extends Ticket {
  email: string;
}

export interface AdminTicketThread {
  ticket: AdminTicket;
  messages: (TicketMessage & { author: string | null })[];
}

export interface Answer extends NewMessage {
  close?: boolean;
}

export interface NewState {
  state: Ticket['state'];
}
