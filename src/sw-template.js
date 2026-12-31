/* eslint-disable */
// Service worker SOURCE. Not shipped as-is: `tools/vite-plugin-sw.mjs` fills the
// five placeholders below at build time and emits the result as `dist/sw.js`. It
// is not a module the app imports — the placeholders would be nonsense inside
// the bundle — and it lives in `src/` only because it is app source, not a
// static file to copy.
//
// The placeholder spellings appear exactly once each, in the five lines that use
// them, and nowhere in this prose: the substitution is a plain string replace,
// so a placeholder spelled in a comment would be stamped while the constants
// shipped unreplaced. `freshness-gates` asserts that no placeholder survives
// into the emitted worker.
//
// Why it is generated rather than a fixed file in `public/`:
//
//   A browser looks for a new worker by BYTE-COMPARING the script it fetches
//   with the one it has. A static `public/sw.js` would be identical in every
//   build, so there would never be a new worker, the "Update available" prompt
//   could not fire, and a cache with one fixed name would keep every build's
//   assets side by side forever. A slow launch would then time out to the
//   CACHED shell of some previous build, whose asset hashes were still sitting
//   in that cache, and the whole old app would come up looking perfectly
//   healthy.
//
//   Both halves are fixed by one design: the cache is named after the build, so
//   a new build is a new worker (different bytes), a new cache, and the old
//   cache is deleted on activate. The shell that a timed-out launch falls back
//   to is, by construction, this build's shell.

const BUILD = '__BUILD__';
const CACHE = `terramentor-${BUILD}`;

// The shell this build needs before it can paint: the document and the entry
// chunks Vite marked as loaded up front. Precached on install so the fallback
// below is never a guess.
const PRECACHE = __PRECACHE__;
// The part of it every page of this build has loaded: the entry, what it
// imports up front, and their stylesheets. The rest is kept for offline.
const STARTUP = __STARTUP__;

// Every language but English is a file of its own, and the app does not paint
// before it has the one it is shown in. A worker cannot ask which that is; what
// the builds before it have kept says so.
const LANGUAGES = __LANGUAGES__;
/** `/assets/nl` of a language's file, whatever its build; `zh` and `zh-Hant` are two. The script by name: a hash can look like one (`nl-Abcd-efg.js`). */
const languageOf = (path) => path.match(/^(.*\/[a-z]+(?:-Hant(?=-))?)-/)?.[1];
/** This build's file of each language that one of these paths, of any build, is the file of. */
const languagesOf = (paths) => LANGUAGES.filter((url) => paths.some((path) => languageOf(path) === languageOf(url)));
async function languagesHere() {
    const kept = [];
    for (const name of await caches.keys()) {
        // Thousands of them, and no language.
        if (name === MEDIA) continue;
        for (const { url } of await (await caches.open(name)).keys()) kept.push(new URL(url).pathname);
    }
    return languagesOf(kept);
}

// A device that keeps courses has this cache too (src/offline/courses.ts makes
// it), and in it what a course is opened with. It belongs to no build: an
// update must leave the courses as openable as they were.
const OFFLINE = 'terramentor-offline';
// The pictures and sounds of those courses, under the addresses the app asks
// for them by (src/offline/media.ts). A name is the content's, so the copy here
// is as good as the computer's.
const MEDIA = 'terramentor-media';
const isMedia = (path) => /^\/api\/media\/[a-f0-9]{64}$/.test(path);
// This build's study engine, wanted in that cache, and what any build calls its own.
const ENGINE = __ENGINE__;
const isEngine = (path) => /^\/assets\/study-(engine|sqlite)-/.test(path);

