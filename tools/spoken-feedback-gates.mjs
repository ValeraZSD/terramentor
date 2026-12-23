#!/usr/bin/env node
// tools/spoken-feedback-gates.mjs — what a screen reader is told when a card
// turns over, an answer is graded, an interval is named and a session covers
// the page. Held in jsdom with the real store and the English strings.
//
// Run:  node tools/spoken-feedback-gates.mjs
//
// WHY. An NVDA run over the app (tools/screen-reader-run.mjs) and the
// accessibility statement listed these as gaps, each true in the code:
//   - a card in a topic's own list and in the feed was a role="button" plate
//     around the card face, which holds its own audio button: a control inside
//     a control, and NVDA said only "pressed" when it turned over;
//   - a drill's Correct / Not quite was drawn and never said, nor its results;
//   - Enter in a typed answer of the mastery check did nothing, and its
//     result appeared without a word;
//   - a rating's interval was read letter by letter ("1.8mo", "<10m");
//   - in a review session a screen reader's browse mode walked out of the
//     session into the page behind it, and could press what it found there.

import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { CHECK_SENDER } from './lib/checkSender.mjs';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const { JSDOM } = require('jsdom');

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
const { window } = dom;
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event',
    'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
    'DOMParser', 'File', 'Blob', 'XMLSerializer', 'localStorage', 'MutationObserver']) {
    try { globalThis[k] = window[k]; }
    catch { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); }
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = (q) => ({ matches: q === '(pointer: fine)', media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
globalThis.ResizeObserver = window.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
globalThis.IntersectionObserver = window.IntersectionObserver = class { observe() { } unobserve() { } disconnect() { } };
window.HTMLElement.prototype.scrollIntoView = function () { };
window.HTMLMediaElement.prototype.play = async () => { };
window.HTMLMediaElement.prototype.pause = () => { };
const consoleError = console.error;
console.error = (...a) => { if (!/not wrapped in act|inside a test was not wrapped/.test(String(a[0]))) consoleError(...a); };

const cache = join(root, 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const outfile = join(cache, `spoken-feedback-${process.pid}.cjs`);

await require('esbuild').build({
    stdin: {
        contents: `
            import * as React from 'react';
            import '../src/i18n';
            import i18n from 'i18next';
            import { createRoot } from 'react-dom/client';
            import { useStore } from '../src/store';
            import * as srsModule from '../src/utils/srs';
            import { gapInWords } from '../src/utils/comesBack';
            import * as a11y from '../src/utils/a11y';
            import FlashcardView from '../src/components/FlashcardView';
            import FlashcardFeedCard from '../src/components/feed/FlashcardFeedCard';
            import DrillPlayer from '../src/components/drills/DrillPlayer';
            import MasteryGateModal from '../src/components/MasteryGateModal';
            import { useItemReports } from '../src/utils/itemReportStore';
            import { cardRef } from '../src/utils/itemReports';
            globalThis.__reports = { useItemReports, cardRef };
            globalThis.__act = React.act;
            globalThis.__store = useStore;
            globalThis.__t = i18n.t.bind(i18n);
            globalThis.__srs = { ...srsModule, gapInWords };
            globalThis.__a11y = a11y;
            globalThis.__h = React.createElement;
            globalThis.__c = { FlashcardView, FlashcardFeedCard, DrillPlayer, MasteryGateModal };
            globalThis.__mount = (el, where) => {
                const host = document.createElement('div');
                (where ?? document.getElementById('root')).appendChild(host);
                const r = createRoot(host);
                React.act(() => { r.render(el); });
                return {
                    host,
                    rerender: (next) => React.act(() => { r.render(next); }),
                    unmount: () => { React.act(() => r.unmount()); host.remove(); },
                };
            };
        `,
        resolveDir: here,
        loader: 'tsx',
    },
    bundle: true, format: 'cjs', platform: 'browser', jsx: 'automatic',
    outfile, logLevel: 'error',
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
    loader: { '.css': 'empty', '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty', '.svg': 'dataurl' },
    plugins: [{
        name: 'stubs',
        setup(build) {
            build.onResolve({ filter: /\/api$/ }, () => ({ path: 'api-stub', namespace: 'stub' }));
            build.onLoad({ filter: /^api-stub$/, namespace: 'stub' }, () => ({
                contents: `${CHECK_SENDER}
globalThis.__checkSender = checkSender;
export const api = new Proxy({}, { get: (_, key) => globalThis.__api[key] || (async () => ({})) });
export const newAttemptId = () => Math.random().toString(16).slice(2).padEnd(16, '0');
export const setSignedOutHandler = () => {};
export const goToSiteSignIn = () => {};`,
                loader: 'js',
            }));
        },
    }],
}).catch((e) => { console.log(`  FAIL  the components build — ${String(e.message).split('\n').slice(0, 3).join(' | ')}`); process.exit(1); });

globalThis.__api = {
    // A rating or an undo, taken at once; a finished check goes to the case's `submitMasteryCheck`.
    sendAnswer: async (answer, header, said) => {
        if (answer.kind === 'check') return globalThis.__checkSender(globalThis.__api.submitMasteryCheck)(answer, header, said);
        said('recorded');
        return { ...answer.body, review_count: 1 };
    },
    getItemReports: async () => [],
};
try { require(outfile); } finally { rmSync(outfile, { force: true }); }
// Bundled on its own with React left to node_modules, and mounted below with
// that same React: on a tree without the hook only its checks fail.
globalThis.__inert = await (async () => {
    const out = join(cache, `spoken-feedback-inert-${process.pid}.cjs`);
    try {
        await require('esbuild').build({
            stdin: { contents: `export * from '../src/hooks/useInertPage';`, resolveDir: here, loader: 'ts' },
            bundle: true, format: 'cjs', platform: 'browser', outfile: out, logLevel: 'silent', packages: 'external',
        });
        return require(out);
    } catch { return {}; } finally { rmSync(out, { force: true }); }
})();
const act = globalThis.__act;
const h = globalThis.__h;
const C = globalThis.__c;
const doc = window.document;

const settle = (ms = 30) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
const click = async (el) => { if (!el) return; await act(async () => { el.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); }); await settle(); };
const pressKey = async (el, key) => { await act(async () => { el.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); }); await settle(); };
const typeInto = async (input, value) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    await act(async () => { setter.call(input, value); input.dispatchEvent(new window.Event('input', { bubbles: true })); });
    await settle();
};
const blur = () => { if (doc.activeElement && doc.activeElement !== doc.body) doc.activeElement.blur(); };
/** The text a screen reader gets from an element: aria-hidden and hidden subtrees left out. */
const spoken = (el) => {
    let s = '';
    const walk = (n) => {
        if (n.nodeType === 3) { s += n.textContent; return; }
        if (n.nodeType !== 1 || n.getAttribute('aria-hidden') === 'true' || n.hidden) return;
        for (const c of n.childNodes) walk(c);
    };
    if (el) walk(el);
    return s.replace(/\s+/g, ' ').trim();
};
const buttons = (host) => [...host.querySelectorAll('button')];
const buttonSaying = (host, re) => buttons(host).find((b) => re.test(spoken(b)));
/** A control inside a control: a screen reader reads the outer one's name and never reaches the inner. */
const nested = (host) => host.querySelector('[role="button"] button, button button, [role="button"] [role="button"], button [role="button"]');
/** Before the flip, Reveal answer lies over the ratings row it gives way to, so the card keeps its height when it turns. */
const coversRatings = (reveal, host) => {
    const group = host.querySelector('[role="group"]');
    const tiles = group ? [...group.querySelectorAll('button[data-rating]')] : [];
    return !!reveal && !!group && reveal.parentElement === group.parentElement && /\babsolute\b/.test(reveal.className)
        && group.getAttribute('aria-hidden') === 'true' && /\binvisible\b/.test(group.className)
        && tiles.length > 0 && tiles.every((b) => b.disabled && b.tabIndex === -1);
};

