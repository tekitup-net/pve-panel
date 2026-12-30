// Which version runs, and whether a release is newer.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import type { AboutInfo } from '../../../src/admin/admin.types.ts';
import { get } from '../../shared/api.ts';
import { fail } from '../../shared/ui.js';
import { fresh } from '../lists.ts';

export interface AboutProps {
  /** The top bar shows the version too, with a dot when a release is newer. */
  onAbout(about: AboutInfo): void;
}

const KEY = ['admin', 'about'];
const date = (d: string | null | undefined) => (d ? new Date(d).toLocaleString() : '–');
const uptime = (sec: number) => {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
};
const Ext = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;

export function About({ onAbout }: AboutProps) {
  const client = useQueryClient();
  const about = useQuery({ queryKey: KEY, queryFn: () => get<AboutInfo>('/api/admin/about'), ...fresh });
  const [checking, setChecking] = useState(false);
  useEffect(() => { if (about.data) onAbout(about.data); }, [about.data]);
  useEffect(() => { if (about.error) fail(about.error); }, [about.error]);
  if (!about.data) return about.isError ? null : <p className="muted">Loading…</p>;

  const a = about.data;
  const u = a.update ?? {};
  // The server keeps the answer of GitHub for six hours: this asks GitHub now.
  const check = () => {
    setChecking(true);
    get<AboutInfo>('/api/admin/about?refresh=1').then((now) => client.setQueryData(KEY, now), fail).finally(() => setChecking(false));
  };

  return (
    <div className="about">
      <div className="about-head">
        <span className="about-version">v{a.version}</span>
        <span className={`pill ${a.isRelease ? 'pill-running' : 'pill-busy'}`}>{a.isRelease ? 'Release' : 'Development build'}</span>
      </div>
      {!u.checked ? (
        <div className="notice about-notice"><p><strong>Couldn't check for updates.</strong> {u.reason ?? ''}</p></div>
      ) : u.updateAvailable && u.latest ? (
        <div className="notice warn about-notice">
          <p>
            <strong>Version {u.latest.version} is available</strong>{u.latest.publishedAt ? `, released ${new Date(u.latest.publishedAt).toLocaleDateString()}` : ''}.{' '}
            <Ext href={u.latest.url}>See what's new</Ext>.
          </p>
        </div>
      ) : u.latest ? (
        <div className="notice about-notice ok"><p><strong>You're running the latest release.</strong></p></div>
      ) : (
        <div className="notice about-notice"><p>{u.reason ?? 'No releases published yet.'}</p></div>
      )}
      <dl className="specs cols-3">
        <div><dt>Version</dt><dd className="mono">{a.releaseUrl && a.isRelease ? <Ext href={a.releaseUrl}>{a.version}</Ext> : a.version}</dd></div>
        <div><dt>Commit</dt><dd className="mono">{!a.commit ? '–' : a.commitUrl ? <Ext href={a.commitUrl}>{a.commit.slice(0, 7)}</Ext> : a.commit.slice(0, 7)}</dd></div>
        <div><dt>Built</dt><dd>{date(a.buildDate)}</dd></div>
        <div><dt>Running since</dt><dd>{date(a.startedAt)} <span className="muted small">({uptime(a.uptimeSeconds)})</span></dd></div>
        <div><dt>Node.js</dt><dd className="mono">{a.node}</dd></div>
        <div><dt>Source</dt><dd>{a.repoUrl ? <Ext href={a.repoUrl}>{a.repoUrl.replace(/^https:\/\//, '')}</Ext> : '–'}</dd></div>
      </dl>
      <div className="row">
        <button className="btn" data-check-updates="" disabled={checking} onClick={check}>{checking ? 'Checking…' : 'Check for updates now'}</button>
        {u.checkedAt && <span className="muted small">Last checked {date(u.checkedAt)}</span>}
      </div>

      <h2 className="h2">How to update</h2>
      <ol className="about-steps">
        <li><strong>Portainer:</strong> Stacks, your stack, <em>Update the stack</em> with <em>Re-pull image and redeploy</em> switched on.</li>
        <li><strong>UGREEN Docker app:</strong> Project, your project, redeploy it (it pulls the image again).</li>
        <li><strong>Command line:</strong> <span className="mono">docker compose pull && docker compose up -d</span></li>
      </ol>
      <p className="muted small">
        If you pinned a release in <span className="mono">PANEL_IMAGE</span>, change the version there first.
        {' '}Your data stays in the volume; database changes are applied automatically at start.
      </p>
    </div>
  );
}
