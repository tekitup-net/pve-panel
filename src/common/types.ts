import type { FastifyRequest } from 'fastify';

/** A row of the table users, as the session check of auth.js loads it. */
export interface Account {
  id: number;
  email: string;
  is_admin: number;
}

/** A request that passed the session guard: who asks is known. */
export type SignedIn = FastifyRequest & { account: Account };

// What auth.js adds to the server and to each request.
declare module 'fastify' {
  interface FastifyInstance {
    /** Whose session the request carries, or null. */
    accountOf(req: FastifyRequest): Promise<Account | null>;
  }
  interface FastifyRequest {
    account: Account | null;
  }
}
