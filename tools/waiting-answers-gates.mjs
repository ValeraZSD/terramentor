#!/usr/bin/env node
/**
 * tools/waiting-answers-gates.mjs — every answer given on a phone reaches the server once, whatever happens to the connection, the page or the phone.
 *
 * Run:  node tools/waiting-answers-gates.mjs [--only WORDS] [--root DIR] [--browser PATH] [--verbose]
 *
 * The page's own modules (src/offline/, src/api.ts) run in a real Chromium,
 * because what is tested is what only a browser has: IndexedDB, localStorage,
 * Web Locks, several tabs, a process that is killed. They talk to the real
 * server through a gateway of this suite, which can lose a request before the
 * server has it, lose the reply after the server wrote, cut a reply in half,
 * say nothing, or be something else than the server.
 *
 * Each scenario has a gateway of its own. A port is an origin, so each has a
 * browser storage of its own too, and they run at the same time. A second
 * gateway is a second device.
 *
 * What the server holds is read from its database. The last line counts the
 * answers given in all scenarios and those the server holds.
 *
 * `--root DIR`: take src/ from another copy of the repository (a changed one,
 * to see a check fail). Scratch library, no model, nothing billed. DB_PATH and
 * VAULT_ROOT are set here, before any server module is imported.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium, gateway as gatewayTo, listen, until } from './lib/gateway.mjs';
import { startTabs } from './lib/headlessTabs.mjs';

const args = process.argv.slice(2);
const argOf = (name) => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; };
const repo = fileURLToPath(new URL('../', import.meta.url));
const ROOT = resolve(argOf('--root') ?? repo);
const only = argOf('--only')?.toLowerCase();
const verbose = args.includes('--verbose');

const scratch = mkdtempSync(join(tmpdir(), 'waiting-answers-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.HOST = '127.0.0.1';
// The day must not turn under a scenario, and a page's wrong clock is put right by the server's: the suite and its browser are where it is about noon.
const fromNoon = 12 - new Date().getUTCHours();
const ZONE = fromNoon ? `Etc/GMT${fromNoon > 0 ? '-' : '+'}${Math.abs(fromNoon)}` : 'Etc/UTC';
process.env.TZ = ZONE;

const exe = chromium(argOf('--browser'));
if (!exe) {
    rmSync(scratch, { recursive: true, force: true });
    if (process.env.CI) { console.log('FAIL  no Chromium-based browser on this runner'); process.exit(1); }
    console.log('SKIPPED: the whole suite — no Chromium-based browser found; pass --browser PATH');
    process.exit(0);
}

const B = new URL('../server/', import.meta.url).href;
const { default: db } = await import(B + 'database.js');
const { createApp } = await import(B + 'app.js');
const { softDelete, restore } = await import(B + 'softDelete.js');
const { computeSrsUpdate } = await import(new URL('../src/utils/srs.ts', import.meta.url).href);
db.prepare("INSERT INTO settings (key, value) VALUES ('ai_enabled', 'false') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();

const app = createServer(createApp());
const appPort = await listen(app);

// ---- the page ------------------------------------------------------------------

const { build } = await import('esbuild');
const script = (await build({
    stdin: {
        contents: `
            export { giveAnswer, sendWaiting, onAnswerSettled } from './src/offline/answerSender';
            export { allAnswers, answersRead, forgetAnswer, isOnlyHere, isStored, onAnswersChange, readAnswers, savedAnswers, waitingAnswers } from './src/offline/answerStore';
            export { cardsAsRated, rateCard, unrateCard } from './src/offline/ratings';
            export { lastClockReading } from './src/offline/serverClock';
            export { topicName } from './src/offline/topicNames';
            export { flushStudyTime } from './src/hooks/useStudyClock';
            export { serverDown } from './src/utils/serverReach';
            export { computeSrsUpdate } from './src/utils/srs';
            export { api } from './src/api';
            import { createElement } from 'react';
            import { createRoot } from 'react-dom/client';
            import { answersToSend, onAnswerSettled, onAnswersStuck, onAnswerUnkept, onWaitingSent } from './src/offline/answerSender';
            import { isCardGone } from './src/utils/srs';
            import { useStudyClock, useStudyTimeToday } from './src/hooks/useStudyClock';
            /** A screen that teaches this topic and shows today's study time, in milliseconds. */
            export function study(nodeId) {
                const Screen = () => { useStudyClock({ nodeId, activity: 'reading' }); return String(useStudyTimeToday()); };
                createRoot(document.body.appendChild(document.createElement('main'))).render(createElement(Screen));
            }
            export const stuck = [];
            onAnswersStuck(() => stuck.push(Date.now()));
            export const unkept = [];
            onAnswerUnkept((a) => unkept.push(a.id));
            /** Each time what waited was said to be over: did anything still wait? */
            export const over = [];
            onWaitingSent(() => over.push(answersToSend()));
            export const settled = [];
            onAnswerSettled((s) => settled.push({ id: s.answer.id, outcome: s.outcome, watched: s.watched, said: s.error?.message, gone: isCardGone(s.error) }));`,
        resolveDir: ROOT, loader: 'ts',
    },
    bundle: true, write: false, format: 'iife', globalName: 't', platform: 'browser', logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
    loader: { '.css': 'empty', '.svg': 'dataurl', '.woff2': 'empty', '.woff': 'empty', '.ttf': 'empty', '.png': 'empty' },
    nodePaths: [join(repo, 'node_modules')],
})).outputFiles[0].text;

/** Runs before the page's own script: what is wrong with this phone, from the address (`?clock=ms&disk=none&…`). */
function phone() {
    const q = new URLSearchParams(location.search);
    // Its clock.
    const Real = Date;
    let ahead = Number(q.get('clock') ?? 0);
    window.setClock = (ms) => { ahead = ms; };
    window.Date = class Date extends Real {
        constructor(...a) { if (a.length) super(...a); else super(Real.now() + ahead); }
        static now() { return Real.now() + ahead; }
    };
    // Where it is.
    const zone = q.get('zone');
    const options = Intl.DateTimeFormat.prototype.resolvedOptions;
    if (zone) Intl.DateTimeFormat.prototype.resolvedOptions = function () { return { ...options.call(this), timeZone: zone }; };
    const denied = () => { throw new DOMException('no room', 'QuotaExceededError'); };
    // Before the app listens: a window calls its listeners in the order they came.
    addEventListener('storage', (e) => { if (window.deaf && e.key === null) e.stopImmediatePropagation(); });
    // Its IndexedDB: not there, never answering, not answering until `wakeDisk()`, refusing to open, refusing to write.
    const disk = q.get('disk');
    if (disk === 'none') Object.defineProperty(window, 'indexedDB', { value: undefined });
    if (disk === 'silent') indexedDB.open = () => ({});
    if (disk === 'late') {
        const open = IDBFactory.prototype.open;
        let awake = false;
        window.wakeDisk = () => { awake = true; };
        indexedDB.open = (...a) => (awake ? open.apply(indexedDB, a) : {});
    }
    // Half a second for every removal, three seconds for every write, or a third of one to read them all.
    for (const [kind, act, ms] of [['slow', 'delete', 500], ['slow-writes', 'put', 3_000], ['slow-reads', 'getAll', 350]]) {
        if (disk !== kind) continue;
        const own = IDBObjectStore.prototype[act];
        IDBObjectStore.prototype[act] = function (...what) {
            let asked;
            const end = performance.now() + ms;
            const wait = () => { if (performance.now() < end) this.count().onsuccess = wait; else asked = own.apply(this, what); };
            wait();
            return { get result() { return asked?.result; } };
        };
    }
    if (disk === 'refused') indexedDB.open = () => { const r = {}; setTimeout(() => { r.error = new DOMException('refused', 'UnknownError'); r.onerror?.(); }, 30); return r; };
    if (disk === 'full') {
        const put = IDBObjectStore.prototype.put;
        window.puts = 0;
        window.room = false;
        IDBObjectStore.prototype.put = function (...a) { window.puts++; const r = put.apply(this, a); if (!window.room) this.transaction.abort(); return r; };
    }
    if (disk === 'lost') {
        // The system takes the connection away between two uses of it, without a word.
        const transaction = IDBDatabase.prototype.transaction;
        let uses = 0;
        IDBDatabase.prototype.transaction = function (...a) { if (!this.ofTheSuite && ++uses % 2 === 0) this.close(); return transaction.apply(this, a); };
    }
    // Its localStorage: full, or forbidden.
    const storage = q.get('storage');
    if (storage === 'full') Storage.prototype.setItem = denied;
    // Room for so many characters more than it holds now. What is taken out makes room.
    if (q.has('room')) {
        const own = Storage.prototype.setItem;
        const size = () => Object.keys(localStorage).reduce((n, k) => n + k.length + localStorage.getItem(k).length, 0);
        const most = size() + Number(q.get('room'));
        Storage.prototype.setItem = function (k, v) {
            const there = this.getItem(k);
            if (size() - (there === null ? 0 : k.length + there.length) + k.length + String(v).length > most) denied();
            own.call(this, k, v);
        };
    }
    if (storage === 'none') Object.defineProperty(window, 'localStorage', { get: denied });
    // How long a screen waits for a reply (PATIENCE_MS in src/offline/answerSender.ts) is measured in the scenarios
    // about it; in the others a busy machine must not decide what they see. A disk that failed is left alone for a
    // minute (REST_MS in src/offline/answerDisk.ts), which here is a second, but where the scenario is about that rest.
    // A disk that is to answer is allowed 30 s instead of 4 (LIMIT_MS there): nor must a busy machine run that out. Told from other timers of 4 s by the error text in its callback (withinLimit there): change both together.
    const later = window.setTimeout;
    window.setTimeout = (f, ms, ...a) => later(f, ms === 2_500 && !q.has('hurry') ? 30_000 : ms >= 60_000 && ms <= 61_000 && !q.has('rest') ? ms / 60 : ms === 4_000 && disk !== 'silent' && disk !== 'late' && String(f).includes('IndexedDB did not answer') ? 30_000 : ms, ...a);
    if (q.get('locks') === 'none') Object.defineProperty(navigator, 'locks', { value: undefined });
}
const HTML = `<!doctype html><meta charset="utf-8"><title>phone</title><script>(${phone})()</script><script src="/page.js"></script>`;

// ---- the gateway ---------------------------------------------------------------

/** One device's way to the server (lib/gateway.mjs). The page itself always loads. */
const gateway = () => gatewayTo(appPort, (path, res) => {
    if (path.startsWith('/api/')) return false;
    res.writeHead(200, { 'content-type': path === '/page.js' ? 'text/javascript' : 'text/html' });
    res.end(path === '/page.js' ? script : path === '/blank' ? '<!doctype html><title>blank</title>' : HTML);
    return true;
});
const GONE = () => 'cut';
const UP = () => 'pass';
/** `how` for the answers, and the server there for everything else. */
const onAnswers = (how) => (r) => (r.id ? how : 'pass');

// ---- fixtures ------------------------------------------------------------------

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** How long to look for what a page writes by itself: a write that takes over four seconds is given up, and made again after a rest of a minute. */
const REWRITTEN_MS = 75_000;
const pid = Number(db.prepare("INSERT INTO projects (name) VALUES ('Fixture: waiting answers')").run().lastInsertRowid);
let made = 0;
const topic = () => Number(db.prepare('INSERT INTO nodes (project_id, title) VALUES (?, ?)').run(pid, `Topic ${++made}`).lastInsertRowid);
const uuidOf = (table, id) => db.prepare(`SELECT uuid FROM ${table} WHERE id = ?`).get(id).uuid;
const newCard = (node = topic()) => Number(db.prepare("INSERT INTO flashcards (node_id, front, back) VALUES (?, ?, 'Back')").run(node, `Front ${++made}`).lastInsertRowid);
const cardOf = (id) => db.prepare('SELECT * FROM flashcards WHERE id = ?').get(id);
const logOf = (id) => db.prepare('SELECT * FROM review_log WHERE card_id = ? ORDER BY reviewed_at, id').all(id);
const count = (sql, ...a) => db.prepare(sql).get(...a).n;
const newId = () => randomUUID().replaceAll('-', '');

/** An answer to a feed question of its own, as a screen gives it, and how often the server holds it. */
function feed(node = topic()) {
    const id = newId();
    const q = { uuid: randomUUID(), question: 'De of het?', type: 'multiple_choice', options: ['de', 'het', 'een', 'den'], correct_answer: 'de', explanation: 'de' };
    const row = Number(db.prepare("INSERT INTO feed_items (node_id, kind, seq, status, content, meta) VALUES (?, 'question', ?, 'ready', ?, ?)")
        .run(node, ++made, JSON.stringify(q), JSON.stringify({ questionType: q.type })).lastInsertRowid);
    const key = `fi-${row}`;
    const answer = {
        id, kind: 'feed', method: 'POST', path: '/feed/consume', subject: `feed:${key}`, node: [node, uuidOf('nodes', node)],
        body: { key, kind: 'question', feedItemId: row, nodeId: node, attemptId: id, result: { correct: true, answer: 'de', gradedBy: 'local' } },
    };
    return { id, answer, node, held: () => count('SELECT COUNT(*) AS n FROM answer_log WHERE attempt_id = ?', id) };
}
/** Minutes on a topic of their own, studied yesterday: a page shows today's, and one scenario counts them while others are played. */
function minutes() {
    const id = newId(), node = topic();
    const answer = { id, kind: 'study-time', method: 'POST', path: '/study-time', subject: 'study-time', body: { flushId: id, entries: [{ nodeId: node, activity: 'reading', hour: new Date(Date.now() - DAY).toISOString().slice(0, 13), ms: MIN }] } };
    return { id, answer, held: () => count('SELECT COALESCE(SUM(active_ms), 0) AS n FROM study_time WHERE node_id = ?', node) / MIN };
}
/** A round of a drill. */
function drill() {
    const id = newId(), node = topic();
    const answer = { id, kind: 'drill', method: 'POST', path: `/nodes/${node}/mastery/drill`, subject: `drill:${id}`, node: [node, uuidOf('nodes', node)], body: { score: 2, total: 2, drillKey: 'cards', attemptId: id } };
    return { id, answer, node, held: () => count("SELECT COUNT(*) AS n FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'drill'", node) };
}
/** The first questions of a topic. */
function firstQuestions() {
    const id = newId(), node = topic();
    const answer = { id, kind: 'pre-questions', method: 'POST', path: `/feed/nodes/${node}/pre-questions`, subject: `pre:${node}`, node: [node, uuidOf('nodes', node)], body: { outcome: 'skipped', items: [] } };
    return { id, answer, held: () => count('SELECT COUNT(*) AS n FROM pre_questions WHERE node_id = ?', node) };
}
/** A rating of a card: the body is worked out in the page, by the page's clock. */
function rating(card, how = 'good') {
    const id = newId();
    const held = () => {
        const kept = db.prepare("SELECT outcome FROM answer_attempts WHERE surface = 'card_rating' AND attempt_id = ?").get(id);
        const review = kept && JSON.parse(kept.outcome).review;
        return review ? count('SELECT COUNT(*) AS n FROM review_log WHERE uuid = ?', review) : 0;
    };
    return { id, rate: how, card: cardOf(card), answer: { id, kind: 'rating', method: 'PUT', path: `/ai/flashcards/${card}`, subject: `card:${card}`, card: [card, uuidOf('flashcards', card)] }, held };
}
/** The rating `of` taken back: its name is used, and no review stands under it. */
function undo(of) {
    const id = newId();
    const held = () => {
        const kept = db.prepare("SELECT outcome FROM answer_attempts WHERE surface = 'card_rating' AND attempt_id = ?").get(of.id);
        return kept && !count('SELECT COUNT(*) AS n FROM review_log WHERE uuid = ?', JSON.parse(kept.outcome).review ?? '') ? 1 : 0;
    };
    return { id, answer: { ...of.answer, id, kind: 'undo', body: { undo_answer: of.id } }, held };
}

// What the page is asked to do. Each runs in the page.
const giveInPage = async (a, rate, card) => {
    const at = new Date();
    if (rate) { a.body = t.computeSrsUpdate(card, rate, at); a.at = at.getTime(); }
    try { return await t.giveAnswer(a); } catch (e) { return { refusal: e.message, status: e.status }; }
};
const inPage = {
    all: () => t.allAnswers().map((a) => a.id),
    waiting: () => t.waitingAnswers().map((a) => a.id),
    /** Those a screen may call saved. */
    saved: () => t.savedAnswers().map((a) => a.id),
    settled: () => t.settled,
    /** What both storages hold, read past the modules. */
    stored: async () => {
        const first = [];
        try { for (const k of Object.keys(localStorage)) if (k.startsWith('terramentor.answer.')) first.push(JSON.parse(localStorage.getItem(k)).id); } catch { /* forbidden */ }
        const disk = await new Promise((ok) => {
            const r = indexedDB.open('terramentor-answers', 1);
            r.onupgradeneeded = () => r.result.createObjectStore('answers', { keyPath: 'id' });
            r.onerror = () => ok(null);
            r.onsuccess = () => { r.result.ofTheSuite = true; const all = r.result.transaction('answers').objectStore('answers').getAllKeys(); all.onsuccess = () => { r.result.close(); ok(all.result); }; };
        });
        return { first, disk };
    },
};

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// The first request of each kind prepares what the server needs for it, which takes seconds on a busy machine.
for (const a of [feed(), minutes(), drill(), firstQuestions(), rating(newCard())]) {
    await fetch(`http://127.0.0.1:${appPort}/api${a.answer.path}`, { method: a.answer.method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(a.answer.body ?? computeSrsUpdate(a.card, a.rate)) });
}

