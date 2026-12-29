// server/cardWrite.js — one write to a flashcard: a rating, its undo, or an
// edit. Shared by PUT /api/ai/flashcards/:id and the agent host's card review
// (server/agentSittings.js), so a card rated either way is logged, guarded
// against a double write and turned into evidence alike.
import db from './database.js';
import { logScheduleEvent, writesSchedule } from './softDelete.js';
import { appReviewsOf, hasAppReview, logReview, normalizeRating, reviewBefore, reviewSentAs, undoLastReview, undoReview } from './reviewLog.js';
import { cameSince, removeReview } from './reviewReplay.js';
import { recordCardEvidence } from './cardEvidence.js';
import { cardEdited, parkedByReport, takenByReport } from './itemReports.js';
import { markLearnerEdit } from './courseUpdate.js';
import { apiError, keyed } from './clientError.js';
import { marksStillTrue } from './speechMarks.js';
import { mediaAfterEdit } from './wordChoice.js';
import { dropStaleVoice } from './spokenLines.js';
import { checkScheduleWrite } from './scheduleBounds.js';
import { SRS_STATE_FIELDS, srsSnapshot } from '../src/utils/srs.ts';

/**
 * The refusal for a card that is not in the library. `conflict` names what can
 * never be written, so an undo of it is let go. One a report took can come back
 * with the report's Undo: that is `reported`.
 */
export function cardGone(id) {
    return takenByReport(id)
        ? { status: 409, json: { ...keyed('This card is reported. Undo the report or edit the card first.'), conflict: 'reported' } }
        : { status: 404, json: { ...keyed('Flashcard not found'), conflict: 'deleted' } };
}

/**
 * Apply `body` (the fields PUT /api/ai/flashcards/:id takes) to card `id`.
 * Returns `{ status, json }`: the HTTP status and the answer the route sends.
 * `evidence: false` leaves the topic's estimate to the caller, which has more to
 * store about a rating first (server/lateRating.js).
 */
