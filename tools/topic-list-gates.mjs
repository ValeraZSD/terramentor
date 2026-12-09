#!/usr/bin/env node
/**
 * tools/topic-list-gates.mjs — a course with topics at its top is drawn as a
 * list of them, not as a board of phase cards.
 *
 * Run:  node tools/topic-list-gates.mjs
 *
 * Each topic at the top of a course was drawn as a phase card holding nothing,
 * pinned to the left of a wide pane, under an Add button that added a topic.
 * The Outline now draws those topics as one list centred at the reading width:
 * per row a status mark, the title, one Study button (the list's one primary
 * on the topic to do next) and a menu; the list's last row adds a topic, and
 * the header's one button adds a phase. A course with phases and loose topics
 * draws runs of rows and runs of cards in position order.
 *
 * The real NodeTree is mounted in jsdom over the courses below, with the
 * store, the API and i18n stubbed (a key renders as itself). Every expected
 * title, order and word is written out here from the fixture, never read from
 * the app's own rules (`outlineShape`, `nextTopicId`).
 *
 * Deterministic: a scratch database, no model, no network.
 */

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleTs } from './lib/bundleTs.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'topic-list-gates-'));
process.env.DB_PATH = join(scratch, 'gate.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
let boardOut = null;
process.on('exit', () => {
    for (const dir of [scratch, boardOut]) if (dir) try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows file locks */ }
});

const treeTs = await bundleTs('src/utils/tree.ts', scratch, { what: 'course tree', platform: 'node', needs: ['buildTree'] });
if (!treeTs) process.exit(0);

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const eq = (label, actual, expected) => {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    check(label, a === e, `expected ${e}, got ${a}`);
};

