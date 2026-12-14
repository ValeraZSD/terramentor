// Content-addressed blob store for the project Vault: originals are keyed by
// the SHA-256 of their bytes, which gives dedup, a key that is its own
// checksum, and immutable blobs.
//
// Everything goes through LocalDiskDriver. To move to S3/R2/GCS, implement the
// same surface (put, exists, remove, pathFor, readBuffer, listHashes) and swap
// the exported instance; the DB stores only the hash, so callers stay
// unchanged.

import { createHash } from 'node:crypto';
import { dataPaths } from './paths.js';
import { makePrivateDir, PRIVATE_FILE_MODE, warnIfOpenToOthers } from './privateFiles.js';
import path from 'node:path';
import fs from 'node:fs';


// Every hash is validated against this before it touches the filesystem, so a
// key cannot escape the blob root.
const HASH_RE = /^[a-f0-9]{64}$/;

export function sha256(buffer) {
    return createHash('sha256').update(buffer).digest('hex');
}

class LocalDiskDriver {
    constructor(root) {
        this.root = root;
        // The originals and the card media are the learner's own files:
        // owner-only, the vault folder above them included (privateFiles.js).
        makePrivateDir(this.root);
    }

    // Sharded layout (blobs/ab/abcd…) keeps any single directory small.
    _pathFor(hash) {
        if (!HASH_RE.test(hash)) throw new Error(`Invalid blob hash: ${hash}`);
        return path.join(this.root, hash.slice(0, 2), hash);
    }

    exists(hash) {
        try {
            return fs.existsSync(this._pathFor(hash));
        } catch {
            return false;
        }
    }

    // Idempotent: identical bytes are a no-op returning the same hash.
    put(buffer) {
        const hash = sha256(buffer);
        const dest = this._pathFor(hash);
        if (!fs.existsSync(dest)) {
            makePrivateDir(path.dirname(dest));
            // Temp file then rename, so a crash cannot leave a half-written
            // blob under its final name.
            const tmp = `${dest}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, buffer, { mode: PRIVATE_FILE_MODE });
            fs.renameSync(tmp, dest);
        }
        return { hash, size: buffer.length };
    }

    // Absolute path for streaming (e.g. res.sendFile / fs.createReadStream).
    pathFor(hash) {
        const p = this._pathFor(hash);
        if (!fs.existsSync(p)) throw new Error(`Blob not found: ${hash}`);
        return p;
    }

    readBuffer(hash) {
        return fs.readFileSync(this.pathFor(hash));
    }

    // Callers must first confirm no row still names this hash (`freeVaultBlobs`
    // does).
    remove(hash) {
        try {
            const p = this._pathFor(hash);
            if (fs.existsSync(p)) fs.unlinkSync(p);
            return true;
        } catch {
            return false;
        }
    }

    // Every hash on disk; only a garbage collector needs it, to diff against
    // what the database references.
    listHashes() {
        const out = [];
        let shards = [];
        try { shards = fs.readdirSync(this.root); } catch { return out; }
        for (const shard of shards) {
            if (!/^[a-f0-9]{2}$/.test(shard)) continue;
            let names = [];
            try { names = fs.readdirSync(path.join(this.root, shard)); } catch { continue; }
            for (const name of names) if (HASH_RE.test(name)) out.push(name);
        }
        return out;
    }
}

// Where the blob roots live. `VAULT_ROOT` exists because the Docker image keeps
// its only durable state on the /data volume; unset keeps the native default path.
// Resolved with the database's own location (server/paths.js) so the two never end
// up in different places.
const ROOT = dataPaths().vaultRoot;

export { LocalDiskDriver };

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
