// A topic's saved lesson: the parts written for the learner, and the one
// place they are read from.
//
// A lesson part is written once by the feed's writer (feedGen.js) and read by
// the learner in the stream. It is kept after that: on a topic the learner is
// still on ("Show parts 1–2 again"), on a finished topic opened again (Study
// shows the same parts, read-only), for the previous-topic link, the topic's
// Details panel, and for the writers of the next part and the next topic.
// Every one of those reads goes through `savedLessonParts`.
//
// The parts live in `lessons` (database.js), the learner's record: one row per
// part, kept in step with the stream's rows in `feed_items` by triggers, and
// kept when the stream's row goes. The stream's row still carries what the
// writer works from (the request for a new version, the report flag's route).
//
// Two ways a part is written again, and both keep the text on screen until the
// new one exists: the learner reported it and asked for a new one
// (routes/itemReports.js), or asked for a new version of a finished topic's
// lesson (`askNewVersion`). The writer puts the new part in the old one's
// slot in one step (`replaceLessonPart`); the old record stays as the part's
// one earlier version, which nothing shows.

import db from './database.js';
import { topicSourceHash } from './topicSource.js';

const parse = (text) => {
    if (!text) return null;
    try { return JSON.parse(text); } catch { return null; }
};

let partsStmt = null;

/**
 * A topic's saved lesson parts in reading order:
 * `{ lessonId, feedItemId, partIndex, partCount, partTitle, readAt,
 * newVersionAsked, checkFault?, markdown? }`. `feedItemId` is the part's row
 * in the stream (what the "this is wrong" flag names), null once that row is
 * gone. A part the learner reported is not listed: it is not taught text.
 *
 * `read`: only the parts the learner has read. `before`: only parts numbered
 * below it. `withText`: the markdown too (titles and dates are enough for a
 * list).
 */
export function savedLessonParts(nodeId, { read = false, before = Infinity, withText = true } = {}) {
    partsStmt ??= db.prepare(`
        SELECT l.id, l.part_index, l.part_count, l.part_title, l.content, l.meta, l.read_at,
               f.id AS feed_id, f.meta AS feed_meta
        FROM lessons l
        LEFT JOIN feed_items f ON f.node_id = l.node_id AND f.kind = 'lesson' AND f.seq = l.part_index * 2 - 1
        WHERE l.node_id = ? AND l.superseded_at IS NULL AND l.reported = 0
        ORDER BY l.part_index
    `);
    const out = [];
    for (const r of partsStmt.all(nodeId)) {
        if (read && !r.read_at) continue;
        if (!(r.part_index < before)) continue;
        const stage = parse(r.meta)?.unresolvedFault?.stage;
        out.push({
            lessonId: r.id,
            feedItemId: r.feed_id ?? null,
            partIndex: r.part_index,
            partCount: r.part_count ?? null,
            partTitle: r.part_title || null,
            readAt: r.read_at || null,
            newVersionAsked: !!parse(r.feed_meta)?.newVersionAsked,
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

let stampsStmt = null;

/**
 * Has the topic changed since its saved lesson was written? True when a part
 * was written from a topic (title, Overview, Material) that is not the topic
 * now (server/topicSource.js). A topic with nothing saved has not.
 */
export function lessonChanged(nodeId) {
    stampsStmt ??= db.prepare(`
        SELECT DISTINCT source_hash FROM lessons
        WHERE node_id = ? AND superseded_at IS NULL AND reported = 0 AND source_hash IS NOT NULL
    `).pluck();
    const stamps = stampsStmt.all(nodeId);
    if (!stamps.length) return false;
    const now = topicSourceHash(db, nodeId);
    return now != null && stamps.some(s => s !== now);
}

/**
 * Ask for a new version of a topic's saved lesson: every part is marked, and
 * the writer writes each one again in its slot (`nextMissing` in feedGen.js),
 * from the same outline, so the part numbers stay. Until a part's new text is
 * written the old one is still the one shown. Returns how many parts were
 * marked. The mark rides on the stream's row, which is what the writer reads;
 * a part whose stream row is gone stays as it is.
 */
export function askNewVersion(nodeId) {
    const at = new Date().toISOString();
    const metaOf = db.prepare('SELECT meta FROM feed_items WHERE id = ?');
    const setMeta = db.prepare('UPDATE feed_items SET meta = ? WHERE id = ?');
    return db.transaction(() => {
        let marked = 0;
        for (const p of savedLessonParts(nodeId, { withText: false })) {
            if (p.newVersionAsked || p.feedItemId == null) continue;
            const meta = parse(metaOf.get(p.feedItemId)?.meta) || {};
            setMeta.run(JSON.stringify({ ...meta, newVersionAsked: at }), p.feedItemId);
            marked++;
        }
        return marked;
    })();
}

/** Is a new version of this topic's lesson still being written? */
export function newVersionPending(nodeId) {
    return savedLessonParts(nodeId, { withText: false }).some(p => p.newVersionAsked);
}

/**
 * Put a newly written part in the slot of the part it replaces, in one step.
 * The old part's record becomes its one earlier version (kept, not shown);
 * `insert(previous)` then writes the new row, handed what the old part was
 * (its title, whether and when it was read). Writes nothing, and answers
 * false, when the old row is gone or `stillWanted(row)` says the new version
 * is no longer asked for (the report behind it was undone meanwhile).
 */
export function replaceLessonPart(oldId, stillWanted, insert) {
    return db.transaction(() => {
        const row = db.prepare("SELECT * FROM feed_items WHERE id = ? AND kind = 'lesson'").get(oldId);
        if (!row || !stillWanted(row)) return false;
        const meta = parse(row.meta) || {};
        const replacedAt = new Date().toISOString();
        // Before the stream's row goes: a part not read yet would take its
        // record with it (the delete trigger in database.js).
        db.prepare(`
            UPDATE lessons SET superseded_at = ? WHERE node_id = ? AND part_index = ? AND superseded_at IS NULL
        `).run(replacedAt, row.node_id, (row.seq + 1) / 2);
        db.prepare('DELETE FROM feed_items WHERE id = ?').run(oldId);
        insert({
            partTitle: meta.partTitle ?? null,
            status: row.status,
            readAt: row.status === 'consumed' ? row.consumed_at : null,
            result: parse(row.result),
            replacedAt,
        });
        return true;
    })();
}

/**
 * What a topic's Details panel says about its saved lesson: how many parts
 * are saved, how many of them were read, and whether the topic changed since
 * they were written.
 */
export function lessonSummary(nodeId) {
    const parts = savedLessonParts(nodeId, { withText: false });
    return {
        parts: parts.length,
        read: parts.filter(p => p.readAt).length,
        changed: parts.length > 0 && lessonChanged(nodeId),
    };
}
