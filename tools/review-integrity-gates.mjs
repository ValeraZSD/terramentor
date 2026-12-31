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
//   - the finish screen lists the cards behind its counts: a count, the number
//     over its list and the rows agree, for a card asked twice, deleted or undone;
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
    'DOMParser', 'File', 'Blob', 'XMLSerializer', 'localStorage', 'MutationObserver']) {
    try { globalThis[k] = window[k]; }
    catch { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); }
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// The device: a finger and no mouse (no query matches), or `desktop`, a mouse and keys.
// `narrow`: a window under 640px, whatever the pointer.
// `sideways`: a phone on its side.
let desktop = false, narrow = false, sideways = false;
const onMedia = new Set();
window.matchMedia = window.matchMedia || (q => ({ 
    get matches() { return (desktop && /pointer: fine/.test(q)) || (narrow && q === 'not all and (min-width: 640px)') || (sideways && q === '(max-height: 30rem)'); },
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
            // reload(): the course it is for changes, in the same mounted session.
            globalThis.__mount = (kind, cards, fetchCards) => {
                const el = document.createElement('div');
                document.body.appendChild(el);
                const root = createRoot(el);
                const show = (projectId) => act(() => {
                    root.render(kind === 'view'
                        ? React.createElement(View, { cards })
                        : React.createElement(GlobalFlashcardReview, { projectId, fetchCards: fetchCards || (async () => cards), title: 'Gate', onClose: () => { globalThis.__closed = (globalThis.__closed || 0) + 1; }, onComplete: () => { } }));
                });
                show();
                return { el, reload: () => show(null), unmount: () => { act(() => root.unmount()); el.remove(); } };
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
const saysKept = (root) => /Ratings saved on this device\. They're sent when the app is open and your computer (is on|can save them)\./.test(text(root));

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
const gone = async (id, data, said) => { said('refused'); throw Object.assign(new Error('Flashcard not found'), { status: 404, data: { error: 'Flashcard not found', messageKey: 'Flashcard not found', conflict: 'deleted' } }); };
/** Reported since: the rating stands until the report is undone or the card is edited (server/lateRating.js). */
const reported = async (id, data, said) => { said('refused'); throw Object.assign(new Error('This card is reported. Undo the report or edit the card first.'), { status: 409, data: { conflict: 'reported' } }); };
/** Rated again since: the server names the reason, whichever way the undo was sent (server/cardWrite.js). */
const staleUndo = async (id, data, said) => { said('refused'); throw Object.assign(new Error('This card was reviewed again after that rating, so the rating can no longer be taken back.'), { status: 409, data: { conflict: 'reviewed_since' } }); };
const reset = async () => { await act(async () => { await globalThis.__forget(); }); calls.length = 0; toasts.length = 0; };

// ---- an Undo that can never be done -------------------------------------------
console.log('\n--- a card rated again or deleted elsewhere: its Undo is let go, with the reason ---');
for (const [surface, why, refuse, said] of ['global', 'view'].flatMap(s => [
    [s, 'rated again', staleUndo, 'This card was reviewed again since, so that rating stays.'],
    [s, 'deleted', gone, 'This card has been deleted since, so that rating stays.'],
])) {
    await reset();
    respond = saved;
    const m = globalThis.__mount(surface, mkCards());
    await flush();
    for (let i = 0; i < 2; i++) { await key(' '); await key('4'); await flush(); }
    respond = refuse;
    await key('z');
    await flush();
    check(`${surface}: a card ${why} since says so`, toasts.some(x => x.includes(said)), JSON.stringify(toasts));
    respond = saved;
    await key('z');
    await flush();
    check(`${surface}: …and the rating before it is still taken back`, undoCalls().map(c => c.id).join() === '2,1' && text(window.document.body).includes('Question 1'),
        `${undoCalls().map(c => c.id).join()} ${text(window.document.body).slice(0, 80)}`);
    m.unmount();
}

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
    check('with an error toast', toasts.some(t => t[0] === 'error' && t[1] === "Your rating wasn't saved. Rate the card again."), JSON.stringify(toasts));
    check('and no undo for a rating that never landed', !undoButton(doc));
    check('nothing of it is kept to be sent later', globalThis.__kept().length === 0, `${globalThis.__kept().length} kept`);
    respond = saved;
    await key('3');
    // Which card is on screen, not the "N of 3" count: Good on a NEW card puts
    // it on the learning ladder, and a card on the ladder is not yet counted.
    check('rated again and taken: sent once more, and the session moves on', ratingCalls().length === 2 && text(doc.body).includes('Question 2'),
        `${ratingCalls().length} calls`);
    check('and only now offers its undo', !!undoButton(doc));
    // A new card rated Good comes round again too, so the number is no count of mistakes.
    const again = [...doc.querySelectorAll('span[title]')].find(e => /will come round again/.test(e.title));
    check('the card that comes round again is said in words, in no rating\'s colour', /1 coming back/.test(again?.textContent ?? '') && !/red|danger/.test(again.className), again?.outerHTML ?? 'nothing');
    // With every card met, "3 of 3" would stand still for all the answers still to give.
    for (let i = 0; i < 2; i++) { await key(' '); await key('3'); }
    check('every card met: it says how many are left, and no place that stands still', text(doc.body).includes('3 cards left') && !/\d of 3|coming back/.test(text(doc.body)), text(doc.body).slice(0, 120));
    await key(' ');
    await key('4');
    check('…one fewer once a card is done with', text(doc.body).includes('2 cards left'), text(doc.body).slice(0, 120));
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

console.log('\n--- FlashcardView: every card deleted on the way ---');
{
    await reset();
    const m = globalThis.__mount('view', mkCards());
    const doc = window.document;
    for (let i = 0; i < 3; i++) {
        await click(button(doc.body, 'Edit this card'));
        await click(doc.querySelector('button[aria-label="Delete this card"]'));
        await flush();
    }
    check('the run is over, and offers no other of no cards', text(doc.body).includes('Session complete') && !button(doc.body, 'Study again') && !!button(doc.body, 'Done'), text(doc.body).slice(0, 160));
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
        && toasts.some(t => t[0] === 'error' && t[1] === "Your rating wasn't saved. Rate the card again."));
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
            text(doc.body).includes('How well did you know this?') && !/saved on this device|saved yet/i.test(text(doc.body)), text(doc.body).slice(-300));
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

console.log('\n--- GlobalFlashcardReview: an older load answered late does not replace the session ---');
for (const how of ['loads', 'fails']) {
    await reset();
    const waiting = [];
    const m = globalThis.__mount('global', null, () => new Promise((ok, no) => waiting.push({ ok, no })));
    await flush();
    const doc = window.document;
    const older = waiting.length;
    // Asked for again (another course) while the first answer is on its way.
    m.reload();
    await flush();
    check('fixture: the session was asked for again', waiting.length > older, `${older} then ${waiting.length}`);
    await act(async () => { waiting.at(-1).ok(mkCards()); });
    await flush();
    await key(' '); await key('4');
    const before = text(doc.body);
    await act(async () => { for (const w of waiting.slice(0, older)) how === 'loads' ? w.ok([{ ...mkCards()[0], id: 90, front: 'Other question' }]) : w.no(new Error('late')); });
    await flush();
    check(`the older one ${how}: the card in hand stays`, before.includes('Question 2') && text(doc.body) === before, text(doc.body).slice(0, 160));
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

console.log('\n--- GlobalFlashcardReview: the finish screen lists the cards behind its counts ---');
// What the screen counts, and what each list holds, read off the screen itself.
const answersOn = (doc) => Object.fromEntries($$(doc, '[aria-labelledby="session-answers"] > *').map(e => { const [, n, word] = text(e).trim().match(/^(\d+)\s*(.+)$/) ?? []; return [word, Number(n)]; }));
const listRows = (doc) => $$(doc, '[role="dialog"] li').map(li => ({ li, front: text(li).match(/Question \d/)?.[0], answers: ['Again', 'Hard', 'Good', 'Easy'].filter(w => $$(li, 'span').some(s => text(s) === w)) }));
const doorsOn = (doc) => $$(doc, '[data-lists]').map(e => e.dataset.lists);
// Pressed as a browser presses it: a click puts the focus on its button first.
const openList = (doc, which) => { const b = doc.querySelector(`[data-lists="${which}"]`); b?.focus(); return click(b); };
const rate = async (n) => { await key(' '); await key(n); };
// A card on the ladder comes round again: Easy until the session ends.
const finish = async (doc) => { for (let i = 0; i < 6 && !text(doc.body).includes('Session complete'); i++) await rate('4'); };
{
    await reset();
    respond = saved;
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    await rate('4'); await rate('1'); await rate('2');
    await finish(doc);
    const counts = answersOn(doc);
    check('a card asked again counts once under each answer it got', counts.Again === 1 && counts.Hard === 1 && counts.Easy === 3 && !('Good' in counts), JSON.stringify(counts));
    const doors = doorsOn(doc);
    check('there is a way to the cards from the finish screen', doors.length > 0, doors.join());
    // A bare hover: stays on after a tap, so the count opened last looks chosen.
    const stuck = $$(doc, '[data-lists]').filter(e => e.className.split(' ').some(c => c.includes('hover:') && !c.includes('can-hover:')));
    check('no count keeps its hover fill after a tap', !stuck.length, stuck.map(e => e.dataset.lists).join());
    let said = '';
    for (const d of doors) {
        await openList(doc, d);
        const rows = listRows(doc).length;
        const want = counts[d[0].toUpperCase() + d.slice(1)];
        const head = Number(text(doc.querySelector('[role="dialog"] h2')?.parentElement ?? doc.createElement('i')).match(/(\d+) cards?/)?.[1]);
        if (rows !== want || head !== want) said += `${d}: ${want} counted, ${rows} rows, "${head}" said; `;
        await click(doc.querySelector('[role="dialog"] button[aria-label="Close dialog"]'));
    }
    check('every count, the number over its list and the rows in it agree', doors.length > 0 && !said, said);
    await openList(doc, doors.at(-1));
    const mixed = listRows(doc).map(r => r.front).join();
    // The cards that got nothing harder on top, or Good opens on a screen of missed ones.
    check('a list opens on the cards that only got its answer', mixed === 'Question 1,Question 3,Question 2', mixed);
    const saysTitle = listRows(doc).find(r => r.front === 'Question 1')?.answers.join();
    check('a row does not repeat the answer its list is named after', !saysTitle, saysTitle);
    await key('Escape');
    await openList(doc, doors[0]);
    const rows = listRows(doc);
    const again = rows.find(r => r.front === 'Question 2');
    check('a card asked again shows both its answers', again?.answers.join() === 'Again,Easy', JSON.stringify(rows.map(r => [r.front, r.answers])));
    // An English card in an Arabic interface: the arrow is mirrored by the page's
    // language, so the answers must run right to left with it or it points at the first.
    await key('Escape');
    const html = doc.documentElement;
    html.dir = html.style.direction = 'rtl';
    await openList(doc, doors[0]);
    const trail = listRows(doc).find(r => r.front === 'Question 2')?.li.querySelector('p > span:has(.lucide-arrow-right)')?.closest('p');
    check('the answers and their arrow run in the interface\'s direction, from the side the card starts on', trail?.getAttribute('dir') === 'ltr' && trail.firstElementChild.getAttribute('dir') === 'rtl', trail?.outerHTML.slice(0, 200));
    html.removeAttribute('dir'); html.removeAttribute('style');
    await key('Escape');
    await openList(doc, doors[0]);
    check('each card is its question and its answer, once each, with nothing to press but its flag',
        rows.length > 0 && rows.every(r => { const n = r.front?.slice(-1); return text(r.li).split(`Question ${n}`).length === 2 && text(r.li).split(`Answer ${n}`).length === 2 && $$(r.li, 'button').map(b => b.getAttribute('aria-label')).join() === 'This is wrong'; }),
        rows.map(r => text(r.li)).join(' | ').slice(0, 160));
    check('the list has the keyboard when it opens, so the arrow keys scroll it', doc.activeElement?.matches('[role="dialog"] [role="region"]') && !!doc.activeElement.querySelector('li'), doc.activeElement?.outerHTML.slice(0, 80));
    const undone = undoCalls().length;
    await key('z');
    check('the undo key does nothing under the list', undoCalls().length === undone && !!doc.querySelector('[role="dialog"] li'));
    await key('Escape');
    check('Escape goes back to the finish screen, and the keyboard to what opened the list', !doc.querySelector('[role="dialog"]') && text(doc.body).includes('Session complete') && doc.activeElement?.dataset.lists === doors[0], doc.activeElement?.outerHTML.slice(0, 80));
    m.unmount();
}

console.log('\n--- GlobalFlashcardReview: the missed cards, practised twice ---');
{
    // The clock stands still: only what the first run left tells the two apart.
    const RealDate = globalThis.Date, instant = Date.parse('2026-12-01T09:00:00.000Z');
    globalThis.Date = class PinnedDate extends RealDate {
        constructor(...args) { super(...(args.length ? args : [instant])); }
        static now() { return instant; }
    };
    await reset();
    respond = saved;
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    await rate('1');
    await finish(doc);
    const again = async () => {
        await click(button(doc.body, 'Practise the 1 card you missed'));
        await rate('1');
        const sent = ratingCalls().at(-1).data;
        await key('Escape');
        return sent;
    };
    const first = await again(), second = await again();
    check('a second run goes on from what the first one left', second.stability < first.stability, JSON.stringify([first, second]));
    m.unmount();
    globalThis.Date = RealDate;
}

console.log('\n--- FlashcardView: a topic\'s run ends on the same lists ---');
{
    await reset();
    respond = saved;
    const m = globalThis.__mount('view', mkCards());
    const doc = window.document;
    const over = () => text(doc.body).includes('You reviewed all');
    const toTheEnd = async () => { for (let i = 0; i < 6 && !over(); i++) await rate('4'); };
    await rate('1'); await rate('4');
    await click(undoButton(doc));
    // On screen with its answer open. All three end on Easy: Hard brings a new card back too.
    await key('2'); await toTheEnd();
    const counts = answersOn(doc);
    check('each answer is counted once a card, without the one taken back', JSON.stringify(counts) === '{"Again":1,"Hard":1,"Easy":3}', JSON.stringify(counts));
    await openList(doc, 'again');
    const missed = listRows(doc);
    check('the missed card is listed with every answer it got', missed.length === 1 && missed[0].front === 'Question 1' && missed[0].answers.includes('Again') && missed[0].answers.includes('Easy'), JSON.stringify(missed.map(r => [r.front, r.answers])));
    await key('Escape');
    // The run after a miss is the missed cards alone, and keeps the dates they have now.
    const sent = calls.length;
    await click(button(doc.body, 'Practise the 1 card you missed'));
    check('the missed cards go once more on their own', text(doc.body).includes('Question 1') && text(doc.body).includes('1 of 1'), text(doc.body).slice(0, 120));
    await toTheEnd();
    check('…and a card known then keeps its date: nothing is sent', JSON.stringify(answersOn(doc)) === '{"Knew it":1}' && calls.length === sent, JSON.stringify([answersOn(doc), calls.length - sent]));
    check('…with nothing missed, the way on is the whole run again', !button(doc.body, 'Practise the 1 card you missed') && !!button(doc.body, 'Study again'));
    await click(button(doc.body, 'Study again'));
    await click(button(doc.body, 'Edit this card'));
    await click(doc.querySelector('button[aria-label="Delete this card"]'));
    await flush();
    await toTheEnd();
    const again = answersOn(doc);
    check('a second run counts only itself, in its own words, without the card deleted in it', JSON.stringify(again) === '{"Knew it":2}', JSON.stringify(again));
    m.unmount();
}
{
    // Pictures and sounds: both sides on screen at once, and several cards of them.
    await reset();
    respond = saved;
    const [pic, onLine, loose] = ['a', 'b', 'c'].map(c => c.repeat(64));
    const credit = { author: 'A. Author', licence: 'CC BY 4.0', licenceUrl: null, sourceUrl: null };
    const [c1, c2, c3] = mkCards();
    const m = globalThis.__mount('global', [
        { ...c1, front: '', back: 'Heron', media: JSON.stringify({ front: [{ hash: pic, kind: 'image', prompt: true }], back: [{ hash: pic, kind: 'image', credit }] }) },
        { ...c2, extra: 'Said line', media: JSON.stringify({ front: [{ hash: onLine, kind: 'audio', at: 'Said line' }], back: [] }) },
        { ...c3, media: JSON.stringify({ front: [{ hash: loose, kind: 'audio' }], back: [] }) },
    ]);
    await flush();
    const doc = window.document;
    await rate('4'); await rate('4'); await rate('4');
    await openList(doc, 'easy');
    const lis = $$(doc, '[role="dialog"] li');
    const pics = lis.flatMap(li => $$(li, `img[src*="${pic}"]`));
    check('a photo on both sides is shown once, and still opens with its credit', pics.length === 1 && !!pics[0].closest('button'), `${pics.length} shown, ${pics[0]?.parentElement?.outerHTML.slice(0, 160)}`);
    const sounds = lis.map(li => $$(li, '[data-media-control]').filter(b => !b.querySelector('img')));
    check('a clip has one button, wherever its line stands', sounds.map(s => s.length).join() === '0,1,1', sounds.map(s => s.map(b => b.getAttribute('aria-label'))).join(' | '));
    const { play, pause } = window.HTMLMediaElement.prototype;
    const on = new Set();
    window.HTMLMediaElement.prototype.play = async function () { on.add(this); };
    window.HTMLMediaElement.prototype.pause = function () { on.delete(this); };
    await click(sounds[1]?.[0]);
    const first = on.size;
    await click(sounds[2]?.[0]);
    check('a sound played in one row stops the one playing in another', first === 1 && on.size === 1, `${first}, then ${on.size} playing`);
    Object.assign(window.HTMLMediaElement.prototype, { play, pause });
    // The photo opens over the list, under the card's answer, and leaves the list as it was.
    const open = () => $$(doc, '[role="dialog"]');
    await click(pics[0]?.closest('button'));
    const viewer = open().find(d => !d.querySelector('li'));
    // The answer as its row shows it: the saved reply carries the card's text.
    const row = pics[0]?.closest('li');
    const answer = row && text(row).match(/Answer \d/)?.[0];
    check('a photo in the list opens under the answer of its card', !!viewer && !!answer && text(viewer).includes(answer) && text(viewer).includes('A. Author'), `${open().length} open, ${text(viewer ?? doc.body).slice(0, 120)}`);
    await key('Escape');
    check('Escape closes the photo and keeps the list', open().length === 1 && !!open()[0].querySelector('li'), `${open().length} open`);
    m.unmount();
}
/** Every card in every list: its question and the answers beside it. */
const listed = async (doc) => {
    const all = {};
    for (const d of doorsOn(doc)) { await openList(doc, d); for (const r of listRows(doc)) all[r.front] = r.answers.join() || d[0].toUpperCase() + d.slice(1); await key('Escape'); }
    return all;
};
{
    // A deleted card takes its own undo steps, never what was answered before it.
    await reset();
    respond = saved;
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    await rate('4'); await rate('1');
    await click(doc.querySelector('button[aria-label="More"]'));
    await click(menuRow(doc, 'Edit or delete this card'));
    const deleteIt = async () => { await click(doc.querySelector('button[aria-label="Delete this card"]')); await flush(); };
    await deleteIt();
    // Question 2 comes round again after its Again, and is deleted then: rated, and gone.
    const met = text(doc.body).includes('Question 2');
    await click(doc.querySelector('button[aria-label="More"]'));
    await click(menuRow(doc, 'Edit or delete this card'));
    await deleteIt();
    await finish(doc);
    const counts = answersOn(doc);
    check('a card deleted on the way takes nothing from the cards before it', met && counts.Easy === 1 && text(doc.body).includes('You reviewed 1 flashcard'), `${met} ${JSON.stringify(counts)} ${text(doc.body).slice(0, 120)}`);
    const all = await listed(doc);
    check('and it is not counted or listed, though it was rated', !('Again' in counts) && Object.keys(all).join() === 'Question 1', JSON.stringify({ counts, all }));
    m.unmount();
}
{
    // Found deleted by its Undo (another window took it): it leaves the counts too.
    await reset();
    respond = saved;
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    await rate('4'); await rate('1');
    respond = gone;
    await key('z');
    respond = saved;
    await finish(doc);
    const counts = answersOn(doc);
    const all = await listed(doc);
    check('a card its Undo found deleted is neither counted nor listed', !('Again' in counts) && Object.keys(all).join() === 'Question 1,Question 3', JSON.stringify({ counts, all }));
    m.unmount();
}
{
    // Undo takes out its own answer: after a refused one, that is not the newest.
    await reset();
    respond = saved;
    const m = globalThis.__mount('global', mkCards());
    await flush();
    const doc = window.document;
    await rate('4'); await rate('4'); await rate('4');
    respond = staleUndo;
    await key('z');
    respond = saved;
    await key('z');
    check('after a refused undo the one before it still undoes', !!doc.querySelector('[data-review-card]') && text(doc.body).includes('Question 2'), text(doc.body).slice(0, 80));
    await key('1');
    await finish(doc);
    const all = await listed(doc);
    check('and only its own answer leaves the list: the refused one stays', all['Question 2'] === 'Again,Easy' && all['Question 3'] === 'Easy', JSON.stringify(all));
    m.unmount();
}
{
    await reset();
    respond = saved;
    const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise(r => setTimeout(r, 15)); }); };
    const m = globalThis.__mount('global', mkCards().slice(0, 1));
    await settle();
    const doc = window.document;
    await rate('4');
    const before = globalThis.__closed || 0;
    await openList(doc, doorsOn(doc)[0]);
    await settle();
    window.history.back();
    await settle();
    check('Back with the list open closes the list, not the session', !doc.querySelector('[role="dialog"]') && text(doc.body).includes('Session complete') && (globalThis.__closed || 0) === before, `${(globalThis.__closed || 0) - before} closes`);
    window.history.back();
    await settle();
    check('and Back again closes the session', (globalThis.__closed || 0) === before + 1, `${(globalThis.__closed || 0) - before} closes`);
    m.unmount();
    await settle();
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
    // Reported when it came round, then Undo steps back to the card before it and
    // the session ends there: never moved on from, and still not a reviewed card.
    await reset();
    respond = saved;
    desktop = true;
    const m = globalThis.__mount('global', mkCards().slice(0, 2));
    await flush();
    const doc = window.document;
    const { useItemReports, cardRef } = globalThis.__reports;
    const ref = cardRef(1);
    await rate('1'); await rate('1');
    const round = text(doc.body).includes('Question 1');
    await act(async () => { useItemReports.getState().setReport(ref, { id: 1, ref, reason: 'wrong', createdAt: '2026-12-03T10:00:00.000Z', undoneAt: null, rewrite: null }); });
    await key('z');
    const back = text(doc.body).includes('Question 2');
    await click(button(doc.body, 'End session'));
    const counts = answersOn(doc);
    check('a card reported on screen and left by Undo is not counted', round && back && !('Again' in counts), `${round} ${back} ${JSON.stringify(counts)} ${text(doc.body).slice(0, 120)}`);
    check('…nor called due', text(doc.body).includes('1 card still due'), text(doc.body).slice(0, 160));
    await act(async () => { useItemReports.getState().setReport(ref, null); });
    check('…and is counted again once its report is undone', answersOn(doc).Again === 1, JSON.stringify(answersOn(doc)));
    check('…and due again', text(doc.body).includes('2 cards still due'), text(doc.body).slice(0, 160));
    // Reported anew from the finish screen, it is a card reported after its answer: it stays.
    await act(async () => { useItemReports.getState().setReport(ref, { id: 1, ref, reason: 'wrong', createdAt: '2026-12-03T10:00:00.000Z', undoneAt: null, rewrite: null }); });
    check('…and is not called due', text(doc.body).includes('1 card still due'), text(doc.body).slice(0, 160));
    check('a card whose report was undone, reported again from the list, keeps its place there', answersOn(doc).Again === 1, JSON.stringify(answersOn(doc)));
    await act(async () => { useItemReports.getState().setReport(ref, null); });
    m.unmount();
    desktop = false;
}
{
    // End session while an undo from a card is still saving: it stays ended.
    await reset();
    respond = saved;
    desktop = true;
    const m = globalThis.__mount('global', mkCards().slice(0, 3));
    await flush();
    const doc = window.document;
    await rate('4');
    release = null;
    respond = held;
    await key('z');
    const saving = !!release;
    await click(button(doc.body, 'End session'));
    const ended = text(doc.body).includes('Session paused');
    await act(async () => { release?.(); });
    await flush();
    check('End session pressed while an undo is saving stays pressed', saving && ended && text(doc.body).includes('Session paused') && text(doc.body).includes('3 cards still due'), `${saving} ${ended} ${text(doc.body).slice(0, 120)}`);
    respond = saved;
    m.unmount();
    desktop = false;
}
{
    // Good, Again, Again, Good: the row ends on the answer the card ended on.
    await reset();
    respond = saved;
    const m = globalThis.__mount('global', mkCards().slice(0, 1));
    await flush();
    const doc = window.document;
    await rate('3'); await rate('1'); await rate('1');
    for (let i = 0; i < 6 && !text(doc.body).includes('Session complete'); i++) await rate('3');
    await openList(doc, 'good');
    const trail = $$(doc, '[role="dialog"] li p > span > span').map(text).filter(s => ['Again', 'Hard', 'Good', 'Easy'].includes(s)).join(' > ');
    check('the answers of a card asked again read in the order given, a repeat said once', trail === 'Good > Again > Good', trail);
    m.unmount();
}
for (const way of ['Skip', 'End session']) {
    // Rated Again, reported when it comes round: whichever button leaves it, it is out of the counts.
    await reset();
    respond = saved;
    desktop = true;
    const m = globalThis.__mount('global', mkCards().slice(0, 2));
    await flush();
    const doc = window.document;
    const { useItemReports, cardRef } = globalThis.__reports;
    const ref = cardRef(1);
    await rate('1'); await rate('4');
    const round = text(doc.body).includes('Question 1');
    await act(async () => { useItemReports.getState().setReport(ref, { id: 1, ref, reason: 'wrong', createdAt: '2026-12-03T10:00:00.000Z', undoneAt: null, rewrite: null }); });
    await click(button(doc.body, way));
    const counts = answersOn(doc);
    check(`a card rated, then reported and left with ${way}, is out of the counts`, round && JSON.stringify(counts) === '{"Easy":1}' && text(doc.body).includes('You reviewed 1 flashcard'), `${round} ${JSON.stringify(counts)} ${text(doc.body).slice(0, 120)}`);
    if (way === 'End session') {
        // It was the last card: the session is complete, and what came before it still undoes.
        await key('z');
        check('End session on a reported last card: Undo goes back to it', text(doc.body).includes('Question 1') && !text(doc.body).includes('Session complete'), text(doc.body).slice(0, 120));
        await key('z');
        check('…and then to the rating before it', text(doc.body).includes('Question 2'), text(doc.body).slice(0, 120));
    }
    await act(async () => { useItemReports.getState().setReport(ref, null); });
    m.unmount();
    desktop = false;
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
    respond = held;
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
for (const kind of ['view', 'global']) {
    await reset();
    respond = saved;
    desktop = true;
    const m = globalThis.__mount(kind, mkCards().slice(0, 2));
    await flush();
    const doc = window.document;
    const edit = async () => {
        const opener = button(doc.body, 'Edit');
        opener.focus();
        await click(opener);
        await click(button(doc.querySelector('[role="dialog"][aria-modal="true"]:last-of-type') ?? doc.body, 'Cancel'));
        await flush();
    };
    /** Space where the focus is, as a keyboard sends it. */
    const space = async () => { await act(async () => { doc.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })); }); await flush(); };
    await edit();
    check(`${kind}: with a keyboard, closing the editor goes on from Reveal answer`, doc.activeElement === button(doc.body, 'Reveal answer'), doc.activeElement?.outerHTML.slice(0, 90));
    await click(doc.activeElement);
    await edit();
    check(`${kind}: …and from the ratings once the answer shows`, doc.activeElement?.getAttribute('role') === 'group', doc.activeElement?.outerHTML.slice(0, 90));
    await space();
    check(`${kind}: …where Space turns the card and opens no editor`, !!button(doc.body, 'Reveal answer') && !button(doc.body, 'Cancel'));
    m.unmount();
    desktop = false;
}
{
    await reset();
    for (sideways of [false, true]) {
        const m = globalThis.__mount('view', mkCards());
        await flush();
        const doc = window.document, edits = $$(doc.body, 'button').filter(b => text(b).trim() === 'Edit this card');
        check(`Edit can be reached, once, on a phone ${sideways ? 'on its side' : 'held upright'}`, edits.length === 1, edits.length);
        m.unmount();
    }
    sideways = false;
}