// ---- running -------------------------------------------------------------------

const browser = await startTabs(exe, join(scratch, 'profile'), { timeZone: ZONE });
let pass = 0, fail = 0, given = 0, heldOnce = 0;
const scenarios = [];
const scenario = (title, run) => { if (!only || title.toLowerCase().includes(only)) scenarios.push({ title, run }); };

async function play({ title, run }) {
    const lines = [], opened = [], ways = [], answers = [];
    const started = Date.now();
    const c = {
        check(label, cond, extra = '') {
            if (cond) { pass++; lines.push(`  ok    ${label}`); }
            else { fail++; lines.push(`  FAIL  ${label}${extra ? ` — ${typeof extra === 'string' ? extra : JSON.stringify(extra)}` : ''}`); }
        },
        /** Another device. */
        async device() { const g = await gateway(); ways.push(g); return g; },
        /** The page of a device, in a new tab. */
        async open(g, query = '', on = browser) {
            const tab = await on.open(`${g.url}/${query && `?${query}`}`);
            opened.push(tab);
            await tab.run(() => t.answersRead);
            return tab;
        },
        /** Count this answer in: the scenario ends with the server holding it once. */
        expect(...as) { answers.push(...as); },
        async give(tab, a) { return tab.run(giveInPage, a.answer, a.rate, a.card); },
        /** The connection is back, and the phone notices. */
        async back(g, tab, rule = UP) { g.rule = rule; await tab.run(() => { dispatchEvent(new Event('online')); }); },
    };
    try {
        await run(c);
        await until(() => answers.every((a) => a.held() === 1), 20_000);
        for (const a of answers) {
            given++;
            const n = a.held();
            if (n === 1) heldOnce++;
            else c.check(`the server holds every answer once`, false, `${a.answer.kind} ${a.id}: ${n}`);
        }
        const wrong = opened.flatMap((tab) => tab.errors);
        if (wrong.length) c.check('no error in the page', false, wrong.slice(0, 3).join(' | '));
    } catch (err) {
        c.check('the scenario ran to its end', false, err.stack);
    }
    for (const g of ways) g.close();
    await Promise.all(opened.map((tab) => tab.close()));
    console.log(`\n--- ${title} (${((Date.now() - started) / 1000).toFixed(1)} s) ---\n${lines.join('\n')}`);
    if (verbose) for (const g of ways) for (const r of g.log) console.log(`        ${r.method} ${r.path} ${r.id ?? ''} ${r.reached ? `→ ${r.outcome}` : 'did not reach the server'}`);
}

// ============================================================================
scenario('with a connection, an answer is saved at once and nothing is left on the phone', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const all = [feed(), minutes(), drill(), firstQuestions(), rating(newCard())];
    c.expect(...all);
    for (const a of all) {
        const got = await c.give(tab, a);
        c.check(`${a.answer.kind}: saved, with the server's reply`, got.saved === true && got.reply && typeof got.reply === 'object', got);
    }
    c.check('nothing waits', same(await tab.run(inPage.all), []));
    c.check('…and neither storage holds anything', await until(async () => { const s = await tab.run(inPage.stored); return s.first.length + s.disk.length === 0; }, 5_000), await tab.run(inPage.stored));
    c.check('each was sent once', all.every((a) => g.sendsOf(a.id).length === 1), g.log);
    c.check('the screen that gave it is told it was waiting for it', (await tab.run(inPage.settled)).every((s) => s.outcome === 'recorded' && s.watched));
});

scenario('cut off before the server has it', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    g.rule = GONE;
    const all = [feed(), rating(newCard()), minutes(), drill(), firstQuestions(), feed()];
    c.expect(...all);
    const first = await c.give(tab, all[0]);
    c.check('the screen is told that it waits, and that it is stored', same(first, { saved: false, stored: true }), first);
    c.check('the page has noticed that the server is gone', await until(() => tab.run(() => t.serverDown())));
    for (const a of all.slice(1)) await c.give(tab, a);
    c.check('all wait, in the order given', same(await tab.run(inPage.waiting), all.map((a) => a.id)));
    c.check('the server has none', all.every((a) => a.held() === 0));
    await tab.go(g.url + '/');
    await tab.run(() => t.answersRead);
    c.check('the page loaded again without a connection still has them, in that order', same(await tab.run(inPage.waiting), all.map((a) => a.id)));
    const { disk, first: ls } = await tab.run(inPage.stored);
    c.check('they are on the disk, and the first copies are gone', disk.length === all.length && ls.length === 0, { disk, ls });
    const from = g.log.length;
    await c.back(g, tab);
    c.check('back: they leave by themselves', await until(async () => (await tab.run(inPage.all)).length === 0), await tab.run(inPage.all));
    c.check('…one request each, in the order given', same(g.log.slice(from).filter((r) => r.id && r.reached).map((r) => r.id), all.map((a) => a.id)));
    c.check('…and leave neither storage anything', await until(async () => { const s = await tab.run(inPage.stored); return s.first.length + s.disk.length === 0; }, 5_000));
    c.check('no screen was waiting for them any more', (await tab.run(inPage.settled)).every((s) => !s.watched));
});

scenario('cut off after the server wrote, before the reply', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    g.rule = onAnswers('lose');
    const all = [feed(), rating(newCard()), minutes(), drill(), firstQuestions()];
    c.expect(...all);
    for (const a of all) {
        const got = await c.give(tab, a);
        c.check(`${a.answer.kind}: the server has it and the page cannot know`, got.saved === false && a.held() === 1, { got, held: a.held() });
    }
    c.check('they wait', (await tab.run(inPage.all)).length === all.length);
    await c.back(g, tab);
    c.check('sent again, they are gone from the phone', await until(async () => (await tab.run(inPage.all)).length === 0), await tab.run(inPage.all));
    c.check('each did go more than once', all.every((a) => g.sendsOf(a.id).filter((r) => r.reached).length > 1));
});

scenario('the reply\'s head arrives, its body does not', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    g.rule = onAnswers('half');
    const a = feed();
    c.expect(a);
    const got = await c.give(tab, a);
    c.check('saved: the word was in the head', same(got, { saved: true }), got);
    c.check('nothing waits', same(await tab.run(inPage.all), []));
});

scenario('a server that is slow', async (c) => {
    const g = await c.device();
    const tab = await c.open(g, 'hurry');
    let release;
    g.rule = onAnswers({ hold: new Promise((ok) => { release = ok; }) });
    const a = feed();
    c.expect(a);
    // Written down as it happens, by the page's own clock: a look from here comes late on a busy machine.
    await tab.run(() => { window.seen = []; t.onAnswersChange(() => window.seen.push({ at: performance.now(), held: t.allAnswers().length, waits: t.waitingAnswers().length })); });
    const giving = c.give(tab, a);
    await sleep(700);
    // What waits is sent now, and this one is on its way.
    await tab.run(() => { dispatchEvent(new Event('online')); void t.sendWaiting(); });
    const got = await giving;
    const seen = await tab.run(() => window.seen);
    const took = seen.find((s) => s.waits)?.at - seen[0]?.at;
    c.check('the screen goes on after two or three seconds', got.saved === false && got.stored === true && took > 2_000 && took < 8_000, { got, took });
    c.check('…and now it says so', same(await tab.run(inPage.waiting), [a.id]));
    c.check('…in the first moments nothing did', seen[0]?.held === 1 && !seen[0].waits, seen);
    release();
    c.check('the reply comes after all, and it is gone', await until(async () => (await tab.run(inPage.all)).length === 0, 10_000));
    c.check('it was sent once', g.sendsOf(a.id).length === 1, g.log);
});

scenario('a failure that comes after the screen went on', async (c) => {
    const g = await c.device();
    const tab = await c.open(g, 'hurry');
    const a = feed();
    c.expect(a);
    g.rule = (r) => (r.id && g.sendsOf(a.id).length === 0 ? { status: 500, after: 3_500 } : 'pass');
    c.check('the screen went on', (await c.give(tab, a)).saved === false);
    c.check('it is sent again by itself: nothing else happens on this page', await until(() => a.held() === 1, 20_000), g.log);
});

scenario('a request nobody ever answers', async (c) => {
    const g = await c.device();
    const tab = await c.open(g, 'hurry');
    const a = feed(), other = feed();
    c.expect(a, other);
    g.rule = (r) => (r.id === a.id && g.sendsOf(a.id).length === 0 ? { hold: new Promise(() => { }) } : 'pass');
    c.check('the screen went on', (await c.give(tab, a)).saved === false);
    c.check('another answer is not kept from the server by it', (await c.give(tab, other)).saved === true);
    c.check('after its time limit it is sent again by itself', await until(() => a.held() === 1, 60_000), g.log);
});

scenario('a server that fails on one answer', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const card = newCard();
    const stuck = rating(card), later = rating(card, 'easy'), other = feed();
    c.expect(stuck, later, other);
    g.rule = (r) => (r.id === stuck.id ? { status: 500 } : r.id ? 'cut' : 'pass');
    for (const a of [stuck, later, other]) await c.give(tab, a);
    g.rule = (r) => (r.id === stuck.id ? { status: 500 } : 'pass');
    c.check('answers about something else are sent', await until(() => other.held() === 1));
    await sleep(500);
    c.check('a later one about the same card is held back', later.held() === 0 && (await tab.run(inPage.waiting)).includes(later.id));
    const from = g.log.length;
    g.rule = UP;
    c.check('once it goes, both go, by themselves', await until(async () => (await tab.run(inPage.all)).length === 0), await tab.run(inPage.all));
    c.check('…in their order', same(g.log.slice(from).filter((r) => r.id && r.reached).map((r) => r.id), [stuck.id, later.id]), g.log.slice(from));

    // One that keeps failing: the pauses grow to ten minutes, and each sign of a better connection cuts one short.
    const told = () => tab.run(() => t.stuck.length);
    c.check('two or three tries are nothing to tell the learner', g.sendsOf(stuck.id).length < 5 && (await told()) === 0, g.sendsOf(stuck.id).length);
    const worse = feed();
    c.expect(worse);
    g.rule = (r) => (r.id === worse.id ? { status: 500 } : 'pass');
    await c.give(tab, worse);
    const tries = () => g.sendsOf(worse.id).length;
    await until(() => tries() === 2);
    await tab.run(async () => { for (let i = 0; i < 5; i++) await t.sendWaiting(); await new Promise((ok) => setTimeout(ok, 1_500)); });
    c.check('it is left in peace for some seconds, whatever else asks to send', tries() <= 3, tries());
    for (let n = tries(); n < 8; n = tries()) {
        await tab.run(() => { dispatchEvent(new Event('online')); });
        await until(() => tries() > n);
    }
    c.check('after eight the learner has been told, once', await until(async () => (await told()) > 0, 5_000) && (await told()) === 1, await told());
    g.rule = UP;
    await tab.run(() => { dispatchEvent(new Event('online')); });
    c.check('…and it is sent like any other', await until(async () => (await tab.run(inPage.all)).length === 0), await tab.run(inPage.all));
});

