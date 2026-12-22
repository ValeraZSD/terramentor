#!/usr/bin/env node
/**
 * tools/one-level-course-gates.mjs — a course with no phases is not drawn as
 * one with phases.
 *
 * Run:  node tools/one-level-course-gates.mjs
 *
 * A short course is one level of topics (server/shortCourses.js). The study
 * dashboard built its Phase progress from the course's top rows, so each topic
 * became a "phase" reading "0 of 1 topic finished", and the sidebar gave each
 * the course badge and tint a phase wears. Four topics looked like four empty
 * phases.
 *
 * Two places decide it and must agree: `oneLevel` in
 * server/routes/studyDashboard.js (no Phase progress rows) and
 * `isOneLevelCourse` in src/utils/tree.ts (the Outline's words). Each course below is
 * named one level or not by its SHAPE as written here, never by either rule.
 *
 * The Outline board names a course's top rows by the same rule: Phases, or
 * Topics in a course with no phases, or both when it holds both, on its
 * heading, the question that deletes one, its empty state and the toast after
 * an add. It called both "Categories". A course with no rows yet is named by
 * how it is written: a short course in topics, any other in phases. The
 * header's button adds a phase on every course: a topic is added by the
 * list's own last row. The real board is mounted in jsdom over the courses
 * below, with the store, the API and i18n stubbed (a key renders as itself).
 *
 * Deterministic: a scratch database, no model, no network.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleTs } from './lib/bundleTs.mjs';
import { collectAppKeys } from './lib/i18nKeys.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'one-level-course-gates-'));
process.env.DB_PATH = join(scratch, 'gate.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
// The board's bundle folder, made later. Both go however the run ends, a throw included.
let boardOut = null;
process.on('exit', () => {
    for (const dir of [scratch, boardOut]) if (dir) try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows file locks */ }
});

