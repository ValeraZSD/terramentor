// server/ankiMedia.js — pulls an .apkg's images and audio into the
// content-addressed store.
//
// The media index has two formats:
//   * Legacy (.apkg v1/v2): the zip entry `media` is JSON mapping numbered zip
//     entries to filenames. The entries are stored uncompressed.
//   * Current (v3, `collection.anki21b`): `media` is a zstd-compressed protobuf
//     and every numbered entry is zstd-compressed individually.
//
// The protobuf is `MediaEntries { repeated MediaEntry entries = 1 }` with
// `MediaEntry { string name = 1; uint32 size = 2; bytes sha1 = 3; }`. The Nth
// entry describes the zip file named `N`. It is decoded by hand and only `name`
// is read.
//
// Trust: an .apkg is a zip from the internet, so everything is bounded.
//   * The declared filename is used only for display. Blobs are stored under the
//     SHA-256 of their own bytes (`mediaStorage`).
//   * The type is decided by sniffing magic bytes, never by the extension.
//   * Anything not a recognised image or audio format is dropped and counted.
//   * Per-file and per-deck caps bound what one import writes.

import { zstdDecompressSync } from './zstd.js';
import { readZipEntry } from './extract.js';
import { keepFile } from './storageRoom.js';
import { freeMediaFiles } from './vaultBlobs.js';
import { sniffMediaType } from './fileKinds.js';
import { shownSize } from './imageHeader.js';

/**
 * One file bigger than this is skipped. Also the ceiling every media entry is
 * inflated under: a cap checked on an already-decompressed buffer comes after
 * the memory is spent.
 */
export const MAX_MEDIA_BYTES = 40 * 1024 * 1024;
/** Total written by one import. A deck is content, not a backup target. */
export const MAX_MEDIA_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
/**
 * Cap on the media INDEX (the list of filenames, not the files).
 */
export const MAX_MEDIA_INDEX_BYTES = 32 * 1024 * 1024;

export const MEDIA_SKIP_REASONS = {
    UNSUPPORTED: 'not an image or audio file',
    TOO_LARGE: 'larger than the per-file limit',
    UNREADABLE: 'could not be decompressed',
    BUDGET: 'the deck exceeded the total media limit',
};

// The type is decided from the bytes (fileKinds.js), never the extension.
export { sniffMediaType } from './fileKinds.js';

function varint(buf, pos) {
    let result = 0, shift = 0;
    while (pos < buf.length) {
        const byte = buf[pos++];
        result += (byte & 0x7f) * 2 ** shift;
        if ((byte & 0x80) === 0) return [result, pos];
        shift += 7;
        if (shift > 56) break;              // absurd — treat as corrupt
    }
    throw new Error('truncated varint');
}

function skipField(buf, pos, wire) {
    if (wire === 0) return varint(buf, pos)[1];
    if (wire === 1) return pos + 8;
    if (wire === 5) return pos + 4;
    if (wire === 2) { const [len, p] = varint(buf, pos); return p + len; }
    throw new Error(`unsupported wire type ${wire}`);
}

/**
 * The `name` of every `MediaEntry`, in order: index N is the zip entry named
 * "N". Other fields are skipped by wire type.
 */
export function decodeMediaEntries(buf) {
    const names = [];
    let pos = 0;
    while (pos < buf.length) {
        const [tag, afterTag] = varint(buf, pos);
        const field = tag >> 3, wire = tag & 7;
        if (field !== 1 || wire !== 2) { pos = skipField(buf, afterTag, wire); continue; }
        const [len, afterLen] = varint(buf, afterTag);
        const entry = buf.slice(afterLen, afterLen + len);
        pos = afterLen + len;

        let p = 0, name = '';
        while (p < entry.length) {
            const [t, at] = varint(entry, p);
            const f = t >> 3, w = t & 7;
            if (f === 1 && w === 2) {
                const [l, al] = varint(entry, at);
                name = entry.slice(al, al + l).toString('utf8');
                p = al + l;
            } else {
                p = skipField(entry, at, w);
            }
        }
        names.push(name);
    }
    return names;
}

/**
 * Filename → zip entry name, for either format. The format is found by trying:
 * zstd magic first, else JSON.
 */