scenario('whoever counts answers is told when those that waited are over', async (c) => {
    const g = await c.device();
    const tab = await c.open(g), other = await c.open(g);
    const over = (at = tab) => at.run(() => t.over);
    const none = (at = tab) => until(async () => (await at.run(inPage.all)).length === 0);
    const [one, two, three, four, five, six] = Array.from({ length: 6 }, () => feed());
    const [first, second] = [minutes(), minutes()];
    c.expect(one, two, three, four, five, six, first, second);
    c.check('fixture: one given with a connection', (await c.give(tab, one)).saved === true);
    c.check('…is no news', same(await over(), []), await over());
    g.rule = GONE;
    for (const a of [two, three, first]) await c.give(tab, a);
    c.check('without one, nobody is told either', same(await over(), []), await over());
    c.check('fixture: the other tab has read what waits', await until(async () => (await other.run(inPage.all)).length === 3, 10_000), await other.run(inPage.all));
    await c.back(g, tab);
    c.check('back: told once, with nothing left to send', await none() && await until(async () => same(await over(), [false]), 5_000), await over());
    c.check('…and so is the other tab', await until(async () => same(await over(other), [false]), 5_000), await over(other));
    g.rule = GONE;
    await c.give(tab, second);
    await c.back(g, tab);
    c.check('minutes studied are in no such number', await none() && same(await over(), [false]), await over());
    // The computer is there, and fails on one of the two.
    g.rule = GONE;
    for (const a of [four, five]) await c.give(tab, a);
    await c.back(g, tab, (r) => (r.id === four.id ? { status: 500 } : 'pass'));
    c.check('one of two could not go: told all the same, after the other went', await until(async () => five.held() === 1 && (await over()).length === 2, 10_000) && same(await over(), [false, true]), [await over(), five.held()]);
    g.rule = UP;
    await tab.run(() => { dispatchEvent(new Event('online')); });
    c.check('…and again once it has', await none() && await until(async () => same(await over(), [false, true, false]), 5_000), await over());
    // The other tab is the first to see that the computer is back.
    g.rule = GONE;
    await c.give(tab, six);
    await tab.run(() => { const own = fetch; window.fetch = () => Promise.reject(new TypeError('Failed to fetch')); window.see = () => { window.fetch = own; dispatchEvent(new Event('online')); }; });
    c.check('fixture: this tab knows that it is gone', await until(() => tab.run(() => t.serverDown()), 10_000));
    c.check('fixture: the other has read what waits', await until(async () => (await other.run(inPage.all)).includes(six.id), 10_000), await other.run(inPage.all));
    await c.back(g, other);
    c.check('fixture: the other sends what waits', await until(async () => six.held() === 1 && await none(), 10_000) && await tab.run(() => t.serverDown()) && (await over()).length === 3, await over());
    await tab.run(() => see());
    c.check('…and this one is told as soon as it sees it too', await until(async () => same(await over(), [false, true, false, false]), 2_000), await over());
});

scenario('a server that fails on what the learner is not told of', async (c) => {
    for (const [what, query, a] of [
        ['minutes studied', '', minutes()],
        ['an answer this device could not store, which has been said already', 'disk=none&storage=none', feed()],
    ]) {
        const g = await c.device();
        const tab = await c.open(g, query);
        c.expect(a);
        g.rule = (r) => (r.id === a.id ? { status: 500 } : 'pass');
        await c.give(tab, a);
        for (let i = 0; i < 7; i++) {
            const n = g.sendsOf(a.id).length;
            await tab.run(() => { dispatchEvent(new Event('online')); });
            await until(() => g.sendsOf(a.id).length > n, 10_000);
        }
        await tab.run(() => t.sendWaiting());
        c.check(`${what}: tried again and again, and nobody is told that it cannot be saved`, g.sendsOf(a.id).length >= 7 && same(await tab.run(() => t.stuck), []), [g.sendsOf(a.id).length, await tab.run(() => t.stuck)]);
        await c.back(g, tab);
    }
});

scenario('a gateway that answers in the server\'s place', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const a = feed();
    c.expect(a);
    g.rule = () => ({ status: 502, type: 'text/html', body: '<h1>Bad gateway</h1>' });
    c.check('502: it waits', same(await c.give(tab, a), { saved: false, stored: true }));
    c.check('…and counts as no connection', await until(() => tab.run(() => t.serverDown())));
    await c.back(g, tab);
    c.check('back: it is sent', await until(async () => a.held() === 1 && (await tab.run(inPage.all)).length === 0));
});

scenario('a hotel\'s sign-in page', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const all = [feed(), feed(), feed()];
    c.expect(...all);
    g.rule = () => ({ status: 200, type: 'text/html', body: '<h1>Welcome! Room number?</h1>' });
    c.check('200 for everything: it waits all the same', same(await c.give(tab, all[0]), { saved: false, stored: true }));
    await c.give(tab, all[1]);
    // Some answer every address with JSON.
    g.rule = () => ({ status: 200, body: '{"signIn":true}' });
    c.check('…also when what comes back is JSON', (await c.give(tab, all[2])).saved === false);
    await tab.run(() => t.sendWaiting());
    c.check('…and none is taken for sent', same(await tab.run(inPage.all), all.map((a) => a.id)), await tab.run(inPage.all));
    g.rule = UP;
    c.check('signed in: all are sent, by themselves', await until(async () => all.every((a) => a.held() === 1) && (await tab.run(inPage.all)).length === 0, 90_000));
});

scenario('a password asked for first', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const all = [feed(), feed(), feed()];
    c.expect(...all);
    g.rule = (r) => (r.path === '/api/build' ? 'pass' : { status: 401, body: '{"error":"Sign in","authRequired":true}' });
    for (const a of all) c.check('it waits', (await c.give(tab, a)).saved === false);
    // What the answers themselves set off ends first, so that one round is counted and no part of another.
    await tab.run(() => t.sendWaiting());
    const before = g.log.filter((r) => r.id).length;
    await tab.run(() => t.sendWaiting());
    c.check('the first refusal ends the round: the others would meet the same', g.log.filter((r) => r.id).length - before === 1, g.log.filter((r) => r.id).length - before);
    g.rule = UP;
    c.check('signed in: all are sent, by themselves', await until(async () => all.every((a) => a.held() === 1) && (await tab.run(inPage.all)).length === 0, 90_000));
});

scenario('a server from before it said what became of an answer', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    g.rule = (r) => (r.path === '/api/build' ? { status: 200, body: '{"buildId":null}' } : 'wordless');
    const a = feed();
    c.expect(a);
    const got = await c.give(tab, a);
    c.check('its plain yes is enough', got.saved === true && same(await tab.run(inPage.all), []), got);
});

scenario('a server that learns to date a late rating while the page is open', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const older = (r) => (r.path === '/api/build' ? { status: 200, body: '{"buildId":null,"answerTimes":1}' } : 'pass');
    const late = rating(newCard()), other = feed();
    c.expect(late, other);
    g.rule = (r) => (r.id ? 'cut' : older(r));
    for (const a of [late, other]) await c.give(tab, a);
    g.rule = older;
    c.check('what it can date is sent', await until(() => other.held() === 1));
    await sleep(300);
    c.check('the rating is not: it would be counted as given now', g.sendsOf(late.id).filter((r) => r.reached).length === 0 && same(await tab.run(inPage.waiting), [late.id]));
    g.rule = UP;
    c.check('the server is updated: it goes by itself', await until(async () => late.held() === 1 && (await tab.run(inPage.all)).length === 0));
});

scenario('a yes without the word, from a server that says it', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    g.rule = onAnswers('wordless');
    const a = feed();
    c.expect(a);
    c.check('it is kept', (await c.give(tab, a)).saved === false && same(await tab.run(inPage.all), [a.id]));
    g.rule = UP;
    c.check('until the word comes', await until(async () => (await tab.run(inPage.all)).length === 0));
});

for (const [title, query] of [
    ['one sending at a time', ''],
    ['one sending at a time, on a slow disk', 'disk=slow'],
    ['where the browser has no locks', 'locks=none'],
]) scenario(`two tabs with the same answers, ${title}`, async (c) => {
    const g = await c.device();
    const [one, two] = [await c.open(g, query), await c.open(g, query)];
    g.rule = GONE;
    const all = [feed(), rating(newCard()), minutes(), feed()];
    c.expect(...all);
    for (const a of all) await c.give(one, a);
    c.check('the other tab shows them too', await until(async () => same(await two.run(inPage.waiting), all.map((a) => a.id)), 10_000), await two.run(inPage.waiting));
    g.rule = UP;
    await Promise.all([one, two].map((tab) => tab.run(() => t.sendWaiting().then(() => t.api.getBuild()).then(() => t.sendWaiting()))));
    c.check('both tabs are rid of them', await until(async () => (await one.run(inPage.all)).length + (await two.run(inPage.all)).length === 0));
    // Minutes were never on a screen.
    const shown = all.filter((a) => a.answer.kind !== 'study-time').map((a) => a.id).sort();
    const said = [];
    for (const tab of [one, two]) said.push((await tab.run(inPage.saved)).sort());
    c.check('both can say that they are saved, whichever tab sent them', said.every((ids) => same(ids, shown)), said);
    if (query !== 'locks=none') c.check('each reached the server once', all.every((a) => g.sendsOf(a.id).filter((r) => r.reached).length === 1), all.map((a) => g.sendsOf(a.id).filter((r) => r.reached).length));
});

scenario('another tab may send once what was sent is off the disk', async (c) => {
    const g = await c.device();
    const tab = await c.open(g, 'disk=slow');
    g.rule = GONE;
    const all = [feed(), rating(newCard())];
    c.expect(...all);
    for (const a of all) await c.give(tab, a);
    await until(async () => (await tab.run(inPage.stored)).disk.length === 2);
    await tab.run(() => {
        window.order = [];
        const own = IDBObjectStore.prototype.delete;
        IDBObjectStore.prototype.delete = function (...a) { this.transaction.addEventListener('complete', () => window.order.push('off')); return own.apply(this, a); };
        const ask = navigator.locks.request.bind(navigator.locks);
        navigator.locks.request = (name, how, work) => ask(name, how, async (...a) => { const got = await work(...a); if (name === 'terramentor-answers' && window.order.length < 3) window.order.push('let go'); return got; });
    });
    await c.back(g, tab);
    await until(() => tab.run(() => window.order.length >= 3));
    c.check('both are off it before the lock is let go', same(await tab.run(() => window.order.slice(0, 3)), ['off', 'off', 'let go']), await tab.run(() => window.order));
});

scenario('two tabs giving answers in the same moment', async (c) => {
    const g = await c.device();
    const tabs = [await c.open(g), await c.open(g)];
    g.rule = GONE;
    const sets = [[feed(), feed(), feed(), feed()], [feed(), feed(), feed(), feed()]];
    c.expect(...sets.flat());
    await Promise.all(tabs.map((tab, i) => tab.run((as) => Promise.all(as.map((a) => t.giveAnswer(a))), sets[i].map((a) => a.answer))));
    const want = sets.flat().map((a) => a.id).sort();
    for (const tab of tabs) c.check('each tab comes to hold all of them', await until(async () => same((await tab.run(inPage.all)).sort(), want), 10_000), await tab.run(inPage.all));
    await tabs[0].close();
    await c.back(g, tabs[1]);
    c.check('the tab that is left sends them all', await until(async () => (await tabs[1].run(inPage.all)).length === 0));
});

scenario('an answer given in another tab, which is closed before it could go', async (c) => {
    const g = await c.device();
    const tab = await c.open(g), left = await c.open(g);
    g.rule = GONE;
    const a = feed();
    c.expect(a);
    c.check('fixture: it could not be sent', (await c.give(tab, a)).saved === false);
    // Not by its last try either, which can get through while it is being closed.
    await tab.run(() => { window.fetch = () => new Promise(() => { }); });
    await tab.close();
    g.rule = UP;
    c.check('fixture: the tab that is left has read it, and has seen no sign of a connection lost or found', await until(async () => (await left.run(inPage.all)).includes(a.id)) && await left.run(() => !t.serverDown()));
    c.check('it is sent from there all the same', await until(() => a.held() === 1, 15_000) && await until(async () => (await left.run(inPage.all)).length === 0), [a.held(), await left.run(inPage.all)]);
});

scenario('the same, with the tab that is left in a long pause between its own tries', async (c) => {
    const g = await c.device();
    const tab = await c.open(g), left = await c.open(g);
    const own = feed(), a = feed();
    c.expect(own, a);
    const fails = (r) => (r.id === own.id ? { status: 500 } : 'pass');
    g.rule = fails;
    await c.give(left, own);
    const tries = () => g.sendsOf(own.id).length;
    for (let n = tries(); n < 7; n = tries()) {
        await left.run(() => { dispatchEvent(new Event('online')); });
        await until(() => tries() > n);
    }
    g.rule = GONE;
    c.check('fixture: it could not be sent', (await c.give(tab, a)).saved === false);
    // Not by its last try either, as above.
    await tab.run(() => { window.fetch = () => new Promise(() => { }); });
    await tab.close();
    g.rule = fails;
    c.check('it is sent from there, and does not wait for that pause to end', await until(() => a.held() === 1, 15_000), [a.held(), await left.run(inPage.all)]);
    g.rule = UP;
    await left.run(() => { dispatchEvent(new Event('online')); });
});

scenario('the page is left in the moment of the answer', async (c) => {
    const g = await c.device();
    const leave = (a) => { void t.giveAnswer(a); location.href = '/blank'; };
    const sent = await c.open(g), other = await c.open(g);
    const now = minutes();
    c.expect(now);
    // Another tab has as many requests open as a browser makes at once, so this one is not on the wire when its page is gone.
    await other.go(g.url + '/blank');
    g.rule = (r) => (r.path === '/api/hangs' ? { hold: new Promise(() => { }) } : 'pass');
    await other.run(() => { for (let i = 0; i < 6; i++) void fetch('/api/hangs', { method: 'POST' }).catch(() => { }); });
    await until(() => g.log.filter((r) => r.path === '/api/hangs').length === 6);
    await sent.run((a) => addEventListener('pagehide', () => void t.giveAnswer(a, { keepalive: true })), now.answer);
    await sent.close();
    await sleep(500);
    c.check('its page is gone before the browser has a connection for it', g.sendsOf(now.id).length === 0);
    await other.close();
    const arrived = await until(() => now.held() === 1, 10_000), sends = g.sendsOf(now.id).length;
    // Its disk has not written the answer by the time it goes.
    const kept = await c.open(g, 'disk=slow-writes');
    c.check('with a connection the server has it, though the page never comes back', arrived, { sends, held: now.held(), stored: await kept.run(inPage.all) });
    g.rule = GONE;
    const offline = feed();
    c.expect(offline);
    await kept.run(leave, offline.answer).catch(() => { });
    await sleep(500);
    await kept.go(g.url + '/');
    c.check('without one it is there when the page is opened again', (await kept.run(inPage.all)).includes(offline.id), await kept.run(inPage.all));
    g.rule = UP;
    c.check('…and is sent by itself', await until(async () => offline.held() === 1 && (await kept.run(inPage.all)).length === 0));
});

