// server/scheduleBounds.js — the server's check on a schedule a client sends.
//
// The review surfaces compute a card's next schedule in the browser
// (src/utils/srs.ts) and send the result: stability, difficulty, due date. The
// server stored whatever arrived, which is harmless while the browser and the
// server are one desktop and dangerous anywhere else: an old tab, a broken
// client or a wrong device clock writes a due date ten years out or a memory
// the card never had, and the learner never sees that card again.
//
// The server cannot simply recompute and overwrite: a tab may legitimately run
// on weights from before a fit, or on a course target changed elsewhere. So it
// recomputes with the SAME scheduler (srs.ts, which the server already runs for
// agent sittings) and refuses only what no honest client could have sent:
//
//   - a value outside FSRS's own model bounds (`FSRS7_MODEL_BOUNDS`: stability
//     0..36500 days, difficulty 1..10; state 0..3);
//   - a review stamped more than a day after the server's clock;
//   - a RATING whose stability, fast trace, interval or due date is more than
//     twice what the scheduler gives for that rating at the card's own course
//     target (`getRetention`, the one every review surface rates with; above
//     0.90 it is judged at 0.90, the target a surface uses until the project
//     list arrives), under the learner's fitted weights and the defaults;
//   - any OTHER schedule write (an undo's restore, a bare set) that gives the
//     card a stability or interval higher than it has ever had (its row and
//     its review log), or a due date later than twice the day its memory, as
//     written, falls to the lowest target a course can have (`MIN_RETENTION`,
//     0.70): an undo puts back a due date written under whatever target the
//     course had at the time of the review.
//
// The slack (twice, and at least one day) is room for a client whose fitted
// weights are a step behind the server's, not a tuning knob: an honest
// client's write matches the server's own result (tools/schedule-bounds-gates.mjs
// walks thousands of them). The bounds stop a broken client, a stale tab or a
// wrong clock; a client that sets out to inflate a card can still climb about
// twice per write, and that only hides its own learner's card.

import { FSRS7Algorithm, FSRS7_DEFAULT_WEIGHTS, FSRS7_MODEL_BOUNDS, checkFSRS7Parameters } from 'ts-fsrs/models/fsrs-7';
import db from './database.js';
import { getSetting } from './settingsStore.js';
import { k, keyed } from './clientError.js';
import { getRetention } from './decks.js';
import { normalizeRating } from './reviewLog.js';
import { MIN_RETENTION, REQUEST_RETENTION, computeSrsUpdate, configureSrs, memoryStateOf } from '../src/utils/srs.ts';

const DAY_MS = 86_400_000;
/** How far a review stamp may run ahead of the server's clock: two devices' clocks, a time zone set wrong. */
export const CLOCK_SKEW_MS = DAY_MS;
/** Room for a client whose fitted weights are a step behind the server's: twice, and at least one day. */
const SLACK = 2;
const roomFor = (expected) => Math.max(expected * SLACK, expected + 1);

export const SCHEDULE_REFUSED = k('The card\'s new schedule does not fit its review history, so it was not saved. Reload the page and try again.');
export const SCHEDULE_UNUSABLE = k('The card\'s new schedule holds a value the scheduler cannot use, so it was not saved. Reload the page and try again.');
export const CLOCK_AHEAD = k('This device\'s clock is ahead of the app\'s, so the review was not saved. Set the right date and time, then try again.');

/** Fields that make a write a schedule write. A text edit carries none and is never checked here. */
const SCHEDULE_FIELDS = ['stability', 'stability_fast', 'fsrs_difficulty', 'state', 'last_interval', 'next_review', 'last_reviewed', 'ease_factor'];
const RATING_NAMES = [null, 'again', 'hard', 'good', 'easy'];

const refuse = (field, reason, key = SCHEDULE_REFUSED) => ({ status: 400, json: { ...keyed(key), field, reason } });
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const timeOf = (v) => (typeof v === 'string' && v ? Date.parse(v) : NaN);

/** The learner's fitted weights when they are a usable FSRS-7 vector, else null (the client falls back the same way). */
function fittedWeights() {
    let w = null;
    try { w = JSON.parse(getSetting('fsrs_params', 'null')); } catch { return null; }
    if (!Array.isArray(w) || w.length !== FSRS7_DEFAULT_WEIGHTS.length || !w.every(isNumber)) return null;
    try { checkFSRS7Parameters(w); } catch { return null; }
    return w;
}

