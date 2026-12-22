// server/reviewReplay.js — put a rating into its place in a card's history, or take one out of it.
//
// A rating can arrive after a newer one of the same card: given on the phone
// without a connection on Monday, while the computer asked the card on Tuesday.
// Applied as they arrive, Monday's rating counts as a review after Tuesday's,
// and a card due in two days is put off for months. So it goes where it belongs
// in the log, and each later review is worked out again on top of it, with the
// scheduler that computed it (src/utils/srs.ts: no chance in it, so the same
// ratings at the same times always come to the same card). Taking a rating
// back is the same without it.
//
// That needs a log that explains the card. `workOut` starts at the latest
// review before which the card's whole state is known (New or in Review: a
// learning step is not in the log, but follows from the ratings after such a
// point), and goes no further unless every review since links to the next and
// the card still stands where the last one left it. A schedule set by hand or
// by an import since, a review missing from the log, another program's reviews:
// the schedule stands as it is, and only the log and the counters change.

import db from './database.js';
import { getRetention } from './decks.js';
import { logReview, reviewValues } from './reviewLog.js';
import { CLOCK_SKEW_MS, useFittedWeights } from './scheduleBounds.js';
import { logScheduleEvent } from './softDelete.js';
import { CARD_STATE, SRS_STATE_FIELDS, appDifficultyFromFsrs, computeSrsUpdate } from '../src/utils/srs.ts';

const DAY_MS = 86_400_000;
const NAMES = [null, 'again', 'hard', 'good', 'easy'];
const AGAIN = 1;

const rowsStmt = db.prepare('SELECT * FROM review_log WHERE card_id = ?');
const cardStmt = db.prepare('SELECT * FROM live_flashcards flashcards WHERE id = ?');
const targetStmt = db.prepare('SELECT project_id FROM live_nodes WHERE id = ?');
const setSinceStmt = db.prepare(`SELECT 1 FROM schedule_events
    WHERE card_id = ? AND kind = 'set' AND julianday(created_at) > julianday(?) AND julianday(created_at) <= julianday(?)`);
const setOnTopStmt = db.prepare("SELECT 1 FROM schedule_events WHERE card_id = ? AND kind = 'set' AND json_extract(schedule, '$.last_reviewed') IS ?");
const startedOverStmt = db.prepare(`SELECT 1 FROM schedule_events
    WHERE card_id = ? AND kind = 'set' AND json_extract(schedule, '$.review_count') = 0 AND json_extract(schedule, '$.next_review') IS NULL
      AND julianday(created_at) > julianday(?) AND julianday(created_at) <= julianday(?)`);
const rewriteStmt = db.prepare(`UPDATE review_log SET state_before = @state_before, elapsed_days = @elapsed_days,
    scheduled_days = @scheduled_days, stability_before = @stability_before, difficulty_before = @difficulty_before,
    stability_after = @stability_after, difficulty_after = @difficulty_after,
    stability_fast_before = @stability_fast_before, stability_fast_after = @stability_fast_after WHERE id = @id`);
const removeStmt = db.prepare('DELETE FROM review_log WHERE id = ?');
// A row's number says when it came here, `reviewed_at` when it was given.
const cameSinceStmt = db.prepare('SELECT 1 FROM review_log WHERE card_id = ? AND id > ?');

/** The card's reviews in the order they were given, `t` the time of each in milliseconds. */
const reviewsOf = (cardId) => rowsStmt.all(cardId)
    .map(r => ({ ...r, t: Date.parse(r.reviewed_at) }))
    .filter(r => Number.isFinite(r.t))
    .sort((a, b) => a.t - b.t || a.id - b.id);

/** What the scheduler gives for one rating, under the learner's weights and the course's target. */
export function scheduleAfter(card, rating, at) {
    useFittedWeights();
    const retention = getRetention(targetStmt.get(card.node_id)?.project_id ?? null);
    return computeSrsUpdate(card, NAMES[rating], new Date(at), retention);
}

/** `ms`, or the next millisecond this card has no review at: a review is known by its time. */
export function freeMoment(card, ms) {
    const taken = new Set(reviewsOf(card.id).map(r => r.t));
    if (card.last_reviewed) taken.add(Date.parse(card.last_reviewed));
    let at = ms;
    while (taken.has(at)) at++;
    return at;
}

// A time further ahead than any clock is allowed to be was read off one that has
// been put right since. Taken at its word it would hold a card still until then.
const believable = () => Date.now() + CLOCK_SKEW_MS;
/** Was the card's schedule set without a rating after `at`? */
const setSince = (card, at) => !!setSinceStmt.get(card.id, new Date(at).toISOString(), new Date(believable()).toISOString());
/**
 * Was the card's schedule set without a rating since the review it stands at?
 * Such a write leaves `last_reviewed` as it was, which tells the order of the
 * two without a clock: the one that dated the review may be half an hour out.
 */
