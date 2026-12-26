// Days off and catching up, as arithmetic: no database and no clock, so the
// sync's checks, the schedule and the gates all use the same rules.
// The stored settings are server/daysOff.js and server/catchUp.js.
import { addDays, daysBetween, isScheduleDate } from './studyWeek.js';

/** @typedef {{ id: number, first: string, last: string, study_day?: string }} DaysOff */
/** @typedef {{ first: string, last: string }} OffRange */

/** The settings they are stored in. Here, in a module that loads nothing of the app: SQL built while the app loads names them. */
export const DAYS_OFF_SETTING = 'days_off';
export const CATCH_UP_SETTING = 'catch_up';

/** The longest single stretch of days off, and how many may be running or to come. */
export const MAX_DAYS_OFF = 366;
export const MAX_STRETCHES = 40;
/** How long past ones are kept, and the most there can be with them: each past day a stretch of its own. */
export const KEEP_DAYS = 366;
export const MAX_STORED = KEEP_DAYS + MAX_STRETCHES;

/**
 * Is this the list `days_off` holds?
 * @param {unknown} list
 * @returns {list is DaysOff[]}
 */
export function isDaysOffList(list) {
    return Array.isArray(list) && list.length <= MAX_STORED && new Set(list.map(b => b?.id)).size === list.length
        && list.every(b => b && typeof b === 'object' && Number.isSafeInteger(b.id) && b.id > 0
            && isScheduleDate(b.first) && isScheduleDate(b.last) && b.first <= b.last && daysBetween(b.first, b.last) < MAX_DAYS_OFF
            && (b.study_day === undefined || (isScheduleDate(b.study_day) && b.study_day >= b.first && b.study_day <= b.last))
            && Object.keys(b).every(key => ['id', 'first', 'last', 'study_day'].includes(key)));
}

/**
 * The days really off, as ranges in order that never touch or overlap. A day
 * the learner studied anyway is not off.
 * @param {DaysOff[]} list
 * @returns {OffRange[]}
 */
export function offRanges(list) {
    /** @type {OffRange[]} */
    const parts = [];
    for (const { first, last, study_day: study } of list) {
        if (!study) { parts.push({ first, last }); continue; }
        if (study > first) parts.push({ first, last: addDays(study, -1) });
        if (study < last) parts.push({ first: addDays(study, 1), last });
    }
    parts.sort((a, b) => (a.first < b.first ? -1 : 1));
    /** @type {OffRange[]} */
    const out = [];
    for (const p of parts) {
        const before = out.at(-1);
        if (before && p.first <= addDays(before.last, 1)) before.last = p.last > before.last ? p.last : before.last;
        else out.push({ ...p });
    }
    return out;
}

/** @param {string} day @param {OffRange[]} ranges */
export const isDayOff = (day, ranges) => ranges.some(r => r.first <= day && day <= r.last);

// ---- Catching up ------------------------------------------------------------

/** Days missed in a row before the reviews that piled up are shared out. */
export const MISSED_DAYS = 3;
/** A pile this small, or under this many usual days of reviews, is one sitting. */
export const SMALL_PILE = 20;
export const PILE_SHARE = 1.5;
/** A learner with little history is taken to do this many reviews a day. */
export const LEAST_USUAL = 10;
/** The longest a catch-up is suggested for, and the longest one offered, in days of study. */
export const LONGEST_SUGGESTED = 14;
export const LONGEST_CATCH_UP = 28;
/** The longest anything here looks ahead, days off in between included. */
export const HORIZON = 366;

/**
 * The stored plan: `gap` is the last day studied before the days away, `from`
 * the day it was made, `perDay` the cards a day (null: all of them at once),
 * `chosen` whether the learner picked it, `more` how many more shares they asked
 * for on one day, `done` once no card was left.
 * @typedef {{ gap: string, from: string, perDay: number | null, chosen?: boolean, more?: { day: string, shares: number }, done?: boolean }} CatchUpPlan
 */
/**
 * Is this the plan `catch_up` holds?
 * @param {any} p
 * @returns {p is CatchUpPlan}
 */
export function isCatchUpPlan(p) {
    return !!p && typeof p === 'object' && !Array.isArray(p) && isScheduleDate(p.gap) && isScheduleDate(p.from) && p.gap < p.from
        && (p.perDay === null || (Number.isSafeInteger(p.perDay) && p.perDay > 0 && p.perDay <= 1_000_000))
        && (p.chosen === undefined || typeof p.chosen === 'boolean') && (p.done === undefined || typeof p.done === 'boolean')
        && (p.more === undefined || (isScheduleDate(p.more?.day) && Number.isSafeInteger(p.more.shares) && p.more.shares > 0 && p.more.shares <= 1000))
        && Object.keys(p).every(key => ['gap', 'from', 'perDay', 'chosen', 'more', 'done'].includes(key));
}

