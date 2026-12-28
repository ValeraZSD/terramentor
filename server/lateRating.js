// server/lateRating.js — a card rated on a page that kept the rating until the server could be reached.
//
// Such a request (server/answerTime.js) carries the rating and the moment it
// was given. The schedule in its body was worked out from the card as that page
// last saw it, so it is not used: the server works it out from the card as it
// stands, at the time of the rating. When the card has been reviewed since, the
// rating goes into its place in the history (server/reviewReplay.js).
//
// A rating is taken once, by the entry's id (`recordOnce`, surface
// 'card_rating'), and taken back by that id (`undo_answer`), whichever of the
// two arrives first. The id is all such an undo knows: a rating once sent
// without it is sent again under it, which finds that review by its stamp,
// before its undo. A page that takes its rating back without the id
// (`undo_of`, server/cardWrite.js) finds it by `stamp`, the time in its body.

import db from './database.js';
import { ANSWER_ID, answerId, answerIs, answerMs } from './answerTime.js';
import { recordCardEvidence } from './cardEvidence.js';
import { cardGone, writeCard } from './cardWrite.js';
import { apiError, errorBody, keyed } from './clientError.js';
import { parkedByReport } from './itemReports.js';
import { AttemptReusedError, recordOnce, recordedOnce } from './mastery.js';
import { appReview, normalizeRating } from './reviewLog.js';
import { freeMoment, isNewest, placeReview, removeReview, scheduleAfter } from './reviewReplay.js';
import { srsSnapshot } from '../src/utils/srs.ts';

const SURFACE = 'card_rating';

const uuidStmt = db.prepare('SELECT uuid FROM flashcards WHERE id = ? /* with deleted */'); // a rating taken before is still taken
const cardStmt = db.prepare('SELECT * FROM live_flashcards flashcards WHERE id = ?');
const reviewStmt = db.prepare('SELECT * FROM review_log WHERE uuid = ?');
const reviewUuidStmt = db.prepare('SELECT uuid FROM review_log WHERE id = ?');

/** A reply that is no success. Thrown inside the write, so nothing of it stays. */
class Refusal extends Error {
    constructor(reply) { super('refused'); this.reply = reply; }
}

const subjectOf = (id) => { const row = uuidStmt.get(id); return row ? `card|${row.uuid}|` : null; };
const asItStands = (id) => ({ status: 200, json: cardStmt.get(id) ?? {} });

/**
 * The card, when a review of it can be written. Only an undo is told that a
 * report took the card, and can wait for it to come back: a session that rates
 * it goes on past it, as past a deleted one (as in server/cardWrite.js).
 */
function openCard(id, { undoes = false } = {}) {
    const card = cardStmt.get(id);
    if (!card) {
        const gone = cardGone(id);
        throw new Refusal(undoes || gone.status === 404 ? gone : { status: 404, json: keyed('Flashcard not found') });
    }
    if (parkedByReport(card)) {
        throw new Refusal({ status: 409, json: { ...keyed('This card is reported. Undo the report or edit the card first.'), conflict: 'reported' } });
    }
    return card;
}

function rate(id, body) {
    const subject = subjectOf(id);
    // Asked before the card is: one deleted since has the rating all the same.
    if (recordedOnce(SURFACE, answerId(), subject)) return asItStands(id);
    recordOnce(SURFACE, answerId(), () => {
        const card = openCard(id);
        const rating = normalizeRating(body.rating);
        if (!rating) throw new Refusal({ status: 400, json: apiError('A card answered earlier carries a rating, or the undo_answer that takes one back.') });
        // The page sent it before it kept it, and only the reply was lost.
        const logged = appReview(card.id, body.last_reviewed);
        if (logged) return { review: logged.uuid, at: logged.reviewed_at, clock: 'page' };

        const ms = freeMoment(card, answerMs());
        const at = new Date(ms).toISOString();
        const stamp = typeof body.last_reviewed === 'string' ? body.last_reviewed : undefined;
        if (isNewest(card, ms)) {
            const written = writeCard(card.id, scheduleAfter(card, rating, ms), { evidence: false });
            if (written.status !== 200) throw new Refusal(written);
            const { undo_review: _, ...before } = srsSnapshot(card);
            return { review: appReview(card.id, at).uuid, at, stamp, before };
        }
        const { id: row, counted } = placeReview(card, rating, ms);
        return { review: reviewUuidStmt.get(row).uuid, at, stamp, ...(counted ? {} : { uncounted: true }) };
    }, subject);
    // Only now: the evidence asks the stored name whether a rating was dated here
    // (server/cardEvidence.js). As in cardWrite.js, a rating that was taken stands
    // whatever the estimate does, and one it missed is counted with the next.
    try { recordCardEvidence(id); } catch (err) { console.error('[cards] mastery evidence failed:', err.message); }
    return asItStands(id);
}

const takeBackTx = db.transaction((id, name) => {
    // A rating not here yet is on its way, or was never sent: its name is
    // stored as used, so it writes nothing when it comes.
    const { duplicate, outcome } = recordOnce(SURFACE, name, () => ({ withdrawn: true }), subjectOf(id));
    const review = duplicate && outcome?.review ? reviewStmt.get(outcome.review) : null;
    if (review) removeReview(openCard(id, { undoes: true }), review, outcome.before);
});

function takeBack(id, name) {
    if (typeof name !== 'string' || !ANSWER_ID.test(name)) {
        return { status: 400, json: apiError('undo_answer must be the 1-64 characters of A-Z, a-z, 0-9, _ or - the rating was sent under.') };
    }
    takeBackTx.immediate(id, name);
    answerIs('recorded');
    return asItStands(id);
}

/**
 * Apply `body` to card `id`: `{ rating }` given at the time of the request's
 * answer, or `{ undo_answer }`, the id of the rating to take back. Returns
 * `{ status, json }`, the reply the route sends; the card as it then stands.
 */
export function lateCardWrite(id, body = {}) {
    try {
        return body.undo_answer === undefined ? rate(id, body) : takeBack(id, body.undo_answer);
    } catch (err) {
        if (err instanceof Refusal) return err.reply;
        const status = err instanceof AttemptReusedError ? err.status : 500;
        return { status, json: errorBody(err, status) };
    }
}