export async function readMediaIndex(zip) {
    const raw = await readZipEntry(zip, 'media', { cap: MAX_MEDIA_INDEX_BYTES, what: 'This deck' });
    if (!raw) return { map: new Map(), format: 'none' };

    // zstd frame magic: 28 b5 2f fd.
    const isZstd = raw.length > 4 && raw[0] === 0x28 && raw[1] === 0xb5 && raw[2] === 0x2f && raw[3] === 0xfd;
    if (isZstd) {
        const names = decodeMediaEntries(zstdDecompressSync(raw, {
            maxOutputBytes: MAX_MEDIA_INDEX_BYTES,
            what: "This deck's media index",
        }));
        const map = new Map();
        names.forEach((name, i) => { if (name) map.set(name, String(i)); });
        return { map, format: 'v3', entriesCompressed: true };
    }

    try {
        const parsed = JSON.parse(raw.toString('utf8'));
        const map = new Map();
        for (const [index, name] of Object.entries(parsed || {})) {
            if (typeof name === 'string' && name) map.set(name, String(index));
        }
        return { map, format: 'legacy', entriesCompressed: false };
    } catch {
        // A `media` entry we cannot read is not fatal: the cards still import,
        // they just arrive without their pictures, and the caller says so.
        return { map: new Map(), format: 'unreadable' };
    }
}

/**
 * Store one media buffer: per-file cap, total budget, type sniffed from the
 * bytes (never the name), then the content-addressed put. Returns `{hash, size,
 * kind, mime, fresh}` or `{reason}`; throws NoRoomError when it does not fit. The course-bundle importer uses it too.
 */
export function storeMediaBuffer(buf, { budgetUsed = 0 } = {}) {
    if (buf.length > MAX_MEDIA_BYTES) return { reason: MEDIA_SKIP_REASONS.TOO_LARGE };
    if (budgetUsed + buf.length > MAX_MEDIA_TOTAL_BYTES) return { reason: MEDIA_SKIP_REASONS.BUDGET };
    const type = sniffMediaType(buf);
    if (!type) return { reason: MEDIA_SKIP_REASONS.UNSUPPORTED };
    const { hash, size, fresh } = keepFile('media', buf, { rowLater: true });
    return { hash, size, kind: type.kind, mime: type.mime, fresh };
}

/**
 * One media file of the deck by its name, for a file that is read and not
 * stored: `(name, cap) => bytes`, null when it is missing, too large or broken.
 */
export async function mediaReader(zip) {
    const { map, format } = await readMediaIndex(zip);
    return async (name, cap) => {
        const zipName = map.get(name);
        if (zipName === undefined || !zip.file(zipName)) return null;
        try {
            const buf = await readZipEntry(zip, zipName, { cap, what: 'This deck' });
            return format === 'v3' ? zstdDecompressSync(buf, { maxOutputBytes: cap, what: `"${name}"` }) : buf;
        } catch { return null; }
    };
}

/**
 * Pull the media the notes reference (`wanted`) out of the zip into the
 * content-addressed store; returns what each filename became. Bytes go to disk
 * one file at a time and are not kept, so a large deck never sits in memory
 * while its preview is read. `onFile` hears of each file as it is stored.
 */
export async function extractMedia(zip, wanted, { onProgress, onFile } = {}) {
    const { map, format } = await readMediaIndex(zip);
    const files = new Map();
    const skipped = [];
    let bytes = 0, done = 0;

    const compressed = format === 'v3';

    for (const name of wanted) {
        const zipName = map.get(name);
        if (zipName === undefined) { skipped.push({ name, reason: MEDIA_SKIP_REASONS.UNSUPPORTED }); continue; }
        const entry = zip.file(zipName);
        if (!entry) { skipped.push({ name, reason: MEDIA_SKIP_REASONS.UNREADABLE }); continue; }

        // Both layers are read under MAX_MEDIA_BYTES (the zip entry, then the
        // zstd frame on v3), so the size is bounded before the buffer exists.
        let buf;
        try {
            buf = await readZipEntry(zip, zipName, { cap: MAX_MEDIA_BYTES, what: 'This deck' });
            if (compressed) buf = zstdDecompressSync(buf, { maxOutputBytes: MAX_MEDIA_BYTES, what: `"${name}"` });
        } catch (err) {
            skipped.push({ name, reason: err?.tooLarge ? MEDIA_SKIP_REASONS.TOO_LARGE : MEDIA_SKIP_REASONS.UNREADABLE });
            continue;
        }

        let stored;
        try {
            stored = storeMediaBuffer(buf, { budgetUsed: bytes });
        } catch (err) {
            // A deck that does not fit is refused whole, so what it wrote so far goes.
            freeMediaFiles([...files.values()].filter(f => f.fresh).map(f => f.hash));
            throw err;
        }
        if (stored.reason) { skipped.push({ name, reason: stored.reason }); continue; }
        bytes += stored.size;
        // The size a covered picture's shapes are placed on (ankiCoverImport.js).
        const file = { ...stored, filename: name, ...(stored.kind === 'image' ? shownSize(buf) : {}) };
        files.set(name, file);
        onFile?.(file);

        // Yield to the event loop: this process is single-threaded and a large
        // deck would freeze every SSE stream.
        if (++done % 25 === 0) {
            onProgress?.(done, wanted.length);
            await new Promise(r => setImmediate(r));
        }
    }
    onProgress?.(done, wanted.length);

    return { files, skipped, format, bytes };
}
