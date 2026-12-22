// tools/model-permission-client-gates.mjs — the question before the model is
// first used, on the client (src/modelPermission.ts, `apiFetch` in src/api.ts,
// components/ModelPermissionHost.tsx).
//
// Run:  node tools/model-permission-client-gates.mjs
//
// Deterministic, no model, no network: the real api.ts and host bundled into
// jsdom with a stand-in client extension, and a `fetch` that refuses as
// server/modelPermission.js does until it has the yes.
//
//   1. A yes sends the refused request once more, and its caller sees only the
//      answer. "Not now" gives the caller the refusal and sends nothing. One who
//      gave up while the question was open gets its own cancel, not the refusal.
//   2. One press, one question: requests refused together share it, and after
//      "Not now" the rest of the same press is not asked again; the next press is.
//      A refusal that arrives after the yes is sent again without a second one.
//   3. A request nobody pressed for never opens it.
//   4. A press that changes the screen first (`withModel`) starts after the
//      yes, once, and not at all after "Not now".
//   5. The request's own time limit does not run while the question is open.
//   6. "Not now" on a generator reaches its screen as that refusal, never as a
//      broken stream, and the mastery check then offers its questions.
//   7. With no such screen in the build nothing is asked and nothing waits.

import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const { build } = await import('esbuild');

const repo = fileURLToPath(new URL('..', import.meta.url));
// Under node_modules so the bundles resolve `react` and `i18next` from the repo.
const cache = join(repo, 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const scratch = mkdtempSync(join(cache, 'model-permission-client-gates-'));

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const pause = (ms) => new Promise(r => { setTimeout(r, ms); });

const { window } = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
for (const [k, value] of Object.entries({
    window, document: window.document, HTMLElement: window.HTMLElement, Element: window.Element, Node: window.Node,
    localStorage: window.localStorage, sessionStorage: window.sessionStorage, navigator: window.navigator,
    location: window.location, IS_REACT_ACT_ENVIRONMENT: false,
})) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });

// The server: `allowed` is the learner's saved yes.
const server = { allowed: false, sent: [], slow: null };
const SENTENCE = 'A yes is needed first.';
const reply = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
globalThis.fetch = window.fetch = async (url, init = {}) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api/, '');
    if (init.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    if (path.startsWith('/ai/status')) return reply(200, { configured: true, reachable: true, ...(server.allowed ? {} : { modelPermission: 'needed' }) });
    if (path.endsWith('/draw')) return reply(200, { size: 10, bankSize: 0, unverified: 0, minQuestions: 4, status: 'in_progress', questions: [] });
    if (!path.startsWith('/ai/')) return reply(200, {});
    server.sent.push(path);
    const allowed = server.allowed;
    if (server.slow) await new Promise(r => { server.slow.push(r); });
    if (!allowed) return reply(403, { error: SENTENCE, modelPermission: true }, { 'X-Model-Permission': 'needed' });
    return reply(200, { correct: true, explanation: 'marked' });
};

