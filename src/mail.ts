// Email (SMTP), configured in the admin interface and stored in the database.
// The SMTP password is encrypted at rest and never sent back to the browser.

import nodemailer from 'nodemailer';
import { all, db, one } from './db.js';
import { config } from './config.js';
import { seal, open } from './secrets.js';
import { schemeColors } from './appearance.js';
import type { EmailChange, EmailSettings } from './admin/settings.types.js';

const KEY = 'email';
const PURPOSE = 'smtp-password';

/** The settings as they are kept: the password is sealed. */
type Kept = Omit<EmailChange, 'password'> & { password?: string | null };
/** A message ready to send, but for whom. */
interface Message { subject: string; text: string; html: string }
type Button = { href: string; label: string } | null;
/** The language of a person, as the panel kept it (users.lang). Anything but 'fr' is English. */
type Lang = string | null | undefined;
const say = (lang: Lang, en: string, fr: string) => (lang === 'fr' ? fr : en);

const read = (): Kept | null => {
  const row = one<{ value: string }>('SELECT value FROM settings WHERE key = ?', KEY);
  return row ? JSON.parse(row.value) : null;
};

/** Settings as shown in the admin interface (no password). */
export function emailSettings(): EmailSettings {
  const s = read();
  return {
    configured: !!(s?.host && s?.fromAddress && s?.panelUrl),
    host: s?.host ?? '',
    port: s?.port ?? 587,
    security: s?.security ?? 'starttls',      // tls | starttls | none
    username: s?.username ?? '',
    hasPassword: !!s?.password,
    fromName: s?.fromName ?? config.brand.name,
    fromAddress: s?.fromAddress ?? '',
    panelUrl: s?.panelUrl ?? config.oidc.publicUrl.customer ?? '',
    updatedAt: one<{ updated_at: string }>('SELECT updated_at FROM settings WHERE key = ?', KEY)?.updated_at ?? null,
  };
}

export const emailConfigured = () => emailSettings().configured;

/**
 * Saves settings. `password`: undefined = keep the stored one, '' = remove it,
 * anything else = store (encrypted).
 */