const COURSE = 7;
// A recording on the question: its play button is the control a plate that was a button swallowed.
const WITH_AUDIO = JSON.stringify({ front: [{ kind: 'audio', hash: 'a'.repeat(64) }], back: [] });
const card = (id, front, back, media = null) => ({
    id, node_id: 1, project_id: COURSE, project_name: 'Optics', project_color: '#0369a1', node_title: 'Lenses',
    front, back, media, difficulty: 0,
    last_reviewed: null, next_review: null, review_count: 0, ease_factor: 2.5, last_interval: 0,
    stability: null, fsrs_difficulty: null, state: 0, lapses: 0, learning_steps: 0, created_at: '2026-09-01',
});
globalThis.__store.setState({ projects: [], currentProjectId: COURSE });

try {
    // -----------------------------------------------------------------------
    section('a rating\'s interval is said in words, not read letter by letter');
    const srs = globalThis.__srs;
    const t = globalThis.__t;
    ok('srs exports spokenInterval', typeof srs.spokenInterval === 'function');
    if (typeof srs.spokenInterval === 'function') {
        const say = (days) => srs.spokenInterval(days, t);
        ok('10 minutes: "10 minutes or less"', say(10 / 1440) === '10 minutes or less', say(10 / 1440));
        ok('one minute: singular', say(1 / 1440) === '1 minute or less', say(1 / 1440));
        ok('3 hours: "3 hours or less"', say(3 / 24) === '3 hours or less', say(3 / 24));
        ok('17 days', say(17) === '17 days', say(17));
        ok('one day: singular', say(1) === '1 day', say(1));
        ok('1.8 months is said as 2 months', say(1.8 * 30.44) === '2 months', say(1.8 * 30.44));
        ok('2 years', say(730) === '2 years', say(730));
        // Every step of the visible ladder has a spoken twin with the same number.
        const steps = [0.5 / 1440, 59 / 1440, 1 / 24, 23 / 24, 1, 29, 30, 200, 364, 365, 3000];
        const same = steps.filter((d) => (srs.gapInWords(d).match(/[\d.]+/)?.[0]) !== (say(d).match(/[\d.]+/)?.[0]));
        ok('the spoken number is the shown number at every step', !same.length, same.map((d) => `${srs.gapInWords(d)} vs ${say(d)}`).join('; '));
    }

    // -----------------------------------------------------------------------
    section('a topic\'s own card list: the card is content, Reveal answer is the button');
    {
        blur();
        const m = globalThis.__mount(h(C.FlashcardView, { flashcards: [card(1, 'What bends light?', 'A lens', WITH_AUDIO), card(2, 'What is a prism?', 'A wedge of glass')], onClose() { }, onDelete() { } }));
        await settle();
        ok('no role="button" plate', !m.host.querySelector('[role="button"]'), m.host.querySelector('[role="button"]')?.outerHTML.slice(0, 90));
        ok('the face holds its recording\'s play button', !!m.host.querySelector('[aria-live="polite"] button'));
        ok('no control inside another', !nested(m.host), nested(m.host)?.outerHTML.slice(0, 90));
        const reveal = buttonSaying(m.host, /^Reveal answer$/);
        ok('a real button says Reveal answer', !!reveal);
        ok("…it covers the ratings row, hidden until the flip (the card keeps its height)", coversRatings(reveal, m.host), m.host.querySelector("[role=\"group\"]")?.outerHTML.slice(0, 120));
        const live = m.host.querySelector('[aria-live="polite"]');
        ok('the card face sits in a polite live region', !!live && /What bends light/.test(live.textContent), live?.outerHTML.slice(0, 90));
        ok('the old "Tap to reveal answer" line is gone (the button says it)', !/Tap to reveal/.test(m.host.textContent));
        reveal?.focus();
        await click(reveal);
        ok('the answer is shown in that region', /A lens/.test(live?.textContent ?? ''), live?.textContent);
        // The line under an answer divides it from the card's notes; with no notes it divides nothing.
        ok('a card with no notes draws no line under its answer', !live?.querySelector('hr'), live?.innerHTML.slice(-160));
        const group = m.host.querySelector('[role="group"]');
        ok('focus the Reveal button held moves to the ratings', !!group && doc.activeElement === group, doc.activeElement?.outerHTML.slice(0, 90));
        const good = m.host.querySelector('button[data-rating]:nth-child(3)') ?? buttonSaying(m.host, /^Good/);
        ok('a rating says when the card comes back in words', /^Good,? .*\b(minutes?|hours?|days?|months?|years?)\b/.test(spoken(good)) && !/[<]|\dm\b|\dmo\b/.test(spoken(good)), JSON.stringify(spoken(good)));
        ok('the eye reads the same words', /Good ?\d+\s(minutes?|hours?|days?)$/.test(good?.textContent ?? ''), good?.textContent);
        // A pointer still turns the card by pressing it.
        const plate = live?.closest('[data-card-plate]');
        ok('the plate is marked for the pointer', !!plate);
        await click(plate);
        ok('a click on the card turns it back (pointer)', !/A lens/.test(live?.textContent ?? '') && !!buttonSaying(m.host, /^Reveal answer$/));
        m.unmount();
    }

    // -----------------------------------------------------------------------
    section('a card in the feed: the same');
    {
        blur();
        let doneWith = null;
        const feedCard = { key: 'k', kind: 'flashcard', card: { ...card(3, 'Unit of focal power?', 'The dioptre', WITH_AUDIO), extra: 'One over the focal length in metres' }, isNew: true };
        const onDone = (k) => { doneWith = k; };
        const m = globalThis.__mount(h(C.FlashcardFeedCard, { card: feedCard, done: false, onDone }));
        await settle();
        ok('no role="button" plate', !m.host.querySelector('[role="button"]'), m.host.querySelector('[role="button"]')?.outerHTML.slice(0, 90));
        ok('the face holds its recording\'s play button', !!m.host.querySelector('[aria-live="polite"] button'));
        ok('no control inside another', !nested(m.host), nested(m.host)?.outerHTML.slice(0, 90));
        const reveal = buttonSaying(m.host, /^Reveal answer$/);
        ok('a real button says Reveal answer', !!reveal);
        ok("…it covers the ratings row, hidden until the flip (the card keeps its height)", coversRatings(reveal, m.host), m.host.querySelector("[role=\"group\"]")?.outerHTML.slice(0, 120));
        const live = m.host.querySelector('[aria-live="polite"]');
        ok('the card face sits in a polite live region', !!live && /focal power/.test(live.textContent));
        ok('the old "Tap to reveal" line is gone', !/Tap to reveal/.test(m.host.textContent));
        reveal?.focus();
        await click(reveal);
        ok('the answer is shown in that region', /dioptre/.test(live?.textContent ?? ''));
        ok('a card with notes keeps the line between its answer and the notes', !!live?.querySelector('hr') && /focal length in metres/.test(live?.textContent ?? ''), live?.innerHTML.slice(-160));
        const group = m.host.querySelector('[role="group"]');
        ok('focus the Reveal button held moves to the ratings', !!group && doc.activeElement === group, doc.activeElement?.outerHTML.slice(0, 90));
        const easy = buttonSaying(m.host, /^Easy/);
        const inWords = /\b\d+(\.\d)? (days?|months?|years?)\b/;
        ok('a day-scale rating says its interval in words', /^Easy,? /.test(spoken(easy)) && inWords.test(spoken(easy)) && !/\dmo\b/.test(spoken(easy)), JSON.stringify(spoken(easy)));
        // The hint is read as the button's description, after its name.
        ok('…and its hint says it in words too', inWords.test(easy?.title ?? '') && !/\d(mo|m|h|d|y)\b/.test(easy?.title ?? ''), JSON.stringify(easy?.title));
        await click(easy);
        ok('the card is rated', doneWith === 'k');
        // The feed marks it done, as the feed does on onDone.
        m.rerender(h(C.FlashcardFeedCard, { card: feedCard, done: true, onDone }));
        await settle();
        const line = spoken(m.host).match(/Next review in .*$/)?.[0] ?? spoken(m.host).slice(-80);
        ok('"Next review in" is said in words', /^Next review in \d+\s(days?|months?|years?)(?![a-z])/.test(line), line);
        m.unmount();
    }

    // -----------------------------------------------------------------------
    section('a card rated in the feed can be taken back');
    {
        blur();
        const writes = [];
        const was = globalThis.__api.sendAnswer;
        globalThis.__api.sendAnswer = async (answer, header, said) => {
            writes.push({ name: JSON.parse(header).id, ...answer.body });
            said('recorded');
            return answer.body.undo_answer ? {} : { ...answer.body };
        };
        const store = globalThis.__store;
        const feedCard = { key: 'u', kind: 'flashcard', card: card(4, 'Focal length of a flat mirror?', 'Infinite'), isNew: true };
        // The feed's own wiring: onDone marks the card done in the store, and the
        // card's `done` follows the store.
        const draw = () => h(C.FlashcardFeedCard, { card: feedCard, done: !!store.getState().feedDone.u, onDone: (k) => store.getState().markFeedCardDone(k) });
        store.setState({ feedDone: {}, feedHeader: { stats: { itemsDoneToday: 4, cardsReviewedToday: 3, newCardsIntroducedToday: 2 } } });
        const m = globalThis.__mount(draw());
        await settle();
        await click(buttonSaying(m.host, /^Reveal answer$/));
        await click(buttonSaying(m.host, /^Good/));
        m.rerender(draw());
        await settle();
        const undo = buttonSaying(m.host, /^Undo$/);
        ok('a rated card offers Undo beside when it comes back', !!undo && store.getState().feedDone.u === true);
        const stats = () => JSON.stringify(store.getState().feedHeader?.stats);
        const after = stats();
        undo?.focus();
        // Two presses before the first re-renders: one write back, not two.
        await act(async () => {
            undo?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
            undo?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        });
        await settle();
        m.rerender(draw());
        await settle();
        const restore = writes[1] ?? {};
        ok('a double press of Undo writes back once', writes.length === 2, `${writes.length} writes`);
        ok('Undo takes that rating back, by its name', writes.length >= 2 && !!writes[0].name && restore.undo_answer === writes[0].name, JSON.stringify(restore).slice(0, 160));
        ok('…the card is open again, not done', !store.getState().feedDone.u);
        ok('…the header count steps back', stats() === JSON.stringify({ itemsDoneToday: 4, cardsReviewedToday: 3, newCardsIntroducedToday: 2 }), `${after} -> ${stats()}`);
        const group = m.host.querySelector('[role="group"]');
        ok('…the ratings are offered again, and focus is on them', !!group && doc.activeElement === group && !buttonSaying(m.host, /^Undo$/), doc.activeElement?.outerHTML.slice(0, 90));
        // Rated again, then reported: the report holds the card, and an Undo
        // would write a schedule back under it.
        await click(buttonSaying(m.host, /^Good/));
        m.rerender(draw());
        await settle();
        const { useItemReports, cardRef } = globalThis.__reports;
        const reportRef = cardRef(4);
        await act(async () => { useItemReports.getState().setReport(reportRef, { id: 1, ref: reportRef, reason: 'wrong', createdAt: '2026-12-03T10:00:00.000Z', undoneAt: null, rewrite: null }); });
        m.rerender(draw());
        await settle();
        // The rating's Undo sits beside "Coming back later"; the report's own undo is the flag's.
        const nextLine = [...m.host.querySelectorAll('p')].find((p) => /Coming back later|Next review in/.test(p.textContent));
        const ratingUndo = nextLine?.parentElement?.querySelector('button');
        ok('a reported card offers no Undo of its rating', !!useItemReports.getState().byRef[reportRef] && !!nextLine && !ratingUndo, ratingUndo?.outerHTML.slice(0, 90) ?? 'no next-review line');
        await act(async () => { useItemReports.getState().setReport(reportRef, null); });
        m.unmount();
        globalThis.__api.sendAnswer = was;
        store.setState({ feedDone: {}, feedHeader: null });
    }

    // -----------------------------------------------------------------------
    section('a drill: the verdict is said, focus goes to it, the results are said');
    {
        blur();
        const spec = {
            modes: ['choice'], title: 'Capitals',
            items: [
                { prompt: 'Peru', answer: 'Lima', distractors: ['Quito', 'Bogota', 'Santiago'] },
                { prompt: 'Chile', answer: 'Santiago', distractors: ['Quito', 'Bogota', 'Lima'] },
            ],
            target: { count: 2, secondsPerItem: null },
        };
        const m = globalThis.__mount(h(C.DrillPlayer, { spec }));
        await settle();
        await click(buttonSaying(m.host, /^Start drill$/));
        const status = () => [...m.host.querySelectorAll('[role="status"]')].map((s) => s.textContent).join(' ').trim();
        ok('a status region is there before any answer', m.host.querySelector('[role="status"]') !== null && status() === '', status());
        const prompt = m.host.textContent.includes('Peru') ? 'Peru' : 'Chile';
        const right = prompt === 'Peru' ? 'Lima' : 'Santiago';
        const wrong = buttons(m.host).find((b) => b.hasAttribute('data-answer-option') && spoken(b) !== right && /Quito|Bogota|Lima|Santiago/.test(spoken(b)))
            ?? buttons(m.host).find((b) => /^(Quito|Bogota)$/.test(spoken(b)));
        wrong?.focus();
        await click(wrong);
        ok('a wrong pick says "Not quite"', /^Not quite\b/.test(status()), status());
        const box = doc.activeElement;
        ok('focus moves to the verdict box (the picked option is disabled)', !!box && box.getAttribute('tabindex') === '-1' && /Not quite/.test(box.textContent ?? ''), box?.outerHTML.slice(0, 90));
        await click(buttonSaying(m.host, /^Next$/));
        const option = doc.activeElement;
        ok('the next item puts focus on its first option', !!option && option.hasAttribute('data-answer-option'), option?.outerHTML.slice(0, 90));
        ok('the status is cleared for the next item', status() === '', status());
        const second = m.host.textContent.includes('Peru') ? 'Lima' : 'Santiago';
        await click(buttons(m.host).find((b) => b.hasAttribute('data-answer-option') && spoken(b) === second));
        ok('a right pick says "Correct"', /^Correct\b/.test(status()), status());
        await settle(1200);
        const results = doc.activeElement;
        ok('the results take focus and say the score', !!results && /1\s*of\s*2|1\/2/.test(spoken(results)), results?.outerHTML.slice(0, 120));
        const rows = [...m.host.querySelectorAll('li')];
        ok('each result row says right or missed in words, not only in colour', rows.length === 2 && rows.every((r) => /\b(Correct|Not quite)\b/.test(spoken(r))), rows.map(spoken).join(' | '));
        m.unmount();
    }

    // -----------------------------------------------------------------------
    section('the mastery check: Enter moves on and submits, the result is said');
    {
        blur();
        const q = (i, a) => ({ uuid: `00000000-0000-4000-8000-00000000000${i}`, quizId: 100 + i, question: `Fill in ${i}: ___`, type: 'fill_in', correct_answer: a, explanation: '' });
        const questions = [q(1, 'lens'), q(2, 'prism'), q(3, 'mirror'), q(4, 'focus')];
        let submitted = null;
        globalThis.__api.drawMasteryCheck = async () => ({ questions, bankSize: 4, status: 'in_progress', minQuestions: 4 });
        globalThis.__api.submitMasteryCheck = async (...args) => { submitted = args; return { passed: true, pass_threshold: 0.8, completed: true }; };
        const m = globalThis.__mount(h(C.MasteryGateModal, { isOpen: true, onClose() { }, nodeId: 1, nodeTitle: 'Lenses', projectId: COURSE, onPassed() { } }));
        await settle(80);
        const answers = ['lens', 'prism', 'mirror', 'focus'];
        const at = () => (doc.body.textContent.match(/Question (\d) of 4/) ?? [])[1];
        for (let i = 0; i < 4; i++) {
            const input = doc.querySelector('[role="dialog"] input[type="text"], [role="dialog"] input:not([type])');
            if (!input) { ok(`question ${i + 1} has a text box`, false); break; }
            if (i > 0) ok(`question ${i + 1}: its box has the focus Enter left`, at() === String(i + 1) && doc.activeElement === input, doc.activeElement?.outerHTML.slice(0, 80));
            await typeInto(input, answers[i]);
            input.focus();
            await pressKey(input, 'Enter');
            await settle(60);
            if (i < 3) ok(`Enter on question ${i + 1} moves to question ${i + 2}`, at() === String(i + 2), `at ${at()}`);
        }
        ok('Enter on the last question submits the check', !!submitted, 'nothing sent');
        await settle(60);
        const res = doc.activeElement;
        ok('the result takes focus and says it passed', !!res && /Mastery check passed/.test(spoken(res)), res?.outerHTML.slice(0, 120));
        m.unmount();
        delete globalThis.__api.drawMasteryCheck;
        delete globalThis.__api.submitMasteryCheck;
    }
    section('the mastery check: Enter lands in a number box or on the first choice, Previous does not pull focus');
    {
        blur();
        const base = { explanation: '' };
        const questions = [
            { ...base, uuid: '00000000-0000-4000-8000-000000000011', quizId: 111, question: 'Name the part: ___', type: 'fill_in', correct_answer: 'lens' },
            { ...base, uuid: '00000000-0000-4000-8000-000000000012', quizId: 112, question: 'Focal length in cm?', type: 'numeric', correct_answer: '20', unit: 'cm' },
            { ...base, uuid: '00000000-0000-4000-8000-000000000013', quizId: 113, question: 'Which bends light?', type: 'multiple_choice', options: ['A lens', 'A wall', 'A shadow'], correct_answer: 'A lens' },
            { ...base, uuid: '00000000-0000-4000-8000-000000000014', quizId: 114, question: 'Name it: ___', type: 'fill_in', correct_answer: 'prism' },
        ];
        globalThis.__api.drawMasteryCheck = async () => ({ questions, bankSize: 4, status: 'in_progress', minQuestions: 4 });
        globalThis.__api.submitMasteryCheck = async () => ({ passed: true, pass_threshold: 0.8, completed: true });
        const m = globalThis.__mount(h(C.MasteryGateModal, { isOpen: true, onClose() { }, nodeId: 1, nodeTitle: 'Lenses', projectId: COURSE, onPassed() { } }));
        await settle(80);
        const at = () => (doc.body.textContent.match(/Question (\d) of 4/) ?? [])[1];
        const first = doc.querySelector('[role="dialog"] input');
        await typeInto(first, 'lens');
        first.focus();
        await pressKey(first, 'Enter');
        await settle(60);
        const num = doc.querySelector('[role="dialog"] input[inputmode="decimal"]');
        ok('Enter onto a number question puts focus in its box', at() === '2' && !!num && doc.activeElement === num, doc.activeElement?.outerHTML.slice(0, 90));
        await typeInto(num, '20');
        num?.focus();
        await pressKey(num, 'Enter');
        await settle(60);
        const option = doc.querySelector('[role="dialog"] [data-answer-option]');
        ok('Enter onto a choice question puts focus on its first option', at() === '3' && !!option && doc.activeElement === option, doc.activeElement?.outerHTML.slice(0, 90));
        const prev = [...doc.querySelectorAll('[role="dialog"] button')].find((b) => spoken(b) === 'Previous');
        prev?.focus();
        await click(prev);
        await settle(60);
        ok('Previous after Enter leaves focus where the press was', at() === '2' && doc.activeElement === prev, doc.activeElement?.outerHTML.slice(0, 90));
        m.unmount();
        delete globalThis.__api.drawMasteryCheck;
        delete globalThis.__api.submitMasteryCheck;
    }

    // -----------------------------------------------------------------------
    section('a review session covers the page: the page behind is inert');
    {
        const I = globalThis.__inert;
        ok('hooks/useInertPage exports useInertPage', typeof I.useInertPage === 'function');
        if (typeof I.useInertPage === 'function') {
            const R = require('react');
            const { createRoot } = require('react-dom/client');
            const mountWith = (el, where) => {
                const host = doc.createElement('div'); where.appendChild(host);
                const r = createRoot(host);
                R.act(() => r.render(el));
                return { rerender: (next) => R.act(() => r.render(next)), unmount: () => { R.act(() => r.unmount()); host.remove(); } };
            };
            const app = doc.getElementById('root');
            const behind = doc.createElement('button'); behind.textContent = 'Study'; app.appendChild(behind);
            behind.focus();
            function Cover({ on }) { I.useInertPage(on); return null; }
            const toast = doc.createElement('div'); doc.body.appendChild(toast);
            const m = mountWith(R.createElement(Cover, { on: true }), toast);
            ok('the app root is inert while it is open', app.inert === true || app.hasAttribute('inert'));
            ok('what sits beside the app (notices, the session itself) is not', !toast.closest('[inert]'));
            m.rerender(R.createElement(Cover, { on: false }));
            ok('closed, the page is back', !app.hasAttribute('inert'));
            m.rerender(R.createElement(Cover, { on: true }));
            m.unmount();
            ok('unmounted, the page is back', !app.hasAttribute('inert'));
            const a = mountWith(R.createElement(Cover, { on: true }), toast);
            const b = mountWith(R.createElement(Cover, { on: true }), toast);
            a.unmount();
            ok('two covers: closing one keeps the page inert under the other', app.hasAttribute('inert'));
            b.unmount();
            ok('…and closing both gives it back', !app.hasAttribute('inert'));
            app.setAttribute('inert', '');
            const c = mountWith(R.createElement(Cover, { on: true }), toast);
            c.unmount();
            ok('a page that was inert before stays inert', app.hasAttribute('inert'));
            app.removeAttribute('inert');
            behind.remove(); toast.remove();
        }
        const review = read('src/components/GlobalFlashcardReview.tsx');
        const surface = /function SessionSurface[\s\S]*?\r?\n}\r?\n/.exec(review)?.[0] ?? '';
        ok('the review session\'s surface makes the page behind it inert', /useInertPage\(true\)/.test(surface));
        ok('…before its focus contract runs, so focus goes back to a live page', surface.indexOf('useInertPage(') > -1 && surface.indexOf('useInertPage(') < surface.indexOf('useDialogFocus('));
    }

    // -----------------------------------------------------------------------
    section('focus a control no longer holds');
    {
        const A = globalThis.__a11y;
        const b = doc.createElement('button'); doc.body.append(b); b.focus();
        ok('an enabled button holds focus', !A.focusIsLost(b));
        b.disabled = true;
        ok('a button disabled under the focus holds nothing (a graded option)', A.focusIsLost(b));
        b.remove();
    }
} catch (e) {
    ok('the gate ran to the end', false, e?.stack?.split('\n').slice(0, 4).join(' | '));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
