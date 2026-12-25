#!/usr/bin/env node
/**
 * tools/freshness-gates.mjs — gates for what stops the app running a build it no
 * longer is, and the compression that carries that build to the browser.
 *
 * Run:  node tools/freshness-gates.mjs
 *
 *  * No placeholder survives into dist/sw.js. A missed substitution leaves every
 *    build sharing one cache name, and the app serves stale files. A plain
 *    `.replace` takes the first match, so each placeholder appears once in the
 *    template.
 *  * The build id moves with the build and only with it: a change on restart
 *    reloads in a loop; no change on rebuild keeps the stale app.
 *  * The same bundle gives the same worker cache name; a different bundle gives
 *    a different one.
 *  * Compression must not reach SSE: only `res.json` is wrapped. Patching
 *    `write`/`end` would buffer every streamed token.
 *  * The pre-compressed static handler takes a path from the request; `..` must
 *    not reach a file outside the build.
 *
 * No model, no network, no database.
 */

import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, existsSync, mkdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = mkdtempSync(join(tmpdir(), 'freshness-gates-'));

let pass = 0, fail = 0;
const check = (name, got, want) => {
    const good = JSON.stringify(got) === JSON.stringify(want);
    good ? pass++ : fail++;
    console.log(`${good ? '  ok  ' : ' FAIL '} ${name}${good ? '' : `  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`);
};
const ok = (name, cond, detail = '') => check(name + (detail ? ` — ${detail}` : ''), !!cond, true);

const { buildId } = await import('../server/buildId.js');
const { compressJson, precompressedStatic } = await import('../server/httpCompression.js');
const { serviceWorkerPlugin, ON_DEMAND } = await import('./vite-plugin-sw.mjs');
const { buildIdPlugin } = await import('./vite-plugin-build-id.mjs');

console.log('\n--- build identity -------------------------------------------------');

{
    // A build in progress. `vite build --watch` empties dist/assets and writes
    // index.html before the chunks are back; announcing that would send every
    // open page into a document whose script is a 404.
    const dist = join(scratch, 'half');
    mkdirSync(join(dist, 'assets'), { recursive: true });
    const html = join(dist, 'index.html');
    writeFileSync(html, '<script type="module" src="/assets/entry-DONE.js"></script>');
    check('a build whose chunks are missing is not announced', buildId(html), null);

    writeFileSync(join(dist, 'assets', 'entry-DONE.js'), 'console.log(1)');
    const id = buildId(html);
    ok('...and is, once they land', typeof id === 'string' && id.length >= 8);

    // The half-written state must report the LAST GOOD id, never null, or a page
    // that started on a finished build would forget which one it was on.
    writeFileSync(html, '<script type="module" src="/assets/entry-NEXT.js"></script>');
    utimesSync(html, new Date(Date.now() + 2000), new Date(Date.now() + 2000));
    check('a rebuild mid-flight keeps reporting the build that still works', buildId(html), id);

    writeFileSync(join(dist, 'assets', 'entry-NEXT.js'), 'console.log(2)');
    utimesSync(html, new Date(Date.now() + 4000), new Date(Date.now() + 4000));
    const next = buildId(html);
    ok('and moves on when the rebuild finishes', next !== id);

    writeFileSync(html, '<p>no script here</p>');
    utimesSync(html, new Date(Date.now() + 6000), new Date(Date.now() + 6000));
    check('a document naming no entry is not a new build', buildId(html), next);
}

{
    // Two finished builds: the document AND the chunk it names, since a build
    // with no chunks is not a build.
    mkdirSync(join(scratch, 'assets'), { recursive: true });
    for (const tag of ['AAAA', 'BBBB', 'CCCC']) {
        writeFileSync(join(scratch, 'assets', `index-${tag}.js`), `console.log("${tag}")`);
    }
    const a = join(scratch, 'a.html');
    const b = join(scratch, 'b.html');
    writeFileSync(a, '<script src="/assets/index-AAAA.js"></script>');
    writeFileSync(b, '<script src="/assets/index-BBBB.js"></script>');

    const idA = buildId(a);
    ok('a build has an id', typeof idA === 'string' && idA.length >= 8);
    check('the same file reads the same id', buildId(a), idA);
    ok('a different build has a different id', buildId(b) !== idA);
    check('no build at all is null, not a throw', buildId(join(scratch, 'nope.html')), null);

    // A rebuild: same path, new bytes, new mtime. The cache in front of the id
    // is what could break it.
    writeFileSync(a, '<script src="/assets/index-CCCC.js"></script>');
    utimesSync(a, new Date(Date.now() + 2000), new Date(Date.now() + 2000));
    ok('a rebuild in place changes the id', buildId(a) !== idA);

    // ...and a restart that rebuilt nothing must NOT, or the app reloads forever.
    const after = buildId(a);
    check('re-reading an unchanged build is stable', buildId(a), after);
}

/** A built, stamped index.html: the page the watcher below is loaded in. */
let stampedPage = '';
{
    // The page's own id: the build stamps it into index.html, and the server
    // must report exactly that, or every fresh page would call itself stale.
    const plugin = buildIdPlugin();
    const stamp = (html) => plugin.transformIndexHtml.handler(html);
    const built = (tag) => `<!doctype html><html><head>\n<script type="module" crossorigin src="/assets/index-${tag}.js"></script>\n</head><body></body></html>`;
    check('the stamp runs after Vite has written the asset tags in', plugin.transformIndexHtml.order, 'post');
    check('...and only in a build', plugin.apply, 'build');
    const plugins = /plugins:\s*\[([^\]]*)\]/.exec(readFileSync(join(repoRoot, 'vite.config.ts'), 'utf8'))?.[1] ?? '';
    ok('the build runs it (vite.config.ts lists it among its plugins)', /\bbuildIdPlugin\(\)/.test(plugins), plugins);
    const dist = join(scratch, 'stamped');
    mkdirSync(join(dist, 'assets'), { recursive: true });
    writeFileSync(join(dist, 'assets', 'index-AAAA.js'), '');
    const html = stamp(built('AAAA'));
    const meta = /<meta name="build-id" content="([^"]+)">/.exec(html)?.[1];
    ok('a built index.html carries its own id', typeof meta === 'string' && meta.length === 16, meta);
    writeFileSync(join(dist, 'index.html'), html);
    check('the server reports the id the document carries', buildId(join(dist, 'index.html')), meta);
    writeFileSync(join(dist, 'unstamped.html'), built('AAAA'));
    check('...which is the id the same build had before it was stamped', buildId(join(dist, 'unstamped.html')), meta);
    check('stamping twice changes nothing', stamp(html), html);
    ok('another build carries another id', !stamp(built('BBBB')).includes(meta));
    stampedPage = html;
}

{
    // `standalone:watch` reloads open pages onto each rebuild, but the server
    // decides once, at start, whether it serves dist/ (server/app.js). With no
    // build it stays API-only, so a build must exist before it starts.
    const watch = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).scripts['standalone:watch'];
    ok('standalone:watch builds once before it starts the server', /^vite build && concurrently\b/.test(watch), watch);
    ok('...and that server serves the build (not the API-only dev server)',
        /node\b[^"]*server\/index\.js/.test(watch) && !/--api-only|npm run server/.test(watch), watch);
}

console.log('\n--- the service worker is a build artefact --------------------------');

{
    const template = readFileSync(join(repoRoot, 'src', 'sw-template.js'), 'utf8');
    // One occurrence each, in the line that uses it — see the note in the template.
    check('__BUILD__ appears exactly once in the template',
        (template.match(/__BUILD__/g) || []).length, 1);
    check('__PRECACHE__ appears exactly once in the template',
        (template.match(/__PRECACHE__/g) || []).length, 1);
    check('__STARTUP__ appears exactly once in the template',
        (template.match(/__STARTUP__/g) || []).length, 1);

    ok('no static public/sw.js shadows the emitted one',
        !existsSync(join(repoRoot, 'public', 'sw.js')),
        'a file there is copied verbatim and wins, unstamped');

    const bundleOf = (entryName) => ({
        [entryName]: {
            type: 'chunk', isEntry: true, imports: ['assets/vendor-react-1.js'],
            viteMetadata: { importedCss: new Set(['assets/index-1.css']) },
        },
        'assets/vendor-react-1.js': { type: 'chunk', isEntry: false, imports: [], viteMetadata: { importedCss: new Set() } },
        'assets/lazy-route-1.js': { type: 'chunk', isEntry: false, imports: [], viteMetadata: { importedCss: new Set() } },
    });

    const emit = (bundle) => {
        let emitted = null;
        const plugin = serviceWorkerPlugin();
        plugin.generateBundle.call({ emitFile: (f) => { emitted = f; } }, {}, bundle);
        return emitted;
    };

    const first = emit(bundleOf('assets/index-1.js'));
    check('it is emitted as sw.js', first.fileName, 'sw.js');
    ok('no placeholder survives into the emitted worker',
        !first.source.includes('__BUILD__') && !first.source.includes('__PRECACHE__') && !first.source.includes('__STARTUP__'));
    ok('the cache is named after the build',
        /const CACHE = `terramentor-\$\{BUILD\}`/.test(first.source) && /const BUILD = '[0-9a-f]{8,}'/.test(first.source));

    const precache = JSON.parse(first.source.match(/const PRECACHE = (\[.*?\]);/s)[1]);
    ok('the shell is precached', precache.includes('/') && precache.includes('/assets/index-1.js'));
    ok('so is what the entry statically imports', precache.includes('/assets/vendor-react-1.js'));
    ok('and its stylesheet', precache.includes('/assets/index-1.css'));
    ok('a lazy route chunk is NOT precached',
        !precache.includes('/assets/lazy-route-1.js'),
        'it is cached the first time it is opened');

    // The cards and the frame's overlays are not in the first load, so the
    // worker's install is what brings them to a device that goes offline.
    {
        const src = (f) => readFileSync(join(repoRoot, 'src', 'components', f), 'utf8');
        const imported = [
            ...[...src('feed/feedCards.tsx').matchAll(/await import\('\.\/([\w/]+)'\)/g)].map(m => `feed/${m[1]}`),
            ...[...src('overlays.tsx').matchAll(/=> withFonts\(import\('\.\/([\w/]+)'\)\)/g)].map(m => m[1]),
        ].sort();
        check('every on-demand import is on the worker\'s list, and nothing else',
            ON_DEMAND.map(f => f.replace(/^src\/components\/|\.tsx?$/g, '')).sort(), imported);
        const css = (...files) => ({ importedCss: new Set(files) });
        const real = {
            'assets/index-9.js': { type: 'chunk', isEntry: true, imports: [], moduleIds: ['Z:/app/src/main.tsx'], viteMetadata: css() },
            'assets/vendor-katex-9.js': { type: 'chunk', isEntry: false, imports: [], moduleIds: ['Z:/app/node_modules/katex/k.js'], viteMetadata: css('assets/vendor-katex-9.css') },
            'assets/lazy-route-9.js': { type: 'chunk', isEntry: false, imports: [], moduleIds: ['Z:/app/src/views/X.tsx'], viteMetadata: css() },
            'assets/KaTeX_Main-Regular-9.ttf': { type: 'asset' },
        };
        for (const font of readdirSync(join(repoRoot, 'node_modules/katex/dist/fonts')).filter(n => n.endsWith('.woff2'))) real[`assets/${font.replace('.woff2', '-9.woff2')}`] = { type: 'asset' };
        // The faces a page waits for before it draws a formula: offline has the same ones.
        const waited = [...readFileSync(join(repoRoot, 'src/utils/mathFonts.ts'), 'utf8').matchAll(/'(italic )?1em (KaTeX_\w+)'/g)].map(m => `/assets/${m[2]}-${m[1] ? 'Italic' : 'Regular'}-9.woff2`);
        ok('a formula waits for the faces of its large signs too', ['Main', 'Math', 'Size1', 'Size2', 'Size3', 'Size4'].every(n => waited.some(w => w.includes(`KaTeX_${n}-`))), waited.join(' '));
        ON_DEMAND.forEach((f, i) => {
            real[`assets/od-${i}.js`] = { type: 'chunk', isEntry: false, imports: ['assets/vendor-katex-9.js'], facadeModuleId: `Z:\\app\\${f.replaceAll('/', '\\')}`, moduleIds: [], viteMetadata: css(`assets/od-${i}.css`) };
        });
        const listed = JSON.parse(emit(real).source.match(/const PRECACHE = (\[.*?\]);/s)[1]);
        ok('the on-demand code is precached with its stylesheet', ON_DEMAND.every((_, i) => listed.includes(`/assets/od-${i}.js`) && listed.includes(`/assets/od-${i}.css`)));
        ok('...and what it imports, KaTeX with its stylesheet', listed.includes('/assets/vendor-katex-9.js') && listed.includes('/assets/vendor-katex-9.css'));
        check('...and the faces a page waits for, as woff2 only', listed.filter(f => f.includes('KaTeX_')).sort(), waited.sort());
        ok('a lazy route is still not precached', !listed.includes('/assets/lazy-route-9.js'));
        delete real['assets/od-0.js'];
        let refused = '';
        try { emit(real); } catch (e) { refused = e.message; }
        ok('a build without one of them fails, naming it', refused.includes(ON_DEMAND[0]), refused);
    }

    const same = emit(bundleOf('assets/index-1.js'));
    check('an unchanged build emits an identical worker', same.source, first.source);
    const other = emit(bundleOf('assets/index-2.js'));
    ok('a changed build emits a different one', other.source !== first.source);
    // index.html's theme boot is served from public/ under a name that never
    // changes, so the worker must precache it and know when its bytes did.
    ok('the theme boot script is precached', precache.includes('/theme-boot.js'));
    ok('the language boot script is precached', precache.includes('/lang-boot.js'));
    // The film an update is installed behind is asked for while the server is away.
    ok('the update film is precached', precache.includes('/update-moment.js'));
    const withBoot = (text) => {
        let emitted = null;
        serviceWorkerPlugin({ readPublic: () => text }).generateBundle.call({ emitFile: (f) => { emitted = f; } }, {}, bundleOf('assets/index-1.js'));
        return emitted.source;
    };
    ok('an edit to the theme boot script alone emits a different worker', withBoot('/* a */') !== withBoot('/* b */'));
    // The water of a reload is built, under a name that never changes.
    const withWater = (source) => emit({ ...bundleOf('assets/index-1.js'), 'reload-water.js': { type: 'asset', source } }).source;
    ok('the water of a reload is precached, and an edit to it alone emits a different worker', withWater('a').includes('"/reload-water.js"') && withWater('a') !== withWater('b'));

    const { runInNewContext } = await import('node:vm');
    const navigate = async ({ status = 200, redirected = false, headers = { 'content-type': 'text/html; charset=utf-8' } } = {}) => {
        const puts = [];
        const listeners = {};
        const cache = { put: async (key) => { puts.push(key); }, match: async () => undefined, add: async () => { } };
        const res = { ok: status >= 200 && status < 300, status, redirected, type: 'basic', headers: new Headers(headers), clone() { return this; } };
        runInNewContext(first.source, {
            self: { addEventListener: (type, fn) => { listeners[type] = fn; }, location: { origin: 'http://app.test' } },
            caches: { open: async () => cache, keys: async () => [], delete: async () => true },
            fetch: async () => res,
            AbortController, URL, setTimeout, clearTimeout, Response: { error: () => ({ type: 'error' }) },
        });
        let answered;
        listeners.fetch({ request: { method: 'GET', mode: 'navigate', url: 'http://app.test/projects' }, respondWith: (p) => { answered = p; } });
        const got = await answered;
        await new Promise((r) => setTimeout(r, 0));
        return { puts, got, res };
    };
    {
        const fine = await navigate();
        check('a page that loads is kept as the offline shell', fine.puts, ['/']);
        ok('...and is what the navigation gets', fine.got === fine.res);
        const bad = await navigate({ status: 502 });
        check('a proxy\'s 502 is NOT kept as the offline shell', bad.puts, []);
        ok('...but the page still sees the answer the network gave', bad.got === bad.res);
        check('nor is a page reached by a redirect', (await navigate({ redirected: true })).puts, []);
        check('nor a page that says it is not the app\'s own', (await navigate({ headers: { 'content-type': 'text/html', 'X-Not-App-Shell': '1' } })).puts, []);
        // A file opened as a page is not the shell: kept under '/', it would be
        // what an offline launch shows instead of the app.
        check('nor a file that is not a page', (await navigate({ headers: { 'content-type': 'image/svg+xml' } })).puts, []);
        check('nor an answer that does not say what it is', (await navigate({ headers: {} })).puts, []);
    }

    // Install precaches the shell too: '/' redirected to a maintenance page
    // must not go in as the document. The stub cache's `add` behaves like the
    // real one (fetch, follow, store if ok).
    {
        // '/lang-boot.js' answered by the page (a fallback for a missing file)
        // is never kept under the script's name.
        const typed = (type) => ({ headers: new Headers({ 'content-type': type }) });
        const install = async (root) => {
            const puts = [];
            const listeners = {};
            const answer = (url) => url === '/' ? root
                : url === '/theme-boot.js' ? { ok: false, status: 404, redirected: false, ...typed('text/plain') }
                : url === '/lang-boot.js' ? { ok: true, status: 200, redirected: false, ...typed('text/html; charset=utf-8') }
                : { ok: true, status: 200, redirected: false, ...typed('text/javascript') };
            const cache = {
                put: async (key) => { puts.push(key); },
                add: async (url) => { if (!answer(url).ok) throw new TypeError('bad status'); puts.push(url); },
                match: async () => undefined,
            };
            runInNewContext(first.source, {
                self: { addEventListener: (type, fn) => { listeners[type] = fn; }, location: { origin: 'http://app.test' } },
                caches: { open: async () => cache, keys: async () => [], delete: async () => true },
                fetch: async (url) => answer(url),
                AbortController, URL, setTimeout, clearTimeout,
            });
            let installing;
            listeners.install({ waitUntil: (p) => { installing = p; } });
            await installing;
            return puts;
        };
        const puts = await install({ ok: true, status: 200, redirected: true, ...typed('text/html') });
        ok('install keeps the entry script', puts.includes('/assets/index-1.js'));
        ok('install does NOT keep a redirected \'/\' as the shell', !puts.includes('/'));
        ok('...nor a precache url that failed', !puts.includes('/theme-boot.js'));
        ok('...nor a page that answered for a script', !puts.includes('/lang-boot.js'), puts.join(', '));
        ok('...nor a \'/\' that is not a page', !(await install({ ok: true, status: 200, redirected: false, ...typed('application/json') })).includes('/'));
        ok('install keeps a \'/\' that is the page', (await install({ ok: true, status: 200, redirected: false, ...typed('text/html; charset=utf-8') })).includes('/'));
    }

    // The boot guard (public/boot-guard.js) is part of the shell: precached,
    // and the first script index.html runs.
    ok('the boot guard is precached', precache.includes('/boot-guard.js'));
    {
        const html = readFileSync(join(repoRoot, 'index.html'), 'utf8');
        const firstScript = html.match(/<script\b[^>]*>/)?.[0] ?? '';
        ok('index.html runs the boot guard before any other script', /\bsrc="\/boot-guard\.js"/.test(firstScript), firstScript);
        // Read as attributes: a module, deferred or async script runs after the
        // parser has moved on.
        const plain = (tag) => {
            const attrs = [...tag.replace(/^<script\b|\/?>$/gi, '').matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g)]
                .map((m) => [m[1].toLowerCase(), (m[2] ?? m[3] ?? m[4] ?? '').toLowerCase()]);
            return !attrs.some(([name, value]) => name === 'defer' || name === 'async' || (name === 'type' && value === 'module'));
        };
        check('(the plain-script reading itself: plain yes; module, defer, async no)',
            ['<script src="/boot-guard.js">', '<script src="/boot-guard.js" type="module">', '<script type=module src="/boot-guard.js">', '<script defer src="/boot-guard.js">', '<script src="/boot-guard.js" async>'].map(plain),
            [true, false, false, false, false]);
        ok('...as a plain script, so it runs before the module graph starts', plain(firstScript), firstScript);
    }

    // A browser profile whose cache storage hangs or fails must still get the
    // app: the page comes from the network without waiting on the cache, and
    // every cache call on the way to an answer is bounded. Names that never
    // change (boot scripts, icons) are network-first; hashed assets stay
    // cache-first.
    {
        const runWorker = ({ open, fetchImpl }) => {
            const listeners = {};
            runInNewContext(first.source, {
                self: { addEventListener: (type, fn) => { listeners[type] = fn; }, location: { origin: 'http://app.test' } },
                caches: { open, keys: async () => [], delete: async () => true },
                fetch: fetchImpl,
                AbortController, URL,
                // A clock ten times fast: a bounded wait of seconds is a few hundred ms here.
                setTimeout: (fn, ms, ...a) => setTimeout(fn, ms / 10, ...a), clearTimeout,
                Response: { error: () => ({ type: 'error' }) },
            });
            return (path, mode = 'no-cors') => {
                let answered = Promise.resolve('NOT HANDLED');
                listeners.fetch({ request: { method: 'GET', mode, url: `http://app.test${path}` }, respondWith: (p) => { answered = p; } });
                return answered;
            };
        };
        const answer = (body) => ({ ok: true, status: 200, redirected: false, type: 'basic', headers: new Headers(), body, clone() { return this; } });
        const network = (body) => async (req) => ({ ...answer(body), headers: new Headers({ 'content-type': req?.mode === 'navigate' ? 'text/html; charset=utf-8' : 'text/javascript' }) });
        const offline = async () => { throw new TypeError('Failed to fetch'); };
        const within = (p, ms) => Promise.race([Promise.resolve(p).catch((e) => `REJECTED ${e?.message}`), new Promise((r) => setTimeout(() => r('HUNG'), ms))]);
        const never = () => new Promise(() => { });
        const kept = { match: async () => answer('kept'), put: async () => { } };

        const opened = { hanging: 0, failing: 0 };
        const hanging = runWorker({ open: () => { opened.hanging++; return never(); }, fetchImpl: network('fresh') });
        check('a navigation answers from the network while cache storage hangs',
            (await within(hanging('/', 'navigate'), 1500))?.body ?? 'no answer', 'fresh');
        ok('...having gone to keep it as the shell', opened.hanging > 0, String(opened.hanging));
        const failing = runWorker({ open: async () => { opened.failing++; throw new Error('cache storage is broken'); }, fetchImpl: network('fresh') });
        check('...and while cache storage fails',
            (await within(failing('/', 'navigate'), 1500))?.body ?? 'no answer', 'fresh');
        ok('...having gone to keep it there too', opened.failing > 0, String(opened.failing));
        check('an asset answers from the network, within the bound, while cache storage hangs',
            (await within(hanging('/assets/index-1.js'), 1500))?.body ?? 'no answer', 'fresh');
        check('...and while it fails',
            (await within(failing('/assets/index-1.js'), 1500))?.body ?? 'no answer', 'fresh');

        const online = runWorker({ open: async () => kept, fetchImpl: network('fresh') });
        const cut = runWorker({ open: async () => kept, fetchImpl: offline });
        check('a boot script whose name never changes comes from the network first',
            (await within(online('/theme-boot.js'), 1500))?.body ?? 'no answer', 'fresh');
        check('...and from the cache when the network is down',
            (await within(cut('/theme-boot.js'), 1500))?.body ?? 'no answer', 'kept');
        check('the boot guard comes from the network first',
            (await within(online('/boot-guard.js'), 1500))?.body ?? 'no answer', 'fresh');
        // The page after an update waits for its film before the first paint.
        check('the update film comes from the cache first',
            (await within(online('/update-moment.js'), 1500))?.body ?? 'no answer', 'kept');
        check('...and so does the water of a reload',
            (await within(online('/reload-water.js'), 1500))?.body ?? 'no answer', 'kept');
        // Not kept (its download failed at install) and a server that never
        // answers: the page is waiting for this script, so the wait has an end.
        const empty = runWorker({ open: async () => ({ match: async () => undefined, put: async () => { } }), fetchImpl: (_, { signal } = {}) => new Promise((_r, no) => { signal?.addEventListener('abort', () => no(new Error('aborted'))); }) });
        check('...and one that was never kept does not hold the page on a silent server',
            (await within(empty('/update-moment.js'), 1500))?.type ?? 'HUNG', 'error');
        check('a hashed asset is still served from the cache first',
            (await within(online('/assets/index-1.js'), 1500))?.body ?? 'no answer', 'kept');
        check('offline, a navigation still gets the kept shell',
            (await within(cut('/', 'navigate'), 1500))?.body ?? 'no answer', 'kept');
        // Reloaded by hand in the middle of an update, behind such a proxy: the
        // app's own page, which goes on waiting, never the proxy's error page.
        const answers = (code, cache) => runWorker({ open: async () => cache, fetchImpl: async () => ({ ...answer('proxy'), ok: false, status: code, headers: new Headers({ 'content-type': 'text/html' }) }) });
        check('a navigation a proxy answers 502 for gets the kept shell',
            (await within(answers(502, kept)('/', 'navigate'), 1500))?.body ?? 'no answer', 'kept');
        check('...the 502 itself when there is no copy',
            (await within(answers(502, { match: async () => undefined, put: async () => { } })('/', 'navigate'), 1500))?.body ?? 'no answer', 'proxy');
        check('...and the server\'s own 404 stands',
            (await within(answers(404, kept)('/', 'navigate'), 1500))?.body ?? 'no answer', 'proxy');
        // A real cache compares the headers a stored answer varies on. Install
        // stores under a bare URL and the page asks with its own headers, so
        // `Vary: Origin` made every kept /assets file a miss: the first start
        // with no connection after one visit never opened the app.
        const varying = runWorker({ open: async () => ({ match: async (_key, options) => options?.ignoreVary ? answer('kept') : undefined, put: async () => { } }), fetchImpl: offline });
        check('offline, a script kept at install is found whatever headers it varies on',
            (await within(varying('/assets/index-1.js'), 1500))?.body ?? 'no answer', 'kept');
        // A proxy in front (tailscale serve) answering 502 for a server that
        // is not there: the copy, as when the network is down; the server's
        // own "not here" (404) stands.
        const status = (code, body) => async () => ({ ...answer(body), ok: false, status: code, headers: new Headers({ 'content-type': 'text/html' }) });
        check('a boot script a proxy answers 502 for comes from the cache',
            (await within(runWorker({ open: async () => kept, fetchImpl: status(502, 'proxy') })('/boot-guard.js'), 1500))?.body ?? 'no answer', 'kept');
        check('...the 502 itself when there is no copy',
            (await within(runWorker({ open: async () => ({ match: async () => undefined, put: async () => { } }), fetchImpl: status(502, 'proxy') })('/boot-guard.js'), 1500))?.body ?? 'no answer', 'proxy');
        check('...and a 404 from the server is not covered up by an old copy',
            (await within(runWorker({ open: async () => kept, fetchImpl: status(404, 'gone') })('/theme-boot.js'), 1500))?.body ?? 'no answer', 'gone');

        // A missing file answered with the app's page (a 200): kept under the
        // file's name, every later start would run it as a script.
        const stored = [];
        const recording = { match: async () => undefined, put: async (key) => { stored.push(String(key?.url ?? key)); } };
        const typed = (body, type) => ({ ...answer(body), headers: new Headers({ 'content-type': type }) });
        const pageInstead = runWorker({ open: async () => recording, fetchImpl: async () => typed('<!doctype html>', 'text/html; charset=utf-8') });
        await within(pageInstead('/assets/index-gone.js'), 1500);
        await within(pageInstead('/theme-boot.js'), 1500);
        await new Promise((r) => setTimeout(r, 50));
        check('a page that answers for a script is never kept under its name', stored.join(', '), '');
        const realScript = runWorker({ open: async () => recording, fetchImpl: async () => typed('js', 'text/javascript') });
        await within(realScript('/assets/index-2.js'), 1500);
        await new Promise((r) => setTimeout(r, 50));
        check('...while the script itself is', stored.join(', '), 'http://app.test/assets/index-2.js');
    }
}

