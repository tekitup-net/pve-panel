import { api } from './ui.ts';

// The calls to the API of ui.ts, with the type of what comes back. A refusal throws an Error whose message is the
// sentence of the server; a session that ended sends the person back to the sign-in page.

export const get = <T>(path: string): Promise<T> => api(path);

export const post = <T = null>(path: string, body?: object): Promise<T> => api(path, { method: 'POST', body });