// One scheduler per weight set in use: the defaults and the current fit. A
// refit adds a key, so the cache is emptied when it holds more than a few.
const algorithms = new Map();
function algorithmFor(w) {
    const key = JSON.stringify(w);
    let a = algorithms.get(key);
    if (!a) {
        if (algorithms.size >= 4) algorithms.clear();
        a = new FSRS7Algorithm(w ?? FSRS7_DEFAULT_WEIGHTS, FSRS7_MODEL_BOUNDS);
        algorithms.set(key, a);
    }
    return a;
}

/**
 * The recall target a rating is judged at: the card's course target, the one
 * the client rates with (src/utils/projectRetention.ts), but never above the
 * app-wide 0.90. A surface drawn before the project list arrives rates at 0.90
 * for a moment, which in a 0.97 course gives intervals about four times
 * longer; that press is honest and is taken.
 */
function retentionOf(before) {
    const row = db.prepare('SELECT project_id FROM live_nodes WHERE id = ?').get(before.node_id);
    return Math.min(getRetention(row?.project_id ?? null), REQUEST_RETENTION);
}

/**
 * Run `fn` once per weight set a client may be on (the fitted one, the
 * defaults) and return the results. srs.ts holds its weights in module state,
 * so it is left on the fitted set afterwards, as agent sittings configure it.
 */
function underEachWeightSet(fn) {
    const fitted = fittedWeights();
    const sets = fitted ? [fitted, null] : [null];
    const out = [];
    try {
        for (const w of sets) {
            configureSrs({ w });
            out.push(fn(w));
        }
    } finally {
        configureSrs({ w: fitted });
    }
    return out;
}

/**
 * The highest slow trace, fast trace and interval this card has ever held: its
 * row and every review in its log. The two traces are kept apart: the fast one
 * can stand far above any slow stability the card had (80x on the default
 * weights), so neither bounds the other.
 */
function highestEver(before) {
    const log = db.prepare(`SELECT MAX(stability_before) AS sb, MAX(stability_after) AS sa,
        MAX(stability_fast_before) AS fb, MAX(stability_fast_after) AS fa, MAX(scheduled_days) AS days
        FROM review_log WHERE card_id = ?`).get(before.id) || {};
    const most = (...vs) => { const ns = vs.filter(isNumber); return ns.length ? Math.max(...ns) : null; };
    return {
        stability: most(before.stability, log.sb, log.sa),
        stability_fast: most(before.stability_fast, log.fb, log.fa),
        interval: most(before.last_interval, log.days),
    };
}

/**
 * Check the schedule in a card write. `before` is the card row as stored, `body`
 * the request. Returns null when the write may go ahead, else `{ status, json }`
 * with a keyed error (`field` and `reason` name what was refused, for programs).
 */
export function checkScheduleWrite(before, body = {}, now = new Date()) {
    if (!SCHEDULE_FIELDS.some(k => body[k] !== undefined)) return null;

    // 1. Values the model can hold at all. Non-numbers and negatives first: the
    //    scheduler throws on them while the rating buttons are drawn.
    for (const name of ['stability', 'stability_fast', 'fsrs_difficulty', 'last_interval', 'ease_factor']) {
        const v = body[name];
        if (v !== undefined && v !== null && !(isNumber(v) && v >= 0)) return refuse(name, 'not_a_number', SCHEDULE_UNUSABLE);
    }
    for (const name of ['stability', 'stability_fast', 'last_interval']) {
        if (isNumber(body[name]) && body[name] > FSRS7_MODEL_BOUNDS.sMax) return refuse(name, 'range', SCHEDULE_UNUSABLE);
    }
    if (isNumber(body.fsrs_difficulty) && (body.fsrs_difficulty < FSRS7_MODEL_BOUNDS.dMin || body.fsrs_difficulty > FSRS7_MODEL_BOUNDS.dMax)) {
        return refuse('fsrs_difficulty', 'range', SCHEDULE_UNUSABLE);
    }
    if (body.state !== undefined && body.state !== null && !(Number.isInteger(body.state) && body.state >= 0 && body.state <= 3)) {
        return refuse('state', 'range', SCHEDULE_UNUSABLE);
    }
    for (const name of ['next_review', 'last_reviewed']) {
        const v = body[name];
        if (v !== undefined && v !== null && !Number.isFinite(timeOf(v))) return refuse(name, 'not_a_date', SCHEDULE_UNUSABLE);
    }
    const stamped = timeOf(body.last_reviewed);
    if (Number.isFinite(stamped) && stamped > now.getTime() + CLOCK_SKEW_MS) return refuse('last_reviewed', 'clock_ahead', CLOCK_AHEAD);

    const ratingName = RATING_NAMES[normalizeRating(body.rating) ?? 0];
    if (ratingName && body.last_reviewed !== undefined) return checkRating(before, body, ratingName, Number.isFinite(stamped) ? new Date(stamped) : now);
    return checkRestore(before, body, now);
}

