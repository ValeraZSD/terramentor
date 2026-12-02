#!/usr/bin/env node
// tools/partly-right-gates.mjs — a half-right answer is said to be half right,
// and is still scored as not right.
//
// Run:  node tools/partly-right-gates.mjs [--root <dir>]
//
// The open-answer checker knew three verdicts: right, wrong, and "could not
// tell". An answer to a question that asks two things, with one of them right
// and the other left out, came back as wrong and was drawn exactly like a
// wrong answer: a red cross and "Not quite", read as "the app says I am
// wrong". It now has a fourth, strict verdict, `partial`: allowed only beside
// "correct": false, and only when the question asks for more than one thing,
// one of them is answered right, one is missing, and nothing asserted is
// false. It changes the words and the look and nothing else: every score,
// mastery estimate and check result reads it as not right.
//
// Asserted here, with a stub model on loopback (nothing billed):
//   1. reading the checker's reply: `partial` only beside "correct": false;
//      beside true or "unsure" the verdict field wins;
//   2. the prompt: the content checker offers it and says when; the code and
//      form checkers never do;
//   3. checkAnswerWithAI, golden cases in four languages: a half answer comes
//      back partial and graded; a plainly wrong one stays wrong; a full
//      answer in other words stays right, whatever stray flag comes with it;
//      a code or form task never comes back partial; one item of a short
//      listed key is no longer accepted without the checker;
//   4. the route carries it, and a kept sitting stores it only beside a wrong
//      answer;
//   5. scoring: nothing that scores reads it, and `gradeAnswer` hands it up as
//      a graded wrong answer (written as evidence like any wrong answer,
//      unlike "Not marked");
//   6. the screens, rendered in jsdom: the feed question and a results row say
//      "Partly right" with their own icon and colour and the line that it is
//      not right yet; a wrong answer keeps "Not quite" and the cross; "Not
//      marked" is no longer drawn in red; every locale has the new words.
//
// `--root <dir>` runs it against another checkout (the pre-fix code) to prove
// it fails there.

import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';

const argv = process.argv.slice(2);
const ri = argv.indexOf('--root');
const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = ri >= 0 ? resolve(argv[ri + 1]) : here;
const B = pathToFileURL(join(root, 'server') + '/').href;
const require = createRequire(join(here, 'package.json'));

