/**
 * The time left that a person SEES while a course is written.
 *
 * The estimate behind it (creationEta.js) is worked out anew after every call,
 * so it jumps: one slow topic is multiplied by every topic still to come. What
 * is shown follows it under one promise: the number never rises in silence.
 *
 *  - The estimate says more: the number runs slower until the two meet.
 *  - It says less: the number runs faster. Far less, and it steps down to it;
 *    good news needs no reason.
 *  - It says much more, and goes on saying so: the number rises, once, with a
 *    reason (`note`) to say beside it.
 *
 * Pure: no clock of its own. The tracker calls `follow` on every snapshot and
 * sends the state, so a page that was closed and a second device show the same
 * number; the client asks `leftAt` for any moment until the next one. All times
 * are milliseconds on the server's clock.
 */

/**
 * @typedef {{ at: number, etaMs: number|null, floorMs: number, shownMs: number,
 *   topics: number|null, over: number|null, under: number|null, lowAt: number|null,
 *   note: { why: 'slower'|'longer', at: number }|null }} TimeLeft
 */

/** A difference smaller than this is never worth a step. */
export const BIG_MS = 90_000;
/** Nor is a rise under this share of the number shown. */
export const BIG_PART = 0.25;
/** How long a big difference must stand before the number rises. */
export const LASTS_MS = 45_000;
/** The number is stepped down when it is this many times the estimate, */
export const FAR = 1.8;
/** for this long: one odd estimate is not good news yet. */
export const FAR_LASTS_MS = 15_000;
/** How long the reason stays beside the number. */
export const NOTE_MS = 20_000;
/** Under this the words are "under a minute", */
export const LOW_MS = 50_000;
/** and when they have stood this long they are no longer true: "nearly done". */
export const LATE_MS = 75_000;

/** A number that is too high runs down at most this many times real time. */
const FASTEST = 3;
/** How fast the number runs, in seconds a second: 1 when it agrees with the estimate. */
const paceOf = (s) => Math.min(FASTEST, (s.shownMs / s.etaMs) ** 2);

/** The number to show `at` that moment, or null. Never rises until the next `follow`. */
export function leftAt(s, at) {
    if (!s || s.shownMs == null) return null;
    if (!(s.etaMs > 0)) return s.shownMs;
    // How far the estimate itself has come down since. It stops at its floor
    // (the call in flight takes longer than it should), and the number with it.
    const eta = Math.max(s.floorMs, s.etaMs - Math.max(0, at - s.at));
    const left = s.shownMs - paceOf(s) * (s.etaMs - eta);
    return Math.max(s.shownMs > s.etaMs ? eta : 0, left);
}

/** The reason to say beside the number at that moment, or null. */
export const noteAt = (s, at) => (s?.note && at - s.note.at < NOTE_MS ? s.note.why : null);

/** When the number went under LOW_MS, or null while it has not. */
function lowSince(s, at) {
    if (!s || s.shownMs == null) return null;
    if (s.lowAt != null) return s.lowAt;
    if (!(s.etaMs > 0) || !(leftAt(s, at) <= LOW_MS)) return null;
    return s.at + Math.max(0, s.shownMs - LOW_MS) / paceOf(s);
}

/** Has "under a minute" been on the screen for longer than it can be true? */
export function lateAt(s, at) {
    const low = lowSince(s, at);
    return low != null && at - low > LATE_MS;
}

/**
 * The state after a new estimate. `prev` is null at the start of a run; a
 * continuation starts a new one.
 *
 * @param {object|null} prev
 * @param {{ at: number, etaMs: number|null, floorMs?: number|null, topics?: number|null }} said
 */
export function follow(prev, { at, etaMs, floorMs = 0, topics = null }) {
    const shown = leftAt(prev, at);
    // No estimate, yet or for a while: what was shown stands, nothing is made up.
    if (etaMs == null) return prev ? { ...prev, shownMs: shown, etaMs: null, at, lowAt: lowSince(prev, at) } : null;

    const next = {
        at, etaMs, floorMs: Math.min(floorMs ?? 0, etaMs), shownMs: shown ?? etaMs,
        // The size of the course the number was last true for.
        topics: prev?.topics ?? topics,
        // Since when the estimate has been far above the number, or far under it.
        over: null, under: null,
        note: prev?.note ?? null, lowAt: null,
    };
    if (next.shownMs <= LOW_MS) next.lowAt = lowSince(prev, at) ?? at;
    if (shown == null) return next;

    if (shown - etaMs > BIG_MS && shown > etaMs * FAR) {
        next.under = prev.under ?? at;
        return at - next.under < FAR_LASTS_MS ? next : { ...next, shownMs: etaMs, under: null, topics };
    }
    if (etaMs - shown > Math.max(BIG_MS, shown * BIG_PART)) {
        next.over = prev.over ?? at;
        if (at - next.over < LASTS_MS) return next;
        const grew = topics != null && prev.topics != null && topics >= prev.topics * 1.1;
        return { ...next, shownMs: etaMs, over: null, topics, lowAt: null, note: { why: grew ? 'longer' : 'slower', at } };
    }
    return next;
}

/**
 * The number of topics to say while it is an estimate: rounded, and changed only
 * when the estimate has clearly moved, so 60, 63, 59 stays "about 60". Exact as
 * soon as it is known, and always more than are written.
 *
 * @param {{ n: number, exact: boolean }|null} prev
 * @param {{ total: number|null, exact: boolean, done?: number }} said
 */
export function aboutTopics(prev, { total, exact, done = 0 }) {
    if (total == null) return prev ?? null;
    if (exact) return { n: total, exact: true };
    const step = total < 30 ? 5 : 10;
    if (prev && !prev.exact && prev.n > done && Math.abs(total - prev.n) < step * 0.8) return prev;
    const above = (Math.floor(done / step) + 1) * step;
    return { n: Math.max(above, Math.round(total / step) * step), exact: false };
}
