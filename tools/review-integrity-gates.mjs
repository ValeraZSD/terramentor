// tools/review-integrity-gates.mjs — a rating is on the server, waits on this
// device, or did not happen, on the two review surfaces that write one per press.
//
// Run:  node tools/review-integrity-gates.mjs
//
// Mounts the REAL FlashcardView (a topic's cards) and GlobalFlashcardReview
// (the full-screen session) in jsdom, with `api` and `store` stubbed so each
// request can be made to fail, hang or be refused on demand. What is asserted:
//
//   - a rating the server REFUSES leaves the SAME card on screen with the count
//     unchanged and an error toast, and offers no undo of a rating that never
//     landed;
//   - one it could not take now (an HTTP 500, a dropped connection) is kept on
//     this device: the session goes on, says where it is kept, and its undo
//     works;
//   - while a save is in flight, a second press (button or key) sends nothing;
//   - an undo names the rating it takes back (`undo_answer`, the name the rating
//     was sent under), and when the server refuses it the step is dropped with a
//     toast rather than pretending to have worked — and the step before it
//     still undoes;
//   - in the session: 1-4 on the Paused screen rate nothing (End session
//     leaves the queue on a flipped card), undo is the key printed Z on any
//     layout, a failed load says so with a retry instead of "No Cards Due",
//     and Review Again does not carry the last round's deleted count.

import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const { JSDOM } = require('jsdom');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
const { window } = dom;
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event',
    'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
    'DOMParser', 'File', 'Blob', 'XMLSerializer', 'localStorage']) {
    try { globalThis[k] = window[k]; }
    catch { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); }
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = window.matchMedia || (q => ({ matches: false, media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } }));
globalThis.ResizeObserver = window.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
window.HTMLMediaElement.prototype.play = async () => { };
window.HTMLMediaElement.prototype.pause = () => { };