/**
 * Is this pile more than one sitting for a learner who does `usual` reviews a day?
 * @param {number} cards @param {number} usual
 */
export const isPile = (cards, usual) => cards > Math.max(SMALL_PILE, usual * PILE_SHARE);

/**
 * How many days a pile is best shared over: about twice the usual day's reviews, two days to two weeks.
 * @param {number} cards @param {number} usual
 */
export const suggestedDays = (cards, usual) => Math.min(LONGEST_SUGGESTED, Math.max(2, Math.ceil(cards / (2 * Math.max(LEAST_USUAL, usual)))));

/**
 * The day (0 is today) the pile is gone at `perDay` cards a day, or null when it
 * is not within `HORIZON` days.
 * @param {number} perDay
 * @param {number} owed      cards owed today, the ones already reviewed today among them
 * @param {number[]} coming  cards coming due on day 1, 2, ...; index 0 is not read
 * @param {(k: number) => boolean} [off] is day k a day off?
 * @param {number} [today]   cards today takes: more than a share once more were done or asked for
 */
export function lastDay(perDay, owed, coming, off = () => false, today = perDay) {
    let left = owed;
    for (let k = 0; k < HORIZON; k++) {
        if (k > 0) left += coming[k] ?? 0;
        if (off(k)) continue;
        left -= k === 0 ? today : perDay;
        if (left <= 0) return k;
    }
    return null;
}

/**
 * The days from today that hold `studyDays` days of study: longer than that when days off are in between.
 * @param {number} studyDays @param {(k: number) => boolean} [off]
 */
export function spanOf(studyDays, off = () => false) {
    let left = studyDays;
    for (let k = 0; k < HORIZON; k++) if (!off(k) && --left <= 0) return k + 1;
    return HORIZON;
}

/**
 * The days of study in the first `days` days.
 * @param {number} days @param {(k: number) => boolean} [off]
 */
export function studyDaysIn(days, off = () => false) {
    let n = 0;
    for (let k = 0; k < days; k++) if (!off(k)) n++;
    return n;
}

/**
 * The fewest cards a day that clear the pile within `days` days from today, days
 * off among them. The exact fewest: asking again for the length a choice really
 * takes gives that same choice back. `done`: how many of `owed` were reviewed
 * today already; beyond a share, they leave less for the days after.
 * @param {number} days @param {number} owed @param {number[]} coming @param {(k: number) => boolean} [off] @param {number} [done]
 */
export function perDayFor(days, owed, coming, off = () => false, done = 0) {
    let total = owed;
    let study = 0;
    let least = Infinity;
    for (let k = 0; k < Math.min(HORIZON, Math.max(days, spanOf(1, off))); k++) {
        if (k > 0) total += coming[k] ?? 0;
        if (off(k)) continue;
        study++;
        const even = Math.ceil(total / study);
        least = Math.min(least, even >= done ? even : Math.ceil((total - done) / (study - 1)));
    }
    return Math.max(1, Number.isFinite(least) ? least : total);
}

/**
 * What the learner chooses between: all today, and three speeds around the
 * suggested one. `days` is how long each really takes, days off in between
 * included, so no two say the same and the calendar agrees.
 * `current` (cards a day) is among them, unless days off keep it from ending
 * within `HORIZON`: then `current` is null in the answer.
 * `done`: reviewed today already. `shares`: how many days' worth today asks for.
 * @param {{ owed: number, coming: number[], usual: number, current?: number | null, off?: (k: number) => boolean, done?: number, shares?: number }} input
 */
export function speeds({ owed, coming, usual, current = null, off = () => false, done = 0, shares = 1 }) {
    const suggest = suggestedDays(owed, usual);
    const all = { days: 1, perDay: owed, last: 0 };
    /** @param {number} perDay @param {number} [n] */
    const at = (perDay, n = 1) => {
        const last = lastDay(perDay, owed, coming, off, Math.max(perDay * n, done));
        return last == null ? null : { days: last + 1, perDay, last };
    };
    const mine = current == null ? all : at(current, shares);
    const out = new Map([[1, all]]);
    for (const days of [Math.ceil(suggest / 2), suggest, Math.min(LONGEST_CATCH_UP, suggest * 2)]) {
        const o = at(perDayFor(spanOf(days, off), owed, coming, off, done));
        if (o && o.days > 1 && !out.has(o.days)) out.set(o.days, o);
    }
    if (mine && mine.days > 1) {
        // Four at most: the one nearest the learner's own makes room for it.
        if (!out.has(mine.days) && out.size > 3) {
            const near = [...out.keys()].filter(d => d > 1).sort((a, b) => Math.abs(a - mine.days) - Math.abs(b - mine.days))[0];
            out.delete(near);
        }
        out.set(mine.days, mine);
    }
    return { options: [...out.values()].sort((a, b) => a.days - b.days), suggest, current: mine?.days ?? null };
}
