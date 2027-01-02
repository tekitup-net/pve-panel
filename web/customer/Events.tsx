// A list of things that happened, newest first: on a server, and on the account.
import { t } from '../shared/lang.ts';

export interface EventLine {
  what: string;
  /** What it was about: a name, a port. */
  note?: string | null;
  when: string;
  /** Who did it, or from which address. */
  by: string;
}

export function Events({ id, lines }: { id: string; lines: EventLine[] }) {
  if (!lines.length) return <p id={id} className="muted">{t('Nothing yet.')}</p>;
  return (
    <ul id={id} className="snap-list">
      {lines.map((l, i) => (
        <li key={i}>
          <div className="grow">
            <div>{l.what}{l.note && <span className="mono"> {l.note}</span>}</div>
            <div className="muted">{l.when} – {l.by}</div>
          </div>
        </li>
      ))}
    </ul>
  );
}