const setOnTop = (card) => !!setOnTopStmt.get(card.id, card.last_reviewed);
/**
 * Was the card started over after `at`? Its counters then count from there: a
 * review given before is not in them. A due date set on a card never reviewed
 * has no reviews either, but leaves a due date.
 */
const startedOver = (card, at) => !!startedOverStmt.get(card.id, new Date(at).toISOString(), new Date(believable()).toISOString());

/** Is a rating given at `at` the newest thing that happened to this card's schedule? */
export function isNewest(card, at) {
    const last = Date.parse(card.last_reviewed);
    return !(last > at && last <= believable()) && !setSince(card, at);
}

/** Did another review of the card come here after this one? */
export const cameSince = (row) => !!cameSinceStmt.get(row.card_id, row.id);

// ---- reading the log ------------------------------------------------------------

/**
 * The state a card was in before a logged review; null when the row does not
 * say. A card with a memory is never New, whatever an import stored
 * (toSchedulerCard in src/utils/srs.ts).
 */
function stateBefore(row) {
    if (row.state_before === CARD_STATE.learning || row.state_before === CARD_STATE.relearning) return row.state_before;
    if (row.stability_before != null) return CARD_STATE.review;
    return row.state_before;
}
const lapsed = (row) => row.rating === AGAIN && stateBefore(row) === CARD_STATE.review;

const memoryAfter = (row) => [row.stability_after, row.stability_fast_after, row.difficulty_after];
const memoryBefore = (row) => [row.stability_before, row.stability_fast_before, row.difficulty_before];
const memoryOf = (card) => [card.stability, card.stability_fast, card.fsrs_difficulty];
const same = (a, b) => a.every((v, i) => (v ?? null) === (b[i] ?? null));

/** Is the card where this review left it? */
const standsAt = (card, row) => Date.parse(card.last_reviewed) === row.t && same(memoryAfter(row), memoryOf(card));

/** The card as it stood before `rows[k]`, a review of a card New or in Review. */
function cardBefore(card, rows, k) {
    const row = rows[k];
    const start = { lapses: 0, learning_steps: 0, last_interval: row.scheduled_days };
    if (stateBefore(row) === CARD_STATE.new) {
        return { ...start, state: CARD_STATE.new, stability: null, stability_fast: null, fsrs_difficulty: null, review_count: 0, last_reviewed: null, next_review: null };
    }
    // An older row keeps the days between two reviews to a tenth of a second:
    // the review it means is taken by its own time.
    const since = row.t - (row.elapsed_days ?? 0) * DAY_MS;
    const last = Math.abs((rows[k - 1]?.t ?? NaN) - since) < 1000 ? rows[k - 1].t : Math.round(since);
    return {
        // As logged: New with a memory is what an import left, and is told apart by that memory.
        ...start, state: row.state_before ?? CARD_STATE.review, stability: row.stability_before, stability_fast: row.stability_fast_before,
        fsrs_difficulty: row.difficulty_before, ease_factor: card.ease_factor, review_count: 1,
        last_reviewed: new Date(last).toISOString(), next_review: new Date(last + (row.scheduled_days ?? 0) * DAY_MS).toISOString(),
    };
}

/** The latest review at or before `rows[i]` to work the card out from, or -1. */
function startOf(card, rows, i) {
    if (!rows.length || !standsAt(card, rows.at(-1))) return -1;
    for (let k = rows.length - 1; k >= 0; k--) {
        if (rows[k].source !== 'app') return -1;
        if (k < rows.length - 1 && !same(memoryAfter(rows[k]), memoryBefore(rows[k + 1]))) return -1;
        const state = stateBefore(rows[k]);
        if (k <= i && (state === CARD_STATE.new || state === CARD_STATE.review)) return k;
    }
    return -1;
}

/**
 * The card after `reviews`, which are `rows` with one added at `i` or the one
 * at `i` taken out. Null when the log does not explain the card.
 *
 * Reviews before `i` keep the memory they were logged with. They are walked
 * for the learning step alone, and the state each comes to has to be the one
 * the next was logged in.
 */
function workOut(card, rows, i, reviews) {
    const from = startOf(card, rows, i);
    if (from < 0) return null;
    let at = cardBefore(card, rows, from);
    // The review before the first of these came later than it: one the log does not hold.
    if (at.last_reviewed && reviews[from] && Date.parse(at.last_reviewed) > reviews[from].t) return null;
    const agrees = (k) => k === from || k > i || at.state === stateBefore(rows[k]);
    const placed = [];
    for (let k = from; k < reviews.length; k++) {
        if (!agrees(k)) return null;
        const review = reviews[k];
        const update = scheduleAfter({ ...at, node_id: card.node_id }, review.rating, review.t);
        if (k < i) [update.stability, update.stability_fast, update.fsrs_difficulty] = memoryAfter(review);
        else placed.push({ review, before: at, after: update });
        at = { ...at, ...update, review_count: 1 };
    }
    if (!agrees(reviews.length)) return null;
    const lapses = at.lapses - rows.slice(from).filter(lapsed).length;
    return { at, placed, lapses };
}

