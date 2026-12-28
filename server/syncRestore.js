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
//   topic_first  its topic, or the section it stood in, is gone too, and is
//             on the list to be restored;
//   no_place  its row is gone, and so is the course or topic it belongs to;
//   clock     this computer's clock is wrong: an edit dated by it would be
//             refused or lose again;
//   by_hand   the server refused this very text, so it would refuse it again,
//             it is text no editor here writes, its row was withdrawn by the
//             app, or the entry does not say where its removed row stood;
//   no_text   nothing a person wrote: a schedule, a place, a setting (all but
//             the text about themselves, which is `by_hand`).
//
// Only text a person writes comes back, and only what the entry holds: a card's
// schedule and counters, progress, dates and places never do. They are not
// words anyone could miss, and an old schedule over a later one would undo
// reviews. A field that is empty in the entry leaves the course's as it is.
//
// The text a Restore replaces becomes an entry itself (reason `replaced`), so a
// Restore can be taken back and a newer edit is never lost to an older one.
// A kept version is the whole text of its row: which fields were changed here
// is not recorded, so the list shows what each would replace (`textNow`).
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
import { columnGroup, ensureKept, isoOf, keepVersion } from './syncProtocol.js';
import { CONTENT_TABLES, NEW_LINE } from './syncTables.js';
import { sanitizeUrl } from './urlSafety.js';
import { parseCovers } from './pictureCovers.js';

/** The reason of an entry a Restore made: the text it replaced. */
export const REPLACED = 'replaced';
/** The detail of one whose text was an edit not sent yet: the account never had it. */
export const UNSENT = 'unsent';

/** The text a person writes in each kind of row, by its editor. */
export const WRITTEN = Object.freeze({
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
    flashcards: { keeps: ['node_id', 'front', 'back', 'extra', 'extra_front', 'media', 'covers', 'cover_set', 'say', 'generated_by', 'origin', 'term', 'created_at'], needs: ['front', 'back'] },
    resources: { keeps: ['node_id', 'title', 'url', 'type', 'generated_by'], needs: ['title'] },
});

const sideHasFile = (media, side) => { try { return JSON.parse(media)?.[side]?.length > 0; } catch { return false; } };
const isText = (v) => typeof v === 'string' && v.trim() !== '';

/** The entry's own text, field by field; null for an address the link editor refuses. */
function textOf(table, data) {
    const out = {};
    for (const c of WRITTEN[table] ?? []) if (isText(data?.[c])) out[c] = data[c];
    if (out.url === undefined) return out;
    const checked = sanitizeUrl(out.url);
    return checked.ok ? { ...out, url: checked.url } : null;
}

/**
 * Whether a row is here to be edited (`live`), can be put back from Recently
 * deleted (`deleted`), was withdrawn by the app, which that list never offers
 * (`withdrawn`), or is gone (`missing`).
 */
function whereIs(db, table, uuid) {
    const row = typeof uuid === 'string' ? cached(db, `SELECT * FROM "${table}" WHERE uuid = ? /* with deleted */`).get(uuid) : null;
    return { row: row ?? null, at: !row ? 'missing' : row.deleted_at == null ? 'live' : canBePutBack(db, table, row) ? 'deleted' : 'withdrawn' };
}

/**
 * Whether Recently deleted offers a deleted row, now or once what stands above
 * it is back: the learner deleted it, or the row that took it along
 * (server/softDelete.js `listDeleted`).
 */
function canBePutBack(db, table, row, seen = new Set()) {
    if (seen.has(row.uuid)) return false;
    seen.add(row.uuid);
    let above;
    if (row.deleted_by != null) {
        const [by, uuid] = String(row.deleted_by).split(':');
        if (!CONTENT_TABLES.includes(by) || !uuid) return false;
        above = [by, cached(db, `SELECT * FROM "${by}" WHERE uuid = ? /* with deleted */`).get(uuid)];
        if (above[1]?.deleted_at == null) return false;
    } else {
        const [t, id] = table === 'projects' ? [] : table !== 'nodes' ? ['nodes', row.node_id] : row.parent_id != null ? ['nodes', row.parent_id] : ['projects', row.project_id];
        if (!t) return true;
        above = [t, cached(db, `SELECT * FROM "${t}" WHERE id = ? /* with deleted */`).get(id)];
        if (above[1]?.deleted_at == null) return true;
    }
    return canBePutBack(db, ...above, seen);
}

