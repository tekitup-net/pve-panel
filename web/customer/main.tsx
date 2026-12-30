// The customer panel: one page, drawn by App.tsx into #root of index.html.
import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { applyBrand } from '../shared/icons.ts';
import { client } from '../shared/client.ts';
import { App } from './App.tsx';

// An invitation link is "#invite=<token>": after "#", so the token never reaches the server's logs. It leaves the
// address bar right away; the page that asks for the password (shared/signin/Invitation.tsx) sends it in the body
// of its requests.
const invitation = /^#invite=([A-Za-z0-9_-]{40,60})$/.exec(location.hash)?.[1] ?? null;
if (invitation) history.replaceState(null, '', location.pathname);

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}><App brand={applyBrand()} invitation={invitation} /></QueryClientProvider>,
);