export function saveEmailSettings(input: EmailChange) {
  const current = read();
  const next: Kept = {
    host: input.host.trim(),
    port: input.port,
    security: input.security,
    username: (input.username ?? '').trim(),
    fromName: (input.fromName ?? '').trim(),
    fromAddress: input.fromAddress.trim(),
    panelUrl: input.panelUrl.trim().replace(/\/+$/, ''),
    password: input.password === undefined ? current?.password
      : input.password === '' ? null
      : seal(PURPOSE, input.password),
  };
  db.prepare(`
    INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(KEY, JSON.stringify(next));
  transport = null; // rebuilt with the new settings
}

export function deleteEmailSettings() {
  db.prepare('DELETE FROM settings WHERE key = ?').run(KEY);
  transport = null;
}

let transport: ReturnType<typeof nodemailer.createTransport> | null = null;
function getTransport() {
  if (transport) return transport;
  const s = read();
  if (!s?.host) throw Object.assign(new Error('Email is not configured'), { statusCode: 409, expose: true });
  let pass;
  if (s.password) {
    try { pass = open(PURPOSE, s.password); } catch {
      throw Object.assign(new Error('The stored SMTP password can no longer be read (JWT_SECRET changed?). Enter it again.'),
        { statusCode: 409, expose: true });
    }
  }
  transport = nodemailer.createTransport({
    host: s.host,
    port: s.port,
    secure: s.security === 'tls',             // TLS from the first byte (usually 465)
    requireTLS: s.security === 'starttls',    // refuse to continue without STARTTLS (usually 587)
    ignoreTLS: s.security === 'none',
    auth: s.username ? { user: s.username, pass } : undefined,
    tls: { minVersion: 'TLSv1.2' },           // certificates are always verified
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  return transport;
}

function sender() {
  const s = read()!;
  const name = (s.fromName || config.brand.name).replace(/["\r\n]/g, '');
  return `"${name}" <${s.fromAddress}>`;
}

/** Sends a message; throws with a readable reason when the server refuses. */
export async function sendMail({ to, subject, text, html }: Message & { to: string }) {
  try {
    const info = await getTransport().sendMail({ from: sender(), to, subject, text, html });
    return { messageId: info.messageId };
  } catch (err: any) {
    if (err.expose) throw err;
    const reason = err.response || err.message || String(err);
    throw Object.assign(new Error(`Sending the email failed: ${reason}`), { statusCode: 502, expose: true });
  }
}

// ---- Messages -----------------------------------------------------------------------

const esc = (t: unknown) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

function layout({ title, paragraphs, button, footer, lang }: { title: string; paragraphs: string[]; button?: Button; footer?: string | null; lang?: Lang }) {
  const brand = esc(config.brand.name);
  const { accent, canvas } = schemeColors(); // the panel's color scheme: action colour and paper tint
  const ink = '#29353c';
  return `<!doctype html><html><body style="margin:0;background:${canvas};font-family:Inter,Segoe UI,Helvetica,Arial,sans-serif;color:${ink}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${canvas};padding:32px 12px"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:12px;border:1px solid #eaebec">
<tr><td style="color:${ink};padding:22px 28px 0;font-size:16px;font-weight:600">${brand}</td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 16px;font-size:22px;font-weight:600;letter-spacing:-0.4px">${esc(title)}</h1>
${paragraphs.map((p) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55">${p}</p>`).join('\n')}
${button ? `<p style="margin:22px 0"><a href="${esc(button.href)}" style="background:${accent};color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:500;display:inline-block">${esc(button.label)}</a></p>
<p style="margin:0 0 14px;font-size:13px;color:#5f686d">${say(lang, "If the button doesn't work, copy this address into your browser:", 'Si le bouton ne marche pas, copiez cette adresse dans votre navigateur\u00a0:')}<br><span style="word-break:break-all">${esc(button.href)}</span></p>` : ''}
${footer ? `<p style="margin:22px 0 0;font-size:13px;color:#5f686d">${footer}</p>` : ''}
</td></tr></table></td></tr></table></body></html>`;
}

/**
 * The invitation: panel address, sign-in email, and either the one-time link to
 * set a password or, with single sign-on only, how to sign in.
 */
export function invitationMessage({ email, link, expiresHours, requireTotp, sso, passwordLogin, isAdmin }: {
  email: string; link: string | null; expiresHours: number; requireTotp: boolean; sso: string | null; passwordLogin: boolean; isAdmin: boolean;
}): Message {
  const s = emailSettings();
  const brand = config.brand.name;
  const panel = s.panelUrl;
  const steps: string[] = [];
  const text: string[] = [];

  const intro = `You now have access to ${brand}${isAdmin ? ' as an administrator' : ''}, where you can manage your servers.`;
  text.push('Hello,', '', intro, '', `Panel: ${panel}`, `Your sign-in email: ${email}`, '');
  steps.push(esc(intro));
  steps.push(`<strong>Panel:</strong> <a href="${esc(panel)}">${esc(panel)}</a><br><strong>Your sign-in email:</strong> ${esc(email)}`);

  if (passwordLogin && link) {
    const days = Math.round(expiresHours / 24);
    const line = `To get started, set your password with this personal link. It works once and expires in ${days} day${days === 1 ? '' : 's'}.`;
    text.push(line, link, '');
    steps.push(esc(line));
  }
  if (sso) {
    const line = passwordLogin
      ? `You can also sign in with "${sso}".`
      : `Sign in with "${sso}" on the panel, using your usual company account.`;
    text.push(line, '');
    steps.push(esc(line));
  }
  if (requireTotp) {
    const line = 'At your first sign-in you set up two-factor authentication: have an authenticator app (for example Google or Microsoft Authenticator) ready on your phone.';
    text.push(line, '');
    steps.push(esc(line));
  }
  const footer = "If you didn't expect this email, you can ignore it; nothing happens without the link.";
  text.push(footer);

  return {
    subject: `Your access to ${brand}`,
    text: text.join('\n'),
    html: layout({
      title: `Welcome to ${brand}`,
      paragraphs: steps,
      button: passwordLogin && link ? { href: link, label: 'Set your password' } : { href: panel, label: `Open ${brand}` },
      footer: esc(footer),
    }),
  };
}

export function testMessage(to: string): Message {
  const brand = config.brand.name;
  const line = `This is a test from ${brand}. Email sending works.`;
  return {
    subject: `${brand}: test email`,
    text: `${line}\n\nSent to ${to}.`,
    html: layout({ title: 'Email works', paragraphs: [esc(line)] }),
  };
}

// ---- A server that is ready (TekitUp) -----------------------------------------------------
// A new server or a new system takes minutes: the owner need not wait in front of the page.
export function readyMessage({ vmid, name, lang }: { vmid: number; name: string; lang?: Lang }): Message {
  const panel = emailSettings().panelUrl;
  const title = say(lang, `${name} is ready`, `${name} est prêt`);
  const body = say(lang, 'Your server is installed. You can connect to it now.', 'Votre serveur est installé. Vous pouvez vous y connecter.');
  return {
    subject: `[${config.brand.name}] ${title}`,
    text: `${title}\n\n${body}${panel ? `\n${panel}/#${vmid}` : ''}`,
    html: layout({ title, paragraphs: [esc(body)], button: panel ? { href: `${panel}/#${vmid}`, label: say(lang, 'Open the server', 'Ouvrir le serveur') } : null, lang }),
  };
}

// ---- A disk that is nearly full (TekitUp) --------------------------------------------------
export function diskMessage({ vmid, name, percent, lang }: { vmid: number; name: string; percent: number; lang?: Lang }): Message {
  const panel = emailSettings().panelUrl;
  const title = say(lang, `The disk of ${name} is almost full`, `Le disque de ${name} est presque plein`);
  const body = say(lang, `It is ${percent}% full. Free some space, or make it bigger in the Settings of the server.`,
    `Il est plein à ${percent} %. Libérez de la place, ou agrandissez-le dans les Réglages du serveur.`);
  return {
    subject: `[${config.brand.name}] ${title}`,
    text: `${title}\n\n${body}${panel ? `\n${panel}/#${vmid}` : ''}`,
    html: layout({ title, paragraphs: [esc(body)], button: panel ? { href: `${panel}/#${vmid}`, label: say(lang, 'Open the server', 'Ouvrir le serveur') } : null, lang }),
  };
}

// ---- Somebody an admin approves (TekitUp) --------------------------------------------------
// They signed in, were not in the list of members, and read that they had to wait: nothing else tells them it is over.
export function approvedMessage({ lang }: { lang?: Lang }): Message {
  const panel = emailSettings().panelUrl;
  const title = say(lang, 'Your account is approved', 'Votre compte est validé');
  const body = say(lang, 'You are now on our list of members. You can create your first server.',
    'Vous êtes maintenant dans notre liste de membres. Vous pouvez créer votre premier serveur.');
  return {
    subject: `[${config.brand.name}] ${title}`,
    text: `${title}\n\n${body}${panel ? `\n${panel}` : ''}`,
    html: layout({ title, paragraphs: [esc(body)], button: panel ? { href: panel, label: say(lang, 'Open the panel', 'Ouvrir le panel') } : null, lang }),
  };
}

// ---- Our message for everybody (TekitUp) --------------------------------------------------
// What an admin writes at the top of the panel, such as a maintenance, for who does not open the panel that day.
export function noticeMessage({ text, lang }: { text: string; lang?: Lang }): Message {
  const panel = emailSettings().panelUrl;
  const brand = config.brand.name;
  const title = say(lang, `Message from ${brand}`, `Message de ${brand}`);
  return {
    subject: `[${brand}] ${text.split('\n')[0].slice(0, 80)}`,
    text: `${text}${panel ? `\n\n${panel}` : ''}`,
    html: layout({ title, paragraphs: [esc(text).replace(/\n/g, '<br>')], button: panel ? { href: panel, label: say(lang, 'Open the panel', 'Ouvrir le panel') } : null, lang }),
  };
}

/**
 * Sends our message to every account, each in its language, one after the other: the mail server sees no burst.
 * Answers how many it is sent to, at once; `done` hears how it went, minutes later.
 */
export function mailNotice(text: string, done: (sent: number, failed: number) => void): number {
  getTransport(); // not configured: said now, not after the answer
  const people = all<{ email: string; lang: string | null }>('SELECT email, lang FROM users WHERE deleting = 0');
  (async () => {
    let failed = 0;
    for (const { email, lang } of people) await sendMail({ to: email, ...noticeMessage({ text, lang }) }).catch(() => { failed += 1; });
    done(people.length - failed, failed);
  })();
  return people.length;
}

// ---- Support requests (TekitUp) -----------------------------------------------------------
// staff: our answer, for the person. Otherwise a request or a reply of the person, for us.
export function ticketMessage({ id, subject, category, body, staff, from, vmid, lang: theirs }: {
  id: number; subject: string; category?: string; body: string; staff: boolean; from?: string; vmid?: number | null; lang?: Lang;
}): Message {
  const lang = staff ? theirs : null; // we read ours in English
  const panel = staff ? emailSettings().panelUrl : config.oidc.publicUrl.admin;
  const title = staff ? say(lang, 'We answered your request', 'Nous avons répondu à votre demande') : `Request from ${from}${vmid ? `, server ${vmid}` : ''}`;
  const where = staff ? say(lang, 'Reply in the panel, not to this email.', 'Répondez dans le panel, pas à cet e-mail.') : 'Answer in the Tickets tab of the administration.';
  // For us only: the person chose it, and reads the subject as they wrote it.
  const about = !staff && category && category !== 'other' ? `${category[0].toUpperCase()}${category.slice(1)}: ` : '';
  return {
    subject: `[${config.brand.name} #${id}] ${about}${subject}`,
    text: `${title}\n\n${body}\n\n${where}${panel ? `\n${panel}${staff ? `/#support-${id}` : ''}` : ''}`,
    html: layout({
      title,
      paragraphs: [esc(body).replace(/\n/g, '<br>')],
      button: staff && panel ? { href: `${panel}/#support-${id}`, label: say(lang, 'Open the request', 'Ouvrir la demande') } : null,
      footer: esc(where),
      lang,
    }),
  };
}
