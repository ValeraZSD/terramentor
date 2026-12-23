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
//     layout, a failed load says so with a retry instead of "No cards due",
//     and Review again counts its round from zero;
//   - on a phone the header is one way out, Undo and a More menu, the ratings
//     say when in plain words, and the finish line is one sentence.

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
// The device: a finger and no mouse (no query matches), or `desktop`, a mouse and keys.
// `narrow`: a window under 640px, whatever the pointer.
let desktop = false, narrow = false;
const onMedia = new Set();
window.matchMedia = window.matchMedia || (q => ({ 
    get matches() { return (desktop && /pointer: fine/.test(q)) || (narrow && q === 'not all and (min-width: 640px)'); },
    media: q, addEventListener(_, f) { onMedia.add(f); }, removeEventListener(_, f) { onMedia.delete(f); }, addListener() { }, removeListener() { },
}));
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
            import { sendWaiting } from '../src/offline/answerSender';
            globalThis.__sendWaiting = sendWaiting;
            import { useItemReports } from '../src/utils/itemReportStore';
            import { cardRef } from '../src/utils/itemReports';
            globalThis.__reports = { useItemReports, cardRef };
            const act = React.act || domAct;
            // The caller's own list, which drops a deleted card as StudyTools does.
            function View({ cards }) {
                const [list, setList] = React.useState(cards);
                globalThis.__addCard = card => setList(l => [...l, card]);
                return React.createElement(FlashcardView, { flashcards: list, onClose: () => { }, onDelete: id => setList(l => l.filter(c => c.id !== id)) });
            }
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
                        ? React.createElement(View, { cards })
                        : React.createElement(GlobalFlashcardReview, { fetchCards: fetchCards || (async () => cards), title: 'Gate', onClose: () => { globalThis.__closed = (globalThis.__closed || 0) + 1; }, onComplete: () => { } }));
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
export const newAttemptId = () => Math.random().toString(16).slice(2).padEnd(16, '0');
export const setSignedOutHandler = () => {};`,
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
const menuRow = (doc, label) => $$(doc, '[role="menuitem"]').find(b => (b.textContent || '').trim() === label);
const ratingCalls = () => calls.filter(c => c.data.rating != null);
const undoCalls = () => calls.filter(c => c.data.undo_answer);
/** What a review session says under the next card and on its summary, while ratings before it wait to be sent. */
const saysKept = (root) => /Ratings kept on this device\. You can close this page\. They're sent once your computer (is on|can save them) and this page is open\./.test(text(root));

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
const refused = async (id, data, said) => { said('refused'); throw Object.assign(new Error('The server says no'), { status: 409 }); };
/** Deleted in another window: how the server says it (server/lateRating.js), with the key its text is known by. */
const gone = async (id, data, said) => { said('refused'); throw Object.assign(new Error('Flashcard not found'), { status: 404, data: { error: 'Flashcard not found', messageKey: 'Flashcard not found' } }); };
/** Reported since: the rating stands until the report is undone or the card is edited (server/lateRating.js). */
const reported = async (id, data, said) => { said('refused'); throw Object.assign(new Error('This card is reported. Undo the report or edit the card first.'), { status: 409, data: { conflict: 'reported' } }); };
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

console.log('\n--- FlashcardView: a deleted card takes no other card with it ---');
{
    await reset();
    const m = globalThis.__mount('view', mkCards());
    const doc = window.document;
    await click(button(doc.body, 'Edit this card'));
    await click(doc.querySelector('button[aria-label="Delete this card"]'));
    await flush();
    check('the next card is shown, not the one after it', text(doc.body).includes('Question 2'), text(doc.body).match(/Question \d/)?.[0]);
    // Cards still being made join the caller's list, not this run.
    await act(async () => { globalThis.__addCard({ ...mkCards()[0], id: 99, front: 'Question 9' }); });
    respond = saved;
    for (let i = 0; i < 2; i++) { await key(' '); await key('4'); }
    check('and the run ends counting the two that are left', text(doc.body).includes('You reviewed all 2 flashcards'), text(doc.body).slice(0, 160));
    await click(button(doc.body, 'Study again'));
    for (let i = 0; i < 3; i++) { await key(' '); await key('4'); }
    check('Study again takes the list as it is now and counts all of it', text(doc.body).includes('You reviewed all 3 flashcards'), text(doc.body).slice(0, 160));
    m.unmount();
}

console.log('\n--- FlashcardView: a card deleted in another window does not hold the run ---');
{
    await reset();
    const m = globalThis.__mount('view', mkCards());
    const doc = window.document;
    respond = (...a) => a[0] === 2 ? gone(...a) : saved(...a);
    await key(' '); await key('4');
    await key(' '); await key('4');
    await flush();
    check('the run goes on to the next card and says why', text(doc.body).includes('Question 3') && toasts.some(t => t[1] === 'Flashcard deleted') && !toasts.some(t => t[0] === 'error'), `${text(doc.body).match(/Question \d/)?.[0]} ${JSON.stringify(toasts)}`);
    await key(' '); await key('4');
    check('and ends counting the two that were rated', text(doc.body).includes('You reviewed all 2 flashcards'), text(doc.body).slice(0, 160));
    m.unmount();
}

console.log('\n--- FlashcardView: no card on screen, nothing rated ---');
{
    await reset();
    let m = globalThis.__mount('view', mkCards());
    const doc = window.document;
    respond = saved;
    for (let i = 0; i < 3; i++) { await key(' '); await key('4'); }
    check('every card rated: Session complete', text(doc.body).includes('Session complete'));
    // Again: the one key that writes for a card just rated and not due.
    await key(' '); await key('1');
    check('Space and 1-4 there rate nothing', ratingCalls().length === 3, `${ratingCalls().length} ratings sent for 3 cards`);
    respond = held;
    await key('z');
    check('Study again waits for an undo in flight', button(doc.body, 'Study again')?.disabled === true);
    await act(async () => { release?.(); });
    await flush();
    check('z there still takes back the last rating', undoCalls().length === 1 && text(doc.body).includes('Question 3'), `${undoCalls().length} undos`);
    m.unmount();

    await reset();
    respond = saved;
    m = globalThis.__mount('view', mkCards());
    for (let i = 0; i < 2; i++) { await key(' '); await key('4'); }
    await click(button(doc.body, 'Edit this card'));
    await click(doc.querySelector('button[aria-label="Delete this card"]'));
    await flush();
    respond = (...a) => a[0] === 3 ? gone(...a) : saved(...a);
    await key(' '); await key('4');
    check('the last card deleted is counted as deleted once', text(doc.body).includes('You reviewed all 2 flashcards'), text(doc.body).slice(0, 160));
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
    await click(button(doc.body, 'Edit this card'));
    check('and the editor does not open on a card about to change', !doc.querySelector('button[aria-label="Delete this card"]'));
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
        text(doc.body).includes('Session complete') && saysKept(doc.body) && globalThis.__kept().filter(a => a.kind === 'rating').length === 3,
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
    check(`${kind}, an undo this device cannot store: the page is to stay open`, text(doc.body).includes('Not saved yet. Keep this page open until your computer saves it, or it will be lost.'), text(doc.body).slice(-300));
    window.Storage.prototype.setItem = real;
    m.unmount();
}

for (const kind of ['view', 'global']) {
    console.log(`\n--- ${kind}: an undo of a card deleted in another window ---`);
    await reset();
    const m = globalThis.__mount(kind, mkCards());
    await flush();
    const doc = window.document;
    respond = saved;
    await key(' '); await key('4');
    await key(' '); await key('4');
    respond = gone;
    await key('z');
    check('says why and stays where it was', text(doc.body).includes('Question 3') && toasts.some(t => t[1] === 'Flashcard deleted')
        && !toasts.some(t => t[0] === 'error'), JSON.stringify(toasts));
    respond = saved;
    await key('z');
    check('and the next undo takes back the rating before it', undoCalls().at(-1)?.id === 1 && text(doc.body).includes('Question 1'),
        `id ${undoCalls().at(-1)?.id}`);
    m.unmount();
}

for (const kind of ['view', 'global']) {
    console.log(`\n--- ${kind}: an undo of a card that is reported ---`);
    await reset();
    // The last card, answered Again: it stays on screen, where it can be reported.
    const m = globalThis.__mount(kind, mkCards().slice(0, 1));
    await flush();
    const doc = window.document;
    respond = saved;
    await key(' '); await key('1');
    respond = reported;
    await key('z');
    check('says why, and Undo is still offered', toasts.some(t => t[0] === 'error' && t[1] === "Couldn't undo that" && /reported/.test(t[2])) && !!undoButton(doc), JSON.stringify(toasts));
    respond = saved;
    await key('z');
    check('with the report undone, the same rating is taken back', undoCalls().length === 2 && undoCalls()[1].data.undo_answer === ratingCalls()[0]?.name
        && text(doc.body).includes('How well did you know this?') && !undoButton(doc), `${undoCalls().length} undos`);
    m.unmount();
}

for (const kind of ['view', 'global']) {
    await reset();
    const m = globalThis.__mount(kind, mkCards());
    await flush();
    respond = saved;
    for (let i = 0; i < 2; i++) { await key(' '); await key('4'); }
    respond = (...a) => (a[0] === 2 ? reported : saved)(...a);
    await key('z');
    await key('z');
    check('asked again and refused again, it no longer stands before the one under it', undoCalls().map(c => c.id).join() === '2,2' && toasts.length === 2, JSON.stringify(undoCalls().map(c => c.id)));
    check('…and is not told to undo the report first: that would not bring it back', /reported/.test(toasts[0][2]) && toasts[1][1] === "Couldn't undo that" && !toasts[1][2], JSON.stringify(toasts));
    await key('z');
    check('…which is taken back', undoCalls().map(c => c.id).join() === '2,2,1' && text(window.document.body).includes('Question 1'), JSON.stringify(undoCalls().map(c => c.id)));
    m.unmount();
}

for (const kind of ['view', 'global']) {
    console.log(`\n--- ${kind}: only the deleted card leaves Undo and the ladder ---`);
    await reset();
    let m = globalThis.__mount(kind, mkCards());
    await flush();
    const doc = window.document;
    respond = (...a) => a[0] === 2 ? gone(...a) : saved(...a);
    await key(' '); await key('4');
    await key(' '); await key('4');
    await key('z');
    check('after a deleted card the rating before it can still be taken back', undoCalls().at(-1)?.id === 1 && text(doc.body).includes('Question 1'),
        `id ${undoCalls().at(-1)?.id}, ${text(doc.body).match(/Question \d/)?.[0]}`);
    m.unmount();

    await reset();
    m = globalThis.__mount(kind, mkCards());
    await flush();
    respond = saved;
    await key(' '); await key('4');
    await key(' '); await key('1');
    respond = gone;
    await key('z');
    respond = saved;
    await key(' '); await key('4');
    check('a card on the ladder does not come back once its undo found it deleted', text(doc.body).includes('Session complete'), text(doc.body).slice(0, 160));
    check('and is not counted as reviewed', text(doc.body).includes(kind === 'view' ? 'You reviewed all 2 flashcards' : 'You reviewed 2 flashcards'), text(doc.body).slice(0, 200));
    if (kind === 'view') {
        await click(button(doc.body, 'Study again'));
        for (let i = 0; i < 2; i++) { await key(' '); await key('4'); }
        check('nor is it in the next run', text(doc.body).includes('You reviewed all 2 flashcards'), text(doc.body).slice(0, 160));
    }
    m.unmount();
}

console.log('\n--- GlobalFlashcardReview: a card deleted in another window does not hold the session ---');
{
    await reset();
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    respond = (...a) => a[0] === 2 ? gone(...a) : saved(...a);
    await key(' '); await key('4');
    await key(' '); await key('4');
    check('the session goes on to the next card and says why', text(doc.body).includes('Question 3')
        && toasts.some(t => t[1] === 'Flashcard deleted') && !toasts.some(t => t[0] === 'error'), JSON.stringify(toasts));
    await key(' '); await key('4');
    check('and it completes, counting the two that were rated', text(doc.body).includes('Session complete') && text(doc.body).includes('You reviewed 2 flashcards'), text(doc.body).slice(0, 200));
    m.unmount();
}

console.log('\n--- GlobalFlashcardReview: no card on screen, nothing rated ---');
{
    await reset();
    desktop = true;
    respond = saved;
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    await key(' ');
    await key('4');
    await key(' ');
    await click(button(doc.body, 'End session'));
    check('End session on a flipped card shows the Paused screen', text(doc.body).includes('Session paused'), text(doc.body).slice(0, 120));
    await key('1');
    await key('4');
    // End session leaves the queue on the flipped card; the keys rated it unseen.
    check('…and 1-4 there rate nothing', ratingCalls().length === 1, `${ratingCalls().length - 1} ratings sent from Paused`);
    await key('z');
    check('…nor does z take back a rating the screen does not show', undoCalls().length === 0, `${undoCalls().length} undos`);
    await click(button(doc.body, 'Resume session'));
    check('Resume brings the same card back unrated', text(doc.body).includes('Question 2') && ratingCalls().length === 1);
    m.unmount();
    desktop = false;
}
{
    await reset();
    respond = saved;
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    for (let i = 0; i < 3; i++) { await key(' '); await key('4'); }
    check('every card rated: Session complete', text(doc.body).includes('Session complete'));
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
    check('a failed load does not say "No cards due"', !text(doc.body).includes('No cards due'), text(doc.body).slice(0, 120));
    check('…it says the cards could not be loaded', text(doc.body).includes("Couldn't load your cards"));
    const retry = button(doc.body, 'Try again');
    check('…and offers to try again', !!retry);
    await click(retry);
    check('trying again loads the session', attempts === 2 && text(doc.body).includes('Question 1'), `${attempts} loads`);
    m.unmount();
}

console.log('\n--- GlobalFlashcardReview: Review again starts its counts from zero ---');
{
    await reset();
    respond = saved;
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    await click(doc.querySelector('button[aria-label="More"]'));
    await click(menuRow(doc, 'Edit or delete this card'));
    await click(doc.querySelector('button[aria-label="Delete this card"]'));
    await flush();
    for (let i = 0; i < 2; i++) { await key(' '); await key('4'); }
    check('a card deleted in the session is not counted as reviewed', /You reviewed 2 flashcards(?! ?[,(.])/.test(text(doc.body)), text(doc.body).slice(0, 200));
    await click(button(doc.body, 'Review again'));
    for (let i = 0; i < 3; i++) { await key(' '); await key('4'); }
    const summary = text(doc.body);
    check('the next round counts all three again', summary.includes('Session complete') && summary.includes('You reviewed 3 flashcards'), summary.slice(0, 200));
    m.unmount();
}

console.log('\n--- GlobalFlashcardReview: a reported card, Back, and a narrow window ---');
{
    await reset();
    respond = saved;
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    const { useItemReports, cardRef } = globalThis.__reports;
    const ref = cardRef(1);
    await key(' ');
    await act(async () => { useItemReports.getState().setReport(ref, { id: 1, ref, reason: 'wrong', createdAt: '2026-12-03T10:00:00.000Z', undoneAt: null, rewrite: null }); });
    await click(button(doc.body, 'Next card'));
    for (let i = 0; i < 2; i++) { await key(' '); await key('4'); }
    check('a reported card passed over is not counted as reviewed', text(doc.body).includes('You reviewed 2 flashcards'), text(doc.body).slice(0, 160));
    await act(async () => { useItemReports.getState().setReport(ref, null); });
    m.unmount();
}
{
    await reset();
    const m = globalThis.__mount('global', mkCards().slice(0, 1));
    await flush();
    const doc = window.document;
    const { useItemReports, cardRef } = globalThis.__reports;
    const ref = cardRef(1);
    await key(' ');
    await act(async () => { useItemReports.getState().setReport(ref, { id: 1, ref, reason: 'wrong', createdAt: '2026-12-03T10:00:00.000Z', undoneAt: null, rewrite: null }); });
    await click(button(doc.body, 'Next card'));
    const undo = $$(doc, 'button').find(b => text(b).trim() === 'Undo');
    check('with no answer to change, the finish screen says Undo', !!undo && !button(doc.body, 'Change the last answer'), text(doc.body).slice(0, 160));
    if (undo) await click(undo);
    check('and it opens the reported card again', undoCalls().length === 0 && text(doc.body).includes('Question 1'), text(doc.body).slice(0, 160));
    await act(async () => { useItemReports.getState().setReport(ref, null); });
    m.unmount();
}
{
    await reset();
    // Its own history work runs on a timer, and jsdom answers back() a task later.
    const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise(r => setTimeout(r, 15)); }); };
    const m = globalThis.__mount('global', mkCards());
    await settle();
    const doc = window.document;
    const before = globalThis.__closed || 0;
    await click(doc.querySelector('button[aria-label="More"]'));
    await settle();
    window.history.back();
    await settle();
    check('Back with More open closes the menu, not the session', !doc.querySelector('[role="menu"]') && (globalThis.__closed || 0) === before, `${(globalThis.__closed || 0) - before} closes`);
    window.history.back();
    await settle();
    check('Back then closes the session, once', (globalThis.__closed || 0) === before + 1, `${(globalThis.__closed || 0) - before} closes`);
    m.unmount();
    await settle();
}
{
    await reset();
    respond = saved;
    desktop = narrow = true;
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    const more = () => doc.querySelector('button[aria-label="More"]');
    check('a narrow window has the More menu with a mouse too', !!more() && !button(doc.body, 'End session'));
    await click(more());
    narrow = false;
    await act(async () => { for (const f of [...onMedia]) f({ matches: false }); });
    await flush();
    check('made wider with More open, the tools are back on the row', !more() && !!button(doc.body, 'End session'));
    await key(' ');
    await key('4');
    check('…and the review keys work', ratingCalls().length === 1, `${ratingCalls().length} ratings`);
    m.unmount();
    desktop = false;
}

console.log('\n--- GlobalFlashcardReview: a phone has one way out, Undo and a More menu ---');
{
    await reset();
    respond = saved;
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    const names = () => $$(doc.querySelector('[data-review-header]') ?? doc.createElement('i'), 'button').map(b => b.getAttribute('aria-label') || text(b).trim());
    check('before a rating the header holds the way out and More, nothing else', names().join('|') === 'Close review|More', names().join('|'));
    await key(' ');
    const tiles = $$(doc, 'button[data-rating]').map(b => text(b).replace(/\u00a0/g, ' '));
    check('the ratings say when in plain words', tiles.length === 4 && tiles.every(x => /\d+ (minutes?|hours?|days?|months?|years?)$/.test(x) && !/ in \d/.test(x)), tiles.join(' | '));
    await key('4');
    check('after one, Undo stands beside More with its word', names().join('|') === 'Close review|Undo the last rating|More' && text(undoButton(doc)).trim() === 'Undo', names().join('|'));
    await click(doc.querySelector('button[aria-label="More"]'));
    const rows = () => $$(doc, '[role="menuitem"]').map(b => text(b).trim()).join('|');
    check('More holds Edit and Skip', rows() === 'Edit or delete this card|Skip this card', rows());
    await key(' ');
    await key('3');
    check('its rows own the keys: Space and 3 rate nothing under it', ratingCalls().length === 1 && $$(doc, '[role="menuitem"]').length === 2, `${ratingCalls().length} ratings`);
    await click(menuRow(doc, 'Skip this card'));
    check('Skip there moves on and closes the menu', text(doc.body).includes('Question 3') && !doc.querySelector('[role="menu"]'));
    for (let i = 0; i < 2; i++) { await key(' '); await key('4'); }
    const end = text(doc.body);
    check('the finish line is one sentence: no answers in brackets, no skipped count', /You reviewed 3 flashcards(?! ?[,(.])/.test(end) && !/skipped/.test(end), end.slice(0, 200));
    await click(button(doc.body, 'Change the last answer'));
    check('a mis-tap on the last card is undone from the finish screen', undoCalls().length === 1 && text(doc.body).includes('Question 2'), `${undoCalls().length} undos`);
    m.unmount();
}
{
    await reset();
    const m = globalThis.__mount('global', mkCards().slice(0, 1));
    await flush();
    const doc = window.document;
    let release;
    respond = (id, data) => new Promise(r => { release = () => r({ ...mkCards()[id - 1], ...data, review_count: 1 }); });
    await key(' ');
    await key('4');
    await click(doc.querySelector('button[aria-label="More"]'));
    check('More does not open while a rating is being saved', !doc.querySelector('[role="menu"]'));
    await act(async () => { release(); });
    await flush();
    respond = saved;
    await key('z');
    check('and on the finish screen the undo key still works', undoCalls().length === 1 && text(doc.body).includes('Question 1'), text(doc.body).slice(0, 120));
    m.unmount();
}
{
    await reset();
    desktop = true;
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    check('a desktop keeps its tools on the row, with no More menu',
        !!button(doc.body, 'End session') && !!button(doc.body, 'Skip') && !!button(doc.body, 'Edit') && !doc.querySelector('button[aria-label="More"]'));
    m.unmount();
    desktop = false;
}
{
    await reset();
    respond = saved;
    const m = globalThis.__mount('global', mkCards().slice(0, 1));
    await flush();
    const doc = window.document;
    await click(doc.querySelector('button[aria-label="More"]'));
    await click(menuRow(doc, 'Edit or delete this card'));
    await click(doc.querySelector('button[aria-label="Delete this card"]'));
    await flush();
    check('every card deleted unanswered: nothing is due, not "You reviewed 0"', text(doc.body).includes('No cards due') && !/reviewed 0/.test(text(doc.body)), text(doc.body).slice(0, 160));
    m.unmount();
}
{
    await reset();
    respond = saved;
    const m = globalThis.__mount('global', mkCards().slice(0, 1));
    await flush();
    const doc = window.document;
    const more = () => doc.querySelector('button[aria-label="More"]');
    await click(more());
    await click(menuRow(doc, 'Edit or delete this card'));
    await click(button(doc.body, 'Cancel'));
    await flush();
    check('closing the editor hands focus back to More', !!more() && doc.activeElement === more(), doc.activeElement?.outerHTML.slice(0, 90));
    await key(' ');
    await key('1');
    await click(more());
    await click(menuRow(doc, 'Edit or delete this card'));
    await click(doc.querySelector('button[aria-label="Delete this card"]'));
    await flush();
    check('a card answered, then deleted: the session is complete, not "No cards due"', text(doc.body).includes('Session complete') && !text(doc.body).includes('No cards due'), text(doc.body).slice(0, 160));
    m.unmount();
}

// Last: from here on what waits is sent, once the server says which version it is.
globalThis.__api.getBuild = async () => ({ buildId: 'gate', answerTimes: 2 });
/** The connection is back: everything that waits is sent, and what comes of it is on screen. */
const sendAll = async () => { await act(async () => { window.dispatchEvent(new window.Event('online')); await globalThis.__sendWaiting(); }); await flush(); };
/** How often card 1 has been rated to a server that no longer has it. */
let refusals = 0;
const goneFirst = (then) => (id, data, said) => id === 1 ? (refusals++, gone(id, data, said)) : then(id, data, said);
for (const kind of ['view', 'global']) {
    const counted = n => (kind === 'view' ? `You reviewed all ${n} flashcards` : `You reviewed ${n} flashcards`);
    console.log(`\n--- ${kind}: a card rated with no connection turns out to be deleted ---`);
    await reset();
    let m = globalThis.__mount(kind, mkCards());
    await flush();
    const doc = window.document;
    respond = offline;
    await key(' '); await key('1');
    refusals = 0;
    respond = goneFirst(saved);
    await key(' '); await key('4');
    await sendAll();
    check('its rating is sent once the computer is there, and refused', refusals === 1, `${refusals} refusals`);
    await key('z');
    check('the rating given since is taken back as ever', undoCalls().at(-1)?.id === 2 && text(doc.body).includes('Question 2'), `id ${undoCalls().at(-1)?.id}`);
    await flush();
    check('and no step leads back to the deleted card', !undoButton(doc));
    await key('4');
    await key(' '); await key('4');
    check('it does not come round again, and is not counted', text(doc.body).includes(counted(2)), text(doc.body).slice(0, 200));
    m.unmount();

    await reset();
    m = globalThis.__mount(kind, mkCards());
    await flush();
    respond = offline;
    await key(' '); await key('1');
    refusals = 0;
    respond = goneFirst(held);
    await key(' '); await key('4');
    await sendAll();
    await act(async () => { release?.(); });
    await flush();
    respond = saved;
    await key(' '); await key('4');
    check('heard while the next rating is on its way: out of the run too', refusals === 1 && text(doc.body).includes(counted(2)), `${refusals} refusals, ${text(doc.body).slice(0, 200)}`);
    m.unmount();

    await reset();
    m = globalThis.__mount(kind, mkCards());
    await flush();
    respond = offline;
    await key(' '); await key('1');
    await key(' '); await key('4');
    await key(' '); await key('4');
    refusals = 0;
    respond = goneFirst(saved);
    await key(' '); await key('4');
    await sendAll();
    check('rated twice, refused twice: left out once', refusals === 2 && text(doc.body).includes(counted(2)), `${refusals} refusals, ${text(doc.body).slice(0, 200)}`);
    m.unmount();

    await reset();
    m = globalThis.__mount(kind, mkCards());
    await flush();
    respond = offline;
    await key(' '); await key('1');
    respond = (...a) => (a[0] === 1 ? reported : saved)(...a);
    await key(' '); await key('4');
    await sendAll();
    respond = saved;
    await key(' '); await key('4');
    check('one refused for another reason stays in the run', globalThis.__kept()[0]?.refused !== undefined && text(doc.body).includes('Question 1'), text(doc.body).slice(0, 200));
    m.unmount();

    // Taken back with no connection, it is on screen again.
    await reset();
    m = globalThis.__mount(kind, mkCards());
    await flush();
    respond = saved;
    await key(' '); await key('4');
    respond = offline;
    await key('z');
    check('fixture: its rating is taken back, and that waits', globalThis.__kept().map(a => a.kind).join() === 'undo' && text(doc.body).includes('Question 1'), JSON.stringify(globalThis.__kept().map(a => a.kind)));
    respond = goneFirst(saved);
    await sendAll();
    check('the taking back of one is refused: that card leaves the run too', text(doc.body).includes('Question 2') && !undoButton(doc), text(doc.body).slice(0, 200));
    for (let i = 0; i < 2; i++) { await key(' '); await key('4'); }
    check('…and is not counted', text(doc.body).includes(counted(2)), text(doc.body).slice(0, 200));
    m.unmount();

    // Card 1 is heard of while card 2 is being taken back, and that one is gone as well.
    await reset();
    m = globalThis.__mount(kind, mkCards());
    await flush();
    respond = offline;
    await key(' '); await key('1');
    respond = saved;
    await key(' '); await key('4');
    let answer;
    respond = (id, data, said) => (id === 1 ? gone(id, data, said) : new Promise((ok, no) => { answer = () => gone(id, data, said).then(ok, no); }));
    await key('z');
    await sendAll();
    await act(async () => { answer(); });
    await flush();
    check('two cards are gone, one heard of while the other is taken back: neither comes round again', text(doc.body).includes('Question 3') && !undoButton(doc), text(doc.body).slice(0, 200));
    respond = saved;
    await key(' '); await key('4');
    check('…and both are left out', text(doc.body).includes('You reviewed 1 flashcard'), text(doc.body).slice(0, 200));
    m.unmount();

    // It is on screen when it turns out to be gone, and being edited.
    await reset();
    m = globalThis.__mount(kind, mkCards());
    await flush();
    respond = offline;
    await key(' '); await key('1');
    respond = saved;
    for (let i = 0; i < 2; i++) { await key(' '); await key('4'); }
    if (kind === 'global') { await click(doc.querySelector('button[aria-label="More"]')); await click(menuRow(doc, 'Edit or delete this card')); }
    else await click($$(doc, 'button').find(b => /^Edit/.test(b.getAttribute('aria-label') ?? b.textContent.trim())));
    check('fixture: the card that came round is being edited', !!button(doc.body, 'Cancel'), text(doc.body).slice(0, 200));
    respond = goneFirst(saved);
    await sendAll();
    check('its editor stays open', !!button(doc.body, 'Cancel'), text(doc.body).slice(0, 200));
    await click(button(doc.body, 'Cancel'));
    check('…and once it is closed the card leaves', text(doc.body).includes(counted(2)), text(doc.body).slice(0, 200));

    // Restored since, it is in the next round, and deleted once more.
    await act(async () => { globalThis.__addCard?.(mkCards()[0]); });
    await click(button(doc.body, kind === 'view' ? 'Study again' : 'Review again'));
    respond = goneFirst(saved);
    for (let i = 0; i < 3; i++) { await key(' '); await key('4'); }
    check('back in the next round and deleted again, it leaves again', text(doc.body).includes(counted(2)), text(doc.body).slice(0, 200));
    m.unmount();
}

console.log('\n--- GlobalFlashcardReview: a refused rating, the next round and the summary ---');
for (const how of ['loads', 'fails']) {
    await reset();
    const next = mkCards().map(c => ({ ...c, id: c.id + 3, front: `Question ${c.id + 3}` }));
    let load = async () => mkCards();
    const m = globalThis.__mount('global', [], () => load());
    await flush();
    const doc = window.document;
    respond = offline;
    await key(' '); await key('4');
    respond = saved;
    for (let i = 0; i < 2; i++) { await key(' '); await key('4'); }
    let come;
    load = () => new Promise((ok, no) => { come = () => (how === 'loads' ? ok(next) : no(Object.assign(new Error('no'), { status: 500 }))); });
    await click(button(doc.body, 'Review again'));
    if (how === 'fails') { await act(async () => { come(); }); await flush(); check('fixture: the round could not be loaded', text(doc.body).includes("Couldn't load your cards"), text(doc.body).slice(0, 200)); }
    respond = goneFirst(saved);
    await sendAll();
    if (how === 'fails') { load = async () => next; await click(button(doc.body, 'Try again')); }
    else await act(async () => { come(); });
    await flush();
    check(`heard while the next round ${how}: that round starts at its first card, whole`, text(doc.body).includes('Question 4') && !text(doc.body).includes('deleted'), text(doc.body).slice(0, 200));
    m.unmount();
}
{
    await reset();
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    respond = offline;
    await key(' '); await key('4');
    respond = saved;
    for (let i = 0; i < 2; i++) { await key(' '); await key('4'); }
    check('fixture: three answers', text(doc.body).includes('Your answers3Easy'), text(doc.body).slice(0, 200));
    respond = goneFirst(saved);
    await sendAll();
    check('the answers in the summary are those that count', text(doc.body).includes('You reviewed 2 flashcards') && text(doc.body).includes('Your answers2Easy'), text(doc.body).slice(0, 200));
    m.unmount();
}
{
    await reset();
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    respond = saved;
    await key(' '); await key('4');
    respond = gone;
    await key('z');
    respond = saved;
    for (let i = 0; i < 2; i++) { await key(' '); await key('4'); }
    check('a card found deleted by its undo takes its answer along', text(doc.body).includes('You reviewed 2 flashcards') && text(doc.body).includes('Your answers2Easy'), text(doc.body).slice(0, 200));
    m.unmount();
}
{
    // Refused while its report holds the card on screen, its answer is out of
    // the summary; the undo that later comes by it must not take another one out.
    await reset();
    const m = globalThis.__mount('global', mkCards().slice(0, 2));
    await flush();
    const doc = window.document;
    const { useItemReports, cardRef } = globalThis.__reports;
    const ref = cardRef(2);
    respond = saved;
    await key(' '); await key('1');
    respond = offline;
    await key(' '); await key('1');
    respond = saved;
    await key(' '); await key('3');
    await key(' ');
    await act(async () => { useItemReports.getState().setReport(ref, { id: 1, ref, reason: 'wrong', createdAt: '2026-12-03T10:00:00.000Z', undoneAt: null, rewrite: null }); });
    let refusedOne = 0;
    respond = (...a) => (a[0] === 2 ? (refusedOne++, gone) : saved)(...a);
    await sendAll();
    check('fixture: its rating is refused, and its report keeps the card', refusedOne === 1 && text(doc.body).includes('Question 2') && !!button(doc.body, 'Next card'), text(doc.body).slice(0, 200));
    respond = saved;
    await key('z');
    await key('z');
    await act(async () => { useItemReports.getState().setReport(ref, null); });
    for (let i = 0; i < 8 && !text(doc.body).includes('Session complete'); i++) { await key(' '); await key('4'); }
    check('an answer that was refused is taken out of the summary once', text(doc.body).includes('Your answers1Again') && text(doc.body).includes('2Easy'), text(doc.body).slice(0, 300));
    m.unmount();
}
for (const when of ['before', 'after']) {
    await reset();
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    const { useItemReports, cardRef } = globalThis.__reports;
    const ref = cardRef(1);
    respond = offline;
    await key(' '); await key('1');
    respond = saved;
    for (let i = 0; i < 2; i++) { await key(' '); await key('4'); }
    // Written by a model, the server deletes it with the report.
    await key(' ');
    await act(async () => { useItemReports.getState().setReport(ref, { id: 1, ref, reason: 'wrong', createdAt: '2026-12-03T10:00:00.000Z', undoneAt: null, rewrite: null }); });
    respond = goneFirst(saved);
    if (when === 'before') {
        await sendAll();
        check('a reported card whose rating is refused stays, with the way back from the report', text(doc.body).includes('Question 1') && !!button(doc.body, 'Next card'), text(doc.body).slice(0, 200));
    }
    await click(button(doc.body, 'Next card'));
    if (when === 'after') await sendAll();
    check(`refused ${when} the learner goes on from it: left out once`, text(doc.body).includes('You reviewed 2 flashcards'), text(doc.body).slice(0, 200));
    await act(async () => { useItemReports.getState().setReport(ref, null); });
    m.unmount();
}
{
    await reset();
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    respond = offline;
    await key(' '); await key('1');
    respond = saved;
    for (let i = 0; i < 2; i++) { await key(' '); await key('4'); }
    await click(doc.querySelector('button[aria-label="More"]'));
    respond = goneFirst(saved);
    await sendAll();
    check('the menu of the card on screen stays open', $$(doc, '[role="menuitem"]').length === 2, text(doc.body).slice(0, 200));
    await click(menuRow(doc, 'Skip this card'));
    check('…and once it is closed the card leaves', text(doc.body).includes('You reviewed 2 flashcards'), text(doc.body).slice(0, 200));
    m.unmount();
}
{
    // Another tab of the app sent it, and has written down what the server said.
    await reset();
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    respond = offline;
    await key(' '); await key('1');
    await key(' '); await key('4');
    const [late] = globalThis.__kept();
    window.localStorage.setItem(`terramentor.answer.${late.id}`, JSON.stringify({ ...late, refused: 'Flashcard not found', refusedKey: 'Flashcard not found', refusedAt: Date.now() }));
    await act(async () => { window.dispatchEvent(new window.StorageEvent('storage', { key: 'terramentor.answers' })); });
    await flush();
    respond = saved;
    await key(' '); await key('4');
    check('heard by way of another tab: out of the run too', text(doc.body).includes('You reviewed 2 flashcards'), text(doc.body).slice(0, 200));
    m.unmount();
}

try { require('node:fs').rmSync(outfile, { force: true }); } catch { /* the cache is ignored */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
