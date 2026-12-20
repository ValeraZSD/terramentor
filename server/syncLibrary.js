// server/syncLibrary.js — the first connection of a library to a master
// (plan 5.6): what each side holds, a backup before anything is replaced, and
// emptying the side that is not kept.
//
//   - One side empty: no question, the full side is copied to the other row by
//     row through the usual checked path (syncDevice.js).
//   - Both hold a library: the person picks which one to keep. The other is
//     saved whole first (a copy of the library file beside it; stored files
//     are named by their bytes and never removed here, so the copy keeps
//     every file it names), then emptied, and the kept one is copied over.
//     Putting two libraries together is a later step.
//
// "Holds a library" means a live course or a live card: settings alone, or
// rows only in Recently deleted, are no library to keep.
//
// No database import: the gates and a server both hand in their connection.

import { existsSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { NEW_LINE } from './syncTables.js';
import { settingScope } from './settingsSchema.js';
import { quietly, syncIsOn } from './syncChanges.js';
import { forgetFileMarks, namedFiles } from './syncFiles.js';
import { WIRE_TABLES } from './syncWire.js';
import { scrubLibraryCopy } from './secrets.js';

const WIRE_LIST = WIRE_TABLES.map(t => `'${t}'`).join(', ');

/** What a library holds, as a person would count it. */
export function librarySummary(db) {
    const count = (sql) => db.prepare(sql).pluck().get();
    return {
        courses: count('SELECT COUNT(*) FROM projects WHERE deleted_at IS NULL'),
        topics: count('SELECT COUNT(*) FROM nodes WHERE deleted_at IS NULL'),
        cards: count('SELECT COUNT(*) FROM flashcards WHERE deleted_at IS NULL'),
        reviews: count('SELECT COUNT(*) FROM review_log'),
        files: namedFiles(db).size,
    };
}

/** Whether a summary is a library worth keeping (a live course or card). */
export const holdsLibrary = (s) => !!s && (Number(s.courses) > 0 || Number(s.cards) > 0);

export const BACKUP_PREFIX = 'before-sync-';

/** A file name for a backup taken at `now`, safe on every system. */
export const backupName = (now = Date.now()) => `${BACKUP_PREFIX}${new Date(now).toISOString().replace(/[:.]/g, '-')}.db`;

/**
 * Copy the whole library to `file` (VACUUM INTO: a consistent copy while the
 * app runs), with any credential the library file still holds scrubbed from
 * the copy. Older `before-sync-*` copies in the same folder go once this one
 * is whole: only the newest is kept (a nightly backup of the folder would
 * otherwise carry every one).
 */
export function backupLibrary(db, file) {
    if (existsSync(file)) throw new Error(`a backup is already at ${file}`);
    const partial = `${file}.partial`;
    if (existsSync(partial)) unlinkSync(partial);
    db.prepare('VACUUM INTO ?').run(partial);
    const copy = new Database(partial);
    try { scrubLibraryCopy(copy); } finally { copy.close(); }
    // Renamed whole, never left half-written under the real name.
    renameSync(partial, file);
    const dir = dirname(file);
    for (const f of readdirSync(dir)) {
        if (f.startsWith(BACKUP_PREFIX) && f !== basename(file) && /\.db(\.partial)?$/.test(f)) {
            try { unlinkSync(join(dir, f)); } catch { /* an older copy left behind costs space, nothing else */ }
        }
    }
    return file;
}

/**
 * Remove every row that travels, quietly (nothing goes on the change list):
 * courses, topics, cards, history, the library's own settings. What never
 * travels stays (this computer's settings, model set-up, sign-ins, chats until
 * they travel); rows that hang off removed ones go with them by their foreign
 * keys. Stored files stay on disk (the backup names them).
 */
export function emptyLibrary(db) {
    const removeSettings = db.prepare('DELETE FROM settings WHERE key = ?');
    const doIt = () => {
        for (const t of [...WIRE_TABLES].reverse()) {
            if (t === 'settings') {
                for (const k of db.prepare('SELECT key FROM settings').pluck().all()) {
                    if (settingScope(k) === 'library') removeSettings.run(k);
                }
                continue;
            }
            db.prepare(`DELETE FROM "${t}"`).run();
        }
    };
    if (syncIsOn(db)) quietly(db, doIt); else db.transaction(doIt)();
}

/**
 * Forget everything this desktop knew about a master: the numbers rows had
 * there, the rows waiting to be written, the change list of travelling
 * tables, the counts and file marks. The versions kept on this computer stay.
 * The next round starts from nothing: it pulls the whole master, and sends
 * only what is then queued.
 */
export function forgetMaster(db) {
    if (!syncIsOn(db)) return;
    db.transaction(() => {
        db.prepare(`DELETE FROM sync_changes WHERE tbl IN (${WIRE_LIST})`).run();
        db.prepare('DELETE FROM sync_rows').run();
        for (const t of ['sync_inbox', 'sync_counts']) {
            if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)) db.prepare(`DELETE FROM ${t}`).run();
        }
        db.prepare("DELETE FROM sync_meta WHERE name IN ('known', 'master', 'pulled', 'last_round_at')").run();
        forgetFileMarks(db);
    })();
}

/** Lines waiting to go up for travelling tables, a new row counted once. */
export function waitingLines(db) {
    if (!syncIsOn(db)) return 0;
    return db.prepare(`SELECT COUNT(*) FROM sync_changes WHERE tbl IN (${WIRE_LIST})`).pluck().get();
}

/** New rows waiting to go up: the size of a first upload. */
export function waitingNewRows(db) {
    if (!syncIsOn(db)) return 0;
    return db.prepare(`SELECT COUNT(*) FROM sync_changes WHERE grp = '${NEW_LINE}' AND tbl IN (${WIRE_LIST})`).pluck().get();
}
