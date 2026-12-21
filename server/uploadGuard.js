import { apiError, keyed } from './clientError.js';
/**
 * The aggregate cap on a multipart upload, checked before multer reads a byte.
 *
 * multer's caps are per file, so many large files add up in memory or on the
 * learner's disk. `Content-Length` bounds the whole body: over the cap is
 * refused with 413, and no usable length (a chunked upload) with 411, the one
 * shape the aggregate check cannot see. Browsers always send it on a file
 * upload.
 */
export function rejectOversizedBody(capBytes) {
    const capMb = Math.round(capBytes / (1024 * 1024));
    return (req, res, next) => {
        const raw = req.headers['content-length'];
        const len = raw === undefined ? NaN : Number(raw);
        if (!Number.isFinite(len) || len < 0) {
            return res.status(411).json(apiError('Upload needs a Content-Length header — a chunked body is not accepted'));
        }
        if (len > capBytes) {
            return res.status(413).json(keyed('Upload too large — the limit is {{mb}} MB', { mb: capMb }));
        }
        next();
    };
}