const scratch = mkdtempSync(join(tmpdir(), 'partly-right-gates-'));
const cacheDir = join(here, 'node_modules', '.cache');
mkdirSync(cacheDir, { recursive: true });
const bundleDir = mkdtempSync(join(cacheDir, 'partly-right-gates-'));
let db = null;
process.on('exit', () => {
    try { db?.close(); } catch { /* not opened */ }
    for (const d of [scratch, bundleDir]) {
        try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows may hold the WAL */ }
    }
});
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || !detail ? '' : `  (${detail})`}`);
};
const section = (s) => console.log(`\n--- ${s} ---`);
const read = (p) => { try { return readFileSync(join(root, p), 'utf8'); } catch { return ''; } };

// ---- the stub model: loopback only, set BEFORE any module can call out ------
const seen = [];
const replies = [];
const CHECKER = /You mark a learner's (?:answer|CODE)/;
const stub = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
        const msgs = (() => { try { return JSON.parse(body).messages || []; } catch { return []; } })();
        const system = msgs.find(m => m.role === 'system')?.content || '';
        const user = msgs.find(m => m.role === 'user')?.content || '';
        if (!CHECKER.test(system)) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end('{"error":{"message":"stub: not part of this gate"}}');
            return;
        }
        seen.push({ system, user });
        const content = replies.shift() ?? JSON.stringify({ correct: false, explanation: 'stub: nothing queued' });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 20 } }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

db = (await import(B + 'database.js')).default;
const ai = await import(B + 'ai.js');
const { AI_PROMPTS, checkAnswerWithAI, parseAnswerVerdict } = ai;
const { getLanguage, withLearning } = await import(B + 'language.js');
db.prepare("INSERT INTO settings (key, value) VALUES ('ai_enabled', 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
const reply = (o) => JSON.stringify(o);
/** One call; whether it reached the checker, and a reply it did not use is dropped. */
const asked = async (fn) => {
    const before = seen.length;
    const r = await fn();
    replies.length = 0;
    return { r, asked: seen.length > before, prompt: seen.length > before ? seen.at(-1) : null };
};

// ---------------------------------------------------------------------------
section('1. reading the reply');
const v = (s) => parseAnswerVerdict(s)?.verdict ?? null;
check('"correct": false with "partial": true is partial', v('{"correct": false, "partial": true, "explanation": "x"}') === 'partial');
check('...the flag written as a string is read too', v('{"correct": false, "partial": "true", "explanation": "x"}') === 'partial');
check('"correct": false alone, or with "partial": false, is wrong', v('{"correct": false, "explanation": "x"}') === 'incorrect' && v('{"correct": false, "partial": false}') === 'incorrect');
check('"correct": true with a stray "partial": true stays right', v('{"correct": true, "partial": true}') === 'correct');
check('"unsure" with a stray "partial": true stays unsure', v('{"correct": "unsure", "partial": true}') === 'unsure');
check('"partial" as the verdict itself is no verdict (the contract is the flag)', v('{"correct": "partial"}') === null);

// ---------------------------------------------------------------------------
section('2. the prompt');
const content = AI_PROMPTS.answer_checker('Name the gas plants take in and the gas they give off.', 'carbon dioxide in, oxygen out', 'carbon dioxide');
const cs = content.system || '';
check('the content checker asks for "partial" in its JSON', /"partial": true\/false/.test(cs) && /"partial": true\/false/.test(content.user || ''));
check('...only beside "correct": false', /"partial": true ONLY together with "correct": false/.test(cs));
check('...only when the question asks for more than one thing, one is right, one is missing, nothing is false',
    /asks for more than one thing/.test(cs) && /at least one of those parts right/.test(cs) && /at least one of them is missing/.test(cs) && /nothing they asserted is false/.test(cs));
check('...a false assertion is wrong even if the rest is right', /false: they asserted something false \(even if the rest is right\)/.test(cs));
check('...the parts are the question\'s, not the ones the key happens to list', /Count the parts the QUESTION asks for, never the parts the expected answer happens to list/.test(cs));
check('...its explanation opens on the part they got right, then what is missing', /If it was partial, open on the part they got right, then name the part/.test(cs));
const code = AI_PROMPTS.answer_checker_code('Write add(a, b).', 'def add(a, b): return a + b', 'def add(a, b): return a', 'python');
check('the code checker never offers it', !/partial/i.test(code.system + code.user));
const form = AI_PROMPTS.answer_checker('Vervoeg "lopen" bij "hij".', 'loopt', 'lopen', { testsForm: true, lang: withLearning(getLanguage('ru'), getLanguage('nl')) });
check('the form checker never offers it', !/"partial"/.test(form.system + form.user));

// ---------------------------------------------------------------------------
section('3. checkAnswerWithAI, golden cases');
// One per language a learner may answer in: the verdict rides on the JSON,
// never on the words, so every subject and question language is read alike.
const GOLDEN = [
    { lang: 'en', q: 'Name the gas plants take in for photosynthesis and the gas they give off.', key: 'They take in carbon dioxide and give off oxygen.',
        half: 'carbon dioxide', wrong: 'They take in oxygen and give off carbon dioxide.', full: 'CO2 goes in, O2 comes out.' },
    { lang: 'ru', q: 'Назовите столицу Франции и реку, на которой она стоит.', key: 'Париж, на Сене.',
        half: 'Париж', wrong: 'Лион, на Роне.', full: 'Это Париж; через город течёт Сена.' },
    { lang: 'nl', q: 'Wat betekent "de hond" en welk lidwoord hoort erbij?', key: 'Het betekent "the dog"; het lidwoord is "de".',
        half: 'the dog', wrong: 'Het betekent "the cat", lidwoord "het".', full: 'Een hond (dog), met "de".' },
    { lang: 'es', q: '¿Qué órgano bombea la sangre y cuántas cámaras tiene?', key: 'El corazón, con cuatro cámaras.',
        half: 'el corazón', wrong: 'Los pulmones, con dos cámaras.', full: 'Lo hace el corazón, que tiene 4 cavidades.' },
];
for (const g of GOLDEN) {
    replies.push(reply({ correct: false, partial: true, explanation: 'You named the first part right; the second part is missing.' }));
    let t = await asked(() => checkAnswerWithAI(g.q, g.key, g.half));
    check(`${g.lang}: a half answer reaches the checker and comes back partial, not right, and graded`,
        t.asked && t.r?.partial === true && t.r?.correct === false && t.r?.graded !== false && !t.r?.unsure, JSON.stringify(t.r));
    check(`${g.lang}: ...with the checker's own explanation`, t.r?.explanation === 'You named the first part right; the second part is missing.');
    replies.push(reply({ correct: false, partial: false, explanation: 'No.' }));
    t = await asked(() => checkAnswerWithAI(g.q, g.key, g.wrong));
    check(`${g.lang}: a plainly wrong answer stays wrong, never partial`, t.asked && t.r?.correct === false && !t.r?.partial, JSON.stringify(t.r));
    replies.push(reply({ correct: true, partial: true, explanation: 'Yes.' }));
    t = await asked(() => checkAnswerWithAI(g.q, g.key, g.full));
    check(`${g.lang}: a full answer in other words stays right, a stray flag beside it ignored`, t.asked && t.r?.correct === true && !t.r?.partial, JSON.stringify(t.r));
}
replies.push(reply({ correct: false, partial: true, explanation: 'Half.' }));
let t = await asked(() => checkAnswerWithAI('Write add(a, b).', 'def add(a, b): return a + b', 'def add(a, b): return a', { format: 'code', language: 'python' }));
check('a code task never comes back partial: a reply that says so is wrong', t.asked && t.r?.correct === false && !t.r?.partial, JSON.stringify(t.r));
const FORM_HINT = 'Look again at the ending of the verb after "hij".';
replies.push(reply({ correct: false, partial: true, form_error: true, hint: FORM_HINT, explanation: 'Half.' }));
t = await asked(() => checkAnswerWithAI('Vervoeg "lopen" bij "hij".', 'loopt', 'lopen', { testsForm: true, lang: getLanguage('nl') }));
check('a form task never comes back partial either, and its form miss and hint stay',
    t.asked && t.r?.correct === false && !t.r?.partial && t.r?.formMiss === true && t.r?.hint === FORM_HINT, JSON.stringify(t.r));
