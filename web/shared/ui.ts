// Helpers shared by the customer panel and the admin interface.
import { fromServer, lang, t } from './lang.ts';

/** An element that the page holds for sure: its HTML file has it. */
export const $ = <E extends Element = HTMLElement>(selector: string, root: ParentNode = document) => root.querySelector<E>(selector)!;

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);

export class SignedOut extends Error {}

let onUnauthorized = () => {};
/** Called when the session has expired (any 401 except from the login call). */
export function setUnauthorizedHandler(fn: () => void) { onUnauthorized = fn; }

/** One call to the API. A refusal throws an Error whose message is the sentence of the server. */
// any: each caller says what comes back, see api.ts.
export async function api(path: string, { method = 'GET', body }: { method?: string; body?: object } = {}): Promise<any> {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  // Sign-in steps answer 401 for wrong input (password, 2FA code); only other
  // requests mean the session has ended.
  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    onUnauthorized();
    throw new SignedOut();
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  // more: what the server says beside its sentence, as the field of a form that is wrong.
  if (!res.ok) throw Object.assign(new Error(data?.error ? fromServer(data.error) : t('Request failed ({status})', { status: res.status })), { more: data ?? {} });
  return data;
}

export function toast(message: string, kind = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  const box = $('#toasts');
  box.append(el);
  // Above a dialog that is open: under it, its backdrop blurs the words. A browser without popovers shows them as before.
  try { box.hidePopover(); box.showPopover(); } catch { /* under the dialog */ }
  setTimeout(() => el.remove(), kind === 'error' ? 7000 : kind === 'warn' ? 12000 : 4000);
}

export function fail(err: unknown) {
  if (!(err instanceof SignedOut)) toast(err instanceof Error ? err.message : String(err), 'error');
}

export function confirmAction(text: string, okLabel: string) {
  const dialog = $<HTMLDialogElement>('#confirm');
  $('#confirm-text').textContent = text;
  $('#confirm-ok').textContent = okLabel;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise<boolean>((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
  });
}

let promptReady = false;
function setupPrompt() {
  if (promptReady) return;
  promptReady = true;
  const input = $<HTMLInputElement>('#prompt-input');
  // Enter in the prompt means "save", not the first button in the form ("Cancel").
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (input.reportValidity()) $<HTMLDialogElement>('#prompt').close('ok');
  });
  $('#prompt-ok').addEventListener('click', (e) => {
    if (!input.reportValidity()) e.preventDefault();
  });
}

export function promptText(text: string, {
  value = '', hint = '', okLabel = t('Save'), minLength = 0, pattern = null as string | null, danger = false, type = 'text',
} = {}) {
  setupPrompt();
  const dialog = $<HTMLDialogElement>('#prompt');
  const input = $<HTMLInputElement>('#prompt-input');
  const ok = $('#prompt-ok');
  $('#prompt-text').textContent = text;
  $('#prompt-hint').textContent = hint;
  ok.textContent = okLabel;
  ok.className = `btn ${danger ? 'danger' : 'primary'}`;
  input.type = type;
  input.autocomplete = type === 'password' ? 'current-password' : 'off';
  input.value = value;
  input.minLength = minLength;
  input.required = minLength > 0 || !!pattern;
  if (pattern) input.pattern = pattern; else input.removeAttribute('pattern');
  dialog.returnValue = '';
  dialog.showModal();
  input.select();
  return new Promise<string | null>((resolve) => {
    dialog.addEventListener('close', () => {
      resolve(dialog.returnValue === 'ok' ? input.value : null);
    }, { once: true });
  });
}

export function generatePassword(length = 16) {
  // No look-alike characters (0/O, 1/l/I), so it can be read out or typed by hand.
  // Always contains upper, lower and a digit, which satisfies Windows' complexity rule.
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  for (;;) {
    const values = crypto.getRandomValues(new Uint32Array(length));
    const pw = Array.from(values, (v) => chars[v % chars.length]).join('');
    if (/[A-Z]/.test(pw) && /[a-z]/.test(pw) && /\d/.test(pw)) return pw;
  }
}

export const bytes = (n: number | null | undefined) => {
  if (n == null) return '–';
  const units = lang === 'fr' ? ['o', 'Ko', 'Mo', 'Go', 'To'] : ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
};
export const pct = (x: number | null | undefined) => `${Math.round((x ?? 0) * 100)}%`;
export const duration = (s: number | null | undefined) => {
  if (!s) return '–';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? t('{d}d {h}h', { d, h }) : h ? t('{h}h {m}m', { h, m }) : t('{m}m', { m });
};
