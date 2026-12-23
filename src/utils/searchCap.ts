/**
 * The results the search box draws, best first, at most `max`. Settings score
 * under the library's own results by design (server/settingsSearch.js
 * `LIBRARY_SHARE`), so a common word in a full library would push every one of
 * them past the cut; they keep their places, and the library gets the rest.
 */
export function capResults<T extends { type: string; score?: number }>(items: T[], max: number): T[] {
    const best = [...items].sort((a, b) => (b.score || 0) - (a.score || 0));
    if (best.length <= max) return best;
    const settings = best.filter(i => i.type === 'setting').slice(0, max);
    const room = max - settings.length;
    let library = 0;
    return best.filter(i => (i.type === 'setting' ? settings.includes(i) : library++ < room));
}