const db = (await import('../server/database.js')).default;
const addProject = (name) => Number(db.prepare(
    "INSERT INTO projects (name, kind, position) VALUES (?, 'curriculum', 0)",
).run(name).lastInsertRowid);
const ids = new Map(); // title -> id, for the fixture's own names
const titles = new Map(); // id -> title
const addNode = (projectId, parentId, title, position, { status = 'not_started', note = 0 } = {}) => {
    const id = Number(db.prepare(
        'INSERT INTO nodes (project_id, parent_id, title, position, is_note, status) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(projectId, parentId, title, position, note, status).lastInsertRowid);
    ids.set(title, id);
    titles.set(id, title);
    return id;
};
const courseRow = (id) => db.prepare('SELECT id, name, ai_generating, creation_finished, made_from FROM projects WHERE id = ?').get(id);
const courseRows = (id) => db.prepare('SELECT * FROM live_nodes WHERE project_id = ? ORDER BY position').all(id);

// ---- the Outline board, mounted in jsdom ----------------------------------------------

const repo = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
let boardCache = null;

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
        'react-i18next': `export const useTranslation = () => ({ t: (k, p) => k.replace(/{{(\\w+)}}/g, (m, n) => p?.[n] ?? m), i18n: { language: 'en' } });`,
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
        'api': `export const api = new Proxy({}, { get: (_, name) => name === 'deleteEffect' ? async (id) => (globalThis.__deleteEffect ? globalThis.__deleteEffect(id) : { removes: null }) : () => new Promise(() => { }) }); export const newAttemptId = () => 'attempt';`,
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
    const cacheDir = join(repo, 'node_modules', '.cache');
    mkdirSync(cacheDir, { recursive: true });
    boardOut = mkdtempSync(join(cacheDir, 'topic-list-gates-'));
    const out = join(boardOut, 'board.cjs');
    await esbuild.build({
        stdin: { contents: `export { default as NodeTree } from './src/components/NodeTree.tsx'; export { TopicRowCopy, showsStudyIcon } from './src/components/TopicList.tsx';`, resolveDir: repo, loader: 'tsx' },
        bundle: true, format: 'cjs', platform: 'node', outfile: out,
        jsx: 'automatic', loader: { '.css': 'empty', '.svg': 'dataurl' },
        packages: 'external',
        define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
        plugins: [stubPlugin], logLevel: 'silent',
    });
    const React = require('react');
    const { createRoot } = require('react-dom/client');
    const { NodeTree, TopicRowCopy, showsStudyIcon } = require(out);
    boardCache = { NodeTree, TopicRowCopy, showsStudyIcon, React, createRoot, window };
    return boardCache;
}

/** What the store was asked to do while a board was mounted. */
const calls = [];

async function mountBoard(id, store = {}) {
    const { NodeTree, React, createRoot, window } = await boardModule();
    calls.length = 0;
    const rows = courseRows(id);
    globalThis.__setState({
        currentProjectId: id, projects: [{ ...courseRow(id), color: '#3b82f6' }],
        tree: treeTs.buildTree(rows), nodes: rows, expanded: {}, selectedNodeId: null,
        loadProjects: async () => { }, openForNow: () => { }, selectNode: () => { }, toggleExpanded: () => { },
        createNode: async (data) => { calls.push(['createNode', data]); return { id: 9999, ...data }; },
        reorderNodes: async (...args) => { calls.push(['reorderNodes', ...args]); },
        moveNode: async (...args) => { calls.push(['moveNode', ...args]); },
        askWrap: (topic) => { calls.push(['askWrap', topic.id]); },
        deleteNode: async () => { }, updateNode: async () => { }, skipNode: async () => true, studyNode: () => { },
        showConfirm: async () => false,
        ...store,
    });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const act = (fn) => React.act(fn);
    act(() => root.render(React.createElement(NodeTree)));
    const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    return { host, act, settle, window, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

const tokens = (el) => (el?.getAttribute('class') ?? '').split(/\s+/);
/** A primary is the accent-filled button: the class `bg-accent` itself, not a tint of it. */
const isPrimary = (el) => tokens(el).includes('bg-accent');
const rowTitle = (li) => li?.querySelector('[data-row="title"] [dir="auto"]')?.textContent ?? null;
const topicRows = (host) => [...host.querySelectorAll('[data-topic-row]')];

/** The column's top-level sequence: runs of rows (titles, `+add` for the adding row) and runs of cards. */
function columnSequence(host) {
    const column = host.querySelector('[data-outline-column]');
    if (!column) return null;
    return [...column.children].map((child) => {
        if (child.matches('[data-topic-list]')) {
            return ['rows', [...child.children].map((li) => (li.hasAttribute('data-topic-row') ? rowTitle(li) : li.querySelector('input[data-add-topic]') ? '+add' : '?'))];
        }
        if (child.matches('[data-card-grid]')) {
            return ['cards', [...child.querySelectorAll('[data-category-id]')].map((c) => titles.get(Number(c.getAttribute('data-category-id'))) ?? '?')];
        }
        return ['?', []];
    });
}

/** Opens a row's ⋮ menu, returns its item labels, and closes it again. */
async function menuOf(board, li) {
    const trigger = li?.querySelector('button[aria-label^="Actions for"]');
    if (!trigger) return null;
    board.act(() => trigger.click());
    const items = [...document.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent);
    board.act(() => trigger.click());
    return items;
}

async function pressMenuItem(board, li, label) {
    const trigger = li?.querySelector('button[aria-label^="Actions for"]');
    if (!trigger) return false;
    board.act(() => trigger.click());
    const item = [...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent === label);
    if (!item) { board.act(() => trigger.click()); return false; }
    await board.act(async () => { item.click(); await new Promise((r) => setTimeout(r, 0)); });
    return true;
}

/** Every word a learner meets on the board: text, labels, placeholders, tooltips. */
function wordsIn(...els) {
    const out = [];
    for (const el of els) {
        if (!el) continue;
        out.push(el.textContent);
        for (const n of [el, ...el.querySelectorAll('*')]) {
            for (const a of ['aria-label', 'placeholder', 'title']) if (n.getAttribute?.(a)) out.push(n.getAttribute(a));
        }
    }
    return out.join(' | ');
}
const OLD_WORDS = /\b(items?|child|children)\b/i;

// ---- a course with no phases: five rows, one a note ---------------------------------

const topics = addProject('Mechanics basics');
addNode(topics, null, 'Vectors', 0, { status: 'completed' });
addNode(topics, null, 'Forces', 1, { status: 'in_progress' });
addNode(topics, null, 'Energy', 2);
addNode(topics, null, 'Momentum', 3, { status: 'skipped' });
addNode(topics, null, 'Formula sheet', 4, { note: 1 });

let board = await mountBoard(topics);
try {
    const { host } = board;
    console.log('a course with no phases');
    eq('…draws its top rows as list rows, in position order', topicRows(host).map(rowTitle), ['Vectors', 'Forces', 'Energy', 'Momentum', 'Formula sheet']);
    check('…and no phase card', host.querySelector('[data-category-id]') === null);
    eq('…under the heading Topics', host.querySelector('h2')?.textContent ?? null, 'Topics');
    const headerButtons = [...host.querySelectorAll('[data-outline-header] button')];
    eq('…whose one button adds a phase', headerButtons.map((b) => b.textContent), ['Add phase']);
    check('…outlined, not the screen\'s primary', headerButtons.length === 1 && !isPrimary(headerButtons[0]), tokens(headerButtons[0]).join(' '));
    for (const [name, sel] of [['header', '[data-outline-header]'], ['list column', '[data-outline-column]']]) {
        const t = tokens(host.querySelector(sel));
        check(`…the ${name} is centred at the reading width (max-w-2xl mx-auto)`, t.includes('max-w-2xl') && t.includes('mx-auto'), t.join(' '));
    }

    const primaries = [...host.querySelectorAll('button')].filter(isPrimary);
    eq('…one primary button on the whole board', primaries.length, 1);
    eq('…Continue, on the topic under way', primaries.map((b) => [rowTitle(b.closest('[data-topic-row]')), b.textContent]), [['Forces', 'Continue']]);
    const studyOf = (title) => {
        const li = topicRows(host).find((r) => rowTitle(r) === title);
        return [...(li?.querySelectorAll('button') ?? [])].find((b) => /^(Study|Continue)$/.test(b.textContent))?.textContent ?? null;
    };
    eq('…every other open topic has a plain Study; a skipped topic and a note none',
        ['Vectors', 'Energy', 'Momentum', 'Formula sheet'].map(studyOf), ['Study', 'Study', null, null]);

    const row = (title) => topicRows(host).find((r) => rowTitle(r) === title);
    {
        // A press anywhere on the row selects it through the title button,
        // whose overlay covers the row; the row's other controls sit above it.
        const li = row('Energy');
        const title = li?.querySelector('[data-row="title"]');
        const tt = tokens(title);
        check('…a row\'s title button covers the row (after:absolute after:inset-0 inside a relative row)',
            tt.includes('after:absolute') && tt.includes('after:inset-0') && tokens(li).includes('relative'), tt.join(' '));
        const others = [...(li?.querySelectorAll('button') ?? [])].filter((b) => b !== title);
        const above = (b) => { for (let el = b; el && el !== li; el = el.parentElement) if (tokens(el).includes('z-[1]')) return true; return false; };
        eq('…grip, status, Study and menu all sit above that overlay', others.map(above), [true, true, true, true]);
    }
    eq('…a topic\'s menu: rename, move either way, skip, put it in a phase, delete',
        await menuOf(board, row('Energy')), ['Rename', 'Move earlier', 'Move later', 'Skip topic', 'Put it in a phase', 'Delete']);
    eq('…the first row cannot move earlier', await menuOf(board, row('Vectors')), ['Rename', 'Move later', 'Skip topic', 'Put it in a phase', 'Delete']);
    eq('…a skipped topic is not offered Skip', await menuOf(board, row('Momentum')), ['Rename', 'Move earlier', 'Move later', 'Put it in a phase', 'Delete']);
    eq('…a note is renamed, moved or deleted only', await menuOf(board, row('Formula sheet')), ['Rename', 'Move earlier', 'Delete']);

    await pressMenuItem(board, row('Energy'), 'Put it in a phase');
    eq('…Put it in a phase opens the wrap question on that topic', calls.filter((c) => c[0] === 'askWrap'), [['askWrap', ids.get('Energy')]]);

    const text = wordsIn(host.querySelector('[data-outline-header]'), host.querySelector('[data-outline-column]'));
    check('…no word on the board says item or child', !OLD_WORDS.test(text), text.match(OLD_WORDS)?.[0]);
    board.act(() => headerButtons[0]?.click());
    const dialog = document.querySelector('[role="dialog"]');
    check('…nor the dialog its button opens', !!dialog && !OLD_WORDS.test(wordsIn(dialog)), dialog ? wordsIn(dialog) : 'no dialog');
    eq('…which adds a phase', dialog?.querySelector('h2')?.textContent ?? null, 'Create phase');
} finally {
    board.unmount();
}

// ---- Delete asks first, naming what goes -----------------------------------------------

console.log('a row\'s Delete');
for (const [what, effect, want] of [
    ['a topic alone: the question names it as a topic', async () => ({ removes: null }),
        [['showConfirm', 'Delete topic', 'Delete "Energy"? You can bring it back from Recently deleted in Settings.']]],
    ['a topic that empties a phase: the title names both rows', async () => ({ removes: { id: 1, title: 'Mechanics', parent_id: null } }),
        [['showConfirm', 'Delete "Energy" and the phase "Mechanics"?', '"Mechanics" holds nothing else. You can bring both back from Recently deleted in Settings.']]],
    ['an unanswered lookup: nothing is asked, a toast names the topic', async () => { throw new Error('offline'); },
        [['addToast', 'error', 'Failed to delete "Energy"']]],
]) {
    globalThis.__deleteEffect = effect;
    board = await mountBoard(topics, {
        showConfirm: async (o) => { calls.push(['showConfirm', o.title, o.message]); return false; },
        addToast: (type, message) => { calls.push(['addToast', type, message]); },
        deleteNode: async (id) => { calls.push(['deleteNode', id]); },
    });
    try {
        const energy = topicRows(board.host).find((r) => rowTitle(r) === 'Energy');
        await pressMenuItem(board, energy, 'Delete');
        await board.settle();
        eq(`…${what}`, calls.filter((c) => ['showConfirm', 'addToast', 'deleteNode'].includes(c[0])), want);
    } finally {
        board.unmount();
    }
}
globalThis.__deleteEffect = null;

// ---- the list's last row adds a topic ------------------------------------------------

async function addThroughRow(id, created) {
    const b = await mountBoard(id, { createNode: async (data) => { calls.push(['createNode', data]); return created; } });
    const input = b.host.querySelector('input[data-add-topic]');
    if (!input) { b.unmount(); return null; }
    const setValue = Object.getOwnPropertyDescriptor(b.window.HTMLInputElement.prototype, 'value').set;
    b.act(() => { input.focus(); setValue.call(input, 'Rotation'); input.dispatchEvent(new b.window.Event('input', { bubbles: true })); });
    await b.act(async () => {
        input.dispatchEvent(new b.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await new Promise((r) => setTimeout(r, 0));
    });
    const said = {
        asked: calls.filter((c) => c[0] === 'createNode').map((c) => c[1]),
        value: input.value, focused: document.activeElement === input,
        last: input.closest('li') === input.closest('ul')?.lastElementChild,
        placeholder: input.getAttribute('placeholder'),
        plusIsAccent: tokens(input.closest('li')?.querySelector('svg')).includes('text-accent-fg'),
        placeholderIsAccent: tokens(input).includes('placeholder:text-accent-fg'),
    };
    b.unmount();
    return said;
}

console.log('the add-a-topic row');
const added = await addThroughRow(topics, { id: 9999, title: 'Rotation' });
check('…is the list\'s last row', !!added?.last);
eq('…says Add a topic, in the accent colour, plus and all', added && [added.placeholder, added.plusIsAccent, added.placeholderIsAccent], ['Add a topic', true, true]);
eq('…Enter adds the typed title at the top of the course', added?.asked, [{ title: 'Rotation', parent_id: null }]);
eq('…then empties the field and keeps it for the next', added && [added.value, added.focused], ['', true]);
const refused = await addThroughRow(topics, null);
eq('…a refused add keeps what was typed', refused?.value, 'Rotation');
{
    // An Enter that confirms an input method's composition (Japanese, Chinese) is not an add.
    const b = await mountBoard(topics);
    const input = b.host.querySelector('input[data-add-topic]');
    const setValue = Object.getOwnPropertyDescriptor(b.window.HTMLInputElement.prototype, 'value').set;
    if (input) {
        b.act(() => { input.focus(); setValue.call(input, '回転'); input.dispatchEvent(new b.window.Event('input', { bubbles: true })); });
        await b.act(async () => {
            input.dispatchEvent(new b.window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
            await new Promise((r) => setTimeout(r, 0));
        });
    }
    eq('…an Enter that ends a composition adds nothing and keeps the text',
        input && [calls.filter((c) => c[0] === 'createNode').length, input.value], [0, '回転']);
    b.unmount();
}
{
    // Two Enters with no render between them (a fast double press) still add one topic.
    let finish = () => { };
    const b = await mountBoard(topics, {
        createNode: (data) => { calls.push(['createNode', data]); return new Promise((r) => { finish = () => r({ id: 9999, ...data }); }); },
    });
    const input = b.host.querySelector('input[data-add-topic]');
    const setValue = Object.getOwnPropertyDescriptor(b.window.HTMLInputElement.prototype, 'value').set;
    if (input) {
        b.act(() => { input.focus(); setValue.call(input, 'Rotation'); input.dispatchEvent(new b.window.Event('input', { bubbles: true })); });
        b.act(() => {
            input.dispatchEvent(new b.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            input.dispatchEvent(new b.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        await b.act(async () => { finish(); await new Promise((r) => setTimeout(r, 0)); });
    }
    eq('…two Enters before a render add the topic once', input && calls.filter((c) => c[0] === 'createNode').length, 1);
    b.unmount();
}

// ---- renaming a row ----------------------------------------------------------------------

{
    // A press on another control blurs the field: the save keeps the last
    // keystroke, typed in the same tick as the blur.
    const b = await mountBoard(topics, { updateNode: async (id, patch) => { calls.push(['updateNode', id, patch]); } });
    try {
        const energy = topicRows(b.host).find((r) => rowTitle(r) === 'Energy');
        await pressMenuItem(b, energy, 'Rename');
        const input = energy?.querySelector('input[aria-label="Topic title"]');
        const setValue = Object.getOwnPropertyDescriptor(b.window.HTMLInputElement.prototype, 'value').set;
        if (input) {
            await b.act(async () => {
                setValue.call(input, 'Energy and work');
                input.dispatchEvent(new b.window.Event('input', { bubbles: true }));
                input.dispatchEvent(new b.window.FocusEvent('focusout', { bubbles: true }));
                await new Promise((r) => setTimeout(r, 0));
            });
        }
        eq('…a blur right after the last keystroke saves that keystroke',
            calls.filter((c) => c[0] === 'updateNode').map((c) => c[2]), [{ title: 'Energy and work' }]);
    } finally {
        b.unmount();
    }
}

// ---- the next topic when none is under way ---------------------------------------------

const fresh = addProject('Optics');
addNode(fresh, null, 'Read me first', 0, { note: 1 });
addNode(fresh, null, 'Reflection', 1, { status: 'completed' });
addNode(fresh, null, 'Refraction', 2);
addNode(fresh, null, 'Lenses', 3);
board = await mountBoard(fresh);
try {
    const primaries = [...board.host.querySelectorAll('button')].filter(isPrimary);
    console.log('a course with nothing under way');
    eq('…its one primary is Study on the first topic not begun, past the note and the finished one',
        primaries.map((b) => [rowTitle(b.closest('[data-topic-row]')), b.textContent]), [['Refraction', 'Study']]);
} finally {
    board.unmount();
}

// ---- phases and loose topics together --------------------------------------------------

const mixed = addProject('Physics');
addNode(mixed, null, 'Units', 0);
const mech = addNode(mixed, null, 'Mechanics', 1);
addNode(mixed, mech, 'Kinematics', 0);
addNode(mixed, null, 'Graphs', 2);
addNode(mixed, null, 'Errors', 3);
const waves = addNode(mixed, null, 'Waves', 4);
addNode(mixed, waves, 'Sound', 0);
board = await mountBoard(mixed);
try {
    const { host } = board;
    console.log('a course with phases and loose topics');
    eq('…heading: Phases and topics', host.querySelector('h2')?.textContent ?? null, 'Phases and topics');
    eq('…runs of rows and runs of cards in position order, the adding row last', columnSequence(host), [
        ['rows', ['Units']], ['cards', ['Mechanics']], ['rows', ['Graphs', 'Errors']], ['cards', ['Waves']], ['rows', ['+add']],
    ]);
    const headerButtons = [...host.querySelectorAll('[data-outline-header] button')];
    check('…the same outlined Add phase', headerButtons.length === 1 && headerButtons[0].textContent === 'Add phase' && !isPrimary(headerButtons[0]));
    const units = topicRows(host).find((r) => rowTitle(r) === 'Units');
    await pressMenuItem(board, units, 'Move later');
    eq('…Move later takes a row past the next card in one step',
        calls.filter((c) => c[0] === 'reorderNodes'),
        [['reorderNodes', ['Mechanics', 'Units', 'Graphs', 'Errors', 'Waves'].map((t) => ids.get(t)), null, ids.get('Units')]]);
    const text = wordsIn(host.querySelector('[data-outline-header]'), host.querySelector('[data-outline-column]'));
    check('…no word on the board says item or child', !OLD_WORDS.test(text), text.match(OLD_WORDS)?.[0]);
    // Every ⋮ menu on the board: the topic rows', the cards' and their rows'.
    const menuWords = [];
    for (const trigger of host.querySelectorAll('button[aria-label^="Actions for"]')) {
        board.act(() => trigger.click());
        menuWords.push(...[...document.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent));
        board.act(() => trigger.click());
    }
    check('…nor any of its menus', menuWords.length > 0 && !OLD_WORDS.test(menuWords.join(' | ')), menuWords.join(' | '));
} finally {
    board.unmount();
}

// The course ends on a card, so the adding row stands alone after it; the first topic added
// there starts a run of rows, and the field the learner is typing in must be the same field.
board = await mountBoard(mixed, {
    createNode: async (data) => {
        const id = addNode(mixed, null, data.title, 5);
        const rows = courseRows(mixed);
        globalThis.__setState({ tree: treeTs.buildTree(rows), nodes: rows });
        return { id, ...data };
    },
});
try {
    const { host, act, window: w } = board;
    const input = host.querySelector('input[data-add-topic]');
    const setValue = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set;
    if (input) {
        act(() => { input.focus(); setValue.call(input, 'Rotation'); input.dispatchEvent(new w.Event('input', { bubbles: true })); });
        await act(async () => {
            input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            await new Promise((r) => setTimeout(r, 0));
        });
    }
    eq('…a topic added after the last card joins a run of rows before the adding row', columnSequence(host)?.at(-1) ?? null, ['rows', ['Rotation', '+add']]);
    eq('…and the field typed in stays in the page, empty and focused, for the next',
        input && [input.isConnected, input.value, document.activeElement === input], [true, '', true]);
} finally {
    board.unmount();
    db.prepare('DELETE FROM nodes WHERE project_id = ? AND parent_id IS NULL AND title = ?').run(mixed, 'Rotation');
}

// ---- a narrow list draws Study as its book ---------------------------------------------

// jsdom lays nothing out: the list reports the width a phone or a desk would give it.
// Its default sheet pads a list 40 px at the start, which the app's base styles take off.
const preflight = document.createElement('style');
preflight.textContent = 'ul, ol { margin: 0; padding: 0; }';
document.head.append(preflight);
Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() { return this.matches?.('[data-topic-list]') ? (globalThis.__listPx ?? 0) : 0; },
});
const studyButtons = (host) => topicRows(host).map((li) => {
    const b = [...li.querySelectorAll('button')].find((x) => /^(Study|Continue) /.test(x.getAttribute('aria-label') ?? ''));
    return b ? [b.textContent, b.getAttribute('aria-label'), isPrimary(b)] : null;
});
console.log('the list\'s width');
for (const [what, px, rootPx, words] of [
    ['a phone-wide list (320 px)', 320, 16, false],
    ['a desk-wide list (672 px)', 672, 16, true],
    ['560 px at the default text size', 560, 16, true],
    ['560 px with larger text (20 px root)', 560, 20, false],
    // 30rem is the line: one pixel under it is a phone's list, on it a desk's.
    ['479 px', 479, 16, false],
    ['480 px (30 rem)', 480, 16, true],
]) {
    globalThis.__listPx = px;
    document.documentElement.style.fontSize = rootPx === 16 ? '' : `${rootPx}px`;
    board = await mountBoard(topics);
    try {
        const want = [
            [words ? 'Study' : '', 'Study Vectors', false],
            [words ? 'Continue' : '', 'Continue Forces', true],
            [words ? 'Study' : '', 'Study Energy', false],
            null, null,
        ];
        eq(`…${what}: Study ${words ? 'worded' : 'as its book, named for its topic'}`, studyButtons(board.host), want);
        // The dragged copy draws the Study its row drew, whatever width it is
        // given: the row's own box is a border wider or narrower than the list.
        const { TopicRowCopy, showsStudyIcon, React, createRoot } = await boardModule();
        const forces = topicRows(board.host).find((r) => rowTitle(r) === 'Forces');
        const narrow = forces ? showsStudyIcon(forces) : null;
        eq(`…${what}: the row reads as ${words ? 'worded' : 'its book'}`, narrow, !words);
        const copyHost = document.createElement('div');
        document.body.append(copyHost);
        const copyRoot = createRoot(copyHost);
        const node = { id: 9999, title: 'Forces', status: 'in_progress', is_note: 0, children: [], cards: 0 };
        for (const width of [px - 2, px + 2]) {
            board.act(() => copyRoot.render(React.createElement(TopicRowCopy, { node, isNext: true, columns: '', width, narrow: !!narrow })));
            eq(`…${what}: its dragged copy at ${width} px draws the same Study`, copyHost.querySelector('[data-study="icon"]') !== null, !words);
        }
        board.act(() => copyRoot.unmount());
        copyHost.remove();
    } finally {
        board.unmount();
    }
}
globalThis.__listPx = 0;
document.documentElement.style.fontSize = '';
{
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(join(repo, 'src/components/NodeTree.tsx'), 'utf8');
    check('…the Outline hands the dragged copy the Study its row drew',
        /narrow:\s*showsStudyIcon\(topicRow\)/.test(src) && /<TopicRowCopy[^>]*narrow=\{copyFrame\.narrow\}/.test(src));
}

// ---- a course of phases keeps its board ------------------------------------------------

const phased = addProject('Chemistry');
const atoms = addNode(phased, null, 'Atoms', 0);
addNode(phased, atoms, 'Electrons', 0);
const bonds = addNode(phased, null, 'Bonds', 1);
addNode(phased, bonds, 'Covalent', 0);
board = await mountBoard(phased);
try {
    const { host } = board;
    console.log('a course of phases');
    eq('…stays a board of cards with no topic list', [host.querySelectorAll('[data-category-id]').length, host.querySelector('[data-topic-list]') === null], [2, true]);
    const headerButtons = [...host.querySelectorAll('[data-outline-header] button')];
    check('…whose Add phase is the screen\'s primary', headerButtons.length === 1 && headerButtons[0].textContent === 'Add phase' && isPrimary(headerButtons[0]));
} finally {
    board.unmount();
}

console.log(`\n${pass} passed, ${fail} failed`);
try { db.close(); } catch { /* best effort */ }
process.exit(fail ? 1 : 0);
