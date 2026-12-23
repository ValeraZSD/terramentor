// server/storedFiles.js — every column that names a stored file, by store: the
// originals (`vault`) and the card media (`media`), each kept under the
// SHA-256 of its bytes (blobStore.js). A file is deleted only when no row here
// names it. tools/sync-freed-gates.mjs reads the schema and fails when a new
// column with "hash" in its name is missing: name one that holds a file so.
//
// No database import: the sync modules hand in their connection.

import { WIRE_TABLES, cached } from './syncWire.js';

/** A file's name: the SHA-256 of its bytes. */
export const HASH = /^[0-9a-f]{64}$/;
export const keyOf = (store, hash) => `${store}\u0000${hash}`;

/** store -> [table, the column that holds the hash] */
export const FILE_ROWS = Object.freeze({
    vault: [
        ['documents', 'file_hash'],
        ['staged_documents', 'file_hash'],
        ['chat_attachments', 'file_hash'],
        // A photo the assistant placed in an answer (chatPhotos.js).
        ['chat_photos', 'file_hash'],
        // The answer photo (paper.js). The same bytes may also be a document;
        // deleting that row must not take a graded attempt's picture.
        ['paper_attempts', 'image_hash'],
    ],
    media: [
        ['media_files', 'hash'],
        // A topic's photo (topicPhotos.js); its media_files row can go first.
        ['node_photos', 'hash'],
    ],
});

/**
 * Those whose rows travel between copies. Chats' attachments join with the
 * chats (syncWire.js LATER_TABLES).
 */
export const FILE_HOLDERS = Object.freeze(Object.entries(FILE_ROWS)
    .flatMap(([store, rows]) => rows.map(([table, column]) => ({ table, column, store })))
    .filter(h => WIRE_TABLES.includes(h.table)));

/** Every file this copy's travelling rows name, deleted rows' too (a Restore needs it). */
export function namedFiles(db) {
    const out = new Map();
    for (const { table, column, store } of FILE_HOLDERS) {
        for (const hash of cached(db, `SELECT DISTINCT ${column} FROM ${table} WHERE ${column} IS NOT NULL`).pluck().iterate()) { /* with deleted */
            if (typeof hash === 'string' && HASH.test(hash)) out.set(keyOf(store, hash), { store, hash });
        }
    }
    return out;
}

/** Does any row name this file, travelling or not, one in Recently deleted included? */
export function fileNamed(db, store, hash) {
    return FILE_ROWS[store].some(([table, column]) => cached(db, `SELECT 1 FROM ${table} WHERE ${column} = ? LIMIT 1`).get(hash)); /* with deleted */
}
