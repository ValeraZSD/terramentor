// server/paperReading.js — a photo that could be read only in part.
//
// "Could not read this" is not "not there": a rubric point whose place on the
// page the photo does not show legibly is neither met nor missed. One such
// point holds the whole mark back, because a mark over the readable points
// alone would score a page higher the worse its photo is.
//
// What was read is kept on the exercise's row (`feed_items.meta.reading`), and
// each point is ruled on ONCE: a later photo settles only the points still
// open, so another photo never turns a miss that was read into a hit. The mark
// is written when the last point is read (paper.js).

import db from './database.js';
import { parseJsonOrNull } from './jsonRepair.js';

/**
 * @typedef {{ id: string, point: string, weight: number, of?: string }} RubricPoint
 * @typedef {RubricPoint & { met: boolean, comment: string, unread?: boolean, skipped?: boolean }} Ruling
 * @typedef {{ id: string, comment: string }} Unread
 * @typedef {{ met: boolean, comment: string, point?: string }} Settled
 * @typedef {{ photos: { hash: string, model: string }[], transcription: string, settled: Record<string, Settled>, open: Unread[] }} Reading
 */

/** The marker's word on one point (AI_PROMPTS.paper_grade_visual): true, false or "unreadable". @param {{ met?: unknown } | undefined} hit */
export const isMet = (hit) => /^true$/i.test(String(hit?.met).trim());
/** Any word that is neither `true` nor a kind of no: "illegible", "cannot tell". @param {{ met?: unknown } | undefined} hit */
export const isUnread = (hit) => !isMet(hit) && !/^(false|no|not met|partial|partially|partly|missing|wrong|incorrect|incomplete)$/i.test(String(hit?.met).trim());

/** The points a look could not rule on: where each is on the page, never what the others were marked. @param {{ results: Ruling[] }} grade @returns {Unread[]} */
export const unreadOf = (grade) => grade.results.filter(r => r.unread).map(r => ({ id: r.id, comment: r.comment }));

/** @param {Ruling[]} results */
export const totals = (results) => ({
    score: results.reduce((sum, r) => sum + (r.met ? r.weight : 0), 0),
    total: results.reduce((sum, r) => sum + r.weight, 0),
});

/**
 * What earlier photos settled, from an exercise's `meta` text, or null:
 * `photos` looked at (`hash`, `model`), their `transcription`, the `settled`
 * points by id (`point`, `met`, `comment`) and the `open` ones (`unreadOf`).
 * @param {string | null} meta @returns {Reading | null}
 */
export function heldReading(meta) {
    const reading = parseJsonOrNull(meta)?.reading;
    return reading?.settled && Array.isArray(reading.photos) && Array.isArray(reading.open) ? reading : null;
}

/** @param {number} feedItemId */
const metaOf = (feedItemId) => /** @type {{ meta: string | null } | undefined} */ (
    db.prepare("SELECT meta FROM feed_items WHERE id = ?").get(feedItemId))?.meta ?? null;

/** @param {number | null} feedItemId */
export const readingOf = (feedItemId) => (feedItemId == null ? null : heldReading(metaOf(feedItemId)));

/**
 * The exercise with only the points still open, numbered from r1 again: a marker
 * shown r2 and r4 may answer r1 and r2, and a ruling must not land on another
 * point. `of` is the point's own id, which the rulings come back under.
 * @template {{ rubric: RubricPoint[] }} E @param {E} exercise @param {Reading | null} held @returns {E}
 */
export const openPart = (exercise, held) => (!held ? exercise : {
    ...exercise,
    rubric: exercise.rubric.filter(p => !held.settled[p.id]).map((p, i) => ({ ...p, id: `r${i + 1}`, of: p.id })),
});

/**
 * A look laid over what is held, on the whole rubric: a settled point keeps its ruling.
 * @template {{ results: Ruling[] }} G
 * @param {{ rubric: RubricPoint[] }} exercise @param {Reading | null} held @param {G} look
 */
export function mergeReading(exercise, held, look) {
    // A place an earlier look named stays named when this one says nothing of it.
    const named = new Map(held?.open.map(o => [o.id, o.comment]));
    const seen = new Map(look.results.map(r => [r.id, r.unread && !r.comment ? { ...r, comment: named.get(r.id) ?? '' } : r]));
    const results = exercise.rubric.map(({ id, point, weight }) => {
        const kept = held?.settled[id];
        return kept ? { id, point, weight, met: kept.met === true, comment: kept.comment } : seen.get(id) ?? { id, point, weight, met: false, comment: '', unread: true };
    });
    return { ...look, results, ...totals(results) };
}

/** @param {Reading | null} held @param {string} transcription */
export const joinReadings = (held, transcription) => [held?.transcription, transcription].filter(Boolean).join('\n\n---\n\n');

/**
 * A look that settled nothing is still a look: the same photo is not asked about again.
 * @param {number | null} feedItemId @param {{ hash: string, model: string }} photo
 */
export function noteLook(feedItemId, photo) {
    const held = readingOf(feedItemId);
    if (feedItemId == null || !held) return;
    db.prepare("UPDATE feed_items SET meta = ? WHERE id = ? AND status = 'ready'")
        .run(JSON.stringify({ ...(parseJsonOrNull(metaOf(feedItemId)) || {}), reading: { ...held, photos: [...held.photos, photo] } }), feedItemId);
}

/**
 * Keep a look that left points open, in the caller's transaction. Returns what
 * is held now, or null when the exercise is gone or marked. With no row there
 * is nowhere to keep it: the caller still learns what could not be read.
 * @param {number | null} feedItemId @param {Reading | null} held
 * @param {{ grade: { results: Ruling[] }, transcription: string, photo: string, model: string }} look
 * @returns {Reading | null}
 */
export function holdReading(feedItemId, held, { grade, transcription, photo, model }) {
    const reading = {
        photos: [...(held?.photos ?? []), { hash: photo, model }],
        transcription: joinReadings(held, transcription),
        settled: Object.fromEntries(grade.results.filter(r => !r.unread).map(r => [r.id, { point: r.point, met: r.met, comment: r.comment }])),
        open: unreadOf(grade),
    };
    if (feedItemId == null) return reading;
    const row = /** @type {{ meta: string | null } | undefined} */ (
        db.prepare("SELECT meta FROM feed_items WHERE id = ? AND status = 'ready'").get(feedItemId));
    if (!row) return null;
    db.prepare('UPDATE feed_items SET meta = ? WHERE id = ?')
        .run(JSON.stringify({ ...(parseJsonOrNull(row.meta) || {}), reading }), feedItemId);
    return reading;
}