// ---- writing it back ------------------------------------------------------------

const SCHEDULE = SRS_STATE_FIELDS.filter(f => f !== 'ease_factor');

/** Write the schedule fields named in `fields`, and move the card's two counters. */
function setCard(card, fields, { reviews, lapses }) {
    const values = {
        ...Object.fromEntries(SRS_STATE_FIELDS.filter(f => fields[f] !== undefined).map(f => [f, fields[f]])),
        review_count: Math.max(0, (card.review_count ?? 0) + reviews),
        lapses: Math.max(0, (card.lapses ?? 0) + lapses),
    };
    db.prepare(`UPDATE flashcards SET ${Object.keys(values).map(f => `${f} = @${f}`).join(', ')} WHERE id = @id`).run({ ...values, id: card.id });
}

const rewrite = ({ review, before, after }) => rewriteStmt.run({ ...reviewValues({ before, after, now: new Date(review.t) }), id: review.id });

/** The card's own columns after `plan`, `last_reviewed` as its last review wrote it. */
const scheduleOf = (at) => ({
    ...Object.fromEntries(SCHEDULE.map(f => [f, at[f]])),
    difficulty: at.fsrs_difficulty == null ? 0 : appDifficultyFromFsrs(at.fsrs_difficulty), // 0: what a card starts with
});

/**
 * Write a rating given at `at`, a moment before the card's newest review or
 * before its schedule was last set. Run inside a transaction. Returns the
 * review's number in the log.
 */
export function placeReview(card, rating, at) {
    const rows = reviewsOf(card.id);
    const next = rows.findIndex(r => r.t > at);
    const plan = next < 0 || setSince(card, at) ? null
        : workOut(card, rows, next, [...rows.slice(0, next), { t: at, rating }, ...rows.slice(next)]);
    if (plan) {
        const [mine, ...later] = plan.placed;
        const id = logReview({ before: { ...mine.before, id: card.id }, after: mine.after, rating, now: new Date(at) });
        for (const p of later) rewrite(p);
        setCard(card, { ...scheduleOf(plan.at), last_reviewed: undefined }, { reviews: 1, lapses: plan.lapses });
        return id;
    }
    // It joins the log with the card as the next review found it, and no memory
    // of its own: whatever reads a chain stops here.
    const found = rows[next];
    const reviewed = card.stability != null || !!card.last_reviewed || card.review_count > 0;
    const before = {
        id: card.id, last_reviewed: rows[(next < 0 ? rows.length : next) - 1]?.reviewed_at ?? null, last_interval: found?.scheduled_days ?? null,
        stability: found?.stability_before ?? null, stability_fast: found?.stability_fast_before ?? null, fsrs_difficulty: found?.difficulty_before ?? null,
        state: found?.state_before ?? null, review_count: (found ? found.state_before !== CARD_STATE.new : reviewed) ? 1 : 0,
    };
    const id = logReview({ before, after: {}, rating, now: new Date(at) });
    if (!startedOver(card, at)) setCard(card, {}, { reviews: 1, lapses: lapsed(rowById(id)) ? 1 : 0 });
    return id;
}
const rowById = (id) => db.prepare('SELECT * FROM review_log WHERE id = ?').get(id);

/**
 * Take a review out of the log and off the card. `held` is the card as the
 * rating found it, when that was kept. Run inside a transaction.
 */
export function removeReview(card, row, held = null) {
    const rows = reviewsOf(card.id);
    const i = rows.findIndex(r => r.id === row.id);
    const review = rows[i];
    // A card still at this review was not started over after it.
    const gone = Date.parse(card.last_reviewed) !== review.t && startedOver(card, review.t);
    const counts = gone ? { reviews: 0, lapses: 0 } : { reviews: -1, lapses: lapsed(review) ? -1 : 0 };
    let fields = {};
    if (!setOnTop(card)) {
        // Nothing came between, before or after: the card as it was, to the letter.
        if (held && i === rows.length - 1 && standsAt(card, review) && same(memoryOf(held), memoryBefore(review))) fields = held;
        else {
            const plan = workOut(card, rows, i, rows.filter(r => r !== review));
            if (plan) {
                for (const p of plan.placed) rewrite(p);
                fields = scheduleOf(plan.at);
                if (i < rows.length - 1) delete fields.last_reviewed;
                counts.lapses = plan.lapses;
            }
        }
    }
    removeStmt.run(review.id);
    setCard(card, fields, counts);
    logScheduleEvent(card.id, 'undo', { schedule: cardStmt.get(card.id), reviewUuid: review.uuid });
}
