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
const bundle = async (contents) => (await build({
    stdin: { contents, resolveDir: ROOT, loader: 'ts' },
    bundle: true, write: false, format: 'iife', globalName: 't', platform: 'browser', logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
    loader: { '.css': 'empty', '.svg': 'dataurl', '.woff2': 'empty', '.woff': 'empty', '.ttf': 'empty', '.png': 'empty' },
})).outputFiles[0].text;
const script = await bundle(`
    import './src/offline/deviceReplies';
    export * from './src/offline/courses';
    export { askDevice, deviceTake } from './src/offline/engineClient';
    export { allAnswers, answersRead } from './src/offline/answerStore';
    export { rateCard, unrateCard } from './src/offline/ratings';
    export { giveAnswer, sendWaiting } from './src/offline/answerSender';
    export { isUnreached, serverDown } from './src/utils/serverReach';
    export { api } from './src/api';`);
/** In the built app: its own modules cannot be reached from outside, so the course is kept by a second copy of them. */
const keeper = await bundle(`export { downloadCourse } from './src/offline/courses';`);

/** Runs before the page's own script: what is wrong with this phone (`?room=none`), or that this page is the kept one (`?copy`). */
function phone() {
    const q = new URLSearchParams(location.search);
    if (q.has('copy')) document.head.append(Object.assign(document.createElement('meta'), { name: 'from-copy' }));
    if (q.get('room') === 'none') {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...a) { if (this.name === 'copies') throw new DOMException('no room', 'QuotaExceededError'); return put.apply(this, a); };
    }
}
const HTML = `<!doctype html><meta charset="utf-8"><title>phone</title><meta name="study-engine" content="${Object.keys(FILES).join(' ')}"><script>(${phone})()</script><script src="/page.js"></script>`;

/** A device on the suite's own page. `files` stands in for what the build put there. */
async function device() {
    const files = { ...FILES };
    const g = await gateway(appPort, (path, res) => {
        if (path.startsWith('/api/')) return false;
        const [type, body] = path === '/page.js' ? ['text/javascript', script] : files[path] ?? ['text/html', path.startsWith('/assets/') ? '<p>not here' : HTML];
        res.writeHead(200, { 'content-type': type });
        res.end(body);
        return true;
    });
    return Object.assign(g, { files });
}
const GONE = () => 'cut';
const UP = () => 'pass';
/** The computer is there, and no newer copy of a course comes from it. */
const NO_COPY = (r) => (r.path.endsWith('/offline') ? 'cut' : 'pass');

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
    caches: async () => { const kept = {}; for (const k of await caches.keys()) kept[k] = (await (await caches.open(k)).keys()).length; return kept; },
    refresh: () => t.refreshCourses(),
    down: () => t.serverDown(),
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- running -------------------------------------------------------------------

const browser = await startTabs(exe, join(scratch, 'profile'));
let pass = 0, fail = 0, given = 0, heldOnce = 0;
const scenarios = [];
const scenario = (title, run) => { if (!only || title.toLowerCase().includes(only)) scenarios.push({ title, run }); };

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

scenario('the browser cleared the texts', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const mine = course();
    await tab.run(inPage.keep, mine.id);
    await tab.run(() => new Promise((ok, bad) => { const r = indexedDB.open('terramentor-courses'); r.onsuccess = () => { const tx = r.result.transaction('copies', 'readwrite'); tx.objectStore('copies').clear(); tx.oncomplete = () => { r.result.close(); ok(); }; tx.onerror = bad; }; }));
    await c.off(g, tab);
    const r = await tab.run(inPage.read, 'getNodes', mine.id);
    c.check('the course needs the computer, and is no longer said to be here', r.unreached === true && same(await tab.run(inPage.held), []), [r, await tab.run(inPage.held)]);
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
    const onDisk = () => tab.run(() => new Promise((ok, bad) => { const r = indexedDB.open('terramentor-courses'); r.onsuccess = () => { const q = r.result.transaction('state').objectStore('state').get('shut'); q.onsuccess = () => { r.result.close(); ok(q.result?.shut); }; q.onerror = bad; }; }));
    await tab.run(inPage.keep, one.id);
    const afterOne = await now(LIST);
    await tab.run(inPage.keep, two.id);
    g.rule = GONE;
    const none = await startWith({}, two.id);
    c.check('the list is gone: both courses are here, and the first read is answered', none.opens && same(none.held, [one.id, two.id].sort()), none);
    const older = await startWith({ [LIST]: afterOne }, two.id);
    c.check('the list is older than the last download: both all the same', older.opens && same(older.held, [one.id, two.id].sort()), older);

    await tab.run(() => t.closeCourses(true));
    await until(onDisk);
    const shut = await now(SHUT), list = await now(LIST);
    const lost = await startWith({ [LIST]: list }, one.id);
    c.check('signed out, and that is gone: what is kept stays shut', lost.r.unreached === true, lost);
    await tab.run(() => t.closeCourses(false));
    await until(async () => (await onDisk()) === false);
    const again = await startWith({ [LIST]: list, [SHUT]: shut }, one.id);
    c.check('signed in since, and that is gone: it opens', again.opens, again);
    // The other way round: the browser has it, the disk could not take it.
    await tab.run(() => { t.closeCourses(true); });
    const said = await now(SHUT);
    await until(onDisk);
    await tab.run(() => new Promise((ok, bad) => { const r = indexedDB.open('terramentor-courses'); r.onsuccess = () => { const tx = r.result.transaction('state', 'readwrite'); tx.objectStore('state').clear(); tx.oncomplete = () => { r.result.close(); ok(); }; tx.onerror = bad; }; }));
    const kept = await startWith({ [LIST]: list, [SHUT]: said }, one.id);
    c.check('signed out, and the disk does not know: shut', kept.r.unreached === true, kept);
    // The computer's word comes before the disk's: the page asks for both when it opens.
    await tab.run(() => t.closeCourses(true));
    await until(onDisk);
    await tab.run(() => localStorage.removeItem('terramentor.coursesClosed'));
    await tab.go(`${g.url}/`);
    await tab.run(() => { t.closeCourses(false); });
    await tab.run(() => t.listKnown());
    c.check('the computer says that it is signed in: an older word on the disk does not shut it', await tab.run(() => t.coursesOpen()) && await until(async () => (await onDisk()) === false), await now(SHUT));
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
    await c.back(g, a);
});

