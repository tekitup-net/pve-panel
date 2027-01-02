// TekitUp: the panel in English or in French. The code holds the English; fr.ts holds the French of each sentence.
import { createElement, Fragment, type ReactNode } from 'react';
import { fr } from './fr.ts';

export type Lang = 'en' | 'fr';
type Values = Record<string, string | number>;

const page = typeof document === 'undefined' ? null : document.documentElement;
const kept = () => { try { return localStorage.getItem('lang'); } catch { return null; } };
// Only a page that says so (<html data-languages="en fr">) has the choice: the administration stays in English.
const offered = page?.dataset.languages?.split(' ') ?? [];
/** The language of the page: the choice of the person, or else that of their browser. */
export const lang: Lang = offered.includes('fr') && (kept() ?? navigator.language).startsWith('fr') ? 'fr' : 'en';
if (page && offered.length) page.lang = lang;

/** The choice of a person: kept in this browser, and the page starts again in it. */
export function setLang(next: Lang) {
  try { localStorage.setItem('lang', next); } catch { /* a browser that keeps nothing: the language of the browser stays */ }
  location.reload();
}

const said = (text: string) => (lang === 'fr' ? fr[text] ?? text : text);
const fill = (text: string, values?: Values) => (values ? text.replace(/\{(\w+)\}/g, (all, name) => String(values[name] ?? all)) : text);

/** A sentence in the language of the page. values: what stands for each {name} of it. */
export const t = (text: string, values?: Values) => fill(said(text), values);

/**
 * A sentence with a link or strong words in it: "Ask us in <a>Support</a>." Each <x>…</x> is drawn by parts.x.
 * The values come in after the cut: a name that somebody typed is never read as a part.
 */
export function rich(text: string, parts: Record<string, (inside: string) => ReactNode>, values?: Values): ReactNode[] {
  return said(text).split(/(<\w+>[^<]*<\/\w+>)/).map((piece, i) => {
    const part = /^<(\w+)>([^<]*)<\/\1>$/.exec(piece);
    return createElement(Fragment, { key: i }, part && parts[part[1]] ? parts[part[1]](fill(part[2], values)) : fill(piece, values));
  });
}

// The sentences of the server that hold a number or a name: "You have 3 ports." is 'You have {max} ports.' in fr.ts.
// Only those with enough words of their own, the longest first: '{size} memory' is not a sentence to look for.
const words = (key: string) => key.replace(/\{\w+\}/g, '').length;
const shapes = Object.keys(fr).filter((key) => key.includes('{') && words(key) >= 12).sort((a, b) => words(b) - words(a)).map((key) => ({
  key,
  names: [...key.matchAll(/\{(\w+)\}/g)].map((m) => m[1]),
  like: new RegExp(`^${key.split(/\{\w+\}/).map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(.+)')}$`),
}));

// What the HTML file of the page says itself, in its dialogs: each element marked data-t.
if (page && lang === 'fr') {
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = t(el.textContent.trim().replace(/\s+/g, ' '));
}

/** A sentence that the server wrote, in English: the same in the language of the page when fr.ts knows it. */
export function fromServer(message: string): string {
  if (lang !== 'fr') return message;
  if (fr[message]) return fr[message];
  for (const { key, names, like } of shapes) {
    const found = like.exec(message);
    if (found) return t(key, Object.fromEntries(names.map((name, i) => [name, found[i + 1].split(', ').map(said).join(', ')])));
  }
  return message;
}

/** A time as SQLite writes it (UTC, 2027-01-02 11:30:00), in the words and the hour of the person. */
const local = (utc: string) => new Date(`${utc.replace(' ', 'T')}Z`);
export const when = (utc: string) => local(utc).toLocaleString(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
/** Its day alone, then its hour alone: for a list with one title for each day. */
export const dayOf = (utc: string) => local(utc).toLocaleDateString(lang, { weekday: 'long', day: 'numeric', month: 'long' });
export const hourOf = (utc: string) => local(utc).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' });
