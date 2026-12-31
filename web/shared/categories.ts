import type { Category } from '../../src/tickets/tickets.types.ts';

/** The icon (icons.ts) of each category of a support request, in the order of the form. */
export const CATEGORY_ICON: Record<Category, string> = { server: 'server', network: 'network', runner: 'play', account: 'user', other: 'mail' };
