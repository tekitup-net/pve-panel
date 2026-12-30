// Color schemes, chosen by an administrator (Settings → Appearance) and applied
// to the admin interface, the customer portal, both sign-in pages and emails.
// Each scheme has a light and a dark variant (the panel follows the device's
// light/dark setting); contrast is at least 4.5:1 for text (WCAG AA).
// A scheme is a paper tint and an action colour; see DESIGN.md.
// The colors themselves live in web/shared/styles.css ([data-scheme="…"]).

import { db } from './db.js';


export const SCHEMES = [
  { id: 'harbor', name: 'Harbor', description: 'Blue on mint paper — the default', accent: '#1f6fc8', canvas: '#f5faf6' },
  { id: 'forest', name: 'Forest', description: 'Green on sky paper', accent: '#1d7350', canvas: '#f5f9ff' },
  { id: 'ember', name: 'Ember', description: 'Orange on peach paper', accent: '#b9400f', canvas: '#fff9f5' },
  { id: 'orchid', name: 'Orchid', description: 'Violet on lilac paper', accent: '#7339e0', canvas: '#fcf7ff' },
  { id: 'graphite', name: 'Graphite', description: 'Teal on grey paper', accent: '#0d7068', canvas: '#f6f6f6' },
];
export const DEFAULT_SCHEME = 'harbor';
const KEY = 'appearance';
const setting = db.prepare('SELECT value FROM settings WHERE key = ?');
const saveSetting = db.prepare(`
  INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
`);
/** A line of the table settings holds one value, as JSON. */
const read = <T>(key: string) => {
  const row = setting.get(key) as { value: string } | undefined;
  return row ? JSON.parse(row.value) as T : null;
};

/** TekitUp: the message at the top of the customer portal, '' for none. */
export function currentNotice(): string {
  return read<{ text: string }>('notice')?.text ?? '';
}

export function setNotice(text: string) {
  saveSetting.run('notice', JSON.stringify({ text: text.trim() }));
  return currentNotice();
}

export function currentScheme(): string {
  const id = read<{ scheme: string }>(KEY)?.scheme;
  return id && SCHEMES.some((s) => s.id === id) ? id : DEFAULT_SCHEME;
}

export function setScheme(id: string) {
  if (!SCHEMES.some((s) => s.id === id)) {
    throw Object.assign(new Error('Unknown color scheme'), { statusCode: 400, expose: true });
  }
  saveSetting.run(KEY, JSON.stringify({ scheme: id }));
  return id;
}

/** Colors for emails (light variant): the action colour and the paper tint. */
export function schemeColors() {
  const s = SCHEMES.find((x) => x.id === currentScheme())!;
  return { accent: s.accent, canvas: s.canvas };
}
