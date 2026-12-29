#!/usr/bin/env node
// finish-topic-gates.mjs — a topic is finished by its check.
//
// The chapter's end card offered "Take the mastery check" and "Complete topic"
// as two buttons of one size, so the check read as one of two equal ways out
// and the test looked skippable. In enforced mode "Complete topic" could only
// be refused; in advisory mode the refusal it led to offered three equal
// buttons and no check at all; and when the check could not be drawn, "Mark
// done anyway" was the dialog's primary. A topic that was already completed
// still ended on both buttons, as if it were open.
//
// The rule this gate holds, on the REAL components mounted in jsdom (the API
// and the store stubbed, nothing else):
//
//   * while the gate is on and the topic is not proven, the mastery check is
//     the one primary and every way to close the topic without it is an
//     outlined button beside it (a quiet one, with no edge, read as a caption)
//     and says so ("Mark done without the check", "Skip topic"); "Complete
//     topic" is not offered as if it were the ordinary finish;
//   * those ways stay reachable in one press: advisory may mark it done
//     (override), enforced may skip it (Skip is always allowed), never mark it;
//   * proven, or with the gate off, completing IS the finish and leads;
//   * a closed topic offers nothing that closes it again, and nothing filled;
//   * in every gate mode and state the card says ONE sentence, with no figure
//     beside it, and draws at most one filled and two buttons in all. The table
//     below writes each sentence out: a sentence that says the answers prove
//     the topic stands only where they do;
//   * inside the check (questions, a failed result, a check that could not be
//     drawn), no way out of it is ever the primary; where the check could not
//     be drawn, the one way past is outlined beside Try again;
//   * without the computer nothing on the card is offered that could only fail:
//     the check of a course kept on this device stays, every other way to close
//     the topic waits greyed in its place, and where the main one waits the card
//     says for what and the stream's own way onward is the filled one;
//   * a topic the computer opens again stops claiming its proof at once.
//
//   node tools/finish-topic-gates.mjs               # this checkout
//   node tools/finish-topic-gates.mjs --root DIR    # another checkout (the pre-fix tree)

import { readFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { CHECK_SENDER } from './lib/checkSender.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rootArg = process.argv.indexOf('--root');
if (rootArg > 0 && !process.argv[rootArg + 1]) { console.error('--root needs a directory'); process.exit(2); }
const ROOT = rootArg > 0 ? path.resolve(process.argv[rootArg + 1]) : HERE;

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    if (ok) { pass++; console.log(`  ✓ ${name}`); }
    else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const { build } = await import('esbuild');

// The API is the one thing stubbed: it is the network. The store, i18n and
// every component are the app's own. The stub reads its behaviour from
// `globalThis.__finish`, set per mount, and records every call it gets.
const STUB_API = `
const h = () => globalThis.__finish;
const record = (name) => async (...a) => { h().calls.push([name, ...a]); return h()[name] ? h()[name](...a) : [] };
export const newAttemptId = () => 'attempt-' + Math.random().toString(36).slice(2);
export const setAuthRequiredHandler = () => {};
export const goToSiteSignIn = () => {};
${CHECK_SENDER}
export const EVIDENCE_CHANGED = 'evidence-changed';
export const api = new Proxy({
    getCheckpointFacts: async (id) => { if (!h().facts) throw new Error('not asked'); return h().facts(id); },
    updateNode: record('updateNode'),
    drawMasteryCheck: async (id) => h().draw(id),
    streamGenerateQuiz: async () => { throw new Error('No model selected'); },
    submitMasteryCheck: async (...a) => h().submit(...a),
    sendAnswer: (a, head, said) => (h().sendAnswer ? h().sendAnswer(said) : checkSender((...b) => h().submit(...b))(a, head, said)),
    getLessonCards: async () => ({ cards: [], words: false }),
}, { get: (t, k) => k in t ? t[k] : record(String(k)) });
export default api;
`;
const stubs = {
    name: 'finish-stubs',
    setup(b) {
        b.onResolve({ filter: /^(\.\.?\/)+api$/ }, (a) => /[\\/]src[\\/]/.test(a.importer)
            ? { path: 'api', namespace: 'finish-stub' } : undefined);
        b.onLoad({ filter: /.*/, namespace: 'finish-stub' }, () => ({ contents: STUB_API, resolveDir: ROOT, loader: 'js' }));
        // Lazy chunks (CodeMirror, charts) are never reached by a multiple-choice check.
        b.onResolve({ filter: /\.(css|svg|png|woff2?)$/ }, () => ({ path: 'asset', namespace: 'finish-asset' }));
        b.onLoad({ filter: /.*/, namespace: 'finish-asset' }, () => ({ contents: 'export default ""', loader: 'js' }));
    },
};

const cache = path.join(HERE, 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const scratch = mkdtempSync(path.join(cache, 'finish-topic-gates-'));
const outfile = path.join(scratch, 'finish.cjs');

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
const { window } = dom;
const g = globalThis;
const GLOBALS = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'MutationObserver', 'ResizeObserver',
    'KeyboardEvent', 'MouseEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage',
    'IS_REACT_ACT_ENVIRONMENT', '__finish', '__width'];
const saved = Object.fromEntries(GLOBALS.map(k => [k, Object.getOwnPropertyDescriptor(g, k)]));
window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
window.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
window.scrollTo = () => { };
window.HTMLElement.prototype.scrollIntoView = window.HTMLElement.prototype.scrollBy = function () { };
// jsdom lays nothing out, so every width is 0 ("not measured"): a section sets
// `__width` to draw the card at a phone's or a desktop's width.
Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return g.__width ?? 0; } });

