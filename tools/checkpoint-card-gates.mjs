#!/usr/bin/env node
// checkpoint-card-gates.mjs — the chapter card asks again once something changed.
//
// The "End of topic" card is composed when the topic's last part is written,
// and its facts are the topic's as it was then. It asked the server again
// after each answer saved in the topic, but never after the mastery check: the
// check is a modal, and passing it marks the card done, which also switched the
// refresh off. So a topic ended on
//
//     Estimated mastery 0%   ·   Topic completed
//
// right after a 4/4 check that had written 0.99 to the database. Mounted in
// jsdom from the real component, with the api answered by a stub:
//
//   1. a card nobody has answered on yet does not ask (no request per card);
//   2. a card marked done asks the server for its facts again, and says what
//      they prove;
//   3. a drill round played above it is asked about once its write resolved;
//   4. a card drawn again after another screen asks again, done or not.
//
// The paper exercise card beside it in the feed (Retake photo opens the file picker;
// the worked solution stays on screen after a self-mark) is mounted the same
// way. What the card says in each state: `finish-topic-gates.mjs`.
//
//   node tools/checkpoint-card-gates.mjs

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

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
for (const k of ['HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'SVGSVGElement']) if (window[k]) globalThis[k] = window[k];
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const consoleError = console.error;
console.error = (...a) => { if (!/not wrapped in act/.test(String(a[0]))) consoleError(...a); };

const cacheDir = join(root, 'node_modules', '.cache');
mkdirSync(cacheDir, { recursive: true });
const scratch = mkdtempSync(join(cacheDir, 'checkpoint-card-gates-'));
const out = join(scratch, 'bundle.cjs');

const stubs = {
    'react-i18next': `export const useTranslation = () => ({ t: (k, o) => k.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => String(o?.[n] ?? '')), i18n: { language: 'en' } });
        export const initReactI18next = { type: '3rdParty', init() { } };`,
    // noteAnswerSaved as the real store has it: bump the topic's count, tell
    // every subscriber (the card re-reads on the bump), and its call for a
    // drill the server has.
    'store': `import { useSyncExternalStore } from 'react';
        import { onAnswerSettled } from './src/offline/answerSender';
        onAnswerSettled(({ answer, outcome }) => {
            if (outcome === 'recorded' && answer.kind === 'drill') useStore.getState().noteAnswerSaved(Number(answer.path.split('/')[2]));
        });
        const g = globalThis;
        g.__st = { state: { feedSavedByNode: {}, masteryGate: { isOpen: false, nodeId: null }, addToast() { }, setEndCardFilled() { }, openMasteryGate() { }, skipNode: async () => true,
            noteAnswerSaved(id) {
                g.__st.state = { ...g.__st.state, feedSavedByNode: { ...g.__st.state.feedSavedByNode, [id]: (g.__st.state.feedSavedByNode[id] ?? 0) + 1 } };
                g.__st.subs.forEach(cb => cb());
            } }, subs: new Set() };
        export const useStore = (sel) => useSyncExternalStore(
            (cb) => { g.__st.subs.add(cb); return () => g.__st.subs.delete(cb); },
            () => sel(g.__st.state));
        useStore.getState = () => g.__st.state;`,
    'api': `export const api = new Proxy({}, { get: (_, name) => (...args) => (globalThis.__api?.[name] ?? (() => new Promise(() => { })))(...args) });
        export const setSignedOutHandler = () => { };
        export const EVIDENCE_CHANGED = 'evidence-changed';
        let attempts = 0; export const newAttemptId = () => 'a'.repeat(31) + (++attempts % 10);`,
    // The player plays one full round as soon as it mounts.
    'player': `import { useEffect } from 'react';
        export default function DrillPlayer({ onRoundComplete }) {
            useEffect(() => { onRoundComplete({ full: true, correct: 4, total: 4, items: [] }); }, []);
            return null;
        }`,
    // The drill title's renderer (KaTeX and its stylesheet are not what is tested).
    'mathtext': `export default function MathText({ text, content }) { return text ?? content ?? null; }`,
    // The paper card's collaborators that are not what is tested: the photo
    // pipeline (canvas), the markdown renderer, the report flag.
    'warp': `export const fileToImageData = async () => ({ width: 100, height: 100 });
        export const scanToBlob = async () => new Blob();
        export const imageDataToCanvas = () => document.createElement('canvas');
        export const orderCorners = (q) => q;`,
    'markdown': `import { createElement } from 'react';
        export default function Markdown({ content }) { return createElement('div', { 'data-md': '' }, content); }`,
    'reportitem': `export default function ReportItem() { return null; }
        export function ReportLink() { return null; }
        export function ReportScope({ children }) { return children; }`,
    // Its dialog brings in the markdown renderer; what opens it is finish-topic-gates'.
    'evidence': `export function EvidenceButton({ onOpenChange }) { globalThis.__evidence = onOpenChange; return null; }`,
    'unchecked': `export default function UncheckedKeyNote() { return null; }`,
};
const stubPlugin = {
    name: 'stubs',
    setup(b) {
        b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+store$/ }, () => ({ path: 'store', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+api$/ }, () => ({ path: 'api', namespace: 'stub' }));
        b.onResolve({ filter: /^\.\/DrillPlayer$/ }, () => ({ path: 'player', namespace: 'stub' }));
        // `../MathText` from the drill title, `./MathText` from CardText (the lesson-card tiles).
        b.onResolve({ filter: /^\.{1,2}\/MathText$/ }, () => ({ path: 'mathtext', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+utils\/scan\/warp$/ }, () => ({ path: 'warp', namespace: 'stub' }));
        b.onResolve({ filter: /^\.\.\/Markdown$/ }, () => ({ path: 'markdown', namespace: 'stub' }));
        b.onResolve({ filter: /^\.\.\/ui\/ReportItem$/ }, () => ({ path: 'reportitem', namespace: 'stub' }));
        b.onResolve({ filter: /^\.\.\/UncheckedKeyNote$/ }, () => ({ path: 'unchecked', namespace: 'stub' }));
        b.onResolve({ filter: /^\.\.\/evidence\/TopicEvidence$/ }, () => ({ path: 'evidence', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js', resolveDir: root }));
    },
};

let CheckpointCard = null;
let DrillModal = null;
let PracticeCard = null;
try {
    await esbuild.build({
        stdin: { contents: `export { default as CheckpointCard } from './src/components/feed/CheckpointCard';
            export { default as PracticeCard } from './src/components/feed/PracticeCard';
            export { default as DrillModal } from './src/components/drills/DrillModal';`, resolveDir: root, loader: 'tsx' },
        bundle: true, format: 'cjs', platform: 'node', outfile: out,
        jsx: 'automatic', loader: { '.css': 'empty', '.svg': 'dataurl' }, packages: 'external',
        define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
        plugins: [stubPlugin], logLevel: 'silent',
    });
    ({ CheckpointCard, DrillModal, PracticeCard } = require(out));
} catch (e) {
    console.log(`  (could not bundle the card: ${String(e.message).split('\n').slice(0, 3).join(' | ')})`);
}

const React = require('react');
const { createRoot } = require('react-dom/client');
const h = React.createElement;
const act = (fn) => React.act(fn);
const settle = (ms = 30) => act(() => new Promise(r => setTimeout(r, ms)));

/** The card as the feed composed it before the check: one lesson question right, no evidence yet. */
const composed = {
    kind: 'checkpoint', key: 'checkpoint-63', nodeId: 63, nodeTitle: 'The function e to the minus one over x squared', projectId: 1,
    feedCorrect: 1, feedTotal: 1, masteryScore: 0, eligible: false, borrowedEstimate: false, borrowedFrom: null,
    gateMode: 'enforced', scheduledEnd: null, isOverdue: false, deadline: null,
};
/** What GET /api/feed/nodes/63/checkpoint answers after the 4/4 check (the take's database: 0.99). */
const afterCheck = { feedCorrect: 1, feedTotal: 1, masteryScore: 0.99, eligible: true, borrowedEstimate: false, borrowedFrom: null, nodeStatus: 'completed', gateMode: 'enforced' };
const said = (host) => host.querySelector('[data-topic-end]')?.textContent.trim();

if (CheckpointCard) {
    const asked = [];
    globalThis.__api = { getCheckpointFacts: (id) => { asked.push(id); return Promise.resolve(afterCheck); } };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const r = createRoot(host);

    await act(() => r.render(h(CheckpointCard, { card: composed, done: false, onDone() { } })));
    await settle();
    // A baseline, true before the fix as well: the card does not ask while
    // nothing has changed, so the request after `done` below is the fix's.
    ok('before the check: its sentence, and no request yet', said(host) === 'To finish this topic, pass its mastery check, a short test.' && asked.length === 0,
        `${host.textContent.slice(0, 160)}, ${asked.length} request(s)`);

    // The check passed: MasteryGateModal's callback marks the card done.
    await act(() => r.render(h(CheckpointCard, { card: composed, done: true, onDone() { } })));
    await settle();
    ok('done: the card asked the server for its facts again', asked.includes(63), `${asked.length} request(s)`);
    ok('…and says what the check proved, not the composed facts', said(host) === 'Topic completed: your answers prove you know it.', host.textContent.slice(0, 160));

    await act(() => r.unmount());
    host.remove();
    globalThis.__api = undefined;
} else ok('the card bundles and mounts', false);

// The feed keeps its cards while another screen is open. Coming back mounts the
// same card anew, and what it was composed with may be untrue by then.
if (CheckpointCard) {
    const asked = [];
    globalThis.__api = { getCheckpointFacts: (id) => { asked.push(id); return Promise.resolve({ ...afterCheck, eligible: false, nodeStatus: 'in_progress' }); } };
    const proven = { ...composed, key: 'checkpoint-65', nodeId: 65, eligible: true };
    const visit = async (card, meanwhile) => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const r = createRoot(host);
        await act(() => r.render(h(CheckpointCard, { card, done: false, onDone() { } })));
        await settle();
        if (meanwhile) await meanwhile();
        const text = said(host);
        await act(() => r.unmount());
        host.remove();
        return text;
    };
    const first = await visit(proven);
    ok('first drawn: the composed facts, and no request', first === 'Your answers prove you know this topic.' && asked.length === 0, `${first}, ${asked.length} request(s)`);
    const second = await visit(proven);
    ok('drawn again after another screen: it asks, and drops a proof that is gone',
        asked.length > 0 && second === 'To finish this topic, pass its mastery check, a short test.', `${second}, ${asked.length} request(s)`);
    // Composed before its answers: the proof came later, so nothing in the card itself remembers it.
    const later = { ...composed, key: 'checkpoint-66', nodeId: 66, eligible: false };
    const facts = (eligible) => { globalThis.__api = { getCheckpointFacts: () => Promise.resolve({ ...afterCheck, eligible, nodeStatus: 'in_progress' }) }; };
    await visit(later);
    facts(true);
    const won = await visit(later);
    facts(false);
    let dropped = '';
    const undone = await visit(later, async () => {
        dropped = said(document.body);
        facts(true);
        await act(async () => { window.dispatchEvent(new window.Event('evidence-changed')); await new Promise(r => setTimeout(r, 500)); });
        await settle();
    });
    ok('drawn a third time and the report undone there: the proof is claimed again', won === undone && undone === 'Your answers prove you know this topic.'
        && dropped === 'To finish this topic, pass its mastery check, a short test.', `${dropped} / ${undone}`);
    // The server cannot be reached the next time: the card stands by what it last heard.
    globalThis.__api = { getCheckpointFacts: () => Promise.reject(new Error('offline')) };
    const offline = await visit(proven);
    ok('drawn again with no answer from the server: the proof it lost is not claimed again',
        offline === 'To finish this topic, pass its mastery check, a short test.', offline);

    // Never proven: its evidence view is opened, a report made there, and the report undone from its toast.
    const unproven = { ...composed, key: 'checkpoint-67', nodeId: 67, evidenceCount: 1, checkFailed: true };
    const failed = (checkFailed) => { globalThis.__api = { getCheckpointFacts: () => Promise.resolve({ ...afterCheck, eligible: false, evidenceCount: 1, checkFailed, nodeStatus: 'in_progress' }) }; };
    let reported = '';
    const back = await visit(unproven, async () => {
        failed(false);
        await act(() => { globalThis.__evidence(true); });
        await act(() => { globalThis.__evidence(false); });
        await settle();
        reported = said(document.body);
        failed(true);
        await act(async () => { window.dispatchEvent(new window.Event('evidence-changed')); await new Promise(r => setTimeout(r, 500)); });
        await settle();
    });
    ok('a report made in the evidence view and undone after it closed: the card says what is true again',
        reported === 'To finish this topic, pass its mastery check, a short test.' && back === 'You have not passed the mastery check yet: try again when you are ready.', `${reported} / ${back}`);

    // Closed here, then another screen before the server answers: it must not offer to close it again.
    {
        const click = async (label) => {
            const b = [...document.body.querySelectorAll('button')].find(x => x.textContent.trim() === label);
            await act(() => { b.click(); });
            await settle();
        };
        const closing = { ...composed, key: 'checkpoint-69', nodeId: 69, eligible: true };
        const quiet = () => { globalThis.__api = { getCheckpointFacts: () => new Promise(() => { }), updateNode: () => Promise.resolve({}) }; };
        facts(true);
        await visit(closing);
        await visit(closing);
        quiet();
        await visit(closing, () => click('Complete topic'));
        const host = document.createElement('div');
        document.body.appendChild(host);
        const r = createRoot(host);
        await act(() => r.render(h(CheckpointCard, { card: closing, done: true, onDone() { } })));
        await settle();
        ok('closed, then drawn again before the server answers: closed, with no button',
            said(host) === 'This topic is closed.' && !host.querySelector('button'), host.textContent.slice(0, 160));
        await act(() => r.unmount());
        host.remove();

        const denied = { ...composed, key: 'checkpoint-70', nodeId: 70, eligible: true };
        globalThis.__api = { getCheckpointFacts: () => Promise.reject(new Error('offline')),
            updateNode: () => Promise.reject(Object.assign(new Error('gate'), { data: { mastery_gate: true, advisory: false } })) };
        await visit(denied, () => click('Complete topic'));
        const again = await visit(denied);
        ok('refused, then drawn again with no answer: the denied proof is not claimed',
            again === 'To finish this topic, pass its mastery check, a short test.', again);

        const left = await visit({ ...denied, key: 'checkpoint-71', nodeId: 71 }, async () => { await click('Complete topic'); await click('Skip topic'); });
        ok('refused, then skipped: the denied proof does not come back',
            left === 'Your answers do not prove this topic yet: pass the mastery check to prove it.', left);

        // Facts asked for before the refusal land after it.
        const racing = { ...denied, key: 'checkpoint-72', nodeId: 72 };
        await visit(racing);
        let land = null;
        globalThis.__api.getCheckpointFacts = () => new Promise(r => { land = r; });
        await visit(racing, async () => { await click('Complete topic'); await act(async () => { land({ ...afterCheck, nodeStatus: 'in_progress' }); }); await settle(); });
        globalThis.__api.getCheckpointFacts = () => Promise.reject(new Error('offline'));
        const late = await visit(racing);
        ok('…nor from facts that were asked for before the refusal', late === 'To finish this topic, pass its mastery check, a short test.', late);
    }

    // A rebuilt feed hands the same place a newly composed card.
    {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const r = createRoot(host);
        const old = { ...composed, key: 'checkpoint-68', nodeId: 68 };
        facts(false);
        await act(() => r.render(h(CheckpointCard, { card: old, done: true, onDone() { } })));
        await settle();
        globalThis.__api = { getCheckpointFacts: () => new Promise(() => { }) };
        await act(() => r.render(h(CheckpointCard, { card: { ...old, eligible: true, nodeStatus: 'in_progress' }, done: false, onDone() { } })));
        await settle();
        ok('a newly composed card in the same place speaks for itself, not the facts heard before it',
            said(host) === 'Your answers prove you know this topic.', said(host));
        await act(() => r.unmount());
        host.remove();
    }
    globalThis.__api = undefined;
}

// 3. A drill round played in a lesson above the card changes what the card
//    says: once its write resolved (not before), the card asks again.
if (CheckpointCard && DrillModal) {
    const asked = [];
    let saveDrill = null;
    const afterDrill = { feedCorrect: 0, feedTotal: 0, masteryScore: 0.99, gateScore: 0, shownScore: 0.6, practiceCeiling: 0.6,
        practiceRight: 4, practiceTotal: 4, practiceLifted: true, eligible: false, borrowedEstimate: false, borrowedFrom: null, gateMode: 'enforced' };
    globalThis.__api = {
        getCheckpointFacts: (id) => { asked.push(id); return Promise.resolve(afterDrill); },
        // The server's word that it has the round comes with its reply.
        sendAnswer: (_answer, _name, said) => new Promise(r => { saveDrill = (reply) => { said('recorded'); r(reply); }; }),
    };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const r = createRoot(host);
    const card = { ...composed, key: 'checkpoint-64', nodeId: 64, feedCorrect: 0, feedTotal: 0 };
    await act(() => r.render(h(CheckpointCard, { card, done: false, onDone() { } })));
    await settle();
    const spec = { nodeId: 64, key: 'drill-1', modes: ['choice'], items: [] };
    await act(() => r.render(h('div', null, h(CheckpointCard, { card: { ...card }, done: false, onDone() { } }), h(DrillModal, { spec, onClose() { } }))));
    await settle();
    ok('a drill round is written, and the card does not ask before the write resolved', typeof saveDrill === 'function' && asked.length === 0, `${asked.length} request(s)`);
    await act(async () => { saveDrill?.({ mastery_score: 0.99 }); });
    await settle();
    ok('…once written, the card asks for its facts again', asked.includes(64), `${asked.length} request(s)`);
    const onSettled = readFileSync(join(root, 'src', 'store.ts'), 'utf8').match(/onAnswerSettled\(([\s\S]*?)\n\}\);/)?.[1] ?? '';
    ok('…which the store asks for when the server has the drill', /outcome === 'recorded'[\s\S]*?answer\.kind === 'drill'\) \{\s*useStore\.getState\(\)\.noteAnswerSaved\(/.test(onSettled), onSettled.slice(0, 200));
    ok('…and says what the practice says', said(host) === 'Your cards and drills are going well: pass the mastery check to prove you know this topic.', host.textContent.slice(0, 200));
    await act(() => r.unmount());
    host.remove();
    globalThis.__api = undefined;
} else ok('the drill dialog bundles and mounts', false);

// 4. The paper exercise card.
if (PracticeCard) {
    globalThis.__api = {
        getPaperCapability: () => Promise.resolve({ vision: true }),
        getPaperSolution: () => Promise.resolve({ referenceSolution: 'THE WORKED SOLUTION' }),
        selfGradePaperAttempt: () => Promise.resolve({ status: 'ok', unproven: false }),
    };
    const card = { kind: 'practice', key: 'practice-1', feedItemId: 1, nodeId: 70, nodeTitle: 'Limits', projectId: 1, mode: 'document',
        brief: 'THE BRIEF', materials: '', rubric: [{ id: 'a', point: 'Finds the limit', weight: 1 }] };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const r = createRoot(host);
    const button = (label) => [...host.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(label));
    await act(() => r.render(h(PracticeCard, { card, done: false, onDone() { } })));
    await settle();

    // Photograph, then land on the corner screen and press Retake.
    const picker = host.querySelector('input[type=file]');
    Object.defineProperty(picker, 'files', { value: [new window.File(['x'], 'work.png', { type: 'image/png' })], configurable: true });
    await act(() => { picker.dispatchEvent(new window.Event('change', { bubbles: true })); });
    await settle();
    ok('a picked photo opens the corner screen', !!button('Scan & submit'), host.textContent.slice(0, 200));
    let opened = 0;
    const pickerNow = host.querySelector('input[type=file]');
    if (pickerNow) pickerNow.click = () => { opened++; };
    await act(() => button('Retake photo')?.click());
    ok('"Retake photo" opens the file picker', !!pickerNow && opened === 1, pickerNow ? `${opened} click(s)` : 'no file input on the corner screen');
    await act(() => r.unmount());
    host.remove();

    // Self-mark, record: the solution the closing line points to is still there.
    const host2 = document.createElement('div');
    document.body.appendChild(host2);
    const r2 = createRoot(host2);
    await act(() => r2.render(h(PracticeCard, { card: { ...card, key: 'practice-2', feedItemId: 2 }, done: false, onDone() { } })));
    await settle();
    const btn2 = (label) => [...host2.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(label));
    await act(() => btn2('Mark it myself')?.click());
    await settle();
    ok('self-marking shows the worked solution', host2.textContent.includes('THE WORKED SOLUTION'), host2.textContent.slice(0, 200));
    await act(() => btn2('Record')?.click());
    await settle();
    ok('recorded: the line says to compare against the solution above', host2.textContent.includes('Recorded. Compare your working against the solution above'), host2.textContent.slice(0, 300));
    ok('…and that solution is still on screen', host2.textContent.includes('THE WORKED SOLUTION'), 'the line points at a solution that is gone');
    await act(() => r2.unmount());
    host2.remove();
    globalThis.__api = undefined;
} else ok('the paper card bundles and mounts', false);

console.log(`\n${pass} passed, ${fail} failed`);
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* swept later */ }
process.exit(fail ? 1 : 0);
