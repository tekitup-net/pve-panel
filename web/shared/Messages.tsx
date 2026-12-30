// TekitUp: the messages of a support request, as the person and the administration both see them.
import { useState } from 'react';
import { Icon } from './Icon.tsx';
import { brandMark } from './icons.ts';

export interface Line {
  /** Ours: it carries our logo, on the quiet flag colour. */
  staff: boolean;
  who: string;
  at: string;
  body: string;
}

export function Messages({ lines }: { lines: Line[] }) {
  const [mark] = useState(() => brandMark(18));
  return (
    <ol className="thread">
      {lines.map((m, n) => (
        <li key={n} className={m.staff ? 'msg staff' : 'msg'}>
          {m.staff
            ? <span className="msg-who" aria-hidden="true" dangerouslySetInnerHTML={{ __html: mark }} />
            : <span className="msg-who" aria-hidden="true"><Icon name="user" /></span>}
          <div>
            <p className="msg-head"><strong>{m.who}</strong><span className="muted">{m.at}</span></p>
            <p className="msg-body">{m.body}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}
