// server/ankiDates.js — when an imported card comes back, and when it was last
// answered: Anki's day numbers read as the learner's own days.
//
// Anki keeps a review card's `due` as a whole number of days since the day the
// collection was created, and a learning card's as a timestamp in seconds (or a
// day number once its step crosses midnight). ankiExport.js writes the same count.

import { isStepEnd } from './ankiNotes.js';
import { dayBounds, learnerTimeZone, localDate } from './studyDay.js';

const DAY_MS = 86_400_000;
/** Anki's own ceiling on an interval; a day further off than this is not a plan. */
export const MAX_DAYS = 36_500;

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/**
 * A reader from a card's `sched` (ankiNotes.js) to `{ nextReview, lastReviewed }`
 * as ISO strings, for one collection and one learner.
 *
 * `created` is `{ sec, minutesWest }`: when the collection was made, and in which
 * zone when the file says so. Without the zone it is the learner's own.
 */
export function ankiDates(created, { now = Date.now(), timeZone = learnerTimeZone() } = {}) {
    const sec = Number(created?.sec);
    const west = created?.minutesWest;
    const madeMs = sec > 0 && sec * 1000 <= now + DAY_MS ? sec * 1000 : null;
    // The creation DATE as a day count: Anki counts calendar days, so neither
    // the hour nor a clock change since then moves a card.
    const madeDay = madeMs === null ? null
        : Number.isFinite(west) ? Math.floor((madeMs - west * 60_000) / DAY_MS)
            : Date.parse(localDate(madeMs, timeZone)) / DAY_MS;
    const today = Date.parse(localDate(now, timeZone)) / DAY_MS;

    // The first instant of a day of the learner's, never before 1970 (sync refuses
    // an older stamp). Kept per day: a deck holds
    // tens of thousands of cards on a few hundred days.
    const starts = new Map();
    const startOf = (day) => {
        const d = clamp(Math.round(day), 1, today + MAX_DAYS);
        if (!starts.has(d)) starts.set(d, dayBounds(new Date(d * DAY_MS).toISOString().slice(0, 10), timeZone).startMs);
        return starts.get(d);
    };
    const iso = (ms) => (ms === null ? null : new Date(ms).toISOString());

    return (sched) => {
        if (!sched) return { nextReview: null, lastReviewed: null };
        const interval = clamp(sched.interval || 0, 0, MAX_DAYS);
        const learning = sched.type === 1 || sched.type === 3;
        const due = Number(sched.due);
        // Any card but a new one: Anki's first scheduler left a failed review card
        // typed as a review while its step ran.
        const stamped = sched.type !== 0 && isStepEnd(due);
        const dueDay = !stamped && madeDay !== null && Number.isFinite(due) && (learning || (sched.type !== 0 && interval > 0))
            ? madeDay + due : null;

        let next = null;
        if (stamped) next = Math.min(due * 1000, now + MAX_DAYS * DAY_MS);
        else if (dueDay !== null) next = startOf(dueDay);
        // No creation day to count from: the interval from today is all that is left.
        else if (sched.type !== 0 && interval > 0) next = now + interval * DAY_MS;

        let last = null;
        if (sched.reps > 0) {
            // The deck's own history says when; without it a review card was
            // last seen one interval before its due day, and a learning card
            // about when its step fell due.
            if (sched.lastReview > 0) last = sched.lastReview;
            else if ((learning || stamped) && next !== null) last = next;
            else if (dueDay !== null) last = startOf(dueDay - interval);
            else last = now;
            last = Math.min(last, now);
        }
        return { nextReview: iso(next), lastReviewed: iso(last) };
    };
}