// Inside the project, as review-queue-gates does: `node_modules/.cache` is ignored by git.
const cache = join(here, '..', 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const outfile = join(cache, `review-integrity-${process.pid}.cjs`);

await require('esbuild').build({
    stdin: {
        contents: `
            import * as React from 'react';
            import '../src/i18n';
            import { createRoot } from 'react-dom/client';
            import { act as domAct } from 'react';
            import FlashcardView from '../src/components/FlashcardView';
            import GlobalFlashcardReview from '../src/components/GlobalFlashcardReview';
            import { allAnswers, forgetAnswer } from '../src/offline/answerStore';
            const act = React.act || domAct;
            globalThis.__act = act;
            globalThis.__kept = allAnswers;
            globalThis.__forget = () => Promise.all(allAnswers().map(a => forgetAnswer(a.id)));
            // fetchCards: how the session loads its cards (default: these cards).
            globalThis.__mount = (kind, cards, fetchCards) => {
                const el = document.createElement('div');
                document.body.appendChild(el);
                const root = createRoot(el);
                act(() => {
                    root.render(kind === 'view'
                        ? React.createElement(FlashcardView, { flashcards: cards, onClose: () => { }, onDelete: () => { } })
                        : React.createElement(GlobalFlashcardReview, { fetchCards: fetchCards || (async () => cards), title: 'Gate', onClose: () => { }, onComplete: () => { } }));
                });
                return { el, unmount: () => { act(() => root.unmount()); el.remove(); } };
            };
        `,
        resolveDir: here,
        loader: 'tsx',
    },
    bundle: true, format: 'cjs', platform: 'browser', jsx: 'automatic',
    outfile, logLevel: 'warning',
    define: { 'process.env.NODE_ENV': '"development"' },
    loader: { '.css': 'empty', '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty' },
    plugins: [{
        name: 'stubs',
        setup(build) {
            build.onResolve({ filter: /\/store$/ }, () => ({ path: 'store-stub', namespace: 'stub' }));
            build.onResolve({ filter: /\/api$/ }, () => ({ path: 'api-stub', namespace: 'stub' }));
            build.onLoad({ filter: /^store-stub$/, namespace: 'stub' }, () => ({
                contents: `export const useStore = Object.assign((sel) => sel(globalThis.__store), { getState: () => globalThis.__store });`,
                loader: 'js',
            }));
            build.onLoad({ filter: /^api-stub$/, namespace: 'stub' }, () => ({
                // newAttemptId too: the study clock (mounted by the session) names
                // its flushes with it, and a stub missing a named export fails the build.
                contents: `export const api = new Proxy({}, { get: (_, key) => globalThis.__api[key] || (async () => ({})) });
export const newAttemptId = () => Math.random().toString(16).slice(2).padEnd(16, '0');`,
                loader: 'js',
            }));
        },
    }],
});

const toasts = [];
globalThis.__store = { addToast: (...a) => toasts.push(a), showConfirm: async () => true, a11y: { readAloud: false, speechRate: 100, readingLine: false, confirmAnswers: false, cardAudioAutoplay: true } };
/** What the next rating or undo comes to: a function (id, data, said) => Promise. `said` takes the server's word on it. */
let respond = null;
const calls = [];
globalThis.__api = {
    sendAnswer: (answer, header, said) => {
        const id = Number(answer.path.split('/').pop());
        calls.push({ id, name: JSON.parse(header).id, data: answer.body });
        return respond(id, answer.body, said);
    },
    deleteFlashcard: async () => ({}),
};
require(outfile);
const act = globalThis.__act;

const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
const $$ = (root, sel) => [...root.querySelectorAll(sel)];
const text = (root) => root.textContent || '';
// A control that is not on screen is a missed press, not a crash: the checks
// after it say what is wrong.
const click = async (el) => { if (!el) return; await act(async () => { el.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); }); await flush(); };
const key = async (k, code) => { await act(async () => { window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, code, bubbles: true })); }); await flush(); };
const button = (root, label) => $$(root, 'button').find(b => (b.textContent || '').trim().startsWith(label));
const undoButton = (doc) => doc.querySelector('button[aria-label="Undo the last rating"]');
const ratingCalls = () => calls.filter(c => c.data.rating != null);
const undoCalls = () => calls.filter(c => c.data.undo_answer);
/** What a review session says under the next card and on its summary, while ratings before it wait to be sent. */
const KEPT = ['Ratings kept on this device. They will be sent by themselves.', 'Ratings kept on this device until your computer is back.'];
const saysKept = (root) => KEPT.some(words => text(root).includes(words));

const mkCards = () => [1, 2, 3].map(id => ({
    id, node_id: 1, front: `Question ${id}`, back: `Answer ${id}`, difficulty: 0,
    last_reviewed: null, next_review: null, review_count: 0, ease_factor: 2.5, last_interval: 0,
    stability: null, fsrs_difficulty: null, state: 0, lapses: 0, learning_steps: 0, created_at: '2026-09-01',
}));
const rated = (id, data) => ({ ...mkCards()[id - 1], ...(data.undo_answer ? {} : { ...data, review_count: 1 }) });
const saved = async (id, data, said) => { said('recorded'); return rated(id, data); };
/** Answers when the test says so (`release`). */
let release = null;
const held = (id, data, said) => new Promise(r => { release = () => { said('recorded'); r(rated(id, data)); }; });
const http500 = async (id, data, said) => { said('open'); throw Object.assign(new Error('API error: 500'), { status: 500 }); };
const offline = async () => { throw new TypeError('Failed to fetch'); };
const refused = async (id, data, said) => { said('refused'); throw Object.assign(new Error('Card not found'), { status: 404 }); };
const reset = async () => { await act(async () => { await globalThis.__forget(); }); calls.length = 0; toasts.length = 0; };

