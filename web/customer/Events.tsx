// A list of things that happened, newest first: on a server, and on the account. One title for each day.
import { dayOf, hourOf, t } from '../shared/lang.ts';

export interface EventLine {
  what: string;
  /** What it was about: a name, a port. */
  note?: string | null;
  /** UTC, as SQLite writes it. */
  at: string;
  /** Who did it, or from which address. */
  by: string;
}

export function Events({ id, lines }: { id: string; lines: EventLine[] }) {
  if (!lines.length) return <p id={id} className="muted">{t('Nothing yet.')}</p>;
  const days = new Map<string, EventLine[]>();
  for (const l of lines) days.set(dayOf(l.at), [...(days.get(dayOf(l.at)) ?? []), l]);
  return (
    <div id={id} className="events">
      {[...days].map(([day, list]) => (
        <section key={day}>
          <h3>{day}</h3>
          <ul className="snap-list">
            {list.map((l, i) => (
              <li key={i}>
                <time className="muted">{hourOf(l.at)}</time>
                <span className="grow">{l.what}{l.note && <span className="mono"> {l.note}</span>}</span>
                <span className="muted">{l.by}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