/**
 * A rating: no more than twice what the scheduler gives for it at the card's
 * course target (`retentionOf`). A tab still rating at a lower target than the course now has
 * is refused, and its message says to reload, which picks up the new target.
 */
function checkRating(before, body, ratingName, at) {
    const retention = retentionOf(before);
    let expected;
    try {
        expected = underEachWeightSet(() => computeSrsUpdate(before, ratingName, at, retention));
    } catch {
        // A stored row the scheduler cannot read: the client could not have
        // computed from it either, so its write is checked as a restore.
        return checkRestore(before, body, at);
    }
    const most = (field) => Math.max(...expected.map(e => (isNumber(e[field]) ? e[field] : 0)));
    for (const name of ['stability', 'stability_fast', 'last_interval']) {
        if (isNumber(body[name]) && body[name] > roomFor(most(name))) return refuse(name, 'above_scheduler');
    }
    const due = timeOf(body.next_review);
    if (Number.isFinite(due)) {
        const days = Math.max(...expected.map(e => (timeOf(e.next_review) - at.getTime()) / DAY_MS));
        if ((due - at.getTime()) / DAY_MS > roomFor(days)) return refuse('next_review', 'above_scheduler');
    }
    return null;
}

/**
 * Any other schedule write (an undo's restore, a bare set): no memory or
 * interval the card never had, and a due date no later than its memory allows.
 */
function checkRestore(before, body, now) {
    const ever = highestEver(before);
    const ceiling = (v) => v * (1 + 1e-9);
    for (const name of ['stability', 'stability_fast']) {
        const v = body[name];
        if (isNumber(v) && (ever[name] == null || v > ceiling(ever[name]))) return refuse(name, 'above_history');
    }
    if (isNumber(body.last_interval) && body.last_interval > Math.max(1, ever.interval ?? 0) * (1 + 1e-9)) {
        return refuse('last_interval', 'above_history');
    }
    const due = timeOf(body.next_review);
    if (!Number.isFinite(due)) return null;
    // The card as it will be stored, so a due date is judged against the memory it is written with.
    // A stability sent without a fast trace clears the stored one (cardWrite.js), so it is cleared here too.
    const card = { ...before };
    for (const field of [...SCHEDULE_FIELDS, 'review_count', 'learning_steps', 'lapses']) {
        if (body[field] !== undefined) card[field] = body[field];
    }
    if (body.stability !== undefined && body.stability_fast === undefined) card.stability_fast = null;
    const last = timeOf(card.last_reviewed);
    const from = Number.isFinite(last) ? Math.min(last, now.getTime()) : now.getTime();
    let days;
    try {
        days = underEachWeightSet((w) => {
            const found = memoryStateOf(card);
            return found ? algorithmFor(w).next_interval(found.memory, MIN_RETENTION) : null;
        });
    } catch {
        days = [null];
    }
    if (days.every(d => d == null)) {
        // Never reviewed: a new card is due now; it never waits for a later day.
        const latest = Math.max(now.getTime(), timeOf(before.next_review) || 0) + DAY_MS;
        return due > latest ? refuse('next_review', 'no_memory') : null;
    }
    const longest = Math.min(FSRS7_MODEL_BOUNDS.sMax, roomFor(Math.max(...days.filter(isNumber))));
    return (due - from) / DAY_MS > longest ? refuse('next_review', 'above_memory') : null;
}
