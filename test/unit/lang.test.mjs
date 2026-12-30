// TekitUp: the customer panel in French. Every sentence of the interface and every refusal of the server has its
// French in web/shared/fr.ts, with the same {values} and <parts>.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// lang.ts reads the page it runs in: one that offers French, to somebody who chose it.
globalThis.document = { documentElement: { dataset: { languages: 'en fr' } }, querySelectorAll: () => [] };
globalThis.localStorage = { getItem: () => 'fr' };
const { fr } = await import('../../web/shared/fr.ts');
const { t, rich, fromServer, lang } = await import('../../web/shared/lang.ts');

const root = path.resolve(import.meta.dirname, '../..');
const files = (dir, ...ends) => fs.readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile() && ends.some((end) => f.name.endsWith(end)) && f.name !== 'fr.ts')
  .map((f) => path.join(f.parentPath, f.name));
const STRING = String.raw`(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)")`;
const plain = (m) => (m[1] ?? m[2]).replace(/\\(['"])/g, '$1');
const marks = (s) => (s.match(/\{\w+\}|<\/?\w+>/g) ?? []).sort().join();

test('every sentence of the interface has its French', () => {
  assert.equal(lang, 'fr');
  const keys = new Set();
  for (const file of [...files('web/customer', '.ts', '.tsx', '.html'), ...files('web/shared', '.ts', '.tsx')]) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(new RegExp(String.raw`(?<![\w.])(?:t|rich)\(\s*${STRING}`, 'g'))) keys.add(plain(m));
    for (const m of text.matchAll(new RegExp(`friendly\\(err, ${STRING}`, 'g'))) keys.add(plain(m));
    if (file.endsWith('.html')) for (const m of text.matchAll(/<[a-z0-9]+\b[^>]*\bdata-t\b[^>]*>(.*?)<\//gs)) keys.add(m[1].trim().replace(/\s+/g, ' '));
  }
  assert.ok(keys.size > 350, `the sentences were found: ${keys.size}`);
  assert.deepEqual([...keys].filter((key) => !(key in fr)), [], 'sentences without French');
  for (const [en, french] of Object.entries(fr)) assert.equal(marks(french), marks(en), `the same values and parts: ${en}`);
});

test('every refusal of the server has its French, with its numbers and names', () => {
  // What a person never reads: a wrong call of the API, by a program.
  const notForPeople = [/^Unsupported action/, /^timeframe must be/];
  const missing = [];
  for (const file of files('src', '.ts').filter((f) => !/src\/(admin|scripts)\//.test(f))) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/(?:Exception|Refusal|PasskeyError)\((?:\d+, *)?(?:'((?:[^'\\\n]|\\.)*)'|`([^`\n]*)`)/g)) {
      const sentence = (m[1] ?? m[2]).replace(/\\'/g, "'").replace(/\$\{[^}]*\}/g, '7');
      if (!notForPeople.some((re) => re.test(sentence)) && fromServer(sentence) === sentence) missing.push(sentence);
    }
  }
  assert.deepEqual(missing, []);
  assert.equal(fromServer('You have 3 ports. Remove one to add another.'), 'Vous avez 3 ports. Retirez-en un pour en ajouter un autre.');
  assert.equal(fromServer('This is more than your quota: CPU cores, memory'), 'Cela dépasse votre quota\u00a0: Cœurs, mémoire');
  assert.equal(fromServer('VM 101 not running'), 'VM 101 not running', 'what Proxmox says stays as it is');
});

test('a sentence with values, and one with a link in it', () => {
  assert.equal(t('You have {n} of {max} ports. Remove one to add another.', { n: 2, max: 3 }), 'Vous avez 2 ports sur 3. Retirez-en un pour en ajouter un autre.');
  assert.equal(t('A sentence that nobody translated'), 'A sentence that nobody translated');
  const drawn = rich('Change size of {name}', { b: (inside) => `[${inside}]` }, { name: '<b>x</b>' });
  assert.deepEqual(drawn.map((piece) => piece.props.children), ['Changer la taille de <b>x</b>'], 'a name that somebody typed is never read as a part');
  const linked = rich('For a public IPv4 address, ask us in <a>Support</a>.', { a: (inside) => `[${inside}]` });
  assert.deepEqual(linked.map((piece) => piece.props.children), ['Pour une adresse IPv4 publique, demandez-nous dans ', '[Support]', '.']);
});
