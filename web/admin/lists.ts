// What the tabs written with React share.

/** A time of the database (UTC, without a zone) as a Date. */
export const utc = (time: string) => new Date(`${time.replace(' ', 'T')}Z`);

/** As before React: a tab asks the API when it opens and after an action, and keeps nothing for the next time. */
export const fresh = { gcTime: 0, refetchOnWindowFocus: false } as const;
