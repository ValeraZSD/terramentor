#!/usr/bin/env node
/**
 * tools/explain-helped-gates.mjs — Explain pressed on a question before it is
 * answered: the answer is marked as usual, and is no evidence.
 *
 *   node tools/explain-helped-gates.mjs [--root DIR]
 *
 * Explain on selected text (`SelectionExplain`) is offered on a question
 * before its answer too, on the selected words alone. The press sends
 * `explainhelp` on the question's region (`explainRegion` with `unanswered`),
 * and the screen that records the answer hears it (`useExplainHelp`):
 *
 * - a feed question sends its answer up `helped` (the server then writes no
 *   evidence: tools/select-explain-gates.mjs §3b); one with no Explain does not;
 * - the mastery check leaves a helped answer out of the score and of the
 *   sitting it sends, and says so; with too few answered without Explain it
 *   sends nothing and says why;
 * - the review session's card is a region unanswered until its back is shown,
 *   and a press that ends a selection on it does not turn it, while a tap does.
 *
 * Each case mounts the real components with the real store, `api.ts` and i18n
 * in a jsdom page of its own; only `fetch` is replaced. The press itself is
 * the event `SelectionExplain` sends; that it sends it is asserted in
 * select-explain-gates.mjs §4.
 *
 * --root runs the same cases against another checkout's sources.
 */
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const ROOT = resolve(argOf('--root') || repo);

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || !detail ? '' : `  (${detail})`}`);
};

const bundle = (await esbuild.build({
    stdin: {
        contents: `
            import * as React from 'react';
            import { act } from 'react';
            import { createRoot } from 'react-dom/client';
            import { MemoryRouter } from 'react-router-dom';
            import { useStore } from './src/store';
            import QuestionCard from './src/components/feed/QuestionCard';
            import GlobalFlashcardReview from './src/components/GlobalFlashcardReview';
            import MasteryGateModal from './src/components/MasteryGateModal';
            window.__gate = { React, act, createRoot, MemoryRouter, useStore, M: { QuestionCard, GlobalFlashcardReview, MasteryGateModal } };`,
        resolveDir: ROOT, loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
    loader: { '.css': 'empty', '.svg': 'dataurl', '.woff2': 'empty', '.woff': 'empty', '.ttf': 'empty', '.png': 'empty' },
    nodePaths: [join(repo, 'node_modules')],
})).outputFiles[0].text;

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** A fresh page; `routes[path]` answers, anything else gets {}. `net.log` holds every request. */
function page({ routes = {} } = {}) {
    const d = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = d.window;
    w.matchMedia = (q) => ({ matches: q === '(pointer: fine)', media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
    w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
    w.IntersectionObserver = class { observe() { } unobserve() { } disconnect() { } takeRecords() { return []; } };
    w.scrollTo = () => { };
    w.HTMLElement.prototype.scrollIntoView = function () { };
    w.HTMLElement.prototype.scrollBy = function () { };
    w.HTMLElement.prototype.scrollTo = function () { };
    w.Range.prototype.getClientRects = function () { return []; };
    w.Range.prototype.getBoundingClientRect = function () { return { x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0 }; };
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    const net = { routes, log: [] };
    w.fetch = async (url, init = {}) => {
        const path = new URL(String(typeof url === 'string' ? url : url.url), 'http://localhost/').pathname;
        let body = null;
        try { body = init.body ? JSON.parse(init.body) : null; } catch { body = init.body; }
        net.log.push({ path, method: (init.method || 'GET').toUpperCase(), body });
        const route = net.routes[path];
        if (route) return route(init, body);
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
    const sent = (path, method = 'POST') => net.log.filter(r => r.path === path && r.method === method);
    const close = () => { for (const r of roots) { try { r.done(); } catch { /* already gone */ } } w.close(); };
    const buttons = (host, label) => [...host.querySelectorAll('button')].filter(b => b.textContent.trim() === label || b.getAttribute('aria-label') === label);
    const click = async (el) => { await g.act(async () => { el?.click(); }); };
    /** What `SelectionExplain` does on a press in an unanswered region. */
    const pressExplainIn = async (scope) => {
        const region = scope.querySelector('[data-explain-unanswered]');
        await g.act(async () => { region?.dispatchEvent(new w.CustomEvent('explainhelp', { bubbles: true })); });
        return !!region;
    };
    return { w, g, h, net, wait, mount, sent, close, buttons, click, pressExplainIn };
}

const MCQ = (i = 0) => ({ type: 'multiple_choice', question: `What is two and two (${i})?`, options: ['3', '4', '5', '6'], correct_answer: '4', explanation: 'Two and two.', quizId: 7, index: i, uuid: `a000000${i}-0000-4000-8000-000000000000` });
const COMMON = { nodeId: 5, nodeTitle: 'Word order', projectId: 1, projectName: 'Dutch', projectColor: '#3b82f6' };
const QCARD = (i) => ({ ...COMMON, key: `question:${11 + i}`, kind: 'question', feedItemId: 11 + i, source: 'generated', question: MCQ(i) });
const CONSUME = '/api/feed/consume';
const STATS = { itemsDoneToday: 1, cardsReviewedToday: 0, newCardsIntroducedToday: 0 };

function feedCard(p, Card, card) {
    return function FeedCard() {
        const done = p.g.useStore(s => !!s.feedDone[card.key]);
        return p.h(Card, { card, done, onDone() { }, inChapter: true });
    };
}

// ---------------------------------------------------------------------------
console.log('--- a feed question ---');
{
    const p = page({ routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
    const plain = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD(0))));
    await p.wait();
    await p.click(p.buttons(plain.host, '4')[0]);
    await p.wait(300);
    const first = p.sent(CONSUME)[0];
    check('control: an answer with no Explain goes up without `helped`', !!first && first.body?.result?.correct === true && !('helped' in (first.body?.result ?? {})),
        JSON.stringify(first?.body?.result));
    const helped = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD(1))));
    await p.wait();
    const found = await p.pressExplainIn(helped.host);
    check('fixture: the unanswered question is a region Explain can tell', found, helped.host.innerHTML.slice(0, 200));
    await p.click(p.buttons(helped.host, '4')[0]);
    await p.wait(300);
    const second = p.sent(CONSUME)[1];
    check('Explain pressed before the answer: the answer goes up `helped`, its verdict unchanged',
        second?.body?.result?.helped === true && second.body.result.correct === true, JSON.stringify(second?.body?.result));
    check('...and the verdict still shows', /Correct|Right|correct/i.test(helped.host.textContent), helped.host.textContent.slice(0, 200));
    check('...once answered, the question is no longer unanswered', !helped.host.querySelector('[data-explain-unanswered]'));
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- the mastery check ---');
const CHECK = '/api/projects/1/mastery/mastery-check';
async function sitting({ minQuestions, helpOn }) {
    const questions = [0, 1, 2, 3].map(MCQ);
    const p = page({ routes: {
        '/api/nodes/3/mastery-check/draw': () => json({ size: 4, bankSize: 4, unverified: 0, minQuestions, status: 'in_progress', questions }),
        [CHECK]: (_init, body) => json({ passed: body?.score >= 0.8, pass_threshold: 0.8, completed: false }),
    } });
    const m = p.mount(p.h(p.g.M.MasteryGateModal, { isOpen: true, nodeId: 3, nodeTitle: 'Word order', projectId: 1, onClose() { }, onPassed() { } }));
    await p.wait(300);
    const body = p.w.document.body;
    let told = 0;
    for (let i = 0; i < 4; i++) {
        if (helpOn.includes(i) && await p.pressExplainIn(body)) told++;
        await p.click(p.buttons(body, '4')[0]);
        if (i < 3) await p.click(p.buttons(body, 'Next')[0]);
    }
    await p.click(p.buttons(body, 'Submit mastery check')[0]);
    await p.wait(400);
    const out = { p, m, body, told, sent: p.sent(CHECK) };
    return out;
}
{
    const s = await sitting({ minQuestions: 3, helpOn: [1] });
    const sentBody = s.sent[0]?.body;
    check('fixture: Explain was pressed on question 2 of 4', s.told === 1);
    check('the sitting sent leaves the helped answer out: three answers scored, all right',
        s.sent.length === 1 && Array.isArray(sentBody?.review) && sentBody.review.length === 3 && sentBody.score === 3,
        JSON.stringify({ n: s.sent.length, review: sentBody?.review?.length, score: sentBody?.score }));
    check('...and the result says one answer came after Explain and is left out of the score',
        /1 answer came after you used Explain on its question, so it is left out of the score\./.test(s.body.textContent), s.body.textContent.slice(-500));
    s.m.done(); s.p.close();
}
{
    const s = await sitting({ minQuestions: 4, helpOn: [0] });
    check('too few answered without Explain: nothing is sent', s.told === 1 && s.sent.length === 0, `${s.sent.length} sent`);
    check('...and it says so, and how to get new questions',
        /You used Explain on 1 of these questions, and a mastery check needs at least 4 answered without it\. Nothing was recorded/.test(s.body.textContent),
        s.body.textContent.slice(-400));
    s.m.done(); s.p.close();
}
{
    const s = await sitting({ minQuestions: 3, helpOn: [] });
    check('control: with no Explain all four answers are sent and scored', s.sent.length === 1 && s.sent[0].body?.review?.length === 4,
        JSON.stringify(s.sent[0]?.body?.review?.length));
    s.m.done(); s.p.close();
}

// ---------------------------------------------------------------------------
console.log('--- the review session ---');
{
    const FC = {
        id: 9, front: 'de fiets', back: 'the bicycle', project_id: 1, node_id: 5, project_name: 'Dutch', project_color: '#3b82f6', node_title: 'Words',
        ease_factor: 2.5, interval_days: 3, repetitions: 2, next_review: '2026-12-01T00:00:00.000Z', last_reviewed: '2026-11-28T00:00:00.000Z',
        stability: 3, difficulty: 5, state: 2, lapses: 0, media: null,
    };
    const p = page({ routes: { '/api/ai/flashcards/9': () => json(FC) } });
    p.mount(p.h(p.g.M.GlobalFlashcardReview, { fetchCards: async () => [FC], onClose() { } }));
    await p.wait(300);
    const doc = p.w.document;
    const card = doc.querySelector('[data-review-card]');
    const region = card?.querySelector('[data-explain-node]');
    check('the card is a region of its topic, unanswered before the flip, its words explainable',
        region?.getAttribute('data-explain-node') === '5' && region.getAttribute('data-explain-kind') === 'card' && region.hasAttribute('data-explain-unanswered') && region.hasAttribute('data-explainable'),
        region?.outerHTML.slice(0, 200) ?? 'no region');
    check('...and its text can be selected', !/\bselect-none\b/.test(card?.className ?? ''), card?.className);
    const flipped = () => /the bicycle/.test(card?.textContent ?? '');
    // A drag that ends with the word selected: the click after it is no tap.
    const word = [...card.querySelectorAll('*')].find(el => el.childNodes.length === 1 && el.firstChild.nodeType === 3 && /de fiets/.test(el.textContent))?.firstChild;
    const press = (x) => new p.w.MouseEvent('pointerdown', { bubbles: true, clientX: x, clientY: 10 });
    await p.g.act(async () => {
        card.dispatchEvent(press(10));
        const r = doc.createRange(); r.setStart(word, 0); r.setEnd(word, 2);
        p.w.getSelection().removeAllRanges(); p.w.getSelection().addRange(r);
        card.dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, clientX: 60, clientY: 10 }));
    });
    await p.wait();
    check('a press that selects words on the card does not turn it', !!word && !flipped(), card?.textContent.slice(0, 120));
    // The next press lets that selection go: still no turn.
    await p.g.act(async () => {
        card.dispatchEvent(press(20));
        p.w.getSelection().removeAllRanges();
        card.dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, clientX: 20, clientY: 10 }));
    });
    await p.wait();
    check('...nor the press that only lets the selection go', !flipped(), card?.textContent.slice(0, 120));
    await p.g.act(async () => {
        card.dispatchEvent(press(20));
        card.dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, clientX: 20, clientY: 10 }));
    });
    await p.wait();
    check('...while a plain tap turns it, and then it is no longer unanswered',
        flipped() && !card.querySelector('[data-explain-unanswered]'), card?.textContent.slice(0, 120));
    p.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
// Exit once stdout has drained: on Windows a pipe is written asynchronously,
// and an exit straight away can drop the whole report.
process.exitCode = fail ? 1 : 0;
process.stdout.write('', () => process.exit());
