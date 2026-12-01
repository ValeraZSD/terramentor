#!/usr/bin/env node
/**
 * tools/not-added-list-gates.mjs — the course's build screen names the files
 * and links the New course window did not add, and why.
 *
 *   node tools/not-added-list-gates.mjs
 *
 * The New course window says, row by row, which material it cannot use: a
 * link it could not read, a file over the size limit, one the server refused,
 * one with no text. Pressing Create closes that window, and the run's screen
 * that replaces it said nothing about them, so which files had to be added
 * again was gone. Now Create hands the run `leftOut(files)` (SourceFiles.tsx)
 * and the run's screen lists it, folded, under its status.
 *
 * Asserted:
 *   - `leftOut` keeps exactly the refused rows (each kind once), with the
 *     reason its row draws, and none of the usable or unread ones;
 *   - the real CreationRunView, mounted with a run that carries the list, has
 *     a "Not added" box naming each one with its reason, and says where a file
 *     can be added later; links alone get no such line;
 *   - a run with nothing left out (or started where no list was kept) draws
 *     no box;
 *   - Create passes the list (the one line in NewProjectModal that wires it).
 *
 * Mounts the real components in jsdom; the store, `../api` and i18n are stubbed.
 */
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
        contents: `export { leftOut } from './src/components/creation/SourceFiles.tsx';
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
const { leftOut, CreationRunView, useCreationRuns, MemoryRouter } = require(out);
const h = React.createElement;
const t = (k, o) => (o ? k.replace(/{{(\w+)}}/g, (_, n) => String(o[n] ?? '')) : k);

// ---- leftOut: which rows, and the reason each row draws --------------------
// One row of every kind the New course window can hold. `out` is this test's
// own answer: refused rows by name, with the reason text the row shows.
const ROWS = [
    { row: { key: 'a', name: 'notes.pdf', size: 10, status: 'done', doc: { ok: true, id: 1, noText: false } }, out: null },
    { row: { key: 'b', name: 'reading.pdf', size: 10, status: 'reading' }, out: null },
    { row: { key: 'c', name: 'lecture-video.mp4', size: 30e6, status: 'done', error: 'Over the 25 MB limit for one file.' }, out: 'Over the 25 MB limit for one file.' },
    { row: { key: 'd', name: 'scan.pdf', size: 10, status: 'done', doc: { ok: true, id: 2, noText: true } }, out: 'No text was found in it.' },
    { row: { key: 'e', name: 'old.doc', size: 10, status: 'done', doc: { ok: false, name: 'old.doc', error: 'Unsupported file type' } }, out: 'Unsupported file type' },
    { row: { key: 'f', name: 'example.com', size: 0, status: 'done', url: 'https://example.com/page', fail: { reason: 'blocked', fix: 'file' } }, out: 'The site did not let the app read this page. Save the page as a file and choose it here.' },
    { row: { key: 'g', name: 'youtube.com', size: 0, status: 'done', url: 'https://youtube.com/watch?v=x', doc: { ok: true, id: 3, noText: false, source: { kind: 'video' } } }, out: null },
];
const got = leftOut(ROWS.map(r => r.row), t);
const want = ROWS.filter(r => r.out != null);
check('leftOut lists exactly the refused rows, in their order',
    JSON.stringify(got.map(g => g.name)) === JSON.stringify(want.map(w => w.row.name)), JSON.stringify(got.map(g => g.name)));
for (const w of want) {
    const g = got.find(x => x.name === w.row.name);
    check(`leftOut: ${w.row.name} says "${w.out.slice(0, 40)}…"`, g?.reason === w.out, g?.reason);
}
check('leftOut marks the link as a link and the files as files',
    got.find(g => g.name === 'example.com')?.link === true && got.filter(g => g.name !== 'example.com').every(g => g.link === false));

// ---- the build screen -------------------------------------------------------
globalThis.__setState({ openProject() { }, studyProject() { }, showConfirm: async () => false, aiTasks: [] });

function runWith(notAdded) {
    const key = 'run-1';
    const run = {
        key, runId: 'r1', taskId: null, name: 'Physics', color: '#3b82f6', projectId: null, status: 'live',
        input: { name: 'Physics', description: '', color: '#3b82f6', icon: 'brain', language: 'en', documents: [], ...(notAdded ? { notAdded } : {}) },
        phase: 'planning', messageKey: null, params: null, currentCategory: null, currentElement: null, currentSubElement: null,
        queuePosition: null, track: null, trackAt: 0, tree: [], shape: null, shapeBy: null, topicsWritten: null, log: [],
        model: '', summary: '', thinking: '', totalResources: 0, error: null, errorKey: null, errorParams: null, failure: null,
        startedAt: Date.now(), finishedAt: null, attempt: 0, inputKnown: true,
    };
    useCreationRuns.setState({ runs: { [key]: run }, order: [key], viewing: key, draft: null });
}

async function mountRun() {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await React.act(async () => { root.render(h(MemoryRouter, null, h(CreationRunView))); });
    const text = () => document.body.textContent;
    return { text, unmount: async () => { await React.act(async () => root.unmount()); host.remove(); } };
}

const LIST = got;
runWith(LIST);
let view = await mountRun();
const summary = [...document.querySelectorAll('summary')].find(s => s.textContent.includes('Not added to the course'));
check('the build screen has a "Not added to the course" box with the count', !!summary && summary.textContent.includes(`: ${LIST.length}`), summary?.textContent);
for (const item of LIST) {
    check(`the box names ${item.name} with its reason`, view.text().includes(item.name) && view.text().includes(item.reason));
}
check('it says a file can be added later, in the Vault', view.text().includes("A file can be added later, in the course's Vault."));
check('the box sits above the Outline / Activity log switch',
    !!summary && view.text().indexOf('Not added to the course') < view.text().indexOf('Activity log'));
await view.unmount();

runWith(LIST.filter(i => i.link));
view = await mountRun();
check('links alone: the box is drawn, with no line about the Vault',
    view.text().includes('Not added to the course: 1') && !view.text().includes('Vault'));
await view.unmount();

for (const [label, list] of [['nothing left out', []], ['no list kept (a run picked up after a reload)', undefined]]) {
    runWith(list);
    view = await mountRun();
    check(`${label}: no box`, !view.text().includes('Not added'));
    await view.unmount();
}

// ---- Create hands the list over --------------------------------------------
const modal = readFileSync(join(repo, 'src/components/NewProjectModal.tsx'), 'utf8');
const create = modal.slice(modal.indexOf('const handleCreateWithAI'), modal.indexOf('openCreationRun(key)', modal.indexOf('const handleCreateWithAI')));
check('Create passes leftOut(files) to the run', /startCreationRun\(\{[\s\S]*notAdded:\s*leftOut\(files,\s*t\)/.test(create));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