replies.push(reply({ correct: 'unsure', partial: true, explanation: 'Two readings.' }));
t = await asked(() => checkAnswerWithAI(GOLDEN[0].q, GOLDEN[0].key, 'gas'));
check('"unsure" stays "Not marked", ungraded', t.r?.unsure === true && t.r?.graded === false && !t.r?.partial, JSON.stringify(t.r));

replies.push(reply({ correct: false, partial: true, explanation: 'Blue is one of them; red is missing.' }));
t = await asked(() => checkAnswerWithAI('Name the two colours on the flag.', 'red, blue', 'blue'));
check('one item of a short listed key goes to the checker instead of being accepted outright', t.asked && t.r?.partial === true && t.r?.correct === false, JSON.stringify(t.r));
replies.push(reply({ correct: false, partial: true, explanation: 'x' }));
// Under ten letters, so it is inside the quick path's reach.
t = await asked(() => checkAnswerWithAI('Назовите двух животных севера.', 'лось и як', 'лось'));
check('...a key joined by a word for "and" too (Russian)', t.asked && t.r?.correct === false, JSON.stringify(t.r));
t = await asked(() => checkAnswerWithAI('Which part of a neuron carries the signal away?', 'the axon', 'axon'));
check('a one-item key is still accepted on its word without the checker', !t.asked && t.r?.correct === true);
// A slash names alternatives, not a list: one of them is the whole answer.
t = await asked(() => checkAnswerWithAI('Name the metal with the symbol Au.', 'gold/au', 'gold'));
check('a key of alternatives ("gold/au") is accepted on one of them without the checker', !t.asked && t.r?.correct === true, JSON.stringify(t.r));
// More list words the quick path knows, each named here: the language, a
// listed key, and one item of it typed. Each pair is inside the quick path's
// reach (key under ten characters, the item at least four and found whole in
// the key), so each was accepted outright before the list check.
for (const [label, key, item] of [['Ukrainian та', 'один та 2', 'один'], ['Ukrainian і', 'лось і як', 'лось'], ['Turkish ve', 'dört ve 2', 'dört'],
    ['Chinese 、', '氧气、水和氢气', '水和氢气'], ['Arabic ،', 'الماء،ملح', 'الماء'], ['Arabic و joined to the next word', 'حليب وماء', 'حليب']]) {
    replies.push(reply({ correct: false, partial: true, explanation: 'x' }));
    const r = await asked(() => checkAnswerWithAI('Name both.', key, item));
    check(`...a listed key in ${label} goes to the checker too`, r.asked && r.r?.correct === false, JSON.stringify(r.r));
}