/** The newest entry of a removed topic, or null. */
function topicOnList(db, uuid) {
    const kept = cached(db, "SELECT * FROM sync_kept WHERE tbl = 'nodes' AND row_key = ? AND reason = 'gone' AND data IS NOT NULL ORDER BY id DESC LIMIT 1").get(uuid ?? null);
    return kept ? { ...kept, data: JSON.parse(kept.data) } : null;
}

/**
 * Whether a topic of the list has a place to go back to, now or after something
 * else came back. `ask.known` keeps the answers of one reading of the list, where
 * hundreds of cards may wait for one topic.
 */
function canComeBack(db, entry, ask) {
    if (entry === null) return false;
    let can = ask.known?.get(entry.id);
    if (can === undefined) {
        can = ['ready', 'topic_first', 'deleted', 'clock'].includes(planOf(db, entry, ask).state);
        ask.known?.set(entry.id, can);
    }
    return can;
}

/**
 * Whether the removed section a topic stood in is on the list to come back
 * before it: restored first, the topic would stay at the top level. Not when
 * the sections above lead in a circle, which would wait for ever, nor when
 * the section itself cannot come back.
 */
function sectionComesFirst(db, key, data, ask) {
    const above = topicOnList(db, data.parent_id);
    if (!above || above.data.project_id !== data.project_id) return false;
    const seen = new Set([key]);
    for (let at = data.parent_id; at != null; at = topicOnList(db, at)?.data.parent_id) {
        if (seen.has(at)) return false;
        seen.add(at);
        if (whereIs(db, 'nodes', at).at !== 'missing') break;
    }
    return canComeBack(db, above, ask);
}

/** Whether an edit of one of these columns still waits to go up. */
function isUnsent(db, table, key, columns) {
    const groups = new Set([NEW_LINE, ...columns.map(c => columnGroup(table, c))]);
    return cached(db, 'SELECT grp FROM sync_changes WHERE tbl = ? AND row_key = ?').pluck().all(table, key).some(g => groups.has(g));
}

/** The text the entry's row holds now where it differs: what a Restore would replace. */
export function textNow(db, entry) {
    const { row, at } = whereIs(db, entry.tbl, entry.row_key);
    if (at !== 'live') return {};
    const text = textOf(entry.tbl, entry.data) ?? {};
    return Object.fromEntries(Object.keys(text).filter(c => isText(row[c]) && row[c] !== text[c]).map(c => [c, row[c]]));
}

/** The entry of the topic an entry waits for (`topic_first`). */
export const topicWaitedFor = (db, entry) =>
    topicOnList(db, entry.tbl === 'nodes' ? entry.data?.parent_id : entry.data?.node_id);

/** A card that needs no words: a covered picture (heading and part name may both be empty), or a file on each side. */
const asksWithoutWords = (table, data) => table === 'flashcards'
    && (!!parseCovers(data?.covers) || (sideHasFile(data?.media, 'front') && sideHasFile(data?.media, 'back')));

/** The row an entry of a removed one makes again, or why it cannot. */
function madeAgain(db, table, key, data, ask) {
    const decl = MADE_AGAIN[table];
    if (!decl) return { state: 'no_place' };
    // A card's side may be a picture or a sound alone.
    if (!asksWithoutWords(table, data) && decl.needs.some(c => !isText(data[c]) && !(table === 'flashcards' && sideHasFile(data.media, c)))) return { state: 'by_hand' };
    // An entry of a few fields (what a Restore replaced) does not say where its row stood.
    const homeKey = table === 'nodes' ? data.project_id : data.node_id;
    if (homeKey == null) return { state: 'by_hand' };
    const home = whereIs(db, table === 'nodes' ? 'projects' : 'nodes', homeKey);
    if (home.at !== 'live') {
        if (home.at === 'deleted') return { state: 'deleted' };
        return { state: table !== 'nodes' && home.at === 'missing' && canComeBack(db, topicOnList(db, homeKey), ask) ? 'topic_first' : 'no_place' };
    }
    const values = Object.fromEntries(decl.keeps.filter(c => data[c] != null).map(c => [c, data[c]]));
    if (table === 'flashcards') return { state: 'ready', values };
    if (table === 'resources') {
        return { state: 'ready', values: { ...values, position: cached(db, 'SELECT COALESCE(MAX(position), -1) + 1 FROM live_resources WHERE node_id = ?').pluck().get(home.row.id) } };
    }
    // Under the section it stood in while that can still hold it, else at the
    // top level of its course. A section that can come back does so first, and
    // a topic never goes under a note.
    const above = data.parent_id == null ? null : whereIs(db, 'nodes', data.parent_id);
    if (above?.at === 'deleted') return { state: 'deleted' };
    if (above?.at === 'missing' && sectionComesFirst(db, key, data, ask)) return { state: 'topic_first' };
    const under = above?.at === 'live' && above.row.project_id === home.row.id
        && (data.is_note || !above.row.is_note) && ask.mayHold(above.row.id, data.is_note) ? above.row : null;
    const position = cached(db, 'SELECT COALESCE(MAX(position), -1) + 1 FROM live_nodes WHERE project_id = ? AND parent_id IS ?').pluck().get(home.row.id, under?.id ?? null);
    return { state: 'ready', values: { ...values, parent_id: under?.uuid ?? null, position } };
}