// ---- FlashcardView ----------------------------------------------------------
console.log('\n--- FlashcardView: a refused rating stays on the card ---');
{
    await reset();
    const m = globalThis.__mount('view', mkCards());
    const doc = window.document;
    await key(' ');
    respond = refused;
    await click(button(doc.body, 'Good'));
    check('a refusal leaves the same card on screen', text(doc.body).includes('Question 1') && text(doc.body).includes('1 of 3'),
        text(doc.body).match(/\d of 3/)?.[0]);
    check('with an error toast', toasts.some(t => t[0] === 'error' && t[1] === 'Failed to update card'), JSON.stringify(toasts));
    check('and no undo for a rating that never landed', !undoButton(doc));
    check('nothing of it is kept to be sent later', globalThis.__kept().length === 0, `${globalThis.__kept().length} kept`);
    respond = saved;
    await key('3');
    // Which card is on screen, not the "N of 3" count: Good on a NEW card puts
    // it on the learning ladder, and a card on the ladder is not yet counted.
    check('rated again and taken: sent once more, and the session moves on', ratingCalls().length === 2 && text(doc.body).includes('Question 2'),
        `${ratingCalls().length} calls`);
    check('and only now offers its undo', !!undoButton(doc));
    m.unmount();
}

console.log('\n--- FlashcardView: a rating the server could not take now waits here ---');
for (const [why, how] of [['an HTTP 500', http500], ['a dropped connection', offline]]) {
    await reset();
    const m = globalThis.__mount('view', mkCards());
    const doc = window.document;
    await key(' ');
    respond = how;
    await click(button(doc.body, 'Good'));
    const kept = globalThis.__kept();
    check(`${why}: the rating is kept, under the name it was sent by`, kept.length === 1 && kept[0].kind === 'rating' && kept[0].id === ratingCalls()[0]?.name,
        JSON.stringify(kept.map(a => a.kind)));
    check('…the session goes on to the next card, with no toast', text(doc.body).includes('Question 2') && toasts.length === 0, JSON.stringify(toasts));
    respond = saved;
    await click(undoButton(doc));
    check('…and its undo takes it back: the card is there again, the rating is not kept',
        text(doc.body).includes('Question 1') && undoCalls()[0]?.data.undo_answer === kept[0]?.id && globalThis.__kept().length === 0,
        `${undoCalls().length} undos, ${globalThis.__kept().length} kept`);
    m.unmount();
}

console.log('\n--- FlashcardView: a save in flight locks the ratings ---');
{
    await reset();
    const m = globalThis.__mount('view', mkCards());
    const doc = window.document;
    await key(' ');
    respond = held;
    await click(button(doc.body, 'Good'));
    const easy = button(doc.body, 'Easy');
    if (easy) await click(easy);
    await key('2');
    check('a second press (button or key) sends nothing while the first is in flight', ratingCalls().length === 1, `${ratingCalls().length} requests`);
    await act(async () => { release?.(); });
    await flush();
    check('when it lands, the session moves on by ONE card', text(doc.body).includes('Question 2'));
    m.unmount();
}

console.log('\n--- FlashcardView: an undo the server refuses ---');
{
    await reset();
    const m = globalThis.__mount('view', mkCards());
    const doc = window.document;
    respond = saved;
    await key(' ');
    await click(button(doc.body, 'Good'));
    await key(' ');
    await click(button(doc.body, 'Good'));
    const second = ratingCalls()[1]?.name;
    respond = refused;
    await click(undoButton(doc));
    check('the undo names the rating it takes back', undoCalls()[0]?.data.undo_answer === second && !!second,
        `${undoCalls()[0]?.data.undo_answer} vs ${second}`);
    check('refused: the session stays where it was, with a toast',
        text(doc.body).includes('Question 3') && toasts.some(t => t[0] === 'error'), JSON.stringify(toasts));
    respond = saved;
    await click(undoButton(doc));
    check('the refused step is dropped: the next undo takes back the FIRST rating',
        undoCalls().length === 2 && undoCalls()[1].data.undo_answer === ratingCalls()[0].name
        && undoCalls()[1].id === 1 && text(doc.body).includes('Question 1'),
        `${undoCalls().length} undos, id ${undoCalls()[1]?.id}`);
    m.unmount();
}

