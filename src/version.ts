// Which version is running.
//
// NixOS gives the version and the commit when it makes the package (PANEL_VERSION, PANEL_COMMIT).
// Without them (running from source) the version is the one of package.json with "-dev".

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const repoUrl = String(pkg.repository?.url ?? '').replace(/^git\+/, '').replace(/\.git$/, '').replace(/\/+$/, '');

const stamped = process.env.PANEL_VERSION && process.env.PANEL_VERSION !== 'dev' ? process.env.PANEL_VERSION : null;
const commit = process.env.PANEL_COMMIT && process.env.PANEL_COMMIT !== 'unknown' ? process.env.PANEL_COMMIT : null;
const startedAt = new Date();

export const versionInfo = {
  version: stamped ?? `${pkg.version}-dev`,
  commit,
  repoUrl: repoUrl || null,
  commitUrl: repoUrl && commit ? `${repoUrl}/commit/${commit}` : null,
  node: process.version,
  startedAt: startedAt.toISOString(),
};
