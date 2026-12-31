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
    check('__ENGINE__ appears exactly once in the template',
        (template.match(/__ENGINE__/g) || []).length, 1);
    check('__LANGUAGES__ appears exactly once in the template',
        (template.match(/__LANGUAGES__/g) || []).length, 1);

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
        !/__(BUILD|PRECACHE|STARTUP|ENGINE|LANGUAGES)__/.test(first.source));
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
        // The other screens, which the app fetches after the first one's answers.
        const app = src('../App.tsx');
        const screens = [...app.match(/const preload = \(\) => \{[\s\S]*?\n        \};/)[0].matchAll(/preloadRouteChunk\(k\("[^"]+"\), (\w+)\)/g)]
            .map(m => app.match(new RegExp(`const ${m[1]} = \\(\\) => import\\('\\./components/([\\w/]+)'\\)`))[1]);
        ok('(the idle preload names the screens a course is opened on)', screens.includes('Workspace') && screens.includes('ProjectsGrid'), screens.join(' '));
        const imported = [
            ...screens,
            ...[...src('ScheduleModalHost.tsx').matchAll(/=> import\('\.\/([\w/]+)'\)/g)].map(m => m[1]),
            ...[...src('feed/feedCards.tsx').matchAll(/await import\('\.\/([\w/]+)'\)/g)].map(m => `feed/${m[1]}`),
            ...[...src('overlays.tsx').matchAll(/=> withFonts\(import\('\.\/([\w/]+)'\)\)/g)].map(m => m[1]),
            ...[...src('../offline/askEngine.ts').matchAll(/\?\?= import\('\.\/(\w+)'\)/g)].map(m => `src/offline/${m[1]}`),
        ].sort();
        check('every on-demand import is on the worker\'s list, and nothing else',
            ON_DEMAND.map(f => f.replace(/^src\/components\/|\.tsx?$/g, '')).sort(), imported);
        const css = (...files) => ({ importedCss: new Set(files) });
        const real = {
            'assets/index-9.js': { type: 'chunk', isEntry: true, imports: [], moduleIds: ['Z:/app/src/main.tsx'], viteMetadata: css() },
            'assets/vendor-katex-9.js': { type: 'chunk', isEntry: false, imports: [], moduleIds: ['Z:/app/node_modules/katex/k.js'], viteMetadata: css('assets/vendor-katex-9.css') },
            'assets/lazy-route-9.js': { type: 'chunk', isEntry: false, imports: [], moduleIds: ['Z:/app/src/views/X.tsx'], viteMetadata: css() },
            'assets/nl-9-x.js': { type: 'chunk', isEntry: false, imports: [], facadeModuleId: 'Z:\\app\\src\\locales\\nl.json', moduleIds: ['Z:/app/src/locales/nl.json'], viteMetadata: css() },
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
        check('the worker knows the file of each interface language', JSON.parse(emit(real).source.match(/const LANGUAGES = (\[.*?\]);/)[1]), ['/assets/nl-9-x.js']);
        ok('...and does not precache it', !listed.includes('/assets/nl-9-x.js'));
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
    /** The document of a build whose entry script is this one. */
    const pageOf = (entry) => `<!DOCTYPE html>\n<html lang="en">\n\n<head>\n<script src="/boot-guard.js"></script><script type="module" crossorigin src="/assets/${entry}"></script><link rel="stylesheet" crossorigin href="/assets/index-1.css"></head><body></body></html>`;
    const navigate = async ({ status = 200, redirected = false, headers = { 'content-type': 'text/html; charset=utf-8' }, path = '/projects', html = pageOf('index-1.js') } = {}) => {
        const puts = [];
        const listeners = {};
        const cache = { put: async (key) => { puts.push(key); }, match: async () => undefined, add: async () => { } };
        const res = { ok: status >= 200 && status < 300, status, redirected, type: 'basic', headers: new Headers(headers), clone() { return this; }, text: async () => html };
        runInNewContext(first.source, {
            self: { addEventListener: (type, fn) => { listeners[type] = fn; }, location: { origin: 'http://app.test' } },
            caches: { open: async () => cache, keys: async () => [], delete: async () => true },
            fetch: async () => res,
            AbortController, URL, setTimeout, clearTimeout, Response: { error: () => ({ type: 'error' }) },
        });
        let answered;
        listeners.fetch({ request: { method: 'GET', mode: 'navigate', url: `http://app.test${path}` }, respondWith: (p) => { answered = p; } });
        const got = await answered;
        await new Promise((r) => setTimeout(r, 5));
        return { puts, got, res };
    };
    {
        const fine = await navigate();
        check('a page that loads is kept as the offline shell', fine.puts, ['/']);
        ok('...and is what the navigation gets', fine.got === fine.res);
        const bad = await navigate({ status: 502 });
        check('a proxy\'s 502 is NOT kept as the offline shell', bad.puts, []);
        ok('...but the page still sees the answer the network gave', bad.got === bad.res);
        // A worker about to be replaced is asked for the new build's page too.
        check('nor another build\'s page, whose files are not beside it', (await navigate({ html: pageOf('index-2.js') })).puts, []);
        check('nor a page that is not the app at all', (await navigate({ html: '<html><head></head>closed for the night</html>' })).puts, []);
        check('nor is a page reached by a redirect', (await navigate({ redirected: true })).puts, []);
        check('nor a page that says it is not the app\'s own', (await navigate({ headers: { 'content-type': 'text/html', 'X-Not-App-Shell': '1' } })).puts, []);
        // A file opened as a page is not the shell: kept under '/', it would be
        // what an offline launch shows instead of the app.
        check('nor a file that is not a page', (await navigate({ headers: { 'content-type': 'image/svg+xml' } })).puts, []);
        check('nor an answer that does not say what it is', (await navigate({ headers: {} })).puts, []);
        // A hosted site has pages of its own at the app's address. Fetched by the worker they are no page load to
        // the server any more, and one kept as the shell would open in place of the app.
        for (const path of ['/connect', '/connect?challenge=x', '/site/sign-in', '/site/account']) {
            const own = await navigate({ path });
            check(`${path} is left to the browser and not kept`, [own.puts, own.got === undefined], [[], true]);
        }
        const callback = await navigate({ path: '/connect/openrouter?code=x' });
        check('/connect/openrouter is a page of the app', [callback.puts, callback.got === callback.res], [['/'], true]);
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
                match: async () => undefined, keys: async () => [],
            };
            runInNewContext(first.source, {
                self: { addEventListener: (type, fn) => { listeners[type] = fn; }, location: { origin: 'http://app.test' } },
                caches: { has: async () => false, open: async () => cache, keys: async () => [], delete: async () => true },
                fetch: async (url) => answer(url),
                AbortController, URL, setTimeout, clearTimeout,
            });
            let installing;
            listeners.install({ waitUntil: (p) => { installing = p; } });
            await installing;
            return puts;
        };
        const page = (type, { redirected = false, entry = '/assets/index-1.js' } = {}) => ({
            ok: true, status: 200, redirected, ...typed(type), clone() { return this; }, text: async () => `<script type="module" src="${entry}"></script>`,
        });
        const puts = await install(page('text/html', { redirected: true }));
        ok('install keeps the entry script', puts.includes('/assets/index-1.js'));
        ok('install does NOT keep a redirected \'/\' as the shell', !puts.includes('/'));
        ok('...nor a precache url that failed', !puts.includes('/theme-boot.js'));
        ok('...nor a page that answered for a script', !puts.includes('/lang-boot.js'), puts.join(', '));
        ok('...nor a \'/\' that is not a page', !(await install(page('application/json'))).includes('/'));
        ok('...nor a \'/\' of another build, whose files this one does not have', !(await install(page('text/html', { entry: '/assets/index-2.js' }))).includes('/'));
        ok('install keeps a \'/\' that is the page', (await install(page('text/html; charset=utf-8'))).includes('/'));
    }

    // The study engine (tools/vite-plugin-engine.mjs) is only for a device that
    // keeps a course, and that device must never be without the one its page asks for.
    {
        const [code, wasm] = ['/assets/study-engine-1a.js', '/assets/study-sqlite-1a.wasm'];
        const locale = (name) => ({ type: 'chunk', isEntry: false, imports: [], facadeModuleId: `Z:/app/src/locales/${name}.json`, viteMetadata: { importedCss: new Set() } });
        const { source } = emit({ ...bundleOf('assets/index-1.js'), [code.slice(1)]: { type: 'asset' }, [wasm.slice(1)]: { type: 'asset' }, 'assets/nl-1a.js': locale('nl'), 'assets/ja-1a.js': locale('ja'), 'assets/zh-1a.js': locale('zh'), 'assets/zh-Hant-1a.js': locale('zh-Hant') });
        const CACHE = `terramentor-${source.match(/const BUILD = '(\w+)'/)[1]}`;
        check('the worker knows the engine\'s two files', JSON.parse(source.match(/const ENGINE = (\[.*?\]);/)[1]), [code, wasm]);
        ok('...and does not precache them', !/study-/.test(source.match(/const PRECACHE = (\[.*?\]);/s)[1]));

        const pathOf = (key) => new URL(typeof key === 'string' ? key : key.url, 'http://app.test').pathname;
        const answer = (body, { status = 200, type = 'text/javascript' } = {}) => ({ ok: status < 400, status, redirected: false, type: 'basic', headers: new Headers({ 'content-type': type }), body, clone() { return this; }, text: async () => body, blob: async () => new Blob([body]) });
        /** A device with these caches (`{ name: [paths] }`), and `network(path)` behind it; `windows` it has open, and the `others` of its workers. */
        const device = (names, network, { windows = 1, others = {} } = {}) => {
            const held = new Map(Object.entries(names).map(([name, paths]) => [name, new Map(paths.map((p) => [p, answer(`kept ${p}`)]))]));
            const asked = [], listeners = {};
            const cacheOf = (files) => ({
                match: async (key) => files.get(pathOf(key)), put: async (key, res) => { files.set(pathOf(key), res); },
                delete: async (key) => files.delete(pathOf(key)), keys: async () => [...files.keys()].map((p) => ({ url: `http://app.test${p}` })),
            });
            runInNewContext(source, {
                self: { addEventListener: (type, fn) => { listeners[type] = fn; }, location: { origin: 'http://app.test' }, registration: { installing: null, waiting: null, ...others }, clients: { claim: async () => { }, matchAll: async () => Array(windows).fill({}) } },
                caches: {
                    has: async (name) => held.has(name), keys: async () => [...held.keys()], delete: async (name) => held.delete(name),
                    open: async (name) => { if (!held.has(name)) held.set(name, new Map()); return cacheOf(held.get(name)); },
                    match: async (key, { cacheName }) => held.get(cacheName)?.get(pathOf(key)),
                },
                fetch: async (key) => { asked.push(pathOf(key)); return network(pathOf(key)); },
                AbortController, URL, setTimeout, clearTimeout, Response,
            });
            return {
                asked, has: (name) => held.has(name), files: (name) => [...(held.get(name)?.keys() ?? [])].sort(),
                run: async (type) => { let work; listeners[type]({ waitUntil: (p) => { work = p; } }); await work; },
                /** What it says to a page that has loaded `urls`, and the shell `shell`, and opens its courses with `engine`: each word, with what it had asked for by then. */
                words: async (urls, shell = ['/assets/index-1.js'], engine) => {
                    const said = []; let work;
                    listeners.message({ data: { type: 'KEEP', urls, shell, engine }, ports: [{ postMessage: (a) => { said.push([a, asked.length]); } }], waitUntil: (p) => { work = p; } });
                    await work; return said;
                },
                async keep(...of) { return (await this.words(...of)).at(-1)[0]; },
                get: async (path, range) => {
                    let got; listeners.fetch({ request: { method: 'GET', mode: 'no-cors', url: `http://app.test${path}`, headers: new Headers(range ? { range } : {}) }, respondWith: (p) => { got = p; } });
                    const res = await got; await new Promise((r) => setTimeout(r, 0)); return res;
                },
            };
        };
        const pageOf = (entry) => answer(`<script type="module" crossorigin src="${entry}"></script>`, { type: 'text/html' });
        const fine = (path) => (path === '/' ? pageOf('/assets/index-1.js') : answer(`sent ${path}`));
        const gone = () => { throw new TypeError('Failed to fetch'); };
        const OFFLINE = 'terramentor-offline';

        const without = device({}, fine);
        await without.run('install');
        ok('a device with no course does not load the engine', !without.asked.some((p) => p.includes('study-')), without.asked.join(' '));
        check('...and one asked for goes to the network', (await without.get(code)).body, `sent ${code}`);
        ok('...without that making the cache that says "a course is kept here"', !without.has(OFFLINE));
        check('...or filling the build\'s own', without.files(CACHE).filter((p) => p.includes('study-')), []);

        // A course's pictures and sounds come from the phone, a sound in the pieces a player asks for.
        const media = `/api/media/${'a'.repeat(64)}`, heard = device({ 'terramentor-media': [media] }, gone);
        const part = async (range) => { const r = await heard.get(media, range); return [r.status, r.headers.get('content-range'), await r.text()]; };
        check('a picture or sound that is here is answered without the computer', [(await heard.get(media)).body, heard.asked], [`kept ${media}`, []]);
        check('...the piece that is asked for, from the start, from the end, or none past it',
            [await part('bytes=0-3'), await part('bytes=-4'), await part('bytes=999-')], [[206, 'bytes 0-3/80', 'kept'], [206, 'bytes 76-79/80', 'aaaa'], [416, 'bytes */80', '']]);
        await heard.run('activate');
        ok('...and an update keeps them', heard.has('terramentor-media'));

        const old = ['/assets/study-engine-0z.js', '/assets/study-sqlite-1a.wasm'];
        const keeps = device({ 'terramentor-old': ['/'], [OFFLINE]: old }, fine);
        await keeps.run('install');
        check('a device that keeps a course gets the new build\'s engine at install', keeps.files(OFFLINE), [old[0], code, wasm].sort());
        check('...only what it had not', keeps.asked.filter((p) => p.includes('study-')), [code]);
        await keeps.run('activate');
        ok('the courses\' cache outlives the old build\'s', keeps.has(OFFLINE) && !keeps.has('terramentor-old'));
        check('...and the old engine leaves it', keeps.files(OFFLINE), [code, wasm]);

        // A name that never changes says nothing of what is in the file.
        const twice = device({ [CACHE]: ['/', '/theme-boot.js', '/assets/index-1.js'] }, fine);
        await twice.run('install');
        check('an install asks again for a file whose name never changes, and not for one named after its content',
            ['/theme-boot.js', '/assets/index-1.js'].map((p) => twice.asked.includes(p)), [true, false]);

        const later = device({ [OFFLINE]: [code, wasm] }, gone);
        check('with no connection the engine comes from there', (await later.get(code)).body, `kept ${code}`);

        // The app does not paint before it has the language it is shown in.
        const dutch = device({ 'terramentor-old': ['/', '/assets/nl-0z.js'] }, fine);
        await dutch.run('install');
        check('an update brings the language this device uses, and no other', dutch.files(CACHE).filter((p) => /\/(nl|ja)-/.test(p)), ['/assets/nl-1a.js']);

        for (const [had, brings] of [['zh-Hant-0z', 'zh-Hant-1a'], ['zh-0z', 'zh-1a'], ['zh-Abcd-efg', 'zh-1a']]) {
            const chinese = device({ 'terramentor-old': ['/', `/assets/${had}.js`] }, fine);
            await chinese.run('install');
            check(`...of the two Chinese files, the one it uses (${brings})`, chinese.files(CACHE).filter((p) => /\/(nl|ja|zh)-/.test(p)), [`/assets/${brings}.js`]);
        }

        // What a first visit loaded before there was a worker, and what an install left out.
        const first = '/assets/index-1.js';
        const visited = device({ [CACHE]: ['/'] }, fine);
        check('a page can have the app kept, with what it has loaded of it', await visited.keep(['/assets/nl-1a.js', code, '/api/settings', 'https://elsewhere.test/x.js']), true);
        ok('...all of the shell, and that file', [first, '/theme-boot.js', '/assets/nl-1a.js'].every((p) => visited.files(CACHE).includes(p)), visited.files(CACHE).join(' '));
        ok('...not what is not the app\'s, or has a place of its own', !visited.files(CACHE).some((p) => /study-|api|x\.js/.test(p)) && !visited.asked.some((p) => /study-|api|x\.js/.test(p)), visited.asked.join(' '));
        ok('...and the page it was opened with stays the one it has', !visited.asked.includes('/'), visited.asked.join(' '));
        check('...and it is told when some of it could not be', await device({ [CACHE]: ['/'] }, (path) => (path === first ? gone() : fine(path))).keep([]), false);

        const [atWork, done] = await device({ [CACHE]: ['/'] }, fine).words([]);
        check('it says at once that it is at work, before it asks for anything', atWork, ['coming', 0]);
        ok('...and then whether all is there', done[0] === true && done[1] > 0, String(done));

        // The computer may have moved on to a newer build since this worker came.
        const behind = device({ [CACHE]: [] }, (path) => (path === '/' ? pageOf('/assets/index-2.js') : fine(path)));
        check('a newer build\'s page is not kept as this one\'s: the app is not whole', await behind.keep([]), false);
        ok('...and what opens without a connection is not a page whose files are missing', !behind.files(CACHE).includes('/'), behind.files(CACHE).join(' '));
        const elder = device({ [CACHE]: ['/'] }, fine);
        check('a page of another build can have this one kept too', await elder.keep(['/assets/nl-0z.js', '/assets/Lesson-0z.js'], ['/assets/index-0.js']), true);
        ok('...in the language it is shown in, this build\'s file of it', elder.files(CACHE).includes('/assets/nl-1a.js') && !elder.files(CACHE).includes('/assets/ja-1a.js'), elder.files(CACHE).join(' '));
        ok('...and none of the other build\'s files are asked for', !elder.asked.some((p) => p.includes('-0z')), elder.asked.join(' '));

        // A course kept while an update waits: that worker installed when there was no course.
        const waited = device({ [CACHE]: ['/'], [OFFLINE]: old }, fine);
        check('a worker that came before the first course is asked for its engine as well', await waited.keep([]), true);
        check('...and has it from then on, the other build\'s gone', waited.files(OFFLINE), [code, wasm]);
        check('...and says no when it could not get it', await device({ [CACHE]: ['/'], [OFFLINE]: old }, (path) => (path === code ? gone() : fine(path))).keep([]), false);
        for (const [what, open] of [['another window is open, which may be the other build\'s', { windows: 2 }], ['a newer worker waits, whose engine it is', { others: { waiting: {} } }], ['a newer worker is on its way in', { others: { installing: {} } }]]) {
            const kept = device({ [CACHE]: ['/'], [OFFLINE]: old }, fine, open);
            check(`the other engine stays while ${what}`, [await kept.keep([]), kept.files(OFFLINE)], [true, [old[0], code, wasm].sort()]);
            await kept.run('activate');
            check('...and through a handover', kept.files(OFFLINE), [old[0], code, wasm].sort());
        }
        // A page can be of another build than its worker: the new build's when its
        // worker could not come in, or the one from before, left open alone.
        const apart = device({ [CACHE]: ['/'], [OFFLINE]: [old[0], '/assets/study-engine-9y.js'] }, fine);
        check('a page of another build asks, alone: what it opens its courses with stays, a third build\'s goes',
            [await apart.keep([], ['/assets/index-0.js'], old), apart.files(OFFLINE)], [true, [old[0], code, wasm].sort()]);
        check('a window of another build gets the engine it asks for from there', (await device({ [OFFLINE]: old }, gone).get(old[0])).body, `kept ${old[0]}`);

        for (const [what, reply] of [['has a script that does not arrive', gone]]) {
            const cut = device({ 'terramentor-old': ['/'], [OFFLINE]: [code, wasm] }, (path) => (path === first ? reply() : fine(path)));
            ok(`a build that ${what} does not take over a device that keeps a course`, await cut.run('install').then(() => false, () => true));
            check('...and leaves nothing of itself behind', [cut.has(CACHE), cut.has('terramentor-old')], [false, true]);
            const second = device({ [CACHE]: ['/'], [OFFLINE]: [code, wasm] }, (path) => (path === first ? reply() : fine(path)));
            await second.run('install').catch(() => { });
            ok('...but not without what it had already, which may be the one in charge', second.files(CACHE).includes('/'));
            ok('...and does take over any other, as before', await device({ 'terramentor-old': ['/'] }, (path) => (path === first ? reply() : fine(path))).run('install').then(() => true, () => false));
        }
        for (const [what, reply] of [['is not there', () => answer('', { status: 404 })], ['is answered by a page', () => answer('', { type: 'text/html' })], ['does not arrive', gone]]) {
            const cut = device({ 'terramentor-old': ['/'], [OFFLINE]: old }, (path) => (path === code ? reply() : fine(path)));
            const failed = await cut.run('install').then(() => false, () => true);
            ok(`a build whose engine ${what} does not take over a device that keeps a course`, failed && cut.files(OFFLINE).join() === old.slice().sort().join(), cut.files(OFFLINE).join(' '));
        }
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
        /** What a worker makes itself: the kept page, and "no answer". */
        const Answered = class { constructor(body, { headers }) { this.body = body; this.headers = headers; } static error() { return { type: 'error' }; } };
        const runWorker = ({ open, match, fetchImpl }) => {
            const listeners = {};
            runInNewContext(first.source, {
                self: { addEventListener: (type, fn) => { listeners[type] = fn; }, location: { origin: 'http://app.test' } },
                caches: { open, match, keys: async () => [], delete: async () => true },
                fetch: fetchImpl,
                AbortController, URL,
                // A clock ten times fast: a bounded wait of seconds is a few hundred ms here.
                setTimeout: (fn, ms, ...a) => setTimeout(fn, ms / 10, ...a), clearTimeout,
                Headers, Response: Answered,
            });
            return (path, mode = 'no-cors') => {
                let answered = Promise.resolve('NOT HANDLED');
                listeners.fetch({ request: { method: 'GET', mode, url: `http://app.test${path}`, headers: new Headers() }, respondWith: (p) => { answered = p; } });
                return answered;
            };
        };
        const answer = (body) => ({ ok: true, status: 200, redirected: false, type: 'basic', headers: new Headers(), body, clone() { return this; }, text: async () => `<head>${body}` });
        const network = (body) => async (req) => ({ ...answer(body), headers: new Headers({ 'content-type': req?.mode === 'navigate' ? 'text/html; charset=utf-8' : 'text/javascript' }) });
        const offline = async () => { throw new TypeError('Failed to fetch'); };
        const within = (p, ms) => Promise.race([Promise.resolve(p).catch((e) => `REJECTED ${e?.message}`), new Promise((r) => setTimeout(() => r('HUNG'), ms))]);
        const never = () => new Promise(() => { });
        const kept = { match: async () => answer('kept'), put: async () => { } };

        const opened = { hanging: 0, failing: 0 };
        const page = async (req) => ({ ...(await network('fresh')(req)), text: async () => pageOf('index-1.js') });
        const hanging = runWorker({ open: () => { opened.hanging++; return never(); }, fetchImpl: page });
        check('a navigation answers from the network while cache storage hangs',
            (await within(hanging('/', 'navigate'), 1500))?.body ?? 'no answer', 'fresh');
        await new Promise((r) => setTimeout(r, 5));
        ok('...having gone to keep it as the shell', opened.hanging > 0, String(opened.hanging));
        const failing = runWorker({ open: async () => { opened.failing++; throw new Error('cache storage is broken'); }, fetchImpl: page });
        check('...and while cache storage fails',
            (await within(failing('/', 'navigate'), 1500))?.body ?? 'no answer', 'fresh');
        await new Promise((r) => setTimeout(r, 5));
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
        // The app then does not wait for the computer to not answer once more.
        check('offline, a navigation still gets the kept shell, which says that it is the copy',
            (await within(cut('/', 'navigate'), 1500))?.body ?? 'no answer', '<head><meta name="from-copy">kept');
        // Reloaded by hand in the middle of an update, behind such a proxy: the
        // app's own page, which goes on waiting, never the proxy's error page.
        const answers = (code, cache) => runWorker({ open: async () => cache, fetchImpl: async () => ({ ...answer('proxy'), ok: false, status: code, headers: new Headers({ 'content-type': 'text/html' }) }) });
        check('a navigation a proxy answers 502 for gets the kept shell',
            (await within(answers(502, kept)('/', 'navigate'), 1500))?.body ?? 'no answer', '<head><meta name="from-copy">kept');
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
        check('...and so does the app\'s page',
            (await within(runWorker({ open: async () => kept, fetchImpl: status(502, 'proxy') })('/', 'navigate'), 1500))?.body ?? 'no answer', '<head><meta name="from-copy">kept');
        check('...the 502 itself when there is no copy',
            (await within(runWorker({ open: async () => ({ match: async () => undefined, put: async () => { } }), fetchImpl: status(502, 'proxy') })('/boot-guard.js'), 1500))?.body ?? 'no answer', 'proxy');
        check('...and a 404 from the server is not covered up by an old copy',
            (await within(runWorker({ open: async () => kept, fetchImpl: status(404, 'gone') })('/theme-boot.js'), 1500))?.body ?? 'no answer', 'gone');

        // A computer that takes the connection and is silent. Asked again for
        // every file whose name never changes, each start of the app would wait
        // out the time limit once more, and the scripts of a page come in turn.
        {
            const asked = [];
            const silent = runWorker({ open: async () => kept, fetchImpl: (req, { signal }) => { asked.push(new URL(req.url).pathname); return new Promise((_, bad) => signal.addEventListener('abort', () => bad(new Error('aborted')))); } });
            check('a computer that is silent: the page comes from the copy', (await within(silent('/', 'navigate'), 1500))?.body ?? 'no answer', '<head><meta name="from-copy">kept');
            check('...and so do its boot scripts, without asking for each',
                [(await within(silent('/boot-guard.js'), 1500))?.body, (await within(silent('/theme-boot.js'), 1500))?.body, asked], ['kept', 'kept', ['/']]);
            check('...and a picture, from a cache that is slow to open', (await within(runWorker({ match: () => new Promise((r) => setTimeout(r, 300, answer('kept'))), fetchImpl: never })(`/api/media/${'a'.repeat(64)}`), 1500))?.body ?? 'no answer', 'kept');
            let there = false;
            const woken = [];
            const back = runWorker({ open: async () => kept, fetchImpl: async (req) => { woken.push(new URL(req.url).pathname); if (!there) throw new TypeError('Failed to fetch'); return network('fresh')(req); } });
            await within(back('/', 'navigate'), 1500);
            there = true;
            await within(back('/', 'navigate'), 1500);
            check('...and once it answers, they come from it again', (await within(back('/theme-boot.js'), 1500))?.body ?? 'no answer', 'fresh');

            // A page opened before the computer went asks for files only, no page.
            const files = [];
            let up = false;
            const some = { match: async (key) => (/lazy/.test(key.url ?? key) ? undefined : answer('kept')), put: async () => { } };
            const open = runWorker({ open: async () => some, fetchImpl: async (req) => { files.push(new URL(req.url).pathname); if (!up) throw new TypeError('Failed to fetch'); return network('fresh')(req); } });
            await within(open('/boot-guard.js'), 1500);
            await within(open('/theme-boot.js'), 1500);
            check('a file that got no answer spares the next one the wait as well', files, ['/boot-guard.js']);
            up = true;
            await within(open('/assets/lazy-1.js'), 1500);
            check('...and one that got an answer ends that', (await within(open('/theme-boot.js'), 1500))?.body ?? 'no answer', 'fresh');
        }
        {
            // Stored as it came, compressed; read as text, it is neither that nor that long.
            const packed = { match: async () => ({ ...answer('kept'), headers: new Headers({ 'content-type': 'text/html', 'content-encoding': 'br', 'content-length': '12' }) }), put: async () => { } };
            const page = await within(runWorker({ open: async () => packed, fetchImpl: offline })('/', 'navigate'), 1500);
            check('the kept page does not say that it is compressed, nor how long it was', [...(page?.headers?.keys?.() ?? ['no answer'])], ['content-type']);
        }

        // A phone that has just woken can need seconds to open its cache. With
        // the computer gone too the copy is all there is: given up on, it left
        // the browser's own error page in place of an app that was there.
        {
            const slow = { open: () => new Promise((ok) => setTimeout(() => ok(kept), 500)) };
            const silence = (_req, { signal } = {}) => new Promise((_ok, no) => { signal?.addEventListener('abort', () => no(new Error('aborted'))); });
            for (const [what, fetchImpl] of [['is gone', offline], ['is silent', silence]]) {
                const woken = runWorker({ ...slow, fetchImpl });
                check(`the computer ${what} and the cache needs five seconds: the app's page comes`,
                    (await within(woken('/', 'navigate'), 2500))?.body ?? 'no answer', '<head><meta name="from-copy">kept');
                check('...and so do its scripts',
                    [(await within(woken('/assets/index-1.js'), 2500))?.body, (await within(woken('/boot-guard.js'), 2500))?.body], ['kept', 'kept']);
            }
            check('...and a script asked for first of all, by a page that was open',
                (await within(runWorker({ ...slow, fetchImpl: offline })('/boot-guard.js'), 2500))?.body ?? 'no answer', 'kept');
            check('a proxy that answers for it: the page as well',
                (await within(runWorker({ ...slow, fetchImpl: status(502, 'proxy') })('/', 'navigate'), 2500))?.body ?? 'no answer', '<head><meta name="from-copy">kept');
            check('...and a script, though no copy of it was there in the first two seconds',
                (await within(runWorker({ ...slow, fetchImpl: status(502, 'proxy') })('/assets/index-1.js'), 2500))?.body ?? 'no answer', 'kept');
            const stuck = runWorker({ open: never, fetchImpl: offline });
            check('a cache that never opens: the wait has an end, for the page and for a script',
                [(await within(stuck('/', 'navigate'), 4000))?.type ?? 'HUNG', (await within(stuck('/assets/index-1.js'), 4000))?.type ?? 'HUNG'], ['error', 'error']);
            const from = Date.now();
            const none = await within(runWorker({ open: async () => ({ match: async () => undefined, put: async () => { } }), fetchImpl: offline })('/assets/index-9.js'), 2500);
            ok('...and a file that was never kept is given up on at once', none?.type === 'error' && Date.now() - from < 150, `${none?.type ?? 'HUNG'} after ${Date.now() - from} ms`);
        }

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
        `export { registerSW, onUpdateReady, documentShell, keepApp } from ${JSON.stringify(join(repoRoot, 'src/sw-register.ts'))};`,
        `export { noteSilence, noteAnswered } from ${JSON.stringify(join(repoRoot, 'src/utils/serverReach.ts'))};`,
        `export { watchFreshness, noteServerReconnected, reloadOntoNewBuild } from ${JSON.stringify(join(repoRoot, 'src/utils/freshness.ts'))};`,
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
            removeEventListener: (type, fn) => { listeners.set(type, (listeners.get(type) ?? []).filter((l) => l !== fn)); },
            fire: (type, ev = {}) => (listeners.get(type) ?? []).forEach((fn) => fn(ev)),
        };
    };

    /** A tab: one persistent registration and one sessionStorage across reloads. */
    function openTab({ handoverWorks }) {
        const store = new Map();
        const tab = { reloads: 0, handoversAsked: 0, updateChecks: 0, buildId: 'one-build', caches: new Set(['terramentor-old', 'terramentor-offline']) };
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
                if (msg?.type === 'KEEP') { (tab.toKeep ??= []).push(msg.urls); w.asked = msg; w.onKeep?.((word) => transfer[0].postMessage(word)); return; }
                if (msg?.type === 'HOLDS') {
                    tab.holdsAsked = (tab.holdsAsked ?? 0) + 1;
                    const yes = Array.isArray(msg.urls) && msg.urls.includes(entry);
                    if (answers) setTimeout(() => transfer?.[0]?.postMessage(yes), 0);
                    return;
                }
                if (msg?.type === 'CLAIM') {
                    tab.claims = (tab.claims ?? 0) + 1;
                    setTimeout(() => { container.controller = w; container.fire('controllerchange'); }, 0);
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
                location: { origin: 'http://localhost', reload: () => { tab.reloads++; } },
                setInterval: () => 0,
                setTimeout: (fn, ms) => setTimeout(fn, ms),
                clearTimeout: (id) => clearTimeout(id),
            });
            globalThis.document = Object.assign(emitter(), {
                visibilityState: 'visible', activeElement: null,
                // Vite's entry tag: the one script this build's document loads.
                baseURI: 'http://localhost/',
                querySelectorAll: (sel) => (/script/.test(sel) ? [{ getAttribute: () => tab.pageEntry }] : []),
                querySelector: (sel) => (/study-engine/.test(sel) ? { content: '/assets/study-engine-0z.js /assets/study-sqlite-0z.wasm' } : null),
            });
            Object.defineProperty(globalThis, 'navigator', { value: { serviceWorker: container }, configurable: true, writable: true });
            globalThis.sessionStorage = {
                getItem: (k) => (store.has(k) ? store.get(k) : null),
                setItem: (k, v) => store.set(k, String(v)),
                removeItem: (k) => store.delete(k),
            };
            globalThis.caches = { keys: async () => [...tab.caches], has: async (k) => tab.caches.has(k), delete: async (k) => tab.caches.delete(k) };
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
            tab.app = mod;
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

    // A first visit: the page was loaded before there was a worker, so no worker
    // saw its requests, the interface language among them.
    {
        const tab = openTab({ handoverWorks: true });
        const own = tab.container.controller;
        tab.container.controller = null;
        tab.registration.active = null;
        performance.getEntriesByType = () => ['http://localhost/assets/nl-1a.js', 'http://localhost/api/settings', 'https://elsewhere.test/assets/x.js'].map((name) => ({ name }));
        await tab.load();
        check('no worker yet: nobody is asked to keep anything', tab.toKeep ?? [], []);
        tab.registration.active = tab.container.controller = own;
        tab.container.fire('controllerchange');
        await new Promise((r) => setTimeout(r, 20));
        check('the first worker is given what the page had loaded of the app', tab.toKeep, [['/assets/nl-1a.js']]);
        check('...and the page stays as it is', tab.reloads, 0);
        tab.container.fire('controllerchange');
        await new Promise((r) => setTimeout(r, 20));
        check('...once: a later one has seen the requests itself', tab.toKeep.length, 1);
        check('...and nobody was asked to take the page over', tab.claims ?? 0, 0);
        delete performance.getEntriesByType;
    }

    // The worker took over while this page was on its way (a reload during the first install): the browser gave it to the
    // pages that were open and gives it to those that ask from now on.
    {
        const tab = openTab({ handoverWorks: true });
        const own = tab.container.controller;
        tab.container.controller = null;
        performance.getEntriesByType = () => [{ name: 'http://localhost/assets/nl-1a.js' }];
        await tab.load();
        check('a page the active worker has not got asks it to take over', [tab.claims, tab.container.controller === own], [1, true]);
        check('...and what it had loaded is kept as well', tab.toKeep, [['/assets/nl-1a.js']]);
        check('...without a reload', tab.reloads, 0);
        delete performance.getEntriesByType;
        const usual = openTab({ handoverWorks: true });
        await usual.load();
        check('a page it has already asks for nothing', usual.claims ?? 0, 0);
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

    // Reloading onto a new build throws the old one's files away first, except
    // where they are all that the app can be opened from.
    for (const [what, kept, silent, left] of [
        ['a device with no course and the computer there', ['terramentor-old'], false, []],
        ['a device that keeps a course', ['terramentor-old', 'terramentor-offline'], false, ['terramentor-old', 'terramentor-offline']],
        ['the computer gone', ['terramentor-old'], true, ['terramentor-old']],
    ]) {
        const tab = openTab({ handoverWorks: true });
        tab.caches = new Set(kept);
        await tab.load();
        globalThis.window.caches = globalThis.caches;
        if (silent) tab.app.noteSilence();
        await tab.app.reloadOntoNewBuild();
        check(`a reload onto a new build, ${what}: what is left of the kept files`, [...tab.caches], left);
        check('...and it does reload', tab.reloads, 1);
        tab.app.noteAnswered();
    }

    // "Is all of the app kept?", asked when a course is. Every worker there is
    // must say yes: which one the next start gets is not known.
    {
        const real = globalThis.setTimeout;
        /** Its answer, the waits it set, and which workers were asked. Its minute lasts 0.3 s here. `register`: what registering does where there is none; `there`: the browser knows of a registration all the same; `closed`: it does not even say. */
        const ask = async (workers, { register = null, there = false, closed = false } = {}) => {
            const tab = openTab({ handoverWorks: true });
            await tab.load();
            const all = Object.fromEntries(Object.entries(workers).map(([slot, onKeep]) => {
                const w = tab.worker(slot === 'active' ? 'activated' : slot === 'waiting' ? 'installed' : 'installing');
                w.onKeep = (say) => onKeep(say, w);
                return [slot, w];
            }));
            Object.assign(tab.registration, { active: null, waiting: null, installing: null }, all);
            let registered = 0;
            if (register) tab.container.getRegistration = async () => (there ? { installing: null, waiting: null, active: null } : undefined);
            if (closed) tab.container.getRegistration = async () => { throw new DOMException('no', 'NotSupportedError'); };
            tab.container.register = async () => { registered++; await register?.(all); return tab.registration; };
            const waits = [];
            globalThis.setTimeout = (fn, ms, ...rest) => { waits.push(ms); return real(fn, ms / (ms > 10_000 ? 20 : 200), ...rest); }; // The long one with room for a busy machine.
            try {
                return { said: await tab.app.keepApp().catch((e) => e.name), registered, waits, asked: Object.keys(all).filter((slot) => all[slot].asked), shell: all.active?.asked?.shell, engine: all.active?.asked?.engine };
            } finally { globalThis.setTimeout = real; }
        };
        const yes = (say) => { say('coming'); say(true); };
        const no = (say) => { say('coming'); say(false); };
        const replaced = (_say, w) => { w.state = 'redundant'; w.fire('statechange'); };

        const one = await ask({ active: yes });
        check('the app is kept when its worker says so', one.said, true);
        check('...which is told what page is asking', one.shell, ['/assets/index-old.js']);
        check('...and what that page opens its courses with', one.engine, ['/assets/study-engine-0z.js', '/assets/study-sqlite-0z.wasm']);
        const two = await ask({ active: yes, waiting: yes, installing: yes });
        check('an update that waits or is coming in is asked too', [two.said, two.asked], [true, ['active', 'waiting', 'installing']]);
        check('...and the app is not kept when that one lacks something', (await ask({ active: yes, waiting: no })).said, false);
        check('...nor when the one in charge does', (await ask({ active: no, waiting: yes })).said, false);
        check('one replaced meanwhile opens nothing any more, and is not counted', (await ask({ active: replaced, waiting: yes })).said, true);
        const mute = await ask({ active: () => { } });
        check('a worker from before the question is no', mute.said, false);
        check('...after the wait for a first word, not the minute for the files', mute.waits, [5_000]);
        const slow = await ask({ active: (say) => { say('coming'); real(() => say(true), 60); } });
        check('one at work gets the time the files take', [slow.said, slow.waits], [true, [5_000, 60_000]]);
        check('there is one: none is registered', one.registered, 0);
        const none = await ask({ active: yes }, { register: () => { } });
        check('with no worker one is registered, and asked', [none.said, none.registered], [true, 1]);
        // As long as its file has not come, the registration holds no worker.
        const onItsWay = await ask({ active: yes }, { register: () => { }, there: true });
        check('...as where the browser is still fetching it', [onItsWay.said, onItsWay.registered], [true, 1]);
        const never = await ask({}, { register: () => new Promise(() => { }) });
        check('...and one that never comes is not waited for without end', [never.said, never.waits], ['TimeoutError', [60_000]]);
        // Asked before it has fetched the app, it would fetch it twice.
        let there = false;
        const coming = await ask({ installing: (say) => { say('coming'); say(there); } }, { register: ({ installing }) => { real(() => { there = true; installing.state = 'installed'; installing.fire('statechange'); }, 40); } });
        check('...once it has the app', coming.said, true);
        const failed = await ask({ installing: yes }, { register: ({ installing }) => { real(() => { installing.state = 'redundant'; installing.fire('statechange'); }, 5); } });
        check('...and where it could not be installed the app is not kept', failed.said, false);
        /** The browser refuses the worker, and /sw.js is answered like this. */
        const refused = async (name, answer) => {
            const asked = [];
            const said = (await ask({}, { register: () => {
                globalThis.fetch = async (path, how) => { asked.push([path, how?.redirect, how?.cache]); return answer(); };
                throw new DOMException('no', name);
            } })).said;
            return { said, asked };
        };
        const script = () => new Response('', { headers: { 'Content-Type': 'application/javascript; charset=UTF-8' } });
        const forbidden = await refused('SecurityError', script);
        check('a browser that refuses one opens the app from nothing, and it says so', forbidden.said, null);
        check('...once it is sure that the worker is what was refused', forbidden.asked, [['/sw.js', 'manual', 'no-store']]);
        check('...as one does where the learner has forbidden it', (await refused('NotSupportedError', script)).said, null);
        check('...or has closed the site off from all of them', (await ask({}, { closed: true })).said, null);
        // A sign-in page in front of the computer: refused with the same word, and gone once the learner has signed in.
        check('...a page that came instead of the worker is another matter', (await refused('SecurityError', () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } }))).said, 'SecurityError');
        check('...as is being sent elsewhere', (await refused('SecurityError', () => ({ ok: false, status: 0, type: 'opaqueredirect', headers: new Headers() }))).said, 'SecurityError');
        check('...or a proxy that answers for the computer', (await refused('SecurityError', () => new Response('', { status: 502, headers: { 'Content-Type': 'application/javascript' } }))).said, 'SecurityError');
        check('...or no answer to that', (await refused('SecurityError', () => { throw new TypeError('Failed to fetch'); })).said, 'TypeError');
        check('...a computer that did not answer is another matter', (await ask({}, { register: () => { throw new TypeError('Failed to fetch'); } })).said, 'TypeError');

        // The boot guard dropped the worker and the saved pages under a page it leaves running (public/boot-guard.js).
        const tab = openTab({ handoverWorks: true });
        await tab.load();
        const again = tab.worker('activated');
        let count = 0;
        tab.container.getRegistration = async () => undefined;
        tab.container.register = async () => { count++; tab.registration.active = again; return tab.registration; };
        window.fire('terramentor:repaired');
        for (let i = 0; i < 200 && !again.asked; i++) await new Promise((r) => real(r, 10));
        check('a page whose worker was dropped registers it again, and has the app kept', [count, again.asked?.type], [1, 'KEEP']);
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
        let claims = 0;
        vm.runInNewContext(emitted.source, {
            self: { addEventListener: (type, fn) => { handlers[type] = fn; }, skipWaiting() { }, clients: { claim: async () => { claims++; } }, location: { origin: 'http://localhost' } },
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
        handlers.message({ data: { type: 'CLAIM' }, ports: [], waitUntil: () => { } });
        check('the emitted worker takes over the pages that are open when it is asked to', claims, 1);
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
        globalThis.window = { addEventListener() { }, terramentorMoment: noFilm ? undefined : film, location: { reload: () => {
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
        globalThis.window = { addEventListener() { } };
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
