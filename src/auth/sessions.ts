// Sessions: a cookie signed by the panel says who is signed in. This is the part of the sign-in that belongs to the
// server itself and not to a route: the routes are in auth.controller.ts, account.controller.ts and oidc.controller.ts.
import fp from 'fastify-plugin';
import jwt from '@fastify/jwt';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config, type Scope } from '../config.js';
import { db } from '../db.js';
import type { Account } from '../common/types.js';

export const SESSION_HOURS = 8;
export const sessionCookie = (scope: Scope) => (scope === 'admin' ? 'panel_admin_session' : 'panel_session');

const findById = db.prepare(`
  SELECT id, email, is_admin, max_servers, max_cores, max_memory_mb, max_disk_gb, deleting, session_no
  FROM users WHERE id = ?
`);

/** Ends every session of this person, on both sites: the cookie that somebody copied opens nothing any more. */
export function endSessions(userId: number) {
  db.prepare('UPDATE users SET session_no = session_no + 1 WHERE id = ?').run(userId);
}

/**
 * Registered once per server with its own scope:
 *   customer: cookie "panel_session",       any user may sign in
 *   admin:    cookie "panel_admin_session", administrators only
 * Browsers send cookies to every port of a host, so each scope uses its own
 * cookie name, its own signing key and a scope claim that is checked on
 * every request. A customer session is useless on the admin port.
 */
async function sessions(app: FastifyInstance, { scope }: { scope: Scope }) {
  const adminOnly = scope === 'admin';

  await app.register(jwt, {
    secret: adminOnly ? `${config.jwtSecret}:admin` : config.jwtSecret,
    cookie: { cookieName: sessionCookie(scope), signed: false },
    sign: { expiresIn: `${SESSION_HOURS}h` },
  });

  app.decorateRequest('account', null);

  // Whose session the request carries, or null. The routes written with NestJS ask this too (common/session.guard.ts).
  app.decorate('accountOf', async (req: FastifyRequest) => {
    try {
      await req.jwtVerify({ onlyCookie: true }); // never the Authorization header: a session is its cookie
    } catch {
      return null;
    }
    if (req.user.scope !== scope) return null;
    // Re-check the database so deleted users and revoked admins lose access immediately.
    const account = findById.get(req.user.sub ?? null) as (Account & { session_no: number }) | undefined;
    // TekitUp: the number of a deleted account is given to the next new one. Its session must not open that one.
    const same = account?.email.toLowerCase() === String(req.user.email).toLowerCase();
    if (!account || !same || account.deleting || (adminOnly && !account.is_admin)) return null;
    // A session of before this number existed has none, and the number was 0 then.
    if ((req.user.n ?? 0) !== account.session_no) return null;
    return account;
  });

  // The routes of the console (console/console.ts) are not NestJS methods: they ask for a session with this one.
  app.decorate('authenticate', async (req: FastifyRequest, reply: FastifyReply) => {
    const account = await app.accountOf(req);
    if (!account) return reply.code(401).send({ error: 'Sign in to continue' });
    req.account = account;
  });
}

export default fp(sessions);
