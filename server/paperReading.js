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

/** The marker's word on one point (AI_PROMPTS.paper_grade_visual): true, false or "unreadable". */
export const isMet = (hit) => hit?.met === true;
export const isUnread = (hit) => /^unreadable$/i.test(String(hit?.met ?? '').trim());

/** The points a look could not rule on: where each is on the page, never what the others were marked. */
export const unreadOf = (grade) => grade.results.filter(r => r.unread).map(r => ({ id: r.id, comment: r.comment }));

export const totals = (results) => ({
    score: results.reduce((sum, r) => sum + (r.met ? r.weight : 0), 0),
    total: results.reduce((sum, r) => sum + r.weight, 0),
});

/**
 * What earlier photos settled, from an exercise's `meta` text, or null:
 * `photos` looked at (`hash`, `model`), their `transcription`, the `settled`
 * points by id (`met`, `comment`) and the `open` ones (`unreadOf`).
 */
export function heldReading(meta) {
    const reading = parseJsonOrNull(meta)?.reading;
    return reading?.settled && Array.isArray(reading.photos) && Array.isArray(reading.open) ? reading : null;
}

export const readingOf = (feedItemId) => (feedItemId == null ? null
    : heldReading(db.prepare('SELECT meta FROM feed_items WHERE id = ?').get(feedItemId)?.meta ?? null));

/** The exercise with only the points still open. */
export const openPart = (exercise, held) => (!held ? exercise
    : { ...exercise, rubric: exercise.rubric.filter(p => !held.settled[p.id]) });

/** A look laid over what is held, on the whole rubric: a settled point keeps its ruling. */
export function mergeReading(exercise, held, look) {
    const seen = new Map(look.results.map(r => [r.id, r]));
    const results = exercise.rubric.map(({ id, point, weight }) => {
        const kept = held?.settled[id];
        return kept ? { id, point, weight, met: kept.met === true, comment: kept.comment } : seen.get(id) ?? { id, point, weight, met: false, comment: '' };
    });
    return { ...look, results, ...totals(results) };
}

export const joinReadings = (held, transcription) => [held?.transcription, transcription].filter(Boolean).join('\n\n---\n\n');

/**
 * Keep a look that left points open, in the caller's transaction. Returns what
 * is held now, or null when the exercise is gone or marked. With no row there
 * is nowhere to keep it: the caller still learns what could not be read.
 */
export function holdReading(feedItemId, held, { grade, transcription, photo, model }) {
    const reading = {
        photos: [...(held?.photos ?? []), { hash: photo, model }],
        transcription: joinReadings(held, transcription),
        settled: Object.fromEntries(grade.results.filter(r => !r.unread).map(r => [r.id, { met: r.met, comment: r.comment }])),
        open: unreadOf(grade),
    };
    if (feedItemId == null) return reading;
    const row = db.prepare("SELECT meta FROM feed_items WHERE id = ? AND status = 'ready'").get(feedItemId);
    if (!row) return null;
    db.prepare('UPDATE feed_items SET meta = ? WHERE id = ?')
        .run(JSON.stringify({ ...(parseJsonOrNull(row.meta) || {}), reading }), feedItemId);
    return reading;
}
