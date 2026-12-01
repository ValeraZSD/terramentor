#!/usr/bin/env node
/**
 * tools/not-added-list-gates.mjs — the course's build screen names the files
 * and links the New course window refused, and why.
 *
 *   node tools/not-added-list-gates.mjs
 *
 * The New course window says, row by row, which material it cannot use: a
 * link it could not read, a file over the size limit, a file the server
 * refused. Pressing Create closes that window, and the run's screen that
 * replaces it said nothing about them, so which files had to be added again
 * was gone. Now Create hands the run `refusedRows(files)` (SourceFiles.tsx)
 * and the run's screen lists it, open, at the top of its scrolling body.
 * A file with no text is not in the list: Create sends it, and the course
 * keeps it in its Vault (server/stagedDocuments.js `claimStaged`).
 *
 * Asserted:
 *   - `refusedRows` keeps exactly the refused rows of a table of every row
 *     kind (this gate's own answers: names and reason texts written here),
 *     with the name the row draws (a link's title once the reader found one);
 *   - the real SourceFiles list, mounted with the same rows, draws each of
 *     those reasons on that row: one text in both places;
 *   - the real CreationRunView with a run that carries the list: a "Not added"
 *     box, open, inside the scrolling body (not the fixed head), in both
 *     views; opened, each name and reason, and where a fixed file can go; a
 *     list of links alone has no Vault line; no list, or an empty one, no box;
 *   - Create passes the list (the one line in NewProjectModal that wires it).
 *
 * Mounts the real components in jsdom; the store, `../api` and i18n are stubbed.
 */
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || !detail ? '' : `  (${detail})`}`);
};

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
globalThis.localStorage = window.localStorage;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
for (const k of ['HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'SVGSVGElement', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    if (window[k]) globalThis[k] = typeof window[k] === 'function' && /^[a-z]/.test(k) ? window[k].bind(window) : window[k];
}
globalThis.ResizeObserver ??= class { observe() { } unobserve() { } disconnect() { } };
window.ResizeObserver ??= globalThis.ResizeObserver;
window.matchMedia ??= (q) => ({ matches: false, media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
globalThis.matchMedia = window.matchMedia;
window.HTMLElement.prototype.scrollIntoView ??= function () { };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const stubs = {
    // The key is the text, with its values filled in, as English renders it.
    'react-i18next': `const fill = (k, o) => o ? k.replace(/{{(\\w+)}}/g, (_, n) => String(o[n] ?? '')) : k;
        export const useTranslation = () => ({ t: fill, i18n: { language: 'en' } });`,
    'i18n': `export default { t: (k) => k, language: 'en' }; export const k = (s) => s; export const currentLocale = () => 'en';`,
    'store': `import { useSyncExternalStore } from 'react';
        const g = globalThis;
        g.__st = { state: {}, subs: new Set() };
        g.__setState = (patch) => { g.__st.state = { ...g.__st.state, ...patch }; g.__st.subs.forEach(f => f()); };
        export const useStore = (sel) => useSyncExternalStore(
            (cb) => { g.__st.subs.add(cb); return () => g.__st.subs.delete(cb); },
            () => sel(g.__st.state));
        useStore.getState = () => g.__st.state;
        export const themeKeyOf = () => 'light';
        export const isDarkTheme = () => false;`,
    'api': `export const api = new Proxy({}, { get: () => () => new Promise(() => { }) });
        export const newAttemptId = () => 'attempt';`,
};
const stubPlugin = {
    name: 'stubs',
    setup(b) {
        b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+store$/ }, () => ({ path: 'store', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+api$/ }, () => ({ path: 'api', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js', resolveDir: repo }));
    },
};
const cacheDir = join(repo, 'node_modules', '.cache');
mkdirSync(cacheDir, { recursive: true });
const out = join(mkdtempSync(join(cacheDir, 'not-added-list-gates-')), 'bundle.cjs');
await esbuild.build({
    stdin: {
        contents: `export { refusedRows, default as SourceFiles } from './src/components/creation/SourceFiles.tsx';
            export { default as CreationRunView } from './src/components/creation/CreationRunView.tsx';
            export { useCreationRuns } from './src/components/creation/creationRuns.ts';
            export { MemoryRouter } from 'react-router-dom';`,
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
const { refusedRows, SourceFiles, CreationRunView, useCreationRuns, MemoryRouter } = require(out);
rmSync(dirname(out), { recursive: true, force: true });
const h = React.createElement;
const t = (k, o) => (o ? k.replace(/{{(\w+)}}/g, (_, n) => String(o[n] ?? '')) : k);

async function mount(el) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await React.act(async () => { root.render(el); });
    return { host, unmount: async () => { await React.act(async () => root.unmount()); host.remove(); } };
}

// ---- which rows, by what name, and why --------------------------------------
// One row of every kind the New course window can hold. `listed` is this
// gate's own answer, written out: the name the row shows and the reason text.
const OK_DOC = { ok: true, title: 'x', file_type: 'pdf', file_size: 10, page_count: 3, char_count: 900, suggestedTitle: 'x', titleFrom: 'filename', structure: { method: 'none', sections: 0, top: [], topCount: 0 }, language: 'en' };
const ROWS = [
    { row: { key: 'a', name: 'notes.pdf', size: 10, status: 'done', doc: { ...OK_DOC, id: '1', noText: false } }, listed: null },
    { row: { key: 'b', name: 'reading.pdf', size: 10, status: 'reading' }, listed: null },
    // Kept by the course, in its Vault, though nothing is built from it.
    { row: { key: 'c', name: 'scan.pdf', size: 10, status: 'done', doc: { ...OK_DOC, id: '2', noText: true } }, listed: null },
    { row: { key: 'd', name: 'lecture-video.mp4', size: 30e6, status: 'done', error: 'Over the 25 MB limit for one file.' },
        listed: ['lecture-video.mp4', 'Over the 25 MB limit for one file.'] },
    { row: { key: 'e', name: 'old.pdf', size: 10, status: 'done', doc: { ok: false, name: 'old.pdf', error: 'File does not look like a valid PDF.' } },
        listed: ['old.pdf', 'File does not look like a valid PDF.'] },
    { row: { key: 'f', name: 'odd.bin', size: 10, status: 'done', doc: { ok: false, name: 'odd.bin' } },
        listed: ['odd.bin', 'It could not be read.'] },
    { row: { key: 'g', name: 'example.com', size: 0, status: 'done', url: 'https://example.com/page', fail: { reason: 'blocked', fix: 'file' } },
        listed: ['example.com', 'The site did not let the app read this page. Save the page as a file and add that instead.'] },
    { row: { key: 'h', name: 'example.org', size: 0, status: 'done', url: 'https://example.org/big.pdf', fail: { reason: 'too_large' } },
        listed: ['example.org', 'This file is bigger than the 25 MB the app reads.'] },
    { row: { key: 'i', name: 'example.net', size: 0, status: 'done', url: 'https://example.net/x', fail: { reason: 'something_new' } },
        listed: ['example.net', 'The link could not be read.'] },
    // The reader found the video's title: the row is named by it.
    { row: { key: 'j', name: 'youtube.com', size: 0, status: 'done', url: 'https://youtube.com/watch?v=x', fail: { reason: 'no_captions', fix: 'topic', title: 'Waves, part 2' } },
        listed: ['Waves, part 2', null] },
    { row: { key: 'k', name: 'Waves, part 1', size: 0, status: 'done', url: 'https://youtube.com/watch?v=y', doc: { ...OK_DOC, id: '3', noText: false, source: { kind: 'video' } } }, listed: null },
];
const got = refusedRows(ROWS.map(r => r.row), t);
const want = ROWS.filter(r => r.listed);
check('refusedRows lists exactly the refused rows, in their order (no usable, unread or no-text one)',
    JSON.stringify(got.map(g => g.key)) === JSON.stringify(want.map(w => w.row.key)), JSON.stringify(got.map(g => g.key)));
for (const w of want) {
    const g = got.find(x => x.key === w.row.key);
    const [name, reason] = w.listed;
    check(`${w.row.key}: named "${name}"${reason ? `, because "${reason.slice(0, 36)}…"` : ''}`,
        g?.name === name && (reason == null || g?.reason === reason), JSON.stringify(g));
}
check('the links are marked links and the files files',
    got.every(g => g.link === ROWS.find(r => r.row.key === g.key).row.url != null));

// The dialog's own rows draw the same reasons: one text, said twice.
globalThis.__setState({ addToast() { } });
const noop = () => { };
const list = await mount(h(SourceFiles, { files: ROWS.map(r => r.row), onAdd: noop, onRemove: noop, onLinks: noop, fixes: { onRetry: noop, onTranscript: noop, onUseTitle: noop } }));
const names = got.map(g => g.name);
for (const g of got) {
    // The smallest box holding this row's name and reason and no other row's name.
    const row = [...list.host.querySelectorAll('*')].find(el => el.textContent.includes(g.name) && el.textContent.includes(g.reason)
        && names.every(n => n === g.name || !el.textContent.includes(n)));
    check(`the dialog's ${g.name} row says the same reason`, !!row);
}
await list.unmount();

