// server/syncRestore.js — Restore on a version "Kept on this computer"
// (`sync_kept`, server/syncProtocol.js): its text goes back into the course as
// a new edit, which the next round sends like any other.
//
// What an entry can do is read from the library as it is now, not from the
// time it was kept (`restoreState`):
//   ready     its text differs from what the course holds, or its row was
//             removed and there is a place to make it again;
//   same      the course holds this text already (a refused edit is never taken
//             out of the course, so most refusals end here);
//   deleted   its row, or where it belongs, is in Recently deleted;
//   topic_first  its topic is gone too, and is on the list to be restored;
//   no_place  its row is gone, and so is the course or topic it belongs to;
//   clock     this computer's clock is wrong: an edit dated by it would be
//             refused or lose again;
//   by_hand   the server refused this very text, so it would refuse it again,
//             or it is text no editor here writes;
//   no_text   nothing a person wrote: a schedule, a place, a setting.
//
// Only text a person writes comes back, and only what the entry holds: a card's
// schedule and counters, progress, dates and places never do. They are not
// words anyone could miss, and an old schedule over a later one would undo
// reviews. A field that is empty in the entry leaves the course's as it is.
//
// The text a Restore replaces becomes an entry itself (reason `replaced`), so a
// Restore can be taken back and a newer edit is never lost to an older one.
//
// A removed topic, card or link is made again under its own uuid, as a new row
// (the master takes one made after the removal), without its history: that was
// removed with it. A course never is: its entry holds a name and a goal, and a
// course of nothing else would only look restored.
//
// No database import: the driver hands in the connection and what the app does
// after an edit (server/restoreHooks.js).

import { cached, readRow, wireContext, writeRow } from './syncWire.js';
import { deviceId } from './syncChanges.js';
import { ensureKept, isoOf, keepVersion } from './syncProtocol.js';
import { sanitizeUrl } from './urlSafety.js';

/** The reason of an entry a Restore made: the text it replaced. */
export const REPLACED = 'replaced';

/** The text a person writes in each kind of row, by its editor. */
const WRITTEN = Object.freeze({
    projects: ['name', 'description'],
    nodes: ['title', 'description', 'notes'],
    flashcards: ['front', 'back', 'extra', 'extra_front'],
    resources: ['title', 'url'],
});

/** Reasons whose text the server may take on another try. */
const SENDS_AGAIN = new Set(['conflict', 'gone', 'too_far_ahead', REPLACED]);

/** What a row made again takes from its entry, and the text it cannot do without. */
const MADE_AGAIN = Object.freeze({
    nodes: { keeps: ['project_id', 'title', 'description', 'notes', 'is_note', 'role', 'estimated_weight', 'generated_by', 'created_at'], needs: ['title'] },
    flashcards: { keeps: ['node_id', 'front', 'back', 'extra', 'extra_front', 'media', 'say', 'generated_by', 'origin', 'term', 'created_at'], needs: ['front', 'back'] },
    resources: { keeps: ['node_id', 'title', 'url', 'type', 'generated_by'], needs: ['title'] },
});

const isText = (v) => typeof v === 'string' && v.trim() !== '';

/** The entry's own text, field by field; null for an address the link editor refuses. */
function textOf(table, data) {
    const out = {};
    for (const c of WRITTEN[table] ?? []) if (isText(data?.[c])) out[c] = data[c];
    if (out.url === undefined) return out;
    const checked = sanitizeUrl(out.url);
    return checked.ok ? { ...out, url: checked.url } : null;
}

/** Whether a row is here to be edited (`live`), in Recently deleted, or neither. */
function whereIs(db, table, uuid) {
    const row = typeof uuid === 'string' ? cached(db, `SELECT * FROM "${table}" WHERE uuid = ? /* with deleted */`).get(uuid) : null;
    return { row: row ?? null, at: !row ? 'missing' : row.deleted_at == null ? 'live' : 'deleted' };
}

/** Whether the topic is on the list itself, with a place to go back to. */
function topicCanComeBack(db, uuid, mayHold) {
    const kept = cached(db, "SELECT data FROM sync_kept WHERE tbl = 'nodes' AND row_key = ? AND reason = 'gone' AND data IS NOT NULL").pluck().get(uuid);
    return kept !== undefined && madeAgain(db, 'nodes', JSON.parse(kept), mayHold).state === 'ready';
}

