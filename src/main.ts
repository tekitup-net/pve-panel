import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';

import { config } from './config.js';
import { db } from './db.js';
import { bootstrapAdmin } from './bootstrap.js';
import { versionInfo } from './version.js';
import { currentScheme } from './appearance.js';
import sessions from './auth/sessions.js';
import consoleRoutes from './console/console.js';
import { AdminModule, CustomerModule } from './app.module.js';
import { ErrorsFilter, errorHandler } from './common/errors.js';
import { ServerLogger } from './common/logger.js';
import './common/types.js';

// This file runs from dist/, beside the two interfaces that Vite built (dist/web/customer, dist/web/admin). Each
// server serves its own folder and nothing else: its pages, its scripts and styles, the fonts, the browser icons.
const web = (panel: string) => path.join(path.dirname(fileURLToPath(import.meta.url)), 'web', panel);

/**
 * A change is asked by a page of this very address. The cookie of the session already stays home when another site
 * asks (SameSite), but a site next door (another name under the same domain) counts as the same site for it.
 * A program that is not a browser sends neither header, and has no session to borrow.
 */
function ownPagesOnly(app: FastifyInstance) {
  app.addHook('onRequest', async (req, reply) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    const { 'sec-fetch-site': site, origin } = req.headers;
    const from = (() => { try { return new URL(origin ?? '').host; } catch { return ''; } })();
    const other = site ? site !== 'same-origin' && site !== 'none' : origin !== undefined && from !== req.headers.host;
    if (other) return reply.code(403).send({ error: 'This request does not come from the panel.' });
  });
}

function securityHeaders(app: FastifyInstance) {
  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    if (req.url.startsWith('/branding/')) return payload; // keeps its own sandbox policy
    // The Console tab shows this page in a frame. Other sites still can't.
    const framed = req.url.split('?')[0] === '/console.html';
    reply.header('X-Frame-Options', framed ? 'SAMEORIGIN' : 'DENY');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('Content-Security-Policy', [
      "default-src 'self'",
      "connect-src 'self'",
      "img-src 'self' data:",
      "style-src 'self' 'unsafe-inline'", // inline widths on meters
      "font-src 'self'", // Inter and JetBrains Mono are served by the panel itself
      `frame-ancestors ${framed ? "'self'" : "'none'"}`,
    ].join('; '));
    return payload;
  });
}

// ---- Own icon files (branding folder) ----------------------------------------
const brandingDir = path.resolve(config.brand.dir || path.join(path.dirname(path.resolve(config.dbPath)), 'branding'));
const ICON_FILE = /^os-(windows|linux)\.(svg|png|webp)$/;
const LOGO_FILE = /^logo\.(svg|png|webp)$/;

/** { osIcons: { windows: '/branding/os-windows.svg', … }, logo } for the files that exist. */
function brandingAssets() {
  const osIcons: Record<string, string> = {};
  let logo: string | null = null;
  try {
    for (const f of fs.readdirSync(brandingDir).sort()) {
      const m = ICON_FILE.exec(f);
      if (m && !osIcons[m[1]]) osIcons[m[1]] = `/branding/${f}`;
      if (!logo && LOGO_FILE.test(f)) logo = `/branding/${f}`;
    }
  } catch { /* no branding folder */ }
  return { osIcons, logo };
}

