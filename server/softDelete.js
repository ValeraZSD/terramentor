// server/softDelete.js — deleting a course, topic, card, question bank or link.
// A delete marks the row (`deleted_at`, `deleted_by`) instead of removing it, so
// the row keeps its uuid and its history keeps its parent.
// Reads go through the `live_<table>` views, which skip deleted rows. This
// module is the one place that writes marks, lists and restores deleted rows,
// and removes a row for good. Any other module that reads a deleted row says so
// with `/* with deleted */` (tools/soft-delete-gates.mjs holds both rules).
// A delete reaches down, never up. Each row taken along is marked with the row
// that took it ('nodes:<uuid>'), so Restore brings back exactly those, never a
// row the learner deleted on its own earlier.

import { randomUUID } from 'node:crypto';
import db, { NOW_ISO } from './database.js';
import { CONTENT_TABLES } from './syncTables.js';
import { recordChildLines } from './syncChanges.js';
import { PROJECT_SETTING_PREFIXES } from './settingsSchema.js';
import { clearProjectSetting } from './projectSettings.js';
import { documentChunkIds, freeDocumentAssets } from './documentAssets.js';
import { sweepOrphanMedia } from './ankiImport.js';
import { importsInTurn } from './storageRoom.js';
import { stampUnstampedLessons } from './topicSource.js';
import { statementCache } from './statements.js';
import { forgetParts, partsAsked, settleCoverSet, settleCoverSets } from './coverSets.js';

export { CONTENT_TABLES };

// Statements are prepared once and reused across rows.
const prep = statementCache();

/** `deleted_by` of a row the app replaced or withdrew (never offered for Restore). */
export const BY_APP = 'app';

/** The column a learner knows each kind of row by. */
const TITLE = { projects: 'name', nodes: 'title', resources: 'title', flashcards: 'front', quizzes: 'title' };

const isContentTable = (t) => CONTENT_TABLES.includes(t);
const now = () => prep(`SELECT ${NOW_ISO}`).pluck().get();
/**
 * A time for deleting cards of the picture `set`. Cards of one picture with one
 * time come back as one (`deletedTogether`), so no two deletes of it share a
 * time, however close together they were made.
 */
export function deleteTime(set) {
    let at = now();
    const used = prep('SELECT 1 FROM flashcards /* with deleted */ WHERE cover_set = ? AND deleted_at = ?');
    while (set && used.get(set, at)) at = new Date(Date.parse(at) + 1).toISOString();
    return at;
}
const rowOf = (table, id) => prep(`SELECT * FROM ${table} WHERE id = ?`).get(id);
const markOf = (table, row) => `${table}:${row.uuid}`;
/** Whether the app withdrew this deleted row, itself or with the row that took it. */
function withdrawnByApp(row) {
    if (row.deleted_by === BY_APP) return true;
    const [t, uuid] = String(row.deleted_by ?? '').split(':');
    if (!isContentTable(t) || !uuid) return false;
    return prep(`SELECT deleted_by FROM ${t} WHERE uuid = ?`).pluck().get(uuid) === BY_APP;
}
/** The course a row belongs to, deleted or not. */
const projectIdOf = (table, row) => table === 'projects' ? row.id
    : table === 'nodes' ? row.project_id
        : prep('SELECT project_id FROM nodes WHERE id = ?').pluck().get(row.node_id);

// The rows a deleted row takes with it, as [table, WHERE clause over `?` = the
// row's id]. The CTE `sub` is the node and every node under it.
const SUBTREE = `WITH RECURSIVE sub(id) AS (
        SELECT id FROM nodes WHERE id = ?
        UNION ALL SELECT n.id FROM nodes n JOIN sub ON n.parent_id = sub.id)`;
