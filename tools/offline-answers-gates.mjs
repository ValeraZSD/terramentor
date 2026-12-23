#!/usr/bin/env node
/**
 * tools/offline-answers-gates.mjs — what the screens show and send when a
 * learner answers while the computer cannot be reached.
 *
 *   node tools/offline-answers-gates.mjs [--root DIR]
 *
 * A phone keeps its page after the computer behind it went to sleep. The line
 * under the header (connection-line-gates.mjs) says why every request fails;
 * this suite is about the answers given meanwhile, as the screens show them.
 * How they are kept and sent is waiting-answers-gates.mjs.
 *
 * - a feed question answered, or a lesson part marked read, says it is not
 *   saved yet; the answer survives a remount and a reload, and is sent by
 *   itself, once, under one name, when the computer answers (and on the next
 *   start); one the server will not take is said, and never given up in silence;
 * - cards are rated all the same, in the feed and in the full-screen review,
 *   and a rating is taken back all the same; the screen says it is not saved
 *   yet. The full-screen review and the drill say why themselves, since they
 *   cover the header;
 * - a drill round is kept and sent later, with one id, and a typed drill
 *   answer is not sent to a checker that is gone;
 * - a mastery check handed in with no reply is kept and sent later as that
 *   sitting (same attempt id, answers as given), and its result shown when it
 *   comes; one kept by an earlier page has the open course read again;
 * - a check this device has judged itself takes the computer's word when that
 *   comes, on the dialog or, once closed, in a toast and on the topic's card;
 *   a reply that was lost, or went to another tab, is asked for again;
 * - an update's reload waits while answers are open on a screen;
 * - a review of a downloaded course asks the computer, once that is back, which
 *   cards are still due; an edit sends only what it changed;
 * - code questions, the explain-back check and the assistant's Send are
 *   greyed out while the computer is gone; a scoped stream does not say there
 *   is nothing to study.
 *
 * Every case mounts the real components with the real store, `api.ts` and
 * i18n in a jsdom page of its own; only `fetch` is replaced, by a server that
 * answers or a computer that is gone (Chrome's "Failed to fetch"). What counts
 * is read from what is on screen and what reached the network. A reload is a
 * new page holding the same localStorage.
 *
 * --root runs the same cases against another checkout's sources (a worktree
 * of the base branch): there the cases about ratings fail.
 */
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const ROOT = resolve(argOf('--root') || repo);
const has = (p) => existsSync(join(ROOT, 'src', p));

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || !detail ? '' : `  (${detail})`}`);
};

// ---------------------------------------------------------------------------
// One bundle of the real modules; each case evaluates it in a page of its own.
const bundle = (await esbuild.build({
    stdin: {
        contents: `
            import * as React from 'react';
            import { act } from 'react';
            import { createRoot } from 'react-dom/client';
            import { MemoryRouter } from 'react-router-dom';
            import { useStore, setFeedReaderFront } from './src/store';
            import QuestionCard from './src/components/feed/QuestionCard';
            import LessonCard from './src/components/feed/LessonCard';
            import FlashcardFeedCard from './src/components/feed/FlashcardFeedCard';
            import GlobalFlashcardReview from './src/components/GlobalFlashcardReview';
            import FlashcardView from './src/components/FlashcardView';
            import DrillModal from './src/components/drills/DrillModal';
            import MasteryGateModal from './src/components/MasteryGateModal';
            import InlineQuestion from './src/components/feed/InlineQuestion';
            import { ExplainBack } from './src/components/feed/LessonPrompts';
            import FeedView from './src/components/feed/FeedView';
            import RevisitCard from './src/components/feed/RevisitCard';
            import CheckpointCard from './src/components/feed/CheckpointCard';
            import { CourseMockScreen } from './src/components/mockExam/CourseMock';
            import AssistantDrawer from './src/components/AssistantDrawer';
            import { canReloadNow } from './src/utils/freshness';
            import * as reach from './src/utils/serverReach';
            import CardsPanel from './src/components/deck/CardsPanel';
            import FlashcardEditor from './src/components/FlashcardEditor';
            import ResourceList from './src/components/ResourceList';
            ${has('offline/fromDevice.ts') ? "import { setDeviceReplies } from './src/api';" : 'const setDeviceReplies = () => { };'}
            ${has('offline/answerSender.ts') ? "import { giveAnswer } from './src/offline/answerSender';" : 'const giveAnswer = async () => { };'}
            ${has('offline/checks.ts') ? "import * as checks from './src/offline/checks';" : 'const checks = { };'}
            import { useItemReports } from './src/utils/itemReportStore';
            import i18n from './src/i18n';
            window.__gate = { React, act, createRoot, MemoryRouter, useStore, setFeedReaderFront, useItemReports, canReloadNow, giveAnswer, setDeviceReplies, reach, checks, i18n, M: {
                QuestionCard, LessonCard, FlashcardFeedCard, GlobalFlashcardReview, FlashcardView, DrillModal, MasteryGateModal,
                InlineQuestion, ExplainBack, FeedView, RevisitCard, CheckpointCard, CourseMockScreen, AssistantDrawer, CardsPanel, FlashcardEditor, ResourceList } };`,
        resolveDir: ROOT, loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
    loader: { '.css': 'empty', '.svg': 'dataurl', '.woff2': 'empty', '.woff': 'empty', '.ttf': 'empty', '.png': 'empty' },
    // What a course kept here makes of a check is the case's to say (`deviceSays`): jsdom has no Worker.
    plugins: [{ name: 'device', setup(b) {
        b.onResolve({ filter: /\/engineClient$/ }, ({ importer }) => (/[\\/]offline[\\/]checks\.ts$/.test(importer) ? { path: 'device', namespace: 'device' } : undefined));
        b.onLoad({ filter: /.*/, namespace: 'device' }, () => ({ contents: 'export const deviceTake = async (id) => globalThis.__deviceTake?.(id) ?? null;', loader: 'js' }));
    } }],
    // --root may name a bare copy of src/ with no packages of its own.
    nodePaths: [join(repo, 'node_modules')],
})).outputFiles[0].text;

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const gone = () => { throw new TypeError('Failed to fetch'); };

/** An IndexedDB that holds these answers and takes so many ms to open, and `writes` ms to write: what src/offline/answerDisk.ts uses of one. */
function diskOf(answers, ms, writes = 0) {
    const rows = new Map(answers.map((a) => [a.id, a]));
    const store = {
        getAll: () => ({ result: [...rows.values()] }),
        put: (a) => { rows.set(a.id, a); return {}; },
        delete: (id) => { rows.delete(id); return {}; },
    };
    const db = { close() { }, transaction: (_, mode) => { const tx = { objectStore: () => store }; setTimeout(() => tx.oncomplete?.(), mode === 'readwrite' ? writes : 0); return tx; } };
    return { open: () => { const asked = { result: db }; setTimeout(() => asked.onsuccess?.(), ms); return asked; } };
}

/**
 * A fresh page. `net.mode`: 'up' (the server answers: `net.routes[path]`, else
 * {}) or 'gone' (every request rejects as Chrome does). `net.log` holds every
 * request with its method and parsed body. `storage` seeds localStorage, as a
 * reload of the same browser would find it, and `disk` the IndexedDB of
 * `diskOf`, which jsdom does not have.
 */
function page({ storage = {}, routes = {}, mode = 'up', disk = null } = {}) {
    const d = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = d.window;
    for (const [k, v] of Object.entries(storage)) w.localStorage.setItem(k, v);
    w.matchMedia = (q) => ({ matches: q === '(pointer: fine)', media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
    w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
    w.IntersectionObserver = class { observe() { } unobserve() { } disconnect() { } takeRecords() { return []; } };
    if (disk) w.indexedDB = disk;
    w.scrollTo = () => { };
    w.HTMLElement.prototype.scrollIntoView = function () { };
    w.HTMLElement.prototype.scrollBy = function () { };
    w.HTMLElement.prototype.scrollTo = function () { };
    // CodeMirror (code questions) measures text ranges, which jsdom does not lay out.
    w.Range.prototype.getClientRects = function () { return []; };
    w.Range.prototype.getBoundingClientRect = function () { return { x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0 }; };
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    const deviceSays = (outcome) => { w.__deviceTake = () => (outcome ? { status: 200, headers: {}, text: JSON.stringify(outcome) } : null); };
    const net = { mode, routes, log: [] };
    w.fetch = async (url, init = {}) => {
        const path = new URL(String(typeof url === 'string' ? url : url.url), 'http://localhost/').pathname;
        let body = null;
        try { body = init.body ? JSON.parse(init.body) : null; } catch { body = init.body; }
        const named = new Headers(init.headers ?? {}).get('X-Answer');
        net.log.push({ path, method: (init.method || 'GET').toUpperCase(), body, name: named ? JSON.parse(named).id : null });
        if (net.mode === 'gone') gone();
        const route = net.routes[path];
        if (route) {
            const res = await route(init, body);
            // The server's word on an answer (server/answerTime.js).
            if (named) res.headers.set('X-Answer-Outcome', res.ok ? 'recorded' : [400, 404, 409, 413, 422].includes(res.status) ? 'refused' : 'open');
            return res;
        }
        if (path === '/api/build') return json({ buildId: 'gate', answerTimes: 2 });
        // The course list is asked for again when the computer answers after
        // being gone: answer it as a server would, with the list the page holds.
        if (path === '/api/projects') return json(w.__gate?.useStore.getState().projects ?? []);
        return json({});
    };
    w.eval(bundle);
    const g = w.__gate;
    const h = g.React.createElement;
    const wait = (ms = 120) => g.act(() => new Promise(r => w.setTimeout(r, ms)));
    const roots = [];
    const mount = (el) => {
        const host = w.document.createElement('div');
        w.document.body.append(host);
        const root = g.createRoot(host);
        g.act(() => root.render(h(g.MemoryRouter, null, el)));
        const m = { host, root, done: () => { g.act(() => root.unmount()); host.remove(); } };
        roots.push(m);
        return m;
    };
    /** The computer stops answering, and the probe confirms it: the line goes up. */
    const goAway = async () => {
        net.mode = 'gone';
        await g.act(async () => { await g.reach.confirmUnreachable(); });
        await wait(30);
    };
    /** The computer answers again; the browser's `online` event asks at once. */
    const comeBack = async (ms = 400) => {
        net.mode = 'up';
        await g.act(async () => { w.dispatchEvent(new w.Event('online')); });
        await wait(ms);
    };
    const toasts = () => g.useStore.getState().toasts.map(t => t.message);
    const sent = (path, method = 'POST') => net.log.filter(r => r.path === path && r.method === method);
    const close = () => { for (const r of roots) { try { r.done(); } catch { /* already gone */ } } w.close(); };
    /** The answers this browser keeps (src/offline/answerStore.ts; jsdom has no IndexedDB, so each stays under its own key). */
    const kept = () => Object.keys(w.localStorage).filter(k => k.startsWith('terramentor.answer.')).map(k => JSON.parse(w.localStorage.getItem(k)));
    const storageCopy = () => Object.fromEntries(Object.keys(w.localStorage).map(k => [k, w.localStorage.getItem(k)]));
    const buttons = (host, label) => [...host.querySelectorAll('button')].filter(b => b.textContent.trim() === label || b.getAttribute('aria-label') === label);
    const click = async (el) => { await g.act(async () => { el?.click(); }); };
    const typeInto = (el, value) => {
        const proto = el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
        g.act(() => {
            Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
            el.dispatchEvent(new w.Event('input', { bubbles: true }));
        });
    };
    return { w, g, h, net, wait, deviceSays, mount, goAway, comeBack, toasts, sent, kept, close, storageCopy, buttons, click, typeInto };
}

// Our own words for the states.
const KEPT = /kept on this device/i;
const RATINGS_KEPT = /ratings kept on this device\. you can close this page\. they're sent once your computer is on and this page is open/i;
// A computer that is there and does not save is not to be switched on: the note says so of one that is gone alone.
const MAY_CLOSE_GONE = /kept on this device\. you can close this page\. it's sent once your computer is on and this page is open/i;
const MAY_CLOSE = /kept on this device\. you can close this page\. it's sent once your computer can save it and this page is open/i;
const KEEP_OPEN = /not saved yet.*keep this page open.*or it will be lost/i;
/** The note's last word: only of an answer that had waited. */
const SAVED = /saved on your computer/i;
const RATINGS_SAVED = /ratings saved on your computer/i;
// The note's colour and icon. "You can close this page" and "keep it open" ask
// for opposite things, so one may not look like the other.
const noteLook = (host) => {
    const note = host.querySelector('[data-kept-note]');
    return { warns: !!note?.classList.contains('text-warning'), icon: note?.querySelector('svg')?.innerHTML ?? '' };
};
const LINE = /can'?t reach .*computer/i;
const UNCHECKED = /can'?t be checked|wasn'?t checked|weren'?t checked|not checked yet/i;

const MCQ = (i = 0) => ({ type: 'multiple_choice', question: `What is two and two (${i})?`, options: ['3', '4', '5', '6'], correct_answer: '4', explanation: 'Two and two.', quizId: 7, index: i, uuid: `a000000${i}-0000-4000-8000-000000000000` });
const COMMON = { nodeId: 5, nodeTitle: 'Word order', projectId: 1, projectName: 'Dutch', projectColor: '#3b82f6' };
const QCARD = { ...COMMON, key: 'question:11', kind: 'question', feedItemId: 11, source: 'generated', question: MCQ(0) };
const LCARD = { ...COMMON, key: 'lesson:12', kind: 'lesson', feedItemId: 12, partIndex: 1, partCount: 1, partTitle: 'Inversion', markdown: 'After a fronted time phrase the verb comes second.', degraded: false, source: 'generated' };
const CONSUME = '/api/feed/consume';
const STATS = { itemsDoneToday: 1, cardsReviewedToday: 0, newCardsIntroducedToday: 0 };

/** A feed card as the stream mounts it: `done` from the store, and said to it. */
function feedCard(p, Card, card) {
    return function FeedCard() {
        const done = p.g.useStore(s => !!s.feedDone[card.key]);
        return p.h(Card, { card, done, onDone: (key) => p.g.useStore.getState().markFeedCardDone(key), inChapter: true });
    };
}

// ---------------------------------------------------------------------------
console.log('--- a feed question answered while the computer is gone ---');
{
    const p = page({ routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
    await p.goAway();
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    await p.click(p.buttons(c.host, '4')[0]);
    await p.wait(300);
    const first = p.kept()[0];
    check('the answer is kept on this device, with an attempt id', p.kept().length === 1 && !!first?.body?.attemptId && first.body.attemptId === first.id, JSON.stringify(p.kept()));
    check('the card says where the answer is kept, that the page can be closed, and that the computer has to be on', MAY_CLOSE_GONE.test(c.host.textContent), c.host.textContent.slice(0, 200));
    check('...and no toast for it (the line already says why)', p.toasts().length === 0, p.toasts().join(' | '));
    // Away and back: the card is mounted again from nothing.
    c.done();
    const again = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    check('mounted again, the card still shows the answer as not saved yet', KEPT.test(again.host.textContent), again.host.textContent.slice(0, 200));
    const beforeBack = p.storageCopy();
    await p.comeBack();
    const resent = p.sent(CONSUME);
    check('the computer answers again: the answer is sent by itself, once, with that attempt id',
        resent.length === 1 && !!first && resent[0].body?.attemptId === first.id && resent[0].body?.key === QCARD.key && p.kept().length === 0,
        resent.map(r => r.body?.attemptId).join(', ') || 'nothing sent');
    check('...and the card says that it is saved, in place of that it is not', !KEPT.test(again.host.textContent) && SAVED.test(again.host.textContent), again.host.textContent.slice(0, 200));
    p.close();

    // A reload while the computer is gone: a new page with the same storage.
    {
        const r = page({ storage: beforeBack, mode: 'gone' });
        await r.goAway();
        const card = r.mount(r.h(feedCard(r, r.g.M.QuestionCard, QCARD)));
        await r.wait();
        check('after a reload, the card shows the kept answer as not saved yet', KEPT.test(card.host.textContent), card.host.textContent.slice(0, 200));
        r.close();
    }
    // The next start with the computer there sends it, once.
    {
        const r = page({ storage: beforeBack, routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
        await r.wait(300);
        const boot = r.sent(CONSUME);
        check('the next start with the computer there sends the kept answer, with its attempt id',
            boot.length === 1 && !!first && boot[0].body?.attemptId === first.id, boot.map(b => b.body?.attemptId).join(', ') || 'nothing sent');
        const after = r.storageCopy();
        r.close();
        const r2 = page({ storage: after, routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
        await r2.wait(300);
        check('...and the start after that sends nothing again', r2.sent(CONSUME).length === 0, `${r2.sent(CONSUME).length} sent`);
        r2.close();
    }
}
for (const second of ['refused', 'slow']) {
    // Saved after it had waited, and later served again under the same key (a
    // question brought back): what was said of the first answer is not said of
    // the next.
    let says = () => json({ ok: true, stats: STATS }), free;
    const p = page({ routes: { [CONSUME]: () => says() } });
    const card = { ...QCARD, key: 'savedq-7-0', feedItemId: null };
    await p.goAway();
    const first = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, card)));
    await p.wait();
    await p.click(p.buttons(first.host, '4')[0]);
    await p.wait(300);
    await p.comeBack();
    check('fixture: a question answered offline is saved, and the card says so', p.kept().length === 0 && SAVED.test(first.host.textContent), first.host.textContent.slice(-200));
    first.done();
    p.g.act(() => p.g.useStore.setState({ feedDone: {} }));
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, card)));
    await p.wait();
    says = second === 'refused' ? () => json({ error: 'Card not found' }, 404) : () => new Promise((ok) => { free = () => ok(json({ ok: true, stats: STATS })); });
    await p.click(p.buttons(c.host, '3')[0]);
    await p.wait(300);
    if (second === 'refused') check('...served again, and that answer refused: it does not look saved, and can be sent again', p.toasts().includes('Failed to save your progress') && !SAVED.test(c.host.textContent) && p.buttons(c.host, 'Continue').length === 1, c.host.textContent.slice(-200));
    else {
        check('...served again, and that answer still on its way: it is not called saved', p.kept().length === 1 && !SAVED.test(c.host.textContent), c.host.textContent.slice(-200));
        await p.wait(2_600);
        check('...it is kept once that takes long, and saved when the word comes', KEPT.test(c.host.textContent) && !SAVED.test(c.host.textContent), c.host.textContent.slice(-200));
        free();
        await p.wait(300);
        check('...and then it says so again', SAVED.test(c.host.textContent) && p.kept().length === 0, c.host.textContent.slice(-200));
    }
    p.close();
}
{
    // Another tab of the app sends what was answered in this one.
    const p = page({ routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
    await p.goAway();
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    await p.click(p.buttons(c.host, '4')[0]);
    await p.wait(300);
    const other = page({ storage: p.storageCopy(), routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
    // What that tab writes and removes, as a browser tells this one.
    const told = [];
    const proto = other.w.Storage.prototype, set = proto.setItem, remove = proto.removeItem;
    proto.setItem = function (key, value) { set.call(this, key, value); told.push([key, String(value)]); };
    proto.removeItem = function (key) { remove.call(this, key); told.push([key, null]); };
    await other.wait(400);
    check('fixture: the other tab sends the answer', other.sent(CONSUME).length === 1 && other.kept().length === 0 && told.length > 0, `${other.sent(CONSUME).length} sent`);
    for (const [key, value] of told) {
        if (value === null) p.w.localStorage.removeItem(key); else p.w.localStorage.setItem(key, value);
        await p.g.act(async () => { p.w.dispatchEvent(new p.w.StorageEvent('storage', { key, newValue: value })); });
    }
    await p.wait(300);
    check('sent by another tab: the card here says that it is saved', SAVED.test(c.host.textContent) && !KEPT.test(c.host.textContent) && p.sent(CONSUME).length === 0, c.host.textContent.slice(-200));
    other.close();
    p.close();
}
{
    // Control: the server is there and refuses the save. It says so, and the
    // card opens again to be sent again; nothing is kept.
    const p = page({ routes: { [CONSUME]: () => json({ error: 'Card not found' }, 404) } });
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    await p.click(p.buttons(c.host, '4')[0]);
    await p.wait(300);
    check('control: a save the server refuses toasts, offers Continue, and says nothing about later',
        p.toasts().includes('Failed to save your progress') && p.buttons(c.host, 'Continue').length === 1 && !KEPT.test(c.host.textContent) && p.kept().length === 0,
        `${p.toasts().join(' | ')} :: ${c.host.textContent.slice(0, 160)}`);
    p.close();
}
{
    // The server is there and cannot write just now: that is not a refusal.
    const p = page({ routes: { [CONSUME]: () => json({ error: 'database is locked' }, 500) } });
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    await p.click(p.buttons(c.host, '4')[0]);
    await p.wait(300);
    check('a save the server could not write just now is kept, and the card says so, with no toast',
        p.kept().length === 1 && KEPT.test(c.host.textContent) && p.toasts().length === 0, `${p.kept().length} kept; ${p.toasts().join(' | ')}`);
    check('...and that the page can be closed, not that the computer cannot be reached, which it can', MAY_CLOSE.test(c.host.textContent) && !LINE.test(c.host.textContent), c.host.textContent.slice(0, 200));
    p.net.routes[CONSUME] = () => json({ ok: true, stats: STATS });
    await p.comeBack();
    const names = new Set(p.sent(CONSUME).map(r => r.name));
    check('...and goes later under the same name', p.sent(CONSUME).length >= 2 && names.size === 1 && p.kept().length === 0 && !KEPT.test(c.host.textContent),
        `${p.sent(CONSUME).length} sent, ${names.size} names, ${p.kept().length} kept`);
    p.close();
}

{
    // A browser that stores nothing for this app: the answer lives in the page.
    const p = page({ routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
    p.w.Storage.prototype.setItem = () => { throw new p.w.DOMException('no room', 'QuotaExceededError'); };
    await p.goAway();
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    const before = p.g.canReloadNow();
    await p.click(p.buttons(c.host, '4')[0]);
    await p.wait(300);
    check('a device that cannot store the answer: the card asks to keep the page open, and promises nothing else',
        p.kept().length === 0 && KEEP_OPEN.test(c.host.textContent) && !KEPT.test(c.host.textContent), c.host.textContent.slice(0, 200));
    check('...and one toast says why', p.toasts().length === 1 && /couldn't store your answer.*keep this page open/i.test(p.toasts()[0]), p.toasts().join(' | '));
    const held = !p.g.canReloadNow();
    await p.comeBack();
    check('...the page still open, it is sent once and the card says nothing more', p.sent(CONSUME).length === 1 && !KEPT.test(c.host.textContent), `${p.sent(CONSUME).length} sent`);
    check('...and the app does not reload itself onto a new build in between', before && held && p.g.canReloadNow(), `${before}, held ${held}, after ${p.g.canReloadNow()}`);
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- a lesson part marked read while the computer is gone ---');
{
    const p = page({ routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
    await p.goAway();
    const c = p.mount(p.h(feedCard(p, p.g.M.LessonCard, LCARD)));
    await p.wait();
    await p.click(p.buttons(c.host, 'Got it, continue')[0]);
    await p.wait(300);
    const first = p.kept()[0];
    check('"Got it" keeps the read on this device', p.kept().length === 1 && !!first?.body?.attemptId, JSON.stringify(p.kept()));
    check('the part says it is not saved yet', KEPT.test(c.host.textContent), c.host.textContent.slice(-200));
    check('...with no toast', p.toasts().length === 0, p.toasts().join(' | '));
    await p.comeBack();
    const resent = p.sent(CONSUME);
    check('the computer answers again: the read is sent by itself, once, with that attempt id',
        resent.length === 1 && !!first && resent[0].body?.attemptId === first.id, resent.map(r => r.body?.attemptId).join(', ') || 'nothing sent');
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- sending what was kept, by this build or the one before ---');
// Where the build before kept them, all in one list: they go like the others.
const KEPT_KEY = 'terramentor.keptAnswers';
const keptFeed = (id, key) => ({ kind: 'feed', id, key, payload: { key, kind: 'question', feedItemId: 21, nodeId: 5, result: { correct: true }, attemptId: id } });
{
    // The first kept answer fails on the server (its topic deleted on the
    // computer meanwhile, say); the one behind it still goes.
    const storage = { [KEPT_KEY]: JSON.stringify([keptFeed('stuck1', 'question:21'), keptFeed('fine1', 'question:22')]) };
    const p = page({ storage, routes: { [CONSUME]: (_, body) => (body?.key === 'question:21' ? json({ error: 'FOREIGN KEY constraint failed' }, 500) : json({ ok: true, stats: STATS })) } });
    await p.wait(300);
    const left = p.kept();
    check('an answer the server fails to write does not hold up the ones kept after it',
        p.sent(CONSUME).some(r => r.body?.attemptId === 'fine1') && left.length === 1 && left[0].id === 'stuck1',
        `sent ${p.sent(CONSUME).map(r => r.body?.attemptId).join(',')}; left ${left.map(a => a.id).join(',')}`);
    check('...and no toast yet: it is tried again later', p.toasts().length === 0, p.toasts().join(' | '));
    // Said in few letters, as in some languages: how long it stays does not go by its length.
    const STUCK = "Your computer can't save your answers right now. They are kept on this device and sent once it can save them and this page is open.";
    p.g.i18n.addResource('en', 'translation', STUCK, "Kept on this device for now. Can't be saved yet.");
    const timers = [], realTimeout = p.w.setTimeout.bind(p.w);
    p.w.setTimeout = (fn, ms, ...rest) => { timers.push(ms); return realTimeout(fn, ms, ...rest); };
    for (let i = 0; i < 7; i++) await p.comeBack(60);
    p.w.setTimeout = realTimeout;
    const tries = p.sent(CONSUME).filter(r => r.body?.attemptId === 'stuck1').length;
    check('...and is never given up: eight failed sends later it is still kept', tries >= 8 && p.kept().length === 1,
        `${tries} tries, ${p.kept().length} left`);
    check('...by then one toast has said that some answers cannot be saved now, and are kept', p.toasts().length === 1 && /kept on this device for now.*can't be saved yet/i.test(p.toasts()[0]), p.toasts().join(' | '));
    check('...and stays as long as an error does, eight seconds', timers.includes(8_000), [...new Set(timers)].join(', '));
    p.net.routes[CONSUME] = () => json({ ok: true, stats: STATS });
    await p.comeBack(100);
    check('...until the server can write it', p.kept().length === 0, `${p.kept().length} left`);
    p.close();
}
{
    const storage = { [KEPT_KEY]: JSON.stringify([keptFeed('gone1', 'question:23')]) };
    const p = page({ storage, routes: { [CONSUME]: () => json({ error: 'Card not found' }, 404) } });
    await p.wait(300);
    check('a kept answer the server refuses (its card is gone) is said, and stays here with the reason',
        p.toasts().includes('Failed to save your progress') && p.kept().length === 1 && p.kept()[0].refused === 'Card not found',
        `${JSON.stringify(p.kept().map(a => a.refused))}; ${p.toasts().join(' | ')}`);
    for (let i = 0; i < 4; i++) await p.comeBack(60);
    check('...it is not sent again on every occasion, nor said twice', p.sent(CONSUME).length === 1 && p.toasts().length === 1,
        `${p.sent(CONSUME).length} sent; ${p.toasts().join(' | ')}`);
    const later = p.storageCopy();
    p.close();
    // Its card may have come back out of the bin: each start asks once.
    const r = page({ storage: later, routes: { [CONSUME]: () => json({ error: 'Card not found' }, 404) } });
    await r.wait(300);
    for (let i = 0; i < 2; i++) await r.comeBack(60);
    check('...the next start asks once more, and says nothing when the reply is the same', r.sent(CONSUME).length === 1 && r.toasts().length === 0 && r.kept().length === 1,
        `${r.sent(CONSUME).length} sent; ${r.toasts().join(' | ')}; ${r.kept().length} kept`);
    r.close();
    const back = page({ storage: later, routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
    await back.wait(300);
    check('...and one the server takes by then is saved', back.sent(CONSUME).length === 1 && back.kept().length === 0, `${back.sent(CONSUME).length} sent, ${back.kept().length} kept`);
    back.close();
}
{
    // The app is locked (it asks for its password first): every send gets a
    // 401 until the learner unlocks it, however many starts that takes.
    const storage = { [KEPT_KEY]: JSON.stringify([keptFeed('locked1', 'question:24')]) };
    const p = page({ storage, routes: { [CONSUME]: () => json({ error: 'Sign in first', authRequired: true }, 401) } });
    await p.wait(300);
    for (let i = 0; i < 6; i++) await p.comeBack(60);
    const left = p.kept();
    check('a locked app is no refusal: after seven sends the answer is still kept, with no toast',
        p.sent(CONSUME).length >= 7 && left.length === 1 && left[0].refused === undefined && p.toasts().length === 0,
        `${p.sent(CONSUME).length} sent; left ${JSON.stringify(left.map(a => [a.id, a.refused]))}; ${p.toasts().join(' | ')}`);
    p.close();
}
{
    // A kept entry whose card text was damaged in storage (or written by a
    // build that stored it differently) still sends, and the card still draws.
    const bad = { ...keptFeed('odd1', QCARD.key), shown: { correct: true, answer: { text: 'Paris' } } };
    const p = page({ storage: { [KEPT_KEY]: JSON.stringify([bad]) }, mode: 'gone' });
    await p.goAway();
    let drew = true;
    try {
        const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
        await p.wait();
        drew = KEPT.test(c.host.textContent);
    } catch { drew = false; }
    check('a kept answer with a damaged "shown" still draws its card as not saved yet', drew);
    p.close();
}
{
    // A question card's key names a place in its bank; a report on the
    // computer can put another question there.
    const kept = { ...keptFeed('moved1', QCARD.key), payload: { ...keptFeed('moved1', QCARD.key).payload, uuid: MCQ(0).uuid } };
    const p = page({ storage: { [KEPT_KEY]: JSON.stringify([kept]) }, mode: 'gone' });
    await p.goAway();
    const other = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, { ...QCARD, question: MCQ(1) })));
    await p.wait();
    check('a kept answer is not shown on another question that took its card\'s place', !KEPT.test(other.host.textContent) && !p.buttons(other.host, '4')[0]?.disabled,
        other.host.textContent.slice(0, 200));
    other.done();
    const same = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    check('control: on its own question it is', KEPT.test(same.host.textContent), same.host.textContent.slice(0, 200));
    p.close();
}
{
    // The send of an answer, one kept from before or one given now, and a feed
    // load run at once. The stream was composed before the send landed, so it
    // serves the card again.
    const race = async (status, now = false) => {
        let answerSend, answerFeed;
        const routes = {
            [CONSUME]: () => new Promise(r => { answerSend = () => r(status === 200 ? json({ ok: true, stats: STATS }) : json({ error: 'Card not found' }, status)); }),
            '/api/feed': () => new Promise(r => { answerFeed = () => r(json({ date: '2026-12-02', header: { stats: STATS }, items: [QCARD], exhausted: true })); }),
        };
        const p = page({ storage: now ? {} : { [KEPT_KEY]: JSON.stringify([keptFeed('race1', QCARD.key)]) }, routes });
        await p.wait(50);
        let loading;
        if (now) await p.g.act(async () => { void p.g.useStore.getState().consumeFeedCard(QCARD.key, keptFeed('race2', QCARD.key).payload); });
        await p.g.act(async () => { loading = p.g.useStore.getState().loadFeed(); });
        await p.wait(30);
        await p.g.act(async () => { answerSend?.(); });
        await p.wait(30);
        await p.g.act(async () => { answerFeed?.(); await loading; });
        await p.wait(30);
        const done = !!p.g.useStore.getState().feedDone[QCARD.key];
        const fired = !!answerSend && !!answerFeed;
        p.close();
        return { done, fired };
    };
    const refused = await race(404);
    check('a kept answer refused while the feed loads leaves its card open, not done',
        refused.fired && !refused.done, JSON.stringify(refused));
    const gone = await race(404, true);
    check('...and so does one given now, which is not kept after its refusal', gone.fired && !gone.done, JSON.stringify(gone));
    const saved = await race(200);
    check('control: one saved while the feed loads is done on the stream composed before it landed',
        saved.fired && saved.done, JSON.stringify(saved));
}
{
    // What is on the disk when the page opens, and the stream that serves its card.
    const waits = { id: 'disk1', seq: 1, kind: 'feed', method: 'POST', path: '/feed/consume', body: { ...keptFeed('disk1', QCARD.key).payload }, subject: `feed:${QCARD.key}`, shown: { correct: true, answer: '4' } };
    const routes = { '/api/feed': () => json({ date: '2026-12-02', header: { stats: STATS }, items: [QCARD], exhausted: true }), [CONSUME]: () => json({ error: 'busy' }, 500) };
    const load = async (disk) => {
        const p = page({ disk, routes });
        await p.g.act(async () => { await p.g.useStore.getState().loadFeed(); });
        const done = !!p.g.useStore.getState().feedDone[QCARD.key];
        p.close();
        return done;
    };
    check('an answer that is on the disk alone: a feed loaded before the disk was read shows its card done', await load(diskOf([waits], 300)));
    check('...and one the computer has refused leaves its card open after a reload', !await load(diskOf([{ ...waits, refused: 'Card not found', refusedAt: Date.now() }], 0)));
    check('control: with nothing on the disk the card is open', !await load(diskOf([], 300)));
}
{
    // Refused, then given once more on the same card, and kept this time.
    const p = page({ routes: { '/api/feed': () => json({ date: '2026-12-02', header: { stats: STATS }, items: [QCARD], exhausted: true }), [CONSUME]: () => json({ error: 'Card not found' }, 404) } });
    const give = () => p.g.act(async () => { await p.g.useStore.getState().consumeFeedCard(QCARD.key, keptFeed('twice1', QCARD.key).payload); });
    await give();
    check('refused while the learner is there: nothing is kept', p.kept().length === 0 && !p.g.useStore.getState().feedDone[QCARD.key]);
    p.net.routes[CONSUME] = () => json({ error: 'busy' }, 500);
    await give();
    await p.g.act(async () => { await p.g.useStore.getState().loadFeed(); });
    check('...given again under the same name and kept: a stream loaded since shows the card done', p.kept().length === 1 && !!p.g.useStore.getState().feedDone[QCARD.key], `${p.kept().length} kept`);
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- a feed composed before the answers that wait here ---');
{
    // The computer answers, and cannot write just now: what was given stays here
    // while the stream comes in as it was without it.
    const busy = () => json({ error: 'database is locked' }, 500);
    const HOUR = 3600e3;
    const iso = (t) => new Date(t).toISOString();
    const flash = (id) => ({ key: `flashcard:${id}`, kind: 'flashcard', isNew: false, card: { id, front: 'f', back: 'b', project_id: 1, node_id: 5, state: 2, review_count: 2, stability: 3, next_review: iso(Date.now() - 48 * HOUR), last_reviewed: iso(Date.now() - 96 * HOUR) } });
    const rated = (id, seq, next) => ({ id: `rating${id}`, seq, kind: 'rating', method: 'PUT', path: `/ai/flashcards/${id}`, subject: `card:${id}`, at: Date.now() - HOUR, body: { rating: 3 },
        shown: { state: 2, stability: 9, review_count: 3, last_reviewed: iso(Date.now() - HOUR), next_review: next } });
    const later = iso(Date.now() + 72 * HOUR), sooner = iso(Date.now() - 50 * 60e3);
    const waiting = [
        { id: 'asked1', seq: 1, kind: 'pre-questions', method: 'POST', path: '/feed/nodes/5/pre-questions', subject: 'pre-questions:5', body: { outcome: 'answered', items: [] } },
        rated(31, 2, later), rated(32, 3, sooner),
    ];
    const preQuestions = [{ question: MCQ(0), ref: null }];
    const items = [{ ...LCARD, preQuestions }, { ...LCARD, key: 'lesson:13', feedItemId: 13, nodeId: 6, preQuestions }, flash(31), flash(32), flash(33)];
    const p = page({
        storage: Object.fromEntries(waiting.map(a => [`terramentor.answer.${a.id}`, JSON.stringify(a)])),
        routes: {
            '/api/feed/nodes/5/pre-questions': busy, '/api/ai/flashcards/31': busy, '/api/ai/flashcards/32': busy,
            '/api/feed': () => json({ date: '2026-12-02', header: { stats: STATS }, items, exhausted: true }),
        },
    });
    await p.g.act(async () => { await p.g.useStore.getState().loadFeed(); });
    await p.wait(30);
    const { feedCards, feedDone } = p.g.useStore.getState();
    const of = (key) => feedCards.find(c => c.key === key);
    check('fixture: the answers wait and the whole stream is in', p.kept().length === 3 && feedCards.length === items.length, `${p.kept().length} kept, ${feedCards.length} cards`);
    check('opening questions answered here are not asked again', of('lesson:12') && !of('lesson:12').preQuestions, JSON.stringify(of('lesson:12')?.preQuestions));
    check('control: another topic still asks its own', of('lesson:13')?.preQuestions?.length === 1, JSON.stringify(of('lesson:13')?.preQuestions));
    check('a card rated here onto a later day is done, with the date of its rating', feedDone['flashcard:31'] && of('flashcard:31')?.card.next_review === later && of('flashcard:31').card.review_count === 3,
        `${!!feedDone['flashcard:31']} ${of('flashcard:31')?.card.next_review}`);
    check('a card rated here that is due again is asked again, from where its rating left it', !feedDone['flashcard:32'] && of('flashcard:32')?.card.next_review === sooner && of('flashcard:32').card.stability === 9,
        `${!!feedDone['flashcard:32']} ${of('flashcard:32')?.card.next_review}`);
    check('control: a card not rated here is as the computer sent it', !feedDone['flashcard:33'] && of('flashcard:33')?.card.review_count === 2, JSON.stringify(of('flashcard:33')?.card));
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- flashcards ---');
const FC = {
    id: 9, front: 'de fiets', back: 'the bicycle', project_id: 1, node_id: 5, project_name: 'Dutch', project_color: '#3b82f6', node_title: 'Words',
    ease_factor: 2.5, interval_days: 3, repetitions: 2, next_review: '2026-12-01T00:00:00.000Z', last_reviewed: '2026-11-28T00:00:00.000Z',
    stability: 3, difficulty: 5, state: 2, lapses: 0, media: null,
};
const FCARD = { key: 'flashcard:9', kind: 'flashcard', isNew: false, card: FC };
const ticked = (host) => !!host.querySelector('[aria-label="Done"]');
const ratingButtons = (host) => [...host.querySelectorAll('button[data-rating]')];
{
    const p = page({ routes: { '/api/ai/flashcards/9': () => json(FC) } });
    const c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait();
    await p.goAway();
    await p.click(c.host.querySelector('[data-card-plate]'));
    await p.wait();
    const rates = ratingButtons(c.host);
    check('fixture: the feed flashcard flips to its four ratings', rates.length === 4, `${rates.length} ratings`);
    check('computer gone: the feed card can be rated all the same', rates.length > 0 && rates.every(b => !b.disabled), rates.map(b => b.disabled).join(','));
    await p.click(rates[2]);
    await p.wait(200);
    const mine = p.kept();
    check('...the rating is kept on this device, and nothing is toasted', mine.length === 1 && mine[0].kind === 'rating' && mine[0].body.rating != null && p.toasts().length === 0,
        `${JSON.stringify(mine.map(a => a.kind))}; ${p.toasts().join(' | ')}`);
    check('...the card says it is not saved yet, and has no tick', KEPT.test(c.host.textContent) && !ticked(c.host), `${ticked(c.host)} ${c.host.textContent.slice(-200)}`);
    await p.comeBack();
    const puts = p.sent('/api/ai/flashcards/9', 'PUT');
    check('...and it is sent by itself, once, under its name, when the computer answers', puts.length === 1 && puts[0].name === mine[0]?.id && p.kept().length === 0,
        `${puts.length} sent, ${p.kept().length} kept`);
    check('...after which the card says that it is saved, and has its tick', !KEPT.test(c.host.textContent) && SAVED.test(c.host.textContent) && ticked(c.host), c.host.textContent.slice(-200));
    await p.click(p.buttons(c.host, 'Undo')[0]);
    await p.wait(200);
    check('...taken back, it says nothing more', p.sent('/api/ai/flashcards/9', 'PUT').length === 2 && !SAVED.test(c.host.textContent) && !ticked(c.host), c.host.textContent.slice(-200));
    await p.click(ratingButtons(c.host)[2]);
    await p.wait(200);
    check('...nor of a rating the computer took at once', p.sent('/api/ai/flashcards/9', 'PUT').length === 3 && ticked(c.host) && !SAVED.test(c.host.textContent), c.host.textContent.slice(-200));
    p.close();
}
{
    // Rated and taken back while the computer is gone: neither has anything to
    // tell it. The undo goes all the same, for the rating may have got there.
    const p = page({ routes: { '/api/ai/flashcards/9': () => json(FC) } });
    const c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait();
    await p.goAway();
    await p.click(c.host.querySelector('[data-card-plate]'));
    await p.wait();
    await p.click(ratingButtons(c.host)[2]);
    await p.wait(200);
    const name = p.kept()[0]?.id;
    await p.click(p.buttons(c.host, 'Undo')[0] ?? p.buttons(c.host, 'Undo the last rating')[0]);
    await p.wait(200);
    check('a rating taken back while the computer is gone: only the undo is kept, by the rating\'s name',
        !!name && p.kept().length === 1 && p.kept()[0].body.undo_answer === name && p.toasts().length === 0, `${JSON.stringify(p.kept().map(a => a.body))}; ${p.toasts().join(' | ')}`);
    check('...and the card can be rated again', !KEPT.test(c.host.textContent) && ratingButtons(c.host).every(b => !b.disabled), c.host.textContent.slice(-200));
    p.close();
}
{
    // One answer waits, on the disk. The next is on its first send and in no
    // storage yet: to close the page now would lose it.
    const p = page({ disk: diskOf([], 0, 600), routes: { [CONSUME]: () => json({ error: 'busy' }, 500), '/api/ai/flashcards/9': () => new Promise(() => { }) } });
    p.w.Storage.prototype.setItem = () => { throw new p.w.DOMException('no room', 'QuotaExceededError'); };
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    const next = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait();
    await p.click(p.buttons(c.host, '4')[0]);
    await p.wait(1_000);
    check('an answer waits, on the disk alone: the page may be closed', MAY_CLOSE.test(c.host.textContent), c.host.textContent.slice(-160));
    const calm = noteLook(c.host);
    await p.click(next.host.querySelector('[data-card-plate]'));
    await p.click(ratingButtons(next.host)[2]);
    await p.wait(100);
    check('...until the next one is given and not written yet: the page is to stay open', KEEP_OPEN.test(c.host.textContent) && !MAY_CLOSE.test(c.host.textContent), c.host.textContent.slice(-160));
    const warning = noteLook(c.host);
    check('...in the warning colour, which the other note is not', warning.warns && !calm.warns, JSON.stringify([calm.warns, warning.warns]));
    check('...and with an icon of its own', !!calm.icon && !!warning.icon && calm.icon !== warning.icon, `${calm.icon} | ${warning.icon}`);
    await p.wait(800);
    check('...and once that is on the disk too it may be closed again', MAY_CLOSE.test(c.host.textContent) && !KEEP_OPEN.test(c.host.textContent), c.host.textContent.slice(-160));
    p.close();
}
{
    // What waits is stored. Of the minutes of study the learner is told nothing,
    // so a storage that has no room for them does not make the answers unsaved.
    const p = page({ routes: { [CONSUME]: () => json({ error: 'busy' }, 500), '/api/study-time': () => json({ error: 'busy' }, 500) } });
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    await p.click(p.buttons(c.host, '4')[0]);
    await p.wait(300);
    p.w.Storage.prototype.setItem = () => { throw new p.w.DOMException('no room', 'QuotaExceededError'); };
    await p.g.act(() => p.g.giveAnswer({ kind: 'study-time', id: 'st000001', method: 'POST', path: '/study-time', subject: 'study-time:st000001', body: { flushId: 'st000001', entries: [] } }));
    await p.wait(300);
    check('minutes that no storage takes do not make a stored answer unsaved', !p.g.canReloadNow() && MAY_CLOSE.test(c.host.textContent) && !KEEP_OPEN.test(c.host.textContent), c.host.textContent.slice(-160));
    p.close();
}
{
    // An answer the server refused while no storage had room for it: it is not
    // sent from here again, so staying on the page does not save it.
    let says = 500;
    const p = page({ routes: { [CONSUME]: () => json({ error: 'busy' }, 500), '/api/ai/flashcards/8': () => json({ error: 'no such card' }, says) } });
    const setItem = p.w.Storage.prototype.setItem;
    p.w.Storage.prototype.setItem = () => { throw new p.w.DOMException('no room', 'QuotaExceededError'); };
    await p.g.act(() => p.g.giveAnswer({ kind: 'rating', method: 'PUT', path: '/ai/flashcards/8', subject: 'card:8', body: { rating: 'good' } }));
    says = 404;
    await p.comeBack();
    p.w.Storage.prototype.setItem = setItem;
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    await p.click(p.buttons(c.host, '4')[0]);
    await p.wait(300);
    check('one refused before does not make the next answer, which is stored, unsaved', p.toasts().some(m => /failed to save/i.test(m)) && MAY_CLOSE.test(c.host.textContent) && !KEEP_OPEN.test(c.host.textContent), `${p.toasts().join(' | ')}; ${c.host.textContent.slice(-160)}`);
    check('...nor keeps a new build of the app from loading', p.g.canReloadNow());
    p.close();
}
{
    // A rating that waited is refused when it is sent at last: its card was
    // deleted on the computer meanwhile. Nothing on it may look saved.
    for (const away of [false, true]) {
        let says = 200;
        const p = page({ routes: { '/api/ai/flashcards/9': () => (says === 200 ? json(FC) : json({ error: 'Card not found' }, says)) } });
        p.g.act(() => p.g.useStore.setState({ feedCards: [FCARD] }));
        const card = () => p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
        let c = card();
        await p.wait();
        await p.goAway();
        await p.click(c.host.querySelector('[data-card-plate]'));
        await p.wait();
        await p.click(ratingButtons(c.host)[0]);
        await p.wait(200);
        const stream = () => p.g.useStore.getState().feedCards.length;
        check(`fixture: a card rated Again${away ? ', and scrolled away' : ''}: it waits, and comes back further down`, p.kept().length === 1 && stream() === 2, `${p.kept().length} kept, ${stream()} in the stream`);
        if (away) c.done();
        says = 404;
        await p.comeBack();
        if (away) { c = card(); await p.wait(); }
        check('a rating refused in the end is said, once', p.toasts().filter(m => /failed to save/i.test(m)).length === 1, p.toasts().join(' | '));
        check('...and its card has no tick', !ticked(c.host) && !p.g.useStore.getState().feedDone[FCARD.key]);
        if (!away) {
            check('...no word on when it comes back, and nothing to undo', !/coming back|next review/i.test(c.host.textContent) && p.buttons(c.host, 'Undo').length === 0, c.host.textContent.slice(-200));
            check('...it can be rated again', ratingButtons(c.host).length === 4 && ratingButtons(c.host).every(b => !b.disabled));
            check('...and the copy the rating put further down is gone', stream() === 1, `${stream()} in the stream`);
        }
        p.close();
    }
}
{
    // The same, told by another tab of the app: it sent this rating, was
    // refused, and has written that down where this tab reads it.
    const p = page({ routes: { '/api/ai/flashcards/9': () => json({ error: 'Card not found' }, 404), [CONSUME]: () => json({ error: 'Card not found' }, 404) } });
    p.g.act(() => p.g.useStore.setState({ feedCards: [FCARD] }));
    const c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    const q = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    await p.goAway();
    await p.click(c.host.querySelector('[data-card-plate]'));
    await p.wait();
    await p.click(ratingButtons(c.host)[2]);
    await p.click(p.buttons(q.host, '4')[0]);
    await p.wait(300);
    const given = p.kept();
    check('fixture: a rating and an answer wait', given.map(a => a.kind).sort().join() === 'feed,rating' && KEPT.test(c.host.textContent) && KEPT.test(q.host.textContent), JSON.stringify(given.map(a => a.kind)));
    for (const a of given) p.w.localStorage.setItem(`terramentor.answer.${a.id}`, JSON.stringify({ ...a, refused: 'Card not found', refusedAt: Date.now() }));
    await p.g.act(async () => { p.w.dispatchEvent(new p.w.StorageEvent('storage', { key: 'terramentor.answers' })); });
    await p.wait(300);
    check('refused by way of another tab: the card has no tick and can be rated again', !ticked(c.host) && !/next review/i.test(c.host.textContent) && p.buttons(c.host, 'Undo').length === 0
        && ratingButtons(c.host).length === 4 && ratingButtons(c.host).every(b => !b.disabled), c.host.textContent.slice(-200));
    check('...the question can be sent again', !p.g.useStore.getState().feedDone[QCARD.key] && p.buttons(q.host, 'Continue').length === 1, q.host.textContent.slice(-200));
    const said = p.toasts().filter(m => /failed to save/i.test(m)).length;
    await p.comeBack();
    check('...this tab says so too, and does not ask the server again', said >= 1 && p.toasts().filter(m => /failed to save/i.test(m)).length === said && p.sent('/api/ai/flashcards/9', 'PUT').length === 0 && p.sent(CONSUME).length === 0,
        `${said} said; ${p.toasts().join(' | ')}`);
    p.close();
}
{
    // A card rated Again and its copy further down rated too: what is refused
    // is the rating of one of them, or of both.
    for (const firstSaved of [true, false]) {
        let says = 200;
        const p = page({ routes: { '/api/ai/flashcards/9': () => (says === 200 ? json({ id: 9 }) : json({ error: 'Card not found' }, says)) } });
        p.g.act(() => p.g.useStore.setState({ feedCards: [FCARD], feedHeader: { stats: { ...STATS, itemsDoneToday: 0 } } }));
        const made = new Map();
        const typeOf = (card) => made.get(card.key) ?? made.set(card.key, feedCard(p, p.g.M.FlashcardFeedCard, card)).get(card.key);
        const Stream = () => p.g.useStore(s => s.feedCards).map(card => p.h('div', { key: card.key, 'data-k': card.key }, p.h(typeOf(card))));
        const s = p.mount(p.h(Stream));
        const of = (key) => s.host.querySelector(`[data-k="${key}"]`);
        const rate = async (key, i) => { await p.click(of(key).querySelector('[data-card-plate]')); await p.wait(); await p.click(ratingButtons(of(key))[i]); await p.wait(200); };
        await p.wait();
        if (!firstSaved) await p.goAway();
        await rate(FCARD.key, 0);
        if (firstSaved) await p.goAway();
        await rate(`${FCARD.key}-again1`, 2);
        const state = () => { const st = p.g.useStore.getState(); return [st.feedCards.map(c => c.key).join(), Object.keys(st.feedDone).sort().join(), st.feedHeader.stats.cardsReviewedToday, st.feedHeader.stats.itemsDoneToday].join(' / '); };
        const both = `${FCARD.key},${FCARD.key}-again1`;
        check(`fixture: a card and its copy, both rated, ${firstSaved ? 'the first with the computer there' : 'neither sent'}`, state() === `${both} / ${both} / 2 / 2`, state());
        says = 404;
        await p.comeBack(800);
        if (firstSaved) check('the copy\'s rating is refused: the copy is open again, and the card above keeps its own, and its tick', state() === `${both} / ${FCARD.key} / 1 / 1` && ticked(of(FCARD.key)), state());
        else check('both are refused: the card is open again, its copy is gone and neither is counted', state() === `${FCARD.key} /  / 0 / 0` && !ticked(of(FCARD.key)), state());
        p.close();
    }
}
{
    // A rating that waits is taken back, and the computer is slow to say so: it
    // was never saved, so the card has no tick in between.
    const p = page({ routes: { '/api/ai/flashcards/9': (_, body) => (body.undo_answer ? new Promise(() => { }) : json({ error: 'busy' }, 500)) } });
    const c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait();
    await p.click(c.host.querySelector('[data-card-plate]'));
    await p.wait();
    await p.click(ratingButtons(c.host)[2]);
    await p.wait(300);
    const before = [KEPT.test(c.host.textContent), ticked(c.host)];
    await p.click(p.buttons(c.host, 'Undo')[0] ?? p.buttons(c.host, 'Undo the last rating')[0]);
    await p.wait(100);
    check('a waiting rating being taken back: no tick while the computer thinks', before.join() === 'true,false' && p.sent('/api/ai/flashcards/9', 'PUT').some(r => r.body.undo_answer) && !ticked(c.host),
        `${before} then tick ${ticked(c.host)}`);
    p.close();
}
{
    // A rating lost while the computer is there (a blip): it goes again by
    // itself under the same name, so the server can tell one that already
    // landed from a second review.
    let calls = 0;
    const p = page({ routes: { '/api/ai/flashcards/9': () => { calls++; if (calls === 1) gone(); return json(FC); } } });
    const c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait();
    await p.click(c.host.querySelector('[data-card-plate]'));
    await p.wait();
    const good = () => ratingButtons(c.host).find(b => /Good/.test(b.textContent));
    await p.click(good());
    await p.wait(600);
    const puts = p.sent('/api/ai/flashcards/9', 'PUT');
    check('a feed rating lost on the way goes again by itself: the same review, the same name',
        puts.length === 2 && !!puts[0].name && puts[0].name === puts[1].name && puts[0].body?.last_reviewed === puts[1].body?.last_reviewed && p.kept().length === 0,
        `${puts.map(r => r.name).join(' vs ')}; ${p.kept().length} kept`);
    p.close();
}
{
    const p = page({ routes: { '/api/ai/flashcards/9': () => json(FC) } });
    p.mount(p.h(p.g.M.GlobalFlashcardReview, { fetchCards: async () => [FC], onClose() { } }));
    await p.wait(300);
    await p.goAway();
    const surface = p.w.document.querySelector('[role="region"]');
    check('fixture: the full-screen review is up', !!surface && /de fiets/.test(surface.textContent), surface?.textContent.slice(0, 120) ?? 'no surface');
    check('computer gone: the full-screen review says why itself (it covers the header)', LINE.test(surface?.textContent ?? ''), surface?.textContent.slice(0, 200));
    await p.click(p.buttons(p.w.document.body, 'Reveal answer')[0]);
    await p.wait();
    const rates = ratingButtons(p.w.document.body);
    check('...its card can be rated all the same', rates.length === 4 && rates.every(b => !b.disabled), rates.map(b => b.disabled).join(','));
    await p.g.act(async () => { p.w.document.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: '3', bubbles: true })); });
    await p.wait(200);
    check('...by its key too: the rating is kept, nothing is toasted', p.kept().filter(a => a.kind === 'rating').length === 1 && p.toasts().length === 0,
        `${p.kept().length} kept; ${p.toasts().join(' | ')}`);
    check('...and the review says that ratings are still to be saved', RATINGS_KEPT.test(surface?.textContent ?? ''), surface?.textContent.slice(-200));
    await p.comeBack();
    const end = p.w.document.querySelector('[role="region"]')?.textContent ?? '';
    check('...and then, on its last screen, that they are', p.kept().length === 0 && RATINGS_SAVED.test(end) && !KEPT.test(end), end.slice(0, 300));
    p.close();
}
for (const [view, surface] of [['full-screen', 'GlobalFlashcardReview'], ['topic', 'FlashcardView']]) {
    // Two of four cards rated while the computer is gone. It takes both, or the first alone.
    const four = [9, 10, 11, 12].map(id => ({ ...FC, id, front: `card ${id}` }));
    for (const refused of [false, true]) {
        const says = new Map();
        const p = page({ routes: Object.fromEntries(four.map(card => [`/api/ai/flashcards/${card.id}`, () => (says.get(card.id) ? json({ error: 'Card not found' }, 404) : json(card))])) });
        p.mount(p.h(p.g.M[surface], { fetchCards: async () => four, flashcards: four, onClose() { }, onDelete() { } }));
        await p.wait(300);
        const body = p.w.document.body, words = () => body.textContent;
        const rate = async () => { await p.click(p.buttons(body, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(body)[2]); await p.wait(200); };
        await p.goAway();
        await rate();
        await rate();
        check(`fixture: ${view} review, two ratings wait${refused ? ', one of a card that is gone' : ''}`, p.kept().length === 2 && RATINGS_KEPT.test(words()) && /card 11/.test(words()), `${p.kept().length} kept; ${words().slice(-200)}`);
        if (refused) says.set(9, true);
        await p.comeBack(600);
        if (refused) {
            check('...the computer refuses one: the review does not call the ratings saved', p.toasts().some(m => /failed to save/i.test(m)) && !KEPT.test(words()) && !SAVED.test(words()), `${p.toasts().join(' | ')}; ${words().slice(-200)}`);
            p.close();
            continue;
        }
        check('...the computer takes both: the review says that they are saved', p.kept().length === 0 && RATINGS_SAVED.test(words()) && !KEPT.test(words()), words().slice(-200));
        await p.goAway();
        await p.click(p.buttons(body, 'Undo the last rating')[0]);
        await p.wait(200);
        check('...but not while the taking back of the last one waits', p.kept().map(a => a.kind).join() === 'undo' && /card 10/.test(words()) && !SAVED.test(words()), `${JSON.stringify(p.kept().map(a => a.kind))}; ${words().slice(-200)}`);
        await p.comeBack(600);
        check('...nor once it is taken back', p.kept().length === 0 && !SAVED.test(words()), words().slice(-200));
        await rate();
        check('...nor of one that the computer takes at once', /card 11/.test(words()) && p.kept().length === 0 && !SAVED.test(words()), words().slice(-200));
        await p.goAway();
        await rate();
        await p.comeBack(600);
        check('...and says it again of one that waits after that', RATINGS_SAVED.test(words()), words().slice(-200));
        p.close();
    }
}
for (const [view, surface, again] of [['full-screen', 'GlobalFlashcardReview', 'Review again'], ['topic', 'FlashcardView', 'Study again']]) {
    // Another round after the last screen. What it says is about its own
    // ratings, and about those that still wait.
    for (const waits of [false, true]) {
        const p = page({ routes: { '/api/ai/flashcards/9': () => json(FC) } });
        let round = 0;
        const next = { ...FC, id: 10, front: 'de stoel' };
        p.mount(p.h(p.g.M[surface], { fetchCards: async () => [round++ ? next : FC], flashcards: [FC], onClose() { }, onDelete() { } }));
        await p.wait(300);
        const body = p.w.document.body, words = () => body.textContent;
        const knewIt = () => [...body.querySelectorAll('button')].find(b => /^Knew it/.test(b.textContent));
        await p.goAway();
        await p.click(p.buttons(body, 'Reveal answer')[0]);
        await p.wait();
        await p.click(ratingButtons(body)[2]);
        await p.wait(200);
        if (!waits) await p.comeBack(600);
        check(`fixture: ${view} review, the last screen says that the rating ${waits ? 'waits' : 'is saved'}`, p.buttons(body, again).length === 1 && (waits ? RATINGS_KEPT : RATINGS_SAVED).test(words()), words().slice(-200));
        await p.click(p.buttons(body, again)[0]);
        await p.wait(300);
        const asks = p.buttons(body, 'Reveal answer').length === 1;
        if (waits) {
            await p.click(p.buttons(body, 'Reveal answer')[0]);
            await p.wait();
            // The topic's own card is not due yet and says that instead, so there the last screen does.
            if (knewIt()) { await p.click(knewIt()); await p.wait(200); }
            check('...another round: the rating before it still waits, and that is said', asks && RATINGS_KEPT.test(words()), words().slice(-200));
            await p.comeBack(600);
            check('...until it is saved', p.kept().length === 0 && RATINGS_SAVED.test(words()), words().slice(-200));
            p.close();
            continue;
        }
        check('...another round: nothing is called saved in it', asks && !SAVED.test(words()), words().slice(-200));
        if (surface === 'FlashcardView') {
            // A card that is not due yet: "Knew it" writes nothing.
            const before = p.sent('/api/ai/flashcards/9', 'PUT').length;
            await p.click(p.buttons(body, 'Reveal answer')[0]);
            await p.wait();
            await p.click(knewIt());
            await p.wait(200);
            check('...nor on its last screen when it rated nothing', p.buttons(body, again).length === 1 && p.sent('/api/ai/flashcards/9', 'PUT').length === before && !SAVED.test(words()), words().slice(-200));
        }
        p.close();
    }
}
{
    // The computer is slow with a rating, which is then taken back; its word on the rating comes last.
    let free;
    const two = [FC, { ...FC, id: 10, front: 'de stoel' }];
    const p = page({ routes: { '/api/ai/flashcards/9': (_, body) => (body.undo_answer ? json(FC) : new Promise((ok) => { free = () => ok(json(FC)); })) } });
    p.mount(p.h(p.g.M.GlobalFlashcardReview, { fetchCards: async () => two, onClose() { } }));
    await p.wait(300);
    const body = p.w.document.body, words = () => body.textContent;
    await p.click(p.buttons(body, 'Reveal answer')[0]);
    await p.wait();
    await p.click(ratingButtons(body)[2]);
    await p.wait(2_900);
    check('fixture: a rating the computer is slow with is kept', p.kept().length === 1 && /ratings kept on this device/i.test(words()) && /de stoel/.test(words()), words().slice(-200));
    await p.click(p.buttons(body, 'Undo the last rating')[0]);
    await p.wait(300);
    free();
    await p.wait(300);
    // Turned, so that the card is drawn again.
    await p.g.act(async () => { p.w.document.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true })); });
    await p.wait();
    check('a rating taken back before the computer has answered it is never called saved', /de fiets/.test(words()) && p.kept().length === 0 && !SAVED.test(words()) && !KEPT.test(words()), words().slice(-200));
    p.close();
}
for (const [view, surface] of [['full-screen', 'GlobalFlashcardReview'], ['topic', 'FlashcardView']]) {
    // The computer is back and slow. While it has the first rating the second is
    // pressed, and the word on the first comes while the second is on its way.
    const three = [9, 10, 11].map(id => ({ ...FC, id, front: `card ${id}` }));
    const free = new Map();
    let slow = false;
    const p = page({ routes: Object.fromEntries(three.map(card => [`/api/ai/flashcards/${card.id}`, () => (slow ? new Promise((ok) => { free.set(card.id, () => ok(json(card))); }) : json(card))])) });
    p.mount(p.h(p.g.M[surface], { fetchCards: async () => three, flashcards: three, onClose() { }, onDelete() { } }));
    await p.wait(300);
    const body = p.w.document.body, words = () => body.textContent;
    const rate = async () => { await p.click(p.buttons(body, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(body)[2]); await p.wait(200); };
    await p.goAway();
    await rate();
    slow = true;
    await p.comeBack(300);
    await rate();
    check(`fixture: ${view} review, a rating that waited and the next one are both on their way`, free.size === 2 && p.kept().length === 2, `${[...free.keys()]}; ${p.kept().length} kept`);
    free.get(9)();
    await p.wait(200);
    check('...the first is saved: nothing is called saved while the second is on its way', p.kept().length === 1 && !SAVED.test(words()), words().slice(-200));
    free.get(10)();
    await p.wait(300);
    check('...both are, and the review says so', p.kept().length === 0 && RATINGS_SAVED.test(words()), words().slice(-200));
    p.close();
}
for (const last of ['taken back', 'taken at once']) {
    // The first of two ratings is saved after something newer: the second was
    // taken back, or the computer took that one first.
    const three = [9, 10, 11].map(id => ({ ...FC, id, front: `card ${id}` }));
    let busy = last === 'taken at once';
    const p = page({ routes: Object.fromEntries(three.map(card => [`/api/ai/flashcards/${card.id}`, () => (busy && card.id === 9 ? json({ error: 'busy' }, 500) : json(card))])) });
    p.mount(p.h(p.g.M.GlobalFlashcardReview, { fetchCards: async () => three, onClose() { } }));
    await p.wait(300);
    const body = p.w.document.body, words = () => body.textContent;
    const rate = async () => { await p.click(p.buttons(body, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(body)[2]); await p.wait(200); };
    if (!busy) await p.goAway();
    await rate();
    await rate();
    if (!busy) { await p.click(p.buttons(body, 'Undo the last rating')[0]); await p.wait(200); }
    check(`fixture: the first of two ratings waits, the last was ${last}`, p.kept().filter(a => a.kind === 'rating').length === 1 && /ratings kept on this device/i.test(words()), `${JSON.stringify(p.kept().map(a => a.kind))}; ${words().slice(-200)}`);
    busy = false;
    await p.comeBack(600);
    check('...the review says when it is saved', p.kept().length === 0 && RATINGS_SAVED.test(words()) && !KEPT.test(words()), words().slice(-200));
    await rate();
    check('...and no longer once another is given', p.kept().length === 0 && !SAVED.test(words()), words().slice(-200));
    p.close();
}
{
    // One card rated with the computer there; then it goes. The undo is an
    // answer too.
    const FC2 = { ...FC, id: 10, front: 'de stoel', back: 'the chair' };
    const p = page({ routes: { '/api/ai/flashcards/9': () => json(FC), '/api/ai/flashcards/10': () => json(FC2) } });
    p.mount(p.h(p.g.M.GlobalFlashcardReview, { fetchCards: async () => [FC, FC2], onClose() { } }));
    await p.wait(300);
    await p.click(p.buttons(p.w.document.body, 'Reveal answer')[0]);
    await p.wait();
    await p.click(ratingButtons(p.w.document.body)[2]);
    await p.wait(300);
    const undo = () => p.buttons(p.w.document.body, 'Undo the last rating')[0];
    check('fixture: after a rating with the computer there, Undo is offered', !!undo() && !undo().disabled, `undo=${!!undo()} disabled=${undo()?.disabled}`);
    const given = p.sent('/api/ai/flashcards/9', 'PUT')[0];
    await p.goAway();
    check('computer gone: Undo is still offered', !!undo() && !undo().disabled, `disabled=${undo()?.disabled}`);
    await p.click(undo());
    await p.wait(200);
    check('...it brings the card back, and is kept to be sent', /de fiets/.test(p.w.document.body.textContent) && p.kept().length === 1
        && p.kept()[0].body.undo_answer === given?.name && p.toasts().length === 0, `${JSON.stringify(p.kept().map(a => a.body))}; ${p.toasts().join(' | ')}`);
    check('...the card is asked again, with no word on what is saved', /How well did you know this/.test(p.w.document.body.textContent) && !/kept on this device|saved yet/i.test(p.w.document.body.textContent), p.w.document.body.textContent.slice(-200));
    await p.comeBack();
    const puts = p.sent('/api/ai/flashcards/9', 'PUT');
    check('...and goes once, naming the rating, when the computer answers', puts.length === 2 && puts[1].body?.undo_answer === given?.name && p.kept().length === 0,
        `${puts.length} sent, ${p.kept().length} kept`);
    p.close();
}

console.log('--- a downloaded course, and the computer is back ---');
for (const [view, again] of [['due', false], ['due', true], ['deck', false]]) {
    // Five cards of the copy. One is rated here; two are reviewed on the
    // computer meanwhile, and one of those is on the screen. `again`: the
    // review is opened anew with that rating still waiting.
    const five = [9, 10, 11, 12, 13].map(id => ({ ...FC, id, front: `card ${id}` }));
    const DECK = { project: { id: 1, name: 'Dutch', color: '#3b82f6', icon: '', kind: 'deck', description: '' }, totals: { new: 0, learning: 0, young: 5, mature: 0, relearning: 0, cards: 5 }, dueReviews: 5, newAvailable: 0, newRemaining: 0, newPerDay: 20, introducedToday: 0, reviewed: 5, lapsed: 0, seen: 5, forecast: { days: [], beyond: 0 }, stages: [], matureDays: 21, currentStageId: null, desiredRetention: 0.9 };
    const path = view === 'due' ? '/api/projects/1/flashcards/due' : '/api/projects/1/deck/queue';
    const reply = (cards) => json(view === 'due' ? cards : { cards, counts: DECK, reviews: cards.length, fresh: 0 });
    const there = five.filter(card => [11, 13].includes(card.id));
    const p = page({ routes: { ...Object.fromEntries(five.map(card => [`/api/ai/flashcards/${card.id}`, () => json(card)])), [path]: () => reply(there), '/api/projects/1/deck': () => json(DECK) } });
    const here = (url) => { const at = new URL(url, 'http://localhost/').pathname; const res = at === path ? reply(five) : at === '/api/projects/1/deck' ? json(DECK) : null; res?.headers.set('x-study-engine', '1'); return res; };
    p.g.setDeviceReplies((url, init, network) => { const res = p.net.mode === 'gone' ? here(url) : null; return res ? Promise.resolve(res) : network(); });
    await p.goAway();
    const open = async () => { const m = p.mount(view === 'due' ? p.h(p.g.M.GlobalFlashcardReview, { projectId: 1, onClose() { } }) : p.h(p.g.M.CardsPanel, { projectId: 1, studyNow: true })); await p.wait(400); return m; };
    const opened = await open();
    const body = p.w.document.body;
    const front = () => /card (\d+)/.exec(body.querySelector('[role="region"]')?.textContent ?? '')?.[1] ?? 'none';
    const rate = async () => { const was = front(); await p.click(p.buttons(body, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(body)[2]); await p.wait(200); return was; };
    const asked = [await rate()];
    if (again) { opened.done(); await open(); }
    check(`fixture: a review (${view}${again ? ', opened again' : ''}) of the copy, with one rated and the next on the screen`, asked[0] === '9' && front() === '10' && p.sent(path, 'GET').length === 0, `${asked}, ${front()}`);
    await p.comeBack(600);
    check('...the computer is asked, and the card on the screen stays', p.sent(path, 'GET').length === 1 && front() === '10', `${p.sent(path, 'GET').length} asked, ${front()}`);
    for (let i = 0; i < 5 && ratingButtons(body).length + p.buttons(body, 'Reveal answer').length; i++) asked.push(await rate());
    check('...of those to come, only what is still due there is asked', asked.join() === '9,10,11,13', asked.join());
    const end = body.querySelector('[role="region"]')?.textContent ?? '';
    check('...and the count at the end is of those rated in it', new RegExp(`reviewed ${again ? 3 : 4} flashcards`).test(end), end.slice(0, 300));
    await p.goAway();
    await p.comeBack(600);
    check('...asked once: these cards are the computer\'s now', p.sent(path, 'GET').length === 1, `${p.sent(path, 'GET').length} asked`);
    p.close();
}
{
    // Skipped in the copy, and reviewed on the computer meanwhile. Then a copy
    // with nothing due, of a course that has two due by now.
    const five = [9, 10, 11, 12, 13].map(id => ({ ...FC, id, front: `card ${id}` }));
    const path = '/api/projects/1/flashcards/due';
    for (const [here, there] of [[five, [11, 13]], [[], [9, 10]]]) {
        const p = page({ routes: { ...Object.fromEntries(five.map(card => [`/api/ai/flashcards/${card.id}`, () => json(card)])), [path]: () => json(five.filter(card => there.includes(card.id))) } });
        p.g.setDeviceReplies((url, init, network) => { if (p.net.mode !== 'gone' || new URL(url, 'http://localhost/').pathname !== path) return network(); const res = json(here); res.headers.set('x-study-engine', '1'); return Promise.resolve(res); });
        await p.goAway();
        p.mount(p.h(p.g.M.GlobalFlashcardReview, { projectId: 1, onClose() { } }));
        await p.wait(400);
        const body = p.w.document.body;
        const said = () => body.querySelector('[role="region"]')?.textContent ?? '';
        const front = () => /card (\d+)/.exec(said())?.[1] ?? 'none';
        if (!here.length) {
            check('fixture: the copy has no card due', /No cards due/.test(said()), said().slice(0, 200));
            await p.comeBack(600);
            check('...and the two that are due on the computer come', front() === '9' && !/No cards due/.test(said()), said().slice(0, 200));
            p.close();
            continue;
        }
        const label = (b) => b.getAttribute('aria-label') ?? b.textContent.trim();
        await p.click(p.buttons(body, 'More')[0]);
        await p.click([...body.querySelectorAll('button, [role="menuitem"]')].find(b => /^Skip this card/.test(label(b))));
        await p.wait(150);
        check('fixture: the first card is skipped, the second is on the screen', front() === '10' && /1 skipped/.test(body.textContent), `${front()}; ${[...body.querySelectorAll('button')].map(label)}`);
        await p.comeBack(600);
        const undo = p.buttons(body, 'Undo the last rating')[0];
        check('...reviewed elsewhere: Undo does not bring it back', p.sent(path, 'GET').length === 1 && front() === '10' && (!undo || undo.disabled), `${front()}, undo ${!!undo} ${undo?.disabled}`);
        check('...nor is it counted as skipped', !/\d skipped/.test(body.textContent), body.textContent.slice(0, 200));
        const asked = [];
        for (let i = 0; i < 5 && ratingButtons(body).length + p.buttons(body, 'Reveal answer').length; i++) { asked.push(front()); await p.click(p.buttons(body, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(body)[2]); await p.wait(200); }
        check('...and the end counts those rated', asked.join() === '10,11,13' && /reviewed 3 flashcards/.test(said()), `${asked}; ${said().slice(0, 200)}`);
        p.close();
    }
    {
        // One rated, the next skipped, and that one is gone: the step back is the rating's.
        const p = page({ routes: { ...Object.fromEntries(five.map(card => [`/api/ai/flashcards/${card.id}`, () => json(card)])), [path]: () => json([five[2]]) } });
        p.g.setDeviceReplies((url, init, network) => { if (p.net.mode !== 'gone' || new URL(url, 'http://localhost/').pathname !== path) return network(); const res = json(five.slice(0, 3)); res.headers.set('x-study-engine', '1'); return Promise.resolve(res); });
        await p.goAway();
        p.mount(p.h(p.g.M.GlobalFlashcardReview, { projectId: 1, onClose() { } }));
        await p.wait(400);
        const body = p.w.document.body;
        const front = () => /card (\d+)/.exec(body.querySelector('[role="region"]')?.textContent ?? '')?.[1] ?? 'none';
        const takenBack = () => p.sent('/api/ai/flashcards/9', 'PUT').filter(r => r.body.undo_answer).length;
        await p.click(p.buttons(body, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(body)[2]); await p.wait(200);
        await p.click(p.buttons(body, 'More')[0]);
        await p.click([...body.querySelectorAll('button, [role="menuitem"]')].find(b => /^Skip this card/.test(b.getAttribute('aria-label') ?? b.textContent.trim())));
        await p.wait(150);
        await p.comeBack(600);
        check('fixture: one rated, one skipped, the third on the screen', front() === '11' && p.sent('/api/ai/flashcards/9', 'PUT').length === 1 && !takenBack(), `${front()}, ${p.sent('/api/ai/flashcards/9', 'PUT').length} sent`);
        await p.click(p.buttons(body, 'Undo the last rating')[0]);
        await p.wait(300);
        check('...Undo goes to the rated one, and takes its rating back', front() === '9' && takenBack() === 1, `${front()}, ${takenBack()} taken back`);
        p.close();
    }
}
{
    // The end of the stream of every course: a device with some of them does not say that there is nothing left.
    const LEFT = "That's everything for now — come back later or open a course to go deeper.";
    const HERE = "That's everything for now from the courses on this device. Your other courses are on your computer.";
    const notice = (message) => ({ key: 'notice-clear', kind: 'notice', message });
    for (const [what, stats, cards, says] of [
        ['with every course', STATS, [LCARD], LEFT],
        ['with some of the courses', null, [LCARD], HERE],
        ['with some of the courses, and a notice that says it', null, [notice(HERE)], HERE],
        ['with every course, and a notice that says it', STATS, [notice(LEFT)], LEFT],
        ['with every course again, after this device said its own', STATS, [notice(HERE)], HERE],
    ]) {
        const p = page();
        p.g.useStore.setState({ feedCards: cards, feedLoading: false, feedExhausted: true, feedHeader: { date: '2026-12-02', stats, catchUp: { active: false, overdueLeaves: 0, projects: [] }, deadline: null }, feedScope: null, projects: [{ id: 1, name: 'Dutch', color: '#3b82f6', kind: 'curriculum', status: 'active' }], projectsLoaded: true });
        const f = p.mount(p.h(p.g.M.FeedView));
        await p.wait();
        const lines = f.host.textContent.match(/That's everything for now[^.]*\.(?: Your other courses are on your computer\.)?/g) ?? [];
        check(`the home feed's end, ${what}: said once, and of what is here`, lines.length === 1 && lines[0] === says, JSON.stringify(lines));
        p.close();
    }
}
{
    // What the screen has may be older than what the computer has: another
    // field of it was changed there meanwhile.
    const LINK = { id: 3, node_id: 5, title: 'A grammar', url: 'https://example.org/a', type: 'article', position: 0, completed: 0 };
    const p = page({ routes: { '/api/resources/3': (_, body) => json({ ...LINK, ...body }), '/api/ai/flashcards/9': (_, body) => json({ ...FC, ...body }) } });
    p.g.act(() => p.g.useStore.setState({ resources: [LINK] }));
    const list = p.mount(p.h(p.g.M.ResourceList, { nodeId: 5 }));
    await p.wait();
    await p.click(p.buttons(list.host, 'Edit')[0]);
    p.typeInto([...list.host.querySelectorAll('input')].find(i => i.value === LINK.title), 'A better grammar');
    await p.click(p.buttons(list.host, 'Save')[0]);
    await p.wait();
    const put = p.sent('/api/resources/3', 'PUT');
    check('a link renamed: its new name is sent, not the address and kind the screen had', put.length === 1 && JSON.stringify(put[0].body) === '{"title":"A better grammar"}', JSON.stringify(put.map(r => r.body)));
    list.done();
    p.mount(p.h(p.g.M.FlashcardEditor, { card: FC, onClose() { }, onSaved() { }, onDeleted() { } }));
    await p.wait();
    p.typeInto([...p.w.document.querySelectorAll('textarea')].find(i => i.value === FC.back), 'the bike');
    await p.click(p.buttons(p.w.document.body, 'Save')[0]);
    await p.wait();
    const card = p.sent('/api/ai/flashcards/9', 'PUT');
    check('an answer rewritten: it is sent, not the question the screen had', card.length === 1 && JSON.stringify(card[0].body) === '{"back":"the bike"}', JSON.stringify(card.map(r => r.body)));
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- drills ---');
const SPEC = { key: 'drill-a', nodeId: 5, title: 'Doppler', modes: ['type'], items: [{ prompt: 'Wavelength gets longer', answer: 'Receding' }, { prompt: 'Siren pitch rises', answer: 'Approaching' }] };
const DRILL = '/api/nodes/5/mastery/drill';
/** Plays a whole round, each item answered right (the round deals them shuffled). */
async function playRound(p, host) {
    await p.click([...host.querySelectorAll('button')].find(b => b.textContent.includes('Start drill')));
    await p.wait();
    for (let i = 0; i < SPEC.items.length; i++) {
        const input = host.querySelector('input');
        if (!input) break;
        const item = SPEC.items.find(it => host.textContent.includes(it.prompt));
        p.typeInto(input, item?.answer ?? '');
        await p.click(p.buttons(host, 'Check')[0]);
        await p.wait(150);
        const next = p.buttons(host, 'Next')[0] ?? p.buttons(host, 'See results')[0];
        if (next) await p.click(next);
        await p.wait(1600);
    }
}
{
    const p = page({ routes: { [DRILL]: () => json({ mastery_score: 0.6 }) } });
    const m = p.mount(p.h(p.g.M.DrillModal, { spec: SPEC, onClose() { } }));
    await p.wait();
    await p.goAway();
    const dialog = p.w.document.querySelector('[role="dialog"]');
    check('computer gone: the drill says why itself (it covers the header)', LINE.test(dialog?.textContent ?? ''), dialog?.textContent.slice(0, 200));
    await playRound(p, m.host);
    const first = p.kept()[0];
    check('the finished round is kept on this device', p.kept().length === 1 && first?.kind === 'drill', `${JSON.stringify(p.kept())} :: ${m.host.textContent.slice(0, 200)}`);
    /** How often the topic's cards were told that an answer of it is saved, and so read their numbers again. */
    const told = () => p.g.useStore.getState().feedSavedByNode[SPEC.nodeId] ?? 0;
    check('...and no card of the topic is told that it is saved', told() === 0, `${told()}`);
    await p.comeBack();
    const resent = p.sent(DRILL);
    check('...and sent once the computer answers',
        resent.length === 1 && resent[0].body?.score === 2 && resent[0].body?.total === 2, resent.map(r => JSON.stringify(r.body)).join(' | ') || 'nothing sent');
    check('...with the round\'s own id, so it is written once',
        !!first?.body?.attemptId && resent[0]?.body?.attemptId === first.body.attemptId && resent[0]?.name === first.id, `${first?.body?.attemptId} vs ${resent[0]?.body?.attemptId}`);
    check('...and the topic\'s cards are told, once', told() === 1, `${told()}`);
    p.close();
}
{
    const p = page();
    const m = p.mount(p.h(p.g.M.DrillModal, { spec: SPEC, onClose() { } }));
    await p.wait();
    await p.goAway();
    await p.click([...m.host.querySelectorAll('button')].find(b => b.textContent.includes('Start drill')));
    await p.wait();
    const input = m.host.querySelector('input');
    if (input) p.typeInto(input, 'it moves away');
    await p.click(p.buttons(m.host, 'Check')[0]);
    await p.wait(200);
    check('computer known gone: a typed drill answer is not sent to the checker', !!input && p.sent('/api/ai/check-answer').length === 0,
        p.net.log.map(r => r.path).join(' '));
    check('...it says it cannot be checked and keeps the answer', UNCHECKED.test(m.host.textContent) && m.host.querySelector('input')?.value === 'it moves away',
        m.host.textContent.slice(0, 200));
    await p.comeBack();
    check('...and the note goes when the computer answers again', !UNCHECKED.test(m.host.textContent), m.host.textContent.slice(0, 200));
    p.close();
}

{
    // One lost request while the computer is there (a blip): the round is not
    // dropped, it goes again at once, with its id.
    let calls = 0;
    const p = page({ routes: { [DRILL]: () => { calls++; if (calls === 1) gone(); return json({ mastery_score: 0.6 }); } } });
    const m = p.mount(p.h(p.g.M.DrillModal, { spec: SPEC, onClose() { } }));
    await p.wait();
    await playRound(p, m.host);
    await p.wait(300);
    const posts = p.sent(DRILL);
    check('a round whose save was lost in a blip is sent again at once, with the same id',
        posts.length === 2 && !!posts[0].body?.attemptId && posts[1].body?.attemptId === posts[0].body.attemptId && p.kept().length === 0,
        `${posts.map(r => r.body?.attemptId).join(' vs ')}; ${p.kept().length} kept`);
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- the mastery check: handed in with no reply, it keeps its sitting ---');
const DRAW = '/api/nodes/3/mastery-check/draw';
const CHECK = '/api/projects/1/mastery/mastery-check';
const drawn = (questions, more = {}) => ({ size: questions.length, bankSize: questions.length, unverified: 0, minQuestions: 4, status: 'in_progress', questions, ...more });
/** One more than a check needs, so one can be reported. */
const FIVE = [0, 1, 2, 3, 4].map(MCQ);
/** The check open on `questions`, each choice answered. */
async function openCheck(p, { questions = [0, 1, 2, 3].map(MCQ), pick = () => '4', ...props } = {}) {
    const m = p.mount(p.h(p.g.M.MasteryGateModal, { isOpen: true, nodeId: 3, nodeTitle: 'Word order', projectId: 1, onClose() { }, onPassed() { }, ...props }));
    await p.wait(300);
    const body = p.w.document.body;
    for (let i = 0; i < questions.length; i++) {
        await p.click(p.buttons(body, pick(i))[0]);
        if (i < questions.length - 1) await p.click(p.buttons(body, 'Next')[0]);
    }
    return { m, body, text: () => body.textContent, submit: async () => { await p.click(p.buttons(body, 'Submit mastery check')[0]); await p.wait(300); } };
}
{
    const p = page({ routes: {
        [DRAW]: () => json(drawn(FIVE)),
        [CHECK]: () => json({ passed: true, pass_threshold: 0.8, completed: true }),
    } });
    const c = await openCheck(p, { questions: FIVE });
    p.net.mode = 'gone';
    await c.submit();
    const first = p.sent(CHECK)[0];
    const kept = p.kept();
    check('a check whose connection went is kept on this device, once', kept.length === 1 && kept[0].kind === 'check' && kept[0].body?.attemptId === first?.body?.attemptId && kept[0].id === first?.name && KEPT.test(c.text()),
        `${JSON.stringify(kept.map(k => [k.kind, k.id]))} :: ${c.text().slice(-300)}`);
    // The learner tries to change the last answer before the computer is back.
    const options = ['3', '4', '5', '6'].map(o => p.buttons(c.body, o)[0]).filter(Boolean);
    check('...and the answers given are locked', options.length === 4 && options.every(b => b.disabled), options.map(b => b.disabled).join(','));
    await p.click(p.buttons(c.body, '3')[0]);
    // A question reported meanwhile leaves the check on screen, not the one handed in.
    await p.g.act(async () => { p.g.useItemReports.setState(s => ({ byRef: { ...s.byRef, [`q:${MCQ(0).uuid}`]: { id: 1, ref: `q:${MCQ(0).uuid}`, kind: 'question', nodeId: 3, projectId: 1, reason: 'wrong_key', note: null, surface: 'mastery_check', createdAt: '2026-01-01T00:00:00.000Z', undoneAt: null } } })); });
    await p.comeBack(700);
    const sends = p.sent(CHECK).map(r => r.body);
    check('...sent by itself once the computer is back: every send the sitting as it was given', sends.length > 1 && new Set(sends.map(b => JSON.stringify([b.attemptId, b.score, b.total, b.review?.map(r => r.answer)]))).size === 1 && sends[0].total === 5 && sends[0].review?.[4]?.answer === '4',
        JSON.stringify(sends.map(b => [b.attemptId, b.score, b.total])));
    check('...its result is shown, and nothing is kept any more', /Mastery check passed/.test(c.text()) && p.kept().length === 0, `${p.kept().length} kept :: ${c.text().slice(0, 300)}`);
    c.m.done();
    p.close();
}
{
    // Kept by an earlier page, and sent by this one: the course on screen is
    // read again, and a course it finished is celebrated.
    const check1 = { id: 'check1', seq: 1, at: Date.now() - 60_000, kind: 'check', method: 'POST', path: '/projects/1/mastery/mastery-check', subject: 'check:3', body: { nodeId: 3, attemptId: 'check1', score: 4, total: 4, questions: [], asked: [], review: [] } };
    const PASSED = { passed: true, pass_threshold: 0.8, completed: true, proven_score: 4, proven_total: 4 };
    const FAILED = { passed: false, pass_threshold: 0.8, completed: false, proven_score: 2, proven_total: 4 };
    // `told`: what the learner was told of it when it was handed in.
    for (const [what, reply, told, says] of [
        ['passed, as the learner was told', PASSED, { topic: 'Word order', passed: true }, null],
        ['passed, of which the learner knew nothing', PASSED, { topic: 'Word order' }, /"Word order" completed/],
        ['passed, and kept by an earlier build', PASSED, undefined, /"Word order" completed/],
        ['passed, where the learner was told that it was not', PASSED, { topic: 'Word order', passed: false }, /"Word order" completed/],
        ['not passed, as the learner was told', FAILED, { topic: 'Word order', passed: false }, null],
        ['not passed, of which the learner knew nothing', FAILED, { topic: 'Word order' }, /mastery check of "Word order" is not passed yet: 2 of 4 right/],
        ['not passed, where the learner was told that it was', FAILED, { topic: 'Word order', passed: true }, /mastery check of "Word order" is not passed after all/],
        ['no check after all', { passed: false, unproven: true, proven_total: 0, pass_threshold: 0.8 }, undefined, /Too few of this topic's questions/],
    ]) {
        const p = page({ storage: { 'terramentor.answer.check1': JSON.stringify({ ...check1, ...(told ? { shown: told } : {}) }) }, mode: 'gone', routes: { [CHECK]: () => json(reply), '/api/projects/1/nodes': () => json([]) } });
        p.g.useStore.setState({ currentProjectId: 1, nodes: [{ id: 3, project_id: 1, parent_id: null, title: 'Word order', status: 'in_progress' }] });
        await p.wait(200);
        await p.comeBack(900);
        const asked = p.net.log.filter(r => r.method === 'GET').map(r => r.path);
        check(`a check kept by an earlier page, ${what}: sent once and forgotten`, p.sent(CHECK).length === 1 && p.kept().length === 0, `${p.sent(CHECK).length} sent, ${p.kept().length} kept`);
        check('...and the open course is read again after it', asked.includes('/api/projects/1/nodes') && p.net.log.findIndex(r => r.path === CHECK) < p.net.log.map(r => r.path).lastIndexOf('/api/projects/1/nodes'), asked.join(' '));
        const said = p.g.useStore.getState().toasts;
        const over = asked.some(a => /completion/.test(a));
        const words = JSON.stringify(said.map(t => [t.type, t.message, t.details]));
        check(says ? '...what it came to is said, once, with its topic' : '...nothing is said', says ? said.length === 1 && says.test(said[0].message) && `${said[0].message} ${said[0].details}`.includes('Word order') : said.length === 0, words);
        check(reply.passed ? '...and a finished course is looked for' : '...and no finished course is looked for', over === reply.passed, asked.join(' '));
        p.close();
    }
    // The reply comes apart on its way: only the next page knows that it had to be heard.
    let calls = 0;
    const p = page({ storage: { 'terramentor.answer.check1': JSON.stringify({ ...check1, shown: { topic: 'Word order', passed: true } }) }, mode: 'gone', routes: { [CHECK]: () => (++calls === 1 ? new Response('{"passed":fal', { status: 200, headers: { 'Content-Type': 'application/json' } }) : json(FAILED)), '/api/projects/1/nodes': () => json([]) } });
    await p.wait(200);
    await p.comeBack(900);
    const said = p.g.useStore.getState().toasts.map(t => t.message);
    check('a check kept by an earlier page, whose reply is lost: asked for again under its name, and said', calls === 2 && p.sent(CHECK).every(r => r.body.attemptId === 'check1') && p.kept().length === 0 && said.length === 1 && /is not passed after all/.test(said[0]), `${calls} calls, ${p.kept().length} kept :: ${said.join(' | ')}`);
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- a check judged on this device, and then by the computer ---');
const HERE = { passed: true, pass_threshold: 0.8, completed: true, proven_score: 4, proven_total: 4 };
const NOT_HERE = { passed: false, pass_threshold: 0.8, completed: false, proven_score: 2, proven_total: 4 };
const THERE_NOT = { passed: false, pass_threshold: 0.8, completed: false, proven_score: 2, proven_total: 3 };
const THERE = { passed: true, pass_threshold: 0.5, completed: true, proven_score: 2, proven_total: 4 };
const NO_CHECK = { passed: false, unproven: true, proven_total: 2, pass_threshold: 0.8 };
const DIFFERENT = /scored this check differently/;
const ENDCARD = { ...COMMON, nodeId: 3, key: 'checkpoint-3', kind: 'checkpoint', nodeStatus: 'in_progress', gateMode: 'advisory', masteryScore: 0, eligible: false, feedCorrect: 0, feedTotal: 0, isOverdue: false, scheduledEnd: null, deadline: null, cards: { due: 0, total: 0 } };
const FACTS = '/api/feed/nodes/3/checkpoint';
/** A page whose check has been handed in with the connection cut, judged here as `here`; the computer's reply is `there`. The topic's end card is beside it. */
async function judgedHere(here, there, { routes = {}, pick, storage, take, ...ways } = {}) {
    const p = page({ storage, routes: { [DRAW]: () => json(drawn([0, 1, 2, 3].map(MCQ))), [CHECK]: there, '/api/projects/1/nodes': () => json([{ id: 3, project_id: 1, parent_id: null, title: 'Word order', status: 'in_progress' }]), ...routes } });
    p.g.act(() => p.g.useStore.setState({ currentProjectId: 1, nodes: [{ id: 3, project_id: 1, parent_id: null, title: 'Word order', status: 'in_progress' }], feedCards: [ENDCARD] }));
    p.deviceSays(here);
    if (take) p.w.__deviceTake = take;
    const { openMasteryGate, resolveMasteryGate, closeMasteryGate } = p.g.useStore.getState();
    const shut = () => { closeMasteryGate(); c.m.done(); };
    p.g.act(() => openMasteryGate(3, 'Word order', true, 1, () => p.g.useStore.getState().markFeedCardDone('checkpoint-3')));
    const c = await openCheck(p, { pick, ...ways, onClose: () => shut(), onPassed: (written) => { void resolveMasteryGate('completed', true, written); c.m.done(); } });
    p.net.mode = 'gone';
    await c.submit();
    return Object.assign(c, { p, said: () => p.g.useStore.getState().toasts.map(t => [t.message, t.details].filter(Boolean).join(' / ')), done: () => !!p.g.useStore.getState().feedDone['checkpoint-3'] });
}
const says = (reply) => () => json(reply);
for (const [what, here, there, shows, hides] of [
    ['passed here, not by the computer', HERE, says(THERE_NOT), [/Not Yet Mastered/, /You scored 2\/3 \(67%\)/, DIFFERENT, SAVED], [/Mastery check passed/, /marked completed/]],
    ['not passed here, but by the computer', NOT_HERE, says(THERE), [/Mastery check passed/, /You scored 2\/4 \(50%\)/, /marked completed/, DIFFERENT, SAVED], [/Not Yet Mastered/, /Skip topic/]],
    ['passed here, and no check for the computer', HERE, says(NO_CHECK), [/Too few of this topic's questions/], [/Mastery check passed/, /marked completed/]],
    ['passed here and by the computer', HERE, says(HERE), [/Mastery check passed/, /You scored 4\/4/, /marked completed/, SAVED], [DIFFERENT]],
]) {
    const c = await judgedHere(here, there, here === NOT_HERE ? { pick: (i) => (i < 2 ? '4' : '3') } : {});
    check(`${what}: this device's word is shown first`, (here.passed ? /Mastery check passed/ : /Not Yet Mastered/).test(c.text()) && KEPT.test(c.text()), c.text().slice(0, 300));
    await c.p.comeBack(700);
    const text = c.text();
    check('...and the computer\'s in its place once that is back', shows.every(r => r.test(text)) && !hides.some(r => r.test(text)), text.slice(0, 500));
    check('...with nothing beside the dialog', c.said().length === 0, c.said().join(' | '));
    check('...sent once', c.p.sent(CHECK).filter((r, i, all) => all.findIndex(o => o.body.attemptId === r.body.attemptId) === i).length === 1 && c.p.kept().length === 0, `${c.p.kept().length} kept`);
    const passed = /Mastery check passed/.test(text);
    await c.p.click(c.p.buttons(c.body, passed ? 'Continue' : 'Close')[0]);
    await c.p.wait(200);
    check(`...closed, the topic's card is ${passed ? 'done' : 'open'}`, c.done() === passed, JSON.stringify(c.p.g.useStore.getState().feedDone));
    c.p.close();
}
{
    // Open in the course as it was downloaded, and finished on the computer since.
    const waysPast = { advisory: true, onSkip() { }, onMarkAnyway() { } };
    const open = await judgedHere(HERE, says(THERE_NOT), waysPast);
    await open.p.comeBack(700);
    check('control: a topic that is open there can be passed by', /Skip topic/.test(open.text()) && /Mark done without the check/.test(open.text()), open.text().slice(-300));
    open.p.close();
    const c = await judgedHere(HERE, says({ ...THERE_NOT, completed: true }), { ...waysPast, routes: { [FACTS]: () => json({ nodeStatus: 'completed', eligible: true }) } });
    const card = c.p.mount(c.p.h(function End() {
        return c.p.h(c.p.g.M.CheckpointCard, { card: c.p.g.useStore(s => s.feedCards[0]), done: c.p.g.useStore(s => !!s.feedDone['checkpoint-3']), onDone() { } });
    }));
    await c.p.comeBack(700);
    check('passed here, not by the computer, and completed there: it is said that the topic stays so', /Not Yet Mastered/.test(c.text()) && /The topic stays completed/.test(c.text()), c.text().slice(0, 500));
    check('...and nothing in the dialog passes it by', !/Skip topic|Mark done without the check/.test(c.text()) && c.p.buttons(c.body, 'Retry the mastery check').length === 1, c.p.buttons(c.body).map(b => b.textContent).join(' | '));
    // Opened from the stream, where no other course's outline is read again.
    c.p.g.act(() => c.p.g.useStore.setState({ currentProjectId: 2, toasts: [] }));
    await c.p.click(c.p.buttons(c.body, 'Study More')[0]);
    await c.p.wait(200);
    check('...closed, nothing says that this check completed it', c.said().length === 0 && !c.done(), JSON.stringify([c.said(), c.done()]));
    check('...and its card has it completed, from the computer', /Topic completed/.test(card.host.textContent), card.host.textContent.slice(0, 300));
    c.p.close();
}
{
    // The computer has five of the ten left. One it may not have counted is reported on its result.
    const TEN = [...Array(10).keys()].map(MCQ);
    const p = page({ routes: { [DRAW]: () => json(drawn(TEN)), [CHECK]: says({ passed: false, pass_threshold: 0.8, completed: false, proven_score: 3, proven_total: 5 }), '/api/projects/1/nodes': () => json([]), '/api/nodes/3': () => json({ id: 3 }) } });
    p.deviceSays({ ...HERE, proven_score: 8, proven_total: 10 });
    const c = await openCheck(p, { questions: TEN, pick: (i) => (i < 8 ? '4' : '3') });
    p.net.mode = 'gone';
    await c.submit();
    check('control: eight of ten, passed here', /Mastery check passed/.test(c.text()) && /You scored 8\/10/.test(c.text()), c.text().slice(0, 300));
    await p.comeBack(700);
    await p.g.act(async () => { p.g.useItemReports.setState(s => ({ byRef: { ...s.byRef, [`q:${MCQ(8).uuid}`]: { id: 1, ref: `q:${MCQ(8).uuid}`, kind: 'question', nodeId: 3, projectId: 1, reason: 'wrong_key', note: null, surface: 'mastery_check', createdAt: '2026-01-01T00:00:00.000Z', undoneAt: null } } })); });
    await p.wait(100);
    check('a question reported on the computer\'s result of fewer questions does not make a pass of it', /Not Yet Mastered/.test(c.text()) && /You scored 3\/5 \(60%\)/.test(c.text()) && !/Mastery check passed/.test(c.text()), c.text().slice(0, 400));
    p.close();
}
{
    // It says which five it counted: four of the first eight, all right, and one of the two wrong ones.
    const TEN = [...Array(10).keys()].map(MCQ);
    const counted = [0, 1, 2, 3, 8].map(i => MCQ(i).uuid);
    const report = (p, i) => p.g.act(async () => { p.g.useItemReports.setState(s => ({ byRef: { ...s.byRef, [`q:${MCQ(i).uuid}`]: { id: i + 1, ref: `q:${MCQ(i).uuid}`, kind: 'question', nodeId: 3, projectId: 1, reason: 'wrong_key', note: null, surface: 'mastery_check', createdAt: '2026-01-01T00:00:00.000Z', undoneAt: null } } })); });
    for (const away of [false, true]) {
        const p = page({ routes: { [DRAW]: () => json(drawn(TEN)), [CHECK]: says({ passed: true, pass_threshold: 0.8, completed: true, proven_score: 4, proven_total: 5, counted }), '/api/projects/1/nodes': () => json([]), '/api/nodes/3': () => json({ id: 3 }) } });
        if (away) p.deviceSays({ ...HERE, proven_score: 8, proven_total: 10, counted: TEN.map(q => q.uuid) });
        const c = await openCheck(p, { questions: TEN, pick: (i) => (i < 8 ? '4' : '3') });
        if (away) p.net.mode = 'gone';
        await c.submit();
        if (away) await p.comeBack(700);
        const has = (score, passed) => c.text().includes(`You scored ${score}`) && (passed ? /Mastery check passed/ : /Not Yet Mastered/).test(c.text());
        const how = away ? 'judged on this device first' : 'handed in to the computer';
        check(`control: the computer counted five of the ten, ${how}`, has('4/5 (80%)', true), c.text().slice(0, 300));
        await report(p, 5);
        check('...one it had left out is reported: the result stands', has('4/5 (80%)', true), c.text().slice(0, 300));
        await report(p, 8);
        check('...a wrong one it counted: out of its count', has('4/4 (100%)', true), c.text().slice(0, 300));
        await p.g.act(async () => { p.g.useItemReports.setState({ byRef: {} }); });
        await report(p, 0);
        check('...a right one it counted: the check is not passed any more', has('3/4 (75%)', false), c.text().slice(0, 300));
        await report(p, 1);
        check('...and with too few left it is no check', !/You scored/.test(c.text()) || !/Mastery check passed/.test(c.text()), c.text().slice(0, 300));
        p.close();
    }
}
{
    // Continue is pressed on this device's pass while the computer's word is on its way.
    let word = null, held = false;
    const reads = [];
    const OUTLINE = [{ id: 3, project_id: 1, parent_id: null, title: 'Word order', status: 'in_progress' }];
    const c = await judgedHere(HERE, () => new Promise((ok) => { word = () => ok(json(THERE_NOT)); }), { routes: { [FACTS]: () => json({ nodeStatus: 'in_progress' }), '/api/projects/1/nodes': () => (held ? new Promise((ok) => { reads.push(() => ok(json(OUTLINE))); }) : json(OUTLINE)) } });
    await c.p.comeBack(300);
    check('control: sent, and no word yet', !!word && /Mastery check passed/.test(c.text()), c.text().slice(0, 200));
    held = true;
    await c.p.click(c.p.buttons(c.body, 'Continue')[0]);
    await c.p.wait(50);
    const reading = reads.length;
    await c.p.g.act(async () => { word(); });
    await c.p.wait(100);
    held = false;
    await c.p.g.act(async () => { for (const r of reads) r(); });
    await c.p.wait(100);
    check('a fail that comes while the dialog closes on this device\'s pass: the topic\'s card is open', reading > 0 && !c.done(), JSON.stringify([reading, c.p.g.useStore.getState().feedDone]));
    c.p.close();
}
{
    // The engine takes a while to start, and the computer is back before it has.
    let started = null;
    const c = await judgedHere(null, says(THERE_NOT), { take: () => new Promise((ok) => { started = () => ok({ status: 200, headers: {}, text: JSON.stringify(HERE) }); }) });
    await c.p.comeBack(700);
    check('fixture: the computer has judged it before this device has', !!started && c.p.kept().length === 0 && !/Mastery check passed|Not Yet Mastered/.test(c.text()), c.text().slice(0, 200));
    await c.p.g.act(async () => { started(); });
    await c.p.wait(200);
    check('...then the computer\'s word is the only one shown', /Not Yet Mastered/.test(c.text()) && /You scored 2\/3/.test(c.text()) && !DIFFERENT.test(c.text()), c.text().slice(0, 300));
    c.p.close();
}
{
    // Refused before it had a result, handed in again under its name without the computer, and taken then.
    let taken = false;
    const c = await judgedHere(null, () => (taken ? json(THERE_NOT) : json({ error: 'Not a check.' }, 400)));
    const name = c.p.kept()[0]?.id;
    check('handed in, it no longer says what comes after Submit', /You get the result once/.test(c.text()) && !/after you submit/.test(c.text()), c.text().slice(-500));
    await c.p.comeBack(700);
    check('...refused, it can be handed in again, and it says so again', !!name && /after you submit/.test(c.text()) && c.p.buttons(c.body, 'Submit mastery check')[0]?.disabled === false, c.text().slice(-300));
    taken = true;
    c.p.deviceSays(HERE);
    c.p.net.mode = 'gone';
    await c.submit();
    check('fixture: ...under the same name, and judged here now', c.p.kept().some(k => k.id === name && k.refused === undefined) && /Mastery check passed/.test(c.text()), `${JSON.stringify(c.p.kept().map(k => [k.id === name, k.refused]))} :: ${c.text().slice(0, 200)}`);
    await c.p.comeBack(700);
    check('a check refused once and taken later: the computer\'s word is shown', /Not Yet Mastered/.test(c.text()) && DIFFERENT.test(c.text()), c.text().slice(0, 300));
    c.p.close();
}
const TO_PROVE = 'The mastery check is optional: a short test that shows if you know this topic.';
for (const [what, there, says_, done, facts, ends] of [
    ['not by the computer', says(THERE_NOT), /mastery check of "Word order" is not passed after all/, false, { nodeStatus: 'in_progress' }, TO_PROVE],
    ['and no check for the computer', says(NO_CHECK), /Too few of this topic's questions.*Word order/, false, { nodeStatus: 'in_progress' }, TO_PROVE],
    ['and refused', () => json({ error: 'That topic no longer exists.' }, 404), /Failed to save your progress.*no longer exists/, false, null, 'This topic is closed.'],
    ['and by the computer', says(HERE), null, true, { nodeStatus: 'completed', eligible: true }, 'Topic completed: your answers prove you know it.'],
    ['not by the computer, of a topic that is completed there', says({ ...THERE_NOT, completed: true }), /mastery check of "Word order" is not passed after all/, true, { nodeStatus: 'completed', eligible: false }, 'Completed, but not proven yet: pass the mastery check to prove it.'],
]) {
    const c = await judgedHere(HERE, there, { routes: { [FACTS]: () => (facts ? json(facts) : json({ error: 'Topic not found' }, 404)) } });
    await c.p.click(c.p.buttons(c.body, 'Continue')[0]);
    await c.p.wait(100);
    const card = c.p.mount(c.p.h(function End() {
        const is = c.p.g.useStore(s => !!s.feedDone['checkpoint-3']);
        const now = c.p.g.useStore(s => s.feedCards[0]);
        return c.p.h(c.p.g.M.CheckpointCard, { card: now, done: is, onDone() { } });
    }));
    await c.p.wait();
    const line = () => card.host.querySelector('[data-topic-end]')?.textContent;
    // No facts reach a card on this page while the computer is away: it says only that much.
    check(`passed here, ${what}, with the dialog closed before: the topic's card is done at first`, c.done() && line() === 'This topic is closed.', line());
    // What was said when it was closed is not what is looked at.
    c.p.g.act(() => c.p.g.useStore.setState({ toasts: [] }));
    await c.p.comeBack(700);
    const said = c.said();
    check(says_ ? '...and the learner is told, once' : '...and nothing is said', says_ ? said.length === 1 && says_.test(said[0]) : said.length === 0, said.join(' | '));
    check(`...and the card ${done ? 'stays done' : 'is open again'}, and says "${ends}"`, c.done() === done && line() === ends, line());
    if (what === 'not by the computer') {
        await c.p.wait(4_500);
        check('...for as long as it takes to read', c.said().length === 1, `${c.said().length} left`);
    }
    c.p.close();
}
{
    // The computer completes the topic with the check. Asked before it has that, it would have the topic open.
    let judged = false;
    const c = await judgedHere(HERE, async () => { await new Promise(ok => setTimeout(ok, 150)); judged = true; return json(HERE); }, { routes: { [FACTS]: () => json({ nodeStatus: judged ? 'completed' : 'in_progress', eligible: judged }) } });
    const card = c.p.mount(c.p.h(function End() {
        return c.p.h(c.p.g.M.CheckpointCard, { card: c.p.g.useStore(s => s.feedCards[0]), done: c.p.g.useStore(s => !!s.feedDone['checkpoint-3']), onDone() { } });
    }));
    await c.p.click(c.p.buttons(c.body, 'Continue')[0]);
    const line = () => card.host.querySelector('[data-topic-end]')?.textContent;
    const seen = new Set([line()]);
    new c.p.w.MutationObserver(() => seen.add(line())).observe(card.host, { subtree: true, childList: true, characterData: true });
    await c.p.comeBack(700);
    check('passed here, and the computer comes back: the card never has the topic open on the way', line() === 'Topic completed: your answers prove you know it.' && ![...seen].some(l => l === TO_PROVE || /prove you know this topic/.test(l)), [...seen].join(' | '));
    c.p.close();
}
{
    // By its topic the page knows what the computer said before of that one alone is old now.
    const heard = [];
    const p = page({ routes: { '/api/feed/consume': () => json({ ok: true }) } });
    p.w.addEventListener('terramentor:evidence-changed', (e) => heard.push([e.detail?.path, JSON.parse(e.detail?.body ?? '{}').nodeId]));
    const { payload } = keptFeed('told1', QCARD.key);
    await p.g.act(async () => { await p.g.useStore.getState().consumeFeedCard(QCARD.key, payload); });
    check('an answer that the computer took is told with its topic', Number.isInteger(payload.nodeId) && JSON.stringify(heard) === JSON.stringify([['/feed/consume', payload.nodeId]]), JSON.stringify([payload.nodeId, heard]));
    p.close();
}
for (const status of [503, 429]) {
    // The computer is back and answers what is read from it, but cannot save the check yet.
    let busy = true;
    const c = await judgedHere(HERE, () => (busy ? json({ error: 'Try again later.' }, status) : json(HERE)), { routes: { [FACTS]: () => json({ nodeStatus: busy ? 'in_progress' : 'completed', eligible: !busy }) } });
    const card = c.p.mount(c.p.h(function End() {
        return c.p.h(c.p.g.M.CheckpointCard, { card: c.p.g.useStore(s => s.feedCards[0]), done: c.p.g.useStore(s => !!s.feedDone['checkpoint-3']), onDone() { } });
    }));
    await c.p.click(c.p.buttons(c.body, 'Continue')[0]);
    const line = () => card.host.querySelector('[data-topic-end]')?.textContent;
    const seen = new Set();
    new c.p.w.MutationObserver(() => seen.add(line())).observe(card.host, { subtree: true, childList: true, characterData: true });
    await c.p.comeBack(1_200);
    const asked = c.p.sent(FACTS, 'GET').length;
    check(`passed here, and the computer cannot save it yet (${status}): the card asks it, and does not have the topic open`, c.p.kept().length === 1 && asked > 0 && c.done() && line() === 'This topic is closed.' && ![...seen].some(l => l === TO_PROVE) && c.p.buttons(card.host, 'Take the mastery check').length === 0, `${c.p.kept().length} kept, asked ${asked} times :: ${[...seen].join(' | ')}`);
    busy = false;
    for (let i = 0; i < 40 && c.p.kept().length; i++) await c.p.wait(500);
    await c.p.wait(300);
    check('...and says how it was closed once it is saved', c.p.kept().length === 0 && line() === 'Topic completed: your answers prove you know it.', `${c.p.kept().length} kept :: ${line()}`);
    c.p.close();
}
{
    // The word that it is recorded comes, and what it came to does not, three times.
    let calls = 0;
    const c = await judgedHere(HERE, () => (++calls <= 3 ? new Response('{"passed":fal', { status: 200, headers: { 'Content-Type': 'application/json' } }) : json(THERE_NOT)));
    await c.p.comeBack(1_000);
    check('the computer\'s reply is lost on its way: this device\'s word stays for now', calls >= 1 && calls <= 3 && /Mastery check passed/.test(c.text()) && c.p.kept().length === 0, `${calls} calls, ${c.p.kept().length} kept :: ${c.text().slice(0, 200)}`);
    // The app draws the dialog again all the while.
    for (let i = 0; i < 34 && calls < 4; i++) { await c.p.wait(500); c.p.g.act(() => c.m.root.render(c.p.h(c.p.g.MemoryRouter, null, c.p.h(c.p.g.M.MasteryGateModal, { isOpen: true, nodeId: 3, nodeTitle: 'Word order', projectId: 1, onClose() { }, onPassed() { } })))); }
    await c.p.wait(300);
    const asked = c.p.sent(CHECK);
    check('...and it is asked for again, under the same name, until it comes', calls === 4 && new Set(asked.map(r => r.body.attemptId)).size === 1 && /Not Yet Mastered/.test(c.text()), `${calls} calls :: ${c.text().slice(0, 200)}`);
    await c.p.wait(6_000);
    check('...and then no more', calls === 4, `${calls} calls`);
    c.p.close();
}
{
    // Another tab of the app sends it: gone from the store, with no word of what it came to.
    const c = await judgedHere(HERE, says(THERE_NOT));
    const [one] = c.p.kept();
    check('fixture: judged here, and kept with what the learner was told', one?.shown?.passed === true && one.shown.topic === 'Word order', JSON.stringify(one?.shown));
    // Nothing but the computer's word draws this line again.
    const line = c.p.mount(c.p.h(function Said() {
        const outcome = c.p.g.checks.useCheckSaid(one.id);
        return c.p.h('i', null, outcome ? `passed: ${outcome.passed}` : 'nothing yet');
    }));
    c.p.w.localStorage.removeItem(`terramentor.answer.${one.id}`);
    await c.p.g.act(async () => { c.p.w.dispatchEvent(new c.p.w.StorageEvent('storage', { key: 'terramentor.answers', newValue: `1 ${one.id}` })); });
    await c.p.wait(200);
    check('...which this tab reads', c.p.kept().length === 0 && /Mastery check passed/.test(c.text()) && line.host.textContent === 'nothing yet', `${c.p.kept().length} kept, ${line.host.textContent}`);
    await c.p.comeBack(900);
    check('...and whatever shows a check hears what the computer said', line.host.textContent === 'passed: false', line.host.textContent);
    check('sent by another tab: what it came to is asked for, and shown', c.p.sent(CHECK).filter(r => r.name === null && r.body.attemptId === one.id).length === 1 && /Not Yet Mastered/.test(c.text()) && DIFFERENT.test(c.text()), `${JSON.stringify(c.p.sent(CHECK).map(r => [r.name, r.body.attemptId]))} :: ${c.text().slice(0, 300)}`);
    c.p.close();
}
{
    // Nobody here can judge it: handed in, it is locked, and says when the result comes.
    let there = says(NOT_HERE);
    const c = await judgedHere(null, () => there());
    check('a check this device cannot judge: kept, with no result, and it is said when that comes', KEPT.test(c.text()) && /You get the result once your computer has the check/.test(c.text()) && !/Mastery check passed|Not Yet Mastered/.test(c.text()), c.text().slice(-400));
    there = () => json({ error: 'That topic no longer exists.' }, 404);
    await c.p.comeBack(700);
    check('...refused: the dialog says so and why, and the answers can be handed in again', /Your answers were not saved \(That topic no longer exists\.\)/.test(c.text()) && !c.p.buttons(c.body, 'Submit mastery check')[0]?.disabled && c.said().length === 0, `${c.said().join(' | ')} :: ${c.text().slice(-400)}`);
    there = says(HERE);
    const [first] = c.p.sent(CHECK);
    await c.submit();
    const sends = c.p.sent(CHECK);
    check('...and are, under the same name', sends.at(-1).body.attemptId === first.body.attemptId && /Mastery check passed/.test(c.text()) && c.p.kept().length === 0, `${JSON.stringify(sends.map(r => r.body.attemptId))} :: ${c.text().slice(0, 200)}`);
    c.p.close();
}
{
    // Handed in with the computer there, which counts one question fewer than it asked.
    const p = page({ routes: { [DRAW]: () => json(drawn(FIVE)), [CHECK]: says({ passed: true, pass_threshold: 0.8, completed: true, proven_score: 4, proven_total: 4 }) } });
    const c = await openCheck(p, { questions: FIVE });
    await c.submit();
    check('the score shown is the one the computer counted', /You scored 4\/4 \(100%\)/.test(c.text()) && !DIFFERENT.test(c.text()), c.text().slice(0, 300));
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- a finished topic of a downloaded course, and the computer back ---');
for (const [what, theirs, left] of [
    ['', [{ ...COMMON, key: 'revisit-5', kind: 'revisit', saved: 1, practice: 0, canWrite: true, writing: false }], ['fi-12', 'revisit-5']],
    [', whose lesson has changed', [{ ...COMMON, key: 'revisit-5-changed', kind: 'revisit', saved: 1, practice: 0, canWrite: true, writing: false, changed: true }], ['fi-12', 'revisit-5-changed']],
    [', where the topic is open', [{ ...LCARD, key: 'fi-13', feedItemId: 13, partIndex: 2 }], ['fi-12', 'fi-13']],
]) {
    const MINE = [{ ...LCARD, key: 'fi-12', saved: true }, { ...COMMON, key: 'revisit-5', kind: 'revisit', saved: 1, practice: 0, canWrite: false, writing: false, needsComputer: true }];
    const p = page({ routes: { '/api/feed': () => json({ items: theirs, header: null, exhausted: true, lessonWrites: {}, courseNext: {} }) } });
    p.g.act(() => p.g.useStore.setState({ feedCards: MINE, feedScope: { kind: 'node', id: 5 } }));
    await p.g.act(async () => { await p.g.useStore.getState().continueFeed(); });
    await p.wait();
    const now = p.g.useStore.getState().feedCards;
    check(`the card under its lesson is the computer's then${what}, in its place`, JSON.stringify(now.map(c => c.key)) === JSON.stringify(left) && !now.some(c => c.needsComputer), JSON.stringify(now.map(c => [c.key, c.needsComputer])));
    const card = now.find(c => c.kind === 'revisit');
    if (card) {
        const m = p.mount(p.h(p.g.M.RevisitCard, { card }));
        await p.wait();
        check('...and a new version can be written from it', !p.buttons(m.host, 'Write a new version')[0]?.disabled && !/once your computer can be reached/.test(m.host.textContent), m.host.textContent);
    }
    p.close();
}
for (const [what, before, after, whose] of [
    // An answer above it says that it is saved, and the end card is pushed below the screen.
    ['further up', '#reader-at-end', 'checkpoint-5', 'its own'],
    ['further down', 'checkpoint-5', '#reader-at-end', 'its own'],
    ['where it was', 'checkpoint-5', 'checkpoint-5', 'the computer\'s'],
]) {
    // The reader's screen ends elsewhere when the computer's page comes than when it was asked for.
    const end = { ...ENDCARD, nodeId: 5, key: 'checkpoint-5' }, more = { ...LCARD, key: 'fi-20', feedItemId: 20, partIndex: 2 };
    let reply = null, held = null, front = before;
    const p = page({ routes: { '/api/feed': () => new Promise((ok) => { reply = () => ok(json({ items: [{ ...end, feedTotal: 9 }, more].filter(c => !held.includes(c.key)), header: null, exhausted: true, lessonWrites: {}, courseNext: {} })); }) } });
    const ask = p.w.fetch;
    p.w.fetch = (url, init) => { if (/\/api\/feed\?/.test(url)) held = (new URL(url, 'http://localhost/').searchParams.get('exclude') ?? '').split(','); return ask(url, init); };
    p.g.setFeedReaderFront(() => front);
    p.g.act(() => p.g.useStore.setState({ feedCards: [{ ...LCARD, key: 'fi-12', saved: true }, end], feedScope: { kind: 'node', id: 5 } }));
    let done = null;
    await p.g.act(async () => { done = p.g.useStore.getState().continueFeed(); for (let i = 0; i < 20 && !reply; i++) await new Promise(ok => setTimeout(ok, 10)); });
    front = after;
    await p.g.act(async () => { reply(); await done; });
    const cards = p.g.useStore.getState().feedCards, now = cards.map(c => c.key);
    check(`the reader's screen ends ${what} when the computer's page comes: no card is lost, none is there twice`, JSON.stringify(now) === JSON.stringify(['fi-12', 'fi-20', 'checkpoint-5']), JSON.stringify([held, now]));
    check(`...and what the reader has not seen is ${whose}`, (cards.at(-1).feedTotal === 9) === (whose !== 'its own'), JSON.stringify(cards.at(-1)));
    p.close();
}
for (const [what, verdict, theirs, left] of [
    // The computer has the topic finished only once it has the check that finished it here.
    ['passed there too', HERE, { ...COMMON, nodeId: 3, key: 'revisit-3', kind: 'revisit', saved: 1, practice: 0, canWrite: true, writing: false }, ['fi-12', 'revisit-3']],
    ['not passed there', THERE_NOT, { ...LCARD, nodeId: 3, key: 'fi-13', feedItemId: 13, partIndex: 2 }, ['fi-12', 'fi-13']],
]) {
    const feedOf = (items) => ({ items, header: null, exhausted: true, lessonWrites: {}, courseNext: {} });
    const MINE = [{ ...LCARD, nodeId: 3, key: 'fi-12', saved: true }, { ...COMMON, nodeId: 3, key: 'revisit-3', kind: 'revisit', saved: 1, practice: 0, canWrite: false, writing: false, needsComputer: true }];
    let judged = false;
    const p = page({ routes: {
        [DRAW]: () => json(drawn([0, 1, 2, 3].map(MCQ))),
        [CHECK]: () => { judged = true; return json(verdict); },
        '/api/projects/1/nodes': () => json([]),
        // Asked too early it has nothing under the lesson: the topic is open there, with its end card.
        '/api/feed': () => json(feedOf(judged ? [theirs] : [])),
    } });
    p.g.setFeedReaderFront(() => null);
    p.g.setDeviceReplies((url) => (p.net.mode === 'gone' && /\/api\/feed\?/.test(url) ? Promise.resolve(new Response(JSON.stringify(feedOf(MINE)), { status: 200, headers: { 'Content-Type': 'application/json', 'x-study-engine': '1' } })) : null));
    p.deviceSays(HERE);
    const c = await openCheck(p);
    p.net.mode = 'gone';
    await c.submit();
    c.m.done();
    await p.goAway();
    await p.g.act(async () => { await p.g.useStore.getState().loadFeed({ kind: 'node', id: 3 }); });
    await p.wait();
    const cards = () => p.g.useStore.getState().feedCards;
    check(`control: a check passed here waits (${what}), and the finished topic's card is this device's`, p.kept().map(k => k.kind).join() === 'check' && cards().some(x => x.key === 'revisit-3' && x.needsComputer), JSON.stringify([p.kept().map(k => k.kind), cards().map(x => [x.key, x.needsComputer])]));
    const from = p.net.log.length;
    await p.comeBack(1_500);
    const asked = p.net.log.slice(from).map(r => r.path);
    const [sent, read] = [asked.findIndex(x => x.endsWith('/mastery/mastery-check')), asked.findIndex(x => x === '/api/feed')];
    check(`the computer gets the check before it is asked for the feed, ${what}`, sent >= 0 && read > sent, asked.join(' | '));
    check('...and what stands under the lesson is what it makes of the topic then', JSON.stringify(cards().map(x => x.key)) === JSON.stringify(left) && !cards().some(x => x.needsComputer), JSON.stringify(cards().map(x => [x.key, x.needsComputer])));
    p.close();
}
{
    // The computer is back, and cannot save the check at once.
    const feedOf = (items) => ({ items, header: null, exhausted: true, lessonWrites: {}, courseNext: {} });
    const mine = { ...COMMON, nodeId: 3, key: 'revisit-3', kind: 'revisit', saved: 1, practice: 0, canWrite: false, writing: false, needsComputer: true };
    let busy = true, judged = false;
    const p = page({ routes: {
        [DRAW]: () => json(drawn([0, 1, 2, 3].map(MCQ))),
        [CHECK]: () => { if (busy) return json({ error: 'The library is busy.' }, 503); judged = true; return json(HERE); },
        '/api/projects/1/nodes': () => json([]),
        '/api/feed': () => json(feedOf(judged ? [{ ...mine, canWrite: true, needsComputer: undefined }] : [])),
    } });
    p.g.setFeedReaderFront(() => null);
    p.g.setDeviceReplies((url) => (p.net.mode === 'gone' && /\/api\/feed\?/.test(url) ? Promise.resolve(new Response(JSON.stringify(feedOf([{ ...LCARD, nodeId: 3, key: 'fi-12', saved: true }, mine])), { status: 200, headers: { 'Content-Type': 'application/json', 'x-study-engine': '1' } })) : null));
    p.deviceSays(HERE);
    const c = await openCheck(p);
    p.net.mode = 'gone';
    await c.submit();
    c.m.done();
    await p.goAway();
    await p.g.act(async () => { await p.g.useStore.getState().loadFeed({ kind: 'node', id: 3 }); });
    const cards = () => JSON.stringify(p.g.useStore.getState().feedCards.map(x => [x.key, !!x.needsComputer]));
    await p.comeBack(1_500);
    check('the computer cannot save the check yet: the card under the lesson stays as it was', p.kept().length === 1 && p.sent('/api/feed', 'GET').length > 0 && cards() === '[["fi-12",false],["revisit-3",true]]', `${p.kept().length} kept :: ${cards()}`);
    busy = false;
    for (let i = 0; i < 24 && p.kept().length; i++) await p.wait(500);
    await p.wait(500);
    check('...and is the computer\'s once that has it', p.kept().length === 0 && cards() === '[["fi-12",false],["revisit-3",false]]', `${p.kept().length} kept :: ${cards()}`);
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- an update reload waits for open answers ---');
{
    const questions = [0, 1, 2, 3].map(MCQ);
    const p = page({ routes: { '/api/nodes/3/mastery-check/draw': () => json({ size: 4, bankSize: 4, unverified: 0, minQuestions: 4, status: 'in_progress', questions }) } });
    check('control: nothing open, a reload may go', p.g.canReloadNow());
    const m = p.mount(p.h(p.g.M.MasteryGateModal, { isOpen: true, nodeId: 3, nodeTitle: 'Word order', projectId: 1, onClose() { }, onPassed() { } }));
    await p.wait(300);
    await p.click(p.buttons(p.w.document.body, '4')[0]);
    p.w.document.activeElement?.blur?.();
    check('a mastery check with an answer given holds the reload', !p.g.canReloadNow());
    m.done();
    check('...and lets it go once closed', p.g.canReloadNow());

    const open = { type: 'short_answer', question: 'Translate: "the bicycle"', correct_answer: 'de fiets', explanation: '' };
    // As a feed card holds it: the verdict comes back down as `graded`.
    const Held = () => {
        const [graded, setGraded] = p.g.React.useState(null);
        return p.h(p.g.M.InlineQuestion, { question: open, nodeId: 5, graded, onGraded: setGraded });
    };
    const q = p.mount(p.h(Held));
    await p.wait();
    const box = q.host.querySelector('textarea, input');
    if (box) p.typeInto(box, 'de fiets');
    box?.blur?.();
    check('a feed question with a typed, unchecked answer holds the reload', !!box && !p.g.canReloadNow());
    p.net.routes['/api/ai/check-answer'] = () => json({ correct: true, graded: true, explanation: '' });
    await p.click(p.buttons(q.host, 'Check answer')[0]);
    await p.wait(300);
    check('...and lets it go once the answer is checked', p.sent('/api/ai/check-answer').length === 1 && p.g.canReloadNow(),
        `${p.sent('/api/ai/check-answer').length} checks; ${q.host.textContent.slice(0, 160)}`);
    q.done();

    const MOCK = {
        sitting: { id: 77, paperId: 4, question: null, status: 'in_progress', timeAllowed: 0, elapsed: 0, running: true, timeUp: false, startedAt: '2026-12-02T10:00:00Z', finishedAt: null },
        paper: { id: 4, projectId: 1, source: 'course', title: 'Dutch mock', questions: 1, passRight: null, lookBack: false },
        exam: null,
        course: { questions: [{ partId: 501, nodeId: 5, n: 1, ref: null, question: open, answer: null, later: false }], answered: 0, left: 1, later: 0 },
        result: null,
    };
    p.net.mode = 'gone';
    const mock = p.mount(p.h(p.g.M.CourseMockScreen, { detail: MOCK, onChange() { }, onLeave() { } }));
    await p.wait();
    const mbox = mock.host.querySelector('textarea, input[type="text"]');
    if (mbox) p.typeInto(mbox, 'de fiets');
    await p.wait(1500);
    mbox?.blur?.();
    check('a mock with an answer not yet saved holds the reload', !!mbox && !p.g.canReloadNow(), mbox ? '' : mock.host.textContent.slice(0, 200));
    const stored = p.storageCopy();
    p.close();

    // A reload of the same mock (the computer still gone, then back): the answer is there and goes.
    const r = page({ storage: stored, mode: 'gone' });
    const again = r.mount(r.h(r.g.M.CourseMockScreen, { detail: MOCK, onChange() { }, onLeave() { } }));
    await r.wait();
    const rbox = again.host.querySelector('textarea, input[type="text"]');
    check('reopened, the mock shows the answer that was not saved', rbox?.value === 'de fiets', JSON.stringify(rbox?.value));
    r.net.routes['/api/mock-exams/77/answer'] = () => json({ answered: 1, left: 0, later: 0 });
    await r.comeBack(800);
    const saves = r.net.log.filter(x => x.method !== 'GET' && /\/77\//.test(x.path) && x.body?.answer === 'de fiets');
    check('...and sends it once the computer answers', saves.length >= 1, r.net.log.map(x => `${x.method} ${x.path}`).join(' '));
    check('...after which the reload may go, and nothing of it is left stored',
        r.g.canReloadNow() && !Object.keys(r.storageCopy()).some(k => /mockUnsent/.test(k) && r.w.localStorage.getItem(k) !== '{}' && r.w.localStorage.getItem(k) !== '[]'),
        JSON.stringify(r.storageCopy()));
    r.close();
}

// ---------------------------------------------------------------------------
console.log('--- greyed out while the computer is gone ---');
{
    const p = page();
    p.g.useStore.setState({ codeRunner: true });
    const code = { type: 'code', language: 'javascript', question: 'Write add(a, b).', correct_answer: 'function add(a, b) { return a + b; }',
        tests: [{ call: 'add(1, 2)' }, { call: 'add(2, 3)' }, { call: 'add(0, 0)' }] };
    const q = p.mount(p.h(p.g.M.InlineQuestion, { question: code, nodeId: 5, graded: null, onGraded() { } }));
    await p.wait();
    await p.goAway();
    check('a code question the runner grades is greyed out too (the runner page comes from the computer)',
        UNCHECKED.test(q.host.textContent) && !!p.buttons(q.host, 'Check answer')[0]?.disabled, q.host.textContent.slice(0, 200));
    q.done();

    const e = p.mount(p.h(p.g.M.ExplainBack, { feedItemId: 12 }));
    await p.wait();
    const ta = e.host.querySelector('textarea');
    if (ta) p.typeInto(ta, 'The verb moves to second place.');
    const btn = p.buttons(e.host, 'Check my explanation')[0];
    check('the explain-back check is greyed out, the reason beside it', !!btn?.disabled && UNCHECKED.test(e.host.textContent), `disabled=${btn?.disabled}; ${e.host.textContent.slice(0, 200)}`);
    p.close();
}
{
    const p = page();
    p.g.useStore.setState({ feedCards: [], feedLoading: false, feedHeader: { stats: STATS }, feedScope: { kind: 'project', id: 1 }, projects: [{ id: 1, name: 'Dutch', color: '#3b82f6', kind: 'curriculum', status: 'active' }], currentProjectId: 1 });
    await p.goAway();
    const f = p.mount(p.h(p.g.M.FeedView, { studyProjectId: 1 }));
    await p.wait();
    check('a course stream emptied by the lost computer does not say there is nothing to study, only that it loads later',
        !/Nothing to study/.test(f.host.textContent) && /Waiting for your feed/.test(f.host.textContent)
        && /loads by itself once your computer/.test(f.host.textContent), f.host.textContent.slice(0, 200));
    f.done();
    p.close();
}
{
    // The server refused the course stream: no cards, and the store toasts
    // nothing with none on screen, so the page must say it.
    const p = page({ routes: { '/api/feed': () => json({ error: 'database is locked' }, 500) } });
    p.g.useStore.setState({ feedCards: [], feedLoading: false, feedHeader: { stats: STATS }, feedScope: { kind: 'project', id: 1 }, projects: [{ id: 1, name: 'Dutch', color: '#3b82f6', kind: 'curriculum', status: 'active' }], currentProjectId: 1 });
    await p.g.act(async () => { await p.g.useStore.getState().loadFeed({ kind: 'project', id: 1 }); });
    const f = p.mount(p.h(p.g.M.FeedView, { studyProjectId: 1 }));
    await p.wait();
    check('a course stream the server refused says it could not load, with the reason, not "Nothing to study"',
        !/Nothing to study/.test(f.host.textContent) && /Couldn't load your feed/.test(f.host.textContent)
        && /database is locked/.test(f.host.textContent), f.host.textContent.slice(0, 200));
    f.done();
    p.close();
}
{
    const header = { date: '2026-12-02', stats: STATS, catchUp: { active: false, overdueLeaves: 0, projects: [] }, deadline: null };
    const p = page({ routes: { '/api/feed': () => json({ date: '2026-12-02', header, items: [], exhausted: true, projectId: 1 }) } });
    p.g.useStore.setState({ feedCards: [], feedLoading: false, feedHeader: { stats: STATS }, feedScope: { kind: 'project', id: 1 }, projects: [{ id: 1, name: 'Dutch', color: '#3b82f6', kind: 'curriculum', status: 'active' }], currentProjectId: 1 });
    const f = p.mount(p.h(p.g.M.FeedView, { studyProjectId: 1 }));
    await p.wait();
    check('control: with the computer there, an empty course stream says so', /Nothing to study/.test(f.host.textContent), f.host.textContent.slice(0, 200));
    f.done();
    p.close();
}

{
    // The assistant: the computer answers its chat; while it is gone, Send is
    // greyed out (a message typed stays in the box) and the panel over the
    // page says why itself.
    const p = page({ routes: { '/api/ai/chat/status': () => json({ chatReady: true, configured: true, ok: true }) } });
    const a = p.mount(p.h(p.g.M.AssistantDrawer, { open: true, onClose() { }, docked: false, width: 400, onResize() { } }));
    await p.wait(300);
    const box = p.w.document.querySelector('[aria-label="Message to the assistant"]');
    if (box) p.typeInto(box, 'What is inversion?');
    const send = () => p.buttons(p.w.document.body, 'Send')[0];
    check('control: with the computer there, Send takes a typed message', !!box && !!send() && !send().disabled, `box=${!!box} send=${send()?.disabled}`);
    await p.goAway();
    check('computer gone: the assistant\'s Send is greyed out, the message kept', !!send()?.disabled && box?.value === 'What is inversion?', `send=${send()?.disabled}`);
    check('...and the panel over the page says why', LINE.test(p.w.document.body.textContent));
    a.done();
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- the drill route writes a round once, however often it is sent ---');
{
    const scratch = mkdtempSync(join(tmpdir(), 'offline-answers-gates-'));
    process.env.DB_PATH = join(scratch, 'test.db');
    process.env.VAULT_ROOT = join(scratch, 'vault');
    process.env.DATA_DIR = scratch;
    const imp = (p) => import(pathToFileURL(join(ROOT, p)).href);
    const db = (await imp('server/database.js')).default;
    if (!/offline-answers-gates-/.test(db.name)) throw new Error('refusing to run against a library that is not the scratch one');
    const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    setSetting.run('ai_enabled', 'false');
    setSetting.run('embedding_enabled', 'false');
    const project = Number(db.prepare("INSERT INTO projects (name) VALUES ('Dutch')").run().lastInsertRowid);
    const addNode = (title) => Number(db.prepare("INSERT INTO nodes (project_id, parent_id, title, position) VALUES (?, NULL, ?, 0)").run(project, title).lastInsertRowid);
    const a = addNode('Word order'), b = addNode('Plurals');
    const { createApp } = await imp('server/app.js');
    const server = createServer(createApp());
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    // node:http with no agent: Node's own fetch keeps a pool alive, and exiting
    // with it open trips a libuv assertion on Windows.
    const send = (node, body) => new Promise((done, failed) => {
        const req = httpRequest(`${base}/api/nodes/${node}/mastery/drill`, { method: 'POST', agent: false, headers: { 'content-type': 'application/json' } }, (res) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', (c) => { text += c; });
            res.on('end', () => done({ status: res.statusCode, text }));
        });
        req.on('error', failed);
        req.end(JSON.stringify(body));
    });
    const post = async (node, body) => (await send(node, body)).status;
    const rounds = (node) => db.prepare("SELECT COUNT(*) AS n FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'drill'").get(node).n;
    const round = { score: 3, total: 4, attemptId: 'round0001' };
    const first = await post(a, round), second = await post(a, round);
    check('the same round sent twice is written once', first === 200 && second === 200 && rounds(a) === 1, `${first}/${second}, ${rounds(a)} rounds`);
    const bare = await post(a, { score: 2, total: 4 });
    check('control: a round with no id (a page from before) is still written', bare === 200 && rounds(a) === 2, `${bare}, ${rounds(a)} rounds`);
    const bad = await post(a, { score: 2, total: 4, attemptId: 'not an id!' });
    check('a malformed id is refused, nothing written', bad === 400 && rounds(a) === 2, `${bad}, ${rounds(a)} rounds`);
    const reused = await post(b, round);
    check('the same id for another topic is refused, nothing written', reused === 409 && rounds(b) === 0, `${reused}, ${rounds(b)} rounds`);
    const gone = await post(999999, { score: 1, total: 2, attemptId: 'round0002' });
    check('a round for a topic that is gone is refused for good (404), not failed as a 500 the phone would retry', gone === 404, `${gone}`);
    // A round the server wrote, whose reply never reached the phone, is sent
    // again after its topic was deleted: it answers with what was recorded.
    const c = addNode('Articles');
    const kept = { score: 2, total: 3, attemptId: 'round0003' };
    const written = await send(c, kept);
    db.prepare('UPDATE nodes SET deleted_at = ? WHERE id = ?').run(new Date().toISOString(), c);
    const again = await send(c, kept);
    check('a recorded round resent after its topic was deleted gets its stored outcome (200), not a 404',
        written.status === 200 && again.status === 200 && again.text === written.text && rounds(c) === 1,
        `${written.status} ${written.text.slice(0, 80)} / ${again.status} ${again.text.slice(0, 80)}, ${rounds(c)} rounds`);
    const fresh = await send(c, { score: 1, total: 3, attemptId: 'round0004' });
    check('control: a NEW round for the deleted topic is still refused (404)', fresh.status === 404 && rounds(c) === 1, `${fresh.status}, ${rounds(c)} rounds`);
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
    db.close();
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the file a moment */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
