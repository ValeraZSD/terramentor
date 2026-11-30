// tools/deck-navigation-gates.mjs — a deck with one part draws no tree column.
//
// Run:  node tools/deck-navigation-gates.mjs                 (the working tree)
//       node tools/deck-navigation-gates.mjs --base origin/main
//                                       (that ref's Workspace + projectShape, to
//                                        watch the one-part cases fail there)
//
// WHY. A card deck made from one word list, or one small Anki deck, is a tree of
// ONE node: the deck itself. The workspace still drew its Navigation column on
// the desktop and its menu button and drawer on a phone, and all they held was
// one row with the deck's own name, a row the deck page already shows as its one
// section. Nothing there could be navigated to.
//
// THE ORACLE. Each fixture below is written out by hand as the tree a learner
// would have, with the answer stated literally beside it: no code from the app
// decides which fixtures "have nothing to navigate". The rule the cases spell:
//   - a card-only project whose tree is one node with nothing under it:
//     no column, no phone menu button, no drawer;
//   - a deck with several parts (sections under it, or several decks side by
//     side), or a one-part deck with a note under it: the column stays;
//   - every course (something is taught) keeps it, even one with one topic;
//   - before the tree has loaded, the project's leaf count tells a one-part deck
//     (hidden from the first frame) from a deck with many sections (shown).
//
// The REAL store and Workspace are bundled into jsdom; the page width is the
// media query `useIsMobile` reads, and every request stays pending.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const baseAt = process.argv.indexOf('--base');
const BASE = baseAt > -1 ? process.argv[baseAt + 1] : null;

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

// With --base, the two files this rule lives in come from that ref.
const baseFiles = {
    name: 'base-files',
    setup(build) {
        if (!BASE) return;
        build.onLoad({ filter: /[\\/]src[\\/](components[\\/]Workspace\.tsx|utils[\\/]projectShape\.ts)$/ }, (args) => {
            const rel = args.path.slice(root.length + 1).replace(/\\/g, '/');
            return { contents: execFileSync('git', ['show', `${BASE}:${rel}`], { cwd: root, encoding: 'utf8' }), loader: rel.endsWith('x') ? 'tsx' : 'ts' };
        });
    },
};
const bundle = (await esbuild.build({
    stdin: {
        contents: `
            import { useStore } from './src/store';
            import Workspace from './src/components/Workspace';
            import { createElement, act } from 'react'; import { createRoot } from 'react-dom/client';
            const mount = (el) => { const root = createRoot(el); act(() => root.render(createElement(Workspace))); return root; };
            window.__gate = { useStore, mount, act };`,
        resolveDir: root, loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    loader: { '.css': 'empty', '.svg': 'dataurl' },
    plugins: [baseFiles],
})).outputFiles[0].text;

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };

// ---- fixtures: the shapes, written out --------------------------------------
let nextId = 1;
const node = (title, children = [], extra = {}) => {
    const id = nextId++;
    const kids = children.map(c => ({ ...c, parent_id: id }));
    return {
        id, project_id: 1, parent_id: null, title, description: '', notes: '', status: 'not_started',
        is_note: 0, position: id, scheduled_start: null, scheduled_end: null, children: kids, ...extra,
    };
};
const note = (title) => node(title, [], { is_note: 1 });
const deck = { id: 1, name: 'Dutch words', color: '#8B5CF6', icon: 'book', teaches: false, topic_count: 0, card_count: 380 };
const course = { id: 1, name: 'Calculus', color: '#8B5CF6', icon: 'book', teaches: true, topic_count: 1, card_count: 0 };

