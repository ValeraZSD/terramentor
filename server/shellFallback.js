// The page fallback: any GET outside the API that no file answered gets the
// app's page, so deep links and client-side routing work.
//
// `no-store`, not express's default `max-age=0`: this is the one response
// that names every other file by hash, and a deep link served from a
// heuristically-cached copy is a whole app from the previous build. The
// static handler says `no-cache` for the same reason; a fallback that did not
// would have made deep links the stale door.
//
// Except under /assets/. Every file there is named by its content hash, so a
// miss is a file of ANOTHER build: the shell a service worker kept from the
// previous version, or a tab left open over an update. Answered with the page,
// the browser refused it as a script ("MIME type text/html"), the window stayed
// blank, and a worker kept that page under the script's name. A 404 is what
// the page's own error paths (public/boot-guard.js, the lazy-route reload)
// understand, and nothing caches it.
//
// The same for any path named like a script, stylesheet, source map or wasm
// (the boot scripts keep their names across builds): a page asks for those
// as files, never as a screen, and no route of the app ends like one.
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