for (const online of [false, true]) scenario(`a disk that does not answer when the page opens, ${online ? 'with' : 'without'} a connection`, async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    g.rule = GONE;
    const all = [feed(), rating(newCard())];
    c.expect(...all);
    for (const a of all) await c.give(tab, a);
    const kept = await tab.run(inPage.stored);
    c.check('both are on the disk, and nowhere else', kept.first.length === 0 && same([...kept.disk].sort(), all.map((a) => a.id).sort()), kept);
    if (online) g.rule = UP;
    await tab.go(`${g.url}/?disk=late`);
    await tab.run(() => t.answersRead);
    c.check('the page opens without them', (await tab.run(inPage.all)).length === 0);
    if (!online) {
        all.push(feed());
        c.expect(all[2]);
        await c.give(tab, all[2]);
    }
    await tab.run(() => { wakeDisk(); });
    if (online) return c.check('once the disk answers they are sent, with nothing pressed', await until(() => all.every((a) => a.held() === 1), 20_000));
    c.check('once the disk answers they are there, before one given since, with nothing pressed', await until(async () => same(await tab.run(inPage.waiting), all.map((a) => a.id)), REWRITTEN_MS), await tab.run(inPage.waiting));
    await c.back(g, tab);
});

for (const [title, query] of [['', ''], [', and with no room in localStorage', '&storage=full']]) scenario(`answers given while the disk does not answer${title}`, async (c) => {
    const g = await c.device();
    const tab = await c.open(g, `disk=late${query}`);
    g.rule = GONE;
    const all = [feed(), rating(newCard())];
    c.expect(...all);
    for (const a of all) await c.give(tab, a);
    const onlyHere = () => tab.run(() => t.allAnswers().filter((a) => t.isOnlyHere(a.id)).length);
    c.check('those that last only as long as the page are known', await until(async () => (await onlyHere()) === (query ? all.length : 0), 20_000), await onlyHere());
    await tab.run(() => { wakeDisk(); });
    const moved = async () => { const { first, disk } = await tab.run(inPage.stored); return first.length === 0 && same([...disk ?? []].sort(), all.map((a) => a.id).sort()); };
    c.check('once it answers they are written there, with nothing pressed', await until(moved, REWRITTEN_MS), await tab.run(inPage.stored));
    c.check('…and last longer than the page', await until(async () => (await onlyHere()) === 0, 5_000), await onlyHere());
    await c.back(g, tab);
});

scenario('the app is killed, and started with no connection', async (c) => {
    const g = await c.device();
    const profile = join(scratch, 'killed');
    let killed = await startTabs(exe, profile, { timeZone: ZONE });
    try {
        let tab = await killed.open(g.url + '/');
        g.rule = GONE;
        const all = [feed(), rating(newCard()), minutes(), drill(), firstQuestions()];
        c.expect(...all);
        for (const a of all) await c.give(tab, a);
        // On a machine too busy for its disk they are in localStorage at first, which a browser writes out seconds later.
        c.check('they are on the disk', await until(async () => { const kept = await tab.run(inPage.stored); return kept.first.length === 0 && kept.disk?.length === all.length; }), await tab.run(inPage.stored));
        await killed.kill();
        killed = await startTabs(exe, profile, { timeZone: ZONE });
        tab = await killed.open(g.url + '/');
        c.check('every answer that was said to be stored is there, in order', await until(async () => same(await tab.run(inPage.waiting), all.map((a) => a.id))), await tab.run(inPage.waiting));
        await c.back(g, tab);
        c.check('back: they are sent', await until(async () => (await tab.run(inPage.all)).length === 0), await tab.run(inPage.all));
    } finally {
        await killed.close();
    }
});

for (const [title, before, after] of [
    ['five hours ahead', 5 * HOUR, 5 * HOUR],
    ['three days behind', -3 * DAY, -3 * DAY],
    ['five hours ahead, put right before the answer is sent', 5 * HOUR, 0],
    ['two days behind, put right before the answer is sent', -2 * DAY, 0],
    ['right, put wrong before the answer is sent', 0, 9 * HOUR],
]) scenario(`the phone's clock is ${title}`, async (c) => {
    const g = await c.device();
    const tab = await c.open(g, `clock=${before}`);
    await tab.run(() => t.api.getBuild());
    g.rule = GONE;
    const card = newCard();
    const a = rating(card);
    c.expect(a);
    const at = Date.now();
    await c.give(tab, a);
    await sleep(6_000);
    await tab.run((ms) => window.setClock(ms), after);
    await c.back(g, tab);
    await until(() => a.held() === 1);
    // The clock is read off a header that has whole seconds.
    const off = Date.parse(logOf(card)[0]?.reviewed_at) - at;
    c.check('the rating is dated when it was given', Math.abs(off) < 3_000, `${off} ms off`);
});

scenario('a page opened with no connection knows the clock from before', async (c) => {
    const g = await c.device();
    const tab = await c.open(g, 'clock=7200000');
    // Any request of the page will do, and a write is as good as a read.
    const first = feed();
    c.expect(first);
    await c.give(tab, first);
    g.rule = GONE;
    await tab.go(`${g.url}/?clock=7200000`);
    const a = feed();
    c.expect(a);
    await c.give(tab, a);
    await c.back(g, tab);
    await until(() => a.held() === 1);
    const name = g.sendsOf(a.id).at(-1)?.name;
    c.check('its answer says what the server\'s clock was, and how far off this one is', Math.abs(name?.offset + 7_200_000) < 3_000 && Math.abs(Date.now() - name?.contact) < 60_000, name);
});

scenario('a reply the browser had kept since yesterday', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    await tab.run(() => t.api.getBuild());
    const day = new Date(Date.now() - DAY).toUTCString();
    g.rule = (r) => (r.path === `/api/projects/${pid}/nodes` ? { status: 200, body: '[]', headers: { date: day, 'cache-control': 'private, max-age=60' } } : 'pass');
    await tab.run((id) => t.api.getNodes(id).then(() => { }), pid);
    const { contact } = await tab.run(() => t.lastClockReading());
    c.check('does not say what the server\'s clock is', Math.abs(Date.now() - contact) < MIN, new Date(contact).toISOString());
});

scenario('a phone that is in another time zone when it sends', async (c) => {
    const g = await c.device();
    const tab = await c.open(g, 'zone=Pacific/Auckland');
    g.rule = GONE;
    const a = feed();
    c.expect(a);
    await c.give(tab, a);
    await tab.go(`${g.url}/?zone=America/New_York`);
    await c.back(g, tab);
    await until(() => a.held() === 1);
    c.check('the answer counts for the day it was where it was given', g.sendsOf(a.id).at(-1)?.zone === 'Pacific/Auckland', g.sendsOf(a.id).at(-1)?.zone);
});

scenario('two devices rate one card, and the first is heard last', async (c) => {
    const card = newCard();
    const start = cardOf(card);
    const [phoneWay, laptopWay] = [await c.device(), await c.device()];
    const [phoneTab, laptop] = [await c.open(phoneWay), await c.open(laptopWay)];
    phoneWay.rule = GONE;
    const early = rating(card, 'good');
    c.expect(early);
    await c.give(phoneTab, early);
    await sleep(1_500);
    const newer = rating(card, 'again');
    c.expect(newer);
    c.check('the second device saves its own at once', (await c.give(laptop, newer)).saved === true);
    await c.back(phoneWay, phoneTab);
    c.check('the first one\'s is taken', await until(async () => (await phoneTab.run(inPage.all)).length === 0));
    const log = logOf(card);
    c.check('the log has both, in the order they were given', log.map((r) => r.rating).join() === '3,1', log.map((r) => [r.rating, r.reviewed_at]));
    const one = { ...start, ...computeSrsUpdate(start, 'good', new Date(log[0].reviewed_at)), review_count: 1 };
    const both = computeSrsUpdate(one, 'again', new Date(log[1].reviewed_at));
    const got = cardOf(card);
    c.check('the card is where both ratings on one device would have put it', Math.abs(got.stability - both.stability) < 1e-6 && got.next_review === both.next_review && got.review_count === 2,
        { got: [got.stability, got.next_review, got.review_count], want: [both.stability, both.next_review] });
});

scenario('a rating is taken back', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const cards = [newCard(), newCard(), newCard()];
    const before = cards.map(cardOf);
    // The first: the server has the rating, the page does not know it. The second: neither went. The third: both go at once.
    const [lost, unsent, live] = cards.map((id) => rating(id));
    g.rule = onAnswers('lose');
    await c.give(tab, lost);
    g.rule = onAnswers('cut');
    const u1 = undo(lost), u2 = undo(unsent), u3 = undo(live);
    await c.give(tab, u1);
    await c.give(tab, unsent);
    await c.give(tab, u2);
    c.expect(u1, u2, u3);
    g.rule = UP;
    await tab.run((a, b, rate, card) => { a.body = t.computeSrsUpdate(card, rate); return Promise.all([t.giveAnswer(a), t.giveAnswer(b)]); }, live.answer, u3.answer, live.rate, live.card);
    await tab.run(() => t.sendWaiting());
    c.check('everything is sent', await until(async () => (await tab.run(inPage.all)).length === 0), await tab.run(inPage.all));
    for (const [i, id] of cards.entries()) {
        const { updated_at: _a, ...was } = before[i];
        const { updated_at: _b, ...is } = cardOf(id);
        c.check(`${['a rating the server had', 'a rating that never went', 'a rating still on its way'][i]}: no trace in the log`, logOf(id).length === 0);
        c.check('…and the card is due as before', is.stability === was.stability && is.next_review === was.next_review && is.review_count === was.review_count, { was, is });
    }
});

for (const [title, query, stays] of [
    ['no IndexedDB', 'disk=none', true],
    ['an IndexedDB that never answers', 'disk=silent&hurry', true],
    ['an IndexedDB that will not open', 'disk=refused', true],
    ['an IndexedDB with no room', 'disk=full', true],
    ['an IndexedDB that loses its connection', 'disk=lost', true],
    ['a localStorage with no room', 'storage=full', true],
    ['a localStorage that is forbidden', 'storage=none', true],
    ['no storage at all', 'disk=none&storage=none', false],
    ['no room anywhere', 'disk=full&storage=full', false],
]) scenario(`a phone with ${title}`, async (c) => {
    const g = await c.device();
    const tab = await c.open(g, query);
    const online = feed();
    c.expect(online);
    c.check('with a connection an answer is saved as anywhere', (await c.give(tab, online)).saved === true);
    g.rule = GONE;
    const all = [feed(), rating(newCard()), minutes()];
    c.expect(...all);
    const began = Date.now();
    const got = [];
    for (const a of all) got.push(await c.give(tab, a));
    const took = Date.now() - began;
    c.check(stays ? 'the page says it is stored' : 'the page says it lasts as long as the page', got.every((r) => r.saved === false && r.stored === stays), got);
    c.check('…without keeping the learner waiting', took < 15_000, `${took} ms for three`);
    const unkept = await tab.run(() => t.unkept);
    c.check(stays ? '…and nobody is told that it is not' : '…and the learner is told so, for each but the minutes', same(unkept, stays ? [] : all.slice(0, 2).map((a) => a.id)), unkept);
    // Every other use of it fails, and the use after that is of a database opened again.
    if (query === 'disk=lost') { const s = await tab.run(inPage.stored); c.check('…and it is on the disk, not only in localStorage', s.first.length === 0 && s.disk.length === all.length, s); }
    c.check('both are held', same(await tab.run(inPage.waiting), all.map((a) => a.id)));
    await tab.run(() => t.readAnswers());
    c.check('…also after the storages are read again', same(await tab.run(inPage.waiting), all.map((a) => a.id)), await tab.run(inPage.waiting));
    if (stays) {
        await tab.go(`${g.url}/?${query}`);
        await tab.run(() => t.answersRead);
        c.check('the page loaded again has them', same(await tab.run(inPage.waiting), all.map((a) => a.id)), await tab.run(inPage.waiting));
    }
    await c.back(g, tab);
    c.check('back: they are sent, and gone', await until(async () => (await tab.run(inPage.all)).length === 0), await tab.run(inPage.all));
});

scenario('a disk that takes seconds to write, and no room in localStorage', async (c) => {
    const g = await c.device();
    const tab = await c.open(g, 'disk=slow-writes&storage=full&hurry');
    g.rule = GONE;
    // The second time the computer is known to be gone: nothing is sent, so nothing reads the disk after the write.
    for (const known of [false, true]) {
        const a = feed();
        c.expect(a);
        // What a note on the screen finds each time it is told of a change.
        await tab.run((id) => { window.stopTold?.(); window.told = []; window.stopTold = t.onAnswersChange(() => window.told.push(t.isStored(id))); }, a.id);
        c.check(`${known ? 'gone, and known to be: ' : ''}the screen goes on before it is written`, same(await c.give(tab, a), { saved: false, stored: false }));
        if (known) c.check('…and that is so', await tab.run(() => t.serverDown()));
        const early = await tab.run(() => window.told);
        c.check('…and is told of an answer that this device does not keep yet', early[0] === false, early);
        c.check('it is written', await until(async () => (await tab.run(inPage.stored)).disk.includes(a.id), 20_000), await tab.run(inPage.stored));
        await sleep(300);
        const late = await tab.run(() => window.told);
        c.check('…of which the screen is told', late.at(-1) === true, late);
        c.check('…and nobody has been told that this device could not', same(await tab.run(() => t.unkept), []) && !await tab.run((id) => t.isOnlyHere(id), a.id), await tab.run(() => t.unkept));
    }
    await c.back(g, tab);
});

scenario('a disk that stays silent', async (c) => {
    const g = await c.device();
    const tab = await c.open(g, 'disk=silent&rest');
    g.rule = GONE;
    const all = Array.from({ length: 5 }, () => feed());
    c.expect(...all);
    const began = Date.now();
    for (const a of all) await c.give(tab, a);
    const took = Date.now() - began;
    c.check('is not waited for again at every answer', took < 6_000, `${took} ms for five`);
    await c.back(g, tab);
});

scenario('a disk that has no room for a while', async (c) => {
    const g = await c.device();
    const tab = await c.open(g, 'disk=full');
    g.rule = GONE;
    const all = Array.from({ length: 12 }, () => feed());
    c.expect(...all);
    for (const a of all) await c.give(tab, a);
    // It is asked again every minute, here every second.
    const asked = await tab.run(async () => { const from = window.puts; await t.readAnswers(); await new Promise((ok) => setTimeout(ok, 2_000)); return window.puts - from; });
    c.check('is asked for one answer at a time, not for all of them', asked > 0 && asked < all.length, `${asked} writes in two seconds, ${all.length} waiting`);
    await tab.run(() => { window.room = true; });
    c.check('has them all once there is room', await until(async () => { const kept = await tab.run(inPage.stored); return kept.first.length === 0 && kept.disk?.length === all.length; }), await tab.run(inPage.stored));
    await c.back(g, tab);
});

