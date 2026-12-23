#!/usr/bin/env node
/**
 * tools/offline-answers-gates.mjs — what a learner answers while the computer
 * cannot be reached is kept, or held back before it is lost; never dropped.
 *
 *   node tools/offline-answers-gates.mjs [--root DIR]
 *
 * A phone keeps its page after the computer behind it went to sleep. The line
 * under the header (connection-line-gates.mjs) says why every request fails;
 * this suite is about the answers given meanwhile:
 *
 * - a feed question answered, or a lesson part marked read, says it is not
 *   saved yet; the answer survives a remount and a reload, and is sent by
 *   itself, with the attempt id of its first send, once the computer answers
 *   (and on the next start);
 * - flashcard ratings are greyed out (no toast per press), and a rating whose
 *   write failed is sent again unchanged, so a review that did land is not
 *   counted twice; the full-screen review and the drill say why themselves,
 *   since they cover the header;
 * - a drill round whose save got no answer is kept and sent later, with one
 *   id, and a typed drill answer is not sent to a checker that is gone;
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
 * of the base branch): before the fix the keeping, greying and resending
 * cases fail.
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
            import { useStore } from './src/store';
            import QuestionCard from './src/components/feed/QuestionCard';
            import LessonCard from './src/components/feed/LessonCard';
            import FlashcardFeedCard from './src/components/feed/FlashcardFeedCard';
            import GlobalFlashcardReview from './src/components/GlobalFlashcardReview';
            import DrillModal from './src/components/drills/DrillModal';
            import MasteryGateModal from './src/components/MasteryGateModal';
            import InlineQuestion from './src/components/feed/InlineQuestion';
            import { ExplainBack } from './src/components/feed/LessonPrompts';
            import FeedView from './src/components/feed/FeedView';
            import { CourseMockScreen } from './src/components/mockExam/CourseMock';
            import AssistantDrawer from './src/components/AssistantDrawer';
            import { canReloadNow } from './src/utils/freshness';
            import * as reach from './src/utils/serverReach';
            window.__gate = { React, act, createRoot, MemoryRouter, useStore, canReloadNow, reach, M: {
                QuestionCard, LessonCard, FlashcardFeedCard, GlobalFlashcardReview, DrillModal, MasteryGateModal,
                InlineQuestion, ExplainBack, FeedView, CourseMockScreen, AssistantDrawer } };`,
        resolveDir: ROOT, loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
    loader: { '.css': 'empty', '.svg': 'dataurl', '.woff2': 'empty', '.woff': 'empty', '.ttf': 'empty', '.png': 'empty' },
    // --root may name a bare copy of src/ with no packages of its own.
    nodePaths: [join(repo, 'node_modules')],
})).outputFiles[0].text;

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const gone = () => { throw new TypeError('Failed to fetch'); };

/**
 * A fresh page. `net.mode`: 'up' (the server answers: `net.routes[path]`, else
 * {}) or 'gone' (every request rejects as Chrome does). `net.log` holds every
 * request with its method and parsed body. `storage` seeds localStorage, as a
 * reload of the same browser would find it.
 */
