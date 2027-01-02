#!/usr/bin/env node
/**
 * tools/not-added-list-gates.mjs — the New course window shows the files and
 * links it cannot use as problems, apart from the rest, and says why.
 *
 *   node tools/not-added-list-gates.mjs
 *
 * The New course window says, row by row, which material it cannot use: a
 * link it could not read, a file over the size limit, a file the server
 * refused. Those rows are their own group at the top, under one red heading.
 * They simply do not go on to the course: the build screen after Create does
 * not list them again. A file with no text is not refused: Create sends it,
 * and the course keeps it in its Vault (server/stagedDocuments.js `claimStaged`).
 *
 * Asserted:
 *   - `whyRefused` refuses exactly the refused rows of a table of every row
 *     kind (this gate's own answers: names and reason texts written here),
 *     and `rowName` names each as the row draws it (a link's title once the
 *     reader found one);
 *   - the real SourceFiles list, mounted with the same rows, draws each of
 *     those reasons on that row, the refused rows grouped first under one
 *     warning mark, each with its plain file or link icon and plain reason;
 *   - a refused row read again stays where it is until the read ends;
 *   - only a refused video FILE is told to paste its YouTube link.
 *
 * Mounts the real components in jsdom; the store, `../api` and i18n are stubbed.
 */
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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
        contents: `export { rowName, whyRefused, default as SourceFiles } from './src/components/creation/SourceFiles.tsx';`,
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
const { rowName, whyRefused, SourceFiles } = require(out);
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
        listed: ['lecture-video.mp4', 'Over the 25 MB limit for one file. For a video, paste its YouTube link, or add its transcript as a text file.'] },
    { row: { key: 'e', name: 'old.pdf', size: 10, status: 'done', doc: { ok: false, name: 'old.pdf', error: 'This PDF could not be opened: it may be damaged. Open it on your computer, save it again as a PDF and add that copy.' } },
        listed: ['old.pdf', 'This PDF could not be opened: it may be damaged. Open it on your computer, save it again as a PDF and add that copy.'] },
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
const got = ROWS.map(r => ({ key: r.row.key, name: rowName(r.row), reason: whyRefused(r.row, t) })).filter(g => g.reason != null);
const want = ROWS.filter(r => r.listed);
check('whyRefused refuses exactly the refused rows (no usable, unread or no-text one)',
    JSON.stringify(got.map(g => g.key)) === JSON.stringify(want.map(w => w.row.key)), JSON.stringify(got.map(g => g.key)));
for (const w of want) {
    const g = got.find(x => x.key === w.row.key);
    const [name, reason] = w.listed;
    check(`${w.row.key}: named "${name}"${reason ? `, because "${reason.slice(0, 36)}…"` : ''}`,
        g?.name === name && (reason == null || g?.reason === reason), JSON.stringify(g));
}
// Only a video FILE gets the YouTube line: the old PDF and the binary file not.
check('the YouTube line is on the video file alone',
    got.filter(g => g.reason?.includes('YouTube')).map(g => g.key).join() === 'd', got.filter(g => g.reason?.includes('YouTube')).map(g => g.key).join());

// The dialog's own rows draw the same reasons: one text, said twice.
globalThis.__setState({ addToast() { } });
const noop = () => { };
const list = await mount(h(SourceFiles, { files: ROWS.map(r => r.row), onAdd: noop, onRemove: noop, onLinks: noop, fixes: { transcripts: { current: new Map() }, onRetry: noop, onTranscript: noop, onUseTitle: noop } }));
const names = got.map(g => g.name);
for (const g of got) {
    // The smallest box holding this row's name and reason and no other row's name.
    const row = [...list.host.querySelectorAll('*')].find(el => el.textContent.includes(g.name) && el.textContent.includes(g.reason)
        && names.every(n => n === g.name || !el.textContent.includes(n)));
    check(`the dialog's ${g.name} row says the same reason`, !!row);
}
// Refused rows are a group of their own, ABOVE the rest, each drawn as a
// problem: interleaved and in grey, three refused among twenty were missed.
const groups = [...list.host.querySelectorAll('section')];
const rowsOf = (sec) => sec ? [...sec.querySelectorAll('li')] : [];
const nameOf = (li) => ROWS.find(r => li.textContent.includes(r.listed?.[0] ?? r.row.fail?.title ?? r.row.name))?.row.key;
check('the dialog draws two groups: the refused first, then the rest', groups.length === 2
    && rowsOf(groups[0]).length === got.length && rowsOf(groups[1]).length === ROWS.length - got.length,
    groups.map(s => rowsOf(s).length).join('+'));
check('the first group holds exactly the refused rows, in their order',
    JSON.stringify(rowsOf(groups[0]).map(nameOf)) === JSON.stringify(got.map(g => g.key)), JSON.stringify(rowsOf(groups[0]).map(nameOf)));
