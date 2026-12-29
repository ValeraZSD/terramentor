#!/usr/bin/env node
/**
 * tools/downloaded-course-gates.mjs — a course kept on a phone opens when the computer is off, and what was answered in it reaches the library once.
 *
 * Run:  node tools/downloaded-course-gates.mjs [--only WORDS] [--jobs N] [--browser PATH] [--verbose]
 *
 * tools/study-engine-gates.mjs holds what the phone answers to what the server
 * does. This one is about everything around it, in a real Chromium: IndexedDB,
 * the cache, the service worker, the engine's Worker, a browser that is killed.
 *
 *   The page's modules (src/offline/) on a page of this suite: what is kept and
 *   what is not, whose reply is shown, what becomes of an answer between the
 *   moment the computer takes it and the next copy.
 *
 *   The built app, from a cold start: the browser is killed, nothing listens at
 *   the computer's address any more, the browser starts again on a course's
 *   page. Then the same with a computer that takes the connection and is silent.
 *
 * What the server holds is read from its database. Scratch library, no model.
 * DB_PATH and VAULT_ROOT are set here, before any server module is imported.
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium, gateway, listen, until } from './lib/gateway.mjs';
import { startTabs } from './lib/headlessTabs.mjs';
import { buildStudyEngine } from './lib/studyEngine.mjs';

const args = process.argv.slice(2);
const argOf = (name) => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; };
const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)));
const only = argOf('--only')?.toLowerCase();
const verbose = args.includes('--verbose');

const exe = chromium(argOf('--browser'));
if (!exe) {
    if (process.env.CI) { console.log('FAIL  no Chromium-based browser on this runner'); process.exit(1); }
    console.log('SKIPPED: the whole suite — no Chromium-based browser found; pass --browser PATH');
    process.exit(0);
}

// dist/, built from the sources being checked. Before the server is loaded: it looks for the build once.
function newest(path) {
    if (!existsSync(path)) return 0;
    const st = statSync(path);
    return st.isDirectory() ? Math.max(st.mtimeMs, ...readdirSync(path).map((name) => newest(join(path, name)))) : st.mtimeMs;
}
if (Math.max(...['src', 'public', 'index.html', 'vite.config.ts', 'tailwind.config.js', 'postcss.config.js', 'tools/lib/studyEngine.mjs', 'server'].map((p) => newest(join(ROOT, p)))) > newest(join(ROOT, 'dist', 'index.html'))) {
    console.log('dist/ is older than the sources: building it');
    const run = spawnSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--logLevel', 'warn'], { cwd: ROOT, stdio: 'inherit' });
    if (run.status !== 0) { console.log('FAIL  vite build'); process.exit(1); }
}

const scratch = mkdtempSync(join(tmpdir(), 'downloaded-course-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.HOST = '127.0.0.1';
const B = new URL('../server/', import.meta.url).href;
const { default: db } = await import(B + 'database.js');
const { createApp } = await import(B + 'app.js');
const { COPY_VERSION, offlineCopy } = await import(B + 'offlineCopy.js');
const { softDelete } = await import(B + 'softDelete.js');
for (const [key, value] of [['ai_enabled', 'false'], ['welcome_done', 'true'], ['ui_language', 'en'], ['theme', 'dark']]) {
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}
const app = createServer(createApp());
const appPort = await listen(app);

// ---- the page of the suite -----------------------------------------------------

const built = await buildStudyEngine();
const FILES = { '/assets/study-engine-suite.js': ['text/javascript', built.code], '/assets/study-sqlite-suite.wasm': ['application/wasm', built.wasm] };
const { build } = await import('esbuild');
/** `dev`: as in development, where no service worker keeps the app: this suite's page has none to ask, unless a scenario wants it to (`keepsNoApp`). */
const bundle = async (contents, dev) => (await build({
    stdin: { contents, resolveDir: ROOT, loader: 'ts' },
    bundle: true, write: false, format: 'iife', globalName: 't', platform: 'browser', logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': dev ? 'globalThis.keepsNoApp' : 'false', 'import.meta.env.PROD': `${!dev}` },
    loader: { '.css': 'empty', '.svg': 'dataurl', '.woff2': 'empty', '.woff': 'empty', '.ttf': 'empty', '.png': 'empty' },
    plugins: [{ name: 'late', setup: ({ onLoad }) => onLoad({ filter: /[\\/]offline[\\/]askEngine\.ts$/ }, ({ path }) => {
        const [before, after, ...more] = readFileSync(path, 'utf8').split("import('./engineClient').catch");
        if (after === undefined || more.length) throw new Error('askEngine.ts loads the engine in another way');
        return { contents: `${before}(globalThis.onItsWay?.() ?? Promise.resolve()).then(() => import('./engineClient')).catch${after}`, loader: 'ts' };
    }) }],
})).outputFiles[0].text;
const modules = `
    import './src/offline/deviceReplies';
    export * from './src/offline/courses';
    export * from './src/offline/downloads';
    export { canReloadNow } from './src/utils/freshness';
    export { askDevice, deviceTake } from './src/offline/askEngine';
    export { allAnswers, answersRead } from './src/offline/answerStore';
    export { fromDevice } from './src/offline/fromDevice';
    export { rateCard, unrateCard } from './src/offline/ratings';
    export { giveAnswer, sendWaiting } from './src/offline/answerSender';
    export { giveCheck } from './src/offline/checks';
    export { isUnreached, serverDown } from './src/utils/serverReach';
    export { api } from './src/api';`;
const script = await bundle(modules, true);
/** The same with the app's store, which signs in and out and reads again what this device showed (`?store`). */
const withStore = await bundle(`${modules}
    export { useStore, setFeedReaderFront } from './src/store';`, true);
/** In the built app: its own modules cannot be reached from outside, so the course is kept by a second copy of them. */
const keeper = await bundle(`export { downloadCourse, forgetCourses } from './src/offline/courses';`, false);

/** Runs before the page's own script: what is wrong with this phone (`?room=none`), that the engine's page side comes when the scenario says so (`?late`), that this page is the kept one (`?copy`), and what its first screen asks as it opens (`?project=`, `?due=`). */
function phone() {
    const q = new URLSearchParams(location.search);
    globalThis.keepsNoApp = true;
    // Five seconds after it opened a page asks about the courses that are here. A busy machine must not decide which
    // step of a scenario that falls into, so it is left out, but where a scenario is about it (`?look`).
    const later = window.setTimeout;
    window.setTimeout = (f, ms, ...a) => {
        // Nor does it fill the engine's database ahead of the next start, but where a scenario is about that (`?ahead`), and then at once.
        if (ms === 20_000 && String(f).includes('fillAhead')) return q.has('ahead') ? later(f, 500) : 0;
        if (ms !== 5_000 || q.has('look') || !String(f).includes('refreshCourses')) return later(f, ms, ...a);
        globalThis.leftOut = 'its first look';
    };
    if (q.has('late')) {
        globalThis.late = [];
        globalThis.onItsWay = () => new Promise((comes, lost) => { late.push({ comes, lost: () => lost(new TypeError('planted: it did not come')) }); });
    }
    if (q.has('copy')) document.head.append(Object.assign(document.createElement('meta'), { name: 'from-copy' }));
    addEventListener('DOMContentLoaded', () => {
        if (q.has('project')) globalThis.first = t.useStore.getState().openProject(Number(q.get('project')));
        if (q.has('due')) globalThis.first = t.api.getDueFlashcards(Number(q.get('due')));
    });
    // `none`: for a course. `tight`: for one, for an answer or for a file, once the filled database has gone, in a write of its own. `little`: for no filled database. `lost`: that one is there, and cannot be read.
    const room = q.get('room'), { put, get, delete: drop } = IDBObjectStore.prototype, keepFile = Cache.prototype.put;
    let made = false;
    if (room) {
        // As a browser says it: what it was asked for is given up as it ends.
        const giveUp = (tx, why) => { Object.defineProperty(tx, 'error', { value: why }); queueMicrotask(() => tx.abort()); };
        const isTight = () => room === 'tight' && globalThis.isTight && !made;
        IDBObjectStore.prototype.delete = function (key) { made ||= key === 'filled' && this.transaction.objectStoreNames.length === 1; return drop.call(this, key); };
        IDBObjectStore.prototype.put = function (...a) {
            const full = new DOMException('no room', 'QuotaExceededError');
            if ((this.name === 'copies' && room === 'none') || ((globalThis.isTight === 'answers' ? ['answers'] : ['copies', 'journal']).includes(this.name) && isTight())) throw full;
            if (room === 'little' && a[0].name === 'filled') { globalThis.tries = (globalThis.tries ?? 0) + 1; giveUp(this.transaction, full); }
            return put.apply(this, a);
        };
        IDBObjectStore.prototype.get = function (key) {
            if (room === 'lost' && key === 'filled' && !made) giveUp(this.transaction, new DOMException('Failed to read large IndexedDB value', 'DataError'));
            return get.call(this, key);
        };
        Cache.prototype.put = async function (...a) {
            // It has read the reply by then.
            if (isTight()) { await a[1].arrayBuffer(); throw new DOMException('no room', 'QuotaExceededError'); }
            return keepFile.apply(this, a);
        };
    }
    /** What each engine of this page was started with. */
    globalThis.starts = [];
    const say = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (said, ...rest) { if (said.wasm) starts.push(said.filled ? 'filled' : `${said.copies.length} copies`); return say.call(this, said, ...rest); };
}
const HTML = `<!doctype html><meta charset="utf-8"><title>phone</title><meta name="study-engine" content="${Object.keys(FILES).join(' ')}"><script>(${phone})()</script><script>document.write('<script src="/' + (new URLSearchParams(location.search).has('store') ? 'store' : 'page') + '.js"><\\/script>')</script>`;

/** A device on the suite's own page. `files` stands in for what the build put there: a type and a body, or a function that answers. */
async function device() {
    const files = { ...FILES };
    const g = await gateway(appPort, (path, res) => {
        if (path.startsWith('/api/')) return false;
        const [type, body] = path === '/page.js' ? ['text/javascript', script] : path === '/store.js' ? ['text/javascript', withStore] : files[path] ?? ['text/html', path.startsWith('/assets/') ? '<p>not here' : HTML];
        if (typeof type === 'function') { type(res); return true; }
        res.writeHead(200, { 'content-type': type });
        res.end(body);
        return true;
    });
    return Object.assign(g, { files });
}
const GONE = () => 'cut';
const UP = () => 'pass';
const isCopy = (r) => r.path.endsWith('/offline');
/** Half of this course comes, and the rest of it with `rest`. The others come as they are: those that are here are asked about by themselves, one download at a time. */
const halfOf = (d, rest) => (r) => (isCopy(r) && r.path.includes(`/${d.id}/`) ? { of: 2, piece: (i) => i && rest } : 'pass');
/** This course as a computer with a model has it, which is still to write lessons of it (this library has none, so none are to come), and with a picture in it. */
const toBeWritten = (d, lessons = 0, topics = 1) => ({ status: 200, headers: { etag: '"to be written"' }, body: JSON.stringify({ ...offlineCopy(d.id).copy, holds: { topics, lessons, files: true } }) });
/** The computer is there, and no newer copy of a course comes from it. */
const NO_COPY = (r) => (isCopy(r) ? 'cut' : 'pass');
/** The computer is there, and every copy is as it was. The list of all courses is in each: one that another scenario adds meanwhile would make them new. */
const NOTHING_NEW = (r) => (isCopy(r) ? { status: 304 } : 'pass');

// ---- the library ---------------------------------------------------------------

const DAY = 86_400_000;
const count = (sql, ...a) => db.prepare(sql).get(...a).n;
const insert = (table, row) => Number(db.prepare(`INSERT INTO ${table} (${Object.keys(row).join()}) VALUES (${Object.keys(row).map(() => '?').join()})`).run(...Object.values(row)).lastInsertRowid);
let made = 0;
/** A course of its own for a scenario: a topic with `cards` new cards. */
function course(cards = 3) {
    const n = ++made;
    const id = insert('projects', { name: `Course ${n}` });
    const node = insert('nodes', { project_id: id, title: `Topic ${n}` });
    const ids = Array.from({ length: cards }, (_, i) => insert('flashcards', { node_id: node, front: `Front ${n}.${i + 1}`, back: 'Back' }));
    return { id, node, cards: ids, name: `Course ${n}` };
}
/** The same, with a text that takes a while on its way: 400 kB that hardly pack, and letters of three bytes, some of them cut in two by any way of sending it. */
function bigCourse() {
    const big = course();
    db.prepare('UPDATE nodes SET notes = ? WHERE id = ?').run('\u20ac'.repeat(100_000) + randomBytes(200_000).toString('hex'), big.node);
    return big;
}
/** A promise, and `open` to resolve it. */
function later() { let open; return Object.assign(new Promise((ok) => { open = ok; }), { open: () => open() }); }
/** How often the server holds the rating given under this name. */
const ratingHeld = (name) => {
    const kept = db.prepare("SELECT outcome FROM answer_attempts WHERE surface = 'card_rating' AND attempt_id = ?").get(name);
    const review = kept && JSON.parse(kept.outcome).review;
    return review ? count('SELECT COUNT(*) AS n FROM review_log WHERE uuid = ?', review) : 0;
};

// What the page is asked to do. Each runs in the page.
const inPage = {
    keep: (id) => t.downloadCourse(id).then((c) => ({ ...c }), (e) => ({ why: e.reason ?? e.message })),
    held: () => t.heldCourses().map((c) => c.id),
    /** A download as a screen follows it, which does not wait for its end. `stopAt`: stopped by the so manieth word on how far it is. */
    start: (id, stopAt) => {
        const by = new AbortController(), d = { shares: [], ended: null, stop: () => by.abort() };
        (globalThis.downloads ??= {})[id] = d;
        void t.downloadCourse(id, { signal: by.signal, onShare: (share) => { if (d.shares.push(share) === stopAt) by.abort(); } })
            .then((c) => { d.ended = { ...c }; }, (e) => { d.ended = { why: e.reason ?? e.name }; });
    },
    follow: (id) => ({ shares: downloads[id].shares, ended: downloads[id].ended }),
    stop: (id) => downloads[id].stop(),
    /** A read as a screen makes it: the reply, or what it was told. */
    read: async (name, ...args) => {
        const from = performance.now();
        try { return { got: await t.api[name](...args), ms: performance.now() - from }; } catch (e) { return { unreached: t.isUnreached(e), said: e.message, ms: performance.now() - from }; }
    },
    due: async (project) => (await t.api.getDueFlashcards(project)).map((c) => c.id),
    /** Rate a card as a review screen does; the name it was given under. */
    rate: async (node, card, how) => {
        const given = (await t.api.getFlashcards(node)).find((c) => c.id === card);
        return (await t.rateCard(given, how, 0.9)).given;
    },
    unrate: (given) => t.unrateCard(given).then(() => true),
    waiting: () => t.allAnswers().length,
    journal: () => t.journalAnswers().then((a) => a.length),
    /** How many of the engine's files each cache has. Not by opening it: that makes one again which the page has just thrown away. */
    caches: async () => {
        const files = document.querySelector('meta[name="study-engine"]').content.split(' ');
        const kept = {};
        for (const cacheName of await caches.keys()) kept[cacheName] = (await Promise.all(files.map((f) => caches.match(f, { cacheName, ignoreVary: true })))).filter(Boolean).length;
        return kept;
    },
    refresh: () => t.refreshCourses(),
    /** What the phone's disk has in this store: every row, or the one under `key`. Only once a course has been kept. */
    onDisk: (store, key) => new Promise((ok, bad) => {
        const r = indexedDB.open('terramentor-courses');
        r.onerror = bad;
        r.onsuccess = () => {
            const s = r.result.transaction(store).objectStore(store), q = key === undefined ? s.getAll() : s.get(key);
            q.onsuccess = () => { r.result.close(); ok(q.result ?? null); };
            q.onerror = bad;
        };
    }),
    /** Empty a store of it, and put this row there instead. */
    setDisk: (store, row, beside) => new Promise((ok, bad) => {
        const r = indexedDB.open('terramentor-courses');
        r.onerror = bad;
        r.onsuccess = () => {
            const tx = r.result.transaction(store, 'readwrite');
            if (!beside) tx.objectStore(store).clear();
            if (row) tx.objectStore(store).put(row);
            tx.oncomplete = () => { r.result.close(); ok(); };
            tx.onerror = bad;
        };
    }),
    down: () => t.serverDown(),
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- running -------------------------------------------------------------------

const browser = await startTabs(exe, join(scratch, 'profile'));
let pass = 0, fail = 0, given = 0, heldOnce = 0;
const scenarios = [];
/** `alone`: its phone has to hold every course being studied, so it is played in a library of its own. */
const scenario = (title, run, alone) => { if (!only || (args.includes('--alone') ? title.toLowerCase() === only : title.toLowerCase().includes(only))) scenarios.push({ title, run, alone }); };

async function play({ title, run }) {
    const lines = [], tabs = [], ways = [], ends = [], ratings = [];
    const started = Date.now();
    const c = {
        check(label, cond, extra = '') {
            if (cond) { pass++; lines.push(`  ok    ${label}`); } else { fail++; lines.push(`  FAIL  ${label}${extra === '' ? '' : ` — ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`}`); }
        },
        say: (line) => lines.push(`        ${line}`),
        async device() { const g = await device(); ways.push(g); return g; },
        async open(g, query = '') {
            const tab = await browser.open(`${g.url}/${query && `?${query}`}`);
            tabs.push(tab);
            await tab.run(() => t.answersRead);
            return tab;
        },
        /** The computer cannot be reached, and the page has noticed. */
        async off(g, tab) {
            g.rule = GONE;
            await tab.run(() => fetch('/api/build').catch(() => t.api.getBuild()).catch(() => { }));
            await until(() => tab.run(inPage.down));
        },
        async back(g, tab, rule = UP) { g.rule = rule; await tab.run(() => { dispatchEvent(new Event('online')); }); await until(async () => !(await tab.run(inPage.down))); },
        /** The scenario ends with the server holding each of these ratings once. */
        expect: (...names) => ratings.push(...names),
        atEnd: (fn) => ends.push(fn),
    };
    try {
        await run(c);
        await until(() => ratings.every((name) => ratingHeld(name) === 1), 20_000);
        for (const name of ratings) {
            given++;
            if (ratingHeld(name) === 1) heldOnce++;
            else c.check('the server holds every answer once', false, `${name}: ${ratingHeld(name)}`);
        }
        const wrong = tabs.flatMap((tab) => tab.errors);
        if (wrong.length) c.check('no error in the page', false, wrong.slice(0, 3).join(' | '));
    } catch (err) {
        c.check('the scenario ran to its end', false, err.stack);
    }
    for (const end of ends) await end();
    for (const g of ways) g.close();
    await Promise.all(tabs.map((tab) => tab.close()));
    console.log(`\n--- ${title} (${((Date.now() - started) / 1000).toFixed(1)} s) ---\n${lines.join('\n')}`);
    if (verbose) for (const g of ways) for (const r of g.log) console.log(`        ${r.method} ${r.path} ${r.reached ? '' : 'did not reach the server'}`);
}

// ============================================================================
scenario('a course is kept, and opens when the computer is gone', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const mine = course(), other = course();
    const text = await (await fetch(`http://127.0.0.1:${appPort}/api/projects/${mine.id}/offline`)).json();
    const source = readFileSync(join(ROOT, 'src/offline/courses.ts'), 'utf8');
    c.check('the page opens the very kind of copy the server makes', text.version === COPY_VERSION && Number(/COPY_VERSION = (\d+)/.exec(source)?.[1]) === COPY_VERSION);
    const before = await tab.run(inPage.read, 'getNodes', mine.id);
    const kept = await tab.run(inPage.keep, mine.id);
    c.check('it is kept, by the name and number it has there', kept.id === mine.id && kept.name === mine.name && same(await tab.run(inPage.held), [mine.id]), kept);
    c.check('…with the engine it is opened with', (await tab.run(inPage.caches))['terramentor-offline'] === 2, await tab.run(inPage.caches));
    await c.off(g, tab);
    const list = await tab.run(inPage.read, 'getProjects');
    c.check('the list of courses is this one', same(list.got?.map((p) => p.name), [mine.name]), list);
    const nodes = await tab.run(inPage.read, 'getNodes', mine.id);
    c.check('its outline is the one the computer gave', !!nodes.got && same(nodes.got.map((n) => [n.id, n.uuid, n.title]), before.got.map((n) => [n.id, n.uuid, n.title])), nodes);
    c.check('a reply from here is not the computer: the page still says it is gone', await tab.run(inPage.down));
    const not = await tab.run(inPage.read, 'getNodes', other.id);
    c.check('a course that is not here is said to need the computer, never to be empty or deleted', not.unreached === true, not);
    await tab.go(g.url + '/');
    await tab.run(() => t.answersRead);
    c.check('the page opened again without a connection reads it too', (await tab.run(inPage.read, 'getNodes', mine.id)).got?.length === 1);
    await tab.run((id) => t.removeCourse(t.heldCourses().find((h) => h.id === id).uuid), mine.id);
    c.check('taken off the phone, nothing of it is left', same([await tab.run(inPage.held), await tab.run(inPage.caches)], [[], {}]), [await tab.run(inPage.held), await tab.run(inPage.caches)]);
    c.check('…and it needs the computer again', (await tab.run(inPage.read, 'getNodes', mine.id)).unreached === true);
});

scenario('as long as the computer answers, its answer is the one shown', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const mine = course();
    await tab.run(inPage.keep, mine.id);
    g.rule = NO_COPY;
    db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Renamed', mine.node);
    const titleOf = async () => (await tab.run(inPage.read, 'getNodes', mine.id)).got?.[0].title;
    c.check('changed there: shown at once', await titleOf() === 'Renamed');
    await c.off(g, tab);
    c.check('gone: what was kept', /^Topic/.test(await titleOf()), await titleOf());
    g.log.length = 0;
    await c.back(g, tab);
    c.check('back: the computer is asked for a newer copy by itself', await until(() => g.log.some((r) => r.path.endsWith('/offline') && r.reached)));
    await tab.run(inPage.refresh);
    await c.off(g, tab);
    c.check('…and that is what opens the next time', await titleOf() === 'Renamed', await titleOf());
    await c.back(g, tab);
    // The copy also names the library's other courses, and the scenarios beside this one add some: asked again until none did.
    const unchanged = () => tab.run(async () => { await t.refreshCourses(); const { tag, at } = t.heldCourses()[0]; await t.refreshCourses(); const now = t.heldCourses()[0]; return now.tag === tag && now.at > at; });
    c.check('nothing new there: the copy stays, and is known to be of now', await until(unchanged));
});

scenario('a computer that is silent, slow, or behind somebody else\'s page', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const mine = course();
    await tab.run(inPage.keep, mine.id);
    // Slow: the reply comes after four seconds, and the probe is answered.
    g.rule = (r) => (r.path.endsWith('/nodes') ? { hold: sleep(4_000) } : 'pass');
    db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Renamed', mine.node);
    const slow = await tab.run(inPage.read, 'getNodes', mine.id);
    c.check('slow, and there: its own reply is waited for', slow.got?.[0].title === 'Renamed' && !(await tab.run(inPage.down)), slow);
    let wake;
    const silence = new Promise((ok) => { wake = ok; });
    c.atEnd(wake);
    g.rule = () => ({ hold: silence });
    const silent = await tab.run(inPage.read, 'getNodes', mine.id);
    c.check('silent: this phone answers', silent.got?.length === 1, silent);
    c.check(`…within six seconds and the engine's start (${(silent.ms / 1000).toFixed(1)} s)`, silent.ms < 12_000, silent.ms);
    c.check('…and the page says the computer is gone', await tab.run(inPage.down));
    const next = await tab.run(inPage.read, 'getNodes', mine.id);
    c.check(`the next read does not wait for it (${Math.round(next.ms)} ms)`, !!next.got && next.ms < 1_500, next);
    wake();
    await c.back(g, tab);
    // A hotel's sign-in page, and a proxy whose computer is off.
    for (const [label, how] of [['a proxy that says it is gone', { status: 502, type: 'text/html', body: '<p>Bad gateway' }]]) {
        g.rule = () => how;
        const r = await tab.run(inPage.read, 'getNodes', mine.id);
        c.check(`${label}: this phone answers`, r.got?.length === 1, r);
        await c.back(g, tab);
    }
});

scenario('the computer is back before the phone has answered', async (c) => {
    const g = await c.device();
    const tab = await c.open(g, 'store');
    const mine = course();
    await tab.run(inPage.keep, mine.id);
    g.rule = NO_COPY;
    db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Renamed there', mine.node);
    const title = () => tab.run(() => t.useStore.getState().nodes[0]?.title);
    const open = () => tab.run((id) => { globalThis.first = t.useStore.getState().openProject(id); }, mine.id);
    const opened = () => tab.run(() => globalThis.first.then(() => true));

    const slowEngine = () => tab.run(() => { const post = Worker.prototype.postMessage; Worker.prototype.postMessage = function (...a) { setTimeout(() => post.apply(this, a), 4_000); }; });
    // The engine starts slowly, and has not when the computer answers again.
    for (const was of ['silent', 'gone', 'off behind a proxy that says so', 'silent, and never answers what it was asked then']) {
        await tab.go(`${g.url}/?store`);
        await slowEngine();
        let wake;
        const silence = new Promise((ok) => { wake = ok; });
        c.atEnd(() => wake());
        g.rule = (r) => (isCopy(r) || was === 'gone' ? 'cut' : was.startsWith('off') ? { status: 502, type: 'text/html', body: '<p>Bad gateway' } : { hold: silence });
        await open();
        await until(() => tab.run(inPage.down));
        const from = Date.now();
        g.rule = NO_COPY;
        if (was === 'silent') wake();
        await tab.run(() => { dispatchEvent(new Event('online')); });
        await opened();
        const ms = Date.now() - from;
        c.check(`it was ${was}, and the engine still starts: the screen has what the computer has, at once (${ms} ms)`, (await title()) === 'Renamed there' && ms < 3_000, [await title(), ms]);
        await sleep(4_500);
        c.check('…and keeps it once the engine is there', (await title()) === 'Renamed there', await title());
    }

    // It was only slow: what it was asked first is answered, and a second time would take as long.
    {
        await tab.go(`${g.url}/?store`);
        await slowEngine();
        let wake, asked = 0;
        const slow = new Promise((ok) => { wake = ok; });
        c.atEnd(() => wake());
        g.rule = (r) => (isCopy(r) ? 'cut' : { hold: !r.path.endsWith('/nodes') ? slow : asked++ ? sleep(6_000) : slow.then(() => sleep(300)) });
        await tab.run((id) => { globalThis.first = t.api.getNodes(id).then((n) => n[0].title); }, mine.id);
        await until(() => tab.run(inPage.down));
        const from = Date.now();
        wake();
        const got = await tab.run(() => globalThis.first);
        const ms = Date.now() - from;
        c.check(`it was only slow: its first answer is the one used (${ms} ms)`, got === 'Renamed there' && ms < 2_000 && asked === 1, [got, ms, asked]);
    }

    // The page is about to read what the phone said.
    await c.off(g, tab);
    await tab.run(() => {
        const json = Response.prototype.json;
        Response.prototype.json = async function () { const said = await json.call(this); if (this.headers.has('x-study-engine') && this.url === '' && !globalThis.readOn) await new Promise((ok) => { globalThis.readOn = ok; }); return said; };
    });
    await open();
    c.check('fixture: the phone has answered, and the page has not read it', await until(() => tab.run(() => !!globalThis.readOn), 15_000));
    await c.back(g, tab, NO_COPY);
    await tab.run(() => { globalThis.readOn(); });
    await opened();
    c.check('as its reply is read: the screen has what the computer has', (await title()) === 'Renamed there', await title());
});

scenario('a kept page, and the computer is there all along', async (c) => {
    const g = await c.device(), desk = await c.device();
    const tab = await c.open(g, 'store');
    const mine = course(2);
    await tab.run(inPage.keep, mine.id);
    g.rule = NO_COPY;
    db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Renamed there', mine.node);
    // One of its cards is reviewed on the computer itself.
    const { name } = await (await c.open(desk)).run(inPage.rate, mine.node, mine.cards[0], 'easy');
    c.expect(name);
    await until(() => ratingHeld(name) === 1);
    await tab.go(`${g.url}/?store&copy&project=${mine.id}`);
    const title = () => tab.run(() => t.useStore.getState().nodes[0]?.title);
    c.check('what its first screen shows is what the computer has', await until(async () => (await title()) === 'Renamed there', 10_000) && !(await tab.run(inPage.down)), await title());
    await tab.go(`${g.url}/?copy&due=${mine.id}`);
    const due = await tab.run(() => globalThis.first.then((cards) => cards.map((f) => f.id)));
    c.check('…and a card reviewed there is not asked again', same(due, [mine.cards[1]]), due);
});

scenario('answers given without the computer are in what the phone shows, before and after they are sent', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const mine = course(4);
    const [one, two, three] = mine.cards;
    await tab.run(inPage.keep, mine.id);
    const due = () => tab.run(inPage.due, mine.id);
    await c.off(g, tab);
    c.check('all four cards are new', (await due()).length === 4, await due());
    const first = await tab.run(inPage.rate, mine.node, one, 'easy');
    const second = await tab.run(inPage.rate, mine.node, two, 'easy');
    const slip = await tab.run(inPage.rate, mine.node, three, 'easy');
    c.expect(first.name, second.name);
    c.check('three rated: one is left', same(await due(), [mine.cards[3]]), await due());
    await tab.run(inPage.unrate, slip);
    c.check('one taken back: it is asked again', same((await due()).sort(), [three, mine.cards[3]].sort()), await due());
    await tab.go(g.url + '/');
    await tab.run(() => t.answersRead);
    c.check('the page opened again still knows them', (await due()).length === 2, await due());
    c.check('the server has none of it', [first, second, slip].every((r) => ratingHeld(r.name) === 0));

    await c.back(g, tab, NO_COPY);
    c.check('back: they are sent', await until(async () => (await tab.run(inPage.waiting)) === 0));
    c.check('…each held once, and the one taken back not at all', await until(() => ratingHeld(first.name) === 1 && ratingHeld(second.name) === 1) && ratingHeld(slip.name) === 0);
    c.check('…and the phone keeps them until a newer copy has them', await until(async () => (await tab.run(inPage.journal)) >= 2), await tab.run(inPage.journal));
    await c.off(g, tab);
    c.check('gone again before that copy came: they still count', (await due()).length === 2, await due());
    const third = await tab.run(inPage.rate, mine.node, three, 'easy');
    c.expect(third.name);
    c.check('…and so does a new one after them', same(await due(), [mine.cards[3]]), await due());
    await c.back(g, tab);
    await until(async () => (await tab.run(inPage.waiting)) === 0);
    await tab.run(inPage.refresh);
    c.check('the newer copy came: nothing is kept beside it', await until(async () => (await tab.run(inPage.journal)) === 0), await tab.run(inPage.journal));
    await c.off(g, tab);
    c.check('…and it shows the same', same(await due(), [mine.cards[3]]), await due());
    await c.back(g, tab);
});

scenario('a page that has just opened', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const mine = course();
    await tab.run(inPage.keep, mine.id);
    c.check('fixture: elsewhere in this suite a page does not look by itself', await tab.run(() => globalThis.leftOut) === 'its first look');
    db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Renamed', mine.node);
    const next = await c.open(g, 'look');
    c.check('it asks about the course that is here by itself, and the newer copy comes', await until(async () => (await next.run(inPage.onDisk, 'copies'))[0]?.text.includes('Renamed'), 20_000));
    const after = await next.run(() => performance.now());
    c.check('…once its first screen has had the connection to itself', after >= 5_000, after);
});

scenario('an answer the computer takes while the course is on its way', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const mine = course(2), second = course(2);
    let arrive, asked = 0;
    const late = new Promise((ok) => { arrive = ok; });
    c.atEnd(() => arrive());
    g.rule = (r) => (isCopy(r) && ++asked === 1 ? { reply: late } : 'pass');
    const keeping = tab.run(inPage.keep, mine.id);
    // The copy is made, without the answer, and has not arrived.
    await until(() => g.log.some((r) => isCopy(r) && r.outcome !== undefined));
    const first = await tab.run(inPage.rate, mine.node, mine.cards[0], 'easy');
    await until(() => ratingHeld(first.name) === 1);
    arrive();
    await keeping;
    await c.off(g, tab);
    c.check('the first course: its card is not asked again', same(await tab.run(inPage.due, mine.id), [mine.cards[1]]), await tab.run(inPage.due, mine.id));
    await c.back(g, tab);

    // Asked once more after it came, whether that is still it. Now the connection breaks there.
    let copies = 0;
    g.rule = (r) => (r.path === `/api/projects/${second.id}/offline` && ++copies > 1 ? 'cut' : 'pass');
    c.check('a course kept as the connection breaks is kept', (await tab.run(inPage.keep, second.id)).id === second.id);
    const at = (id) => tab.run((id) => t.heldCourses().find((h) => h.id === id)?.at, id);
    c.check('…and counts as never looked at', await at(second.id) === 0, await at(second.id));
    const given = await tab.run(inPage.rate, second.node, second.cards[0], 'easy');
    c.expect(first.name, given.name);
    await c.back(g, tab);
    // A look that is under way may be past this course, so the page is looked at until one begins.
    const look = () => tab.run(() => { document.dispatchEvent(new Event('visibilitychange')); });
    c.check('…so the next look at the page asks again', await until(async () => { await look(); return (await at(second.id)) > 0; }, 20_000), await at(second.id));

    // A course is as old as the question it answers: what was done on the computer meanwhile may not be in it.
    await tab.run(() => t.refreshCourses());
    let come, looks = 0;
    const slow = new Promise((ok) => { come = ok; });
    c.atEnd(() => come());
    g.rule = (r) => (r.path === `/api/projects/${second.id}/offline` && ++looks === 1 ? { reply: slow } : 'pass');
    const looking = tab.run(() => t.refreshCourses());
    await until(() => looks === 1);
    const meanwhile = await tab.run(() => Date.now());
    come();
    await looking;
    const now = await at(second.id);
    c.check('…and it is as old as that look, not as its answer', now > 0 && now <= meanwhile, [now, meanwhile]);
});

scenario('a page closed as the computer takes an answer', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const mine = course(2);
    await tab.run(inPage.keep, mine.id);
    let arrive;
    const late = new Promise((ok) => { arrive = ok; });
    c.atEnd(() => arrive());
    g.rule = (r) => (isCopy(r) ? 'cut' : r.id ? { reply: late } : 'pass');
    // The note of it cannot be written yet: something else is writing there.
    await tab.run(() => new Promise((ok) => {
        const r = indexedDB.open('terramentor-courses');
        r.onsuccess = () => { const s = r.result.transaction('journal', 'readwrite').objectStore('journal'); (function on() { s.count().onsuccess = () => { ok(); on(); }; })(); };
    }));
    await tab.run((node, card) => {
        void t.api.getFlashcards(node).then((all) => t.rateCard(all.find((f) => f.id === card), 'easy', 0.9)).catch(() => { });
        // Gone from the page the moment the computer has it; a page that is closed then has had no time to note it.
        const left = setInterval(() => {
            if (!globalThis.sent) { globalThis.sent = t.allAnswers().length > 0; return; }
            if (t.allAnswers().length) return;
            clearInterval(left);
            setTimeout(() => { location.href = '/assets/none'; }, 250);
        }, 5);
    }, mine.node, mine.cards[0]);
    await until(() => g.log.some((r) => r.id && r.outcome !== undefined));
    const { id } = g.log.find((r) => r.id);
    g.rule = (r) => (r.id ? { reply: late } : 'cut');
    arrive();
    c.check('the page is closed', await until(() => tab.run(() => location.pathname === '/assets/none').catch(() => false)));
    g.rule = GONE;
    await tab.go(`${g.url}/`);
    await tab.run(() => t.answersRead);
    await c.off(g, tab);
    c.check('the next one does not ask the card again', same(await tab.run(inPage.due, mine.id), [mine.cards[1]]), await tab.run(inPage.due, mine.id));
    await c.back(g, tab);
    await until(async () => (await tab.run(inPage.waiting)) === 0);
    c.expect(id);
});