function page({ storage = {}, routes = {}, mode = 'up' } = {}) {
    const d = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = d.window;
    for (const [k, v] of Object.entries(storage)) w.localStorage.setItem(k, v);
    w.matchMedia = (q) => ({ matches: q === '(pointer: fine)', media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
    w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
    w.IntersectionObserver = class { observe() { } unobserve() { } disconnect() { } takeRecords() { return []; } };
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
        net.log.push({ path, method: (init.method || 'GET').toUpperCase(), body });
        if (net.mode === 'gone') gone();
        const route = net.routes[path];
        if (route) return route(init, body);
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
    return { w, g, h, net, wait, mount, goAway, comeBack, toasts, sent, close, storageCopy, buttons, click, typeInto };
}

// Our own words for the states.
const KEPT = /not saved yet/i;
const LINE = /can'?t reach .*computer/i;
const UNCHECKED = /can'?t be checked|wasn'?t checked|weren'?t checked|not checked yet/i;
const RATE_LATER = /rate this card once your computer can be reached/i;

const MCQ = (i = 0) => ({ type: 'multiple_choice', question: `What is two and two (${i})?`, options: ['3', '4', '5', '6'], correct_answer: '4', explanation: 'Two and two.', quizId: 7, index: i, uuid: `a000000${i}-0000-4000-8000-000000000000` });
const COMMON = { nodeId: 5, nodeTitle: 'Word order', projectId: 1, projectName: 'Dutch', projectColor: '#3b82f6' };
const QCARD = { ...COMMON, key: 'question:11', kind: 'question', feedItemId: 11, source: 'generated', question: MCQ(0) };
const LCARD = { ...COMMON, key: 'lesson:12', kind: 'lesson', feedItemId: 12, partIndex: 1, partCount: 1, partTitle: 'Inversion', markdown: 'After a fronted time phrase the verb comes second.', degraded: false, source: 'generated' };
const CONSUME = '/api/feed/consume';
const STATS = { itemsDoneToday: 1, cardsReviewedToday: 0, newCardsIntroducedToday: 0 };

/** A feed card as the stream mounts it: `done` from the store. */
function feedCard(p, Card, card) {
    return function FeedCard() {
        const done = p.g.useStore(s => !!s.feedDone[card.key]);
        return p.h(Card, { card, done, onDone() { }, inChapter: true });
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
    const first = p.sent(CONSUME)[0];
    check('fixture: the answer was sent once, with an attempt id', !!first?.body?.attemptId, JSON.stringify(p.net.log.map(r => r.path)));
    check('the card says the answer is not saved yet', KEPT.test(c.host.textContent), c.host.textContent.slice(0, 200));
    check('...and no toast for it (the line already says why)', p.toasts().length === 0, p.toasts().join(' | '));
    // Away and back: the card is mounted again from nothing.
    c.done();
    const again = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    check('mounted again, the card still shows the answer as not saved yet', KEPT.test(again.host.textContent), again.host.textContent.slice(0, 200));
    const beforeBack = p.storageCopy();
    await p.comeBack();
    const resent = p.sent(CONSUME).slice(1);
    check('the computer answers again: the answer is sent by itself, with the same attempt id',
        resent.length === 1 && resent[0].body?.attemptId === first?.body?.attemptId && resent[0].body?.key === QCARD.key,
        resent.map(r => r.body?.attemptId).join(', ') || 'nothing sent');
    check('...and the card no longer says it is not saved', !KEPT.test(again.host.textContent), again.host.textContent.slice(0, 200));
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
            boot.length === 1 && boot[0].body?.attemptId === first?.body?.attemptId, boot.map(b => b.body?.attemptId).join(', ') || 'nothing sent');
        const after = r.storageCopy();
        r.close();
        const r2 = page({ storage: after, routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
        await r2.wait(300);
        check('...and the start after that sends nothing again', r2.sent(CONSUME).length === 0, `${r2.sent(CONSUME).length} sent`);
        r2.close();
    }
}
{
    // Control: the server is there and refuses the save. It says so, and the
    // card opens again to be sent again; nothing is kept.
    const p = page({ routes: { [CONSUME]: () => json({ error: 'database is locked' }, 500) } });
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    await p.click(p.buttons(c.host, '4')[0]);
    await p.wait(300);
    check('control: a save the server refuses toasts, offers Continue, and says nothing about later',
        p.toasts().includes('Failed to save your progress') && p.buttons(c.host, 'Continue').length === 1 && !KEPT.test(c.host.textContent),
        `${p.toasts().join(' | ')} :: ${c.host.textContent.slice(0, 160)}`);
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
    const first = p.sent(CONSUME)[0];
    check('fixture: "Got it" sent the read once', !!first?.body?.attemptId, p.net.log.map(r => r.path).join(' '));
    check('the part says it is not saved yet', KEPT.test(c.host.textContent), c.host.textContent.slice(-200));
    check('...with no toast', p.toasts().length === 0, p.toasts().join(' | '));
    await p.comeBack();
    const resent = p.sent(CONSUME).slice(1);
    check('the computer answers again: the read is sent by itself, same attempt id',
        resent.length === 1 && resent[0].body?.attemptId === first?.body?.attemptId, resent.map(r => r.body?.attemptId).join(', ') || 'nothing sent');
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- sending what was kept ---');
const KEPT_KEY = 'terramentor.keptAnswers';
const keptFeed = (id, key) => ({ kind: 'feed', id, key, payload: { key, kind: 'question', feedItemId: 21, nodeId: 5, result: { correct: true }, attemptId: id } });
const keptList = (p) => JSON.parse(p.w.localStorage.getItem(KEPT_KEY) || '[]');
{
    // The first kept answer fails on the server (its topic deleted on the
    // computer meanwhile, say); the one behind it still goes.
    const storage = { [KEPT_KEY]: JSON.stringify([keptFeed('stuck1', 'question:21'), keptFeed('fine1', 'question:22')]) };
    const p = page({ storage, routes: { [CONSUME]: (_, body) => (body?.key === 'question:21' ? json({ error: 'FOREIGN KEY constraint failed' }, 500) : json({ ok: true, stats: STATS })) } });
    await p.wait(300);
    const left = keptList(p);
    check('an answer the server fails to write does not hold up the ones kept after it',
        p.sent(CONSUME).some(r => r.body?.attemptId === 'fine1') && left.length === 1 && left[0].id === 'stuck1',
        `sent ${p.sent(CONSUME).map(r => r.body?.attemptId).join(',')}; left ${left.map(a => a.id).join(',')}`);
    check('...and no toast yet: it is tried again later', p.toasts().length === 0, p.toasts().join(' | '));
    // A checkout without the sender fails the check below instead of stopping the run.
    for (let i = 0; i < 4; i++) await p.g.act(async () => { await p.g.useStore.getState().sendKeptAnswers?.(); });
    check('...but not forever: after five failed sends it is let go, and said', keptList(p).length === 0 && p.toasts().includes('Failed to save your progress'),
        `${keptList(p).length} left; ${p.toasts().join(' | ')}`);
    p.close();
}
{
    const storage = { [KEPT_KEY]: JSON.stringify([keptFeed('gone1', 'question:23')]) };
    const p = page({ storage, routes: { [CONSUME]: () => json({ error: 'Card not found' }, 404) } });
    await p.wait(300);
    check('a kept answer the server refuses for good (its card is gone) is let go at once, and said',
        keptList(p).length === 0 && p.toasts().includes('Failed to save your progress'), `${keptList(p).length} left; ${p.toasts().join(' | ')}`);
    p.close();
}
{
    // The app is locked (it asks for its password first): every send gets a
    // 401 until the learner unlocks it, however many starts that takes.
    const storage = { [KEPT_KEY]: JSON.stringify([keptFeed('locked1', 'question:24')]) };
    const p = page({ storage, routes: { [CONSUME]: () => json({ error: 'Sign in first', authRequired: true }, 401) } });
    await p.wait(300);
    for (let i = 0; i < 6; i++) await p.g.act(async () => { await p.g.useStore.getState().sendKeptAnswers?.(); });
    const left = keptList(p);
    check('a locked app\'s refusal costs no try: after seven sends the answer is still kept, with no toast',
        p.sent(CONSUME).length >= 7 && left.length === 1 && !left[0].tries && p.toasts().length === 0,
        `${p.sent(CONSUME).length} sent; left ${JSON.stringify(left.map(a => [a.id, a.tries]))}; ${p.toasts().join(' | ')}`);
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
    // The start's send of a kept answer and a feed load run at once. The
    // stream was composed before the send landed, so it serves the card again.
    const race = async (status) => {
        let answerSend, answerFeed;
        const routes = {
            [CONSUME]: () => new Promise(r => { answerSend = () => r(status === 200 ? json({ ok: true, stats: STATS }) : json({ error: 'Card not found' }, status)); }),
            '/api/feed': () => new Promise(r => { answerFeed = () => r(json({ date: '2026-12-02', header: { stats: STATS }, items: [QCARD], exhausted: true })); }),
        };
        const p = page({ storage: { [KEPT_KEY]: JSON.stringify([keptFeed('race1', QCARD.key)]) }, routes });
        await p.wait(50);
        let loading;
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
    check('a kept answer refused for good while the feed loads leaves its card open, not done',
        refused.fired && !refused.done, JSON.stringify(refused));
    const saved = await race(200);
    check('control: one saved while the feed loads is done on the stream composed before it landed',
        saved.fired && saved.done, JSON.stringify(saved));
}

// ---------------------------------------------------------------------------
console.log('--- flashcards ---');
const FC = {
    id: 9, front: 'de fiets', back: 'the bicycle', project_id: 1, node_id: 5, project_name: 'Dutch', project_color: '#3b82f6', node_title: 'Words',
    ease_factor: 2.5, interval_days: 3, repetitions: 2, next_review: '2026-12-01T00:00:00.000Z', last_reviewed: '2026-11-28T00:00:00.000Z',
    stability: 3, difficulty: 5, state: 2, lapses: 0, media: null,
};
const FCARD = { key: 'flashcard:9', kind: 'flashcard', isNew: false, card: FC };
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
    check('computer gone: the feed card\'s ratings are greyed out', rates.length > 0 && rates.every(b => b.disabled), rates.map(b => b.disabled).join(','));
    check('...the reason under them', RATE_LATER.test(c.host.querySelector('[data-rate-later]')?.textContent ?? ''), c.host.textContent.slice(-200));
    for (const b of rates) await p.click(b);
    await p.wait(200);
    check('...pressing them sends nothing and toasts nothing', p.sent('/api/ai/flashcards/9', 'PUT').length === 0 && p.toasts().length === 0,
        `${p.sent('/api/ai/flashcards/9', 'PUT').length} sent; ${p.toasts().join(' | ')}`);
    await p.comeBack();
    check('...and they come back when the computer does', ratingButtons(c.host).every(b => !b.disabled));
    check('...the reason goes with it', !c.host.querySelector('[data-rate-later]'));
    p.close();
}
{
    // A rating write lost while the computer is there (a blip), then pressed
    // again: the same write goes, same review stamp, so the server can tell
    // a review that already landed from a second one.
    let calls = 0;
    const p = page({ routes: { '/api/ai/flashcards/9': () => { calls++; if (calls === 1) gone(); return json(FC); } } });
    const c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait();
    await p.click(c.host.querySelector('[data-card-plate]'));
    await p.wait();
    const good = () => ratingButtons(c.host).find(b => /Good/.test(b.textContent));
    await p.click(good());
    await p.wait(300);
    await p.click(good());
    await p.wait(300);
    const puts = p.sent('/api/ai/flashcards/9', 'PUT');
    check('a feed rating pressed again after a failed write resends the same review (same stamp)',
        puts.length === 2 && !!puts[0].body?.last_reviewed && puts[0].body.last_reviewed === puts[1].body?.last_reviewed,
        puts.map(r => r.body?.last_reviewed).join(' vs '));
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
    check('...its ratings are greyed out', rates.length === 4 && rates.every(b => b.disabled), rates.map(b => b.disabled).join(','));
    check('...the reason where the question stood', RATE_LATER.test(surface?.textContent ?? '') && !/How well did you know this/.test(surface?.textContent ?? ''), surface?.textContent.slice(-200));
    await p.g.act(async () => { p.w.document.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: '3', bubbles: true })); });
    await p.wait(200);
    check('...and a rating key sends nothing, toasts nothing', p.sent('/api/ai/flashcards/9', 'PUT').length === 0 && p.toasts().length === 0,
        `${p.sent('/api/ai/flashcards/9', 'PUT').length} sent; ${p.toasts().join(' | ')}`);
    p.close();
}
{
    // One card rated with the computer there; then it goes. Undo writes the
    // old schedule back, so it is greyed out like the ratings.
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
    await p.goAway();
    check('computer gone: Undo is greyed out too', !!undo()?.disabled, `disabled=${undo()?.disabled}`);
    const before = p.sent('/api/ai/flashcards/9', 'PUT').length;
    await p.click(undo());
    await p.wait(200);
    check('...and pressing it sends nothing, toasts nothing', p.sent('/api/ai/flashcards/9', 'PUT').length === before && p.toasts().length === 0,
        `${p.sent('/api/ai/flashcards/9', 'PUT').length - before} sent; ${p.toasts().join(' | ')}`);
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
    const first = p.sent(DRILL)[0];
    check('fixture: the round finished and its save was sent once', !!first, `${p.net.log.map(r => r.path).join(' ')} :: ${m.host.textContent.slice(0, 200)}`);
    await p.comeBack();
    const resent = p.sent(DRILL).slice(1);
    check('a round whose save got no answer is sent again once the computer answers',
        resent.length === 1 && resent[0].body?.score === 2 && resent[0].body?.total === 2, resent.map(r => JSON.stringify(r.body)).join(' | ') || 'nothing sent');
    check('...with one id for the round, the same both times, so it is written once',
        !!first?.body?.attemptId && resent[0]?.body?.attemptId === first.body.attemptId, `${first?.body?.attemptId} vs ${resent[0]?.body?.attemptId}`);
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
        posts.length === 2 && !!posts[0].body?.attemptId && posts[1].body?.attemptId === posts[0].body.attemptId && keptList(p).length === 0,
        `${posts.map(r => r.body?.attemptId).join(' vs ')}; ${keptList(p).length} kept`);
    p.close();
}

{
    // The sign-in ran out while the round was played. It waits for the unlock
    // with its id, and is not sent again into the same refusal.
    const p = page({ routes: { [DRILL]: () => json({ error: 'Sign in first', authRequired: true }, 401) } });
    const m = p.mount(p.h(p.g.M.DrillModal, { spec: SPEC, onClose() { } }));
    await p.wait();
    await playRound(p, m.host);
    await p.wait(300);
    const posts = p.sent(DRILL);
    check('a round refused because the sign-in ran out is kept with its id, and not sent again at once',
        posts.length === 1 && keptList(p).length === 1 && keptList(p)[0].id === posts[0].body?.attemptId,
        `${posts.length} sent; ${JSON.stringify(keptList(p))}`);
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
