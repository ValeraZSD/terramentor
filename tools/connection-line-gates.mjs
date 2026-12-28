#!/usr/bin/env node
/**
 * tools/connection-line-gates.mjs — when the computer cannot be reached, one
 * line under the header tells the learner, and no question is marked on a
 * check that never happened.
 *
 *   node tools/connection-line-gates.mjs [--root DIR]
 *
 * A phone keeps its page after the computer behind it went to sleep or left
 * the network. Every request then fails. Before this suite's fix, nothing
 * said why, and the answer checker's fallback compared a typed answer letter
 * by letter with the key: a right answer in other words came back "Not
 * quite", the same red verdict as a wrong one.
 *
 * Mounts the real feed question card, mastery check and drill in jsdom with
 * the real `api.ts` and the real grader; only `fetch` is replaced, by the
 * shapes a browser gives when the server never answers (Chrome's
 * "Failed to fetch", Safari's "Load failed", a proxy's plain-text 502). What
 * counts as a verdict, a line or a kept answer is read from what is on screen
 * and what reached the network, never from the code's own flags. The real
 * store and Projects page are loaded in a page of their own for the loads:
 * no toast and no "No courses yet" while the computer is gone.
 *
 * --root runs the same cases against another checkout's sources (a worktree
 * of origin/main, say): before the fix the grader, card, check and drill
 * cases fail and the line does not exist.
 */
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const ROOT = resolve(argOf('--root') || repo);
const src = (p) => join(ROOT, 'src', p).replace(/\\/g, '/');
/** A source file as a complete JS string literal, quotes included (a checkout path may hold a quote). */
const spec = (p) => JSON.stringify(src(p));

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || !detail ? '' : `  (${detail})`}`);
};

// ---------------------------------------------------------------------------
// The page.
const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
for (const k of ['HTMLElement', 'HTMLTextAreaElement', 'HTMLInputElement', 'Element', 'Node', 'KeyboardEvent', 'MouseEvent', 'MutationObserver', 'Event', 'CustomEvent', 'File', 'SVGSVGElement', 'HTMLCanvasElement']) {
    if (window[k]) globalThis[k] = window[k];
}
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = (q) => ({ matches: q === '(pointer: fine)', media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
window.ResizeObserver = globalThis.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };

// ---------------------------------------------------------------------------
// The network: every request the app makes goes through this `fetch`.
// `net.mode` is what the server side does for anything not routed by hand:
//   up       the server answers ({} unless `net.routes` has the path)
//   chrome   no answer: fetch rejects as Chrome does
//   safari   no answer: fetch rejects as Safari does
//   proxy    a proxy in front answers 502 in plain text: the server is gone
// `net.routes[path]` overrides one path: a function (init) => Response | throw.
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const net = { mode: 'up', routes: {}, log: [] };
const silence = (mode) => {
    if (mode === 'chrome') throw new TypeError('Failed to fetch');
    if (mode === 'safari') throw new TypeError('Load failed');
    if (mode === 'proxy') return new Response('Bad Gateway', { status: 502, headers: { 'Content-Type': 'text/plain' } });
    return null;
};
globalThis.fetch = window.fetch = async (input, init = {}) => {
    const path = String(typeof input === 'string' ? input : input.url).replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    net.log.push(path);
    if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const route = net.routes[path];
    if (route) {
        const res = await route(init);
        // The server's word on an answer (server/answerTime.js).
        if (new Headers(init.headers ?? {}).has('X-Answer')) res.headers.set('X-Answer-Outcome', res.ok ? 'recorded' : [400, 404, 409, 413, 422].includes(res.status) ? 'refused' : 'open');
        return res;
    }
    return silence(net.mode) ?? json(path === '/api/build' ? { buildId: 'gate', answerTimes: 2 } : {});
};
const reset = (mode = 'up', routes = {}) => { net.mode = mode; net.routes = routes; net.log = []; };
/** A request nobody answers: it ends only when its own signal aborts it. */
const hang = (init) => new Promise((_, rej) => init.signal?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')), { once: true }));
/** A 200 whose body never finishes: it errors only when the request's own signal aborts it. */
const stall = (init) => new Response(new ReadableStream({
    start(c) { init.signal?.addEventListener('abort', () => c.error(new DOMException('Aborted', 'AbortError')), { once: true }); },
}), { status: 200, headers: { 'Content-Type': 'application/json' } });
/** A 200 whose connection drops mid-body. */
const dropped = () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"corr')); c.error(new TypeError('network error')); } }),
    { status: 200, headers: { 'Content-Type': 'application/json' } });
// The API's own request timeout is 30 s; the gate runs it in 40 ms. While
// `held.on`, the line's retry waits are not run but kept, with their delay,
// for a case to read and fire by hand. What the app puts off for ten seconds
// (it sends then what another tab was given) can be asked for at once
// (`finishLater`): on a slow machine it came in the middle of a later case.
const realSetTimeout = globalThis.setTimeout, realClearTimeout = globalThis.clearTimeout;
const LATER_MS = 10_000;
const later = new Map();
const RETRY_WAITS = new Set([2000, 4000, 8000, 15000]);
const held = { on: false, timers: [] };
const quick = (fn, ms, ...rest) => {
    if (held.on && RETRY_WAITS.has(ms)) { held.timers.push({ fn, ms }); return realSetTimeout(() => { }, 0); }
    if (ms !== LATER_MS) return realSetTimeout(fn, ms === 30000 ? 40 : ms, ...rest);
    const run = () => { later.delete(timer); fn(...rest); };
    const timer = realSetTimeout(run, ms);
    later.set(timer, run);
    return timer;
};
globalThis.setTimeout = quick;
window.setTimeout = quick;
globalThis.clearTimeout = window.clearTimeout = (timer) => { later.delete(timer); realClearTimeout(timer); };

// ---------------------------------------------------------------------------
// The bundle: the real modules, from ROOT. Only the translator, the store,
// the markdown renderer and the report flag (store-bound) are stubbed.
const has = (p) => existsSync(join(ROOT, 'src', p));
const stubs = {
    'react-i18next': `export const useTranslation = () => ({ t: (k, o) => (o ? k.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => String(o[n] ?? '')) : k), i18n: { language: 'en' } });
        export const initReactI18next = { type: '3rdParty', init() { } };`,
    'i18n': `export default { t: (k) => k, language: 'en' }; export const k = (s) => s; export const currentLocale = () => 'en';`,
    'store': `import { useSyncExternalStore } from 'react';
        const g = globalThis;
        g.__st = { state: { a11y: { readAloud: false, speechRate: 100, readingLine: false, confirmAnswers: false, cardAudioAutoplay: true }, forgiveSpelling: false, codeRunner: false, projects: [], nodes: [], searchProviders: [], addToast() { }, aiProvider: 'openai', aiModel: 'stub' }, subs: new Set() };
        export const useStore = (sel) => useSyncExternalStore(
            (cb) => { g.__st.subs.add(cb); return () => g.__st.subs.delete(cb); },
            () => sel(g.__st.state));
        useStore.getState = () => g.__st.state;
        useStore.setState = (p) => { g.__st.state = { ...g.__st.state, ...(typeof p === 'function' ? p(g.__st.state) : p) }; g.__st.subs.forEach(f => f()); };
        export const themeKeyOf = () => 'light';
        export const isDarkTheme = () => false;`,
    'Markdown': `import { createElement } from 'react'; export default function Markdown({ content }) { return createElement('span', null, content); }`,
    'codeLanguages': `import { createElement } from 'react'; export const highlightLanguage = (l) => l; export default function SyntaxHighlighter({ children }) { return createElement('pre', null, children); }`,
    'ReportItem': `import { createElement, Fragment } from 'react';
        export default function ReportItem() { return null; } export const reportedLine = () => "";
        export const FLAG_FLOAT = ""; export const FLAG_FLOAT_SM = ""; export const FLAG_FLOAT_XS = ""; export const FLAG_IN_ROW = "";
        export function ReportScope({ children }) { return createElement(Fragment, null, children); }
        export function ReportLink() { return null; }`,
    'itemReportStore': `const state = { byRef: {}, load() { return Promise.resolve(); }, setReport() { } };
        export const useItemReports = Object.assign((sel) => sel(state), { getState: () => state });`,
};
const cacheDir = join(repo, 'node_modules', '.cache');
mkdirSync(cacheDir, { recursive: true });
const outDir = mkdtempSync(join(cacheDir, 'connection-line-gates-'));
const out = join(outDir, 'bundle.cjs');
const exportsOf = [
    `export { api } from ${spec('api.ts')};`,
    `export { gradeAnswer } from ${spec('utils/grading.ts')};`,
    `export { default as InlineQuestion } from ${spec('components/feed/InlineQuestion.tsx')};`,
    `export { default as MasteryGateModal } from ${spec('components/MasteryGateModal.tsx')};`,
    `export { default as DrillPlayer } from ${spec('components/drills/DrillPlayer.tsx')};`,
    has('components/ConnectionLine.tsx') ? `export { ConnectionLine } from ${spec('components/ConnectionLine.tsx')};` : '',
    has('utils/serverReach.ts') ? `export * as reach from ${spec('utils/serverReach.ts')};` : '',
    has('offline/answersSent.ts') ? `export { onAnswersSent } from ${spec('offline/answersSent.ts')};` : '',
    has('offline/checks.ts') ? `export { useCheckSaid } from ${spec('offline/checks.ts')};` : '',
    has('offline/answerStore.ts') ? `export { forgetAnswer, onFirstSend, writeAnswer } from ${spec('offline/answerStore.ts')};` : '',
    has('offline/answerSender.ts') ? `export { sendNow, sendWaiting } from ${spec('offline/answerSender.ts')};` : '',
].join('\n');
await esbuild.build({
    stdin: { contents: exportsOf, resolveDir: ROOT, loader: 'tsx' },
    bundle: true, format: 'cjs', platform: 'node', outfile: out,
    jsx: 'automatic', loader: { '.css': 'empty', '.svg': 'dataurl' },
    packages: 'external',
    define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
    logLevel: 'silent',
    plugins: [{
        name: 'stubs',
        setup(b) {
            b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
            b.onResolve({ filter: /^(\.\.?\/)+store$/ }, () => ({ path: 'store', namespace: 'stub' }));
            b.onResolve({ filter: /^(\.\.?\/)+i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
            b.onResolve({ filter: /^\.\.?\/(\.\.\/)*(Markdown|MathText)$/ }, () => ({ path: 'Markdown', namespace: 'stub' }));
            b.onResolve({ filter: /^\.\.?\/(\.\.\/)*codeLanguages$/ }, () => ({ path: 'codeLanguages', namespace: 'stub' }));
            b.onResolve({ filter: /\/ui\/ReportItem$/ }, () => ({ path: 'ReportItem', namespace: 'stub' }));
            b.onResolve({ filter: /\/utils\/itemReportStore$/ }, () => ({ path: 'itemReportStore', namespace: 'stub' }));
            b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({ contents: stubs[args.path], loader: 'js', resolveDir: repo }));
        },
    }],
});
const React = require('react');
const { createRoot } = require('react-dom/client');
const M = require(out);
const h = React.createElement;
const act = (fn) => React.act(fn);
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)));
const settle = () => wait(60);
const finishLater = async () => { act(() => { for (const [timer, run] of [...later]) { realClearTimeout(timer); run(); } }); await settle(); };
/** Back to "the server is there" between cases: the line from one case must not carry into the next. */
const fresh = () => act(() => { M.reach?.resetServerReach?.(); reset('up'); });

const buttons = (host, label) => [...host.querySelectorAll('button')].filter(b => b.textContent.trim() === label || b.getAttribute('aria-label') === label);
const anyButton = (host, ...labels) => labels.map(l => buttons(host, l)[0]).find(Boolean) ?? null;
function typeInto(el, value) {
    const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new window.Event('input', { bubbles: true }));
}
function mount(el) {
    const host = document.createElement('div'); document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(el));
    return { host, done: () => { act(() => root.unmount()); host.remove(); } };
}

// Our own words for the states, kept apart from the app's: a red verdict, and
// a sentence that says the answer could not be checked for want of the
// computer.
const RED_VERDICT = /Not quite|Not marked/;
const UNCHECKED = /can'?t be checked|wasn'?t checked|weren'?t checked|not checked yet/i;
const LINE = /can'?t reach .*computer/i;

// The answer from the report that started this: right, in other words than
// the key (the key itself says "jij" is allowed too).
const OPEN_Q = {
    type: 'short_answer',
    question: 'Translate into Dutch: "After the lesson you cycle home."',
    correct_answer: 'Na de les fiets je naar huis (jij is ook goed).',
    explanation: 'Inversion after a fronted time phrase.',
};
const RIGHT = 'Na de les fiets jij naar huis';

const NO_ANSWER = [
    ['Chrome: fetch rejected', 'chrome'],
    ['Safari: fetch rejected', 'safari'],
    ['a proxy in front answers 502 in plain text', 'proxy'],
];

// ---------------------------------------------------------------------------
console.log('--- the grader: no answer from the computer, no verdict ---');
for (const [label, mode] of NO_ANSWER) {
    fresh();
    reset(mode);
    const outcome = await M.gradeAnswer(OPEN_Q, RIGHT).then(r => ({ verdict: r }), e => ({ error: e }));
    check(`${label}: a right answer in other words gets no verdict at all`, !outcome.verdict,
        outcome.verdict ? `returned ${JSON.stringify({ correct: outcome.verdict.correct, gradedBy: outcome.verdict.gradedBy })}` : '');
}
{
    fresh();
    reset('up', { '/api/ai/check-answer': () => json({ correct: true, explanation: 'Fine.' }) });
    const r = await M.gradeAnswer(OPEN_Q, RIGHT).catch(e => ({ error: String(e) }));
    check('control: the server answers, its verdict stands', r.correct === true && r.gradedBy === 'ai', JSON.stringify(r));
}
{
    // The server is there and says its model failed: that is an answer, not a
    // lost computer (the server's own no-model path is not this suite's).
    fresh();
    reset('up', { '/api/ai/check-answer': () => json({ error: 'The model provider failed' }, 502) });
    const r = await M.gradeAnswer(OPEN_Q, RIGHT).then(v => ({ verdict: v }), e => ({ error: e }));
    check('control: an AI provider failure (the server answering 502 JSON) still grades as before', !!r.verdict, String(r.error ?? ''));
}
{
    // Our own timeout: the probe decides between a slow server and a lost one.
    fresh();
    reset('chrome', { '/api/ai/check-answer': hang });
    const lost = await act(() => M.gradeAnswer(OPEN_Q, RIGHT).then(v => ({ verdict: v }), e => ({ error: e })));
    check('the check timed out and the probe gets no answer either: no verdict', !lost.verdict,
        lost.verdict ? `returned ${JSON.stringify({ correct: lost.verdict.correct, gradedBy: lost.verdict.gradedBy })}` : '');
    fresh();
    reset('up', { '/api/ai/check-answer': hang });
    await act(() => M.gradeAnswer(OPEN_Q, RIGHT).catch(() => { }));
    check('control: the check timed out but the server answers the probe: the computer is not called gone',
        !M.reach?.serverDown?.() && net.log.includes('/api/build'), net.log.join(' '));
    // The checker never answered, so there is no verdict either: a letter
    // compare in its place marks a right answer in other words wrong.
    fresh();
    reset('up', { '/api/ai/check-answer': hang });
    const slow = await act(() => M.gradeAnswer(OPEN_Q, RIGHT).then(v => ({ verdict: v }), e => ({ error: e })));
    check('the check timed out on a computer that is there: still no verdict, told as slow, not as a lost computer',
        !slow.verdict && slow.error?.slowCheck === true && !slow.error?.unreached,
        slow.verdict ? `returned ${JSON.stringify({ correct: slow.verdict.correct, gradedBy: slow.verdict.gradedBy })}` : '');
    // The probe fails, but another request was answered while it was out.
    fresh();
    reset('up', {
        '/api/ai/check-answer': hang,
        '/api/build': async () => { await M.api.getProjects().catch(() => { }); throw new TypeError('Failed to fetch'); },
    });
    const crossed = await act(() => M.gradeAnswer(OPEN_Q, RIGHT).then(v => ({ verdict: v }), e => ({ error: e })));
    check('the check timed out and an answer came in while the probe was out: no verdict, no line',
        !crossed.verdict && crossed.error?.slowCheck === true && !M.reach?.serverDown?.(),
        crossed.verdict ? `returned ${JSON.stringify({ correct: crossed.verdict.correct, gradedBy: crossed.verdict.gradedBy })}` : '');
    // The headers came, the body did not: the same as a check that timed out.
    fresh();
    reset('up', { '/api/ai/check-answer': stall });
    const stalled = await act(() => M.gradeAnswer(OPEN_Q, RIGHT).then(v => ({ verdict: v }), e => ({ error: e })));
    check('the checker\'s answer started but its body never finished: no verdict, told as slow',
        !stalled.verdict && stalled.error?.slowCheck === true,
        stalled.verdict ? `returned ${JSON.stringify({ correct: stalled.verdict.correct, gradedBy: stalled.verdict.gradedBy })}` : String(stalled.error));
    fresh();
    reset('chrome', { '/api/ai/check-answer': dropped });
    const cut = await act(() => M.gradeAnswer(OPEN_Q, RIGHT).then(v => ({ verdict: v }), e => ({ error: e })));
    check('the connection dropped mid-answer: no verdict, told as no answer from the computer',
        !cut.verdict && M.reach?.isUnreached?.(cut.error) === true,
        cut.verdict ? `returned ${JSON.stringify({ correct: cut.verdict.correct, gradedBy: cut.verdict.gradedBy })}` : String(cut.error));
    // A 200 whose JSON ends early and whose connection then closes cleanly:
    // the verdict never came whole, so no letter compare stands in for it.
    fresh();
    reset('up', { '/api/ai/check-answer': () => new Response('{"correct": tr', { status: 200, headers: { 'Content-Type': 'application/json' } }) });
    const short = await act(() => M.gradeAnswer(OPEN_Q, RIGHT).then(v => ({ verdict: v }), e => ({ error: e })));
    check('the checker\'s answer came back cut short: no verdict, told as no answer from the computer',
        !short.verdict && M.reach?.isUnreached?.(short.error) === true,
        short.verdict ? `returned ${JSON.stringify({ correct: short.verdict.correct, gradedBy: short.verdict.gradedBy })}` : String(short.error));
}
if (M.reach) {
    // A probe sent before a reset publishes nothing after it.
    fresh();
    let release = () => { };
    reset('up', { '/api/build': () => new Promise((_, rej) => { release = () => rej(new TypeError('Failed to fetch')); }) });
    let heard = 0;
    const off = M.reach.onServerReachChange(() => { heard++; });
    const out = M.reach.confirmUnreachable();
    await act(async () => { await new Promise(r => setTimeout(r, 10)); });
    act(() => { M.reach.resetServerReach(); });
    heard = 0;
    release();
    await act(async () => { await out; await new Promise(r => setTimeout(r, 10)); });
    check('a probe still out at a reset raises nothing after it', !M.reach.serverDown() && heard === 0,
        `down=${M.reach.serverDown()} heard=${heard}`);
    off();
}

// ---------------------------------------------------------------------------
console.log('--- the line: one sentence on every screen while the computer is gone ---');
if (!M.ConnectionLine || !M.reach) {
    check('a no-connection line exists (src/components/ConnectionLine.tsx, src/utils/serverReach.ts)', false, `not in ${ROOT}`);
} else {
    const lineCount = (host) => [...host.querySelectorAll('p')].filter(p => LINE.test(p.textContent)).length;
    const page = mount(h(M.ConnectionLine));
    // The probe a lost request starts runs on after the request: the wait keeps it inside act().
    const call = () => act(async () => { await M.api.getProjects().catch(() => { }); await new Promise(r => setTimeout(r, 30)); });

    fresh();
    await call(); await settle();
    check('the server answers: no line', lineCount(page.host) === 0, page.host.textContent);

    fresh();
    reset('up', { '/api/projects': () => { throw new TypeError('Failed to fetch'); } });
    await call(); await settle();
    check('one request lost, the server answers the probe: no line (a blip is not an outage)', lineCount(page.host) === 0, page.host.textContent);

    fresh();
    reset('up', { '/api/projects': () => json({ error: 'The model provider failed' }, 502) });
    await call(); await settle();
    check('an AI provider failure (502 JSON from the server): no line, no probe sent',
        lineCount(page.host) === 0 && !net.log.includes('/api/build'), `${page.host.textContent} | ${net.log.join(' ')}`);

    for (const [label, mode] of NO_ANSWER) {
        fresh();
        reset(mode);
        for (let i = 0; i < 5; i++) await call();
        await settle();
        check(`${label}, five requests: the line is up, once`, lineCount(page.host) === 1, `${lineCount(page.host)} lines: ${page.host.textContent}`);
    }

    reset('up');
    await call(); await settle();
    check('any request answered again: the line goes', lineCount(page.host) === 0, page.host.textContent);

    fresh();
    held.on = true; held.timers = [];
    reset('chrome');
    await call(); await settle();
    const up = lineCount(page.host) === 1;
    // The probe's own 8 s limit is held too, harmlessly: every probe here is answered or refused at once.
    const retries = held.timers.filter(r => r.ms !== 8000);
    reset('up');
    await act(async () => { retries[0]?.fn(); await new Promise(r => setTimeout(r, 30)); });
    await settle();
    held.on = false;
    check('the computer comes back with nothing else asked: the line goes by itself on the first retry, 2 s after it went up',
        up && retries.length === 1 && retries[0].ms === 2000 && lineCount(page.host) === 0,
        `up before: ${up}; retry waits ${retries.map(r => r.ms).join(', ') || 'none'}; after: ${page.host.textContent}`);

    // A request the app itself cancels (the learner closed what asked) is no sign of anything.
    fresh();
    reset('chrome', { '/api/ai/conversations': hang });
    {
        const ac = new AbortController();
        await act(async () => {
            const p = M.api.searchConversations('x', ac.signal).catch(() => { });
            await new Promise(r => setTimeout(r, 10));
            ac.abort();
            await p;
            await new Promise(r => setTimeout(r, 30));
        });
        await settle();
        check('a request cancelled by the app: no probe, no line', lineCount(page.host) === 0 && !net.log.includes('/api/build'),
            `${page.host.textContent} | ${net.log.join(' ')}`);
    }

    // A probe sent before another request was answered says nothing about now.
    fresh();
    {
        let release = () => { };
        reset('up', {
            '/api/projects': () => { throw new TypeError('Failed to fetch'); },
            '/api/build': () => new Promise((_, rej) => { release = () => rej(new TypeError('Failed to fetch')); }),
        });
        await call();
        net.routes = { '/api/build': net.routes['/api/build'] };
        await call();
        await act(async () => { release(); await new Promise(r => setTimeout(r, 30)); });
        await settle();
        check('a probe that fails after a newer request was answered raises no line', lineCount(page.host) === 0, page.host.textContent);
    }
    // ...but a request that fails AFTER that answer is news: it needs a probe
    // of its own, or the line stays hidden while the computer is gone.
    fresh();
    {
        let release = () => { };
        const failing = () => { throw new TypeError('Failed to fetch'); };
        const probe = () => new Promise((_, rej) => { release = () => rej(new TypeError('Failed to fetch')); });
        reset('up', { '/api/projects': failing, '/api/build': probe });
        await call();
        net.routes = { '/api/build': probe };
        await call();
        net.routes = { '/api/build': probe, '/api/projects': failing };
        await call();
        // From here the computer is gone for everything, the next probe included.
        net.mode = 'chrome'; net.routes = {};
        await act(async () => { release(); await new Promise(r => setTimeout(r, 30)); });
        await settle();
        check('a failure after an answer that crossed the probe gets a probe of its own: the line goes up', lineCount(page.host) === 1,
            `${page.host.textContent || 'no line'} | ${net.log.join(' ')}`);
    }
    // The way there went silent with a probe on it, which is never answered:
    // the browser says it is online again, and the computer is asked anew.
    fresh();
    {
        let probes = 0;
        reset('up', { '/api/build': () => (++probes === 1 ? new Promise(() => { }) : json({ build: 'x' })) });
        act(() => { void M.reach.confirmUnreachable(); M.reach.noteSilence?.(); });
        const up = M.reach.serverDown();
        await act(async () => { window.dispatchEvent(new window.Event('online')); });
        await wait(2_300);
        check('back after a silence: a probe that hangs is not waited for', up && probes === 2 && !M.reach.serverDown() && lineCount(page.host) === 0,
            `line up before=${up} probes=${probes} down=${M.reach.serverDown()}`);
    }
    page.done();

    // With a course on this device the same silence is a way to study, and no
    // trouble. Both are in localStorage as the app writes them, and a page that
    // is opened with them there is a copy of the bundle of its own.
    if (!M.writeAnswer) check('the answers that wait can be asked for (src/offline/answerStore.ts)', false, `not in ${ROOT}`);
    else {
        const COURSE = { uuid: 'u-1', id: 1, name: 'Kept', tag: 't', size: 1000 };
        let seq = 0;
        const answer = (id, kind, more = {}) => ({ id, seq: ++seq, kind, method: 'POST', path: `/x/${id}`, body: {}, subject: id, ...more });
        /** A mastery check of so many marked questions, and so many that were left out of its score. */
        const checkOf = (id, marked, out = 0) => answer(id, 'check', { body: { review: Array(marked).fill({}), ...(out ? { unscored: Array(out).fill({}) } : {}) } });
        const NOT_COUNTED = [answer('q', 'pre-questions'), answer('s', 'study-time'), answer('b', 'undo'), answer('l', 'feed', { body: { kind: 'lesson' } }), answer('r', 'rating', { refused: 'Not that card.' })];
        // They share one window and one storage: a page that is left open would go
        // on sending what a later one keeps, each once more. So it is closed, its
        // listeners and its timers with it, before the next is opened, and the
        // last one when this is over.
        const heard = [];
        const code = readFileSync(out, 'utf8');
        let page = null;
        const own = [window, document].map(t => [t, t.addEventListener]);
        for (const [t, add] of own) t.addEventListener = (...a) => { heard.push([t, a]); return add.apply(t, a); };
        const closePage = () => {
            for (const [t, a] of heard.splice(0)) t.removeEventListener(...a);
            window.localStorage.clear();
            page?.exports.reach.resetServerReach();
            if (page) page.open = false;
            page = null;
        };
        const opened = ({ courses = [COURSE], closed = '', answers = [] }) => {
            closePage();
            if (courses.length) window.localStorage.setItem('terramentor.courses', JSON.stringify(courses));
            if (closed) window.localStorage.setItem('terramentor.coursesClosed', closed);
            for (const a of answers) window.localStorage.setItem(`terramentor.answer.${a.id}`, JSON.stringify(a));
            const mine = page = { open: true, exports: {} };
            const later = (fn, ms, ...rest) => setTimeout(() => { if (mine.open) fn(...rest); }, ms);
            new Function('module', 'exports', 'require', 'setTimeout', code)(mine, mine.exports, require, later);
            return mine.exports;
        };
        const lineOf = async (P, mode = 'chrome') => {
            reset(mode);
            const p = mount(h(P.ConnectionLine));
            await act(async () => { await P.api.getProjects().catch(() => { }); await new Promise(r => setTimeout(r, 30)); });
            await settle();
            const read = () => ({ says: p.host.textContent.trim(), aloud: p.host.querySelector('[role="status"]')?.getAttribute('aria-live'), warns: /amber|warning/.test(p.host.querySelector('svg')?.getAttribute('class') ?? '') });
            return { ...p, read };
        };
        const told = (got, want) => JSON.stringify(got) === JSON.stringify(want);
        /** What the page's one announcer (utils/a11y.ts) has been given to read out since the last look. */
        const readOut = async () => { await wait(150); const all = [...document.querySelectorAll('[data-announcer]')].map(e => e.textContent).filter(Boolean); document.querySelectorAll('[data-announcer]').forEach(e => { e.textContent = ''; }); return all; };

        fresh();
        {
            const P = opened({ answers: NOT_COUNTED });
            await readOut();
            const p = await lineOf(P);
            check('a course is here: it can be studied, in no warning colour',
                told(p.read(), { says: 'Offline. Downloaded courses still work.', aloud: 'off', warns: false }), JSON.stringify(p.read()));
            const first = await readOut();
            check('…read out once', told(first, ['Offline. Downloaded courses still work.']), JSON.stringify(first));
            await act(async () => { await P.writeAnswer(answer('one', 'feed')); await P.writeAnswer(answer('two', 'rating')); });
            check('…how many answers wait, for the eye alone: what a learner would not call an answer is not counted',
                told(p.read(), { says: 'Offline. 2 answers will be sent when your computer can be reached.', aloud: 'off', warns: false }), JSON.stringify(p.read()));
            await act(async () => { await P.forgetAnswer('two'); });
            check('…and one less when one is taken back', /^Offline\. 1 answers? /.test(p.read().says), JSON.stringify(p.read()));
            const says = async (...given) => { await act(async () => { for (const a of given) await P.writeAnswer(a); }); return p.read().says; };
            const eight = await says(checkOf('eight', 6, 2));
            check('…a mastery check is as many as the questions answered in it, those left out of its score too', /^Offline\. 9 answers /.test(eight), eight);
            const drill = await says(answer('round', 'drill', { body: { score: 3, total: 5 } }));
            check('…and a drill as many as its round had', /^Offline\. 14 answers /.test(drill), drill);
            const old = await says(answer('bare', 'check'), answer('bare-2', 'drill'), answer('none', 'drill', { body: { total: 0 } }));
            check('…one kept without a list or a number of them is an answer still', /^Offline\. 17 answers /.test(old), old);
            const since = await readOut();
            check('…and nothing more is read out', told(since, []), JSON.stringify(since));
            // A drill, the card review and the assistant lie over the page with a line of their own.
            for (let i = 0; i < 2; i++) { const over = mount(h(P.ConnectionLine)); await settle(); over.done(); }
            const over = mount(h(P.ConnectionLine));
            await settle();
            const again = await readOut();
            check('…nor when a screen with a line of its own opens over the page', over.host.textContent.startsWith('Offline.') && told(again, []), JSON.stringify([over.host.textContent, again]));
            await act(async () => { reset('up'); await P.api.getProjects(); });
            await readOut();
            await act(async () => { reset('chrome'); await P.api.getProjects().catch(() => { }); await new Promise(r => setTimeout(r, 30)); });
            await settle();
            const next = await readOut();
            check('…the computer back, and gone again: read out once more, whatever lies over the page', next.length === 1 && next[0].startsWith('Offline.'), JSON.stringify(next));
            over.done();
            p.done();
        }
        {
            const P = opened({ answers: [answer('one', 'feed'), answer('two', 'rating')] });
            await readOut();
            const p = await lineOf(P);
            const first = await readOut();
            check('answers wait already as the computer goes: that it is gone is read out all the same', told(first, ['Offline. 2 answers will be sent when your computer can be reached.']), JSON.stringify([first, p.read()]));
            p.done();
        }
        for (const [label, how] of [['no course is here', { courses: [] }], ['signed out here, so the courses are shut', { closed: '3 shut' }]]) {
            const p = await lineOf(opened({ ...how, answers: [answer('one', 'feed')] }));
            check(`${label}: the line says what to do, as before`, LINE.test(p.read().says) && !/Offline|answer/.test(p.read().says) && p.read().warns && p.read().aloud === 'polite', JSON.stringify(p.read()));
            p.done();
        }

        // One word when they are with the computer.
        if (!M.onAnswersSent) check('what waited is said to be sent (src/offline/answersSent.ts)', false, `not in ${ROOT}`);
        else {
            const sent = async (P) => { const counts = []; P.onAnswersSent(n => counts.push(n)); await settle(); return counts; };
            const away = (P) => act(async () => { reset('chrome'); await P.api.getProjects().catch(() => { }); await new Promise(r => setTimeout(r, 30)); });
            const back = (P) => act(async () => { reset('up'); await P.api.getProjects(); await new Promise(r => setTimeout(r, 10)); });
            // The computer takes these, and no others until it is asked to.
            const gone = (P, ...ids) => act(async () => {
                for (const id of ids) net.routes[`/api/x/${id}`] = () => json({});
                P.sendNow();
                await P.sendWaiting();
                await new Promise(r => setTimeout(r, 10));
            });
            const undone = (P, ...ids) => act(async () => { for (const id of ids) await P.forgetAnswer(id); });
            {
                const P = opened({}), counts = await sent(P);
                await away(P);
                await act(async () => { for (const [id, kind] of [['a', 'feed'], ['b', 'rating'], ['t', 'study-time']]) await P.writeAnswer(answer(id, kind)); await P.writeAnswer(checkOf('c', 7, 1)); });
                await back(P);
                await gone(P, 'a', 'b');
                check('two of three are sent: nothing is said yet', P.reach.serverDown() === false && told(counts, []), JSON.stringify(counts));
                await gone(P, 'c');
                check('…the last of them, a check of eight: said once, with all ten', told(counts, [10]), JSON.stringify(counts));
                await gone(P, 't');
                await act(async () => { await P.writeAnswer(answer('d', 'feed')); });
                await gone(P, 'd');
                check('…and not again for one given and sent with the computer there', told(counts, [10]), JSON.stringify(counts));
            }
            {
                // The dialog of a check says of itself that it is saved, and a message lay over its title and its way out.
                const P = opened({}), counts = await sent(P);
                await away(P);
                await act(async () => { await P.writeAnswer(answer('w', 'rating')); await P.writeAnswer(checkOf('x', 8)); });
                const Dialog = () => { P.useCheckSaid('x'); return null; };
                const dialog = mount(h(Dialog));
                await back(P);
                await gone(P, 'w', 'x');
                check('while the result of a check is on the screen, nothing is said over it', told(counts, []), JSON.stringify(counts));
                dialog.done();
                await away(P);
                await back(P);
                check('…nor later, when it is closed', told(counts, []), JSON.stringify(counts));
                await away(P);
                await act(async () => { await P.writeAnswer(answer('y', 'rating')); });
                await back(P);
                await gone(P, 'y');
                check('…and those that wait after that are said on their own', told(counts, [1]), JSON.stringify(counts));
            }
            {
                const P = opened({}), counts = await sent(P);
                await away(P);
                await act(async () => { await P.writeAnswer(answer('h', 'check')); });
                await back(P);
                await gone(P, 'h');
                check('a mastery check alone: what it came to is said, and this is not', told(counts, []), JSON.stringify(counts));
                await away(P);
                await act(async () => { await P.writeAnswer(answer('i', 'feed')); });
                await back(P);
                await gone(P, 'i');
                check('…nor is it counted in later', told(counts, [1]), JSON.stringify(counts));
                await away(P);
                await act(async () => { await P.writeAnswer(answer('j', 'check')); });
                await back(P);
                await gone(P, 'j');
                check('…nor is one said that follows other answers', told(counts, [1]), JSON.stringify(counts));
            }
            {
                const P = opened({}), counts = await sent(P);
                await away(P);
                const e = answer('e', 'feed'), f = answer('f', 'rating');
                await act(async () => { await P.writeAnswer(e); await P.writeAnswer(f); });
                await back(P);
                await gone(P, 'e');
                await away(P);
                await back(P);
                await act(async () => { await P.writeAnswer({ ...f, refused: 'Not that card.' }); });
                check('one of two sent, the other refused, the connection lost between: the one that is there is said', told(counts, [1]), JSON.stringify(counts));
            }
            {
                const P = opened({}), counts = await sent(P);
                await away(P);
                await act(async () => { await P.writeAnswer(answer('k', 'rating')); });
                await back(P);
                await away(P);
                await undone(P, 'k');
                check('taken back with the connection lost again: it was not sent, and nothing says so', told(counts, []), JSON.stringify(counts));
            }
            {
                const P = opened({}), counts = await sent(P);
                await away(P);
                await act(async () => { for (const id of ['m', 'n', 'o']) await P.writeAnswer(answer(id, 'rating')); });
                await back(P);
                await undone(P, 'm');
                check('one of three taken back, with the computer there and unable to save yet: nothing is said', told(counts, []), JSON.stringify(counts));
                await gone(P, 'n');
                await undone(P, 'o');
                check('…nor counted with the one that was sent', told(counts, [1]), JSON.stringify(counts));
            }
            {
                const P = opened({}), counts = await sent(P);
                await away(P);
                await act(async () => { for (const id of ['u', 'v']) await P.writeAnswer(answer(id, 'rating')); });
                await back(P);
                await gone(P, 'u');
                await away(P);
                await undone(P, 'v');
                check('one sent, the other taken back with the connection lost again: nothing is said without the computer', told(counts, []), JSON.stringify(counts));
                await back(P);
                check('…and the one that was sent is said once it is back', told(counts, [1]), JSON.stringify(counts));
            }
            {
                const P = opened({ courses: [] }), counts = await sent(P);
                await away(P);
                await act(async () => { await P.writeAnswer(answer('g', 'feed')); });
                await back(P);
                await gone(P, 'g');
                check('no course here: its own card says it, nothing more', told(counts, []), JSON.stringify(counts));
            }
            {
                const P = opened({ courses: [], answers: [answer('h', 'feed'), answer('i', 'rating')] }), counts = await sent(P);
                await gone(P, 'h', 'i');
                check('from before this page was opened: said, since no card of it does', told(counts, [2]), JSON.stringify(counts));
            }
        }
        closePage();
        for (const [t, add] of own) t.addEventListener = add;
        // The first page read what those kept, and meant to send it.
        await finishLater();
    }

    // The exam in focus mode hides the header, which is what keeps the page
    // clear of a phone's notch and clock: the line, then the top of the
    // screen, keeps clear of them itself.
    fresh();
    reset('chrome');
    {
        const topPad = async (atTop) => {
            const p = mount(h(M.ConnectionLine, { atTop }));
            await act(async () => { await M.api.getProjects().catch(() => { }); await new Promise(r => setTimeout(r, 30)); });
            const cls = p.host.querySelector('[data-connection-line]')?.className ?? '';
            p.done();
            return cls;
        };
        const atTop = await topPad(true);
        const under = await topPad(false);
        check('at the top of the screen (exam focus) the line keeps clear of the notch; under the header it does not',
            /\bsafe-pt-\d/.test(atTop) && !/\bpy-/.test(atTop) && !/\bsafe-pt-/.test(under), `atTop: "${atTop}" | under the header: "${under}"`);
    }

    // Layout draws it on every screen: no condition around it, and in exam
    // focus it is told it is at the top. Read from the parsed file, so a line
    // moved inside `{!examFocus && ...}` fails however it is written.
    {
        const { parseTsx, forEachChild } = await import('./lib/tsxAst.mjs');
        const { program, textOf } = parseTsx(readFileSync(join(ROOT, 'src/components/Layout.tsx'), 'utf8'), 'Layout.tsx');
        const uses = [];
        const visit = (n) => {
            if (n.type === 'JSXElement' && n.openingElement.name.name === 'ConnectionLine') uses.push(n);
            forEachChild(n, visit);
        };
        visit(program);
        /** The nearest ancestor that makes it conditional, up to the JSX tree's root. */
        const CONDITIONS = new Set(['JSXExpressionContainer', 'ConditionalExpression', 'LogicalExpression']);
        const STOPS = new Set(['ReturnStatement', 'ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration']);
        const condition = (n) => {
            for (let p = n.parent; p; p = p.parent) {
                if (CONDITIONS.has(p.type)) return textOf(p).slice(0, 60);
                if (STOPS.has(p.type)) return null;
            }
            return null;
        };
        const conds = uses.map(condition);
        check('every screen: Layout draws the line once, with no condition around it',
            uses.length === 1 && conds[0] === null, `${uses.length} uses; ${conds.map(c => c ?? 'unconditional').join(' | ')}`);
        const atTopAttr = uses[0]?.openingElement.attributes.find(a => a.type === 'JSXAttribute' && a.name.name === 'atTop');
        // The value itself, not a mention: `atTop={!examFocus}` names it too.
        check('...and in exam focus it is drawn at the top, otherwise under the header', !!atTopAttr && /^\{\s*(!!\s*)?examFocus\s*\}$/.test(atTopAttr.value ? textOf(atTopAttr.value) : ''),
            atTopAttr ? textOf(atTopAttr) : 'no atTop on <ConnectionLine>');
        // ...and while it shows there, the exam under it drops its own inset
        // (ExamFrame's bar pads by --safe-top), or a notch-high band is left
        // empty between them. Followed through one `const` if the condition
        // is named.
        let main = null;
        const findMain = (n) => { if (!main && n.type === 'JSXElement' && n.openingElement.name.name === 'main') main = n; forEachChild(n, findMain); };
        findMain(program);
        const styleAttr = main?.openingElement.attributes.find(a => a.type === 'JSXAttribute' && a.name.name === 'style');
        const styleText = styleAttr?.value ? textOf(styleAttr.value) : '';
        const decls = {};
        const collect = (n) => { if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init) decls[n.id.name] = textOf(n.init); forEachChild(n, collect); };
        collect(program);
        const expand = (s) => s.replace(/\b[A-Za-z_]\w*\b/g, (w) => (decls[w] && !/^use\w*\(/.test(decls[w]) ? `(${decls[w]})` : w));
        const downName = Object.keys(decls).find(k => /^useServerDown\(\)$/.test(decls[k]));
        // The condition is run for all four states, so a flipped flag
        // (`examFocus && !down`) fails though it names both.
        const styleExpr = styleAttr?.value?.expression;
        const test = styleExpr?.type === 'ConditionalExpression' ? expand(textOf(styleExpr.test)) : null;
        const zeroWhen = (focus, gone) => {
            try { return !!new Function('examFocus', downName, `return (${test});`)(focus, gone); } catch { return null; }
        };
        const table = test && downName ? [[true, true], [true, false], [false, true], [false, false]].map(([f, g]) => zeroWhen(f, g)) : [];
        const ZERO = /--safe-top['"]?\s*:\s*['"]0(px)?['"]/;
        check('...and the exam under it drops its own top inset only while the line shows there',
            !!test && ZERO.test(textOf(styleExpr.consequent)) && !/--safe-top/.test(textOf(styleExpr.alternate))
                && JSON.stringify(table) === '[true,false,false,false]',
            `<main style>: ${styleText || 'none'}; zero inset for [focus+gone, focus, gone, neither]: ${JSON.stringify(table)}`);
    }
}

// ---------------------------------------------------------------------------
console.log('--- the feed question card ---');
/** The card as the feed holds it: the verdict it hands up comes back down as `graded`. */
function FeedCard({ onGraded }) {
    const [graded, setGraded] = React.useState(null);
    return h(M.InlineQuestion, { question: OPEN_Q, nodeId: 5, graded, onGraded: (r) => { onGraded(r); setGraded(r); } });
}
async function feedCard({ mode, routes = {} }) {
    fresh();
    const graded = [];
    const card = mount(h(FeedCard, { onGraded: (r) => graded.push(r) }));
    await settle();
    const box = card.host.querySelector('textarea');
    act(() => typeInto(box, RIGHT));
    reset(mode, routes);
    await act(async () => { buttons(card.host, 'Check answer')[0]?.click(); });
    await settle();
    return { ...card, graded, box };
}
for (const [label, mode] of NO_ANSWER) {
    const c = await feedCard({ mode });
    const text = c.host.textContent;
    check(`${label}: no verdict is handed up to be recorded`, c.graded.length === 0, JSON.stringify(c.graded.map(g => ({ correct: g.correct, gradedBy: g.gradedBy }))));
    check(`${label}: no red verdict on screen`, !RED_VERDICT.test(text), text.slice(0, 200));
    check(`${label}: it says the answer could not be checked`, UNCHECKED.test(text), text.slice(0, 200));
    const box = c.host.querySelector('textarea');
    check(`${label}: the typed answer is still there to send again`, box?.value === RIGHT, box ? JSON.stringify(box.value) : 'no answer box');
    c.done();
}
{
    // A lost request while the server answers the probe: Try again, and it is checked.
    const c = await feedCard({ mode: 'up', routes: { '/api/ai/check-answer': () => { throw new TypeError('Failed to fetch'); } } });
    const again = buttons(c.host, 'Try again')[0];
    check('a lost check offers to try again, enabled', !!again && !again.disabled,
        again ? `disabled=${again.disabled}` : `no Try again: ${[...c.host.querySelectorAll('button')].map(b => b.textContent.trim()).join(' | ')}`);
    reset('up', { '/api/ai/check-answer': () => json({ correct: true, explanation: 'Fine.' }) });
    await act(async () => { again?.click(); });
    await settle();
    check('...and trying again with the computer there gives the verdict', c.graded.length === 1 && c.graded[0].correct === true,
        JSON.stringify(c.graded.map(g => g.correct)));
    c.done();
}
{
    // The check timed out with the computer there: no verdict, and the note
    // says it took too long rather than that the computer is gone.
    const c = await feedCard({ mode: 'up', routes: { '/api/ai/check-answer': hang } });
    const text = c.host.textContent;
    check('a feed check that timed out on a computer that is there: no verdict', c.graded.length === 0 && !RED_VERDICT.test(text),
        `${JSON.stringify(c.graded.map(g => g.correct))} ${text.slice(0, 200)}`);
    check('...the note says it took too long, and offers Try again', /took too long/.test(text) && !/reach your computer/.test(text) && buttons(c.host, 'Try again').length === 1,
        text.slice(0, 200));
    c.done();
}
if (M.reach) {
    // The line is up: the check is greyed out where it sits, under the reason, before any press.
    fresh();
    reset('chrome');
    await act(() => M.api.getProjects().catch(() => { }));
    await settle();
    const card = mount(h(FeedCard, { onGraded: () => { } }));
    await settle();
    act(() => typeInto(card.host.querySelector('textarea'), RIGHT));
    const btn = anyButton(card.host, 'Check answer', 'Try again');
    check('computer known gone: Check is greyed out, the reason beside it', !!btn?.disabled && UNCHECKED.test(card.host.textContent),
        `disabled=${btn?.disabled}; ${card.host.textContent.slice(0, 200)}`);
    // A code question the runner grades in the browser still needs the
    // computer: the runner's page (`/runner.html`) is served by it and never
    // cached. Its editor is not a plain box here, so the sign read is the
    // reason line, shown only when the check is greyed out.
    {
        const code = { type: 'code', language: 'javascript', question: 'Write add(a, b).', correct_answer: 'function add(a, b) { return a + b; }',
            tests: [{ call: 'add(1, 2)' }, { call: 'add(2, 3)' }, { call: 'add(0, 0)' }] };
        // A starting answer, so Check is pressable on its own merits.
        const typed = { ...code, starter: 'function add(a, b) { return a + b; }' };
        const seen = async (runner) => {
            globalThis.__st.state = { ...globalThis.__st.state, codeRunner: runner };
            const cc = mount(h(M.InlineQuestion, { question: typed, nodeId: 5, graded: null, onGraded() { } }));
            await settle();
            const btn = anyButton(cc.host, 'Check answer');
            const out = { reason: UNCHECKED.test(cc.host.textContent) && /Write add/.test(cc.host.textContent), check: btn ? (btn.disabled ? 'disabled' : 'enabled') : 'missing' };
            cc.done();
            return out;
        };
        const off = await seen(false);
        const on = await seen(true);
        check('control: with the code runner off, a code question is greyed out like any checked answer',
            off.reason && off.check === 'disabled', JSON.stringify(off));
        check('computer known gone: a code question the browser runs is greyed out too (the runner page comes from the computer)',
            on.reason && on.check === 'disabled', JSON.stringify(on));
        globalThis.__st.state = { ...globalThis.__st.state, codeRunner: false };
    }
    reset('up');
    await act(() => M.api.getProjects().catch(() => { }));
    await settle();
    const control = anyButton(card.host, 'Check answer', 'Try again');
    check('...and it comes back by itself when the computer does, the answer kept',
        !!control && !control.disabled && card.host.querySelector('textarea')?.value === RIGHT && !UNCHECKED.test(card.host.textContent),
        card.host.textContent.slice(0, 200));
    card.done();
}

// ---------------------------------------------------------------------------
console.log('--- the mastery check ---');
{
    fresh();
    const mcq = (i) => ({ type: 'multiple_choice', question: `Question ${i}?`, options: ['3', '4', '5', '6'], correct_answer: '4', explanation: 'Two and two.', quizId: 7, index: i, uuid: `c000000${i}-0000-4000-8000-000000000000` });
    const questions = [mcq(0), mcq(1), mcq(2), { ...OPEN_Q, quizId: 7, index: 3, uuid: 'c0000003-0000-4000-8000-000000000000' }];
    const submitted = [];
    const routes = {
        '/api/nodes/3/mastery-check/draw': () => json({ size: 4, bankSize: 4, unverified: 0, minQuestions: 4, status: 'in_progress', questions }),
        '/api/projects/1/mastery/mastery-check': (init) => { submitted.push(JSON.parse(init.body)); return json({ passed: true, pass_threshold: 0.8, completed: true }); },
        // The check of the open answer is lost; everything else, the probe included, answers.
        '/api/ai/check-answer': () => { throw new TypeError('Load failed'); },
    };
    reset('up', routes);
    const m = mount(h(M.MasteryGateModal, { isOpen: true, nodeId: 3, nodeTitle: 'Word order', projectId: 1, onClose() { }, onPassed() { } }));
    await settle();
    for (let i = 0; i < 3; i++) {
        act(() => { buttons(m.host, '4')[0]?.click(); });
        act(() => { buttons(m.host, 'Next')[0]?.click(); });
    }
    const box = m.host.querySelector('textarea');
    if (box) act(() => typeInto(box, RIGHT));
    await act(async () => { buttons(m.host, 'Submit mastery check')[0]?.click(); });
    await settle();
    check('fixture: the check reached its last question with an answer box', !!box);
    check('a lost check of one answer: nothing is submitted with a made-up verdict', submitted.length === 0,
        submitted.map(s => `score ${s.score}/${s.total}`).join(', '));
    check('...no result screen, the reason is said', !/Mastery check passed|Not yet mastered/.test(m.host.textContent) && UNCHECKED.test(m.host.textContent),
        m.host.textContent.slice(0, 300));
    check('...and the typed answer is still there', m.host.querySelector('textarea')?.value === RIGHT);
    check('...and the note says the answers are kept', /answers are still here/i.test(m.host.textContent), m.host.textContent.slice(0, 300));
    // The next press reaches the server, which refuses the save: its error shows,
    // not the earlier note about a computer that is answering again.
    net.routes = {
        ...routes,
        '/api/ai/check-answer': () => json({ correct: true, gradedBy: 'ai' }),
        '/api/projects/1/mastery/mastery-check': () => json({ error: 'Not found' }, 404),
    };
    await act(async () => { buttons(m.host, 'Submit mastery check')[0]?.click(); });
    await settle();
    check('...a later save the server refuses says so, not "not checked", and not in the database\'s words', /weren't saved/.test(m.host.textContent) && !/database/.test(m.host.textContent) && !UNCHECKED.test(m.host.textContent),
        m.host.textContent.slice(0, 300));
    m.done();
}
if (M.reach) {
    // Every answer given, then the computer goes: Submit is greyed out under the reason.
    fresh();
    const mcq = (i) => ({ type: 'multiple_choice', question: `Question ${i}?`, options: ['3', '4', '5', '6'], correct_answer: '4', explanation: 'Two and two.', quizId: 7, index: i, uuid: `d000000${i}-0000-4000-8000-000000000000` });
    const submitted = [];
    reset('up', {
        '/api/nodes/3/mastery-check/draw': () => json({ size: 4, bankSize: 4, unverified: 0, minQuestions: 4, status: 'in_progress', questions: [0, 1, 2, 3].map(mcq) }),
        '/api/projects/1/mastery/mastery-check': (init) => { submitted.push(init.body); return json({ passed: true, pass_threshold: 0.8, completed: true }); },
    });
    const m = mount(h(M.MasteryGateModal, { isOpen: true, nodeId: 3, nodeTitle: 'Word order', projectId: 1, onClose() { }, onPassed() { } }));
    await settle();
    for (let i = 0; i < 4; i++) {
        act(() => { buttons(m.host, '4')[0]?.click(); });
        if (i < 3) act(() => { buttons(m.host, 'Next')[0]?.click(); });
    }
    reset('chrome');
    await act(async () => { await M.api.getProjects().catch(() => { }); await new Promise(r => setTimeout(r, 30)); });
    await settle();
    const submit = buttons(m.host, 'Submit mastery check')[0];
    check('computer known gone: Submit is greyed out, the reason beside it', !!submit?.disabled && UNCHECKED.test(m.host.textContent),
        `disabled=${submit?.disabled}; ${m.host.textContent.slice(0, 300)}`);
    // The answers live in this dialog alone: closing it loses them.
    check('...with what keeps the answers', /Keep this check open, or your answers are lost\./.test(m.host.textContent) && !/answers are still here/.test(m.host.textContent), m.host.textContent.slice(-300));
    check('...and room for a second line of its label', /(^|\s)min-h-10(\s|$)/.test(submit?.className ?? '') && !/(^|\s)h-10(\s|$)/.test(submit?.className ?? ''), submit?.className);
    await act(async () => { submit?.click(); });
    // The outage drops the route that counts saves, so read every request
    // sent since it began (reset('chrome') started a fresh log).
    check('...and nothing is sent', submitted.length === 0 && !net.log.includes('/api/projects/1/mastery/mastery-check'), net.log.join(' '));
    m.done();
}
// A finished check, every answer marked, and the save of it: `route(init, n)`
// is what the server does with the n-th one it gets. The open answer is marked
// right the first time and wrong ever after, so a second marking would show.
const KEPT = /saved on this device/i;
const NOT_SAVED = /were not saved|weren'?t saved/;
async function sitting(id, route) {
    fresh();
    const questions = [0, 1, 2].map(i => ({ type: 'multiple_choice', question: `Question ${i}?`, options: ['3', '4', '5', '6'], correct_answer: '4', explanation: 'Two and two.', quizId: 7, index: i, uuid: `${id}00000${i}-0000-4000-8000-000000000000` }))
        .concat([{ ...OPEN_Q, quizId: 7, index: 3, uuid: `${id}000003-0000-4000-8000-000000000000` }]);
    const s = { sent: [], times: [], checks: 0, left: 0 };
    reset('up', {
        '/api/nodes/3/mastery-check/draw': () => json({ size: 4, bankSize: 4, unverified: 0, minQuestions: 4, status: 'in_progress', questions }),
        '/api/ai/check-answer': () => { s.checks++; return json({ correct: s.checks === 1, explanation: 'Fine.' }); },
        '/api/projects/1/mastery/mastery-check': (init) => { s.sent.push(JSON.parse(init.body)); s.times.push(performance.now()); return route(init, s.sent.length); },
    });
    const routes = net.routes;
    const m = mount(h(M.MasteryGateModal, { isOpen: true, nodeId: 3, nodeTitle: 'Word order', projectId: 1, onClose() { s.left++; }, onPassed() { }, advisory: true, onMarkAnyway() { }, onSkip() { } }));
    await settle();
    for (let i = 0; i < 3; i++) {
        act(() => { buttons(m.host, '4')[0]?.click(); });
        act(() => { buttons(m.host, 'Next')[0]?.click(); });
    }
    const box = m.host.querySelector('textarea');
    if (box) act(() => typeInto(box, RIGHT));
    const submit = async () => { await act(async () => { buttons(m.host, 'Submit mastery check')[0]?.click(); }); await settle(); };
    await submit();
    return {
        s, m, submit,
        text: () => m.host.textContent,
        field: () => m.host.querySelector('textarea'),
        // One draw, one marking, one sitting: every send has the same id, score and answers.
        same: () => s.checks === 1 && new Set(s.sent.map(b => `${b.attemptId} ${b.score}/${b.total} ${JSON.stringify(b.review)}`)).size === 1 && !!s.sent[0].attemptId && s.sent[0].score === 4,
        /** Until it was sent so often: less long than the first pause between two tries. */
        sent: async (n) => { for (let i = 0; i < 90 && s.sent.length < n; i++) await wait(50); return s.sent.length; },
        said: () => `checks=${s.checks} ${s.sent.map(b => `${b.attemptId} ${b.score}/${b.total}`).join(', ')}`,
        goAway: async () => { reset('chrome'); await act(async () => { await M.api.getProjects().catch(() => { }); await new Promise(r => setTimeout(r, 30)); }); await settle(); },
        comeBack: async () => { reset('up', routes); await act(async () => { window.dispatchEvent(new window.Event('online')); }); await wait(300); },
    };
}
const passed = () => json({ passed: true, pass_threshold: 0.8, completed: true });
{
    // The save gets no answer, with the computer there for everything else.
    // The check is kept: said so, locked as it was given, tried again at once
    // (by the sender, and for its result by the dialog), then after a pause.
    // It says neither that it was not saved nor that it was not checked.
    let there = false;
    const c = await sitting('e00', () => { if (!there) throw new TypeError('Failed to fetch'); return passed(); });
    check('a finished check whose save got no answer is kept, and the dialog says so', KEPT.test(c.text()) && !NOT_SAVED.test(c.text()) && !UNCHECKED.test(c.text()), c.text().slice(0, 400));
    // By the time between two tries, not by how many there are by now: a slow machine takes longer than the pause to get here.
    await c.sent(3);
    await wait(1000);
    const after = c.s.times.slice(1).map((at, i) => Math.round(at - c.s.times[i]));
    check('...tried again at once, then not before a pause', after.length >= 2 && after.slice(0, 2).every(ms => ms < 4_900) && after.slice(2).every(ms => ms > 4_900), `tried again after ${after.join(', ')} ms`);
    check('...locked as it was given, with no second Submit and a way to close', c.field()?.disabled === true && c.field().value === RIGHT && !buttons(c.m.host, 'Submit mastery check').length && buttons(c.m.host, 'Close').some(b => b.textContent.trim() === 'Close' && !b.disabled),
        [...c.m.host.querySelectorAll('button')].map(b => `${b.textContent.trim() || b.getAttribute('aria-label')}${b.disabled ? '(off)' : ''}`).join(' | '));
    check('...and no way past the topic beside it', !buttons(c.m.host, 'Skip topic').length && !buttons(c.m.host, 'Mark done without the check').length);
    await c.goAway();
    check('...the computer goes: it says when it is sent', /sent when the app is open and your computer is on/.test(c.text()) && !NOT_SAVED.test(c.text()), c.text().slice(-300));
    there = true;
    await c.comeBack();
    check('...it comes back: the check is sent and its result shown, nothing pressed', /Mastery check passed/.test(c.text()) && !KEPT.test(c.text()), c.text().slice(0, 300));
    check('...every send the same sitting, marked once', c.s.sent.length > 2 && c.same(), c.said());
    c.m.done();
}
{
    // Closed while it waits: it is sent all the same.
    let there = false;
    const c = await sitting('e10', () => { if (!there) throw new TypeError('Failed to fetch'); return passed(); });
    act(() => { buttons(c.m.host, 'Close').find(b => b.textContent.trim() === 'Close')?.click(); });
    check('a check that waits can be closed', c.s.left === 1);
    c.m.done();
    // The tries it makes at once are over.
    const before = await c.sent(3);
    there = true;
    await c.comeBack();
    await c.sent(before + 1);
    await wait(300);
    check('...and is sent with its dialog gone, once more and no oftener', c.s.sent.length === before + 1 && c.same(), c.said());
}
// The server took the save, and its answer never finished (our own timeout ran
// out) or came back cut short: its head has said that it was recorded, so the
// check is asked what it came to under its own name.
for (const [how, broken] of [
    ['stalled mid-body', stall],
    ['came back cut short', () => new Response('{"passed": tr', { status: 200, headers: { 'Content-Type': 'application/json' } })],
]) {
    const c = await sitting(how === 'stalled mid-body' ? 'a30' : 'a31', (init, n) => (n === 1 ? broken(init) : passed()));
    await wait(200);
    check(`a save whose answer ${how}: asked again at once, the result is shown`, c.s.sent.length === 2 && /Mastery check passed/.test(c.text()) && !NOT_SAVED.test(c.text()), `sent=${c.s.sent.length}; ${c.text().slice(0, 300)}`);
    check(`...(${how}) the same sitting, marked once`, c.same(), c.said());
    c.m.done();
}
{
    // The answers keep coming back cut short: the computer has the check, so
    // it is not said to wait here, and the question is not put without a pause.
    let cut = true, answer = null;
    const c = await sitting('a32', () => (cut ? new Response('{"passed": tr', { status: 200, headers: { 'Content-Type': 'application/json' } }) : new Promise(ok => { answer = () => ok(passed()); })));
    await wait(1200);
    check('replies that keep coming apart: asked twice, then a pause', c.s.sent.length === 2, `${c.s.sent.length} sends`);
    check('...the dialog says that it is saved, not that it waits', /saved on your computer/i.test(c.text()) && !KEPT.test(c.text()) && !NOT_SAVED.test(c.text()), c.text().slice(-300));
    cut = false;
    await wait(4400);
    const x = [...c.m.host.querySelectorAll('button[aria-label="Close"]')][0];
    check('...then asked again by itself; while that takes its time the X still closes', c.s.sent.length === 3 && !!answer && x?.disabled === false, `${c.s.sent.length} sends; ${x?.outerHTML.slice(0, 200)}`);
    await act(async () => { answer?.(); });
    await settle();
    check('...and the result is shown', c.s.sent.length === 3 && /Mastery check passed/.test(c.text()) && c.same(), `${c.said()} :: ${c.text().slice(0, 200)}`);
    c.m.done();
}
{
    // The computer is there and cannot write. That is no word on the check: it
    // is kept, and said to wait for a computer that can save it, not to be
    // switched on.
    let locked = true;
    const c = await sitting('a00', () => (locked ? json({ error: 'database is locked' }, 500) : passed()));
    check('a save that failed on the computer is kept too', KEPT.test(c.text()) && /when the app is open and your computer can save it/.test(c.text()) && !NOT_SAVED.test(c.text()), c.text().slice(-300));
    locked = false;
    await c.comeBack();
    check('...and sent when it can, the same sitting', /Mastery check passed/.test(c.text()) && c.same(), `${c.said()} :: ${c.text().slice(0, 200)}`);
    c.m.done();
}
{
    // The server REFUSED it: the message says so, nothing is kept, and Submit
    // again resends the same sitting under its id, never a regrade (#476's
    // rule: a fresh grading could score differently from what was sent).
    const c = await sitting('a10', (_, n) => (n === 1 ? json({ error: 'Not found' }, 404) : passed()));
    check('a save the server refused says so, and nothing is said to be kept', /weren't saved/.test(c.text()) && !KEPT.test(c.text()) && c.s.sent.length === 1, `sent=${c.s.sent.length}; ${c.text().slice(0, 300)}`);
    check('...the answers are there to change, with Submit', c.field()?.disabled === false && !buttons(c.m.host, 'Submit mastery check')[0]?.disabled);
    await c.submit();
    check('...Submit again resends the same sitting without asking the checker again', c.s.sent.length === 2 && c.same() && /Mastery check passed/.test(c.text()), `${c.said()} :: ${c.text().slice(0, 200)}`);
    c.m.done();
}
{
    // Kept, then refused when it was sent later: it is never said to be not
    // saved while nobody knows, and is once the server has said it. What the
    // first sends came to is in that word: one it had would be in its reply.
    let how = 'lost';
    const c = await sitting('a20', () => {
        if (how === 'lost') throw new TypeError('Failed to fetch');
        return how === 'refused' ? json({ error: 'Not found' }, 404) : passed();
    });
    check('fixture: the check waits, and is not said to be not saved', KEPT.test(c.text()) && !NOT_SAVED.test(c.text()), c.text().slice(-300));
    how = 'refused';
    await c.comeBack();
    await settle();
    check('...refused when it is sent: said, the answers open again', /weren't saved/.test(c.text()) && !KEPT.test(c.text()) && c.field()?.disabled === false, c.text().slice(-400));
    how = 'ok';
    await c.submit();
    check('lost, then refused, then sent: one marking, one id, one score throughout', /Mastery check passed/.test(c.text()) && c.same(), `${c.said()} :: ${c.text().slice(0, 200)}`);
    c.m.done();
}
{
    // The open answer's check timed out with the computer there.
    fresh();
    const questions = [0, 1, 2].map(i => ({ type: 'multiple_choice', question: `Question ${i}?`, options: ['3', '4', '5', '6'], correct_answer: '4', explanation: 'Two and two.', quizId: 7, index: i, uuid: `f000000${i}-0000-4000-8000-000000000000` }))
        .concat([{ ...OPEN_Q, quizId: 7, index: 3, uuid: 'f0000003-0000-4000-8000-000000000000' }]);
    const sent = [];
    reset('up', {
        '/api/nodes/3/mastery-check/draw': () => json({ size: 4, bankSize: 4, unverified: 0, minQuestions: 4, status: 'in_progress', questions }),
        '/api/ai/check-answer': hang,
        '/api/projects/1/mastery/mastery-check': (init) => { sent.push(init.body); return json({ passed: true, pass_threshold: 0.8, completed: true }); },
    });
    const m = mount(h(M.MasteryGateModal, { isOpen: true, nodeId: 3, nodeTitle: 'Word order', projectId: 1, onClose() { }, onPassed() { } }));
    await settle();
    for (let i = 0; i < 3; i++) {
        act(() => { buttons(m.host, '4')[0]?.click(); });
        act(() => { buttons(m.host, 'Next')[0]?.click(); });
    }
    const box = m.host.querySelector('textarea');
    if (box) act(() => typeInto(box, RIGHT));
    await act(async () => { buttons(m.host, 'Submit mastery check')[0]?.click(); });
    await settle();
    const text = m.host.textContent;
    check('a mastery check whose open answer timed out on a computer that is there: nothing submitted, it says it took too long',
        sent.length === 0 && /took too long/.test(m.host.querySelector('[data-unchecked-note]')?.textContent ?? '')
            && !/weren't saved|were not saved/.test(text) && !/Mastery check passed|Not yet mastered/.test(text),
        `sent=${sent.length}; ${text.slice(0, 300)}`);
    m.done();
}

// ---------------------------------------------------------------------------
console.log('--- the drill ---');
{
    fresh();
    reset('chrome');
    const spec = { modes: ['type'], items: [{ prompt: 'Wavelength gets longer', answer: 'Receding' }, { prompt: 'Siren pitch rises', answer: 'Approaching' }] };
    const d = mount(h(M.DrillPlayer, { spec }));
    await settle();
    await act(async () => { [...d.host.querySelectorAll('button')].find(b => b.textContent.includes('Start drill'))?.click(); });
    await settle();
    const input = d.host.querySelector('input');
    // Not the key's exact words, so the drill asks the checker.
    if (input) act(() => typeInto(input, 'it moves away'));
    await act(async () => { buttons(d.host, 'Check')[0]?.click(); });
    await settle();
    const text = d.host.textContent;
    check('fixture: the drill shows a typed item', !!input);
    check('a typed answer with no answer from the computer is not marked wrong', !/Not quite/.test(text), text.slice(0, 200));
    check('...it says it was not checked, and keeps the answer', UNCHECKED.test(text) && d.host.querySelector('input')?.value === 'it moves away', text.slice(0, 200));
    check('...and offers to try again', buttons(d.host, 'Try again').length === 1,
        [...d.host.querySelectorAll('button')].map(b => b.textContent.trim()).join(' | '));
    // The drill's sheet carries the connection line itself: the note under
    // the answer says what became of it, not the line's words again.
    const note = d.host.querySelector('[data-unchecked-note]')?.textContent ?? '';
    check('...without repeating the line the sheet shows', /not checked yet/i.test(note) && !/reach/i.test(note), note);
    d.done();
}
{
    // The check timed out on a computer that is there: no verdict either.
    fresh();
    reset('up', { '/api/ai/check-answer': hang });
    const spec = { modes: ['type'], items: [{ prompt: 'Wavelength gets longer', answer: 'Receding' }, { prompt: 'Siren pitch rises', answer: 'Approaching' }] };
    const d = mount(h(M.DrillPlayer, { spec }));
    await settle();
    await act(async () => { [...d.host.querySelectorAll('button')].find(b => b.textContent.includes('Start drill'))?.click(); });
    await settle();
    const input = d.host.querySelector('input');
    if (input) act(() => typeInto(input, 'it moves away'));
    await act(async () => { buttons(d.host, 'Check')[0]?.click(); });
    await settle();
    const text = d.host.textContent;
    check('a drill check that timed out on a computer that is there is not marked wrong', !!input && !/Not quite/.test(text), text.slice(0, 200));
    check('...it says it took too long and offers to try again', /took too long/.test(text) && buttons(d.host, 'Try again').length === 1, text.slice(0, 200));
    d.done();
}
{
    // A drill under a topic names it to the checker, whose explanation is
    // written in that topic's course language.
    fresh();
    let body = null;
    reset('up', { '/api/ai/check-answer': (init) => { body = JSON.parse(init.body); return json({ correct: true, explanation: 'Fine.' }); } });
    const spec = { nodeId: 9, modes: ['type'], items: [{ prompt: 'Wavelength gets longer', answer: 'Receding' }, { prompt: 'Siren pitch rises', answer: 'Approaching' }] };
    const d = mount(h(M.DrillPlayer, { spec }));
    await settle();
    await act(async () => { [...d.host.querySelectorAll('button')].find(b => b.textContent.includes('Start drill'))?.click(); });
    await settle();
    const input = d.host.querySelector('input');
    if (input) act(() => typeInto(input, 'it moves away'));
    await act(async () => { buttons(d.host, 'Check')[0]?.click(); });
    await settle();
    check('a drill\'s answer check names the drill\'s topic', body?.nodeId === 9 && !('testsForm' in (body ?? {})), JSON.stringify(body));
    d.done();
}
{
    // The checker's 200 came back cut short (JSON ends early, the connection
    // closed cleanly): no verdict, the answer kept for Try again.
    fresh();
    reset('up', { '/api/ai/check-answer': () => new Response('{"correct": tr', { status: 200, headers: { 'Content-Type': 'application/json' } }) });
    const spec = { modes: ['type'], items: [{ prompt: 'Wavelength gets longer', answer: 'Receding' }, { prompt: 'Siren pitch rises', answer: 'Approaching' }] };
    const d = mount(h(M.DrillPlayer, { spec }));
    await settle();
    await act(async () => { [...d.host.querySelectorAll('button')].find(b => b.textContent.includes('Start drill'))?.click(); });
    await settle();
    const input = d.host.querySelector('input');
    if (input) act(() => typeInto(input, 'it moves away'));
    await act(async () => { buttons(d.host, 'Check')[0]?.click(); });
    await settle();
    const text = d.host.textContent;
    check('a drill check whose answer came back cut short is not marked wrong, the answer kept for Try again',
        !!input && !/Not quite/.test(text) && d.host.querySelector('input')?.value === 'it moves away' && buttons(d.host, 'Try again').length === 1, text.slice(0, 200));
    d.done();
}

// ---------------------------------------------------------------------------
// Every door to the checker, found by what it calls, not by a list the code
// keeps: each must tell a lost computer from a server's answer.
console.log('--- every surface that asks the checker ---');
{
    const files = [];
    const walk = (dir) => {
        for (const name of readdirSync(dir)) {
            const p = join(dir, name);
            if (statSync(p).isDirectory()) walk(p);
            else if (/\.tsx?$/.test(name)) files.push(p);
        }
    };
    walk(join(ROOT, 'src'));
    const callers = files.filter(f => /\bapi\.checkAnswer\(|\bgradeAnswer\(/.test(readFileSync(f, 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '')));
    const names = callers.map(f => relative(join(ROOT, 'src'), f).replace(/\\/g, '/')).sort();
    // Pinned by name, so a new door shows up here as a change to this list.
    const expected = ['components/MasteryGateModal.tsx', 'components/drills/DrillPlayer.tsx', 'components/feed/InlineQuestion.tsx', 'utils/grading.ts'];
    check('the doors to the checker are the four known ones', JSON.stringify(names) === JSON.stringify(expected), names.join(', '));
    for (const f of callers) {
        const text = readFileSync(f, 'utf8');
        check(`${relative(join(ROOT, 'src'), f).replace(/\\/g, '/')} tells a lost computer apart`, /\b(isUnreached|gotNoAnswer)\(/.test(text));
    }
    // Each door's calls are counted too: a second call added inside a file
    // already on the list is reached by none of the cases above, so it shows
    // up here to be given its own case.
    const callCounts = Object.fromEntries(callers.map(f => [
        relative(join(ROOT, 'src'), f).replace(/\\/g, '/'),
        (readFileSync(f, 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '').match(/\bapi\.checkAnswer\(|(?<!function\s+)\bgradeAnswer\(/g) ?? []).length,
    ]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    const expectedCalls = { 'components/MasteryGateModal.tsx': 1, 'components/drills/DrillPlayer.tsx': 1, 'components/feed/InlineQuestion.tsx': 1, 'utils/grading.ts': 1 };
    check('each door calls the checker as many times as the cases above reach', JSON.stringify(callCounts) === JSON.stringify(expectedCalls), JSON.stringify(callCounts));
}

// ---------------------------------------------------------------------------
// The real store and the Projects page, in a page of their own: a load that
// fails because the computer is gone adds no toast (the line already says
// why), and the Projects page does not call an unknown list empty. A load the
// server answered with an error still toasts, so a store that never toasts
// cannot pass.
console.log('--- loads and the Projects page with the computer gone ---');
{
    const pageBundle = (await esbuild.build({
        stdin: {
            contents: `
                import { useStore } from './src/store';
                import ProjectsGrid from './src/components/ProjectsGrid';
                import { LoadFailed, useReloadOnReturn } from './src/components/LoadFailed';
                import ChatTurnError from './src/components/ChatTurnError';
                import { serverDown, markUnreached } from './src/utils/serverReach';
                import RouteChunk from './src/components/RouteChunk';
                import { api } from './src/api';
                import { MemoryRouter } from 'react-router-dom';
                import { createElement, act, StrictMode } from 'react'; import { createRoot } from 'react-dom/client';
                const mount = (el) => { const root = createRoot(el); act(() => root.render(createElement(MemoryRouter, null, createElement(ProjectsGrid)))); return root; };
                const show = (el, node) => { const root = createRoot(el); act(() => root.render(node)); return root; };
                /** A screen with nothing to show that reloads with the computer, counting its reloads. */
                function Waiting({ onReload }) { useReloadOnReturn(true, onReload); return null; }
                function Settling({ waiting, busy, onReload }) { useReloadOnReturn(waiting, onReload, busy); return null; }
                window.__gate = { useStore, mount, show, act, serverDown, markUnreached, createElement, LoadFailed, ChatTurnError, Waiting, Settling, RouteChunk, api, StrictMode };`,
            resolveDir: ROOT, loader: 'tsx',
        },
        bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
        define: { 'process.env.NODE_ENV': '"development"' },
        loader: { '.css': 'empty', '.svg': 'dataurl' },
        // --root may name a bare copy of src/ with no packages of its own.
        nodePaths: [join(repo, 'node_modules')],
    })).outputFiles[0].text;

    /** A fresh page: `answer(path)` returns a Response, or throws as a browser does with no server. */
    const storePage = (answer) => {
        const d = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
        const w = d.window;
        w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
        w.ResizeObserver = w.IntersectionObserver = class { observe() { } unobserve() { } disconnect() { } };
        w.IS_REACT_ACT_ENVIRONMENT = true;
        w.MessageChannel = MessageChannel;
        w.fetch = async (url) => answer(new URL(String(url), 'http://localhost/').pathname);
        w.eval(pageBundle);
        const g = w.__gate;
        const flush = () => g.act(() => new Promise(r => w.setTimeout(r, 120)));
        return { ...g, w, el: w.document.getElementById('root'), flush, toasts: () => g.useStore.getState().toasts.map(t => t.message), close: () => w.close() };
    };
    const gone = () => { throw new TypeError('Failed to fetch'); };
    const broken = (path) => path === '/api/build' ? json({ build: 'x' }) : json({ error: 'The library is being restored' }, 500);

    {
        const p = storePage(gone);
        await p.act(async () => { await p.useStore.getState().loadProjects(); });
        await p.flush();
        check('a load of the course list the computer never answered adds no toast', p.toasts().length === 0, p.toasts().join(' | '));
        await p.act(async () => { await p.useStore.getState().loadFeed(); });
        await p.flush();
        check('...nor does a feed load', p.toasts().length === 0, p.toasts().join(' | '));
        p.useStore.setState({ feedCards: [{ key: 'q:1', type: 'question' }], feedExhausted: false, feedLoading: false });
        await p.act(async () => { await p.useStore.getState().extendFeed(); });
        await p.flush();
        check('...nor loading more cards', p.toasts().length === 0, p.toasts().join(' | '));
        await p.act(async () => { await p.useStore.getState().loadProjectData(1); });
        await p.flush();
        check('...nor opening a course', p.toasts().length === 0, p.toasts().join(' | '));
        p.close();
    }
    {
        const p = storePage(broken);
        await p.act(async () => { await p.useStore.getState().loadProjects(); });
        await p.flush();
        check('a course-list load the server refused still says so', p.toasts().includes("Couldn't load your courses"), p.toasts().join(' | ') || 'no toast');
        p.close();
    }
    {
        const p = storePage(gone);
        p.useStore.setState({ projects: [], _navigate: () => { } });
        p.mount(p.el);
        await p.act(async () => { await p.useStore.getState().loadProjects(); });
        await p.flush();
        check('the Projects page with the computer gone does not say there are no courses', !/No courses yet/.test(p.el.textContent),
            p.el.textContent.slice(0, 200));
        const failed = p.el.querySelector('[data-load-failed]');
        check('...it says the list is waiting for the computer, and comes back by itself (one shared state, not a blank page)',
            !!failed && /Waiting for your courses/.test(failed.textContent) && /loads by itself/.test(failed.textContent),
            failed ? failed.textContent : p.el.textContent.slice(0, 200));
        // New course cannot work while the computer is gone, and "a card to
        // manage it" names cards that are not there.
        check('...with no New course and no line about cards over a list that did not come',
            !/New course/.test(p.el.textContent) && !/a card to manage it/.test(p.el.textContent), p.el.textContent.slice(0, 200));
        p.close();
    }
    {
        // The server refused the course list before any list came, with the
        // Projects page open: the page says it once, with the server's reason,
        // and no toast says it again.
        const p = storePage(broken);
        p.useStore.setState({ projects: [], view: 'projects', _navigate: () => { } });
        p.mount(p.el);
        await p.act(async () => { await p.useStore.getState().loadProjects(); });
        await p.flush();
        const failed = p.el.querySelector('[data-load-failed]');
        check('a course list the server refused, Projects page open: said once on the page with its reason, no toast',
            !!failed && /The library is being restored/.test(failed.textContent) && !/loads by itself/.test(failed.textContent) && p.toasts().length === 0,
            `${failed ? failed.textContent : 'no state'}; toasts: ${p.toasts().join(' | ') || 'none'}`);
        p.close();
    }
    {
        // The feed the server refused, with no cards to show: the page says it
        // (FeedView's LoadFailed reads feedLoadError), so no toast as well.
        const p = storePage(broken);
        await p.act(async () => { await p.useStore.getState().loadFeed(); });
        await p.flush();
        check('a feed the server refused with no cards on screen: the error is kept for the page, no toast',
            p.useStore.getState().feedLoadError != null && p.toasts().length === 0, p.toasts().join(' | ') || 'no toast');
        p.close();
    }

    // Error toasts: one whose cause is a request the computer never answered
    // is the line's to say. The settings page toasted "Could not read the
    // activity log", details "Failed to fetch", over the line.
    {
        const p = storePage(gone);
        // The clock is pinned: the window is a second, so a real clock would
        // make the cases below depend on how long the run took.
        const T0 = Date.UTC(2026, 0, 5, 9);
        const realNow = p.w.Date.now;
        p.w.Date.now = () => T0;
        await p.act(async () => { await p.useStore.getState().loadProjects({ silent: true }); });
        await p.flush();
        const wentDown = p.serverDown();
        p.useStore.getState().addToast('error', 'Could not read the activity log', 'Failed to fetch');
        p.useStore.getState().addToast('error', 'Could not load this view', '');
        await p.flush();
        check('computer gone: an error toast from a request that got no answer is not shown (the line says it)',
            wentDown && p.toasts().length === 0, `down: ${wentDown}; toasts: ${p.toasts().join(' | ') || 'none'}`);
        p.useStore.getState().addToast('error', 'Could not read that image', 'The file is not a picture');
        await p.flush();
        check('...an error with a reason of its own still is', p.toasts().join('|') === 'Could not read that image', p.toasts().join(' | ') || 'none');
        // A local error with no details, well after the last unanswered request,
        // is not the line's: shown even while the line is up.
        p.w.Date.now = () => T0 + 10_000;
        p.useStore.getState().addToast('error', 'Could not copy the link', '');
        await p.flush();
        p.w.Date.now = realNow;
        check('...and a local error with no details, long after any unanswered request, is shown though the line is up',
            p.toasts().includes('Could not copy the link'), p.toasts().join(' | ') || 'none');
        p.close();
    }
    {
        // A request failed but the computer answers the probe: the toast was
        // only held for the probe, and is shown.
        let first = true;
        const p = storePage((path) => {
            if (path === '/api/projects' && first) { first = false; gone(); }
            return path === '/api/build' ? json({ build: 'x' }) : json([]);
        });
        await p.act(async () => { await p.useStore.getState().loadProjects({ silent: true }); });
        p.useStore.getState().addToast('error', 'Could not read the activity log', 'Failed to fetch');
        await p.flush(); await p.flush();
        check('control: a request failed but the computer answers the probe: that toast is shown after all',
            !p.serverDown() && p.toasts().includes('Could not read the activity log'), p.toasts().join(' | ') || 'none');
        const held = p.useStore.getState().toasts.find(t => t.message === 'Could not read the activity log');
        check('...without the browser\'s "Failed to fetch" in its details', !!held && !held.details, held ? String(held.details) : 'no toast');
        p.close();
    }
    {
        // A refusal from the server is never held.
        const p = storePage(broken);
        p.useStore.getState().addToast('error', 'Could not clear the log', 'The library is being restored');
        check('control: a server refusal toasts at once', p.toasts().includes('Could not clear the log'), p.toasts().join(' | ') || 'none');
        p.close();
    }

    // The shared state itself, in each case.
    {
        const p = storePage(broken);
        const at = (error, extra = {}) => {
            const el = p.w.document.createElement('div');
            p.w.document.body.appendChild(el);
            p.show(el, p.createElement(p.LoadFailed, { title: "Couldn't load the atlas", waiting: 'Waiting for the atlas', error, onRetry: () => { }, ...extra }));
            return el;
        };
        const refused = at(Object.assign(new Error('The library is being restored'), { status: 500 }));
        check('LoadFailed, server refused: the heading and the server\'s reason, one Try again',
            /Couldn't load the atlas/.test(refused.textContent) && /The library is being restored/.test(refused.textContent)
            && [...refused.querySelectorAll('button')].filter(b => /Try again/.test(b.textContent)).length === 1, refused.textContent);
        const raw = at(new TypeError('Failed to fetch'));
        check('LoadFailed never shows the browser\'s own words', !/Failed to fetch/.test(raw.textContent), raw.textContent);
        const lost = at(p.markUnreached(new TypeError('Failed to fetch')));
        check('LoadFailed, no answer from the computer: waiting, not failed; comes back by itself; no browser words',
            /Waiting for the atlas/.test(lost.textContent) && !/Couldn't load/.test(lost.textContent)
            && /loads by itself/.test(lost.textContent) && !/Failed to fetch/.test(lost.textContent), lost.textContent);
        // A compact one in a panel with its own Refresh has no Try again of its own.
        const quiet = at(p.markUnreached(new TypeError('Failed to fetch')), { compact: true, onRetry: undefined });
        check('LoadFailed without onRetry draws no Try again', quiet.querySelectorAll('button').length === 0, quiet.innerHTML.slice(0, 160));
        const session = at(p.markUnreached(new TypeError('Load failed')), { onClose: () => { } });
        const labels = [...session.querySelectorAll('button')].map(b => b.textContent);
        check('LoadFailed on a screen of its own: Try again then Close, no icon on either (a dismissal carries none)',
            labels.join('|') === 'Try again|Close' && session.querySelectorAll('button svg').length === 0, labels.join('|'));
        const card = p.w.document.createElement('div');
        p.w.document.body.appendChild(card);
        p.show(card, p.createElement(p.ChatTurnError, { message: "Couldn't reach your computer, so this wasn't sent.", unreached: true, onRetry: () => { }, onDismiss: () => { } }));
        check('the assistant\'s unsent turn with no answer from the computer is not the red error card',
            card.querySelector('[data-turn-error="unreached"]') && !/red-/.test(card.firstElementChild?.className ?? ''), card.innerHTML.slice(0, 200));
        p.close();
    }
    for (const outcome of ['fails', 'arrives']) {
        // The computer comes back while a load is still out: the return waits
        // for it. A load that then fails is asked for again once; one that
        // arrives spends the return, so a later refusal is not retried by itself.
        let back = false;
        const p = storePage((path) => { if (!back) gone(); return json(path === '/api/projects' ? [] : {}); });
        let reloads = 0;
        const node = (waiting, busy) => p.createElement(p.Settling, { waiting, busy, onReload: () => { reloads++; } });
        // One root, rendered again: a new root would be a new screen with no return to keep.
        const root = p.show(p.el, node(false, true));
        const draw = (waiting, busy) => root.render(node(waiting, busy));
        await p.act(async () => { await p.useStore.getState().loadProjects({ silent: true }); });
        await p.flush();
        const wentDown = p.serverDown();
        back = true;
        await p.act(async () => { p.w.dispatchEvent(new p.w.Event('online')); });
        await p.flush(); await p.flush();
        const whileOut = reloads;
        if (outcome === 'fails') {
            await p.act(async () => { draw(true, false); });
            check('back while a load was out, and that load then fails: asked for again once',
                wentDown && whileOut === 0 && reloads === 1, `went down: ${wentDown}; while out: ${whileOut}; reloads: ${reloads}`);
        } else {
            await p.act(async () => { draw(false, false); });
            await p.act(async () => { draw(true, false); });
            check('back while a load was out, and that load arrives: a later refusal is not retried by itself',
                wentDown && whileOut === 0 && reloads === 0, `went down: ${wentDown}; while out: ${whileOut}; reloads: ${reloads}`);
        }
        p.close();
    }
    {
        // A screen with nothing to show reloads the moment the computer answers.
        let back = false;
        const p = storePage((path) => { if (!back) gone(); return json(path === '/api/projects' ? [] : {}); });
        let reloads = 0;
        p.show(p.el, p.createElement(p.Waiting, { onReload: () => { reloads++; } }));
        await p.act(async () => { await p.useStore.getState().loadProjects({ silent: true }); });
        await p.flush();
        const wentDown = p.serverDown();
        back = true;
        await p.act(async () => { p.w.dispatchEvent(new p.w.Event('online')); });
        await p.flush(); await p.flush();
        check('a screen waiting on the computer reloads once when it answers again', wentDown && !p.serverDown() && reloads === 1,
            `went down: ${wentDown}; reloads: ${reloads}`);
        p.close();
    }
    {
        // A screen whose code did not download because the computer was gone:
        // it waits, and asks again by itself when the computer answers, never
        // ending on "This screen needs a reload" (that is for an update). The
        // browser holds a failed import as failed, so asking again is a reload
        // (`reloadOntoNewBuild` empties the caches first: that is what is seen).
        let back = false;
        let loads = 0;
        let reloads = 0;
        const p = storePage((path) => { if (!back) gone(); return json(path === '/api/projects' ? [] : { build: 'x' }); });
        const Screen = () => p.createElement('p', null, 'The screen arrived');
        const load = () => {
            loads++;
            return back ? Promise.resolve({ default: Screen }) : Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/gate.js'));
        };
        const quietErrors = p.w.console.error; p.w.console.error = () => { };
        p.w.caches = { has: async () => false, keys: async () => { reloads++; return []; }, delete: async () => true };
        p.show(p.el, p.createElement(p.RouteChunk, { name: 'gate-chunk', load }));
        await p.flush(); await p.flush();
        const wentDown = p.serverDown();
        const waited = /Waiting for this screen/.test(p.el.textContent);
        back = true;
        await p.act(async () => { p.w.dispatchEvent(new p.w.Event('online')); });
        await p.flush(); await p.flush();
        p.w.console.error = quietErrors;
        check('a screen whose code did not come while the computer was gone waits, then reloads by itself when it answers',
            wentDown && waited && reloads === 1,
            `went down: ${wentDown}; waited: ${waited}; reloads: ${reloads}; loads: ${loads}; ${p.el.textContent.slice(0, 120)}`);
        p.close();
    }
    {
        // StrictMode mounts twice: Try again must be pressable again after its retry.
        const p = storePage(broken);
        let presses = 0;
        p.show(p.el, p.createElement(p.StrictMode, null, p.createElement(p.LoadFailed, {
            title: "Couldn't load the atlas", waiting: 'Waiting for the atlas',
            error: Object.assign(new Error('The library is being restored'), { status: 500 }), onRetry: async () => { presses++; },
        })));
        const button = () => [...p.el.querySelectorAll('button')].find(b => /Try again/.test(b.textContent));
        await p.act(async () => { button()?.click(); });
        await p.flush();
        check('LoadFailed in StrictMode: Try again is ready again once its retry is done',
            presses === 1 && !!button() && !button().disabled, `presses: ${presses}; disabled: ${button()?.disabled}`);
        p.close();
    }
    {
        // A toast from a request with no answer waits for the probe: nothing
        // while it asks, shown once the computer answers.
        const releases = [];
        const p = storePage((path) => {
            if (path === '/api/build') return new Promise(r => releases.push(() => r(json({ build: 'x' }))));
            return json([]);
        });
        p.markUnreached(new TypeError('Failed to fetch'));
        p.useStore.getState().addToast('error', 'Could not read the activity log', 'Failed to fetch');
        await p.flush();
        const whileAsking = p.toasts().length;
        await p.act(async () => { releases.forEach(r => r()); });
        await p.flush(); await p.flush();
        check('a toast from a request with no answer is held while the probe asks, then shown when the computer answers',
            releases.length > 0 && whileAsking === 0 && p.toasts().includes('Could not read the activity log'),
            `probes: ${releases.length}; while asking: ${whileAsking}; after: ${p.toasts().join(' | ') || 'none'}`);
        p.close();
    }
    {
        // The task feed reconnects every few seconds through an outage; its
        // failures are no screen's, so they must not keep the "a request just
        // got no answer" window open and swallow a local error's toast.
        const p = storePage(gone);
        const T0 = Date.UTC(2026, 0, 5, 9);
        const realNow = p.w.Date.now;
        p.w.Date.now = () => T0;
        await p.act(async () => { await p.useStore.getState().loadProjects({ silent: true }); });
        await p.flush();
        const wentDown = p.serverDown();
        p.w.Date.now = () => T0 + 10_000;
        await p.act(async () => { try { await p.api.streamTaskList(() => { }); } catch { /* the computer is gone */ } });
        p.useStore.getState().addToast('error', 'Could not copy the link', '');
        await p.flush();
        p.w.Date.now = realNow;
        check('the task feed reconnecting through an outage does not swallow a local error toast',
            wentDown && p.toasts().includes('Could not copy the link'), `down: ${wentDown}; toasts: ${p.toasts().join(' | ') || 'none'}`);
        p.close();
    }
    {
        const p = storePage((path) => path === '/api/projects' ? json([]) : json({}));
        p.useStore.setState({ projects: [], _navigate: () => { } });
        p.mount(p.el);
        await p.act(async () => { await p.useStore.getState().loadProjects(); });
        await p.flush();
        check('...and with the computer there and no courses, it does', /No courses yet/.test(p.el.textContent), p.el.textContent.slice(0, 200));
        p.close();
    }
    // The computer comes back: the list that failed is asked for again, so the
    // page shows the courses, not "No courses yet" from the failed load;
    // whether the Projects page was open while it was gone or is opened after.
    for (const when of ['open while it was gone', 'opened after it came back']) {
        let back = false;
        const p = storePage((path) => {
            if (!back) gone();
            return path === '/api/projects' ? json([{ id: 1, uuid: 'p1', name: 'Dutch word order', kind: 'curriculum', status: 'active', topic_count: 3, completed_topic_count: 0 }]) : json({});
        });
        p.useStore.setState({ projects: [], _navigate: () => { } });
        if (when === 'open while it was gone') p.mount(p.el);
        await p.act(async () => { await p.useStore.getState().loadProjects(); });
        await p.flush();
        back = true;
        await p.act(async () => { p.w.dispatchEvent(new p.w.Event('online')); });
        await p.flush(); await p.flush();
        if (when !== 'open while it was gone') { p.mount(p.el); await p.flush(); }
        check(`the computer comes back, Projects page ${when}: the course list is loaded again, no "No courses yet"`,
            !/No courses yet/.test(p.el.textContent) && /Dutch word order/.test(p.el.textContent), p.el.textContent.slice(0, 200));
        p.close();
    }
    const COURSE = { id: 1, uuid: 'p1', name: 'Dutch word order', kind: 'curriculum', status: 'active', topic_count: 3, completed_topic_count: 0 };
    // ...and while that reload is on its way, or if the server refuses it,
    // the list is still unknown: no "No courses yet" with the line gone.
    for (const how of ['is still on its way', 'is refused']) {
        let back = false;
        const p = storePage((path) => {
            if (!back) gone();
            if (path === '/api/projects') return how === 'is refused' ? json({ error: 'The library is being restored' }, 500) : new Promise(() => { });
            return json({});
        });
        p.useStore.setState({ projects: [], _navigate: () => { } });
        p.mount(p.el);
        await p.act(async () => { await p.useStore.getState().loadProjects(); });
        await p.flush();
        const wentDown = p.serverDown();
        back = true;
        await p.act(async () => { p.w.dispatchEvent(new p.w.Event('online')); });
        await p.flush(); await p.flush();
        check(`the computer comes back and the course-list reload ${how}: no "No courses yet" for a list never loaded`,
            wentDown && !p.serverDown() && !/No courses yet/.test(p.el.textContent), `went down: ${wentDown}; down now: ${p.serverDown()}; ${p.el.textContent.slice(0, 200)}`);
        p.close();
    }
    {
        // The first answer after the outage is a course-list load's own: the
        // reload that answer sets off must not drop that list, even when the
        // reload itself is refused.
        let back = false;
        let lists = 0;
        const p = storePage((path) => {
            if (!back) gone();
            if (path === '/api/projects') return ++lists === 1 ? json([COURSE]) : json({ error: 'The library is being restored' }, 500);
            return json({});
        });
        p.useStore.setState({ projects: [], _navigate: () => { } });
        p.mount(p.el);
        await p.act(async () => { await p.useStore.getState().loadProjects({ silent: true }); });
        await p.flush();
        const wentDown = p.serverDown();
        back = true;
        await p.act(async () => { await p.useStore.getState().loadProjects({ silent: true }); });
        await p.flush(); await p.flush();
        check('the first answer after the outage is the course list itself: that list is shown, not dropped for a reload',
            wentDown && p.useStore.getState().projects.length === 1 && /Dutch word order/.test(p.el.textContent),
            `went down: ${wentDown}; list requests after: ${lists}; ${p.el.textContent.slice(0, 200)}`);
        p.close();
    }
    {
        // A course-list load that failed while its probe was out is not news
        // once a newer load has brought the list: no toast over it.
        let releaseProbe = () => { };
        let lists = 0;
        const p = storePage((path) => {
            if (path === '/api/build') return new Promise((r) => { releaseProbe = () => r(json({ build: 'x' })); });
            if (path === '/api/projects') { if (++lists === 1) gone(); return json([COURSE]); }
            return json({});
        });
        let first;
        await p.act(async () => { first = p.useStore.getState().loadProjects(); await new Promise(r => p.w.setTimeout(r, 20)); });
        await p.act(async () => { await p.useStore.getState().loadProjects(); });
        await p.act(async () => { releaseProbe(); await first; });
        await p.flush();
        check('a course-list load that failed while a newer one brought the list adds no toast once its probe answers',
            lists === 2 && p.useStore.getState().projects.length === 1 && p.toasts().length === 0,
            `list calls ${lists}; toasts: ${p.toasts().join(' | ') || 'none'}`);
        p.close();
    }
    {
        // A feed load that failed while its probe was out is not this stream's
        // news once a newer load has started: no toast over the newer stream.
        let releaseProbe = () => { };
        let feedCalls = 0;
        const p = storePage((path) => {
            if (path === '/api/build') return new Promise((r) => { releaseProbe = () => r(json({ build: 'x' })); });
            if (path === '/api/feed') { feedCalls++; if (feedCalls === 1) gone(); return json({ items: [], header: null, exhausted: true }); }
            return json({});
        });
        let first;
        await p.act(async () => { first = p.useStore.getState().loadFeed(); await new Promise(r => p.w.setTimeout(r, 20)); });
        await p.act(async () => { await p.useStore.getState().loadFeed(); });
        await p.act(async () => { releaseProbe(); await first; });
        await p.flush();
        check('a feed load that failed while a newer one started adds no toast once its probe answers',
            feedCalls === 2 && p.toasts().length === 0, `feed calls ${feedCalls}; toasts: ${p.toasts().join(' | ') || 'none'}`);
        p.close();
    }
}

{
    // React may run a state updater twice (StrictMode does, on purpose): a
    // toast raised inside one shows twice. The screens that hand a failed load
    // to LoadFailed decide "page or toast" outside their updaters.
    const dir = join(ROOT, 'src', 'components');
    const walk = (d) => readdirSync(d).flatMap(n => { const f = join(d, n); return statSync(f).isDirectory() ? walk(f) : /\.tsx$/.test(n) ? [f] : []; });
    const offenders = walk(dir).filter(f => {
        const text = readFileSync(f, 'utf8');
        return /\bLoadFailed\b/.test(text) && /\bset[A-Z]\w*\(\s*\(?\w+\)?\s*=>\s*\{[^}]*\baddToast\(/.test(text);
    }).map(f => relative(ROOT, f).replace(/\\/g, '/'));
    check('no screen that shows LoadFailed raises a toast inside a state updater', offenders.length === 0, offenders.join(', '));
}

console.log(`\n${pass} passed, ${fail} failed`);
try { rmSync(outDir, { recursive: true, force: true }); } catch { /* a cache dir left behind costs nothing */ }
process.exit(fail ? 1 : 0);
