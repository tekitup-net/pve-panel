import type { ReactNode } from 'react';
import { Icon } from '../shared/Icon.tsx';

/** The top of a page: its name, one line about what it holds, and at the right its filter and its button. */
export function Head({ title, line, children }: { title: string; line?: ReactNode; children?: ReactNode }) {
  return (
    <div className="detail-head">
      <div>
        <h1>{title}</h1>
        {line && <p className="muted plan-line">{line}</p>}
      </div>
      {children && <div className="head-tools">{children}</div>}
    </div>
  );
}

/** The way back from the page of one server, one account or one request to their list. */
export function Back({ to, label }: { to: string; label: string }) {
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      <a className="link-btn" href={`#${to}`} data-back="">
        <Icon name="back" size={16} />
        <span>{label}</span>
      </a>
    </nav>
  );
}