const treeTs = await bundleTs('src/utils/tree.ts', scratch, {
    what: 'one-level course rule', platform: 'node', needs: ['buildTree', 'isOneLevelCourse'],
});
if (!treeTs) process.exit(0);

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const eq = (label, actual, expected) =>
    check(label, Object.is(actual, expected), `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
const src = (rel) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');

const db = (await import('../server/database.js')).default;
const { routes } = await import('../server/routes/studyDashboard.js');
const dashboardGet = routes.calls.find(c => c.method === 'get' && c.args[0] === '/api/projects/:projectId/study-dashboard');
const dashboard = (id) => {
    let body = null;
    const res = { status() { return this; }, json(b) { body = b; return this; } };
    dashboardGet.args.at(-1)({ params: { projectId: String(id) }, headers: {}, get: () => undefined }, res);
    return body;
};

const addProject = (name, { madeFrom = null, generating = 0, finished = null } = {}) => Number(db.prepare(
    'INSERT INTO projects (name, kind, position, made_from, ai_generating, creation_finished) VALUES (?, ?, 0, ?, ?, ?)',
).run(name, 'curriculum', madeFrom, generating, finished).lastInsertRowid);
const addNode = (projectId, parentId, title, position, isNote = 0) => Number(db.prepare(
    'INSERT INTO nodes (project_id, parent_id, title, position, is_note) VALUES (?, ?, ?, ?, ?)',
).run(projectId, parentId, title, position, isNote).lastInsertRowid);

const SHORT_FROM = JSON.stringify({ kind: 'topic' });

/** Both sides' answer for one course: server rows, and the client rule over the same rows. */
function read(id) {
    const project = db.prepare('SELECT id, ai_generating, creation_finished, made_from FROM projects WHERE id = ?').get(id);
    // The rows a client is sent: live ones, as the server reads.
    const rows = db.prepare('SELECT * FROM live_nodes WHERE project_id = ? ORDER BY position').all(id);
    return {
        rows: dashboard(id)?.milestones?.length ?? null,
        oneLevel: treeTs.isOneLevelCourse(treeTs.buildTree(rows), project),
    };
}

// ---- the Outline board, mounted in jsdom ----------------------------------------------

const repo = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
let boardCache = null;

/** The real NodeTree, bundled once with the store, API and i18n stubbed, and a DOM to draw it in. */
async function boardModule() {
    if (boardCache) return boardCache;
    const esbuild = require('esbuild');
    const { JSDOM } = require('jsdom');
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
    const { window } = dom;
    globalThis.window = window;
    globalThis.document = window.document;
    Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
    for (const name of ['HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'SVGSVGElement', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
        if (window[name]) globalThis[name] = window[name];
    }
    globalThis.ResizeObserver = window.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
    window.matchMedia ??= () => ({ matches: false, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;

    const stubs = {
        'react-i18next': `export const useTranslation = () => ({ t: (k) => k, i18n: { language: 'en' } });`,
        'i18n': `export default { t: (k) => k, language: 'en' }; export const k = (s) => s; export const currentLocale = () => 'en';`,
        'store': `import { useSyncExternalStore } from 'react';
            const g = globalThis;
            g.__st = { state: {}, subs: new Set() };
            g.__setState = (patch) => { g.__st.state = { ...g.__st.state, ...patch }; g.__st.subs.forEach(f => f()); };
            export const useStore = (sel) => useSyncExternalStore(
                (cb) => { g.__st.subs.add(cb); return () => g.__st.subs.delete(cb); },
                () => sel(g.__st.state));
            useStore.getState = () => g.__st.state;
            useStore.setState = g.__setState;
            export const takeOpenedForNow = () => null;
            export const isDarkTheme = () => false;`,
        // A delete first asks what else would go: nothing, here.
        'api': `export const api = new Proxy({}, { get: (_, name) => name === 'deleteEffect' ? async () => ({ removes: null }) : () => new Promise(() => { }) }); export const newAttemptId = () => 'attempt';`,
    };
    const stubPlugin = {
        name: 'stubs',
        setup(b) {
            b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
            b.onResolve({ filter: /^(\.\.?\/)+store$/ }, () => ({ path: 'store', namespace: 'stub' }));
            b.onResolve({ filter: /^(\.\.?\/)+i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
            b.onResolve({ filter: /^(\.\.?\/)+api$/ }, () => ({ path: 'api', namespace: 'stub' }));
            b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({ contents: stubs[args.path], loader: 'js', resolveDir: repo }));
        },
    };
    // Inside the repo, so the bundle's packages resolve from its node_modules.
    const cacheDir = join(repo, 'node_modules', '.cache');
    mkdirSync(cacheDir, { recursive: true });
    boardOut = mkdtempSync(join(cacheDir, 'one-level-course-gates-'));
    const out = join(boardOut, 'board.cjs');
    await esbuild.build({
        stdin: {
            contents: `export { default as NodeTree } from './src/components/NodeTree.tsx';
                export { topLevelWords, createdToast } from './src/utils/outlineWords.ts';`,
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
    const { NodeTree, topLevelWords, createdToast } = require(out);
    boardCache = { NodeTree, topLevelWords, createdToast, React, createRoot };
    return boardCache;
}

const courseRow = (id) => db.prepare('SELECT id, name, ai_generating, creation_finished, made_from FROM projects WHERE id = ?').get(id);
const courseRows = (id) => db.prepare('SELECT * FROM live_nodes WHERE project_id = ? ORDER BY position').all(id);
const courseTree = (id) => treeTs.buildTree(courseRows(id));

/** The real board over course `id`, the store holding that course; `store` adds to or replaces its actions. */
async function mountBoard(id, store = {}) {
    const { NodeTree, React, createRoot } = await boardModule();
    globalThis.__setState({
        currentProjectId: id, projects: [{ ...courseRow(id), color: '#3b82f6' }],
        tree: courseTree(id), nodes: courseRows(id), expanded: {}, selectedNodeId: null,
        loadProjects: async () => { }, createNode: async () => null, reorderNodes: async () => { }, moveNode: async () => { },
        openForNow: () => { }, selectNode: () => { }, deleteNode: async () => { }, toggleExpanded: () => { },
        showConfirm: async () => false,
        ...store,
    });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const act = (fn) => React.act(fn);
    act(() => root.render(React.createElement(NodeTree)));
    // The header row: the heading first, the Add button last.
    const header = host.firstElementChild.firstElementChild;
    return {
        host, act,
        heading: () => header.querySelector('h2')?.textContent ?? null,
        add: [...header.querySelectorAll('button')].at(-1),
        dialog: () => document.querySelector('[role="dialog"]'),
        unmount: () => { act(() => root.unmount()); host.remove(); },
    };
}

/**
 * What the board says over one course: its heading, its Add button, the dialog
 * that button opens (title and field label), the empty state, and the title of
 * the delete question for each card and each topic row, in the board's order.
 */
async function boardSays(id) {
    const deleteTitles = [];
    const board = await mountBoard(id, { showConfirm: async ({ title }) => { deleteTitles.push(title); return false; } });
    const { host, act, add } = board;
    try {
        const heading = board.heading();
        act(() => add.click());
        const dialog = board.dialog();
        const said = {
            heading, add: add?.textContent ?? null,
            dialogTitle: dialog?.querySelector('h2')?.textContent ?? null,
            dialogLabel: dialog?.querySelector('label')?.textContent ?? null,
            dialogExample: dialog?.querySelector('input')?.getAttribute('placeholder') ?? null,
            text: host.textContent, deleteTitles,
            addTopicField: !!host.querySelector('input[data-add-topic]'),
        };
        const cancel = dialog && [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Cancel');
        if (cancel) act(() => cancel.click());
        // Each card's or topic row's ⋮ menu, then its Delete.
        for (const card of host.querySelectorAll('[data-category-id], [data-topic-row]')) {
            const menu = card.querySelector('button[aria-label^="Actions for"]');
            act(() => menu.click());
            const remove = [...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent === 'Delete');
            if (!remove) { deleteTitles.push(null); continue; }
            await act(async () => { remove.click(); await new Promise((r) => setTimeout(r, 0)); });
        }
        return said;
    } finally {
        board.unmount();
    }
}

/**
 * The add dialog over course `id` while its save is on the way: the store's
 * course already holds the new phase and its first topic (as `refreshNodes`
 * leaves it), the dialog is not closed yet. Returns the board's heading then,
 * the dialog's title, and what the store was asked to add.
 */
async function whileSaving(id, title, topic) {
    let asked = null;
    const board = await mountBoard(id, {
        createNode: async (data) => {
            asked = data;
            const phase = addNode(id, null, title, 0);
            addNode(id, phase, topic, 0);
            globalThis.__setState({ tree: courseTree(id), nodes: courseRows(id) });
            await new Promise(() => { }); // the save never ends here
        },
    });
    const { act } = board;
    try {
        act(() => board.add.click());
        const [name, first] = board.dialog().querySelectorAll('input');
        const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        const type = (input, text) => act(() => { setValue.call(input, text); input.dispatchEvent(new window.Event('input', { bubbles: true })); });
        type(name, title);
        if (first) type(first, topic);
        const create = [...board.dialog().querySelectorAll('button')].find((b) => b.textContent === 'Create');
        await act(async () => { create.click(); await new Promise((r) => setTimeout(r, 0)); });
        return { heading: board.heading(), dialogTitle: board.dialog()?.querySelector('h2')?.textContent ?? null, asked };
    } finally {
        board.unmount();
    }
}

/** The headings a course is owed by what its top level holds, written out here rather than read from the app. */
const HEADING = { phase: 'Phases', topic: 'Topics', both: 'Phases and topics' };
/** The header's button and its dialog: a phase, on every course. */
const ADDS = { add: 'Add phase', create: 'Create phase', name: 'Phase name', example: 'e.g., The basics' };

/**
 * Checks the board over course `id` is headed for `word` (a key of HEADING);
 * `rows` is what each card's or topic row's delete question is titled, in the
 * board's order.
 */
async function boardNames(id, word, rows) {
    const said = await boardSays(id);
    eq(`…the Outline board's heading says ${HEADING[word]}`, said.heading, HEADING[word]);
    eq(`…its Add button says ${ADDS.add}`, said.add, ADDS.add);
    eq(`…the dialog it opens says ${ADDS.create}`, said.dialogTitle, ADDS.create);
    eq(`…over a field labelled ${ADDS.name}`, said.dialogLabel, ADDS.name);
    eq('…whose example is a phase, not another word for one', said.dialogExample, ADDS.example);
    eq('…and deleting a card or a row asks to delete what it is', JSON.stringify(said.deleteTitles), JSON.stringify(rows));
    return said;
}

