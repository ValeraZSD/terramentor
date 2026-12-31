#!/usr/bin/env node
/**
 * tools/check-pass-close-gates.mjs — a passed mastery check finishes its topic
 * however the result screen is left.
 *
 *   node tools/check-pass-close-gates.mjs [--root DIR]
 *
 * The result of a pass said "You proved it — this topic will be marked
 * completed." Only Continue kept that promise: the X in the header and Escape
 * went to onClose, which closes the dialog and writes nothing, so a learner
 * who passed and closed the window found the topic still offered under
 * "Next" (a report from a learner on 1.4.0-nightly, 5 Nov 2026: two topics,
 * 10/10 and 9/10, left open that way). Continue sits below the review of
 * every answer, often out of sight; the X never is.
 *
 * Mounts the real MasteryGateModal in jsdom (only `../api`, the store, i18n
 * and the markdown renderer stubbed), passes a check, and leaves the result
 * every way there is. --root runs the same cases against another checkout's
 * components: before the fix the X and Escape cases fail.
 */
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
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

// The server half runs on a scratch library, set here before any server
// module is imported (a shell prefix has silently failed to apply before).
const scratch = mkdtempSync(join(tmpdir(), 'check-pass-close-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || !detail ? '' : `  (${detail})`}`);
};

// ---------------------------------------------------------------------------
// The server: the pass completes its topic in the write that records it, so
// nothing after the result (a closed window, a killed app, a shut-down PC)
// can leave a passed topic open.
console.log('--- the server: a pass is a completed topic ---');
{
    const S = pathToFileURL(join(ROOT, 'server') + '/').href;
    const { default: db } = await import(S + 'database.js');
    if (!process.env.DB_PATH.startsWith(scratch)) throw new Error('refusing: not the scratch library');
    const { recordMasteryCheck } = await import(S + 'masteryCheck.js');
    const { vecAvailable } = await import(S + 'database.js');
    const { ensureVecTable } = await import(S + 'embeddings.js');
    const pid = Number(db.prepare(`INSERT INTO projects (name) VALUES ('Fixture: checks')`).run().lastInsertRowid);
    const addNode = (title, { status = 'in_progress', parent = null, completedAt = null } = {}) => Number(db.prepare(
        'INSERT INTO nodes (project_id, parent_id, title, status, completed_at) VALUES (?, ?, ?, ?, ?)',
    ).run(pid, parent, title, status, completedAt).lastInsertRowid);
    const bankFor = (nodeId) => {
        const qs = [0, 1, 2, 3].map(i => ({ type: 'multiple_choice', question: `${nodeId}: ${i} + 2?`, options: ['1', '2', '3', '4'], correct_answer: '4', explanation: 'Sum.', uuid: `n${nodeId}-q${i}` }));
        const quizId = Number(db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)').run(nodeId, 'Bank', JSON.stringify(qs)).lastInsertRowid);
        return { qs, quizId };
    };
    let seq = 0;
    const sit = (nodeId, right, attemptId = `gate-attempt-${++seq}`) => {
        const { qs, quizId } = bankFor(nodeId);
        const asked = qs.map((q, i) => ({ quizId, index: i, uuid: q.uuid, correct: i < right }));
        return recordMasteryCheck({ nodeId, score: right, total: qs.length, questions: qs, asked, attemptId });
    };
    const row = (id) => db.prepare('SELECT status, completed_at FROM nodes WHERE id = ?').get(id);
    const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

    const open = addNode('Long and short vowels');
    const first = sit(open, 4, 'same-attempt');
    check('a passed check completes its open topic in the same write', first.outcome.passed === true && row(open).status === 'completed',
        JSON.stringify({ outcome: first.outcome.passed, row: row(open) }));
    check('...stamps completed_at as an ISO timestamp', ISO.test(row(open).completed_at ?? ''), row(open).completed_at);
    check('...and says so in its answer (completed: true)', first.outcome.completed === true, JSON.stringify(first.outcome.completed));
    const stamp = row(open).completed_at;
    const again = sit(open, 4, 'same-attempt');
    check('the same attempt sent again writes nothing and answers the same', again.duplicate === true && again.outcome.completed === true && row(open).completed_at === stamp);

    const failed = addNode('Greetings');
    const f = sit(failed, 1);
    check('a failed check leaves its topic as it was', f.outcome.passed === false && row(failed).status === 'in_progress' && f.outcome.completed === false,
        JSON.stringify({ passed: f.outcome.passed, row: row(failed), completed: f.outcome.completed }));

    const early = '2026-01-02T03:04:05.000Z';
    const done = addNode('The alphabet', { status: 'completed', completedAt: early });
    const retake = sit(done, 4);
    check('a passed retake keeps the date the topic was first completed', retake.outcome.completed === true && row(done).completed_at === early, JSON.stringify(row(done)));
    const failedRetake = addNode('Numbers', { status: 'completed', completedAt: early });
    sit(failedRetake, 0);
    check('a failed retake does not reopen a completed topic', row(failedRetake).status === 'completed' && row(failedRetake).completed_at === early, JSON.stringify(row(failedRetake)));

    const skipped = addNode('Diphthongs', { status: 'skipped' });
    sit(skipped, 4);
    check('a pass on a skipped topic completes it (it is proven now)', row(skipped).status === 'completed', JSON.stringify(row(skipped)));

    const section = addNode('Sounds');
    addNode('A topic inside', { parent: section });
    const onSection = sit(section, 4);
    check('a section is never completed by a check written against it', row(section).status === 'in_progress' && onSection.outcome.completed === false, JSON.stringify(row(section)));

    const thin = addNode('Too few checked');
    const sitTwo = (nodeId, attemptId) => {
        const { qs, quizId } = bankFor(nodeId);
        return recordMasteryCheck({ nodeId, score: 2, total: 2, questions: qs.slice(0, 2), asked: qs.slice(0, 2).map((q, i) => ({ quizId, index: i, uuid: q.uuid, correct: true })), attemptId });
    };
    const tooFew = sitTwo(thin, 'thin');
    check('a check too small to count completes nothing', tooFew.outcome.unproven === true && row(thin).status === 'in_progress', JSON.stringify(tooFew.outcome));
    // A screen that had said "completed" of it goes by this.
    const thinDone = addNode('Too few checked, completed before', { status: 'completed', completedAt: early });
    const tooFewDone = sitTwo(thinDone, 'thin-done');
    check('...and says whether its topic is completed all the same', tooFew.outcome.completed === false && tooFewDone.outcome.unproven === true && tooFewDone.outcome.completed === true && row(thinDone).completed_at === early, JSON.stringify([tooFew.outcome, tooFewDone.outcome]));

    // The Atlas draws every topic that has a vector, passed or not. What a
    // pass changes there is the topic's own mark, once: the result says so
    // only then (`filled_on_atlas`).
    const filled = (nodeId, right) => sit(nodeId, right).outcome.filled_on_atlas;
    check('a passed topic with no place on the Atlas is not said to be filled in there', filled(addNode('Unmapped'), 4) === false);
    if (!vecAvailable) console.log('SKIPPED: sqlite-vec is not available, so no topic has a place on the Atlas here');
    else {
        ensureVecTable(4, 'vec_nodes');
        const map = (nodeId) => { db.prepare('INSERT INTO vec_nodes (rowid, embedding) VALUES (?, ?)').run(BigInt(nodeId), JSON.stringify([1, 0, 0, 0])); return nodeId; };
        const mapped = map(addNode('Mapped'));
        check('a failed check fills nothing in', filled(mapped, 1) === false);
        check('the first pass of a mapped topic fills it in', filled(mapped, 4) === true);
        check('a retake changes nothing there', filled(mapped, 4) === false);
        const old = Number(db.prepare(`INSERT INTO projects (name, status) VALUES ('Fixture: put away', 'archived')`).run().lastInsertRowid);
        const away = map(addNode('In an archived course'));
        db.prepare('UPDATE nodes SET project_id = ? WHERE id = ?').run(old, away);
        check('an archived course is not on the Atlas', filled(away, 4) === false);
        db.prepare(`INSERT INTO settings (key, value) VALUES ('embedding_enabled', 'false') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
        check('...nor is anything with semantic search switched off', filled(map(addNode('Search is off')), 4) === false);
    }
}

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
const cacheDir = join(repo, 'node_modules', '.cache');
mkdirSync(cacheDir, { recursive: true });
// The ring of the checkout under test; one from before the ring has none, and its ring cases fail.
const ringFile = join(ROOT, 'src', 'utils', 'checkRing.ts');
const out = join(mkdtempSync(join(cacheDir, 'check-pass-close-gates-')), 'bundle.cjs');
await esbuild.build({
    stdin: {
        contents: `export { default as MasteryGateModal } from '${join(compRoot, 'MasteryGateModal.tsx').replace(/\\/g, '/')}';
            ${existsSync(ringFile) ? `export * as ring from '${ringFile.replace(/\\/g, '/')}';` : 'export const ring = null;'}`,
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
const { MasteryGateModal, ring } = require(out);
const h = React.createElement;
const act = (fn) => React.act(fn);
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 40)); });
globalThis.__setState({ projects: [], nodes: [], searchProviders: [], addToast() { }, aiProvider: 'openai', aiModel: 'stub' });

// `set` keeps one case's questions apart from another's: a report filed in one
// case stays in the report store for the rest of the run.
const mcq = (i, set = 0) => ({ type: 'multiple_choice', question: `Question ${i}?`, options: ['3', '4', '5', '6'], correct_answer: '4', explanation: 'Two and two.', quizId: 7, index: i, uuid: `${set}000000${i}-0000-4000-8000-000000000000` });
const buttons = (host, label) => [...host.querySelectorAll('button')].filter(b => b.textContent.trim() === label || b.getAttribute('aria-label') === label);

/**
 * Open a check on a topic with status `status`, answer every question with
 * `answer` and submit; the server says `passed`. Returns the mounted dialog
 * and a log of which callback each way out called.
 */
async function sitCheck({ status = 'in_progress', answer = '4', passed = true, set = 0, size = 4, before = null, props: more = {}, reply = {}, ask = mcq } = {}) {
    const calls = [];
    globalThis.__api = {
        drawMasteryCheck: async () => ({ size, bankSize: size, unverified: 0, minQuestions: 4, status, questions: Array.from({ length: size }, (_, i) => ask(i, set)) }),
        submitMasteryCheck: async (_p, _n, score, total) => ({ passed, pass_threshold: 0.8, score, total, completed: passed || status === 'completed', ...reply }),
    };
    const host = document.createElement('div'); document.body.append(host);
    const root = createRoot(host);
    const props = {
        isOpen: true, nodeId: 3, nodeTitle: 'Vowels', projectId: 1, advisory: false,
        onClose: () => calls.push('close'),
        // `passed` means onPassed was told the server already completed the
        // topic, so the store refreshes rather than writing it again.
        onPassed: (written, proven) => { calls.push(written === true ? 'passed' : 'passed, to be written'); calls.proven = proven; },
        onSkip: () => calls.push('skip'),
        onMarkAnyway: () => calls.push('markAnyway'),
        ...more,
    };
    act(() => root.render(h(MasteryGateModal, props)));
    await settle();
    if (before) await before(host);
    for (let i = 0; i < size; i++) {
        act(() => { buttons(host, [answer].flat()[i] ?? [answer].flat()[0])[0]?.click(); });
        if (i < size - 1) act(() => { buttons(host, 'Next')[0]?.click(); });
    }
    await act(async () => { buttons(host, 'Submit mastery check')[0]?.click(); });
    await settle();
    return { host, calls, done: () => { act(() => root.unmount()); host.remove(); } };
}
/** Report the check's first question from the flag on screen. */
async function reportFirst(host, set) {
    const ref = `q:${mcq(0, set).uuid}`;
    globalThis.__api.itemReportTarget = () => Promise.resolve({ item: null, kind: 'question', canRewrite: false, report: null });
    globalThis.__api.reportItem = () => Promise.resolve({ report: { id: 9, ref, kind: 'question', reason: 'wrong', note: null, surface: 'quiz', editable: false, undoneAt: null, canRewrite: false, rewrite: null } });
    await act(async () => { host.querySelector('button[aria-label="This is wrong"]')?.click(); });
    await settle();
    await act(async () => { [...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === 'Report')?.click(); });
    await settle();
}
/** The footer's buttons on a result, in order. */
const footer = (host) => [...host.querySelectorAll('button')].map(b => b.textContent.trim()).filter(x => ['Study more', 'Skip topic', 'Mark done without the check', 'Retry the mastery check', 'Continue'].includes(x));
const pressEscape = (host) => act(() => {
    const dialog = host.querySelector('[role="dialog"]');
    (dialog ?? document).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
});

console.log('--- a pass, left each way ---');
{
    const m = await sitCheck();
    // Fixture check: it passes before the fix too, so it detects nothing here.
    check('the passed result is on screen', /Mastery check passed/.test(m.host.textContent), m.host.textContent.slice(0, 200));
    check('...and says the topic IS completed, not that it will be', /This topic is marked completed/.test(m.host.textContent) && !/will be marked/.test(m.host.textContent), m.host.textContent.slice(0, 300));
    act(() => { buttons(m.host, 'Continue')[0]?.click(); });
    check('Continue finishes the topic', m.calls.join() === 'passed', m.calls.join());
    check('...and says it is proven', m.calls.proven === true, String(m.calls.proven));
    m.done();
}
{
    const m = await sitCheck();
    act(() => { buttons(m.host, 'Close')[0]?.click(); });
    check('the X finishes the topic too, never a bare close', m.calls.join() === 'passed', m.calls.join() || 'nothing called');
    m.done();
}
{
    const m = await sitCheck();
    pressEscape(m.host);
    check('Escape finishes the topic too, never a bare close', m.calls.join() === 'passed', m.calls.join() || 'nothing called');
    m.done();
}

console.log('--- a pass, then a question reported on the result screen ---');
// The server completed the topic with the pass. A report filed afterwards
// leaves three graded answers of a four-question check, too few to count, so
// the screen's own score no longer passes. The topic is still completed, so
// every way out must still take the refresh path, not a bare close, and none
// offers to skip or complete what is completed.
for (const [set, way, leaveBy] of [[1, 'the X', (host) => act(() => { buttons(host, 'Close')[0]?.click(); })], [2, 'Escape', pressEscape], [3, 'Study more', (host) => act(() => { buttons(host, 'Study more')[0]?.click(); })]]) {
    const m = await sitCheck({ set });
    await reportFirst(m.host, set);
    const reported = !!m.host.querySelector('button[aria-label="Undo report"]');
    check(`reported after the pass (${way}): the report is filed and the screen says the topic stays completed`,
        reported && /The topic stays completed/.test(m.host.textContent), `reported ${reported}; ${m.host.textContent.slice(0, 300)}`);
    check('...with no way past a topic that is completed', footer(m.host).join() === 'Study more,Retry the mastery check', footer(m.host).join());
    leaveBy(m.host);
    check(`...and ${way} still finishes the topic, never a bare close`, m.calls.join() === 'passed', m.calls.join() || 'nothing called');
    check('...and no longer says it is proven', m.calls.proven === false, String(m.calls.proven));
    m.done();
}

{
    // Four of five passes at 80%; without one of the right ones it is three of four.
    const m = await sitCheck({ set: 6, size: 5, answer: ['4', '4', '4', '4', '3'] });
    await reportFirst(m.host, 6);
    check('a report that takes the score under the bar: the ring asks for nothing more on a completed topic',
        /Not yet mastered/.test(m.host.textContent) && /The topic stays completed/.test(m.host.textContent) && !/more\s*to pass/.test(m.host.textContent), m.host.textContent.slice(0, 400));
    m.done();
}

console.log('--- why the score counts fewer than were asked ---');
// A question reported before Submit is not read back in the list at all; one
// reported on the result has its row far below the score.
{
    const LEFT_OUT = /1 questions? you reported as wrong (is|are) left out\./;
    const m = await sitCheck({ set: 4, size: 6, before: host => reportFirst(host, 4) });
    check('reported before Submit: the score counts five of six and says why',
        m.host.textContent.includes('You scored 5/5 (100%)') && LEFT_OUT.test(m.host.textContent), m.host.textContent.slice(0, 400));
    m.done();
    const after = await sitCheck({ set: 5, size: 6 });
    await reportFirst(after.host, 5);
    check('...and the same for one reported on the result',
        after.host.textContent.includes('You scored 5/5 (100%)') && LEFT_OUT.test(after.host.textContent), after.host.textContent.slice(0, 400));
    after.done();
}

// Controls. Before the fix the X and Escape only ever closed, so every
// "only closes" case below passes on that code too. They guard the other way:
// that a check which finished nothing never takes the pass path.
console.log('--- Escape before anything is answered ---');
{
    // A row to put in order arrives with an order in it, which is no answer yet.
    const order = (i, set) => ({ ...mcq(i, set), type: 'sequence', options: [], items: ['b', 'a', 'c'], correct_answer: '["a","b","c"]' });
    const m = await sitCheck({ ask: order, set: 40, before: (host) => pressEscape(host) });
    check('a check opened on questions to put in order still closes', m.calls[0] === 'close', m.calls.join() || 'nothing called');
    m.done();
    const answered = await sitCheck({ set: 41, before: (host) => { act(() => { buttons(host, '4')[0]?.click(); }); pressEscape(host); } });
    check('control: with an answer given it does not', answered.calls[0] !== 'close', answered.calls.join());
    answered.done();
}

console.log('--- nothing to finish (controls) ---');
{
    const m = await sitCheck({ answer: '3', passed: false });
    check('a failed result is on screen', /Not yet mastered/.test(m.host.textContent), m.host.textContent.slice(0, 200));
    act(() => { buttons(m.host, 'Close')[0]?.click(); });
    check('the X after a FAILED check only closes', m.calls.join() === 'close', m.calls.join());
    m.done();
}
{
    const m = await sitCheck({ answer: '3', passed: false });
    pressEscape(m.host);
    check('Escape after a FAILED check only closes', m.calls.join() === 'close', m.calls.join());
    m.done();
}
{
    const m = await sitCheck({ status: 'completed' });
    check('a retake says the topic stays completed', /The topic stays completed/.test(m.host.textContent), m.host.textContent.slice(0, 200));
    act(() => { buttons(m.host, 'Close')[0]?.click(); });
    check('the X after a passed RETAKE only closes (the topic is already completed)', m.calls.join() === 'close', m.calls.join());
    m.done();
}
{
    // Half-answered, the X is the deliberate way out and must stay a close.
    const calls = [];
    globalThis.__api = { drawMasteryCheck: async () => ({ size: 4, bankSize: 4, unverified: 0, minQuestions: 4, status: 'in_progress', questions: [0, 1, 2, 3].map(mcq) }) };
    const host = document.createElement('div'); document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(h(MasteryGateModal, { isOpen: true, nodeId: 3, nodeTitle: 'Vowels', projectId: 1, onClose: () => calls.push('close'), onPassed: () => calls.push('passed') })));
    await settle();
    act(() => { buttons(host, '4')[0]?.click(); });
    act(() => { buttons(host, 'Close')[0]?.click(); });
    check('the X before Submit only closes', calls.join() === 'close', calls.join());
    act(() => root.unmount()); host.remove();
}

console.log('--- what the result says and offers ---');
const asked = (host) => [...host.textContent.matchAll(/Question (\d)\?/g)].map(m => m[1]).join('');
{
    // Two of four right, 80% to pass: four of four are needed.
    const m = await sitCheck({ answer: ['4', '3', '4', '3'], passed: false, props: { advisory: true } });
    check('not passed: says how many more answers pass it', /2 more/.test(m.host.textContent) && /to pass/.test(m.host.textContent), m.host.textContent.slice(0, 300));
    check('...the missed questions come first, each group in the order asked', asked(m.host) === '1302', asked(m.host));
    m.done();
}
{
    // Five of eight right is two short; the server left a missed one out and
    // judged five of seven, which is one short.
    const m = await sitCheck({ size: 8, answer: ['4', '4', '4', '4', '4', '3', '3', '3'], passed: false, reply: { proven_score: 5, proven_total: 7 } });
    check('...counted as the server judged the check', /1 more/.test(m.host.textContent), m.host.textContent.slice(0, 300));
    m.done();
}
{
    // The same check on a server that names the ones it counted: the ring and the score hold those alone.
    const getContext = window.HTMLCanvasElement.prototype.getContext;
    const pieces = async (opts) => {
        let corners = 0;
        window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (_, k) => (k === 'clearRect' ? () => { corners = 0; } : k === 'arcTo' ? () => { corners++; } : k === 'createLinearGradient' ? () => ({ addColorStop() { } }) : () => { }), set: () => true });
        const m = await sitCheck({ passed: false, ...opts });
        const text = m.host.textContent;
        m.done();
        return { corners, text };
    };
    const [seven, eight] = [await pieces({ size: 7, answer: ['4', '4', '4', '4', '4', '3', '3'] }), await pieces({ size: 8, answer: ['4', '4', '4', '4', '4', '3', '3', '3'] })];
    const judged = await pieces({ size: 8, answer: ['4', '4', '4', '4', '4', '3', '4', '3'], reply: { proven_score: 5, proven_total: 7, counted: [0, 1, 2, 3, 4, 5, 7] } });
    window.HTMLCanvasElement.prototype.getContext = getContext;
    check('...the ring has a piece only for a question the server counted', seven.corners > 0 && seven.corners !== eight.corners && judged.corners === seven.corners, `${judged.corners}, 7: ${seven.corners}, 8: ${eight.corners}`);
    check('...and the score under it is out of the same questions', /You scored 5\/7/.test(judged.text) && /1 more/.test(judged.text), judged.text.slice(0, 300));
}
// Two buttons under a result that did not pass, and no way out lost: one way
// past the topic where there is one, else back to study; the X always leaves.
for (const [name, opts, want, pressed] of [
    ['the check is advice (both ways past on offer)', { props: { advisory: true } }, 'Mark done without the check', 'markAnyway'],
    ['the check is required', { props: { advisory: false } }, 'Skip topic', 'skip'],
    ['the check is advice and the topic cannot be skipped', { props: { advisory: true, onSkip: undefined } }, 'Mark done without the check', 'markAnyway'],
    ['neither way past is on offer', { props: { advisory: false, onSkip: undefined } }, 'Study more', 'close'],
    ['a retake', { status: 'completed', props: { advisory: true } }, 'Study more', 'close'],
]) {
    const m = await sitCheck({ answer: '3', passed: false, ...opts });
    check(`not passed, ${name}: "${want}" and Retry`, footer(m.host).join() === `${want},Retry the mastery check`, footer(m.host).join());
    act(() => { buttons(m.host, want)[0]?.click(); });
    check('...and it does what it says', m.calls.join() === pressed, m.calls.join());
    m.done();
}
for (const [name, opts, shown] of [
    ['a first pass the server says is filled in', { reply: { filled_on_atlas: true } }, true],
    ['a pass with no place on the Atlas', { reply: { filled_on_atlas: false } }, false],
    ['a pass on a server that does not say', {}, false],
    ['a failed check', { answer: '3', passed: false, reply: { filled_on_atlas: false } }, false],
]) {
    const m = await sitCheck({ ...opts, props: { onShowOnAtlas: () => m.calls.push('atlas') } });
    const link = buttons(m.host, 'This topic is now filled in on your Atlas')[0];
    check(`${name}: the Atlas line is ${shown ? 'there' : 'not there'}`, !!link === shown);
    if (link) {
        act(() => link.click());
        check('...and it finishes the topic before it opens the Atlas', m.calls.join() === 'passed,atlas', m.calls.join());
    }
    m.done();
}

console.log('--- the Atlas line opens the map on the topic ---');
// The real Atlas page with its canvas swapped for one that notes where it was
// asked to fly. `list` is what the list scrolled to: jsdom lays nothing out.
{
    const bundle = (await esbuild.build({
        stdin: {
            contents: `
                import AtlasView from './src/components/AtlasView';
                import { useStore } from './src/store';
                import { createElement as h, act, StrictMode } from 'react'; import { createRoot } from 'react-dom/client';
                import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
                function Where() { window.__at = useLocation(); window.__go = useNavigate(); return null; }
                function Page() { return useLocation().pathname === '/atlas' ? h(AtlasView) : null; }
                window.__gate = { act, useStore, mount: (el, entries) => { const r = createRoot(el); act(() => r.render(h(StrictMode, null, h(MemoryRouter, { initialEntries: entries, initialIndex: entries.length - 1 }, h(Where), h(Page))))); return r; } };`,
            resolveDir: ROOT, loader: 'tsx',
        },
        bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
        define: { 'process.env.NODE_ENV': '"development"' },
        loader: { '.css': 'empty', '.svg': 'dataurl' },
        nodePaths: [join(repo, 'node_modules')],
        plugins: [{
            name: 'no-canvas', setup(b) {
                b.onLoad({ filter: /[\\/]atlas[\\/]GlobeMap\.tsx$/ }, () => ({
                    loader: 'tsx', resolveDir: join(ROOT, 'src/components/atlas'),
                    contents: `import { forwardRef, useImperativeHandle } from 'react';
                        export default forwardRef(function GlobeMap(props, ref) {
                            useImperativeHandle(ref, () => ({ flyTo: id => window.__flights.push(id), canvas: () => null, dismissCard: () => false, followJourney() { }, journeyAt: () => null, frameOnCourse: (course) => { (window.__framed ??= []).push([course.projectId, props.trace?.projectId ?? null].join('/')); } }));
                            return <div data-map={String(props.selectedId)}>{props.player}</div>;
                        });`,
                }));
                b.onLoad({ filter: /[\\/]utils[\\/]scrollWithin\.ts$/ }, () => ({
                    loader: 'ts', contents: `export const scrollIntoViewWithin = (el) => { window.__rows.push(el ? el.textContent : null); }; export const scrollRailTo = () => { };`,
                }));
            },
        }],
    })).outputFiles[0].text;
    const topic = (id) => ({ id, title: `Topic ${id}`, projectId: 1, projectName: 'Course', status: 'in_progress', x: 0, y: 0 });
    const region = (id, ids) => ({
        id, signature: `s${id}`, label: `Region ${id}`, medoidLabel: `Region ${id}`, labelSource: 'model', size: ids.length, x: id, y: 0, r: 1,
        topics: ids.map(topic), projects: [{ id: 1, name: 'Course', color: '#7c3aed', count: ids.length }],
        mastery: { proven: 1, learning: 0, untouched: ids.length - 1, score: 0.5 },
    });
    const MAP = { available: true, regions: [region(0, [1, 2]), region(1, [3, 10, 4])], bridges: [], next: [], topicCount: 5, projectCount: 1, stats: {}, links: [] };
    const NONE = { available: false, reason: 'No topics have been mapped yet.', regions: [], bridges: [], next: [] };
    /** The page at `entries`' last address, the server's atlas being `atlas`. */
    const atlasPage = async (entries, atlas, width = 1280, shown = null) => {
        const d = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
        const w = d.window;
        w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
        w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
        Object.defineProperty(w.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width });
        w.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: width, bottom: 700, width, height: 700 });
        w.IS_REACT_ACT_ENVIRONMENT = true; w.MessageChannel = MessageChannel;
        w.__flights = []; w.__rows = []; w.__framed = [];
        // The courses this device's map has shown before.
        if (shown) w.localStorage.setItem('terramentor-map-seen', JSON.stringify(shown));
        let held = null, drawnAnew = null;
        // How long each request may take, and a way to have that time over.
        const limits = [], clock = w.setTimeout.bind(w);
        w.setTimeout = (fn, ms, ...rest) => { if (ms >= 30_000) limits.push({ fn, ms }); return clock(fn, ms, ...rest); };
        w.fetch = async (url, init) => {
            if (/\/atlas\/redraw$/.test(String(url))) {
                const limit = limits.at(-1);
                drawnAnew.asked = (drawnAnew.asked ?? 0) + 1;
                (drawnAnew.presses ??= []).push(JSON.parse(init.body).press);
                drawnAnew.patience = limit.ms; drawnAnew.giveUp = limit.fn;
                const over = new Promise((_, no) => init.signal.addEventListener('abort', () => no(new w.DOMException('aborted', 'AbortError'))));
                const map = await Promise.race([drawnAnew.answer, over]);
                return new Response(JSON.stringify(map === 'refused' ? { error: 'Not now' } : map), { status: map === 'refused' ? 409 : 200, headers: { 'content-type': 'application/json' } });
            }
            const isAtlas = /\/atlas(\?|$)/.test(String(url));
            const mine = isAtlas && held;
            if (mine) await mine.wait;
            const body = mine ? mine.body : isAtlas ? atlas : {};
            if (body === 'gone') throw new TypeError('Failed to fetch');
            return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
        };
        w.eval(bundle);
        const flush = () => w.__gate.act(() => new Promise(r => setTimeout(r, 80)));
        let root = w.__gate.mount(w.document.getElementById('root'), entries);
        await flush();
        const at = () => w.__at.pathname + w.__at.search;
        return { w, flush, at,
            /** The server answers nothing about the atlas until `release`, then `next`. */
            hold: () => { let open; held = { wait: new Promise(r => { open = r; }) }; const mine = held; return async (next, then = next) => { mine.body = next; atlas = then; if (held === mine) held = null; open(); await flush(); }; },
            /** Press "Redraw the map" and say yes: the server draws until `release(map)`. */
            redraw: async () => {
                let open; drawnAnew = { answer: new Promise(r => { open = r; }) };
                await w.__gate.act(async () => { w.__gate.useStore.setState({ showConfirm: async () => true }); });
                await w.__gate.act(async () => { [...w.document.querySelectorAll('button')].find(b => /Redraw the map/.test(b.textContent)).click(); });
                const mine = drawnAnew;
                return Object.assign(async (next) => { open(next); await flush(); }, { giveUp: async () => { await w.__gate.act(async () => { mine.giveUp(); }); await flush(); } });
            },
            askedAnew: () => drawnAnew.asked,
            presses: () => drawnAnew.presses,
            /** The redraw's time is over before the server is done with it. */
            giveUp: async () => { await w.__gate.act(async () => { drawnAnew.giveUp(); }); await flush(); return drawnAnew.patience; },
            go: async (to, opts) => { await w.__gate.act(async () => { w.__go(to, opts); }); await flush(); },
            map: () => w.document.querySelector('[data-map]')?.dataset.map, text: () => w.document.body.textContent,
            again: async (e, next) => { atlas = next; w.__gate.act(() => root.unmount()); w.__flights.length = w.__rows.length = 0; root = w.__gate.mount(w.document.getElementById('root'), e); await flush(); },
            close: () => { w.__gate.act(() => root.unmount()); w.close(); } };
    };
    for (const [size, width] of [['computer', 1280], ['phone', 390]]) {
        const p = await atlasPage(['/project/1/study/10', '/atlas?topic=10'], MAP, width);
        check(`${size}: the map flies to the topic's region once and has it selected`, p.w.__flights.join() === '1' && p.map() === '1', `${p.w.__flights} / ${p.map()}`);
        check(`${size}: the topic is out of the address, so a reload opens the map plain`, p.at() === '/atlas', p.at());
        for (let i = 0; i < 40 && p.w.__rows.length < 2; i++) await p.flush();
        if (size === 'computer') check('computer: the list goes to the region, then to the row of the topic itself', /Region 1/.test(p.w.__rows.at(-2)) && /Topic 10/.test(p.w.__rows.at(-1)) && !/Topic 3/.test(p.w.__rows.at(-1)), JSON.stringify(p.w.__rows));
        await p.w.__gate.act(async () => { p.w.__go(-1); });
        const back = p.at();
        await p.w.__gate.act(async () => { p.w.__go(1); });
        await p.flush();
        check(`${size}: Back leaves for the lesson, and forward again does not fly`, back === '/project/1/study/10' && p.at() === '/atlas' && p.w.__flights.length === 1, `${back} ${p.at()} ${p.w.__flights}`);
        p.close();
    }
    for (const [what, link, atlas] of [['a topic that is not on the map', '99', MAP], ['an address that names no topic', 'x', MAP], ['no atlas to draw', '10', NONE]]) {
        const p = await atlasPage(['/atlas?topic=' + link], atlas);
        check(`${what}: the plain Atlas, nothing selected, no error`, p.at() === '/atlas' && !p.w.__flights.length && [undefined, 'null'].includes(p.map()) && !/Couldn't load/.test(p.text()), `${p.at()} ${p.w.__flights} ${p.map()}`);
        p.close();
    }
    {
        // The page draws its last visit's copy first; the topic got its place since.
        const p = await atlasPage(['/atlas'], { ...MAP, regions: [MAP.regions[0]] });
        await p.again(['/atlas?topic=10'], MAP);
        check('a topic newer than the kept map: found when the fresh one arrives', p.w.__flights.join() === '1' && p.at() === '/atlas', `${p.w.__flights} ${p.at()}`);
        const answer = p.hold();
        await p.again(['/atlas?topic=10'], MAP);
        check('...and one the kept map has: before the server answers', p.w.__flights.join() === '1' && p.at() === '/atlas', `${p.w.__flights} ${p.at()}`);
        await answer(MAP);
        check('...and once', p.w.__flights.join() === '1', String(p.w.__flights));
        p.close();
    }
    {
        // A check finished over the Atlas itself: the page is already open, on a map from before the pass.
        const p = await atlasPage(['/atlas'], { ...MAP, regions: [MAP.regions[0]] });
        let answer = p.hold();
        await p.go('/atlas?topic=10');
        check('the link on an open Atlas: waits for a fresh map when the drawn one lacks the topic', !p.w.__flights.length && p.at() === '/atlas?topic=10', `${p.w.__flights} ${p.at()}`);
        await answer(MAP);
        check('...and goes to the topic once it is there', p.w.__flights.join() === '1' && p.at() === '/atlas', `${p.w.__flights} ${p.at()}`);
        answer = p.hold();
        await p.go('/atlas?topic=77');
        await answer({ ...MAP, regions: [...MAP.regions, region(2, [77])] });
        check('...and a second topic after it too', p.w.__flights.join() === '1,2' && p.at() === '/atlas', `${p.w.__flights} ${p.at()}`);
        await p.go('/atlas?topic=99');
        check('...while one with no place leaves the map as the reader had it, the region they were on included', p.w.__flights.join() === '1,2' && p.at() === '/atlas' && p.map() === '2', `${p.w.__flights} ${p.at()} ${p.map()}`);
        // The page's own first request is still out when the link asks again, and answers last.
        const slow = p.hold();
        await p.again(['/atlas'], MAP);
        const quick = p.hold();
        await p.go('/atlas?topic=88');
        await quick({ ...MAP, regions: [...MAP.regions, region(3, [88])] });
        await slow(MAP);
        check('an older answer that comes in last does not put the older map back', p.w.__flights.join() === '3' && /Region 3/.test(p.text()), `${p.w.__flights} ${p.at()}`);
        const lost = p.hold();
        await p.go('/atlas?topic=56');
        await lost('gone');
        check('the fresh map could not be read: the drawn one stays, plain, and the address is free for the next press', p.at() === '/atlas' && p.w.__flights.join() === '3' && /Region 3/.test(p.text()), `${p.at()} ${p.w.__flights}`);
        // The kept map has the topic, in a region the fresh one has grown: the link is spent by then.
        const grown = p.hold();
        await p.again(['/atlas?topic=10'], MAP);
        const early = `${p.w.__flights} ${p.map()}`;
        await grown({ ...MAP, regions: [region(0, [1, 2]), { ...region(1, [3, 10, 4, 5]), id: 4, signature: 's1+5' }, region(3, [88])] });
        check('a region that gained a topic keeps the linked one selected', early === '1 1' && p.map() === '4' && p.w.__flights.join() === '1', `${early} -> ${p.map()} ${p.w.__flights}`);
        p.close();
    }
    {
        // Left and opened again while the first visit's request is still out: that one answers last.
        const p = await atlasPage(['/atlas'], MAP);
        const slow = p.hold();
        await p.again(['/atlas'], MAP);
        const quick = p.hold();
        await p.again(['/atlas'], MAP);
        await quick({ ...MAP, regions: [...MAP.regions, region(3, [88])] });
        await slow(MAP);
        const next = p.hold();
        await p.again(['/atlas'], MAP);
        check('an answer to a visit already left does not replace the newer map the next visit opens on', /Region 3/.test(p.text()), p.text().slice(0, 200));
        await next(MAP);
        p.close();
    }
    {
        // The map is drawn again, and a link asks for it meanwhile: that answer comes in last, from before.
        const DRAWN = { ...MAP, regions: [region(6, [1, 2, 3, 10, 4]), region(7, [88])] };
        const p = await atlasPage(['/atlas'], MAP);
        const drawn = await p.redraw();
        const slow = p.hold();
        await p.go('/atlas?topic=88');
        await drawn(DRAWN);
        check('the map drawn again is shown as soon as it is there', /Region 6/.test(p.text()) && !/Region 0/.test(p.text()), p.text().slice(0, 200));
        await slow(MAP, DRAWN);
        check('...and stays when an answer asked for meanwhile brings the old one', /Region 6/.test(p.text()) && !/Region 0/.test(p.text()), p.text().slice(0, 200));
        check('...which costs the link nothing', p.w.__flights.join() === '7' && p.at() === '/atlas', `${p.w.__flights} ${p.at()}`);
        // The same, with a link to a topic neither map has: it is asked for once more and then let go.
        const again = await p.redraw(), late = p.hold();
        await p.go('/atlas?topic=99');
        await again(DRAWN); await late(MAP, DRAWN);
        check('...also one that has nowhere to go', p.at() === '/atlas' && p.w.__flights.join() === '7' && /Region 6/.test(p.text()), `${p.w.__flights} ${p.at()}`);
        p.close();
    }
    {
        // A big library is drawn for longer than one request waits; the server goes on, and asked again it is the same redraw.
        const DRAWN = { ...MAP, regions: [region(6, [1, 2, 3, 10, 4])] };
        const p = await atlasPage(['/atlas'], MAP);
        const failed = () => p.w.__gate.useStore.getState().toasts.filter(t => t.type === 'error').length;
        const drawn = await p.redraw(), patience = await p.giveUp();
        const button = [...p.w.document.querySelectorAll('button')].find(b => /Redraw the map/.test(b.textContent));
        check('a redraw longer than the page waits is not called failed: the page asks for it again and stays at it', patience >= 120_000 && failed() === 0 && button.getAttribute('aria-busy') === 'true', `${patience} ms, ${failed()} error(s), ${button.outerHTML.slice(0, 160)}`);
        await p.giveUp();
        await drawn(DRAWN);
        check('...saying that it is the same one', p.presses().length === 3 && !!p.presses()[0] && new Set(p.presses()).size === 1, p.presses().join());
        check('...and shows it when it comes', /Region 6/.test(p.text()) && !/Region 0/.test(p.text()) && failed() === 0, p.text().slice(0, 200));
        const refuse = await p.redraw();
        await p.giveUp(); await refuse('refused');
        check('...while one the server gives up in the end is', failed() === 1 && /Region 6/.test(p.text()), `${failed()} error(s)`);
        p.w.__gate.act(() => p.w.__gate.useStore.setState({ toasts: [] }));
        await (await p.redraw())('refused');
        check('...and one it refuses at once, which is not asked again', failed() === 1 && p.askedAnew() === 1, `${failed()} error(s), asked ${p.askedAnew()} time(s)`);
        // The page is left and opened again, and the button pressed once more.
        p.w.__gate.act(() => p.w.__gate.useStore.setState({ toasts: [] }));
        const old = await p.redraw();
        await p.again(['/atlas'], MAP);
        const other = await p.redraw();
        await old.giveUp();
        const asked = p.askedAnew();
        await other(DRAWN);
        check('a press after it is the one that counts: the first is not asked for again', asked === 1 && failed() === 0 && /Region 6/.test(p.text()), `asked ${asked} time(s), ${failed()} error(s)`);
        p.close();
    }
    {
        const p = await atlasPage(['/atlas?topic=10'], 'gone');
        check('the atlas could not be read: the page says so and keeps the address for its own retry', p.at() === '/atlas?topic=10' && /Couldn't load the atlas|Waiting for the atlas/.test(p.text()), `${p.at()} ${p.text().slice(0, 200)}`);
        p.close();
    }

    console.log('--- closing the course the map opened on by itself ---');
    // On a phone the panel under the map is folded further while a course is shown: its search
    // field goes, the two tabs stay. How it stands after the course is closed.
    const bird = { ...topic(20), projectId: 2, projectName: 'Birds' };
    const GROWN = { ...MAP, regions: [...MAP.regions, { ...region(2, []), size: 1, topics: [bird], projects: [{ id: 2, name: 'Birds', color: '#0ea5e9', count: 1 }] }] };
    const panel = async (size, width, shown) => {
        const p = await atlasPage(['/atlas'], GROWN, width, shown);
        const $ = (q) => p.w.document.querySelector(q);
        const press = async (el) => { p.w.__gate.act(() => el.click()); await p.flush(); };
        const at = {
            player: () => !!$('[aria-label="Course player"]'), search: () => !!$('input[type=search]'),
            open: () => $('[data-sheet-handle]')?.getAttribute('aria-expanded') === 'true',
            tabs: () => [...p.w.document.querySelectorAll('aside [role=radio], aside [role=tab], aside button')].filter(b => /^(Regions|Courses)$/.test(b.textContent)),
        };
        for (let i = 0; i < 40 && shown && !at.player(); i++) await p.flush();
        return { p, press, ...at, x: () => press($('[aria-label="Stop tracing this course"]')), handle: () => press($('[data-sheet-handle]')) };
    };
    {
        const a = await panel('phone', 390, [1]);
        check('phone: the map opens on the new course, the panel folded to its tabs', a.player() && !a.search() && !a.open() && a.tabs().length === 2, `${a.player()} ${a.search()} ${a.open()} ${a.tabs().length}`);
        await a.x();
        check('...and closing it leaves the panel as it stood', !a.player() && !a.search() && !a.open() && a.tabs().length === 2, `${a.player()} ${a.search()} ${a.open()} ${a.tabs().length}`);
        await a.handle();
        check('...until it is pulled up', a.open() && a.search());
        await a.handle();
        check('...and folded again it is the usual one', !a.open() && a.search());
        // Now a course picked by hand.
        await a.press(a.tabs().find(b => b.textContent === 'Courses'));
        await a.press([...a.p.w.document.querySelectorAll('[role=listbox] [role=option]')].find(o => /Birds/.test(o.textContent)));
        const low = a.player() && !a.search() && !a.open();
        await a.x();
        check('a course picked by hand and closed brings the usual panel back', low && !a.player() && a.search(), `${low} ${a.player()} ${a.search()}`);
        a.p.close();
    }
    {
        const a = await panel('phone', 390, [1]);
        await a.press(a.p.w.document.querySelector('[aria-label="Course player"] button[aria-label*="lay"]'));
        await a.x();
        check('...as it does not after the replay of the course the map opened on', !a.player() && !a.search() && !a.open());
        await a.p.again(['/atlas'], GROWN);
        check('coming back to the Atlas opens the usual panel', !a.player() && a.search() && !a.open(), `${a.player()} ${a.search()}`);
        a.p.close();
    }
    {
        const a = await panel('computer', 1280, [1]);
        const before = a.player() && a.search();
        await a.x();
        check('computer: the list beside the map keeps its search throughout', before && !a.player() && a.search());
        // The map can only go to a course it has been drawn with: asked any sooner it stays where it was.
        const asked = a.p.w.__framed = [];
        await a.press(a.tabs().find(b => b.textContent === 'Courses'));
        const pick = async (name) => { await a.press([...a.p.w.document.querySelectorAll('[role=listbox] [role=option]')].find(o => o.textContent.includes(name))); for (let i = 0; i < 40 && !asked.length; i++) await a.p.flush(); return asked.splice(0).join(); };
        const first = await pick('Birds'), second = await pick('Course');
        check('computer: a course picked in the list takes the map to it', first === '2/2', first);
        check('...and one picked after it does too', second === '1/1', second);
        a.p.close();
    }

    console.log('--- the map goes to a picked course unless the reader takes it first ---');
    // On a phone the framing waits two frames for the list to fold. What the reader does in them,
    // with the frames handed out by hand.
    for (const [what, gesture, goes] of [
        ['nothing', () => { }, true],
        ['a finger on the map', (a, w) => a.map().dispatchEvent(new w.Event('pointerdown', { bubbles: true })), false],
        ['the wheel over the map', (a, w) => a.map().dispatchEvent(new w.Event('wheel', { bubbles: true })), false],
        ['a key on the map', (a, w) => a.map().dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })), false],
        ['the list still rolling', (a, w) => w.document.querySelector('aside').dispatchEvent(new w.Event('wheel', { bubbles: true })), true],
    ]) {
        const a = await panel('phone', 390, [1, 2]);
        const w = a.p.w, map = () => w.document.querySelector('[data-map]');
        await a.handle();
        await a.press(a.tabs().find(b => b.textContent === 'Courses'));
        let frames = [];
        w.requestAnimationFrame = (f) => frames.push(f);
        const next = () => w.__gate.act(() => { const due = frames; frames = []; due.forEach(f => f(w.performance.now())); });
        const row = [...w.document.querySelectorAll('[role=listbox] [role=option]')].find(o => /Birds/.test(o.textContent));
        row.dispatchEvent(new w.Event('pointerdown', { bubbles: true }));
        await a.press(row);
        const first = w.__framed.length;
        next(); w.__gate.act(() => { gesture({ map }, w); }); next(); next();
        check(`${what}: ${goes ? 'the map goes there' : 'the map stays with the reader'}`, a.player() && first === 0 && w.__framed.length === (goes ? 1 : 0), `${a.player()} ${first} ${w.__framed.length}`);
        a.p.close();
    }
}

console.log('--- the ring ---');
if (!ring) check('this checkout has a ring to draw', false, ringFile);
else {
    // A length that is not a number draws nothing, and the canvas says nothing about it.
    // A missing value is the same fault, passed to a call or set on the canvas (a width, an opacity).
    // Points and paint are counted apart from the rest: clearing the canvas passes numbers too.
    const seen = [];
    let points = 0, painted = 0, ctxArc = () => { };
    const ctx = new Proxy({}, { get: (_, k) => (...a) => {
        seen.push(...a);
        if (k === 'lineTo' || k === 'arc') points++;
        if (k === 'arc') ctxArc(a[3], a[4], a[5]);
        if ((k === 'fill' || k === 'stroke') && points) painted++;
        return k === 'createLinearGradient' ? { addColorStop: (...stop) => { seen.push(...stop); } } : undefined;
    }, set: (_, k, v) => { seen.push(v); return true; } });
    const bad = [], wrapped = [];
    // Thirty frames a second, and the one it comes to rest on.
    const moments = [...Array.from({ length: Math.ceil(ring.RING_END * 30) }, (_, i) => i / 30), ring.RING_END];
    ctxArc = (from, to, back) => { if (back && to > from + 1e-9) wrapped.push(`${from.toFixed(3)} to ${to.toFixed(3)}`); };
    for (let n = 1; n <= 30; n++) for (const phone of [true, false]) for (const passed of [true, false]) for (const wrong of new Set([0, Math.min(1, n - 1), n])) {
        const scene = ring.createRing(ctx, { width: 366, centre: 183, phone, dark: true, scale: 2, bar: { x: 24, y: 41, w: 318, h: 8 }, fill: [167, 139, 250], accent: [124, 58, 237], card: [41, 41, 41], results: Array.from({ length: n }, (_, i) => i >= wrong), passed });
        for (const t of moments) {
            seen.length = points = painted = 0; scene.draw(t);
            if (!painted || seen.some(v => v === undefined || (typeof v === 'number' && !Number.isFinite(v)))) { bad.push(`${n}/${wrong}@${t.toFixed(2)}`); break; }
        }
    }
    check('every size of check from 1 to 30 draws real numbers at every moment', !bad.length, bad.join(' '));
    check('...and no piece so narrow that its inner edge runs the long way round', !wrapped.length, `${wrapped.length}: ${wrapped.slice(0, 3).join(', ')}`);
}
{
    // Mounted, with the frames handed out by hand: how often it draws at once,
    // and how often over the next three seconds of frames.
    let drawn = 0, queue = new Map(), ids = 0;
    const kept = { getContext: window.HTMLCanvasElement.prototype.getContext, raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame };
    window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (_, k) => (k === 'clearRect' ? () => { drawn++; } : k === 'createLinearGradient' ? () => ({ addColorStop() { } }) : () => { }), set: () => true });
    window.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 366, bottom: 600, width: 366, height: 600 });
    const draws = async (motion, passed = true) => {
        document.documentElement.setAttribute('data-motion', motion);
        drawn = 0; queue = new Map();
        globalThis.requestAnimationFrame = (f) => { queue.set(++ids, f); return ids; };
        globalThis.cancelAnimationFrame = (id) => { queue.delete(id); };
        const m = await sitCheck({ passed, answer: passed ? '4' : '3' });
        const atOnce = drawn;
        for (let now = 1000; now < 4000; now += 50) act(() => { const due = [...queue.values()]; queue = new Map(); due.forEach(f => f(now)); });
        const later = drawn - atOnce;
        m.done();
        return { atOnce, later };
    };
    const full = await draws('full'), off = await draws('reduce'), failed = await draws('full', false);
    check('a pass is drawn frame by frame, and stops', full.atOnce > 0 && full.later > 20 && full.later < 40, JSON.stringify(full));
    check('...with motion off it is drawn once and stays still', off.atOnce > 0 && off.later === 0, JSON.stringify(off));
    check('...and so is a check that did not pass', failed.atOnce > 0 && failed.later === 0, JSON.stringify(failed));
    window.HTMLCanvasElement.prototype.getContext = kept.getContext;
    globalThis.requestAnimationFrame = kept.raf; globalThis.cancelAnimationFrame = kept.caf;
    delete window.HTMLElement.prototype.getBoundingClientRect;
}

console.log(`\n${pass} passed, ${fail} failed`);
try { rmSync(dirname(out), { recursive: true, force: true }); } catch { /* a cache dir left behind costs nothing */ }
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* the library is still open on Windows */ }
process.exit(fail ? 1 : 0);
