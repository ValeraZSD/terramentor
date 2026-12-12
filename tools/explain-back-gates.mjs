#!/usr/bin/env node
// explain-back-gates.mjs — what the explain-back block offers after each verdict.
//
// After a part, the learner may explain it back; the model marks it and may
// ask a question back. The block is one exchange with ONE text box: what the
// learner said stays on screen as said, the box takes the next thing to say.
// Mounted in jsdom from the real component, with the marker answered by a stub:
//
//   1. before any verdict: one "Check my explanation", not filled, off
//      until the first word, and the empty box says what to type;
//   2. a marked explanation leaves the box and stays above as said, in the
//      place of the line on what to write; there is never more than one box;
//   3. weak: the verdict and its reason, then the box again, empty, for a new
//      explanation, under ONE filled "Check again", off until typed (no
//      "Read the part again": the part is right above);
//   4. a pass: no box and no button, the exchange is done;
//   5. "Not marked": the words stay in the box, and only there, and
//      "Check again" is on; after an answer the box empties (the
//      explanation already stands above);
//   6. the parent hears each verdict, `asking` while a question is open, and
//      `null` when the block goes away; a verdict after it is gone is dropped;
//   7. focus goes back to the box (to the verdict when a pass took the box
//      away) only after a KEYBOARD press whose button went off, never after
//      a tap (a phone would raise its keyboard);
//   8. a failed check or answer keeps the words and says so;
//   9. a question back: the question under its count ("Question 1 of 3", the
//      most there can be), no verdict word and no reason yet (either gives
//      the gap away); the answer box is described by the question; the row
//      is "I don't know" and "Answer", both always there in the same places,
//      "Answer" filled and off until typed;
//  10. an answer goes back with the row it answers; the answered question,
//      its count and the answer stay above the next as one list item, the
//      answered question quieter than the open one; the last answer gets
//      the verdict;
//  11. "I don't know" sends no typed words, shows as the learner's turn, and
//      ends on the verdict and what the part says;
//  12. the verdict word is said once in an exchange, at its end;
//  13. no "Finish now": the part's own continue button is the way on;
//  14. typing in the box leaves the question or verdict in the live region
//      as it was (a re-made line is read out again on every key).
//
// Mounted under StrictMode, as the app runs. Checks 5, 6 and 8 pass on the
// component before this design too: they guard against overcorrecting.
//
//   node tools/explain-back-gates.mjs

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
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
const scratch = mkdtempSync(join(cacheDir, 'explain-back-gates-'));
const out = join(scratch, 'bundle.cjs');
process.on('exit', () => { try { rmSync(scratch, { recursive: true, force: true }); } catch { /* held on Windows */ } });

