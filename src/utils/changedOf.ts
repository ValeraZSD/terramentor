/**
 * What an edit changed, of the fields it could: only that is sent. The rest it
 * started from may be older than what the server has by now (another tab, or a
 * downloaded course's row edited once the computer is back).
 */
export const changedOf = <T extends object>(was: { [K in keyof T]?: unknown }, now: T): Partial<T> =>
    Object.fromEntries(Object.entries(now).filter(([field, value]) => (was[field as keyof T] ?? '') !== (value ?? ''))) as Partial<T>;