try {
    await build({
        plugins: [stubs],
        stdin: {
            contents: `
                import * as React from 'react';
                import { createRoot } from 'react-dom/client';
                import { i18nReady } from './src/i18n';
                import { useStore } from './src/store';
                import CheckpointCard from './src/components/feed/CheckpointCard';
                import MasteryGateModal from './src/components/MasteryGateModal';
                import { CourseMockScreen } from './src/components/mockExam/CourseMock';
                import { useItemReports } from './src/utils/itemReportStore';
                export const mountMock = (el, detail) => mount(el, h(CourseMockScreen, { detail, onChange: () => {}, onLeave: () => {} }));
                export const report = (ref) => React.act(() => useItemReports.getState().setReport(ref, { ref }));
                import { MARK, noteSource } from './src/offline/fromDevice';
                import { noteSilence, noteAnswered } from './src/utils/serverReach';
                import { writeAnswer, forgetAnswer } from './src/offline/answerStore';
                import { giveAnswer } from './src/offline/answerSender';
                export const computer = (there) => React.act(async () => { if (there) noteAnswered(); else noteSilence(); });
                export { CONTROL_VARIANT } from './src/components/ui/vocabulary';
                export const ready = () => i18nReady;
                export const endFilled = (key) => useStore.getState().endCardFilled[key];
                export const gate = () => useStore.getState().masteryGate;
                export const closeGate = () => useStore.getState().closeMasteryGate();
                export const openGate = (...a) => useStore.getState().openMasteryGate(...a);
                export const resolveGate = (...a) => React.act(() => useStore.getState().resolveMasteryGate(...a));
                export const setLoadedProject = (id) => React.act(() => useStore.setState({ currentProjectId: id }));
                export const toasts = () => useStore.getState().toasts.map(t => t.message);
                export const clearToasts = () => useStore.setState({ toasts: [] });
                // What the feed does after an answer in the topic is saved.
                export const answerSaved = (id) => React.act(() => useStore.setState(s => ({
                    feedSavedByNode: { ...s.feedSavedByNode, [id]: (s.feedSavedByNode[id] ?? 0) + 1 },
                })));
                const h = React.createElement;
                function mount(el, node) {
                    const r = createRoot(el);
                    React.act(() => r.render(node));
                    return () => React.act(() => r.unmount());
                }
                // The feed holds 'done' and sets it from onDone; so does this.
                const Held = ({ card, done }) => {
                    const [isDone, setDone] = React.useState(done);
                    return h(CheckpointCard, { card, done: isDone, onDone: () => {
                        globalThis.__finish.calls.push(['onDone']); setDone(true);
                    } });
                };
                export const mountCard = (el, card, done = false) => mount(el, h(Held, { card, done }));
                // The card as the feed draws it: from the store, which keeps it while the learner is elsewhere.
                const Fed = () => {
                    const card = useStore(s => s.feedCards[0]);
                    const done = useStore(s => !!s.feedDone[card.key]);
                    return h(CheckpointCard, { card, done, onDone: (key) => useStore.getState().markFeedCardDone(key) });
                };
                export const seedFeed = (card, done = false) => React.act(() => useStore.setState({ feedCards: [card], feedDone: done ? { [card.key]: true } : {}, feedSavedByNode: {} }));
                export const mountFed = (el) => mount(el, h(Fed));
                export const reopenTopic = (id) => useStore.getState().reopenFeedTopic(id);
                /** As the course's own page does it. */
                export const updateTopic = (id, updates) => React.act(() => useStore.getState().updateNode(id, updates));
                export const skipTopic = (id) => React.act(() => useStore.getState().skipNode(id));
                /** The check passed in the dialog that the course's own page opened. */
                export const passedInCourse = (id) => React.act(async () => {
                    useStore.setState({ currentProjectId: 1 });
                    useStore.getState().openMasteryGate(id, 'Oven spring', false, 1);
                    await useStore.getState().resolveMasteryGate('completed', true, true);
                    useStore.setState({ currentProjectId: null });
                });
                /** Skipped in the dialog that another screen than the course or the stream opened. */
                export const skippedElsewhere = (id) => React.act(async () => {
                    useStore.getState().openMasteryGate(id, 'Oven spring', false, 1);
                    await useStore.getState().resolveMasteryGate('skipped');
                });
                /** The feed read again: the same place gets a newly composed card. \`done\`: closed on another screen. */
                export const readAgain = (card, done) => React.act(async () => useStore.setState(s => ({ feedCards: [card], feedDone: done ? { [card.key]: true } : s.feedDone })));
                /** The stream loaded anew, as \`getFeed\` has it. */
                export const loadFeed = () => React.act(() => useStore.getState().loadFeed());
                export const keepAnswer = (a) => React.act(() => writeAnswer(a));
                export const dropAnswer = (id) => React.act(async () => { forgetAnswer(id); });
                export const giveNow = (a) => React.act(() => giveAnswer(a).catch(() => null));
                /** What waits here went to the computer from another tab. */
                export const sentElsewhere = (id) => React.act(async () => {
                    window.dispatchEvent(new window.StorageEvent('storage', { key: 'terramentor.answers', newValue: '1.1 ' + id }));
                    forgetAnswer(id);
                });
                /** Facts as a course kept on this device has them. */
                export const byDevice = (facts) => { noteSource(new Response(null, { headers: { [MARK]: '1' } }), facts); return facts; };
                export const mountModal = (el, props) => mount(el, h(MasteryGateModal, {
                    isOpen: true, onClose: () => {}, nodeId: 11, nodeTitle: 'Oven spring', projectId: 1,
                    onPassed: () => {}, onMarkAnyway: () => globalThis.__finish.calls.push(['markAnyway']),
                    onSkip: () => globalThis.__finish.calls.push(['skip']), ...props,
                }));
                export const act = (fn) => React.act(fn);`,
            resolveDir: ROOT, loader: 'tsx',
        },
        // Packages bundled in, as tools/harness does: left external, an ESM-only
        // highlighter came back through require() without its default export.
        bundle: true, format: 'cjs', platform: 'browser', outfile,
        jsx: 'automatic', logLevel: 'error',
        nodePaths: [path.join(HERE, 'node_modules')],
        define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true', 'import.meta.env.MODE': '"test"' },
    });

    // Everything a browser has and Node does not (DOMParser, Range, CSS…),
    // read at import by the libraries the components bundle. This is a process
    // of its own (run-gates spawns each suite), so the globals end with it.
    for (const k of Object.getOwnPropertyNames(window)) {
        if (!(k in g)) {
            try { Object.defineProperty(g, k, { value: window[k], configurable: true, writable: true }); } catch { /* not copyable */ }
        }
    }
    // Node's own `navigator` is a getter: it is redefined, not assigned.
    Object.defineProperty(g, 'navigator', { value: window.navigator, configurable: true, writable: true });
    Object.assign(g, {
        window, document: window.document, HTMLElement: window.HTMLElement,
        Element: window.Element, Node: window.Node, MutationObserver: window.MutationObserver,
        ResizeObserver: window.ResizeObserver, KeyboardEvent: window.KeyboardEvent, MouseEvent: window.MouseEvent,
        getComputedStyle: window.getComputedStyle.bind(window),
        requestAnimationFrame: (cb) => setTimeout(cb, 0), cancelAnimationFrame: (id) => clearTimeout(id),
        localStorage: window.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
    });
    const app = require(outfile);
    await app.ready();
    const doc = window.document;

    // A button's fill, read from the vocabulary's own classes (most specific match).
    const VARIANTS = Object.entries(app.CONTROL_VARIANT).map(([v, cls]) => [v, cls.split(/\s+/).filter(Boolean)]);
    const fillOf = (btn) => {
        const have = new Set(btn.className.split(/\s+/));
        const hits = VARIANTS.filter(([, cls]) => cls.every(c => have.has(c))).sort((a, b) => b[1].length - a[1].length);
        return hits[0]?.[0] ?? 'none';
    };
    const buttonsIn = (el) => [...el.querySelectorAll('button')]
        .map(b => ({ el: b, label: (b.textContent || '').trim(), fill: fillOf(b), icon: !!b.querySelector('svg') }))
        .filter(b => b.label);
    const describe = (bs) => bs.map(b => `${b.label}[${b.fill}]`).join(' | ') || '(no buttons)';

    /** Closes the topic without a pass. The words a learner reads on such a button. */
    const FINISH_WITHOUT_PROOF = /^(Complete topic|Mark done anyway|Mark done without the check|Skip|Skip topic|Skip this topic)$/;
    const CHECK = /^Take the mastery check$/;
    /** One action, one name: the check's ways out read as the card's do. */
    const SAME_NAMES = /^(Skip topic|Mark done without the check)$/;
    const settle = async (ms = 0) => { await app.act(async () => { await new Promise(r => setTimeout(r, ms)); }); };

    const harness = (over = {}) => {
        g.__finish = {
            calls: [],
            updateNode: async () => ({ id: 11 }),
            draw: async () => ({ questions: [], bankSize: 0, status: 'in_progress', minQuestions: 4 }),
            submit: async () => ({ score: 1, total: 4, passed: false, passThreshold: 0.8 }),
            ...over,
        };
        return g.__finish;
    };
    const card = (over = {}) => ({
        key: 'checkpoint-11', kind: 'checkpoint', nodeId: 11, nodeTitle: 'Oven spring', projectId: 1,
        projectName: 'How Bread Rises', projectColor: '#3B82F6',
        feedCorrect: 1, feedTotal: 2, masteryScore: 0.4, eligible: false, borrowedEstimate: false, borrowedFrom: null,
        gateMode: 'advisory', scheduledEnd: null, isOverdue: false, deadline: null, nodeStatus: 'in_progress',
        ...over,
    });
    const host = () => { const el = doc.createElement('div'); doc.body.append(el); return el; };
    const withCard = async (c, fn, done = false) => {
        const el = host();
        const unmount = app.mountCard(el, c, done);
        await settle();
        try { await fn(el); } finally { unmount(); el.remove(); }
    };
    const inFeed = async (fn) => {
        const el = host();
        const unmount = app.mountFed(el);
        await settle(20);
        try { await fn(el); } finally { unmount(); el.remove(); }
    };
    const click = async (btn) => { await app.act(async () => { btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); }); await settle(); };

    /** What the card says: its one sentence. */
    const said = (el) => (el.querySelector('[data-topic-end]')?.textContent || '').trim();

    // -- 1. the chapter's end card, every gate mode x topic state -------------------
    console.log('\n--- the end card: one sentence and one main button in every state ---');
    // Written out here, not read from topicEnd.ts: a table that agreed with
    // itself would pass whatever it said.
    const T = {
        check: 'Take the mastery check', complete: 'Complete topic', done: 'Mark done without the check', skip: 'Skip topic',
    };
    const REFUSED = 'Your answers do not prove this topic yet: pass the mastery check to prove it.';
    const FAILED = 'You have not passed the mastery check yet: try again when you are ready.';
    const LIFTED = 'Your cards and drills are going well: pass the mastery check to prove you know this topic.';
    const HEAD_START = 'You had a head start on this topic: the mastery check shows if you know it.';
    const SKIPPED_CHECK = 'You skipped this topic, but you can still take its mastery check.';
    const SKIPPED_PROVEN = 'You skipped this topic, but your answers prove you know it.';
    const UNPROVEN = 'Completed, but not proven yet: pass the mastery check to prove it.';
    const PROVEN = 'Your answers prove you know this topic.';
    const COMPLETED_PROVEN = 'Topic completed: your answers prove you know it.';
    const FRESH = { nodeStatus: 'not_started', feedTotal: 0, feedCorrect: 0, masteryScore: 0 };
    const WON = { eligible: true, masteryScore: 0.9 };
    const seeded = { masteryScore: 0.5, borrowedEstimate: true, borrowedFrom: 'placement' };
    // [mode, state, facts, the sentence, the filled button, the outlined ones]
    const TABLE = [];
    for (const [mode, intro, out] of [
        ['advisory', 'The mastery check is optional: a short test that shows if you know this topic.', T.done],
        ['enforced', 'To finish this topic, pass its mastery check, a short test.', T.skip],
    ]) {
        TABLE.push(
            [mode, 'not started', FRESH, intro, T.check, [out]],
            [mode, 'in progress', {}, intro, T.check, [out]],
            [mode, 'head start', { nodeStatus: 'not_started', ...seeded }, HEAD_START, T.check, [out]],
            [mode, 'practice says known', { practiceLifted: true, masteryScore: 0.9 }, LIFTED, T.check, [out]],
            [mode, 'check failed', { checkFailed: true }, FAILED, T.check, [out]],
            [mode, 'check failed, practice says known', { checkFailed: true, practiceLifted: true }, FAILED, T.check, [out]],
            [mode, 'proven', WON, PROVEN, T.complete, []],
            [mode, 'skipped', { nodeStatus: 'skipped' }, SKIPPED_CHECK, null, [T.check]],
            [mode, 'skipped, proven', { nodeStatus: 'skipped', ...WON }, SKIPPED_PROVEN, null, [T.complete]],
            [mode, 'completed without proof', { nodeStatus: 'completed' }, UNPROVEN, null, [T.check]],
            [mode, 'completed, proven', { nodeStatus: 'completed', ...WON }, COMPLETED_PROVEN, null, []],
        );
    }
    TABLE.push(
        ['off', 'in progress', {}, 'Complete this topic when you are ready to move on.', T.complete, []],
        ['off', 'head start', seeded, 'Complete this topic when you are ready to move on.', T.complete, []],
        ['off', 'proven', WON, PROVEN, T.complete, []],
        ['off', 'skipped', { nodeStatus: 'skipped' }, 'You skipped this topic, but you can still complete it.', null, [T.complete]],
        ['off', 'skipped, proven', { nodeStatus: 'skipped', ...WON }, SKIPPED_PROVEN, null, [T.complete]],
        ['off', 'completed', { nodeStatus: 'completed' }, 'Topic completed', null, []],
        ['off', 'completed, proven', { nodeStatus: 'completed', ...WON }, COMPLETED_PROVEN, null, []],
    );
    const labels = (bs) => bs.map(b => b.label).join(' | ');
    for (const [mode, state, over, sentence, main, others] of TABLE) {
        harness();
        // Numbers and a passed deadline on every one, so a figure that came back would show.
        await withCard(card({ gateMode: mode, isOverdue: true, deadline: { daysLeft: 5, paceStatus: null }, ...over }), async (el) => {
            const bs = buttonsIn(el);
            check(`${mode}, ${state}: the one sentence`,
                el.querySelectorAll('[data-topic-end]').length === 1 && said(el) === sentence, said(el));
            check(`${mode}, ${state}: ${main ? `"${main}" is filled` : 'nothing is filled'}, ${others.length ? `"${others}" is outlined` : 'nothing else'}`,
                labels(bs.filter(b => b.fill === 'primary')) === (main ?? '')
                && labels(bs.filter(b => b.fill === 'neutral')) === others.join(' | ')
                && bs.length === (main ? 1 : 0) + others.length, describe(bs));
            check(`${mode}, ${state}: the stream hears whether the card fills a button`,
                app.endFilled(card().key) === !!main, String(app.endFilled(card().key)));
            check(`${mode}, ${state}: no figure and no bar on the card`,
                !/\d/.test(el.textContent) && !el.querySelector('[role=progressbar], [role=meter]'), el.textContent.slice(0, 200));
            check(`${mode}, ${state}: no answers, so no way into an empty evidence view`,
                !/See the evidence/.test(el.textContent), el.textContent.slice(0, 200));
        });
    }
    {
        harness({ getEvidenceTrail: async () => { throw new Error('offline'); } });
        app.clearToasts();
        await withCard(card({ evidenceCount: 3 }), async (el) => {
            const b = buttonsIn(el).find(x => x.label === 'See the evidence (3)');
            check('with answers, the numbers are one quiet press away', b?.fill === 'quiet', describe(buttonsIn(el)));
            if (b) await click(b.el);
            check('…which reads this topic\'s evidence, and shows an error when it cannot',
                g.__finish.calls.some(c => c[0] === 'getEvidenceTrail' && c[1] === 11)
                && app.toasts().includes("Couldn't load the evidence"), JSON.stringify([g.__finish.calls, app.toasts()]));
        });
    }
    {
        // The numbers opened, closed while a re-read is on its way: it stays closed.
        const trail = { nodeId: 11, nodeTitle: 'Oven spring', count: 1, shakyCount: 0, shaky: [], threshold: 0.85, rows: [], steps: [],
            estimate: { level: 'learning', score: 0.4, answersScore: 0.4, practiceTotal: 0, practiceRight: 0 } };
        let disabledAtOpen = null;
        const h = harness({ getEvidenceTrail: async () => {
            await new Promise(r => setTimeout(r, 40));
            disabledAtOpen ??= [...doc.querySelectorAll('button')].find(x => /See the evidence/.test(x.textContent))?.disabled;
            return trail;
        } });
        await withCard(card({ evidenceCount: 1, ...WON }), async (el) => {
            const asked = [];
            h.facts = async (id) => { asked.push(id); return { ...card(), eligible: false, evidenceCount: 0 }; };
            const b = buttonsIn(el).find(x => /^See the evidence/.test(x.label));
            b?.el.focus();
            for (let i = 0; b && i < 2; i++) await app.act(async () => { b.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
            await settle(100);
            check('two presses while it loads read the evidence once', g.__finish.calls.filter(c => c[0] === 'getEvidenceTrail').length === 1, JSON.stringify(g.__finish.calls));
            const dialog = () => doc.querySelector('[role=dialog]');
            check('…and opens it where the learner is', !!dialog(), doc.body.textContent.slice(0, 200));
            check('…from a button never disabled, so focus can come back to it', disabledAtOpen === false, String(disabledAtOpen));
            // A report made in the dialog voids the last answer.
            await app.act(async () => { window.dispatchEvent(new window.Event('evidence-changed')); });
            await settle(500);
            check('a report while it is open: the card waits, and the dialog (with its Undo) stays', !!dialog() && asked.length === 0, `asked ${asked.length}`);
            await app.act(async () => { doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
            await settle(400);
            check('closed: the card asks again, and no longer claims a proof', !dialog() && asked.length === 1
                && said(el) === 'The mastery check is optional: a short test that shows if you know this topic.' && !/See the evidence/.test(el.textContent), `${asked.length} · ${said(el)}`);
        });
        h.facts = async () => card({ evidenceCount: 1 });
        await withCard(card({ evidenceCount: 1 }), async (el) => {
            const b = buttonsIn(el).find(x => /^See the evidence/.test(x.label));
            b?.el.focus();
            if (b) await click(b.el);
            await settle(100);
            const dlg = doc.querySelector('[role=dialog]');
            check('open: the focus is in the dialog', !!dlg && dlg.contains(doc.activeElement), doc.activeElement?.outerHTML.slice(0, 120));
            await app.act(async () => { doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
            await settle(100);
            check('closed: the focus is back on the button that opened it', doc.activeElement === b?.el, doc.activeElement?.outerHTML.slice(0, 120));
        });
    }
    for (const [what, c, claims] of [['open and proven', WON, true], ['completed and proven', { ...WON, nodeStatus: 'completed' }, true], ['not proven', {}, false]]) {
        const h = harness();
        await withCard(card({ gateMode: 'enforced', ...c }), async (el) => {
            let asked = 0;
            h.facts = async () => { asked++; return { ...card({ gateMode: 'enforced', ...c }), eligible: false }; };
            await app.act(async () => { for (let i = 0; i < 3; i++) window.dispatchEvent(new window.Event('evidence-changed')); });
            await settle(500);
            check(claims ? `${what}, then a report voids an answer: asked once, and the proof is no longer claimed` : `${what}: evidence moving elsewhere asks nothing`,
                claims ? asked === 1 && !/answers prove/.test(said(el)) : asked === 0, `${asked} · ${said(el)}`);
            if (!claims) return;
            h.facts = async () => card({ gateMode: 'enforced', ...c });
            await app.act(async () => { window.dispatchEvent(new window.Event('evidence-changed')); });
            await settle(500);
            check(`${what}: the report undone, the proof is claimed again`, /answers prove/.test(said(el)), said(el));
        });
    }
    // Marked done, and the server not heard from yet: how it closed is not known,
    // so the card claims neither a completion nor a proof.
    for (const mode of ['off', 'advisory', 'enforced']) {
        harness();
        await withCard(card({ gateMode: mode }), async (el) => {
            check(`${mode}, closed and no word from the server: it says closed, and offers nothing`,
                said(el) === 'This topic is closed.' && buttonsIn(el).length === 0, `${said(el)} · ${describe(buttonsIn(el))}`);
        }, true);
    }
    // Back on the feed after leaving it: `feedDone` is the store's and outlives
    // the card, which mounts again with done=true, no memory of how it closed,
    // and the numbers it was composed with. The server's fresh facts say how.
    for (const mode of ['advisory', 'enforced']) {
        const stale = { gateMode: mode, nodeStatus: 'in_progress' };
        const fresh = { feedCorrect: 1, feedTotal: 3, masteryScore: 0.3, eligible: false, borrowedEstimate: false, borrowedFrom: null, gateMode: mode };
        harness({ facts: async () => ({ ...fresh, nodeStatus: 'skipped' }) });
        await withCard(card(stale), async (el) => {
            await settle(10);
            const text = el.textContent || '';
            check(`${mode}, skipped, card mounted again: it says skipped, not "Topic completed"`,
                said(el) === SKIPPED_CHECK, text.slice(0, 160));
        }, true);
        harness({ facts: async () => ({ ...fresh, nodeStatus: 'completed' }) });
        await withCard(card(stale), async (el) => {
            await settle(10);
            const text = el.textContent || '';
            check(`${mode}, marked done without the check, card mounted again: still not proven, check on offer`,
                said(el) === UNPROVEN
                && buttonsIn(el).some(b => CHECK.test(b.label)), `${text.slice(0, 160)} · ${describe(buttonsIn(el))}`);
        }, true);
        harness({ facts: async () => ({ ...fresh, masteryScore: 0.95, eligible: true, nodeStatus: 'completed' }) });
        await withCard(card(stale), async (el) => {
            await settle(10);
            check(`${mode}, passed, card mounted again: "Topic completed"`,
                said(el) === COMPLETED_PROVEN, (el.textContent || '').slice(0, 160));
        }, true);
    }
    console.log('\n--- the end card: each way out does what it says, in one press ---');
    {
        const h = harness();
        await withCard(card({ gateMode: 'advisory' }), async (el) => {
            const b = buttonsIn(el).find(x => x.label === 'Mark done without the check');
            const before = app.endFilled(card().key);
            if (b) await click(b.el);
            const put = h.calls.find(c => c[0] === 'updateNode');
            check('advisory: "Mark done without the check" completes it with the override, no refusal in between',
                !!put && put[2]?.status === 'completed' && put[2]?.override === true, JSON.stringify(h.calls));
            const after = el.textContent || '';
            check('advisory: once marked done that way, the card says it is not proven, not "Topic completed"',
                said(el) === UNPROVEN, after.slice(0, 200));
            check('…and the stream hears that it fills no button any more', before === true && app.endFilled(card().key) === false,
                `${before} -> ${app.endFilled(card().key)}`);
            const later = buttonsIn(el).find(x => CHECK.test(x.label));
            if (later) await click(later.el);
            const opened = app.gate();
            check('advisory: marked done, the check can still be taken from the card',
                opened.isOpen && opened.nodeId === 11, describe(buttonsIn(el)));
            // The retake passes and the modal is closed with its own button.
            h.facts = async () => ({ feedCorrect: 6, feedTotal: 6, masteryScore: 0.92, eligible: true,
                borrowedEstimate: false, borrowedFrom: null, nodeStatus: 'completed', gateMode: 'advisory' });
            await app.act(async () => { app.closeGate(); });
            await settle(20);
            const proved = el.textContent || '';
            check('advisory: marked done, then the check passed: the card reads "Topic completed"',
                said(el) === COMPLETED_PROVEN, proved.slice(0, 200));
        });
    }
    {
        const h = harness();
        await withCard(card({ gateMode: 'enforced' }), async (el) => {
            const b = buttonsIn(el).find(x => x.label === 'Skip topic');
            if (b) await click(b.el);
            const puts = h.calls.filter(c => c[0] === 'updateNode');
            check('enforced: "Skip topic" skips it, and never asks to complete it',
                puts.length === 1 && puts[0][2]?.status === 'skipped', JSON.stringify(h.calls));
        });
    }
    {
        harness();
        await withCard(card({ gateMode: 'advisory' }), async (el) => {
            const b = buttonsIn(el).find(x => CHECK.test(x.label));
            if (b) await click(b.el);
            const opened = app.gate();
            check('the check opens the mastery check right here, on this topic',
                opened.isOpen && opened.nodeId === 11, JSON.stringify(opened));
            app.closeGate();
        });
    }

    // The card believed the topic proven and the server refused (the estimate
    // moved since): the refusal must hand the learner the check, not a row of equals.
    console.log('\n--- the end card: a refused completion offers the check ---');
    for (const mode of ['advisory', 'enforced']) {
        harness({
            updateNode: async () => {
                const e = new Error('Not proven yet');
                e.data = { mastery_gate: true, advisory: mode === 'advisory', mastery_score: 0.7, threshold: 0.85 };
                throw e;
            },
        });
        await withCard(card({ gateMode: mode, eligible: true, masteryScore: 0.86 }), async (el) => {
            const done = buttonsIn(el).find(x => x.label === 'Complete topic');
            if (done) await click(done.el);
            const bs = buttonsIn(el);
            const primaries = bs.filter(b => b.fill === 'primary');
            check(`${mode}, refused: the refusal is said`, said(el) === REFUSED && !!el.querySelector('[role=alert]'), (el.textContent || '').slice(0, 200));
            check(`${mode}, refused: the mastery check is the one primary`,
                primaries.length === 1 && CHECK.test(primaries[0].label), describe(bs));
            check(`${mode}, refused: the ways out are outlined`,
                bs.filter(b => FINISH_WITHOUT_PROOF.test(b.label)).every(b => b.fill === 'neutral'), describe(bs));
        });
    }
    const refuse = (advisory) => async () => {
        const e = new Error('Not proven yet');
        e.data = { mastery_gate: true, advisory, mastery_score: 0.4, threshold: 0.85 };
        throw e;
    };
    {
        // Composed while the gate was off, refused after it was switched on.
        harness({ updateNode: refuse(true) });
        await withCard(card({ gateMode: 'off' }), async (el) => {
            const done = buttonsIn(el).find(x => x.label === 'Complete topic');
            if (done) await click(done.el);
            const bs = buttonsIn(el);
            const primaries = bs.filter(b => b.fill === 'primary');
            check('composed with the gate off, then refused: the refusal is said',
                said(el) === REFUSED, (el.textContent || '').slice(0, 200));
            check('composed with the gate off, then refused: the check leads and the way out is the mode the server named',
                primaries.length === 1 && CHECK.test(primaries[0].label)
                && bs.some(b => b.label === 'Mark done without the check' && b.fill === 'neutral'), describe(bs));
        });
    }
    {
        // Refused, then more answers prove it: completing leads again.
        const h = harness({ updateNode: refuse(false) });
        await withCard(card({ gateMode: 'enforced', eligible: true, masteryScore: 0.86 }), async (el) => {
            const done = buttonsIn(el).find(x => x.label === 'Complete topic');
            if (done) await click(done.el);
            h.facts = async () => ({ feedCorrect: 6, feedTotal: 6, masteryScore: 0.92, eligible: true,
                borrowedEstimate: false, borrowedFrom: null, nodeStatus: 'in_progress' });
            await app.answerSaved(11);
            await settle(20);
            const bs = buttonsIn(el);
            const primaries = bs.filter(b => b.fill === 'primary');
            check('refused, then proven by later answers: the refusal is gone and completing leads again',
                said(el) === PROVEN
                && primaries.length === 1 && primaries[0].label === 'Complete topic', describe(bs));
        });
    }

    {
        // Facts asked for BEFORE a refusal and answered after it are older than
        // the refusal: they must not put "Complete topic" back.
        const h = harness({ updateNode: refuse(false) });
        let answer;
        h.facts = () => new Promise(r => { answer = r; });
        await withCard(card({ gateMode: 'enforced', eligible: true, masteryScore: 0.86 }), async (el) => {
            await app.answerSaved(11);
            const done = buttonsIn(el).find(x => x.label === 'Complete topic');
            if (done) await click(done.el);
            await app.act(async () => { answer?.({ feedCorrect: 5, feedTotal: 6, masteryScore: 0.86, eligible: true,
                borrowedEstimate: false, borrowedFrom: null, nodeStatus: 'in_progress', gateMode: 'enforced' }); });
            await settle(20);
            const bs = buttonsIn(el);
            check('refused while older facts were on the way: the refusal stands when they land',
                said(el) === REFUSED && !bs.some(b => b.label === 'Complete topic'), describe(bs));
        });
    }
    {
        // The setting changed after the card was composed: fresh facts carry the mode now.
        const h = harness();
        await withCard(card({ gateMode: 'enforced' }), async (el) => {
            h.facts = async () => ({ feedCorrect: 2, feedTotal: 3, masteryScore: 0.5, eligible: false,
                borrowedEstimate: false, borrowedFrom: null, nodeStatus: 'in_progress', gateMode: 'advisory' });
            await app.answerSaved(11);
            await settle(20);
            const bs = buttonsIn(el);
            check('composed enforced, facts now say advisory: the card offers what advisory allows',
                bs.some(b => b.label === 'Mark done without the check') && !bs.some(b => b.label === 'Skip topic'), describe(bs));
        });
    }
    {
        // A pass closed with the modal's own X tells the card nothing: it asks again.
        const h = harness();
        await withCard(card({ gateMode: 'enforced' }), async (el) => {
            const b = buttonsIn(el).find(x => CHECK.test(x.label));
            if (b) await click(b.el);
            h.facts = async () => ({ feedCorrect: 2, feedTotal: 3, masteryScore: 0.9, eligible: true,
                borrowedEstimate: false, borrowedFrom: null, nodeStatus: 'in_progress', gateMode: 'enforced' });
            await app.act(async () => { app.closeGate(); });
            await settle(20);
            const primaries = buttonsIn(el).filter(x => x.fill === 'primary');
            check('the check passed and its modal closed with X: completing leads on the card',
                primaries.length === 1 && primaries[0].label === 'Complete topic', describe(buttonsIn(el)));
        });
    }

    console.log('\n--- the end card: it says how the topic ended, whoever ended it ---');
    {
        harness();
        await withCard(card({ gateMode: 'enforced' }), async (el) => {
            const b = buttonsIn(el).find(x => x.label === 'Skip topic');
            if (b) await click(b.el);
            const text = el.textContent || '';
            check('"Skip topic" pressed: the card says skipped, not completed',
                said(el) === SKIPPED_CHECK, text.slice(0, 200));
        });
    }
    for (const [what, how, want] of [
        ['skipped inside the check', { outcome: 'skipped', proven: false }, SKIPPED_CHECK],
        ['marked done inside the check', { outcome: 'completed', proven: false }, UNPROVEN],
        ['passed the check', { outcome: 'completed', proven: true }, COMPLETED_PROVEN],
    ]) {
        harness();
        await withCard(card({ gateMode: 'advisory' }), async (el) => {
            const b = buttonsIn(el).find(x => CHECK.test(x.label));
            if (b) await click(b.el);
            const resolved = app.gate().onResolved;
            app.closeGate();
            if (resolved) await app.act(async () => { resolved(how); });
            await settle();
            const text = el.textContent || '';
            check(`${what}: the card says so`, said(el) === want, text.slice(0, 200));
        });
    }

    console.log('\n--- the end card: narrow and wide ---');
    for (const [what, over, count] of [
        ['advisory, unproven', { gateMode: 'advisory' }, 2],
        ['enforced, unproven', { gateMode: 'enforced' }, 2],
        ['proven', { gateMode: 'advisory', eligible: true, masteryScore: 0.9 }, 1],
    ]) {
        for (const [size, px] of [['a phone (300px)', 300], ['a desktop (800px)', 800]]) {
            g.__width = px;
            harness();
            await withCard(card(over), async (el) => {
                const bs = buttonsIn(el);
                const narrow = px < 28 * 16;
                const primaryAt = bs.findIndex(b => b.fill === 'primary');
                check(`${what}, ${size}: the primary is ${narrow ? 'first, on top' : 'last, at the end'} in the DOM and the tab order`,
                    bs.length === count && primaryAt === (narrow ? 0 : bs.length - 1), describe(bs));
                check(`${what}, ${size}: ${narrow ? 'every button spans the card' : 'no button spans the card'}`,
                    bs.every(b => b.el.classList.contains('w-full') === narrow), describe(bs));
            });
        }
    }
    g.__width = 0;

    console.log('\n--- the end card without the computer ---');
    const WAITS = 'You can finish this topic once your computer can be reached.';
    const keep = (id, at = 0) => (id == null ? g.localStorage.removeItem('terramentor.courses')
        : g.localStorage.setItem('terramentor.courses', JSON.stringify([{ id, uuid: 'kept-course', tag: 'a tag', name: 'How Bread Rises', at }])));
    // With the computer back a kept course looks for its files, which are none here.
    const loud = console.error;
    console.error = (...a) => { if (!String(a[0]).startsWith('[courses]')) loud(...a); };
    const works = (bs) => labels(bs.filter(b => !b.el.disabled));
    // `says` null: what it said before.
    for (const [what, over, kept, live, says] of [
        ['advisory, unproven, a course kept here', { gateMode: 'advisory' }, 1, T.check, null],
        ['enforced, unproven, a course kept here', { gateMode: 'enforced' }, 1, T.check, null],
        ['advisory, unproven, another course is kept', { gateMode: 'advisory' }, 2, '', WAITS],
        ['enforced, unproven, no course is kept', { gateMode: 'enforced' }, null, '', WAITS],
        ['skipped, a course kept here', { gateMode: 'enforced', nodeStatus: 'skipped' }, 1, T.check, null],
        ['skipped, no course is kept', { gateMode: 'enforced', nodeStatus: 'skipped' }, null, '', WAITS],
        ['proven, a course kept here', { gateMode: 'enforced', eligible: true, masteryScore: 0.9 }, 1, '', WAITS],
        ['the check switched off', { gateMode: 'off' }, 1, '', WAITS],
        ['completed without proof, a course kept here', { nodeStatus: 'completed' }, 1, T.check, null],
        // Finished already: "you can finish this topic" would be wrong of it.
        ['completed without proof, no course is kept', { nodeStatus: 'completed' }, null, '', null],
        ['completed, proven, no course is kept', { nodeStatus: 'completed', eligible: true, masteryScore: 0.9 }, null, '', null],
    ]) {
        const h = harness();
        keep(kept);
        await withCard(card(over), async (el) => {
            const before = buttonsIn(el), sentence = said(el), fills = app.endFilled(card().key);
            check(`${what}: everything works while the computer is there`, before.every(b => !b.el.disabled) && sentence !== WAITS, describe(before));
            await app.computer(false);
            const bs = buttonsIn(el);
            check(`${what}: without it, ${live ? 'only the check can be pressed' : 'nothing can be pressed'}, and every button stays in its place`,
                works(bs) === live && describe(bs) === describe(before), `works: ${works(bs) || '(none)'} · ${describe(bs)}`);
            check(`${what}: the card says ${says ? 'what it waits for' : 'what it said'}`, said(el) === (says ?? sentence), said(el));
            check(`${what}: the stream's own way onward is ${fills && live ? 'still outlined' : 'filled'}`, app.endFilled(card().key) === (fills && !!live), String(app.endFilled(card().key)));
            for (const b of bs) if (b.el.disabled) await click(b.el);
            check(`${what}: a press on a greyed one asks the computer for nothing`, !h.calls.some(c => c[0] === 'updateNode' || c[0] === 'skipNode'), JSON.stringify(h.calls));
            await app.computer(true);
            const after = buttonsIn(el);
            check(`${what}: with the computer back everything works again`, after.every(b => !b.el.disabled) && said(el) === sentence && app.endFilled(card().key) === fills, describe(after));
        });
    }
    {
        // A refusal is an alert; what the card waits for is not one.
        harness({ updateNode: async () => { throw Object.assign(new Error('no'), { data: { mastery_gate: true, advisory: false } }); } });
        keep(null);
        await withCard(card({ gateMode: 'enforced', ...WON }), async (el) => {
            await click(buttonsIn(el)[0].el);
            check('control: a refusal is said as an alert', said(el) === REFUSED && !!el.querySelector('[data-topic-end][role=alert]'), el.innerHTML.slice(0, 300));
            await app.computer(false);
            check('...and what the card waits for is said without one', said(el) === WAITS && !el.querySelector('[role=alert]'), el.innerHTML.slice(0, 300));
            await app.computer(true);
        });
    }
    keep(null);
    console.error = loud;

    console.log('\n--- the end card: the computer does not pass the check this device had passed ---');
    const FACTS = { feedCorrect: 2, feedTotal: 3, masteryScore: 0.9, eligible: true, borrowedEstimate: false, borrowedFrom: null, nodeStatus: 'completed', gateMode: 'enforced' };
    const passHere = async (el, h, facts = async () => FACTS) => {
        h.facts = facts;
        await click(buttonsIn(el).find(x => CHECK.test(x.label)).el);
        const resolved = app.gate().onResolved;
        app.closeGate();
        await app.act(async () => { resolved({ outcome: 'completed', proven: true }); });
        await settle(20);
    };
    const TO_PROVE = 'To finish this topic, pass its mastery check, a short test.';
    {
        const h = harness();
        let asks = 0;
        app.seedFeed(card({ gateMode: 'enforced' }));
        await inFeed(async (el) => {
            await passHere(el, h);
            check('control: passed on this device, the card says so', said(el) === COMPLETED_PROVEN, said(el));
            h.facts = () => { asks++; return new Promise(() => { }); };
            await app.act(async () => { app.reopenTopic(11); });
            check('open again: it claims no proof from that moment, before the computer has said more', said(el) === TO_PROVE && app.endFilled(card().key) === true, said(el));
            check('...its check can be taken again', works(buttonsIn(el)).includes(T.check), describe(buttonsIn(el)));
            check('...and it asks the computer how the topic stands', asks === 1, String(asks));
        });
        await inFeed(async (el) => { check('drawn again meanwhile, it does not claim it either', said(el) === TO_PROVE, said(el)); });
    }
    const never = () => new Promise(() => { });
    const gone = async () => { throw Object.assign(new Error('no'), { status: 404 }); };
    const silent = async () => { throw new Error('no'); };
    const CLOSED = 'This topic is closed.';
    for (const [what, facts, want] of [['its topic is gone', gone, CLOSED], ['nothing can be asked', silent, COMPLETED_PROVEN]]) {
        const h = harness();
        app.seedFeed(card({ gateMode: 'enforced' }));
        await inFeed(async (el) => {
            await passHere(el, h);
            h.facts = facts;
            await app.answerSaved(11);
            await settle(20);
            check(`asked again when ${what}: the card says "${want}"`, said(el) === want, said(el));
            await app.act(async () => { app.reopenTopic(11); });
            await settle(20);
            const again = what === 'its topic is gone' ? CLOSED : TO_PROVE;
            check(`...and "${again}" once the computer has not taken the check`, said(el) === again && (buttonsIn(el).length === 0) === (again === CLOSED), `${said(el)} ${describe(buttonsIn(el))}`);
        });
        if (facts === gone) await inFeed(async (el) => { check('...drawn again, too', said(el) === CLOSED && buttonsIn(el).length === 0, said(el)); });
    }
    for (const [what, over] of [['open', {}], ['proven', WON], ['skipped', { nodeStatus: 'skipped' }]]) {
        const h = harness({ facts: gone });
        await withCard(card({ gateMode: 'enforced', ...over }), async (el) => {
            await app.answerSaved(11);
            await settle(20);
            check(`${what}, and its topic is gone: nothing is offered`, said(el) === CLOSED && buttonsIn(el).length === 0 && app.endFilled(card().key) === false, `${said(el)} ${describe(buttonsIn(el))}`);
            h.facts = async () => ({ ...FACTS, nodeStatus: 'in_progress', eligible: false });
            await app.answerSaved(11);
            await settle(20);
            check('...until it is back', said(el) === TO_PROVE && works(buttonsIn(el)).includes(T.check), said(el));
        });
    }
    {
        // The learner is on another screen when the computer says it.
        const h = harness();
        app.seedFeed(card({ gateMode: 'enforced' }));
        await inFeed(async (el) => {
            await passHere(el, h);
            check('control: passed on this device, the card in the feed says so', said(el) === COMPLETED_PROVEN, said(el));
        });
        h.facts = never;
        await app.act(async () => { app.reopenTopic(11); });
        await inFeed(async (el) => { check('opened again while the feed was off screen: it claims no proof', said(el) === TO_PROVE && works(buttonsIn(el)).includes(T.check), said(el)); });
        // All it has is that it closed the topic itself.
        app.seedFeed(card({ gateMode: 'enforced' }));
        await inFeed(async (el) => {
            await passHere(el, h, silent);
            check('control: passed on this device with nobody to ask, the card says so', said(el) === COMPLETED_PROVEN, said(el));
            await app.act(async () => { app.reopenTopic(11); });
            await settle(20);
            check('...and takes that back too when it is open again', said(el) === TO_PROVE && works(buttonsIn(el)).includes(T.check), said(el));
        });
        // Read again without the computer, the feed itself has the topic as proven.
        app.seedFeed(card({ gateMode: 'enforced', nodeStatus: 'completed', ...WON }));
        let asks = 0;
        h.facts = () => { asks++; return never(); };
        await inFeed(async (el) => {
            await app.act(async () => { app.reopenTopic(11); });
            check('one the feed was told is proven claims nothing either', said(el) === TO_PROVE, said(el));
            check('...and asks, though it never had to before', asks === 1, String(asks));
        });
    }

    console.log('\n--- the end card: the feed is read again after the topic was closed ---');
    for (const [what, facts] of [['the facts it asked for then', async () => FACTS], ['only that it closed the topic itself', silent]]) {
        for (const [now, over] of [['before the check', {}], ['after it', { nodeStatus: 'completed', ...WON }]]) {
            const h = harness();
            app.seedFeed(card({ gateMode: 'enforced' }));
            await inFeed(async (el) => {
                await passHere(el, h, facts);
                check(`control: passed, with ${what}`, said(el) === COMPLETED_PROVEN, said(el));
                h.facts = never;
                await app.readAgain(card({ gateMode: 'enforced', ...over }));
                check(`...a card composed ${now} takes its place: it says the same until the computer answers`, said(el) === COMPLETED_PROVEN, said(el));
                h.facts = async () => ({ ...FACTS, eligible: false });
                await app.answerSaved(11);
                await settle(20);
                check('...and then what the computer says', said(el) !== COMPLETED_PROVEN && said(el) !== CLOSED, said(el));
                h.facts = never;
                await app.act(async () => { app.reopenTopic(11); });
                check('...open again, it claims no proof', said(el) === TO_PROVE, said(el));
                await app.readAgain(card({ gateMode: 'enforced' }), true);
                check('...nor when it is closed on another screen after that', said(el) === CLOSED, said(el));
            });
        }
    }
    {
        // Heard while the topic was open: no word on how it was closed since.
        const h = harness({ facts: async () => ({ ...FACTS, nodeStatus: 'in_progress' }) });
        app.seedFeed(card({ gateMode: 'enforced' }));
        await inFeed(async (el) => {
            await app.answerSaved(11);
            await settle(20);
            check('control: proven by answers, and open', describe(buttonsIn(el)) === `${T.complete}[primary]`, describe(buttonsIn(el)));
            h.facts = never;
            await app.readAgain(card({ gateMode: 'enforced' }), true);
            check('closed on another screen as the feed is read again: it is not offered', said(el) === CLOSED && buttonsIn(el).length === 0, `${said(el)} ${describe(buttonsIn(el))}`);
        });
        // The feed read again while the topic is open: the new card's own facts are the newer ones.
        h.facts = async () => ({ ...FACTS, nodeStatus: 'in_progress' });
        app.seedFeed(card({ gateMode: 'enforced' }));
        await inFeed(async (el) => {
            await app.answerSaved(11);
            await settle(20);
            h.facts = never;
            await app.readAgain(card({ gateMode: 'enforced' }));
            check('open, and the feed read again: what the card before had heard is gone', said(el) === TO_PROVE && works(buttonsIn(el)).includes(T.check), said(el));
        });
    }

    console.log('\n--- the end card: this device\'s copy of the course is older than what the computer said ---');
    console.error = (...a) => { if (!String(a[0]).startsWith('[courses]')) loud(...a); };
    keep(1);
    const OLDER = { ...FACTS, eligible: false, nodeStatus: 'in_progress' };
    for (const [what, over, label, facts, line] of [
        ['completed', { gateMode: 'enforced', ...WON }, T.complete, FACTS, COMPLETED_PROVEN],
        ['skipped', { gateMode: 'enforced' }, T.skip, { ...OLDER, nodeStatus: 'skipped' }, SKIPPED_CHECK],
    ]) {
        const h = harness({ facts: silent, skipNode: async () => ({ id: 11 }) });
        app.seedFeed(card(over));
        await inFeed(async (el) => { await click(buttonsIn(el).find(b => b.label === label).el); });
        await app.computer(false);
        h.facts = async () => app.byDevice({ ...OLDER });
        await inFeed(async (el) => {
            check(`${what} on the computer, drawn again without it: it says how, and is not open again`, said(el) === line && !buttonsIn(el).some(b => [T.complete, T.done, T.skip].includes(b.label)), `${said(el)} ${describe(buttonsIn(el))}`);
            h.facts = async () => facts;
            await app.computer(true);
            await settle(40);
            check('...and how it was closed is asked again once the computer is back', said(el) === line, said(el));
            await app.computer(false);
            h.facts = async () => app.byDevice({ ...OLDER });
            await app.answerSaved(11);
            await settle(20);
            check('...what the computer has said stays, without it', said(el) === line, said(el));
            await app.computer(true);
        });
    }
    for (const [what, over, facts, line, copied = 'in_progress'] of [
        ['closed when the feed was read', { nodeStatus: 'skipped' }, null, SKIPPED_CHECK],
        ['closed on another screen since', {}, FACTS, COMPLETED_PROVEN],
        ['skipped when the copy was made, and completed since', {}, FACTS, COMPLETED_PROVEN, 'skipped'],
    ]) {
        const h = harness({ facts: async () => facts });
        app.seedFeed(card({ gateMode: 'enforced', ...over }));
        await inFeed(async (el) => {
            if (facts) { await app.answerSaved(11); await settle(20); }
            await app.computer(false);
            h.facts = async () => app.byDevice({ ...OLDER, nodeStatus: copied });
            await app.answerSaved(11);
            await settle(20);
            check(`${what}, not on this card: that copy does not open it again either`, said(el) === line, said(el));
            await app.computer(true);
        });
    }
    // The stream loaded anew without the computer is composed from that copy as well.
    const stream = (c) => ({ items: [c], header: { stats: null }, exhausted: true });
    const enforced = (over = {}) => card({ gateMode: 'enforced', ...over });
    const taken = (path, body) => app.act(async () => { window.dispatchEvent(new window.CustomEvent('evidence-changed', { detail: { path, body: JSON.stringify(body) } })); });
    /** The computer goes away, and the stream is composed here: from a copy that has the topic as `over` says. */
    const composedHere = async (h, over = {}) => {
        await app.computer(false);
        h.facts = never;
        h.getFeed = async () => app.byDevice(stream(enforced(over)));
        await app.loadFeed();
        await settle(20);
    };
    const asked = async (h, facts) => { h.facts = async () => facts; await app.answerSaved(11); await settle(20); };
    for (const [what, first, line] of [
        ['the computer said it when it was asked', (el, h) => asked(h, FACTS), COMPLETED_PROVEN],
        ['the computer\'s stream had it', async (el, h) => { h.getFeed = async () => stream(enforced({ nodeStatus: 'completed', ...WON })); await app.loadFeed(); await settle(20); }, COMPLETED_PROVEN],
        ['it was skipped from the card', async (el, h) => { h.facts = silent; await click(buttonsIn(el).find(b => b.label === T.skip).el); }, SKIPPED_CHECK],
        ['it was completed from the card', async (el, h) => { h.facts = silent; app.seedFeed(enforced(WON)); await settle(20); await click(buttonsIn(el).find(b => b.label === T.complete).el); }, COMPLETED_PROVEN],
        ['it was marked done from the card', async (el, h) => { h.facts = silent; app.seedFeed(card()); await settle(20); await click(buttonsIn(el).find(b => b.label === T.done).el); }, UNPROVEN],
        ['its check was passed from the card', async (el, h) => { h.facts = silent; await passHere(el, h, silent); }, COMPLETED_PROVEN],
        ['it was completed in the course', async (el, h) => { h.facts = async () => FACTS; await app.updateTopic(11, { status: 'completed' }); await settle(20); }, COMPLETED_PROVEN],
        ['its check was passed in the course', async (el, h) => { h.facts = silent; await taken('/projects/1/mastery/mastery-check', { nodeId: 11 }); await settle(5); await app.passedInCourse(11); }, COMPLETED_PROVEN],
        ['it was marked done in the course', (el, h) => { h.facts = silent; return app.updateTopic(11, { status: 'completed', override: true }); }, UNPROVEN],
        ['it was skipped in the course', (el, h) => { h.facts = silent; return app.skipTopic(11); }, SKIPPED_CHECK],
        ['it was skipped in the check that another screen opened', (el, h) => { h.facts = silent; return app.skippedElsewhere(11); }, SKIPPED_CHECK],
    ]) {
        for (const newer of [false, true]) {
            const h = harness({ skipNode: async () => ({ id: 11 }) });
            keep(1);
            app.seedFeed(enforced());
            app.reopenTopic(11);
            await inFeed(async (el) => {
                await first(el, h);
                if (newer) keep(1, Date.now() + 60_000);
                await composedHere(h);
                check(newer ? '...and in a copy made after that it is open: so it is on the card' : `closed (${what}), and the stream composed here from the older copy: it stays closed`, said(el) === (newer ? TO_PROVE : line), `${said(el)} ${describe(buttonsIn(el))}`);
                if (newer) return;
                await asked(h, OLDER);
                await app.loadFeed();
                await settle(20);
                check('...until the computer has it open again: then that copy has it right', said(el) === TO_PROVE, said(el));
            });
            await app.computer(true);
        }
    }
    keep(1);
    // The other way round: that copy has it as closed, or as proven, and the computer has said since that it is not.
    const DONE = { nodeStatus: 'completed', ...WON };
    for (const [what, first, line, copied = DONE] of [
        ['the computer has it open', (el, h) => asked(h, OLDER), TO_PROVE],
        ['the computer has it open, and the copy as skipped', (el, h) => asked(h, OLDER), TO_PROVE, { nodeStatus: 'skipped' }],
        ['it was opened again in the course', (el, h) => { h.facts = silent; return app.updateTopic(11, { status: 'in_progress' }); }, TO_PROVE],
        ['its check was not passed after all', () => app.act(async () => { app.reopenTopic(11); }), TO_PROVE],
        ['it was skipped, and its check was not passed after all', async () => { app.seedFeed(enforced({ nodeStatus: 'skipped' })); await app.act(async () => { app.reopenTopic(11); }); }, SKIPPED_CHECK, { nodeStatus: 'skipped', ...WON }],
        ['its check was not passed after all, and another topic is skipped', async () => { app.seedFeed(enforced({ key: 'checkpoint-12', nodeId: 12, nodeStatus: 'skipped' })); await app.act(async () => { app.reopenTopic(11); }); }, TO_PROVE],
        ['the computer has it open, and took a report since', async (el, h) => { await asked(h, OLDER); await settle(5); await taken('/item-reports', { kind: 'question' }); }, TO_PROVE],
        ['the computer has it completed, and not proven', (el, h) => asked(h, { ...FACTS, eligible: false }), UNPROVEN],
        ['the computer has it skipped, and not proven', (el, h) => asked(h, { ...OLDER, nodeStatus: 'skipped' }), SKIPPED_CHECK, { nodeStatus: 'skipped', ...WON }],
    ]) {
        const h = harness();
        app.seedFeed(enforced());
        await inFeed(async (el) => {
            await settle(5);
            await first(el, h);
            await composedHere(h, copied);
            check(`${what}, and the older copy has it further: "${line}"`, said(el) === line, said(el));
        });
        await app.computer(true);
    }
    // Skipping a topic, or opening it again, changes nothing of what proves it.
    let another = 20;
    for (const [what, write, proven, unproven] of [
        ['skipped', (id) => app.skipTopic(id), (el) => said(el) === SKIPPED_PROVEN, SKIPPED_CHECK],
        ['opened again', (id) => app.updateTopic(id, { status: 'in_progress' }), (el) => describe(buttonsIn(el)) === `${T.complete}[primary]`, TO_PROVE],
    ]) {
        for (const [known, word, copied] of [
            ['the older copy has it proven', null, DONE],
            ['the computer had said that it is proven', FACTS, {}],
            ['the computer had said that it is not proven', { ...FACTS, eligible: false }, DONE],
        ]) {
            const id = ++another;
            const its = { key: `checkpoint-${id}`, nodeId: id };
            const h = harness({ skipNode: async () => ({ id }), facts: silent });
            app.seedFeed(enforced(its));
            await inFeed(async (el) => {
                if (word) { h.facts = async () => word; await app.answerSaved(id); await settle(20); h.facts = silent; }
                await write(id);
                await composedHere(h, { ...copied, ...its });
                // Without the computer the line says only that the topic can be finished later.
                await app.computer(true);
                check(`${what} in the course, and ${known}: so it is on the card`, word?.eligible === false ? said(el) === unproven : proven(el), `${said(el)} ${describe(buttonsIn(el))}`);
            });
        }
    }
    // With the gate off the computer completes a topic that nothing proves.
    {
        const h = harness({ facts: async () => ({ ...FACTS, eligible: false, gateMode: 'off' }) });
        app.seedFeed(enforced());
        await inFeed(async (el) => {
            await app.updateTopic(11, { status: 'completed' });
            await settle(20);
            await composedHere(h, { gateMode: 'off' });
            check('completed in the course with the gate off: completed, and nothing is said of a proof', said(el) === 'Topic completed', said(el));
        });
        await app.computer(true);
    }
    // What was asked for before a topic was closed, or before an answer was taken, and comes after it, is from before it.
    {
        const h = harness({ skipNode: async () => ({ id: 11 }) });
        let come;
        app.seedFeed(enforced());
        await inFeed(async (el) => {
            await asked(h, OLDER);
            h.getFeed = () => new Promise(r => { come = r; });
            const late = app.loadFeed();
            await settle(5);
            h.facts = silent;
            await app.skipTopic(11);
            await app.act(async () => { come(stream(enforced())); });
            await late;
            await composedHere(h);
            check('skipped while the computer\'s stream was on its way: it stays skipped', said(el) === SKIPPED_CHECK, said(el));
            await app.computer(true);

            h.facts = () => new Promise(r => { come = r; });
            await app.answerSaved(11);
            await settle(5);
            await taken('/feed/consume', { key: 'x', nodeId: 11 });
            await app.act(async () => { come(FACTS); });
            await composedHere(h, { nodeStatus: 'completed' });
            check('an answer in it taken while its facts were on their way: they do not say that it is still proven', said(el) === UNPROVEN, said(el));
        });
        await app.computer(true);
    }
    {
        const h = harness();
        app.seedFeed(enforced());
        await inFeed(async (el) => {
            await asked(h, FACTS);
            await app.updateTopic(11, { title: 'Oven spring' });
            const load = async () => { await app.computer(false); h.facts = never; h.getFeed = async () => app.byDevice(stream(enforced())); await app.loadFeed(); await settle(20); await app.computer(true); };
            await load();
            check('renamed in the course: it is as closed as it was', said(el) === COMPLETED_PROVEN, said(el));
            await app.updateTopic(11, { status: 'in_progress' });
            await load();
            check('opened again in the course: it is open in the stream composed here, and as proven as it was', describe(buttonsIn(el)) === `${T.complete}[primary]`, `${said(el)} ${describe(buttonsIn(el))}`);
        });
    }
    // What was answered here since goes further than what the computer said.
    const passed = (over) => ({ id: 'given-here', seq: 1, at: Date.now(), kind: 'check', method: 'POST', path: '/projects/1/mastery/mastery-check', subject: 'check:11', body: { nodeId: 11 }, shown: { passed: true }, ...over });
    const about = (over) => ({ id: 'given-here', seq: 1, at: Date.now(), kind: 'feed', method: 'POST', path: '/feed/consume', subject: 'feed:x', body: { key: 'x', nodeId: 11 }, ...over });
    for (const [what, theirs, ours, line, only, given] of [
        ['a check passed here', {}, { nodeStatus: 'completed', eligible: true }, COMPLETED_PROVEN, '', passed({})],
        ['a check passed here, which it has taken since', {}, { nodeStatus: 'completed', eligible: true }, COMPLETED_PROVEN, '', null],
        ['a check passed here, of a topic it has as skipped', { nodeStatus: 'skipped' }, { nodeStatus: 'completed', eligible: true }, COMPLETED_PROVEN, '', passed({})],
        ['answers given here prove it', {}, { eligible: true }, null, T.complete, about({})],
    ]) {
        const h = harness();
        app.seedFeed(enforced());
        await inFeed(async (el) => {
            await asked(h, { ...OLDER, ...theirs });
            const before = said(el);
            if (!given) await taken('/projects/1/mastery/mastery-check', { nodeId: 11 });
            await app.computer(false);
            if (given) await app.keepAnswer(given);
            await asked(h, app.byDevice({ ...OLDER, ...ours }));
            check(`the computer said it is not finished or not proven, and ${what}: the card has it`, before !== COMPLETED_PROVEN && (line === null || said(el) === line) && buttonsIn(el).map(b => b.label).join() === only, `${before} :: ${said(el)} ${describe(buttonsIn(el))}`);
            if (given) await app.dropAnswer(given.id);
        });
        await app.computer(true);
    }
    // The computer's own word, while it has not got the check that was passed here.
    for (const [what, given, line, has = {}] of [
        ['a check passed here is on its way', passed({}), CLOSED],
        ['skipped there, a check passed here is on its way', passed({}), CLOSED, { nodeStatus: 'skipped' }],
        ['completed there without a proof, a check passed here is on its way', passed({}), CLOSED, { nodeStatus: 'completed' }],
        ['a check not passed here is on its way', passed({ shown: { passed: false } }), TO_PROVE],
        ['a check passed here is on its way for another topic', passed({ body: { nodeId: 12 } }), TO_PROVE],
        ['it did not take the check passed here', passed({ refused: 'no' }), TO_PROVE],
    ]) {
        const h = harness({ facts: async () => ({ ...OLDER, ...has }), getFeed: async () => stream(enforced(has)) });
        app.reopenTopic(11);
        app.seedFeed(enforced());
        await app.keepAnswer(given);
        await inFeed(async (el) => {
            await app.loadFeed();
            await settle(20);
            check(`the computer's stream has the topic not proven, and ${what}: "${line}"`, said(el) === line && buttonsIn(el).some(b => b.label === T.check) === (line === TO_PROVE), `${said(el)} ${describe(buttonsIn(el))}`);
            await app.dropAnswer(given.id);
            await asked(h, FACTS);
            check('...and what it says once it has all of them', said(el) === COMPLETED_PROVEN, said(el));
        });
    }
    for (const [what, given, facts, line] of [
        ['it did not take the check passed here, and has the topic skipped', passed({ refused: 'no' }), { ...OLDER, nodeStatus: 'skipped' }, SKIPPED_CHECK],
        ['a check passed here is on its way, and it has the topic proven without that', passed({}), FACTS, COMPLETED_PROVEN],
    ]) {
        const h = harness();
        app.seedFeed(enforced());
        app.reopenTopic(11);
        await app.keepAnswer(given);
        await inFeed(async (el) => {
            await asked(h, facts);
            check(`the computer is asked: ${what}: "${line}"`, said(el) === line, said(el));
        });
        await app.dropAnswer(given.id);
    }
    {
        const h = harness({ facts: async () => ({ ...OLDER }), getFeed: async () => app.byDevice(stream(enforced({ nodeStatus: 'completed', ...WON }))) });
        app.reopenTopic(11);
        app.seedFeed(enforced());
        await app.keepAnswer(passed({}));
        await inFeed(async (el) => {
            await app.loadFeed();
            await asked(h, { ...OLDER });
            check('finished in the stream composed here, and the computer is asked before it has the check: it stays finished', said(el) === COMPLETED_PROVEN, said(el));
        });
        await app.dropAnswer('given-here');
    }
    for (const [what, has] of [['skipped', { nodeStatus: 'skipped' }], ['completed without a proof', { nodeStatus: 'completed' }]]) {
        const h = harness();
        app.seedFeed(enforced(has));
        await inFeed(async (el) => {
            await app.keepAnswer(passed({}));
            await passHere(el, h, async () => ({ ...OLDER, ...has }));
            await settle(20);
            check(`${what}, and its check passed here while the computer cannot take it: the card keeps to that`, said(el) === COMPLETED_PROVEN, said(el));
            await app.dropAnswer('given-here');
        });
    }
    {
        // Closed here once, opened again on another device, and a check that was not passed waits.
        const h = harness();
        app.seedFeed(enforced({ nodeStatus: 'skipped' }), true);
        await app.keepAnswer(passed({ shown: { passed: false } }));
        await inFeed(async (el) => {
            await asked(h, { ...OLDER });
            check('open again on the computer, and a check not passed here waits: the card is open', said(el) === TO_PROVE, said(el));
        });
        await app.dropAnswer('given-here');
    }
    // Completed without proof in the copy, and proven on the computer since.
    const drill = (over) => about({ kind: 'drill', path: '/nodes/11/mastery/drill', subject: 'drill:given-here', body: {}, ...over });
    const study = about({ kind: 'study-time', path: '/study-time', subject: 'study-time:x', body: { flushId: 'x', entries: [] } });
    let given = 0;
    /** An answer that has left this device, and how. */
    const left = (how, answer) => ({ ...answer, id: `left-${++given}`, how });
    for (const [what, since, line, copied = {}] of [
        ['nothing was answered here since', null, COMPLETED_PROVEN],
        ['an answer in the topic waits here, and that copy has it open', about({}), UNPROVEN, OLDER],
        ['the computer took an answer in the topic, and its reply was lost', left('recorded', about({})), UNPROVEN],
        ['the computer took a drill in the topic, and its reply was lost', left('recorded', drill({})), UNPROVEN],
        ['the computer took study time, and its reply was lost', left('recorded', study), COMPLETED_PROVEN],
        ['the computer refused an answer in the topic at once', left('refused', about({})), COMPLETED_PROVEN],
        ['another tab sent the answer in the topic that waited', left('elsewhere', about({})), UNPROVEN],
        ['another tab sent the drill in the topic that waited', left('elsewhere', drill({})), UNPROVEN],
        ['another tab sent the answer in another topic that waited', left('elsewhere', about({ body: { key: 'x', nodeId: 12 } })), COMPLETED_PROVEN],
        ['another tab sent the study time that waited', left('elsewhere', study), COMPLETED_PROVEN],
        ['the answer in the topic that waited was taken back', left('dropped', about({})), COMPLETED_PROVEN],
        ['an answer in another topic waits here', about({ body: { key: 'x', nodeId: 12 } }), COMPLETED_PROVEN],
        ['an answer in the topic waits here', about({}), UNPROVEN],
        ['a drill in the topic waits here', drill({}), UNPROVEN],
        ['one the computer refused is still here', about({ refused: 'no' }), COMPLETED_PROVEN],
        ['the computer took an answer in it, and was gone before it said more', ['/feed/consume', { key: 'x', nodeId: 11 }], UNPROVEN],
        ['the computer took a drill in it', ['/nodes/11/mastery/drill', {}], UNPROVEN],
        ['the computer took a report, which names no topic', ['/item-reports', { kind: 'question' }], UNPROVEN],
        ['the computer took a report, and that copy has it as proven too', ['/item-reports', { kind: 'question' }], COMPLETED_PROVEN, { eligible: true }],
        ['another device sent something', [], UNPROVEN],
        ['the computer took an answer in another topic', ['/feed/consume', { key: 'x', nodeId: 12 }], COMPLETED_PROVEN],
        ['the computer took a rating', ['/ai/flashcards/11', { ease: 3 }], COMPLETED_PROVEN],
    ]) {
        const h = harness();
        app.seedFeed(enforced());
        await inFeed(async (el) => {
            await asked(h, FACTS);
            check(`control: proven, before ${what}`, said(el) === COMPLETED_PROVEN, said(el));
            await settle(5);
            if (since?.length === 0) await app.act(async () => { window.dispatchEvent(new window.Event('evidence-changed')); });
            else if (Array.isArray(since)) await taken(...since);
            const word = ['recorded', 'refused'].find(w => w === since?.how);
            // Its card asks for the facts at once, and by then the computer is gone.
            if (word || since?.how === 'elsewhere') h.facts = silent;
            if (word) {
                h.sendAnswer = async (tell) => { tell(word); throw new Error('cut off'); };
                await app.giveNow(since);
            }
            await app.computer(false);
            if (since?.id && !word) await app.keepAnswer(since);
            if (since?.how === 'elsewhere') await app.sentElsewhere(since.id);
            if (since?.how === 'dropped') await app.dropAnswer(since.id);
            h.facts = async () => app.byDevice({ ...FACTS, eligible: false, ...copied });
            await app.answerSaved(11);
            await settle(20);
            check(`${copied.eligible ? 'nothing in the older copy is against it' : 'an older copy has it as not proven'}, and ${what}: "${line}"`, said(el) === line, said(el));
            if (since?.id) await app.dropAnswer(since.id);
        });
        await app.computer(true);
    }
    {
        // Passed in a dialog that a card of the stream before had opened, when it was closed already.
        const h = harness({ facts: never });
        app.seedFeed(enforced({ nodeStatus: 'skipped' }), true);
        await inFeed(async (el) => {
            h.facts = async () => ({ ...OLDER, nodeStatus: 'skipped' });
            await app.answerSaved(11);
            await settle(20);
            await click(buttonsIn(el).find(b => b.label === T.check).el);
            const resolved = app.gate().onResolved;
            h.facts = never;
            app.seedFeed(enforced());
            await settle(20);
            check('control: the stream is another one meanwhile, and has the topic open', said(el) === TO_PROVE, said(el));
            app.closeGate();
            await app.act(async () => { resolved({ outcome: 'completed', proven: true }); });
            await settle(20);
            check('passed in the dialog opened before that: the card says so', said(el) === COMPLETED_PROVEN, said(el));
            app.seedFeed(enforced());
            await settle(20);
            check('...and the next one does not', said(el) === TO_PROVE, said(el));
        });
    }
    {
        // What was done here since the download is news, and only until the computer says it itself.
        let asks = 0;
        const h = harness({ facts: async () => { asks++; return app.byDevice({ ...OLDER, eligible: true }); } });
        app.reopenTopic(11);
        app.seedFeed(card({ gateMode: 'enforced' }));
        await app.computer(false);
        await app.keepAnswer(about({}));
        await inFeed(async (el) => {
            asks = 0;
            await app.answerSaved(11);
            await settle(20);
            check('answers given here prove an open topic: the card takes that from this device', asks === 1 && works(buttonsIn(el)) === '' && describe(buttonsIn(el)) === `${T.complete}[primary]`, `${asks} ${describe(buttonsIn(el))}`);
            h.facts = async () => { asks++; return { ...OLDER }; };
            await app.dropAnswer('given-here');
            await app.computer(true);
            await settle(40);
            check('...and asks the computer once that is back', asks === 2 && said(el) === TO_PROVE, `${asks} ${said(el)}`);
            await app.computer(false);
            await app.computer(true);
            await settle(40);
            check('...which is asked no more after that', asks === 2, String(asks));
        });
        const s = harness({ facts: silent });
        app.seedFeed(card({ gateMode: 'enforced', nodeStatus: 'completed', ...WON }), true);
        await app.computer(false);
        await inFeed(async (el) => {
            check('control: nobody could say how the topic was closed', said(el) === CLOSED, said(el));
            s.facts = async () => FACTS;
            await app.computer(true);
            await settle(40);
            check('...which is asked again too', said(el) === COMPLETED_PROVEN, said(el));
        });
    }
    keep(null);
    console.error = loud;

    // -- 2. inside the check ------------------------------------------------------
    console.log('\n--- inside the check: no way out is the primary ---');
    const mc = (i) => ({
        question: `Question ${i}?`, type: 'multiple_choice', options: ['A', 'B', 'C', 'D'], correct_answer: 'A',
        explanation: 'Because.', quizId: 1, index: i, uuid: `00000000-0000-4000-8000-00000000000${i}`,
    });
    const withModal = async (over, props, fn) => {
        harness(over);
        const el = host();
        const unmount = app.mountModal(el, props);
        await settle(20);
        try { await fn(el); } finally { unmount(); el.remove(); }
    };
    for (const advisory of [true, false]) {
        const mode = advisory ? 'advisory' : 'enforced';
        // No bank and no model: the check cannot be drawn.
        await withModal({}, { advisory }, async (el) => {
            await settle(50);
            const bs = buttonsIn(el);
            const outs = bs.filter(b => FINISH_WITHOUT_PROOF.test(b.label));
            check(`${mode}, the check could not be drawn: the error is on screen`,
                /Failed|model/i.test(el.textContent || ''), (el.textContent || '').slice(0, 200));
            check(`${mode}, the check could not be drawn: no way out of it is the primary`,
                outs.length > 0 && outs.every(b => b.fill !== 'primary'), describe(bs));
            // With no edge it read as a caption under the error, not a button.
            check(`${mode}, the check could not be drawn: the way out is an outlined button`,
                outs.length > 0 && outs.every(b => b.fill === 'neutral'), describe(bs));
            // jsdom has no layout, so the one-row recipe is read off the classes:
            // a row that may not wrap, Try again holding its width (capped, so a
            // huge text size still leaves the way past room), the way past giving
            // up width and wrapping inside its edge, both one height.
            const again = bs.find(b => b.label === 'Try again');
            const cls = (b) => ` ${b?.el.className} `;
            check(`${mode}, the check could not be drawn: the way past shares Try again's row on a phone`,
                !!again && outs.length > 0 && outs.every(b => b.el.parentElement === again.el.parentElement)
                && / flex-nowrap /.test(cls({ el: again.el.parentElement }))
                && / shrink-0 /.test(cls(again)) && / max-w-\[60%\] /.test(cls(again)) && / self-stretch /.test(cls(again))
                && outs.every(b => / self-stretch /.test(cls(b)) && !/ h-10 /.test(cls(b))),
                `${again?.el.parentElement?.className} :: ${describe(bs)}`);
            check(`${mode}, the check could not be drawn: the ways out carry the card's names`,
                outs.every(b => SAME_NAMES.test(b.label)), describe(outs));
        });
        // A drawn check: the footer while answering.
        const questions = [1, 2, 3, 4].map(mc);
        await withModal({ draw: async () => ({ questions, bankSize: 4, status: 'in_progress', minQuestions: 4 }) }, { advisory }, async (el) => {
            await settle(50);
            const bs = buttonsIn(el);
            const outs = bs.filter(b => FINISH_WITHOUT_PROOF.test(b.label));
            check(`${mode}, answering: the ways out are quiet`,
                outs.length > 0 && outs.every(b => b.fill === 'quiet'), describe(bs));
            check(`${mode}, answering: the ways out carry the card's names`,
                outs.every(b => SAME_NAMES.test(b.label)), describe(outs));
            // Answer all four and submit: a failed result.
            for (let i = 0; i < 4; i++) {
                const opt = buttonsIn(el).find(b => b.label === 'B');
                if (opt) await click(opt.el);
                const next = buttonsIn(el).find(b => b.label === 'Next' || b.label === 'Submit mastery check');
                if (next) await click(next.el);
                await settle(10);
            }
            await settle(50);
            const after = buttonsIn(el);
            check(`${mode}, a failed check: the result is on screen`,
                /Not yet mastered/.test(el.textContent || ''), describe(after));
            const retry = after.find(b => b.label === 'Retry the mastery check');
            const past = after.filter(b => FINISH_WITHOUT_PROOF.test(b.label));
            check(`${mode}, a failed check: Retry is the primary beside ONE outlined way past, with the card's name`,
                retry?.fill === 'primary' && past.length === 1 && past[0].fill === 'neutral' && SAME_NAMES.test(past[0].label)
                && past[0].el.parentElement === retry.el.parentElement && / flex-nowrap /.test(` ${retry.el.parentElement.className} `), describe(after));
        });
    }

    // A number that reads two ways is asked about before the check is marked.
    const drawn = [{ ...mc(1), type: 'numeric', options: undefined, correct_answer: '1250', tolerance: 0 }, ...[2, 3, 4].map(mc)];
    await withModal({ draw: async () => ({ questions: drawn, bankSize: 4, status: 'in_progress', minQuestions: 4 }) }, { advisory: true }, async (el) => {
        await settle(50);
        const press = async (label) => { const b = buttonsIn(el).find(x => x.label === label); if (b) await click(b.el); await settle(10); };
        const field = el.querySelector('input');
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(field, '1,250');
        await app.act(async () => { field.dispatchEvent(new window.Event('input', { bubbles: true })); });
        await press('Next');
        for (const go of ['Next', 'Next', 'Submit mastery check']) { await press('A'); await press(go); }
        await settle(700);
        check('Submit opens the number that reads two ways, its box focused and asking',
            doc.activeElement?.value === '1,250' && /Which number do you mean/.test(el.textContent), (el.textContent || '').slice(0, 200));
        await press('1250');
        for (const go of ['Next', 'Next', 'Next', 'Submit mastery check']) await press(go);
        await settle(50);
        check('...and once it is settled the check is marked', !/Submit mastery check|Which number/.test(el.textContent) && !el.querySelector('input'), (el.textContent || '').slice(0, 200));
    });

    // The mock exam asks the same way, but not about a question reported as wrong.
    {
        const sat = harness({ finishMock: () => new Promise(() => { }) });
        const finished = () => sat.calls.filter(c => c[0] === 'finishMock').length;
        const el = host();
        const unmount = app.mountMock(el, {
            sitting: { id: 5, timeAllowed: 0, running: true, elapsed: 0 }, paper: { id: 1, projectId: 1, source: 'course', title: 'Mock' }, exam: null, result: null,
            course: { questions: [drawn[0], drawn[1]].map((question, i) => ({ partId: i + 1, n: i + 1, nodeId: 11, ref: `quiz:q${i}`, question, answer: ['1,250', 'A'][i], later: false })), answered: 2, left: 0, later: 0 },
        });
        await settle(20);
        const press = async (label) => { const b = buttonsIn(el).find(x => x.label === label); if (b) await click(b.el); await settle(20); };
        for (let i = 0; i < 2 && !buttonsIn(el).some(b => b.label === 'Finish the mock'); i++) await press('Next');
        doc.activeElement?.blur?.();
        await press('Finish the mock');
        check('Finish the mock opens the number that reads two ways, its box focused', doc.activeElement?.value === '1,250' && finished() === 0, describe(buttonsIn(el)));
        await app.report('quiz:q0');
        await press('Next');
        await press('Finish the mock');
        check('...and hands the mock in once that question is reported as wrong', finished() === 1, describe(buttonsIn(el)));
        unmount(); el.remove();
    }

    // -- a pass the server already completed is not written again ------------------
    // recordMasteryCheck completes the topic in the write that records the pass.
    // Sending { status: 'completed', override: true } on top would overwrite a
    // status set since, such as a skip from another tab.
    console.log('\n--- a pass the server completed: refreshed, never written again ---');
    for (const [where, loaded] of [['from the feed', null], ['in the loaded project', 1]]) {
        await app.setLoadedProject(loaded);
        for (const written of [true, false]) {
            const h = harness();
            const resolved = [];
            app.openGate(11, 'Oven spring', false, 1, (r) => resolved.push(r));
            await app.resolveGate('completed', true, written);
            await settle();
            const writes = h.calls.filter(c => c[0] === 'updateNode');
            if (written) {
                check(`${where}: a pass the server completed sends no completion write`,
                    writes.length === 0, JSON.stringify(writes));
            } else {
                check(`${where}: a pass the server did NOT complete is still written (control: this passes before the fix too)`,
                    writes.length === 1 && writes[0][2]?.status === 'completed', JSON.stringify(writes));
            }
            check(`${where}, ${written ? 'server-completed' : 'written here'}: the caller still hears the pass and the gate closes (control: this passes before the fix too)`,
                resolved.length === 1 && resolved[0].outcome === 'completed' && resolved[0].proven === true && !app.gate().isOpen,
                JSON.stringify(resolved));
        }
    }
    {
        // The reload after a server-completed pass fails (offline): the topic is
        // completed all the same, so the caller must still hear it.
        harness({ getNodes: async () => { throw new Error('offline'); } });
        app.clearToasts();
        const resolved = [];
        app.openGate(11, 'Oven spring', false, 1, (r) => resolved.push(r));
        let thrown = null;
        try { await app.resolveGate('completed', true, true); } catch (e) { thrown = e; }
        await settle();
        check('in the loaded project: a failed reload after a server-completed pass still tells the caller',
            !thrown && resolved.length === 1 && resolved[0].outcome === 'completed' && !app.gate().isOpen,
            thrown ? `threw: ${thrown.message}` : JSON.stringify(resolved));
        check('...and says the topic is completed, since the tree still shows the old status',
            app.toasts().some(m => /Oven spring.*completed/.test(m)), JSON.stringify(app.toasts()));
    }
    await app.setLoadedProject(null);

    // FeedView is read, not mounted: the row under the card asks what the card told the store.
    const view = readFileSync(path.join(ROOT, 'src/components/feed/FeedView.tsx'), 'utf8');
    check('"Keep studying this course" is outlined while an end card fills a button',
        /const endCardOpen = useStore\(s => s\.feedCards\.some\(c => c\.kind === 'checkpoint' && s\.endCardFilled\[c\.key\]\)\);/.test(view)
        && /variant=\{endCardOpen(?: \|\| waiting)? \? 'neutral' : 'primary'\}[^\n]*studyProjectFeed\(currentProjectId\)\}>\s*\{tr\("Keep studying this course"\)\}/.test(view));
} finally {
    for (const k of GLOBALS) {
        if (saved[k]) Object.defineProperty(g, k, saved[k]); else delete g[k];
    }
    rmSync(scratch, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