console.log('\n--- compression ----------------------------------------------------');

/** The smallest express-shaped response this middleware touches. */
function fakeRes() {
    const headers = new Map();
    const res = {
        headersSent: false,
        writableEnded: false,
        sent: null,
        statusCode: 200,
        vary(v) { headers.set('vary', v); },
        setHeader(k, v) { headers.set(k.toLowerCase(), v); },
        getHeader(k) { return headers.get(k.toLowerCase()); },
        removeHeader(k) { headers.delete(k.toLowerCase()); },
        send(body) { res.sent = body; res.headersSent = true; return res; },
        json(body) { res.sent = body; res.headersSent = true; return res; },
        headers,
    };
    return res;
}
const fakeReq = (encoding) => ({ method: 'GET', headers: encoding ? { 'accept-encoding': encoding } : {}, path: '/' });

// Gzip runs off the main thread, so the answer arrives after `json()`. Waits
// for the send (up to 10 s), not a fixed delay.
const settle = async (res) => {
    for (let waited = 0; waited < 10_000 && res.sent === null; waited += 10) await new Promise((r) => setTimeout(r, 10));
};

{
    const big = { rows: Array.from({ length: 500 }, (_, i) => ({ i, title: `topic ${i}`, mastery: 0.5 })) };

    let res = fakeRes();
    compressJson()(fakeReq('gzip, deflate, br'), res, () => { });
    res.json(big);
    await settle(res);
    ok('a large answer is gzipped', res.getHeader('Content-Encoding') === 'gzip');
    check('and round-trips to the same data', JSON.parse(gunzipSync(res.sent).toString('utf8')), big);
    ok('it says it varies by encoding', res.getHeader('vary') === 'Accept-Encoding');
    ok('it is actually smaller', res.sent.length < JSON.stringify(big).length / 2);

    res = fakeRes();
    compressJson()(fakeReq(''), res, () => { });
    res.json(big);
    await settle(res);
    check('a client that takes no encoding gets plain JSON', res.getHeader('Content-Encoding'), undefined);
    check('...and the right content type', res.getHeader('content-type'), 'application/json; charset=utf-8');

    res = fakeRes();
    compressJson()(fakeReq('gzip'), res, () => { });
    res.json({ ok: true });
    await settle(res);
    check('a tiny answer is not compressed', res.getHeader('Content-Encoding'), undefined);

    // The SSE rule, from the other side: a handler that already started writing
    // must fall through to express untouched.
    res = fakeRes();
    const original = res.json;
    compressJson()(fakeReq('gzip'), res, () => { });
    res.headersSent = true;
    ok('a response already streaming is left alone', res.json !== original ? (res.json({ error: 'late' }), res.sent.error === 'late') : false);
}

