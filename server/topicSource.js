// The topic a lesson is written from, as one short fingerprint.
//
// A lesson part is stamped with it when it is written (feedGen.js), and the
// saved lesson compares the stamp with the topic as it is now
// (`lessonChanged` in savedLessons.js): an edited Overview, title or Material
// note makes "This topic was edited after this lesson was written". The learner's
// own notes are left out: writing a note while studying does not change the
// topic.
//
// No database import: database.js stamps the parts it moves into the
// `lessons` table with it while it opens the library.

import { createHash } from 'node:crypto';

const statements = new WeakMap();

const text = (s) => String(s ?? '').replace(/\r\n?/g, '\n').trim();

/**
 * The fingerprint of a topic's title, Overview and Material (its reference
 * notes, in outline order), or null when the topic is gone. The same text
 * always gives the same fingerprint, so an edit undone reads as unchanged.
 */
export function topicSourceHash(db, nodeId) {
    let s = statements.get(db);
    if (!s) {
        s = {
            node: db.prepare('SELECT title, description FROM live_nodes nodes WHERE id = ?'),
            material: db.prepare(`SELECT title, description FROM live_nodes nodes
                WHERE parent_id = ? AND is_note = 1 ORDER BY position, id`),
        };
        statements.set(db, s);
    }
    const node = s.node.get(nodeId);
    if (!node) return null;
    const material = s.material.all(nodeId).map(m => [text(m.title), text(m.description)]);
    return createHash('sha256')
        .update(JSON.stringify([text(node.title), text(node.description), material]))
        .digest('hex')
        .slice(0, 16);
}

/**
 * Stamp every saved lesson part that has no stamp yet with its topic as it is
 * now: one moved in from before the stamp, or written by a tool that leaves it
 * off. Later than the part was written, so an edit after this can only be an
 * edit after the part was written. A deleted topic has no fingerprint and
 * stays unstamped; Restore calls this again (server/softDelete.js), so its
 * parts are stamped before the topic can be edited.
 */
export function stampUnstampedLessons(db) {
    const unstamped = db.prepare('SELECT DISTINCT node_id FROM lessons WHERE source_hash IS NULL AND superseded_at IS NULL').pluck().all();
    if (!unstamped.length) return 0;
    const stamp = db.prepare('UPDATE lessons SET source_hash = ? WHERE node_id = ? AND source_hash IS NULL AND superseded_at IS NULL');
    let stamped = 0;
    db.transaction(() => {
        for (const nodeId of unstamped) {
            const hash = topicSourceHash(db, nodeId);
            if (hash) stamped += stamp.run(hash, nodeId).changes;
        }
    })();
    return stamped;
}
