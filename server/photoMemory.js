// What one learner's search found, for the next learner: on a server that runs
// many libraries, each a process of its own, `TERRAMENTOR_PHOTO_MEMORY` names
// one file they all read. Unset (a desktop app, a server for one person) there
// is no such memory and nothing here does anything.
//
// It holds a place's name and the Commons file that showed it, with the file's
// public credit. Nothing says who asked, for which course, or when but for the
// day the licence was read. A name is kept only when the archive's own words for
// the file contain every word of it, so nothing a learner wrote gets in: what is
// kept is already public there.
//
// A remembered file saves the SEARCH, not the check: it is looked up on Commons
// again by its title, so its licence and author are today's, and one that is
// gone is forgotten. It is then chosen and looked at like any other, so a wrong
// line in the file can suggest a free picture, never place one.
//
// It also holds the files an author asked to have removed (server/removedPhotos.js).

import Database from 'better-sqlite3';

/** @typedef {import('better-sqlite3').Database} Database */

const MAX_PER_NAME = 3;
/** One that would not open, or only to read, is tried again this much later: another process may have had it, or its disk was not there yet. */
const RETRY_MS = 60_000;
/** `stmt`: each statement prepared once for its handle. @typedef {(sql: string) => any} Stmt @type {{ path: string, db: any, stmt: Stmt, until: number } | null} */
let opened = null;

/** The shared file, opened once; its `db` is null with none set, or one that cannot be opened. */
function memory() {
    const path = process.env.TERRAMENTOR_PHOTO_MEMORY || '';
    if (opened?.path === path && ((opened.db && !opened.db.readonly) || Date.now() < opened.until)) return opened;
    opened?.db?.close();
    /** @type {any} */
    let db = null;
    if (path) {
        try {
            db = new Database(path);
            db.pragma('journal_mode = WAL');
            db.pragma('busy_timeout = 1000');
            db.exec(`
                CREATE TABLE IF NOT EXISTS known_photos (name TEXT NOT NULL, file TEXT NOT NULL, author TEXT, licence TEXT NOT NULL,
                    licence_url TEXT, source_url TEXT NOT NULL, checked_on TEXT NOT NULL, PRIMARY KEY (name, file)) WITHOUT ROWID;
                CREATE TABLE IF NOT EXISTS removed_photos (file TEXT PRIMARY KEY, removed_on TEXT NOT NULL) WITHOUT ROWID;`);
        } catch (/** @type {any} */ err) {
            console.error('[Photos] the shared memory cannot be written:', err.code || err.message);
            db?.close();
            // One this process may only read still says what was removed.
            try { db = new Database(path, { readonly: true, fileMustExist: true }); } catch { db = null; }
        }
    }
    const prepared = new Map();
    const stmt = (/** @type {string} */ sql) => prepared.get(sql) ?? prepared.set(sql, db.prepare(sql)).get(sql);
    return (opened = { path, db, stmt, until: Date.now() + RETRY_MS });
}
/** A memory that fails is no memory: the search goes on without it. @type {(fn: (stmt: Stmt, db: any) => any, otherwise: any) => any} */
const quietly = (fn, otherwise) => { try { const { db, stmt } = memory(); return db ? fn(stmt, db) : otherwise; } catch { return otherwise; } };
const today = () => new Date().toISOString().slice(0, 10);

/** The files remembered for a name (`nameKey`), newest first. @param {string} name @returns {string[]} */
export const recallPhotos = (name) => quietly((stmt) => stmt(`SELECT file FROM known_photos WHERE name = ?
    AND file NOT IN (SELECT file FROM removed_photos) ORDER BY checked_on DESC, file LIMIT ${MAX_PER_NAME}`).pluck().all(name), []);

/** @param {string} name @param {{ title: string, author?: string | null, licence: { name: string, url?: string | null }, source: string }} c */
export const rememberPhoto = (name, c) => quietly((stmt) => {
    stmt(`INSERT INTO known_photos (name, file, author, licence, licence_url, source_url, checked_on) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (name, file) DO UPDATE SET author = excluded.author, licence = excluded.licence, licence_url = excluded.licence_url,
            source_url = excluded.source_url, checked_on = excluded.checked_on`)
        .run(name, c.title, c.author ?? null, c.licence.name, c.licence.url ?? null, c.source, today());
}, undefined);

/** @param {string} file */
export const forgetPhoto = (file) => quietly((stmt) => { stmt('DELETE FROM known_photos WHERE file = ?').run(file); }, undefined);

/** The files removed on request, on this server. @returns {string[]} */
export const removedHere = () => quietly((stmt) => stmt('SELECT file FROM removed_photos').pluck().all(), []);

/** Removes a file from the memory and keeps it out of every library that reads it. False: no memory. @param {string} file @returns {boolean} */
export const removePhoto = (file) => quietly((stmt, db) => {
    db.transaction(() => {
        stmt('INSERT OR IGNORE INTO removed_photos (file, removed_on) VALUES (?, ?)').run(file, today());
        stmt('DELETE FROM known_photos WHERE file = ?').run(file);
    })();
    return true;
}, false);