// ---- a short course: four topics on one level --------------------------------

const short = addProject('Standing Waves', { madeFrom: SHORT_FROM });
const shortTopics = ['Superposition', 'Harmonics on a string', 'Air columns', 'Exam problems']
    .map((t, i) => addNode(short, null, t, i));
// Material under a topic does not make it a phase: a note is not a topic.
addNode(short, shortTopics[0], 'Reading', 0, 1);
let r = read(short);
eq('a short course shows no Phase progress', r.rows, 0);
eq('…and the client rule reads its top rows as topics', r.oneLevel, true);
await boardNames(short, 'topic', Array(4).fill('Delete topic'));

// ---- a course made by hand with every topic at the top ------------------------

const flat = addProject('Three topics');
['A', 'B', 'C'].forEach((t, i) => addNode(flat, null, t, i));
r = read(flat);
eq('a hand-made course with only top-level topics shows no Phase progress', r.rows, 0);
eq('…and its rows are topics to the client rule', r.oneLevel, true);
await boardNames(flat, 'topic', Array(3).fill('Delete topic'));

// ---- a short course still being written ----------------------------------------

const writing = addProject('Being written short', { madeFrom: SHORT_FROM, generating: 1 });
['X', 'Y', 'Z'].forEach((t, i) => addNode(writing, null, t, i));
r = read(writing);
eq('a short course being written is one level too', r.rows, 0);
eq('…on both sides', r.oneLevel, true);
await boardNames(writing, 'topic', Array(3).fill('Delete topic'));

