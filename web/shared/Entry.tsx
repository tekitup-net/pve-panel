import { Icon } from './Icon.tsx';

/** One line of a menu. alert: the number is something to look at, in red, and the title says what. */
export function Entry({ id, icon, label, count, alert, current, open }: {
  id: string; icon: string; label: string; count?: number; alert?: string; current: boolean; open(): void;
}) {
  return (
    <button className="nav-item" id={id} aria-current={current} onClick={open}>
      <Icon name={icon} /><span>{label}</span>
      {alert ? <span className="count alert" title={alert}>{count}</span> : <span className="count">{count || ''}</span>}
    </button>
  );
}
