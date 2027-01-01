// Which of this app's own files have already been hashed, and what the hash was.
//
// An update keeps every file that did not change, and it may keep a file only
// if what is on the disk really is that file. Hashing all of them again for
// each update is a read of the whole app, thousands of files: most of the time
// an update took. So a file that was hashed once is recognised by what the file
// system says of it, the way git knows which files of a checkout to read again.
//
// A record is the file's identity (volume and file id), its size, its
// modification time and its SHA-256. By identity, not by path: an update swaps
// folders by renaming them and keeps unchanged files as hard links, and both
// leave all of it as it was, so what one update checked the next one knows. A
// file that was edited, replaced or restored differs in at least one of them
// and is read again.
//
// A file modified less than SETTLED_MS before it was looked at is never
// recorded: a second write inside the same tick of the file system's clock
// would leave the time as it was (FAT counts in 2 second steps).
//
// The record lives in `<app>/.update/`, inside the folder it is about: whoever
// can write it can already write the app. It decides only what is read again
// while an update is staged. The updater does not read it (desktop/updater.js).

import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

const SCHEMA = 1;
const SETTLED_MS = 2_000;

/** @param {import('node:fs').BigIntStats} st */
const idOf = (st) => (st.ino === 0n ? null : `${st.dev}:${st.ino}`);

/**
 * The records in `file`, or none. Every `st` here is a `stat` with `bigint: true`.
 * @param {string} file
 */
export function openCheckedFiles(file) {
    /** @type {Map<string, string[]>} */
    let known = new Map();
    const used = new Set();
    try {
        const saved = JSON.parse(readFileSync(file, 'utf8'));
        if (saved.schema === SCHEMA) known = new Map(Object.entries(saved.files));
    } catch { /* none yet, or unreadable: everything is hashed once more */ }

    return {
        /** Whether the file `st` describes is known to have this hash.
         *  @param {import('node:fs').BigIntStats} st
         *  @param {string} sha256 */
        has(st, sha256) {
            const id = idOf(st);
            const r = id && known.get(id);
            const same = !!r && r[0] === String(st.size) && r[1] === String(st.mtimeNs) && r[2] === sha256;
            if (same) used.add(id);
            return same;
        },
        /** `st` was taken BEFORE the file was read: a write during the read then
         *  shows as a newer time. `looked` is when it was taken, or earlier: reading
         *  may take longer than SETTLED_MS, and a write in that time counts too.
         *  @param {import('node:fs').BigIntStats} st
         *  @param {string} sha256
         *  @param {number} looked */
        add(st, sha256, looked) {
            const id = idOf(st);
            if (!id) return;
            if (st.mtimeNs > BigInt(looked - SETTLED_MS) * 1_000_000n) { known.delete(id); return; }
            known.set(id, [String(st.size), String(st.mtimeNs), sha256]);
            used.add(id);
        },
        get size() { return known.size; },
        /** Written beside and renamed, so a cut leaves the old records whole.
         *  Once far more is recorded than one app holds, what this run did not
         *  meet (files of versions long gone) is left out. Never throws: without
         *  it the next update only takes longer. */
        save({ expected = Infinity } = {}) {
            const files = known.size > expected * 3 ? [...known].filter(([id]) => used.has(id)) : [...known];
            const part = `${file}.part`;
            try {
                writeFileSync(part, JSON.stringify({ schema: SCHEMA, files: Object.fromEntries(files) }));
                renameSync(part, file);
            } catch { try { rmSync(part, { force: true }); } catch { /* not a file of ours */ } }
        },
    };
}
