// server/syncFreed.js — the stored files of rows a sync removed.
//
// A removal made on this copy frees its files where it is made (softDelete.js
// `purge`). One that arrives through sync removes rows only, inside the sync's
// own transaction, and a file cannot be taken back once deleted: so the
// transaction writes down which files its rows no longer name (`sync_unnamed`,
// `notingUnnamed`), and they are deleted after it, when nothing needs them
// (`freeUnnamed`).
//
// Only a file this library itself stopped naming is ever looked at. A library
// that is empty, or the wrong one beside a full store, has nothing written
// down and frees nothing; nor has one that was emptied to be replaced.
//
// A file written down waits while something still needs it:
//   - a row names it, travelling or not (a chat's attachment, a source not yet
//     added), one in Recently deleted included: it is struck off, and written
//     down again when that row goes;
//   - it was put here for a row that comes later (blobStore.js `awaitsRow`);
//   - the library saved before a sync replaced it names it (syncLibrary.js
//     `savedLibraryReader`), or such a copy cannot be read to say;
//   - on a computer, a row still in its inbox names it, or a version kept on
//     this computer, which the person can still open.
//
// No database import: the gates and a server both hand in their connection
// and the stores.

import { cached } from './syncWire.js';
import { FILE_HOLDERS, fileNamed, namedFiles } from './storedFiles.js';

const UNNAMED_SQL = `
  CREATE TABLE IF NOT EXISTS sync_unnamed (
    store TEXT NOT NULL,
    hash TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (store, hash)
  ) WITHOUT ROWID;
`;

export function ensureUnnamed(db) {
    db.exec(UNNAMED_SQL);
}

/** How long one go at deleting files may keep the app. */
const FREE_MS = 200;

const hasTable = (db, name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);

/** Whether rows of this table name stored files. */
export const namesFiles = (table) => FILE_HOLDERS.some(h => h.table === table);

/**
 * Run `fn`, which writes or removes rows, and write down each file that rows
 * named before it and none names after. In the caller's transaction, so a
 * write that is undone writes nothing down.
 */
export function notingUnnamed(db, now, fn) {
    const before = namedFiles(db);
    const out = fn();
    if (!before.size) return out;
    const after = namedFiles(db);
    const at = new Date(now).toISOString();
    for (const [k, f] of before) {
        if (!after.has(k)) cached(db, 'INSERT INTO sync_unnamed (store, hash, at) VALUES (?, ?, ?) ON CONFLICT (store, hash) DO NOTHING').run(f.store, f.hash, at);
    }
    return out;
}

/** The files written down, oldest first. */
export function unnamedFiles(db) {
    return hasTable(db, 'sync_unnamed') ? cached(db, 'SELECT store, hash FROM sync_unnamed ORDER BY at, store, hash').all() : [];
}

/** Every file name (a SHA-256) in a computer's inbox and its kept versions. */
function namedInRounds(db) {
    const names = new Set();
    for (const [table, column] of [['sync_inbox', 'body'], ['sync_kept', 'data']]) {
        if (!hasTable(db, table)) continue;
        for (const text of db.prepare(`SELECT ${column} FROM ${table} WHERE ${column} IS NOT NULL`).pluck().iterate()) {
            for (const [hash] of String(text).matchAll(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g)) names.add(hash);
        }
    }
    return names;
}

/**
 * Delete the written-down files nothing needs any more, with what an upload
 * left of them. Returns `{ files, bytes, waiting, left }`: how many went, their
 * size, how many stay written down because something needs them, and those not
 * looked at yet. A file the disk will not let go of (open in another program)
 * stays for the next time.
 *
 * One go lasts about FREE_MS: deleting a large course's files takes a disk
 * seconds (12,000 took 12 s on Windows), and the app answers nobody meanwhile.
 * The caller goes on with `left` (`files`) after a turn; each file is judged
 * when it is about to go, so what happened between two goes counts.
 *
 * `saved` answers which of the files it is given the saved libraries name; it
 * is asked only when a file would otherwise go, since it may read each of them
 * (syncLibrary.js `savedLibraryReader`), and that time is not the go's. `rounds: false` leaves out
 * the inbox and the kept versions: on the site nobody can open a kept version,
 * so a file it held would take room nobody could ever make. `files`: these
 * instead of the whole list (the rest of an earlier go, or the list read
 * before its table went with the rest of sync).
 * @param {import('better-sqlite3').Database} db
 * @param {{ vault: object, media: object }} stores
 * @param {{ saved?: (files: { store: string, hash: string }[]) => { vault: Set<string>, media: Set<string>, unreadable: number }, rounds?: boolean, now?: number, files?: { store: string, hash: string }[] | null, forMs?: number }} opts
 */
export function freeUnnamed(db, stores, { saved = null, rounds = true, now = Date.now(), files = null, forMs = FREE_MS } = {}) {
    const tally = { files: 0, bytes: 0, waiting: 0, left: [] };
    const list = files ?? unnamedFiles(db);
    if (!list.length) return tally;
    let until = performance.now() + forMs;
    const strike = !hasTable(db, 'sync_unnamed') ? () => {} : (f) => cached(db, 'DELETE FROM sync_unnamed WHERE store = ? AND hash = ?').run(f.store, f.hash);
    let inRounds = null, inSaved = null;
    for (const [i, f] of list.entries()) {
        if (i && performance.now() > until) { tally.left = list.slice(i); break; }
        const store = stores[f.store];
        if (fileNamed(db, f.store, f.hash)) { strike(f); continue; }
        if (rounds) inRounds ??= namedInRounds(db);
        const needed = store.awaitsRow?.(f.hash, now) || inRounds?.has(f.hash);
        // What its scanned pages said is this library's own: a saved one has its copy.
        if (!needed && f.store === 'vault') cached(db, 'DELETE FROM page_readings WHERE file_hash = ?').run(f.hash);
        if (!needed && saved && !inSaved) {
            const asked = performance.now();
            inSaved = saved(list.slice(i));
            until += performance.now() - asked;
        }
        if (needed || inSaved?.unreadable || inSaved?.[f.store].has(f.hash)) { tally.waiting++; continue; }
        const size = store.size(f.hash);
        store.dropPart(f.hash);
        if (!store.remove(f.hash)) { tally.waiting++; continue; }
        strike(f);
        if (size != null) { tally.files++; tally.bytes += size; }
    }
    return tally;
}
