// Which version runs.
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect } from 'react';
import type { AboutInfo } from '../../../src/admin/admin.types.ts';
import { get } from '../../shared/api.ts';
import { fail } from '../../shared/ui.js';
import { Head } from '../Head.tsx';
import { fresh } from '../lists.ts';

const uptime = (sec: number) => {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
};
const Ext = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;

export function About() {
  const about = useQuery({ queryKey: ['admin', 'about'], queryFn: () => get<AboutInfo>('/api/admin/about'), ...fresh });
  useEffect(() => { if (about.error) fail(about.error); }, [about.error]);
  if (!about.data) return about.isError ? null : <p className="muted">Loading…</p>;

  const a = about.data;
  return (
    <div className="about">
      <Head title="About" line={<span className="about-version">v{a.version}</span>} />
      <dl className="specs cols-2">
        <div><dt>Commit</dt><dd className="mono">{!a.commit ? '–' : a.commitUrl ? <Ext href={a.commitUrl}>{a.commit.slice(0, 7)}</Ext> : a.commit.slice(0, 7)}</dd></div>
        <div><dt>Running since</dt><dd>{new Date(a.startedAt).toLocaleString()} <span className="muted small">({uptime(a.uptimeSeconds)})</span></dd></div>
        <div><dt>Node.js</dt><dd className="mono">{a.node}</dd></div>
        <div><dt>Source</dt><dd>{a.repoUrl ? <Ext href={a.repoUrl}>{a.repoUrl.replace(/^https:\/\//, '')}</Ext> : '–'}</dd></div>
      </dl>
    </div>
  );
}