const TAKES = {
    projects: [
        ['nodes', 'project_id = ?'],
        ['resources', 'node_id IN (SELECT id FROM nodes WHERE project_id = ?)'],
        ['flashcards', 'node_id IN (SELECT id FROM nodes WHERE project_id = ?)'],
        ['quizzes', 'node_id IN (SELECT id FROM nodes WHERE project_id = ?)'],
    ],
    nodes: [
        ['nodes', `id IN (${SUBTREE} SELECT id FROM sub) AND id <> ?`],
        ['resources', `node_id IN (${SUBTREE} SELECT id FROM sub)`],
        ['flashcards', `node_id IN (${SUBTREE} SELECT id FROM sub)`],
        ['quizzes', `node_id IN (${SUBTREE} SELECT id FROM sub)`],
    ],
    resources: [], flashcards: [], quizzes: [],
};
/**
 * The cards of one picture that were deleted in one go (server/coverCards.js):
 * one entry in Recently deleted, which comes back or goes for good as one. Only
 * the row itself for anything else, a single covered part included.
 */
const deletedTogether = (table, row) => (table !== 'flashcards' || !row.cover_set || row.deleted_by != null ? [row]
    : prep(`SELECT f.* FROM flashcards f /* with deleted */ JOIN nodes n ON n.id = f.node_id
        WHERE f.cover_set = ? AND f.deleted_at = ? AND f.deleted_by IS NULL AND n.project_id = ? ORDER BY f.id`)
        .all(row.cover_set, row.deleted_at, projectIdOf(table, row)));

const argsFor = (where, id) => Array((where.match(/\?/g) || []).length).fill(id);

/**
 * Delete one row and what it takes with it. `by` is null for the learner's own
 * delete (listed in Recently deleted) or BY_APP. Returns the number of rows
 * marked, 0 when the row is missing or already deleted. `at` is one time for
 * several rows that go together.
 *
 * The other cards of a picture lose the part the learner deleted from their
 * drawing. With `at` the caller deletes several and writes the drawing itself.
 */
export function softDelete(table, id, { by = null, at = null } = {}) {
    if (!isContentTable(table)) throw new Error(`No soft delete for ${table}`);
    return db.transaction(() => {
        const row = rowOf(table, id);
        if (!row || row.deleted_at) return 0;
        const alone = !by && !at;
        at ??= deleteTime(row.cover_set);
        let marked = prep(`UPDATE ${table} SET deleted_at = ?, deleted_by = ? WHERE id = ?`).run(at, by, id).changes;
        const mark = markOf(table, row);
        for (const [t, where] of TAKES[table]) {
            marked += prep(`UPDATE ${t} SET deleted_at = ?, deleted_by = ? WHERE deleted_at IS NULL AND ${where}`)
                .run(at, mark, ...argsFor(where, id)).changes;
        }
        if (alone && table === 'flashcards' && row.cover_set) settleCoverSet(row.cover_set, projectIdOf(table, row));
        else if (alone && table === 'nodes') {
            // A course update can put the cards of one picture in several topics.
            for (const set of prep('SELECT DISTINCT cover_set FROM flashcards /* with deleted */ WHERE deleted_by = ? AND cover_set IS NOT NULL').pluck().all(mark)) settleCoverSet(set, row.project_id);
        }
        return marked;
    })();
}

/** The parent a row needs live before it can come back, as [table, id], or null. */
function parentOf(table, row) {
    if (table === 'nodes') return row.parent_id != null ? ['nodes', row.parent_id] : ['projects', row.project_id];
    if (table === 'projects') return null;
    return ['nodes', row.node_id];
}
const isLive = ([t, id]) => !!prep(`SELECT 1 FROM ${t} WHERE id = ? AND deleted_at IS NULL`).get(id);

/**
 * Bring back a deleted row and exactly the rows it took with it.
 * `{ restored, ids }` on success, `ids` being the rows the learner had deleted; `{ refused: 'not_deleted' | 'parent_deleted' }` when
 * there is nothing to restore here, `{ refused: 'picture_full' }` when a topic brings a picture more parts than it can have. `app: true` also restores a row the app
 * withdrew (a report's undo); the learner's Restore never sees those.
 */