const load = async (name, withScreen) => {
    const outfile = join(scratch, `${name}.cjs`);
    await build({
        stdin: {
            contents: `
                import * as React from 'react';
                import { createRoot } from 'react-dom/client';
                import ModelPermissionHost from './src/components/ModelPermissionHost';
                import MasteryGateModal from './src/components/MasteryGateModal';
                export * from './src/api';
                export const mountCheck = (el) => { const root = createRoot(el); root.render(React.createElement(MasteryGateModal, { isOpen: true, nodeId: 3, nodeTitle: 'Vowels', projectId: 1, onClose() {}, onPassed() {} })); return () => root.unmount(); };
                export const mount = (el) => { const root = createRoot(el); root.render(React.createElement(ModelPermissionHost)); return () => root.unmount(); };`,
            resolveDir: repo, loader: 'tsx',
        },
        bundle: true, format: 'cjs', platform: 'node', outfile, logLevel: 'silent', external: ['vega*', 'react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'i18next', 'react-i18next', 'zustand'], jsx: 'automatic',
        plugins: [{
            name: 'stand-in extension',
            setup(b) {
                b.onResolve({ filter: /\.css(\?.*)?$/ }, () => ({ path: 'style', namespace: 'none' }));
                b.onLoad({ filter: /.*/, namespace: 'none' }, () => ({ contents: '', loader: 'js' }));
                b.onLoad({ filter: /[\\/]src[\\/]clientExtension\.ts$/ }, () => ({
                    contents: withScreen
                        ? `export const clientExtension = { ModelPermission: ({ onAnswer }) => { globalThis.question.shown++; globalThis.question.answer = onAnswer; return null; } };`
                        : 'export const clientExtension = {};',
                    loader: 'js',
                }));
            },
        }],
    });
    return require(outfile);
};

const question = globalThis.question = { shown: 0, answer: null };
/** Wait for the question, then answer it. False when none came. */
const answer = async (allowed) => {
    for (let i = 0; i < 40 && !question.answer; i++) await pause(5);
    const say = question.answer;
    question.answer = null;
    if (!say) return false;
    if (allowed) server.allowed = true;
    say(allowed);
    await pause(5);
    return true;
};
const press = async () => { await pause(3); window.dispatchEvent(new window.Event('pointerdown')); await pause(3); };
const fresh = () => { server.allowed = false; server.sent.length = 0; question.shown = 0; question.answer = null; };
const settled = (p) => p.then(value => ({ value }), error => ({ error }));

try {
    const app = await load('asks', true);
    const { api } = app;
    const unmount = app.mount(window.document.getElementById('root'));
    await pause(30);
    const grade = () => settled(api.checkAnswer('Why?', 'Because', 'So'));

    console.log('\n1. a yes sends the request again, "Not now" does not');
    fresh(); await press();
    let one = grade();
    check('the refused request asks', await answer(true));
    let got = await one;
    check('after the yes its caller has the answer', got.value?.correct === true, String(got.error));
    check('it was sent twice in all', server.sent.length === 2, String(server.sent));

    fresh(); await press();
    one = grade();
    await answer(false);
    got = await one;
    check('after "Not now" its caller has the server\'s sentence', got.error?.message === SENTENCE && got.error?.data?.modelPermission === true, String(got.error));
    check('and nothing more was sent', server.sent.length === 1);

    console.log('\n2. one press, one question');
    const before = question.shown;
    got = await grade();
    check('the next request of the same press is refused without a question', !!got.error && question.shown === before);
    await press();
    one = grade();
    check('the next press asks again', await answer(false));
    await one;
    fresh(); await press();
    const together = [grade(), grade(), grade()];
    await answer(true);
    const all = await Promise.all(together);
    check('three requests at once share one question', question.shown === 1 && all.every(r => r.value), `${question.shown} shown`);

    fresh(); await press();
    const gaveUp = new AbortController();
    one = settled(api.repairVisual('chart', 'x', 'broken', gaveUp.signal));
    for (let i = 0; i < 40 && !question.answer; i++) await pause(5);
    gaveUp.abort();
    await answer(true);
    got = await one;
    check('a caller that gave up meanwhile gets a cancel, and nothing is sent', got.error?.name === 'AbortError' && server.sent.length === 1, `${got.error?.name}: ${got.error?.message}`);
    fresh(); await press();
    const late = server.slow = [];
    one = grade();
    await pause(5);
    server.slow = null;
    const quick = grade();
    await answer(true);
    await quick;
    late.forEach(go => go());
    got = await Promise.race([one, pause(300).then(() => ({ error: 'still waiting' }))]);
    check('a refusal that arrives after the yes opens no second question', question.shown === 1 && got.value?.correct === true, `${question.shown} shown, ${got.error}`);

    console.log('\n3. a request nobody pressed for');
    fresh(); await press();
    got = await settled(api.authorVisual('chart', 'A rising line', { auto: true }));
    check('a drawing the page starts by itself is refused without a question', got.error?.modelPermission === true && question.shown === 0);
    one = settled(api.authorVisual('chart', 'A rising line', { auto: false }));
    check('the same drawing, pressed, asks', await answer(false));
    await one;

    console.log('\n4. a press that changes the screen first');
    fresh(); await press();
    let started = 0;
    const start = () => { started++; };
    app.withModel(start); app.withModel(start);
    await answer(false);
    check('"Not now": it never starts', started === 0);
    await press();
    app.withModel(start); app.withModel(start);
    await pause(20);
    check('it waits for the answer', started === 0);
    await answer(true);
    check('a yes starts it once, though it was pressed twice', started === 1, String(started));
    question.shown = 0;
    app.withModel(start);
    await pause(20);
    check('with the yes given it starts without a question', started === 2 && question.shown === 0);

    console.log('\n5. the time limit');
    fresh(); await press();
    // Every limit set from here on is 60 ms long; the question stays open for 150.
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...rest) => realSetTimeout(fn, ms >= 1000 ? 60 : ms, ...rest);
    one = grade();
    await pause(150);
    globalThis.setTimeout = realSetTimeout;
    await answer(true);
    got = await one;
    check('a question left open longer than the limit does not end the request', got.value?.correct === true, String(got.error));
    console.log('\n6. "Not now" on a generator');
    fresh(); await press();
    one = settled(api.streamGenerateFlashcards(3));
    await answer(false);
    got = await one;
    check('a flashcard run gives its caller the server\'s sentence', got.error?.message === SENTENCE, String(got.error));
    fresh(); await press();
    const box = window.document.body.appendChild(window.document.createElement('div'));
    const close = app.mountCheck(box);
    await answer(false);
    await pause(60);
    const buttons = [...box.querySelectorAll('button')].map(b => b.textContent.trim());
    check('the mastery check offers its questions and reports no failure',
        box.textContent.includes('AI writes the questions for you') && buttons.includes('Write the questions') && !/fail|error/i.test(box.textContent), box.textContent.slice(0, 200));
    server.sent.length = 0;
    [...box.querySelectorAll('button')].find(b => /^(Write the questions|Try again)$/.test(b.textContent.trim()))?.click();
    await pause(3);
    check('pressed, it asks again', await answer(true) && server.sent.some(p => p.includes('quiz/stream')), String(server.sent));
    close();
    unmount();

    console.log('\n7. a build with no such screen');
    const plain = await load('plain', false);
    const off = plain.mount(window.document.getElementById('root'));
    fresh(); await press();
    started = 0;
    plain.withModel(start);
    check('a press starts at once', started === 1);
    got = await settled(plain.api.checkAnswer('Why?', 'Because', 'So'));
    check('a refusal is only an error', got.error?.message === SENTENCE && server.sent.length === 1 && question.shown === 0);
    off();
} finally {
    rmSync(scratch, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