// ---- a course in phases ----------------------------------------------------------

const phased = addProject('Waves and light');
const p1 = addNode(phased, null, 'Phase 1', 0);
addNode(phased, null, 'Phase 2', 1);
const section = addNode(phased, p1, 'Section', 0);
addNode(phased, section, 'Topic', 0);
r = read(phased);
eq('a course in phases lists each phase', r.rows, 2);
eq('…and the client rule reads them as phases', r.oneLevel, false);
// On the board, the empty "Phase 2" holds nothing, so it is a topic (the leaf
// rule): a card for Phase 1, then a topic row.
await boardNames(phased, 'both', ['Delete phase', 'Delete topic']);

// ---- a course being written in phases: its phases start out empty ---------------

// A run in phases writes `creation_finished` 0 as it starts (createProject.js).
const building = addProject('Being written in phases', { generating: 1, finished: 0 });
['Phase 1', 'Phase 2', 'Phase 3'].forEach((t, i) => addNode(building, null, t, i));
r = read(building);
eq('empty phases of a course being written still show as phases', r.rows, 3);
eq('…on both sides', r.oneLevel, false);
await boardNames(building, 'phase', Array(3).fill('Delete phase'));

// ---- a run in phases that stopped before its sections ----------------------------
// A cancel, a failure or a restart (which clears `ai_generating`) leaves empty
// phases that "Continue creating" offers to finish: still phases.

const stopped = addProject('Stopped in phases', { finished: 0 });
['Phase 1', 'Phase 2'].forEach((t, i) => addNode(stopped, null, t, i));
r = read(stopped);
eq('empty phases of a stopped creation still show as phases', r.rows, 2);
eq('…on both sides', r.oneLevel, false);
await boardNames(stopped, 'phase', Array(2).fill('Delete phase'));

