#!/usr/bin/env node
// explain-back-gates.mjs — what the explain-back block offers after each verdict.
//
// After a part, the learner may explain it back; the model marks it. What the
// block offers next is the whole design: one filled button, the next step, and
// never a button that marks the same words twice. Mounted in jsdom from the
// real component, with the marker answered by a stub:
//
//   1. before any verdict: one "Check my explanation", not filled, off
//      until the first word (hidden, the box promised a check with no
//      control, and the part's filled "Got it, continue" was all to press);
//   2. weak on unchanged words: the step is a line ("Change your words…"),
//      "Read the part again" outlined and alone (a filled one pulled the
//      thumb to a scroll; a "Check again" that is off read as broken);
//   3. weak, words rewritten: "Check again" filled and alone (three stacked
//      buttons with the part's own "Continue anyway"), and the old verdict folds to one grey "Before your edit:" line (a
//      reason left in full read as the mark of the new words);
//   4. a pass on unchanged words: no check button at all;
//   5. "Not marked": "Check again" stays without an edit;
//   6. the parent hears each verdict, and `null` when the block goes away;
//   7. a verdict that lands after the block is gone is dropped;
//   8. focus moves back to the text only after a KEYBOARD check whose button
//      went away, never after a tap (a phone would raise its keyboard);
//   9. a failed check keeps the words; a whitespace edit is not a rewrite;
//  10. weak with a question back: the question under "Question 1 of 3" over a
//      reply box; the row is a quiet "Finish now" and ONE more button, "I
//      don't know" while the reply is empty, "Answer" (filled) once it is not
//      (the placement test's pair); no verdict reason yet, which would give
//      the gap away; the part's own button hears "asking" and stays quiet;
//  11. an answer goes back with the row it answers; the next question counts
//      on, the answered one stays above it; the last answer gets the verdict;
//  12. "I don't know" sends no typed words and ends the questions on the
//      verdict and what the part says; "Finish now" asks nothing and shows
//      the verdict as it stands; a failed answer keeps its words;
//  13. rewriting the explanation mid-questions folds the exchange away and
//      offers "Check again", as any rewrite does.
//
// Mounted under StrictMode, as the app runs. Check 5 and the failure checks pass
// on the component before this design too: they guard against overcorrecting.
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
    await act(() => r.render(h(React.StrictMode, null, h(ExplainBack, { feedItemId: 7, onReread() { }, onVerdict: v => heard.push(v) }))));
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
/** The reply box under a question, when there is one. */
const replyBox = (host) => host.querySelectorAll('textarea')[1] ?? null;
const setReply = async (host, value) => {
    const box = replyBox(host);
    if (!box) return;
    const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    await act(async () => { set.call(box, value); box.dispatchEvent(new window.Event('input', { bubbles: true })); });
};

