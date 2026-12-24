#!/usr/bin/env node
/**
 * tools/ungraded-answers-gates.mjs — an answer the checker gave no verdict on
 * is left out of a check, never scored as wrong.
 *
 *   node tools/ungraded-answers-gates.mjs [--root DIR]
 *
 * When the AI model cannot be reached (or its reply holds no verdict),
 * `checkAnswerWithAI` falls back to a bare comparison and says so with
 * `graded: false`. The feed already writes no evidence for such a "wrong".
 * The places that assess did: the mastery check counted it as a wrong answer
 * in its score and its total, the placement probe recorded it as a miss and
 * seeded from it, a check taken in an MCP host's view scored it, and a drill
 * showed it as a miss. Now each of them leaves it out the way a reported
 * question is left out, says so, and records nothing for it. An `unsure`
 * reply is a verdict the checker gave, and stays strict on the checks: not
 * correct. A drill follows the feed instead: practice writes no miss for an
 * answer the checker could not judge either way, unsure included.
 *
 * Asserted here, with a stub model on loopback (nothing billed):
 *   1. checkAnswerWithAI and `graderUnreached`: an outage is not marked, an
 *      unsure reply is;
 *   2. placement: an outage records nothing and keeps the key hidden, the
 *      question stays open; unsure is recorded as a miss;
 *   3. a check in an MCP host's view (server/agentSittings.js): an outage
 *      leaves the score and the total, unsure counts as not correct, too few
 *      marked answers record nothing, and the host's model is told why;
 *   4. the screens, rendered in jsdom with the real components: the mastery
 *      check submits a total without the outage, lists it as "Not marked",
 *      and below the minimum submits nothing and keeps the answers; a drill
 *      writes no miss and offers Try again or Skip; placement shows no verdict.
 *
 * `--root DIR` runs the same cases against another checkout (the code before
 * the change) to prove they fail there.
 */
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CHECK_SENDER } from './lib/checkSender.mjs';

const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const ROOT = resolve(argOf('--root') || repo);
const compRoot = join(ROOT, 'src', 'components');
const realComp = join(repo, 'src', 'components');
const B = pathToFileURL(join(ROOT, 'server') + '/').href;

