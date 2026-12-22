// server/vaultBlobs.js — when a stored original may be deleted.
//
// The blob store is content-addressed (vaultStorage.js): identical bytes are one
// file, held by every row naming its hash. A blob is deleted only when no row in
// `HOLDERS` names it. Every place that drops such a row frees through here.
import db from './database.js';
import vaultStorage, { mediaStorage } from './vaultStorage.js';

// [table, the column that holds the hash]
const HOLDERS = [
    ['documents', 'file_hash'],
    ['staged_documents', 'file_hash'],
    ['chat_attachments', 'file_hash'],
    // The answer photo (paper.js). The same bytes may also be a document;
    // deleting that row must not take a graded attempt's picture.
    ['paper_attempts', 'image_hash'],
];

let held = null;
function heldStmts() {
    if (!held) held = HOLDERS.map(([table, column]) => db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ? LIMIT 1`));
    return held;
}

/** Does any row still name these bytes? */
export function blobHeld(hash) {
    return heldStmts().some(s => s.get(hash));
}

/** Delete each blob no row names any more. Callers delete their rows FIRST. */
export function freeVaultBlobs(hashes) {
    for (const hash of new Set((hashes || []).filter(Boolean))) {
        if (!blobHeld(hash)) vaultStorage.remove(hash);
    }
}

let mediaHeld = null;
/** The same for the media store: delete each file no course's `media_files` row names. */
export function freeMediaFiles(hashes) {
    mediaHeld ||= db.prepare('SELECT 1 FROM media_files WHERE hash = ? LIMIT 1');
    for (const hash of new Set((hashes || []).filter(Boolean))) {
        if (!mediaHeld.get(hash)) mediaStorage.remove(hash);
    }
}
