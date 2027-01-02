// server/blobStore.js — a content-addressed blob store on the local disk: a
// file is kept under the SHA-256 of its bytes, which gives dedup, a key that
// is its own checksum, and immutable blobs.
//
// No side effects on import: vaultStorage.js makes the app's two stores at
// the data folder; the sync gates make their own in a scratch folder.
//
// A file can also arrive in parts (syncFiles.js): the parts are appended to
// `parts/<hash>` beside the shards, and only bytes that hash to their name are
// moved into place (`adoptPart`), so a cut transfer leaves nothing under a
// final name and resumes from the bytes it already has.

import { createHash } from 'node:crypto';
import { makePrivateDir, PRIVATE_FILE_MODE } from './privateFiles.js';
import path from 'node:path';
import fs from 'node:fs';

// Every hash is validated against this before it touches the filesystem, so a
// key cannot escape the blob root.
const HASH_RE = /^[a-f0-9]{64}$/;

export function sha256(buffer) {
    return createHash('sha256').update(buffer).digest('hex');
}

/** Read `length` bytes at `offset` of a file, fewer at its end. */
function readAt(file, offset, length) {
    const fd = fs.openSync(file, 'r');
    try {
        const buf = Buffer.allocUnsafe(length);
        const n = fs.readSync(fd, buf, 0, length, offset);
        return n === length ? buf : buf.subarray(0, n);
    } finally {
        fs.closeSync(fd);
    }
}

const sizeOf = (file) => {
    try { return fs.statSync(file).size; } catch { return null; }
};

/**
 * How long a file put with `rowLater` is held for its row: past an import's
 * preview (ankiImport.js STAGING_TTL_MS, 30 minutes) and any grading.
 */
export const ROW_LATER_MS = 60 * 60_000;

export class LocalDiskDriver {
    constructor(root) {
        this.root = root;
        /** @type {Map<string, { at: number, n: number }>} files put for a row that comes later -> when last, and by how many */
        this.rowLater = new Map();
        // The originals and the card media are the learner's own files:
        // owner-only, the vault folder above them included (privateFiles.js).
        makePrivateDir(this.root);
    }

    // Sharded layout (blobs/ab/abcd…) keeps any single directory small.
    _pathFor(hash) {
        if (!HASH_RE.test(hash)) throw new Error(`Invalid blob hash: ${hash}`);
        return path.join(this.root, hash.slice(0, 2), hash);
    }

    // Not a shard (two hex characters), so `listHashes` never sees a part.
    _partFor(hash) {
        if (!HASH_RE.test(hash)) throw new Error(`Invalid blob hash: ${hash}`);
        return path.join(this.root, 'parts', hash);
    }

    exists(hash) {
        try {
            return fs.existsSync(this._pathFor(hash));
        } catch {
            return false;
        }
    }

    // Idempotent: identical bytes are a no-op returning the same hash. A file of
    // another length under that name was cut short (a power cut, a bad disk)
    // and is written again.
    // `rowLater`: the row that names the file is written after an await, so
    // until then a clean-up must not take the file for one nobody names
    // (syncFreed.js). In memory: a restart ends the work it waits for too.
    put(buffer, { rowLater = false } = {}) {
        const hash = sha256(buffer);
        if (rowLater) this._holdForRow(hash);
        const dest = this._pathFor(hash);
        if (sizeOf(dest) !== buffer.length) {
            makePrivateDir(path.dirname(dest));
            // Temp file then rename, so a crash cannot leave a half-written
            // blob under its final name.
            const tmp = `${dest}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, buffer, { mode: PRIVATE_FILE_MODE });
            fs.renameSync(tmp, dest);
        }
        return { hash, size: buffer.length };
    }

    _holdForRow(hash, now = Date.now()) {
        for (const [h, { at }] of this.rowLater) {
            if (now - at <= ROW_LATER_MS) break; // oldest first
            this.rowLater.delete(h);
        }
        const n = (this.rowLater.get(hash)?.n ?? 0) + 1;
        this.rowLater.delete(hash); // to the end: the newest
        this.rowLater.set(hash, { at: now, n });
    }

    /** One of those who put this file for a later row is done: its row is written, or never will be. */
    rowSettled(hash) {
        const held = this.rowLater.get(hash);
        if (held && --held.n <= 0) this.rowLater.delete(hash);
    }

    /** Was this file put for a row that may still come? */
    awaitsRow(hash, now = Date.now()) {
        const at = this.rowLater.get(hash)?.at;
        return at != null && now - at <= ROW_LATER_MS;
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

    /** Bytes of a stored file, or null when there is none. */
    size(hash) {
        return sizeOf(this._pathFor(hash));
    }

    /** Up to `length` bytes of a stored file from `offset`. */
    readRange(hash, offset, length) {
        return readAt(this.pathFor(hash), offset, length);
    }

    /** Bytes of a file still arriving; 0 when none has. */
    partSize(hash) {
        return sizeOf(this._partFor(hash)) ?? 0;
    }

    appendPart(hash, buffer) {
        const p = this._partFor(hash);
        makePrivateDir(path.dirname(p));
        fs.appendFileSync(p, buffer, { mode: PRIVATE_FILE_MODE });
    }

    readPartRange(hash, offset, length) {
        return readAt(this._partFor(hash), offset, length);
    }

    /** Move a whole, checked part under its name. False: the part is gone (another program took it), nothing was stored. */
    adoptPart(hash) {
        const size = sizeOf(this._partFor(hash));
        if (size === null) return false;
        const dest = this._pathFor(hash);
        makePrivateDir(path.dirname(dest));
        if (sizeOf(dest) === size) this.dropPart(hash);
        else fs.renameSync(this._partFor(hash), dest);
        return true;
    }

    dropPart(hash) {
        try { fs.rmSync(this._partFor(hash), { force: true }); } catch { /* gone already */ }
    }

    /** Remove parts no transfer has added to for `maxAgeMs`. */
    dropStaleParts(maxAgeMs, now = Date.now()) {
        const dir = path.join(this.root, 'parts');
        let names = [];
        try { names = fs.readdirSync(dir); } catch { return 0; }
        let dropped = 0;
        for (const name of names) {
            if (!HASH_RE.test(name)) continue;
            try {
                if (now - fs.statSync(path.join(dir, name)).mtimeMs > maxAgeMs) { this.dropPart(name); dropped++; }
            } catch { /* raced with its own adopt */ }
        }
        return dropped;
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
