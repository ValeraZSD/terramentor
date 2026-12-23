// server/syncLibrary.js — the first connection of a library to a master
// (plan 5.6): what each side holds, a backup before anything is replaced, and
// emptying the side that is not kept.
//
//   - One side empty: no question, the full side is copied to the other row by
//     row through the usual checked path (syncDevice.js).
//   - Both hold a library: the person picks which one to keep. The other is
//     saved whole first (a copy of the library file beside it; stored files
//     are named by their bytes and never removed here, so the copy keeps
//     every file it names). On the master it is then emptied and the kept one
//     sent up; on this computer it stays until the whole of the account's is
//     here, and the two change places in one transaction (syncDevice.js
//     `replaceRound`). Putting two libraries together is a later step.
//
// "Holds a library" means a live course or a live card: settings alone, or
// rows only in Recently deleted, are no library to keep.
//
// No database import: the gates and a server both hand in their connection.

import { existsSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { NEW_LINE } from './syncTables.js';
import { settingTravels } from './extension.js';
import { quietly, syncIsOn } from './syncChanges.js';
import { forgetFileMarks } from './syncFiles.js';
import { FILE_ROWS, keyOf, namedFiles } from './storedFiles.js';
import { WIRE_TABLES } from './syncWire.js';
import { isMaster } from './syncMaster.js';
import { scrubLibraryCopy } from './secrets.js';

const WIRE_LIST = WIRE_TABLES.map(t => `'${t}'`).join(', ');

/** What a library holds, as a person would count it. */
export function librarySummary(db) {
    const count = (sql) => db.prepare(sql).pluck().get();
    return {
        courses: count('SELECT COUNT(*) FROM live_projects'),
        topics: count('SELECT COUNT(*) FROM live_nodes'),
        cards: count('SELECT COUNT(*) FROM live_flashcards'),
        reviews: count('SELECT COUNT(*) FROM review_log'),
        files: namedFiles(db).size,
    };
}

/** Whether a summary is a library worth keeping (a live course or card). */
export const holdsLibrary = (s) => !!s && (Number(s.courses) > 0 || Number(s.cards) > 0);

/** The same, read from the library; one that cannot be read holds nothing that is known. */
function holdsSomething(db) {
    try { return holdsLibrary(librarySummary(db)); } catch { return false; }
}

export const BACKUP_PREFIX = 'before-sync-';

/** A file name for a backup taken at `now`, safe on every system. */
export const backupName = (now = Date.now()) => `${BACKUP_PREFIX}${new Date(now).toISOString().replace(/[:.]/g, '-')}.db`;

/** How many of them a folder keeps, as many as the copies before a migration (database.js). */
export const KEEP_BACKUPS = 3;

/** Exactly the names `backupName` makes (and their half-written copies), nothing else in the folder. */
const BACKUP_FILE = /^before-sync-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.db(\.partial)?$/;

/**
 * Copy the whole library to `file` (VACUUM INTO: a consistent copy while the
 * app runs), with any credential the library file still holds scrubbed from
 * the copy, and return what to do with it once the replace it was taken for
 * has ended:
 *   `keep()`: older backups in the same folder go, all but the newest three;
 *     a library with nothing in it pushes none out, since the copy it would
 *     remove may be the only full one.
 *   `drop()`: the replace did not happen, the library is still here, and this
 *     copy goes. Kept, a replace tried again and again would push the older
 *     copies out with copies of one library.
 * Only files named as `backupName` names them are ever removed, and never the
 * library itself, whatever it is called.
 *
 * A computer's copy knows no server: put back as the library, it is asked
 * about like any library that connects, where a copy that still said "the
 * account's takes my place" would be replaced again at the next round. A
 * server's copy keeps its log, which is how computers find an older one there.
 */
export function takeBackup(db, file) {
    if (existsSync(file)) throw new Error(`a backup is already at ${file}`);
    const partial = `${file}.partial`;
    if (existsSync(partial)) unlinkSync(partial);
    const full = holdsSomething(db);
    try {
        db.prepare('VACUUM INTO ?').run(partial);
        const copy = new Database(partial);
        try {
            if (!isMaster(copy)) forgetMaster(copy);
            scrubLibraryCopy(copy);
        } finally { copy.close(); }
        // Renamed whole, never left half-written under the real name.
        renameSync(partial, file);
    } catch (err) {
        remove(partial);
        throw err;
    }
    const library = db.name ? resolve(db.name) : null;
    return {
        file,
        keep() {
            const dir = dirname(file);
            let names = [];
            try { names = readdirSync(dir); } catch { return; }
            const ours = names.filter(f => BACKUP_FILE.test(f) && resolve(join(dir, f)) !== library).sort().reverse();
            // The names sort by their time.
            const whole = ours.filter(f => !f.endsWith('.partial') && f !== basename(file));
            const old = full ? whole.slice(KEEP_BACKUPS - 1) : [];
            for (const f of [...ours.filter(f => f.endsWith('.partial')), ...old]) remove(join(dir, f));
        },
        drop() { remove(file); },
    };
}

/** A copy left behind costs space, nothing else. */
function remove(file) {
    try { unlinkSync(file); } catch { /* gone already, or held open */ }
}

/** What the library's rows take, in bytes: room its file holds from rows since removed is free again. */
export function libraryBytes(db) {
    const of = (name) => Number(db.pragma(name, { simple: true }));
    return (of('page_count') - of('freelist_count')) * of('page_size');
}

/**
 * The stored files the backups in `dir` name, by store: a library put back
 * from one has its originals, pictures and sounds. `unreadable` counts the
 * backups that could not be read to say.
 */
export function savedLibraryFiles(dir) {
    const out = { vault: new Set(), media: new Set(), unreadable: 0 };
    let names = [];
    try { names = readdirSync(dir); } catch (err) { if (err?.code !== 'ENOENT') out.unreadable++; return out; }
    for (const f of names) {
        if (!BACKUP_FILE.test(f) || f.endsWith('.partial')) continue;
        let copy = null;
        let whole = true;
        try {
            copy = new Database(join(dir, f), { readonly: true, fileMustExist: true, timeout: 500 });
            copy.prepare('SELECT 1 FROM sqlite_master').get(); // one held by another program fails here, once
            for (const [store, rows] of Object.entries(FILE_ROWS)) {
                for (const [table, column] of rows) {
                    // Each on its own: a damaged table hides its own names only.
                    try {
                        if (!copy.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, column)) continue;
                        for (const h of copy.prepare(`SELECT DISTINCT ${column} FROM ${table} WHERE ${column} IS NOT NULL`).pluck().iterate()) out[store].add(h); /* with deleted */
                    } catch { whole = false; }
                }
            }
        } catch { whole = false; } finally { copy?.close(); }
        if (!whole) out.unreadable++;
    }
    return out;
}

