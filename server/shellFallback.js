// The page fallback: any GET outside the API that no file answered gets the
// app's page, so deep links and client-side routing work.
//
// `no-store`, not express's default `max-age=0`: this response names every other
// file by hash, and a heuristically cached copy would be a whole app from a
// previous build.
//
// Under /assets/, and for paths ending like a script, stylesheet, source map or
// wasm, answer 404 instead. Every /assets/ file is named by content hash, so a
// miss is a file of another build (a stale service-worker shell, a tab left open
// over an update). Served the page as a script, the window stays blank and a
// worker caches that page under the script's name. 404 is what the page's own
// error paths (public/boot-guard.js, the lazy-route reload) understand. The boot
// scripts keep their names across builds; a page asks for those as files, never
// as a screen.
import path from 'node:path';

const FILE_ONLY = /\.(?:m?js|css|map|wasm)$/i;

export function createShellFallback(distDir) {
    const page = path.join(distDir, 'index.html');
    return (req, res, next) => {
        if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
        res.setHeader('Cache-Control', 'no-store');
        // No body: nobody reads it, and a script request has no screen.
        if (req.path.startsWith('/assets/') || FILE_ONLY.test(req.path)) return res.status(404).end();
        // Express 5 refuses an absolute path with a dot folder anywhere in
        // it, so an install under `~/.local/share` would 404 here.
        return res.sendFile(page, { dotfiles: 'allow' });
    };
}
