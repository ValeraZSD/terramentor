// server/cardEvidence.js — what a flashcard rating tells the learner model.
//
// FSRS models each card and BKT each topic (`node_mastery`); this links them, so a
// topic held in cards is not read as unknown (nor left decaying into ghost
// questions via `decayedMastery`) while it is being reviewed.
//
// Ratings ACCUMULATE and are flushed as one binomial observation per topic, the
// rule an assessment follows (`bktBatchUpdate`): per-card BKT updates would put a
// transition between every two cards and make the result depend on card order.
//
// `review_log` is the source: it is written for every rating and undo removes
// from it. Each observation names the reviews it covered by uuid (`reviews` in
// its metadata), so a review is counted once however rows arrive: with sync, a
// row number says when a row reached this library, not when it was rated, and a
// rating counted on another computer arrives with its observation. An
// observation written before uuids names only its row span (`from`..`through`),
// which still covers the rows of the library it was written in.
//
// Not counted:
//
//   * An imported Anki revlog (`source = 'anki'`): not answers given here, and it
//     would slam the posterior on the first rating after an import.
//   * A pagination node (`nodes.role = 'pagination'`): nothing to know.
//   * A rating undone before its flush (its `review_log` row is gone). One inside
//     a written observation stands; the next batch corrects the estimate.
//
// Cards cannot prove a topic: `checkMasteryEligibility` reads the estimate with
// card and drill evidence taken out (`gate_score`) and counts only `quiz`,
// `mastery_check` and `paper` in its raw-score clause: ratings never enter what
// the gate sees, and its cap at the estimate lets them pull it lower
// (tools/practice-proof-gates.mjs).

import db from './database.js';
import { answerIsKept } from './answerTime.js';
import { updateMasteryFromAttempt, MIN_GATE_QUESTIONS } from './mastery.js';
import { isPagination } from './nodeRole.js';

/**
 * The most ratings one flush may treat as a single observation.
 *
 * A binomial over hundreds of answers pins the posterior in one step. Twenty is
 * about a sitting; a longer backlog drains a batch at a time on later ratings.
 */
export const CARD_EVIDENCE_MAX_BATCH = 20;

/**
 * Did the answer come? "Again" is the one rating that says it did not.
 *
 * Hard is recalled with effort, which FSRS already prices by scheduling sooner.
 */
export function cardAnswerIsCorrect(rating) {
    return Number(rating) >= 2;
}

const cardNodeStmt = db.prepare(`
    SELECT f.node_id AS nodeId, n.role AS role
    FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
    WHERE f.id = ?
`);

// Which reviews are accounted for, per topic, read from the evidence rows'
// metadata: which reviews an observation covered is a property of that observation.
const coveredStmt = db.prepare(`
    SELECT metadata FROM mastery_evidence
    WHERE node_id = ? AND evidence_type = 'flashcard'
`);

// A card the learner reported (server/itemReports.js) counts neither way: none
// of its ratings while the report stands, and once they have edited it, none
// made of the version they reported (`reviewsThrough`, the newest rating then,
// and any given before the edit that arrived after it). Only a rating that
// server/lateRating.js dated is judged by its time: that one is on the server's
// clock, any other on the page's.
const pendingStmt = db.prepare(`
    SELECT rl.id AS id, rl.uuid AS uuid, rl.rating AS rating, rl.reviewed_at AS at
    FROM review_log rl JOIN live_flashcards f ON f.id = rl.card_id
    WHERE f.node_id = ? AND rl.source = 'app' AND rl.id > ?
      AND NOT EXISTS (
        SELECT 1 FROM item_reports r
        WHERE r.item_key = 'card:' || f.id AND r.undone_at IS NULL
          AND (r.rewrite IS NULL OR json_extract(r.rewrite, '$.state') IS NOT 'edited'
               OR rl.id <= COALESCE(json_extract(r.undo, '$.reviewsThrough'), 0)
               OR (rl.reviewed_at <= json_extract(r.rewrite, '$.at') AND EXISTS (
                    SELECT 1 FROM answer_attempts a
                    WHERE a.surface = 'card_rating' AND json_extract(a.outcome, '$.review') = rl.uuid
                      AND json_extract(a.outcome, '$.clock') IS NULL)))
      )
    ORDER BY rl.reviewed_at ASC, rl.uuid ASC
`);

/**
 * The reviews already folded into this topic's estimate: the uuids its
 * observations name, and the newest row an observation from before uuids
 * covered (every row up to it is counted).
 */
function coveredReviews(nodeId) {
    const uuids = new Set();
    let through = 0;
    for (const row of coveredStmt.all(nodeId)) {
        let meta = null;
        try { meta = JSON.parse(row.metadata); } catch { /* unreadable: covers nothing */ }
        if (Array.isArray(meta?.reviews)) {
            for (const u of meta.reviews) if (typeof u === 'string') uuids.add(u);
        } else if (Number.isInteger(meta?.through)) {
            through = Math.max(through, meta.through);
        }
    }
    return { uuids, through };
}

/**
 * Fold this card's topic's unaccounted-for ratings into the learner model, if
 * there are enough of them to be worth an observation.
 *
 * Called on the rating path (PUT /api/ai/flashcards/:id), so every review surface
 * gets it. Returns the observation written, or null (the usual case).
 */
export function recordCardEvidence(cardId) {
    const card = cardNodeStmt.get(cardId);
    if (!card?.nodeId || isPagination(card)) return null;

    const covered = coveredReviews(card.nodeId);
    const pending = [];
    for (const r of pendingStmt.iterate(card.nodeId, covered.through)) {
        if (covered.uuids.has(r.uuid)) continue;
        pending.push(r);
        if (pending.length >= CARD_EVIDENCE_MAX_BATCH) break;
    }
    if (pending.length < MIN_GATE_QUESTIONS) return null;

    const score = pending.filter(r => cardAnswerIsCorrect(r.rating)).length;
    const result = updateMasteryFromAttempt(card.nodeId, score, pending.length, 'flashcard', {
        source: 'review',
        // The row span stays for readers of a span (itemReports.js); `reviews` is what counts.
        from: Math.min(...pending.map(r => r.id)),
        through: Math.max(...pending.map(r => r.id)),
        reviews: pending.map(r => r.uuid),
    // As new as the newest rating in it. The one that filled the batch may have
    // arrived late, given long before the others.
    }, answerIsKept() ? Math.min(Date.now(), Date.parse(pending.at(-1).at)) : undefined);
    // The usual mastery fields plus the observation itself; unread on the rating
    // path, returned so a flush is testable.
    return { ...result, nodeId: card.nodeId, score, total: pending.length };
}