// ----------------------------------------------------------------------------
// The built app.

const sample = JSON.parse(readFileSync(join(ROOT, 'src/samples/how-memory-works.json'), 'utf8'));
async function imported() {
    const { id } = await (await fetch(`http://127.0.0.1:${appPort}/api/import`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sample) })).json();
    const topic = db.prepare("SELECT id, title FROM nodes WHERE project_id = ? AND is_note = 0 AND id NOT IN (SELECT parent_id FROM nodes WHERE parent_id IS NOT NULL AND is_note = 0) ORDER BY position, id").get(id);
    return { id, topic: topic.id, title: topic.title };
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
    /** Kill the browser and start it again, on `path`; milliseconds until the page says `words`. */
    p.coldStart = async (path, words) => {
        await on.kill();
        on = await startTabs(exe, profile);
        p.tab = await on.open('about:blank');
        const from = Date.now();
        void p.tab.go(g.url + path).catch(() => { });
        const there = await until(() => p.tab.run(onScreen.says, words).catch(() => false), 60_000);
        p.afterThePage = there ? Math.round(await p.tab.run(() => performance.now() - performance.getEntriesByType('navigation')[0].responseEnd)) : null;
        return there ? Date.now() - from : null;
    };
    p.press = async (...what) => until(() => p.tab.run(onScreen.press, ...what), 15_000);
    p.keep = async (id) => {
        await until(() => p.tab.run(() => !!navigator.serviceWorker.controller));
        return p.tab.run(`((source, id) => { (0, eval)(source); return t.downloadCourse(id).then((c) => c.id, (e) => e.stack); })`, `${keeper};globalThis.t = t;`, id);
    };
    return p;
}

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

    await p.g.back();
    await p.tab.run(() => { dispatchEvent(new Event('online')); });
    c.check('the computer is on: nothing waits any more', await until(async () => (await waiting()).length === 0), await waiting());
    // Of this course: the scenarios beside this one review cards of their own.
    const answers = count('SELECT COUNT(*) AS n FROM answer_log WHERE node_id IN (SELECT id FROM nodes WHERE project_id = ?)', mine.id);
    const reviews = count('SELECT COUNT(*) AS n FROM review_log WHERE card_id IN (SELECT id FROM flashcards WHERE node_id IN (SELECT id FROM nodes WHERE project_id = ?))', mine.id);
    given += 2; heldOnce += Math.min(reviews, 2);
    c.say(`the server holds ${reviews} card reviews and ${answers} feed answers from that phone`);
    c.check('…and the server holds the two reviews, once', reviews === 2, reviews);
    const wrong = p.tab.errors;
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
    const ms = await p.coldStart(`/project/${mine.id}/study/${mine.topic}`, 'Hermann Ebbinghaus');
    c.check(`its lesson is on the screen (${ms} ms after the address was opened)`, ms !== null, await p.tab.run(() => document.body.innerText.slice(0, 400)).catch(() => ''));
    // The service worker waited for the page. The app asks whether it is signed in, and allows 4 s for that.
    c.check(`…without waiting for the computer once more (${p.afterThePage} ms after the page itself)`, p.afterThePage !== null && p.afterThePage < 3_900, p.afterThePage);
});

// At the same time, a few at once: most of each is waiting for a timer.
const queue = scenarios.slice().reverse();
await Promise.all(Array.from({ length: Number(argOf('--jobs') ?? 5) }, async () => { while (queue.length) await play(queue.shift()); }));

await browser.close();
app.closeAllConnections();
app.close();
db.close();
try { rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* the browser may still hold its profile */ }

console.log(`\nAnswers given: ${given}. Held by the server exactly once: ${heldOnce}.`);
console.log(`${fail ? 'FAIL' : 'PASS'}: ${pass} passed, ${fail} failed`);
process.exit(fail || given !== heldOnce || !scenarios.length ? 1 : 0);
