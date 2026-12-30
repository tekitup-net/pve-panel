import type { FastifyRequest } from 'fastify';
import type { User } from '../db.js';
import type { SecondStage } from '../auth/auth.types.js';

/** Who is signed in: what the session check (auth/sessions.ts) loads of the account, at every request. */
export type Account = Pick<User, 'id' | 'email' | 'is_admin' | 'max_servers' | 'max_cores' | 'max_memory_mb' | 'max_disk_gb' | 'deleting'>;

/** A request that passed the session guard: who asks is known. */
export type SignedIn = FastifyRequest & { account: Account };

/**
 * What a cookie signed by the panel says. Its scope tells the three kinds apart: a session ("customer", "admin"),
 * a second step that waits (":2fa"), a single sign-on on its way to the provider and back (":oidc").
 */
export interface Claim {
  scope: string;
  sub?: number;
  email?: string;
  /** The number of the sessions of this person when this one started: see endSessions. */
  n?: number;
  stage?: SecondStage;
  verifier?: string;
  state?: string;
  nonce?: string;
  iat?: number;
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: Claim;
    user: Claim;
  }
}

// What auth/sessions.ts adds to the server and to each request.
declare module 'fastify' {
  interface FastifyInstance {
    /** Whose session the request carries, or null. */
    accountOf(req: FastifyRequest): Promise<Account | null>;
    /** For the routes of the console, which are not NestJS methods: answers 401 itself without a session. */
    authenticate(req: FastifyRequest, reply: FastifyReply): Promise<unknown>;
  }
  interface FastifyRequest {
    account: Account | null;
  }
}