{
    // Only `res.json` is wrapped — the write/end pair an SSE handler uses must
    // be exactly what it was.
    const res = fakeRes();
    res.write = function write() { return true; };
    res.end = function end() { return res; };
    const write = res.write, end = res.end;
    compressJson()(fakeReq('gzip'), res, () => { });
    ok('res.write is untouched', res.write === write, 'or every SSE token would be buffered');
    ok('res.end is untouched', res.end === end);
}

console.log('\n--- pre-compressed static ------------------------------------------');

{
    const dist = join(scratch, 'dist');
    mkdirSync(join(dist, 'assets'), { recursive: true });
    writeFileSync(join(dist, 'assets', 'app.js'), 'console.log(1)');
    writeFileSync(join(dist, 'assets', 'app.js.br'), 'brotli-bytes');
    writeFileSync(join(dist, 'assets', 'app.js.gz'), 'gzip-bytes');
    writeFileSync(join(scratch, 'secret.js'), 'not yours');

    const handler = precompressedStatic(dist);
    const drive = (path, encoding) => new Promise((resolve) => {
        const req = { method: 'GET', path, headers: encoding ? { 'accept-encoding': encoding } : {} };
        const res = fakeRes();
        res.sendFile = (p) => { res.file = p; resolve({ res, next: false }); };
        handler(req, res, () => resolve({ res, next: true }));
    });

    let r = await drive('/assets/app.js', 'br, gzip');
    ok('brotli wins when the caller takes it', r.res.getHeader('Content-Encoding') === 'br' && r.res.file.endsWith('.br'));
    check('the content type is the RESOURCE\'s, not the twin\'s', r.res.getHeader('content-type'), 'text/javascript; charset=utf-8');
    check('a hashed asset is immutable', r.res.getHeader('cache-control'), 'public, max-age=31536000, immutable');

    r = await drive('/assets/app.js', 'gzip');
    ok('gzip when brotli is not on offer', r.res.getHeader('Content-Encoding') === 'gzip' && r.res.file.endsWith('.gz'));

    r = await drive('/assets/app.js', '');
    ok('a caller that takes neither falls through to the plain file', r.next);
    check('...and is still told the answer varies', r.res.getHeader('vary'), 'Accept-Encoding');

    r = await drive('/assets/missing.js', 'br');
    ok('a file with no twin falls through', r.next);

    r = await drive('/../secret.js', 'br');
    ok('a path climbing out of dist is refused', r.next, 'never served, never stat-ed');

    let threw = null;
    try { r = await drive('/assets/%.js', 'br'); } catch (e) { threw = e; }
    ok('a path that is not valid percent-encoding falls through', !threw && r.next, threw?.message);

    r = await drive('/api/projects', 'br');
    ok('an API path is not this handler\'s business', r.next);
}

