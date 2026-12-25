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
 * - a mastery check whose save got no reply keeps that sitting (same attempt
 *   id, answers as sent) until a reply comes;
 * - an update's reload waits while answers are open on a screen;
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
import { Script } from 'node:vm';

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
            import { useStore } from './src/store';
            import QuestionCard from './src/components/feed/QuestionCard';
            import LessonCard from './src/components/feed/LessonCard';
            import FlashcardFeedCard from './src/components/feed/FlashcardFeedCard';
            import GlobalFlashcardReview from './src/components/GlobalFlashcardReview';
            import FlashcardView from './src/components/FlashcardView';
            import StudyTools from './src/components/StudyTools';
            import DrillModal from './src/components/drills/DrillModal';
            import MasteryGateModal from './src/components/MasteryGateModal';
            import InlineQuestion from './src/components/feed/InlineQuestion';
            import { ExplainBack } from './src/components/feed/LessonPrompts';
            import FeedView from './src/components/feed/FeedView';
            import { CourseMockScreen } from './src/components/mockExam/CourseMock';
            import AssistantDrawer from './src/components/AssistantDrawer';
            import { canReloadNow } from './src/utils/freshness';
            import * as reach from './src/utils/serverReach';
            ${has('offline/answerSender.ts') ? "import { giveAnswer } from './src/offline/answerSender';" : 'const giveAnswer = async () => { };'}
            import i18n from './src/i18n';
            window.__gate = { React, act, createRoot, MemoryRouter, useStore, canReloadNow, giveAnswer, reach, i18n, M: {
                QuestionCard, LessonCard, FlashcardFeedCard, GlobalFlashcardReview, FlashcardView, StudyTools, DrillModal, MasteryGateModal,
                InlineQuestion, ExplainBack, FeedView, CourseMockScreen, AssistantDrawer } };`,
        resolveDir: ROOT, loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
    loader: { '.css': 'empty', '.svg': 'dataurl', '.woff2': 'empty', '.woff': 'empty', '.ttf': 'empty', '.png': 'empty' },
    // --root may name a bare copy of src/ with no packages of its own.
    nodePaths: [join(repo, 'node_modules')],
})).outputFiles[0].text;
// Compiled once and run in every page: a page of its own costs no second read of the text.
const program = new Script(bundle, { filename: 'offline-answers-bundle.js' });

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
    program.runInContext(d.getInternalVMContext());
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
    return { w, g, h, net, wait, mount, goAway, comeBack, toasts, sent, kept, close, storageCopy, buttons, click, typeInto };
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
    // Another tab of the app sends what was answered in this one: the last card
    // its topic teaches, so the topic's checkpoint is there to be had.
    const COUNTED = { ...STATS, itemsDoneToday: 7 };
    const p = page({ routes: { [CONSUME]: () => json({ ok: true, stats: STATS }), '/api/feed/header': () => json({ stats: COUNTED }) } });
    p.g.act(() => p.g.useStore.setState({ feedCards: [QCARD], feedHeader: { stats: { ...STATS, itemsDoneToday: 0 } } }));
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
    // It is there for this tab too, which has not asked again yet.
    p.net.mode = 'up';
    for (const [key, value] of told) {
        if (value === null) p.w.localStorage.removeItem(key); else p.w.localStorage.setItem(key, value);
        await p.g.act(async () => { p.w.dispatchEvent(new p.w.StorageEvent('storage', { key, newValue: value })); });
    }
    await p.wait(300);
    check('sent by another tab: the card here says that it is saved', SAVED.test(c.host.textContent) && !KEPT.test(c.host.textContent) && p.sent(CONSUME).length === 0, c.host.textContent.slice(-200));
    await p.g.act(async () => { p.w.dispatchEvent(new p.w.Event('online')); });
    await p.wait(300);
    check('...its topic hears of it here as well, and the topic\'s next card is asked for', p.g.useStore.getState().feedSavedByNode[QCARD.nodeId] === 1 && p.sent('/api/feed', 'GET').length === 1,
        `${p.g.useStore.getState().feedSavedByNode[QCARD.nodeId]} told, ${p.sent('/api/feed', 'GET').length} asked`);
    check('...and what was done today is counted here too', p.g.useStore.getState().feedHeader.stats.itemsDoneToday === 7, JSON.stringify(p.g.useStore.getState().feedHeader.stats));
    other.close();
    p.close();
}
{
    // The app is locked while an answer waits, and unlocked on the same page.
    let locked = true;
    const p = page({ routes: { [CONSUME]: () => (locked ? json({ error: 'Sign in', authRequired: true }, 401) : json({ ok: true, stats: STATS })), '/api/auth/login': () => { locked = false; return json({ ok: true }); } } });
    p.g.act(() => p.g.useStore.setState({ authEnabled: true }));
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    await p.click(p.buttons(c.host, '4')[0]);
    await p.wait(300);
    const before = p.sent(CONSUME).length;
    p.g.act(() => p.g.useStore.setState({ authenticated: false }));
    check('fixture: an answer met by the lock waits', before > 0 && p.kept().length === 1, `${before} sent, ${p.kept().length} kept`);
    await p.g.act(async () => { await p.g.useStore.getState().login('open'); });
    await p.wait(300);
    check('unlocked: it is sent at once, not at the end of its pause', p.sent(CONSUME).length === before + 1 && p.kept().length === 0 && SAVED.test(c.host.textContent), `${p.sent(CONSUME).length - before} sent, ${p.kept().length} kept`);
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
        // The topic's end lists what was answered Again today. `away`: it was already, before this rating.
        const before = away ? [FC.id] : [];
        p.g.act(() => p.g.useStore.setState({ feedCards: [FCARD], feedTopicCards: { nodeIds: [FC.node_id], total: 3, waiting: 0, missed: before } }));
        const missed = () => p.g.useStore.getState().feedTopicCards.missed.join();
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
        check('...and its topic offers it to practise again, once', missed() === `${FC.id}`, missed());
        if (away) c.done();
        says = 404;
        await p.comeBack();
        if (away) { c = card(); await p.wait(); }
        check('a rating refused in the end is said, once', p.toasts().filter(m => /failed to save/i.test(m)).length === 1, p.toasts().join(' | '));
        check('...and its card has no tick', !ticked(c.host) && !p.g.useStore.getState().feedDone[FCARD.key]);
        check(`...and it is ${away ? 'still one to practise again, for the time before' : 'not one to practise again'}`, missed() === before.join(), missed());
        if (!away) {
            check('...no word on when it comes back, and nothing to undo', !/coming back|next review/i.test(c.host.textContent) && p.buttons(c.host, 'Undo').length === 0, c.host.textContent.slice(-200));
            check('...it can be rated again', ratingButtons(c.host).length === 4 && ratingButtons(c.host).every(b => !b.disabled));
            check('...and the copy the rating put further down is gone', stream() === 1, `${stream()} in the stream`);
        }
        p.close();
    }
}
for (const [asks, ask] of [['the stream read again', s => s.loadFeed(s.feedScope)], ['the next page', s => s.extendFeed()], ['new teaching', s => s.pullFeedUpdates({ force: true })]]) {
    // A page of the stream asked for before a rating, or before one was taken back, comes after it.
    let bring;
    const p = page({ routes: { '/api/feed': () => new Promise(ok => { bring = missed => ok(json({ date: '2026-12-02', header: { stats: STATS }, items: [], exhausted: true, topicCards: { nodeIds: [FC.node_id], total: 3, waiting: 0, missed } })); }) } });
    const s = () => p.g.useStore.getState();
    const again = { ...FCARD, key: 'flashcard:9-again1' };
    const fresh = () => p.g.act(() => p.g.useStore.setState({ feedCards: [FCARD, again], feedExhausted: false, feedLoading: false, feedTopicCards: { nodeIds: [FC.node_id], total: 3, waiting: 0, missed: [] } }));
    const during = async (does, server) => {
        fresh();
        let done;
        await p.g.act(async () => { done = ask(s()); });
        await p.wait(30);
        p.g.act(does);
        await p.g.act(async () => { bring(server); await done; });
        return s().feedTopicCards?.missed.join();
    };
    check(`${asks}: a card missed meanwhile stays among those to practise again`, await during(() => s().feedCardRated(FCARD.key, 'r1', 'again'), []) === '9', s().feedTopicCards?.missed.join());
    check('...and one whose rating was taken back meanwhile does not come back', await during(() => s().feedRatingGone('r1'), [9]) === '', s().feedTopicCards?.missed.join());
    check('...what the page says of what happened before it was asked for stands', await during(() => { }, [9]) === '9', s().feedTopicCards?.missed.join());
    {
        // Rated with the computer gone: a page that comes before the rating was sent cannot know of it.
        const q = page({ routes: p.net.routes });
        const t = () => q.g.useStore.getState();
        q.g.act(() => q.g.useStore.setState({ feedCards: [FCARD], feedExhausted: false, feedLoading: false, feedTopicCards: { nodeIds: [FC.node_id], total: 3, waiting: 0, missed: [] } }));
        q.net.routes[`/api/ai/flashcards/${FC.id}`] = () => new Promise(() => { });
        const c = q.mount(q.h(feedCard(q, q.g.M.FlashcardFeedCard, FCARD)));
        await q.wait();
        await q.goAway();
        await q.click(c.host.querySelector('[data-card-plate]'));
        await q.wait();
        await q.click(ratingButtons(c.host)[0]);
        await q.wait(200);
        const was = t().feedTopicCards.missed.join();
        q.net.mode = 'up';
        let done;
        await q.g.act(async () => { done = ask(t()); });
        await q.wait(30);
        await q.g.act(async () => { bring([]); await done; });
        check('...and one missed before it was asked for, whose rating still waits, stays too', was === '9' && q.kept().length === 1 && t().feedTopicCards?.missed.join() === '9', `${was} | ${q.kept().length} | ${t().feedTopicCards?.missed.join()}`);
        // The Again of an earlier time has arrived. The rating that waits is another one.
        q.g.act(() => q.g.useStore.setState(st => ({ feedCards: [FCARD], feedExhausted: false, feedLoading: false, feedTopicCards: { ...st.feedTopicCards, missed: [] } })));
        q.g.act(() => t().feedCardRated(FCARD.key, 'arrived', 'again'));
        await q.g.act(async () => { done = ask(t()); });
        await q.wait(30);
        await q.g.act(async () => { bring([]); await done; });
        check('...but not for another rating of the card that waits', q.kept().length === 1 && t().feedTopicCards?.missed.join() === '', `${q.kept().length} | ${t().feedTopicCards?.missed.join()}`);
        q.close();
    }
    if (asks === 'the next page') {
        // One card stands in the stream twice, and both are answered Again.
        fresh();
        const list = () => s().feedTopicCards.missed.join();
        p.g.act(() => { s().feedCardRated(FCARD.key, 'r2', 'again'); s().feedCardRated(again.key, 'r3', 'again'); });
        p.g.act(() => s().feedRatingGone('r2'));
        const one = list();
        p.g.act(() => s().feedRatingGone('r3'));
        check('a card answered Again twice leaves the list with the second one taken back, not the first', one === '9' && list() === '', `${one} | ${list()}`);
    }
    p.close();
}
{
    // One card stands in the stream twice, and its words are corrected on the first, reported before.
    const report = { id: 1, ref: 'card:9', kind: 'card', nodeId: 5, projectId: 1, reason: 'wrong', note: null, surface: 'review', createdAt: '2026-12-01T00:00:00.000Z', undoneAt: null, item: null, editable: true, canRewrite: false, rewrite: null };
    const copy = { ...FCARD, key: 'flashcard:9-again1', card: { ...FC, stability: 1, state: 3, review_count: 4 } };
    const p = page({ routes: { '/api/ai/flashcards/9': (_, body) => json({ ...FC, ...body }), '/api/item-reports': () => json({ reports: [report], written: {} }) } });
    p.g.act(() => p.g.useStore.setState({ feedCards: [FCARD, copy] }));
    const c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait(300);
    await p.click(p.buttons(c.host, 'Edit card')[0]);
    await p.wait();
    const fields = [...p.w.document.querySelectorAll('[role="dialog"] textarea')];
    p.typeInto(fields[0], 'het rijwiel');
    await p.click(p.buttons(p.w.document.querySelector('[role="dialog"]'), 'Save')[0]);
    await p.wait(200);
    const now = p.g.useStore.getState().feedCards[1].card;
    check('a card corrected in the stream is corrected where it stands again, with the schedule it has there', now.front === 'het rijwiel' && now.stability === 1 && now.state === 3 && now.review_count === 4, JSON.stringify(now));
    p.close();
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
        const looks = () => [FCARD.key, `${FCARD.key}-again1`].map(key => `${ticked(of(key)) ? 'tick' : 'none'} ${KEPT.test(of(key).textContent) ? 'kept' : 'quiet'}`).join(', ');
        const want = `${firstSaved ? 'tick quiet' : 'none kept'}, none kept`;
        check('...each says of its own rating whether it waits', looks() === want, looks());
        // Scrolled away and back: mounted again from nothing.
        const cards = p.g.useStore.getState().feedCards;
        p.g.act(() => p.g.useStore.setState({ feedCards: [] }));
        p.g.act(() => p.g.useStore.setState({ feedCards: cards }));
        await p.wait();
        check('...and so when it is scrolled back to', looks() === want, looks());
        says = 404;
        await p.comeBack(800);
        if (firstSaved) check('the copy\'s rating is refused: the copy is open again, and the card above keeps its own, and its tick', state() === `${both} / ${FCARD.key} / 1 / 1` && ticked(of(FCARD.key)), state());
        else check('both are refused: the card is open again, its copy is gone and neither is counted', state() === `${FCARD.key} /  / 0 / 0` && !ticked(of(FCARD.key)), state());
        p.close();
    }
}
{
    // The header counts a rating from the moment it is given. The computer does
    // not until it has it, and its word on the count comes in between.
    const counts = (n, cards) => ({ itemsDoneToday: n, cardsReviewedToday: cards, newCardsIntroducedToday: 0 });
    const shown = (p) => { const st = p.g.useStore.getState().feedHeader.stats; return `${st.itemsDoneToday} ${st.cardsReviewedToday}`; };
    let has = counts(0, 0);
    const p = page({ routes: {
        [CONSUME]: () => { has = counts(has.itemsDoneToday + 1, has.cardsReviewedToday); return json({ ok: true, stats: has }); },
        '/api/ai/flashcards/9': () => { has = counts(has.itemsDoneToday + 1, has.cardsReviewedToday + 1); return json(FC); },
        '/api/feed': () => json({ date: '2026-12-02', header: { date: '2026-12-02', stats: has }, items: [QCARD, FCARD], exhausted: true }),
    } });
    await p.g.act(async () => { await p.g.useStore.getState().loadFeed(); });
    const q = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    const c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait();
    await p.goAway();
    await p.click(p.buttons(q.host, '4')[0]);
    await p.wait();
    const rate = async () => { if (!ratingButtons(c.host).some(b => b.tabIndex === 0)) await p.click(c.host.querySelector('[data-card-plate]')); await p.wait(); await p.click(ratingButtons(c.host)[2]); await p.wait(200); };
    await rate();
    check('fixture: a question and a card answered with the computer gone, the card counted', p.kept().length === 2 && shown(p) === '1 1', `${p.kept().length} kept, ${shown(p)}`);
    await p.comeBack(600);
    check('both arrive, the question first: the card is still counted', p.kept().length === 0 && shown(p) === '2 1', shown(p));

    // The computer is there and cannot write a rating just now.
    p.net.routes['/api/ai/flashcards/9'] = (_, body) => (body.undo_answer ? json(FC) : json({ error: 'busy' }, 500));
    await p.click(p.buttons(c.host, 'Undo')[0]);
    await p.wait(200);
    has = counts(1, 0);
    check('fixture: taken back, it is counted no more', shown(p) === '1 0', shown(p));
    await rate();
    await p.g.act(async () => { await p.g.useStore.getState().loadFeed(); });
    check('a stream loaded while a rating waits counts it', p.kept().length === 1 && shown(p) === '2 1', `${p.kept().length} kept, ${shown(p)}`);
    await p.click(p.buttons(c.host, 'Undo')[0]);
    await p.wait(200);
    check('...and taken back, the count is the computer\'s own', shown(p) === '1 0', shown(p));
    p.close();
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
{
    // The stream serves a card again under the same key. Rated a second time,
    // with the computer gone, it speaks of that rating also when mounted again.
    const p = page({ routes: { '/api/ai/flashcards/9': () => json(FC), '/api/feed': () => json({ date: '2026-12-02', header: { date: '2026-12-02', stats: STATS }, items: [FCARD], exhausted: true }) } });
    const load = () => p.g.act(async () => { await p.g.useStore.getState().loadFeed(); });
    const rate = async (c) => { await p.click(c.host.querySelector('[data-card-plate]')); await p.wait(); await p.click(ratingButtons(c.host)[2]); await p.wait(200); };
    await load();
    let c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait();
    await rate(c);
    const first = ticked(c.host) && p.kept().length === 0;
    c.done();
    await load();
    await p.goAway();
    c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait();
    await rate(c);
    check('fixture: a card of the stream rated, served again and rated with the computer gone', first && p.kept().length === 1 && KEPT.test(c.host.textContent), `${first} ${p.kept().length} kept; ${c.host.textContent.slice(-200)}`);
    c.done();
    c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait();
    check('...mounted again, it still says that its rating waits', KEPT.test(c.host.textContent), c.host.textContent.slice(-200));
    p.close();
}
for (const [view, surface, whole] of [['full-screen', 'GlobalFlashcardReview', 'You reviewed 1 flashcard'], ['topic', 'FlashcardView', 'You reviewed 1 flashcard']]) {
    // Two cards rated with the computer gone. One was reported there meanwhile,
    // so its rating is refused: the card is not deleted, and was not reviewed.
    const two = [9, 10].map(id => ({ ...FC, id, front: `card ${id}` }));
    const p = page({ routes: Object.fromEntries(two.map(card => [`/api/ai/flashcards/${card.id}`, () => (card.id === 9 ? json({ error: 'This card is reported.', conflict: 'reported' }, 409) : json(card))])) });
    p.mount(p.h(p.g.M[surface], { fetchCards: async () => two, flashcards: two, onClose() { }, onDelete() { } }));
    await p.wait(300);
    const body = p.w.document.body, words = () => body.textContent;
    await p.goAway();
    for (let i = 0; i < 2; i++) { await p.click(p.buttons(body, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(body)[2]); await p.wait(200); }
    check(`fixture: ${view} review, both cards rated and both ratings wait`, p.kept().length === 2 && /Session complete/.test(words()) && !words().includes(whole), `${p.kept().length} kept; ${words().slice(-200)}`);
    await p.comeBack(600);
    check('...one is refused, of a card that is reported: it is not among the reviewed', p.toasts().some(m => /failed to save/i.test(m)) && words().includes(whole), `${p.toasts().join(' | ')}; ${words().slice(-200)}`);
    p.close();
}
for (const [view, surface] of [['full-screen', 'GlobalFlashcardReview'], ['topic', 'FlashcardView']]) {
    // Missed with the computer there, so it comes round again; reported on
    // another device before its second rating: the first one counts all the same.
    const missed = (card) => ({ ...card, state: 3, lapses: 1, last_reviewed: new Date().toISOString(), next_review: new Date(Date.now() + 600e3).toISOString() });
    const two = [9, 10].map(id => ({ ...FC, id, front: `card ${id}` }));
    const p = page({ routes: Object.fromEntries(two.map(card => [`/api/ai/flashcards/${card.id}`, (_, body) => (card.id !== 9 ? json(card) : body?.rating > 1 ? json({ error: 'This card is reported.', conflict: 'reported' }, 409) : json(missed(card)))])) });
    p.mount(p.h(p.g.M[surface], { fetchCards: async () => two, flashcards: two, onClose() { }, onDelete() { } }));
    await p.wait(300);
    const body = p.w.document.body, words = () => body.textContent;
    const rate = async (which) => { await p.click(p.buttons(body, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(body).at(which)); await p.wait(200); };
    await rate(0);
    await rate(2);
    const again = /card 9/.test(words());
    await p.goAway();
    await rate(2);
    check(`fixture: ${view} review, a missed card is asked again, and its second rating waits`, again && p.kept().length === 1, `${again} ${p.kept().length} kept; ${words().slice(-200)}`);
    // On from the learning step too, where the rating leaves one.
    if (p.buttons(body, 'Reveal answer')[0]) await rate(2);
    await p.comeBack(600);
    check('...which is refused: the card is still among the reviewed, for its first', p.toasts().some(m => /failed to save/i.test(m)) && /Session complete/.test(words()) && /You reviewed (all )?2 flashcards/.test(words()), `${p.toasts().join(' | ')}; ${words().slice(-200)}`);
    p.close();
}
{
    // A card not due yet is missed with the computer gone, and refused later.
    // Taken back, it is known after all: that writes nothing, and it was reviewed.
    const early = { ...FC, front: 'card 9', next_review: '2099-01-01T00:00:00.000Z' };
    const p = page({ routes: { '/api/ai/flashcards/9': () => json({ error: 'This card is reported.', conflict: 'reported' }, 409) } });
    const m = p.mount(p.h(p.g.M.FlashcardView, { flashcards: [early], onClose() { }, onDelete() { } }));
    await p.wait(300);
    const press = async (which) => { await p.click(p.buttons(m.host, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(m.host).at(which)); await p.wait(200); };
    await p.goAway();
    await press(0);
    await p.click(m.host.querySelector('button[aria-label="Undo the last rating"]') ?? p.buttons(m.host, 'Undo the last rating')[0]);
    await p.wait(200);
    await press(0);
    await p.comeBack(600);
    const refused = p.toasts().some(t => /failed to save/i.test(t));
    p.net.routes['/api/ai/flashcards/9'] = () => json(early);
    await p.click(m.host.querySelector('button[aria-label="Undo the last rating"]') ?? p.buttons(m.host, 'Undo the last rating')[0]);
    await p.wait(300);
    const back = ratingButtons(m.host).length;
    await press(-1);
    check('a rating refused later and taken back, the card then known: it is among the reviewed', refused && back === 2 && /You reviewed 1 flashcard/.test(m.host.textContent), `${refused} ${back}; ${m.host.textContent.slice(-200)}`);
    p.close();
}
{
    // A card reviewed, then studied again with the computer gone. The second
    // rating is refused later: what this round has rated does not count.
    const p = page({ routes: { '/api/ai/flashcards/9': () => json(FC) } });
    const m = p.mount(p.h(p.g.M.FlashcardView, { flashcards: [FC], onClose() { }, onDelete() { } }));
    await p.wait(300);
    const press = async () => { await p.click(p.buttons(m.host, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(m.host)[2]); await p.wait(200); };
    await press();
    const first = /You reviewed 1 flashcard/.test(m.host.textContent) && p.kept().length === 0;
    await p.click(p.buttons(m.host, 'Study again')[0]);
    await p.wait();
    p.net.routes['/api/ai/flashcards/9'] = () => json({ error: 'This card is reported.', conflict: 'reported' }, 409);
    await p.goAway();
    await press();
    check('fixture: a card reviewed, studied again, and its second rating waits', first && p.kept().length === 1 && /You reviewed 1 flashcard/.test(m.host.textContent), `${first} ${p.kept().length} kept; ${m.host.textContent.slice(-200)}`);
    await p.comeBack(600);
    check('...which is refused: this round has reviewed no card', p.toasts().some(t => /failed to save/i.test(t)) && /Session complete/.test(m.host.textContent) && !/You reviewed/.test(m.host.textContent), `${p.toasts().join(' | ')}; ${m.host.textContent.slice(-200)}`);
    p.close();
}
{
    // Two cards rated with the computer gone, one of them missed. The run through the missed one is of
    // that card alone when the other's rating is refused at last.
    const two = [9, 10].map(id => ({ ...FC, id, front: `card ${id}` }));
    const p = page({ routes: { '/api/ai/flashcards/9': () => json({ error: 'This card is reported.', conflict: 'reported' }, 409), '/api/ai/flashcards/10': () => json(two[1]) } });
    const m = p.mount(p.h(p.g.M.FlashcardView, { flashcards: two, onClose() { }, onDelete() { } }));
    await p.wait(300);
    const press = async (which) => { await p.click(p.buttons(m.host, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(m.host).at(which)); await p.wait(200); };
    await p.goAway();
    await press(-1);
    await press(0);
    for (let i = 0; i < 4 && !/Session complete/.test(m.host.textContent); i++) await press(-1);
    await p.click(p.buttons(m.host, 'Practise the 1 card you missed')[0]);
    await p.wait();
    const alone = /1 of 1/.test(m.host.textContent) && p.kept().length > 1;
    await p.comeBack(600);
    const refused = p.toasts().some(t => /failed to save/i.test(t));
    for (let i = 0; i < 4 && !/Session complete/.test(m.host.textContent); i++) await press(-1);
    check('a rating of the run before, refused in this one: this run still counts its own card', alone && refused && /You reviewed (all )?1 flashcard/.test(m.host.textContent), `${alone} ${refused}; ${m.host.textContent.slice(-200)}`);
    p.close();
}
{
    // A picture's cards are saved together: the course beside the panel is counted once for them.
    const covers = n => JSON.stringify({ ask: n, hide: 'all', w: 800, h: 600, shapes: [1, 2, 3].map(k => ({ n: k, kind: 'box', at: [k / 5, 0.1, k / 5 + 0.1, 0.2], name: `part ${k}` })) });
    const cards = [1, 2, 3].map(n => ({ ...FC, id: 20 + n, front: '', back: `part ${n}`, covers: covers(n), cover_set: 's', media: JSON.stringify({ front: [{ hash: 'a'.repeat(64), kind: 'image' }], back: [] }) }));
    const set = { cardId: 21, nodeId: 5, picture: { hash: 'a'.repeat(64), w: 800, h: 600 }, hide: 'all', heading: '', note: '', revision: 'r1', highest: 3, shapes: JSON.parse(covers(1)).shapes, cards: [1, 2, 3].map(n => ({ id: 20 + n, n, name: `part ${n}` })) };
    const p = page({ routes: {
        '/api/ai/flashcards/5': () => json(cards), '/api/ai/quizzes/5': () => json([]),
        '/api/covered-pictures/21': (_, body) => json(body ? { ...set, ...body, rows: cards.map(c => ({ ...c, front: body.heading })), added: 0, removed: 0 } : set),
    } });
    let counted = 0;
    p.g.act(() => p.g.useStore.setState({ currentProjectId: 1, dashboardData: {}, loadDashboard: async () => { counted++; } }));
    const m = p.mount(p.h(p.g.M.StudyTools, { nodeId: 5, topicTitle: 'Words' }));
    await p.wait(300);
    await p.click(m.host.querySelector('[data-row]'));
    await p.wait(200);
    const dialog = p.w.document.querySelector('[role="dialog"]');
    p.typeInto(dialog.querySelector('input:not([type])') ?? dialog.querySelector('input'), 'The bicycle');
    await p.click(p.buttons(dialog, 'Save')[0]);
    await p.wait(200);
    check('the three cards of a picture saved together count the course once', p.sent('/api/covered-pictures/21', 'PUT').length === 1 && /The bicycle/.test(m.host.textContent) && counted === 1, `${p.sent('/api/covered-pictures/21', 'PUT').length} saves, ${counted} counts; ${m.host.textContent.slice(0, 200)}`);
    p.close();

    // Edited in a run that is closed with Escape while the list cannot be read again, then a card
    // of the picture deleted from a run of another one alone.
    {
        let now = cards, lists = true;
        const r = page({ routes: {
            '/api/ai/flashcards/5': () => (lists ? json(now) : json({ error: 'busy' }, 500)), '/api/ai/quizzes/5': () => json([]),
            ...Object.fromEntries(cards.map(c => [`/api/ai/flashcards/${c.id}`, (_, body) => json({ ...now.find(x => x.id === c.id), ...body, review_count: 1, state: 2 })])),
            ...Object.fromEntries(cards.map(c => [`/api/covered-pictures/${c.id}`, (_, body) => {
                if (!body) return json({ ...set, cardId: c.id, heading: now[0].front, cards: set.cards.filter(x => now.some(y => y.id === x.id)) });
                now = now.filter(x => body.shapes.some(s => s.n === x.id - 20)).map(x => ({ ...x, front: body.heading }));
                return json({ ...set, ...body, cardId: c.id, cards: set.cards.filter(x => now.some(y => y.id === x.id)), rows: now, added: 0, removed: 0 });
            }])),
        } });
        const doc = r.w.document, dialogs = () => [...doc.querySelectorAll('[role="dialog"]')];
        const s = r.mount(r.h(r.g.M.StudyTools, { nodeId: 5, topicTitle: 'Words' }));
        await r.wait(300);
        const start = async () => { await r.click(r.buttons(s.host, 'Practise all')[0]); await r.wait(200); };
        const editCard = async (does) => {
            await r.click(r.buttons(doc.body, 'Edit this card')[0]);
            await r.wait(200);
            await does(dialogs().at(-1));
            await r.click(r.buttons(dialogs().at(-1), 'Save')[0]);
            await r.wait(200);
        };
        await start();
        await editCard(d => r.typeInto(d.querySelector('input:not([type])') ?? d.querySelector('input'), 'The bicycle'));
        lists = false;
        r.g.act(() => { (doc.activeElement ?? doc.body).dispatchEvent(new r.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
        await r.wait(300);
        check('a run closed with Escape leaves its edited cards in the list, which cannot be read again', dialogs().length === 0 && /The bicycle/.test(s.host.textContent), `${dialogs().length} dialogs; ${s.host.textContent.slice(0, 200)}`);
        lists = true;
        await start();
        const rate = async (last) => { await r.click(r.buttons(doc.body, 'Reveal answer')[0]); await r.wait(); const all = ratingButtons(doc.body); await r.click(last ? all.at(-1) : all[0]); await r.wait(200); };
        await rate(false);
        for (let i = 0; i < 6 && !/Session complete/.test(doc.body.textContent); i++) await rate(true);
        await r.click(r.buttons(doc.body, 'Practise the 1 card you missed')[0]);
        await r.wait(200);
        const alone = /1 of 1/.test(doc.body.textContent);
        await editCard(async (d) => { await r.click(d.querySelector('[data-cover-part="2"] button')); });
        await rate(true);
        const ended = /Session complete/.test(doc.body.textContent);
        await r.click(r.buttons(doc.body, 'Study again')[0]);
        await r.wait(200);
        check('a card deleted from a run it was not in stays out of the next run too', alone && ended && now.length === 2 && /1 of 2/.test(doc.body.textContent), `${alone} ${ended} ${now.length}; ${doc.body.textContent.slice(-300)}`);
        r.close();
    }

    // The same in the stream, where another card of the picture was rated since: its schedule there stands.
    const report = { id: 1, ref: 'card:21', kind: 'card', nodeId: 5, projectId: 1, reason: 'wrong', note: null, surface: 'review', createdAt: '2026-12-01T00:00:00.000Z', undoneAt: null, item: null, editable: true, canRewrite: false, rewrite: null };
    const q = page({ routes: {
        '/api/covered-pictures/21': (_, body) => json(body ? { ...set, ...body, rows: cards.map(c => ({ ...c, front: body.heading, stability: 30, review_count: 9 })), added: 0, removed: 0 } : set),
        '/api/item-reports': () => json({ reports: [report], written: {} }),
    } });
    const stream = cards.map(c => ({ ...FCARD, key: `flashcard:${c.id}`, card: { ...c, stability: 4, review_count: 3 } }));
    q.g.act(() => q.g.useStore.setState({ feedCards: stream }));
    const f = q.mount(q.h(feedCard(q, q.g.M.FlashcardFeedCard, stream[0])));
    await q.wait(300);
    await q.click(q.buttons(f.host, 'Edit card')[0]);
    await q.wait(200);
    const editor = q.w.document.querySelector('[role="dialog"]');
    q.typeInto(editor.querySelector('input:not([type])') ?? editor.querySelector('input'), 'The bicycle');
    await q.click(q.buttons(editor, 'Save')[0]);
    await q.wait(200);
    const others = q.g.useStore.getState().feedCards.slice(1).map(c => [c.card.front, c.card.stability, c.card.review_count]);
    check('the other cards of a picture saved in the stream take its words and keep the schedule they have there', JSON.stringify(others) === JSON.stringify([['The bicycle', 4, 3], ['The bicycle', 4, 3]]), JSON.stringify(others));
    q.close();
}
{
    // A topic's cards practised with the computer gone, and practised again. The
    // list cannot be read in between: it is the one this device has rated.
    const FCS = [{ ...FC, front: 'card 9' }];
    const p = page({ routes: { '/api/ai/flashcards/5': () => json(FCS), '/api/ai/quizzes/5': () => json([]), '/api/ai/flashcards/9': () => json(FC) } });
    const m = p.mount(p.h(p.g.M.StudyTools, { nodeId: 5, topicTitle: 'Words' }));
    await p.wait(300);
    const start = () => p.click(p.buttons(m.host, 'Practise all')[0]);
    await p.goAway();
    await start();
    await p.click(p.buttons(m.host, 'Reveal answer')[0]);
    await p.wait();
    await p.click(ratingButtons(m.host)[2]);
    await p.wait(200);
    check('fixture: a topic\'s card practised with the computer gone', p.kept().length === 1 && /Session complete/.test(m.host.textContent), `${p.kept().length} kept; ${m.host.textContent.slice(-200)}`);
    await p.click(p.buttons(m.host, 'Done')[0]);
    await p.wait(300);
    await start();
    await p.click(p.buttons(m.host, 'Reveal answer')[0]);
    await p.wait();
    const offered = ratingButtons(m.host).map(b => b.textContent).join(' | ');
    check('...practised again, it is a card rated a moment ago: not due, so to know it writes nothing', ratingButtons(m.host).length === 2 && /Knew it/.test(offered), offered);
    p.close();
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
console.log('--- each kind of answer says which topic its number stood for ---');
{
    // Only the reply that brought the stream says it (`topics`): a number alone
    // can stand for another topic once an older copy of the library is put back.
    const asking = { ...LCARD, preQuestions: [{ feedItemId: 21, question: MCQ(1) }] };
    const p = page({ routes: { '/api/feed': () => json({ date: '2026-12-02', header: { stats: STATS }, items: [QCARD, asking], exhausted: true, topics: { [SPEC.nodeId]: 'topic-5' } }) } });
    await p.g.act(async () => { await p.g.useStore.getState().loadFeed(); });
    await p.wait(30);
    await p.goAway();
    const question = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    await p.click(p.buttons(question.host, '4')[0]);
    await p.wait(300);
    const part = p.mount(p.h(feedCard(p, p.g.M.LessonCard, asking)));
    await p.wait();
    await p.click(p.buttons(part.host, 'Skip to the part')[0]);
    await p.wait(300);
    const drill = p.mount(p.h(p.g.M.DrillModal, { spec: SPEC, onClose() { } }));
    await p.wait();
    await playRound(p, drill.host);
    const named = (kind) => p.kept().filter(a => a.kind === kind).map(a => a.node);
    for (const [kind, what] of [['feed', 'a question of the stream'], ['pre-questions', 'the opening questions of a part'], ['drill', 'a drill round']])
        check(`${what}: kept with the topic's own name`, JSON.stringify(named(kind)) === '[[5,"topic-5"]]', `${JSON.stringify(named(kind))} of ${p.kept().map(a => a.kind).join(' ')}`);
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- the mastery check: a save with no reply keeps its sitting ---');
{
    const questions = [0, 1, 2, 3].map(MCQ);
    const p = page({ routes: {
        '/api/nodes/3/mastery-check/draw': () => json({ size: 4, bankSize: 4, unverified: 0, minQuestions: 4, status: 'in_progress', questions }),
        '/api/projects/1/mastery/mastery-check': () => json({ passed: true, pass_threshold: 0.8, completed: true }),
    } });
    const m = p.mount(p.h(p.g.M.MasteryGateModal, { isOpen: true, nodeId: 3, nodeTitle: 'Word order', projectId: 1, onClose() { }, onPassed() { } }));
    await p.wait(300);
    const body = p.w.document.body;
    for (let i = 0; i < 4; i++) {
        await p.click(p.buttons(body, '4')[0]);
        if (i < 3) await p.click(p.buttons(body, 'Next')[0]);
    }
    p.net.mode = 'gone';
    await p.click(p.buttons(body, 'Submit mastery check')[0]);
    await p.wait(300);
    const first = p.sent('/api/projects/1/mastery/mastery-check')[0];
    check('fixture: the sitting was sent and got no reply', !!first?.body?.attemptId && /weren'?t saved|can'?t be checked/.test(body.textContent), `id=${first?.body?.attemptId} :: ${body.textContent.slice(-300)}`);
    // The learner tries to change the last answer before the computer is back.
    const options = ['3', '4', '5', '6'].map(o => p.buttons(body, o)[0]).filter(Boolean);
    check('while no reply has come, the answers sent are locked', options.length === 4 && options.every(b => b.disabled), options.map(b => b.disabled).join(','));
    await p.click(p.buttons(body, '3')[0]);
    await p.comeBack();
    await p.click(p.buttons(body, 'Submit mastery check')[0]);
    await p.wait(300);
    const second = p.sent('/api/projects/1/mastery/mastery-check')[1];
    check('sent again, it is the same sitting: same attempt id, same score',
        !!second && second.body?.attemptId === first?.body?.attemptId && second.body?.score === first?.body?.score,
        `${first?.body?.attemptId} ${first?.body?.score} vs ${second?.body?.attemptId} ${second?.body?.score}`);
    check('...and the answers on screen are the ones sent (not editable until a reply)',
        second?.body?.review?.[3]?.answer === '4', JSON.stringify(second?.body?.review?.[3]?.answer));
    m.done();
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