const stubs = {
    'react-i18next': `export const useTranslation = () => ({ t: (k, o) => k.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => String(o?.[n] ?? '')), i18n: { language: 'en' } });
        export const initReactI18next = { type: '3rdParty', init() { } };`,
    'api': `export const api = new Proxy({}, { get: (_, name) => (...args) => (globalThis.__api?.[name] ?? (() => new Promise(() => { })))(...args) });
        let n = 0; export const newAttemptId = () => 'attempt-' + (++n);`,
    'store': `export const useStore = (sel) => sel({}); useStore.getState = () => ({}); useStore.setState = () => { };
        export const isDarkTheme = () => false; export const themeKeyOf = () => 'light';`,
    'css': '',
    'none': 'export default function None() { return null; }',
};
const stubPlugin = {
    name: 'stubs',
    setup(b) {
        b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+api$/ }, () => ({ path: 'api', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+store$/ }, () => ({ path: 'store', namespace: 'stub' }));
        // The question renderers belong to the pre-questions beside it, and
        // pull in a highlighter that does not load under Node.
        b.onResolve({ filter: /^\.\.\/QuestionStem$|^\.\.\/answer\/AnswerInput$/ }, () => ({ path: 'none', namespace: 'stub' }));
        // A package's stylesheet (KaTeX's) would be required as JavaScript.
        b.onResolve({ filter: /\.css$/ }, () => ({ path: 'css', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js', resolveDir: root }));
    },
};

let ExplainBack = null;
try {
    await esbuild.build({
        stdin: { contents: `export { ExplainBack } from './src/components/feed/LessonPrompts';`, resolveDir: root, loader: 'tsx' },
        bundle: true, format: 'cjs', platform: 'node', outfile: out,
        jsx: 'automatic', loader: { '.css': 'empty', '.svg': 'dataurl' }, packages: 'external',
        define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
        plugins: [stubPlugin], logLevel: 'silent',
    });
    ({ ExplainBack } = require(out));
} catch (e) {
    console.log(`  (could not bundle the block: ${String(e.stack).split('\n').slice(0, 4).join(' | ')})`);
}
ok('the block bundles', !!ExplainBack);
{
    // The marker's model call may take up to 120 s on the server: a client that
    // gave up sooner would leave a stored answer it never saw.
    const api = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../src/api.ts'), 'utf8');
    const at = api.indexOf('explainBack: (');
    const call = api.slice(at, api.indexOf('\n    // ', at + 1));
    const ms = Number(/timeout:\s*(\d+)/.exec(call)?.[1] ?? 0);
    ok('the marking request waits longer than the server\'s 120 s model call', ms > 120000, String(ms));
}

const React = require('react');
const { createRoot } = require('react-dom/client');
const h = React.createElement;
const act = (fn) => React.act(fn);
const settle = (ms = 20) => act(() => new Promise(r => setTimeout(r, ms)));

/** The block's own buttons, in order: `*` the filled one, `(off)` disabled
 *  (an empty box disables the check button too, so the opening state is
 *  typed into before it is read). */
const buttons = (host) => [...host.querySelectorAll('details button')]
    .map(b => `${b.textContent.trim()}${/\bbg-accent\b/.test(b.className) ? '*' : ''}${b.disabled ? '(off)' : ''}`);
const setText = async (host, value) => {
    const box = host.querySelector('textarea');
    const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    await act(async () => { set.call(box, value); box.dispatchEvent(new window.Event('input', { bubbles: true })); });
};
/** A tap (`detail` 1), or with `keyboard` the button focused and pressed
 *  from the keyboard (a click with `detail` 0, as Enter and Space give). */
const press = async (host, label, { keyboard = false } = {}) => {
    const b = [...host.querySelectorAll('details button')].find(x => x.textContent.trim() === label);
    if (!b) return false;
    if (keyboard) b.focus();
    await act(async () => { b.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: keyboard ? 0 : 1 })); });
    await settle();
    return true;
};

/** Mounts the block open under StrictMode, as the app runs it, answering each
 *  check with the next verdict in `answers` (or with `marker`). StrictMode's
 *  trial unmount reports one `null` first. */
async function mount(answers, marker) {
    const heard = [];
    const queue = [...answers];
    const sent = [];
    globalThis.__api = { explainBack: (...args) => { sent.push(args); return (marker ?? (() => Promise.resolve(queue.shift())))(...args); } };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const r = createRoot(host);
    await act(() => r.render(h(React.StrictMode, null, h(ExplainBack, { feedItemId: 7, onVerdict: v => heard.push(v) }))));
    host.querySelector('details').open = true;
    return { host, r, heard, sent };
}
const WEAK = { verdict: 'weak', reason: 'Mass does not set the period.' };
const GOOD = { verdict: 'good', reason: 'Length sets it.' };
const UNSURE = { verdict: 'unsure', reason: '' };
const ASK = (id, n, text) => ({ id, verdict: 'weak', reason: 'The part says the length sets it.', question: { text, n, of: 3 } });
const ASK1 = ASK(41, 1, 'But why would a heavier bob not swing slower?');
const ASK2 = ASK(42, 2, 'But what does set how long one swing takes?');
const ASK3 = ASK(43, 3, 'But what happens to the swing if the string is shorter?');
const FINAL_GOOD = { id: 44, verdict: 'good', reason: 'You have it now: the length sets the period.', question: null };
const FINAL_WEAK = { id: 45, verdict: 'weak', reason: 'The part says the mass plays no part: only the length sets the period.', question: null };
const boxes = (host) => host.querySelectorAll('details textarea');
const box = (host) => boxes(host)[0] ?? null;
/** Everything the block shows outside its box, as one string. */
const shown = (host) => { const c = host.querySelector('details').cloneNode(true); c.querySelectorAll('textarea').forEach(x => x.remove()); return c.textContent; };
const count = (s, word) => s.split(word).length - 1;
/** The live region's line that reads `text`. A screen reader reads out a node
 *  added there, so a line that is re-made while the learner types is read
 *  again on every key: the same node must stay. */
const liveLine = (host, text) => [...host.querySelectorAll('[aria-live] p')].find(p => p.textContent.trim() === text) ?? null;
const NOT_YET = 'Not there yet';