scenario('the note of an answer the computer has taken', async (c) => {
    const g = await c.device();
    const mine = course(3), [one, two, three] = mine.cards;
    const kept = (tab) => tab.run(() => new Promise((ok) => { const r = indexedDB.open('terramentor-answers'); r.onsuccess = () => { const all = r.result.transaction('answers').objectStore('answers').getAll(); all.onsuccess = () => { r.result.close(); ok(all.result.map((a) => a.id)); }; }; }));
    const again = async (tab) => { g.rule = GONE; await tab.go(`${g.url}/`); await tab.run(() => t.answersRead); await c.off(g, tab); return tab.run(inPage.due, mine.id); };

    // No room for it, as long as this page is open.
    const tab = await c.open(g);
    await tab.run(inPage.keep, mine.id);
    g.rule = NO_COPY;
    await tab.run(() => { const put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function (...a) { if (this.name === 'journal') throw new DOMException('no room', 'QuotaExceededError'); return put.apply(this, a); }; });
    const first = await tab.run(inPage.rate, mine.node, one, 'easy');
    c.expect(first.name);
    await until(() => ratingHeld(first.name) === 1);
    await sleep(1_500);
    c.check('it cannot be written: this page counts nothing as waiting', (await tab.run(inPage.waiting)) === 0 && same(await tab.run(inPage.onDisk, 'journal'), []), await tab.run(inPage.onDisk, 'journal'));
    const without = await again(tab);
    c.check('…and the next one does not ask the card again', same(without.sort(), [two, three].sort()), without);
    await c.back(g, tab, NO_COPY);
    await until(async () => (await tab.run(inPage.waiting)) === 0);

    // Something else is writing there, for longer than an answer waits for the note of another.
    await until(async () => (await kept(tab)).length === 0);
    // The note of the first may have come after the page last read them. Read now, or the third answer waits below for as long as that is not possible.
    await tab.run(inPage.journal);
    await tab.run(() => new Promise((ok) => {
        const r = indexedDB.open('terramentor-courses');
        r.onsuccess = () => { const s = r.result.transaction('journal', 'readwrite').objectStore('journal'); (function on() { if (!globalThis.enough) s.count().onsuccess = () => { ok(); on(); }; })(); };
    }));
    const second = await tab.run(inPage.rate, mine.node, two, 'easy');
    await until(async () => ratingHeld(second.name) === 1 && (await tab.run(inPage.waiting)) === 0);
    g.rule = GONE;
    const third = await tab.run(inPage.rate, mine.node, three, 'easy');
    c.expect(second.name, third.name);
    const here = [second.name, third.name].sort();
    c.check('it takes long: what is answered meanwhile is stored all the same', await until(async () => same((await kept(tab)).sort(), here), 5_000), [await kept(tab), here]);
    await tab.run(() => { globalThis.enough = true; });
    c.check('…and once it is written, only the one that waits is left', await until(async () => same(await kept(tab), [third.name]), 10_000), await kept(tab));
    const last = await again(tab);
    c.check('…and the next page asks none of them', same(last, []), last);
    await c.back(g, tab);
});

scenario('a topic opened without the computer', async (c) => {
    const g = await c.device();
    const tab = await c.open(g, 'store');
    const mine = course();
    const link = insert('resources', { node_id: mine.node, title: 'As it was', url: 'https://example.org/was', type: 'link' });
    await tab.run(inPage.keep, mine.id);
    // The outline came from the computer, only its links from here.
    await tab.run((id) => t.useStore.getState().openProject(id), mine.id);
    await c.off(g, tab);
    await tab.run((id) => t.useStore.getState().selectNode(id), mine.node);
    const titles = () => tab.run(() => t.useStore.getState().resources.map((r) => r.title));
    c.check('its links are read here', await until(async () => same(await titles(), ['As it was'])), await titles());
    db.prepare('UPDATE resources SET title = ? WHERE id = ?').run('Changed there', link);
    await c.back(g, tab, NO_COPY);
    c.check('back: they are read again', await until(async () => same(await titles(), ['Changed there']), 10_000), await titles());
});

scenario('what the phone showed is read again when the computer is back', async (c) => {
    const g = await c.device();
    const tab = await c.open(g, 'store');
    const mine = course(4), other = course(1);
    const state = (fn, ...a) => tab.run(`(...a) => (${fn})(t.useStore.getState(), ...a)`, ...a);
    const [scale, model] = ['drill_time_scale', 'ai_model'].map((key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null);
    const set = (key, value) => (value === null ? db.prepare('DELETE FROM settings WHERE key = ?').run(key) : db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value));
    c.atEnd(() => { set('drill_time_scale', scale); set('ai_model', model); });
    set('drill_time_scale', '2');
    set('ai_model', 'one-of-the-computers');
    await tab.run(inPage.keep, mine.id);
    const load = () => tab.run(async (project) => { const s = t.useStore.getState(); await s.loadSettings(); await s.loadProjects(); await s.openProject(project); await s.loadFeed({ kind: 'project', id: project }); }, mine.id);
    await load();
    const model1 = await state((s) => s.aiModel);
    const courses = (id) => state((s, id) => s.projects.some((p) => p.id === id), id);
    await c.off(g, tab);
    await load();
    const cards = () => state((s) => s.feedCards.filter((f) => f.kind === 'flashcard').map((f) => f.card.id));
    const shown = await cards();
    c.check('without it the course is read here', shown.length === 4 && await state((s) => s.drillTimeScale) === '2', shown);
    c.check('…the courses that are not here stay on the list', await courses(other.id) && await courses(mine.id));
    c.check('…and which model answers is not made up', model1 === 'one-of-the-computers' && await state((s) => s.aiModel) === model1, [model1, await state((s) => s.aiModel)]);

    // On the computer, meanwhile: a setting, the outline, one card studied and one new.
    set('drill_time_scale', '3');
    db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Renamed there', mine.node);
    softDelete('flashcards', shown[0]);
    softDelete('flashcards', shown[3]);
    const fresh = insert('flashcards', { node_id: mine.node, front: 'Written there', back: 'Back' });
    // The reader is at the second card; the first is on the screen too.
    await tab.run((id) => { const at = t.useStore.getState().feedCards.findIndex((f) => f.card?.id === id); const { key } = t.useStore.getState().feedCards[at]; globalThis.first = t.useStore.getState().feedCards[0]; t.setFeedReaderFront(() => key); }, shown[1]);
    await c.back(g, tab, NO_COPY);
    c.check('back: the settings are read again', await until(async () => (await state((s) => s.drillTimeScale)) === '3', 15_000), await state((s) => s.drillTimeScale));
    c.check('…and the outline', await until(async () => (await state((s) => s.nodes[0]?.title)) === 'Renamed there', 15_000), await state((s) => s.nodes[0]?.title));
    c.check('…and the stream below the screen: what is new there is in it, what is gone is not', await until(async () => { const now = await cards(); return now.includes(fresh) && !now.includes(shown[3]); }, 15_000), [shown, fresh, await cards()]);
    c.check('…while the card on the screen stays, though it is gone there', await state((s) => s.feedCards[0] === globalThis.first), await cards());
    // Nobody is reading it: all of it is the computer's.
    await tab.run(() => { t.setFeedReaderFront(null); });
    await c.off(g, tab);
    await tab.run((project) => t.useStore.getState().loadFeed({ kind: 'project', id: project }), mine.id);
    c.check('gone again: what the copy has', (await cards()).includes(shown[3]), await cards());
    await c.back(g, tab, NO_COPY);
    c.check('back, and nobody on the page: all of it is read again', await until(async () => { const now = await cards(); return now.includes(fresh) && !now.includes(shown[0]); }, 15_000), await cards());
});

scenario('an outline keeps what was answered while the answers are on their way', async (c) => {
    const g = await c.device();
    const tab = await c.open(g, 'store');
    const mine = course(3);
    await tab.run(inPage.keep, mine.id);
    await c.off(g, tab);
    for (const card of mine.cards.slice(0, 2)) c.expect((await tab.run(inPage.rate, mine.node, card, 'easy')).name);
    await tab.run((id) => t.useStore.getState().openProject(id), mine.id);
    const seen = () => tab.run(() => t.useStore.getState().nodes[0]?.seen);
    c.check('without the computer it counts them', await until(async () => (await seen()) === 2, 15_000), await seen());
    await tab.run(() => { globalThis.shown = []; t.useStore.subscribe((s, was) => { if (s.nodes !== was.nodes) globalThis.shown.push(s.nodes[0]?.seen); }); });
    let arrive;
    const sent = new Promise((ok) => { arrive = ok; });
    await c.back(g, tab, (r) => (isCopy(r) ? 'cut' : r.id ? { hold: sent } : 'pass'));
    await until(() => g.log.some((r) => r.id && r.name));
    await sleep(1_500);
    const early = await tab.run(() => globalThis.shown);
    arrive();
    db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Renamed there', mine.node);
    c.check('back, and they are sent: it is read again from the computer', await until(() => tab.run(() => t.useStore.getState().nodes[0]?.title === 'Renamed there'), 15_000), await tab.run(() => t.useStore.getState().nodes[0]?.title));
    const all = await tab.run(() => globalThis.shown);
    c.check('…and at no moment it counted fewer', all.every((n) => n === 2), [early, all]);
});

scenario('an outline keeps what was answered while the computer cannot save the answers', async (c) => {
    const g = await c.device();
    const tab = await c.open(g, 'store');
    const mine = course(3);
    await tab.run(inPage.keep, mine.id);
    await c.off(g, tab);
    for (const card of mine.cards.slice(0, 2)) c.expect((await tab.run(inPage.rate, mine.node, card, 'easy')).name);
    await tab.run((id) => t.useStore.getState().openProject(id), mine.id);
    const seen = () => tab.run(() => t.useStore.getState().nodes[0]?.seen);
    c.check('without the computer it counts them', await until(async () => (await seen()) === 2, 15_000), await seen());
    await tab.run(() => { globalThis.shown = []; t.useStore.subscribe((s, was) => { if (s.nodes !== was.nodes) globalThis.shown.push(s.nodes[0]?.seen); }); });
    db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Renamed there', mine.node);
    await c.back(g, tab, (r) => (isCopy(r) ? 'cut' : r.id ? { status: 500 } : 'pass'));
    await until(() => g.log.filter((r) => r.id && r.name).length >= 2);
    await sleep(1_500);
    c.check('back, and it cannot save them: they still count', await seen() === 2 && (await tab.run(() => globalThis.shown)).every((n) => n === 2), [await seen(), await tab.run(() => globalThis.shown)]);
    g.rule = UP;
    await tab.run(() => { dispatchEvent(new Event('online')); });
    c.check('…once it can, it is read again from the computer', await until(() => tab.run(() => t.useStore.getState().nodes[0]?.title === 'Renamed there'), 30_000), await tab.run(() => t.useStore.getState().nodes[0]?.title));
    const all = await tab.run(() => globalThis.shown);
    c.check('…and at no moment it counted fewer', all.length > 0 && all.every((n) => n === 2), all);
});

scenario('the courses not kept here are listed while the computer cannot save an answer', async (c) => {
    const g = await c.device();
    const mine = course(2), other = course(1);
    const tab = await c.open(g, 'store');
    await tab.run(inPage.keep, mine.id);
    await c.off(g, tab);
    c.expect((await tab.run(inPage.rate, mine.node, mine.cards[0], 'easy')).name);
    const listed = () => tab.run(() => t.useStore.getState().projects.map((p) => p.id));
    await tab.run(() => t.useStore.getState().loadProjects());
    c.check('fixture: without the computer only the one kept here is listed', same(await listed(), [mine.id]), await listed());
    const met = () => tab.run((id) => t.useStore.getState().projects.find((p) => p.id === id)?.seen_card_count, mine.id);
    c.check('fixture: it counts the card answered here', (await met()) === 1, await met());
    await c.back(g, tab, (r) => (r.id ? { status: 500 } : 'pass'));
    c.check('back, and it cannot save the answer: the others are listed all the same', await until(async () => (await listed()).includes(other.id), 15_000), await listed());
    c.check('fixture: the answer still waits', (await tab.run(inPage.waiting)) === 1, await tab.run(inPage.waiting));
    c.check('…and the one kept here still counts it', (await met()) === 1, await met());
    await tab.run(() => t.useStore.getState().loadProjects());
    c.check('…also when the list is read once more', (await met()) === 1 && (await listed()).includes(other.id), [await met(), await listed()]);
    db.prepare('UPDATE projects SET name = ? WHERE id = ?').run('Renamed there', mine.id);
    const name = () => tab.run((id) => t.useStore.getState().projects.find((p) => p.id === id)?.name, mine.id);
    await tab.run(() => t.useStore.getState().loadProjects());
    c.check('…by the name it has on the computer', (await name()) === 'Renamed there' && (await met()) === 1, [await name(), await met()]);
    g.rule = UP;
    await tab.run(() => { dispatchEvent(new Event('online')); });
    c.check('…and it is sent once the computer can save it', await until(async () => (await tab.run(inPage.waiting)) === 0, 30_000), await tab.run(inPage.waiting));
    const own = () => tab.run((id) => !t.fromDevice(t.useStore.getState().projects.find((p) => p.id === id)), mine.id);
    c.check('…then the list is the computer\'s again, the card counted', await until(async () => (await own()) && (await met()) === 1, 15_000), [await own(), await met()]);
});

scenario('an answer the computer refuses no longer counts on the phone', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const mine = course(2), other = course(1);
    await tab.run(inPage.keep, mine.id);
    await tab.run(inPage.keep, other.id);
    await c.off(g, tab);
    const lost = await tab.run(inPage.rate, mine.node, mine.cards[0], 'easy');
    const good = await tab.run(inPage.rate, other.node, other.cards[0], 'easy');
    c.expect(good.name);
    c.check('it counts here', same(await tab.run(inPage.due, mine.id), [mine.cards[1]]), await tab.run(inPage.due, mine.id));
    db.prepare('UPDATE flashcards SET uuid = ? WHERE id = ?').run(randomUUID(), mine.cards[0]);
    await c.back(g, tab, NO_COPY);
    c.check('back: the other is taken', await until(() => ratingHeld(good.name) === 1));
    await until(() => tab.run(() => t.allAnswers().every((a) => a.refused !== undefined)));
    await c.off(g, tab);
    c.check('gone again: the card is asked again', (await tab.run(inPage.due, mine.id)).length === 2 && ratingHeld(lost.name) === 0, await tab.run(inPage.due, mine.id));
    c.check('…and the one that was taken is not', same(await tab.run(inPage.due, other.id), []), await tab.run(inPage.due, other.id));
});

scenario('a course that is no longer there', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const deleted = course(), another = course(), stays = course();
    for (const { id } of [deleted, another, stays]) await tab.run(inPage.keep, id);
    softDelete('projects', deleted.id);
    // An older copy of the library was put back, and the number is another course's.
    db.prepare('UPDATE projects SET uuid = ? WHERE id = ?').run(randomUUID(), another.id);
    // Something else at the address, or an older server without this route, is not the word of the computer.
    for (const [label, how] of [['a page that is not the computer\'s', { status: 404, type: 'text/html', body: '<p>404' }], ['a server without the route', { status: 404, body: '{"error":"Not found"}' }], ['a failure', { status: 500 }]]) {
        g.rule = (r) => (r.path.endsWith('/offline') ? how : 'pass');
        await tab.run(inPage.refresh);
        c.check(`${label}: every course stays`, (await tab.run(inPage.held)).length === 3, await tab.run(inPage.held));
    }
    g.rule = UP;
    await tab.run(inPage.refresh);
    c.check('deleted there, or another course under its number: it leaves the phone, and the third stays', same(await tab.run(inPage.held), [stays.id]), await tab.run(inPage.held));
});

scenario('a course taken off the phone while the computer is asked for one', async (c) => {
    const g = await c.device();
    const tab = await c.open(g), other = await c.open(g);
    const mine = course(), next = course(), last = course();
    const remove = (on, { id }) => on.run((id) => Promise.race([t.removeCourse(t.heldCourses().find((h) => h.id === id).uuid).then(() => 'gone'), new Promise((ok) => setTimeout(() => ok('still waiting'), 4_000))]), id);
    const kept = async () => [await tab.run(inPage.held), (await tab.run(inPage.onDisk, 'copies')).map((x) => JSON.parse(x.text).course.id)];
    const files = () => tab.run(inPage.caches);
    const holding = () => { let open; const held = new Promise((ok) => { open = ok; }); c.atEnd(() => open()); return { held, open }; };
    await tab.run(inPage.keep, mine.id);

    // Another is on its way, as when room is made for it.
    let wait = holding();
    g.log.length = 0;
    g.rule = (r) => (isCopy(r) ? { hold: wait.held } : 'pass');
    const coming = tab.run(inPage.keep, next.id);
    await until(() => g.log.some(isCopy));
    c.check('another is on its way: it goes at once', await remove(tab, mine) === 'gone' && same(await kept(), [[], []]), await kept());
    c.check('…and the files that the other counts on stay', same(await files(), { 'terramentor-offline': 2 }), await files());
    wait.open();
    c.check('…which comes, alone', (await coming).id === next.id && same(await kept(), [[next.id], [next.id]]) && same(await files(), { 'terramentor-offline': 2 }), [await kept(), await files()]);

    // It is itself being asked about, and there is a newer copy of it.
    db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Renamed', next.node);
    wait = holding();
    g.log.length = 0;
    const looking = tab.run(inPage.refresh);
    await until(() => g.log.some(isCopy));
    c.check('it is being asked about: it goes at once', await remove(tab, next) === 'gone' && same(await kept(), [[], []]), await kept());
    wait.open();
    await looking;
    c.check('…and does not come back with the reply', same(await kept(), [[], []]), await kept());
    c.check('…nor does anything of it stay', await until(async () => same(await files(), {}), 5_000), await files());

    // It has just arrived, and is asked about once more; another tab shows it as kept.
    wait = holding();
    g.log.length = 0;
    g.rule = (r) => (isCopy(r) && g.log.filter(isCopy).length ? { hold: wait.held } : 'pass');
    const ending = tab.run(inPage.keep, last.id);
    await until(async () => g.log.filter(isCopy).length === 2 && same(await other.run(inPage.held), [last.id])); // that tab hears of it a moment later
    c.check('taken off in another tab at the very end of its download', await remove(other, last) === 'gone' && same(await kept(), [[], []]), await kept());
    wait.open();
    const end = await ending;
    c.check('…it stays off, and its download does not say that it is here', !end.id && same(await kept(), [[], []]) && await until(async () => same(await files(), {}), 5_000), [end, await kept(), await files()]);
});

scenario('a phone that cannot keep one', async (c) => {
    const g = await c.device();
    const mine = course();
    const full = await c.open(g, 'room=none');
    c.check('no room: said, and nothing is left behind', same([(await full.run(inPage.keep, mine.id)).why, await full.run(inPage.held), await full.run(inPage.caches)], ['room', [], {}]), [await full.run(inPage.held), await full.run(inPage.caches)]);
    const tab = await c.open(g);
    g.rule = (r) => (r.path.endsWith('/offline') ? { status: 200, body: JSON.stringify({ version: COPY_VERSION + 1, course: { id: mine.id, uuid: 'x', name: 'x' }, tables: {} }) } : 'pass');
    c.check('a copy only a newer app can read: said, and not kept', same([(await tab.run(inPage.keep, mine.id)).why, await tab.run(inPage.held)], ['newer', []]));
    g.rule = UP;
    const [code] = Object.keys(FILES);
    const engine = g.files[code];
    delete g.files[code];
    const missing = await tab.run(inPage.keep, mine.id);
    c.check('the engine is not there, a page is: not kept', /is not there/.test(missing.why) && same(await tab.run(inPage.held), []), missing);
    g.files[code] = ['text/javascript', 'throw new Error("broken")'];
    c.check('an engine that does not start: the course is kept', (await tab.run(inPage.keep, mine.id)).id === mine.id);
    await c.off(g, tab);
    for (const time of ['first', 'second', 'third']) {
        const r = await tab.run(inPage.read, 'getNodes', mine.id);
        c.check(`…and a read gets what it would get without one (${time} time)`, r.unreached === true, r);
    }
    g.files[code] = engine;
});

scenario('a download, for the one who waits for it', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const one = bigCourse(), two = bigCourse(), three = bigCourse();
    const of = (d) => tab.run(inPage.follow, d.id);
    const last = async (d) => (await of(d)).shares.at(-1);
    const rises = (shares) => shares[0] === 0 && shares.at(-1) === 1 && shares.every((s, i) => !i || s >= shares[i - 1]);
    let rest = later();
    c.atEnd(() => rest.open());
    /** Half of a course comes, and the rest of it once `rest` is opened. */
    const HALF = (r) => (isCopy(r) ? { of: 2, piece: (i) => i && rest } : 'pass');
    g.rule = HALF;
    await tab.run(inPage.start, one.id);
    await until(async () => (await last(one)) > 0.5, 10_000);
    await sleep(300);
    c.check('the first: the app and the engine come with it, then a part of the course is here, and not all', (await of(one)).shares.includes(0.5) && (await last(one)) > 0.6 && (await last(one)) < 0.95, await of(one));
    await tab.run(inPage.start, two.id);
    await sleep(500);
    c.check('one asked for meanwhile waits for its turn, and nothing is said of it', same(await of(two), { shares: [], ended: null }), await of(two));
    rest.open();
    await until(async () => (await of(one)).ended);
    const first = await of(one);
    c.check('it only ever rises, from nothing to all of it', rises(first.shares) && new Set(first.shares).size > 5, first.shares);
    const { text } = await tab.run(inPage.onDisk, 'copies', first.ended.uuid) ?? {};
    c.check('its size is the bytes of its text', text?.length > 400_000 && first.ended.size === Buffer.byteLength(text) && first.ended.size > text.length, [first.ended.size, text?.length]);
    c.check('…and what the learner has with it is the computer\'s word', same(first.ended.holds, { topics: 1, lessons: 1, files: false }), first.ended.holds);
    await until(async () => (await of(two)).ended);
    c.check('then the other: it has only the course to wait for', rises((await of(two)).shares) && same((await of(two)).shares.slice(0, 2), [0, 0]), (await of(two)).shares);

    // The time limit of a request is for the next piece, not for all of them.
    await tab.run(() => { const set = setTimeout; globalThis.setTimeout = (fn, ms, ...a) => set(fn, ms === 120_000 ? 1_500 : ms, ...a); });
    g.rule = (r) => (isCopy(r) ? { of: 5, piece: () => sleep(600) } : 'pass');
    c.check('slow, and it never stops coming: kept', (await tab.run(inPage.keep, three.id)).id === three.id);
    rest = later();
    g.rule = HALF;
    await tab.run(inPage.start, one.id);
    c.check('the computer falls silent in the middle of it: given up', await until(async () => (await of(one)).ended?.why === 'AbortError', 10_000), await of(one));
    // A copy holds things of the whole library too (its settings), which the scenarios beside this one change: it may have been read anew.
    const still = await tab.run(inPage.onDisk, 'copies', first.ended.uuid);
    c.check('…and the course is still here, whole', (await tab.run(inPage.held)).includes(one.id) && JSON.parse(still.text).course.uuid === first.ended.uuid && still.text.length > 400_000, still?.text.length);
});

scenario('a download that is stopped', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const one = bigCourse(), two = bigCourse(), three = bigCourse();
    const of = (d) => tab.run(inPage.follow, d.id);
    const ended = async (d) => { await until(async () => (await of(d)).ended, 10_000); return (await of(d)).ended; };
    const left = async () => [await tab.run(inPage.held), await tab.run(inPage.caches), (await tab.run(inPage.onDisk, 'copies')).length];
    /** This course's requests alone. */
    const asked = (d) => g.log.filter((r) => isCopy(r) && r.path.includes(`/${d.id}/`));
    let rest = later();
    c.atEnd(() => rest.open());
    g.rule = halfOf(one, rest);
    await tab.run(inPage.start, one.id);
    await until(async () => (await of(one)).shares.at(-1) > 0.6, 10_000);
    await tab.run(inPage.stop, one.id);
    c.check('at half: it ends at once', same(await ended(one), { why: 'AbortError' }), await of(one));
    c.check('…nothing of it is left, nor of what came with it', same(await left(), [[], {}, 0]), await left());
    c.check('…and the rest of it is not sent any more', await until(() => { rest.open(); return asked(one)[0].left === true; }, 5_000), asked(one));

    // The engine itself is still on its way.
    const engine = Object.keys(FILES)[1];
    rest = later();
    g.files[engine] = [(res) => void rest.then(() => { res.writeHead(200, { 'content-type': 'application/wasm' }); res.end(built.wasm); })];
    await tab.run(inPage.start, one.id);
    await until(async () => (await of(one)).shares.at(-1) > 0, 10_000);
    await tab.run(inPage.stop, one.id);
    c.check('before the engine is here: it ends at once', same([await ended(one), (await left())[1], asked(one).length], [{ why: 'AbortError' }, {}, 1]), [await of(one), await left()]);
    rest.open();
    g.files[engine] = FILES[engine];

    // The engine is here, and the browser is slow to say who keeps the app.
    await tab.run(() => { globalThis.keepsNoApp = false; globalThis.appAsked = 0; navigator.serviceWorker.getRegistration = () => { appAsked++; return new Promise(() => { }); }; });
    await tab.run(inPage.start, one.id);
    await until(() => tab.run(() => appAsked === 1), 10_000);
    await tab.run(inPage.stop, one.id);
    c.check('before the app is kept: it ends at once', same([await ended(one), await left()], [{ why: 'AbortError' }, [[], {}, 0]]), [await of(one), await left()]);
    await tab.run(() => { globalThis.keepsNoApp = true; });

    // It is here, and is being asked about once more.
    rest = later();
    g.log.length = 0;
    g.rule = (r) => (isCopy(r) && r.path.includes(`/${one.id}/`) && asked(one).length ? { hold: rest } : 'pass');
    await tab.run(inPage.start, one.id);
    await until(() => asked(one).length === 2, 10_000);
    await tab.run(inPage.stop, one.id);
    c.check('at the very end of it: it goes again, whatever the computer is still busy with', same([await ended(one), await left()], [{ why: 'AbortError' }, [[], {}, 0]]), [await of(one), await left()]);
    c.check('…and the computer is not asked any more', await until(() => { rest.open(); return asked(one)[1].left === true; }, 5_000), asked(one));

    g.rule = UP;
    const before = await tab.run(inPage.keep, one.id);
    db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Renamed', one.node);
    rest = later();
    g.rule = halfOf(one, rest);
    await tab.run(inPage.start, one.id);
    await until(async () => (await of(one)).shares.at(-1) > 0.3, 10_000);
    await tab.run(inPage.stop, one.id);
    const now = await tab.run(() => ({ ...t.heldCourses()[0] }));
    c.check('one that was here, at half: it is still here, as it was', (await ended(one)).why === 'AbortError' && now.id === one.id && !(await tab.run(inPage.onDisk, 'copies', before.uuid)).text.includes('Renamed') && (await left())[1]['terramentor-offline'] === 2, [await of(one), now]);

    rest.open();
    rest = later();
    g.log.length = 0;
    g.rule = (r) => (isCopy(r) && r.path.includes(`/${one.id}/`) && asked(one).length ? { hold: rest } : 'pass');
    await tab.run(inPage.start, one.id);
    await until(() => asked(one).length === 2, 10_000);
    await tab.run(inPage.stop, one.id);
    c.check('…and at the very end: it stays', (await ended(one)).why === 'AbortError' && same((await left()).slice(0, 2), [[one.id], { 'terramentor-offline': 2 }]), [await of(one), await left()]);

    // Let go before it is replaced: whatever is still held by it would hold up every later download.
    rest.open();
    rest = later();
    g.log.length = 0;
    g.rule = halfOf(two, rest);
    await tab.run(inPage.start, two.id);
    await until(async () => (await of(two)).shares.at(-1) > 0.3, 10_000);
    await tab.run(inPage.start, three.id);
    await tab.run(inPage.stop, three.id);
    c.check('one that waits for its turn: it ends at once, and never began', same([await ended(three), (await of(three)).shares, asked(two).length, asked(three).length], [{ why: 'AbortError' }, [], 1, 0]), [await of(three), asked(two), asked(three)]);
    rest.open();
    c.check('…and the one before it goes on', (await ended(two)).id === two.id, await of(two));
    g.log.length = 0;
    await tab.run(inPage.start, three.id, 2);
    c.check('before the computer was asked: it is not asked, and nothing is kept', (await ended(three)).why === 'AbortError' && !asked(three).length && same((await tab.run(inPage.held)).sort(), [one.id, two.id].sort()), [await of(three), await tab.run(inPage.held), asked(three)]);
});

scenario('a download, as the cards show it', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const one = bigCourse(), two = bigCourse(), three = bigCourse();
    /** Follow a course as its card does, and write down each thing said of it. */
    const watch = (d) => tab.run((id) => {
        const w = (globalThis.cards ??= {})[id] = { said: [], ends: [] };
        w.off = t.watchDownload(id, () => { w.said.push(t.downloadOf(id) ?? null); });
    }, d.id);
    const press = (d) => tab.run((id) => { void t.startDownload(id).then((end) => { (globalThis.ends ??= []).push(end && ('course' in end ? end.course.id : end.why)); }); }, d.id);
    const of = (d) => tab.run((id) => t.downloadOf(id) ?? null, d.id);
    const said = (d) => tab.run((id) => cards[id].said, d.id);
    const ends = () => tab.run(() => globalThis.ends ?? []);
    const stop = (d) => tab.run((id) => { t.stopDownload(id); return t.downloadOf(id) ?? null; }, d.id);
    let rest = later();
    c.atEnd(() => rest.open());
    const HALF = (r) => (isCopy(r) ? { of: 2, piece: (i) => i && rest } : 'pass');
    g.rule = HALF;
    for (const d of [one, two, three]) await watch(d);

    await press(one);
    c.check('the first shows how far it is from its first moment', same((await said(one))[0], { is: 'running', percent: 0 }), await said(one));
    await press(two);
    c.check('one asked for meanwhile waits', same(await of(two), { is: 'waiting' }), await of(two));
    await press(two);
    c.check('…and is not asked for twice', same(await ends(), [null]) && same(await of(two), { is: 'waiting' }), await ends());
    await until(async () => (await of(one)).percent > 55, 10_000);
    c.check('the app does not reload itself meanwhile', await tab.run(() => t.canReloadNow()) === false);
    rest.open();
    await until(async () => (await ends()).length === 3);
    const steps = (await said(one)).map((x) => x && x.percent);
    c.check('its percent only rises, each is said once, and 100 is never said', steps.at(-1) === null && steps.slice(0, -1).every((p, i, all) => Number.isInteger(p) && p < 100 && (!i || p > all[i - 1])) && steps.length > 4, steps);
    c.check('both end with their course, in their order', same(await ends(), [null, one.id, two.id]) && same((await tab.run(inPage.held)).sort((a, b) => a - b), [one.id, two.id]), [await ends(), await tab.run(inPage.held)]);
    c.check('…the second ran in its turn, and nothing is said of either any more', same((await said(two)).slice(0, 2), [{ is: 'waiting' }, { is: 'running', percent: 0 }]) && same([await of(one), await of(two)], [null, null]), await said(two));
    c.check('…and the app may reload itself again', await tab.run(() => t.canReloadNow()) === true);

    // Stopped, and asked for again before it has noticed.
    rest = later();
    await tab.run(() => { ends.length = 0; });
    await press(three);
    await until(async () => (await of(three)).percent > 20, 10_000);
    c.check('stopped: at once nothing is said of it', await stop(three) === null);
    await tab.run((id) => { void t.startDownload(id); t.stopDownload(id); void t.startDownload(id).then((end) => ends.push(end?.course?.id)); }, three.id);
    rest.open();
    await until(async () => (await ends()).includes(three.id), 10_000);
    c.check('…and asked for again it comes, whatever the stopped ones still do', same((await ends()).filter(Boolean), [three.id]) && await of(three) === null && (await tab.run(inPage.held)).includes(three.id), await ends());
    c.check('…and nothing holds the app back', await tab.run(() => t.canReloadNow()) === true);

    // One that comes by itself (src/offline/keepAll.ts) begins again on a new page, and nobody waits for it.
    const quiet = bigCourse(), last = later();
    rest = later();
    c.atEnd(() => last.open());
    g.rule = (r) => (isCopy(r) ? { of: 3, piece: (i) => [null, rest, last][i] } : 'pass');
    await tab.run((id) => { ends.length = 0; void t.startDownload(id, { quiet: true }).then((end) => ends.push(end?.course?.id)); }, quiet.id);
    c.check('nor does one that nobody asked for, while it is on its way', await until(() => tab.run((id) => t.downloadOf(id)?.percent > 20, quiet.id), 10_000) && await tab.run(() => t.canReloadNow()) === true);
    const far = (await of(quiet)).percent, copies = () => g.log.filter((r) => r.path === `/api/projects/${quiet.id}/offline`).length;
    await press(quiet);
    const wanted = await of(quiet);
    c.check('asked for meanwhile: from then on it is one that somebody waits for, and it goes on from where it is', wanted.is === 'running' && !wanted.quiet && wanted.percent >= far && far > 20 && copies() === 1 && await tab.run(() => t.canReloadNow()) === false, [far, wanted, copies()]);
    rest.open();
    c.check('…for as long as it is', await until(() => tab.run((id, far) => { const it = t.downloadOf(id); return it?.percent > far && !it.quiet; }, quiet.id, wanted.percent), 10_000), await of(quiet));
    last.open();
    await until(async () => (await ends()).length === 2);
    c.check('…whoever asked hears that it is here, and nothing holds the app back', same(await ends(), [quiet.id, quiet.id]) && await tab.run(() => t.canReloadNow()) === true, await ends());

    // Stopped while it looks which files are here, which does not notice: it goes on to the next step.
    await tab.run(() => {
        const { match } = Cache.prototype;
        globalThis.held = 0;
        const gate = new Promise((ok) => { globalThis.letGo = () => { Cache.prototype.match = match; ok(); }; });
        Cache.prototype.match = async function (...a) { held++; await gate; return match.apply(this, a); };
        for (const id in cards) cards[id].said.length = 0;
    });
    await press(three);
    c.check('nothing else is at work: it runs from its first moment', same((await said(three))[0], { is: 'running', percent: 0 }), await said(three));
    await until(() => tab.run(() => held > 0));
    await stop(three);
    await tab.run(() => { letGo(); });
    await until(() => tab.run(() => t.canReloadNow()));
    c.check('stopped where it cannot notice at once: nothing more is said of it', (await said(three)).at(-1) === null && await of(three) === null, await said(three));

    // Stopped with all of it here, as it is being written down.
    const four = bigCourse(), five = bigCourse();
    for (const d of [four, five]) await watch(d);
    const ofFive = (r) => r.path === `/api/projects/${five.id}/offline`, asked = () => g.log.filter(ofFive).length;
    await tab.run((id) => {
        ends.length = 0;
        globalThis.seen = [];
        t.onCoursesChange(() => { if (t.heldCourses().some((h) => h.id === id)) seen.push(t.downloadOf(id) ?? 'downloaded'); });
        globalThis.written = new Promise((ok) => { void navigator.locks.request('terramentor-courses-write', () => new Promise((free) => { globalThis.letWrite = free; ok(); })); });
        return written;
    }, four.id);
    await press(four);
    await until(async () => (await of(four))?.percent === 99, 10_000);
    await stop(four);
    await tab.run(() => { letWrite(); });
    await until(() => tab.run(() => t.canReloadNow()), 10_000);
    c.check('stopped as it is being written down: nobody is told that it is here', !(await tab.run(() => seen)).includes('downloaded') && same([await of(four), (await tab.run(inPage.held)).includes(four.id), await ends()], [null, false, [null]]), [await tab.run(() => seen), await of(four), await ends()]);

    // Taken off in another tab, which had it as kept already.
    const other = await c.open(g);
    const wait = later();
    c.atEnd(() => wait.open());
    g.log.length = 0;
    g.rule = (r) => (ofFive(r) && asked() ? { hold: wait } : 'pass');
    await tab.run(() => { ends.length = 0; });
    await press(five);
    await until(async () => asked() === 2 && (await other.run(inPage.held)).includes(five.id), 10_000);
    await other.run((id) => t.removeCourse(t.heldCourses().find((h) => h.id === id).uuid), five.id);
    wait.open();
    await until(async () => (await ends()).length === 1, 10_000);
    c.check('taken off in another tab at the very end: no failure is said of it', same([await of(five), await ends(), (await tab.run(inPage.held)).includes(five.id)], [null, [null], false]) && !(await said(five)).some((x) => x?.is === 'failed'), [await of(five), await ends(), await said(five)]);

    // What stood in the way stays for as long as a card shows it.
    await tab.run(() => { ends.length = 0; });
    g.rule = NO_COPY;
    await press(one);
    await until(async () => (await ends()).length === 1);
    c.check('it does not arrive: said on the card', same([await of(one), await ends()], [{ is: 'failed', why: 'lost' }, ['lost']]), [await of(one), await ends()]);
    await tab.run((id) => { cards[id].off(); cards[id].off = t.watchDownload(id, () => { }); return new Promise((ok) => setTimeout(ok, 20)); }, one.id);
    c.check('…the card drawn anew still says it', same(await of(one), { is: 'failed', why: 'lost' }), await of(one));
    await tab.run((id) => { cards[id].off(); return new Promise((ok) => setTimeout(ok, 20)); }, one.id);
    c.check('…and with the card gone it is forgotten', await of(one) === null);
    await press(one);
    await until(async () => (await ends()).length === 2);
    c.check('no card shows it: only the one who asked is told', same([await of(one), (await ends())[1]], [null, 'lost']), [await of(one), await ends()]);
    await press(two);
    await until(async () => (await ends()).length === 3);
    g.rule = UP;
    await press(two);
    c.check('tried again: it runs, and the failure is no longer said', (await of(two))?.is !== 'failed' && await until(async () => (await ends())[3] === two.id, 10_000) && await of(two) === null, [await of(two), await ends()]);
    await tab.run(() => { IDBObjectStore.prototype.put = function () { throw new DOMException('no room', 'QuotaExceededError'); }; });
    db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Renamed', two.node);
    await press(two);
    await until(async () => (await of(two))?.is === 'failed', 10_000);
    c.check('no room: that is what is said', same(await of(two), { is: 'failed', why: 'room' }), await of(two));
});

