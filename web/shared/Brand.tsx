import { useEffect, useRef, useState } from 'react';
import { brandMark } from './icons.ts';

/** The logo and the product name, once the API gave it (applyBrand of icons.ts): [data-brand-mark] and [data-brand]. */
export function Brand({ brand, size }: { brand: Promise<string>; size: number }) {
  // Drawn once: icons.ts itself swaps what [data-brand-mark] holds for the logo of the branding folder.
  const [mark] = useState(() => brandMark(size));
  const name = useRef<HTMLSpanElement>(null);
  useEffect(() => { brand.then((product) => { if (name.current) name.current.textContent = product; }); }, [brand]);
  return <><span data-brand-mark="" dangerouslySetInnerHTML={{ __html: mark }} /><span data-brand="" ref={name} /></>;
}