export function restore(table, id, { app = false } = {}) {
    if (!isContentTable(table)) throw new Error(`No soft delete for ${table}`);
    const full = new Error('picture_full');
    const bringBack = db.transaction(() => {
        const row = rowOf(table, id);
        if (!row || !row.deleted_at) return { refused: 'not_deleted' };
        if (row.deleted_by != null && !(app && row.deleted_by === BY_APP)) return { refused: 'not_deleted' };
        const parent = parentOf(table, row);
        if (parent && !isLive(parent)) return { refused: 'parent_deleted' };
        const ids = deletedTogether(table, row).filter(r => r.id === row.id || isLive(parentOf(table, r))).map(r => r.id);
        let restored = 0;
        for (const one of ids) restored += prep(`UPDATE ${table} SET deleted_at = NULL, deleted_by = NULL WHERE id = ?`).run(one).changes;
        const mark = markOf(table, row);
        const covered = table !== 'nodes' ? []
            : prep('SELECT id, cover_set FROM flashcards /* with deleted */ WHERE deleted_by = ? AND deleted_at IS NOT NULL AND cover_set IS NOT NULL').all(mark);
        for (const t of CONTENT_TABLES) {
            restored += prep(`UPDATE ${t} SET deleted_at = NULL, deleted_by = NULL WHERE deleted_by = ? AND deleted_at IS NOT NULL`).run(mark).changes;
        }
        // A saved lesson of a topic that was deleted when the app last opened
        // the library has no stamp yet: stamped now, before it can be edited.
        if (table === 'projects' || table === 'nodes') stampUnstampedLessons(db);
        // The parts a topic brings back are on the other cards' drawing again, as its delete took them off.
        for (const set of new Set(covered.map(c => c.cover_set))) {
            if (settleCoverSet(set, row.project_id, { last: covered.map(c => c.id) }) === null) throw full;
        }
        return { restored, row, ids };
    });
    // Thrown, so that nothing of it stays written.
    try { return bringBack(); } catch (err) {
        if (err === full) return { refused: 'picture_full' };
        throw err;
    }
}

/**
 * Bring back rows that were live in a snapshot, whatever deleted them since: a
 * course update's undo puts back exactly the rows it recorded before the update
 * (server/courseUpdate.js). Returns the number of rows brought back.
 */
export function revive(table, ids) {
    if (!isContentTable(table)) throw new Error(`No soft delete for ${table}`);
    const back = prep(`UPDATE ${table} SET deleted_at = NULL, deleted_by = NULL WHERE id = ? AND deleted_at IS NOT NULL`);
    let n = 0;
    for (const id of ids) n += back.run(id).changes;
    if (n && (table === 'projects' || table === 'nodes')) stampUnstampedLessons(db);
    return n;
}

/**
 * Give a uuid back when a file brings back a row that is deleted here: the
 * deleted row takes a new uuid, and the rows it took along are re-marked with
 * it, so the row written next keeps the file's identity.
 * Only a row whose whole course is deleted, or one the app withdrew, gives its
 * uuid up. A row the learner deleted inside a live course keeps it, since that
 * delete is still news to another copy.
 */
export function releaseUuid(table, uuid) {
    if (!isContentTable(table)) throw new Error(`No soft delete for ${table}`);
    if (!uuid) return;
    const row = prep(`SELECT * FROM ${table} WHERE uuid = ?`).get(uuid);
    if (!row?.deleted_at) return;
    const course = rowOf('projects', projectIdOf(table, row));
    if (course && !course.deleted_at && !withdrawnByApp(row)) return;
    const fresh = randomUUID();
    db.transaction(() => {
        prep(`UPDATE ${table} SET uuid = ? WHERE id = ?`).run(fresh, row.id);
        // With sync on, every row that points at this one now points at a new
        // name: each gets its line (the row's own lines come from its trigger).
        recordChildLines(db, table, row.id);
        for (const t of CONTENT_TABLES) {
            prep(`UPDATE ${t} SET deleted_by = ? WHERE deleted_by = ? AND deleted_at IS NOT NULL`).run(`${table}:${fresh}`, `${table}:${uuid}`);
        }
        // Per-project dials are keyed by the project's uuid: they stay with it.
        if (table === 'projects') {
            for (const prefix of PROJECT_SETTING_PREFIXES) {
                prep('UPDATE settings SET key = ? WHERE key = ?').run(prefix + fresh, prefix + uuid);
            }
        }
    })();
}