// ---- a note at the top, and a deleted row under a topic ------------------------------

const noted = addProject('Topics and a note');
const notedTopic = addNode(noted, null, 'Topic', 0);
addNode(noted, null, 'Course notes', 1, 1);
const gone = addNode(noted, notedTopic, 'Deleted subtopic', 0);
db.prepare("UPDATE nodes SET deleted_at = '2026-11-24T00:00:00.000Z' WHERE id = ?").run(gone);
r = read(noted);
eq('a note at the top and a deleted row do not make a phase', r.rows, 0);
eq('…on both sides', r.oneLevel, true);
// The note's card asks about a note, whichever the course's top rows are.
await boardNames(noted, 'topic', ['Delete topic', 'Delete note']);

// ---- a short course that grows a phase ----------------------------------------------

addNode(short, shortTopics[1], 'Fixed ends', 0);
r = read(short);
eq('a short course whose topic gains a topic under it shows its phases', r.rows, 4);
eq('…and the client rule reads them as phases again', r.oneLevel, false);
// The board draws each row as what it holds: one phase between three topics.
await boardNames(short, 'both', ['Delete topic', 'Delete phase', 'Delete topic', 'Delete topic']);

// ---- an empty course -----------------------------------------------------------------

// A row added by hand to an empty course is a topic until something goes
// inside it, so the board is a list of topics whose only row adds the first.

const empty = addProject('Nothing yet');
r = read(empty);
eq('an empty course has no Phase progress rows', r.rows, 0);
eq('…and is not called one level', r.oneLevel, false);
const emptySaid = await boardNames(empty, 'topic', []);
check('…and the board offers the field that adds its first topic', emptySaid.addTopicField, emptySaid.text);
check('…instead of an empty-state text', !emptySaid.text.includes('No topics yet'), emptySaid.text);

// ---- a full course the model is still writing, no rows yet: its rows will be phases ----

const emptyWritten = addProject('Being written', { generating: 1, finished: 0 });
const emptyWrittenSaid = await boardNames(emptyWritten, 'phase', []);
check('a full course being written with no rows yet says it has no phases yet', emptyWrittenSaid.text.includes('No phases yet'), emptyWrittenSaid.text);
check('…and offers no field to add a topic', !emptyWrittenSaid.addTopicField);
const emptyStopped = addProject('Stopped before its phases', { finished: 0 });
await boardNames(emptyStopped, 'phase', []);

// ---- a short course with no topics yet: it is being written, one level ------------------

const emptyShort = addProject('Short, not written yet', { madeFrom: SHORT_FROM, generating: 1 });
eq('a short course with no topics yet has no Phase progress rows', read(emptyShort).rows, 0);
const emptyShortSaid = await boardNames(emptyShort, 'topic', []);
check('…and the board offers the field that adds its first topic', emptyShortSaid.addTopicField, emptyShortSaid.text);

// ---- the add dialog keeps its words while the phase is saved ---------------------------
// The first phase of an empty course changes what the board is headed: the
// dialog that added it keeps its own words while it closes.

const fresh = addProject('Fresh course');
const saving = await whileSaving(fresh, 'Beats', 'Two tones');
eq('while a phase is saved, the open dialog still says what it was opened to add', saving.dialogTitle, 'Create phase');
eq('…it asked for the phase with its first topic, in one write',
    JSON.stringify(saving.asked), JSON.stringify({ title: 'Beats', parent_id: null, first_topic: 'Two tones' }));
eq('…and the board is headed for what the course now holds', saving.heading, 'Phases');
const boardSrc = src('src/components/NodeTree.tsx');
check('…since the dialog is open exactly while it holds the words it opened with, never a first render\'s',
    /useState<TopLevelWords \| null>\(null\)/.test(boardSrc) && boardSrc.includes('isOpen={createWords !== null}'));

// ---- the toast after an add names what was added ------------------------------------
// A phase is made with its first topic; any other row added is a topic.