scenario('the courses that are not here, by name', async (c) => {
    const g = await c.device();
    const tab = await c.open(g), other = await c.open(g);
    const mine = course(), second = course();
    const all = (...names) => names.map((name, i) => ({ id: 9000 + i, name, color: '#00aa88', icon: 'book', status: i ? 'completed' : 'active' }));
    /** As the list of courses gives them, with more than their names. */
    const note = (on, ...names) => on.run((list) => t.noteLibrary(list), all(...names).map((x) => ({ ...x, description: 'All about it', mastery: 12 })));
    const names = (on) => on.run(() => t.libraryNames().map((x) => x.name).join(''));
    const mirror = () => tab.run(() => localStorage.getItem('terramentor.courseNames'));
    const row = () => tab.run(inPage.onDisk, 'state', 'names');
    for (const on of [tab, other]) await on.run(async () => { await t.listKnown(); globalThis.told = 0; t.onCoursesChange(() => { globalThis.told++; }); });
    await note(other, 'A', 'Z');
    await sleep(20);
    await note(tab, 'A', 'B');
    const databases = () => tab.run(async () => (await indexedDB.databases()).map((d) => d.name).filter((n) => /courses/.test(n)));
    c.check('none is kept: none is written down', same([await mirror(), await names(tab), await databases()], [null, '', []]), [await mirror(), await databases()]);
    await tab.run(inPage.keep, mine.id);
    c.check('one is kept: all are named, with what a list shows of them and no more', same(await tab.run(() => t.libraryNames()), all('A', 'B')) && same((await row())?.all, all('A', 'B')), [await mirror(), await row()]);
    c.check('this tab hears of it, and so does another', await until(async () => (await tab.run(() => told)) > 0 && (await other.run(() => told)) > 0, 2_000), [await tab.run(() => told), await other.run(() => told)]);
    await note(tab, 'A', 'B', 'C');
    c.check('a course more: it is named in both, and on the disk', await names(tab) === 'ABC' && await until(async () => await names(other) === 'ABC' && (await row()).all.length === 3, 5_000), [await names(other), await row()]);
    await other.run(inPage.keep, second.id);
    c.check('the other tab has read an older list: what it keeps does not bring that back', await names(tab) === 'ABC' && (await row()).all.length === 3, [await names(tab), await row()]);
    await note(tab, 'A', 'B');
    c.check('one deleted on the computer is no longer named', await until(async () => await names(other) === 'AB' && (await row()).all.length === 2, 5_000), [await names(other), await row()]);
    await note(other, 'A', 'Z');
    c.check('…whichever tab read it last', await until(async () => await names(tab) === 'AZ' && (await row()).all[1].name === 'Z', 5_000), [await names(tab), await row()]);
    // The browser was killed before it wrote its localStorage.
    await tab.run(() => { localStorage.clear(); });
    await tab.go(`${g.url}/`);
    await tab.run(() => t.listKnown());
    c.check('killed: the next page knows them from the disk', await names(tab) === 'AZ', await mirror());
    await tab.run(() => Promise.all(t.heldCourses().map((h) => t.removeCourse(h.uuid))));
    c.check('the last course is taken off: the names go with it', same([await tab.run(inPage.held), await mirror(), await row(), await names(tab)], [[], null, null, '']), [await mirror(), await row()]);
    await note(tab, 'A', 'B');
    await tab.run(inPage.keep, mine.id);
    c.check('fixture: kept again, and named', await names(tab) === 'AB' && !!(await row()));
    await tab.run(() => t.forgetCourses());
    c.check('signed out: gone as well', same([await mirror(), await row(), await names(tab)], [null, null, '']), [await mirror(), await row()]);
});

scenario("an engine whose page side is late", async (c) => {
    const g = await c.device();
    const mine = course();
    await (await c.open(g)).run(inPage.keep, mine.id);
    /** A page the computer has gone from, before what asks the engine is there. */
    const gone = async () => {
        const tab = await c.open(g, 'late');
        await tab.run(() => {
            const set = setTimeout, end = Worker.prototype.terminate;
            globalThis.setTimeout = (f, ms, ...a) => set(f, ms === 120_000 ? 1_000 : ms, ...a);
            globalThis.ended = 0;
            Worker.prototype.terminate = function () { ended++; return end.call(this); };
        });
        await c.off(g, tab);
        return tab;
    };
    const ask = (tab) => tab.run((id) => { globalThis.first = t.askDevice({ method: 'GET', url: `/api/projects/${id}/nodes` }); }, mine.id);
    const said = (tab) => tab.run(() => globalThis.first.then((r) => r && r.status));
    const ended = (tab, n) => until(() => tab.run((n) => globalThis.ended === n, n), 10_000);

    let tab = await gone();
    await sleep(500);
    c.check('fixture: it is asked for as the page opens, once, and no engine starts without it', await tab.run(() => late.length) === 1 && same(await starts(tab), []));
    await tab.run(() => late[0].comes());
    c.check('it comes, and the computer has gone meanwhile: the engine starts with nobody asking', await until(async () => (await starts(tab)).length === 1, 10_000));
    await c.back(g, tab, NO_COPY);
    c.check('the computer is back: it goes again', await ended(tab, 1), await tab.run(() => globalThis.ended));
    await tab.close();
    g.rule = UP;

    tab = await gone();
    await ask(tab);
    await c.back(g, tab, NO_COPY);
    await tab.run(() => late[0].comes());
    c.check('it comes once the computer is back: what was asked before is answered', await said(tab) === 200);
    c.check('…and the engine does not stay for good', await ended(tab, 1), await tab.run(() => globalThis.ended));
    await ask(tab);
    c.check('…nor does one that is started while the computer is there', await said(tab) === 200 && await ended(tab, 2), await tab.run(() => globalThis.ended));
    await tab.close();
    g.rule = UP;

    tab = await gone();
    await ask(tab);
    await tab.run(() => late[0].lost());
    c.check('it does not come: there is nothing to say', await said(tab) === null);
    await ask(tab);
    c.check('…and the next question asks for it again', await until(() => tab.run(() => late.length === 2)), await tab.run(() => late.length));
    await tab.run(() => late[1].comes());
    c.check('…and is answered', await said(tab) === 200);
});

scenario('an engine whose file does not come', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const mine = course();
    await tab.run(inPage.keep, mine.id);
    // The browser cleared it, and the computer it would come from is silent.
    const file = Object.keys(FILES)[1];
    await tab.run(async (url) => { await (await caches.open('terramentor-offline')).delete(url); }, file);
    g.files[file] = [() => { }];
    await c.off(g, tab);
    const r = await tab.run(inPage.read, 'getNodes', mine.id);
    c.check(`a read is told so, and does not wait for ever (${(r.ms / 1000).toFixed(1)} s)`, r.unreached === true && r.ms < 28_000, r); // 10 s for the file; 22 s in all on a busy machine.
});

scenario('an engine that does not start, and one that did not', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const mine = course();
    await tab.run(inPage.keep, mine.id);
    /** So many times what it is started with is not its file; or, `asks`, a request does not reach it. */
    const spoil = (times, asks = 0) => tab.run((n, asks) => {
        globalThis.bad = n;
        globalThis.odd = asks;
        const post = (Worker.prototype.own ??= Worker.prototype.postMessage);
        Worker.prototype.postMessage = function (said, ...rest) {
            if (said.url && globalThis.odd-- > 0) throw new Error('planted: this request fails');
            return said.wasm && globalThis.bad-- > 0 ? post.call(this, { ...said, wasm: new ArrayBuffer(8) }) : post.call(this, said, ...rest);
        };
    }, times, asks);
    const left = () => tab.run(() => globalThis.bad);
    await spoil(1);
    g.rule = GONE;
    const three = await tab.run((id) => Promise.all(['getNodes', 'getProject', 'getDueFlashcards'].map((name) => t.api[name](id).then(() => 'got', (e) => e.message))), mine.id);
    c.check('it failed once, and the next start is there for all of a screen that waits', same(three, ['got', 'got', 'got']) && await left() === -1, [three, await left()]);
    // Twice, so it is not tried again with these courses.
    await c.back(g, tab);
    await tab.go(`${g.url}/`);
    await tab.run(() => t.answersRead);
    await spoil(2);
    await c.off(g, tab);
    const both = await tab.run((id) => Promise.all(['getNodes', 'getProject'].map((name) => t.api[name](id).then(() => 'got', () => 'not'))), mine.id);
    const still = await tab.run(inPage.read, 'getNodes', mine.id);
    c.check('it failed twice, and is given up: a screen gets nothing, and not a part', same(both, ['not', 'not']) && still.unreached === true && await left() === 0, [both, still, await left()]);
    await c.back(g, tab);
    await c.off(g, tab);
    const r = await tab.run(inPage.read, 'getNodes', mine.id);
    c.check('the computer was back in between: it is tried again, and is there', r.got?.length === 1, r);
    // It is up, and one request fails, each time it is made.
    await spoil(0, 2);
    const fails = await tab.run(inPage.read, 'getNodes', mine.id);
    await spoil(1);
    const next = await tab.run(inPage.read, 'getNodes', mine.id);
    c.check('a request that fails says nothing of the next start: one that fails once is made once more', fails.unreached === true && next.got?.length === 1 && await left() === -1, [fails, next, await left()]);
});

/** What is kept of a filled database: its size, which engine and copies it is of, and whether it holds these words. */
const filledWith = (tab, words = '') => tab.run(async (words) => {
    const row = (key) => new Promise((ok, bad) => { const r = indexedDB.open('terramentor-courses'); r.onerror = bad; r.onsuccess = () => { const q = r.result.transaction('state').objectStore('state').get(key); q.onsuccess = () => { r.result.close(); ok(q.result); }; }; });
    const [there, from] = [await row('filled'), await row('filledFrom')];
    return { size: there?.bytes.length ?? 0, by: from?.of.split('\n')[0] ?? null, of: from?.of ?? null, says: !!there && !!words && new TextDecoder('latin1').decode(there.bytes).includes(words) };
}, words);
const starts = (tab) => tab.run(() => globalThis.starts.splice(0));

scenario('the engine opens the database it has filled before', async (c) => {
    const g = await c.device();
    let tab = await c.open(g);
    const mine = course(), other = course();
    for (const { id } of [mine, other]) await tab.run(inPage.keep, id);
    // Closed and started again: a window from before may have filled one of its own by then.
    const open = async (how) => { g.rule = GONE; await tab.close(); tab = await c.open(g, how); await c.off(g, tab); return tab; };
    const nodes = async (d) => (await tab.run(inPage.read, 'getNodes', d.id)).got?.map((n) => n.title);
    const outline = [[`Topic ${mine.name.slice(7)}`], [`Topic ${other.name.slice(7)}`]];
    const both = async () => [await nodes(mine), await nodes(other)];
    await open();
    c.check('the first start fills it, from every copy', same(await both(), outline) && same(await starts(tab), ['2 copies']), await both());
    c.check('…and it is kept, with what is in both', await until(async () => (await filledWith(tab)).size > 100_000) && (await filledWith(tab, outline[0][0])).says && (await filledWith(tab, outline[1][0])).says, await filledWith(tab, outline[0][0]));
    // Given to an engine that filled its own: it may not be in what is kept, for the next one is given it again.
    c.expect((await tab.run(inPage.rate, mine.node, mine.cards[0], 'good')).name);
    const due = await tab.run(inPage.due, mine.id);
    await open();
    c.check('the next start opens it, and reads no copy', same(await both(), outline) && same(await starts(tab), ['filled']), await both());
    c.check('…an answer given meanwhile counts, and once', same(await tab.run(inPage.due, mine.id), due) && due.length === 2, [due, await tab.run(inPage.due, mine.id)]);
    c.expect((await tab.run(inPage.rate, mine.node, mine.cards[1], 'good')).name);
    c.check('…and one is taken as ever', same(await tab.run(inPage.due, mine.id), [mine.cards[2]]), await tab.run(inPage.due, mine.id));

    await starts(tab);
    await tab.run(() => { const post = Worker.prototype.postMessage; let odd = 2; Worker.prototype.postMessage = function (said, ...rest) { if (said.url && !said.headers?.['X-Answer'] && odd-- > 0) throw new Error('planted: this request fails'); return post.call(this, said, ...rest); }; });
    const fails = await tab.run(inPage.read, 'getNodes', mine.id);
    c.check('a request that fails says nothing of the database: the next engine opens it too', fails.unreached === true && same(await nodes(mine), outline[0]) && same(await starts(tab), ['filled', 'filled']), fails);

    db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Renamed', mine.node);
    const was = (await filledWith(tab)).of;
    await c.back(g, tab);
    // It is gone with the first copy that changes, whatever comes after.
    c.check('a copy changes: what was filled from the one before goes with it', await until(async () => { const now = await filledWith(tab); return now.of !== was && now.size === 0; }), await filledWith(tab));
    await until(async () => (await tab.run(inPage.waiting)) === 0);
    await tab.run(inPage.refresh);
    await open();
    c.check('…and the next start has the new one', same(await both(), [['Renamed'], outline[1]]) && (await starts(tab))[0] === '2 copies', await both());
    await until(async () => (await filledWith(tab)).size > 0);

    await tab.run((id) => t.removeCourse(t.heldCourses().find((h) => h.id === id).uuid), other.id);
    c.check('a course taken off the phone is in nothing that is kept, at once', (await filledWith(tab)).size === 0, await filledWith(tab, outline[1][0]));
    await open();
    c.check('…nor in what is filled after it', same(await nodes(mine), ['Renamed']) && await until(async () => (await filledWith(tab)).size > 0) && !(await filledWith(tab, outline[1][0])).says && (await filledWith(tab, 'Renamed')).says && same(await starts(tab), ['1 copies']), await filledWith(tab, outline[1][0]));

    // An update of the app brought another engine, whose tables may be others.
    const { by, of } = await filledWith(tab);
    c.check('fixture: it says which engine has filled it', by === Object.keys(FILES).join(), by);
    await tab.run(inPage.setDisk, 'state', { name: 'filledFrom', of: of.replace(by, 'an older engine') }, true);
    await open();
    c.check('one that another engine has filled is not opened, but filled anew', same(await nodes(mine), ['Renamed']) && same(await starts(tab), ['1 copies']) && await until(async () => (await filledWith(tab)).by === by), await filledWith(tab));

    // A window with an older build of the app, which knows nothing of it, brings a newer copy.
    db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Renamed again', mine.node);
    const answer = await fetch(`http://127.0.0.1:${appPort}/api/projects/${mine.id}/offline`), held = (await tab.run(inPage.onDisk, 'courses'))[0];
    await tab.run(inPage.setDisk, 'copies', { uuid: held.uuid, text: await answer.text() }, true);
    await tab.run(inPage.setDisk, 'courses', { ...held, tag: answer.headers.get('etag') }, true);
    await open();
    c.check('one that is of a copy from before is not opened either', same(await nodes(mine), ['Renamed again']) && same(await starts(tab), ['1 copies']) && await until(async () => (await filledWith(tab, 'Renamed again')).says), await filledWith(tab));

    for (const [what, bytes] of [['that is no database', 40_000], ['that is empty', 0]]) {
        await tab.run(async (n, setDisk) => { const about = (await new Promise((ok) => { const r = indexedDB.open('terramentor-courses'); r.onsuccess = () => { const q = r.result.transaction('state').objectStore('state').get('filled'); q.onsuccess = () => { r.result.close(); ok(q.result); }; }; })).about; await (0, eval)(`(${setDisk})`)('state', { name: 'filled', about, bytes: new Uint8Array(n).fill(7) }, true); }, bytes, String(inPage.setDisk));
        await open();
        c.check(`one ${what}: the course opens all the same`, same(await nodes(mine), ['Renamed again']), await tab.run(inPage.read, 'getNodes', mine.id));
        c.check('…from its copy, and a good one takes its place', same(await starts(tab), ['filled', '1 copies']) && await until(async () => (await filledWith(tab, 'Renamed again')).says), await filledWith(tab));
    }
    await open('room=lost');
    c.check('one that the browser can no longer read: the course opens from its copy, and another takes its place', same(await nodes(mine), ['Renamed again']) && same(await starts(tab), ['1 copies']) && await until(async () => (await filledWith(tab, 'Renamed again')).says), await tab.run(inPage.read, 'getNodes', mine.id));

    await tab.run(() => t.forgetCourses());
    c.check('signed out: it leaves the phone with the courses', same([await tab.run(inPage.onDisk, 'copies'), (await filledWith(tab)).size], [[], 0]), await filledWith(tab));
});

scenario('a window with an older build of the app takes the courses off', async (c) => {
    const g = await c.device();
    const mine = course();
    let tab = await c.open(g);
    // That build knows the copies and the list, and nothing of what an engine has made of them.
    const older = () => tab.run(async () => {
        await new Promise((ok) => { const r = indexedDB.open('terramentor-courses'); r.onsuccess = () => { const tx = r.result.transaction(['copies', 'courses'], 'readwrite'); tx.objectStore('copies').clear(); tx.objectStore('courses').clear(); tx.oncomplete = () => { r.result.close(); ok(); }; }; });
        localStorage.removeItem('terramentor.courses');
        await caches.delete('terramentor-offline');
    });
    const filled = async () => {
        g.rule = UP;
        tab = await c.open(g);
        await tab.run(inPage.keep, mine.id);
        await c.off(g, tab);
        await tab.run(inPage.read, 'getNodes', mine.id);
        await until(async () => (await filledWith(tab)).size > 0);
        return (await filledWith(tab, `Topic ${mine.name.slice(7)}`)).says;
    };
    c.check('fixture: one is kept', await filled(), await filledWith(tab));
    await older();
    g.rule = UP;
    tab = await c.open(g);
    c.check('the next page that opens takes away what is left of them', await until(async () => (await filledWith(tab)).size === 0), await filledWith(tab));
    c.check('fixture: one is kept again', await filled(), await filledWith(tab));
    const beside = tab;
    tab = await c.open(g);
    await older();
    c.check('…and one that is open does so at once', await until(async () => (await filledWith(beside)).size === 0), await filledWith(beside));
});

scenario('signed out while the engine fills its database', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const mine = course();
    await tab.run(inPage.keep, mine.id);
    // The copies are read, and the engine is long about them.
    await tab.run(() => { const post = Worker.prototype.postMessage; Worker.prototype.postMessage = function (...a) { setTimeout(() => post.apply(this, a), 2_000); }; const made = Worker.prototype; globalThis.ready = new Promise((ok) => { const on = Object.getOwnPropertyDescriptor(made, 'onmessage'); Object.defineProperty(made, 'onmessage', { ...on, set(f) { on.set.call(this, (e) => { f(e); if (e.data.ready) ok(!!e.data.filled); }); } }); }); });
    await c.off(g, tab);
    await tab.run(() => { void t.askDevice({ method: 'GET', url: '/api/projects' }); });
    await sleep(700);
    await tab.run(() => t.forgetCourses());
    c.check('fixture: it was done after that', await tab.run(() => globalThis.ready), 'not filled');
    await sleep(500);
    c.check('what it made of them is not kept', (await filledWith(tab)).size === 0 && same(await tab.run(inPage.onDisk, 'copies'), []), await filledWith(tab));
});

scenario('a database filled ahead, while the computer is there', async (c) => {
    const g = await c.device();
    const [tab, beside] = [await c.open(g, 'ahead'), await c.open(g, 'ahead')];
    const mine = course(), other = course();
    for (const one of [tab, beside]) await one.run(() => { const end = Worker.prototype.terminate; globalThis.ended = 0; Worker.prototype.terminate = function () { ended++; return end.call(this); }; });
    const ended = async () => await tab.run(() => globalThis.ended) + await beside.run(() => globalThis.ended);
    for (const { id } of [mine, other]) await tab.run(inPage.keep, id);
    c.check('the copies have come: it is filled from them, with nobody asking', await until(async () => (await filledWith(tab)).size > 100_000, 15_000), await filledWith(tab));
    const [here, there] = [await starts(tab), await starts(beside)];
    c.check('…by one of the windows, once', same([...here, ...there], ['2 copies']), [here, there]);
    c.check('…whose engine does not stay', await until(async () => await ended() === 1), await ended());
    g.rule = NOTHING_NEW;
    await tab.run(inPage.refresh);
    await sleep(2_000);
    const again = [await starts(tab), await starts(beside)];
    c.check('asked about again, and nothing has changed: it is left as it is', same(again, [[], []]), [again, await tab.run(() => t.serverDown())]);
    await c.off(g, tab);
    c.check('the computer goes: the engine opens it', (await tab.run(inPage.read, 'getNodes', mine.id)).got?.length === 1 && same(await starts(tab), ['filled']));
    db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Renamed', mine.node);
    await beside.close();
    await c.back(g, tab);
    await tab.run(inPage.refresh);
    c.check('back, with a course that has changed: it is filled ahead again, though an engine is still there', await until(async () => (await filledWith(tab, 'Renamed')).says, 15_000), await filledWith(tab));
});

scenario("the engine's file was not there when its database was to be filled ahead", async (c) => {
    const g = await c.device();
    let tab = await c.open(g);
    const mine = course();
    await tab.run(inPage.keep, mine.id);
    const file = Object.keys(FILES)[1];
    await tab.run(async (url) => { await (await caches.open('terramentor-offline')).delete(url); }, file);
    const asked = later();
    g.files[file] = [(res) => { res.writeHead(503); res.end(); asked.open(); }];
    await tab.go(`${g.url}/?ahead`);
    await asked;
    await sleep(500);
    c.check('fixture: nothing was filled', (await filledWith(tab)).size === 0 && same(await starts(tab), []), await filledWith(tab));
    g.files[file] = FILES[file];
    await tab.run(async (url) => { await (await caches.open('terramentor-offline')).add(url); }, file);
    await c.off(g, tab);
    const r = await tab.run(inPage.read, 'getNodes', mine.id);
    c.check('it has come since, and the computer goes: the course opens', r.got?.length === 1, r);
});

scenario('a phone with little room for a filled database', async (c) => {
    const g = await c.device();
    const mine = course(), other = course();
    const little = await c.open(g, 'ahead&room=little');
    await little.run(inPage.keep, mine.id);
    const by = Object.keys(FILES).join();
    c.check('none: that is written down', await until(async () => (await filledWith(little)).by === by, 15_000) && (await filledWith(little)).size === 0, await filledWith(little));
    const once = await starts(little);
    g.rule = NOTHING_NEW;
    await little.run(inPage.refresh);
    await sleep(2_000);
    const twice = await starts(little);
    c.check('…and it is not filled ahead again for nothing', same([once, twice], [['1 copies'], []]), [once, twice]);
    await c.off(g, little);
    c.check('…the course opens from its copy', (await little.run(inPage.read, 'getNodes', mine.id)).got?.length === 1 && same(await starts(little), ['1 copies']));
    const tries = await little.run(() => globalThis.tries);
    await little.go(`${g.url}/?room=little`);
    await little.run(() => t.answersRead);
    c.check('…and a start without the computer does not write it for nothing either', (await little.run(inPage.read, 'getNodes', mine.id)).got?.length === 1 && tries > 0 && await little.run(() => globalThis.tries ?? 0) === 0, tries);
    // An update brought another engine, and there is no room for what that one makes beside the rest.
    const plain = await c.open(g);
    await plain.run(async (of, setDisk) => { const set = (0, eval)(`(${setDisk})`); await set('state', { name: 'filled', about: '[]', bytes: new Uint8Array(20_000) }, true); await set('state', { name: 'filledFrom', of: of.replace(/^.*/, 'an older engine') }, true); }, (await filledWith(little)).of, String(inPage.setDisk));
    await plain.close();
    for (const nth of ['the first', 'the next']) {
        await little.go(`${g.url}/?room=little`);
        await little.run(() => t.answersRead);
        c.check(`one of an older engine is there: ${nth} start does not open it`, (await little.run(inPage.read, 'getNodes', mine.id)).got?.length === 1 && same(await starts(little), ['1 copies']) && await until(async () => { const now = await filledWith(little); return now.size === 0 && now.by === by; }), await filledWith(little));
    }
    await little.close();
    g.rule = UP;
    const tight = await c.open(g, 'room=tight');
    db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Renamed', mine.node);
    await tight.run(inPage.refresh);
    await c.off(g, tight);
    await tight.run(inPage.read, 'getNodes', mine.id);
    c.check('fixture: one is kept', await until(async () => (await filledWith(tight)).size > 0), await filledWith(tight));
    await c.back(g, tight);
    await tight.run(() => { globalThis.isTight = true; });
    const kept = await tight.run(inPage.keep, other.id);
    c.check('room for a course or for that: the course has it', kept.id === other.id && same((await tight.run(inPage.held)).sort((a, b) => a - b), [mine.id, other.id]) && (await filledWith(tight)).size === 0, [kept, await filledWith(tight)]);

    const last = await c.open(g, 'room=tight');
    await c.off(g, last);
    await last.run(inPage.read, 'getNodes', mine.id);
    c.check('fixture: one is kept again', await until(async () => (await filledWith(last)).size > 0), await filledWith(last));
    await c.back(g, last);
    await last.run(() => { globalThis.isTight = true; });
    const name = (await last.run(inPage.rate, mine.node, mine.cards[0], 'good')).name;
    c.expect(name);
    c.check('…and so has an answer the computer has taken, which no copy here has yet', await until(async () => (await last.run(inPage.onDisk, 'journal')).some((e) => e.id === name)) && (await filledWith(last)).size === 0, [await last.run(inPage.onDisk, 'journal'), await filledWith(last)]);

    const updated = await c.open(g, 'room=tight');
    await updated.run(inPage.refresh);
    await c.off(g, updated);
    await updated.run(inPage.read, 'getNodes', mine.id);
    c.check('fixture: one is kept once more', await until(async () => (await filledWith(updated)).size > 0), await filledWith(updated));
    await c.back(g, updated);
    // The page looks by itself as the computer comes back, and has been past the files then.
    await updated.run(inPage.refresh);
    await updated.run(async () => { await caches.delete('terramentor-offline'); globalThis.isTight = true; });
    await updated.run(inPage.refresh);
    const files = await updated.run(async () => (await (await caches.open('terramentor-offline')).keys()).map((r) => new URL(r.url).pathname));
    c.check("…and so has the engine's own file, when an update has brought another", same(files.sort(), Object.keys(FILES).sort()) && (await filledWith(updated)).size === 0, [files, await filledWith(updated), await updated.run(() => t.serverDown())]);

    const waits = await c.open(g, 'room=tight');
    await c.off(g, waits);
    await waits.run(inPage.read, 'getNodes', mine.id);
    c.check('fixture: and once more', await until(async () => (await filledWith(waits)).size > 0), await filledWith(waits));
    await waits.run(() => { globalThis.isTight = 'answers'; });
    c.expect((await waits.run(inPage.rate, mine.node, mine.cards[1], 'good')).name);
    c.check('…and so has an answer that waits for the computer', await until(async () => (await filledWith(waits)).size === 0), await filledWith(waits));
    await c.back(g, waits);
});

scenario('a phone without the memory for a second database beside the engine', async (c) => {
    const g = await c.device();
    const [file] = Object.keys(FILES), [type, code] = FILES[file];
    g.files[file] = [type, `{ const { slice } = Uint8Array.prototype; Uint8Array.prototype.slice = function (from, to) { if (to - from > 100_000) throw new RangeError('Array buffer allocation failed'); return slice.call(this, from, to); }; }\n${code}`];
    const mine = course();
    let tab = await c.open(g, 'ahead');
    await tab.run(inPage.keep, mine.id);
    c.check('none is kept, and that is written down', await until(async () => (await filledWith(tab)).by === Object.keys(FILES).join(), 15_000) && (await filledWith(tab)).size === 0 && same(await starts(tab), ['1 copies']), await filledWith(tab));
    await c.off(g, tab);
    const r = await tab.run(inPage.read, 'getNodes', mine.id);
    c.check('the computer goes: the course opens from its copy', r.got?.length === 1 && same(await starts(tab), ['1 copies']), r);
    g.rule = NOTHING_NEW;
    tab = await c.open(g, 'ahead');
    await tab.run(inPage.refresh);
    await sleep(2_000);
    const again = await starts(tab);
    c.check('…and it is not filled ahead again for nothing', same(again, []), [again, await tab.run(() => t.serverDown())]);
});

scenario('a first download that was cut short', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    // The page was closed with some of the files there: they say that a course is here.
    await tab.run(async () => { await (await caches.open('terramentor-offline')).put('/assets/part.js', new Response('')); });
    await tab.go(`${g.url}/`);
    c.check('the next page clears what it left', await until(async () => same(await tab.run(inPage.caches), {}), 10_000), await tab.run(inPage.caches));
});

scenario('the browser cleared the texts', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const mine = course();
    await tab.run(inPage.keep, mine.id);
    await tab.run(inPage.setDisk, 'copies');
    await c.off(g, tab);
    const r = await tab.run(inPage.read, 'getNodes', mine.id);
    c.check('the course needs the computer', r.unreached === true, r);
    // Not waited for by the read: another tab may be long about a course.
    c.check('…and is no longer said to be here', await until(async () => same(await tab.run(inPage.held), []), 10_000), await tab.run(inPage.held));
});

scenario('signing in and out, as the app does it', async (c) => {
    const g = await c.device();
    const tab = await c.open(g, 'store');
    const mine = course();
    await tab.run(inPage.keep, mine.id);
    /** What stands in for a computer with a password. */
    let inside = true;
    g.rule = (r) => (r.path === '/api/auth/status' ? { status: 200, body: JSON.stringify({ enabled: true, authenticated: inside }) }
        : r.path === '/api/auth/login' ? { status: 200, body: '{"success":true}' } : r.path === '/api/auth/logout' ? { status: 200, body: '{"success":true}' }
            : inside ? 'pass' : { status: 401, body: '{"error":"Sign in","authRequired":true}' });
    const open = () => tab.run(() => t.coursesOpen());
    await tab.run(() => t.useStore.getState().loadAuth());
    c.check('signed in: it opens', await open());
    inside = false;
    const locked = () => tab.run(() => { const s = t.useStore.getState(); return s.authEnabled && !s.authenticated; });
    await tab.run(() => t.useStore.getState().loadAuth());
    c.check('the computer says that this phone is signed out: shut, and still kept', !(await open()) && same(await tab.run(inPage.held), [mine.id]));
    inside = true;
    await tab.run(() => t.useStore.getState().login('secret'));
    c.check('signed in with the password: it opens', await open());
    inside = false;
    await tab.run(() => t.api.getProjects().catch(() => { }));
    c.check('any request the computer refuses for want of a sign-in shuts it', !(await open()));
    inside = true;
    // As on a phone let in by a code to a library with no password, where the page reads as open.
    await tab.run(() => { t.closeCourses(false); t.useStore.setState({ authEnabled: false, authenticated: true }); });
    await tab.run(() => t.useStore.getState().logout());
    c.check('signed out here: it is shut at once, behind the lock screen', !(await open()) && await locked());
    c.check('…and leaves the phone', await until(async () => same([await tab.run(inPage.held), await tab.run(inPage.caches), await tab.run(inPage.onDisk, 'copies')], [[], {}, []]), 10_000), [await tab.run(inPage.held), await tab.run(inPage.caches)]);
    c.check('…and one kept by another page meanwhile would not open either', await until(() => tab.run(() => / shut$/.test(localStorage.getItem('terramentor.coursesClosed'))), 5_000), await tab.run(() => localStorage.getItem('terramentor.coursesClosed')));
});

