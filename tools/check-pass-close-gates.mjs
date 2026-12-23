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
    const { qs, quizId } = bankFor(thin);
    const tooFew = recordMasteryCheck({ nodeId: thin, score: 2, total: 2, questions: qs.slice(0, 2), asked: qs.slice(0, 2).map((q, i) => ({ quizId, index: i, uuid: q.uuid, correct: true })), attemptId: 'thin' });
    check('a check too small to count completes nothing', tooFew.outcome.unproven === true && row(thin).status === 'in_progress', JSON.stringify(tooFew.outcome));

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
const out = join(mkdtempSync(join(cacheDir, 'check-pass-close-gates-')), 'bundle.cjs');
await esbuild.build({
    stdin: {
        contents: `export { default as MasteryGateModal } from '${join(compRoot, 'MasteryGateModal.tsx').replace(/\\/g, '/')}';
            export * as ring from '${join(repo, 'src', 'utils', 'checkRing.ts').replace(/\\/g, '/')}';`,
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
async function sitCheck({ status = 'in_progress', answer = '4', passed = true, set = 0, size = 4, before = null, props: more = {}, reply = {} } = {}) {
    const calls = [];
    globalThis.__api = {
        drawMasteryCheck: async () => ({ size, bankSize: size, unverified: 0, minQuestions: 4, status, questions: Array.from({ length: size }, (_, i) => mcq(i, set)) }),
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
    const frame = host.querySelector('[role="dialog"]')?.className;
    if (before) await before(host);
    for (let i = 0; i < size; i++) {
        act(() => { buttons(host, [answer].flat()[i] ?? [answer].flat()[0])[0]?.click(); });
        if (i < size - 1) act(() => { buttons(host, 'Next')[0]?.click(); });
    }
    await act(async () => { buttons(host, 'Submit mastery check')[0]?.click(); });
    await settle();
    return { host, calls, frame, done: () => { act(() => root.unmount()); host.remove(); } };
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
    check('the result keeps the frame the questions had, so the dialog does not change size', !!m.frame && m.host.querySelector('[role="dialog"]').className === m.frame, `${m.frame} -> ${m.host.querySelector('[role="dialog"]').className}`);
    m.done();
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

console.log('--- the ring ---');
{
    // A canvas that writes down what is drawn. `at(t)` is one frame as text.
    const frames = (opts) => {
        let log = [];
        const ctx = new Proxy({}, {
            get: (_, k) => (k === 'createLinearGradient' ? (...a) => { log.push(k, ...a); return { addColorStop: (...c) => log.push('stop', ...c) }; } : (...a) => { log.push(k, ...a); }),
            set: (_, k, v) => { log.push(k, typeof v === 'object' ? '' : v); return true; },
        });
        const scene = ring.createRing(ctx, { width: 366, centre: 183, phone: true, dark: true, scale: 2, bar: { x: 24, y: 41, w: 318, h: 8 }, fill: [167, 139, 250], accent: [124, 58, 237], card: [41, 41, 41], ...opts });
        return (t) => { log = []; scene.draw(t); return log; };
    };
    const results = (n, wrong = 0) => Array.from({ length: n }, (_, i) => i >= wrong);
    const bad = [], moving = [], early = [];
    for (let n = 1; n <= 20; n++) for (const passed of [true, false]) for (const wrong of new Set([0, Math.min(1, n - 1), n])) {
        const at = frames({ results: results(n, wrong), passed });
        for (let t = 0; t <= ring.RING_END; t += 1 / 30) if (at(t).some(v => typeof v === 'number' && !Number.isFinite(v))) { bad.push(`${n}/${wrong}@${t.toFixed(2)}`); break; }
        if (JSON.stringify(at(ring.RING_END)) !== JSON.stringify(at(ring.RING_END + 60))) moving.push(`${n}/${wrong}`);
        // Not passed has no show: one picture at any time.
        if (!passed && JSON.stringify(at(0)) !== JSON.stringify(at(60))) early.push(`${n}/${wrong}`);
    }
    check('every size of check from 1 to 20 draws real numbers at every moment', !bad.length, bad.join(' '));
    check('the ring is at rest when its time is up, so the last frame drawn is the picture that stays', !moving.length, moving.join(' '));
    check('a check that did not pass is one still picture', !early.length, early.join(' '));
    // Every corner of the first frame's outline, against the bar it grows from.
    const first = frames({ results: results(10), passed: true })(0), xs = [], ys = [];
    first.forEach((v, i) => { if (v === 'moveTo' || v === 'lineTo') { xs.push(first[i + 1]); ys.push(first[i + 2]); } });
    const outline = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    check('the first frame is the full progress bar, where the question had it',
        [24, 342, 41, 49].every((want, i) => Math.abs(outline[i] - want) < 0.5), outline.map(v => v.toFixed(1)).join());
}
{
    // Mounted: with motion off, the end picture and nothing else is drawn.
    let drawn = 0;
    const real = window.HTMLCanvasElement.prototype.getContext;
    window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (_, k) => (k === 'clearRect' ? () => { drawn++; } : k === 'createLinearGradient' ? () => ({ addColorStop() { } }) : () => { }), set: () => true });
    window.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 366, bottom: 600, width: 366, height: 600 });
    const frames = async (motion, passed = true) => {
        document.documentElement.setAttribute('data-motion', motion);
        const m = await sitCheck({ passed, answer: passed ? '4' : '3' });
        drawn = 0;
        await act(async () => { await new Promise(r => setTimeout(r, 120)); });
        const n = drawn;
        m.done();
        return n;
    };
    const full = await frames('full'), off = await frames('reduce'), failed = await frames('full', false);
    check('a pass is drawn frame by frame', full > 2, String(full));
    check('...with motion off it is not', off === 0, String(off));
    check('...and neither is a check that did not pass', failed === 0, String(failed));
    window.HTMLCanvasElement.prototype.getContext = real;
    delete window.HTMLElement.prototype.getBoundingClientRect;
}

console.log(`\n${pass} passed, ${fail} failed`);
try { rmSync(dirname(out), { recursive: true, force: true }); } catch { /* a cache dir left behind costs nothing */ }
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* the library is still open on Windows */ }
process.exit(fail ? 1 : 0);
