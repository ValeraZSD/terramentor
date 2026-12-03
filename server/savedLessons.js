// A topic's saved lesson: the parts written for the learner, and the one
// place they are read from.
//
// A lesson part is written once by the feed's writer (feedGen.js) and read by
// the learner in the stream. It is kept after that: on a topic the learner is
// still on ("Show parts 1–2 again"), on a finished topic opened again (Study
// shows the same parts, read-only), for the previous-topic link, and for the
// writers of the next part and the next topic. Every one of those reads goes
// through `savedLessonParts`, so where the parts are stored can change without
// any of them changing.
//
// Two ways a part is written again, and both keep the text on screen until the
// new one exists: the learner reported it and asked for a new one
// (routes/itemReports.js), or asked for a new version of a finished topic's
// lesson (`askNewVersion`). The writer puts the new part in the old one's
// slot in one step (`replaceLessonPart`) and keeps the old text on the new row
// as its previous version, which nothing shows.

import db, { NOT_REPORTED } from './database.js';
import { SOURCES_TAIL } from './citations.js';
import { specFencesForReading } from './specFences.js';

const parse = (text) => {
    if (!text) return null;
    try { return JSON.parse(text); } catch { return null; }
};

/**
 * A stored lesson without its sources line: what a writer or a checker is
 * shown. A question about which document said what tests the filing, not the
 * subject (feedQuality.js `citationFaults`), and a later part shown a finished
 * source list would write one of its own.
 */
export function teachingText(markdown) {
    return String(markdown ?? '').replace(SOURCES_TAIL, '');
}

let planStmt = null;

/**
 * A topic's lesson as a model reads it, part by part: the one reader behind
 * every prompt that carries a topic's lessons (promptContext.js
 * `lessonsPiece`, the mastery check's `taughtLesson`, the card writer's
 * `lessonCardSource`, the next part's writer, the course around a topic, the
 * assistant's topic page and `read_topic`). `[{ partIndex, title, text }]` in
 * reading order: a part the learner reported is left out (`savedLessonParts`),
 * so is a part with no text; each is without its sources line, built visuals
 * read `[visual]` and drills read as their pairs (specFences.js). The title is
 * the plan's, else the one the part was written under.
 *
 * `read` and `before` are `savedLessonParts`'s.
 */
export function lessonReading(nodeId, { read = false, before = Infinity } = {}) {
    planStmt ??= db.prepare(`SELECT content FROM feed_items WHERE node_id = ? AND kind = 'plan' LIMIT 1`);
    const planned = parse(planStmt.get(nodeId)?.content)?.parts;
    const titles = Array.isArray(planned) ? planned : [];
    return savedLessonParts(nodeId, { read, before })
        .map((p) => {
            const t = titles[p.partIndex - 1];
            return {
                partIndex: p.partIndex,
                title: (typeof t === 'string' ? t : t?.title) || p.partTitle || `Part ${p.partIndex}`,
                text: specFencesForReading(teachingText(p.markdown || '')).trim(),
            };
        })
        .filter(p => p.text);
}

let partsStmt = null;

/**
 * A topic's saved lesson parts in reading order:
 * `{ feedItemId, partIndex, partCount, partTitle, readAt, newVersionAsked,
 * checkFault?, markdown? }`. A part the learner reported is not listed: it is
 * not taught text (`NOT_REPORTED`).
 *
 * `read`: only the parts the learner has read. `before`: only parts numbered
 * below it. `withText`: the markdown too (titles and dates are enough for a
 * list).
 */
export function savedLessonParts(nodeId, { read = false, before = Infinity, withText = true } = {}) {
    partsStmt ??= db.prepare(`
        SELECT id, seq, status, content, meta, consumed_at FROM feed_items
        WHERE node_id = ? AND kind = 'lesson' AND ${NOT_REPORTED()}
        ORDER BY seq
    `);
    const out = [];
    for (const r of partsStmt.all(nodeId)) {
        if (read && r.status !== 'consumed') continue;
        const meta = parse(r.meta) || {};
        const partIndex = meta.partIndex ?? Math.ceil(r.seq / 2);
        if (!(partIndex < before)) continue;
        const stage = meta.unresolvedFault?.stage;
        out.push({
            feedItemId: r.id,
            partIndex,
            partCount: meta.partCount ?? null,
            partTitle: meta.partTitle || null,
            readAt: r.status === 'consumed' ? r.consumed_at || null : null,
            newVersionAsked: !!meta.newVersionAsked,
            // Served after every rewrite still failed a truth check (feedGen):
            // the card says so, as it did when the part was first shown.
            ...(stage === 'math' ? { checkFault: 'math' }
                : stage === 'fact' ? { checkFault: 'fact' }
                : stage === 'visual-dispute' ? { checkFault: 'visual' } : {}),
            ...(withText ? { markdown: r.content } : {}),
        });
    }
    return out;
}

