/**
 * A page of the real app for a learner who answers while the computer cannot be
 * reached. Four suites open it: offline-answers-gates.mjs, offline-cards-gates.mjs,
 * offline-checks-gates.mjs and offline-begun-checks-gates.mjs.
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
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const repo = resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const ROOT = resolve(argOf('--root') || repo);
export const has = (p) => existsSync(join(ROOT, 'src', p));

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

let pass = 0, fail = 0;
export const check = (name, ok, detail = '') => {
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
            import { api } from './src/api';
            import { EXPLAIN_HELP_EVENT } from './src/utils/lessonSelection';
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
            ${has('offline/answerSender.ts') ? "import { giveAnswer, onAnswerSettled } from './src/offline/answerSender';" : 'const giveAnswer = async () => { }, onAnswerSettled = () => { };'}
            ${has('offline/checks.ts') ? "import * as checks from './src/offline/checks';" : 'const checks = { };'}
            import { useItemReports } from './src/utils/itemReportStore';
            import i18n from './src/i18n';
            window.__gate = { React, act, createRoot, MemoryRouter, useStore, api, EXPLAIN_HELP_EVENT, setFeedReaderFront, useItemReports, canReloadNow, giveAnswer, onAnswerSettled, setDeviceReplies, reach, checks, i18n, M: {
                QuestionCard, LessonCard, FlashcardFeedCard, GlobalFlashcardReview, FlashcardView, StudyTools, DrillModal, MasteryGateModal,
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
/** Compiled once for all of them: that takes ten times as long as running it. */
const app = new Script(bundle, { filename: 'app.js' });

export const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
export const gone = () => { throw new TypeError('Failed to fetch'); };