// A scratch library, set here before any server module is imported.
const scratch = mkdtempSync(join(tmpdir(), 'ungraded-answers-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
const cacheDir = join(repo, 'node_modules', '.cache');
mkdirSync(cacheDir, { recursive: true });
const bundleDir = mkdtempSync(join(cacheDir, 'ungraded-answers-gates-'));
let db = null;
process.on('exit', () => {
    try { db?.close(); } catch { /* not opened */ }
    for (const d of [scratch, bundleDir]) {
        try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows may hold the WAL */ }
    }
});

const require = createRequire(join(repo, 'package.json'));
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || !detail ? '' : `  (${detail})`}`);
};
const section = (s) => console.log(`\n--- ${s} ---`);

// ---- the stub model ----------------------------------------------------------
// It reads the learner's answer in the checker's prompt: OUTAGE is a refusal
// the client does not retry (the model "cannot be reached"), UNSURE the
// checker's own "cannot tell", RIGHT and WRONG plain verdicts.
const stub = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
        const msgs = (() => { try { return JSON.parse(body).messages || []; } catch { return []; } })();
        const user = msgs.filter(m => m.role === 'user').map(m => String(m.content)).join('\n');
        if (/OUTAGE/.test(user) || !/RIGHT|WRONG|UNSURE/.test(user)) {
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end('{"error":{"message":"stub: unreachable"}}');
            return;
        }
        const verdict = /UNSURE/.test(user) ? { correct: 'unsure', explanation: 'It could be read two ways.' }
            : /RIGHT/.test(user) ? { correct: true, explanation: 'Right.' }
                : { correct: false, explanation: 'Not that.' };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(verdict) }, finish_reason: 'stop' }], usage: { completion_tokens: 20 } }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

db = (await import(B + 'database.js')).default;
if (!process.env.DB_PATH.startsWith(scratch)) throw new Error('refusing: not the scratch library');
db.prepare("INSERT INTO settings (key, value) VALUES ('ai_enabled', 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
const ai = await import(B + 'ai.js');

// Keys long enough that no quick path accepts an answer without the checker.
const KEY = 'the light reactions in the thylakoid membrane';

// ---------------------------------------------------------------------------
section('1. checkAnswerWithAI');
{
    const out = await ai.checkAnswerWithAI('Where does the first stage happen?', KEY, 'OUTAGE in the stroma');
    const unsure = await ai.checkAnswerWithAI('Where does the first stage happen?', KEY, 'UNSURE somewhere green');
    const right = await ai.checkAnswerWithAI('Where does the first stage happen?', KEY, 'RIGHT in the thylakoids');
    check('an outage comes back with no verdict and not correct', out.graded === false && out.correct === false && !out.unsure, JSON.stringify(out));
    check('graderUnreached reads the outage as not marked', typeof ai.graderUnreached === 'function' && ai.graderUnreached(out) === true,
        typeof ai.graderUnreached === 'function' ? JSON.stringify(out) : 'no graderUnreached export');
    check('...and the unsure reply as a verdict (strict, not correct)', typeof ai.graderUnreached === 'function' && ai.graderUnreached(unsure) === false && unsure.correct === false && unsure.unsure === true,
        JSON.stringify(unsure));
    check('...and a graded answer as marked', typeof ai.graderUnreached === 'function' && ai.graderUnreached(right) === false && right.correct === true, JSON.stringify(right));
}

const pid = (name) => Number(db.prepare('INSERT INTO projects (name) VALUES (?)').run(name).lastInsertRowid);
const addNode = (project, title, parent = null, position = 0) => Number(db.prepare(
    'INSERT INTO nodes (project_id, parent_id, title, status, position) VALUES (?, ?, ?, ?, ?)',
).run(project, parent, title, 'in_progress', position).lastInsertRowid);

// ---------------------------------------------------------------------------
section('2. placement');
{
    const placement = await import(B + 'placement.js');
    const project = pid('Fixture: placement');
    for (let p = 0; p < 2; p++) {
        const ph = addNode(project, `Part ${p + 1}`, null, p);
        for (let i = 0; i < 4; i++) addNode(project, `Topic ${p}.${i}`, ph, i);
    }
    const probe = placement.createProbe(project, { limit: 4 });
    placement.setProbeQuestions(probe.id, probe.targets.map((t, i) => ({
        node_id: t.node_id, seq: t.seq, type: 'short_answer', verified: true,
        question: `Where does stage ${i} happen?`, correct_answer: KEY, explanation: 'Because.',
    })));
    const evidence = () => db.prepare("SELECT COUNT(*) AS n FROM mastery_evidence WHERE evidence_type = 'placement'").get().n;
    const answers = () => placement.getProbeById(probe.id).answers;

    const before = evidence();
    const out = await placement.answerProbeQuestion(probe.id, 0, 'OUTAGE in the stroma');
    check('an outage records no answer', answers().length === 0, JSON.stringify(answers()));
    check('...writes no evidence', evidence() === before, `${evidence() - before} written`);
    check('...says it was not marked and keeps the key hidden', out.ungraded === true && !out.correctAnswer, JSON.stringify(out));

    const again = await placement.answerProbeQuestion(probe.id, 0, 'RIGHT in the thylakoids');
    check('the same question sent again is marked and recorded', again.correct === true && answers().some(a => a.questionIndex === 0 && a.correct === true), JSON.stringify(answers()));

    const unsure = await placement.answerProbeQuestion(probe.id, 1, 'UNSURE somewhere green');
    check('an unsure reply is recorded as a miss (strict)', !unsure.ungraded && unsure.correct === false && answers().some(a => a.questionIndex === 1 && a.correct === false),
        JSON.stringify({ unsure, answers: answers() }));
}

// ---------------------------------------------------------------------------
section('3. a check in an MCP host\'s view');
{
    const sittings = await import(B + 'agentSittings.js');
    const project = pid('Fixture: sittings');
    const phase = addNode(project, 'Plants');
    const sec = addNode(project, 'Energy', phase);
    const bank = (topic, tag) => [0, 1, 2, 3, 4].map(i => ({
        uuid: `${tag}-${i}`, type: 'short_answer', question: `${tag}: where does stage ${i} happen?`, correct_answer: KEY, explanation: 'Because.',
    }));
    const evidenceOn = (node) => db.prepare("SELECT COUNT(*) AS n FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'mastery_check'").get(node).n;
    const askedOn = (uuid) => db.prepare('SELECT COUNT(*) AS n FROM question_log WHERE question_uuid = ?').get(uuid)?.n ?? 0;

    const topic = addNode(project, 'Light reactions', sec, 0);
    db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)').run(topic, 'Bank', JSON.stringify(bank(topic, 'light')));
    const open = sittings.startCheck({ topic });
    const qs = sittings.checkQuestions(open.token).questions;
    // Stage 3 cannot be marked, stage 4 the checker cannot tell, the rest are right.
    const answerFor = (q) => /stage 3/.test(q.question) ? 'OUTAGE in the stroma' : /stage 4/.test(q.question) ? 'UNSURE somewhere green' : 'RIGHT in the thylakoids';
    const r = (await sittings.submitCheck(open.token, qs.map(answerFor))).result;
    check('the outage leaves the total and the score', r?.total === 4 && r?.score === 3, JSON.stringify({ score: r?.score, total: r?.total }));
    check('...the unsure answer counts as not correct', r?.items?.find(it => /stage 4/.test(it.question))?.correct === false);
    check('...the outage is listed as not marked, without the key', (() => {
        const it = r?.items?.find(x => /stage 3/.test(x.question));
        return it?.unmarked === true && !('correctAnswer' in it);
    })(), JSON.stringify(r?.items?.find(x => /stage 3/.test(x.question))));
    check('...and is not recorded as asked (a later check may ask it)', askedOn('light-3') === 0 && askedOn('light-0') === 1, `outage ${askedOn('light-3')}, marked ${askedOn('light-0')}`);
    check('...the host\'s model is told why it is left out', r?.unmarked === 1 && /could not be reached/.test(r?.unmarkedText ?? '') && /left out of the score/.test(r?.unmarkedText ?? ''), JSON.stringify(r?.unmarkedText));
    check('...and the outage is not among the missed', !(r?.missed ?? []).some(m => /stage 3/.test(m.question ?? '')), JSON.stringify(r?.missed));

    const thin = addNode(project, 'Dark reactions', sec, 1);
    db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)').run(thin, 'Bank', JSON.stringify(bank(thin, 'dark')));
    const thinOpen = sittings.startCheck({ topic: thin });
    const thinQs = sittings.checkQuestions(thinOpen.token).questions;
    const t2 = (await sittings.submitCheck(thinOpen.token, thinQs.map(q => (/stage [0-1]/.test(q.question) ? 'RIGHT in the thylakoids' : 'OUTAGE in the stroma')))).result;
    check('too few marked answers make no result (unproven)', t2?.unproven === true && t2?.passed === false, JSON.stringify({ unproven: t2?.unproven, passed: t2?.passed }));
    check('...write no evidence', evidenceOn(thin) === 0, `${evidenceOn(thin)} rows`);
    check('...and say the model could not be reached', t2?.unmarked === 3 && /could not be reached/.test(t2?.unmarkedText ?? ''), JSON.stringify({ unmarked: t2?.unmarked }));
    // Only too few MARKED answers is the model's fault: the host's view
    // words the unproven check by this, not by any answer being unmarked.
    check('...naming the unmarked answers as the cause only when they left too few', t2?.tooFewMarked === true && r?.tooFewMarked === false,
        JSON.stringify({ thin: t2?.tooFewMarked, full: r?.tooFewMarked }));
}

// ---------------------------------------------------------------------------
// The screens.
const { JSDOM } = require('jsdom');
const esbuild = require('esbuild');
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
for (const k of ['HTMLElement', 'Element', 'Node', 'KeyboardEvent', 'MouseEvent', 'MutationObserver', 'Event', 'File', 'SVGSVGElement', 'HTMLCanvasElement']) {
    if (window[k]) globalThis[k] = window[k];
}
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = (q) => ({ matches: q === '(pointer: fine)', media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });

const stubs = {
    'react-i18next': `export const useTranslation = () => ({ t: (k, o) => (o ? k.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => String(o[n] ?? '')) : k), i18n: { language: 'en' } });`,
    'i18n': `export default { t: (k) => k, language: 'en' }; export const k = (s) => s; export const currentLocale = () => 'en';`,
    'store': `import { useSyncExternalStore } from 'react';
        const g = globalThis;
        g.__st = { state: { a11y: { readAloud: false, speechRate: 100, readingLine: false, confirmAnswers: false, cardAudioAutoplay: true } }, subs: new Set() };
        g.__setState = (patch) => { g.__st.state = { ...g.__st.state, ...patch }; g.__st.subs.forEach(f => f()); };
        export const useStore = (sel) => useSyncExternalStore(
            (cb) => { g.__st.subs.add(cb); return () => g.__st.subs.delete(cb); },
            () => sel(g.__st.state));
        useStore.getState = () => g.__st.state;
        export const themeKeyOf = () => 'light';
        export const isDarkTheme = () => false;`,
    'Markdown': `import { createElement } from 'react'; export default function Markdown({ content }) { return createElement('span', null, content); }`,
    'CodeEditor': `import { createElement } from 'react'; export default function CodeEditor({ value, readOnly }) { return createElement('textarea', { value, readOnly, onChange() { }, 'data-editor': '' }); }`,
    'codeLanguages': `import { createElement } from 'react'; export const highlightLanguage = (l) => l; export default function SyntaxHighlighter({ children }) { return createElement('pre', null, children); }`,
    'api': `${CHECK_SENDER}
        export const api = new Proxy({}, { get: (_, name) => (...args) => (globalThis.__api?.[name] ?? (name === 'sendAnswer' ? checkSender(api.submitMasteryCheck) : () => new Promise(() => { })))(...args) });
        let seq = 0; export const newAttemptId = () => 'attempt-' + (++seq); export const EVIDENCE_CHANGED = 'evidence';`,
};
const stubPlugin = {
    name: 'stubs',
    setup(b) {
        b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+store$/ }, () => ({ path: 'store', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+api$/ }, () => ({ path: 'api', namespace: 'stub' }));
        b.onResolve({ filter: /^\.\.?\/(\.\.\/)*(Markdown|MathText)$/ }, () => ({ path: 'Markdown', namespace: 'stub' }));
        b.onResolve({ filter: /^\.\.?\/(\.\.\/)*codeLanguages$/ }, () => ({ path: 'codeLanguages', namespace: 'stub' }));
        b.onResolve({ filter: /^\.\/CodeEditor$/ }, () => ({ path: 'CodeEditor', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js', resolveDir: repo }));
        // A copy under --root imports its neighbours: the copy's own when
        // the checkout carries one, else this tree's.
        b.onResolve({ filter: /^\.\.?\// }, async (args) => {
            const imp = args.importer.replace(/\\/g, '/');
            const from = compRoot.replace(/\\/g, '/');
            if (compRoot === realComp || !imp.startsWith(from)) return undefined;
            const rel = dirname(imp.slice(from.length + 1));
            const own = join(compRoot, rel, args.path);
            for (const ext of ['.tsx', '.ts']) if (existsSync(own + ext)) return { path: own + ext };
            return b.resolve(args.path, { resolveDir: join(realComp, rel), kind: args.kind });
        });
    },
};
const out = join(bundleDir, 'bundle.cjs');
const entry = (name, file) => `export { default as ${name} } from '${join(compRoot, file).replace(/\\/g, '/')}';`;
await esbuild.build({
    stdin: {
        contents: [entry('MasteryGateModal', 'MasteryGateModal.tsx'), entry('DrillPlayer', 'drills/DrillPlayer.tsx'), entry('PlacementModal', 'PlacementModal.tsx'), entry('AnswerReviewItem', 'answer/AnswerReviewItem.tsx'),
            `export { useItemReports } from '${join(ROOT, 'src', 'utils', 'itemReportStore.ts').replace(/\\/g, '/')}';`].join('\n'),
        resolveDir: repo, loader: 'tsx',
    },
    bundle: true, format: 'cjs', platform: 'node', outfile: out,
    jsx: 'automatic', loader: { '.css': 'empty', '.svg': 'dataurl' },
    packages: 'external',
    define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
    plugins: [stubPlugin], logLevel: 'silent',
});
const React = require('react');
const { createRoot } = require('react-dom/client');
const { MasteryGateModal, DrillPlayer, PlacementModal, AnswerReviewItem, useItemReports } = require(out);
const h = React.createElement;
const act = (fn) => React.act(fn);
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 40)); });
globalThis.__setState({ projects: [], nodes: [], searchProviders: [], addToast() { }, aiProvider: 'openai', aiModel: 'stub' });

const buttons = (host, label) => [...host.querySelectorAll('button')].filter(b => b.textContent.trim() === label || b.getAttribute('aria-label') === label);
const typeInto = async (el, value) => {
    const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const set = Object.getOwnPropertyDescriptor(proto, 'value').set;
    await act(async () => { set.call(el, value); el.dispatchEvent(new window.Event('input', { bubbles: true })); });
};
/** The client's checker, read from the answer as the stub model reads it. */
const checkAnswer = async (_q, _key, given) => (/OUTAGE/.test(given)
    ? { correct: false, graded: false, explanation: 'The AI grader could not be reached.' }
    : /UNSURE/.test(given) ? { correct: false, graded: false, unsure: true, explanation: 'It could be read two ways.' }
        : { correct: /RIGHT/.test(given), explanation: /RIGHT/.test(given) ? 'Right.' : 'Not that.' });
const mount = (el) => {
    const host = document.createElement('div'); document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(el));
    return { host, done: () => { act(() => root.unmount()); host.remove(); } };
};

section('4a. the mastery check');
const saq = (i, set) => ({ type: 'short_answer', question: `Where does stage ${i} happen?`, correct_answer: KEY, explanation: 'Because.', quizId: 7, index: i, uuid: `${set}000000${i}-0000-4000-8000-000000000000` });
async function sit(answers, set, { failFirst = false } = {}) {
    const sent = [];
    let calls = 0;
    globalThis.__api = {
        checkAnswer,
        drawMasteryCheck: async () => ({ size: answers.length, bankSize: answers.length, unverified: 0, minQuestions: 4, status: 'in_progress', questions: answers.map((_, i) => saq(i, set)) }),
        submitMasteryCheck: async (_p, _n, score, total, kept, asked, attemptId) => {
            if (failFirst && calls++ === 0) { sent.push({ failed: true, score, total, attemptId }); throw Object.assign(new Error('Not found'), { refused: true }); }
            sent.push({ score, total, kept: kept?.length, asked, attemptId });
            return { passed: score / total >= 0.8, pass_threshold: 0.8, score, total, completed: false };
        },
    };
    const m = mount(h(MasteryGateModal, { isOpen: true, nodeId: 3, nodeTitle: 'Light reactions', projectId: 1, onClose() { }, onPassed() { } }));
    await settle();
    for (let i = 0; i < answers.length; i++) {
        const box = m.host.querySelector('textarea');
        if (box) await typeInto(box, answers[i]);
        if (i < answers.length - 1) act(() => { buttons(m.host, 'Next')[0]?.click(); });
    }
    await act(async () => { buttons(m.host, 'Submit mastery check')[0]?.click(); });
    await settle();
    return { ...m, sent };
}
{
    const m = await sit(['RIGHT a', 'RIGHT b', 'RIGHT c', 'OUTAGE d', 'UNSURE e'], 1);
    const s = m.sent[0];
    check('an outage leaves the total and the score (5 asked, 1 not marked: 3 of 4)', s?.total === 4 && s?.score === 3, JSON.stringify(s));
    check('...and is not sent as asked', Array.isArray(s?.asked) && s.asked.length === 4 && !s.asked.some(a => a.index === 3),
        JSON.stringify(s?.asked?.map(a => a.index)));
    check('...the unsure answer is sent as not correct', s?.asked?.some(a => a.index === 4 && a.correct === false), JSON.stringify(s?.asked));
    const text = m.host.textContent;
    check('the screen scores it the same: 3 of 4', /You scored 3\/4 \(75%\)/.test(text), text.slice(0, 300));
    check('the result says how many answers were left out and why', /1 answers? could not be marked because the AI model could not be reached/.test(text), text.slice(0, 300));
    check('...and the row says why it is not marked', /Not marked/.test(text) && /this answer is left out of the score/.test(text), text.slice(0, 400));
    // The unmarked row is not a miss: no key, no "this is wrong" help under it.
    const rows = [...m.host.querySelectorAll('div')].filter(d => d.textContent.includes('Where does stage 3 happen?') && d.textContent.includes('Your answer:') && !d.textContent.includes('Where does stage 2 happen?'));
    const row = rows[rows.length - 1];
    check('...and shows no answer key, as a missed one does', !!row && !row.textContent.includes(KEY), row?.textContent.slice(0, 300));
    m.done();
}
{
    const m = await sit(['RIGHT a', 'RIGHT b', 'OUTAGE c', 'OUTAGE d', 'RIGHT e'], 2);
    check('too few marked answers submit nothing', m.sent.length === 0, JSON.stringify(m.sent));
    const text = m.host.textContent;
    check('...say how many could be marked against the minimum, and that nothing was recorded', /only 3 of 5 answers could be marked, and a mastery check needs at least 4/.test(text) && /Nothing was recorded/.test(text), text.slice(0, 300));
    check('...and keep the answers to submit again', buttons(m.host, 'Submit mastery check').length === 1 && m.host.querySelector('textarea')?.value === 'RIGHT e', text.slice(0, 200));
    // The checker is back: the same answers go once, all five marked, as a
    // new sitting (the first send never happened).
    globalThis.__api.checkAnswer = async () => ({ correct: true, explanation: 'Right.' });
    await act(async () => { buttons(m.host, 'Submit mastery check')[0]?.click(); });
    await settle();
    check('submitted again with the checker back, all five are marked and sent once', m.sent.length === 1 && m.sent[0].total === 5 && m.sent[0].score === 5, JSON.stringify(m.sent));
    m.done();
}
{
    // A send that failed may still have been recorded. Submit pressed again
    // resends what was sent, under the same id, even when the checker is back
    // and would now mark the answer it could not: graded again, the sitting
    // could be recorded twice, or be shown with a score the server never stored.
    const m = await sit(['RIGHT a', 'RIGHT b', 'RIGHT c', 'RIGHT d', 'OUTAGE e'], 3, { failFirst: true });
    globalThis.__api.checkAnswer = async () => ({ correct: true, explanation: 'Right.' });
    await act(async () => { buttons(m.host, 'Submit mastery check')[0]?.click(); });
    await settle();
    const [first, second] = m.sent;
    check('a resend after a refused send is the same sitting: same id, same 4 of 4', !!first?.failed && first.total === 4 && second?.total === 4 && second.score === 4 && !!second.attemptId && second.attemptId === first.attemptId,
        JSON.stringify(m.sent.map(s => ({ failed: s.failed, score: s.score, total: s.total, id: s.attemptId }))));
    m.done();
}
{
    // The same with a verdict that would change if graded again.
    const m = await sit(['RIGHT a', 'RIGHT b', 'RIGHT c', 'RIGHT d', 'WRONG e'], 4, { failFirst: true });
    globalThis.__api.checkAnswer = async () => ({ correct: true, explanation: 'Right.' });
    await act(async () => { buttons(m.host, 'Submit mastery check')[0]?.click(); });
    await settle();
    const [first, second] = m.sent;
    check('...nor is a resend graded again (4 of 5 stays 4 of 5, same id)', !!first?.failed && first.score === 4 && second?.score === 4 && second.total === 5 && second.attemptId === first.attemptId,
        JSON.stringify(m.sent.map(s => ({ failed: s.failed, score: s.score, id: s.attemptId }))));
    m.done();
}
{
    // An answer changed after the refused send is a new sitting: graded afresh, new id.
    const m = await sit(['RIGHT a', 'RIGHT b', 'RIGHT c', 'RIGHT d', 'WRONG e'], 5, { failFirst: true });
    const box = m.host.querySelector('textarea');
    if (box) await typeInto(box, 'RIGHT e');
    await act(async () => { buttons(m.host, 'Submit mastery check')[0]?.click(); });
    await settle();
    const [first, second] = m.sent;
    check('...but an answer changed since is a new sitting (graded again, new id)', !!first?.failed && second?.score === 5 && !!second.attemptId && second.attemptId !== first.attemptId,
        JSON.stringify(m.sent.map(s => ({ failed: s.failed, score: s.score, id: s.attemptId }))));
    m.done();
}
{
    // ...and so is a question reported since: it leaves what is sent.
    const m = await sit(['RIGHT a', 'RIGHT b', 'RIGHT c', 'RIGHT d', 'WRONG e'], 6, { failFirst: true });
    const ref = `q:${saq(4, 6).uuid}`;
    await act(async () => {
        useItemReports.setState(s => ({ byRef: { ...s.byRef, [ref]: { id: 1, ref, kind: 'question', nodeId: 3, projectId: 1, reason: 'wrong_key', note: null, surface: 'check', createdAt: '2026-01-01T00:00:00.000Z', undoneAt: null } } }));
    });
    await act(async () => { buttons(m.host, 'Submit mastery check')[0]?.click(); });
    await settle();
    const [first, second] = m.sent;
    check('...and so is a question reported since (4 of 4 sent, new id)', !!first?.failed && first.total === 5 && second?.total === 4 && second.kept === 4 && !!second.attemptId && second.attemptId !== first.attemptId,
        JSON.stringify(m.sent.map(s => ({ failed: s.failed, total: s.total, kept: s.kept, id: s.attemptId }))));
    m.done();
}

{
    // A code answer reads as a block: the locked editor, painted with the
    // verdict. One that was not marked has no verdict to paint.
    const question = { type: 'code', language: 'ruby', question: 'Print the stage.', correct_answer: 'puts 1', explanation: 'Because.' };
    const m = mount(h(AnswerReviewItem, { question, answer: 'puts 2', correct: false, unmarked: true, explanation: '' }));
    await settle();
    const editor = m.host.querySelector('textarea');
    check('an unmarked code answer is not painted wrong, and stays locked', !m.host.querySelector('[class*="border-red-"]') && !!editor?.readOnly,
        m.host.innerHTML.match(/border-(red|emerald|slate)-\d+/g)?.join(' '));
    m.done();
}

section('4b. a drill');
{
    const rounds = [];
    let reply = { correct: false, graded: false, explanation: 'The AI grader could not be reached.' };
    globalThis.__api = { checkAnswer: async () => reply };
    const spec = { title: 'Stages', modes: ['type'], items: [{ prompt: 'First stage', answer: KEY }], target: { count: 1, secondsPerItem: null } };
    const m = mount(h(DrillPlayer, { spec, onRoundComplete: (r) => rounds.push(r), onDone() { } }));
    await settle();
    await act(async () => { buttons(m.host, 'Start drill')[0]?.click(); });
    await settle();
    const input = () => m.host.querySelector('input[aria-label="Your answer"]');
    await typeInto(input(), 'in the stroma');
    // A real press moves focus to the button; jsdom's click() does not.
    await act(async () => { const b = buttons(m.host, 'Check')[0]; b?.focus(); b?.click(); });
    await settle();
    check('an outage shows no verdict and offers Try again', buttons(m.host, 'Try again').length === 1 && buttons(m.host, 'See results').length === 0,
        m.host.textContent.slice(0, 300));
    check('...says it was not marked', /Not marked/.test(m.host.textContent), m.host.textContent.slice(0, 300));
    check('...and puts the caret back in the answer box', document.activeElement === input(), document.activeElement?.outerHTML?.slice(0, 120));
    reply = { correct: true, explanation: 'Right.' };
    await act(async () => { buttons(m.host, 'Try again')[0]?.click(); });
    await settle();
    await act(async () => { buttons(m.host, 'See results')[0]?.click(); });
    await settle();
    check('Try again marks it, and the round counts it right (no miss written)', rounds.length === 1 && rounds[0].correct === 1 && rounds[0].total === 1, JSON.stringify(rounds));
    check('...and a round marked in full is still a full round', rounds[0]?.full === true, JSON.stringify(rounds));
    m.done();
}
{
    const rounds = [];
    globalThis.__api = { checkAnswer: async () => ({ correct: false, graded: false, unsure: true, explanation: 'It could be read two ways.' }) };
    const spec = { title: 'Stages', modes: ['type'], items: [{ prompt: 'First stage', answer: KEY }], target: { count: 1, secondsPerItem: null } };
    const m = mount(h(DrillPlayer, { spec, onRoundComplete: (r) => rounds.push(r), onDone() { } }));
    await settle();
    await act(async () => { buttons(m.host, 'Start drill')[0]?.click(); });
    await settle();
    await typeInto(m.host.querySelector('input[aria-label="Your answer"]'), 'somewhere green');
    await act(async () => { buttons(m.host, 'Check')[0]?.click(); });
    await settle();
    check('an unsure reply in a drill is no miss either: it says why and offers Try again', buttons(m.host, 'Try again').length === 1 && /read two ways/.test(m.host.textContent),
        m.host.textContent.slice(0, 300));
    m.done();
}
{
    // The checker stays out: the item can be skipped, unscored, and the round
    // goes on to the next one.
    const rounds = [];
    let reply = { correct: false, graded: false, explanation: 'The AI grader could not be reached.' };
    globalThis.__api = { checkAnswer: async () => reply };
    const spec = { title: 'Stages', modes: ['type'], items: [{ prompt: 'First stage', answer: KEY }, { prompt: 'Second stage', answer: KEY }], target: { count: 2, secondsPerItem: null } };
    const m = mount(h(DrillPlayer, { spec, onRoundComplete: (r) => rounds.push(r), onDone() { } }));
    await settle();
    await act(async () => { buttons(m.host, 'Start drill')[0]?.click(); });
    await settle();
    const input = () => m.host.querySelector('input[aria-label="Your answer"]');
    await typeInto(input(), 'in the stroma');
    await act(async () => { buttons(m.host, 'Check')[0]?.click(); });
    await settle();
    check('a drill item with no verdict can be skipped', buttons(m.host, 'Skip').length === 1, m.host.textContent.slice(0, 300));
    await act(async () => { buttons(m.host, 'Skip')[0]?.click(); });
    await settle();
    reply = { correct: true, explanation: 'Right.' };
    await typeInto(input(), 'in the thylakoids');
    await act(async () => { buttons(m.host, 'Check')[0]?.click(); });
    await settle();
    await act(async () => { buttons(m.host, 'See results')[0]?.click(); });
    await settle();
    check('...and the round scores only the item that was marked', rounds.length === 1 && rounds[0].correct === 1 && rounds[0].total === 1, JSON.stringify(rounds));
    // Half the round answered is no evidence for the topic: 1 of 1 would read
    // as the whole drill known. The container records only full rounds.
    check('...but a round with a skipped item is not a full round (not recorded as mastery)', rounds[0]?.full === false, JSON.stringify(rounds));
    check('...and the results say why it was not scored', /an answer was skipped \(not scored\)/.test(m.host.textContent), m.host.textContent.slice(0, 300));
    m.done();
}
{
    // The report dialog opened while the check runs: a check that comes back
    // with no verdict leaves focus in the dialog, not in the answer box behind it.
    let answer;
    globalThis.__api = { checkAnswer: () => new Promise(r => { answer = r; }) };
    const spec = { title: 'Stages', modes: ['type'], items: [{ prompt: 'First stage', answer: KEY, cardId: 5 }], target: { count: 1, secondsPerItem: null } };
    const m = mount(h(DrillPlayer, { spec, onRoundComplete() { }, onDone() { } }));
    await settle();
    await act(async () => { buttons(m.host, 'Start drill')[0]?.click(); });
    await settle();
    const input = () => m.host.querySelector('input[aria-label="Your answer"]');
    await typeInto(input(), 'in the stroma');
    await act(async () => { const b = buttons(m.host, 'Check')[0]; b?.focus(); b?.click(); });
    await act(async () => { const f = buttons(m.host, 'This is wrong')[0]; f?.focus(); f?.click(); });
    await settle();
    const opened = !!document.querySelector('[role="dialog"]');
    await act(async () => { answer?.({ correct: false, graded: false, explanation: 'The AI grader could not be reached.' }); });
    await settle();
    check('a check with no verdict that returns under the report dialog leaves the caret out of the answer box', opened && document.activeElement !== input(),
        `${opened} ${document.activeElement?.outerHTML?.slice(0, 120)}`);
    await act(async () => { buttons(document.body, 'Cancel')[0]?.click(); });
    await settle();
    check('...nor takes it there when the dialog closes (focus goes back to the flag)', !document.querySelector('[role="dialog"]') && document.activeElement !== input(),
        document.activeElement?.outerHTML?.slice(0, 120));
    m.done();
}

section('4c. placement');
{
    const question = { index: 0, nodeId: 5, nodeTitle: 'Light reactions', phaseTitle: 'Plants', type: 'short_answer', question: 'Where does the first stage happen?', verified: true, answered: false, correct: null };
    const probe = { id: 9, projectId: 1, state: 'ready', error: null, total: 2, answeredCount: 0, questions: [question, { ...question, index: 1, question: 'And the second?' }] };
    let reply = { ungraded: true, correct: false, explanation: '', correctAnswer: '', probe };
    globalThis.__api = {
        getPlacement: async () => ({ available: true, probe, summary: null }),
        answerPlacement: async () => reply,
    };
    const m = mount(h(PlacementModal, { isOpen: true, onClose() { }, projectId: 1, projectName: 'Plants' }));
    await settle();
    const box = m.host.querySelector('textarea');
    if (box) await typeInto(box, 'in the stroma');
    await act(async () => { buttons(m.host, 'Answer')[0]?.click(); });
    await settle();
    const text = m.host.textContent;
    check('an outage shows no verdict and keeps the answer box', !/You already have this one\.|We'll cover this one\./.test(text) && !!m.host.querySelector('textarea') && buttons(m.host, 'Try again').length === 1,
        text.slice(0, 400));
    check('...and says it does not count either way', /Not marked/.test(text) && /does not count either way/.test(text), text.slice(0, 400));
    reply = { correct: true, explanation: 'Right.', correctAnswer: KEY, probe: { ...probe, answeredCount: 1, questions: [{ ...question, answered: true, correct: true }, probe.questions[1]] } };
    await act(async () => { buttons(m.host, 'Try again')[0]?.click(); });
    await settle();
    check('Try again sends it and the verdict comes back', !/Not marked/.test(m.host.textContent) && buttons(m.host, 'Try again').length === 0, m.host.textContent.slice(0, 300));
    m.done();
}

section('4d. a placement answer the server does not save');
{
    const question = { index: 0, nodeId: 5, nodeTitle: 'Light reactions', phaseTitle: 'Plants', type: 'short_answer', question: 'Where does the first stage happen?', verified: true, answered: false, correct: null };
    const probe = { id: 9, projectId: 1, state: 'ready', error: null, total: 2, answeredCount: 0, questions: [question, { ...question, index: 1, question: 'And the second?' }] };
    let calls = 0;
    globalThis.__api = {
        getPlacement: async () => ({ available: true, probe, summary: null }),
        answerPlacement: async () => {
            if (++calls === 1) throw new Error('The server dropped the answer');
            return { correct: true, explanation: 'Right.', correctAnswer: KEY, probe: { ...probe, answeredCount: 1, questions: [{ ...question, answered: true, correct: true }, probe.questions[1]] } };
        },
    };
    const m = mount(h(PlacementModal, { isOpen: true, onClose() { }, projectId: 1, projectName: 'Plants' }));
    await settle();
    const send = async () => {
        const box = m.host.querySelector('textarea');
        if (box) await typeInto(box, 'in the stroma');
        await act(async () => { buttons(m.host, 'Answer')[0]?.click(); });
        await settle();
    };
    await send();
    check('an answer that is not saved says why', m.host.textContent.includes('The server dropped the answer'), m.host.textContent.slice(0, 300));
    await send();
    check('...and it is gone after the next try', calls === 2 && !m.host.textContent.includes('The server dropped the answer'), m.host.textContent.slice(0, 300));
    m.done();
}

console.log(`\n${pass} passed, ${fail} failed`);
stub.close();
process.exit(fail ? 1 : 0);