// ---- the build screen -------------------------------------------------------
globalThis.__setState({ openProject() { }, studyProject() { }, showConfirm: async () => false, aiTasks: [] });
const STARTED = 1_764_576_000_000; // a fixed moment: nothing here reads the clock's answer

function runWith(notAdded, tree = []) {
    const key = 'run-1';
    const run = {
        key, runId: 'r1', taskId: null, name: 'Physics', color: '#3b82f6', projectId: null, status: 'live',
        input: { name: 'Physics', description: '', color: '#3b82f6', icon: 'brain', language: 'en', documents: [], ...(notAdded ? { notAdded } : {}) },
        phase: 'planning', messageKey: null, params: null, currentCategory: null, currentElement: null, currentSubElement: null,
        queuePosition: null, track: null, trackAt: 0, tree, shape: null, shapeBy: null, topicsWritten: null, log: [],
        model: '', summary: '', thinking: '', totalResources: 0, error: null, errorKey: null, errorParams: null, failure: null,
        startedAt: STARTED, finishedAt: null, attempt: 0, inputKnown: true,
    };
    useCreationRuns.setState({ runs: { [key]: run }, order: [key], viewing: key, draft: null });
}
const mountRun = () => mount(h(MemoryRouter, null, h(CreationRunView)));
const box = () => [...document.querySelectorAll('details')].find(d => d.querySelector('summary')?.textContent.includes('Not added to the course'));
const body = () => document.querySelector('[data-run-body]');