/** An IndexedDB that holds these answers and takes so many ms to open, and `writes` ms to write: what src/offline/answerDisk.ts uses of one. */
export function diskOf(answers, ms, writes = 0) {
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
 * An IndexedDB in memory, with what src/offline/disk.ts asks of one. Handed to
 * a second page it is the same browser after a reload, or another tab. `rows`
 * is what a store holds, `put` writes a row as an earlier page would have. With
 * `broken` nothing can be written (a name: to that database), with `unreadable` nothing be read, and with
 * `silent` neither is done and nobody is told.
 */
export function memoryDisk() {
    const names = new Map();
    const copy = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
    const held = (name, store) => names.get(name)?.get(store);
    const disk = {
        broken: false,
        unreadable: false,
        silent: false,
        rows: (name, store) => [...(held(name, store)?.rows.values() ?? [])],
        put: (name, store, key, row) => {
            if (!names.has(name)) names.set(name, new Map());
            if (!held(name, store)) names.get(name).set(store, { key, rows: new Map() });
            held(name, store).rows.set(row[key], copy(row));
        },
        open(name) {
            const asked = {}, broken = () => disk.broken === true || disk.broken === name;
            setTimeout(() => {
                const isNew = !names.has(name);
                if (isNew) names.set(name, new Map());
                asked.result = {
                    close() { },
                    createObjectStore: (store, { keyPath }) => { names.get(name).set(store, { key: keyPath, rows: new Map() }); },
                    transaction: (_, mode) => {
                        const tx = { error: null, objectStore: (store) => {
                            const { key, rows } = held(name, store);
                            const found = (v) => { const asked = { result: copy(v) }; void Promise.resolve().then(() => asked.onsuccess?.()); return asked; };
                            const may = () => !broken() && !disk.silent;
                            return {
                                get: (k) => found(rows.get(k)), getKey: (k) => found(rows.has(k) ? k : undefined), count: () => found(rows.size),
                                getAll: () => found([...rows.values()]), getAllKeys: () => found([...rows.keys()]),
                                put: (row) => { if (may()) rows.set(row[key], copy(row)); return found(row[key]); },
                                delete: (k) => { if (may()) rows.delete(k); return found(undefined); },
                            };
                        } };
                        setTimeout(() => (disk.silent ? undefined : (mode === 'readwrite' ? broken() : disk.unreadable) ? tx.onabort?.() : tx.oncomplete?.()), 0);
                        return tx;
                    },
                };
                if (isNew) asked.onupgradeneeded?.();
                asked.onsuccess?.();
            }, 0);
            return asked;
        },
    };
    return disk;
}

/**
 * A fresh page. `net.mode`: 'up' (the server answers: `net.routes[path]`, else
 * {}) or 'gone' (every request rejects as Chrome does). `net.log` holds every
 * request with its method and parsed body. `storage` seeds localStorage, as a
 * reload of the same browser would find it, and `disk` the IndexedDB of
 * `diskOf` or `memoryDisk`, which jsdom does not have.
 */
export function page({ storage = {}, routes = {}, mode = 'up', disk = null } = {}) {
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
    app.runInContext(d.getInternalVMContext());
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
export const KEPT = /saved on this device/i;
// A computer that is there and does not save is not to be switched on: the note says so of one that is gone alone.
export const MAY_CLOSE_GONE = /saved on this device\. it's sent when the app is open and your computer is on/i;
export const MAY_CLOSE = /saved on this device\. it's sent when the app is open and your computer can save it/i;
export const KEEP_OPEN = /not saved yet.*keep this page open.*or it will be lost/i;
/** The note's last word: only of an answer that had waited. */
export const SAVED = /saved on your computer/i;
export const LINE = /can'?t reach .*computer/i;
export const UNCHECKED = /can'?t be checked|wasn'?t checked|weren'?t checked|not checked yet/i;

export const MCQ = (i = 0) => ({ type: 'multiple_choice', question: `What is two and two (${i})?`, options: ['3', '4', '5', '6'], correct_answer: '4', explanation: 'Two and two.', quizId: 7, index: i, uuid: `a000000${i}-0000-4000-8000-000000000000` });
export const COMMON = { nodeId: 5, nodeTitle: 'Word order', projectId: 1, projectName: 'Dutch', projectColor: '#3b82f6' };
export const QCARD = { ...COMMON, key: 'question:11', kind: 'question', feedItemId: 11, source: 'generated', question: MCQ(0) };
export const LCARD = { ...COMMON, key: 'lesson:12', kind: 'lesson', feedItemId: 12, partIndex: 1, partCount: 1, partTitle: 'Inversion', markdown: 'After a fronted time phrase the verb comes second.', degraded: false, source: 'generated' };
export const CONSUME = '/api/feed/consume';
export const STATS = { itemsDoneToday: 1, cardsReviewedToday: 0, newCardsIntroducedToday: 0 };

/** A feed card as the stream mounts it: `done` from the store, and said to it. */
export function feedCard(p, Card, card) {
    return function FeedCard() {
        const done = p.g.useStore(s => !!s.feedDone[card.key]);
        return p.h(Card, { card, done, onDone: (key) => p.g.useStore.getState().markFeedCardDone(key), inChapter: true });
    };
}

// Where the build before kept them, all in one list: they go like the others.
export const KEPT_KEY = 'terramentor.keptAnswers';
export const keptFeed = (id, key) => ({ kind: 'feed', id, key, payload: { key, kind: 'question', feedItemId: 21, nodeId: 5, result: { correct: true }, attemptId: id } });

/** The suite's last line, and its exit code. */
export function finish() {
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
}

// The mastery check of topic 3, as the two suites about checks open it.
export const DRAW = '/api/nodes/3/mastery-check/draw';
export const CHECK = '/api/projects/1/mastery/mastery-check';
export const drawn = (questions, more = {}) => ({ size: questions.length, bankSize: questions.length, unverified: 0, minQuestions: 4, status: 'in_progress', questions, ...more });
/** The check open on `questions`, each choice answered. */
export async function openCheck(p, { questions = [0, 1, 2, 3].map(MCQ), pick = () => '4', ...props } = {}) {
    const m = p.mount(p.h(p.g.M.MasteryGateModal, { isOpen: true, nodeId: 3, nodeTitle: 'Word order', projectId: 1, onClose() { }, onPassed() { }, ...props }));
    await p.wait(300);
    const body = p.w.document.body;
    for (let i = 0; i < questions.length; i++) {
        await p.click(p.buttons(body, pick(i))[0]);
        if (i < questions.length - 1) await p.click(p.buttons(body, 'Next')[0]);
    }
    return { m, body, text: () => body.textContent, submit: async () => { await p.click(p.buttons(body, 'Submit mastery check')[0]); await p.wait(300); } };
}
export const ENDCARD = { ...COMMON, nodeId: 3, key: 'checkpoint-3', kind: 'checkpoint', nodeStatus: 'in_progress', gateMode: 'advisory', masteryScore: 0, eligible: false, feedCorrect: 0, feedTotal: 0, isOverdue: false, scheduledEnd: null, deadline: null, cards: { due: 0, total: 0 } };