scenario('an answer given while the storages are being read, with room in neither', async (c) => {
    const g = await c.device();
    const tab = await c.open(g, 'disk=refused&storage=full');
    g.rule = GONE;
    const first = feed(), a = feed();
    c.expect(first, a);
    await c.give(tab, first);
    await until(() => tab.run(() => t.serverDown()));
    await tab.run((x) => Promise.all([t.readAnswers(), t.giveAnswer(x)]), a.answer);
    c.check('it is still held', same(await tab.run(inPage.all), [first.id, a.id]), await tab.run(inPage.all));
    await c.back(g, tab);
});

// The list of an earlier version: what it kept, oldest first, with no time on any of it.
const OLD_LIST = 'terramentor.keptAnswers';
const inOldList = (a) => (a.answer.kind === 'drill'
    ? { kind: 'drill', id: a.id, nodeId: a.node, score: 2, total: 2, drillKey: 'cards', tries: 4 }
    : { kind: 'feed', id: a.id, key: a.answer.body.key, payload: a.answer.body, shown: { correct: true, answer: 'de' }, tries: 1 });
/** Written by a tab of that version, which other tabs hear of. */
const writeOldList = (tab, list) => tab.run((key, all) => localStorage.setItem(key, JSON.stringify(all)), OLD_LIST, list.map(inOldList));
/** So many answers on one topic, in an order their names do not have. */
const inARow = (n) => { const node = topic(); return Array.from({ length: n }, () => feed(node)).sort((a, b) => (a.id < b.id ? 1 : -1)); };

scenario('answers an earlier version of the page kept', async (c) => {
    const g = await c.device();
    const [arrived, round, late] = [feed(), drill(), feed()];
    const row = inARow(6);
    const all = [arrived, ...row, round];
    c.expect(...all, late);
    // The first had reached the server, and the reply was lost.
    await fetch(`${g.url}/api/feed/consume`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(arrived.answer.body) });
    c.check('one of them is at the server already', arrived.held() === 1);
    const tab = await browser.open(`${g.url}/blank`);
    await writeOldList(tab, all);
    g.rule = GONE;
    await tab.go(g.url + '/');
    c.check('they are there at once, before any storage is read, in the order given', same(await tab.run(inPage.all), all.map((a) => a.id)));
    await tab.run(() => t.answersRead);
    c.check('…and the old list is gone', await tab.run((key) => localStorage.getItem(key), OLD_LIST) === null);
    // A tab of the earlier version is still open and writes its list again.
    const oldTab = await browser.open(`${g.url}/blank`);
    await writeOldList(oldTab, [late]);
    c.check('one written later by a tab of that version is taken over too', await until(async () => (await tab.run(inPage.all)).includes(late.id), 10_000));
    await c.back(g, tab);
    c.check('all are sent', await until(async () => (await tab.run(inPage.all)).length === 0), await tab.run(inPage.all));
    const order = g.log.filter((r) => r.id && r.reached).map((r) => r.id);
    c.check('…in the order they were given, the later one last', same(order, [...all, late].map((a) => a.id)), order);
    await Promise.all([tab.close(), oldTab.close()]);
});

scenario('an answer kept by an open tab of an earlier version, with the computer there', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const late = feed();
    c.expect(late);
    const oldTab = await browser.open(`${g.url}/blank`);
    // That tab may be asleep by now, and nothing else happens in this one.
    await writeOldList(oldTab, [late]);
    c.check('this tab sends it by itself', await until(() => late.held() === 1, 10_000), await tab.run(inPage.all));
    await oldTab.close();
});

for (const [title, query, moved] of [
    ['no room to copy any', 'room=0', false],
    ['no room to copy any, and a disk that fails', 'room=0&disk=refused', false],
    ['room to copy two at a time, and a disk that fails', 'room=1400&disk=refused', true],
]) scenario(`answers an earlier version kept: ${title}`, async (c) => {
    const g = await c.device();
    const all = inARow(5);
    c.expect(...all);
    const tab = await browser.open(`${g.url}/blank`);
    await writeOldList(tab, all);
    g.rule = GONE;
    await tab.go(`${g.url}/?${query}`);
    await tab.run(() => t.answersRead);
    c.check('they are there, in the order given', same(await tab.run(inPage.all), all.map((a) => a.id)), await tab.run(inPage.all));
    c.check('…and the page may be closed', await tab.run(() => t.allAnswers().every((a) => t.isStored(a.id))));
    const left = () => tab.run((key) => JSON.parse(localStorage.getItem(key) ?? '[]').length, OLD_LIST);
    if (!query.includes('refused')) {
        c.check('the disk has them, and then the old list lets them go', await until(async () => (await tab.run(inPage.stored)).disk?.length === 5 && await left() === 0), [await tab.run(inPage.stored), await left()]);
    } else if (moved) {
        const { first } = await tab.run(inPage.stored);
        c.check('all are moved: what has gone over makes room for the next', first.length === 5 && await left() === 0, [first.length, await left()]);
    } else {
        c.check('they stay in the old list', await left() === 5, await left());
    }
    await c.back(g, tab);
    c.check('back: they are sent', await until(async () => (await tab.run(inPage.all)).length === 0), await tab.run(inPage.all));
    c.check('…in the order given', same(g.log.filter((r) => r.id && r.reached).map((r) => r.id), all.map((a) => a.id)));
    c.check('…and the old list is gone', await until(async () => await left() === 0, 5_000), await left());
    await tab.close();
});

scenario('answers an earlier version kept: room for the later one only, and a disk that fails', async (c) => {
    const g = await c.device();
    const all = [feed(), drill()];
    c.expect(...all);
    const tab = await browser.open(`${g.url}/blank`);
    await writeOldList(tab, all);
    g.rule = GONE;
    const order = () => tab.run(inPage.all);
    const left = () => tab.run((key) => JSON.parse(localStorage.getItem(key) ?? '[]').length, OLD_LIST);
    // More than the round takes, less than the answer to the question.
    const [small, big] = [370, 550];
    await tab.go(`${g.url}/?room=${small}&disk=refused`);
    await tab.run(() => t.answersRead);
    c.check('the later one does not go ahead', await left() === 2, await left());
    await tab.go(`${g.url}/?room=0&disk=refused`);
    await tab.run(() => t.answersRead);
    c.check('…so the next start of the page has them in the order given', same(await order(), all.map((a) => a.id)), await order());
    await tab.go(`${g.url}/?room=${big}&disk=refused`);
    await tab.run(() => t.answersRead);
    c.check('with room for the first, both go over', await left() === 0, await left());
    await c.back(g, tab);
    c.check('back: they are sent in that order', await until(() => all.every((a) => a.held() === 1), 10_000) && same(g.log.filter((r) => r.id && r.reached).map((r) => r.id), all.map((a) => a.id)));
    await tab.close();
});

scenario('the site\'s data is cleared under an open page', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    g.rule = GONE;
    const all = [feed(), rating(newCard()), drill()];
    c.expect(...all);
    for (const a of all) await c.give(tab, a);
    await until(async () => (await tab.run(inPage.stored)).disk?.length === 3);
    const other = await browser.open(`${g.url}/blank`);
    await other.run(async () => {
        localStorage.clear();
        await new Promise((ok) => { const r = indexedDB.deleteDatabase('terramentor-answers'); r.onsuccess = r.onerror = ok; });
    });
    c.check('the page writes down again what it holds', await until(async () => (await tab.run(inPage.stored)).disk?.length === 3, 20_000), await tab.run(inPage.stored));
    c.check('…and still says that it waits', same(await tab.run(inPage.waiting), all.map((a) => a.id)));
    await c.back(g, tab);
    c.check('back: they are sent', await until(async () => (await tab.run(inPage.all)).length === 0), await tab.run(inPage.all));
    await other.close();
});

/** From now on this page is told of no clearing (`phone` listens for it). */
const deaf = () => { window.deaf = true; };
/** The site's data goes from under the page's own feet: no other page did it, so no `storage` event says so. */
const clearUnheard = () => new Promise((ok) => {
    localStorage.clear();
    const r = indexedDB.deleteDatabase('terramentor-answers');
    r.onsuccess = r.onerror = ok;
});
scenario('the site\'s data is cleared, which the page is not told, and one more answer is given', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    g.rule = GONE;
    const before = [feed(), rating(newCard()), drill()], next = feed();
    c.expect(...before, next);
    for (const a of before) await c.give(tab, a);
    await until(async () => (await tab.run(inPage.stored)).disk?.length === 3);
    await tab.run(clearUnheard);
    const all = [...before, next].map((a) => a.id);
    const first = await tab.run((a) => { void t.giveAnswer(a); return t.allAnswers().filter(({ id }) => localStorage.getItem(`terramentor.answer.${id}`)).map(({ id }) => id); }, next.answer);
    c.check('before the press returns, what the page held is written down again', same(first, all), first);
    c.check('…and then it is on the disk', await until(async () => (await tab.run(inPage.stored)).disk?.length === 4, 10_000), await tab.run(inPage.stored));
    c.check('…and holds all four, in the order given', same(await tab.run(inPage.waiting), all), await tab.run(inPage.waiting));
    await c.back(g, tab);
    c.check('back: they are sent', await until(async () => (await tab.run(inPage.all)).length === 0), await tab.run(inPage.all));
});

scenario('the site\'s data is cleared, which the page is not told, and the learner comes back to it', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    g.rule = GONE;
    const a = feed();
    c.expect(a);
    await c.give(tab, a);
    await until(async () => (await tab.run(inPage.stored)).disk?.length === 1);
    // From here on nothing is tried: only the learner's return makes the page look.
    c.check('the page has found no connection', await until(() => tab.run(() => t.serverDown())));
    await tab.run(clearUnheard);
    await tab.run(() => { document.dispatchEvent(new Event('visibilitychange')); });
    c.check('the page writes down again what it held', await until(async () => (await tab.run(inPage.stored)).disk?.length === 1, 20_000), await tab.run(inPage.stored));
    await tab.go(g.url + '/');
    await c.back(g, tab);
    c.check('…so it can be closed: the next start sends it', await until(() => a.held() === 1, 10_000));
});

scenario('the site\'s data is cleared while the page reads, or a moment later on the disk', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    g.rule = GONE;
    const a = feed();
    c.expect(a);
    await c.give(tab, a);
    await until(async () => (await tab.run(inPage.stored)).disk?.length === 1);
    const first = await tab.run(async () => {
        const read = t.readAnswers();
        localStorage.clear();
        await read;
        return Object.keys(localStorage).filter((k) => k.startsWith('terramentor.answer.')).length;
    });
    c.check('cleared after the read began: written down again when it ends', first === 1, first);
    // The disk has it by now, and is cleared only then.
    await tab.run(() => t.readAnswers());
    await sleep(500);
    await tab.run(() => new Promise((ok) => { const r = indexedDB.deleteDatabase('terramentor-answers'); r.onsuccess = r.onerror = ok; }));
    await tab.go(g.url + '/');
    await c.back(g, tab);
    c.check('the disk cleared later: the next start of the page still sends it', await until(() => a.held() === 1, 10_000));
});

scenario('the site\'s data is cleared, and one tab holds an answer the other has not read', async (c) => {
    const g = await c.device();
    const [one, two] = [await c.open(g), await c.open(g)];
    g.rule = GONE;
    const [early, fromTwo, fromOne] = [feed(), feed(), feed()];
    c.expect(early, fromTwo, fromOne);
    await c.give(one, early);
    await until(() => one.run(() => t.serverDown()));
    // From now on this tab is slow to look: its timers rest, as a hidden tab's do, and for an hour, since a minute
    // is a second here. A look set before that is over first.
    await one.run(async () => {
        const own = window.setTimeout;
        window.setTimeout = (f, ms, ...a) => own(f, ms === 50 ? 3_600_000 : ms, ...a);
        await new Promise((ok) => own(ok, 60));
        await t.sendWaiting();
        await t.readAnswers();
    });
    await c.give(two, fromTwo);
    await c.give(one, fromOne);
    const all = [early.id, fromTwo.id, fromOne.id];
    c.check('one tab knows all three, the other its own', await until(async () => same(await two.run(inPage.all), all), 10_000) && same(await one.run(inPage.all), [early.id, fromOne.id]), await one.run(inPage.all));
    // Nobody tells this tab. The other has seen it, and has put the number back before this one looks.
    await two.run(deaf);
    await one.run(clearUnheard);
    await one.run(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await sleep(1_000);
    await two.run(() => t.readAnswers());
    c.check('it is not lost', same(await two.run(inPage.all), all), await two.run(inPage.all));
    await c.back(g, two);
});

scenario('the site\'s data is cleared, on the disk only after the page has written there again', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    g.rule = GONE;
    const a = feed();
    c.expect(a);
    await c.give(tab, a);
    await until(async () => (await tab.run(inPage.stored)).disk?.length === 1);
    // All of it by the page's own clock, and looked at in the moment the disk is gone: ten seconds after
    // the first clearing the page puts everything back by itself.
    const first = await tab.run(async () => {
        localStorage.clear();
        document.dispatchEvent(new Event('visibilitychange'));
        await t.readAnswers();
        await new Promise((ok) => setTimeout(ok, 500));
        await new Promise((ok, bad) => { const r = indexedDB.deleteDatabase('terramentor-answers'); r.onsuccess = ok; r.onerror = () => bad(r.error); });
        return Object.keys(localStorage).filter((k) => k.startsWith('terramentor.answer.')).map((k) => JSON.parse(localStorage.getItem(k)).id);
    });
    c.check('its first copy is all there is', same(first, [a.id]), first);
    c.check('…and it is on the disk again, with nothing pressed', await until(async () => { const now = await tab.run(inPage.stored); return now.first.length === 0 && same(now.disk, [a.id]); }, REWRITTEN_MS), await tab.run(inPage.stored));
    await c.back(g, tab);
});