scenario('opened without the computer, which has a password', async (c) => {
    const g = await c.device();
    const mine = course();
    await (await c.open(g)).run(inPage.keep, mine.id);
    for (const inside of [true, false]) {
        g.rule = GONE;
        const tab = await c.open(g, 'store');
        await tab.run(() => t.closeCourses(false));
        await tab.run(() => t.useStore.getState().loadAuth());
        const said = () => tab.run(() => { const { authChecked, authEnabled, authenticated } = t.useStore.getState(); return { authChecked, authEnabled, authenticated, open: t.coursesOpen() }; });
        const before = await said();
        c.check('the app opens, and so does the course', before.authChecked && !before.authEnabled && before.open, before);
        await c.back(g, tab, (r) => (r.path === '/api/auth/status' ? { status: 200, body: JSON.stringify({ enabled: true, authenticated: inside }) } : inside ? 'pass' : { status: 401, body: '{"error":"Sign in","authRequired":true}' }));
        const after = { authChecked: true, authEnabled: true, authenticated: inside, open: inside };
        c.check(`the computer is back: ${inside ? 'the page knows of the password, and that it is signed in' : 'signed out meanwhile, it is locked'}`, await until(async () => same(await said(), after), 10_000), await said());
        if (!inside) continue;
        let asked = 0;
        g.rule = (r) => (r.path === '/api/auth/status' ? { status: 200, body: asked++ ? JSON.stringify({ enabled: true, authenticated: true }) : '{"enab' } : 'pass');
        await tab.go(`${g.url}/?store`);
        await tab.run(() => t.useStore.getState().loadAuth());
        c.check('there all along, and only the reply to that came apart: it is asked again', await until(async () => same(await said(), after), 10_000) && !await tab.run(inPage.down), [await said(), asked]);
    }
});

scenario('signed out, and the page closed before the courses were gone', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const mine = course();
    const left = async () => [await tab.run(inPage.held), await tab.run(inPage.caches), (await tab.run(inPage.onDisk, 'copies')).length];
    await tab.run(inPage.keep, mine.id);
    // Another tab is at work on them, so this page cannot finish.
    const shut = await tab.run(async () => {
        await new Promise((ok) => { navigator.locks.request('terramentor-courses', () => { ok(); return new Promise(() => { }); }); });
        void t.forgetCourses();
        return !t.coursesOpen();
    });
    c.check('none opens from that moment', shut && same((await left())[0], [mine.id]), await left());
    c.check('…and the disk knows it at once, whatever that tab is doing', await until(async () => (await tab.run(inPage.onDisk, 'state', 'shut')).is === 'gone', 5_000), await tab.run(inPage.onDisk, 'state', 'shut'));
    await tab.go(`${g.url}/`);
    c.check('the next page takes them away', await until(async () => same(await left(), [[], {}, 0]), 10_000), await left());
    const word = () => tab.run(() => localStorage.getItem('terramentor.coursesClosed'));
    c.check('…and it stays shut until the computer says who is signed in', /shut$/.test(await word()), await word());
    await tab.run(() => t.closeCourses(false));
    await tab.run(inPage.keep, mine.id);
    c.check('signed in again, one is kept as before', same((await left())[0], [mine.id]) && await tab.run(() => t.coursesOpen()));
    // The browser was killed: only the disk knows that it was signed out.
    const before = await tab.run(() => ({ ...localStorage }));
    const { n } = await tab.run(inPage.onDisk, 'state', 'shut');
    await tab.run(inPage.setDisk, 'state', { name: 'shut', n: n + 1, is: 'gone' });
    await tab.run((was) => { for (const [k, v] of Object.entries(was)) localStorage.setItem(k, v); }, before);
    await tab.go(`${g.url}/`);
    c.check('killed at once, and only the disk knows of it: they go all the same', await until(async () => same(await left(), [[], {}, 0]), 10_000), await left());
});

scenario('a browser that was killed before it wrote its localStorage', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const one = course(), two = course();
    const LIST = 'terramentor.courses', SHUT = 'terramentor.coursesClosed';
    /** The kept page opened by a browser whose localStorage is this old: what a course's outline gives at once, and what is said to be here. */
    const startWith = async (old, id) => {
        await tab.run((was) => { localStorage.clear(); for (const [k, v] of Object.entries(was)) localStorage.setItem(k, v); }, old);
        await tab.go(`${g.url}/?copy`);
        const r = await tab.run(inPage.read, 'getNodes', id);
        return { opens: r.got?.length === 1, held: (await tab.run(inPage.held)).sort(), r };
    };
    const now = (key) => tab.run((k) => localStorage.getItem(k), key);
    const says = (what) => until(async () => (await tab.run(inPage.onDisk, 'state', 'shut'))?.is === what, 10_000);
    await tab.run(inPage.keep, one.id);
    const afterOne = await now(LIST);
    await tab.run(inPage.keep, two.id);
    g.rule = GONE;
    const none = await startWith({}, two.id);
    c.check('the list is gone: both courses are here, and the first read is answered', none.opens && same(none.held, [one.id, two.id].sort()), none);
    const older = await startWith({ [LIST]: afterOne }, two.id);
    c.check('the list is older than the last download: both all the same', older.opens && same(older.held, [one.id, two.id].sort()), older);

    await tab.run(() => t.closeCourses(true));
    await says('shut');
    const shut = await now(SHUT), list = await now(LIST);
    const lost = await startWith({ [LIST]: list }, one.id);
    c.check('signed out, and that is gone: what is kept stays shut', lost.r.unreached === true, lost);
    await tab.run(() => t.closeCourses(false));
    await says('open');
    const again = await startWith({ [LIST]: list, [SHUT]: shut }, one.id);
    c.check('signed in since, and that is gone: it opens', again.opens, again);
    // The other way round: the browser has it, the disk could not take it.
    await tab.run(() => { t.closeCourses(true); });
    const said = await now(SHUT);
    await says('shut');
    await tab.run(inPage.setDisk, 'state');
    const kept = await startWith({ [LIST]: list, [SHUT]: said }, one.id);
    c.check('signed out, and the disk does not know: shut', kept.r.unreached === true, kept);
    // The computer's word comes before the disk's: the page asks for both when it opens.
    await tab.run(() => t.closeCourses(false));
    await says('open');
    await tab.run(() => t.closeCourses(true));
    c.check('signed out: the disk has it too', await says('shut'));
    await tab.run(() => localStorage.removeItem('terramentor.coursesClosed'));
    await tab.go(`${g.url}/`);
    await tab.run(() => { t.closeCourses(false); });
    await tab.run(() => t.listKnown());
    c.check('the computer says that it is signed in: an older word on the disk does not shut it', await tab.run(() => t.coursesOpen()) && await says('open'), await now(SHUT));
});

scenario('two tabs', async (c) => {
    const g = await c.device();
    const a = await c.open(g), b = await c.open(g);
    const one = course(2), two = course(2);
    await Promise.all([a.run(inPage.keep, one.id), b.run(inPage.keep, two.id)]);
    c.check('each kept a course at the same moment: both are held, in both', same([(await a.run(inPage.held)).sort(), (await b.run(inPage.held)).sort()], [[one.id, two.id].sort(), [one.id, two.id].sort()]), [await a.run(inPage.held), await b.run(inPage.held)]);
    await c.off(g, a);
    await until(() => b.run(async () => { await t.api.getBuild().catch(() => { }); return t.serverDown(); }));
    c.check('both open both', (await Promise.all([a.run(inPage.read, 'getNodes', two.id), b.run(inPage.read, 'getNodes', one.id)])).every((r) => r.got?.length === 1));
    const { name } = await a.run(inPage.rate, one.node, one.cards[0], 'easy');
    c.expect(name);
    c.check('a card rated in one is rated in the other', await until(async () => same(await b.run(inPage.due, one.id), [one.cards[1]]), 10_000), await b.run(inPage.due, one.id));
    await c.back(g, a, NO_COPY);
    await until(() => ratingHeld(name) === 1);
    await until(async () => (await a.run(inPage.journal)) > 0);
    g.rule = GONE;
    await until(() => b.run(async () => { await t.api.getBuild().catch(() => { }); return t.serverDown(); }));
    c.check('sent by one: the other keeps showing it', same(await b.run(inPage.due, one.id), [one.cards[1]]), await b.run(inPage.due, one.id));
    // Each notes what the computer took from it, and the first has not looked since the second did.
    await c.back(g, a, NO_COPY);
    await until(async () => !(await b.run(inPage.down)));
    const theirs = await b.run(inPage.rate, two.node, two.cards[0], 'easy');
    await until(async () => (await b.run(inPage.journal)) === 2);
    const mine = await a.run(inPage.rate, two.node, two.cards[1], 'easy');
    c.expect(theirs.name, mine.name);
    c.check('each had one taken: the first knows of both', await until(async () => (await a.run(inPage.journal)) === 3, 5_000), await a.run(inPage.journal));
    await c.off(g, a);
    c.check('…and asks neither card again', same(await a.run(inPage.due, two.id), []), await a.run(inPage.due, two.id));
    await c.back(g, a, NO_COPY);
    // A mark that the first tab's own mark replaced before it was seen: only the entry is there.
    const [entry] = await a.run(inPage.onDisk, 'journal');
    await a.run(inPage.setDisk, 'journal', { ...entry, id: randomUUID() }, true);
    c.expect((await a.run(inPage.rate, two.node, two.cards[0], 'good')).name);
    c.check('both wrote at the same moment: the first knows of both all the same', await until(async () => (await a.run(inPage.journal)) === 5, 5_000), await a.run(inPage.journal));
    // localStorage is full, so neither can say that it wrote.
    for (const tab of [a, b]) await tab.run(() => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'terramentor.courseJournal') throw new DOMException('no room', 'QuotaExceededError'); return set.call(this, k, v); }; });
    const rows = async () => (await a.run(inPage.onDisk, 'journal')).length;
    for (const [tab, card, n] of [[b, two.cards[1], 6], [a, one.cards[1], 7]]) { c.expect((await tab.run(inPage.rate, card === one.cards[1] ? one.node : two.node, card, 'good')).name); await until(async () => (await rows()) === n, 10_000); }
    c.check('…and with no room for a mark, once it has written itself', await until(async () => (await a.run(inPage.journal)) === 7, 5_000), [await a.run(inPage.journal), await rows()]);
    await c.back(g, a);
});

scenario('two tabs, and no room in localStorage for a word between them', async (c) => {
    const full = (tab) => tab.run(() => { Storage.prototype.setItem = () => { throw new DOMException('no room', 'QuotaExceededError'); }; });
    /** Rate its first card; done once the computer has it and this phone has noted it. */
    const rate = async (tab, { node, cards }) => {
        const { name } = await tab.run(inPage.rate, node, cards[0], 'easy');
        c.expect(name);
        await until(async () => ratingHeld(name) === 1 && !(await tab.run(inPage.waiting)));
    };
    {
        const g = await c.device();
        const a = await c.open(g), b = await c.open(g);
        const mine = course(2);
        await a.run(inPage.keep, mine.id);
        // Both have read it as of the last mark, which stands for as long as nobody takes it away.
        await a.run(() => { localStorage.setItem('terramentor.courseJournal', 'before'); });
        for (const tab of [a, b]) { await tab.run(inPage.journal); await full(tab); }
        g.rule = NO_COPY;
        await rate(b, mine);
        c.check('a card rated in one: the other knows of it', await until(async () => await a.run(inPage.journal) === 1, 5_000), await a.run(inPage.journal));
        await c.off(g, a);
        c.check('…and does not ask it again without the computer', same(await a.run(inPage.due, mine.id), [mine.cards[1]]), await a.run(inPage.due, mine.id));
        await c.back(g, a);
    }
    {
        const g = await c.device();
        const a = await c.open(g), b = await c.open(g);
        const mine = course(2);
        for (const tab of [a, b]) { await tab.run(() => t.listKnown()); await full(tab); }
        await b.run(inPage.keep, mine.id);
        c.check('the first course kept in one: the other knows of it', await until(async () => same(await a.run(inPage.held), [mine.id]), 5_000), await a.run(inPage.held));
        g.rule = NO_COPY;
        await rate(a, mine);
        await c.off(g, b);
        c.check('…and what is rated there is not asked again here', same(await b.run(inPage.due, mine.id), [mine.cards[1]]), await b.run(inPage.due, mine.id));
        await c.back(g, b);
        await b.run((id) => t.removeCourse(t.heldCourses().find((h) => h.id === id).uuid), mine.id);
        c.check('taken off in one: it is off in the other', await until(async () => same(await a.run(inPage.held), []), 5_000), await a.run(inPage.held));
    }
});

scenario('two tabs, and the one that sent cannot note it', async (c) => {
    const g = await c.device();
    const a = await c.open(g), b = await c.open(g);
    const { id, node, cards } = course(2);
    await a.run(inPage.keep, id);
    await c.off(g, a);
    // The second finds no way to the computer until the end, so the first sends.
    await b.run(async () => { const all = fetch; globalThis.fetch = (url, init) => (String(url.url ?? url).includes('/api/') ? Promise.reject(new TypeError('Failed to fetch')) : all(url, init)); await t.api.getBuild().catch(() => { }); });
    await until(() => b.run(inPage.down));
    const { name } = await a.run(inPage.rate, node, cards[0], 'easy');
    c.expect(name);
    await until(async () => (await b.run(inPage.waiting)) === 1);
    c.check('fixture: the rating waits in the second tab too', (await b.run(inPage.waiting)) === 1, await b.run(inPage.waiting));
    await a.run(() => { const put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function (...args) { if (this.name === 'journal') throw new DOMException('no room', 'QuotaExceededError'); return put.apply(this, args); }; });
    await c.back(g, a, NO_COPY);
    await until(() => ratingHeld(name) === 1);
    c.check('sent by the first: it waits in neither', await until(async () => (await a.run(inPage.waiting)) + (await b.run(inPage.waiting)) === 0, 10_000), [await a.run(inPage.waiting), await b.run(inPage.waiting)]);
    c.check('…and the second keeps showing it', same(await b.run(inPage.due, id), [cards[1]]), await b.run(inPage.due, id));
});

// ----------------------------------------------------------------------------
// The built app.

const sample = JSON.parse(readFileSync(join(ROOT, 'src/samples/how-memory-works.json'), 'utf8'));
async function imported() {
    const { id } = await (await fetch(`http://127.0.0.1:${appPort}/api/import`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sample) })).json();
    const topic = db.prepare("SELECT id, title FROM nodes WHERE project_id = ? AND is_note = 0 AND id NOT IN (SELECT parent_id FROM nodes WHERE parent_id IS NOT NULL AND is_note = 0) ORDER BY position, id").get(id);
    // Its first topic has a lesson written for it, with a question.
    const item = (kind, seq, content, meta) => insert('feed_items', { node_id: topic.id, kind, seq, status: 'ready', content, meta: JSON.stringify({ partIndex: 1, partCount: 1, ...meta }) });
    const lesson = item('lesson', 10, 'Hermann Ebbinghaus learned lists of syllables and measured what was left of them.', { partTitle: 'Who measured it' });
    const question = item('question', 12, JSON.stringify({ uuid: randomUUID(), question: 'What did he learn by heart?', type: 'multiple_choice', options: ['Poems', 'Syllables', 'Names', 'Dates'], correct_answer: 'Syllables', explanation: 'They mean nothing by themselves.' }), { questionType: 'multiple_choice' });
    return { id, topic: topic.id, title: topic.title, lesson, question };
}
const onScreen = {
    says: (words) => document.body?.innerText.includes(words) ?? false,
    /** Press what can be pressed and says this. */
    press: (words, within = 'body') => {
        const all = [...document.querySelectorAll(within)].flatMap((box) => [...box.querySelectorAll('button, a')]).filter((e) => e.offsetParent && !e.disabled && e.getAttribute('aria-disabled') !== 'true');
        const it = all.find((e) => e.innerText.trim() === words || e.getAttribute('aria-label') === words) ?? all.find((e) => e.innerText.includes(words));
        it?.scrollIntoView({ block: 'center' });
        it?.click();
        return !!it;
    },
};
/** The built app on a device of its own: a browser that can be killed. `away`: it knows the computer by a name, as a phone does ('http': and not by https). */
async function realPhone(c, name, away) {
    // The library is every scenario's, and the summary of a course that another one has just finished would open over this page.
    const noEnding = (path, res) => {
        if (!/^\/api\/projects\/\d+\/completion$/.test(path) || g.rule({ method: 'GET', path, id: null }) !== 'pass') return false;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
        return true;
    };
    const g = await gateway(appPort, noEnding, away && 'computer.tailnet.ts.net');
    // A phone gets there by https, without which the browser gives it no service worker.
    const flags = away ? ['--host-resolver-rules=MAP *.ts.net 127.0.0.1', ...(away === 'http' ? [] : [`--unsafely-treat-insecure-origin-as-secure=${g.url}`]), '--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable'] : [];
    const profile = join(scratch, name);
    let on = await startTabs(exe, profile, { more: flags });
    c.atEnd(async () => { await on.close(); g.close(); });
    const p = { g, tab: await on.open(`${g.url}/`), open: (url) => on.open(url), pages: () => on.pages() };
    // The browser's own page about a server that was silent for a moment has loaded too, and nothing of the app is in it.
    await until(async () => await p.tab.run(() => location.protocol) !== 'chrome-error:' || void await p.tab.go(`${g.url}/`));
    const before = [];
    /** What went wrong in any page of it, killed ones too. */
    p.errors = () => [...before, ...p.tab.errors];
    /** Kill the browser and start it again, on `path`; milliseconds until the page says `words`. `first` runs before the page's own scripts. */
    p.coldStart = async (path, words, first) => {
        await on.kill();
        before.push(...p.tab.errors);
        on = await startTabs(exe, profile, { more: flags });
        p.tab = await on.open('about:blank');
        if (first) await p.tab.first(first);
        const from = Date.now();
        void p.tab.go(g.url + path).catch(() => { });
        const there = await until(() => p.tab.run(onScreen.says, words).catch(() => false), 60_000);
        p.afterThePage = there ? Math.round(await p.tab.run(() => performance.now() - performance.getEntriesByType('navigation')[0].responseEnd)) : null;
        return there ? Date.now() - from : null;
    };
    /** The same, where every row after it is about that screen. */
    p.opensAt = async (path, words) => {
        if (await p.coldStart(path, words) === null) throw new Error(`${path} never said "${words}": ${await p.tab.run(() => document.body?.innerText.slice(0, 400)).catch((e) => e.message)}`);
    };
    p.press = async (...what) => until(() => p.tab.run(onScreen.press, ...what), 15_000);
    p.keep = async (id) => {
        const inCharge = (ms) => until(() => p.tab.run(() => !!navigator.serviceWorker.controller), ms);
        // Did its registration fail as the page opened? The download asks for it again.
        await inCharge(20_000);
        const kept = await p.tab.run(`((source, id) => { (0, eval)(source); return t.downloadCourse(id).then((c) => c.id, (e) => e.stack); })`, `${keeper};globalThis.t = t;`, id);
        // Every row after it would be about a phone without the course.
        if (kept !== id) throw new Error(`the course was not downloaded: ${kept}`);
        if (!await inCharge(60_000)) throw new Error('no service worker is in charge of the page');
        return kept;
    };
    return p;
}

/** The page's text at `pct`, whatever the app writes meanwhile: it sets its own size again when it reads the settings anew. */
const textAt = (tab, pct) => tab.run((pct) => {
    const sheet = new CSSStyleSheet();
    sheet.insertRule(`html { font-size: ${16 * pct / 100}px !important }`);
    document.adoptedStyleSheets = pct === 100 ? [] : [sheet];
    document.documentElement.style.fontSize = pct === 100 ? '' : `${16 * pct / 100}px`;
}, pct);
/** Run this in the page with its text at `pct`. */
const runAt = async (tab, pct, ...what) => { await textAt(tab, pct); const got = await tab.run(...what); await textAt(tab, 100); return got; };
/** The cards of the list of courses, as they are looked at and pressed. Each runs in the page. */
const onCard = {
    /** What its rows say, and which has the focus. */
    read: (name) => {
        const card = [...document.querySelectorAll('[data-compact]')].find((e) => e.querySelector('[data-row="title"]')?.innerText === name);
        const row = card?.querySelector('[data-row="download"]'), counts = card?.querySelector('[data-row="counts"]');
        const buttons = [...row?.querySelectorAll('button') ?? []];
        return card && {
            row: row?.innerText.replace(/\s+/g, ' ').trim() ?? null,
            /** Of the download, as its row says it; and how much of the course is done, on its bar and beside it. */
            percent: /([0-9]+)%/.exec(row?.innerText ?? '')?.[1] ?? null,
            learned: [parseFloat(card.querySelector('[aria-hidden="true"] > [style*="width"]')?.style.width), card.querySelector('[data-row="percent"]')?.innerText.trim()],
            colour: (row ?? counts) && getComputedStyle(row?.querySelector('span') ?? counts).color,
            buttons: buttons.map((b) => b.getAttribute('aria-label') ?? b.innerText.trim()),
            /** The buttons' own words, and whether each has an edge. */
            words: buttons.map((b) => b.innerText.trim()), edged: buttons.every((b) => parseFloat(getComputedStyle(b).borderTopWidth) > 0),
            /** Any word of downloads on it, wherever it stands. */
            says: /[^\n]*(?:ownload|its turn)[^\n]*/.exec(card.innerText)?.[0].trim() ?? null, counts: !!counts, line: counts && Math.round(counts.getBoundingClientRect().height * 10) / 10, high: Math.round(card.getBoundingClientRect().height),
            focus: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.innerText ?? null,
        };
    },
    /** Open its menu: the items in it that can be pressed, or those that cannot (`greyed`). */
    menu: async (name, greyed = false) => {
        const card = [...document.querySelectorAll('[data-compact]')].find((e) => e.querySelector('[data-row="title"]')?.innerText === name);
        const button = card.querySelector('[aria-haspopup="menu"]');
        button.focus();
        button.click();
        // It is there before it has its place, and hidden until then.
        for (let i = 0; i < 250 && !document.querySelector('[role="menu"] [role="menuitem"]')?.innerText.trim(); i++) await new Promise((ok) => setTimeout(ok, 20));
        return [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].filter((e) => (e.getAttribute('aria-disabled') === 'true') === greyed).map((e) => e.innerText.trim());
    },
    /** Let an open menu go. */
    shut: async () => { document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); for (let i = 0; i < 50 && document.querySelector('[role="menu"]'); i++) await new Promise((ok) => setTimeout(ok, 20)); return !document.querySelector('[role="menu"]'); },
    /** Press what is in its download row. */
    press: (name, words) => {
        const card = [...document.querySelectorAll('[data-compact]')].find((e) => e.querySelector('[data-row="title"]')?.innerText === name);
        const button = [...card.querySelectorAll('[data-row="download"] button')].find((b) => (b.getAttribute('aria-label') ?? b.innerText).includes(words));
        button?.focus();
        button?.click();
        return !!button;
    },
    /** From now on: did a message ever say that it is here? */
    watch: (name) => {
        globalThis.everHere = false;
        const look = () => { if ([...document.querySelectorAll('[role="status"]')].some((e) => e.innerText.includes(name) && e.innerText.includes('is downloaded'))) globalThis.everHere = true; };
        new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    },
    /** A message with this action stays: the pointer is on it. */
    hold: (label) => {
        const button = [...document.querySelectorAll('[role="status"] button')].find((b) => b.innerText.trim() === label);
        button?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        return !!button;
    },
    /** Is this course on the list of those kept here? */
    here: (id) => JSON.parse(localStorage.getItem('terramentor.courses') ?? '[]').some((h) => h.id === id),
    toasts: () => [...document.querySelectorAll('[role="status"], [role="alert"]')].map((e) => e.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' | '),
    /** Where a message and its action are, and with other `words` in it. */
    action: async (label, words) => {
        const button = [...document.querySelectorAll('[role="status"] button')].find((b) => b.innerText.trim() === label), p = button?.closest('[role="status"]').querySelector('p');
        if (!p) return null;
        const text = p.firstChild, was = text.data, box = (e) => { const { left, right, top, bottom } = e.getBoundingClientRect(); return { left, right, top, bottom }; };
        if (words) text.data = words;
        for (let i = 0; i < 3; i++) await new Promise((ok) => requestAnimationFrame(ok));
        const at = { words: box(p), button: box(button) };
        text.data = was;
        return at;
    },
};
const MENU = '[role="menu"]';

