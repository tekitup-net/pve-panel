import { drawing } from './icons.js';

/** An icon of icons.js as a React element: the same <svg> as icon() writes, so the same styles fit. */
export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      // The drawings are ours (icons.js), never something that a person wrote.
      dangerouslySetInnerHTML={{ __html: drawing(name) }}
    />
  );
}