for (const [title, sinceOpen] of [['one tab sees it, and another was open too', false], ['one tab sees it, and another is opened right after', true]]) {
    scenario(`the site's data is cleared, on the disk a moment later: ${title}`, async (c) => {
        const g = await c.device();
        const one = await c.open(g);
        let two = sinceOpen ? null : await c.open(g);
        g.rule = GONE;
        const all = [feed(), rating(newCard())], ids = all.map((a) => a.id);
        c.expect(...all);
        for (const a of all) await c.give(one, a);
        await until(async () => (await one.run(inPage.stored)).disk?.length === 2);
        if (two) c.check('both hold what waits', await until(async () => same(await two.run(inPage.all), ids), 10_000), await two.run(inPage.all));
        await two?.run(deaf);
        await one.run(() => { localStorage.clear(); document.dispatchEvent(new Event('visibilitychange')); });
        two ??= await c.open(g);
        await sleep(1_000);
        await two.run(() => t.readAnswers());
        await one.run(() => new Promise((ok) => { const r = indexedDB.deleteDatabase('terramentor-answers'); r.onsuccess = r.onerror = ok; }));
        for (const tab of [one, two]) await tab.run(() => t.readAnswers());
        const held = [await one.run(inPage.all), await two.run(inPage.all)];
        c.check('each still holds what waits', held.every((h) => same(h, ids)), held);
        await one.close();
        await two.go(g.url + '/');
        await c.back(g, two);
        c.check('…and the next start of the page sends it', await until(() => all.every((a) => a.held() === 1), 10_000));
    });
}

scenario('the site\'s data is cleared, and the storage never had room for the number', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    g.rule = GONE;
    await tab.run(() => { const own = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'terramentor.lastAnswer') throw new DOMException('no room', 'QuotaExceededError'); own.call(this, k, v); }; });
    const a = feed();
    c.expect(a);
    await c.give(tab, a);
    await until(async () => { const s = await tab.run(inPage.stored); return s.disk?.length === 1 && s.first.length === 0; });
    const other = await browser.open(`${g.url}/blank`);
    await other.run(clearUnheard);
    await until(async () => (await tab.run(inPage.stored)).disk?.length === 1, 5_000);
    await tab.run(() => t.readAnswers());
    c.check('what the page holds is not lost', same(await tab.run(inPage.all), [a.id]) && (await tab.run(inPage.stored)).disk?.length === 1, await tab.run(inPage.stored));
    await c.back(g, tab);
    await other.close();
});

/** Counts how often a page turns to its two storages. */
const countUse = () => {
    window.used = 0;
    for (const [of, act] of [[Storage.prototype, 'setItem'], [Storage.prototype, 'removeItem'], [IDBObjectStore.prototype, 'put'], [IDBObjectStore.prototype, 'getAll']]) {
        const own = of[act];
        of[act] = function (...a) { window.used++; return own.apply(this, a); };
    }
};
scenario('the site\'s data is cleared under two open pages, and a third is opened', async (c) => {
    const g = await c.device();
    const tabs = [await c.open(g), await c.open(g)];
    g.rule = GONE;
    const all = [feed(), rating(newCard()), drill()], ids = all.map((a) => a.id);
    c.expect(...all);
    for (const [i, a] of all.entries()) await c.give(tabs[i % 2], a);
    const bothHold = async () => (await Promise.all(tabs.map((tab) => tab.run(inPage.all)))).every((held) => same(held, ids));
    c.check('both hold all three', await until(async () => await bothHold() && (await tabs[0].run(inPage.stored)).disk?.length === 3, 10_000));
    await Promise.all(tabs.map((tab) => tab.run(countUse)));
    /** Do they come to rest: two and a half seconds in which none turns to its storages? */
    const rest = async () => {
        const uses = () => Promise.all(tabs.map((tab) => tab.run(() => window.used)));
        let before = await uses();
        const quiet = await until(async () => { await sleep(2_500); const now = await uses(); const still = same(now, before); before = now; return still; }, 12_000);
        return [quiet, before];
    };
    const onDisk = async () => same((await tabs[0].run(inPage.stored)).disk?.sort(), [...ids].sort());
    await tabs[0].run(clearUnheard);
    await Promise.all(tabs.map((tab) => tab.run(() => { document.dispatchEvent(new Event('visibilitychange')); })));
    // One of the two may have written there before the clearing came to the disk: then the look after it does.
    c.check('all are on the disk again', await until(onDisk, 20_000), await tabs[0].run(inPage.stored));
    let [quiet, uses] = await rest();
    c.check('…and the two come to rest', quiet, uses);
    const third = await c.open(g);
    await third.run(countUse);
    tabs.push(third);
    [quiet, uses] = await rest();
    c.check('…with a third beside them too', quiet, uses);
    // The first copies stay while the disk may still be cleared; later the next look takes them away.
    await Promise.all(tabs.map((tab) => tab.run(() => { const own = performance.now.bind(performance); performance.now = () => own() + 11_000; return t.readAnswers(); })));
    [quiet, uses] = await rest();
    c.check('…and once the clearing is over', quiet, uses);
    // A page that missed this look takes its copies away at its own, 10.5 s after it noticed the clearing (`whenOver`).
    const onlyThere = async () => await onDisk() && (await tabs[0].run(inPage.stored)).first.length === 0;
    c.check('the disk has them all, and nothing is left beside it', await until(onlyThere, 20_000), await tabs[0].run(inPage.stored));
    c.check('each page holds them, in the order given', await bothHold(), await Promise.all(tabs.map((tab) => tab.run(inPage.all))));
    await c.back(g, tabs[0]);
    c.check('back: they are sent', await until(async () => (await tabs[0].run(inPage.all)).length === 0), await tabs[0].run(inPage.all));
});

scenario('the site\'s data is cleared, and the disk fails', async (c) => {
    const g = await c.device();
    const tab = await c.open(g, 'disk=refused');
    g.rule = GONE;
    const a = feed();
    c.expect(a);
    await c.give(tab, a);
    const other = await browser.open(`${g.url}/blank`);
    await other.run(() => localStorage.clear());
    c.check('what the page holds is in localStorage again', await until(async () => same((await tab.run(inPage.stored)).first, [a.id]), 5_000), await tab.run(inPage.stored));
    c.check('…and the learner is not asked to keep the page open', await tab.run((id) => t.isStored(id) && !t.isOnlyHere(id), a.id) && same(await tab.run(() => t.unkept), []));
    await c.back(g, tab);
    await other.close();
});

scenario('entries this version cannot read', async (c) => {
    const g = await c.device();
    const a = feed();
    c.expect(a);
    const tab = await c.open(g);
    g.rule = GONE;
    await c.give(tab, a);
    await tab.run(async (newer) => {
        localStorage.setItem(`terramentor.answer.${newer.id}`, JSON.stringify(newer));
        localStorage.setItem('terramentor.answer.damaged', '{"id":"dam');
        const db = await new Promise((ok) => { const r = indexedDB.open('terramentor-answers', 1); r.onsuccess = () => ok(r.result); });
        const tx = db.transaction('answers', 'readwrite');
        tx.objectStore('answers').put({ ...newer, id: 'newer-2' });
        await new Promise((ok) => { tx.oncomplete = ok; });
        db.close();
    }, { ...a.answer, id: 'newer-1', seq: 9, kind: 'hologram' });
    await tab.go(g.url + '/');
    await tab.run(() => t.answersRead);
    await c.back(g, tab);
    c.check('the one beside them is sent', await until(async () => a.held() === 1 && (await tab.run(inPage.all)).length === 0));
    const s = await tab.run(async () => ({ first: Object.keys(localStorage).filter((k) => k.startsWith('terramentor.answer.')).map((k) => k.slice(19)).sort() }));
    const { disk } = await tab.run(() => new Promise((ok) => { const r = indexedDB.open('terramentor-answers', 1); r.onsuccess = () => { const all = r.result.transaction('answers').objectStore('answers').getAllKeys(); all.onsuccess = () => { r.result.close(); ok({ disk: all.result }); }; }; }));
    c.check('what a newer version wrote is neither sent nor thrown away', same(s.first, ['damaged', 'newer-1']) && same(disk, ['newer-2']) && !g.log.some((r) => /^newer/.test(r.id ?? '')), { s, disk });
});

scenario('an answer the server refuses', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const [liveCard, lateCard] = [newCard(), newCard()];
    softDelete('flashcards', liveCard);
    const live = rating(liveCard);
    const got = await c.give(tab, live);
    c.check('while the screen waits, it gets the server\'s words', got.status === 404 && typeof got.refusal === 'string' && !!got.refusal, got);
    c.check('…and nothing is kept: the learner is there to answer again', same(await tab.run(inPage.all), []));

    g.rule = GONE;
    const lateOne = rating(lateCard), quiet = firstQuestions(), after = feed();
    for (const a of [lateOne, quiet, after]) await c.give(tab, a);
    softDelete('flashcards', lateCard);
    softDelete('nodes', quiet.answer.node[0]);
    c.expect(after);
    await c.back(g, tab);
    c.check('one that waited does not hold up the next', await until(() => after.held() === 1));
    c.check('it is no longer called waiting', await until(async () => (await tab.run(inPage.waiting)).length === 0, 10_000));
    const kept = await tab.run(() => t.allAnswers().map((a) => [a.id, a.refused]));
    c.check('…but it is not thrown away, and says why', kept.length === 1 && kept[0][0] === lateOne.id && typeof kept[0][1] === 'string' && !!kept[0][1], kept);
    c.check('a round of guesses that counts nowhere is dropped', !kept.some(([id]) => id === quiet.id));
    const told = (await tab.run(inPage.settled)).filter((s) => s.id === lateOne.id);
    c.check('the learner is told once', told.length === 1 && told[0].outcome === 'refused' && !told[0].watched, told);
    await tab.run(() => t.sendWaiting());
    await tab.run(() => t.sendWaiting());
    c.check('…once, however often it is tried', (await tab.run(inPage.settled)).filter((s) => s.id === lateOne.id).length === 1);
    c.check('…and this page does not ask the server about it again', g.sendsOf(lateOne.id).filter((r) => r.reached).length === 1, g.sendsOf(lateOne.id));

    restore('flashcards', lateCard);
    c.expect(lateOne);
    await tab.go(g.url + '/');
    c.check('its card comes back out of the bin: the next start of the page sends it', await until(async () => lateOne.held() === 1 && (await tab.run(inPage.all)).length === 0), await tab.run(inPage.all));
});

scenario('an answer refused while another tab was sending', async (c) => {
    const g = await c.device();
    const [mine, other] = [await c.open(g), await c.open(g)];
    g.rule = GONE;
    const card = newCard(), late = rating(card);
    await c.give(mine, late);
    await until(async () => (await other.run(inPage.all)).length === 1);
    softDelete('flashcards', card);
    g.rule = UP;
    await other.run(() => t.sendWaiting());
    const told = async (tab) => (await tab.run(inPage.settled)).filter((s) => s.id === late.id);
    c.check('that tab hears it', await until(async () => (await told(other)).length === 1));
    c.check('the tab it was given in hears it too, with the server\'s words', await until(async () => (await told(mine)).length === 1, 5_000) && same(await told(mine), await told(other)), await told(mine));
    await mine.run(() => t.sendWaiting());
    await other.run(() => t.sendWaiting());
    c.check('…once each, and the server is asked once', (await told(mine)).length === 1 && (await told(other)).length === 1 && g.sendsOf(late.id).filter((r) => r.reached).length === 1, g.sendsOf(late.id));
    await mine.go(g.url + '/');
    await until(() => g.sendsOf(late.id).filter((r) => r.reached).length === 2);
    await mine.run(() => t.sendWaiting());
    c.check('the next start of the page asks once more, and says nothing', (await told(mine)).length === 0, await told(mine));
});

scenario('another tab sends an answer that is on its first way from this one, and hears first', async (c) => {
    const g = await c.device();
    const [mine, other] = [await c.open(g), await c.open(g)];
    const a = feed();
    c.expect(a);
    const told = async (tab) => (await tab.run(inPage.settled)).filter((s) => s.id === a.id).map((s) => s.outcome);
    let end, tries = 0;
    const ended = new Promise((ok) => { end = ok; });
    g.rule = (r) => (r.id === a.id && !tries++ ? { hold: ended } : 'pass');
    const given = c.give(mine, a);
    c.check('it is on its way from here', await until(() => tries === 1, 10_000));
    await until(async () => (await other.run(inPage.all)).length === 1);
    await other.run(() => t.sendWaiting());
    c.check('the other tab has it saved', a.held() === 1 && same(await told(other), ['recorded']), [a.held(), await told(other)]);
    c.check('…and it is gone from both', await until(async () => (await mine.run(inPage.all)).length === 0, 5_000), await mine.run(inPage.all));
    end();
    c.check('its own word comes: the screen has it, and so has what follows a save', (await given).saved === true && same(await told(mine), ['recorded']), [await given, await told(mine)]);
});

for (const [title, query, how] of [
    ['its own send fails', '', { status: 500 }],
    ['its own send is slow, and the screen has gone on', 'hurry', 'pass'],
]) scenario(`another tab saves an answer that is on its first way from this one: ${title}`, async (c) => {
    const g = await c.device();
    const [mine, other] = [await c.open(g, query), await c.open(g)];
    const a = feed();
    c.expect(a);
    const told = async (tab) => (await tab.run(inPage.settled)).filter((s) => s.id === a.id).map((s) => s.outcome);
    let end, tries = 0;
    const ended = new Promise((ok) => { end = ok; });
    g.rule = (r) => (r.id === a.id && !tries++ ? (how === 'pass' ? { hold: ended } : { ...how, after: ended }) : 'pass');
    const given = mine.run(async (answer) => {
        const { saved } = await t.giveAnswer(answer);
        return { saved, told: t.settled.length };
    }, a.answer);
    c.check('it is on its way from here', await until(() => tries === 1, 10_000));
    await until(async () => (await other.run(inPage.all)).length === 1);
    await other.run(() => t.sendWaiting());
    c.check('the other tab has it saved', a.held() === 1 && same(await told(other), ['recorded']), [a.held(), await told(other)]);
    if (how !== 'pass') end();
    c.check('the screen first gets its reply: the answer waits', same(await given, { saved: false, told: 0 }), await given);
    c.check('…and then hears that it is saved', await until(async () => (await told(mine)).length === 1, 5_000) && same(await told(mine), ['recorded']), await told(mine));
    end();
    await mine.run(() => t.sendWaiting());
    c.check('…once, and nothing waits', same(await told(mine), ['recorded']) && (await mine.run(inPage.all)).length === 0, [await told(mine), await mine.run(inPage.all)]);
});