/** How long a backup that could not be read is taken at its word: it may only have been held open. */
const UNREADABLE_MS = 60_000;

/**
 * `savedLibraryFiles` for a caller that asks again and again about a few
 * files: reading the backups of a large library takes a second, and they never
 * change once written. Returns `(files) => { vault, media, unreadable }`, true
 * for the files asked about only. The backups are read again when one came,
 * went or changed, when a file is asked about for the first time, and a minute
 * after one could not be read. Only the answers are remembered, never all the
 * names.
 */
export function savedLibraryReader(dir, { read = savedLibraryFiles, clock = () => performance.now() } = {}) {
    let last = null;
    const signature = () => {
        try {
            return readdirSync(dir).filter(f => BACKUP_FILE.test(f) && !f.endsWith('.partial')).sort()
                .map(f => { const { size, mtimeMs } = statSync(join(dir, f)); return `${f} ${size} ${mtimeMs}`; }).join('\n');
        } catch { return null; } // one went meanwhile, or the folder cannot be listed: nothing to remember by
    };
    return (files) => {
        const sig = signature();
        const known = last && sig !== null && last.sig === sig && files.every(f => last.asked.has(keyOf(f.store, f.hash)))
            && !(last.unreadable && clock() - last.at > UNREADABLE_MS);
        if (!known) {
            const all = read(dir);
            last = { sig, at: clock(), asked: new Set(), vault: new Set(), media: new Set(), unreadable: all.unreadable };
            for (const { store, hash } of files) {
                last.asked.add(keyOf(store, hash));
                if (all[store].has(hash)) last[store].add(hash);
            }
        }
        return last;
    };
}

/**
 * The media files the backups in `dir` name: the orphan sweep (ankiImport.js
 * `sweepOrphanMedia`) keeps them. A backup that cannot be read names
 * none, one read in part what could be read.
 */
export function backupMediaHashes(dir) {
    return savedLibraryFiles(dir).media;
}

/**
 * Remove every row that travels, quietly (nothing goes on the change list):
 * courses, topics, cards, history, the library's own settings. What never
 * travels stays (this computer's settings, those the deployment keeps to itself, model set-up, sign-ins, chats until
 * they travel); rows that hang off removed ones go with them by their foreign
 * keys. Stored files stay on disk (the backup names them).
 */
export function emptyLibrary(db) {
    const removeSetting = db.prepare('DELETE FROM settings WHERE key = ?');
    const settingKeys = db.prepare('SELECT key FROM settings').pluck();
    const removeAll = new Map(WIRE_TABLES.filter(t => t !== 'settings').map(t => [t, db.prepare(`DELETE FROM "${t}"`)]));
    const doIt = () => {
        for (const t of [...WIRE_TABLES].reverse()) {
            if (t === 'settings') {
                for (const k of settingKeys.all()) {
                    if (settingTravels(k)) removeSetting.run(k);
                }
                continue;
            }
            removeAll.get(t).run();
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
    const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
    db.transaction(() => {
        db.prepare(`DELETE FROM sync_changes WHERE tbl IN (${WIRE_LIST})`).run();
        db.prepare('DELETE FROM sync_rows').run();
        // Two fixed names: each statement is made once, where its table exists.
        if (hasTable.get('sync_inbox')) db.prepare('DELETE FROM sync_inbox').run();
        if (hasTable.get('sync_counts')) db.prepare('DELETE FROM sync_counts').run();
        db.prepare("DELETE FROM sync_meta WHERE name IN ('known', 'master', 'pulled', 'last_round_at', 'first_copy', 'first_total')").run();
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
