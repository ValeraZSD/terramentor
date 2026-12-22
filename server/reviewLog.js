// The per-review history the scheduler never kept.
//
// Every review surface overwrites a card's state, so the card row says what the schedule is, never
// what happened: no rating, no elapsed time, no "before". Two things need the history:
//
//   * fitting FSRS parameters to THIS learner (server/fsrsOptimizer.js), once a few hundred reviews
//     exist;
//   * measuring retention: the share of REVIEWS answered correctly at their predicted recall
//     probability.
//
// One row per review, appended by PUT /api/ai/flashcards/:id when the request carries a `rating`,
// and removed by the same endpoint on `undo_review` (a restore of the card row, src/utils/srs.ts
// `srsSnapshot`; a taken-back review must not stay logged). An undo names its review by the
// `last_reviewed` stamp the rating wrote (`undo_of`), so it never takes back a newer one. Anki
// imports bring their own history (`revlog`), tagged `source='anki'` and keyed by Anki's id so a
// re-import cannot duplicate it.
//
// `stability_before`/`difficulty_before` are NULL for a card reviewed before it had an FSRS state;
// the optimiser recomputes state from the sequence, so they are not inputs to the fit.

import db from './database.js';

export const RATING_BY_NAME = { again: 1, hard: 2, good: 3, easy: 4 };
const DAY_MS = 86_400_000;

/** 1-4, or null when the value is not a rating this log accepts. */
export function normalizeRating(raw) {
    if (typeof raw === 'string' && RATING_BY_NAME[raw.toLowerCase()]) return RATING_BY_NAME[raw.toLowerCase()];
    const n = Number(raw);
    return Number.isInteger(n) && n >= 1 && n <= 4 ? n : null;
}