for (const [title, query, how] of [
    ['its own send fails', '', { status: 500 }],
    ['its own send is lost, and the screen has gone on', 'hurry', { status: 502, type: 'text/html', body: '<h1>Bad gateway</h1>' }],
    ['its own send of what waited fails', 'locks=none', { status: 500 }],
    ['its own send of what waited meets a server that wants none now', 'locks=none', { status: 429 }],
]) scenario(`an answer refused in another tab while this one is sending it: ${title}`, async (c) => {
    const g = await c.device();
    const [mine, other] = [await c.open(g, query), await c.open(g, query)];
    const card = newCard(), late = rating(card);
    const told = async (tab) => (await tab.run(inPage.settled)).filter((s) => s.id === late.id);
    const waited = query === 'locks=none';
    if (waited) {
        g.rule = GONE;
        await c.give(mine, late);
    }
    let end, tries = 0;
    const ended = new Promise((ok) => { end = ok; });
    g.rule = (r) => (r.id === late.id && !tries++ ? { ...how, after: ended } : 'pass');
    // What the screen has been told of it by the time it has its reply.
    const given = waited ? mine.run(() => { dispatchEvent(new Event('online')); }) : mine.run(async (a, rate, of) => {
        const at = new Date();
        const { saved } = await t.giveAnswer({ ...a, body: t.computeSrsUpdate(of, rate, at), at: at.getTime() });
        return { saved, told: t.settled.length };
    }, late.answer, late.rate, late.card);
    c.check('it is on its way from here', await until(() => tries === 1, 10_000));
    await until(async () => (await other.run(inPage.all)).length === 1);
    softDelete('flashcards', card);
    await other.run(() => t.sendWaiting());
    c.check('the other tab hears the refusal', await until(async () => (await told(other)).length === 1, 10_000), g.sendsOf(late.id));
    c.check('this one knows of it, and waits for its own word', await until(() => mine.run((id) => !!t.allAnswers().find((a) => a.id === id)?.refused, late.id), 10_000) && (await told(mine)).length === 0, await told(mine));
    end();
    if (!waited) c.check('the screen first gets its reply: the answer waits', same(await given, { saved: false, told: 0 }), await given);
    c.check('its own send has ended without one: the learner is told, in the server\'s words', await until(async () => (await told(mine)).length === 1, 10_000) && same(await told(mine), await told(other)), await told(mine));
    await c.back(g, mine);
    await mine.run(() => t.sendWaiting());
    c.check('…once, and the server is not asked again', (await told(mine)).length === 1 && g.sendsOf(late.id).filter((r) => r.reached).length === 1, g.sendsOf(late.id));
});

scenario('a refused answer whose card never comes back', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const card = newCard();
    const a = rating(card);
    g.rule = GONE;
    await c.give(tab, a);
    softDelete('flashcards', card);
    await c.back(g, tab);
    c.check('refused, it stays', await until(async () => (await tab.run(() => t.allAnswers()[0]?.refused)) !== undefined));
    const nextStart = async (days) => {
        const before = g.sendsOf(a.id).length;
        await tab.go(`${g.url}/?clock=${days * DAY}`);
        await until(() => g.sendsOf(a.id).length > before && g.sendsOf(a.id).at(-1).outcome);
        await tab.run(() => t.sendWaiting());
        return g.sendsOf(a.id).length - before;
    };
    c.check('a start of the page 29 days later asks once more, and it still stays', (await nextStart(29)) === 1 && same(await tab.run(inPage.all), [a.id]), await tab.run(inPage.all));
    c.check('31 days later it asks a last time', (await nextStart(31)) === 1);
    c.check('…and it is off the phone', await until(async () => { const s = await tab.run(inPage.stored); return s.first.length + s.disk.length === 0; }, 5_000) && same(await tab.run(inPage.all), []), await tab.run(inPage.stored));
    c.check('nobody is told again', same(await tab.run(inPage.settled), []));
});

scenario('a refused answer, refused while the others are on their way', async (c) => {
    const g = await c.device();
    const tab = await c.open(g, 'hurry');
    const older = feed(), card = newCard(), late = rating(card);
    c.expect(older);
    g.rule = (r) => (r.id === older.id ? { status: 500 } : 'pass');
    await c.give(tab, older);
    await until(() => g.sendsOf(older.id).length >= 2);
    softDelete('flashcards', card);
    let passOlder, refuseLate;
    g.rule = (r) => (r.id === older.id && !passOlder ? { hold: new Promise((ok) => { passOlder = ok; }) }
        : r.id === late.id && !refuseLate ? { reply: new Promise((ok) => { refuseLate = ok; }) } : 'pass');
    c.check('the screen goes on before the server has answered', (await c.give(tab, late)).saved === false);
    await tab.run(() => { dispatchEvent(new Event('online')); });
    await until(() => passOlder);
    refuseLate();
    c.check('it is refused while an older one is being sent', await until(() => tab.run((id) => !!t.allAnswers().find((a) => a.id === id)?.refused, late.id)));
    passOlder();
    await until(() => older.held() === 1);
    await tab.run(() => t.sendWaiting());
    c.check('the server is not asked about it again', g.sendsOf(late.id).filter((r) => r.reached).length === 1, g.sendsOf(late.id));
    const told = (await tab.run(inPage.settled)).filter((s) => s.id === late.id);
    c.check('the learner is told once', told.length === 1 && told[0].outcome === 'refused', told);
});

scenario('a refused answer, asked about when the server fails', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const card = newCard(), a = rating(card);
    g.rule = GONE;
    await c.give(tab, a);
    softDelete('flashcards', card);
    await c.back(g, tab);
    c.check('refused, it stays', await until(async () => (await tab.run(() => t.allAnswers()[0]?.refused)) !== undefined));
    restore('flashcards', card);
    c.expect(a);
    let failed = 0;
    g.rule = (r) => (r.id === a.id && !failed++ ? { status: 500 } : 'pass');
    await tab.go(g.url + '/');
    await until(() => failed);
    c.check('its card is back, and the same page asks again after the failure', await until(() => a.held() === 1, 15_000), g.sendsOf(a.id));
});

scenario('a refused answer the server fails on again and again', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const card = newCard(), a = rating(card), later = rating(card);
    g.rule = GONE;
    await c.give(tab, a);
    softDelete('flashcards', card);
    await c.back(g, tab);
    c.check('refused, it stays', await until(async () => (await tab.run(() => t.allAnswers()[0]?.refused)) !== undefined));
    restore('flashcards', card);
    c.expect(a, later);
    const failing = (r) => (r.id === a.id ? { status: 500 } : 'pass');
    g.rule = failing;
    await tab.go(g.url + '/');
    await until(() => g.sendsOf(a.id).length >= 3);
    g.rule = GONE;
    await c.give(tab, later);
    await c.back(g, tab, failing);
    c.check('a later rating of the same card does not wait for it', await until(() => later.held() === 1, 15_000), g.sendsOf(later.id));
    const before = g.sendsOf(a.id).length;
    await until(async () => { await tab.run(() => { dispatchEvent(new Event('online')); }); return g.sendsOf(a.id).length >= before + 6; });
    c.check('the learner has been told that it failed, and is not told that it will be sent', same(await tab.run(() => t.stuck), []), g.sendsOf(a.id).length);
    await c.back(g, tab);
});

scenario('a refused answer, and a page started with no connection', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const card = newCard(), a = rating(card);
    g.rule = GONE;
    await c.give(tab, a);
    softDelete('flashcards', card);
    await c.back(g, tab);
    c.check('refused, it stays', await until(async () => (await tab.run(() => t.allAnswers()[0]?.refused)) !== undefined));
    restore('flashcards', card);
    c.expect(a);
    g.rule = GONE;
    await tab.go(g.url + '/');
    c.check('the page finds no connection', await until(() => tab.run(() => t.serverDown())));
    // Past the retry its first look had set: from here on only the connection can bring it.
    await sleep(7_000);
    await c.back(g, tab);
    c.check('its card is back, and so is the connection: it is asked about again', await until(() => a.held() === 1, 15_000), g.sendsOf(a.id));
});

scenario('the connection comes back while a try is failing', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const a = feed();
    c.expect(a);
    const tries = () => g.sendsOf(a.id).length;
    const nudge = () => tab.run(() => { dispatchEvent(new Event('online')); });
    g.rule = onAnswers({ status: 500 });
    await c.give(tab, a);
    // By now the pause after a failure is longer than the check below waits.
    await until(async () => { await nudge(); return tries() >= 5; });
    g.rule = onAnswers({ status: 500, after: 1_500 });
    const before = tries();
    await until(async () => { await nudge(); return tries() > before; });
    await c.back(g, tab);
    c.check('it is tried again at once, not after the pause of the one that failed', await until(() => a.held() === 1, 8_000), tries());
});

scenario('an answer that is dropped while others are being sent', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    g.rule = GONE;
    const [first, dropped, last] = [feed(), feed(), feed()];
    c.expect(first, last);
    for (const a of [first, dropped, last]) await c.give(tab, a);
    let release;
    g.rule = (r) => (r.id === first.id ? { hold: new Promise((ok) => { release = ok; }) } : 'pass');
    await tab.run(() => { dispatchEvent(new Event('online')); });
    await until(() => release);
    await tab.run((id) => t.forgetAnswer(id), dropped.id);
    release();
    c.check('the others arrive', await until(() => first.held() === 1 && last.held() === 1));
    c.check('it does not', g.sendsOf(dropped.id).filter((r) => r.reached).length === 0 && dropped.held() === 0, g.sendsOf(dropped.id));
});

scenario('an answer refused, and given again under the same name', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const card = newCard();
    const a = rating(card);
    c.expect(a);
    softDelete('flashcards', card);
    c.check('refused while the screen waits', (await c.give(tab, a)).status === 404);
    restore('flashcards', card);
    g.rule = GONE;
    await c.give(tab, a);
    await tab.run(() => t.readAnswers());
    c.check('given again with no connection, it waits like any other', same(await tab.run(inPage.waiting), [a.id]), await tab.run(inPage.all));
    await tab.go(g.url + '/');
    await tab.run(() => t.answersRead);
    c.check('…on the next page too', same(await tab.run(inPage.waiting), [a.id]), await tab.run(inPage.all));
    await c.back(g, tab);
    c.check('…and is saved', await until(async () => a.held() === 1 && (await tab.run(inPage.all)).length === 0));
});

scenario('an answer taken back while the server is refusing it', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const card = newCard();
    const a = rating(card);
    g.rule = GONE;
    await c.give(tab, a);
    softDelete('flashcards', card);
    let release;
    g.rule = (r) => (r.id === a.id ? { hold: new Promise((ok) => { release = ok; }) } : 'pass');
    await tab.run(() => { dispatchEvent(new Event('online')); });
    await until(() => release);
    await tab.run((id) => t.forgetAnswer(id), a.id);
    release();
    await until(() => g.sendsOf(a.id).some((r) => r.outcome));
    await tab.run(() => t.sendWaiting());
    c.check('the server did refuse it', g.sendsOf(a.id).at(-1).outcome === 'refused', g.sendsOf(a.id));
    c.check('nobody is told, and it is not kept', same(await tab.run(inPage.settled), []) && same(await tab.run(inPage.all), []), await tab.run(inPage.settled));
});

/** The card as a list of the server's gives it. */
const listed = (id) => db.prepare('SELECT flashcards.*, 0 AS fromTheServer FROM flashcards WHERE id = ?').get(id);
const SCHEDULE = ['next_review', 'last_reviewed', 'review_count', 'stability', 'state', 'lapses', 'last_interval'];
const scheduleOf = (card) => SCHEDULE.map((f) => card[f] ?? null);

scenario('a card rated and taken back on a review screen, with no connection', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const [kept, back] = [newCard(), newCard()];
    const asItWas = scheduleOf(cardOf(back));
    // The course page was open before.
    await tab.run((id) => t.api.getNodes(id).then(() => { }), pid);
    g.rule = GONE;
    const rate = (card, how) => tab.run(async (row, rating) => { (window.given ??= {})[row.id] = null; const r = await t.rateCard(row, rating, 0.9); window.given[row.id] = r.given; return { card: r.card, backAt: r.backAt, name: r.given.name }; }, listed(card), how);
    const [one, two] = [await rate(kept, 'easy'), await rate(back, 'again')];
    c.check('the screen gets the card as rated', one.card.review_count === 1 && Date.parse(one.card.next_review) > Date.now() + DAY && one.backAt === null, one);
    c.check('…and one rated Again comes back in this session', two.backAt > Date.now() && two.backAt < Date.now() + HOUR, two.backAt);
    const lists = () => tab.run(async (rows) => ({
        all: (await t.cardsAsRated(async () => rows)).map((r) => [r.id, r.review_count]),
        due: (await t.cardsAsRated(async () => rows, { due: true })).map((r) => r.id),
    }), [listed(kept), listed(back)]);
    const rated = await lists();
    c.check('a list from the server shows both as rated here', same(rated.all, [[kept, 1], [back, 1]]), rated);
    c.check('…and one of cards to review leaves them out', same(rated.due, []), rated);
    const other = await tab.run(async (row) => (await t.cardsAsRated(async () => [row], { due: true })).map((r) => r.review_count), { ...listed(kept), uuid: randomUUID() });
    c.check('…but not another card that has the number of one of them', same(other, [0]), other);

    // Taken back while a list is on its way: it was asked for when the card was rated.
    const during = await tab.run(async (rows) => {
        let come;
        const list = t.cardsAsRated(() => new Promise((ok) => { come = () => ok(rows); }), { due: true });
        await new Promise((ok) => setTimeout(ok, 50));
        window.undone = await t.unrateCard(window.given[rows[1].id]);
        come();
        return (await list).map((r) => [r.id, r.review_count]);
    }, [listed(kept), listed(back)]);
    c.check('one taken back while a list loads is in it, unrated', same(during, [[back, 0]]), during);
    c.check('the screen gets its schedule back', same(scheduleOf(await tab.run(() => window.undone)), asItWas), await tab.run(() => window.undone));
    c.check('…and not its text, which may have been edited since', await tab.run(() => !('front' in window.undone) && !('back' in window.undone)));
    // Composed by the server before the rating reached it, and here only after.
    await tab.run((rows) => {
        window.list = t.cardsAsRated(() => new Promise((ok) => { window.come = () => ok(rows); }), { due: true });
        return new Promise((ok) => setTimeout(ok, 50));
    }, [listed(kept), listed(back)]);
    await c.back(g, tab);
    c.check('back: both leave', await until(async () => (await tab.run(inPage.all)).length === 0), await tab.run(inPage.all));
    const overtaken = await tab.run(async () => { window.come(); return (await window.list).map((r) => r.id); });
    c.check('a card whose rating arrives while a list is on its way is not in that list again', same(overtaken, [back]), overtaken);
    c.check('the server has the one rating, once', logOf(kept).length === 1 && cardOf(kept).review_count === 1);
    c.check('…and the other card as it was', logOf(back).length === 0 && same(scheduleOf(cardOf(back)), asItWas), scheduleOf(cardOf(back)));
    const sent = g.sendsOf(one.name).at(-1)?.name;
    c.check('the rating says which card and topic it means', same(sent?.card, [kept, uuidOf('flashcards', kept)]) && same(sent?.node, [cardOf(kept).node_id, uuidOf('nodes', cardOf(kept).node_id)]), sent);
});