/**
 * Remove a deleted row for good, with every row under it (the foreign keys'
 * cascade: its topics, cards, banks, links and all their history), and the
 * files no row names any more. Only a deleted row: a live one is refused.
 * `listed: true` also refuses a row Recently deleted does not offer (one taken
 * along with another, or one the app withdrew).
 */
export function purge(table, id, { listed = false } = {}) {
    if (!isContentTable(table)) throw new Error(`No soft delete for ${table}`);
    const row = rowOf(table, id);
    if (!row || !row.deleted_at) return { refused: 'not_deleted' };
    if (listed && row.deleted_by != null) return { refused: 'not_deleted' };
    // The files outlive their rows unless freed: captured before the delete,
    // freed after it, as every other document delete does (documentAssets.js).
    let docs = [];
    if (table === 'projects') {
        docs = prep('SELECT id, file_hash FROM documents WHERE project_id = ? OR node_id IN (SELECT id FROM nodes WHERE project_id = ?)').all(id, id);
    } else if (table === 'nodes') {
        docs = prep(`${SUBTREE} SELECT id, file_hash FROM documents WHERE node_id IN (SELECT id FROM sub)`).all(id);
    }
    const chunkIds = documentChunkIds(docs);
    const hadMedia = table === 'projects' && !!prep('SELECT 1 FROM media_files WHERE project_id = ? LIMIT 1').get(id);
    db.transaction(() => {
        // Per-project dials live in `settings`, keyed by the project's uuid,
        // where no foreign key reaches them.
        if (table === 'projects') for (const prefix of PROJECT_SETTING_PREFIXES) clearProjectSetting(prefix, id);
        // A deleted part is told from one that never had a card by its row: it leaves the other cards' drawing first.
        if (table === 'flashcards' && row.cover_set) settleCoverSet(row.cover_set, projectIdOf(table, row));
        else if (table === 'nodes') settleCoverSets(row.project_id);
        const together = deletedTogether(table, row);
        const parts = partsAsked(table === 'flashcards' ? together : table === 'nodes'
            ? prep(`${SUBTREE} SELECT cover_set, covers FROM flashcards /* with deleted */ WHERE cover_set IS NOT NULL AND node_id IN (SELECT id FROM sub)`).all(id) : []);
        const projectId = parts.size ? projectIdOf(table, row) : null;
        for (const r of together) prep(`DELETE FROM ${table} WHERE id = ?`).run(r.id);
        forgetParts(parts, projectId);
    })();
    freeDocumentAssets(docs, chunkIds);
    // In turn: an import under way has written pictures its rows do not name yet.
    if (hadMedia) void importsInTurn(async () => sweepOrphanMedia({ allowEmpty: true }));
    return { purged: true, docs: docs.length, media: hadMedia };
}

/**
 * What a card is called in the list. One made from a photo has no front words,
 * so its back names it. A covered part goes by its name: its front is the
 * picture's title, the same on every card, which names the whole picture; one
 * without a title goes by its first few parts.
 */
const PARTS_LENGTH = 60;
function cardTitle(row, together) {
    const front = String(row.front ?? '').trim(), back = String(row.back ?? '').trim();
    if (together.length > 1) {
        const parts = together.map(r => String(r.back ?? '').trim()).filter(Boolean);
        let some = parts[0] ?? '';
        for (const part of parts.slice(1)) {
            if (some.length + part.length + 2 > PARTS_LENGTH) { some += ', …'; break; }
            some += `, ${part}`;
        }
        return front || some;
    }
    return row.cover_set ? back || front : front || back;
}

/**
 * What the learner deleted and can bring back, newest first: rows they deleted
 * themselves whose parent is still there (a topic deleted on its own inside a
 * deleted course comes back to the list once the course does).
 */
