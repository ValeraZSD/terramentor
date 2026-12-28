// The learner's own word on a lesson part: was it explained well, or not.
//
// One row per lesson text (`lesson_ratings`, database.js), named by the row of
// `lessons` it was given on, never by the part's place in the topic: a part
// written again is a new text with no rating, and the old text keeps its own,
// with the model that wrote it, after the text itself is gone.
//
// Not the "this is wrong" flag (itemReports.js): a rating takes nothing out of
// the lesson, counts as no answer and is no evidence. No course file carries
// it: it goes only to the learner's own copies (sync, a downloaded course).

import { statementCache } from './statements.js';

const stmt = statementCache();

export const LESSON_RATINGS = Object.freeze(['good', 'not_good']);

/**
 * Give a lesson text its rating, change it, or take it back (`rating` null).
 * A rating taken back keeps its row with no rating, so the learner's other
 * copies hear of it as a change. Answers `{ rating }`, or null when the text
 * is no longer kept or its topic was deleted.
 * @param {number} lessonId @param {'good' | 'not_good' | null} rating
 */
export function rateLesson(lessonId, rating) {
    const lesson = stmt(`
        SELECT l.id, l.node_id, l.part_index, l.generated_by
        FROM lessons l JOIN live_nodes n ON n.id = l.node_id WHERE l.id = ?
    `).get(lessonId);
    if (!lesson) return null;
    const at = new Date().toISOString();
    relinkRatings(lesson.node_id);
    if (rating === null) {
        stmt('UPDATE lesson_ratings SET rating = NULL, rated_at = ? WHERE lesson_id = ? AND rating IS NOT NULL').run(at, lesson.id);
    } else {
        stmt(`
            INSERT INTO lesson_ratings (lesson_id, node_id, part_index, rating, generated_by, rated_at) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(lesson_id) DO UPDATE SET rating = excluded.rating, rated_at = excluded.rated_at
            WHERE rating IS NOT excluded.rating
        `).run(lesson.id, lesson.node_id, lesson.part_index, rating, lesson.generated_by, at);
    }
    return { rating };
}

/** The rating a lesson text has now, or null. @param {number} lessonId */
export const ratingOf = (lessonId) => stmt('SELECT r.rating FROM lesson_ratings r JOIN lessons l ON l.uuid = r.uuid WHERE l.id = ?').get(lessonId)?.rating ?? null;

/**
 * A text that went and is back under its own uuid (another copy sent it again,
 * an undo) takes its rating again: the rating let go of the row, not the name.
 * @param {number} nodeId
 */
export const relinkRatings = (nodeId) => stmt(`UPDATE lesson_ratings SET lesson_id = (SELECT l.id FROM lessons l WHERE l.uuid = lesson_ratings.uuid)
    WHERE node_id = ? AND lesson_id IS NULL AND uuid IN (SELECT uuid FROM lessons WHERE node_id = ?)`).run(nodeId, nodeId);

/**
 * What a card needs to show and send a part's rating: the text it shows, by
 * its record, and that text's rating. Found by the text and not by the place:
 * after a sync the place may hold a text another copy wrote. Empty when the
 * text has no record.
 * @param {number} nodeId @param {number} partIndex @param {string} content
 */
export function ratingFields(nodeId, partIndex, content) {
    const row = stmt(`SELECT id FROM lessons WHERE node_id = ? AND part_index = ? AND content = ?
        ORDER BY superseded_at IS NULL DESC, id DESC LIMIT 1`).get(nodeId, partIndex, content);
    return row ? { lessonId: row.id, rating: ratingOf(row.id) } : {};
}

/** Whether a part of this topic has a rating that stands. @param {number} nodeId */
export const hasLessonRating = (nodeId) => !!stmt('SELECT 1 FROM lesson_ratings WHERE node_id = ? AND rating IS NOT NULL LIMIT 1').get(nodeId);