check(`its heading counts them against all the material ("Can't be added: ${got.length} of ${ROWS.length}")`,
    groups[0]?.querySelector('h3')?.textContent.trim() === `Can't be added: ${got.length} of ${ROWS.length}`, groups[0]?.querySelector('h3')?.textContent);
check(`the rest has its own heading ("Will be added: ${ROWS.length - got.length}")`,
    groups[1]?.querySelector('h3')?.textContent.trim() === `Will be added: ${ROWS.length - got.length}`, groups[1]?.querySelector('h3')?.textContent);
const red = (el) => /\btext-red-\d/.test(el?.getAttribute('class') ?? '');
// A reason is read, not an alarm: the plain dark text, never red (the heading
// says it once) and never the grey of a file that went in.
const plainReason = (el) => /\btext-slate-700\b/.test(el?.getAttribute('class') ?? '') && !red(el) && !/\btext-slate-500\b/.test(el?.getAttribute('class') ?? '');
// The warning mark: lucide names it in the svg's class.
const warnings = (el) => [...(el?.querySelectorAll('svg') ?? [])].filter(s => /circle-alert|alert-circle/.test(s.getAttribute('class') ?? '')).length;
check('ONE warning mark for the group, on its red heading, none on the rows',
    warnings(groups[0]?.querySelector('h3')) === 1 && red(groups[0]?.querySelector('h3')) && warnings(groups[0]) === 1, warnings(groups[0]));
for (const li of rowsOf(groups[0])) {
    const g = got.find(x => x.key === nameOf(li));
    const reasonEl = [...li.querySelectorAll('p')].find(p => p.textContent === g?.reason);
    // A link keeps the link mark, a file the file mark: the kind, not a warning.
    const kind = ROWS.find(r => r.row.key === g?.key)?.row.url != null ? 'lucide-link-2' : 'lucide-file-text';
    check(`${g?.name}: a plain ${kind === 'lucide-link-2' ? 'link' : 'file'} mark, the reason in plain dark text, a tinted row`,
        (li.querySelector('svg')?.getAttribute('class') ?? '').split(' ').includes(kind) && !red(li.querySelector('svg')) && (!g?.reason || plainReason(reasonEl)) && /\bbg-red-/.test(li.className), li.className);
}
check('no row in the rest is drawn as a problem', rowsOf(groups[1]).every(li => !/\bbg-red-/.test(li.className) && !red(li.querySelector('svg'))));
await list.unmount();

// "Try again" reads a refused link again: it stays in its group, the same
// element, until the read ends. Moved mid-read, it mounted anew and the
// focus fell out of the window.
{
    const props = { onAdd: noop, onRemove: noop, onLinks: noop, fixes: { transcripts: { current: new Map() }, onRetry: noop, onTranscript: noop, onUseTitle: noop } };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const draw = (files) => React.act(async () => { root.render(h(SourceFiles, { ...props, files })); });
    const base = ROWS.map(r => r.row);
    const at = (key, name = ROWS.find(r => r.row.key === key)?.row.name) => [...host.querySelectorAll('section')].findIndex(s => s.textContent.includes(name));
    await draw(base);
    const before = [...host.querySelectorAll('li')].find(li => li.textContent.includes('example.net'));
    // Read again: the reason is cleared while it reads, as queueRead does.
    await draw(base.map(f => f.key === 'i' ? { ...f, fail: undefined, status: 'reading' } : f));
    const during = [...host.querySelectorAll('li')].find(li => li.textContent.includes('example.net'));
    check('a refused row read again stays in the refused group while it reads', at('i') === 0, at('i'));
    check('…as the same element (nothing remounts, so the focus stays)', !!before && before === during);
    // The read ends well: now it moves to the rest.
    await draw(base.map(f => f.key === 'i' ? { ...f, fail: undefined, status: 'done', doc: { ...OK_DOC, id: '9', noText: false } } : f));
    check('once read, it moves to the rest', at('i') === 1, at('i'));
    // A row first read never sat in the refused group.
    await draw([...base, { key: 'z', name: 'fresh.pdf', size: 10, status: 'reading' }]);
    check('a new row, still reading, is in the rest', at('z', 'fresh.pdf') === 1, at('z', 'fresh.pdf'));
    await React.act(async () => root.unmount());
    host.remove();
}
// Nothing refused: one plain list, no headings.
const clean = await mount(h(SourceFiles, { files: ROWS.filter(r => !r.listed).map(r => r.row), onAdd: noop, onRemove: noop, onLinks: noop, fixes: { transcripts: { current: new Map() }, onRetry: noop, onTranscript: noop, onUseTitle: noop } }));
check('nothing refused: no group heading', clean.host.querySelectorAll('h3').length === 0 && clean.host.querySelectorAll('li').length === ROWS.length - got.length);
await clean.unmount();

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