export function listDeleted() {
    const out = [];
    // How many rows each mark took, over all five tables: one grouped read each.
    const tookBy = new Map();
    for (const t of CONTENT_TABLES) {
        for (const { mark, n } of prep(`SELECT deleted_by AS mark, COUNT(*) AS n FROM ${t} WHERE deleted_at IS NOT NULL AND deleted_by IS NOT NULL GROUP BY deleted_by`).all()) {
            tookBy.set(mark, (tookBy.get(mark) ?? 0) + n);
        }
    }
    for (const table of CONTENT_TABLES) {
        const rows = prep(`SELECT * FROM ${table} WHERE deleted_at IS NOT NULL AND deleted_by IS NULL`).all();
        const listed = new Set();
        for (const row of rows) {
            const parent = parentOf(table, row);
            if (listed.has(row.id) || (parent && !isLive(parent))) continue;
            const together = deletedTogether(table, row).filter(r => r.id === row.id || isLive(parentOf(table, r)));
            for (const r of together) listed.add(r.id);
            const projectId = projectIdOf(table, row);
            const took = tookBy.get(markOf(table, row)) ?? 0;
            out.push({
                table, id: row.id, uuid: row.uuid,
                // What the screen calls it: a deck is a project too, a note a node.
                kind: table === 'projects' ? (row.kind === 'deck' ? 'deck' : 'course')
                    : table === 'nodes' ? (row.is_note ? 'note' : 'topic')
                        : { resources: 'link', flashcards: 'card', quizzes: 'quiz' }[table],
                title: String((table === 'flashcards' ? cardTitle(row, together) : row[TITLE[table]]) ?? '').slice(0, 200),
                deletedAt: row.deleted_at,
                projectId: table === 'projects' ? null : projectId,
                projectName: table === 'projects' ? null : prep('SELECT name FROM projects WHERE id = ?').pluck().get(projectId) ?? null,
                took,
                ...(together.length > 1 ? { cards: together.length } : {}),
            });
        }
    }
    return out.sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)) || b.id - a.id);
}

/**
 * Remove for good every row the learner deleted, with what went with each.
 * Rows the app withdrew stay: an undo (a report taken back, an update undone)
 * may still bring them back. Exactly the rows `listDeleted` offers, and with
 * `upTo` (the newest `deletedAt` the learner was shown) none deleted after it,
 * so a delete made elsewhere meanwhile is not removed unseen. Returns how many
 * listed rows went.
 */
export function emptyDeleted({ upTo = null } = {}) {
    let n = 0;
    for (const item of listDeleted()) {
        if (upTo && String(item.deletedAt) > upTo) continue;
        if (purge(item.table, item.id, { listed: true }).purged) n++;
    }
    return n;
}

const SCHEDULE_FIELDS = ['next_review', 'last_reviewed', 'stability', 'stability_fast', 'fsrs_difficulty', 'state',
    'lapses', 'learning_steps', 'review_count', 'ease_factor', 'last_interval'];

/**
 * Record a change to a card's schedule that is not a review: 'park' (a report
 * takes the card out of its queue), 'unpark', 'set' (schedule fields written
 * with no rating), 'undo' (a rating taken back; `reviewUuid` names it).
 * `schedule` is the fields as written; only schedule fields are kept.
 * `uncounted` names the reviews given in this app to a card whose `review_count` was
 * set to none, as when it is started over: kept in the schedule beside that count.
 */
export function logScheduleEvent(cardId, kind, { schedule = null, reviewUuid = null, uncounted = [] } = {}) {
    const fields = schedule
        ? Object.fromEntries(SCHEDULE_FIELDS.filter(k => schedule[k] !== undefined).map(k => [k, schedule[k]]))
        : null;
    if (fields && uncounted.length) fields.uncounted = uncounted;
    prep(`INSERT INTO schedule_events (card_id, kind, schedule, review_uuid, created_at) VALUES (?, ?, ?, ?, ${NOW_ISO})`)
        .run(cardId, kind, fields ? JSON.stringify(fields) : null, reviewUuid);
}

/** Whether `body` writes any schedule field. */
export const writesSchedule = (body) => SCHEDULE_FIELDS.some(k => body?.[k] !== undefined);