const insertStmt = db.prepare(`
    INSERT INTO review_log (card_id, reviewed_at, rating, state_before, elapsed_days, scheduled_days,
                            stability_before, difficulty_before, stability_after, difficulty_after,
                            stability_fast_before, stability_fast_after, source, external_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
// A review an earlier import brought in for a card whose whole deck is deleted
// follows the new card when the deck is imported again. A card deleted inside a
// live deck keeps its reviews for its own restore. The review remembers the
// card it came from, so purging the new card (Undo of the import) hands it back
// (database.js, flashcards_reclaimed_reviews_back). A third import keeps the
// first card while it is still kept.
const reclaimStmt = db.prepare(`
    UPDATE review_log SET card_id = ?,
        reclaimed_from = CASE WHEN reclaimed_from IS NOT NULL
                                   AND EXISTS (SELECT 1 FROM flashcards f /* with deleted */ WHERE f.id = review_log.reclaimed_from)
                              THEN reclaimed_from ELSE card_id END
      WHERE source = 'anki' AND external_id = ?
      AND card_id IN (SELECT f.id FROM flashcards f /* with deleted */
                      JOIN nodes n /* with deleted */ ON n.id = f.node_id
                      JOIN projects p /* with deleted */ ON p.id = n.project_id
                      WHERE p.deleted_at IS NOT NULL)
`);

/**
 * What the log says of a review given at `now`: the card before it and after.
 * Also used where a review is worked out again (server/reviewReplay.js).
 */
export function reviewValues({ before, after, now }) {
    const prevAt = before?.last_reviewed ? Date.parse(before.last_reviewed) : NaN;
    const elapsed = Number.isFinite(prevAt) ? Math.max(0, (now.getTime() - prevAt) / DAY_MS) : 0;
    // A migrated SM-2 card has no FSRS state yet; if it was reviewed it is in
    // review, otherwise it is new. Mirrors the migration in src/utils/srs.ts.
    const stateBefore = before?.stability != null
        ? (before.state ?? 2)
        : ((before?.review_count ?? 0) > 0 || before?.last_reviewed ? 2 : 0);
    // Nine places are a millisecond told exactly: the review before this one may
    // be in no log, and a review taken out again (server/reviewReplay.js) works
    // its time out from here.
    return {
        state_before: stateBefore, elapsed_days: Number(elapsed.toFixed(9)), scheduled_days: before?.last_interval ?? null,
        stability_before: before?.stability ?? null, difficulty_before: before?.fsrs_difficulty ?? null,
        stability_after: after?.stability ?? null, difficulty_after: after?.fsrs_difficulty ?? null,
        stability_fast_before: before?.stability_fast ?? null, stability_fast_after: after?.stability_fast ?? null,
    };
}

/**
 * The time of the review before `row`, in milliseconds, as `row` tells it: up to
 * 43 ms off where an earlier version kept the days to six places. Its own time
 * when it knows of none, or when a slow clock dated it before that one.
 */
export const reviewBefore = (row) => Date.parse(row.reviewed_at) - (row.elapsed_days ?? 0) * DAY_MS;

/**
 * Record one review performed in this app. Returns its row number.
 * @param before  the flashcard row as it was BEFORE the update
 * @param after   the fields the update wrote (stability, stability_fast, fsrs_difficulty)
 * @param rating  1-4
 */
export function logReview({ before, after, rating, now = new Date() }) {
    const v = reviewValues({ before, after, now });
    const info = insertStmt.run(
        before.id, now.toISOString(), rating, v.state_before, v.elapsed_days, v.scheduled_days,
        v.stability_before, v.difficulty_before, v.stability_after, v.difficulty_after,
        v.stability_fast_before, v.stability_fast_after,
        'app', null,
    );
    return Number(info.lastInsertRowid);
}

/**
 * The `reviewed_at` a rating stamped `last_reviewed` is logged under — the
 * review's identity. PUT /api/ai/flashcards/:id logs `new Date(last_reviewed)`,
 * so the same stamp always maps to the same row; null for no usable stamp.
 */
function reviewedAtOf(stamp) {
    if (stamp == null || stamp === '') return null;
    const at = new Date(stamp);
    return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** The names of the reviews of a card given in this app. */
export const appReviewsOf = (cardId) => db.prepare("SELECT uuid FROM review_log WHERE card_id = ? AND source = 'app'").pluck().all(cardId);

/** The in-app review a rating stamped `last_reviewed` is logged as, or null. */
export function appReview(cardId, stamp) {
    const at = reviewedAtOf(stamp);
    if (!at) return null;
    return db.prepare(`SELECT * FROM review_log WHERE card_id = ? AND source = 'app' AND reviewed_at = ? ORDER BY id DESC LIMIT 1`).get(cardId, at) ?? null;
}

/**
 * The in-app review of `card` a page means by `stamp`, or null: the one logged
 * under it, or one the page sent late (server/lateRating.js), which is logged
 * under the server's time and keeps the page's beside its name.
 */
export function reviewSentAs(card, stamp) {
    return appReview(card.id, stamp) ?? db.prepare(`SELECT r.* FROM answer_attempts a JOIN review_log r ON r.uuid = json_extract(a.outcome, '$.review')
        WHERE a.surface = 'card_rating' AND a.subject = ? AND json_extract(a.outcome, '$.stamp') = ?`).get(`card|${card.uuid}|`, String(stamp)) ?? null;
}

/** Has this exact rating (by its `last_reviewed` stamp) already been logged? */
export const hasAppReview = (cardId, stamp) => appReview(cardId, stamp) !== null;

/**
 * Take back the in-app review a rating stamped `stamp`. Returns rows removed
 * (0 or 1); the uuid of the review removed is pushed onto `taken`, if given.
 */
export function undoReview(cardId, stamp, taken = null) {
    const at = reviewedAtOf(stamp);
    if (!at) return 0;
    const rows = db.prepare(`
        DELETE FROM review_log WHERE id = (
            SELECT id FROM review_log WHERE card_id = ? AND source = 'app' AND reviewed_at = ?
            ORDER BY id DESC LIMIT 1
        ) RETURNING uuid
    `).pluck().all(cardId, at);
    taken?.push(...rows);
    return rows.length;
}

/** Take back the newest in-app review of a card. Returns rows removed (0 or 1); `taken` as above. */
export function undoLastReview(cardId, taken = null) {
    const rows = db.prepare(`
        DELETE FROM review_log WHERE id = (
            SELECT id FROM review_log WHERE card_id = ? AND source = 'app'
            ORDER BY reviewed_at DESC, id DESC LIMIT 1
        ) RETURNING uuid
    `).pluck().all(cardId);
    taken?.push(...rows);
    return rows.length;
}

/**
 * Anki's `revlog` → this log. `rows` are raw revlog rows (id, cid, ease, ivl,
 * lastIvl, type) and `cardIdOf` maps an Anki card id to the flashcard id it
 * became. Anki's `type`: 0 learn, 1 review, 2 relearn, 3 filtered/cram, 4
 * manual reschedule (no answer given — skipped, like Anki's own optimiser
 * does). Intervals are days when positive and NEGATIVE SECONDS for learning
 * steps. Idempotent: the (source, external_id) unique index refuses a repeat.
 */
export function importAnkiRevlog(rows, cardIdOf) {
    let imported = 0, skipped = 0;
    const byCard = new Map();
    for (const r of rows) {
        if (!byCard.has(r.cid)) byCard.set(r.cid, []);
        byCard.get(r.cid).push(r);
    }
    const run = db.transaction(() => {
        for (const [cid, list] of byCard) {
            const cardId = cardIdOf(cid);
            if (!cardId) { skipped += list.length; continue; }
            list.sort((a, b) => a.id - b.id);
            let prevAt = null;
            for (const r of list) {
                const rating = normalizeRating(r.ease);
                const type = Number(r.type);
                if (!rating || type === 4) { skipped++; continue; }
                const at = Number(r.id);
                const elapsed = prevAt == null ? 0 : Math.max(0, (at - prevAt) / DAY_MS);
                const last = Number(r.lastIvl) || 0;
                const scheduled = last > 0 ? last : (last < 0 ? -last / 86_400 : 0);
                const stateBefore = type === 0 ? 1 : type === 2 ? 3 : 2;
                try {
                    insertStmt.run(cardId, new Date(at).toISOString(), rating, stateBefore,
                        Number(elapsed.toFixed(6)), Number(scheduled.toFixed(6)),
                        null, null, null, null, null, null, 'anki', String(r.id));
                    imported++;
                } catch (err) {
                    if (!/UNIQUE/i.test(err.message)) throw err;
                    if (!reclaimStmt.run(cardId, String(r.id)).changes) { skipped++; continue; }
                    imported++;
                }
                prevAt = at;
            }
        }
    });
    run();
    return { imported, skipped };
}

export function reviewLogStats() {
    const row = db.prepare(`
        SELECT COUNT(*) AS rows_, COUNT(DISTINCT card_id) AS cards,
               SUM(source = 'app') AS app, SUM(source = 'anki') AS anki,
               MIN(reviewed_at) AS first, MAX(reviewed_at) AS last
        FROM review_log
    `).get();
    return { rows: row.rows_ || 0, cards: row.cards || 0, app: row.app || 0, anki: row.anki || 0, first: row.first, last: row.last };
}

const utcDay = (ms) => Math.floor(ms / DAY_MS);

/**
 * Per-card review sequences for the optimiser, in time order: EVERY review,
 * `elapsed` in fractional days since the one before it, and `firstOfDay` on the
 * first review of each UTC day.
 *
 * FSRS-7 models same-day memory, so same-day steps are evidence and the fit
 * carries state through them. What is SCORED is still the first review of each
 * day (server/fsrsOptimizer.js): a card rated three times in one sitting is one
 * observation of forgetting, the ladder steps are fixed (`allowModelOverride:
 * false` in src/utils/srs.ts), and this is the day-level comparison the
 * published benchmark reports.
 *
 * @param rows `{ card_id, reviewed_at, rating }`, any order
 */
export function sequencesFromRows(rows) {
    const byCard = new Map();
    for (const r of rows) {
        const t = Date.parse(r.reviewed_at);
        if (!Number.isFinite(t)) continue;
        if (!byCard.has(r.card_id)) byCard.set(r.card_id, []);
        byCard.get(r.card_id).push({ t, rating: r.rating });
    }
    const out = [];
    for (const [cardId, list] of byCard) {
        list.sort((a, b) => a.t - b.t);
        const reviews = [];
        for (const { t, rating } of list) {
            const prev = reviews[reviews.length - 1];
            const day = utcDay(t);
            reviews.push({ t, day, rating, elapsed: prev ? (t - prev.t) / DAY_MS : 0, firstOfDay: !prev || prev.day !== day });
        }
        out.push({ cardId, reviews });
    }
    return out;
}

export function loadReviewSequences() {
    return sequencesFromRows(db.prepare(`
        SELECT card_id, reviewed_at, rating FROM review_log
        ORDER BY card_id, reviewed_at, id
    `).all());
}