/** Rate a card on a review screen of this page; its name comes back. */
const rateOn = (tab, row, how) => tab.run(async (card, rating) => (await t.rateCard(card, rating, 0.9)).given.name, row, how);

scenario('a card rated on two devices, seen on the one whose rating waits', async (c) => {
    // Its clock is five hours ahead, and it has read the server's.
    const [g, laptopWay] = [await c.device(), await c.device()];
    const [tab, laptop] = [await c.open(g, `clock=${5 * HOUR}`), await c.open(laptopWay)];
    await tab.run(() => t.api.getBuild());
    const [once, twice, since] = [newCard(), newCard(), newCard()];
    const asRead = [once, twice, since].map(listed);
    for (const card of [once, twice, twice]) {
        const a = rating(card, 'again');
        c.expect(a);
        await c.give(laptop, a);
    }
    // The server's clock is known to the second.
    await sleep(2_500);
    g.rule = GONE;
    for (const row of asRead) await rateOn(tab, row, 'easy');
    await sleep(2_500);
    const last = rating(since, 'again');
    c.expect(last);
    await c.give(laptop, last);
    const rows = [once, twice, since].map(listed);
    c.check('the other device\'s ratings are at the server, these are not', same(rows.map((r) => r.review_count), [1, 2, 1]), rows.map((r) => r.review_count));
    const due = await tab.run(async (list) => (await t.cardsAsRated(async () => list, { due: true })).map((r) => r.id), rows);
    c.check('a card the other device rated before is not asked again here, however often it was', !due.includes(once) && !due.includes(twice), due);
    c.check('…and one it has rated since is as it left it', same(due, [since]), due);
    await c.back(g, tab);
    c.check('back: the server has them in the order they were given', await until(() => same([once, twice, since].map((id) => logOf(id).map((r) => r.rating).join('')), ['14', '114', '41']), 20_000), [once, twice, since].map((id) => logOf(id).map((r) => r.rating).join('')));
});

scenario('a rating the server refuses', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const card = newCard();
    const row = listed(card);
    g.rule = GONE;
    await rateOn(tab, row, 'easy');
    const counts = () => tab.run(async (r) => (await t.cardsAsRated(async () => [r], { due: true })).map((x) => x.review_count), row);
    c.check('while it waits its card is done', same(await counts(), []), await counts());
    softDelete('flashcards', card);
    await c.back(g, tab);
    c.check('refused, it stays', await until(async () => (await tab.run(() => t.allAnswers()[0]?.refused)) !== undefined));
    c.check('…and its card is to be reviewed', same(await counts(), [0]), await counts());
    g.rule = GONE;
    await tab.go(g.url + '/');
    await tab.run(() => t.answersRead);
    c.check('…after a reload too', same(await counts(), [0]) && (await tab.run(inPage.all)).length === 1, await counts());
});

scenario('a list asked for while the disk is still being read', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const card = newCard();
    const row = listed(card);
    g.rule = GONE;
    const name = await rateOn(tab, row, 'easy');
    c.check('the rating is on the disk alone', await until(async () => { const kept = await tab.run(inPage.stored); return kept.first.length === 0 && same(kept.disk, [name]); }), await tab.run(inPage.stored));
    await tab.go(`${g.url}/?disk=slow-reads`);
    const [known, due] = await tab.run(async (r) => { const at = t.allAnswers().length; return [at, (await t.cardsAsRated(async () => [r], { due: true })).length]; }, row);
    c.check('the card is not asked again', due === 0, { known, due });
    await c.back(g, tab);
    await until(() => logOf(card).length === 1);
});

for (const [title, ask] of [
    ['the stream', (_, node) => t.api.getFeed([], 15, { kind: 'node', id: node }).then((page) => page.items.map((i) => i.card?.id))],
    ['a course\'s cards to review', (project) => t.api.getDueFlashcards(project).then((cards) => cards.map((r) => r.id))],
    ['every course\'s cards to review', () => t.api.getAllDueFlashcards().then((cards) => cards.map((r) => r.id))],
]) scenario(`a card met in ${title} alone`, async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const node = topic(), card = newCard(node);
    feed(node);
    // Reviewed before and due again: the day's allowance of new cards is spent by the scenarios before this one.
    db.prepare("UPDATE flashcards SET review_count = 1, state = 2, stability = 3, stability_fast = 3, fsrs_difficulty = 5, last_interval = 3, last_reviewed = ?, next_review = ? WHERE id = ?")
        .run(new Date(Date.now() - 4 * DAY).toISOString(), new Date(Date.now() - DAY).toISOString(), card);
    const ids = await tab.run(ask, pid, node);
    c.check('it is there', ids.includes(card), { card, ids });
    g.rule = GONE;
    const name = await rateOn(tab, listed(card), 'good');
    const kept = await tab.run((id) => t.allAnswers().find((a) => a.id === id)?.node, name);
    c.check('its rating says which topic it means', same(kept, [node, uuidOf('nodes', node)]), kept);
    await c.back(g, tab);
    await until(() => logOf(card).length === 1);
});

scenario('a question met in the stream alone', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const node = topic();
    feed(node);
    const [kinds, name] = await tab.run(async (id) => { const page = await t.api.getFeed([], 15, { kind: 'node', id }); return [page.items.map((i) => i.kind), t.topicName(id)]; }, node);
    c.check('it is there, with no flashcard beside it', kinds.includes('question') && !kinds.includes('flashcard'), kinds);
    c.check('the page knows which topic it is of', same(name, [node, uuidOf('nodes', node)]), name);
});

scenario('minutes studied', async (c) => {
    const g = await c.device();
    const tab = await c.open(g);
    const [node, other] = [topic(), topic()];
    // To the minute: the suite's own running time is counted too.
    const held = (id) => Math.round(count('SELECT COALESCE(SUM(active_ms), 0) AS n FROM study_time WHERE node_id = ?', id) / MIN);
    let ahead = 0;
    // The browser of this suite is on nobody's screen.
    const here = () => { for (const [name, value] of [['hasFocus', () => true], ['visibilityState', 'visible']]) Object.defineProperty(document, name, { value, configurable: true }); };
    /** The course page, which says which topics these are. It is all that comes through where the rest does not. */
    const outline = async () => {
        const was = g.rule;
        g.rule = (r) => (r.path === `/api/projects/${pid}/nodes` ? 'pass' : was(r));
        await tab.run((p) => t.api.getNodes(p).then(() => { }), pid);
        g.rule = was;
    };
    const open = async (id, named = true) => {
        await tab.run(here);
        await tab.run((ms) => setClock(ms), ahead);
        if (named) await outline();
        await tab.run((n) => t.study(n), id);
        await tab.run(() => new Promise((ok) => setTimeout(ok, 100)));
    };
    const use = () => tab.run(() => { dispatchEvent(new Event('pointerdown')); });
    /** So many minutes, one action a minute. */
    const study = async (min) => { await tab.run(() => { dispatchEvent(new Event('focus')); }); await use(); for (let i = 0; i < min; i++) { ahead += MIN; await tab.run((ms) => setClock(ms), ahead); await use(); } };
    const leave = () => tab.run(() => { dispatchEvent(new Event('pagehide')); });
    const shown = () => tab.run(() => Number(document.querySelector('main').textContent) / 60_000);

    await open(node);
    const before = await until(async () => { const n = await shown(); return Number.isFinite(n) ? { n } : null; });
    await study(2);
    await leave();
    c.check('with a connection they are at the server when the page is left', await until(() => held(node) === 2), held(node));
    c.check('…and the page shows them once', await until(async () => (await shown()) - before.n >= 2) && (await shown()) - before.n < 3.5, [before.n, await shown()]);

    // Left while an earlier send is on its way.
    let release;
    g.rule = (r) => (r.path === '/api/study-time' && !release ? { hold: new Promise((ok) => { release = ok; }) } : 'pass');
    await study(1);
    await tab.run(() => { void t.flushStudyTime(); });
    await until(() => release);
    await study(1);
    // Read in the page's own `pagehide`: a page that is gone has no later.
    const writtenDown = await tab.run(() => {
        dispatchEvent(new Event('pagehide'));
        return t.allAnswers().filter((a) => a.kind === 'study-time').length;
    });
    c.check('left while a send is on its way: what came after it is written down before the page is gone', writtenDown === 2, writtenDown);
    c.check('…and goes too, without waiting for the first', await until(() => held(node) === 3), held(node));
    release();
    c.check('…and the one under way arrives', await until(() => held(node) === 4), held(node));

    // Two under way at once, and the reply to the first comes last.
    const total = await shown();
    let late;
    g.rule = (r) => (r.path === '/api/study-time' && !late ? { reply: new Promise((ok) => { late = ok; }) } : 'pass');
    await study(1);
    await tab.run(() => { void t.flushStudyTime(); });
    await until(() => held(node) === 5);
    await study(1);
    await leave();
    await until(async () => held(node) === 6 && (await tab.run(inPage.all)).length === 1);
    late();
    await until(async () => (await tab.run(inPage.all)).length === 0);
    c.check('two replies that cross: the page keeps the later total', [2, 2.5].includes((await shown()) - total), [total, await shown()]);
    g.rule = (r) => (r.path === '/api/study-time' ? 'half' : 'pass');
    await study(1);
    await leave();
    await until(async () => held(node) === 7 && (await tab.run(inPage.all)).length === 0);
    c.check('…and counts minutes whose reply came apart on the way', [3, 3.5].includes((await shown()) - total), [total, await shown()]);

    g.rule = GONE;
    await tab.run(() => fetch('/api/build').catch(() => t.api.getBuild()).catch(() => { }));
    await until(() => tab.run(() => t.serverDown()));
    const shownBefore = await shown();
    await study(3);
    await leave();
    await study(2);
    await leave();
    const waiting = await tab.run(() => t.waitingAnswers().map((a) => a.body.entries.map((e) => e.uuid)));
    c.check('with no connection they wait, each naming its topic', waiting.length === 2 && waiting.flat().every((u) => u === uuidOf('nodes', node)), waiting);
    c.check('…and the page counts them all the same', [5, 5.5].includes((await shown()) - shownBefore), [shownBefore, await shown()]);
    // What the half-minute timer does, with the page left open.
    const kept = () => tab.run(() => t.flushStudyTime().then(() => t.waitingAnswers().length));
    await study(1);
    c.check('half a minute more is not one more entry each time', (await kept()) === 2, await kept());
    await study(4);
    c.check('…but after five minutes they are written down', (await kept()) === 3, await kept());
    const three = await tab.run(inPage.waiting);
    await tab.go(g.url + '/');
    await tab.run(() => t.answersRead);
    const found = await tab.run(inPage.waiting);
    c.check('they are still there when the page is loaded again', three.length === 3 && three.every((id) => found.includes(id)), { three, found });
    await open(other);
    await study(2);
    await leave();
    // An older copy of the library is put back: the number of this topic is another's now.
    const renumber = (id) => db.prepare('UPDATE nodes SET uuid = ? WHERE id = ?').run(randomUUID(), id);
    renumber(other);
    // The same while its screen is still open, and the outline is read again before the minutes are handed over.
    const lastNamed = () => tab.run(() => t.allAnswers().at(-1).body.entries.map((e) => [e.uuid, Math.round(e.ms / 60_000)]));
    const total2 = (entries) => entries.reduce((n, [, min]) => n + min, 0);
    const third = topic(), thirdWas = uuidOf('nodes', third);
    await open(third);
    await study(2);
    renumber(third);
    await outline();
    await study(1);
    await leave();
    const ofThird = await lastNamed();
    c.check('minutes on a screen that was open before name the topic it showed', ofThird.every(([u]) => u === thirdWas) && total2(ofThird) === 3, [thirdWas, ofThird]);
    // A screen that is there before any reply has said which topic it is.
    const fourth = topic(), fourthWas = uuidOf('nodes', fourth);
    await tab.go(g.url + '/');
    await tab.run(() => t.answersRead);
    await open(fourth, false);
    await study(1);
    await outline();
    await study(1);
    renumber(fourth);
    await outline();
    await study(1);
    await leave();
    const ofFourth = await lastNamed();
    c.check('…and one opened before the outline was read, the first it learned', ofFourth.every(([u]) => u === fourthWas) && total2(ofFourth) === 3, [fourthWas, ofFourth]);
    // A total is asked for as the computer comes back, which the page has yet to
    // notice and which has yet to take what waits.
    await until(() => tab.run(() => t.serverDown()));
    let taken;
    const waits = (await tab.run(inPage.waiting)).length;
    g.rule = (r) => (r.path === '/api/build' ? { hold: sleep(300) } : r.path === '/api/study-time' && !taken ? { hold: new Promise((ok) => { taken = ok; }) } : 'pass');
    await tab.run(() => { dispatchEvent(new Event('online')); window.asked = t.flushStudyTime().then(() => t.waitingAnswers().length); });
    await until(() => taken);
    taken();
    c.check('a total asked for as the computer comes back is read once it has the minutes that waited', waits > 1 && (await tab.run(() => window.asked)) === 0, [waits, await tab.run(() => window.asked)]);
    c.check('back: they are all gone from the phone', await until(async () => (await tab.run(inPage.all)).length === 0), await tab.run(inPage.all));
    c.check('the server has every minute once', held(node) === 17, held(node));
    c.check('…and none on a topic that only has the number', [other, third, fourth].every((id) => held(id) === 0), [other, third, fourth].map(held));
});

// ----------------------------------------------------------------------------
// At the same time, a few at once: most of each is waiting for a timer.
const queue = scenarios.slice();
await Promise.all(Array.from({ length: Number(argOf('--jobs') ?? 8) }, async () => { while (queue.length) await play(queue.shift()); }));

await browser.close();
app.closeAllConnections();
app.close();
db.close();
try { rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* the browser may still hold its profile */ }

console.log(`\nAnswers given: ${given}. Held by the server exactly once: ${heldOnce}.`);
console.log(`${fail ? 'FAIL' : 'PASS'}: ${pass} passed, ${fail} failed`);
process.exit(fail || given !== heldOnce || !scenarios.length ? 1 : 0);