console.log('\n--- installing a new build (the handover) --------------------------');

/**
 * The client half, driven against a fake browser with the browser's own rule: A
 * PLAIN RELOAD DOES NOT ACTIVATE A WAITING SERVICE WORKER. Only `skipWaiting()`
 * or closing every tab does.
 *
 * Asserted is the SEQUENCE across reloads: a reload for an update is preceded by
 * a handover request, a successful handover leaves the new worker in charge, and
 * a handover that never lands stops after one reload and shows the banner
 * instead of looping.
 */
{
    const { buildSync } = await import('esbuild');

    // One bundle so the three modules share state exactly as they do in the app;
    // re-imported with a fresh query per "page load", which is what a reload is.
    const entry = join(scratch, 'update-entry.ts');
    writeFileSync(entry, [
        `export { registerSW, onUpdateReady, documentShell } from ${JSON.stringify(join(repoRoot, 'src/sw-register.ts'))};`,
        `export { watchFreshness, noteServerReconnected } from ${JSON.stringify(join(repoRoot, 'src/utils/freshness.ts'))};`,
        `export { installNewBuild, shouldInstallNow, HANDOVER_GRACE_MS } from ${JSON.stringify(join(repoRoot, 'src/utils/installUpdate.ts'))};`,
    ].join('\n'));
    const outfile = join(scratch, 'update-bundle.mjs');
    buildSync({
        entryPoints: [entry], outfile, bundle: true, format: 'esm', target: 'es2022',
        define: { 'import.meta.env.DEV': 'false' }, logLevel: 'silent',
    });
    const bundleUrl = pathToFileURL(outfile).href;

    const emitter = () => {
        const listeners = new Map();
        return {
            addEventListener: (type, fn) => { (listeners.get(type) ?? listeners.set(type, []).get(type)).push(fn); },
            fire: (type, ev = {}) => (listeners.get(type) ?? []).forEach((fn) => fn(ev)),
        };
    };

    /** A tab: one persistent registration and one sessionStorage across reloads. */
    function openTab({ handoverWorks }) {
        const store = new Map();
        const tab = { reloads: 0, handoversAsked: 0, updateChecks: 0, buildId: 'one-build', caches: new Set(['terramentor-old']) };
        const registration = { installing: null, waiting: null, active: null, ...emitter() };

        // `reg.update()`: the browser re-fetches /sw.js on demand. A worker that
        // the server already has but this page has never asked for arrives here.
        registration.update = async () => {
            tab.updateChecks++;
            if (!tab.unnoticed) return;
            const next = tab.unnoticed;
            tab.unnoticed = null;
            next.state = 'installed';
            registration.waiting = next;
        };
        const container = {
            controller: null, ...emitter(),
            register: async () => registration,
            getRegistration: async () => registration,
            getRegistrations: async () => [registration],
        };

        // `entry` is the shell the worker's build precaches (here one script);
        // `answers` false is a worker from a build before the HOLDS question.
        // The REAL worker's answer is asserted against the emitted sw.js below.
        const worker = (state, entry = '/assets/index-new.js', answers = true) => {
            const w = { state, entry, ...emitter() };
            w.postMessage = (msg, transfer) => {
                if (msg?.type === 'HOLDS') {
                    tab.holdsAsked = (tab.holdsAsked ?? 0) + 1;
                    const yes = Array.isArray(msg.urls) && msg.urls.includes(entry);
                    if (answers) setTimeout(() => transfer?.[0]?.postMessage(yes), 0);
                    return;
                }
                if (msg?.type !== 'SKIP_WAITING') return;
                tab.handoversAsked++;
                if (!handoverWorks) return;
                // A worker is another thread: the message lands after the caller
                // has finished, never inside postMessage. Modelled, because the
                // page uses that gap to arm its fallback.
                setTimeout(() => {
                    registration.waiting = null;     // skipWaiting(): activate + claim
                    registration.active = w;
                    w.state = 'activated';
                    container.controller = w;
                    container.fire('controllerchange');
                }, 0);
            };
            return w;
        };

        const first = worker('activated', '/assets/index-old.js');
        tab.pageEntry = '/assets/index-old.js';
        registration.active = first;
        container.controller = first;

        tab.registration = registration;
        tab.container = container;
        tab.worker = worker;

        tab.load = async () => {
            const win = emitter();
            globalThis.window = Object.assign(win, {
                isSecureContext: true,
                location: { reload: () => { tab.reloads++; } },
                setInterval: () => 0,
                setTimeout: (fn, ms) => setTimeout(fn, ms),
                clearTimeout: (id) => clearTimeout(id),
            });
            globalThis.document = Object.assign(emitter(), {
                visibilityState: 'visible', activeElement: null,
                // Vite's entry tag: the one script this build's document loads.
                baseURI: 'http://localhost/',
                querySelectorAll: (sel) => (/script/.test(sel) ? [{ getAttribute: () => tab.pageEntry }] : []),
            });
            Object.defineProperty(globalThis, 'navigator', { value: { serviceWorker: container }, configurable: true, writable: true });
            globalThis.sessionStorage = {
                getItem: (k) => (store.has(k) ? store.get(k) : null),
                setItem: (k, v) => store.set(k, String(v)),
                removeItem: (k) => store.delete(k),
            };
            globalThis.caches = { keys: async () => [...tab.caches], delete: async (k) => tab.caches.delete(k) };
            globalThis.fetch = async () => ({ ok: true, json: async () => ({ buildId: tab.buildId }) });

            const mod = await import(`${bundleUrl}?load=${Math.random()}`);
            tab.bannered = false;
            const stale = () => {
                if (mod.shouldInstallNow()) mod.installNewBuild();
                else tab.bannered = true;
            };
            mod.onUpdateReady(stale);
            mod.watchFreshness(stale);
            mod.registerSW();
            window.fire('load');
            await new Promise((r) => setTimeout(r, 20));
            tab.grace = mod.HANDOVER_GRACE_MS;
            tab.reconnect = mod.noteServerReconnected;
        };

        tab.newBuildArrives = async (entry, answers) => {
            const next = worker('installing', entry, answers);
            registration.installing = next;
            registration.fire('updatefound');
            next.state = 'installed';
            registration.waiting = next;
            next.fire('statechange');
            // The page asks the new worker which build it is before acting, so
            // wait for what it does (handover or banner) rather than a fixed
            // sleep.
            for (let step = 0; step < 150 && registration.waiting === next && !tab.bannered; step++) {
                await new Promise((r) => setTimeout(r, 10));
            }
            return next;
        };

        tab.settle = () => new Promise((r) => setTimeout(r, tab.grace + 200));
        return tab;
    }

    {
        const tab = openTab({ handoverWorks: true });
        await tab.load();
        check('an up-to-date page does not reload itself', tab.reloads, 0);

        const next = await tab.newBuildArrives();
        check('a waiting worker is asked to take over', tab.handoversAsked, 1);
        ok('...before anything reloads', tab.container.controller === next,
            'reloading first leaves the old worker in charge and the new one waiting — the loop');
        check('the new worker is no longer waiting', tab.registration.waiting, null);

        const reloadsAfterHandover = tab.reloads;
        await tab.load();
        await tab.settle();
        check('the load that follows is done updating', tab.reloads, reloadsAfterHandover);
        ok('...and raises no banner', !tab.bannered);
    }

    {
        // The handover message never arrives. One reload is the fallback doing its
        // job; a second would be the loop starting.
        const tab = openTab({ handoverWorks: false });
        await tab.load();
        await tab.newBuildArrives();
        await tab.settle();
        check('a handover that never lands still reloads, once', tab.reloads, 1);

        await tab.load();
        await tab.settle();
        check('the next load does NOT reload again', tab.reloads, 1);
        ok('...it shows the banner instead', tab.bannered,
            'the person gets a working way through, not an app in a reload loop');

        await tab.load();
        await tab.settle();
        check('and it stays that way', tab.reloads, 1);
    }

    {
        // The usual way a rebuild is noticed here: the server says so first. The
        // browser only re-fetches /sw.js on a navigation, so at this moment
        // nothing is waiting — and reloading to make it notice, then again to
        // hand over, downloads the whole bundle twice (the first reload having
        // purged the cache). One reload is the budget.
        const tab = openTab({ handoverWorks: true });
        await tab.load();
        tab.unnoticed = tab.worker('installing');
        tab.buildId = 'two-builds';

        tab.reconnect();
        await tab.settle();
        ok('a build the browser has not seen yet is looked for', tab.updateChecks >= 1);
        check('...and handed over to, not reloaded past', tab.handoversAsked, 1);
        check('...so the page reloads once, not twice', tab.reloads, 1);
        check('nothing is left waiting', tab.registration.waiting, null);
    }

    {
        // The page has ALREADY loaded the new build (after "Restart to update",
        // or a desktop window opened on the new version). The new worker waits
        // behind the old one; reloading to hand over would flash white for a
        // second load.
        const tab = openTab({ handoverWorks: true });
        tab.pageEntry = '/assets/index-new.js';
        await tab.load();
        const next = await tab.newBuildArrives('/assets/index-new.js');
        await tab.settle();
        ok('a worker of the build already showing is asked whether it is that build', (tab.holdsAsked ?? 0) >= 1);
        check('...and is handed over to', tab.handoversAsked, 1);
        ok('...so it is in charge', tab.container.controller === next);
        check('...with no reload at all', tab.reloads, 0);
        ok('...and no banner', !tab.bannered);
    }

    {
        // The control: the same arrival on a page still showing the OLD build
        // must keep reloading onto the new one, or the check above could pass by
        // never reloading anything.
        const tab = openTab({ handoverWorks: true });
        await tab.load();
        await tab.newBuildArrives('/assets/index-new.js');
        await tab.settle();
        ok('a page on the old build asks the worker first', (tab.holdsAsked ?? 0) >= 1);
        check('...still hands over', tab.handoversAsked, 1);
        check('...and reloads onto the new one, once', tab.reloads, 1);
    }

    {
        // A waiting worker that does not answer (a build older than the question)
        // is treated as a new build.
        const tab = openTab({ handoverWorks: true });
        tab.pageEntry = '/assets/index-new.js';
        await tab.load();
        await tab.newBuildArrives('/assets/index-new.js', false);
        await tab.settle();
        ok('a worker that never answers was asked', (tab.holdsAsked ?? 0) >= 1);
        check('...and is handed over the old way', tab.handoversAsked, 1);
        check('...with its one reload', tab.reloads, 1);
    }

    {
        // The two real halves of the question, not the harness's stand-in: the
        // EMITTED worker's message handler, asked with what the page's own
        // `documentShell` reads out of a document shaped like Vite's index.html.
        const { JSDOM } = (await import('node:module')).createRequire(import.meta.url)('jsdom');
        const vm = await import('node:vm');
        const bundle = {
            'assets/index-A1.js': { type: 'chunk', isEntry: true, imports: ['assets/vendor-react-A1.js'],
                viteMetadata: { importedCss: new Set(['assets/index-A1.css']) } },
            'assets/vendor-react-A1.js': { type: 'chunk', isEntry: false, imports: [], viteMetadata: { importedCss: new Set() } },
            'assets/lazy-A1.js': { type: 'chunk', isEntry: false, imports: [], viteMetadata: { importedCss: new Set() } },
            // Stored for offline, loaded by no first screen: a page of this
            // build has none of it and is this build all the same.
            'assets/on-demand-A1.js': { type: 'chunk', isEntry: false, imports: [], moduleIds: ON_DEMAND.map((m) => `/repo/${m}`), viteMetadata: { importedCss: new Set(['assets/on-demand-A1.css']) } },
            'assets/KaTeX_Main-Regular-A1.woff2': { type: 'asset' },
        };
        let emitted = null;
        serviceWorkerPlugin().generateBundle.call({ emitFile: (f) => { emitted = f; } }, {}, bundle);
        const handlers = {};
        vm.runInNewContext(emitted.source, {
            self: { addEventListener: (type, fn) => { handlers[type] = fn; }, skipWaiting() { }, clients: { claim: async () => { } }, location: { origin: 'http://localhost' } },
            caches: {}, fetch: async () => ({}), setTimeout, clearTimeout, URL, AbortController, console,
        });
        const ask = (data) => {
            let answer;
            handlers.message({ data, ports: [{ postMessage: (v) => { answer = v; } }] });
            return answer;
        };
        const mod = await import(bundleUrl);
        const html = (entry, css) => new JSDOM(`<!doctype html><html><head>
            <script type="module" crossorigin src="${entry}"></script>
            <link rel="modulepreload" crossorigin href="/assets/vendor-react-A1.js">
            <link rel="stylesheet" crossorigin href="${css}">
            <link rel="icon" href="/icons/favicon.svg"><link rel="manifest" href="/manifest.webmanifest">
            </head><body></body></html>`, { url: 'http://localhost/project/3' }).window.document;
        const same = mod.documentShell(html('/assets/index-A1.js', '/assets/index-A1.css'));
        check('the page reads its scripts and stylesheet as paths, nothing else', JSON.stringify(same),
            JSON.stringify(['/assets/index-A1.js', '/assets/vendor-react-A1.js', '/assets/index-A1.css']));
        ok('(the worker stores the on-demand code too)', ['on-demand-A1.js', 'on-demand-A1.css', 'KaTeX_Main-Regular-A1.woff2'].every((f) => emitted.source.includes(`/assets/${f}`)));
        ok('the emitted worker says yes to the page of its own build', ask({ type: 'HOLDS', urls: same }) === true);
        // By the time a slow connection has the new worker installed, the app
        // has started and Vite has added preloads for the parts it opened.
        const started = html('/assets/index-A1.js', '/assets/index-A1.css');
        for (const [rel, href] of [['modulepreload', '/assets/lazy-A1.js'], ['modulepreload', '/assets/lazy-A1.js'], ['stylesheet', '/assets/lazy-A1.css']]) {
            const link = started.createElement('link');
            link.setAttribute('rel', rel);
            link.setAttribute('href', href);
            started.head.appendChild(link);
        }
        ok('...and still yes once that page has loaded more of its own build', ask({ type: 'HOLDS', urls: mod.documentShell(started) }) === true,
            'a no here loads the page a second time, seconds after the update');
        const cssOnly = mod.documentShell(html('/assets/index-A1.js', '/assets/index-B2.css'));
        ok('...and no when only the stylesheet differs (the entry kept its name)', ask({ type: 'HOLDS', urls: cssOnly }) === false);
        const other = mod.documentShell(html('/assets/index-B2.js', '/assets/index-B2.css'));
        ok('...and no to another build', ask({ type: 'HOLDS', urls: other }) === false);
        ok('...and no to an empty or malformed question', ask({ type: 'HOLDS', urls: [] }) === false && ask({ type: 'HOLDS' }) === false);
        const relative = mod.documentShell(new JSDOM('<script type="module" src="assets/index-A1.js"></script>', { url: 'http://localhost/' }).window.document);
        check('a relative src still reads as the path the worker lists', JSON.stringify(relative), JSON.stringify(['/assets/index-A1.js']));
    }

    {
        // The prompt that owns the stale handler unmounts when the app locks
        // (a 401, Log out) and mounts again after the login. The watcher starts
        // once per page, so the handler of the SECOND mount has to be the one
        // that is called, or the banner never shows on a page that was locked.
        const freshEntry = join(scratch, 'fresh-entry.ts');
        writeFileSync(freshEntry, `export { watchFreshness, checkFreshness, canReloadNow, holdReload } from ${JSON.stringify(join(repoRoot, 'src/utils/freshness.ts'))};`);
        const freshOut = join(scratch, 'fresh-bundle.mjs');
        buildSync({ entryPoints: [freshEntry], outfile: freshOut, bundle: true, format: 'esm', target: 'es2022', logLevel: 'silent' });
        const freshUrl = pathToFileURL(freshOut).href;

        let serverBuild = 'build-a';
        globalThis.window = Object.assign(emitter(), { setInterval: () => 0 });
        globalThis.document = Object.assign(emitter(), { visibilityState: 'visible', activeElement: null });
        globalThis.fetch = async () => ({ ok: true, json: async () => ({ buildId: serverBuild }) });

        const mod = await import(`${freshUrl}?watch=${Math.random()}`);
        const calls = { first: 0, second: 0 };
        mod.watchFreshness(() => { calls.first++; });
        await new Promise((r) => setTimeout(r, 20));
        mod.watchFreshness(() => { calls.second++; });
        serverBuild = 'build-b';
        await mod.checkFreshness(true);
        check('a handler from a mount that is gone is not called', calls.first, 0);
        check('the newest mounted handler hears about the new build', calls.second, 1);
        await mod.checkFreshness(true);
        check('...once per build', calls.second, 1);

        // The build changes WHILE the prompt is unmounted (the lock screen is
        // up; /api/build is public). Nobody can be told, and the mismatch is not
        // raised again, so it is held until the prompt mounts.
        const gone = { calls: 0 };
        const unmount = mod.watchFreshness(() => { gone.calls++; });
        unmount?.();
        serverBuild = 'build-c';
        await mod.checkFreshness(true);
        check('a build that changes while the prompt is unmounted calls nobody', gone.calls, 0);
        const remounted = { calls: 0 };
        mod.watchFreshness(() => { remounted.calls++; });
        check('...the prompt that mounts next is told at once', remounted.calls, 1);
        const later = { calls: 0 };
        mod.watchFreshness(() => { later.calls++; });
        check('...and told only once', later.calls, 0);

        // A page loaded from an old cached shell, whose very first /api/build
        // answer is already the next build. Its own stamp is the baseline, so
        // that first answer is news; without a stamp (dev) it is the baseline.
        const { JSDOM: PageDom } = (await import('node:module')).createRequire(import.meta.url)('jsdom');
        const firstAnswer = async (pageHtml) => {
            globalThis.document = new PageDom(pageHtml).window.document;
            serverBuild = 'ffffffffffffffff';
            const page = await import(`${freshUrl}?stamped=${Math.random()}`);
            const seen = { calls: 0 };
            page.watchFreshness(() => { seen.calls++; });
            await new Promise((r) => setTimeout(r, 20));
            return seen.calls;
        };
        check('a page whose own build is not the server\'s is stale on the first answer', await firstAnswer(stampedPage), 1);
        check('...and a page with no stamp takes the first answer as its own', await firstAnswer('<!doctype html><head></head>'), 0);
        globalThis.document = Object.assign(emitter(), { visibilityState: 'visible', activeElement: null });

        // canReloadNow against real DOM elements. A focused control whose value
        // is not something typed ("on" on a checkbox, "100" on a slider) must
        // not hold the reload; a field with text in it must.
        const { JSDOM } = (await import('node:module')).createRequire(import.meta.url)('jsdom');
        const doc = new JSDOM('<!doctype html><body></body>').window.document;
        const focused = (tag, { type, value, editable } = {}) => {
            const el = doc.createElement(tag);
            if (type !== undefined) el.setAttribute('type', type);
            if (value !== undefined) el.value = value;
            if (editable) {
                el.textContent = value ?? '';
                Object.defineProperty(el, 'isContentEditable', { value: true });   // jsdom has no layout of its own
            }
            globalThis.document.activeElement = el;
            return mod.canReloadNow();
        };
        check('a text box with text in it holds the reload', focused('input', { type: 'text', value: 'half a note' }), false);
        check('...an input with no type is a text box', focused('input', { value: 'half a note' }), false);
        for (const type of ['search', 'email', 'url', 'tel', 'password', 'number']) {
            check(`...so does ${type}`, focused('input', { type, value: type === 'number' ? '12' : 'x' }), false);
        }
        check('...a textarea with text in it', focused('textarea', { value: 'half a note' }), false);
        check('...an editable div with text in it', focused('div', { editable: true, value: 'half a note' }), false);
        check('an empty text box does not', focused('input', { type: 'text', value: '' }), true);
        check('...nor a whitespace-only textarea', focused('textarea', { value: '  ' }), true);
        check('...nor an empty editable div', focused('div', { editable: true, value: '' }), true);
        for (const type of ['checkbox', 'radio', 'range', 'button', 'file', 'color']) {
            check(`a focused ${type} input does not hold it`, focused('input', { type, ...(type === 'button' ? { value: 'Save' } : {}) }), true);
        }
        // A number box reads '' for "1e" while it is half typed, though the person
        // has typed something; the browser says so through `validity.badInput`.
        {
            const half = doc.createElement('input');
            half.setAttribute('type', 'number');
            Object.defineProperty(half, 'validity', { value: { badInput: true } });   // jsdom does not parse a number box
            globalThis.document.activeElement = half;
            check('...a number box holding a half-typed number', mod.canReloadNow(), false);
        }
        check('a focused button does not', focused('button', { value: 'Save' }), true);
        globalThis.document.activeElement = null;
        check('a registered hold still does', (() => { const release = mod.holdReload('a stream'); const held = mod.canReloadNow(); release(); return held; })(), false);
        check('...and lets go on release', mod.canReloadNow(), true);
    }
}

