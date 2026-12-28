// server/vaultBlobs.js — when a stored original may be deleted.
//
// The blob store is content-addressed (vaultStorage.js): identical bytes are one
// file, held by every row naming its hash. A blob is deleted only when no row
// (storedFiles.js `FILE_ROWS`) names it. Every place that drops such a row frees through here.
import db from './database.js';
import vaultStorage, { mediaStorage } from './vaultStorage.js';
import { fileNamed } from './storedFiles.js';
import { forgetReadings } from './pageReadings.js';

/** Does any row still name these bytes? */
export function blobHeld(hash) {
    return fileNamed(db, 'vault', hash);
}

/** Delete each blob no row names any more, and what its scanned pages were read as. Callers delete their rows FIRST. */
export function freeVaultBlobs(hashes) {
    for (const hash of new Set((hashes || []).filter(Boolean))) {
        if (blobHeld(hash)) continue;
        vaultStorage.remove(hash);
        forgetReadings(hash);
    }
}

/** The same for the media store: card media and topics' photos. */
export function freeMediaFiles(hashes) {
    for (const hash of new Set((hashes || []).filter(Boolean))) {
        if (!fileNamed(db, 'media', hash)) mediaStorage.remove(hash);
    }
}