async function show({ project, tree, phone }) {
    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://localhost/', runScripts: 'outside-only' });
    const w = dom.window;
    w.matchMedia = (q) => ({ matches: phone && /max-width:\s*767px/.test(q), media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    w.fetch = () => new Promise(() => { });
    w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
    w.eval(bundle);
    const { useStore, mount, act } = w.__gate;
    useStore.setState({
        currentProjectId: 1, projects: [project], tree, nodes: [], expanded: {},
        workspaceView: 'dashboard', selectedNodeId: null, examFocus: false,
        loadDashboard: async () => ({ success: true }),
    });
    const root = mount(w.document.getElementById('root'));
    await act(async () => { await settle(); });
    const doc = w.document;
    return {
        // Read live, so a case can change the store and look again.
        get page() { return !!doc.querySelector('[data-workspace-center]'); },
        get column() { return !!doc.querySelector('[data-course-sidebar]'); },
        get menu() { return !!doc.querySelector('button[aria-label="Open navigation"]'); },
        get drawer() { return !!doc.querySelector('[data-sidebar-node-list]'); },
        set: async (state) => { await act(async () => { useStore.setState(state); await settle(); }); },
        close: () => { act(() => root.unmount()); w.close(); },
    };
}

// Each case: the project, its tree, and the literal answer (true = navigation shown).
const cases = [
    { name: 'a deck that is one part (one node, nothing under it)', project: { ...deck, node_count: 1 }, tree: [node('Dutch words')], shown: false },
    { name: 'a deck with sections under it', project: { ...deck, card_count: 1501, node_count: 3 }, tree: [node('Kaishi 1.5k', [node('Section 1'), node('Section 2'), node('Section 3')])], shown: true },
    { name: 'two decks side by side', project: { ...deck, node_count: 2 }, tree: [node('Verbs'), node('Nouns')], shown: true },
    { name: 'a one-part deck with a note under it', project: { ...deck, node_count: 1 }, tree: [node('Dutch words', [note('Where these words come from')])], shown: true },
    { name: 'a course with one topic', project: { ...course, node_count: 1 }, tree: [node('Limits')], shown: true },
    { name: 'a course with one topic and cards', project: { ...course, card_count: 12, node_count: 1 }, tree: [node('Limits')], shown: true },
    { name: 'a one-part deck before its tree has loaded', project: { ...deck, node_count: 1 }, tree: [], shown: false },
    { name: 'a deck of many sections before its tree has loaded', project: { ...deck, card_count: 1501, node_count: 30 }, tree: [], shown: true },
];

section(`desktop: the Navigation column${BASE ? ` (${BASE})` : ''}`);
for (const c of cases) {
    const s = await show({ ...c, phone: false });
    // An absent column only means something beside a page that did render.
    check(`${c.name}: the page itself is drawn`, s.page);
    check(`${c.name}: column ${c.shown ? 'shown' : 'not drawn'}`, s.column === c.shown, `column=${s.column}`);
    s.close();
}

section(`phone: the menu button and its drawer${BASE ? ` (${BASE})` : ''}`);
for (const c of cases) {
    const s = await show({ ...c, phone: true });
    check(`${c.name}: menu button ${c.shown ? 'shown' : 'absent'}`, s.menu === c.shown, `menu=${s.menu}`);
    check(`${c.name}: drawer ${c.shown ? 'mounted' : 'absent'}`, s.drawer === c.shown, `drawer=${s.drawer}`);
    check(`${c.name}: no column beside the page on a phone`, !s.column);
    s.close();
}

section(`the column follows the tree as it changes${BASE ? ` (${BASE})` : ''}`);
{
    // Opened before its tree arrives, then the tree lands, then a part is
    // added under the deck, then taken away again.
    const one = node('Dutch words');
    const s = await show({ project: { ...deck, node_count: 1 }, tree: [], phone: false });
    check('a one-part deck still loading: no column', !s.column);
    await s.set({ tree: [one] });
    check('…its one-node tree arrives: still no column', !s.column);
    await s.set({ tree: [{ ...one, children: [node('Verbs', [], { parent_id: one.id })] }] });
    check('…a section is added under it: the column appears', s.column);
    await s.set({ tree: [one] });
    check('…the section is removed again: the column goes', !s.column);
    s.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
