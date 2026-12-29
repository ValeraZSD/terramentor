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
 *   It says so under the verdict, and the same question handed down as a new
 *   object keeps the press;
 * - the mastery check leaves a helped answer out of the score and of the
 *   sitting it sends, and says so; with too few answered without Explain it
 *   sends nothing and says why; a press while a sent sitting waits for its
 *   reply changes nothing in the resend;
 * - a card (the review session's, the feed's) is a region unanswered until
 *   its back is shown, and a press that ends a selection on it, or only lets
 *   one go, does not turn it, while a tap does.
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
            import { useItemReports } from './src/utils/itemReportStore';
            import QuestionCard from './src/components/feed/QuestionCard';
            import GlobalFlashcardReview from './src/components/GlobalFlashcardReview';
            import MasteryGateModal from './src/components/MasteryGateModal';
            import FlashcardFeedCard from './src/components/feed/FlashcardFeedCard';
            window.__gate = { React, act, createRoot, MemoryRouter, useStore, useItemReports, M: { QuestionCard, GlobalFlashcardReview, MasteryGateModal, FlashcardFeedCard } };`,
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
        if (route) {
            const res = await route(init, body);
            // The server's word on an answer (server/answerTime.js).
            if (new Headers(init.headers ?? {}).has('X-Answer')) res.headers.set('X-Answer-Outcome', res.ok ? 'recorded' : 'open');
            return res;
        }
        if (path === '/api/build') return json({ buildId: 'gate', answerTimes: 2 });
        // The course list is asked for again when the computer answers after being gone.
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
const HELPED_LINE = 'You used Explain before answering, so this answer does not count toward your progress.';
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
    check('...with a line saying the answer does not count', helped.host.textContent.includes(HELPED_LINE), helped.host.textContent.slice(-300));
    const line = [...helped.host.querySelectorAll('p')].find(el => el.textContent === HELPED_LINE);
    check('...right under the verdict, before the explanation', /Correct/.test(line?.previousElementSibling?.textContent ?? '') && /Two and two/.test(line?.nextElementSibling?.textContent ?? ''),
        `${line?.previousElementSibling?.textContent} | ${line?.nextElementSibling?.textContent}`);
    check('...which an answer with no Explain does not have', !plain.host.textContent.includes(HELPED_LINE));
    check('...once answered, the question is no longer unanswered', !helped.host.querySelector('[data-explain-unanswered]'));
    // A missed question asked again (server/reask.js) is this same card.
    const again = { ...COMMON, key: 'reask-40', kind: 'reask', feedItemId: 40, question: MCQ(3) };
    const second2 = p.mount(p.h(p.g.M.QuestionCard, { card: again, done: true, onDone() { } }));
    await p.wait();
    check('a missed question asked again says so', second2.host.textContent.includes('You didn\'t get this right earlier. Here it is, asked another way.')
        && second2.host.textContent.includes('Second try'), second2.host.textContent.slice(0, 200));
    check('...answered before this mount, with no verdict to show, it is ticked', !!second2.host.querySelector('[aria-label="Completed"]'));
    const ticked = p.mount(p.h(p.g.M.QuestionCard, { card: { ...QCARD(4), key: 'q-ticked' }, done: true, onDone() { } }));
    await p.wait();
    check('control: an ordinary answered card has its tick', !!ticked.host.querySelector('[aria-label="Completed"]'), ticked.host.innerHTML.slice(0, 300));
    await p.click(p.buttons(second2.host, '4')[0]);
    await p.wait(300);
    check('...answered here, the verdict speaks alone: a tick would read as "passed" over a second miss', !second2.host.querySelector('[aria-label="Completed"]'));
    const third = p.sent(CONSUME)[2]?.body;
    check('...and its answer names its row, which the server needs', third?.kind === 'reask' && third.feedItemId === 40 && third.result?.correct === true, JSON.stringify(third));
    // Reported from its own flag, Undo takes the focus: only a flag that stays mounted can hand it over.
    const fourth = p.mount(p.h(p.g.M.QuestionCard, { card: { ...again, key: 'reask-41', feedItemId: 41 }, done: false, onDone() { } }));
    await p.wait();
    const holder = p.buttons(fourth.host, 'This is wrong')[0]?.parentElement;
    const flagged = Object.keys(p.g.useItemReports.getState().written).concat(p.net.log.flatMap(r => r.body?.refs ?? [])).find(r => /41/.test(r));
    await p.g.act(async () => p.g.useItemReports.setState(st => ({ byRef: { ...st.byRef, [flagged]: { id: 1, ref: flagged, reason: 'wrong', status: 'open' } } })));
    await p.wait();
    check('reported, it is no try any more and offers Undo', !fourth.host.textContent.includes('Second try') && p.buttons(fourth.host, 'Undo').length === 1, `${flagged} ${fourth.host.textContent.slice(0, 200)}`);
    check('...in the very place the flag stood, so Undo can take the focus', !!holder && holder.isConnected && holder.contains(p.buttons(fourth.host, 'Undo')[0] ?? null));
    p.close();
}
{
    // The same question handed down anew while it is on screen (a feed
    // reload, a repaired drawing): the press before still counts.
    const p = page({ routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
    let swap = null;
    const card = QCARD(2);
    function Swapping() {
        const [c, setC] = p.g.React.useState(card);
        swap = () => setC(was => ({ ...was, question: { ...was.question } }));
        const done = p.g.useStore(s => !!s.feedDone[c.key]);
        return p.h(p.g.M.QuestionCard, { card: c, done, onDone() { }, inChapter: true });
    }
    const m = p.mount(p.h(Swapping));
    await p.wait();
    const region = m.host.querySelector('[data-explain-unanswered]');
    check('an unanswered feed question tells Explain its answer will not count', !!region?.hasAttribute('data-explain-uncounted'), region?.outerHTML.slice(0, 200));
    await p.pressExplainIn(m.host);
    await p.g.act(async () => { swap(); });
    await p.wait();
    await p.click(p.buttons(m.host, '4')[0]);
    await p.wait(300);
    const sentNow = p.sent(CONSUME)[0];
    check('a new object for the same question keeps the press: the answer still goes up `helped`',
        sentNow?.body?.result?.helped === true, JSON.stringify(sentNow?.body?.result));
    p.close();
}
{
    // Left and come back to (another page, then the feed again): a new
    // component for the same question, whose answer still came after the help.
    const p = page({ routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
    const card = QCARD(3);
    const before = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, card)));
    await p.wait();
    await p.pressExplainIn(before.host);
    before.done();
    const after = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, card)));
    await p.wait();
    await p.click(p.buttons(after.host, '4')[0]);
    await p.wait(300);
    const s = p.sent(CONSUME)[0];
    check('a card left and come back to keeps the press: the answer still goes up `helped`', s?.body?.result?.helped === true, JSON.stringify(s?.body?.result));
    p.close();
}
{
    // A generated question has no uuid, and a repaired drawing rewrites the
    // code inside its fence in the stem: still the same question.
    const p = page({ routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
    const stem = (code) => `Which line prints four?\n\n\`\`\`python\n${code}\n\`\`\``;
    const { uuid: _, ...bare } = MCQ(4);
    const card = { ...QCARD(4), question: { ...bare, question: stem('print(2 + 2') } };
    let repair = null;
    function Repairing() {
        const [c, setC] = p.g.React.useState(card);
        repair = () => setC(was => ({ ...was, question: { ...was.question, question: stem('print(2 + 2)') } }));
        const done = p.g.useStore(s => !!s.feedDone[c.key]);
        return p.h(p.g.M.QuestionCard, { card: c, done, onDone() { }, inChapter: true });
    }
    const m = p.mount(p.h(Repairing));
    await p.wait();
    await p.pressExplainIn(m.host);
    await p.g.act(async () => { repair(); });
    await p.wait();
    await p.click(p.buttons(m.host, '4')[0]);
    await p.wait(300);
    const s = p.sent(CONSUME)[0];
    check('a question with no uuid whose drawing was repaired keeps the press: the answer still goes up `helped`',
        s?.body?.result?.helped === true, JSON.stringify(s?.body?.result));
    // Asked again later (a recall, another card): the help was for the answer already given.
    const again = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, { ...card, key: 'question:99', feedItemId: 99 })));
    await p.wait();
    await p.click(p.buttons(again.host, '4')[0]);
    await p.wait(300);
    const s2 = p.sent(CONSUME)[1];
    check('...and the same question asked again later, with no press, goes up as evidence',
        !!s2 && !('helped' in (s2.body?.result ?? {})), JSON.stringify(s2?.body?.result));
    p.close();
}
{
    // A typed answer is being checked: it went up before any press now, so
    // it counts, and the panel is not told it will not.
    let release = null;
    const p = page({ routes: {
        [CONSUME]: () => json({ ok: true, stats: STATS }),
        '/api/ai/check-answer': () => new Promise(r => { release = () => r(json({ correct: true, explanation: 'Two pairs.' })); }),
    } });
    const { options: _o, ...open } = MCQ(5);
    const m = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, { ...QCARD(5), question: { ...open, type: 'short_answer', correct_answer: 'Two pairs make four.' } })));
    await p.wait();
    const box = m.host.querySelector('textarea, input');
    const proto = box?.tagName === 'TEXTAREA' ? p.w.HTMLTextAreaElement.prototype : p.w.HTMLInputElement.prototype;
    await p.g.act(async () => {
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(box, 'Two pairs');
        box.dispatchEvent(new p.w.Event('input', { bubbles: true }));
    });
    await p.click(p.buttons(m.host, 'Check answer')[0]);
    await p.wait();
    const region = m.host.querySelector('[data-explain-unanswered]');
    check('fixture: a typed answer is being checked', typeof release === 'function', String(m.host.textContent).slice(0, 200));
    check('while an answer is being checked the question does not say it will not count', !!region && !region.hasAttribute('data-explain-uncounted'), region?.outerHTML.slice(0, 200));
    await p.pressExplainIn(m.host);
    await p.g.act(async () => { release?.(); });
    await p.wait(300);
    const s = p.sent(CONSUME)[0];
    check('...and a press then leaves that answer evidence: it went up before the help',
        !!s && s.body?.result?.correct === true && !('helped' in (s.body?.result ?? {})), JSON.stringify(s?.body?.result));
    p.close();
}
{
    // Two cards with no uuid whose stems differ only inside the code fence,
    // with the same options and answer: a press on one is not a press on the other.
    const p = page({ routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
    const stem = (code) => `Which line prints four?\n\n\`\`\`python\n${code}\n\`\`\``;
    const { uuid: _, ...bare } = MCQ(6);
    const one = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, { ...QCARD(6), key: 'question:61', feedItemId: 61, question: { ...bare, question: stem('print(4)') } })));
    const two = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, { ...QCARD(6), key: 'question:62', feedItemId: 62, question: { ...bare, question: stem('print(2 * 2)') } })));
    await p.wait();
    await p.pressExplainIn(one.host);
    await p.click(p.buttons(two.host, '4')[0]);
    await p.wait(300);
    const s2 = p.sent(CONSUME)[0];
    check('Explain on one card leaves another with the same words outside its code unhelped',
        !!s2 && s2.body?.feedItemId === 62 && !('helped' in (s2.body?.result ?? {})), JSON.stringify(s2?.body));
    await p.click(p.buttons(one.host, '4')[0]);
    await p.wait(300);
    const s1 = p.sent(CONSUME)[1];
    check('...while the card it was pressed on still goes up `helped`',
        !!s1 && s1.body?.feedItemId === 61 && s1.body?.result?.helped === true, JSON.stringify(s1?.body));
    p.close();
}
{
    // A saved bank question's card key is its place in the bank, and a report
    // takes a question out of the bank: the next question then takes that key.
    // The press stays with the question (its uuid), not with the place.
    const p = page({ routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
    const bank = (i, key) => ({ ...COMMON, key, kind: 'question', feedItemId: null, source: 'saved', question: MCQ(i) });
    const before = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, bank(7, 'savedq-7-1'))));
    await p.wait();
    await p.pressExplainIn(before.host);
    before.done();
    const moved = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, bank(8, 'savedq-7-1'))));
    await p.wait();
    await p.click(p.buttons(moved.host, '4')[0]);
    await p.wait(300);
    const other = p.sent(CONSUME)[0];
    check('a bank question that moved into the place of one Explain was pressed on goes up as evidence',
        other?.body?.key === 'savedq-7-1' && other.body.uuid === MCQ(8).uuid && !('helped' in (other.body?.result ?? {})), JSON.stringify(other?.body));
    const back = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, bank(7, 'savedq-7-0'))));
    await p.wait();
    await p.click(p.buttons(back.host, '4')[0]);
    await p.wait(300);
    const pressed = p.sent(CONSUME)[1];
    check('...while the question pressed on, now one place up, still goes up `helped`',
        pressed?.body?.key === 'savedq-7-0' && pressed.body.result?.helped === true, JSON.stringify(pressed?.body));
    const later = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, bank(7, 'savedq-9-0'))));
    await p.wait();
    await p.click(p.buttons(later.host, '4')[0]);
    await p.wait(300);
    const recall = p.sent(CONSUME)[2];
    check('...and asked again later on another card, with no press, it goes up as evidence',
        recall?.body?.key === 'savedq-9-0' && !('helped' in (recall.body?.result ?? {})), JSON.stringify(recall?.body));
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
{
    // A sitting handed in that got no reply waits on this device with its
    // answers locked as given, and is sent by itself, as it went. Explain
    // pressed now comes after that sitting: the panel does not say the answer
    // will not count, and what is sent is the sitting as it was given.
    const questions = [0, 1, 2, 3].map(MCQ);
    let there = false;
    const p = page({ routes: {
        '/api/nodes/3/mastery-check/draw': () => json({ size: 4, bankSize: 4, unverified: 0, minQuestions: 3, status: 'in_progress', questions }),
        [CHECK]: () => {
            if (!there) throw new p.w.TypeError('Failed to fetch');
            return json({ passed: true, pass_threshold: 0.8, completed: false });
        },
    } });
    const m = p.mount(p.h(p.g.M.MasteryGateModal, { isOpen: true, nodeId: 3, nodeTitle: 'Word order', projectId: 1, onClose() { }, onPassed() { } }));
    await p.wait(300);
    const body = p.w.document.body;
    for (let i = 0; i < 4; i++) {
        await p.click(p.buttons(body, '4')[0]);
        if (i < 3) await p.click(p.buttons(body, 'Next')[0]);
    }
    const before = body.querySelector('[data-explain-unanswered]');
    check('control: a question of the check not sent yet tells Explain its answer will not count', !!before?.hasAttribute('data-explain-uncounted'), before?.outerHTML.slice(0, 200));
    await p.click(p.buttons(body, 'Submit mastery check')[0]);
    await p.wait(400);
    const waiting = body.querySelector('[data-explain-unanswered]');
    check('fixture: the check got no reply, and waits', p.sent(CHECK).length > 0 && !!waiting && /saved on this device/i.test(body.textContent), `${p.sent(CHECK).length} calls :: ${body.textContent.slice(-300)}`);
    check('...while it waits, Explain is not told the answer will not count', !!waiting && !waiting.hasAttribute('data-explain-uncounted'), waiting?.outerHTML.slice(0, 200));
    await p.pressExplainIn(body);
    there = true;
    await p.g.act(async () => { p.w.dispatchEvent(new p.w.Event('online')); });
    await p.wait(500);
    const sent = p.sent(CHECK).map(r => r.body);
    check('Explain pressed while it waits: every send is the same sitting, same attempt, all four answers',
        sent.length > 1 && new Set(sent.map(b => b?.attemptId)).size === 1 && sent.every(b => b?.review?.length === 4 && b.score === 4),
        JSON.stringify(sent.map(b => [b?.attemptId, b?.review?.length, b?.score])));
    check('...the result comes by itself, and leaves no answer out for Explain', /Mastery check passed/.test(body.textContent) && !/after you used Explain/.test(body.textContent), body.textContent.slice(-300));
    m.done(); p.close();
}

