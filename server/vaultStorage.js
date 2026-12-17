// Content-addressed blob store for the project Vault: originals are keyed by
// the SHA-256 of their bytes, which gives dedup, a key that is its own
// checksum, and immutable blobs.
//
// Everything goes through LocalDiskDriver (blobStore.js). To move to S3/R2/GCS, implement the
// same surface (put, exists, remove, pathFor, readBuffer, listHashes) and swap
// the exported instance; the DB stores only the hash, so callers stay
// unchanged.

import { dataPaths } from './paths.js';
import { warnIfOpenToOthers } from './privateFiles.js';
import { LocalDiskDriver, sha256 } from './blobStore.js';
import path from 'node:path';

// Where the blob roots live. `VAULT_ROOT` exists because the Docker image keeps
// its only durable state on the /data volume; unset keeps the native default path.
// Resolved with the database's own location (server/paths.js) so the two never end
// up in different places.
const ROOT = dataPaths().vaultRoot;

export { LocalDiskDriver, sha256 };

// A vault folder open to other accounts is warned about at start-up, never
// changed (privateFiles.js).
warnIfOpenToOthers(ROOT, 'The vault folder');

const vaultStorage = new LocalDiskDriver(path.join(ROOT, 'blobs'));

/**
 * A second store, for card media. Separate root on purpose: the stores answer to
 * different tables (`documents.file_hash` vs `media_files.hash`), and a shared
 * root would make every sweep know every consumer.
 */
export const mediaStorage = new LocalDiskDriver(path.join(ROOT, 'media'));

export default vaultStorage;