// Fetched and put by hand, not `cache.add`, which follows a redirect and stores
// where it landed: a maintenance page answering for '/' would become the shell.
// And '/' must be this build's page, and nothing else may be a page: one
// answering for a script is never kept under the script's name (see the fetch
// handler below).
async function fetchInto(cache, url, init) {
    const res = await fetch(url, init);
    const right = url === '/' ? isPage(res) && await isOwnPage(res.clone()) : !isPage(res);
    if (!res.ok || res.redirected || !right) throw new Error(`${url} is not there`);
    await cache.put(url, res);
}
// What of these the build's cache lacks is fetched; an install also asks again
// for the files whose name never changes. Is all of it there now? Individually,
// not `addAll`: one 404 must not leave the app with no worker at all.
async function fill(urls, installing) {
    const cache = await caches.open(CACHE);
    const there = await Promise.all(urls.map(async (url) => {
        try {
            const again = installing && !url.startsWith('/assets/');
            if (again || !(await cache.match(url, { ignoreVary: true }))) await fetchInto(cache, url, { cache: 'no-cache' });
            return true;
        } catch { return false; }
    }));
    return there.every(Boolean);
}

self.addEventListener('install', (event) => {
    event.waitUntil(
        (async () => {
            const again = await caches.has(CACHE);
            try {
                const whole = await fill([...PRECACHE, ...(await languagesHere())], true);
                if (!(await caches.has(OFFLINE))) return;
                // A build that cannot open the courses here does not take over yet.
                if (!whole) throw new Error('not all of this build is there');
                await fillEngine();
            } catch (err) {
                // Nothing else would clear it: only a worker that takes over does.
                if (!again) await caches.delete(CACHE);
                throw err;
            }
        })()
    );
});

async function fillEngine() {
    const cache = await caches.open(OFFLINE);
    for (const url of ENGINE) {
        if (!(await cache.match(url, { ignoreVary: true }))) await fetchInto(cache, url);
    }
}
// Another build's engine goes once nothing can want it any more: a window left
// open beside an update opens its courses with the one it came with (`its`), and
// a newer worker has fetched its own already.
async function tidyEngine(its = []) {
    const { installing, waiting } = self.registration;
    if (installing || waiting || (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).length > 1) return;
    const cache = await caches.open(OFFLINE);
    const left = (await cache.keys()).filter(({ url }) => /^\/assets\//.test(new URL(url).pathname) && ![...ENGINE, ...its].includes(new URL(url).pathname));
    await Promise.all(left.map((req) => cache.delete(req)));
}

// The app asks for the handover: the "Update available → Reload" prompt, the
// automatic reload when a new build is detected (src/utils/freshness.ts), and a
// page that is already running this build (below).
self.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
    // "Take me over." A page that was on its way as this worker did so has none (src/sw-register.ts).
    if (event.data && event.data.type === 'CLAIM') event.waitUntil(self.clients.claim());
    // "Are you the build I am already running?" — asked by a page that loaded its
    // document from the network while this worker was still waiting. Yes when it
    // has loaded every script and stylesheet a page of this build starts with,
    // and it then hands over without a reload (src/sw-register.ts). What it
    // loaded beyond those says nothing: by the time a slow connection has this
    // worker installed, the page has opened parts of the app with files of
    // their own, and a no because of those loaded the page a second time.
    if (event.data && event.data.type === 'HOLDS' && event.ports && event.ports[0]) {
        event.ports[0].postMessage(isThisBuild(event.data.urls));
    }
    // "Keep the app for when the network is gone, with what I have loaded of it."
    // A page's first visit is over before there is a worker to see its requests,
    // and an install leaves out what did not arrive (src/sw-register.ts). The
    // files can take a minute, so the first word is that they are on their way.
    if (event.data && event.data.type === 'KEEP') {
        const port = event.ports && event.ports[0];
        if (port) port.postMessage('coming');
        event.waitUntil(keepWhole(event.data).catch(() => false).then((whole) => { if (port) port.postMessage(whole); }));
    }
});

/** Has a page that loaded these started as a page of this build does? */
const isThisBuild = (urls) => Array.isArray(urls) && STARTUP.length > 0 && STARTUP.every((u) => urls.includes(u));