// Last: from here on what waits is sent, once the server says which version it is.
globalThis.__api.getBuild = async () => ({ buildId: 'gate', answerTimes: 2 });
/** The connection is back: everything that waits is sent, and what comes of it is on screen. */
const sendAll = async () => { await act(async () => { window.dispatchEvent(new window.Event('online')); await globalThis.__sendWaiting(); }); await flush(); };
/** The summary's counts, as one line. */
const counts = (doc) => JSON.stringify(answersOn(doc));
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
for (const kind of ['view', 'global']) {
    await reset();
    const m = globalThis.__mount(kind, mkCards());
    await flush();
    const doc = window.document;
    respond = offline;
    await key(' '); await key('4');
    respond = saved;
    for (let i = 0; i < 2; i++) { await key(' '); await key('4'); }
    check('fixture: three answers', counts(doc) === '{"Easy":3}', counts(doc));
    respond = goneFirst(saved);
    await sendAll();
    check(`${kind}: the answers in the summary are those that count`, /You reviewed (all )?2 flashcards/.test(text(doc.body)) && counts(doc) === '{"Easy":2}', `${counts(doc)} ${text(doc.body).slice(0, 200)}`);
    const all = await listed(doc);
    check('…and the list behind the count holds those cards only', JSON.stringify(all) === '{"Question 2":"Easy","Question 3":"Easy"}', JSON.stringify(all));
    m.unmount();
}
for (const kind of ['view', 'global']) {
    // The only card under its answer, and its list is being read.
    await reset();
    const m = globalThis.__mount(kind, mkCards());
    await flush();
    const doc = window.document;
    respond = offline;
    await key(' '); await key('4');
    respond = saved;
    for (let i = 0; i < 2; i++) { await key(' '); await key('3'); }
    for (let i = 0; i < 6 && !text(doc.body).includes('Session complete'); i++) { await key(' '); await key('3'); }
    await openList(doc, 'easy');
    respond = goneFirst(saved);
    await sendAll();
    check(`${kind}: a card heard to be deleted stays in the list that is open`, listRows(doc).map(r => r.front).join() === 'Question 1', text(doc.querySelector('[role="dialog"]') ?? doc.body).slice(0, 200));
    await key('Escape');
    await flush();
    check('…and leaves the counts once it is closed', counts(doc) === '{"Good":2}' && !doc.querySelector('[role="dialog"]'), counts(doc));
    m.unmount();
}
for (const kind of ['view', 'global']) {
    await reset();
    const m = globalThis.__mount(kind, mkCards());
    await flush();
    const doc = window.document;
    respond = saved;
    await key(' '); await key('4');
    respond = gone;
    await key('z');
    respond = saved;
    for (let i = 0; i < 2; i++) { await key(' '); await key('4'); }
    check(`${kind}: a card found deleted by its undo takes its answer along`, /You reviewed (all )?2 flashcards/.test(text(doc.body)) && counts(doc) === '{"Easy":2}', `${counts(doc)} ${text(doc.body).slice(0, 200)}`);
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
    check('an answer that was refused is taken out of the summary once', counts(doc) === '{"Again":1,"Easy":2}', `${counts(doc)} ${text(doc.body).slice(0, 300)}`);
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
