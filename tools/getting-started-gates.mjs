#!/usr/bin/env node
// getting-started-gates.mjs — every step of the first-run checklist can be
// done from the checklist, and the (?) mark that explains a term opens on a
// press, on a phone as with a mouse.
//
// WHY. The "Getting started" card on Today listed five steps, each a label and
// a sentence, with no button on any of them, folded to "Getting started 1 / 5"
// once a course existed. Four strangers shown it (10 Dec 2026: an impatient
// exam learner, a phone user on a train, a 72-year-old in Russian, a
// think-aloud first look) scored it 3, 4, 4 and 4 of 10 and said the same
// thing the owner did: "None of the five lines is a button or a link", "a
// to-do list I have to translate into actions myself". Nobody could find
// where a deadline is set or what a "mastery check" was, and none of the
// four would have opened the folded line.
//
// Held here, from the real components mounted in jsdom (store and api
// answered by stubs) and the real step-target helper:
//   1. `stepTargets`: the first unread lesson, the first unanswered question,
//      a topic's end card, the first course on Today without a deadline, and
//      the topic whose check can be opened when its end card is not on the
//      page yet; done cards, kept (read-only) lessons and dated courses are
//      never a target;
//   2. `ui/HelpMark`: a real button named for what it explains, closed at
//      rest; a press opens a panel holding the text, Escape closes it and
//      hands focus back, so does its own Close button, a second press on the
//      mark closes it; a video guide is a click-to-play, muted, captioned
//      clip with its length on the button, and with no guide there is no
//      video and no button for one;
//   3. the card: open with no press (no fold), every step not done has a
//      button that does it or goes to it (the deadline opens the course's
//      plan on Today, Go to the lesson / question / check hands the card's
//      key to the feed, a topic's end card not on the page opens the check
//      itself once a lesson is read, "Read a lesson first" under its label
//      before, never in the button column where it read as a dead button), a done step
//      has none, a step with no target on the page has none, the two terms a
//      label cannot explain carry a (?) mark and no other row does, the
//      count reads "1 of 5 done", a step done on the page ticks without a
//      reload, every step done or dismissed renders nothing, and a dismissal
//      offers Undo, which brings the card back and tells the server;
//
// The recheck (same four personas, same day, after the change) scored it 7,
// 7, 6 and 6.5; all four found "Take the check" before any lesson odd or
// frightening, three could not tell two "Show me" buttons apart, and two
// looked for a way to close the (?) panel. Those three are held here too.
//   4. the plan dialog is mounted once for the whole app (Layout), so Today
//      can open it, and its "Choose topics" offer goes to the course's
//      outline by address, which works from Today as from the course.
// Red on the pre-change tree: no helper, no HelpMark, a card with no buttons.
//
//   node tools/getting-started-gates.mjs

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : '');

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
for (const k of ['HTMLElement', 'HTMLVideoElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent', 'SVGSVGElement']) if (window[k]) globalThis[k] = window[k];
if (!globalThis.PointerEvent) globalThis.PointerEvent = window.MouseEvent;
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
globalThis.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
window.ResizeObserver = globalThis.ResizeObserver;
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } }));
globalThis.matchMedia = window.matchMedia;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const consoleError = console.error;
console.error = (...a) => { if (!/not wrapped in act/.test(String(a[0]))) consoleError(...a); };

const cacheDir = join(root, 'node_modules', '.cache');
mkdirSync(cacheDir, { recursive: true });
const scratch = mkdtempSync(join(cacheDir, 'getting-started-gates-'));
const out = join(scratch, 'bundle.cjs');