// ---- GlobalFlashcardReview --------------------------------------------------
console.log('\n--- GlobalFlashcardReview: the same rules ---');
{
    await reset();
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    await key(' ');
    respond = refused;
    await key('3');
    check('a refused rating stays on the card, with a toast', text(doc.body).includes('Question 1')
        && toasts.some(t => t[0] === 'error' && t[1] === 'Failed to update card'));
    respond = held;
    await reset();
    await key('3');
    await key('4');
    check('a second key press sends nothing while the first is in flight', ratingCalls().length === 1, `${ratingCalls().length} requests`);
    await act(async () => { release?.(); });
    await flush();
    check('when it lands, the next card is shown', text(doc.body).includes('Question 2'));
    const name = ratingCalls()[0]?.name;
    respond = refused;
    await key('z');
    check('the undo names the rating it takes back', undoCalls()[0]?.data.undo_answer === name && !!name, `${undoCalls()[0]?.data.undo_answer} vs ${name}`);
    check('refused: still on the next card, a toast, and no undo left to offer',
        text(doc.body).includes('Question 2') && toasts.some(t => t[0] === 'error') && !undoButton(doc),
        `undo button ${!!undoButton(doc)}, ${JSON.stringify(toasts)}`);
    m.unmount();
}
{
    await reset();
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    respond = offline;
    await key(' ');
    await key('4');
    check('a rating with no connection is kept, the session goes on, no toast',
        text(doc.body).includes('Question 2') && globalThis.__kept().filter(a => a.kind === 'rating').length === 1 && toasts.length === 0, JSON.stringify(toasts));
    check('…and says that the ratings are still to be saved', saysKept(doc.body), text(doc.body).slice(-300));
    for (let i = 0; i < 2; i++) { await key(' '); await key('4'); }
    check('…on the summary too, with every rating kept once',
        text(doc.body).includes('Session Complete') && saysKept(doc.body) && globalThis.__kept().filter(a => a.kind === 'rating').length === 3,
        `${globalThis.__kept().length} kept`);
    m.unmount();
}

console.log('\n--- taken back with no connection: what waits is no rating ---');
for (const kind of ['view', 'global']) {
    for (const [when, first] of [['given with no connection', offline], ['the server has', saved]]) {
        await reset();
        const m = globalThis.__mount(kind, mkCards());
        await flush();
        const doc = window.document;
        respond = first;
        await key(' ');
        await key('4');
        respond = offline;
        await key('z');
        check(`${kind}, a rating ${when}: only its undo waits, on the card it was for`,
            text(doc.body).includes('Question 1') && globalThis.__kept().map(a => a.kind).join() === 'undo', globalThis.__kept().map(a => a.kind).join());
        check('…which is asked again, with no word on what is saved',
            text(doc.body).includes('How well did you know this?') && !/kept on this device|saved yet/i.test(text(doc.body)), text(doc.body).slice(-300));
        m.unmount();
    }
    // No storage takes it: closing the page would bring the rating back.
    await reset();
    const m = globalThis.__mount(kind, mkCards());
    await flush();
    const doc = window.document;
    respond = saved;
    await key(' ');
    await key('4');
    const real = window.Storage.prototype.setItem;
    window.Storage.prototype.setItem = () => { throw new Error('full'); };
    respond = offline;
    await key('z');
    check(`${kind}, an undo this device cannot store: the page is to stay open`, text(doc.body).includes('Not saved yet. Keep this page open until it is.'), text(doc.body).slice(-300));
    window.Storage.prototype.setItem = real;
    m.unmount();
}

