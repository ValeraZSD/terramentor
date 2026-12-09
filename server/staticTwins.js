// The `.gz` and `.br` twins of a built file, made one way only.
//
// The build writes them beside every compressible file in `dist/`
// (`tools/precompress.mjs`), and `server/httpCompression.js` serves them. An
// update makes them too (`server/appUpdate.js`): a twin is a pure function of
// the file beside it, so rather than download it, the updater compresses the
// new file the way the build did and keeps the result only if its hash is the
// one the release's signed file list names. One set of settings for both, here,
// so the two cannot drift apart by an edit to one of them; a runtime whose
// compressor writes other bytes only means that twin is downloaded after all.
//
// Not the maximum settings, on purpose: the build is something a person waits
// for. Brotli quality 11 plus gzip 9 takes about ten times as long as 6 and 6
// for roughly five percent less to download.

import { brotliCompress, brotliCompressSync, constants, gzip, gzipSync } from 'node:zlib';
import { promisify } from 'node:util';

export const TWIN_SUFFIXES = Object.freeze(['.gz', '.br']);

const GZIP = { level: 6 };
const brotliOptions = (size) => ({
    params: {
        [constants.BROTLI_PARAM_QUALITY]: 6,
        [constants.BROTLI_PARAM_SIZE_HINT]: size,
    },
});

/** The twins of `bytes`, synchronously (the build). */
export function twinsSync(bytes) {
    return { gz: gzipSync(bytes, GZIP), br: brotliCompressSync(bytes, brotliOptions(bytes.length)) };
}

const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);

/** One twin of `bytes` (`'.gz'` or `'.br'`), on the thread pool: a running
 *  server must not stop answering while an update compresses megabytes. */
export function twinOf(bytes, suffix) {
    return suffix === '.gz' ? gzipAsync(bytes, GZIP) : brotliAsync(bytes, brotliOptions(bytes.length));
}
