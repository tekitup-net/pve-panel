// What the pages of the administration share.

/** A time of the database (UTC, without a zone) as a Date. */
export const utc = (time: string) => new Date(`${time.replace(' ', 'T')}Z`);

/** A page asks the API when it opens and after an action, and keeps nothing for the next time. */
export const fresh = { gcTime: 0, refetchOnWindowFocus: false } as const;
