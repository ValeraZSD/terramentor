#!/usr/bin/env node
/**
 * tools/downloaded-course-gates.mjs — a course kept on a phone opens when the computer is off, and what was answered in it reaches the library once.
 *
 * Run:  node tools/downloaded-course-gates.mjs [--only WORDS] [--browser PATH] [--verbose]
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

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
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
const { COPY_VERSION } = await import(B + 'offlineCopy.js');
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
/** `dev`: as in development, where no service worker keeps the app: this suite's page has none to ask. */
const bundle = async (contents, dev) => (await build({
    stdin: { contents, resolveDir: ROOT, loader: 'ts' },
    bundle: true, write: false, format: 'iife', globalName: 't', platform: 'browser', logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': `${dev}`, 'import.meta.env.PROD': `${!dev}` },
    loader: { '.css': 'empty', '.svg': 'dataurl', '.woff2': 'empty', '.woff': 'empty', '.ttf': 'empty', '.png': 'empty' },
})).outputFiles[0].text;
const modules = `
    import './src/offline/deviceReplies';
    export * from './src/offline/courses';
    export { askDevice, deviceTake } from './src/offline/engineClient';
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
const keeper = await bundle(`export { downloadCourse } from './src/offline/courses';`, false);

/** Runs before the page's own script: what is wrong with this phone (`?room=none`), that this page is the kept one (`?copy`), and what its first screen asks as it opens (`?project=`, `?due=`). */
function phone() {
    const q = new URLSearchParams(location.search);
    if (q.has('copy')) document.head.append(Object.assign(document.createElement('meta'), { name: 'from-copy' }));
    addEventListener('DOMContentLoaded', () => {
        if (q.has('project')) globalThis.first = t.useStore.getState().openProject(Number(q.get('project')));
        if (q.has('due')) globalThis.first = t.api.getDueFlashcards(Number(q.get('due')));
    });
    if (q.get('room') === 'none') {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...a) { if (this.name === 'copies') throw new DOMException('no room', 'QuotaExceededError'); return put.apply(this, a); };
    }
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
/** The computer is there, and no newer copy of a course comes from it. */
const NO_COPY = (r) => (isCopy(r) ? 'cut' : 'pass');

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
/** `alone`: its phone has to hold every course being studied, so it is played after the rest, with theirs put away. */
const scenario = (title, run, alone) => { if (!only || title.toLowerCase().includes(only)) scenarios.push({ title, run, alone }); };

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

scenario('an engine whose file does not come', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const mine = course();
    await tab.run(inPage.keep, mine.id);
    // The browser cleared it, and the computer it would come from is silent.
    g.files[Object.keys(FILES)[1]] = [() => { }];
    await c.off(g, tab);
    const r = await tab.run(inPage.read, 'getNodes', mine.id);
    c.check(`a read is told so, and does not wait for ever (${(r.ms / 1000).toFixed(1)} s)`, r.unreached === true && r.ms < 15_000, r);
});

scenario('an engine that does not start, and one that did not', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const mine = course();
    await tab.run(inPage.keep, mine.id);
    const file = Object.keys(FILES)[1];
    let bad = 1;
    // What comes in its place is not it, after a while.
    g.files[file] = [(res) => setTimeout(() => { res.writeHead(200, { 'content-type': 'application/wasm' }); res.end(bad-- > 0 ? 'not it' : built.wasm); }, 700)];
    g.rule = GONE;
    const three = await tab.run((id) => Promise.all(['getNodes', 'getProject', 'getDueFlashcards'].map((name) => t.api[name](id).then(() => 'got', (e) => e.message))), mine.id);
    c.check('it failed once, and the next start is there for all of a screen that waits', same(three, ['got', 'got', 'got']) && bad === -1, [three, bad]);
    // Twice, so it is not tried again with these courses.
    await c.back(g, tab);
    await tab.go(`${g.url}/`);
    await tab.run(() => t.answersRead);
    bad = Infinity;
    await c.off(g, tab);
    for (let i = 0; i < 2; i++) await tab.run(inPage.read, 'getNodes', mine.id);
    bad = 0;
    const still = await tab.run(inPage.read, 'getNodes', mine.id);
    c.check('fixture: it failed twice, and is given up', still.unreached === true && bad === 0, [still, bad]);
    await c.back(g, tab);
    await c.off(g, tab);
    const r = await tab.run(inPage.read, 'getNodes', mine.id);
    c.check('the computer was back in between: it is tried again, and is there', r.got?.length === 1, r);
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

scenario('signed out', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const mine = course();
    await tab.run(inPage.keep, mine.id);
    await tab.run(() => t.closeCourses(true));
    await c.off(g, tab);
    c.check('what is kept stays shut', (await tab.run(inPage.read, 'getNodes', mine.id)).unreached === true);
    await tab.run(() => t.closeCourses(false));
    c.check('signed in again: it opens', (await tab.run(inPage.read, 'getNodes', mine.id)).got?.length === 1);
    await tab.run(() => t.forgetCourses());
    c.check('signed out on purpose: it is gone', same([await tab.run(inPage.held), await tab.run(inPage.caches)], [[], {}]));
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
        const all = [...document.querySelectorAll(within)].flatMap((box) => [...box.querySelectorAll('button, a')]).filter((e) => e.offsetParent && !e.disabled);
        const it = all.find((e) => e.innerText.trim() === words || e.getAttribute('aria-label') === words) ?? all.find((e) => e.innerText.includes(words));
        it?.scrollIntoView({ block: 'center' });
        it?.click();
        return !!it;
    },
};
/** The built app on a device of its own: a browser that can be killed. */
async function realPhone(c, name) {
    const g = await gateway(appPort);
    const profile = join(scratch, name);
    let on = await startTabs(exe, profile);
    c.atEnd(async () => { await on.close(); g.close(); });
    const p = { g, tab: await on.open(`${g.url}/`) };
    const before = [];
    /** What went wrong in any page of it, killed ones too. */
    p.errors = () => [...before, ...p.tab.errors];
    /** Kill the browser and start it again, on `path`; milliseconds until the page says `words`. `first` runs before the page's own scripts. */
    p.coldStart = async (path, words, first) => {
        await on.kill();
        before.push(...p.tab.errors);
        on = await startTabs(exe, profile);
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
        if (!await until(() => p.tab.run(() => !!navigator.serviceWorker.controller), 60_000)) throw new Error('no service worker is in charge of the page');
        const kept = await p.tab.run(`((source, id) => { (0, eval)(source); return t.downloadCourse(id).then((c) => c.id, (e) => e.stack); })`, `${keeper};globalThis.t = t;`, id);
        // Every row after it would be about a phone without the course.
        if (kept !== id) throw new Error(`the course was not downloaded: ${kept}`);
        return kept;
    };
    return p;
}

/** Study the open topic to its end, each card rated Easy, which asks none a second time: what was done of it. */
async function studyTopic(p) {
    const did = { lesson: await p.press('Got it, continue'), question: await p.press('Syllables') && await until(() => p.tab.run(onScreen.says, 'They mean nothing by themselves.'), 10_000), cards: 0 };
    while (await rateNext(p)) did.cards++;
    return did;
}
/** Turn the card on the screen over and rate it Easy. */
async function rateNext(p) {
    if (!await until(() => p.tab.run(onScreen.press, 'Reveal answer'), 3_000)) return false;
    const rated = await until(() => p.tab.run(() => { const b = [...document.querySelectorAll('[role="group"] button')].find((e) => e.innerText.includes('Easy') && e.offsetParent && !e.disabled && e.tabIndex === 0 && !e.dataset.pressed); if (b) { b.dataset.pressed = '1'; b.click(); } return !!b; }), 10_000);
    await sleep(600);
    return rated;
}
/** The kinds of the answers this phone still has to send. */
const answersWaiting = (p) => p.tab.run(() => new Promise((ok) => { const r = indexedDB.open('terramentor-answers'); r.onsuccess = () => { const all = r.result.transaction('answers').objectStore('answers').getAll(); all.onsuccess = () => { r.result.close(); ok(all.result.map((a) => a.kind).sort()); }; }; }));

scenario('the app, from a cold start with the computer off', async (c) => {
    const mine = await imported(), other = await imported();
    const p = await realPhone(c, 'cold');
    const kept = await p.keep(mine.id);
    c.check('the course is kept by the built app', kept === mine.id, kept);
    // Chromium writes localStorage up to a minute late. This one is killed at once.
    p.g.close();
    const ms = await p.coldStart(`/project/${mine.id}/study/${mine.topic}`, 'Hermann Ebbinghaus');
    c.check(`its lesson is on the screen (${ms} ms after the address was opened)`, ms !== null && ms < 15_000, ms ?? await p.tab.run(() => document.body.innerText.slice(0, 400)));
    c.check('…in the colours and the language set on the computer', await p.tab.run(() => document.documentElement.classList.contains('dark') && document.documentElement.lang === 'en'));
    c.check('…from the engine, a worker that ran under its own policy', await p.tab.run(async () => (await (await caches.open('terramentor-offline')).match(document.querySelector('meta[name="study-engine"]').content.split(' ')[0])).headers.get('content-security-policy')) === "default-src 'none'; script-src 'wasm-unsafe-eval'");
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

    const again = await p.coldStart(`/project/${mine.id}/dashboard`, 'Study 8 cards');
    c.check(`killed and started again, the dashboard counts them: 8 of 10 new cards left today (${again} ms)`, again !== null, await p.tab.run(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 700)));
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
    c.check('the computer is on: nothing waits any more', await until(async () => (await waiting()).length === 0), await waiting());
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
    const says = (words) => until(() => p.tab.run(onScreen.says, words), 15_000);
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
        await until(async () => !(await answersWaiting(p)).some((k) => k !== 'study-time') && asked().after > 0, 15_000);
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
    await returns('/api/feed');
    c.check('…and no longer once that is back, with the lesson still there', await until(async () => !(await p.tab.run(onScreen.says, HERE)), 5_000) && await p.tab.run(onScreen.says, mine.title), await text());
    given += 2; heldOnce += count('SELECT COUNT(*) AS n FROM review_log WHERE card_id IN (SELECT id FROM flashcards WHERE node_id IN (SELECT id FROM nodes WHERE project_id IN (?, ?)))', mine.id, deck.id);
    const wrong = p.errors();
    c.check('no error on any screen', wrong.length === 0, wrong.slice(0, 3).join(' | '));
});

scenario('the app, from a cold start with a computer that is silent', async (c) => {
    const mine = await imported();
    const p = await realPhone(c, 'silent');
    const kept = await p.keep(mine.id);
    c.check('the course is kept by the built app', kept === mine.id, kept);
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
    const kept = await p.keep(mine.id);
    c.check('the course is kept by the built app', kept === mine.id, kept);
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
    const kept = await p.keep(mine.id);
    c.check('the course is kept by the built app', kept === mine.id, kept);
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
    await p.tab.run(() => { document.documentElement.style.fontSize = '160%'; });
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
    await p.tab.run(() => { document.documentElement.style.fontSize = ''; });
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
    for (const [name, ...size] of [['a phone', 390, 844], ['a phone on its side', 844, 390]]) for (const text of ['100%', '160%']) {
        await p.tab.size(...size);
        await p.tab.run((text) => { document.documentElement.style.fontSize = text; }, text);
        await sleep(200);
        const there = [];
        for (const it of [null, ...buttons]) there.push(await inReach(p, it));
        c.check(`${name}, text at ${text}: the check's heading and ${buttons.map((b) => `"${b}"`).join(' and ')} are in reach`, there.every(Boolean), there);
        const room = await p.tab.run(() => [...document.querySelector('[role="dialog"]').children].find((el) => getComputedStyle(el).overflowY === 'auto').clientHeight);
        c.check('…and the question has room, not a strip of it', room >= 0.39 * size[1] || room >= 220, room);
    }
    await p.tab.size(390, 844);
    await p.tab.run(() => { document.documentElement.style.fontSize = ''; });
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
    await p.tab.run(() => { document.documentElement.style.fontSize = '160%'; document.querySelector('[role="dialog"]').scrollTop = 0; document.querySelector('[role="dialog"] textarea').focus({ preventScroll: true }); });
    const at = () => p.tab.run(() => { const d = document.querySelector('[role="dialog"]'), a = d.querySelector('textarea').getBoundingClientRect(), b = d.getBoundingClientRect(); return { typed: d.querySelector('textarea').value, scrolls: d.scrollHeight > d.clientHeight + 1, from: Math.round(a.top - b.top) }; });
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
    // A disk that was silent is left alone for a minute, and the check is written there after it.
    const asked = await until(() => p.tab.run(() => new Promise((ok) => { const r = indexedDB.open('terramentor-answers'); r.onsuccess = () => { const all = r.result.transaction('answers').objectStore('answers').getAll(); all.onsuccess = () => { r.result.close(); ok(all.result.find((a) => a.kind === 'check')?.body.asked); }; }; })), 75_000);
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
    ['refuses', 'refused', (mine) => softDelete('nodes', mine.topic), 'Failed to save your progress'],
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
    const settled = name === 'refused' || await until(async () => (await answersWaiting(p)).length === 0, 10_000);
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
    c.check('the computer is on: it has the check', await until(async () => (await answersWaiting(p)).length === 0 && checksOf(mine.topic).evidence === 1), [await answersWaiting(p), checksOf(mine.topic)]);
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
    c.check('the learner is told', await tab.run(() => said.includes('error: Failed to save your progress')), await tab.run(() => said));
    const opened = await Promise.race([tab.run(inPage.read, 'getSittingReview', sitting), new Promise((ok) => setTimeout(ok, 40_000, { got: null, said: 'no reply in 40 s' }))]);
    c.check('opened by the number it has here, it is this phone\'s to show: the computer has it under another', sitting > 1_000_000_000 && opened.got?.items?.length === 5 && !g.log.some((r) => r.path.endsWith(`/sittings/${sitting}`)), [sitting, opened, sitting == null && [kept.node, day]]);
    g.rule = UP;
    await tab.run(inPage.refresh);
    await c.off(g, tab);
    c.check('…and without the computer the topic is open again on the phone', await statusOf(mine.id, mine.node) === 'not_started', await statusOf(mine.id, mine.node));
}, 'alone');

// At the same time, a few at once: most of each is waiting for a timer.
const queue = scenarios.filter((s) => !s.alone).reverse();
await Promise.all(Array.from({ length: Number(argOf('--jobs') ?? 5) }, async () => { while (queue.length) await play(queue.shift()); }));
for (const one of scenarios.filter((s) => s.alone)) {
    db.prepare("UPDATE projects SET status = 'archived'").run();
    await play(one);
}

await browser.close();
app.closeAllConnections();
app.close();
db.close();
try { rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* the browser may still hold its profile */ }

console.log(`\nAnswers given: ${given}. Held by the server exactly once: ${heldOnce}.`);
console.log(`${fail ? 'FAIL' : 'PASS'}: ${pass} passed, ${fail} failed`);
process.exit(fail || given !== heldOnce || !scenarios.length ? 1 : 0);
