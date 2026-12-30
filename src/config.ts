import 'dotenv/config';

/** The two applications of the panel: the one of the persons and the administration. Each is its own server. */
export type Scope = 'customer' | 'admin';

function required(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`Missing required environment variable ${key} (see example.env)`);
  return value;
}

export const config = {
  // Product name shown in both interfaces (sign-in, sidebar, page titles)
  brand: {
    name: (process.env.PANEL_NAME || 'PVE Panel').trim().slice(0, 40),
    // Optional own icon files (os-windows.svg, os-linux.png, …); see the documentation: https://sebastianflint.github.io/pve-panel
    dir: process.env.BRANDING_DIR || null,
  },
  // Customer panel
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || '0.0.0.0',
  // Admin interface: separate server, local-only by default
  adminPort: Number(process.env.ADMIN_PORT || 3001),
  adminHost: process.env.ADMIN_HOST || '127.0.0.1',
  jwtSecret: required('JWT_SECRET'),
  cookieSecure: process.env.COOKIE_SECURE !== 'false',
  dbPath: process.env.DB_PATH || './data/panel.db',
  pve: {
    url: required('PVE_URL').replace(/\/+$/, ''),
    tokenId: required('PVE_TOKEN_ID'),
    tokenSecret: required('PVE_TOKEN_SECRET'),
    verifyTls: process.env.PVE_VERIFY_TLS !== 'false',
    caFile: process.env.PVE_CA_FILE || null,
  },
  // Sign-in methods. OIDC: Authorization Code flow + PKCE (S256), state, nonce,
  // PAR when the provider supports it; tokens validated by openid-client.
  auth: {
    password: {
      customer: process.env.PASSWORD_LOGIN_CUSTOMER !== 'false',
      admin: process.env.PASSWORD_LOGIN_ADMIN !== 'false',
    },
    // TekitUp: the admin pages are on the Internet. Every admin signs in with a second factor, whoever made the account.
    adminTotp: process.env.ADMIN_REQUIRE_2FA === 'true',
  },
  oidc: {
    enabled: process.env.OIDC_ENABLED === 'true',
    issuer: (process.env.OIDC_ISSUER || '').trim(),
    clientId: (process.env.OIDC_CLIENT_ID || '').trim(),
    clientSecret: process.env.OIDC_CLIENT_SECRET || '',
    portals: (process.env.OIDC_PORTALS || 'customer,admin').split(',').map((p) => p.trim()).filter(Boolean),
    label: (process.env.OIDC_BUTTON_LABEL || 'Sign in with single sign-on').trim().slice(0, 60),
    scopes: (process.env.OIDC_SCOPES || 'openid email profile').trim(),
    publicUrl: {
      customer: (process.env.PANEL_PUBLIC_URL || '').replace(/\/+$/, ''),
      admin: (process.env.ADMIN_PUBLIC_URL || '').replace(/\/+$/, ''),
    },
    allowedDomains: (process.env.OIDC_ALLOWED_DOMAINS || '').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean),
    requireVerifiedEmail: process.env.OIDC_REQUIRE_VERIFIED_EMAIL !== 'false',
    autoCreate: process.env.OIDC_AUTO_CREATE === 'true',
    trustIdpMfa: process.env.OIDC_TRUST_IDP_MFA !== 'false',
    par: (process.env.OIDC_USE_PAR || 'auto').toLowerCase(),     // auto | always | never
    allowInsecureHttp: process.env.OIDC_ALLOW_INSECURE_HTTP === 'true', // testing only
  },
  // Passkeys (WebAuthn): sign-in with fingerprint, face, device PIN or security key
  passkeys: {
    enabled: process.env.PASSKEYS_ENABLED !== 'false',
  },
  // Show the panel version to signed-in customers (sidebar + Account page)
  showVersionToCustomers: process.env.SHOW_VERSION_TO_CUSTOMERS !== 'false',
  // TekitUp: websites, see sites/. domain: names are made under it; empty, the service is off.
  // gateway: the IPv6 address of the machine that may ask which name goes where. max: names for one person.
  sites: {
    domain: process.env.SITES_DOMAIN || '',
    gateway: process.env.SITES_GATEWAY || '',
    max: Number(process.env.SITES_MAX) || 3,
  },
  // TekitUp: support requests, see tickets/. email: who is told of a new request or a reply; empty: nobody.
  support: { email: process.env.SUPPORT_EMAIL || '' },
  // TekitUp: ports, see ports/. host: the public IPv4 address of the gateway, shown to the person;
  // empty, the service is off. first to last: the ports that the gateway listens on. max: ports for one person.
  ports: {
    host: process.env.PORTS_HOST || '',
    first: Number(process.env.PORTS_FIRST) || 20000,
    last: Number(process.env.PORTS_LAST) || 20999,
    max: Number(process.env.PORTS_MAX) || 5,
  },
  limits: {
    maxSnapshots: Number(process.env.MAX_SNAPSHOTS || 3),
  },
};

if (config.oidc.enabled) {
  const o = config.oidc;
  if (!o.issuer || !o.clientId) throw new Error('OIDC_ENABLED needs OIDC_ISSUER and OIDC_CLIENT_ID');
  if (!/^https:\/\//.test(o.issuer) && !o.allowInsecureHttp) throw new Error('OIDC_ISSUER must use https://');
  for (const portal of o.portals) {
    if (!['customer', 'admin'].includes(portal)) throw new Error(`OIDC_PORTALS: unknown portal "${portal}" (use customer, admin)`);
    if (!o.publicUrl[portal as Scope]) {
      throw new Error(`OIDC for the ${portal} portal needs ${portal === 'admin' ? 'ADMIN_PUBLIC_URL' : 'PANEL_PUBLIC_URL'} `
        + '(the address your browser uses, e.g. https://panel.example.com), to build the callback URL');
    }
  }
  if (!['auto', 'always', 'never'].includes(o.par)) throw new Error('OIDC_USE_PAR must be auto, always or never');
}
for (const portal of ['customer', 'admin'] as const) {
  const oidcHere = config.oidc.enabled && config.oidc.portals.includes(portal);
  if (!config.auth.password[portal] && !oidcHere) {
    throw new Error(`Password sign-in is off for the ${portal} portal and OIDC isn't enabled there: nobody could sign in`);
  }
}