// Is all of this build here now, and on a device with courses its engine too?
// A worker that installed before the first course was kept has yet to fetch that.
async function keepWhole({ urls, shell, engine }) {
    const loaded = (Array.isArray(urls) ? urls : []).filter((u) => /^\/assets\//.test(u) && !isEngine(u));
    // The files of a page of another build are not this one's: only its language is.
    const whole = await fill([...new Set([...PRECACHE, ...(isThisBuild(shell) ? loaded : languagesOf(loaded))])], false);
    if (whole && (await caches.has(OFFLINE))) {
        await fillEngine();
        await tidyEngine(Array.isArray(engine) ? engine : []);
    }
    return whole;
}

self.addEventListener('activate', (event) => {
    event.waitUntil(
        (async () => {
            const keys = await caches.keys();
            await Promise.all(keys.filter((k) => k !== CACHE && k !== OFFLINE && k !== MEDIA).map((k) => caches.delete(k)));
            if (keys.includes(OFFLINE)) await tidyEngine();
            await self.clients.claim();
        })()
    );
});

// fetch() that rejects if the network hasn't answered within `ms`, so a stuck
// request can fall back to cache instead of hanging the app launch.
function fetchWithTimeout(req, ms) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    return fetch(req, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

// Requests we must never cache or intercept: live data (API/SSE) and Vite's
// dev-only module/HMR machinery. Caching those would break data freshness and HMR.
function isBypassed(url) {
    return (
        url.pathname.startsWith('/api') ||
        // The manifest is GENERATED from the icon settings (server/appIcon.js).
        // What the worker answers is kept in this build's cache, which for
        // this one document would mean an icon that cannot be changed until the
        // next release. The icons it names are under /api and already bypassed.
        url.pathname === '/manifest.webmanifest' ||
        // The frame sketches and widgets are shown in (server/sandboxFrame.js).
        // Loading it is a navigation, and a navigation below is cached as the
        // app's own page: one sketch would replace the offline shell.
        url.pathname === '/sandbox.html' ||
        // The frame a learner's code runs behind (server/runnerFrame.js), the same way.
        url.pathname === '/runner.html' ||
        // A hosted site's own pages at this address (accounts, connecting a device).
        // Each is for one visit: none is the app's page to keep for offline.
        // (/connect/openrouter is a page of the app.)
        url.pathname === '/connect' ||
        url.pathname.startsWith('/site/') ||
        url.pathname.startsWith('/@') ||        // /@vite, /@react-refresh, /@fs/...
        url.pathname.startsWith('/src/') ||     // dev: unbundled source modules
        url.pathname.startsWith('/node_modules') ||
        url.searchParams.has('t') ||            // Vite HMR cache-busting query
        url.searchParams.has('import')          // Vite import-analysis requests
    );
}

// The cache is a copy, never a gate. A profile whose cache storage fails or
// hangs (a browser killed in the middle of a write) once held the window on a
// blank page: the page was asked for only after the cache had opened. So where
// the computer may still answer, nothing waits on the cache for long, and
// storing is never awaited.
// `undefined` means "no copy".
// `ignoreVary`: the server's files say `Vary: Origin`, and what install stored
// was asked for without the headers a page's own request carries. Compared, not
// one kept file under /assets was found; a name here has one content either way.
// The cache of the courses is asked by name, never opened: opening makes it, and
// its being there is what says that this device keeps one.
const CACHE_WAIT_MS = 2000;
// With the computer away the copy is all there is, and a phone that has just
// woken can need seconds to open its cache: given up on, it left the browser's
// own error page in place of an app that was there.
const ONLY_COPY_WAIT_MS = 30_000;
const fromCache = (key, ofCourses = false) => (
    ofCourses ? caches.match(key, { cacheName: OFFLINE, ignoreVary: true })
        : caches.open(CACHE).then((cache) => cache.match(key, { ignoreVary: true }))
).catch(() => undefined);
const within = (ms, copy) => Promise.race([copy, new Promise((resolve) => setTimeout(resolve, ms))]);
function keep(key, res) {
    caches.open(CACHE).then((cache) => cache.put(key, res)).catch(() => { });
}
function isPage(res) {
    return /^text\/html\b/i.test(res.headers.get('content-type') || '');
}
// The page kept as the shell is this build's: a newer build's, kept here by a
// worker about to be replaced, would come up beside files that are not its own.
async function keepShell(res) {
    if (await isOwnPage(res.clone())) keep('/', res);
}
async function isOwnPage(res) {
    const names = [...(await res.text()).matchAll(/<(?:script|link)\b[^>]*\s(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
    return names.length > 0 && names.every((name) => PRECACHE.includes(name));
}
// The kept page says that it is one: the app then does not spend a screen's
// patience on a computer that has just not answered (src/offline/deviceReplies.ts).
async function keptPage() {
    const page = await within(ONLY_COPY_WAIT_MS, fromCache('/'));
    if (!page) return undefined;
    const headers = new Headers(page.headers);
    headers.delete('content-encoding');
    headers.delete('content-length');
    return new Response((await page.text()).replace(/<head\b[^>]*>/i, '$&' + '<meta name="from-copy">'), { status: page.status, headers });
}

// When the network last gave no answer. A page starts with files whose names
// never change; asked for next, each would wait out a time limit of its own.
let silentAt = -Infinity;
const SILENT_MS = 10_000;

// A picture or a sound that this device keeps: its copy, else the computer. A
// player asks for a part of a clip at a time (Safari only so), and is answered
// with that part.
async function keptFile(req) {
    const copy = caches.match(req.url, { cacheName: MEDIA, ignoreVary: true }).then((res) => res && partOf(req, res)).catch(() => undefined);
    const here = await within(CACHE_WAIT_MS, copy);
    if (here) return here;
    // A copy that comes before the computer's answer is taken: one that is silent keeps `fetch` waiting for long.
    const sent = fetch(req).catch(async () => (await within(ONLY_COPY_WAIT_MS, copy)) || Response.error());
    return Promise.race([sent, copy.then((late) => late || sent)]);
}
async function partOf(req, res) {
    const asked = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
    if (!asked || !(asked[1] || asked[2])) return res;
    const whole = await res.blob();
    // `-500` is the last 500 bytes.
    const from = asked[1] ? Number(asked[1]) : Math.max(whole.size - Number(asked[2]), 0);
    const to = asked[1] && asked[2] ? Math.min(Number(asked[2]), whole.size - 1) : whole.size - 1;
    if (from > to) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${whole.size}` } });
    return new Response(whole.slice(from, to + 1), {
        status: 206,
        headers: {
            'Content-Type': res.headers.get('content-type') || '', 'X-Content-Type-Options': 'nosniff',
            'Content-Range': `bytes ${from}-${to}/${whole.size}`, 'Content-Length': String(to - from + 1), 'Accept-Ranges': 'bytes',
        },
    });
}

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;

    const url = new URL(req.url);
    // Leave cross-origin requests (Ollama, web search, CDNs) entirely alone.
    if (url.origin !== self.location.origin) return;
    // Not one opened as a page: that is for the computer to answer.
    if (isMedia(url.pathname) && req.mode !== 'navigate') { event.respondWith(keptFile(req)); return; }
    if (isBypassed(url)) return;

    // Top-level navigations: network-first, falling back to the cached shell so the
    // installed app still launches when offline. The network attempt is capped by a
    // timeout so an awake-but-slow desktop (e.g. over Tailscale) doesn't hang the
    // launch — a dead server rejects fast, a slow one falls back after the timeout.
    // The fallback is safe because the cache is this build's alone: it can only
    // serve the shell that matches the assets sitting beside it. If the server has
    // a newer build by then, the shell's boot guard (public/boot-guard.js) sees the
    // page fail to come up and repairs it. A 5xx is a proxy in front (tailscale
    // serve) answering for a server that is not there: the copy, as when the
    // network is down.
    if (req.mode === 'navigate') {
        event.respondWith(
            (async () => {
                try {
                    const res = await fetchWithTimeout(req, 3500);
                    silentAt = -Infinity;
                    // Only a real page becomes the offline shell: a proxy's 502
                    // stored here would be what an offline launch shows from
                    // then on. A navigation's redirect comes back opaque (not
                    // ok); `redirected` covers a request that followed one.
                    // A page that is not the app's own (one a deployment serves
                    // beside it, server/extension.js) says so, and never becomes
                    // the cached shell the next visitor sees; nor does a file
                    // opened as a page (the icon, a script in the address bar).
                    if (res.ok && !res.redirected && isPage(res) && !res.headers.has('X-Not-App-Shell')) keepShell(res.clone()).catch(() => { });
                    // A proxy answering for a server that is away (in the middle
                    // of an update): the app's own page, as when offline.
                    return (res.status >= 500 && (await keptPage())) || res;
                } catch {
                    silentAt = Date.now();
                    return (await keptPage()) || Response.error();
                }
            })()
        );
        return;
    }

    // The hashed JS/CSS bundles: cache-first, because a hashed name IS its
    // content — there is nothing to revalidate, and a background refetch would
    // be a second download of a file that cannot have changed. A miss goes to
    // the network and is stored.
    //
    // Everything else same-origin keeps its name across builds (the boot
    // scripts, the icons): network-first, the copy only for offline. Served
    // cache-first, a worker handed every page its own build's boot scripts
    // whatever the server had, until the next worker took over.
    //
    // A page never becomes the copy of a file. An older server answered a
    // missing file with the app's page (200, text/html); kept under a script's
    // name, that page was refused as a script on every start after, offline
    // included.
    // The film an update is installed behind (public/update-moment.js) and the
    // water a reload is done behind (src/reloadWater) are served like the hashed
    // files: they are wanted while the server is away or has just come back, the
    // page waits for them, and this worker stored its build's own.
    // Not stored, it is asked for with an end to the wait: the page can start
    // without it, and does not start until it has an answer.
    const film = url.pathname === '/update-moment.js' || url.pathname === '/reload-water.js';
    const hashed = film || url.pathname.startsWith('/assets/');
    // The study engine has its own cache, which the page fills with a course.
    const engine = isEngine(url.pathname);
    const copyFirst = hashed || Date.now() - silentAt < SILENT_MS;
    const copy = copyFirst ? fromCache(req, engine) : null;
    const lastCopy = () => within(film ? CACHE_WAIT_MS : ONLY_COPY_WAIT_MS, copy ?? fromCache(req, engine));
    const fromNetwork = async () => {
        try {
            const res = hashed && !film ? await fetch(req) : await fetchWithTimeout(req, 3500);
            silentAt = -Infinity;
            if (res && res.ok && res.type === 'basic' && !isPage(res) && !engine) keep(req, res.clone());
            // A proxy's 5xx: the copy. The server's own "not here" (404) stands.
            if (res && res.status >= 500) return (await lastCopy()) || res;
            return res;
        } catch {
            silentAt = Date.now();
            return (await lastCopy()) || Response.error();
        }
    };
    event.respondWith(
        (async () => {
            if (!copyFirst) return fromNetwork();
            const cached = await within(CACHE_WAIT_MS, copy);
            if (cached) return cached;
            // The cache is slow, or has none: the network is asked too, and a copy
            // that comes before its answer is taken. A computer that is silent
            // would keep `fetch` waiting for long.
            return Promise.race([fromNetwork(), copy.then((late) => late ?? new Promise(() => { }))]);
        })()
    );
});