if (ExplainBack) {
    {
        const { host, r, heard, sent } = await mount([WEAK, GOOD]);
        ok('nothing typed: one check button, outlined, off', JSON.stringify(buttons(host)) === '["Check my explanation(off)"]', JSON.stringify(buttons(host)));
        ok('nothing typed: the empty box says what to type', !!box(host)?.getAttribute('placeholder'));
        ok('nothing typed: the line on what to write is there', shown(host).includes('Say what this part is about'));
        await setText(host, 'Heavier swings slower.');
        ok('typed: the check button is on, still outlined', JSON.stringify(buttons(host)) === '["Check my explanation"]', JSON.stringify(buttons(host)));
        await press(host, 'Check my explanation');
        ok('weak: the explanation leaves the box and stays above as said', box(host)?.value === '' && shown(host).includes('Heavier swings slower.'), box(host)?.value);
        ok('weak: one box, never two', boxes(host).length === 1, String(boxes(host).length));
        ok('…and the line on what to write is gone, the explanation stands in its place', !shown(host).includes('Say what this part is about'));
        ok('weak: the verdict and its reason', shown(host).includes(NOT_YET) && shown(host).includes(WEAK.reason));
        ok('weak: the box asks for a new explanation', box(host)?.getAttribute('placeholder') === 'Explain it again in your own words', box(host)?.getAttribute('placeholder'));
        ok('weak: one filled "Check again", off until typed, nothing beside it', JSON.stringify(buttons(host)) === '["Check again*(off)"]', JSON.stringify(buttons(host)));
        ok('weak: no "Read the part again" and no rewrite instructions', !shown(host).includes('Read the part again') && !shown(host).includes('Change your words'));
        const told = liveLine(host, NOT_YET);
        await setText(host, 'The length sets the period, not the mass.');
        ok('a new explanation typed: "Check again" is on', JSON.stringify(buttons(host)) === '["Check again*"]', JSON.stringify(buttons(host)));
        ok('…and typing left the verdict as it was, not put back in the live region', !!told?.isConnected && liveLine(host, NOT_YET) === told);
        await press(host, 'Check again');
        ok('the new explanation is marked on its own, not as a reply', JSON.stringify(sent.at(-1)) === JSON.stringify([7, 'The length sets the period, not the mass.']), JSON.stringify(sent.at(-1)));
        ok('a pass: the new words replace the old ones above', shown(host).includes('The length sets the period, not the mass.') && !shown(host).includes('Heavier swings slower.'));
        ok('a pass: the verdict and its reason, no box, no button', shown(host).includes('You have the main idea') && shown(host).includes(GOOD.reason) && boxes(host).length === 0 && buttons(host).length === 0, JSON.stringify(buttons(host)));
        await act(() => r.unmount());
        ok('the parent heard weak, good, then null on unmount', JSON.stringify(heard) === '[null,"weak","good",null]', JSON.stringify(heard));
        host.remove();
    }
    {
        const { host, r } = await mount([UNSURE]);
        await setText(host, 'Something about swinging.');
        await press(host, 'Check my explanation');
        ok('"Not marked": the words stay in the box', box(host)?.value === 'Something about swinging.', box(host)?.value);
        ok('…and only there, not above as said too', !shown(host).includes('Something about swinging.'), shown(host).slice(0, 300));
        ok('…and, nothing being marked yet, the line on what to write stays', shown(host).includes('Say what this part is about'));
        ok('…and "Check again" is on without an edit', JSON.stringify(buttons(host)) === '["Check again*"]', JSON.stringify(buttons(host)));
        await act(() => r.unmount());
        host.remove();
    }
    {
        const { host, r } = await mount([ASK1, { ...UNSURE, id: 46, question: null }]);
        await setText(host, 'Heavier swings slower.');
        await press(host, 'Check my explanation');
        await setText(host, 'Mass does not matter.');
        await press(host, 'Answer');
        ok('an answer left "Not marked": the exchange stays above', shown(host).includes('Heavier swings slower.') && shown(host).includes('Mass does not matter.') && shown(host).includes('Not marked'), shown(host).slice(0, 300));
        ok('…and the box is empty, not the explanation again under it', box(host)?.value === '' && JSON.stringify(buttons(host)) === '["Check again*(off)"]', `${box(host)?.value} ${JSON.stringify(buttons(host))}`);
        await act(() => r.unmount());
        host.remove();
    }
    {
        const { host, r } = await mount([WEAK, WEAK]);
        await setText(host, 'Heavier swings slower.');
        await press(host, 'Check my explanation');
        ok('a tap leaves focus where it is (no phone keyboard over the verdict)', document.activeElement !== box(host));
        await setText(host, 'Heavier swings slower, I think.');
        await press(host, 'Check again', { keyboard: true });
        ok('a keyboard check whose button went off puts focus back in the box', document.activeElement === box(host), document.activeElement?.tagName);
        await act(() => r.unmount());
        host.remove();
    }
    {
        const { host, r } = await mount([GOOD]);
        await setText(host, 'The length sets the period.');
        await press(host, 'Check my explanation', { keyboard: true });
        const at = document.activeElement;
        ok('a keyboard check that passes takes the box away and puts focus on the verdict, not the page', boxes(host).length === 0
            && at !== document.body && host.contains(at) && at.textContent.includes('You have the main idea'), at?.tagName);
        await act(() => r.unmount());
        host.remove();
    }
    {
        const { host, r } = await mount([], () => Promise.reject(new Error('offline')));
        await setText(host, 'Heavier swings slower.');
        await press(host, 'Check my explanation');
        ok('a failed check keeps the words and says so', box(host)?.value === 'Heavier swings slower.' && /Your text is kept/.test(shown(host)));
        await setText(host, 'Heavier swings slower!');
        ok('…and an edit clears the failure', !/Your text is kept/.test(shown(host)));
        await act(() => r.unmount());
        host.remove();
    }
    {
        // The marker answers only after the block is gone.
        let resolveLate;
        const { host, r, heard } = await mount([], () => new Promise(res => { resolveLate = res; }));
        await setText(host, 'Heavier swings slower.');
        await press(host, 'Check my explanation');
        await act(() => r.unmount());
        await act(async () => { resolveLate(WEAK); });
        await settle();
        ok('a verdict after the block is gone is dropped', JSON.stringify(heard) === '[null,null]', JSON.stringify(heard));
        host.remove();
    }
    {
        const { host, r, heard, sent } = await mount([ASK1, ASK2, ASK3, FINAL_GOOD]);
        await setText(host, 'Heavier swings slower.');
        await press(host, 'Check my explanation');
        ok('a question back: the question shows under its count, the most there can be', shown(host).includes(ASK1.question.text) && count(shown(host), 'Question 1 of 3') === 1, shown(host).slice(0, 300));
        ok('…no verdict word and no reason yet (either gives the gap away)', !shown(host).includes(NOT_YET) && !shown(host).includes(ASK1.reason));
        ok('…the explanation stays above as said, the one box is empty for the answer', shown(host).includes('Heavier swings slower.') && boxes(host).length === 1 && box(host).value === '');
        ok('…the box asks for an answer', box(host)?.getAttribute('placeholder') === 'Answer in your own words', box(host)?.getAttribute('placeholder'));
        const describedBy = box(host)?.getAttribute('aria-describedby');
        ok('…and is described by the question it answers', !!describedBy && document.getElementById(describedBy)?.textContent === ASK1.question.text, String(describedBy));
        ok('…the row is "I don\'t know" and "Answer", filled and off until typed', JSON.stringify(buttons(host)) === '["I don\'t know","Answer*(off)"]', JSON.stringify(buttons(host)));
        ok('…no "Finish now": the part\'s own button is the way on', !buttons(host).some(b => b.startsWith('Finish now')));
        ok('…the question is in the live region, so it is read out', [...host.querySelectorAll('[aria-live] p')].some(p => p.textContent === ASK1.question.text));
        ok('…and the part\'s own button hears "asking"', heard.at(-1) === 'asking', JSON.stringify(heard));
        const asked = liveLine(host, ASK1.question.text);
        await setText(host, 'Mass does not matter.');
        ok('a typed answer: the same two buttons in the same places, "Answer" on', JSON.stringify(buttons(host)) === '["I don\'t know","Answer*"]', JSON.stringify(buttons(host)));
        ok('…and typing left the question as it was, not put back in the live region', !!asked?.isConnected && liveLine(host, ASK1.question.text) === asked);
        await press(host, 'Answer');
        ok('the answer goes back with the row it answers', JSON.stringify(sent.at(-1)) === JSON.stringify([7, 'Mass does not matter.', { replyTo: 41 }]), JSON.stringify(sent.at(-1)));
        ok('the next question counts on, the answered one keeps its count', shown(host).includes(ASK2.question.text) && count(shown(host), 'Question 2 of 3') === 1 && count(shown(host), 'Question 1 of 3') === 1);
        ok('…the answered question and its answer stay above it', shown(host).indexOf(ASK1.question.text) < shown(host).indexOf('Mass does not matter.')
            && shown(host).indexOf('Mass does not matter.') < shown(host).indexOf(ASK2.question.text));
        ok('…and the box is empty again', box(host)?.value === '', box(host)?.value);
        const pairs = [...host.querySelectorAll('details ol > li')];
        ok('…the answered question and its answer are one item of a list', pairs.length === 1 && pairs[0].textContent.includes(ASK1.question.text)
            && pairs[0].textContent.includes('Mass does not matter.'), String(pairs.length));
        const lineOf = (text) => [...host.querySelectorAll('details p')].find(p => p.textContent === text);
        ok('…the answered question steps back, the open one stands out', !/\bfont-medium\b/.test(lineOf(ASK1.question.text)?.className ?? 'font-medium')
            && /\bfont-medium\b/.test(lineOf(ASK2.question.text)?.className ?? ''), `${lineOf(ASK1.question.text)?.className} | ${lineOf(ASK2.question.text)?.className}`);
        await setText(host, 'The length.');
        await press(host, 'Answer', { keyboard: true });
        ok('a keyboard answer puts focus back in the box', document.activeElement === box(host), document.activeElement?.tagName);
        ok('the third question shows', shown(host).includes(ASK3.question.text));
        await setText(host, 'It swings faster.');
        await press(host, 'Answer');
        ok('the last answer gets the verdict on the whole exchange, no box, no button', shown(host).includes('You have the main idea') && shown(host).includes(FINAL_GOOD.reason)
            && boxes(host).length === 0 && buttons(host).length === 0, shown(host).slice(-300));
        ok('…with every question and answer still above it', [ASK1, ASK2, ASK3].every(q => shown(host).includes(q.question.text)) && shown(host).includes('It swings faster.'));
        ok('the parent heard asking each turn, then good', JSON.stringify(heard.slice(1)) === '["asking","asking","asking","good"]', JSON.stringify(heard));
        await act(() => r.unmount());
        host.remove();
    }
    {
        const { host, r, sent, heard } = await mount([ASK1, FINAL_WEAK, ASK1]);
        await setText(host, 'Heavier swings slower.');
        await press(host, 'Check my explanation');
        await press(host, "I don't know");
        ok('"I don\'t know" sends no typed words', JSON.stringify(sent.at(-1)) === JSON.stringify([7, '', { replyTo: 41, dontKnow: true }]), JSON.stringify(sent.at(-1)));
        ok('…shows as the learner\'s turn under the question', shown(host).indexOf(ASK1.question.text) < shown(host).lastIndexOf("I don't know") && !buttons(host).includes("I don't know"));
        ok('…and ends on the verdict and what the part says', shown(host).includes(FINAL_WEAK.reason) && heard.at(-1) === 'weak', JSON.stringify(heard));
        ok('the verdict word is said once in the exchange, at its end', count(shown(host), NOT_YET) === 1, String(count(shown(host), NOT_YET)));
        ok('…then the box again for a new explanation, one "Check again"', box(host)?.getAttribute('placeholder') === 'Explain it again in your own words'
            && JSON.stringify(buttons(host)) === '["Check again*(off)"]', JSON.stringify(buttons(host)));
        await setText(host, 'The length sets the period.');
        await press(host, 'Check again');
        ok('a new explanation starts a new exchange: the old questions go', JSON.stringify(sent.at(-1)) === JSON.stringify([7, 'The length sets the period.'])
            && !shown(host).includes(FINAL_WEAK.reason) && count(shown(host), ASK1.question.text) === 1 && !shown(host).includes('Heavier swings slower.'), shown(host).slice(0, 400));
        await act(() => r.unmount());
        host.remove();
    }
    {
        let n = 0;
        const { host, r } = await mount([], () => (++n === 1 ? Promise.resolve(ASK1) : Promise.reject(new Error('offline'))));
        await setText(host, 'Heavier swings slower.');
        await press(host, 'Check my explanation');
        await setText(host, 'Mass does not matter.');
        await press(host, 'Answer');
        ok('a failed answer keeps its words and the question, and says so', box(host)?.value === 'Mass does not matter.' && shown(host).includes(ASK1.question.text) && /Your text is kept/.test(shown(host)));
        ok('…with both buttons still there to try again', JSON.stringify(buttons(host)) === '["I don\'t know","Answer*"]', JSON.stringify(buttons(host)));
        await act(() => r.unmount());
        host.remove();
    }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