// ---------------------------------------------------------------------------
const FC = {
    id: 9, front: 'de fiets', back: 'the bicycle', project_id: 1, node_id: 5, project_name: 'Dutch', project_color: '#3b82f6', node_title: 'Words',
    ease_factor: 2.5, interval_days: 3, repetitions: 2, next_review: '2026-12-01T00:00:00.000Z', last_reviewed: '2026-11-28T00:00:00.000Z',
    stability: 3, difficulty: 5, state: 2, lapses: 0, media: null,
};
/**
 * A card that a tap turns: a press that ends with its words selected does not
 * turn it, nor the next press, which only lets that selection go (a mouse
 * clears it on the press, so by the click nothing reads as selected); a
 * plain tap does.
 */
async function tapCases(p, plate, where) {
    const doc = p.w.document;
    const region = plate?.querySelector('[data-explain-node]');
    check(`${where}: the card is a region of its topic, unanswered before the flip, its words explainable`,
        region?.getAttribute('data-explain-node') === '5' && region.getAttribute('data-explain-kind') === 'card' && region.hasAttribute('data-explain-unanswered') && region.hasAttribute('data-explainable'),
        region?.outerHTML.slice(0, 200) ?? 'no region');
    check('...and its text can be selected', !/\bselect-none\b/.test(plate?.className ?? ''), plate?.className);
    const flipped = () => /the bicycle/.test(plate?.textContent ?? '');
    const word = [...plate.querySelectorAll('*')].find(el => el.childNodes.length === 1 && el.firstChild.nodeType === 3 && /de fiets/.test(el.textContent))?.firstChild;
    const press = (x) => new p.w.MouseEvent('pointerdown', { bubbles: true, clientX: x, clientY: 10 });
    const click = (x) => new p.w.MouseEvent('click', { bubbles: true, clientX: x, clientY: 10 });
    await p.g.act(async () => {
        plate.dispatchEvent(press(10));
        const r = doc.createRange(); r.setStart(word, 0); r.setEnd(word, 2);
        p.w.getSelection().removeAllRanges(); p.w.getSelection().addRange(r);
        plate.dispatchEvent(click(60));
    });
    await p.wait();
    check('a press that selects words on the card does not turn it', !!word && !flipped(), plate?.textContent.slice(0, 120));
    await p.g.act(async () => {
        plate.dispatchEvent(press(20));
        p.w.getSelection().removeAllRanges();
        plate.dispatchEvent(click(20));
    });
    await p.wait();
    check('...nor the press that only lets the selection go', !flipped(), plate?.textContent.slice(0, 120));
    await p.g.act(async () => {
        plate.dispatchEvent(press(20));
        plate.dispatchEvent(click(20));
    });
    await p.wait();
    check('...while a plain tap turns it, and then it is no longer unanswered',
        flipped() && !plate.querySelector('[data-explain-unanswered]'), plate?.textContent.slice(0, 120));
}

console.log('--- the review session ---');
{
    const p = page({ routes: { '/api/ai/flashcards/9': () => json(FC) } });
    p.mount(p.h(p.g.M.GlobalFlashcardReview, { fetchCards: async () => [FC], onClose() { } }));
    await p.wait(300);
    await tapCases(p, p.w.document.querySelector('[data-review-card]'), 'review session');
    p.close();
}

console.log('--- a card in the feed ---');
{
    const p = page();
    p.mount(p.h(p.g.M.FlashcardFeedCard, { card: { key: 'flashcard:9', kind: 'flashcard', card: FC, isNew: false }, done: false, onDone() { } }));
    await p.wait(300);
    await tapCases(p, p.w.document.querySelector('[data-card-plate]'), 'feed');
    p.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
// Exit once stdout has drained: on Windows a pipe is written asynchronously,
// and an exit straight away can drop the whole report.
process.exitCode = fail ? 1 : 0;
process.stdout.write('', () => process.exit());