console.log('\n--- the update banner is placed top centre, under the header -------');

{
    // The banner shows exactly when a reload is held back: a review session, an
    // assistant answer, unsaved text. Those screens keep their rating buttons,
    // the composer and the task dock at the bottom centre, so the banner is a
    // fixed top-centre card under the header and never anchored to the bottom.
    const prompt = readFileSync(join(repoRoot, 'src', 'components', 'UpdatePrompt.tsx'), 'utf8');
    const wrapper = prompt.match(/className="(fixed [^"]*)"/)?.[1] ?? '';
    ok('the banner is a fixed overlay', wrapper !== '');
    ok('it is not anchored to the bottom of the screen', !/\bbottom-\S+/.test(wrapper) && !/paddingBottom/.test(prompt), wrapper);
    ok('it is anchored to the top, below the 3.5rem header',
        /\btop-0\b/.test(wrapper) && /paddingTop:\s*'calc\(3\.5rem \+ var\(--safe-top\)/.test(prompt), wrapper);
    // Centred on the app column, like the task dock: centred on the window, it
    // straddles a docked assistant and covers the start of its text.
    ok('it stops at a docked assistant (end edge = --assistant-w), not the window edge',
        /\bstart-0\b/.test(wrapper) && !/\binset-x-0\b/.test(wrapper) && /insetInlineEnd:\s*'var\(--assistant-w, 0px\)'/.test(prompt), wrapper);
}

