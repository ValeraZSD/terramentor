/**
 * zstd decompression, resolved at call time, not import time.
 *
 * A modern `.apkg` stores its collection and media zstd-compressed, and Node has
 * `zstdDecompressSync` only from 22.15 / 24. A static named import from
 * `node:zlib` would fail at module link time on older Node, and since
 * `server/index.js` imports `server/ankiImport.js`, the whole server would not
 * boot. Importing the namespace never fails and a missing property is
 * `undefined`, so the failure moves to the moment a deck is opened, with a
 * message naming the cause and fix. The supported floor is in package.json
 * `engines`.
 */
import * as zlib from 'node:zlib';

/**
 * First Node release with zstd support; quoted in the error.
 */
export const ZSTD_MIN_NODE = '22.15';

/** True when this runtime can read a zstd-compressed Anki collection. */
export function zstdAvailable() {
    return typeof zlib.zstdDecompressSync === 'function';
}

/** How a size reads in a refusal a learner sees. */
function readableBytes(n) {
    return n >= 1024 * 1024 ? `${Math.round(n / 1024 / 1024)} MB` : `${n} bytes`;
}

/**
 * Decompress a zstd frame under a ceiling, or explain why it cannot.
 *
 * The ceiling is required: the input is an untrusted file, a small frame can
 * name gigabytes of output, and an unbounded call allocates it all before any
 * size check, in the process that serves every SSE stream. `maxOutputLength`
 * bounds Node's zlib while inflating; a check afterwards is too late. Callers
 * name their own ceiling because only they know what the frame is; none is a
 * programming error.
 *
 * @param {Buffer|Uint8Array} bytes
 * @param {{ maxOutputBytes: number, what?: string }} opts
 * @returns {Buffer}
 */
export function zstdDecompressSync(bytes, { maxOutputBytes, what = 'This file' } = {}) {
    if (!zstdAvailable()) {
        throw new Error(
            `This Anki file is zstd-compressed (the format Anki 2.1.28+ writes), and this ` +
                `Node runtime cannot read it: zstd support arrived in Node ${ZSTD_MIN_NODE}, ` +
                `and this is ${process.version}. Upgrade Node to ${ZSTD_MIN_NODE}+ (or 24+) ` +
                `and import the deck again. Everything else in the app works unchanged.`,
        );
    }
    if (!Number.isFinite(maxOutputBytes) || maxOutputBytes <= 0) {
        throw new Error(
            'zstdDecompressSync needs a byte ceiling — pass { maxOutputBytes }. ' +
                'A frame from an imported file must never be inflated without one.',
        );
    }
    try {
        // Returned as zlib produced it: a `Buffer.from(...)` copy would double
        // the peak the ceiling guards against.
        return zlib.zstdDecompressSync(bytes, { maxOutputLength: maxOutputBytes });
    } catch (err) {
        if (err?.code !== 'ERR_BUFFER_TOO_LARGE') throw err;
        // The raw message names no file the learner chose.
        const refusal = new Error(
            `${what} expands to more than ${readableBytes(maxOutputBytes)} of data. ` +
                'It is being refused as a compression bomb rather than read into memory — ' +
                'a file this size compressed to this is not something any deck or course needs.',
        );
        refusal.tooLarge = true;
        throw refusal;
    }
}
