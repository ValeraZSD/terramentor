// Compression for large API answers and the built bundle.
//
//   `compressJson` — RUNTIME bodies. Wraps `res.json`, not the write/end pair
//   (where hand-rolled compressors break SSE). Gzip, not brotli: a fresh answer
//   is compressed on the request's own clock.
//
//   `precompressedStatic` — BUILT files, compressed once at build time
//   (`tools/precompress.mjs`); this only picks the right file. Brotli is worth
//   it there.
//
// Both set `Vary: Accept-Encoding` whether or not they compress, and neither
// touches a body that already carries a `Content-Encoding`.

import { gzip } from 'node:zlib';
import { existsSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';

/** Below this, the gzip header costs more than the saving. */
const MIN_COMPRESS_BYTES = 1024;

/** Which encodings the caller will take, best first. `br` only where a file for
 *  it already exists on disk; nothing here compresses with brotli live. */
function acceptedEncodings(req) {
    const header = String(req.headers['accept-encoding'] || '').toLowerCase();
    if (!header) return [];
    // Deliberately not q-value aware: the only clients that send q-values here
    // send them to express a preference between two encodings we both support,
    // and picking the stronger one is the right answer either way.
    return header.split(',').map((s) => s.trim().split(';')[0]).filter(Boolean);
}

/**
 * Gzip every JSON answer over the threshold.
 *
 * Wraps `res.json`, so the SSE endpoints, which never call it, are unaffected.
 */
export function compressJson() {
    return function compressJsonMiddleware(req, res, next) {
        const original = res.json.bind(res);
        res.json = (body) => {
            // Already streaming (an SSE handler reporting a late failure), or
            // nothing to serialise: both are express's own business.
            if (res.headersSent || body === undefined) return original(body);
            res.vary('Accept-Encoding');
            let text;
            try {
                text = JSON.stringify(body);
            } catch {
                return original(body);      // circular / BigInt: let express report it
            }
            const raw = Buffer.from(text ?? 'null', 'utf8');
            // For a page that shows how much of it has come. The length on the
            // wire says nothing of that: the page reads it unpacked.
            if (res.locals?.sayLength) res.setHeader('X-Body-Length', String(raw.length));
            const wants = acceptedEncodings(req).includes('gzip');
            if (!wants || raw.length < MIN_COMPRESS_BYTES || res.getHeader('Content-Encoding')) {
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                return res.send(raw);
            }
            gzip(raw, (err, packed) => {
                if (res.writableEnded) return;
                if (err || !packed) {
                    // Compression is an optimisation; a failure sends the answer.
                    res.setHeader('Content-Type', 'application/json; charset=utf-8');
                    res.send(raw);
                    return;
                }
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.setHeader('Content-Encoding', 'gzip');
                res.removeHeader('Content-Length');
                res.send(packed);
            });
            return res;
        };
        next();
    };
}

/** Content types by extension, for the pre-compressed files below. Small and
 *  explicit: only the extensions `tools/precompress.mjs` actually produces. */
const TYPES = {
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.wasm': 'application/wasm',
    '.webmanifest': 'application/manifest+json',
};

/**
 * Serve `foo.js.br` / `foo.js.gz` when the caller accepts it and the build
 * produced one; otherwise fall through to the ordinary static handler.
 */
export function precompressedStatic(distDir) {
    const root = normalize(distDir + sep);
    return function precompressedMiddleware(req, res, next) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        const ext = extname(req.path);
        const type = TYPES[ext];
        if (!type) return next();

        // Resolve inside dist or not at all: `req.path` is attacker-shaped input
        // and `..` in it must not reach a file beside the build.
        // A path that is not valid percent-encoding names no file.
        let decoded;
        try { decoded = decodeURIComponent(req.path); } catch { return next(); }
        const target = normalize(join(distDir, decoded));
        if (!target.startsWith(root)) return next();

        const accepted = acceptedEncodings(req);
        const candidate = accepted.includes('br') && existsSync(`${target}.br`) ? { path: `${target}.br`, encoding: 'br' }
            : accepted.includes('gzip') && existsSync(`${target}.gz`) ? { path: `${target}.gz`, encoding: 'gzip' }
                : null;
        res.vary('Accept-Encoding');
        if (!candidate) return next();

        // Hashed bundles are immutable; index.html and the worker must be
        // revalidated or a rebuild is invisible. Same rule as the static
        // handler, which this branch never reaches.
        res.setHeader('Cache-Control', req.path.includes('/assets/')
            ? 'public, max-age=31536000, immutable'
            : 'no-cache');
        res.setHeader('Content-Type', type);
        res.setHeader('Content-Encoding', candidate.encoding);
        // A weak ETag over the compressed file's own identity. Weak because it
        // describes the encoded bytes, not the resource.
        try {
            const st = statSync(candidate.path);
            res.setHeader('ETag', `W/"${st.size.toString(16)}-${st.mtimeMs.toString(16)}"`);
        } catch { /* raced with a rebuild: send it without an ETag */ }
        // `dotfiles: 'allow'`: Express 5 refuses an absolute path with a dot
        // folder ANYWHERE in it (`~/.local/share/…`); the URL was vetted above.
        return res.sendFile(candidate.path, { dotfiles: 'allow' }, (err) => {
            if (err && !res.headersSent) next(err);
        });
    };
}