async function brandingFiles(app: FastifyInstance) {
  await app.register(fastifyStatic, {
    root: brandingDir,
    prefix: '/branding/',
    decorateReply: false,
    allowedPath: (p) => { const f = p.replace(/^\//, ''); return ICON_FILE.test(f) || LOGO_FILE.test(f); },
    setHeaders: (reply) => {
      // Files added by the operator: never allow scripts, even in an SVG opened directly.
      reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      reply.header('Cache-Control', 'public, max-age=3600');
    },
  });
}

/** Who a rate limit counts: an IPv4 address, or an IPv6 /64, as one machine can use all of it. */
function sender(ip: string) {
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const [start, end] = ip.split('::').map((part) => part.split(':').filter(Boolean));
  const zeros = end ? Array(Math.max(0, 8 - start.length - end.length)).fill('0') : [];
  return [...start, ...zeros, ...(end ?? [])].slice(0, 4).join(':');
}

/**
 * The server answers every error with errorHandler, whatever wrote the route. What a NestJS method throws reaches it
 * through ErrorsFilter; what Fastify refuses before the method runs (a body that the schema of the route does not
 * accept, too many requests) reaches it directly, so NestJS must not put its own handler in its place.
 */
class Adapter extends FastifyAdapter {
  override setErrorHandler() { return this.getInstance(); }
}

/**
 * One server: what `setup` registers as plain Fastify plugins (the session, the console, the files of the pages) and,
 * on the same Fastify instance, the routes of a NestJS module.
 */
async function buildServer(name: string, module: Type, setup: (app: FastifyInstance) => Promise<void>) {
  const app = Fastify({
    logger: { base: { server: name } },
    // Behind nginx on this machine, which ends TLS. Only it is believed for the address of the visitor: somebody who
    // reaches the port another way does not choose the address that the limits and the journal see.
    trustProxy: 'loopback',
    bodyLimit: 64 * 1024,
  });
  app.setErrorHandler(errorHandler);
  securityHeaders(app);
  ownPagesOnly(app);
  await app.register(cookie);
  await app.register(rateLimit, { global: false, keyGenerator: (req) => sender(req.ip) });
  // Public: the sign-in page shows the product name before anyone is signed in.
  app.get('/api/brand', async () => ({ name: config.brand.name, ...brandingAssets(), scheme: currentScheme() }));
  // Liveness for monitoring: the process runs and the database answers.
  app.get('/healthz', { logLevel: 'warn' }, async (req, reply) => {
    try {
      db.prepare('SELECT 1').get();
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });
  await setup(app);

  // bodyParser: false keeps the reading of JSON by Fastify, with the size limit above.
  const nest = await NestFactory.create<NestFastifyApplication>(module, new Adapter(app as never), {
    bodyParser: false,
    logger: new ServerLogger(app.log),
  });
  nest.useGlobalFilters(new ErrorsFilter());
  return { nest, log: app.log };
}

// ---- Customer panel ---------------------------------------------------------
// In production the files are in the Nix store, where every file is dated 1970. An ETag is made of the size and
// the date: the page of a new version had the ETag of the old one, browsers kept the old page, and it asked for
// scripts that were gone: a white page until a forced reload (2027-01-02). So: no ETag and no date, the page is
// never kept, and what Vite names after its content (assets/) is kept for good.
const FRESH = {
  etag: false,
  lastModified: false,
  cacheControl: false,
  setHeaders: (reply: { header(name: string, value: string): unknown }, file: string) => {
    reply.header('Cache-Control', file.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
  },
};
// Contains no admin routes at all.
const customer = await buildServer('customer', CustomerModule, async (app) => {
  await app.register(websocket, { options: { maxPayload: 16 * 1024 * 1024 } });
  await app.register(sessions, { scope: 'customer' });
  await app.register(consoleRoutes);

  await app.register(fastifyStatic, { root: web('customer'), ...FRESH });
  if (fs.existsSync(brandingDir)) await brandingFiles(app);
});

// ---- Admin interface --------------------------------------------------------
const admin = await buildServer('admin', AdminModule, async (app) => {
  await app.register(sessions, { scope: 'admin' });

  await app.register(fastifyStatic, { root: web('admin'), ...FRESH });
  if (fs.existsSync(brandingDir)) await brandingFiles(app);
});

admin.log.info(`pve-panel ${versionInfo.version}${versionInfo.commit ? ` (${versionInfo.commit.slice(0, 7)})` : ''}, Node ${process.version}`);
bootstrapAdmin(admin.log);

await customer.nest.listen(config.port, config.host);
await admin.nest.listen(config.adminPort, config.adminHost);

// Secure cookies are dropped by browsers on plain http (except localhost).
for (const [portal, url] of Object.entries<string>(config.oidc.enabled ? config.oidc.publicUrl : {})) {
  if (url && config.cookieSecure && /^http:\/\//.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(url)) {
    admin.log.warn(`The ${portal} public URL ${url} uses plain http while COOKIE_SECURE=true: browsers will drop `
      + 'the sign-in cookies there. Use https, or set COOKIE_SECURE=false only for testing.');
  }
}

// Stop cleanly when systemd stops the service, or on Ctrl+C: finish open requests, close the database.
let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    admin.log.info(`${signal} received, shutting down`);
    const force = setTimeout(() => process.exit(1), 8000);
    force.unref();
    await Promise.allSettled([customer.nest.close(), admin.nest.close()]);
    try { db.close(); } catch { /* already closed */ }
    process.exit(0);
  });
}

if (config.adminHost !== '127.0.0.1' && config.adminHost !== '::1' && config.adminHost !== 'localhost') {
  admin.log.warn(`Admin interface is listening on ${config.adminHost}:${config.adminPort}. `
    + 'Make sure a firewall or VPN restricts who can reach it.');
}
