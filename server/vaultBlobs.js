// server/vaultBlobs.js — when a stored original may be deleted.
//
// The blob store is content-addressed (vaultStorage.js): identical bytes are one
// file, held by every row naming its hash. A blob is deleted only when no row
// (storedFiles.js `FILE_ROWS`) names it, here or in a library saved before a sync
// (syncLibrary.js). Every place that drops such a row frees through here.
import { dirname } from 'node:path';
import db, { DB_PATH } from './database.js';
import vaultStorage, { mediaStorage } from './vaultStorage.js';
import { fileNamed } from './storedFiles.js';
import { forgetReadings } from './pageReadings.js';
import { savedLibraryReader } from './syncLibrary.js';

const savedNames = savedLibraryReader(dirname(DB_PATH));
const STORES = { vault: vaultStorage, media: mediaStorage };
/** Originals whose last row went while something was about to name them again (`rowsSettled`). */
const waiting = new Set();

function free(store, hashes) {
    const going = [...new Set((hashes || []).filter(Boolean))].filter(hash => !fileNamed(db, store, hash));
    if (!going.length) return;
    // Readings are this library's own rows: a saved library has its own.
    if (store === 'vault') going.forEach(forgetReadings);
    const saved = savedNames(going.map(hash => ({ store, hash })));
    // One that cannot be read may name any of them.
    if (saved.unreadable) return;
    for (const hash of going) if (!saved[store].has(hash)) STORES[store].remove(hash);
}

/**
 * Delete each blob no row names any more, and what its scanned pages were read as. Callers delete their rows FIRST.
 * One an import or a photo being marked is about to name (blobStore.js `awaitsRow`) waits for `rowsSettled`.
 */
export function freeVaultBlobs(hashes) {
    const held = (hash) => !!hash && vaultStorage.awaitsRow(hash);
    free('vault', (hashes || []).filter(hash => !held(hash)));
    for (const hash of (hashes || []).filter(held)) waiting.add(hash);
}

/**
 * The work that put these originals for a later row (`rowLater`) has ended, one
 * entry a put. What was to be deleted meanwhile, and `fresh`, the files it wrote
 * and names nowhere, go now unless a row names them.
 */
export function rowsSettled(hashes, fresh = []) {
    for (const hash of hashes) vaultStorage.rowSettled(hash);
    freeVaultBlobs([...fresh, ...hashes.filter(hash => waiting.delete(hash))]);
}

/** The same for the media store: card media and topics' photos. */
export const freeMediaFiles = (hashes) => free('media', hashes);