/**
 * SQL condition: a row of `feed_items` (named so in the statement) that goes
 * when its topic's text changes (a course update, the assistant's new scope),
 * because it was written from the old text and waits unread. Not the outline
 * of a lesson the learner has started reading: its next parts are written
 * from it, so they follow on from the parts read. Nor a finished or skipped
 * topic's lesson and outline: that is the lesson it was taught, read or not.
 */
export const WRITTEN_FROM_OLD_TEXT = `feed_items.consumed_at IS NULL
    AND NOT (feed_items.kind = 'plan' AND EXISTS (SELECT 1 FROM feed_items part
        WHERE part.node_id = feed_items.node_id AND part.kind = 'lesson' AND part.status = 'consumed'))
    AND NOT (feed_items.kind IN ('lesson', 'plan') AND feed_items.node_id IN (SELECT id FROM live_nodes nodes WHERE status IN ('completed', 'skipped')))`;

// Every lesson row of a topic, a part reported as wrong included: a new
// version writes those again too, so a topic whose only part was reported
// gets a lesson from the press rather than nothing.
let lessonRowsStmt = null;
const lessonRows = (nodeId) => {
    lessonRowsStmt ??= db.prepare("SELECT id, meta FROM feed_items WHERE node_id = ? AND kind = 'lesson' ORDER BY seq");
    return lessonRowsStmt.all(nodeId);
};
let setMetaStmt = null;

/**
 * Ask for a new version of a topic's saved lesson: every part is marked, a
 * part reported as wrong included, and the writer writes each one again in
 * its slot (`nextMissing` in feedGen.js), from the same outline, so the part
 * numbers stay. Until a part's new text is written the old one is still the
 * one shown. Returns how many parts were marked.
 */
export function askNewVersion(nodeId) {
    const at = new Date().toISOString();
    setMetaStmt ??= db.prepare('UPDATE feed_items SET meta = ? WHERE id = ?');
    return db.transaction(() => {
        let marked = 0;
        for (const r of lessonRows(nodeId)) {
            const meta = parse(r.meta) || {};
            if (meta.newVersionAsked) continue;
            setMetaStmt.run(JSON.stringify({ ...meta, newVersionAsked: at }), r.id);
            marked++;
        }
        return marked;
    })();
}

/** Is a new version of this topic's lesson still being written? */
export function newVersionPending(nodeId) {
    return lessonRows(nodeId).some(r => !!parse(r.meta)?.newVersionAsked);
}

/**
 * Put a newly written part in the slot of the part it replaces, in one step.
 * `insert(previous)` writes the new row and is handed the old part as it was
 * (text, title, when it was read), for the new row's meta: one earlier
 * version, kept and not shown. Writes nothing, and answers false, when the
 * old row is gone or `stillWanted(row)` says the new version is no longer
 * asked for (the report behind it was undone meanwhile).
 */
export function replaceLessonPart(oldId, stillWanted, insert) {
    return db.transaction(() => {
        const row = db.prepare("SELECT * FROM feed_items WHERE id = ? AND kind = 'lesson'").get(oldId);
        if (!row || !stillWanted(row)) return false;
        const meta = parse(row.meta) || {};
        const { previous: _older, newVersionAsked: _asked, ...kept } = meta;
        db.prepare('DELETE FROM feed_items WHERE id = ?').run(oldId);
        insert({
            content: row.content,
            partTitle: kept.partTitle ?? null,
            // Lesson rows name their writer as `provider` + `model` in meta
            // (`aiProvenanceFields`); feed_items has no generated_by column.
            generatedBy: kept.model ? { provider: kept.provider ?? null, model: kept.model } : null,
            status: row.status,
            readAt: row.status === 'consumed' ? row.consumed_at : null,
            result: parse(row.result),
            writtenAt: row.created_at ?? null,
            replacedAt: new Date().toISOString(),
        });
        return true;
    })();
}