/** What Restore would do with an entry now: `{ state }`, and for `ready` the values and the row they go into. */
function planOf(db, entry, ask) {
    const { now, clockWrong } = ask;
    const { tbl: table, row_key: key, reason, data } = entry;
    if (table === 'settings') return { state: settingText(entry) === null ? 'no_text' : 'by_hand' };
    const text = textOf(table, data);
    if (text === null) return { state: 'by_hand' };
    if (!Object.keys(text).length && !(asksWithoutWords(table, data) && whereIs(db, table, key).at !== 'live')) return { state: WRITTEN[table] || !hasWords(data) ? 'no_text' : 'by_hand' };
    const { row, at } = whereIs(db, table, key);
    if (at === 'deleted') return { state: 'deleted' };
    if (at === 'withdrawn') return { state: 'by_hand' };
    let plan;
    if (at === 'live') {
        const values = Object.fromEntries(Object.entries(text).filter(([c, v]) => v !== (row[c] ?? '')));
        if (!Object.keys(values).length) return { state: 'same' };
        plan = { state: 'ready', row, values };
    } else {
        plan = { row: null, ...madeAgain(db, table, key, data, ask) };
    }
    if (!SENDS_AGAIN.has(reason)) return { state: 'by_hand' };
    if (plan.state !== 'ready') return plan;
    if (clockWrong) return { state: 'clock' };
    // The check every row that syncs passes, so what is written here is what
    // the server takes, and no button is there that would always fail.
    const v = table === 'projects' || table === 'nodes' ? { ...plan.values, updated_at: isoOf(now) } : plan.values;
    const wire = readRow(wireContext(db, { now }), { t: table, k: key, v });
    return wire.ok ? { ...plan, wire } : { state: 'by_hand' };
}

/** The words of a kept setting a person writes, or null: any other is a choice, and its value is not shown. */
export const settingText = ({ row_key: key, data }) => (key === 'user_profile' && isText(data?.value) ? data.value : null);

/** Columns that hold words in the tables no editor here writes. */
const WORDS = ['title', 'part_title', 'content'];
const hasWords = (data) => WORDS.some(c => isText(data?.[c]));

/**
 * What Restore can do with an entry of the list, for the screen to say before
 * the press. `entry`: a row of `keptVersions`.
 */
export const restoreState = (db, entry, { now = Date.now(), clockWrong = false, mayHold = () => true, known } = {}) => planOf(db, entry, { now, clockWrong, mayHold, known }).state;

/**
 * Put an entry's text back. All or nothing: the edit, the entry it makes of
 * the text it replaces, and the end of this one are one transaction. An entry
 * is named by its number and its time, for a freed number is used again after a restart.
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
        const { state, row, values, wire } = planOf(db, entry, { now, clockWrong, mayHold });
        if (state !== 'ready') return { ok: false, why: state };
        const { tbl: table, row_key: key } = entry;
        const at = isoOf(now);
        const was = row ? Object.fromEntries(Object.keys(values).filter(c => isText(row[c])).map(c => [c, row[c]])) : {};
        const replaced = Object.keys(was).length > 0;
        // Before the edit: it leaves a line of its own.
        const detail = isUnsent(db, table, key, Object.keys(was)) ? UNSENT : null;
        if (replaced) keepVersion(db, { table, key, group: entry.grp, device: deviceId(db), reason: REPLACED, detail, at, data: was });
        if (row && table === 'flashcards' && hooks.writeCard) hooks.writeCard(row.id, values);
        else writeRow(wireContext(db, { now }), wire);
        cached(db, 'DELETE FROM sync_kept WHERE id = ?').run(id);
        hooks.written?.({ table, id: whereIs(db, table, key).row.id, uuid: key, fields: Object.keys(values), made: !row });
        return { ok: true, table, made: !row, replaced };
    })();
}