export function writeCard(id, body = {}, { evidence = true } = {}) {
    const { front, back, extra, extra_front, difficulty, last_reviewed, next_review, ease_factor, last_interval,
        stability, stability_fast, fsrs_difficulty, state, lapses, learning_steps, review_count, rating, undo_review, undo_of } = body;
    // The row as it was: the review log needs the pre-update state.
    const before = db.prepare('SELECT * FROM live_flashcards flashcards WHERE id = ?').get(id);
    if (!before) {
        // Only an undo is told about the report: it can wait for the card to come
        // back. A session that rates the card goes on past it, as past a deleted one.
        const undoes = rating === undefined && (!!undo_review || undo_of !== undefined || writesSchedule(body));
        return undoes ? cardGone(id) : { status: 404, json: keyed('Flashcard not found') };
    }
    // The two traces are one memory state: a fast trace written beside a slow
    // one from another review would describe neither. The scheduler and the
    // undo snapshot always send both.
    if (stability_fast !== undefined && stability === undefined) {
        return { status: 400, json: apiError('stability_fast is written only together with stability.') };
    }
    // A rating arriving twice (a retry after a lost answer, a raced double
    // press) carries the same `last_reviewed` stamp. If the log already holds
    // that stamp for this card, answer with the card as it stands, rather than
    // bumping review_count and writing a second review_log row.
    // The LOG is asked, not only the card: after a newer review, a late retry of
    // an older one no longer matches the card's stamp and would put the card
    // back on the old schedule.
    if (normalizeRating(rating) && last_reviewed != null && review_count === undefined
        && ((before.last_reviewed != null && String(before.last_reviewed) === String(last_reviewed))
            || hasAppReview(before.id, last_reviewed))) {
        return { status: 200, json: before };
    }
    // An undo names the review it takes back by the stamp that rating wrote. If
    // the card stands at another review, something rated it since and restoring
    // the snapshot would erase that one, so nothing is written. The exception is
    // a review that is not in the log, on a card with nothing newer than the page
    // knows of: this undo has been here before, or its rating never was. The card
    // is as the page wants it, and the answer is the card as it stands.
    // An undo WITHOUT `undo_of` restores the snapshot below and takes back the
    // newest app review.
    const named = undo_review === true && undo_of != null;
    const taken = named ? reviewSentAs(before, undo_of) : null;
    const standsAtIt = String(before.last_reviewed ?? '') === String(undo_of) || Date.parse(before.last_reviewed) === Date.parse(taken?.reviewed_at);
    if (named && !standsAtIt) {
        const newer = Date.parse(before.last_reviewed) > Date.parse(undo_of) && String(before.last_reviewed) !== String(last_reviewed ?? '');
        if (!taken && !newer && Number.isFinite(Date.parse(undo_of))) {
            return { status: 200, json: before };
        }
        return { status: 409, json: {
            ...keyed('This card was reviewed again after that rating, so the rating can no longer be taken back.'),
            conflict: 'reviewed_since',
        } };
    }
    // A card the learner reported is parked until the report is undone or the
    // card edited. Any review write is refused meanwhile: a schedule would put
    // it back in the due queues, and a log row would outlive the report and
    // count after its Undo.
    const writesReview = next_review !== undefined || last_reviewed !== undefined || !!normalizeRating(rating) || undo_review === true;
    if (writesReview && parkedByReport(before)) {
        return { status: 409, json: { ...keyed('This card is reported. Undo the report or edit the card first.'), conflict: 'reported' } };
    }
    // An undo sends the card as it was before its rating. That copy is out of
    // date once other ratings have arrived or were taken back since it was made,
    // here or on another device. Three things tell: the rating found the card
    // with another stability than the copy's, or at another review; a review came
    // in after that rating; or the card no longer counts one review more than the
    // copy. Then the review is taken out of the log as it now is
    // (server/reviewReplay.js), and the copy is used only if it is whole and of
    // the card the rating found. A rating dated by a slow clock, before the review
    // it followed, says nothing of which that was, and one an earlier version
    // logged tells its time to 43 ms.
    const strange = !!taken && ((stability ?? null) !== (taken.stability_before ?? null)
        || (taken.elapsed_days > 0 && !(Math.abs(Date.parse(last_reviewed) - reviewBefore(taken)) <= 100)));
    const outdated = !!taken && (strange || cameSince(taken) || Number(review_count) !== (before.review_count ?? 0) - 1);
    const rewritten = strange || (outdated && SRS_STATE_FIELDS.some(f => body[f] === undefined));
    // The schedule is the client's arithmetic. One no scheduler could have set
    // is refused before anything is written (server/scheduleBounds.js), and the
    // memory fields must be finite numbers. This runs after the retry and
    // conflict answers, so a rating sent twice still gets its first outcome.
    // Of a rewritten review nothing in the body is written, so nothing is judged.
    const refused = rewritten ? null : checkScheduleWrite(before, body);
    if (refused) return refused;
    const updates = [];
    const values = [];
    if (front !== undefined) { updates.push('front = ?'); values.push(front); }
    if (back !== undefined) { updates.push('back = ?'); values.push(back); }
    if (extra !== undefined) { updates.push('extra = ?'); values.push(extra); }
    if (extra_front !== undefined) { updates.push('extra_front = ?'); values.push(extra_front); }
    if (difficulty !== undefined) { updates.push('difficulty = ?'); values.push(difficulty); }
    if (last_reviewed !== undefined) { updates.push('last_reviewed = ?'); values.push(last_reviewed); }
    if (next_review !== undefined) { updates.push('next_review = ?'); values.push(next_review); }
    if (ease_factor !== undefined) { updates.push('ease_factor = ?'); values.push(ease_factor); }
    if (last_interval !== undefined) { updates.push('last_interval = ?'); values.push(last_interval); }
    // FSRS card state computed by src/utils/srs.ts; whitelisted like every
    // other field.
    if (stability !== undefined) { updates.push('stability = ?'); values.push(stability); }
    // The fast trace travels WITH the slow one. A write of `stability` alone
    // (a client from before FSRS-7, a tab not yet reloaded) clears it, so the
    // card reads as "last scheduled by FSRS-6" and is seeded from the new
    // stability, rather than pairing that stability with a stale fast trace.
    if (stability_fast !== undefined) { updates.push('stability_fast = ?'); values.push(stability_fast); }
    else if (stability !== undefined) updates.push('stability_fast = NULL');
    if (fsrs_difficulty !== undefined) { updates.push('fsrs_difficulty = ?'); values.push(fsrs_difficulty); }
    if (state !== undefined) { updates.push('state = ?'); values.push(state); }
    if (lapses !== undefined) { updates.push('lapses = ?'); values.push(Math.max(0, Math.round(Number(lapses) || 0))); }
    // The (re)learning ladder rung: scheduler state the client computed. Leaving
    // it out would restart the ladder on the card's next rating.
    if (learning_steps !== undefined) {
        updates.push('learning_steps = ?');
        values.push(Math.max(0, Math.round(Number(learning_steps) || 0)));
    }
    // An edit keeps each speech mark still true of the new text and drops the
    // rest; a card left with none goes back to the rules
    // (server/speechMarks.js).
    const learningLanguage = () => db.prepare(`SELECT p.learning_language AS code FROM live_nodes n
        JOIN live_projects p ON p.id = n.project_id WHERE n.id = ?`).get(before.node_id)?.code;
    if (before.say != null && ['front', 'back', 'extra', 'extra_front'].some(k => body[k] !== undefined && (body[k] ?? '') !== (before[k] ?? ''))) {
        // A field sent as null was cleared: its lines are gone, not kept.
        const next = Object.fromEntries(['front', 'back', 'extra', 'extra_front']
            .map(k => [k, body[k] !== undefined ? body[k] : before[k]]));
        updates.push('say = ?');
        values.push(marksStillTrue(before.say, next, learningLanguage()));
    }
    // A person's recording of the old word is not one of the new word.
    // Nor is the server voice's clip of a line that reads differently now.
    if (before.media != null) {
        const text = Object.fromEntries(['front', 'back', 'extra', 'extra_front']
            .map(k => [k, body[k] !== undefined ? body[k] : before[k]]));
        let media = before.media;
        if (front !== undefined && front !== before.front) media = mediaAfterEdit(media, before.front, front, learningLanguage());
        // Only a change of the text makes a line stale: a review leaves the sounds alone.
        if (Object.keys(text).some(k => (text[k] ?? '') !== (before[k] ?? ''))) media = dropStaleVoice(media, text);
        if (media !== before.media) {
            updates.push('media = ?');
            values.push(media);
        }
    }
    if (updates.length > 0) {
        // Only a real SRS review (it stamps last_reviewed) counts as one; editing
        // text must not inflate review history.
        //
        // An EXPLICIT review_count wins over the implicit bump, which is what
        // makes a review undoable: an undo restores last_reviewed too and must
        // not leave the tally one higher. Both in one UPDATE would repeat the
        // column.
        if (review_count !== undefined) {
            updates.push('review_count = ?');
            values.push(Math.max(0, Math.round(Number(review_count) || 0)));
        } else if (last_reviewed !== undefined) {
            updates.push('review_count = review_count + 1');
        }
        values.push(id);
    }
    // A review carries a `rating` and stamps `last_reviewed`; an undo carries
    // `undo_review` (src/utils/srs.ts puts it on every snapshot) and removes its
    // review from the log, so it is not fitted on. A plain edit touches nothing
    // here.
    //
    // The card row and its history are ONE write: if the log insert failed
    // alone, the retry would be answered as a duplicate and the history never
    // come back.
    const reviewRating = normalizeRating(rating);
    const isReview = !!reviewRating && last_reviewed !== undefined;
    // An event records the schedule as stored, never the request, so replaying
    // the events arrives at the same card.
    const stored = () => db.prepare('SELECT * FROM live_flashcards flashcards WHERE id = ?').get(before.id);
    db.transaction(() => {
        if (outdated) return removeReview(before, taken, rewritten ? null : srsSnapshot(body));
        if (updates.length > 0) {
            db.prepare(`UPDATE flashcards SET ${updates.join(', ')} WHERE id = ?`).run(...values);
        }
        if (isReview) {
            const at = last_reviewed ? new Date(last_reviewed) : new Date();
            logReview({
                before, rating: reviewRating,
                after: { stability, stability_fast, fsrs_difficulty },
                now: Number.isNaN(at.getTime()) ? new Date() : at,
            });
        } else if (undo_review === true) {
            // An event, naming the review taken back.
            const removed = [];
            if (undo_of != null) undoReview(before.id, taken?.reviewed_at ?? undo_of, removed);
            else undoLastReview(before.id, removed);
            logScheduleEvent(before.id, 'undo', { schedule: stored(), reviewUuid: removed[0] ?? null });
        } else if (updates.length > 0 && writesSchedule(body)) {
            // No review explains a schedule set without a rating, so the event
            // is its record. One that leaves no reviews counted (a card started
            // over) counts from here: which reviews came before is written down,
            // for a clock may date a later one earlier than those
            // (server/reviewReplay.js).
            const schedule = stored();
            logScheduleEvent(before.id, 'set', { schedule, uncounted: schedule.review_count === 0 ? appReviewsOf(before.id) : [] });
        }
    })();
    if (isReview && evidence) {
        // A batch of ratings is one observation about the topic the cards hang
        // off (server/cardEvidence.js). Never fatal: a rating that was taken
        // stands, whatever the estimate does.
        try {
            recordCardEvidence(before.id);
        } catch (err) {
            console.error('[cards] mastery evidence failed:', err.message);
        }
    }
    // The learner fixed a card they had reported as wrong: the report is
    // settled and the card goes back into its queue (server/itemReports.js).
    // An empty field and a NULL one are the same text: the editor sends '' for
    // an extra the card never had, and a Save that changed nothing is no edit.
    const asText = (v) => (v == null || v === '' ? null : v);
    const textEdited = ['front', 'back', 'extra', 'extra_front'].some(k => body[k] !== undefined && asText(body[k]) !== asText(before[k]));
    if (!isReview && undo_review !== true && textEdited) {
        try { cardEdited(before.id); } catch (err) { console.error('[cards] report settle failed:', err.message); }
        // A course update that also changes one of these fields asks first.
        markLearnerEdit('card', before.uuid, ['front', 'back', 'extra', 'extra_front']
            .filter(k => body[k] !== undefined && asText(body[k]) !== asText(before[k])));
    }
    return { status: 200, json: db.prepare('SELECT * FROM live_flashcards flashcards WHERE id = ?').get(id) };
}