// ---------------------------------------------------------------------------
section('4. the route and the kept sitting');
const { createApp } = await import(B + 'app.js');
const appServer = createServer(createApp());
await new Promise(r => appServer.listen(0, '127.0.0.1', r));
replies.push(reply({ correct: false, partial: true, explanation: 'Half.' }));
const res = await fetch(`http://127.0.0.1:${appServer.address().port}/api/ai/check-answer`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question: GOLDEN[0].q, correctAnswer: GOLDEN[0].key, userAnswer: GOLDEN[0].half }),
}).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
replies.length = 0;
appServer.close();
check('POST /api/ai/check-answer carries partial beside correct: false', res.status === 200 && res.body?.partial === true && res.body?.correct === false, JSON.stringify(res));
const { normalizeSittingReview } = await import(B + 'sittingReview.js');
const q = { question: 'Q?', type: 'short_answer', correct_answer: 'A and B' };
const kept = normalizeSittingReview([
    { question: q, answer: 'A', correct: false, partial: true },
    { question: q, answer: 'A and B', correct: true, partial: true },
    { question: q, answer: 'C', correct: false, partial: 'yes' },
]) || [];
check('a kept sitting stores partial beside a wrong answer', kept[0]?.partial === true && kept[0]?.correct === false, JSON.stringify(kept[0]));
check('...never beside a right one', kept[1]?.correct === true && kept[1]?.answer === 'A and B' && !('partial' in kept[1]), JSON.stringify(kept[1]));
check('...and only as the boolean: a row with any other flag is kept, without the flag',
    kept.length === 3 && kept[2]?.answer === 'C' && kept[2]?.correct === false && !('partial' in kept[2]), JSON.stringify(kept[2]));