const stubs = {
    'react-i18next': `export const useTranslation = () => ({ t: (k, o) => k.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => String(o?.[n] ?? '')), i18n: { language: 'en' } });
        export const initReactI18next = { type: '3rdParty', init() { } };`,
    'i18n': `export const k = (s) => s; export default { language: 'en', t: (s) => s };`,
    // The store as the card reads it: feed progress, the course list, and the
    // two dialogs it opens. Every call is recorded on globalThis.__calls.
    'store': `import { useSyncExternalStore } from 'react';
        const g = globalThis;
        const call = (name) => (...args) => { (g.__calls ??= []).push([name, ...args]); };
        g.__st = { state: {
            feedDone: {}, feedSavedByNode: {}, projects: [], masteryGate: { isOpen: false },
            setShowScheduleModal: call('setShowScheduleModal'),
            openMasteryGate: call('openMasteryGate'),
            addToast: call('addToast'),
        }, subs: new Set() };
        g.__set = (patch) => { g.__st.state = { ...g.__st.state, ...patch }; g.__st.subs.forEach(cb => cb()); };
        export const useStore = (sel) => useSyncExternalStore(
            (cb) => { g.__st.subs.add(cb); return () => g.__st.subs.delete(cb); },
            () => sel(g.__st.state));
        useStore.getState = () => g.__st.state;`,
    'api': `export const api = new Proxy({}, { get: (_, name) => (...args) => (globalThis.__api?.[name] ?? (() => new Promise(() => { })))(...args) });`,
    'navigate': `export const useAppNavigate = () => (...args) => { (globalThis.__calls ??= []).push(['navigate', ...args]); };`,
    // Answers given without the computer, and the word that they are with it.
    'sender': `const over = globalThis.__over = new Set();
        export const answersToSend = () => false;
        export const onWaitingSent = (fn) => { over.add(fn); return () => over.delete(fn); };`,
    // The plan dialog as its host loads it: counts its own loading, draws a
    // marker while the store says open, and fails on demand.
    'schedule': `import { createElement } from 'react';
        globalThis.__scheduleLoads = (globalThis.__scheduleLoads ?? 0) + 1;
        export default function ScheduleModal() {
            if (globalThis.__scheduleCrash) throw new Error(globalThis.__scheduleCrash);
            return globalThis.__st.state.showScheduleModal ? createElement('div', { 'data-plan': '' }, 'Plan dialog') : null;
        }`,
};
const stubPlugin = {
    name: 'stubs',
    setup(b) {
        b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+store$/ }, () => ({ path: 'store', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+api$/ }, () => ({ path: 'api', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
        b.onResolve({ filter: /hooks\/useAppNavigate$/ }, () => ({ path: 'navigate', namespace: 'stub' }));
        b.onResolve({ filter: /offline\/answerSender$/ }, () => ({ path: 'sender', namespace: 'stub' }));
        b.onResolve({ filter: /^\.\/ScheduleModal$/ }, () => ({ path: 'schedule', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js', resolveDir: root }));
    },
};

let mod = {};
try {
    await esbuild.build({
        stdin: {
            contents: `export { default as OnboardingCard } from './src/components/feed/OnboardingCard';
                export { stepTargets, RECHECK_MS } from './src/components/feed/onboardingSteps';
                export { default as HelpMark } from './src/components/ui/HelpMark';
                export * as reach from './src/utils/serverReach';
                export { default as ScheduleModalHost, preloadScheduleModal } from './src/components/ScheduleModalHost';`,
            resolveDir: root, loader: 'tsx',
        },
        bundle: true, format: 'cjs', platform: 'node', outfile: out,
        jsx: 'automatic', loader: { '.css': 'empty', '.svg': 'dataurl', '.json': 'json' }, packages: 'external',
        define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
        plugins: [stubPlugin], logLevel: 'silent',
    });
    mod = require(out);
} catch (e) {
    console.log(`  (could not bundle: ${String(e.message).split('\n').slice(0, 3).join(' | ')})`);
}
const { OnboardingCard, stepTargets, HelpMark, ScheduleModalHost, preloadScheduleModal, reach } = mod;
// Past the card's wait before it asks again (`RECHECK_MS`), with room for the
// answer to be drawn.
const RECHECK = (mod.RECHECK_MS ?? 400) + 300;
ok('onboardingSteps exports the wait before the card asks again', typeof mod.RECHECK_MS === 'number', String(mod.RECHECK_MS));

const React = require('react');
const { createRoot } = require('react-dom/client');
const h = React.createElement;
const act = (fn) => React.act(fn);
const settle = (ms = 30) => act(() => new Promise(r => setTimeout(r, ms)));
const click = async (el) => act(async () => {
    el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
});
const key = async (el, k) => act(async () => {
    el.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
});

// ---------------------------------------------------------------------------
// 1. Where each step's button goes on Today.
// ---------------------------------------------------------------------------
console.log('\n1. stepTargets: the first thing on Today each step can be done on');
const base = (over) => ({ projectId: 1, projectName: 'How memory works', projectColor: '#5dac7a', ...over });
const feed = [
    base({ kind: 'lesson', key: 'saved-9', nodeId: 9, nodeTitle: 'Kept topic', saved: true, partIndex: 0, partCount: 1 }),
    base({ kind: 'lesson', key: 'read-1', nodeId: 1, nodeTitle: 'The forgetting curve', partIndex: 0, partCount: 1 }),
    base({ kind: 'question', key: 'savedq-1-2', nodeId: 1, nodeTitle: 'The forgetting curve' }),
    base({ kind: 'question', key: 'savedq-1-3', nodeId: 1, nodeTitle: 'The forgetting curve' }),
    { kind: 'flashcard', key: 'fcnew-1', card: {}, isNew: true },
    base({ kind: 'lesson', key: 'read-3', nodeId: 3, nodeTitle: 'Retrieval practice', partIndex: 0, partCount: 1 }),
    base({ kind: 'checkpoint', key: 'checkpoint-3', nodeId: 3, nodeTitle: 'Retrieval practice' }),
    base({ kind: 'lesson', key: 'read-7', nodeId: 7, nodeTitle: 'Bones', projectId: 2, projectName: 'Anatomy' }),
];
const projects = [
    { id: 2, name: 'Anatomy', deadline: null, start_date: null, status: 'active' },
    { id: 1, name: 'How memory works', deadline: null, start_date: null, status: 'active' },
    { id: 4, name: 'Archived', deadline: null, start_date: null, status: 'archived' },
];
if (typeof stepTargets === 'function') {
    const t0 = stepTargets(feed, {}, projects);
    ok('lesson: the first lesson on Today, never a kept read-only one', t0.lesson === 'read-1', JSON.stringify(t0.lesson));
    ok('question: the first question on Today', t0.question === 'savedq-1-2', JSON.stringify(t0.question));
    ok('end card: the first topic end card on Today', t0.checkpoint === 'checkpoint-3', JSON.stringify(t0.checkpoint));
    ok('deadline: the course of the first card on Today (not the first in the list)', t0.course?.id === 1 && t0.course?.name === 'How memory works', JSON.stringify(t0.course));
    // Nothing read on Today: a check offered on the first topic shown would
    // test material not yet seen.
    ok('topic: none while no lesson on Today is read', t0.topic === null, JSON.stringify(t0.topic));

    const t1 = stepTargets(feed, { 'read-1': true, 'savedq-1-2': true, 'checkpoint-3': true }, projects);
    ok('a card already done is not a target: the next lesson, the next question', t1.lesson === 'read-3' && t1.question === 'savedq-1-3', `${t1.lesson} ${t1.question}`);
    ok('…and a done end card leaves none', t1.checkpoint === null, JSON.stringify(t1.checkpoint));

    const dated = projects.map(p => p.id === 1 ? { ...p, deadline: '2027-01-30', start_date: '2026-12-10' } : p);
    const t2 = stepTargets(feed, {}, dated);
    ok('a course with a deadline is passed over for the next course on Today', t2.course?.id === 2, JSON.stringify(t2.course));
    const t3 = stepTargets([], {}, projects);
    ok('nothing on Today: the first live course without a date, never an archived one', t3.course?.id === 2 && t3.lesson === null && t3.question === null && t3.topic === null, JSON.stringify(t3));
    const t4 = stepTargets([], {}, [{ id: 4, name: 'Archived', deadline: null, start_date: null, status: 'archived' }]);
    ok('no live course without a date: no deadline target', t4.course === null, JSON.stringify(t4.course));
    // The round a lesson asks before its first part is not evidence
    // (`pre_questions`): answering it would never tick the step.
    const pre = [base({ kind: 'lesson', key: 'gen-5', nodeId: 5, nodeTitle: 'Spacing', preQuestions: [{ feedItemId: 1, question: {} }] })];
    ok('a lesson\'s opening questions are never the question target (they tick nothing)', stepTargets(pre, {}, projects).question === null, JSON.stringify(stepTargets(pre, {}, projects).question));
    // The check goes to a topic read on Today, not merely the first shown.
    const t5 = stepTargets(feed, { 'read-3': true }, projects);
    ok('topic: the topic whose lesson was read on Today, not the first one shown', t5.topic?.nodeId === 3 && t5.topic?.projectId === 1 && t5.topic?.title === 'Retrieval practice', JSON.stringify(t5.topic));
    // A deck leading Today names its course as card.project_id.
    const deckFirst = [{ kind: 'flashcard', key: 'fc-1', card: { project_id: 1 }, isNew: false }, ...feed.filter(c => c.projectId === 2)];
    ok('deadline: a course whose flashcards lead Today is the one, not the next course\'s lesson', stepTargets(deckFirst, {}, projects).course?.id === 1, JSON.stringify(stepTargets(deckFirst, {}, projects).course));
    const recall = [base({ kind: 'recall', key: 'recall-8', nodeId: 8, nodeTitle: 'Old topic', quizId: 1, question: {}, daysSince: 9 })];
    ok('a recall question counts as a question', stepTargets(recall, {}, projects).question === 'recall-8');
} else {
    ok('src/components/feed/onboardingSteps.ts exports stepTargets', false);
}

// ---------------------------------------------------------------------------
// 2. The (?) mark.
// ---------------------------------------------------------------------------
console.log('\n2. ui/HelpMark: a toggletip that opens on a press');
if (HelpMark) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const r = createRoot(host);
    await act(() => r.render(h('div', null, h('span', null, 'Set a deadline'), h(HelpMark, { topic: 'Set a deadline' }, 'Pick the day you want to finish by.'))));
    await settle();
    const btn = host.querySelector('button');
    ok('a real button, named for what it explains', btn && /Set a deadline/.test(btn.getAttribute('aria-label') || ''), btn?.outerHTML.slice(0, 160));
    ok('closed at rest: aria-expanded="false", no text on the page', btn?.getAttribute('aria-expanded') === 'false' && !document.body.textContent.includes('Pick the day'));
    ok('it says it opens a panel (aria-haspopup="dialog")', btn?.getAttribute('aria-haspopup') === 'dialog');
    await click(btn);
    await settle();
    const panel = document.querySelector('[role="dialog"]');
    ok('a press opens a panel with the text', !!panel && panel.textContent.includes('Pick the day you want to finish by.') && btn.getAttribute('aria-expanded') === 'true', panel?.outerHTML.slice(0, 200));
    ok('…named for its topic, and described by its text (read on opening)', panel?.getAttribute('aria-label') === 'Set a deadline'
        && !!panel?.getAttribute('aria-describedby') && document.getElementById(panel.getAttribute('aria-describedby'))?.textContent.includes('Pick the day'));
    ok('…with no video and no button for one when there is no guide', !panel?.querySelector('video') && !/Watch/.test(panel?.textContent || ''));
    await key(document.activeElement || panel, 'Escape');
    await settle();
    ok('Escape closes it', !document.querySelector('[role="dialog"]') && btn.getAttribute('aria-expanded') === 'false');
    ok('…and focus goes back to the mark', document.activeElement === btn, document.activeElement?.outerHTML?.slice(0, 80));
    await click(btn);
    await settle();
    await click(btn);
    await settle();
    ok('a second press on the mark closes it', !document.querySelector('[role="dialog"]'));
    await click(btn);
    await settle();
    const closeBtn = [...(document.querySelector('[role="dialog"]')?.querySelectorAll('button') || [])].find(b => b.getAttribute('aria-label') === 'Close');
    if (closeBtn) { await click(closeBtn); await settle(); }
    ok('the panel has its own Close button, which closes it and hands focus back', !!closeBtn && !document.querySelector('[role="dialog"]')
        && btn.getAttribute('aria-expanded') === 'false' && document.activeElement === btn, closeBtn ? document.activeElement?.outerHTML?.slice(0, 80) : 'no Close button');
    await act(() => r.unmount());
    host.remove();

    // With a guide: the clip waits for a press, plays muted, carries captions.
    const host2 = document.createElement('div');
    document.body.appendChild(host2);
    const r2 = createRoot(host2);
    const guide = { src: '/guides/deadline.mp4', captions: { de: '/guides/deadline.de.vtt', en: '/guides/deadline.en.vtt' }, seconds: 22 };
    await act(() => r2.render(h(HelpMark, { topic: 'Set a deadline', guide }, 'Pick the day.')));
    await settle();
    await click(host2.querySelector('button'));
    await settle();
    const p2 = document.querySelector('[role="dialog"]');
    const watch = [...(p2?.querySelectorAll('button') || [])].find(b => /Watch/.test(b.textContent));
    ok('a guide is offered as a button with its length ("0:22")', !!watch && watch.textContent.includes('0:22'), p2?.textContent);
    ok('…and nothing plays or loads before it is pressed', !p2?.querySelector('video'));
    if (watch) { await click(watch); await settle(); }
    const v = document.querySelector('[role="dialog"] video');
    ok('pressed: a video with controls, muted, inline, from the bundled file', !!v && v.hasAttribute('controls') && v.muted === true && v.hasAttribute('playsinline') && v.getAttribute('src') === '/guides/deadline.mp4', v?.outerHTML.slice(0, 200));
    const tr = v?.querySelector('track[kind="captions"][default]');
    ok('…with captions on by default, in the reader\'s language and labelled as it', tr?.getAttribute('src') === '/guides/deadline.en.vtt' && tr?.getAttribute('srclang') === 'en', tr?.outerHTML);
    await act(() => r2.unmount());
    host2.remove();

    // A length just under a minute rounds up to the minute, never to 0:00.
    const host3 = document.createElement('div');
    document.body.appendChild(host3);
    const r3 = createRoot(host3);
    await act(() => r3.render(h(HelpMark, { topic: 'Set a deadline', guide: { src: '/guides/x.mp4', seconds: 59.6 } }, 'Pick the day.')));
    await settle();
    await click(host3.querySelector('button'));
    await settle();
    const w3 = [...(document.querySelector('[role="dialog"]')?.querySelectorAll('button') || [])].find(b => /Watch/.test(b.textContent));
    ok('a 59.6-second clip reads "1:00"', w3?.textContent.includes('1:00'), w3?.textContent);
    await act(() => r3.unmount());
    host3.remove();
} else {
    ok('src/components/ui/HelpMark.tsx exists and bundles', false);
}

// ---------------------------------------------------------------------------
// 3. The card.
// ---------------------------------------------------------------------------
console.log('\n3. OnboardingCard: every step can be done from the card');
const targetsAll = {
    course: { id: 1, name: 'How memory works' }, lesson: 'read-1', question: 'savedq-1-2', checkpoint: null,
    topic: { nodeId: 1, title: 'The forgetting curve', projectId: 1 },
};
const status = (steps, dismissed = false) => ({ dismissed, steps: { project: false, schedule: false, lesson: false, answer: false, prove: false, ...steps } });
const rowOf = (host, label) => [...host.querySelectorAll('li')].find(li => li.textContent.includes(label));
const buttonsIn = (el) => [...(el?.querySelectorAll('button') || [])];
const actionIn = (li) => buttonsIn(li).find(b => !b.hasAttribute('aria-haspopup'));

async function mountCard(targets, steps, extra = {}) {
    globalThis.__calls = [];
    let asked = 0;
    let answer = status(steps);
    globalThis.__api = {
        getOnboarding: () => { asked++; return Promise.resolve(answer); },
        dismissOnboarding: (...a) => { globalThis.__calls.push(['dismissOnboarding', ...a]); return Promise.resolve({ success: true }); },
        getSettings: () => Promise.resolve({ mastery_gate_mode: 'advisory' }),
        ...extra,
    };
    const shown = [];
    const host = document.createElement('div');
    document.body.appendChild(host);
    const r = createRoot(host);
    let top = true;
    const draw = (t) => act(() => r.render(h(OnboardingCard, { targets: t, onShow: (k) => shown.push(k), atTop: () => top })));
    await draw(targets);
    await settle();
    return {
        /** The reader has gone on down the page, or is at its top. */
        reads: (down) => { top = !down; },
        host, r, shown,
        asked: () => asked,
        setAnswer: (s) => { answer = status(s); },
        rerender: draw,
        done: async () => { await act(() => r.unmount()); host.remove(); },
    };
}

if (OnboardingCard) {
    // Right after the sample course is added: one course, nothing else done.
    const c = await mountCard(targetsAll, { project: true });
    const { host } = c;
    ok('open with no press: all five steps are on the card', host.querySelectorAll('li').length === 5, `${host.querySelectorAll('li').length} rows`);
    // A list styled without markers loses its semantics in Safari.
    ok('…read out as a list (role="list" on the styled <ol>)', host.querySelector('ol')?.getAttribute('role') === 'list');
    ok('no fold control (nothing with aria-expanded but the (?) marks)', ![...host.querySelectorAll('[aria-expanded]')].some(el => !el.hasAttribute('aria-haspopup')),
        [...host.querySelectorAll('[aria-expanded]')].map(e => e.getAttribute('aria-label')).join(', '));
    ok('the count reads "1 of 5 done", not a bare "1 / 5"', /1 of 5 done/.test(host.textContent) && !/1 \/ 5/.test(host.textContent), host.textContent.slice(0, 120));
    const course = rowOf(host, 'Add a course');
    ok('the first step is "Add a course" (what the learner did), ticked, with no button', !!course && !actionIn(course), course?.textContent);

    const deadline = rowOf(host, 'Set a deadline');
    const dl = actionIn(deadline);
    ok('"Set a deadline" has a button', !!dl, deadline?.textContent);
    if (dl) { await click(dl); await settle(); }
    ok('…which opens the plan of the course on Today, here on Today', globalThis.__calls.some(([n, show, id]) => n === 'setShowScheduleModal' && show === true && id === 1),
        JSON.stringify(globalThis.__calls));
    // The plan saved, the step ticks and its button goes: when the dialog
    // closes, its opener is gone, and focus comes to the card, not the page.
    document.activeElement?.blur?.();
    await act(async () => globalThis.__set({ showScheduleModal: true }));
    await act(async () => globalThis.__set({ showScheduleModal: false }));
    await settle();
    ok('the dialog a step opened closes with focus on the page: the card takes it', document.activeElement === host.querySelector('section'),
        document.activeElement?.outerHTML?.slice(0, 80));

    const lesson = rowOf(host, 'Read a lesson');
    const ls = actionIn(lesson);
    ok('"Read a lesson" has a "Go to the lesson" button', !!ls && ls.textContent === 'Go to the lesson', lesson?.textContent);
    if (ls) { await click(ls); await settle(); }
    ok('…which hands the first lesson\'s key to the feed', c.shown.at(-1) === 'read-1', JSON.stringify(c.shown));
    const answer = rowOf(host, 'Answer a question');
    const an = actionIn(answer);
    if (an) { await click(an); await settle(); }
    ok('"Answer a question" has "Go to the question", which shows the first question', an?.textContent === 'Go to the question' && c.shown.at(-1) === 'savedq-1-2',
        `${an?.textContent} ${JSON.stringify(c.shown)}`);
    ok('the button says which step it is for, to a screen reader', !!ls?.getAttribute('aria-describedby')
        && document.getElementById(ls.getAttribute('aria-describedby'))?.textContent.includes('Read a lesson'));

    // No lesson read yet: the check waits. Offered here, it read as a test on
    // material not yet seen, to every stranger shown it.
    const prove = rowOf(host, 'Complete a topic');
    ok('"Complete a topic" before any lesson is read: no check offered, and "Read a lesson first" says why',
        !!prove && !actionIn(prove) && /Read a lesson first/.test(prove.textContent), prove?.textContent);
    // Centred in the button column, the note read as a greyed-out button to
    // three of four strangers: it is a line of its own under the label, in
    // the label's column (a second row of the step), never the button's.
    const note = [...(prove?.children ?? [])].find(e => e.textContent === 'Read a lesson first');
    ok('…under the label, never in the button column', !!note && note.classList.contains('col-start-2'),
        [...(prove?.children ?? [])].map(e => `${e.className}: ${e.textContent}`).join(' | '));

    const marks = [...host.querySelectorAll('button[aria-haspopup="dialog"]')];
    ok('two (?) marks: on the deadline and on completing a topic, and on no other row',
        marks.length === 2 && deadline?.contains(marks[0]) && prove?.contains(marks[1]), `${marks.length} marks`);

    // The end card on the page: Go to the check goes to it (it offers the
    // check and the other ways to finish, in the learner's gate mode).
    await c.rerender({ ...targetsAll, checkpoint: 'checkpoint-1' });
    await settle();
    const pv2 = actionIn(rowOf(host, 'Complete a topic'));
    if (pv2) { await click(pv2); await settle(); }
    ok('the topic\'s end card on the page: "Go to the check" goes to it', pv2?.textContent === 'Go to the check' && c.shown.at(-1) === 'checkpoint-1', `${pv2?.textContent} ${JSON.stringify(c.shown)}`);

    // No lesson on the page (a deck of cards, say): no button that goes nowhere.
    await c.rerender({ ...targetsAll, lesson: null, question: null, topic: null, checkpoint: null });
    await settle();
    ok('nothing on the page to go to: no button on the three rows, and no "Read a lesson first" either',
        !actionIn(rowOf(host, 'Read a lesson')) && !actionIn(rowOf(host, 'Answer a question')) && !actionIn(rowOf(host, 'Complete a topic'))
        && !/Read a lesson first/.test(host.textContent));

    // A step done on the page ticks without a reload: an answer the server
    // has SAVED (a lesson read, a question answered) makes the card ask again.
    // Not the moment a card is marked done: that is optimistic, before the
    // save, and the server would still say no.
    await c.rerender(targetsAll);
    const before = c.asked();
    c.setAnswer({ project: true, lesson: true });
    await act(async () => globalThis.__set({ feedDone: { 'read-1': true } }));
    await settle(RECHECK);
    ok('a card marked done before its save lands does not ask yet', c.asked() === before, `${before} → ${c.asked()}`);
    await act(async () => globalThis.__set({ feedSavedByNode: { 1: 1 } }));
    await settle(RECHECK);
    ok('a saved answer on Today makes the checklist ask again', c.asked() > before, `${before} → ${c.asked()}`);
    const lessonNow = rowOf(host, 'Read a lesson');
    ok('…and "Read a lesson" is ticked, with its button gone', /2 of 5 done/.test(host.textContent) && !actionIn(lessonNow), host.textContent.slice(0, 160));
    const pv = actionIn(rowOf(host, 'Complete a topic'));
    ok('…and with a lesson read, "Complete a topic" offers Take the check, its end card not on the page', pv?.textContent === 'Take the check' && !/Read a lesson first/.test(host.textContent),
        rowOf(host, 'Complete a topic')?.textContent);
    if (pv) { await click(pv); await settle(); }
    ok('…which opens the check on the topic read on Today', globalThis.__calls.some(([n, id, title, advisory, pid]) => n === 'openMasteryGate' && id === 1 && title === 'The forgetting curve' && advisory === true && pid === 1),
        JSON.stringify(globalThis.__calls));
    const beforeDate = c.asked();
    c.setAnswer({ project: true, lesson: true, schedule: true });
    await act(async () => globalThis.__set({ projects: [{ id: 1, name: 'How memory works', deadline: '2027-01-30', start_date: '2026-12-10' }] }));
    await settle(RECHECK);
    ok('a date saved in the plan ticks the deadline too', c.asked() > beforeDate && /3 of 5 done/.test(host.textContent), host.textContent.slice(0, 160));

    // A topic marked done on its end card ("Mark done without the check"):
    // the end card is closed after the write, and the card asks again.
    const beforeEnd = c.asked();
    c.setAnswer({ project: true, lesson: true, schedule: true, prove: true });
    await act(async () => globalThis.__set({ feedDone: { 'read-1': true, 'checkpoint-1': true } }));
    await settle(RECHECK);
    ok('a topic marked done on its end card ticks "Complete a topic" too', c.asked() > beforeEnd && /4 of 5 done/.test(host.textContent), host.textContent.slice(0, 160));

    // Finished while on the page: it says so instead of vanishing mid-read.
    c.setAnswer({ project: true, lesson: true, schedule: true, answer: true, prove: true });
    await act(async () => globalThis.__set({ masteryGate: { isOpen: true } }));
    await act(async () => globalThis.__set({ masteryGate: { isOpen: false } }));
    await settle(RECHECK);
    ok('every step done while on the page: the card stays with 5 of 5 ticked', /5 of 5 done/.test(host.textContent) && buttonsIn(host).filter(b => !b.hasAttribute('aria-haspopup') && !/Dismiss/.test(b.getAttribute('aria-label') || '')).length === 0,
        host.textContent.slice(0, 160));

    // Dismissed: gone, and the server told.
    const x = buttonsIn(host).find(b => /Dismiss getting started/.test(b.getAttribute('aria-label') || ''));
    if (x) { await click(x); await settle(); }
    ok('the X hides it and tells the server', !!x && host.querySelector('section') === null && globalThis.__calls.some(([n, d]) => n === 'dismissOnboarding' && d === undefined));
    // For good, so a press by mistake can be taken back from the toast.
    const toast = globalThis.__calls.find(([n]) => n === 'addToast');
    ok('…and says so in a toast that offers Undo', !!toast && toast[2] === 'Getting started is hidden.' && toast[4]?.label === 'Undo', JSON.stringify(toast));
    const beforeUndo = c.asked();
    if (toast?.[4]?.run) { await act(async () => { await toast[4].run(); }); await settle(); }
    ok('Undo brings the card back and tells the server', host.querySelector('section') !== null
        && globalThis.__calls.some(([n, d]) => n === 'dismissOnboarding' && d === false), JSON.stringify(globalThis.__calls.filter(([n]) => n === 'dismissOnboarding')));
    ok('…with focus on it, not lost with the toast\'s button', document.activeElement === host.querySelector('section'), document.activeElement?.outerHTML?.slice(0, 80));
    // Hidden, it asked nothing: a step done meanwhile ticks on its return.
    ok('…and it asks the server again, for steps done while it was hidden', c.asked() > beforeUndo, `${beforeUndo} → ${c.asked()}`);
    await c.done();
    globalThis.__set({ feedDone: {}, feedSavedByNode: {}, projects: [] });

    // The server refusing a press: never a silent no.
    const isError = ([n, type]) => n === 'addToast' && type === 'error';
    const dismissX = (el) => buttonsIn(el).find(b => /Dismiss getting started/.test(b.getAttribute('aria-label') || ''));
    const refused = await mountCard(targetsAll, { project: true }, { dismissOnboarding: () => Promise.reject(new Error('offline')) });
    const rx = dismissX(refused.host);
    if (rx) { await click(rx); await settle(); }
    ok('the X not saved: the card stays, and an error says so', !!rx && refused.host.querySelector('section') !== null && globalThis.__calls.filter(isError).length === 1,
        JSON.stringify(globalThis.__calls));
    await refused.done();
    const undoRefused = await mountCard(targetsAll, { project: true }, {
        dismissOnboarding: (d) => d === false ? Promise.reject(new Error('offline')) : Promise.resolve({ success: true }),
    });
    const ux = dismissX(undoRefused.host);
    if (ux) { await click(ux); await settle(); }
    const hiddenToast = globalThis.__calls.find(([n, type]) => n === 'addToast' && type === 'info');
    if (hiddenToast?.[4]?.run) { await act(async () => { await hiddenToast[4].run(); }); await settle(); }
    ok('Undo not saved: the card stays hidden, and an error says so', !!hiddenToast && undoRefused.host.querySelector('section') === null && globalThis.__calls.filter(isError).length === 1,
        JSON.stringify(globalThis.__calls));
    await undoRefused.done();

    const allDone = await mountCard(targetsAll, { project: true, schedule: true, lesson: true, answer: true, prove: true });
    ok('every step already done on load: nothing on Today', allDone.host.querySelector('section') === null);
    await allDone.done();
    const gone = await mountCard(targetsAll, {}, { getOnboarding: () => Promise.resolve(status({}, true)) });
    ok('dismissed before: nothing on Today', gone.host.querySelector('section') === null);
    await gone.done();
    // Finished or dismissed, it never asks the server again, however many
    // answers are saved on Today.
    let askedAfter = 0;
    const quiet = await mountCard(targetsAll, {}, { getOnboarding: () => { askedAfter++; return Promise.resolve(status({}, true)); } });
    const once = askedAfter;
    await act(async () => globalThis.__set({ feedSavedByNode: { 1: 5 } }));
    await settle(RECHECK);
    ok('dismissed: a saved answer asks the server nothing', once === 1 && askedAfter === 1, `${once} → ${askedAfter}`);
    await quiet.done();
    globalThis.__set({ feedSavedByNode: {} });

    // Two answers in flight: only the newer one is drawn, even if it lands first.
    const pending = [];
    const racing = await mountCard(targetsAll, { project: true }, {
        getOnboarding: () => new Promise(r => pending.push(r)),
    });
    pending.shift()(status({ project: true }));
    await settle();
    await act(async () => globalThis.__set({ feedSavedByNode: { 1: 1 } }));
    await settle(RECHECK - 200);
    await act(async () => globalThis.__set({ feedSavedByNode: { 1: 2 } }));
    await settle(RECHECK - 200);
    const [older, newer] = pending;
    newer?.(status({ project: true, lesson: true, answer: true }));
    await settle();
    older?.(status({ project: true }));
    await settle();
    ok('an older answer landing last does not take back a newer tick', pending.length === 2 && /3 of 5 done/.test(racing.host.textContent), `${pending.length} asks; ${racing.host.textContent.slice(0, 60)}`);
    await racing.done();
    globalThis.__set({ feedSavedByNode: {} });

    // The plan saved after its dialog closed: the dialog handed focus back
    // to "Choose a date", and then the tick took that button away.
    const late = await mountCard(targetsAll, { project: true });
    const choose = actionIn(rowOf(late.host, 'Set a deadline'));
    choose?.focus();
    const focusedFirst = document.activeElement === choose;
    late.setAnswer({ project: true, schedule: true });
    await act(async () => globalThis.__set({ projects: [{ id: 1, name: 'How memory works', deadline: '2027-01-30', start_date: '2026-12-10' }] }));
    await settle(RECHECK);
    ok('a step ticking under the focused button hands focus to the card, not the page', focusedFirst && !actionIn(rowOf(late.host, 'Set a deadline'))
        && document.activeElement === late.host.querySelector('section'), document.activeElement?.outerHTML?.slice(0, 80));
    // Focus anywhere else is left where it is.
    const mark = late.host.querySelector('button[aria-haspopup="dialog"]');
    mark?.focus();
    late.setAnswer({ project: true, schedule: true, lesson: true });
    await act(async () => globalThis.__set({ feedSavedByNode: { 1: 1 } }));
    await settle(RECHECK);
    ok('…and a tick elsewhere leaves focus on what has it', /3 of 5 done/.test(late.host.textContent) && document.activeElement === mark, document.activeElement?.outerHTML?.slice(0, 80));
    await late.done();
    globalThis.__set({ feedSavedByNode: {}, projects: [] });

    // Opened without the computer: there is nothing to draw until it is back.
    const lost = () => act(async () => { reach.noteSilence(); });
    const back = async () => { await act(async () => { reach.noteAnswered(); }); await settle(); };
    const sent = async () => { await act(async () => { for (const fn of globalThis.__over) fn(); }); await settle(); };
    const away = async (steps, dismissed = false) => {
        let here = false;
        await lost();
        const c = await mountCard(targetsAll, steps, { getOnboarding: () => (here ? Promise.resolve(status(steps, dismissed)) : Promise.reject(new Error('Failed to fetch'))) });
        return { ...c, has: () => /Getting started/.test(c.host.textContent), says: () => c.host.textContent, comes: async () => { here = true; await back(); } };
    };
    const a = await away({ project: true });
    ok('without the computer: no card', !a.has());
    await a.comes();
    ok('…and it is here once the computer is back', a.has() && /1 of 5 done/.test(a.says()), a.says().slice(0, 80));
    await a.done();
    const b = await away({ project: true });
    b.reads(true);
    await b.comes();
    await sent();
    ok('the computer is back with the reader further down the page: it does not push away what they read', !b.has());
    await b.done();
    // Its first request is still out as the computer comes back, and comes to nothing.
    let first = null;
    const answers = () => Promise.resolve(status({ project: true }));
    await lost();
    const g1 = await mountCard(targetsAll, { project: true }, { getOnboarding: () => (first ? answers() : new Promise((_, no) => { first = no; })) });
    await back();
    await act(async () => { first(new Error('Failed to fetch')); });
    await settle();
    ok('the computer is back while the first request is still out, and that fails: the card is here all the same', /1 of 5 done/.test(g1.host.textContent), g1.host.textContent.slice(0, 80));
    await g1.done();
    // Asked for with the reader at the top, answered with the reader further down.
    let reply = null, tries = 0;
    await lost();
    const g2 = await mountCard(targetsAll, { project: true }, { getOnboarding: () => (tries++ ? new Promise((yes) => { reply = yes; }) : Promise.reject(new Error('Failed to fetch'))) });
    await back();
    g2.reads(true);
    await act(async () => { reply(status({ project: true })); });
    await settle();
    ok('the computer takes its time, and the reader has gone on: it does not push away what they read', !!reply && !/Getting started/.test(g2.host.textContent));
    await g2.done();
    const d = await away({ project: true }, true);
    await d.comes();
    ok('dismissed before: it does not come back with the computer', !d.has());
    await d.done();
    const e = await mountCard(targetsAll, { project: true });
    e.setAnswer({ project: true, lesson: true, answer: true });
    await lost();
    await back();
    const early = /1 of 5 done/.test(e.host.textContent);
    await sent();
    ok('what was read and answered meanwhile ticks once it is with the computer, and it is not asked before', early && /3 of 5 done/.test(e.host.textContent) && e.asked() === 2, `${e.asked()} ${e.host.textContent.slice(0, 60)}`);
    await e.done();
    const f = await mountCard(targetsAll, { project: true, schedule: true, lesson: true, answer: true, prove: true });
    await sent();
    ok('finished before: it asks nothing more', f.asked() === 1, `${f.asked()}`);
    await f.done();
    reach.resetServerReach();
} else {
    ok('OnboardingCard bundles and mounts', false);
}

// ---------------------------------------------------------------------------
// 3b. The plan dialog's host: its code arrives on the first opening, never
//     with the first screen (it put the first load over its budget).
// ---------------------------------------------------------------------------
console.log('\n3b. ScheduleModalHost: the plan dialog loads when first opened');
if (ScheduleModalHost) {
    globalThis.__calls = [];
    globalThis.__set({ showScheduleModal: false });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const r = createRoot(host);
    await act(() => r.render(h(ScheduleModalHost)));
    await settle();
    ok('closed: nothing drawn, and the dialog\'s code not loaded', host.innerHTML === '' && !globalThis.__scheduleLoads, `${host.innerHTML} loads=${globalThis.__scheduleLoads}`);
    await act(async () => globalThis.__set({ showScheduleModal: true }));
    await settle();
    ok('opened: its code loads and the dialog is drawn', globalThis.__scheduleLoads === 1 && !!host.querySelector('[data-plan]'), `${host.innerHTML} loads=${globalThis.__scheduleLoads}`);
    await act(async () => globalThis.__set({ showScheduleModal: false }));
    await settle();
    await act(async () => globalThis.__set({ showScheduleModal: true }));
    await settle();
    ok('closed and opened again: the same code, still mounted', globalThis.__scheduleLoads === 1 && !!host.querySelector('[data-plan]'));

    // A module that did not arrive (the app rebuilt under an open page): the
    // press says so and offers the reload that fixes it, once, never a loop.
    await act(async () => globalThis.__set({ showScheduleModal: false }));
    globalThis.__scheduleCrash = 'Failed to fetch dynamically imported module: /assets/ScheduleModal-x.js';
    const quiet = console.error;
    console.error = () => { };
    try {
        await act(async () => globalThis.__set({ showScheduleModal: true }));
        await settle(100);
    } finally { console.error = quiet; }
    const errs = globalThis.__calls.filter(([n, type]) => n === 'addToast' && type === 'error');
    ok('a dialog that fails to load: one error toast offering Reload', errs.length === 1 && errs[0][2] === 'Could not load this view' && errs[0][4]?.label === 'Reload',
        JSON.stringify(globalThis.__calls));
    ok('…and the dialog is closed in the store, nothing left drawn', globalThis.__calls.some(([n, show]) => n === 'setShowScheduleModal' && show === false) && host.innerHTML === '',
        `${host.innerHTML} ${JSON.stringify(globalThis.__calls)}`);
    // Opened again once the cause is gone: it mounts afresh.
    globalThis.__scheduleCrash = null;
    await act(async () => globalThis.__set({ showScheduleModal: false }));
    await act(async () => globalThis.__set({ showScheduleModal: true }));
    await settle();
    ok('…and opened again afterwards, it is drawn', !!host.querySelector('[data-plan]'), host.innerHTML);
    await act(() => r.unmount());
    host.remove();
    globalThis.__set({ showScheduleModal: false });
    ok('a background fetch of its code is offered, and never throws', typeof preloadScheduleModal === 'function' && (await preloadScheduleModal().then(() => true, () => false)));
} else {
    ok('ScheduleModalHost bundles and mounts', false);
}

// ---------------------------------------------------------------------------
// 4. Source checks: the plan dialog opens on Today, and the ring a step's
//    button draws stays clear of a topic section's text.
// ---------------------------------------------------------------------------
console.log('\n4. Source checks: one app-wide plan dialog, the ring round a topic section');
const layout = read('src/components/Layout.tsx');
const workspace = read('src/components/Workspace.tsx');
const feedView = read('src/components/feed/FeedView.tsx');
const schedule = read('src/components/ScheduleModal.tsx');
ok('Layout mounts the plan dialog through its host', /<ScheduleModalHost\s*\/>/.test(layout));
ok('…and never imports the dialog itself (it would join the first load)', !/import\s+ScheduleModal\s+from/.test(layout));
ok('…and Workspace no longer mounts a second copy', !/<ScheduleModal\s*\/>/.test(workspace) && !/import\s+ScheduleModal\s+from/.test(workspace));
ok('the app fetches the dialog\'s code once the first screen is up', /preloadScheduleModal\(\)/.test(read('src/App.tsx')));
ok('Today hands the card its targets and a way to show a card', /<OnboardingCard[^>]*targets=\{[^}]+\}[^>]*onShow=/.test(feedView.replace(/\s+/g, ' ')));
ok('"Choose topics" goes to the course outline by address, from anywhere', /navigate\??\.?\(`\/project\/\$\{project\.id\}\/tree`\)/.test(schedule) && !/setWorkspaceView\('tree'\)/.test(schedule));
// A topic section has no side padding: a ring on its own edge ran through
// the first letter of every line (seen in a browser, Dec 2026). Its ring is a
// layer out in the card's padding.
// Comments out first: a rule quoted in one must not pass for the rule.
const css = read('src/index.css').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');
const chapter = read('src/components/feed/ChapterGroup.tsx');
ok('a topic section is marked for its own ring', /className="chapter-section /.test(chapter));
// The ring's rounding on the section itself bent its divider line.
ok('…which is drawn out in the card\'s padding, not on the section\'s edge (nor rounding it)', /\.chapter-section\.setting-flash \{ outline: none; animation: none; border-radius: 0; \}/.test(css)
    && /\.chapter-section\.setting-flash::after \{[^}]*position: absolute;[^}]*inset: 0\.25rem -0\.75rem;[^}]*animation: setting-flash/.test(css));
// Reduced motion ends every animation at once; with the ring's, a step's
// button jumped to a card with nothing saying which. A colour fade does not
// move, so it keeps its length.
const reduceRule = css.match(/html\[data-motion="reduce"\] \.setting-flash, html\[data-motion="reduce"\] \.chapter-section\.setting-flash::after \{([^}]*)\}/);
ok('the ring keeps its length under reduced motion', !!reduceRule && /animation-duration: 1\.2s !important/.test(reduceRule[1])
    && css.indexOf(reduceRule[0]) > css.indexOf('html[data-motion="reduce"] *,'), reduceRule?.[0] ?? 'no rule');

rmSync(scratch, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