console.log('\n--- GlobalFlashcardReview: no card on screen, nothing rated ---');
{
    await reset();
    respond = saved;
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    await key(' ');
    await key('4');
    await key(' ');
    await click(button(doc.body, 'End session'));
    check('End session on a flipped card shows the Paused screen', text(doc.body).includes('Session Paused'), text(doc.body).slice(0, 120));
    await key('1');
    await key('4');
    // End session leaves the queue on the flipped card; the keys rated it unseen.
    check('…and 1-4 there rate nothing', ratingCalls().length === 1, `${ratingCalls().length - 1} ratings sent from Paused`);
    await key('z');
    check('…nor does z take back a rating the screen does not show', undoCalls().length === 0, `${undoCalls().length} undos`);
    await click(button(doc.body, 'Resume session'));
    check('Resume brings the same card back unrated', text(doc.body).includes('Question 2') && ratingCalls().length === 1);
    m.unmount();
}
{
    await reset();
    respond = saved;
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    for (let i = 0; i < 3; i++) { await key(' '); await key('4'); }
    check('every card rated: Session Complete', text(doc.body).includes('Session Complete'));
    await key('z');
    // The Complete screen has no Undo button: z is the way back from a
    // mis-tap on the last card.
    check('z there still takes back the last rating', undoCalls().length === 1 && text(doc.body).includes('Question 3'),
        `${undoCalls().length} undos`);
    m.unmount();
}

console.log('\n--- GlobalFlashcardReview: undo is the key printed Z on any layout ---');
{
    await reset();
    respond = saved;
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    await key(' ');
    await key('4');
    check('rated: the next card is shown', text(doc.body).includes('Question 2'));
    // Dvorak types ";" where QWERTY has Z: the letter the layout types wins.
    await key(';', 'KeyZ');
    check('Dvorak: ";" on the key printed Z is not an undo', undoCalls().length === 0 && text(doc.body).includes('Question 2'),
        `${undoCalls().length} undos`);
    await key('я', 'KeyZ');
    check('Russian layout: "я" on the key printed Z undoes', undoCalls().length === 1 && text(doc.body).includes('Question 1'),
        `${undoCalls().length} undos`);
    m.unmount();
}

console.log('\n--- GlobalFlashcardReview: a failed load is not an empty deck ---');
{
    await reset();
    let attempts = 0;
    const flaky = async () => { if (attempts++ === 0) throw new Error('API error: 500'); return mkCards(); };
    const m = globalThis.__mount('global', null, flaky);
    await flush();
    const doc = window.document;
    check('a failed load does not say "No Cards Due"', !text(doc.body).includes('No Cards Due'), text(doc.body).slice(0, 120));
    check('…it says the cards could not be loaded', text(doc.body).includes("Couldn't load your cards"));
    const retry = button(doc.body, 'Try again');
    check('…and offers to try again', !!retry);
    await click(retry);
    check('trying again loads the session', attempts === 2 && text(doc.body).includes('Question 1'), `${attempts} loads`);
    m.unmount();
}

console.log('\n--- GlobalFlashcardReview: Review Again starts its counts from zero ---');
{
    await reset();
    respond = saved;
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    await click(doc.querySelector('button[aria-label="Edit or delete this card"]'));
    await click(doc.querySelector('button[aria-label="Delete this card"]'));
    await flush();
    for (let i = 0; i < 2; i++) { await key(' '); await key('4'); }
    check('a card deleted in the session is counted on its summary', /deleted 1/.test(text(doc.body)), text(doc.body).slice(0, 200));
    await click(button(doc.body, 'Review Again'));
    for (let i = 0; i < 3; i++) { await key(' '); await key('4'); }
    const summary = text(doc.body);
    check('the next round\'s summary does not repeat it', summary.includes('Session Complete') && !/deleted/.test(summary), summary.slice(0, 200));
    m.unmount();
}

try { require('node:fs').rmSync(outfile, { force: true }); } catch { /* the cache is ignored */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
