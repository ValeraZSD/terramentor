// How big a course or library file may be, as the server enforces it.

const MB = 1024 * 1024;

/** The largest file the server reads (`MAX_TEXT_ONLY_BYTES`, server/extract.js). */
export const MAX_FILE_BYTES = 500 * MB;
/** Up to this a file is kept whole; over it only its text (`MAX_FILE_BYTES`, server/extract.js). */
export const KEEP_ORIGINAL_BYTES = 100 * MB;
/** The largest file read from a link (`LINK_MAX_BYTES`, server/linkReader.js). */
export const LINK_MAX_BYTES = 25 * MB;

/** One upload request: under the server's 100 files, and one largest file per request. */
const BATCH_FILES = 20;
const BATCH_BYTES = 200 * MB;

/**
 * Files cut into upload requests, in order: at most 20 files and 200 MB a
 * request, and a file bigger than that alone in its own.
 */
export function uploadBatches<T>(items: T[], sizeOf: (item: T) => number): T[][] {
    const batches: T[][] = [];
    let bytes = 0;
    for (const item of items) {
        const last = batches[batches.length - 1];
        const size = sizeOf(item);
        if (!last || last.length >= BATCH_FILES || bytes + size > BATCH_BYTES) {
            batches.push([item]);
            bytes = size;
        } else {
            last.push(item);
            bytes += size;
        }
    }
    return batches;
}
