// The colour scheme for everyone: this interface, the customer portal, the sign-in pages and the emails.
import { useEffect, useRef, useState } from 'react';
import type { Appearance } from '../../../src/admin/settings.types.ts';
import { Icon } from '../../shared/Icon.tsx';
import { applyScheme } from '../../shared/icons.js';
import { api, fail, toast } from '../../shared/ui.js';

export function AppearanceCard({ appearance: ap, saved }: { appearance: Appearance; saved(now: Appearance): void }) {
  // The scheme that the admin is trying: shown on this page only, until Save.
  const [preview, setPreview] = useState<string | null>(null);
  const changed = preview !== null && preview !== ap.scheme;

  // A scheme that was only tried must not stay on the page when the tab is left.
  const last = useRef({ preview, scheme: ap.scheme });
  useEffect(() => { last.current = { preview, scheme: ap.scheme }; });
  useEffect(() => () => { if (last.current.preview) applyScheme(last.current.scheme); }, []);

  const pick = (id: string) => {
    setPreview(id);
    document.documentElement.dataset.scheme = id;
  };
  const cancel = () => {
    setPreview(null);
    applyScheme(ap.scheme);
  };
  const save = async () => {
    try {
      const now: Appearance = await api('/api/admin/settings/appearance', { method: 'PUT', body: { scheme: preview } });
      applyScheme(now.scheme);
      setPreview(null);
      saved(now);
      toast(`Color scheme “${now.schemes.find((x) => x.id === now.scheme)?.name}” is now used everywhere. Open pages pick it up when they reload.`);
    } catch (err) { fail(err); }
  };

  return (
    <section className="security-card settings-card">
      <div className="settings-head">
        <h2 className="twofa-title"><span className="title-ico"><Icon name="palette" /></span>Appearance</h2>
        <p className="muted">
          The color scheme for everyone: this admin interface, the customer portal, the sign-in pages
          and emails. Each scheme has a light and a dark variant; the panel follows each device's light/dark setting.
        </p>
      </div>
      <div className="scheme-grid" role="radiogroup" aria-label="Color scheme">
        {ap.schemes.map((sc) => (
          <button key={sc.id} type="button" className="scheme-tile" role="radio" data-scheme-pick={sc.id} aria-checked={sc.id === (preview ?? ap.scheme)} onClick={() => pick(sc.id)}>
            <span className="scheme-preview" aria-hidden="true" style={{ background: sc.canvas }}>
              <span className="sp-side"><i /><i /><i /></span>
              <span className="sp-main">
                <span className="sp-line" /><span className="sp-line short" />
                <span className="sp-btn" style={{ background: sc.accent }} />
              </span>
            </span>
            <span className="scheme-name">{sc.name}{sc.id === ap.scheme && <>{' '}<span className="pill pill-running">Active</span></>}</span>
            <span className="muted small">{sc.description}</span>
          </button>
        ))}
      </div>
      <div className="row">
        <button type="button" className="btn primary" data-scheme-save="" disabled={!changed} onClick={save}>Save for everyone</button>
        <button type="button" className="btn ghost" data-scheme-cancel="" hidden={!changed} onClick={cancel}>Cancel preview</button>
        <span className="muted small" id="scheme-note">{changed ? 'Preview on this page only. Save to apply it everywhere.' : ''}</span>
      </div>
    </section>
  );
}