const { createdToast } = await boardModule();
eq('a row added with a first topic is a phase', createdToast({ title: 'Beats', parent_id: null, first_topic: 'Two tones' }), 'Phase created');
eq('…a row added at the top without one, a topic', createdToast({ title: 'Beats', parent_id: null }), 'Topic created');
eq('…a row added inside another, a topic', createdToast({ title: 'Beats', parent_id: courseTree(flat)[0].id }), 'Topic created');
const store = src('src/store.ts');
const createNodeBody = store.slice(store.indexOf('createNode: async'), store.indexOf('updateNode: async'));
const toastVar = createNodeBody.match(/const (\w+) = createdToast\(nodeData\);/)?.[1];
check('the store names the toast from what it was asked to add',
    !!toastVar && createNodeBody.indexOf('createdToast(') < createNodeBody.indexOf('api.createNode('), createNodeBody.slice(0, 400));
check('…and shows it once the row is in', !!toastVar && createNodeBody.includes(`addToast('success', i18n.t(${toastVar}))`));

// ---- the sidebar uses the Outline's rule -------------------------------------------

const sidebar = src('src/components/Sidebar.tsx');
// The Navigation column draws a top row as a phase only where the Outline does:
// a topic at the top (a course with no phases, or a loose topic between phases)
// is a topic in both.
check('the sidebar asks the Outline\'s rule for the course it shows',
    /outlineShape\(tree, project\)/.test(sidebar));
check('…and a top row the Outline draws as a topic is not drawn as a phase',
    /const isRoot = shownDepth === 0 && !drawnAsRow\(node, shape\);/.test(sidebar));

// ---- one filled button over a topic list --------------------------------------------

const workspace = src('src/components/Workspace.tsx');
// Over an Outline that draws topic rows, one row's Study is the filled button:
// Set Schedule beside it is quiet, in a course of topics and a mixed one alike.
// It is never the filled button anywhere: a course can be studied without a date.
check('the workspace reads the Outline\'s shape', /const shape = useStore\(s => outlineShape\(s\.tree, project\)\);/.test(workspace));
check('…and an Outline with topic rows quiets Set Schedule',
    /const studyIsPrimary = shape !== 'phases' && workspaceView === 'tree';/.test(workspace)
    && /variant=\{[^}]*\bstudyIsPrimary\b[^}]*\? 'quiet' : 'neutral'\}/.test(workspace));

// ---- no screen says "category" ------------------------------------------------------
// The board's old word for both. A placeholder's NAME is never shown, so
// `{{category}}` inside a key is not a word on screen.

const shown = (text) => String(text).replace(/\{\{[^}]*\}\}/g, '');
const appKeys = [...collectAppKeys(repo).keys()].filter((key) => /categor/i.test(shown(key)));
eq('no key the app shows says category', appKeys.join(' | '), '');
const en = JSON.parse(src('src/locales/en.json'));
const enLeft = Object.entries(en).filter(([key, value]) => /categor/i.test(shown(key)) || /categor/i.test(shown(value)));
eq('…nor any English string', enLeft.map(([key]) => key).join(' | '), '');
const { topLevelWords } = await boardModule();
eq('an empty course\'s dashboard sends the learner to add a topic, as its "No topics yet" says',
    topLevelWords([], courseRow(empty)).start, 'Add your first topic in the Outline to start this course.');
eq('…a full course being written, a phase',
    topLevelWords([], courseRow(emptyWritten)).start, 'Add your first phase in the Outline to start this course.');
eq('…a short course\'s, a topic',
    topLevelWords([], courseRow(emptyShort)).start, 'Add your first topic in the Outline to start this course.');
check('…as the dashboard asks for it', src('src/components/StudyDashboard.tsx').includes('tr(topLevelWords([], project).start)'));

// ---- report -------------------------------------------------------------------------

console.log(`\n${pass} passed, ${fail} failed`);
try { db.close(); } catch { /* best effort */ }
process.exit(fail ? 1 : 0);