console.log('\n--- the container build can reach the plugins ------------------------');

/*
 * The image builds the frontend INSIDE Docker (`RUN npm run build`), so every
 * file vite.config.ts imports must survive .dockerignore. Excluding `tools/`
 * breaks only this path, with a "Could not resolve" error that reads like a
 * broken dependency.
 *
 * Asserted from the CONFIG, not a list of filenames, so a new plugin is covered
 * when added.
 */
{
    const viteConfig = readFileSync(join(repoRoot, 'vite.config.ts'), 'utf8');
    const imported = [...viteConfig.matchAll(/from\s+'\.\/(tools\/[A-Za-z0-9._/-]+)'/g)].map((m) => m[1]);
    ok('vite.config.ts imports from tools/ at all', imported.length > 0, `${imported.length} found`);

    // The whole transitive set: a plugin may import a sibling (compressPlugin
    // imports precompress.mjs), and a sibling left out of the context fails
    // exactly the same way one line further in.
    const reachable = new Set();
    const walk = (rel) => {
        if (reachable.has(rel) || !existsSync(join(repoRoot, rel))) return;
        reachable.add(rel);
        const src = readFileSync(join(repoRoot, rel), 'utf8');
        for (const m of src.matchAll(/from\s+'(\.[A-Za-z0-9._/-]+)'/g)) {
            reachable.add(join(dirname(rel), m[1]).split('\\').join('/'));
            walk(join(dirname(rel), m[1]).split('\\').join('/'));
        }
    };
    for (const rel of imported) walk(rel);

    for (const rel of reachable) ok(`${rel} is on disk`, existsSync(join(repoRoot, rel)));

    /* .dockerignore's own rules, reduced to the question being asked: does any
     * line exclude one of these paths, and is it un-done by a later `!` line?
     * Last match wins, which is Docker's rule and NOT git's. */
    const dockerignore = readFileSync(join(repoRoot, '.dockerignore'), 'utf8')
        .split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    const excluded = (path) => {
        let verdict = false;
        for (const raw of dockerignore) {
            const negate = raw.startsWith('!');
            const pattern = (negate ? raw.slice(1) : raw).replace(/\/$/, '');
            const hit = path === pattern
                || path.startsWith(`${pattern}/`)
                || (pattern.startsWith('*.') && path.endsWith(pattern.slice(1)) && !path.includes('/'))
                || path.split('/').pop() === pattern;
            if (hit) verdict = !negate;
        }
        return verdict;
    };

    // The control: the rule only means something if it can say yes as well as no.
    ok('the matcher does exclude what .dockerignore excludes', excluded('temp/scratch.mjs'));
    ok('...and a negated root file survives', !excluded('package.json'));

    for (const rel of reachable) {
        ok(`${rel} survives .dockerignore`, !excluded(rel));
    }
}