// ---------------------------------------------------------------------------
section('5. scoring stays binary');
// Files that turn a verdict into a score, an estimate or a pass: none may
// read the flag, so a partial answer is scored exactly as a wrong one.
const SCORERS = ['server/feed.js', 'server/mastery.js', 'server/mockExams.js', 'server/placement.js', 'server/agentSittings.js', 'server/routes/mastery.js'];
const absent = SCORERS.filter(f => !read(f));
check('every scorer this check reads exists (a moved file must be named here again)', absent.length === 0, absent.join(', '));
// Any way to read it: `.partial`, `x['partial']`, `x?.["partial"]`,
// `{ partial }` or `partial:` in a pattern, and `partial ?` in a test.
const readers = SCORERS.filter(f => /\.partial\b|\[\s*['"`]partial['"`]\s*\]|\{[^}]*\bpartial\b[^}]*\}\s*=|partial\s*[:?]/.test(read(f).replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')));
check('no file that scores reads the flag', readers.length === 0, readers.join(', '));
const feedSrc = read('server/feed.js');
check('the feed still writes 1 or 0 from `correct` alone', /const correct = !!\(result && result\.correct\);/.test(feedSrc) && /updateMasteryFromAttempt\(row\?\.node_id \?\? nodeId, correct \? 1 : 0, 1, 'quiz', metadata\)/.test(feedSrc));

// ---------------------------------------------------------------------------
section('6. the screens');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
for (const k of ['HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'FocusEvent', 'MutationObserver', 'File', 'SVGSVGElement', 'HTMLCanvasElement']) {
    if (window[k]) globalThis[k] = window[k];
}
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
class Observer { observe() { } unobserve() { } disconnect() { } }
globalThis.ResizeObserver = window.ResizeObserver = Observer;
globalThis.IntersectionObserver = window.IntersectionObserver = Observer;
window.matchMedia = (m) => ({ matches: false, media: m, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
window.HTMLElement.prototype.scrollIntoView = function () { };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const consoleError = console.error;
console.error = (...a) => { if (!/not wrapped in act/.test(String(a[0]))) consoleError(...a); };

const stubs = {
    'react-i18next': `export const useTranslation = () => ({ t: (k, o) => k.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => String(o?.[n] ?? '')), i18n: { language: 'en' } });
        export const initReactI18next = { type: '3rdParty', init() { } };`,
    'i18n': `export default { t: (k) => k, language: 'en' }; export const k = (s) => s; export const currentLocale = () => 'en';`,
    'store': `import { useSyncExternalStore } from 'react';
        const g = globalThis;
        g.__st = { state: { addToast() { }, theme: 'light', searchProviders: [], projects: [], currentProjectId: null, forgiveSpelling: false, codeRunner: false,
            a11y: { readAloud: false, confirmAnswers: false, cardAudioAutoplay: true, readingLine: false, speechRate: 100 } }, subs: new Set() };
        export const useStore = (sel) => useSyncExternalStore((cb) => { g.__st.subs.add(cb); return () => g.__st.subs.delete(cb); }, () => sel(g.__st.state));
        useStore.getState = () => g.__st.state;
        useStore.setState = (p) => { g.__st.state = { ...g.__st.state, ...(typeof p === 'function' ? p(g.__st.state) : p) }; g.__st.subs.forEach(f => f()); };
        useStore.subscribe = (f) => { g.__st.subs.add(f); return () => g.__st.subs.delete(f); };
        export const themeKeyOf = () => 'light';
        export const isDarkTheme = () => false;`,
    'Markdown': `import { createElement } from 'react'; export default function Markdown({ content }) { return createElement('div', null, content); }`,
    'MathText': `import { createElement } from 'react'; export default function MathText({ content }) { return createElement('span', null, content); }`,
    'codeLanguages': `import { createElement } from 'react'; export const highlightLanguage = (l) => l; export default function SyntaxHighlighter({ children }) { return createElement('pre', null, children); }`,
    'api': `export const api = new Proxy({}, { get: (_, name) => (...args) => (globalThis.__api?.[name] ?? (() => new Promise(() => { })))(...args) });
        let seq = 0; export const newAttemptId = () => 'attempt-' + (++seq);`,
};
const stubPlugin = {
    name: 'stubs',
    setup(b) {
        b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+store$/ }, () => ({ path: 'store', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+api$/ }, () => ({ path: 'api', namespace: 'stub' }));
        b.onResolve({ filter: /^\.\.?\/(\.\.\/)*Markdown$/ }, () => ({ path: 'Markdown', namespace: 'stub' }));
        b.onResolve({ filter: /^\.\.?\/(\.\.\/)*MathText$/ }, () => ({ path: 'MathText', namespace: 'stub' }));
        b.onResolve({ filter: /^\.\.?\/(\.\.\/)*codeLanguages$/ }, () => ({ path: 'codeLanguages', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js', resolveDir: root }));
    },
};
let mod = {};
try {
    const esbuild = require('esbuild');
    const out = join(bundleDir, 'bundle.cjs');
    await esbuild.build({
        stdin: {
            contents: `
                export { default as InlineQuestion } from './src/components/feed/InlineQuestion';
                export { default as AnswerReviewItem } from './src/components/answer/AnswerReviewItem';
                export { gradeAnswer } from './src/utils/grading';`,
            resolveDir: root,
            loader: 'tsx',
        },
        bundle: true, format: 'cjs', platform: 'node', outfile: out,
        jsx: 'automatic', loader: { '.css': 'empty', '.svg': 'dataurl' },
        packages: 'external', nodePaths: [join(here, 'node_modules')],
        define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
        plugins: [stubPlugin],
        logLevel: 'silent',
    });
    mod = require(out);
} catch (e) {
    console.log(`  (could not bundle the surfaces: ${String(e.message).split('\n').slice(0, 3).join(' | ')})`);
}
const React = require('react');
const { createRoot } = require('react-dom/client');
const h = React.createElement;
const act = (fn) => React.act(fn);
async function mount(el) {
    const host = window.document.createElement('div');
    window.document.body.appendChild(host);
    const r = createRoot(host);
    await act(() => r.render(el));
    return { host, rerender: (next) => act(() => r.render(next)), unmount: async () => { await act(() => r.unmount()); host.remove(); } };
}
const PARTLY = 'Partly right';
const NOT_YET = 'Not right yet: answer every part of the question.';
const OPEN_Q = { question: GOLDEN[0].q, type: 'short_answer', correct_answer: GOLDEN[0].key, explanation: 'Plants take in CO2 and give off O2.' };
/** The verdict block under the answer: the element carrying the coloured rule. */
const verdictOf = (host) => [...host.querySelectorAll('div.border-s-2')].at(-1) || null;
const icons = (el) => [...(el?.querySelectorAll('svg') || [])].map(s => s.getAttribute('class') || '').join(' ');

const { InlineQuestion, AnswerReviewItem, gradeAnswer } = mod;
if (gradeAnswer) {
    globalThis.__api = { checkAnswer: async () => ({ correct: false, partial: true, explanation: 'Half.' }) };
    const g = await gradeAnswer(OPEN_Q, GOLDEN[0].half);
    check('gradeAnswer hands a partial up as a graded wrong answer (the feed writes it as evidence like any wrong answer)',
        g.partial === true && g.correct === false && g.gradedBy === 'ai' && !g.unsure, JSON.stringify(g));
    globalThis.__api = { checkAnswer: async () => ({ correct: true, partial: true, explanation: 'Yes.' }) };
    const r = await gradeAnswer(OPEN_Q, GOLDEN[0].full);
    check('...and never a partial beside a right answer', r.correct === true && !r.partial, JSON.stringify(r));
    globalThis.__api = undefined;
} else check('gradeAnswer bundles', false);

if (InlineQuestion) {
    const feed = (graded) => h(InlineQuestion, { question: OPEN_Q, graded, onGraded() { }, nodeId: 1 });
    const m = await mount(feed({ correct: false, partial: true, answer: GOLDEN[0].half, gradedBy: 'ai', explanation: 'You named carbon dioxide; oxygen is missing.' }));
    let el = verdictOf(m.host);
    let text = el?.textContent || '';
    check('feed: a partial answer says "Partly right", not "Not quite"', text.includes(PARTLY) && !text.includes('Not quite'), text.slice(0, 200));
    check('feed: ...with the plain line that it is not right yet', text.includes(NOT_YET));
    check('feed: ...an amber rule and amber words, no red', /border-amber-/.test(el?.className || '') && !!el?.querySelector('[class*="text-amber-"]') && !/red-/.test(el?.outerHTML || ''));
    check('feed: ...its own icon, not the cross', /lucide-circle-dashed/.test(icons(el)) && !/lucide-x\b/.test(icons(el)), icons(el));
    check('feed: ...the expected answer and the explanation still show', text.includes(GOLDEN[0].key) && text.includes('oxygen is missing'));
    await m.rerender(feed({ correct: false, answer: GOLDEN[0].wrong, gradedBy: 'ai', explanation: 'No.' }));
    el = verdictOf(m.host); text = el?.textContent || '';
    check('feed: a wrong answer keeps "Not quite", the cross and red', text.includes('Not quite') && !text.includes(PARTLY) && /lucide-x\b/.test(icons(el)) && /border-red-/.test(el?.className || ''));
    await m.rerender(feed({ correct: false, unsure: true, answer: 'gas', gradedBy: 'fallback', explanation: 'Two readings.' }));
    el = verdictOf(m.host); text = el?.textContent || '';
    check('feed: "Not marked" is no longer drawn in red, nor with the cross', text.includes('Not marked') && !/red-/.test(el?.outerHTML || '') && !/lucide-x\b/.test(icons(el)), el?.outerHTML?.slice(0, 300));
    await m.rerender(feed({ correct: true, answer: GOLDEN[0].full, gradedBy: 'ai', explanation: 'Yes.' }));
    el = verdictOf(m.host); text = el?.textContent || '';
    check('feed: a right answer is unchanged (green, the tick)', /border-emerald-/.test(el?.className || '') && /lucide-check\b/.test(icons(el)) && !text.includes(PARTLY));
    await m.unmount();
} else check('the feed question bundles', false);

if (AnswerReviewItem) {
    const row = (o) => h(AnswerReviewItem, { question: OPEN_Q, answer: GOLDEN[0].half, correct: false, nodeId: 1, surface: 'mastery-check-review', ...o });
    const m = await mount(row({ partial: true }));
    let text = m.host.textContent || '';
    check('results row: a partial answer says "Partly right" and that it is not right yet', text.includes(PARTLY) && text.includes(NOT_YET), text.slice(0, 200));
    check('results row: ...its own icon, silent beside the words that say it, and no red',
        !!m.host.querySelector('svg.lucide-circle-dashed[aria-hidden="true"]') && !/lucide-x\b/.test(icons(m.host)) && !/red-/.test(m.host.innerHTML));
    await m.rerender(row({}));
    text = m.host.textContent || '';
    check('results row: a wrong answer keeps the cross and says nothing of half', /lucide-x\b/.test(icons(m.host)) && !text.includes(PARTLY) && /red-/.test(m.host.innerHTML));
    await m.unmount();
} else check('the results row bundles', false);

const modal = read('src/components/MasteryGateModal.tsx');
check('the mastery check keeps the flag from grading to its review row and the kept sitting',
    /graded\.partial \? \{ partial: true \}/.test(modal) && /partial=\{answerResults\[i\]\?\.partial\}/.test(modal) && /results\[i\]\?\.partial \? \{ partial: true \}/.test(modal));
check('a sitting opened from the day\'s ledger draws it too', /partial=\{item\.partial\}/.test(read('src/components/feed/SittingReviewView.tsx')));

const localesDir = join(root, 'src', 'locales');
const locales = (() => { try { return readdirSync(localesDir).filter(f => f.endsWith('.json')); } catch { return []; } })();
const missing = locales.filter(f => {
    const l = JSON.parse(readFileSync(join(localesDir, f), 'utf8'));
    return !l[PARTLY] || !l[NOT_YET];
});
check(`every locale has the new words (${locales.length} locales)`, locales.length > 0 && missing.length === 0, missing.join(', '));

stub.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
