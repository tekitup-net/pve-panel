import fs from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const web = import.meta.dirname;

/** A file that keeps its name and its address, for whoever downloads it by that address. */
export const asIs = (file: string): Plugin => ({
  name: `as-is:${path.basename(file)}`,
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: path.basename(file), source: fs.readFileSync(file) });
  },
});

/** The notes in the pages are for who reads the code: the browser does not get them. */
const noNotes: Plugin = { name: 'no-notes', transformIndexHtml: (html) => html.replace(/^[ \t]*<!--[\s\S]*?-->\n?/gm, '') };

/**
 * One of the two interfaces. It is built to dist/web/<name>, the only folder that the server of that name serves, so
 * nothing of the administration is ever in the files of the persons.
 * `api`: where the server of that name listens, for `vite dev`, which passes the API on to it.
 */
export const panel = (name: string, { pages = ['index.html'], api = 3000, plugins = [] as Plugin[] } = {}) => defineConfig({
  root: path.join(web, name),
  publicDir: path.join(web, 'public'), // the icons of the browser tab, at addresses that never change
  plugins: [react(), noNotes, ...plugins],
  build: {
    outDir: path.join(web, '..', 'dist', 'web', name),
    emptyOutDir: true,
    rolldownOptions: { input: pages.map((page) => path.join(web, name, page)) },
  },
  server: {
    proxy: {
      '/api': { target: `http://127.0.0.1:${api}`, ws: true },
      '/branding': `http://127.0.0.1:${api}`,
    },
  },
});