scenario('a course is downloaded from its card', async (c) => {
    const one = bigCourse(), two = bigCourse(), three = bigCourse(), done = bigCourse();
    db.prepare("UPDATE projects SET status = 'completed' WHERE id = ?").run(done.id);
    // One topic of the first is done.
    insert('nodes', { project_id: one.id, title: 'Known already', status: 'completed' });
    const p = await realPhone(c, 'card', true);
    const { g } = p;
    const card = (d) => p.tab.run(onCard.read, d.name);
    const menu = (d) => p.tab.run(onCard.menu, d.name);
    /** Its menu goes with the computer, were it only for a moment: it is opened again. */
    const download = (d) => until(async () => (await menu(d).catch(() => [])).includes('Download') && p.tab.run(onScreen.press, 'Download', MENU), 30_000);
    const go = async (path, d) => {
        await p.tab.go(g.url + path);
        if (!await until(() => card(d), 20_000)) throw new Error(`${d.name} is not on ${path}: ${await p.tab.run(() => location.href + ' ' + document.body.innerText.slice(0, 500))}`);
    };
    const sees = (d, what, ms = 15_000) => until(async () => { const now = await card(d); return now && what(now); }, ms);
    const here = (d) => p.tab.run(onCard.here, d.id);
    /** The card as it is where nothing is to be said. */
    const atRest = (x) => x.row === null && x.says === null && x.counts;
    const toast = (words, ms = 10_000) => until(() => p.tab.run(onCard.toasts).then((all) => all.includes(words)), ms);
    let rest = later();
    c.atEnd(() => rest.open());
    const HALF = (r) => (isCopy(r) ? { of: 2, piece: (i) => i && rest } : 'pass');

    // So wide that the counts and the mark have one line between them.
    await p.tab.size(1280, 800);
    await go('/projects', one);
    await until(() => p.tab.run(() => !!navigator.serviceWorker.controller));
    const before = await card(one);
    c.check('at rest a card says nothing of it', atRest(before), before);
    c.check('fixture: a part of the course is done', same(before.learned, [25, '25%']), before);
    const items = await menu(one);
    c.check('its menu offers it, after the export', items.indexOf('Download') === items.indexOf('Export') + 1 && !items.includes('Remove download'), items);
    g.rule = HALF;
    await p.press('Download', MENU);
    c.check('it says how far it is, where its counts were', await sees(one, (x) => /^Downloading [0-9]+% Stop$/.test(x.row) && !x.counts), await card(one));
    await sees(one, (x) => Number(x.percent) > 55);
    const half = await card(one);
    c.check('…the bar and its number stay the course\'s own', Number(half.percent) > 55 && same(half.learned, before.learned), [before, half]);
    c.check('…with one button, that has a word and an edge', same(half.buttons, [`Stop: ${one.name}`]) && same(half.words, ['Stop']) && half.edged, half);
    c.check('…in the colour of the counts: nothing is wrong', half.colour === before.colour, [before.colour, half.colour]);
    // A browser on a Linux runner has no mouse: the button is as high there as a finger needs.
    const mouse = await p.tab.run(() => matchMedia('(hover: hover)').matches);
    c.check(mouse ? '…and with a mouse the card is as high as before' : '…and for a finger it grows by what the button needs', half.high === before.high + (mouse ? 0 : 44 - before.line), [before.high, half.high, before.line]);
    const meanwhile = await menu(one);
    await p.tab.run(onCard.shut);
    c.check('its menu offers neither meanwhile', !meanwhile.some((x) => /ownload/.test(x)), meanwhile);

    await download(two);
    c.check('another one waits for its turn', await sees(two, (x) => x.row === 'Waiting its turn Stop' && same(x.buttons, [`Stop: ${two.name}`]) && x.colour === before.colour), await card(two));
    await p.tab.run(onCard.press, two.name, 'Stop');
    c.check('…and is stopped while it waits', await sees(two, atRest), await card(two));

    await p.tab.run(onCard.press, one.name, 'Stop');
    c.check('stopped: the card is as it was, and the focus is on its menu', await sees(one, (x) => atRest(x) && x.focus === 'Course options'), await card(one));
    c.check('…with no word about others that come by themselves: in a browser tab none does', !(await p.tab.run(onCard.toasts)).includes('Download stopped'), await p.tab.run(onCard.toasts));
    await download(one);
    await sees(one, (x) => Number(x.percent) > 55);
    rest.open();
    c.check('asked for again: it is downloaded, and a message says so', await toast(`“\u2068${one.name}\u2069” is downloaded.`, 30_000) && await here(one), await p.tab.run(onCard.toasts));
    await sees(one, (x) => x.row === null);
    const after = await card(one);
    c.check('…and its card is what it was before', atRest(after) && after.high === before.high && after.line === before.line, [before, after]);
    const named = await p.tab.run(() => JSON.parse(localStorage.getItem('terramentor.courseNames') ?? '{}').all?.map((x) => x.name) ?? []);
    c.check('…and the others are known by name from now on, without the computer too', [one, two, done].every((d) => named.includes(d.name)), named.length);
    const held = await menu(one);
    c.check('its menu offers to remove it now, in the same place', held.indexOf('Remove download') === held.indexOf('Export') + 1 && !held.includes('Download'), held);

    await p.press('Remove download', MENU);
    c.check('that is asked first, with what it means', await saysThere(p, 'Remove this download?') && await saysThere(p, 'stays on your computer'), await dialogText(p));
    await p.press('Cancel', DIALOG);
    await until(async () => !await p.tab.run(() => !!document.querySelector('[role="dialog"]')));
    await sleep(700);
    c.check('…no: it stays', await here(one) && !(await p.tab.run(onCard.toasts)).includes('Download removed'), [await card(one), await p.tab.run(onCard.toasts)]);
    await menu(one);
    await p.press('Remove download', MENU);
    await saysThere(p, 'Remove this download?');
    await p.press('Remove', DIALOG);
    c.check('…yes: it is gone, and that is said', await toast('Download removed') && !await here(one) && atRest(await card(one)), [await card(one), await p.tab.run(onCard.toasts)]);

    // What stood in the way.
    g.rule = NO_COPY;
    await download(one);
    c.check('it does not arrive: the card says so, with one thing to do', await sees(one, (x) => x.row?.startsWith('Could not download it.') && same(x.buttons, ['Try again']) && x.edged, 30_000), await card(one));
    c.check('…and nothing else says it again', !(await p.tab.run(onCard.toasts)).includes('was not downloaded'), await p.tab.run(onCard.toasts));
    g.rule = UP;
    await p.tab.run(onCard.press, one.name, 'Try again');
    c.check('…tried again: the focus stays with the card', await sees(one, (x) => x.focus === 'Course options'), await card(one));
    c.check('…and it is here', await sees(one, atRest, 30_000) && await here(one), await card(one));
    await p.tab.run(() => { const put = IDBObjectStore.prototype.put; globalThis.room = () => { IDBObjectStore.prototype.put = put; }; IDBObjectStore.prototype.put = function (...a) { if (this.name === 'copies') throw new DOMException('no room', 'QuotaExceededError'); return put.apply(this, a); }; });
    await download(two);
    c.check('no room: what to do about it', await sees(two, (x) => x.row?.startsWith('Not enough space on this device. Remove a download or free some space.') && same(x.buttons, ['Try again']), 30_000), await card(two));
    await p.tab.run(() => { globalThis.room(); });
    g.rule = (r) => (isCopy(r) ? { status: 200, body: JSON.stringify({ version: COPY_VERSION + 1, course: { id: two.id, uuid: 'x', name: two.name } }) } : 'pass');
    await p.tab.run(onCard.press, two.name, 'Try again');
    c.check('made by a newer version of the app: this one is to be updated', await sees(two, (x) => x.row?.startsWith('Downloads need the latest version of the app. Reload to get it.') && same(x.buttons, ['Reload']), 30_000), await card(two));
    g.rule = (r) => (isCopy(r) && r.path.includes(`/${two.id}/`) ? toBeWritten(two) : 'pass');
    await download(two);
    c.check('downloaded, and it has no lesson yet: the message says what needs the computer, and the card is as ever', await sees(two, atRest, 30_000) && await toast(`“\u2068${two.name}\u2069” is downloaded. Lessons written so far: 0 of 1. Writing the rest needs your computer. Pictures and sounds need a connection.`), [await card(two), await p.tab.run(onCard.toasts)]);

    // A third, as when room is made for it.
    rest = later();
    g.rule = halfOf(three, rest);
    await download(three);
    await sees(three, (x) => Number(x.percent) > 20);
    await menu(one);
    await p.press('Remove download', MENU);
    await saysThere(p, 'Remove this download?');
    await p.press('Remove', DIALOG);
    c.check('one is removed while another is on its way: it is gone at once, and the other goes on', await until(async () => !await here(one), 5_000) && Number((await card(three)).percent) > 20, [await card(one), await card(three)]);
    await p.tab.run(onCard.press, three.name, 'Stop');
    await sees(three, (x) => x.row === null);
    rest.open();
    // Stopped when all of it is here, and the computer is asked about it once more.
    const again = later();
    c.atEnd(() => again.open());
    let copies = 0;
    g.rule = (r) => (isCopy(r) && r.path.includes(`/${three.id}/`) && copies++ ? { hold: again } : 'pass');
    await download(three);
    await until(() => p.tab.run((name) => localStorage.getItem('terramentor.courses')?.includes(name), three.name), 30_000);
    await sleep(300);
    await p.tab.run(onCard.watch, three.name);
    await p.tab.run(onCard.press, three.name, 'Stop');
    const off = await sees(three, (x) => atRest(x) && x.focus === 'Course options', 5_000);
    await sleep(IN_VAIN_MS);
    c.check('stopped at the very end of it: nothing ever says that it is here', off && copies === 2 && await p.tab.run(() => globalThis.everHere) === false && !await p.tab.run((name) => localStorage.getItem('terramentor.courses')?.includes(name), three.name), [await card(three), await p.tab.run(() => globalThis.everHere)]);

    // Away from the card.
    rest = later();
    g.rule = halfOf(done, rest);
    await go('/projects?show=finished', done);
    await download(done);
    await sees(done, (x) => Number(x.percent) > 20);
    const record = await card(done);
    c.check('a finished course has it too, in place of when it ended', /^Downloading [0-9]+% Stop$/.test(record.row) && same(record.buttons, [`Stop: ${done.name}`]), record);
    await p.press('Today');
    c.check('fixture: the list is left', await until(async () => !await card(done)));
    rest.open();
    c.check('it goes on when the list is left, and its end is said there', await toast(`“\u2068${done.name}\u2069” is downloaded`, 30_000), await p.tab.run(onCard.toasts));
    await go('/projects?show=finished', done);
    c.check('…and its card has no more to say of it than the others: its menu has the way to remove it', (await card(done)).says === null && (await menu(done)).includes('Remove download'), await card(done));
    await p.tab.run(onCard.shut);
    // One that has a part of its lessons.
    g.rule = (r) => (isCopy(r) && r.path.includes(`/${three.id}/`) ? toBeWritten(three, 1, 2) : 'pass');
    await go('/projects', three);
    await download(three);
    c.check('one of its two lessons is written: the message says that', await toast(`“\u2068${three.name}\u2069” is downloaded. Lessons written so far: 1 of 2. Writing the rest needs your computer.`, 30_000), await p.tab.run(onCard.toasts));
    // A word wider than the card has room for, at the largest text on a phone.
    const long = { ...three, name: 'Verwaltungsangestelltenschulung' };
    db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(long.name, three.id);
    await p.tab.size(390, 844);
    await go('/projects', long);
    const title = await p.tab.run((name) => { document.documentElement.style.fontSize = '160%'; const e = [...document.querySelectorAll('[data-compact] [data-row="title"]')].find((x) => x.innerText === name); return [e.scrollWidth, e.clientWidth, e.getClientRects().length]; }, long.name);
    c.check('a name of one long word goes on under itself, and is not cut at its side', title[0] <= title[1], title);
    const wrong = p.errors();
    c.check('no error in the page', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});

scenario('a course is downloaded, when it is not that simple', async (c) => {
    const one = bigCourse(), two = bigCourse();
    // Made from a title, and its topics could not be written.
    const empty = { name: 'A course with no topics yet' };
    insert('projects', { name: empty.name, made_from: JSON.stringify({ kind: 'topic' }) });
    const p = await realPhone(c, 'card-2', true);
    const { g } = p;
    const card = (d) => p.tab.run(onCard.read, d.name);
    const menu = (d) => p.tab.run(onCard.menu, d.name);
    const sees = (d, what, ms = 20_000) => until(async () => { const now = await card(d); return now && what(now); }, ms);
    const toast = (words, ms = 15_000) => until(() => p.tab.run(onCard.toasts).then((all) => all.includes(words)), ms);
    const offers = async (d) => { const all = await menu(d); await p.tab.run(onCard.shut); return all.includes('Download'); };
    await p.tab.go(`${g.url}/projects`);
    await until(() => card(one), 20_000);
    await until(() => p.tab.run(() => !!navigator.serviceWorker.controller));

    const bare = await menu(empty);
    await p.tab.run(onCard.shut);
    c.check('a course whose topics are not written yet is not offered', bare.includes('Export') && !bare.includes('Download'), bare);

    // In a tab of Safari.
    await p.tab.run(() => { Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/604.1' }); });
    const asked = () => g.log.filter((r) => isCopy(r)).length;
    await menu(one);
    await p.press('Download', MENU);
    c.check('a tab on an iPhone: the Home Screen is said first', await saysThere(p, 'First, add it to the Home Screen') && await saysThere(p, 'Tap Share'), await dialogText(p));
    // With the largest text its two buttons are each on a line, and each on one.
    const lines = await runAt(p.tab, 160, async () => {
        for (let i = 0; i < 3; i++) await new Promise((ok) => requestAnimationFrame(ok));
        const all = [...document.querySelectorAll('[role="dialog"] button')].map((b) => { const r = document.createRange(); r.selectNodeContents(b); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size; });
        const open = [...document.querySelectorAll('[role="dialog"]')].map((d) => [d.getAttribute('aria-label') ?? d.querySelector('h1, h2, h3')?.innerText, d.parentElement.className.slice(0, 60), [...d.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.innerText)]);
        return { all, open };
    });
    c.check('…and with the largest text each of its two buttons has its words on one line', same(lines.all, [1, 1]), lines);
    await p.press('Got it', DIALOG);
    await until(async () => !await p.tab.run(() => !!document.querySelector('[role="dialog"]')));
    await sleep(500);
    c.check('…closed: nothing is asked of the computer', asked() === 0 && (await card(one)).row === null, [asked(), await card(one)]);
    const rest = later();
    c.atEnd(() => rest.open());
    g.rule = (r) => (isCopy(r) ? { of: 2, piece: (i) => i && rest } : 'pass');
    await menu(one);
    await p.press('Download', MENU);
    await saysThere(p, 'First, add it to the Home Screen');
    await p.press('Download here anyway', DIALOG);
    c.check('…here anyway: it is on its way', await sees(one, (x) => x.row?.startsWith('Downloading')), await card(one));
    await p.tab.run(() => { delete navigator.userAgent; });

    // The computer goes, with nobody at the list.
    await p.press('Today');
    await until(async () => !await card(one));
    g.close();
    const cut = await toast(`“\u2068${one.name}\u2069” was not downloaded.`);
    const said = await p.tab.run(onCard.toasts);
    c.check('it fails with the list left: that is said, with the way to try again', cut && said.includes('Try again'), said);
    await p.press('Courses');
    await sees(one, (x) => x.counts);
    c.check('while the computer cannot be reached no download is offered', await until(async () => !await offers(two)), await menu(two));
    await p.tab.run(onCard.shut);
    await g.back();
    g.rule = UP;
    await p.tab.run(() => { dispatchEvent(new Event('online')); });
    c.check('…and it is again when it can', await until(() => offers(two), 20_000));
    await menu(one);
    await p.press('Download', MENU);
    const here = () => p.tab.run(onCard.here, one.id);
    c.check('here now', await sees(one, (x) => x.row === null, 30_000) && await here(), await card(one));

    // The disk says no.
    await p.tab.run(() => { const all = IDBObjectStore.prototype.delete; globalThis.free = () => { IDBObjectStore.prototype.delete = all; }; IDBObjectStore.prototype.delete = function () { throw new DOMException('no', 'UnknownError'); }; });
    await menu(one);
    await p.press('Remove download', MENU);
    await saysThere(p, 'Remove this download?');
    await p.press('Remove', DIALOG);
    c.check('it could not be removed: that is said, and it is still here', await toast('Could not remove it') && await here(), [await p.tab.run(onCard.toasts), await card(one)]);
    await p.tab.run(() => { globalThis.free(); });
});

scenario('the list of courses without the computer', async (c) => {
    const far = bigCourse(), one = bigCourse(), cut = bigCourse(), done = bigCourse(), ended = bigCourse();
    db.prepare("UPDATE projects SET status = 'completed' WHERE id IN (?, ?)").run(done.id, ended.id);
    db.prepare("UPDATE projects SET start_date = '2026-01-05', deadline = '2026-02-06' WHERE id = ?").run(one.id);
    const p = await realPhone(c, 'list', true);
    const { g } = p;
    /** Every card of the page, in its order. */
    const cards = () => p.tab.run(() => [...document.querySelectorAll('[data-compact]')].map((e) => ({
        name: e.querySelector('[data-row="title"]').innerText, says: e.innerText.replace(/\s+/g, ' ').trim(),
        away: e.dataset.compact === 'away', presses: e.querySelectorAll('button, a, [tabindex]').length, hand: getComputedStyle(e).cursor === 'pointer',
    })));
    const card = async (d) => (await cards()).find((x) => x.name === d.name);
    const order = async (...of) => { const all = (await cards()).map((x) => x.name); return of.map((d) => all.indexOf(d.name)); };
    const newCourse = () => p.tab.run(() => [...document.querySelectorAll('main button')].filter((b) => b.offsetParent && (b.innerText.trim() === 'New course' || b.getAttribute('aria-label') === 'New course')).map((b) => b.disabled));
    /** Reorder: null where there is none, else whether it is greyed. */
    const reorder = () => p.tab.run(() => document.querySelector('[data-reorder-toggle]')?.disabled ?? null);
    /** The rows over the cards on a phone: the views on one line, then the two buttons on theirs; each with where it starts and ends. */
    const rows = () => p.tab.run(() => {
        const at = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom].map(Math.round); };
        const views = document.querySelector('[data-page-column] [role="radiogroup"]');
        const buttons = [...document.querySelectorAll('main button')].filter((b) => b.offsetParent && (b.matches('[data-reorder-toggle]') || (b.getAttribute('aria-label') ?? b.innerText.trim()) === 'New course'));
        return { line: views.dataset.segmented === 'track', views: at(views).slice(0, 2), high: at(views)[3] - at(views)[2], buttons: buttons.map((b) => [b.innerText.trim(), ...at(b).slice(0, 2)]), under: buttons.every((b) => at(b)[2] >= at(views)[3]) };
    });
    /** The line of the courses behind schedule: every way out of it needs the computer. */
    const behind = () => p.tab.run(() => !!document.querySelector('[data-behind-line]'));
    /** The number on the open view is that of the cards under it. */
    const counted = async () => Number(await p.tab.run(() => /[0-9]+/.exec(document.querySelector('[data-page-column] [role="radio"][aria-checked="true"]').innerText)[0])) === (await cards()).length;
    const greyed = (x) => x?.away && x.presses === 0 && !x.hand && x.says === `${x.name} Not downloaded`;
    await p.tab.go(`${g.url}/projects`);
    await until(() => card(one), 20_000);
    await until(() => p.tab.run(() => !!navigator.serviceWorker.controller));
    await p.tab.run(onCard.menu, one.name);
    await p.press('Download', MENU);
    c.check('one is downloaded here', await until(() => p.tab.run(onCard.here, one.id), 30_000), await p.tab.run(onCard.read, one.name));
    const before = await order(far, one);
    c.check('fixture: the one that is not here stands before it, and can be opened', before[0] < before[1] && before[0] >= 0 && (await card(far)).hand && await reorder() === false, before);
    c.check('fixture: one is behind schedule, and a line says so', await until(behind));

    c.check('fixture: a finished one is kept here too', await p.keep(ended.id) === ended.id);
    // On a small phone the views and a button beside them are more than a line. At rest: the views on one, the buttons under them.
    await p.tab.size(320, 640);
    await until(async () => { const now = await rows(); return now.line && now.under && now.high < 60 && now.buttons.length === 2; }, 10_000);
    const there = await rows();
    c.check('fixture: on a phone the views have a line, and the two buttons the next', there.line && there.under && there.buttons.length === 2, there);
    const rest = later();
    c.atEnd(() => rest.open());
    g.rule = halfOf(cut, rest);
    await p.tab.run(onCard.menu, cut.name);
    await p.press('Download', MENU);
    c.check('fixture: another is on its way', await until(async () => Number((await p.tab.run(onCard.read, cut.name)).percent) > 20, 20_000), await p.tab.run(onCard.read, cut.name));

    // It goes while the name of one that is not here is being changed.
    await p.tab.run(onCard.menu, far.name);
    await p.press('Edit', MENU);
    const field = () => p.tab.run(() => document.querySelector('[role="dialog"] input')?.value ?? null);
    await until(field);
    await p.tab.run(() => { const i = document.querySelector('[role="dialog"] input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'Half a name'); i.dispatchEvent(new Event('input', { bubbles: true })); });
    g.close();
    await p.tab.run(() => { void fetch('/api/projects').catch(() => { }); dispatchEvent(new Event('offline')); });
    await p.press('Save Changes', DIALOG);
    c.check('the computer goes: the one that is not here is greyed, says so, and has nothing to press', await until(async () => greyed(await card(far)), 20_000), await card(far));
    c.check('…what was being typed about it is still there', await field() === 'Half a name', await field());
    await p.press('Cancel', DIALOG);
    // An answer that was on its way when the computer went can still say, for a moment, that it is there.
    const hereFirst = async () => { const now = await order(one, far); return now[0] === 0 && now[1] > 0 && (await cards()).every((x, i, all) => x.away || !all[i - 1]?.away); };
    c.check('…those that are here come first', await until(hereFirst, 10_000), await order(one, far));
    c.check('…with the way to study, and not a word of downloads', / 0% Study$/.test((await card(one)).says) && !/ownload/.test((await card(one)).says), await card(one));
    const again = () => p.tab.run((name) => {
        const b = [...document.querySelectorAll('[data-compact]')].find((e) => e.querySelector('[data-row="title"]').innerText === name)?.querySelector('[data-row="download"] button');
        return b ? [b.innerText.trim(), b.disabled] : null;
    }, cut.name);
    c.check('the one on its way says that it did not arrive, and is not tried again without the computer', (await card(cut)).says.includes('Could not download it.') && same(await again(), ['Try again', true]), [await card(cut), await again()]);
    const works = await p.tab.run(onCard.menu, one.name);
    await p.tab.run(onCard.shut);
    const not = await p.tab.run(onCard.menu, one.name, true);
    await p.tab.run(onCard.shut);
    c.check('…in its menu what needs the computer is greyed', same(works, ['Remove download']) && ['Edit', 'Export', 'Archive', 'Delete'].every((x) => not.includes(x)), [works, not]);
    c.check('…and so are a new course and the order', same(await newCourse(), [true]) && await reorder() === true, [await newCourse(), await reorder()]);
    c.check('…each where it was: nothing over the cards moves', same(await rows(), there), [there, await rows()]);
    c.check('…nor a schedule', !await behind());
    await p.press('Finished');
    c.check('a finished one that is not here is counted and greyed too', await until(async () => greyed(await card(done))), await cards());
    // Another scenario may have finished one too: the one here is first, whatever follows.
    const finished = await order(ended, done);
    c.check('…after the one that is here', finished[0] === 0 && finished[1] > 0, await cards());
    const kept = await p.tab.run(onCard.menu, ended.name);
    await p.tab.run(onCard.shut);
    c.check('…whose menu has what works', same(kept, ['Remove download']), kept);
    const LATER = 'You can\'t download it again until your computer can be reached.';
    await p.tab.run(onCard.menu, ended.name);
    await p.press('Remove download', MENU);
    c.check('…to remove it: that it cannot be had again now is said before the press', await saysThere(p, 'Remove this download?') && await saysThere(p, LATER), await dialogText(p));
    await p.press('Cancel', DIALOG);
    await until(() => p.tab.run(() => !document.querySelector('[role="dialog"]')), 10_000);

    // Started without it: this page has the others by name alone.
    await p.opensAt('/projects', one.name);
    await p.tab.size(320, 640);
    await p.tab.go(`${g.url}/projects`);
    await until(() => card(one), 20_000);
    c.check('from a cold start the rows over the cards are the same', await until(async () => same(await rows(), there), 10_000), [there, await rows()]);
    c.check('from a cold start: the same', await until(async () => greyed(await card(far)), 20_000) && (await order(one))[0] === 0 && await counted(), await cards());
    await p.press('Finished');
    c.check('…and the finished one is in its own view, and counted there', await until(async () => greyed(await card(done))) && !await card(far) && await counted(), await cards());
    await p.press('Active');
    await until(() => card(one));
    await p.press('Study', '[data-compact]');
    c.check('Study opens the course', await until(() => p.tab.run((id) => location.pathname.startsWith(`/project/${id}/`), one.id)), await p.tab.run(() => location.href));
    await p.tab.go(`${g.url}/projects`);
    await until(() => card(one), 20_000);
    await g.back();
    await p.tab.run(() => { dispatchEvent(new Event('online')); });
    c.check('the computer is back: every course as it was, in its own order', await until(async () => { const [a, b] = await order(far, one); return a >= 0 && a < b && !(await card(far)).away && !(await cards()).some((x) => x.away); }, 30_000), [await cards(), await p.tab.run(() => location.href + ' ' + document.body.innerText.replace(/\s+/g, ' ').slice(0, 500))]);
    c.check('…and one can be made again, and the order changed', same(await newCourse(), [false]) && await reorder() === false, [await newCourse(), await reorder()]);

    // A menu that was open when it went.
    for (const [view, d] of [['Active', far], ['Finished', done]]) {
        await p.press(view);
        await until(() => card(d));
        await p.tab.run(onCard.menu, d.name);
        const open = await p.tab.run((menu) => !!document.querySelector(menu), MENU);
        g.close();
        await p.tab.run(() => { void fetch('/api/projects').catch(() => { }); dispatchEvent(new Event('offline')); });
        await until(async () => greyed(await card(d)), 20_000);
        await g.back();
        await p.tab.run(() => { dispatchEvent(new Event('online')); });
        await until(async () => !(await card(d)).away, 30_000);
        c.check(`${view}: a menu that was open when the computer went does not come back with it`, open && !(await card(d)).away && await p.tab.run((menu) => !document.querySelector(menu), MENU), [open, await cards()]);
    }
    const wrong = p.errors().filter((e) => !/Failed to load resource|net::ERR/.test(e));
    c.check('no error in the page', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});

/** Settings › Library & about, and the page of downloads in it. Each runs in the page. */
const inSettings = {
    /** The row that opens it: its lines. */
    opener: () => document.querySelector('[data-opens="downloads"]')?.innerText.split('\n').map((s) => s.trim()).filter(Boolean) ?? null,
    /** Where its description and its number stand, and on how many lines, with the text at `pct`. */
    openerAt: async (pct) => {
        for (let i = 0; i < 3; i++) await new Promise((ok) => requestAnimationFrame(ok));
        const row = document.querySelector('[data-opens="downloads"]');
        const find = (words) => { const w = document.createTreeWalker(row, NodeFilter.SHOW_TEXT); while (w.nextNode()) if (w.currentNode.data.includes(words)) return w.currentNode; };
        const at = (words) => {
            const range = document.createRange();
            range.selectNodeContents(find(words));
            const r = range.getBoundingClientRect(), lines = new Set([...range.getClientRects()].map((x) => Math.round(x.top))).size;
            return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), lines, end: Math.round(r.right) };
        };
        return { hint: at('without a connection'), value: at('1 course'), end: Math.round(row.querySelector('svg').getBoundingClientRect().left - 14 * pct / 100), size: parseFloat(getComputedStyle(document.documentElement).fontSize) };
    },
    /** Whether the rows' buttons are beside the names (null: some are), and how wide the narrowest name may be. */
    places: async () => {
        for (let i = 0; i < 3; i++) await new Promise((ok) => requestAnimationFrame(ok));
        const rows = [...document.querySelectorAll('[data-subpage="downloads"] li:has(button)')].map((li) => ({ name: li.querySelector('p').getBoundingClientRect(), button: li.querySelector('button').getBoundingClientRect() }));
        const beside = rows.map(({ name, button }) => button.left >= name.right);
        return { beside: beside.every(Boolean) || (beside.some(Boolean) ? null : false), narrowest: Math.min(...rows.map((r) => r.name.width)), button: Math.round(rows[0].button.width) };
    },
    page: () => {
        const page = document.querySelector('[data-subpage="downloads"]');
        return !page || page.hidden || page.closest('[hidden]') ? null : {
            rows: [...page.querySelectorAll('li')].map((li) => ({ name: li.querySelector('bdi').innerText, says: li.innerText.replace(/\s+/g, ' ').trim(), buttons: [...li.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.innerText.trim()), wide: Math.round(li.querySelector('button')?.getBoundingClientRect().width ?? 0), colour: getComputedStyle(li.querySelector('p:not(:has(bdi))')).color })),
            text: page.innerText.replace(/\s+/g, ' ').trim(),
            /** The caption of the list, and the line under it. */
            over: page.querySelector('ul')?.parentElement.querySelector('h2')?.innerText ?? null, under: page.querySelector('ul + p')?.innerText ?? null,
            focus: page.contains(document.activeElement),
        };
    },
    /** The switch over the list: whether it is on, and what its row says. */
    automatic: () => {
        const button = document.querySelector('[data-subpage="downloads"] [role="switch"]');
        return button && { on: button.getAttribute('aria-checked') === 'true', says: button.closest('[data-setting-row]').innerText.replace(/\s+/g, ' ').trim() };
    },
    /** False while its row has no such button: `onRow` waits for it. */
    press: (name, words) => {
        const li = [...document.querySelectorAll('[data-subpage="downloads"] li')].find((e) => e.querySelector('bdi').innerText === name);
        const button = [...li?.querySelectorAll('button') ?? []].find((b) => (b.getAttribute('aria-label') ?? b.innerText).includes(words));
        button?.focus();
        button?.click();
        return !!button;
    },
};
/** A course is here a moment before its row says so: pressed at once, a slow machine had no Remove there yet. */
const onRow = (p, d, words) => until(() => p.tab.run(inSettings.press, d.name, words), 15_000);

scenario('the downloads are listed in Settings', async (c) => {
    // Named against the order they are made in.
    const named = (name) => { const d = bigCourse(); db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(name, d.id); return { ...d, name }; };
    const z = named('Zoology for the list'), a = named('Algebra for the list');
    const p = await realPhone(c, 'settings', true);
    const { g } = p;
    const page = () => p.tab.run(inSettings.page);
    const sees = (what, ms = 20_000) => until(async () => { const now = await page(); return now && what(now); }, ms);
    const row = (now, d) => now.rows.find((r) => r.name === d.name);
    const start = async (d) => { await until(() => p.tab.run(onCard.read, d.name), 20_000); await p.tab.run(onCard.menu, d.name); await p.press('Download', MENU); await until(async () => (await p.tab.run(onCard.read, d.name)).row, 10_000); };

    await p.tab.go(`${g.url}/settings#library`);
    await until(() => p.tab.run(() => !!navigator.serviceWorker.controller));
    c.check('nothing here yet: the row says what it is for, and no number', await until(async () => same(await p.tab.run(inSettings.opener), ['Downloads', 'Courses that open without a connection'])), await p.tab.run(inSettings.opener));
    await p.press('Downloads');
    c.check('it opens a page that says how to download one', await sees((x) => x.rows.length === 0 && x.text.includes('Nothing downloaded yet')), await page());
    await p.press('Go to Courses', '[data-subpage="downloads"]');
    c.check('…and goes where that is done', await until(() => p.tab.run(() => location.pathname === '/projects')), await p.tab.run(() => location.href));

    let rest = later();
    c.atEnd(() => rest.open());
    g.rule = (r) => (isCopy(r) ? { of: 2, piece: (i) => i && rest } : 'pass');
    await start(z);
    await start(a);
    const settings = async () => { await p.press('Settings'); await until(() => p.tab.run(() => location.pathname === '/settings')); await p.press('Library & about', '[data-settings-root]'); await p.press('Downloads', '[data-settings-root]'); };
    await settings();
    c.check('on their way: each says how far it is, with one button', await sees((x) => /Downloading [0-9]+%/.test(row(x, z)?.says) && same(row(x, z).buttons, [`Stop: ${z.name}`]) && row(x, a)?.says.includes('Waiting its turn')), await page());
    c.check('…and over them, that nothing is here yet', (await page()).over === 'Nothing downloaded yet', await page());
    await onRow(p, a, 'Stop');
    c.check('…stopped here: it is off the list, and the focus is still on the page', await sees((x) => x.rows.length === 1 && x.focus), await page());
    await onRow(p, z, 'Stop');
    const none = (what = () => true) => sees((x) => x.rows.length === 0 && x.text.includes('Nothing downloaded yet') && what(x));
    c.check('…and the last one too: there are none', await none((x) => x.focus), await page());
    rest.open();
    // Its failure is forgotten with the card that said it.
    g.rule = (r) => (isCopy(r) ? 'cut' : 'pass');
    await p.tab.go(`${g.url}/projects`);
    await start(a);
    await until(async () => (await p.tab.run(onCard.read, a.name)).buttons.includes('Try again'), 20_000);
    await settings();
    c.check('…nor is one that failed where nobody looks any more', await none(), await page());

    // It is kept here a moment before its download has ended: the computer is asked once more.
    const asked = later();
    c.atEnd(() => asked.open());
    let copies = 0;
    g.rule = (r) => (isCopy(r) ? { ...toBeWritten(z), ...(copies++ ? { after: asked } : {}) } : 'pass');
    await p.tab.go(`${g.url}/projects`);
    await start(z);
    await settings();
    await until(() => p.tab.run((name) => localStorage.getItem('terramentor.courses')?.includes(name), z.name), 30_000);
    await sleep(300);
    c.check('here, and not ended yet: it is in the list once', await sees((x) => copies === 2 && x.rows.length === 1 && x.rows[0].says.includes('Downloading')), [copies, await page()]);
    await p.tab.run(() => document.querySelector('[data-subpage="downloads"] li button').focus());
    const pressed = () => p.tab.run(() => document.activeElement?.getAttribute('aria-label'));
    asked.open();
    c.check('here: how large it is, and the way to remove it', await sees((x) => new RegExp(`^${z.name} [0-9.]+ (KB|MB) Remove$`).test(row(x, z)?.says) && same(row(x, z).buttons, [`Remove: ${z.name}`]), 30_000), await page());
    c.check('…what is not here is said once, under the list', (await page()).under === 'Lessons that are not written yet need your computer. Pictures and sounds need a connection.', await page());
    c.check('…its Stop had the focus: the button in its place has it now', await until(async () => await pressed() === `Remove: ${z.name}`, 5_000), await pressed());
    c.check('…and over it, how many there are, and what a download is good for', /^1 course downloaded, [0-9.]+ (KB|MB)$/.test((await page()).over) && (await page()).text.startsWith(`${(await page()).over} Downloaded courses open on this device without a connection.`), await page());

    // One that fails while it is looked at.
    const fails = later();
    c.atEnd(() => fails.open());
    g.rule = (r) => (isCopy(r) && r.path.includes(`/${a.id}/`) ? { status: 500, after: fails } : 'pass');
    await p.tab.go(`${g.url}/projects`);
    await start(a);
    await settings();
    await sees((x) => row(x, a)?.says.includes('Downloading 0%'));
    fails.open();
    c.check('one that failed says so here too, with the way to try again', await sees((x) => row(x, a)?.says.startsWith(`${a.name} Could not download it.`) && same(row(x, a).buttons, [`Try again: ${a.name}`])), await page());
    const greyedOut = () => p.tab.run(() => [...document.querySelectorAll('[data-subpage="downloads"] li button')].filter((b) => b.disabled).map((b) => b.getAttribute('aria-label')));
    g.close();
    await p.tab.run(() => { void fetch('/api/projects').catch(() => { }); dispatchEvent(new Event('offline')); });
    c.check('…which is greyed while the computer cannot be reached', await until(async () => same(await greyedOut(), [`Try again: ${a.name}`]), 20_000), await greyedOut());
    await g.back();
    await p.tab.run(() => { dispatchEvent(new Event('online')); });
    await until(async () => !(await greyedOut()).length, 20_000);
    g.rule = UP;
    await onRow(p, a, 'Try again');
    c.check('…tried again: both are here, by name', await sees((x) => same(x.rows.map((r) => r.name), [a.name, z.name]) && x.rows.every((r) => r.buttons[0].startsWith('Remove')), 30_000), await page());
    const sizes = () => p.tab.run(() => Object.fromEntries(JSON.parse(localStorage.getItem('terramentor.courses')).map((h) => [h.name, h.size])));
    const label = (...n) => { const kb = n.reduce((x, y) => x + y) / 1024; return kb >= 1024 ? `${Math.round(kb / 1024 * 10) / 10} MB` : `${Math.round(kb)} KB`; };
    const large = await sizes(), both = await page();
    c.check('…each with its size, and all of them with theirs', [a, z].every((d) => large[d.name] > 400_000 && row(both, d).says.includes(label(large[d.name]))) && both.over === `2 courses downloaded, ${label(large[a.name], large[z.name])}`, [large, both]);
    c.check('nothing of it needs the computer: nothing is said under it', await sees((x) => x.under === null), await page());

    // It arrives with Settings open and this page of it shut: nothing on the screen shows that.
    await onRow(p, z, 'Remove');
    await saysThere(p, 'Remove this download?');
    await p.press('Remove', DIALOG);
    await sees((x) => !row(x, z));
    rest = later();
    g.rule = halfOf(z, rest);
    await p.tab.go(`${g.url}/projects`);
    await start(z);
    await settings();
    c.check('one on its way has its place among those that are here', await sees((x) => same(x.rows.map((r) => [r.name, r.buttons[0].split(/[ :]/)[0]]), [[a.name, 'Remove'], [z.name, 'Stop']])), await page());
    c.check('…in the same colour as those: nothing is wrong with it', new Set((await page()).rows.map((r) => r.colour)).size === 1, await page());
    await p.tab.run(() => { location.hash = '#library'; });
    c.check('fixture: its page is shut', await until(async () => await p.tab.run(inSettings.opener) && !await page()));
    rest.open();
    c.check('its end is said in a message where nothing else shows it', await until(async () => (await p.tab.run(onCard.toasts)).includes(`“\u2068${z.name}\u2069” is downloaded`), 30_000), await p.tab.run(onCard.toasts));
    g.rule = UP;
    await p.press('Downloads', '[data-settings-root]');
    await sees((x) => x.rows.length === 2);

    // With the computer off, which is when room is needed.
    g.close();
    await onRow(p, z, 'Remove');
    c.check('it is asked first', await saysThere(p, 'Remove this download?'), await dialogText(p));
    await p.press('Remove', DIALOG);
    c.check('removed: the other stays, and the focus is still on the page', await sees((x) => same(x.rows.map((r) => r.name), [a.name]) && x.focus), await page());
    c.check('…said once', await until(async () => (await p.tab.run(onCard.toasts)).includes('Download removed')), await p.tab.run(onCard.toasts));
    await p.opensAt('/settings#library', 'Library & about');
    c.check('from a cold start the row counts what is here', await until(async () => same(await p.tab.run(inSettings.opener), ['Downloads', 'Courses that open without a connection', `1 course, ${label(large[a.name])}`])), await p.tab.run(inSettings.opener) ?? await p.tab.run(() => document.body.innerText.slice(0, 300)));
    // The number beside what the row is, and under it where both would be columns of single words.
    for (const [why, scale, beside] of [['on a phone', 100, true], ['with the largest text', 160, false]]) {
        await p.tab.size(390, 844);
        const at = await runAt(p.tab, scale, inSettings.openerAt, scale);
        c.check(`${why} the number is ${beside ? 'beside' : 'under'} the words, and neither is a column of single words`,
            at.size === 16 * scale / 100 && at.hint.lines <= 3 && at.value.lines <= 2 && (beside ? at.value.left >= at.hint.right && at.value.end === at.end : at.value.top >= at.hint.bottom && at.value.left === at.hint.left), at);
    }
});

scenario('the downloads in Settings, where no course can be kept', async (c) => {
    bigCourse();
    const p = await realPhone(c, 'plain', 'http');
    await p.tab.go(`${p.g.url}/settings#downloads`);
    const page = () => p.tab.run(inSettings.page);
    c.check('over plain http it says what is missing, and where that is set up', await until(async () => (await page())?.text.includes('https')) && await p.tab.run(() => document.querySelector('[data-subpage="downloads"] a')?.href.endsWith('/docs/REMOTE_ACCESS.md')), await page());
    c.check('…and says nothing of a menu without the item, nor of courses that open', !/menu|courses open/.test((await page()).text), await page());
});

scenario('the app on the computer itself', async (c) => {
    const mine = bigCourse();
    const p = await realPhone(c, 'here');
    await p.tab.go(`${p.g.url}/projects`);
    await until(() => p.tab.run(onCard.read, mine.name), 20_000);
    const items = await p.tab.run(onCard.menu, mine.name);
    c.check('nothing to download there: every course is here', items.includes('Export') && !items.some((x) => /ownload/.test(x)), items);
    await p.tab.go(`${p.g.url}/settings#downloads`);
    c.check('…and Settings says so, with the way to a phone', await until(async () => (await p.tab.run(inSettings.page))?.text.includes('Every course is on this computer already')) && await p.press('Connect a phone', '[data-subpage="downloads"]') && await until(() => p.tab.run(() => location.hash === '#devices')), [await p.tab.run(inSettings.page), await p.tab.run(() => location.href)]);
});

/** Study the open topic to its end, each card rated Easy, which asks none a second time: what was done of it. */
async function studyTopic(p) {
    const did = { lesson: await p.press('Got it, continue'), question: await p.press('Syllables') && await until(() => p.tab.run(onScreen.says, 'They mean nothing by themselves.'), 10_000), cards: 0 };
    while (await rateNext(p, 3_000)) did.cards++;
    return did;
}
/** Turn the card on the screen over and rate it Easy. `ms`: how long one may take to come; the first waits for the engine to start. */
async function rateNext(p, ms) {
    if (!await until(() => p.tab.run(onScreen.press, 'Reveal answer'), ms)) return false;
    const rated = await until(() => p.tab.run(() => { const b = [...document.querySelectorAll('[role="group"] button')].find((e) => e.innerText.includes('Easy') && e.offsetParent && !e.disabled && e.tabIndex === 0 && !e.dataset.pressed); if (b) { b.dataset.pressed = '1'; b.click(); } return !!b; }), 10_000);
    await sleep(600);
    return rated;
}
/** A disk that was silent is left alone for a minute (src/offline/disk.ts): what is written there may come after it. */
const RESTED_MS = 75_000;
/** The kinds of the answers this phone still has to send. */
const answersWaiting = (p) => p.tab.run(() => new Promise((ok) => { const r = indexedDB.open('terramentor-answers'); r.onsuccess = () => { const all = r.result.transaction('answers').objectStore('answers').getAll(); all.onsuccess = () => { r.result.close(); ok(all.result.map((a) => a.kind).sort()); }; }; }));

scenario('the app, from a cold start with the computer off', async (c) => {
    const mine = await imported(), other = await imported();
    const p = await realPhone(c, 'cold');
    c.check('the course is kept by the built app', await p.keep(mine.id) === mine.id);
    // Chromium writes localStorage up to a minute late. This one is killed at once.
    p.g.close();
    const ms = await p.coldStart(`/project/${mine.id}/study/${mine.topic}`, 'Hermann Ebbinghaus');
    c.check(`its lesson is on the screen (${ms} ms after the address was opened)`, ms !== null && ms < 15_000, ms ?? await p.tab.run(() => document.body.innerText.slice(0, 400)));
    c.check('…in the colours and the language set on the computer', await p.tab.run(() => document.documentElement.classList.contains('dark') && document.documentElement.lang === 'en'));
    c.check('…from the engine, a worker that ran under its own policy', await p.tab.run(async () => (await (await caches.open('terramentor-offline')).match(document.querySelector('meta[name="study-engine"]').content.split(' ')[0])).headers.get('content-security-policy')) === "default-src 'none'; script-src 'wasm-unsafe-eval'");
    const line = () => p.tab.run(() => document.querySelector('[data-connection-line]')?.innerText.trim() ?? null);
    c.check('…and the line says that it can be studied', await until(async () => (await line()) === 'Offline. Downloaded courses still work.', 10_000), await line());
    c.check('a lesson read', await p.press('Got it, continue'));
    c.check('a question of it answered', await p.press('Syllables') && await until(() => p.tab.run(onScreen.says, 'They mean nothing by themselves.'), 10_000), await p.tab.run(() => document.body.innerText.slice(0, 900)));
    let rated = 0;
    for (; rated < 2; rated++) {
        if (!await p.press('Reveal answer')) break;
        if (!await until(() => p.tab.run(() => { const b = [...document.querySelectorAll('[role="group"] button')].find((e) => e.innerText.includes('Good') && e.offsetParent && !e.disabled && e.tabIndex === 0 && !e.dataset.pressed); if (b) { b.dataset.pressed = '1'; b.click(); } return !!b; }), 10_000)) break;
        await sleep(600);
    }
    c.check('two cards rated', rated === 2, rated);
    const waiting = () => p.tab.run(() => new Promise((ok) => { const r = indexedDB.open('terramentor-answers'); r.onsuccess = () => { const all = r.result.transaction('answers').objectStore('answers').getAll(); all.onsuccess = () => { r.result.close(); ok(all.result.map((a) => a.kind)); }; }; }));
    c.check('they wait on the phone', await until(async () => (await waiting()).filter((k) => k === 'rating').length === 2, 10_000), await waiting());

    const OWED = 'Offline. 3 answers will be sent when your computer can be reached.';
    c.check('…and the line counts the answer and the two ratings, not the lesson read', await until(async () => (await line()) === OWED, 10_000), await line());

    const again = await p.coldStart(`/project/${mine.id}/dashboard`, 'Study 8 cards');
    c.check(`killed and started again, the dashboard counts them: 8 of 10 new cards left today (${again} ms)`, again !== null, await p.tab.run(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 700)));
    c.check('…and the line still says how many wait', await until(async () => (await line()) === OWED, 10_000), await line());
    for (const [path, words] of [['/', mine.title], [`/project/${mine.id}/outline`, mine.title], ['/projects', sample.project.name]]) {
        await p.tab.go(p.g.url + path);
        c.check(`${path.replace(/\d+/, ':id')} opens`, await until(() => p.tab.run(onScreen.says, words), 15_000) && !(await p.tab.run(onScreen.says, 'Something went wrong')), await p.tab.run(() => document.body.innerText.slice(0, 400)));
    }
    await p.tab.go(`${p.g.url}/project/${other.id}/dashboard`);
    c.check('a course that is not here waits for the computer', await until(() => p.tab.run(onScreen.says, 'once your computer can be reached'), 15_000), await p.tab.run(() => document.body.innerText.slice(0, 400)));

    // The computer has a newer text of the topic than the one on the screen.
    await p.tab.go(`${p.g.url}/project/${mine.id}/outline/${mine.topic}`);
    db.prepare('UPDATE nodes SET notes = ? WHERE id = ?').run('Noted on the computer meanwhile', mine.topic);
    const editors = () => p.tab.run(() => [...document.querySelectorAll('button')].filter((b) => b.innerText.trim() === 'Edit' && b.offsetParent).map((b) => b.disabled));
    c.check('a topic opened here can be read, and neither text of it changed', await until(async () => same(await editors(), [true, true]), 15_000), await editors());

    await p.g.back();
    await p.tab.run(() => { dispatchEvent(new Event('online')); });
    c.check('the computer is on: said once that all three are there, and the line is gone', await until(async () => (await p.tab.run(onCard.toasts)).split('3 answers sent to your computer.').length === 2, 20_000) && (await line()) === null, [await p.tab.run(onCard.toasts), await line()]);
    c.check('…nothing waits any more', await until(async () => (await waiting()).length === 0), await waiting());
    c.check('…the text is read again, and then it can be changed', await until(async () => same(await editors(), [false, false]) && await p.tab.run(onScreen.says, 'Noted on the computer meanwhile'), 15_000), await editors());
    // Of this course: the scenarios beside this one review cards of their own.
    const read = count("SELECT COUNT(*) AS n FROM feed_items WHERE id = ? AND status = 'consumed'", mine.lesson);
    const answered = count("SELECT COUNT(*) AS n FROM answer_log WHERE node_id = ? AND surface = 'feed'", mine.topic);
    const reviews = count('SELECT COUNT(*) AS n FROM review_log WHERE card_id IN (SELECT id FROM flashcards WHERE node_id IN (SELECT id FROM nodes WHERE project_id = ?))', mine.id);
    given += 4; heldOnce += Math.min(reviews, 2) + read + Math.min(answered, 1);
    c.check('…and the server holds the lesson, the answer and the two reviews, once', reviews === 2 && read === 1 && answered === 1, { reviews, read, answered });
    const wrong = p.errors();
    c.check('no error on any screen', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});

/** What a phone that has just woken does to the first try of a page, in the page before its own scripts. `window.slow` says when that was over. */
const slowPhone = {
    // The browser was killed before it wrote the mirror down, and the disk is long about the list itself.
    list: () => {
        localStorage.removeItem('terramentor.courses');
        const own = LockManager.prototype.request;
        LockManager.prototype.request = async function (name, ...rest) {
            if (name === 'terramentor-courses') { await new Promise((ok) => setTimeout(ok, 5_000)); window.slow = performance.now(); }
            return own.call(this, name, ...rest);
        };
    },
    // Twice as long as the computer is given for it.
    file: () => {
        const match = CacheStorage.prototype.match, ask = window.fetch;
        let looked = 0, asked = 0;
        const file = (url) => String(url.url ?? url).endsWith('.wasm');
        CacheStorage.prototype.match = async function (url, ...rest) { if (file(url) && !looked++) { await new Promise((ok) => setTimeout(ok, 12_000)); window.slow = performance.now(); } return match.call(this, url, ...rest); };
        window.fetch = (url, init) => (file(url) && !asked++ ? new Promise((_, bad) => { init.signal.addEventListener('abort', () => { window.slow = performance.now(); bad(init.signal.reason); }); }) : ask(url, init));
    },
    engine: () => { const Own = Worker; let made = 0; window.Worker = function (url) { if (++made === 1) { window.slow = performance.now(); throw new Error('planted: it does not start'); } return new Own(url); }; },
};
for (const [slow, what] of [['list', 'the disk is long about which courses are here'], ['file', "it is long about the engine's file"], ['engine', 'the engine does not start at the first try']]) scenario(`a phone that has just woken, with the computer off: ${what}`, async (c) => {
    const mine = await imported();
    const p = await realPhone(c, `slow-${slow}`);
    c.check('the course is kept by the built app', await p.keep(mine.id) === mine.id);
    p.g.close();
    for (const [path, words] of [['dashboard', 'Study 10 cards'], [`study/${mine.topic}`, 'Hermann Ebbinghaus']]) {
        const ms = await p.coldStart(`/project/${mine.id}/${path}`, words, slowPhone[slow]);
        c.check(`${path.replace(/\d+/, ':topic')} is there all the same, with nothing pressed (${ms} ms)`, ms !== null, await p.tab.run(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 500)).catch((e) => e.message));
        c.check('fixture: the phone was slow before that', await p.tab.run(() => typeof window.slow === 'number'), await p.tab.run(() => [String(window.slow), performance.now(), document.querySelector('meta[name="from-copy"]') ? 'the kept app' : 'the app from a computer']));
        const app = (await p.pages()).filter((url) => url.startsWith(p.g.url));
        c.check('fixture: …and no other page of the app was there to help it', app.length === 1, app);
    }
    const wrong = p.errors();
    c.check('no error on any screen', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});

scenario('the app, whose engine had time to get ready while the computer was there', async (c) => {
    const mine = await imported(), other = await imported();
    const p = await realPhone(c, 'ready');
    for (const { id } of [mine, other]) await p.keep(id);
    // The app itself hears of them as it opens.
    await p.tab.go(`${p.g.url}/projects`);
    c.check('its courses come to rest: what the engine makes of them is kept, with nothing pressed', await until(async () => (await filledWith(p.tab, 'Hermann Ebbinghaus')).says, 60_000), await filledWith(p.tab));
    c.check('…by the engine of the app', (await filledWith(p.tab)).by === await p.tab.run(() => document.querySelector('meta[name="study-engine"]').content.split(' ').join()), await filledWith(p.tab));
    p.g.close();
    const ms = await p.coldStart(`/project/${mine.id}/study/${mine.topic}`, 'Hermann Ebbinghaus', () => {
        window.starts = [];
        const say = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (said, ...rest) { if (said.wasm) window.starts.push(said.filled ? 'filled' : 'copies'); return say.call(this, said, ...rest); };
    });
    c.check(`killed, and started with the computer off: it opens that (${ms} ms)`, ms !== null && same(await p.tab.run(() => window.starts), ['filled']), [ms, await p.tab.run(() => window.starts)]);
    const wrong = p.errors();
    c.check('no error on any screen', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});

/** A course by the name of `profile`, which no other scenario's in the library has, on a phone that watches what it says of the cards: how many are left today on its dashboard, how many were met on the list of courses. */
async function counted(c, profile) {
    const mine = await imported();
    const name = (words) => db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(words, mine.id);
    name(`${profile}.`);
    const p = await realPhone(c, profile);
    c.check('the course is kept by the built app', await p.keep(mine.id) === mine.id);
    const hub = `/project/${mine.id}/dashboard`;
    /** Each number the screen has said since it was opened, in turn. */
    const said = () => p.tab.run(() => globalThis.said);
    const says = (words) => until(() => p.tab.run(onScreen.says, words)); // An answer that found the computer silent may be in a pause of 20 s.
    const text = () => p.tab.run(() => document.body.innerText.slice(0, 600));
    const open = async (path, words) => {
        await p.tab.go(p.g.url + path);
        c.check(`fixture: without the computer it says "${words}"`, await says(words), await text());
        await p.tab.run((mine) => {
            const met = new RegExp(`${mine}[.][^/]*?/ \\d+ topics\\s+(\\d+) / \\d+ cards met`);
            globalThis.said = [];
            (function look() {
                const now = /Study (\d+) cards/.exec(document.body.innerText)?.[1] ?? met.exec(document.body.innerText)?.[1];
                if (now && globalThis.said.at(-1) !== now) globalThis.said.push(now);
                requestAnimationFrame(look);
            })();
        }, profile);
        await until(async () => (await said()).length > 0, 5_000);
    };
    /** The computer is back; what was asked of `route` by then: before the last answer had arrived, and after. */
    const returns = async (route) => {
        p.g.log.length = 0;
        await p.g.back();
        await p.tab.run(() => { dispatchEvent(new Event('online')); });
        const asked = () => { const last = p.g.log.findLastIndex((r) => r.id), at = p.g.log.flatMap((r, i) => (r.path.split('?')[0] === route ? [i] : [])); return { before: at.filter((i) => i < last).length, after: at.filter((i) => i > last).length }; };
        await until(async () => !(await answersWaiting(p)).some((k) => k !== 'study-time') && asked().after > 0);
        return asked();
    };
    return { mine, name, p, hub, said, says, text, open, returns };
}

scenario('the counts on the screen, as the answers that waited reach the computer', async (c) => {
    const { mine, name, p, hub, said, says, text, open, returns } = await counted(c, 'counts');
    p.g.close();
    await p.opensAt(`/project/${mine.id}/study/${mine.topic}`, 'Hermann Ebbinghaus');
    const did = await studyTopic(p);
    c.check('fixture: a lesson, a question and three cards, without the computer', did.lesson && did.question && did.cards === 3, did);
    await open(hub, 'Study 7 cards');
    let asked = await returns(`/api/projects/${mine.id}/study-dashboard`);
    c.check('the dashboard is asked for once they are there, and not before', asked.before === 0 && asked.after > 0, asked);
    await sleep(500);
    c.check('…and counts them all the while', same(await said(), ['7']), await said());

    p.g.close();
    c.check('fixture: one more card, from the dashboard', await p.press('Study 7 cards') && await rateNext(p));
    await open('/projects', '4 / 12 cards met');
    name('counts. Anew');
    asked = await returns('/api/projects');
    c.check('so is the list of courses', asked.before === 0 && asked.after > 0 && await says('counts. Anew'), [asked, await text()]);
    c.check('…with that card met all the while', same(await said(), ['4']), await said());
    given += 6; heldOnce += Math.min(1, count("SELECT COUNT(*) AS n FROM feed_items WHERE id = ? AND status = 'consumed'", mine.lesson)) + Math.min(1, count("SELECT COUNT(*) AS n FROM answer_log WHERE node_id = ? AND surface = 'feed'", mine.topic))
        + count('SELECT COUNT(*) AS n FROM review_log WHERE card_id IN (SELECT id FROM flashcards WHERE node_id IN (SELECT id FROM nodes WHERE project_id = ?))', mine.id);
    const wrong = p.errors();
    c.check('no error on any screen', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});

scenario('started with the computer there, while answers wait for it', async (c) => {
    const { mine, p, hub, said, says, text, open, returns } = await counted(c, 'counts-late');
    const deck = course(4);
    db.prepare("UPDATE projects SET kind = 'deck' WHERE id = ?").run(deck.id);
    c.check('fixture: and a course of cards', await p.keep(deck.id) === deck.id);
    p.g.close();
    await open(hub, 'Study 10 cards');
    c.check('fixture: a card rated without the computer', await p.press('Study 10 cards') && await rateNext(p));
    await p.g.back();
    // It hears of the card once the page has been seen without it.
    let hear;
    const seen = new Promise((ok) => { hear = ok; });
    c.atEnd(() => hear());
    p.g.rule = (r) => (r.id ? { hold: seen } : 'pass');
    await p.opensAt(hub, 'Study 10 cards');
    hear();
    c.check('the dashboard counts the card once it is sent', await says('Study 9 cards'), await text());
    p.g.rule = UP;

    p.g.close();
    // A course that is only cards has a page of its own.
    await open(`/project/${deck.id}/dashboard`, 'Study 4 cards');
    c.check('fixture: a card of it rated', await p.press('Study 4 cards') && await rateNext(p));
    await open(`/project/${deck.id}/dashboard`, 'Study 3 cards');
    p.g.log.length = 0;
    await p.g.back();
    p.g.rule = (r) => (r.id ? { status: 500 } : 'pass');
    await p.tab.run(() => { dispatchEvent(new Event('online')); });
    c.check('fixture: the computer is back, and cannot save the card yet', await until(() => p.g.log.some((r) => r.id)));
    await sleep(1_000);
    c.check('the page keeps the numbers that have it', same(await said(), ['3']), await said());
    p.g.close();
    p.g.rule = UP;
    const asked = await returns(`/api/projects/${deck.id}/deck`);
    await sleep(500);
    c.check('a course of cards: asked for once its card is there, and counted all the while', asked.before === 0 && asked.after > 0 && same(await said(), ['3']), [asked, await said()]);

    p.g.close();
    const HERE = 'Without your computer, the feed shows';
    await p.tab.go(`${p.g.url}/`);
    c.check('the feed says that it is made without the computer', await says(HERE), await text());
    // The computer's feed has the courses of the other scenarios too: this one is first, wherever its screen ends.
    db.prepare('UPDATE projects SET position = -1 WHERE id = ?').run(mine.id);
    await returns('/api/feed');
    c.check('…and no longer once that is back, with the lesson still there', await until(async () => !(await p.tab.run(onScreen.says, HERE)), 5_000) && await p.tab.run(onScreen.says, mine.title), await text());
    given += 2; heldOnce += count('SELECT COUNT(*) AS n FROM review_log WHERE card_id IN (SELECT id FROM flashcards WHERE node_id IN (SELECT id FROM nodes WHERE project_id IN (?, ?)))', mine.id, deck.id);
    const wrong = p.errors();
    c.check('no error on any screen', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});

scenario('the app, from a cold start with a computer that is silent', async (c) => {
    const mine = await imported();
    const p = await realPhone(c, 'silent');
    c.check('the course is kept by the built app', await p.keep(mine.id) === mine.id);
    let wake;
    const silence = new Promise((ok) => { wake = ok; });
    c.atEnd(() => wake());
    p.g.rule = () => ({ hold: silence });
    // The app asks whether it is signed in, and allows 4 s for that. Here it allows a minute: a page
    // that waits for it stays empty, and one on a slow machine does not look as if it had waited.
    if (!/'\/auth\/status', \{ timeout: 4000 \}/.test(readFileSync(join(ROOT, 'src/api.ts'), 'utf8'))) throw new Error('the app allows that question another time than 4 s now');
    const patient = () => { const own = window.setTimeout; window.setTimeout = (f, ms, ...a) => own(f, ms === 4_000 ? 60_000 : ms, ...a); };
    const ms = await p.coldStart(`/project/${mine.id}/study/${mine.topic}`, 'Hermann Ebbinghaus', patient);
    c.check(`its lesson is on the screen (${ms} ms after the address was opened)`, ms !== null, await p.tab.run(() => document.body.innerText.slice(0, 400)).catch(() => ''));
    // The service worker waited for the page.
    c.check(`…without waiting for the computer once more (${p.afterThePage} ms after the page itself)`, p.afterThePage !== null && p.afterThePage < 25_000, p.afterThePage);
});

/** Is there a worker in charge, and the app's page with it? Runs in the page. */
const appKept = async () => !!(await navigator.serviceWorker.getRegistration())?.active && !!await caches.match('/', { ignoreVary: true });

scenario('a page that comes up while the boot guard repairs it', async (c) => {
    const mine = await imported();
    const p = await realPhone(c, 'late');
    c.check('fixture: the first visit leaves the app on the phone', await until(() => p.tab.run(appKept), 60_000));
    // Without that answer the page stays empty; and the guard's clock is this scenario's.
    let answers;
    const silence = new Promise((ok) => { answers = ok; });
    c.atEnd(() => answers());
    p.g.rule = ({ path }) => (path === '/api/auth/status' ? { hold: silence } : 'pass');
    const guard = readFileSync(join(ROOT, 'public/boot-guard.js'), 'utf8');
    if (!/DEADLINE_MS = 15000/.test(guard) || !/PROBE_MS = 4000/.test(guard) || !/STEP_MS = 3000/.test(guard)) throw new Error('the guard has other times now');
    await p.tab.first(() => {
        const wait = window.setTimeout, now = Date.now, drop = CacheStorage.prototype.delete;
        window.setTimeout = (f, ms, ...a) => wait(f, ms === 4_000 || ms === 3_000 ? 60_000 : ms, ...a);
        window.ahead = 0;
        Date.now = () => now() + window.ahead;
        window.toDrop = 0; window.dropped = 0;
        CacheStorage.prototype.delete = async function (name) { window.toDrop++; while (!window.mayDrop) await new Promise((r) => { wait(r, 50); }); const was = await drop.call(this, name); window.dropped++; return was; };
    });
    const empty = () => !document.getElementById('root').firstElementChild;
    void p.tab.go(`${p.g.url}/`).catch(() => { });
    c.check('fixture: the page has loaded, and shows nothing yet', await until(() => p.tab.run(() => window.ahead === 0 && document.readyState === 'complete').catch(() => false), 30_000) && await p.tab.run(empty));
    await p.tab.run(() => { window.ahead = 20_000; window.samePage = true; });
    const gone = async () => !(await navigator.serviceWorker.getRegistrations()).length;
    c.check('fixture: the guard drops its worker', await until(() => p.tab.run(gone), 20_000));
    answers();
    c.check('fixture: the page comes up meanwhile, without one', await until(async () => !await p.tab.run(empty), 20_000) && await p.tab.run(gone));
    // Put back now, what it saves would go with the rest.
    await sleep(1_500);
    c.check('nothing is put back while the repair runs', await p.tab.run(gone));
    await p.tab.run(() => { window.mayDrop = true; });
    c.check('fixture: then the saved pages go', await until(() => p.tab.run(() => window.toDrop > 0 && window.dropped === window.toDrop), 20_000), await p.tab.run(() => [window.toDrop, window.dropped]));
    c.check('the page is left running, and has the app kept again', await until(() => p.tab.run(appKept), 60_000) && await p.tab.run(() => window.samePage === true), await p.tab.run(async () => ({ same: window.samePage, workers: (await navigator.serviceWorker.getRegistrations()).length, caches: await caches.keys() })));
    // Nobody says that it is gone this time.
    await p.tab.run(async () => { for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); for (const k of await caches.keys()) await caches.delete(k); });
    const kept = await p.keep(mine.id);
    c.check('a course is downloaded where the worker is gone', kept === mine.id, kept);
    p.g.close();
    c.check('…and opens from a cold start without the computer', await p.coldStart(`/project/${mine.id}/study/${mine.topic}`, 'Hermann Ebbinghaus') !== null, await p.tab.run(() => document.body?.innerText.slice(0, 400)).catch((e) => e.message));
    const wrong = p.errors();
    c.check('no error on any screen', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});

scenario('a page that was on its way as the worker took over', async (c) => {
    const g = await gateway(appPort);
    const on = await startTabs(exe, join(scratch, 'on-its-way'));
    let worker, page;
    const held = { '/sw.js': new Promise((ok) => { worker = ok; }), '/settings': new Promise((ok) => { page = ok; }) };
    c.atEnd(async () => { worker(); page(); await on.close(); g.close(); });
    g.rule = ({ path }) => (held[path] ? { hold: held[path] } : 'pass');
    const asked = async (path) => { if (!await until(() => g.log.some((r) => r.path === path), 30_000)) throw new Error(`${path} was not asked for`); };
    const inCharge = () => !!navigator.serviceWorker.controller;
    const first = await on.open(`${g.url}/`), tab = await on.open('about:blank');
    await asked('/sw.js');
    void tab.go(`${g.url}/settings`).catch(() => { });
    await asked('/settings');
    worker();
    c.check('fixture: the worker takes over the page that is open', await until(() => first.run(inCharge), 60_000));
    page();
    c.check('the page that was asked for before has it too', await until(() => tab.run(inCharge).catch(() => false), 20_000), await tab.run(async () => [location.pathname, document.readyState, (await navigator.serviceWorker.getRegistration())?.active?.state]));
    const wrong = [...first.errors, ...tab.errors];
    c.check('no error on any screen', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});

scenario('a code question in the app, without the computer', async (c) => {
    const p = await realPhone(c, 'code');
    // Its home would show the question, and fetch the editor.
    await p.tab.go(`${p.g.url}/settings`);
    const mine = await imported();
    insert('feed_items', { node_id: mine.topic, kind: 'question', seq: 11, status: 'ready', content: JSON.stringify({ uuid: randomUUID(), question: 'Write a function that returns one.', type: 'code', language: 'python', correct_answer: 'def one():\n    return 1', explanation: 'It returns one.' }), meta: JSON.stringify({ partIndex: 1, partCount: 1, questionType: 'code' }) });
    c.check('the course is kept by the built app', await p.keep(mine.id) === mine.id);
    p.g.close();
    await p.opensAt(`/project/${mine.id}/study/${mine.topic}`, 'Hermann Ebbinghaus');
    const editor = () => p.tab.run(async () => { for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) if (/CodeEditor/.test(r.url)) return true; return false; });
    c.check('fixture: its editor is not on this phone', !(await editor()));
    await p.press('Got it, continue');
    const field = () => p.tab.run(() => { const e = document.querySelector('textarea[aria-label="Your code"]'); return e && e.offsetParent && !e.disabled ? e.value : null; });
    c.check('it can be written in a plain field', await until(async () => (await field()) !== null, 15_000), await p.tab.run(() => document.body.innerText.slice(-600)));
    await sleep(1_500);
    await p.tab.run(() => { const e = document.querySelector('textarea[aria-label="Your code"]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(e, 'def one(): return 1'); e.dispatchEvent(new Event('input', { bubbles: true })); });
    await sleep(300);
    c.check('…and keeps what is typed; nothing on the page has gone wrong', (await field()) === 'def one(): return 1' && !(await p.tab.run(onScreen.says, 'Something went wrong')) && !(await p.tab.run(onScreen.says, 'went wrong')), [await field(), await p.tab.run(() => document.body.innerText.slice(-600))]);
});

// The mastery check in the app. What the server holds of one topic's.
const checksOf = (topic) => ({
    evidence: count("SELECT COUNT(*) AS n FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'mastery_check'", topic),
    attempts: count("SELECT COUNT(*) AS n FROM answer_attempts WHERE surface = 'mastery_check' AND subject = ?", `node:${topic}`),
    answers: count("SELECT COUNT(*) AS n FROM answer_log WHERE node_id = ? AND surface = 'mastery_check'", topic),
    status: db.prepare('SELECT status FROM nodes WHERE id = ?').get(topic).status,
});
const RIGHT = 'This one is right';
const closed = (n) => ({ uuid: randomUUID(), question: `Closed question ${n}?`, type: 'multiple_choice', options: ['Not this one', RIGHT, 'Nor this one', 'Nor that one'], correct_answer: RIGHT, explanation: 'It says so.' });
const open = (n) => ({ uuid: randomUUID(), question: `Open question ${n}?`, type: 'short_answer', correct_answer: 'Because of the interval.', explanation: 'It does.' });
const some = (n, make) => Array.from({ length: n }, (_, i) => make(i));
const DIALOG = '[role="dialog"]';
/** A course whose first topic has a lesson, a question, `cards` cards and these questions for its check. */
async function withCheck(questions, cards = 2) {
    const mine = await imported();
    db.prepare('DELETE FROM flashcards WHERE node_id = ? AND id NOT IN (SELECT id FROM flashcards WHERE node_id = ? ORDER BY id LIMIT ?)').run(mine.topic, mine.topic, cards);
    db.prepare('DELETE FROM quizzes WHERE node_id = ?').run(mine.topic);
    // Planned as that one part: with it read, the topic is taught and ends with its check.
    insert('feed_items', { node_id: mine.topic, kind: 'plan', seq: 0, status: 'consumed', content: JSON.stringify({ parts: [{ title: 'Who measured it' }] }), meta: '{}' });
    insert('quizzes', { node_id: mine.topic, title: 'Bank', questions: JSON.stringify(questions) });
    return mine;
}
const dialogText = (p) => p.tab.run(() => (document.querySelector('[role="dialog"]')?.innerText ?? '(no dialog)').replace(/\s+/g, ' '));
const saysThere = (p, words, ms = 15_000) => until(async () => (await dialogText(p)).includes(words), ms);
/** The computer answers again, and the page asks it. */
/** The app has noticed that the computer is gone. Its line says so in other words once the page knows of a course here. */
const isGone = async (p) => { if (!await until(() => p.tab.run(() => !!document.querySelector('[data-connection-line]')), 20_000)) throw new Error('the app did not notice that the computer is gone'); };
const isBack = async (p) => { p.g.rule = UP; await p.tab.run(() => { dispatchEvent(new Event('online')); }); };
/** The check is on the screen: each question answered, the closed ones as `pick` says, the last `but` of them left; how many it answered. */
async function answerAll(p, pick = () => RIGHT, but = 0) {
    const seen = () => p.tab.run(() => /(Closed|Open) question \d+\?/.exec(document.querySelector('[role="dialog"]')?.innerText ?? '')?.[0] ?? null);
    for (let n = 0, last = null; ; n++) {
        if (n > 0 && !await p.tab.run(onScreen.press, 'Next', DIALOG)) return n;
        if (!await until(async () => { const q = await seen(); return q && q !== last; }, 15_000)) return `stuck after ${n}, on ${last}`;
        last = await seen();
        if (but && await p.tab.run((but) => { const m = /Question (\d+) of (\d+)/.exec(document.querySelector('[role="dialog"]').innerText); return m[2] - m[1] < but; }, but)) return n;
        if (last.startsWith('Closed')) await p.press(pick(n), DIALOG);
        else await p.tab.run(() => { const e = document.querySelector('[role="dialog"] textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(e, 'Because of the interval'); e.dispatchEvent(new Event('input', { bubbles: true })); });
        await sleep(80);
    }
}
scenario('a lesson, a review and a mastery check in the app, from a cold start with the computer off', async (c) => {
    const mine = await withCheck(some(8, closed));
    const p = await realPhone(c, 'check');
    c.check('the course is kept by the built app', await p.keep(mine.id) === mine.id);
    p.g.close();
    const ms = await p.coldStart(`/project/${mine.id}/study/${mine.topic}`, 'Hermann Ebbinghaus');
    c.check(`its topic is on the screen (${ms} ms)`, ms !== null, await p.tab.run(() => document.body.innerText.slice(0, 400)));
    const did = await studyTopic(p);
    c.check('its lesson is read, its question answered and its two cards rated', did.lesson && did.question && did.cards === 2, did);
    const ending = () => p.tab.run(() => document.querySelector('[data-topic-end]')?.innerText.trim());
    c.check('the topic ends on its check', await until(async () => await ending() === 'To finish this topic, pass its mastery check, a short test.' || await ending() === 'The mastery check is optional: a short test that shows if you know this topic.', 10_000), await ending());
    await p.press('Take the mastery check');
    c.check('the check asks its eight questions', await answerAll(p, (n) => (n === 0 ? 'Not this one' : RIGHT)) === 8, await dialogText(p));
    await p.press('Submit mastery check', DIALOG);
    c.check('passed, and the screen says that it is kept here and not at the computer yet', await saysThere(p, 'Mastery check passed') && await saysThere(p, 'Saved on this device'), await dialogText(p));
    const waiting = ['check', 'feed', 'feed', 'rating', 'rating'];
    c.check('everything waits on the phone', await until(async () => same(await answersWaiting(p), waiting), 10_000), await answersWaiting(p));
    c.check('nothing of the check is at the computer', same(checksOf(mine.topic), { evidence: 0, attempts: 0, answers: 0, status: 'not_started' }), checksOf(mine.topic));
    await p.press('Continue', DIALOG);
    const line = () => p.tab.run(() => document.querySelector('[data-connection-line]')?.innerText.trim() ?? null);
    c.check('the line counts the question, the two ratings and the eight answers of the check', await until(async () => (await line()) === 'Offline. 11 answers will be sent when your computer can be reached.', 10_000), await line());
    c.check('…and once it is passed, nothing says that it is still to be proven', await until(async () => await ending() === 'Topic completed: your answers prove you know it.', 10_000), await ending());

    const again = await p.coldStart(`/project/${mine.id}/outline/${mine.topic}`, mine.title);
    const status = () => p.tab.run(() => [...document.querySelectorAll('[aria-labelledby~="topic-status-label"]')].map((e) => (e.selectedOptions?.[0]?.textContent ?? e.innerText).trim()));
    c.check(`killed and started again: the topic is completed (${again} ms)`, await until(async () => same(await status(), ['Completed']), 15_000), [await status(), await p.tab.run(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 900))]);
    c.check('…and all of it still waits', same(await answersWaiting(p), waiting), await answersWaiting(p));

    await p.g.back();
    const seen = [];
    await isBack(p);
    c.check('the computer is on: nothing waits any more', await until(async () => { seen.push(...await status()); return (await answersWaiting(p)).length === 0; }), await answersWaiting(p));
    for (let i = 0; i < 15; i++) { seen.push(...await status()); await sleep(100); }
    c.check('the topic stays completed on the screen all the while', seen.length > 0 && seen.every((s) => s === 'Completed'), [...new Set(seen)]);
    const held = checksOf(mine.topic);
    const read = count("SELECT COUNT(*) AS n FROM feed_items WHERE id = ? AND status = 'consumed'", mine.lesson);
    const answered = count("SELECT COUNT(*) AS n FROM answer_log WHERE node_id = ? AND surface = 'feed'", mine.topic);
    const reviews = count('SELECT COUNT(*) AS n FROM review_log WHERE card_id IN (SELECT id FROM flashcards WHERE node_id = ?)', mine.topic);
    const cards = count('SELECT COUNT(DISTINCT card_id) AS n FROM review_log WHERE card_id IN (SELECT id FROM flashcards WHERE node_id = ?)', mine.topic);
    given += 5; heldOnce += (held.evidence === 1 && held.attempts === 1) + (read === 1) + (answered === 1) + (reviews === 2 && cards === 2) * 2;
    c.check('…and the server holds the lesson, the answer, both reviews and the check once, the check with its eight answers', same(held, { evidence: 1, attempts: 1, answers: 8, status: 'completed' }) && read === 1 && answered === 1 && reviews === 2 && cards === 2, { held, read, answered, reviews, cards });
    const wrong = p.errors();
    c.check('no error on any screen', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});

scenario('a mastery check drawn at the computer, and handed in without it', async (c) => {
    const mine = await withCheck([...some(6, closed), ...some(2, open)], 0);
    const p = await realPhone(c, 'drawn');
    await p.keep(mine.id);
    await p.tab.go(`${p.g.url}/project/${mine.id}/study/${mine.topic}`);
    await until(() => p.tab.run(onScreen.says, 'Hermann Ebbinghaus'), 15_000);
    await studyTopic(p);
    await until(async () => checksOf(mine.topic).evidence === 0 && (await answersWaiting(p)).length === 0);
    await p.press('Take the mastery check');
    c.check('all eight questions are asked, those a model marks too', await saysThere(p, 'Question 1 of 8'), await dialogText(p));
    p.g.close();
    const asked = await answerAll(p);
    c.check('with the computer gone in the middle of it, each can be answered', asked === 8, asked);
    c.check('it is said which of them this phone cannot mark', await saysThere(p, '2 of these answers can only be marked on your computer. Submit now and they\'re left out of the score for good, or submit later: your answers are kept on this device.'), await dialogText(p));
    await footFits(c, p, 'Submit mastery check', 'Save for later');
    // At the largest text the dialog itself scrolls: the main button must not be the one below its edge.
    await textAt(p.tab, 160);
    await p.press('Previous', DIALOG);
    // From the top, and pressed where it is: `press` would bring the button into view itself.
    await p.tab.run(() => { const box = document.querySelector('[role="dialog"]'); box.scrollTop = 0; [...box.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Next').click(); });
    await sleep(200);
    const inView = await p.tab.run(() => {
        const box = document.querySelector('[role="dialog"]'), b = box.getBoundingClientRect();
        return [box.scrollTop > 0, ...['Submit mastery check', 'Save for later'].map((words) => { const a = [...box.querySelectorAll('button')].find((x) => x.innerText.trim() === words).getBoundingClientRect(); return a.top >= b.top && a.bottom <= b.bottom; })];
    });
    c.check('at the largest text both ways on are brought into view', same(inView, [true, true, true]), inView);
    // Read again from the top, while the computer comes and goes.
    await p.tab.run(() => { document.querySelector('[role="dialog"]').scrollTop = 0; });
    const waits = (yes) => until(async () => yes === await p.tab.run(() => [...document.querySelectorAll('[role="dialog"] button')].some((b) => b.innerText.trim() === 'Save for later')), 20_000);
    await p.g.back();
    await isBack(p);
    const came = await waits(false);
    p.g.close();
    await p.tab.run(() => { dispatchEvent(new Event('online')); });
    const went = await waits(true);
    await sleep(200);
    const stays = await p.tab.run(() => document.querySelector('[role="dialog"]').scrollTop);
    c.check('…once: with the computer back and gone again, the page stays where it is being read', came && went && stays === 0, [came, went, stays]);
    await textAt(p.tab, 100);
    const shut = await p.press('Save for later', DIALOG) && await until(async () => !await p.tab.run(() => !!document.querySelector('[role="dialog"]')));
    c.check('…and "later" has its button: the check is closed, and nothing of it is handed in', shut && (await answersWaiting(p)).length === 0, shut);
    c.check('…opened again it is as it was', await p.press('Continue the mastery check') && await saysThere(p, '8/8 answered'), await dialogText(p));
    await p.press('Submit mastery check', DIALOG);
    c.check('handed in, it is scored on the six others', await saysThere(p, 'You scored 6/6') && await saysThere(p, 'Saved on this device'), await dialogText(p));
    const said = await dialogText(p);
    c.check('…and the two are said to be the computer\'s to mark, in the result and on their rows, not a model\'s that is out of reach', said.includes('2 answers could not be marked without your computer, so they are left out of the score.') && said.split('This answer could not be marked without your computer, so it is left out of the score.').length === 3 && !/could not be reached/.test(said), said);
    await p.g.back();
    await isBack(p);
    c.check('sent with the dialog open: it says that it is saved', await saysThere(p, 'Saved on your computer'), await dialogText(p));
    const held = checksOf(mine.topic);
    given++; heldOnce += held.evidence === 1 && held.attempts === 1;
    const verdicts = db.prepare("SELECT verdict, COUNT(*) AS n FROM answer_log WHERE node_id = ? AND surface = 'mastery_check' GROUP BY verdict ORDER BY verdict").all(mine.topic);
    c.check('…once, scored on six, with the two others noted as not marked', same(held, { evidence: 1, attempts: 1, answers: 8, status: 'completed' }) && db.prepare('SELECT total FROM mastery_evidence WHERE node_id = ? AND evidence_type = ?').get(mine.topic, 'mastery_check').total === 6 && verdicts.length === 2 && verdicts.some((v) => v.n === 2), [held, verdicts]);
    const wrong = p.errors();
    c.check('no error on any screen', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});

/** In the check: its heading (null), or its button with these words, is on the screen, or the learner can scroll to it. A box with `overflow: hidden` moves for a script alone. */
const inReach = (p, words) => p.tab.run((words) => {
    const box = document.querySelector('[role="dialog"]');
    const it = words === null ? box.querySelector('h2') : [...box.querySelectorAll('button')].find((b) => b.innerText.trim() === words);
    const seen = () => { const a = it.getBoundingClientRect(), b = box.getBoundingClientRect(); return a.top >= Math.max(0, b.top) - 1 && a.bottom <= Math.min(innerHeight, b.bottom) + 1; };
    if (seen()) return true;
    if (!/auto|scroll/.test(getComputedStyle(box).overflowY)) return false;
    it.scrollIntoView({ block: 'nearest' });
    return seen();
}, words);
/** On a phone, upright and on its side, with the usual text and the largest: the check's heading and these buttons are in reach, and its question has room. */
async function footFits(c, p, ...buttons) {
    for (const [name, ...size] of [['a phone', 390, 844], ['a phone on its side', 844, 390]]) for (const text of [100, 160]) {
        await p.tab.size(...size);
        await textAt(p.tab, text);
        await sleep(200);
        const there = [];
        for (const it of [null, ...buttons]) there.push(await inReach(p, it));
        c.check(`${name}, text at ${text}%: the check's heading and ${buttons.map((b) => `"${b}"`).join(' and ')} are in reach`, there.every(Boolean), there);
        const room = await p.tab.run(() => [...document.querySelector('[role="dialog"]').children].find((el) => getComputedStyle(el).overflowY === 'auto').clientHeight);
        c.check('…and the question has room, not a strip of it', room >= 0.39 * size[1] || room >= 220, room);
    }
    await p.tab.size(390, 844);
    await textAt(p.tab, 100);
}
scenario('the last answer of a mastery check is typed at the largest text, with the computer off', async (c) => {
    const mine = await withCheck(some(8, open), 0);
    const p = await realPhone(c, 'typed');
    await p.keep(mine.id);
    await p.tab.size(390, 844);
    await p.tab.go(`${p.g.url}/project/${mine.id}/study/${mine.topic}`);
    await until(() => p.tab.run(onScreen.says, 'Hermann Ebbinghaus'), 15_000);
    await studyTopic(p);
    await until(async () => (await answersWaiting(p)).length === 0);
    await p.press('Take the mastery check');
    await saysThere(p, 'Question 1 of 8');
    p.g.close();
    const before8 = await answerAll(p, undefined, 1);
    c.check('eight are asked, and the last of them is still empty', before8 === 7 && await saysThere(p, '7/8 answered'), [before8, await dialogText(p)]);
    const at = () => p.tab.run(() => { const d = document.querySelector('[role="dialog"]'), a = d.querySelector('textarea').getBoundingClientRect(), b = d.getBoundingClientRect(); return { typed: d.querySelector('textarea').value, scrolls: d.scrollHeight > d.clientHeight + 1, from: Math.round(a.top - b.top) }; });
    await textAt(p.tab, 160); await until(async () => (await at()).scrolls); // It is drawn anew a moment later.
    await p.tab.run(() => { document.querySelector('[role="dialog"]').scrollTop = 0; document.querySelector('[role="dialog"] textarea').focus({ preventScroll: true }); });
    const before = await at();
    await p.tab.run(() => { document.execCommand('insertText', false, 'B'); });
    const kept = await saysThere(p, '8/8 answered') && await saysThere(p, 'Your answers are kept on this device');
    await sleep(200);
    const after = await at();
    c.check('its first letter completes the check, and the box being typed in stays where it is', kept && before.scrolls && after.typed === 'B' && after.from === before.from, { kept, before, after });
    const wrong = p.errors();
    c.check('no error on any screen', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});
scenario('a mastery check begun at the computer, left without it, and handed in on another day', async (c) => {
    const mine = await withCheck([...some(3, closed), ...some(6, open)], 0);
    const p = await realPhone(c, 'begun');
    await p.keep(mine.id);
    await p.tab.size(390, 844);
    await p.tab.go(`${p.g.url}/project/${mine.id}/study/${mine.topic}`);
    await until(() => p.tab.run(onScreen.says, 'Hermann Ebbinghaus'), 15_000);
    await studyTopic(p);
    await until(async () => (await answersWaiting(p)).length === 0);
    await p.press('Take the mastery check');
    c.check('all nine questions are asked', await saysThere(p, 'Question 1 of 9'), await dialogText(p));
    p.g.close();
    const asked = await answerAll(p);
    c.check('the computer goes, and too few are left that this phone can mark: the answers are kept, and it says so', asked === 9 && await saysThere(p, 'Your answers are kept on this device, so you can close this check and submit it later. Only your computer can mark it.'), [asked, await dialogText(p)]);
    await footFits(c, p, 'Save for later');

    // The browser is killed with the check on the screen: nothing more is written.
    p.g.log.length = 0;
    await p.g.back();
    p.g.rule = (r) => (r.path === '/api/ai/check-answer' ? { status: 200, body: '{"correct":true,"explanation":"Fine."}' } : 'pass');
    await p.opensAt(`/project/${mine.id}/study/${mine.topic}`, 'End of topic');
    c.check('started again with the computer on, the end of the topic says that a check is kept', await until(() => p.tab.run(onScreen.says, 'not submitted yet'), 15_000), await p.tab.run(() => document.body.innerText.slice(-600)));
    c.check('…and its button goes on with it', await p.press('Continue the mastery check'), await p.tab.run(() => document.body.innerText.slice(-600)));
    c.check('…which opens as it was left, and says from when the answers are', await saysThere(p, 'not submitted yet') && await saysThere(p, '9/9 answered') && /Your answers from \w+\s\w+, not submitted yet/.test(await dialogText(p)), await dialogText(p));
    await p.press('Submit mastery check', DIALOG);
    c.check('handed in, all nine are marked', await saysThere(p, 'You scored 9/9'), await dialogText(p));
    const held = checksOf(mine.topic);
    given++; heldOnce += held.evidence === 1 && held.attempts === 1;
    c.check('…and the server holds the check once, with its nine answers', same(held, { evidence: 1, attempts: 1, answers: 9, status: 'completed' }), held);
    const left = () => p.tab.run(() => new Promise((ok) => { const r = indexedDB.open('terramentor-checks'); r.onsuccess = () => { const all = r.result.transaction('checks').objectStore('checks').getAll(); all.onsuccess = () => { r.result.close(); ok(all.result.length); }; }; }));
    c.check('…and the phone keeps it no longer', await until(async () => await left() === 0, 5_000), await left());
    const wrong = p.errors();
    c.check('no error on any screen', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});

scenario('a mastery check passed in the app, of a topic that is gone from the computer', async (c) => {
    const mine = await withCheck(some(6, closed), 0);
    const p = await realPhone(c, 'gone');
    await p.keep(mine.id);
    p.g.close();
    await p.opensAt(`/project/${mine.id}/study/${mine.topic}`, 'Hermann Ebbinghaus');
    await studyTopic(p);
    await p.press('Take the mastery check');
    await answerAll(p);
    await p.press('Submit mastery check', DIALOG);
    c.check('passed here, and said to complete the topic', await saysThere(p, 'Mastery check passed') && await saysThere(p, 'This topic is marked completed'), await dialogText(p));
    softDelete('nodes', mine.topic);
    await p.g.back();
    await isBack(p);
    c.check('the computer has no such topic: the result says that it does not count, and why', await saysThere(p, 'Your computer did not save this check, so it does not count. That topic no longer exists.'), await dialogText(p));
    const said = await dialogText(p);
    c.check('…and neither that the topic is completed nor that the check is kept or saved', !/marked completed|Saved on this device|Saved on your computer/.test(said), said);
    await p.press('Continue', DIALOG);
    await until(() => p.tab.run(() => !document.querySelector('[role="dialog"]')), 10_000);
    await sleep(1_000);
    c.check('closed, no card says that the topic is completed', !await p.tab.run(onScreen.says, 'Topic completed'), await p.tab.run(() => document.body.innerText.slice(-600)));
    c.check('nothing of a check was recorded', same(checksOf(mine.topic), { evidence: 0, attempts: 0, answers: 0, status: 'not_started' }), checksOf(mine.topic));
});

/** A check of eight, seven of them right, taken and passed in the app with the computer off: its page, and what the computer has of it changed by `change`. */
async function passedAway(c, name, change) {
    const mine = await withCheck(some(8, closed), 0);
    const p = await realPhone(c, name);
    await p.keep(mine.id);
    p.g.close();
    await p.opensAt(`/project/${mine.id}/study/${mine.topic}`, 'Hermann Ebbinghaus');
    await studyTopic(p);
    await p.press('Take the mastery check');
    await answerAll(p, (n) => (n === 0 ? 'Not this one' : RIGHT));
    await p.press('Submit mastery check', DIALOG);
    c.check('passed here, seven of eight right, and said to complete the topic', await saysThere(p, 'Mastery check passed') && await saysThere(p, 'You scored 7/8') && await saysThere(p, 'This topic is marked completed'), await dialogText(p));
    const asked = await until(() => p.tab.run(() => new Promise((ok) => { const r = indexedDB.open('terramentor-answers'); r.onsuccess = () => { const all = r.result.transaction('answers').objectStore('answers').getAll(); all.onsuccess = () => { r.result.close(); ok(all.result.find((a) => a.kind === 'check')?.body.asked); }; }; })), RESTED_MS);
    if (!asked) throw new Error('the check did not reach the disk');
    change(mine, asked);
    return { mine, p };
}
/** On the computer the check's bank has lost all but `right` of the questions answered right, and the wrong one. */
const fewerLeft = (right) => (mine, asked) => {
    const { id, questions } = db.prepare('SELECT id, questions FROM quizzes WHERE node_id = ?').get(mine.topic);
    const stay = new Set([asked.find((a) => !a.correct), ...asked.filter((a) => a.correct).slice(0, right)].map((a) => a.uuid));
    db.prepare('UPDATE quizzes SET questions = ? WHERE id = ?').run(JSON.stringify(JSON.parse(questions).filter((q) => stay.has(q.uuid))), id);
};
const DIFFERENTLY = 'Your computer\'s result counts';
/** The end card of the topic on the screen says that it is completed. */
const topicDone = (p) => p.tab.run(onScreen.says, 'Topic completed');
const closeDialog = async (p, button) => { await p.press(button, DIALOG); await until(() => p.tab.run(() => !document.querySelector('[role="dialog"]')), 10_000); };

scenario('a mastery check passed in the app that the computer does not pass, with its result on the screen', async (c) => {
    const { mine, p } = await passedAway(c, 'otherwise', fewerLeft(3));
    await p.g.back();
    await isBack(p);
    c.check('the computer has judged it on the four questions it still has: its result is the one shown', await saysThere(p, 'Not yet mastered') && await saysThere(p, 'You scored 3/4 (75%)'), await dialogText(p));
    const said = await dialogText(p);
    c.check('…with why it is another, straight under it, and nothing left of the first', /Not yet mastered\s+This device counted 7 of 8 right\. Your computer's result counts/.test(said) && !/Mastery check passed|marked completed|Saved on this device/.test(said), said);
    const held = checksOf(mine.topic);
    given++; heldOnce += held.evidence === 1 && held.attempts === 1;
    c.check('the computer holds it once, not passed', same(held, { evidence: 1, attempts: 1, answers: 8, status: 'not_started' }) || same(held, { evidence: 1, attempts: 1, answers: 8, status: 'in_progress' }), held);
    await closeDialog(p, 'Close');
    await sleep(1_000);
    c.check('closed, no card says that the topic is completed, and its check can be taken', !await topicDone(p) && await p.tab.run(() => [...document.querySelectorAll('button')].some((b) => b.innerText.trim() === 'Take the mastery check' && b.offsetParent && !b.disabled)), await p.tab.run(() => document.body.innerText.slice(-600)));
    const wrong = p.errors();
    c.check('no error on any screen', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});

for (const [what, name, change, says] of [
    ['does not pass', 'after', fewerLeft(3), 'after all: its questions or the pass mark have changed'],
    ['cannot take for a check', 'less', fewerLeft(2), 'Too few of this topic\'s questions have been checked yet'],
    ['refuses', 'refused', (mine) => softDelete('nodes', mine.topic), "Your progress wasn't saved"],
]) scenario(`a mastery check passed and closed in the app that the computer ${what}`, async (c) => {
    const { mine, p } = await passedAway(c, name, change);
    await closeDialog(p, 'Continue');
    c.check('closed, the topic is completed for now', await until(() => topicDone(p), 10_000), await p.tab.run(() => document.body.innerText.slice(-600)));
    await p.tab.run(() => { globalThis.told = new Set(); new MutationObserver(() => { for (const e of document.querySelectorAll('[data-toast], [role="status"], [role="alert"]')) told.add(e.innerText.replace(/\s+/g, ' ')); }).observe(document.body, { childList: true, subtree: true, characterData: true }); });
    await p.g.back();
    await isBack(p);
    const told = () => p.tab.run(() => [...globalThis.told]);
    c.check('the computer is on: the learner is told', await until(async () => (await told()).some((s) => s.includes(says)), 60_000), await told());
    c.check('…and no card says any more that the topic is completed', await until(async () => !await topicDone(p), 10_000), await p.tab.run(() => document.body.innerText.slice(-600)));
    // It is told before the answer is off this device's disk.
    const settled = name === 'refused' || await until(async () => (await answersWaiting(p)).length === 0, RESTED_MS);
    const held = checksOf(mine.topic);
    c.check('…as the computer has it', settled && held.status !== 'completed' && held.evidence === (name === 'after' ? 1 : 0), [held, await answersWaiting(p)]);
    if (name === 'after') { given++; heldOnce += held.evidence === 1 && held.attempts === 1; }
    const wrong = p.errors();
    c.check('no error on any screen', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});

for (const killed of [false, true]) scenario(`a mastery check passed and closed in the app that the computer passes too${killed ? ', the app killed in between' : ''}`, async (c) => {
    const { mine, p } = await passedAway(c, `agreed-${killed}`, () => { });
    await closeDialog(p, 'Continue');
    if (killed) await p.opensAt(`/project/${mine.id}/study/${mine.topic}`, 'End of topic');
    const ending = () => p.tab.run(() => document.querySelector('[data-topic-end]')?.innerText.trim());
    const DONE = 'Topic completed: your answers prove you know it.';
    c.check('the topic\'s end says that it is proven', await until(async () => await ending() === DONE, 10_000), await ending());
    await p.tab.run(() => {
        globalThis.ends = new Set();
        const look = () => { const end = document.querySelector('[data-topic-end]'); ends.add(end ? end.innerText.trim() : 'no end'); if ([...document.querySelectorAll('button')].some((b) => b.offsetParent && b.innerText.trim() === 'Take the mastery check')) ends.add('the check is offered'); };
        look();
        new MutationObserver(look).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    p.g.log.length = 0;
    await p.g.back();
    await isBack(p);
    c.check('the computer is on: it has the check', await until(async () => (await answersWaiting(p)).length === 0 && checksOf(mine.topic).evidence === 1, RESTED_MS), [await answersWaiting(p), checksOf(mine.topic)]);
    const asked = () => { const sent = p.g.log.findIndex((r) => r.path.endsWith('/mastery/mastery-check') && r.reached); return p.g.log.some((r, i) => i > sent && r.reached && r.path.includes(`/${mine.topic}`)); };
    await until(asked, 5_000);
    await sleep(2_000);
    const ends = await p.tab.run(() => [...globalThis.ends]);
    c.check('…and at no moment did the topic\'s end say anything else, or offer the check again', same(ends, [DONE]), ends);
    const held = checksOf(mine.topic);
    given++; heldOnce += held.evidence === 1 && held.attempts === 1;
    c.check('the computer holds it once, passed', same(held, { evidence: 1, attempts: 1, answers: 8, status: 'completed' }), held);
    const wrong = p.errors();
    c.check('no error on any screen', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});

scenario('a mastery check with questions this phone\'s copy has not', async (c) => {
    const mine = await withCheck(some(5, closed), 0);
    const p = await realPhone(c, 'part');
    await p.keep(mine.id);
    // Written since: the copy is not made again before the connection goes.
    p.g.rule = NO_COPY;
    const { id, questions } = db.prepare('SELECT id, questions FROM quizzes WHERE node_id = ?').get(mine.topic);
    db.prepare('UPDATE quizzes SET questions = ? WHERE id = ?').run(JSON.stringify([...JSON.parse(questions), ...some(5, (n) => closed(n + 5))]), id);
    await p.tab.go(`${p.g.url}/project/${mine.id}/study/${mine.topic}`);
    await until(() => p.tab.run(onScreen.says, 'Hermann Ebbinghaus'), 15_000);
    await studyTopic(p);
    await p.press('Take the mastery check');
    c.check('drawn at the computer: ten questions, five of them written since the download', await saysThere(p, 'Question 1 of 10'), await dialogText(p));
    // Those this phone has are answered right, the others wrong.
    const old = () => p.tab.run(() => Number(/Closed question (\d+)\?/.exec(document.querySelector('[role="dialog"]').innerText)[1]) < 5);
    for (let n = 0; n < 10; n++) {
        if (n > 0) await p.press('Next', DIALOG);
        await saysThere(p, `Question ${n + 1} of 10`);
        await p.press(await old() ? RIGHT : 'Not this one', DIALOG);
        await sleep(80);
    }
    p.g.close();
    await isGone(p);
    await p.press('Submit mastery check', DIALOG);
    c.check('handed in without it: kept, and no result is made up from half of it', await saysThere(p, 'Saved on this device') && await saysThere(p, 'You get the result once your computer has the check') && !/passed|Mastered|You scored/.test(await dialogText(p)), await dialogText(p));
    await p.g.back();
    await isBack(p);
    c.check('the computer is on: its result comes by itself', await saysThere(p, 'Not yet mastered') && await saysThere(p, 'You scored 5/10 (50%)'), await dialogText(p));
    c.check('…and nothing says that there was another', !(await dialogText(p)).includes(DIFFERENTLY), await dialogText(p));
    const held = checksOf(mine.topic);
    given++; heldOnce += held.evidence === 1 && held.attempts === 1;
    c.check('…once', held.evidence === 1 && held.attempts === 1 && held.answers === 10 && held.status !== 'completed', held);
    const wrong = p.errors();
    c.check('no error on any screen', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});

for (const off of [false, true]) scenario(`a mastery check the computer took after this phone\'s copy was made${off ? ', handed in while that was off' : ''}`, async (c) => {
    const mine = await withCheck(some(5, closed), 0);
    const p = await realPhone(c, `taken-${off}`);
    await p.keep(mine.id);
    p.g.rule = NO_COPY;
    const { id, questions } = db.prepare('SELECT id, questions FROM quizzes WHERE node_id = ?').get(mine.topic);
    db.prepare('UPDATE quizzes SET questions = ? WHERE id = ?').run(JSON.stringify([...JSON.parse(questions), ...some(5, (n) => closed(n + 5))]), id);
    await p.tab.go(`${p.g.url}/project/${mine.id}/study/${mine.topic}`);
    await until(() => p.tab.run(onScreen.says, 'Hermann Ebbinghaus'), 15_000);
    await studyTopic(p);
    await p.press('Take the mastery check');
    c.check('ten questions, five of them written since the download', await answerAll(p) === 10, await dialogText(p));
    if (off) { p.g.close(); await isGone(p); }
    await p.press('Submit mastery check', DIALOG);
    if (off) {
        c.check('kept, and no result yet', await saysThere(p, 'You get the result once your computer has the check'), await dialogText(p));
        await p.g.back();
        await isBack(p);
    }
    c.check('all right, says the computer', await saysThere(p, 'Mastery check passed') && await saysThere(p, 'You scored 10/10'), await dialogText(p));
    await closeDialog(p, 'Continue');
    const held = checksOf(mine.topic);
    given++; heldOnce += held.evidence === 1 && held.attempts === 1;
    c.check('the computer has it, and the topic completed', held.evidence === 1 && held.attempts === 1 && held.status === 'completed', held);
    // Killed before the phone has noted that it was sent, it would rightly come back with the check still to send.
    if (!off && !await until(async () => !(await answersWaiting(p)).some((k) => k !== 'study-time'), 15_000)) throw new Error('the phone still holds what the computer has');
    p.g.close();
    // Within the same page the engine goes on that left this check to the computer.
    if (off) {
        await isGone(p);
        await p.press('Dashboard');
        if (!await until(async () => !await p.tab.run(onScreen.says, 'Hermann Ebbinghaus'), 10_000)) throw new Error('the lesson is still on the screen');
        await p.tab.run(() => { history.back(); });
        if (!await until(() => p.tab.run(onScreen.says, 'Hermann Ebbinghaus'), 15_000)) throw new Error('Back did not open the lesson');
    } else await p.opensAt(`/project/${mine.id}/study/${mine.topic}`, 'Hermann Ebbinghaus');
    await sleep(1_000);
    c.check('opened without the computer, the topic is not one to do again', !await p.tab.run(onScreen.says, 'Take the mastery check'), await p.tab.run(() => document.body.innerText.slice(-600)));
    const wrong = p.errors();
    c.check('no error on any screen', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});

scenario('a mastery check this phone has too few questions for, in the app', async (c) => {
    const mine = await withCheck([...some(3, closed), ...some(6, open)], 0);
    const p = await realPhone(c, 'few');
    await p.keep(mine.id);
    p.g.close();
    await p.opensAt(`/project/${mine.id}/study/${mine.topic}`, 'Hermann Ebbinghaus');
    await studyTopic(p);
    await p.press('Take the mastery check');
    c.check('it says that the check needs the computer', await saysThere(p, 'Too few of this topic\'s questions can be marked without your computer, so this check needs it. It loads by itself once your computer can be reached.'), await dialogText(p));
    c.check('…and offers nothing that would fail', await p.tab.run(() => ![...document.querySelectorAll('[role="dialog"] button')].some((b) => /Skip topic|Mark done/.test(b.innerText))), await dialogText(p));
    await p.g.back();
    await isBack(p);
    c.check('the computer is on: the check comes by itself, with all nine questions', await saysThere(p, 'Question 1 of 9'), await dialogText(p));
    c.check('nothing of a check was recorded', same(checksOf(mine.topic), { evidence: 0, attempts: 0, answers: 0, status: 'not_started' }), checksOf(mine.topic));
    const wrong = p.errors();
    c.check('no error on any screen', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});

scenario('a mastery check of today, opened from the day\'s list without the computer', async (c) => {
    const mine = await withCheck(some(5, closed), 0);
    const p = await realPhone(c, 'day');
    await p.keep(mine.id);
    p.g.close();
    await p.opensAt(`/project/${mine.id}/study/${mine.topic}`, 'Hermann Ebbinghaus');
    await studyTopic(p);
    await p.press('Take the mastery check');
    c.check('fixture: passed', await answerAll(p) === 5 && await p.press('Submit mastery check', DIALOG) && await saysThere(p, 'Mastery check passed'), await dialogText(p));
    await p.press('Continue', DIALOG);
    await p.tab.go(`${p.g.url}/`);
    c.check('the day counts what was done', await p.press('done'), await p.tab.run(() => document.body.innerText.slice(0, 600)));
    c.check('its list has the check', await saysThere(p, 'Mastery check'), await dialogText(p));
    const row = () => p.tab.run(() => { const b = [...document.querySelectorAll('[role="dialog"] button')].find((e) => /Mastery check/.test(e.innerText) && !e.closest('[inert]')); b?.click(); return !!b; });
    c.check('…which opens to its answers', await row() && await saysThere(p, '5 of 5 correct') && await saysThere(p, 'Closed question 4?'), await dialogText(p));
    // Sent while it is open: the computer has given it a number of its own.
    p.g.log.length = 0;
    await p.g.back();
    await isBack(p);
    await until(() => checksOf(mine.topic).evidence === 1);
    c.check('sent meanwhile: the list under it is read again from the computer', await until(() => p.g.log.some((r) => r.path.startsWith('/api/today/activity') && r.reached)), p.g.log.map((r) => r.path));
    const [sentAt, readAt] = [p.g.log.findIndex((r) => r.path.endsWith('/mastery/mastery-check') && r.reached), p.g.log.findIndex((r) => r.path.startsWith('/api/today/activity'))];
    c.check('…after the check: it has it', sentAt >= 0 && sentAt < readAt, [sentAt, readAt, p.g.log.map((r) => r.path)]);
    c.check('…and the answers on the screen stay', (await dialogText(p)).includes('5 of 5 correct'), await dialogText(p));
    await p.press('Back to today', DIALOG);
    c.check('back on the list, the check opens by the number it has at the computer', await until(row, 5_000) && await saysThere(p, '5 of 5 correct') && await saysThere(p, 'Closed question 4?') && p.g.log.some((r) => /^\/api\/today\/sittings\/\d{1,9}$/.test(r.path) && r.reached), [await dialogText(p), p.g.log.map((r) => r.path)]);
    const held = checksOf(mine.topic);
    given++; heldOnce += held.evidence === 1 && held.attempts === 1;
    c.check('no number of this phone\'s was asked of the computer', !p.g.log.some((r) => /sittings\/\d{10,}/.test(r.path)), p.g.log.map((r) => r.path));
    const wrong = p.errors();
    c.check('no error on any screen', wrong.length === 0, wrong.slice(0, 3).join(' | '));
}, 'alone');

scenario('a mastery check the computer refuses', async (c) => {
    const g = await c.device();
    const tab = await c.open(g, 'store');
    const mine = course(0), kept = course(0);
    for (const { node } of [mine, kept]) insert('quizzes', { node_id: node, title: 'Bank', questions: JSON.stringify(some(5, closed)) });
    for (const { id } of [mine, kept]) await tab.run(inPage.keep, id);
    await c.off(g, tab);
    const handIn = (project, node, right) => tab.run(async (project, node, right) => {
        const { questions } = await t.api.drawMasteryCheck(node);
        const asked = questions.map((q, i) => ({ quizId: q.quizId, index: q.index, uuid: q.uuid, stem: q.question, correct: i < right }));
        const review = questions.map((q, i) => ({ question: q, answer: i < right ? q.correct_answer : q.options[0], correct: i < right }));
        const id = crypto.randomUUID();
        return { id, ...await t.giveCheck([project, node, right, questions.length, questions, asked, id, review, []], 'Its topic') };
    }, project, node, right);
    const statusOf = async (project, node) => (await tab.run(inPage.read, 'getNodes', project)).got?.find((n) => n.id === node)?.status;
    const fine = await handIn(kept.id, kept.node, 2), no = await handIn(mine.id, mine.node, 5);
    c.check('each is judged here: one passed, one not', no.outcome?.passed === true && no.saved === false && fine.outcome?.passed === false && await statusOf(mine.id, mine.node) === 'completed' && await statusOf(kept.id, kept.node) !== 'completed', [no, fine]);
    // The day's list names the one by a number of this phone's.
    const day = await tab.run(inPage.read, 'getTodayActivity', '');
    const sitting = day.got?.events?.find((e) => e.evidenceId != null && e.nodeId === kept.node)?.evidenceId;
    // The topic has become a section on the computer since: no check is taken of one.
    insert('nodes', { project_id: mine.id, parent_id: mine.node, title: 'Part of it' });
    await tab.run(() => { globalThis.said = []; t.useStore.subscribe((s) => said.push(...s.toasts.map((x) => `${x.type}: ${x.message}`))); });
    await c.back(g, tab, NO_COPY);
    const open = () => tab.run(() => t.allAnswers().map((a) => (a.refused === undefined ? 'waits' : 'refused')));
    c.check('both are answered for, and neither waits', await until(async () => same(await open(), ['refused'])), await open());
    const [a, b] = [checksOf(mine.node), checksOf(kept.node)];
    given++; heldOnce += b.evidence === 1 && b.attempts === 1;
    c.check('the computer holds the one, once, and nothing of the other', b.evidence === 1 && b.attempts === 1 && a.evidence === 0 && a.attempts === 0 && a.status === 'not_started', [a, b]);
    c.check('the learner is told', await tab.run(() => said.includes("error: Your progress wasn't saved")), await tab.run(() => said));
    const opened = await Promise.race([tab.run(inPage.read, 'getSittingReview', sitting), new Promise((ok) => setTimeout(ok, 40_000, { got: null, said: 'no reply in 40 s' }))]);
    c.check('opened by the number it has here, it is this phone\'s to show: the computer has it under another', sitting > 1_000_000_000 && opened.got?.items?.length === 5 && !g.log.some((r) => r.path.endsWith(`/sittings/${sitting}`)), [sitting, opened, sitting == null && [kept.node, day]]);
    g.rule = UP;
    await tab.run(inPage.refresh);
    await c.off(g, tab);
    c.check('…and without the computer the topic is open again on the phone', await statusOf(mine.id, mine.node) === 'not_started', await statusOf(mine.id, mine.node));
}, 'alone');

// ----------------------------------------------------------------------------
// The app on the Home Screen, which keeps every course being studied by itself. It would take the other scenarios' courses too.

/** Runs before the page's own scripts: it was opened by its icon there, four seconds before by its own clock, on a phone that saves data or is full where a scenario says so. */
const fromHome = () => {
    const is = (word) => { try { return localStorage.getItem(`suite.${word}`) !== null; } catch { return false; } };
    Object.defineProperty(navigator, 'standalone', { value: true });
    if (!is('justOpened')) { const now = performance.now.bind(performance); performance.now = () => now() + 4_000; }
    if (is('saveData')) Object.defineProperty(navigator, 'connection', { value: Object.assign(new EventTarget(), { saveData: true }) });
    if (is('tight') && globalThis.StorageManager) StorageManager.prototype.estimate = async () => ({ quota: 1e9, usage: 1e9 - 49 * 1024 * 1024 });
    if (is('firefox')) Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Android 16; Mobile; rv:147.0) Gecko/147.0 Firefox/147.0' });
    // A blank page has none.
    if (globalThis.StorageManager) StorageManager.prototype.persist = async () => { globalThis.askedToLast = (globalThis.askedToLast ?? 0) + 1; return true; };
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...a) { if (this.name === 'copies' && is('full')) throw new DOMException('no room', 'QuotaExceededError'); return put.apply(this, a); };
};
const AUTOMATIC = 'Automatic downloads';
/** What a row of the list there says: not here and none to bring it, to come by itself, on its way, here. */
const ABSENT = ['Not downloaded', 'Download'], WAITS = ['Waiting its turn', 'Stop'], COMING = ['Downloading', 'Stop'], HERE = ['here', 'Remove'];
/** What is said when one is stopped by hand. */
const stoppedSay = (d) => `Download stopped. “\u2068${d.name}\u2069” won't be downloaded automatically.`;
/** How long one that is to stay away gets to come after all. */
const IN_VAIN_MS = 4_000;
/** What a window of the app there is asked, and told. */
const atHome = (p) => Object.assign(p, {
    set: (word, on = true) => p.tab.run((key, on) => { if (on) localStorage.setItem(key, ''); else localStorage.removeItem(key); }, `suite.${word}`, on),
    /** Open the app anew. `settled`: and wait until it has its list of courses, and would have begun with them. */
    go: async (path, settled) => {
        await p.tab.go('about:blank');
        const before = p.g.log.length;
        await p.tab.go(p.g.url + path);
        if (!settled) return;
        await until(() => p.g.log.slice(before).some((r) => r.path === '/api/projects' && r.status === 200), 20_000);
        await until(() => p.tab.run(() => performance.now() > 5_000), 20_000);
        await sleep(IN_VAIN_MS);
    },
    /** So much later by this page's clock: it looks whether there is one to bring, as it does every minute. */
    later: (minutes) => p.tab.run((ms) => { const now = Date.now; Date.now = () => now() + ms; dispatchEvent(new StorageEvent('storage', { key: 'terramentor.courses' })); }, minutes * 60_000),
    /** How often the computer was asked for a copy of this course; without one, of any. */
    asked: (d) => p.g.log.filter((r) => isCopy(r) && (!d || r.path.includes(`/${d.id}/`))).length,
    /** How often one came, and not the word that it is still the same. */
    came: (d) => p.g.log.filter((r) => isCopy(r) && r.path.includes(`/${d.id}/`) && r.status === 200).length,
    held: () => p.tab.run(() => JSON.parse(localStorage.getItem('terramentor.courses') ?? '[]').map((h) => h.id).sort((a, b) => a - b)),
    has: (...ds) => until(async () => same(await p.held(), ds.map((d) => d.id).sort((a, b) => a - b))),
    card: (d) => p.tab.run(onCard.read, d.name),
    /** Settings, at its downloads. Null on any other screen. */
    page: () => p.tab.run(inSettings.page),
    /** Which of these its page of downloads shows on its way. */
    underway: async (...ds) => {
        const rows = (await p.page())?.rows ?? [];
        return ds.find((d) => /Downloading/.test(rows.find((r) => r.name === d.name)?.says));
    },
    /** The rows of the list there, each as `[name, what it says, its button]`: a size as `here`. */
    rows: async () => (await p.page())?.rows.map(({ name, says, buttons }) => [name, says.slice(name.length).replace(/ ?(Stop|Remove|Download)$/, '').trim().replace(/^[0-9.]+ (KB|MB).*/, 'here').replace(/ [0-9]+%$/, ''), ...buttons.map((b) => b.replace(`: ${name}`, ''))]) ?? null,
    /** Do these courses have such a row there, each its own, and no other course one? `say(d)`: what follows its name. */
    lists: (ds, say) => { const all = [...ds].sort((a, b) => a.name.localeCompare(b.name, 'en')).map((d) => [d.name, ...say(d)]); return until(async () => same(await p.rows(), all), 10_000); },
    /** The button with the focus. */
    focused: () => p.tab.run(() => document.activeElement?.getAttribute('aria-label') ?? null),
    toasts: () => p.tab.run(onCard.toasts),
    automatic: () => p.tab.run(inSettings.automatic),
    flip: (to) => until(async () => { const now = await p.automatic(); if (now?.on !== to) await p.tab.run(() => { document.querySelector('[data-subpage="downloads"] [role="switch"]')?.click(); }); return (await p.automatic())?.on === to; }, 10_000),
});
/** The phone. `home`: from now on its page is opened from the Home Screen; `window`: another window of the app there. */
async function homePhone(c, name) {
    const p = atHome(await realPhone(c, name, true));
    await until(() => p.tab.run(() => !!navigator.serviceWorker.controller), 60_000);
    p.home = () => p.tab.first(fromHome);
    p.window = async () => { const tab = await p.open('about:blank'); await tab.first(fromHome); return atHome({ g: p.g, tab }); };
    p.noErrors = (...windows) => { const wrong = [...p.errors(), ...windows.flatMap((w) => w.tab.errors)]; c.check('no error in the page', wrong.length === 0, wrong.slice(0, 3).join(' | ')); };
    return p;
}
const statusOf = (d, status) => db.prepare('UPDATE projects SET status = ? WHERE id = ?').run(status, d.id);

scenario('a course that comes by itself puts no question to the learner', async (c) => {
    const one = bigCourse(), two = bigCourse();
    statusOf(two, 'completed');
    const p = await homePhone(c, 'question');
    const asked = () => p.tab.run(() => globalThis.askedToLast ?? 0);
    await p.set('justOpened');
    await p.set('firefox');
    await p.home();
    await p.go('/projects', true);
    c.check('Firefox would ask whether the site may keep its data: the course is here, and it was not made to ask', await p.has(one) && (await asked()) === 0, [await p.held(), await asked()]);
    await p.set('firefox', false);
    statusOf(two, 'active');
    await p.go('/projects', true);
    c.check('a browser that settles it by itself is asked, once', await p.has(one, two) && (await asked()) === 1, [await p.held(), await asked()]);
    p.noErrors();
}, 'alone');

scenario('the app on the Home Screen has the courses by itself', async (c) => {
    const one = bigCourse(), recent = bigCourse(), done = bigCourse(), made = bigCourse();
    const failed = { id: insert('projects', { name: 'Not made', made_from: 'link' }), name: 'Not made' };
    const stopped = { id: insert('projects', { name: 'Stopped before its first topic', creation_finished: 0 }), name: 'Stopped before its first topic' };
    insert('nodes', { project_id: recent.id, title: 'Known already', status: 'completed', completed_at: new Date().toISOString() });
    statusOf(done, 'completed');
    db.prepare('UPDATE projects SET ai_generating = 1 WHERE id = ?').run(made.id);
    const p = await homePhone(c, 'home');
    await p.go('/settings#downloads', true);
    c.check('a browser tab asks for none, and has no switch for it', p.asked() === 0 && !await p.automatic() && (await p.page())?.text.includes('choose Download'), [p.asked(), await p.automatic(), await p.page()]);

    const rest = later();
    c.atEnd(() => rest.open());
    await p.set('justOpened');
    p.g.rule = (r) => (isCopy(r) ? { of: 2, piece: (i) => i && rest } : 'pass');
    await p.home();
    await p.go('/projects');
    const before = await until(() => p.card(recent));
    c.check('opened from the Home Screen: one is on its way without a press, the one a topic was finished in last, before the others', await until(() => p.asked(recent) === 1) && p.asked() === 1, [p.asked(recent), p.asked()]);
    await sleep(IN_VAIN_MS);
    const during = [await p.card(recent), await p.card(one)];
    c.check('…and no card says a word of it: nothing on the page moves', [before, ...during].every((x) => x.says === null && x.row === null && x.counts) && during[0].high === before.high, [before, during]);
    const began = await p.tab.run(() => performance.getEntriesByType('resource').filter((e) => /study-(engine|sqlite)/.test(e.name)).map((e) => Math.round(e.startTime)));
    c.check('…once the first screen has had the connection to itself', began.length > 0 && Math.min(...began) >= 5_000, began);
    rest.open();
    c.check('every course being studied is here', await p.has(one, recent), await p.held());
    await sleep(IN_VAIN_MS);
    c.check('…not a finished one, nor one that is being written or could not be made', same(await p.held(), [one.id, recent.id]) && p.asked(done) + p.asked(made) + p.asked(failed) + p.asked(stopped) === 0, [await p.held(), p.asked(done), p.asked(made), p.asked(failed), p.asked(stopped)]);
    c.check('…each came once', p.came(one) === 1 && p.came(recent) === 1, [p.came(one), p.came(recent)]);
    const now = await p.card(recent);
    c.check('…no card and no message says it: that is how it should be', now.says === null && (await p.card(one)).says === null && now.high === before.high && !/ownload/.test(await p.tab.run(onCard.toasts)), [before, now, await p.tab.run(onCard.toasts)]);

    await p.go('/settings#downloads');
    c.check('…and Settings lists every course being studied, the one with more being written too', await p.lists([one, recent, made], (d) => (d === made ? ABSENT : HERE)), await p.rows());

    db.prepare('UPDATE projects SET ai_generating = 0 WHERE id = ?').run(made.id);
    statusOf(done, 'active');
    statusOf(one, 'completed');
    await p.go('/projects');
    c.check('made, or taken up again: they come too, and one that is finished stays', await p.has(one, recent, done, made), await p.held());
    p.g.close();
    const ms = await p.coldStart(`/project/${made.id}/outline`, `Topic ${made.name.slice(7)}`, fromHome);
    c.check(`with the computer off it opens (${ms} ms)`, ms !== null, await p.tab.run(() => document.body.innerText.slice(0, 400)));
    p.noErrors();
}, 'alone');

scenario('a course that is not to come by itself', async (c) => {
    const all = [bigCourse(), bigCourse(), bigCourse()], late = bigCourse();
    const NEVER = 'It won\'t be downloaded again automatically.';
    statusOf(late, 'archived');
    const p = await homePhone(c, 'left-out');
    let rest = later();
    c.atEnd(() => rest.open());
    const HALF = (r) => (isCopy(r) ? { of: 2, piece: (i) => i && rest } : 'pass');
    p.g.rule = HALF;
    await p.home();
    await p.go('/projects');
    const stopped = await until(() => all.find((d) => p.asked(d))), others = all.filter((d) => d !== stopped);
    await until(() => p.card(stopped));
    const offered = await p.tab.run(onCard.menu, stopped.name);
    c.check('its menu offers it, as if it were not on its way: nothing on the card says that it is', offered.indexOf('Download') === offered.indexOf('Export') + 1 && !offered.some((x) => /Stop|Remove/.test(x)) && (await p.card(stopped)).says === null, [offered, await p.card(stopped)]);
    await p.press('Download', MENU);
    c.check('pressed: from then on its card shows how far it is, with its Stop', await until(async () => /^Downloading [1-9][0-9]*% Stop$/.test((await p.card(stopped)).row)), await p.card(stopped));
    c.check('…which is as far as it had come: it is not fetched anew', p.asked(stopped) === 1, p.asked(stopped));
    c.check('…and no other card a thing', (await Promise.all(others.map((d) => p.card(d)))).every((x) => x.says === null), await Promise.all(others.map((d) => p.card(d))));
    // As another window says it.
    const says = (record) => p.tab.run((text) => { localStorage.setItem('terramentor.keepAll', text); dispatchEvent(new StorageEvent('storage', { key: 'terramentor.keepAll' })); }, JSON.stringify(record));
    await says({ off: true });
    await sleep(500);
    c.check('…nor does it end when no more are to come by themselves: somebody has asked for it', /^Downloading [1-9][0-9]*% Stop$/.test((await p.card(stopped)).row), await p.card(stopped));
    await says({});
    await p.tab.run(onCard.press, stopped.name, 'Stop');
    c.check('stopped there: it says that it will not come by itself', await until(async () => (await p.toasts()).includes(stoppedSay(stopped))) && (await p.card(stopped)).says === null, [await p.toasts(), await p.card(stopped)]);
    c.check('…and the next one goes on', await until(() => others.some((d) => p.asked(d))), p.asked());
    // The other two are asked for on their way as well: one arrives, and one does not.
    const arrives = others.find((d) => p.asked(d)), fails = others.find((d) => d !== arrives), cut = later();
    c.atEnd(() => cut.open());
    p.g.rule = (r) => (isCopy(r) && r.path.includes(`/${fails.id}/`) ? { status: 500, after: cut } : HALF(r));
    const takeOver = async (d) => { await p.tab.run(onCard.menu, d.name); await p.press('Download', MENU); return until(async () => (await p.card(d)).row?.startsWith('Downloading')); };
    c.check('fixture: one of the others is asked for on its way', await takeOver(arrives), await p.card(arrives));
    rest.open();
    const isHere = `“\u2068${arrives.name}\u2069” is downloaded.`;
    c.check('…it arrives, and that is said, as of any that somebody asked for', await until(async () => (await p.toasts()).includes(isHere)) && p.came(arrives) === 1, [await p.toasts(), p.came(arrives)]);
    c.check('fixture: the last one is asked for on its way', await until(() => p.asked(fails)) && await takeOver(fails) && p.asked(fails) === 1, [p.asked(fails), await p.card(fails)]);
    cut.open();
    c.check('…it does not arrive, and its card says so', await until(async () => (await p.card(fails)).row?.startsWith('Could not download it.')), await p.card(fails));
    p.g.rule = UP;
    await p.tab.run(onCard.press, fails.name, 'Try again');
    c.check('…with the way to try again: both are here', await p.has(...others), await p.held());
    p.g.log.length = 0;
    await p.go('/projects', true);
    c.check('it does not come back by itself, in the app opened anew either', same(await p.held(), others.map((d) => d.id)) && p.asked(stopped) === 0 && (await p.card(stopped)).says === null, [await p.held(), p.asked(stopped)]);
    // Asked for on its card, and the computer cannot give it now.
    p.g.rule = (r) => (isCopy(r) && r.path.includes(`/${stopped.id}/`) ? { status: 500 } : 'pass');
    await p.tab.run(onCard.menu, stopped.name);
    await p.press('Download', MENU);
    c.check('fixture: asked for on its card, it does not arrive, and the card says so', await until(async () => (await p.card(stopped)).row?.startsWith('Could not download it.')), await p.card(stopped));
    p.g.rule = UP;
    await p.go('/projects');
    c.check('…but from then on it is one of those that come by themselves', await p.has(...all), await p.held());

    const [removed, kept] = others;
    await p.tab.run(onCard.menu, removed.name);
    await p.press('Remove download', MENU);
    c.check('one that is removed: it says that it will not come by itself', await saysThere(p, 'Remove this download?') && await saysThere(p, NEVER), await dialogText(p));
    await p.press('Remove', DIALOG);
    c.check('…and is gone', await p.has(stopped, kept), await p.held());
    p.g.log.length = 0;
    await p.go('/projects', true);
    c.check('…for good', !(await p.held()).includes(removed.id) && p.asked(removed) === 0, await p.held());

    await p.go('/settings#downloads');
    c.check('Settings lists it too, with the way to have it after all; not one that is archived', await p.lists(all, (d) => (d === removed ? ABSENT : HERE)), await p.rows());
    c.check('the switch is over the list, and on', await until(async () => (await p.automatic())?.on === true) && (await p.automatic()).says === `${AUTOMATIC} Downloads every active course, except those you stop or remove.`, await p.automatic());
    c.check('…and goes off, and says what that means', await p.flip(false) && (await p.automatic()).says === `${AUTOMATIC} Downloaded courses stay on this device and are kept up to date. No others are downloaded automatically.`, await p.automatic());
    await onRow(p, kept, 'Remove');
    c.check('…where one that is removed would not come anyway: nothing is said of it', await saysThere(p, 'Remove this download?') && !(await dialogText(p)).includes(NEVER), await dialogText(p));
    await p.press('Cancel', DIALOG);
    statusOf(late, 'active');
    db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Renamed', kept.node);
    await p.go('/settings#downloads', true);
    c.check('off: none comes, and it stays off', same(await p.held(), [stopped, kept].map((d) => d.id).sort((a, b) => a - b)) && p.asked(late) === 0 && (await p.automatic()).on === false, [await p.held(), await p.automatic()]);
    c.check('…and those that are here are kept up to date', await until(async () => (await p.tab.run(inPage.onDisk, 'copies')).some((x) => x.text.includes('Renamed'))));
    c.check('…those that are not are listed, each with the way to have it', await p.lists([...all, late], (d) => (d === removed || d === late ? ABSENT : HERE)), await p.rows());
    await onRow(p, late, 'Download');
    c.check('…which brings that one, and no other', await p.has(stopped, kept, late) && p.asked(removed) === 0, [await p.held(), p.asked(removed)]);
    c.check('…its button had the focus: the one in its place has it now', await until(async () => await p.focused() === `Remove: ${late.name}`), await p.focused());
    await onRow(p, late, 'Remove');
    await saysThere(p, 'Remove this download?');
    await p.press('Remove', DIALOG);
    c.check('…removed again: its row says so, and has the focus still', await p.lists([...all, late], (d) => (d === removed || d === late ? ABSENT : HERE)) && await until(async () => await p.focused() === `Download: ${late.name}`), [await p.rows(), await p.focused()]);
    rest = later();
    p.g.rule = HALF;
    c.check('on again', await p.flip(true), await p.automatic());
    // Sooner than the next look, which is every minute.
    const now = await until(() => p.underway(removed, late), 30_000);
    c.check('…they begin at once', !!now, await p.page());
    const next = now === late ? removed : late;
    c.check('…one after another, and the other is seen to wait', await p.lists([...all, late], (d) => (d === now ? COMING : d === next ? WAITS : HERE)), await p.rows());
    await onRow(p, now, 'Stop');
    const said = await until(() => p.tab.run(onCard.hold, 'Undo'));
    c.check('stopped there: the next one goes on, and that one stays in its place, to be had after all', await p.lists([...all, late], (d) => (d === next ? COMING : d === now ? ABSENT : HERE)), await p.rows());
    c.check('…it says that it will not come by itself, and the focus is on the button in its place', said && (await p.toasts()).includes(stoppedSay(now)) && await p.focused() === `Download: ${now.name}`, [await p.toasts(), await p.focused()]);
    const leftOut = () => p.tab.run(() => JSON.parse(localStorage.getItem('terramentor.keepAll')).not?.length ?? 0);
    c.check('…and that one is left out from now on', await leftOut() === 1, await leftOut());
    const wide = (await p.page()).rows.map((r) => r.wide);
    c.check('Stop, Remove and Download are equally wide', new Set(wide).size === 1 && wide[0] > 0, wide);
    // Beside the names on a phone, or ten courses are three screens; and never at the cost of a name's long word.
    const places = {};
    for (const [width, scale] of [[360, 100], [375, 100], [390, 100], [402, 100], [430, 100], [390, 160]]) {
        await p.tab.size(width, 844);
        places[`${width} ${scale}%`] = await runAt(p.tab, scale, inSettings.places);
    }
    c.check('on a phone the buttons are beside the names, and at a larger text size under them', places['390 100%'].beside === true && places['390 160%'].beside === false, places);
    c.check('…all of them alike, and a name beside one has 10.75rem at least', Object.values(places).every((x) => x.beside === false || (x.beside === true && x.narrowest >= 10.7 * 16)), places);
    // The message is still there, with its Undo.
    const undo = async (scale, words) => runAt(p.tab, scale, onCard.action, 'Undo', words);
    const plain = await undo(100), large = await undo(160), short = await undo(100, 'Gone.');
    c.check('the message has its Undo beside it, a short one too', [plain, short].every((x) => x && x.button.left >= x.words.right && x.button.top < x.words.bottom), [plain, short]);
    c.check('…and under it at a larger text size, not one letter a line', !!large && large.button.top >= large.words.bottom && large.words.right - large.words.left >= 7 * 16 * 1.6 * 0.9, large);
    await p.tab.run(() => { const undo = [...document.querySelectorAll('[role="status"] button')].find((b) => b.innerText.trim() === 'Undo'); undo?.focus(); undo?.click(); });
    c.check('…Undo in that message takes it back: it waits for its turn', await p.lists([...all, late], (d) => (d === next ? COMING : d === now ? WAITS : HERE)) && await leftOut() === 0, [await p.rows(), await leftOut()]);
    c.check('…and the focus is on its row again, not at the start of the page', await p.focused() === `Stop: ${now.name}`, await p.focused());
    c.check('off meanwhile: the one on its way is stopped, and the one taken back is not one asked for', await p.flip(false) && await p.lists([...all, late], (d) => (d === now || d === next ? ABSENT : HERE)), await p.rows());
    rest.open();
    await sleep(IN_VAIN_MS);
    c.check('…and none follows it', (await p.held()).length === 2, await p.held());
    await onRow(p, kept, 'Remove');
    await saysThere(p, 'Remove this download?');
    await p.press('Remove', DIALOG);
    await p.has(stopped);
    p.g.rule = UP;
    await p.flip(true);
    c.check('on: every course being studied is here, the one that was removed too', await p.has(...all, late), await p.held());
    p.noErrors();
}, 'alone');

scenario('two windows of the app on the Home Screen', async (c) => {
    const one = bigCourse(), two = bigCourse();
    const p = await homePhone(c, 'windows');
    let rest = later();
    c.atEnd(() => rest.open());
    p.g.rule = (r) => (isCopy(r) ? { of: 2, piece: (i) => i && rest } : 'pass');
    await p.home();
    await p.go('/settings#downloads');
    const first = await until(() => p.underway(one, two));
    const q = await p.window();
    await q.go('/settings#downloads', true);
    c.check('one window brings them, and the other none', !!first && await q.lists([one, two], () => WAITS), await q.rows());
    c.check('the switch goes off there: the one on its way here is stopped', await q.flip(false) && await p.lists([one, two], () => ABSENT), await p.rows());
    rest.open();
    await sleep(IN_VAIN_MS);
    c.check('…for good', (await p.held()).length === 0, await p.held());

    // Now the other window brings them, and it is this one that is told something about it.
    await p.tab.go('about:blank');
    rest = later();
    p.g.log.length = 0;
    await q.flip(true);
    const it = await until(() => q.underway(one, two)), other = it === one ? two : one;
    await p.go('/settings#downloads');
    c.check('this one shows each as one that waits', await p.lists([one, two], () => WAITS), await p.rows());
    await onRow(p, it, 'Stop');
    c.check('stopped here: the other window goes on with the next', await until(async () => await q.underway(one, two) === other), await q.page());
    c.check('…and shows that the one that was stopped does not wait', await q.lists([one, two], (d) => (d === it ? ABSENT : COMING)), await q.rows());
    rest.open();
    c.check('…which comes, once', await p.has(other) && p.came(other) === 1, [await p.held(), p.came(other)]);
    await sleep(IN_VAIN_MS);
    c.check('…and the one that was stopped does not', same(await p.held(), [other.id]), await p.held());
    p.noErrors(q);
}, 'alone');

scenario('a phone on which the courses cannot come by themselves', async (c) => {
    const one = bigCourse(), two = bigCourse(), three = bigCourse();
    statusOf(three, 'archived');
    const p = await homePhone(c, 'cannot');
    const FULL = 'Not enough space on this device. Free some space.', FULL_OF_THESE = 'Not enough space on this device. Remove a download or free some space.';
    const wordless = async () => { const both = [await p.card(one), await p.card(two)]; return both.every((x) => x.row === null && x.says === null); };
    /** The one line over the cards. */
    const line = () => p.tab.run(() => document.querySelector('[data-no-room="true"]')?.innerText.replace(/\s+/g, ' ').trim() ?? null);
    const NOT_ALL = 'Not enough space on this device to download every course. Downloads';
    await p.set('saveData');
    await p.home();
    const known = later();
    c.atEnd(() => known.open());
    p.g.rule = (r) => (r.path === '/api/projects' ? { reply: known } : 'pass');
    await p.go('/settings#downloads');
    c.check('before it knows which courses there are, it does not say that there are none', await until(async () => await p.automatic()) && !(await p.page()).text.includes('Nothing downloaded'), await p.page());
    known.open();
    p.g.rule = UP;
    await p.go('/settings#downloads', true);
    c.check('it saves data: none is asked for, and the switch says why', p.asked() === 0 && (await p.automatic())?.says === `${AUTOMATIC} Paused while Data Saver is on.` && (await p.automatic()).on, [p.asked(), await p.automatic()]);
    c.check('…each course is listed, with the way to have it all the same', await p.lists([one, two], () => ABSENT), await p.rows());
    await p.go('/projects');
    c.check('…and over the cards nothing is said of it, nor on them', await until(() => p.card(one)) && await wordless() && await line() === null, [await p.card(one), await p.card(two), await line()]);
    await p.go('/settings#downloads');
    await onRow(p, two, 'Download');
    c.check('…which brings that one alone', await p.has(two) && p.asked(one) === 0, [await p.held(), p.asked(one)]);
    await onRow(p, two, 'Remove');
    await saysThere(p, 'Remove this download?');
    await p.press('Remove', DIALOG);
    await p.has();
    await p.tab.run(() => localStorage.removeItem('terramentor.keepAll'));
    p.g.log.length = 0;
    await p.set('saveData', false);

    p.g.rule = (r) => (isCopy(r) ? { status: 200, body: JSON.stringify({ version: COPY_VERSION + 1, course: { id: one.id, uuid: 'x', name: one.name } }) } : 'pass');
    await p.go('/projects');
    await until(() => p.asked() > 0);
    await sleep(IN_VAIN_MS);
    c.check('copies only a newer build can read: one is asked for, and no more', p.asked() === 1 && (await p.held()).length === 0, p.asked());
    c.check('…and the page says nothing of it: the app brings itself up to date', await wordless() && await line() === null, [await p.card(one), await p.card(two), await line()]);
    await p.go('/settings#downloads');
    c.check('…but Settings says what to do about it', await until(async () => (await p.page())?.text.startsWith(`${AUTOMATIC} Downloads need the latest version of the app. Reload to get it. Reload`)), await p.page());
    c.check('…once: the courses under it have no button that would fail', await p.lists([one, two], () => ['Not downloaded']), await p.rows());

    p.g.rule = UP;
    p.g.log.length = 0;
    await p.set('tight');
    await p.go('/projects', true);
    c.check('little room, as the browser counts it: none is asked for, and that is said', p.asked() === 0 && await line() === NOT_ALL, [p.asked(), await line()]);
    // A filled database is there: it goes when an answer needs the room, so it counts as room.
    await p.tab.run(inPage.setDisk, 'state', { name: 'filledFrom', of: '', size: 2 * 1024 * 1024 }, true);
    await p.tab.run(() => localStorage.removeItem('terramentor.keepAll'));
    await p.set('full');
    await p.go('/projects');
    const before = await until(() => p.tab.run(() => { globalThis.region = document.querySelector('[data-no-room] [role="status"]'); return globalThis.region && [globalThis.region.innerText, globalThis.region.parentElement.offsetHeight]; }));
    await until(() => p.asked() > 0);
    await sleep(IN_VAIN_MS);
    c.check('no room: tried once, and that is said once, over the cards, and on none of them', p.asked() === 1 && await line() === NOT_ALL && await wordless(), [p.asked(), await line(), await p.card(one), await p.card(two)]);
    await p.set('tight', false);
    const region = await p.tab.run(() => [globalThis.region?.isConnected, globalThis.region?.innerText.trim()]);
    c.check('…in a place that was there before, empty and without height, as a live region has to be', same(before, ['', 0]) && same(region, [true, 'Not enough space on this device to download every course.']), [before, region]);
    const beside = [];
    for (const [width, height] of [[390, 844], [1280, 800]]) {
        await p.tab.size(width, height);
        beside.push(await p.tab.run(() => { const [text, button] = ['[role="status"]', 'button'].map((x) => document.querySelector(`[data-no-room] ${x}`).getBoundingClientRect()); return { beside: button.left >= text.right && button.top < text.bottom, toTheEdge: Math.round(innerWidth - button.right), lines: Math.round(text.height / 20) }; }));
    }
    c.check('…with its button beside it, on a phone at the edge of the cards', beside.every((x) => x.beside) && beside[0].toTheEdge === 16 && beside[1].lines === 1, beside);
    await p.press('Downloads', '[data-no-room="true"]');
    c.check('…with the way to where something can be done about it', await until(async () => (await p.page())?.text.includes(FULL)), await p.tab.run(() => location.href));
    await p.go('/settings#downloads', true);
    const page = await until(() => p.page());
    c.check('…and Settings says what to do about it, once', page?.text.includes(FULL) && page.text.includes('Try again') && (await p.automatic()).on && (await p.automatic()).says === AUTOMATIC && await p.lists([one, two], () => ['Not downloaded']), [page, await p.rows()]);
    await p.later(23 * 60);
    await sleep(IN_VAIN_MS);
    c.check('…nor is it tried again when the app is opened anew, nor on the same day', p.asked() === 1, p.asked());
    await p.later(2 * 60);
    c.check('a day later it is tried once more', await until(() => p.asked() === 2) && await until(async () => (await p.page()).text.includes(FULL)), [p.asked(), await p.page()]);

    // One of them does not come at all.
    let broken = true;
    p.g.rule = (r) => (isCopy(r) && broken && r.path.includes(`/${one.id}/`) ? { status: 500 } : 'pass');
    await p.set('full', false);
    p.g.log.length = 0;
    await p.tab.run(() => { [...document.querySelectorAll('[data-subpage="downloads"] button')].find((b) => b.innerText.includes('Try again')).focus(); });
    await p.press('Try again', '[data-subpage="downloads"]');
    c.check('there is room now: tried again, and the other one is here', await p.has(two), await p.held());
    c.check('…and the focus of its button is still on the page', (await p.page()).focus, await p.tab.run(() => document.activeElement?.outerHTML.slice(0, 200)));
    await until(() => p.asked(one) > 0);
    await sleep(IN_VAIN_MS);
    c.check('…the one that did not come is left for later: not here, with the way to try it now, and no alarm', p.asked(one) === 1 && await p.lists([one, two], (d) => (d === one ? ABSENT : HERE)) && !/Could not|Not enough space/.test((await p.page()).text), [p.asked(one), await p.rows()]);
    await p.later(11);
    c.check('…which is ten minutes', await until(() => p.asked(one) === 2), p.asked(one));
    broken = false;
    p.g.close();
    await isGone(p);
    const greyed = () => p.tab.run(() => [...document.querySelectorAll('[data-subpage="downloads"] li button')].filter((b) => b.disabled).map((b) => b.getAttribute('aria-label')));
    c.check('…without the computer it can only be waited for', await until(async () => same(await greyed(), [`Download: ${one.name}`])) && await p.lists([one, two], (d) => (d === one ? ABSENT : HERE)), [await greyed(), await p.rows()]);
    await p.g.back();
    await isBack(p);
    c.check('…or when the computer is back: it comes', await p.has(one, two), await p.held());

    statusOf(three, 'active');
    await p.set('full');
    await p.go('/settings#downloads', true);
    c.check('no room for a third: one of those here can go', (await p.page()).text.includes(FULL_OF_THESE) && p.asked(three) === 1, [p.asked(three), await p.page()]);
    await p.go('/projects');
    c.check('…and it is said over the cards again', await until(async () => await line() === NOT_ALL), await line());
    p.g.close();
    await isGone(p);
    c.check('…but not without the computer: there the card of the one that is not here says so, and nothing can be done', await until(async () => (await line()) === null && (await p.card(three))?.says === 'Not downloaded'), [await line(), await p.card(three)]);
    await p.g.back();
    await isBack(p);
    statusOf(three, 'archived');
    await p.go('/projects');
    await until(() => p.card(one));
    c.check('…nor where all that are being studied are here', await line() === null && await p.has(one, two), [await line(), await p.held()]);
    statusOf(three, 'active');
    const { uuid } = db.prepare('SELECT uuid FROM projects WHERE id = ?').get(three.id);
    const leftOut = (not) => p.tab.run((u) => { const r = JSON.parse(localStorage.getItem('terramentor.keepAll')); if (u) r.not = [u]; else delete r.not; localStorage.setItem('terramentor.keepAll', JSON.stringify(r)); return !!r.full; }, not);
    const stillFull = await leftOut(uuid);
    await p.go('/projects', true);
    await until(() => p.card(three));
    c.check('…nor where the only one that is not here was taken off by hand', stillFull && await line() === null, [stillFull, await line()]);
    await leftOut(null);
    await p.go('/settings#downloads');
    await p.lists([one, two, three], (d) => (d === three ? ['Not downloaded'] : HERE));
    await p.set('full', false);
    await onRow(p, two, 'Remove');
    await saysThere(p, 'Remove this download?');
    await p.press('Remove', DIALOG);
    c.check('one is removed to make room: the third comes at once', await p.has(one, three), await p.held());
    p.g.close();
    await p.go('/settings#downloads');
    c.check('started without the computer, the app lists the one that is not here all the same', await p.lists([one, two, three], (d) => (d === two ? ABSENT : HERE)) && same(await greyed(), [`Download: ${two.name}`]), [await p.rows(), await greyed()]);
    await onRow(p, one, 'Remove');
    await saysThere(p, 'Remove this download?');
    await p.press('Remove', DIALOG);
    const oneHere = () => p.lists([one, two, three], (d) => (d === three ? HERE : ABSENT));
    c.check('…one removed now cannot be had again yet: the focus of its button is still on the page', await oneHere() && await until(async () => (await p.page()).focus), [await p.rows(), await p.tab.run(() => document.activeElement?.outerHTML.slice(0, 200))]);
    const list = later();
    c.atEnd(() => list.open());
    p.g.rule = (r) => (r.path === '/api/projects' ? { reply: list } : 'pass');
    await p.g.back();
    await p.tab.run(() => { dispatchEvent(new Event('online')); });
    c.check('the computer is back, and has not said yet which courses there are: all are still listed', await until(() => p.tab.run(() => !document.querySelector('[data-connection-line]'))) && await oneHere() && (await greyed()).includes(`Download: ${two.name}`), [await p.rows(), await greyed()]);
    list.open();
    c.check('…once it has, each can be had', await until(async () => !(await greyed()).length) && await oneHere(), [await p.rows(), await greyed()]);
    p.noErrors();
}, 'alone');

scenario('signed out, the courses do not come by themselves', async (c) => {
    const one = bigCourse(), two = bigCourse();
    const p = await homePhone(c, 'locked');
    let inside = false;
    const rest = later();
    c.atEnd(() => rest.open());
    p.g.rule = (r) => (r.path === '/api/auth/status' ? { status: 200, body: JSON.stringify({ enabled: true, authenticated: inside }) }
        : !inside && r.path.startsWith('/api/') && r.path !== '/api/build' ? { status: 401, body: '{"error":"Sign in","authRequired":true}' } : halfOf(two, rest)(r));
    await p.home();
    await p.go('/projects');
    c.check('fixture: the app asks for the password', await until(() => p.tab.run(() => !!document.querySelector('input[type="password"]'))), await p.tab.run(() => document.body.innerText.slice(0, 200)));
    await until(() => p.tab.run(() => performance.now() > 5_000), 20_000);
    await sleep(IN_VAIN_MS);
    c.check('none is asked for', p.asked() === 0, p.asked());
    inside = true;
    await p.go('/projects');
    const busy = () => p.tab.run(async () => (await navigator.locks.query()).held.some((l) => l.name === 'terramentor-courses'));
    c.check('signed in: they come', await until(() => p.asked(two) === 1) && await busy(), p.asked());
    // The rest of it does not come: nothing but a stop ends the download, and what leaves the device waits for that end.
    inside = false;
    await p.press('Settings');
    c.check('signed out, as the computer says: the one on its way is stopped', await until(async () => !await busy(), 10_000), await p.tab.run(() => localStorage.getItem('terramentor.coursesClosed')));
    inside = true;
    await p.go('/projects');
    // At once, or at a later look: a page that finds the turn taken, or gets no word from its worker, waits for that.
    const twice = () => until(() => p.asked(two) === 2);
    c.check('signed in again: it is asked for again', await twice() || (await p.later(11), await twice()), p.asked(two));
    const other = await p.window();
    await other.go('/settings');
    await other.tab.run(`((source) => { (0, eval)(source); void t.forgetCourses(); })`, `${keeper};globalThis.t = t;`);
    inside = false;
    const left = async () => [await p.held(), await p.tab.run(inPage.caches), (await p.tab.run(inPage.onDisk, 'copies')).length];
    const none = async () => { const [held, files, copies] = await left(); return !held.length && !files['terramentor-offline'] && copies === 0; };
    c.check('signed out in another window: nothing is left of any', await until(none, 10_000), await left());
    rest.open();
    const asked = p.asked();
    // It would ask for each of them again now.
    await p.later(11);
    await sleep(IN_VAIN_MS);
    c.check('…and none comes after it', await none() && p.asked() === asked, [await left(), asked, p.asked()]);
    p.noErrors();
}, 'alone');

scenario('an answer given while the courses come by themselves', async (c) => {
    const mine = await imported(), other = bigCourse();
    insert('nodes', { project_id: mine.id, title: 'Known already', status: 'completed', completed_at: new Date().toISOString() });
    // Written once in the life of a library, into what every course is studied by.
    db.prepare("INSERT INTO settings (key, value) VALUES ('first_lesson_read_at', ?) ON CONFLICT(key) DO NOTHING").run(new Date().toISOString());
    const p = await homePhone(c, 'meanwhile');
    const tagOf = async (d) => (await fetch(`http://127.0.0.1:${appPort}/api/projects/${d.id}/offline`)).headers.get('etag');
    const before = [await tagOf(mine), await tagOf(other)];
    const rest = later();
    c.atEnd(() => rest.open());
    p.g.rule = (r) => (isCopy(r) ? { reply: rest } : 'pass');
    await p.home();
    await p.go(`/project/${mine.id}/study/${mine.topic}`);
    await until(() => p.tab.run(onScreen.says, 'Hermann Ebbinghaus'));
    c.check('fixture: the copy is made, without the answers, and has not arrived', await until(() => p.g.log.some((r) => isCopy(r) && r.outcome !== undefined)), p.g.log.filter(isCopy));
    const did = await studyTopic(p);
    c.check('fixture: a lesson, a question and three cards, with its copy on the way', did.lesson && did.question && did.cards === 3 && p.asked() === 1 && p.asked(mine) === 1, [did, p.asked()]);
    c.check('fixture: the computer has them', await until(async () => !(await answersWaiting(p)).some((k) => k !== 'study-time')), await answersWaiting(p));
    rest.open();
    c.check('both courses are here', await p.has(mine, other), await p.held());
    const tags = [await tagOf(mine), await tagOf(other)];
    c.check('what is answered in one course makes no other one be fetched again', tags[0] !== before[0] && tags[1] === before[1], [before, tags]);
    p.g.close();
    c.check('with the computer off, the phone counts those three cards', await p.coldStart(`/project/${mine.id}/dashboard`, 'Study 7 cards', fromHome) !== null, await p.tab.run(() => document.body.innerText.slice(0, 600)));
    await p.g.back();
    await isBack(p);
    const inTheLibrary = () => Math.min(1, count("SELECT COUNT(*) AS n FROM feed_items WHERE id = ? AND status = 'consumed'", mine.lesson)) + Math.min(1, count("SELECT COUNT(*) AS n FROM answer_log WHERE node_id = ? AND surface = 'feed'", mine.topic))
        + count('SELECT COUNT(*) AS n FROM review_log WHERE card_id IN (SELECT id FROM flashcards WHERE node_id IN (SELECT id FROM nodes WHERE project_id = ?))', mine.id);
    await sleep(1_000);
    c.check('…and the computer holds all five, each once', inTheLibrary() === 5, inTheLibrary());
    given += 5; heldOnce += inTheLibrary();
    p.noErrors();
}, 'alone');

/** One that needs a library to itself: this suite again, for it alone. */
const elsewhere = ({ title }) => new Promise((ok) => {
    let said = '';
    const run = spawn(process.execPath, [fileURLToPath(import.meta.url), '--alone', '--only', title, '--browser', exe, ...(verbose ? ['--verbose'] : [])], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    run.stdout.setEncoding('utf8').on('data', (text) => { said += text; });
    run.once('close', (code) => {
        const [, all, once, , good, bad] = /\nAnswers given: (\d+)\. Held by the server exactly once: (\d+)\.\n(PASS|FAIL): (\d+) passed, (\d+) failed\s*$/.exec(said) ?? [0, 0, 0, '', 0, 1];
        given += +all; heldOnce += +once; pass += +good; fail += +bad || (code || !+good ? 1 : 0);
        ok(console.log(+good ? said.slice(0, said.lastIndexOf('\nAnswers given')).trimEnd() : `\n--- ${title} ---\n${said}\n  FAIL  it did not end by itself`));
    });
});
// A few at once, for most of each is waiting for a timer. On four processors three are as fast as five,
// and each takes a third less of its time. The longest have a library of their own: they begin.
const queue = [...scenarios.filter((s) => s.alone), ...scenarios.filter((s) => !s.alone).reverse()];
await Promise.all(Array.from({ length: Number(argOf('--jobs') ?? (availableParallelism() > 4 ? 5 : 3)) }, async () => { while (queue.length) { const one = queue.shift(); await (one.alone && scenarios.length > 1 ? elsewhere : play)(one); } }));

await browser.close();
app.closeAllConnections();
app.close();
db.close();
try { rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* the browser may still hold its profile */ }

console.log(`\nAnswers given: ${given}. Held by the server exactly once: ${heldOnce}.`);
console.log(`${fail ? 'FAIL' : 'PASS'}: ${pass} passed, ${fail} failed`);
process.exit(fail || given !== heldOnce || !scenarios.length ? 1 : 0);
