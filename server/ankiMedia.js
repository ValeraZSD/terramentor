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
import { mediaStorage } from './vaultStorage.js';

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

// Magic bytes decide the type. The extension is attacker-controlled and often
// wrong, so it is never consulted.

const startsWith = (buf, bytes, offset = 0) =>
    bytes.every((b, i) => buf[offset + i] === b);

const ascii = (buf, offset, text) =>
    [...text].every((ch, i) => buf[offset + i] === ch.charCodeAt(0));

/**
 * What this actually is, from its first bytes. Returns null for anything not
 * recognised, which is what gets it dropped rather than served.
 */
export function sniffMediaType(buf) {
    if (!buf || buf.length < 12) return null;

    if (startsWith(buf, [0xff, 0xd8, 0xff])) return { kind: 'image', mime: 'image/jpeg', ext: 'jpg' };
    if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: 'image', mime: 'image/png', ext: 'png' };
    if (startsWith(buf, [0x47, 0x49, 0x46, 0x38])) return { kind: 'image', mime: 'image/gif', ext: 'gif' };
    if (ascii(buf, 0, 'RIFF') && ascii(buf, 8, 'WEBP')) return { kind: 'image', mime: 'image/webp', ext: 'webp' };
    if (startsWith(buf, [0x42, 0x4d])) return { kind: 'image', mime: 'image/bmp', ext: 'bmp' };
    // AVIF / HEIC share the ISO-BMFF `ftyp` box; the brand distinguishes them.
    if (ascii(buf, 4, 'ftyp')) {
        const brand = buf.slice(8, 12).toString('latin1');
        if (brand === 'avif' || brand === 'avis') return { kind: 'image', mime: 'image/avif', ext: 'avif' };
        if (brand.startsWith('hei') || brand.startsWith('mif')) return { kind: 'image', mime: 'image/heic', ext: 'heic' };
        // The same box starts MP4/M4A audio.
        if (brand === 'M4A ' || brand === 'M4B ' || brand.startsWith('mp4') || brand === 'isom') {
            return { kind: 'audio', mime: 'audio/mp4', ext: 'm4a' };
        }
    }
    // SVG is not accepted: it is a script host and these files are served from
    // the app's own origin.
    if (ascii(buf, 0, '<svg') || (ascii(buf, 0, '<?xml') && buf.slice(0, 200).includes('<svg'))) return null;

    if (ascii(buf, 0, 'ID3')) return { kind: 'audio', mime: 'audio/mpeg', ext: 'mp3' };
    // A bare MPEG frame sync — an MP3 with no ID3 tag at all.
    if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return { kind: 'audio', mime: 'audio/mpeg', ext: 'mp3' };
    if (ascii(buf, 0, 'OggS')) return { kind: 'audio', mime: 'audio/ogg', ext: 'ogg' };
    if (ascii(buf, 0, 'fLaC')) return { kind: 'audio', mime: 'audio/flac', ext: 'flac' };
    if (ascii(buf, 0, 'RIFF') && ascii(buf, 8, 'WAVE')) return { kind: 'audio', mime: 'audio/wav', ext: 'wav' };

    return null;
}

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
 * kind, mime}` or `{reason}`. The course-bundle importer uses it too.
 */
export function storeMediaBuffer(buf, { budgetUsed = 0 } = {}) {
    if (buf.length > MAX_MEDIA_BYTES) return { reason: MEDIA_SKIP_REASONS.TOO_LARGE };
    if (budgetUsed + buf.length > MAX_MEDIA_TOTAL_BYTES) return { reason: MEDIA_SKIP_REASONS.BUDGET };
    const type = sniffMediaType(buf);
    if (!type) return { reason: MEDIA_SKIP_REASONS.UNSUPPORTED };
    const { hash, size } = mediaStorage.put(buf);
    return { hash, size, kind: type.kind, mime: type.mime };
}

/**
 * Pull the media the notes reference (`wanted`) out of the zip into the
 * content-addressed store; returns what each filename became. Bytes go to disk
 * one file at a time and are not kept, so a large deck never sits in memory
 * while its preview is read.
 */
export async function extractMedia(zip, wanted, { onProgress } = {}) {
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

        const stored = storeMediaBuffer(buf, { budgetUsed: bytes });
        if (stored.reason) { skipped.push({ name, reason: stored.reason }); continue; }
        bytes += stored.size;
        files.set(name, { ...stored, filename: name });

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
