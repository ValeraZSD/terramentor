// server/syncProtocol.js — what the master (server/syncMaster.js) and a desktop
// (server/syncDevice.js) agree on for one round: the size of a request, the
// groups of columns a change line carries, and the list of versions a copy
// gave up ("kept on this computer").
//
// A round, in protocol 1:
//
//   hello  { protocol, digest, device, clock, known }
//          → { protocol, master, clock, head, restored } or { refused, side, detail }
//   push   { protocol, device, lines: [{ t, k, g, base, at, v }] }   at most MAX_PUSH_LINES
//          → { answers: [{ s: 'accepted' | 'merged' | 'refused', seq, ... }], head }
//   pull   { protocol, device, after, limit }
//          → { rows: [{ s, t, k, v } | { s, t, k, gone: true }], through, more, head }
//
// A line names a row (`t` its table, `k` its uuid, a setting's key) and one
// group of its columns (`g`, syncTables.js CHANGE_GROUPS), or the whole row
// (`new`), or its removal for good (`gone`, no `v`). `base` is the master's
// number the row had when the edit began, `at` when the edit was made.
// `head` is the master's newest number and that change's uuid: a desktop
// keeps the newest pair it was told, and a master that does not hold it was
// restored from a backup (`restored`).
//
// No database import: both sides hand in their connection.

import { CHANGE_GROUPS, CONTENT_TABLES, GONE_LINE, NEW_LINE, changeGroupOf } from './syncTables.js';
import { WIRE, cached } from './syncWire.js';

/** Lines in one push: a request stays small enough to judge inside one transaction. */
export const MAX_PUSH_LINES = 500;
/** Bytes of lines in one push; a single larger row goes alone (a document's text). */
export const MAX_PUSH_BYTES = 2 * 1_048_576;
/** Bytes of one part of a stored file (syncFiles.js): a request stays inside the sync path's 2 MB. */
export const FILE_PART_BYTES = 2 * 1_048_576;
/** Rows and bytes in one page of a pull. */
export const MAX_PULL_ROWS = 500;
export const MAX_PULL_BYTES = 2 * 1_048_576;
/** Bytes of the master's own rows in the answer to a push; the row that passes it is the last. */
export const MAX_ANSWER_ROWS_BYTES = 32 * 1_048_576;
/** A desktop clock further than this from the master's gets a warning. */
export const CLOCK_WARN_MS = 5 * 60_000;

/** Refusals that are about the request, not the row: the line stays and goes again later. */
export const HELD_REASONS = Object.freeze(['update_needed', 'over_plan', 'library_full']);

/**
 * Refusals of a row the master does not have that pass by themselves: its date
 * comes, or its course or topic goes up. The row and its line stay.
 */
export const LATER_REASONS = Object.freeze(['too_far_ahead', 'parent_missing']);

/** The group of a kept entry whose row is still here: the master does not take it. */
export const STAYS_GROUP = 'stays';

/** The groups a line of `table` may name. */
export function groupsOf(table) {
    const groups = new Set([NEW_LINE, GONE_LINE, 'row']);
    for (const g of Object.keys(CHANGE_GROUPS[table] || {})) groups.add(g);
    if (CONTENT_TABLES.includes(table)) groups.add('deleted');
    return [...groups];
}

const travels = (spec) => spec.kind !== 'local' && spec.kind !== 'dropped';

/**
 * The columns a line of `group` carries: every travelling column for `new`;
 * else the group's own, with the columns no group records (a course's or a
 * topic's `updated_at`, bumped with every edit), which go with any of them.
 * @returns {string[]}
 */
export function groupColumns(table, group) {
    const decl = WIRE[table];
    if (!decl) return [];
    return Object.keys(decl).filter(c => travels(decl[c])
        && (group === NEW_LINE || changeGroupOf(table, c) === group || changeGroupOf(table, c) === null));
}

/** The group a column of `table` is changed in; null for one that goes with every group. */
export const columnGroup = (table, column) => changeGroupOf(table, column);

/** A time as the protocol compares them: ISO in UTC, to the millisecond. */
export const isoOf = (ms) => new Date(ms).toISOString();

const KEPT_SQL = `
  CREATE TABLE IF NOT EXISTS sync_kept (
    id INTEGER PRIMARY KEY,
    tbl TEXT NOT NULL,
    row_key TEXT NOT NULL,
    grp TEXT NOT NULL,
    device TEXT,
    reason TEXT NOT NULL,
    detail TEXT,
    kept_at TEXT NOT NULL,
    data TEXT
  );
  CREATE INDEX IF NOT EXISTS sync_kept_row_idx ON sync_kept(tbl, row_key);
`;

/** The kept-versions table, on either side. */
export function ensureKept(db) {
    db.exec(KEPT_SQL);
}

/** The highest number given to an entry, by library, while this process runs. */
const lastKept = new WeakMap();

/**
 * Keep a version this copy gave up: the columns of a row as they were (`data`,
 * wire values), whose they were (`device`) and why (a refusal's reason, or
 * `conflict` for a version a later edit replaced, `gone` for one removed with
 * a row deleted for good elsewhere). An edit time alone is not kept: it says
 * nothing a learner could want back. Nor is a lesson rating: the last tap is
 * the learner's word, and there is no text to choose between.
 *
 * All a round keeps has one `at`, and SQLite gives a freed number out again: a
 * press on an entry already gone would reach the next one kept under both. So
 * no number comes twice while the app runs; the next run's rounds have a later time.
 */
export function keepVersion(db, { table, key, group, device = null, reason, detail = null, at, data }) {
    if (group === 'edited' || table === 'lesson_ratings') return;
    const id = Math.max(lastKept.get(db) ?? 0, cached(db, 'SELECT COALESCE(MAX(id), 0) FROM sync_kept').pluck().get()) + 1;
    lastKept.set(db, id);
    cached(db, `INSERT INTO sync_kept (id, tbl, row_key, grp, device, reason, detail, kept_at, data)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, table, key, group, device, reason, detail == null ? null : String(detail).slice(0, 300), at,
            data == null ? null : JSON.stringify(data));
}

/** Versions this copy kept, newest first. */
export function keptVersions(db, { limit = 200 } = {}) {
    ensureKept(db);
    return db.prepare('SELECT * FROM sync_kept ORDER BY id DESC LIMIT ?').all(limit)
        .map(r => ({ ...r, data: r.data == null ? null : JSON.parse(r.data) }));
}

/** Whether two wire values hold the same thing (JSON columns by their text, as stored). */
export function sameValues(a, b, columns) {
    for (const c of columns) {
        if (JSON.stringify(a?.[c] ?? null) !== JSON.stringify(b?.[c] ?? null)) return false;
    }
    return true;
}
