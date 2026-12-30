import { QueryClient } from '@tanstack/react-query';

// What the pages asked the API, for both interfaces. No second try: a refusal is an answer.
export const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