runWith(got);
let view = await mountRun();
let details = box();
check('the build screen has a "Not added to the course" box with the count', !!details && details.querySelector('summary').textContent.includes(`: ${got.length}`), details?.textContent.slice(0, 60));
check('it comes open: the names are the news', details?.open === true);
check('it sits in the scrolling body, not the fixed head', !!details && !!body()?.contains(details));
if (details) {
    details.open = true;
    const text = details.textContent;
    for (const g of got) check(`opened, it names ${g.name} with its reason`, text.includes(g.name) && text.includes(g.reason));
    check('it says where a fixed file can go', text.includes("Once a file is fixed, it can be added in the course's Vault."));
    check('no box of its own scrolls inside the body', ![...details.querySelectorAll('*')].some(el => /overflow-(y-)?(auto|scroll)/.test(el.className)));
}
// The other view: the Activity log.
const logTab = [...document.querySelectorAll('button, [role=radio], [role=tab]')].find(b => b.textContent.trim() === 'Activity log');
if (logTab) await React.act(async () => { logTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
check('on the Activity log too', !!logTab && !!box() && !!body()?.contains(box()));
await view.unmount();

runWith(got.filter(g => g.link));
view = await mountRun();
check('links alone: the box, with no Vault line', !!box() && box().querySelector('summary').textContent.includes(`: ${got.filter(g => g.link).length}`) && !box().textContent.includes('Vault'));
await view.unmount();

for (const [label, items] of [['nothing left out', []], ['no list kept (a run picked up after a reload)', undefined]]) {
    runWith(items);
    view = await mountRun();
    check(`${label}: no box`, !document.body.textContent.includes('Not added'));
    await view.unmount();
}

// ---- Create hands the list over --------------------------------------------
const modal = readFileSync(join(repo, 'src/components/NewProjectModal.tsx'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const at = modal.indexOf('const handleCreateWithAI');
const create = modal.slice(at, modal.indexOf('openCreationRun(key)', at));
check('Create passes refusedRows(files) to the run', at >= 0 && /startCreationRun\(\{[^}]*\bnotAdded:\s*refusedRows\(files,\s*t\)/.test(create));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