/** The row an entry of a removed one makes again, or why it cannot. */
function madeAgain(db, table, data, mayHold) {
    const decl = MADE_AGAIN[table];
    if (!decl) return { state: 'no_place' };
    if (decl.needs.some(c => !isText(data[c]))) return { state: 'by_hand' };
    const home = table === 'nodes' ? whereIs(db, 'projects', data.project_id) : whereIs(db, 'nodes', data.node_id);
    if (home.at !== 'live') {
        if (home.at === 'deleted') return { state: 'deleted' };
        return { state: table !== 'nodes' && topicCanComeBack(db, data.node_id, mayHold) ? 'topic_first' : 'no_place' };
    }
    const values = Object.fromEntries(decl.keeps.filter(c => data[c] != null).map(c => [c, data[c]]));
    if (table === 'flashcards') return { state: 'ready', values };
    if (table === 'resources') {
        return { state: 'ready', values: { ...values, position: cached(db, 'SELECT COALESCE(MAX(position), -1) + 1 FROM live_resources WHERE node_id = ?').pluck().get(home.row.id) } };
    }
    // Under the section it stood in while that can still hold it, else at the
    // top level of its course.
    const above = data.parent_id == null ? null : whereIs(db, 'nodes', data.parent_id);
    const under = above?.at === 'live' && above.row.project_id === home.row.id && mayHold(above.row.id, data.is_note) ? above.row : null;
    const position = cached(db, 'SELECT COALESCE(MAX(position), -1) + 1 FROM live_nodes WHERE project_id = ? AND parent_id IS ?').pluck().get(home.row.id, under?.id ?? null);
    return { state: 'ready', values: { ...values, parent_id: under?.uuid ?? null, position } };
}

/** What Restore would do with an entry now: `{ state }`, and for `ready` the values and the row they go into. */
function planOf(db, entry, { clockWrong, mayHold }) {
    const { tbl: table, row_key: key, reason, data } = entry;
    const text = textOf(table, data);
    if (text === null) return { state: 'by_hand' };
    if (!Object.keys(text).length) return { state: WRITTEN[table] || !hasWords(data) ? 'no_text' : 'by_hand' };
    const { row, at } = whereIs(db, table, key);
    if (at === 'deleted') return { state: 'deleted' };
    let plan;
    if (at === 'live') {
        const values = Object.fromEntries(Object.entries(text).filter(([c, v]) => v !== (row[c] ?? '')));
        if (!Object.keys(values).length) return { state: 'same' };
        plan = { state: 'ready', row, values };
    } else {
        plan = { row: null, ...madeAgain(db, table, data, mayHold) };
    }
    if (!SENDS_AGAIN.has(reason)) return { state: 'by_hand' };
    return plan.state === 'ready' && clockWrong ? { state: 'clock' } : plan;
}

/** Columns that hold words in the tables no editor here writes. */
const WORDS = ['title', 'part_title', 'content'];
const hasWords = (data) => WORDS.some(c => isText(data?.[c]));

/**
 * What Restore can do with an entry of the list, for the screen to say before
 * the press. `entry`: a row of `keptVersions`.
 */
export const restoreState = (db, entry, { clockWrong = false, mayHold = () => true } = {}) => planOf(db, entry, { clockWrong, mayHold }).state;

/**
 * Put an entry's text back. All or nothing: the edit, the entry it makes of
 * the text it replaces, and the end of this one are one transaction. An entry
 * is named by its number and its time, for a freed number is used again.
 * `hooks`: `writeCard(id, text)`, the app's own card edit; `written({ table,
 * id, uuid, fields, made })`, what else the app does after an edit.
 * @returns {{ ok: true, table: string, made: boolean, replaced: boolean } | { ok: false, why: string }}
 */
export function restoreKept(db, id, keptAt, { now = Date.now(), clockWrong = false, mayHold = () => true, hooks = {} } = {}) {
    ensureKept(db);
    return db.transaction(() => {
        const found = Number.isSafeInteger(id) && typeof keptAt === 'string'
            ? cached(db, 'SELECT * FROM sync_kept WHERE id = ? AND kept_at = ?').get(id, keptAt) : null;
        if (!found) return { ok: false, why: 'not_listed' };
        const entry = { ...found, data: found.data == null ? null : JSON.parse(found.data) };
        const { state, row, values } = planOf(db, entry, { clockWrong, mayHold });
        if (state !== 'ready') return { ok: false, why: state };
        const { tbl: table, row_key: key } = entry;
        const at = isoOf(now);
        // The check every row that syncs passes, so what is written here is
        // what the server takes.
        const r = readRow(wireContext(db, { now }), { t: table, k: key, v: table === 'projects' || table === 'nodes' ? { ...values, updated_at: at } : values });
        if (!r.ok) return { ok: false, why: 'by_hand' };
        const was = row ? Object.fromEntries(Object.keys(values).filter(c => isText(row[c])).map(c => [c, row[c]])) : {};
        const replaced = Object.keys(was).length > 0;
        // Before this entry goes: its number would be handed to the new one.
        if (replaced) keepVersion(db, { table, key, group: entry.grp, device: deviceId(db), reason: REPLACED, at, data: was });
        if (row && table === 'flashcards' && hooks.writeCard) hooks.writeCard(row.id, values);
        else writeRow(wireContext(db, { now }), r);
        cached(db, 'DELETE FROM sync_kept WHERE id = ?').run(id);
        hooks.written?.({ table, id: whereIs(db, table, key).row.id, uuid: key, fields: Object.keys(values), made: !row });
        return { ok: true, table, made: !row, replaced };
    })();
}