console.log('\n--- installing an update ends in one load of the new version ---');
{
    // The real src/utils/updateMoment.ts, with a server that answers from a
    // script and a film that only writes down what it is told.
    const { build } = await import('esbuild');
    const outfile = join(scratch, 'moment-bundle.mjs');
    await build({
        entryPoints: [join(repoRoot, 'src/utils/updateMoment.ts')], outfile, bundle: true, format: 'esm', target: 'es2022',
        define: { 'import.meta.env.DEV': 'false' }, logLevel: 'silent',
        plugins: [{
            name: 'stubs', setup(b) {
                b.onResolve({ filter: /(\/i18n|useDesktop)$/ }, (a) => ({ path: a.path, namespace: 'stub' }));
                b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export default { t: (s) => s }; export const pingNow = () => globalThis.__pinged?.();' }));
            },
        }],
    });
    const realTimeout = globalThis.setTimeout;
    const realNow = Date.now;
    /** Press Restart on a page that knows `from`; `server(n)` is the n-th answer to "which version?" (null: away, an object: that body with a 403).
     *  `resumed`: the page was loaded by hand in the middle of it instead, or (`phase` 'reloading') is the new version's own.
     *  `hidden`: nobody is looking at the tab until the film has been waiting for them. `oldFilm`: it cannot do `finish` yet.
     *  `noFilm`: its file never came. `page`: the build this page was loaded from.
     *  `lost`: the new version's worker takes over as the page is being left, and the load goes with the old one; a number: so many loads are lost. */
    const install = async ({ from, server, result = () => null, resumed = false, phase = 'installing', hidden = false, oldFilm = false, noFilm = false, page: ownBuild = phase === 'reloading' ? 'the-new-build' : 'the-old-build', noBuild = false, lost = 0 }) => {
        const seen = { pings: 0, whileHidden: null, asked: 0, last: undefined, reloadedOn: [], film: [], said: [], queued: [] };
        const film = {
            active: false, record: null, ready() { },
            start() { film.active = true; seen.film.push('start'); }, say(line) { if (seen.said.at(-1) !== line) seen.said.push(line); }, carry() { seen.film.push('carry'); }, finish(title, line) { seen.film.push(`${title}: ${line}`); },
            leave: async () => { film.active = false; seen.film.push('leave'); }, drop() { },
        };
        if (oldFilm) delete film.finish;
        let filmLeft = () => { };
        const left = new Promise((r) => { filmLeft = r; });
        const leave = film.leave;
        film.leave = async () => { await leave(); filmLeft('left'); };
        const looks = new Set();
        const page = {
            querySelector: () => ({ getAttribute: () => ownBuild }),
            createElement: () => ({ remove() { } }), head: { appendChild: (script) => queueMicrotask(() => script.onerror()) },
            visibilityState: hidden ? 'hidden' : 'visible', addEventListener: (_, f) => looks.add(f), removeEventListener: (_, f) => looks.delete(f) };
        globalThis.document = page;
        globalThis.__pinged = () => { seen.pings++; };
        let loaded = () => { };
        const load = new Promise((r) => { loaded = r; });
        globalThis.window = { terramentorMoment: noFilm ? undefined : film, location: { reload: () => {
            seen.reloadedOn.push(seen.last);
            if (seen.reloadedOn.length <= lost) { if (seen.reloadedOn.length === 1) worker.dispatchEvent(new Event('controllerchange')); }
            else loaded('loaded');
        } } };
        globalThis.location = { hostname: 'pc.example' };
        const worker = new EventTarget();
        Object.defineProperty(globalThis, 'navigator', { value: { serviceWorker: worker }, configurable: true, writable: true });
        globalThis.fetch = async (path) => {
            if (path === '/api/version') { seen.last = server(++seen.asked); if (!seen.last) throw new TypeError('Failed to fetch'); if (typeof seen.last === 'object') return { ok: false, status: 403, json: async () => seen.last }; return { ok: true, status: 200, json: async () => ({ version: seen.last }) }; }
            if (path === '/api/updates') return { ok: true, status: 200, json: async () => ({ install: { result: result(seen.asked) } }) };
            return { ok: true, status: 200, text: async () => '<html></html>', json: async () => (path === '/api/build' ? { buildId: noBuild ? null : 'the-new-build' } : {}) };
        };
        // The clock stands still until the test moves it to the next timer
        // that is due, once everything that needs no time has run.
        let now = Date.UTC(2026, 0, 5, 9);
        let timers = [];
        globalThis.setTimeout = (fn, ms = 0, ...a) => { timers.push({ at: now + ms, run: () => fn(...a) }); };
        Date.now = () => now;
        /** Move the clock until `done()`, or for `ms`. */
        const run = async (done, ms = 10 * 60_000) => {
            const until = now + ms;
            for (;;) {
                await new Promise((r) => setImmediate(r));
                if (done()) return true;
                const next = timers.reduce((a, b) => (!a || b.at < a.at ? b : a), null);
                if (!next || next.at > until) { now = until; return false; }
                timers = timers.filter((t) => t !== next);
                now = Math.max(now, next.at);
                next.run();
            }
        };
        try {
            const { runUpdate, finishUpdateMoment, afterUpdateMoment } = await import(`${pathToFileURL(outfile).href}?run=${Math.random()}`);
            let stayed = new Promise(() => { });
            if (resumed) {
                Object.assign(film, { active: true, record: { version: '1.11.0', from, before: null, started: Date.now(), phase } });
                finishUpdateMoment(Promise.resolve());
            } else stayed = runUpdate({ version: '1.11.0', shownVersion: '1.11.0', from, before: null, simple: false, stayed: async (...told) => { seen.stayed = told; seen.film.push('window brought up to date'); } });
            // What UpdatePrompt does when it sees the new build by itself.
            afterUpdateMoment(() => seen.queued.push('ran'));
            if (hidden) {
                // Until it waits for the person, or has left without them.
                await run(() => looks.size || !film.active);
                seen.whileHidden = [...seen.film];
                page.visibilityState = 'visible';
                [...looks].forEach((f) => f());
            }
            let ended = false;
            seen.end = 'HUNG';
            void Promise.race([stayed, load, ...(phase === 'reloading' ? [left] : [])]).then((end) => { seen.end = end; ended = true; });
            await run(() => ended);
            // A second load would come within the next polls: ten seconds of them.
            await run(() => false, 10_000);
        } finally { globalThis.setTimeout = realTimeout; Date.now = realNow; delete globalThis.document; delete globalThis.__pinged; }
        return seen;
    };
    const around = (n) => (n <= 2 ? '1.10.0' : n <= 4 ? null : '1.11.0');
    const plain = await install({ from: '1.10.0', server: around });
    check('the page loads once, when the new version answers', plain.reloadedOn, ['1.11.0']);
    check('...with the film kept for the page that follows', plain.film, ['start', 'carry']);
    check('...and the app\'s own reload for a new build is held back, not a second one', plain.queued, []);
    const lost = await install({ from: '1.10.0', server: around, lost: 1 });
    check('a load that is lost to the new worker taking over is asked for once more', [lost.end, lost.reloadedOn], ['loaded', ['1.11.0', '1.11.0']]);
    const gone = await install({ from: '1.10.0', server: (n) => (n > 5 && n < 9 ? null : around(n)), lost: 2 });
    check('one that is lost again is asked for later, from a server that is there', [gone.end, gone.reloadedOn, gone.asked], ['loaded', ['1.11.0', '1.11.0', '1.11.0'], 9]);
    check('...with the film told that it takes longer', [gone.film, gone.said.at(-1)?.startsWith('This is taking longer than usual.')], [['start', 'carry'], true]);
    const byHand = await install({ from: '1.10.0', server: around, resumed: true });
    check('a page loaded by hand in the middle waits on, and loads the new version once', [byHand.reloadedOn, byHand.film], [['1.11.0'], ['carry']]);
    const after = await install({ from: '1.10.0', server: () => '1.11.0', resumed: true, phase: 'reloading' });
    check('the new version says it is there before the film leaves, and loads nothing more', [after.reloadedOn, after.film], [[], ['Updated: Terramentor 1.11.0', 'leave']]);
    const other = await install({ from: '1.10.0', server: () => '1.10.0', resumed: true, phase: 'reloading' });
    check('...but not while another version is the one answering', other.film, ['leave']);
    const kept = await install({ from: '1.10.0', server: () => '1.11.0', resumed: true, phase: 'reloading', page: 'the-old-build' });
    check('...nor while this page is still the version before', [kept.film, kept.queued], [['leave'], ['ran']]);
    const untold = await install({ from: '1.10.0', server: () => '1.11.0', resumed: true, phase: 'reloading', noBuild: true });
    check('...nor when nobody can say which build the server has', [untold.reloadedOn, untold.film], [[], ['leave']]);
    const away = await install({ from: '1.10.0', server: () => '1.11.0', resumed: true, phase: 'reloading', hidden: true });
    check('...and to someone in another tab once they are back', [away.whileHidden, away.film], [[], ['Updated: Terramentor 1.11.0', 'leave']]);
    const older = await install({ from: '1.10.0', server: () => '1.11.0', resumed: true, phase: 'reloading', oldFilm: true });
    check('a film from an older version that cannot say it still leaves, and what was held back runs', [older.film, older.queued], [['leave'], ['ran']]);
    const refused = await install({ from: '1.10.0', server: (n) => (n > 4 && n < 8 ? { error: 'no' } : around(n)) });
    check('an answer with no version in it is not a new version', refused.reloadedOn, ['1.11.0']);
    // Open since before an earlier update: the server still running is already
    // "another version" than this page's, and is about to go away.
    const old = await install({ from: '1.9.0', server: around });
    check('a tab that knows an even older version waits for the new one too', old.reloadedOn, ['1.11.0']);
    const back = await install({ from: '1.10.0', server: (n) => (n <= 2 || n > 4 ? '1.10.0' : null), result: (n) => (n > 5 ? { ok: false, at: 'now', reason: 'why' } : null) });
    check('an update that was put back loads nothing, brings the window up to date under the film, then leaves', [back.reloadedOn, back.film, back.end?.reason], [[], ['start', 'window brought up to date', 'leave'], 'why']);
    check('...and what was held back runs then', back.queued, ['ran']);
    check('...and the launcher hears from the window as soon as the old version answers again', back.pings, 1);
    const oldBack = await install({ from: '1.9.0', server: (n) => (n <= 2 || n > 4 ? '1.10.0' : null), result: (n) => (n > 5 ? { ok: false, at: 'now', reason: 'why' } : null) });
    check('...also in a tab that knows an even older version', [oldBack.reloadedOn, oldBack.end?.reason], [[], 'why']);
    const silent = await install({ from: '1.10.0', server: (n) => (n <= 2 || n > 4 ? '1.10.0' : null) });
    check('the old version back with no word about it ends the wait', [silent.reloadedOn, silent.end], [[], null]);
    check('...and the window is told so, to say it', silent.stayed, [null, false, null]);
    // Loaded by hand once the old version was back, its result already cleared.
    const missed = await install({ from: '1.10.0', server: () => '1.10.0', resumed: true });
    check('...also on a page that never saw the server go away', [missed.reloadedOn, missed.film, missed.queued], [[], ['leave'], ['ran']]);
    const slow = await install({ from: '1.10.0', server: (n) => (n <= 80 ? '1.10.0' : n <= 90 ? null : '1.11.0') });
    check('...but an old version slow to go away is waited for', slow.reloadedOn, ['1.11.0']);
    const never = await install({ from: '1.10.0', server: (n) => (n <= 2 ? '1.10.0' : null) });
    check('a server that stays away: no load, and each longer wait is said, with the progress safe', [never.reloadedOn, never.said.length, never.said.every((s) => s.includes('Your progress is safe.'))], [[], 2, true]);
    check('...and it can be waited for as long as the person likes', never.end, 'HUNG');
    const blind = await install({ from: '1.10.0', server: (n) => (n <= 2 ? '1.10.0' : null), noFilm: true });
    check('...but with no film to close, the wait ends by itself, says so, and what was held back runs', [blind.end, blind.stayed?.[2]?.includes('Your progress is safe.'), blind.queued], [null, true, ['ran']]);
}

{
    // The dialog can close while the film's file is still on its way.
    const late = async (again) => {
        const { loadUpdateMoment, putUpdateMomentAway } = await import(`${pathToFileURL(join(scratch, 'moment-bundle.mjs')).href}?late=${again}`);
        const built = [];
        let script;
        globalThis.window = {};
        globalThis.document = { createElement: () => (script = {}), head: { appendChild() { } } };
        const arrived = loadUpdateMoment(false);
        putUpdateMomentAway();
        if (again) void loadUpdateMoment(true);
        globalThis.window.terramentorMoment = { ready: (on, simple) => built.push([on, simple]) };
        script.onload();
        await arrived;
        return built;
    };
    check('a film that arrives after the dialog closed is not built', await late(false), []);
    check('...and is once the dialog is open again, with the logo asked for last', await late(true), [[true, true]]);
    delete globalThis.document;
}

try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold a handle */ }

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
