import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { Support, type SupportProps } from './Support.tsx';

// What the pages written with React asked the API. No second try: a refusal is an answer.
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
let shown: { root: Root; box: HTMLElement } | null = null;

/**
 * Shows the page Support in `el`. For the part of the panel that is not written with React yet (app.js): it calls this
 * again to show another request, and it shows its other pages by writing over `el`, which closes this one.
 */
export function showSupport(el: HTMLElement, props: SupportProps) {
  if (!shown?.box.isConnected) {
    const box = document.createElement('div');
    el.replaceChildren(box);
    const root = createRoot(box);
    shown = { root, box };
    // Once app.js wrote another page over it, the page must stop asking the API every ten seconds.
    new MutationObserver((_, watch) => {
      if (box.isConnected) return;
      watch.disconnect();
      root.unmount();
    }).observe(el, { childList: true });
  }
  shown.root.render(<QueryClientProvider client={client}><Support {...props} /></QueryClientProvider>);
}
