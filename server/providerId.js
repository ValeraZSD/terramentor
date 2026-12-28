// The id of a search link someone adds: its name, slugged, with a number when that
// id is taken. Nobody is asked for one. An id that belongs to a built-in link is
// refused by the server (an added link must never repoint "youtube"), so it counts
// as taken here. Pure: Settings → Search links and the assistant
// (server/settingChanges.js) both import it.

/**
 * @param {string} name
 * @param {Iterable<string>} existing the ids already there, built in and added
 * @returns {string}
 */
export function providerIdFor(name, existing) {
    const base = String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36).replace(/-+$/, '') || 'provider';
    const taken = new Set(existing);
    if (!taken.has(base)) return base;
    for (let n = 2; n < 100; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
    return `${base.slice(0, 24)}-${Date.now()}`;
}