if (ExplainBack) {
    {
        const { host, r, heard } = await mount([WEAK, GOOD]);
        ok('nothing typed: the check button shows, off (hidden, the box promised a check with no control)', JSON.stringify(buttons(host)) === '["Check my explanation(off)"]', JSON.stringify(buttons(host)));
        ok('nothing typed: the empty box says what to type', !!host.querySelector('textarea')?.getAttribute('placeholder'));
        await setText(host, 'Heavier swings slower.');
        ok('before a verdict: one check button, not filled', JSON.stringify(buttons(host)) === '["Check my explanation"]', JSON.stringify(buttons(host)));
        await press(host, 'Check my explanation');
        ok('weak on unchanged words: "Read the part again" alone and not filled', JSON.stringify(buttons(host)) === '["Read the part again"]', JSON.stringify(buttons(host)));
        ok('weak on unchanged words: a line says how to check again', host.textContent.includes('Change your words to check them again.'));
        const rereadRow = [...host.querySelectorAll('button')].find(b => b.textContent.trim() === 'Read the part again')?.parentElement;
        ok('weak on unchanged words: "Read the part again" sits left, under its line, not stacked on "Continue anyway"', /\bjustify-start\b/.test(rereadRow?.className ?? ''), rereadRow?.className);
        await setText(host, 'The length sets the period, not the mass.');
        ok('weak, rewritten: one filled "Check again", nothing beside it', JSON.stringify(buttons(host)) === '["Check again*"]', JSON.stringify(buttons(host)));
        const label = () => [...host.querySelectorAll('p')].find(p => p.textContent.includes('Not there yet'));
        ok('weak, rewritten: the old verdict loses its warning colour', !!label() && !/amber/.test(label().className), label()?.className);
        ok('weak, rewritten: the old verdict says it is about the earlier words', /^Before your edit: Not there yet$/.test(label()?.textContent.trim() ?? ''), label()?.textContent);
        ok('weak, rewritten: the old reason folds away (it read as the mark of the new words)', ![...host.querySelectorAll('p')].some(p => p.textContent === WEAK.reason));
        ok('weak, rewritten: the folded line is outside the live region (no read-out per keystroke)', !!label() && !label().closest('[aria-live]'), label()?.parentElement?.outerHTML.slice(0, 80));
        ok('weak, rewritten: the folded line stays readable to a screen reader (not aria-hidden)', !!label() && !label().closest('[aria-hidden="true"]'), label()?.outerHTML.slice(0, 80));
        await setText(host, '');
        ok('weak, box emptied: no "Check again" that is off, back to the rewrite step', JSON.stringify(buttons(host)) === '["Read the part again"]', JSON.stringify(buttons(host)));
        await setText(host, 'The length sets the period, not the mass.');
        await press(host, 'Check again');
        ok('a pass on unchanged words: no check button', buttons(host).length === 0, JSON.stringify(buttons(host)));
        await setText(host, 'The length sets the period.');
        ok('a pass, then an edit: "Check again" comes back, not filled', JSON.stringify(buttons(host)) === '["Check again"]', JSON.stringify(buttons(host)));
        await act(() => r.unmount());
        ok('the parent heard weak, good, then null on unmount', JSON.stringify(heard) === '[null,"weak","good",null]', JSON.stringify(heard));
        host.remove();
    }
    {
        const { host, r } = await mount([UNSURE]);
        await setText(host, 'Something about swinging.');
        await press(host, 'Check my explanation');
        ok('"Not marked": "Check again" stays without an edit', JSON.stringify(buttons(host)) === '["Check again"]', JSON.stringify(buttons(host)));
        await act(() => r.unmount());
        host.remove();
    }
    {
        const { host, r } = await mount([WEAK, WEAK]);
        await setText(host, 'Heavier swings slower.');
        await press(host, 'Check my explanation');
        ok('a tap leaves focus where it is (no phone keyboard over the verdict)', document.activeElement !== host.querySelector('textarea'));
        await setText(host, 'Heavier swings slower, I think.');
        await press(host, 'Check again', { keyboard: true });
        ok('a keyboard check whose button went off puts focus back in the text', document.activeElement === host.querySelector('textarea'), document.activeElement?.tagName);
        await setText(host, 'Heavier swings slower, I think. ');
        ok('a whitespace-only edit is not a rewrite', JSON.stringify(buttons(host)) === '["Read the part again"]', JSON.stringify(buttons(host)));
        await act(() => r.unmount());
        host.remove();
    }
    {
        const { host, r } = await mount([], () => Promise.reject(new Error('offline')));
        await setText(host, 'Heavier swings slower.');
        await press(host, 'Check my explanation');
        ok('a failed check keeps the words and says so', host.querySelector('textarea').value === 'Heavier swings slower.' && /Your text is kept/.test(host.textContent));
        await setText(host, 'Heavier swings slower!');
        ok('…and an edit clears the failure', !/Your text is kept/.test(host.textContent));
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
        ok('weak with a question: the question shows, counted 1 of 3', host.textContent.includes(ASK1.question.text) && host.textContent.includes('Question 1 of 3'), host.textContent.slice(0, 300));
        ok('…over a reply box of its own', !!replyBox(host) && !replyBox(host).disabled);
        ok('…the row is a quiet "Finish now" and "I don\'t know", nothing filled', JSON.stringify(buttons(host)) === '["Finish now","I don\'t know"]', JSON.stringify(buttons(host)));
        ok('…no reason yet (it would give the gap away), no rewrite line', !host.textContent.includes(ASK1.reason) && !host.textContent.includes('Change your words'));
        ok('…the question is in the live region, so it is read out', !![...host.querySelectorAll('[aria-live] p')].find(p => p.textContent === ASK1.question.text));
        ok('…and the part\'s own button hears "asking"', heard.at(-1) === 'asking', JSON.stringify(heard));
        await setReply(host, 'Mass does not matter.');
        ok('a typed reply: "Answer" filled takes the place of "I don\'t know"', JSON.stringify(buttons(host)) === '["Finish now","Answer*"]', JSON.stringify(buttons(host)));
        await press(host, 'Answer');
        ok('the answer goes back with the row it answers', JSON.stringify(sent.at(-1)) === JSON.stringify([7, 'Mass does not matter.', { replyTo: 41 }]), JSON.stringify(sent.at(-1)));
        ok('the next question counts on: 2 of 3', host.textContent.includes(ASK2.question.text) && host.textContent.includes('Question 2 of 3'));
        ok('…without "Not there yet" over it: that word judged the first explanation, not the answer', !host.textContent.includes('Not there yet'), host.textContent.slice(0, 400));
        ok('…the answered question and its answer stay above it', host.textContent.includes(ASK1.question.text) && host.textContent.includes('Mass does not matter.'));
        ok('…and the reply box is empty again', replyBox(host)?.value === '', replyBox(host)?.value);
        await setReply(host, 'The length.');
        await press(host, 'Answer', { keyboard: true });
        ok('a keyboard answer puts focus in the next reply box', document.activeElement === replyBox(host), document.activeElement?.tagName);
        ok('the third question is 3 of 3', host.textContent.includes('Question 3 of 3'));
        await setReply(host, 'It swings faster.');
        await press(host, 'Answer');
        ok('the last answer gets the verdict on the whole exchange, no question, no box', host.textContent.includes('You have the main idea') && host.textContent.includes(FINAL_GOOD.reason) && !replyBox(host), host.textContent.slice(-300));
        ok('…and no button: a pass on unchanged words', buttons(host).length === 0, JSON.stringify(buttons(host)));
        ok('the parent heard asking each turn, then good', JSON.stringify(heard.slice(1)) === '["asking","asking","asking","good"]', JSON.stringify(heard));
        await act(() => r.unmount());
        host.remove();
    }
    {
        const { host, r, sent } = await mount([ASK1, FINAL_WEAK]);
        await setText(host, 'Heavier swings slower.');
        await press(host, 'Check my explanation');
        await press(host, "I don't know");
        ok('"I don\'t know" sends no typed words', JSON.stringify(sent.at(-1)) === JSON.stringify([7, '', { replyTo: 41, dontKnow: true }]), JSON.stringify(sent.at(-1)));
        ok('…and ends the questions on the verdict and what the part says', host.textContent.includes('Not there yet') && host.textContent.includes(FINAL_WEAK.reason) && !replyBox(host));
        ok('…the gap stays in the exchange as "I don\'t know"', host.textContent.includes(ASK1.question.text) && [...host.querySelectorAll('li p')].some(p => p.textContent === "I don't know"));
        ok('…with "Read the part again" as the way back', JSON.stringify(buttons(host)) === '["Read the part again"]', JSON.stringify(buttons(host)));
        await act(() => r.unmount());
        host.remove();
    }
    {
        const { host, r, sent, heard } = await mount([ASK1]);
        await setText(host, 'Heavier swings slower.');
        await press(host, 'Check my explanation');
        const calls = sent.length;
        await press(host, 'Finish now');
        ok('"Finish now" asks the marker nothing', sent.length === calls, String(sent.length));
        ok('…and shows the verdict as it stands, with its reason', host.textContent.includes('Not there yet') && host.textContent.includes(ASK1.reason) && !replyBox(host) && !host.textContent.includes('Question 1 of 3'));
        ok('…the weak step as usual', JSON.stringify(buttons(host)) === '["Read the part again"]', JSON.stringify(buttons(host)));
        ok('…and the part\'s button hears weak', heard.at(-1) === 'weak', JSON.stringify(heard));
        await act(() => r.unmount());
        host.remove();
    }
    {
        // Words put back exactly as marked are the words the open question
        // was asked about: the exchange comes back whole and answerable.
        const { host, r, sent } = await mount([ASK1, ASK2, FINAL_WEAK]);
        await setText(host, 'Heavier swings slower.');
        await press(host, 'Check my explanation');
        await setReply(host, 'The length.');
        await press(host, 'Answer');
        await setText(host, 'Something else entirely.');
        ok('an edit mid-questions hides the question and the answered turns', !replyBox(host) && !host.textContent.includes(ASK1.question.text) && !host.textContent.includes(ASK2.question.text));
        await setText(host, 'Heavier swings slower.');
        ok('…putting the marked words back brings the same exchange back: turn 1 above, question 2 open', host.textContent.includes(ASK1.question.text)
            && host.textContent.includes('The length.') && host.textContent.includes(ASK2.question.text) && host.textContent.includes('Question 2 of 3') && !!replyBox(host));
        await setReply(host, 'Still the length.');
        await press(host, 'Answer');
        ok('…and the answer goes to the open question, not a stale one', JSON.stringify(sent.at(-1)) === JSON.stringify([7, 'Still the length.', { replyTo: 42 }]), JSON.stringify(sent.at(-1)));
        await act(() => r.unmount());
        host.remove();
    }
    {
        // "Finish now" stops the asking for those words, through an edit and back.
        const { host, r } = await mount([ASK1]);
        await setText(host, 'Heavier swings slower.');
        await press(host, 'Check my explanation');
        await press(host, 'Finish now');
        await setText(host, 'Something else.');
        await setText(host, 'Heavier swings slower.');
        ok('after "Finish now", an edit and back keeps the finished verdict, no question reopens', !replyBox(host) && host.textContent.includes(ASK1.reason) && !host.textContent.includes('Question 1 of 3'));
        await act(() => r.unmount());
        host.remove();
    }
    {
        const { host, r } = await mount([ASK1]);
        await setText(host, 'Heavier swings slower.');
        await press(host, 'Check my explanation');
        await press(host, 'Finish now', { keyboard: true });
        ok('a keyboard "Finish now" (its row gone) puts focus back in the text', document.activeElement === host.querySelector('textarea'), document.activeElement?.tagName);
        await act(() => r.unmount());
        host.remove();
    }
    {
        let n = 0;
        const { host, r } = await mount([], () => (++n === 1 ? Promise.resolve(ASK1) : Promise.reject(new Error('offline'))));
        await setText(host, 'Heavier swings slower.');
        await press(host, 'Check my explanation');
        await setReply(host, 'Mass does not matter.');
        await press(host, 'Answer');
        ok('a failed answer keeps its words and the question, and says so', replyBox(host)?.value === 'Mass does not matter.' && host.textContent.includes(ASK1.question.text) && /Your text is kept/.test(host.textContent));
        ok('…with "Answer" still there to try again', JSON.stringify(buttons(host)) === '["Finish now","Answer*"]', JSON.stringify(buttons(host)));
        await act(() => r.unmount());
        host.remove();
    }
    {
        const { host, r } = await mount([ASK1]);
        await setText(host, 'Heavier swings slower.');
        await press(host, 'Check my explanation');
        await setText(host, 'The length sets the period.');
        ok('rewriting mid-questions folds the exchange away', !replyBox(host) && !host.textContent.includes(ASK1.question.text) && host.textContent.includes('Before your edit: Not there yet'), host.textContent.slice(0, 300));
        ok('…and offers "Check again", filled', JSON.stringify(buttons(host)) === '["Check again*"]', JSON.stringify(buttons(host)));
        await act(() => r.unmount());
        host.remove();
    }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
