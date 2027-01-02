// tools/quiet-status-gates.mjs — the app speaks when there is something to do.
//
// Run:  node tools/quiet-status-gates.mjs
//
// WHY. A mark on every row says nothing about any of them and hides the one
// row that has a problem, and a "Saved" notice over a switch that has just
// moved teaches the reader to skip notices, the failed one included. The rule
// is in DESIGN.md ("When the app speaks"): what goes well is silent where the
// screen already shows it, a failure is always said, and an action that can be
// taken back is done at once and offers Undo.
//
// The first part MOUNTS the real components in jsdom (store, api and
// translations are stubs, no server) and presses the controls, once with a
// server that accepts and once with one that refuses. The second counts every
// success notice in `src` against the list below, each with its reason: a new
// one fails until its reason is written down.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve, dirname, relative } from 'node:path';
import { parseTsx, forEachChild, isCall } from './lib/tsxAst.mjs';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

// --- jsdom ----------------------------------------------------------------
const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
const { window } = dom;
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'Node', 'getComputedStyle', 'MutationObserver', 'localStorage', 'File']) {
    Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.requestAnimationFrame = (f) => setTimeout(() => f(Date.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.ResizeObserver = window.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
globalThis.IntersectionObserver = window.IntersectionObserver = class { observe() { } unobserve() { } disconnect() { } };
window.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
window.scrollTo = () => { };

// --- the real components, bundled ------------------------------------------
const PARTS = {
    VaultPanel: 'VaultPanel', SearchProvidersPanel: 'SearchProvidersPanel', DeckStages: 'deck/DeckStages',
    ModelJobsSection: 'settings/ModelJobsSection', WebAnswersSection: 'settings/WebAnswersSection',
    LearningSettings: 'settings/LearningSettings', FeedSettingsPanel: 'settings/FeedSettingsPanel',
    RecentlyDeletedSection: 'settings/RecentlyDeletedSection', MasteryTuningPanel: 'settings/MasteryTuningPanel',
    SrsTuningPanel: 'settings/SrsTuningPanel', BulkGenerateModal: 'BulkGenerateModal',
};
const stubs = {
    'react-i18next': `const fill = (k, o) => o ? k.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => String(o[n] ?? '')) : k;
        const t = (k, o) => fill(k, o);
        export const useTranslation = () => ({ t, i18n: { language: 'en' } });
        export const Trans = ({ children }) => children ?? null;
        export const initReactI18next = { type: '3rdParty', init() { } };`,
    'i18n': `const t = (k, o) => o ? k.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => String(o[n] ?? '')) : k;
        export default { t, language: 'en', on() { }, off() { } }; export const k = (s) => s; export const currentLocale = () => 'en'; export const uiLocale = () => 'en';`,
    'store': `import { useSyncExternalStore } from 'react';
        const g = globalThis;
        g.__st = { state: {}, subs: new Set() };
        g.__setState = (patch) => { g.__st.state = { ...g.__st.state, ...patch }; g.__st.subs.forEach(f => f()); };
        export const useStore = (sel) => useSyncExternalStore(
            (cb) => { g.__st.subs.add(cb); return () => g.__st.subs.delete(cb); },
            () => sel(g.__st.state));
        useStore.getState = () => g.__st.state;
        useStore.setState = (p) => g.__setState(typeof p === 'function' ? p(g.__st.state) : p);`,
    'api': `export const api = new Proxy({}, { get: (_, name) => (...args) => (globalThis.__api?.[name] ?? (() => new Promise(() => { })))(...args) });
        export const siteApi = api;
        export const newAttemptId = () => 'attempt';`,
};
mkdirSync(join(root, 'node_modules', '.cache'), { recursive: true });
const scratch = mkdtempSync(join(root, 'node_modules', '.cache', 'quiet-status-'));
const out = join(scratch, 'bundle.cjs');
let bundled;
try {
    await esbuild.build({
        stdin: {
            contents: Object.entries(PARTS).map(([name, file]) => `export { default as ${name} } from './src/components/${file}';`).join('\n')
                + `\nexport { MaterialPassPanel, OutlineBriefPanel } from './src/components/ExternalAuthoring';`
                + `\nexport { completionCaption } from './src/components/completion/summary';`
                + `\nexport { useEmbeddingStatus } from './src/components/settings/useEmbeddingStatus';`,
            resolveDir: root, loader: 'tsx',
        },
        bundle: true, format: 'cjs', platform: 'node', outfile: out,
        jsx: 'automatic', loader: { '.css': 'empty', '.svg': 'dataurl' },
        packages: 'external',
        define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
        plugins: [{
            name: 'stubs',
            setup(b) {
                b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
                for (const name of ['store', 'i18n', 'api']) {
                    b.onResolve({ filter: new RegExp(`^(\\.\\.?/)+${name}$`) }, () => ({ path: name, namespace: 'stub' }));
                }
                b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({ contents: stubs[args.path], loader: 'js', resolveDir: root }));
            },
        }],
        logLevel: 'silent',
    });
    bundled = require(out);
} finally {
    rmSync(scratch, { recursive: true, force: true });
}
const React = require('react');
const { createRoot } = require('react-dom/client');
const h = React.createElement;
const act = (fn) => React.act(fn);
const doc = window.document;
const flush = async (ms = 0) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

let toasts = [];
let asked = [];
/** A fresh store and server for one case. `showConfirm` answers yes, so a case
 *  that only passes because nobody pressed Cancel still counts the question. */
function world({ api = {}, state = {} } = {}) {
    toasts = []; asked = [];
    const region = doc.querySelector('[data-announcer]');
    if (region) region.textContent = '';
    globalThis.__api = api;
    globalThis.__setState({
        addToast: (type, message, details, action) => { toasts.push({ type, message, details, action }); },
        showConfirm: async (q) => { asked.push(q); return true; },
        searchProviders: [], currentProjectId: 1,
        loadProjects: async () => { }, loadSearchProviders: async () => { },
        ...state,
    });
}
const good = () => toasts.filter((x) => x.type === 'success');
const bad = () => toasts.filter((x) => x.type === 'error');
const said = () => JSON.stringify(toasts.map((x) => `${x.type}: ${x.message}`));

async function mounted(label, element, body) {
    const el = doc.createElement('div');
    doc.body.appendChild(el);
    const r = createRoot(el);
    try {
        await act(async () => r.render(element));
        await flush();
        await body(el);
    } catch (e) {
        check(`${label}: mounted and ran`, false, String(e?.stack ?? e).split('\n').slice(0, 2).join(' '));
    } finally {
        await act(async () => r.unmount());
        el.remove();
    }
}
const buttons = (el) => [...el.querySelectorAll('button,[role="switch"]')];
const byName = (el, name) => buttons(el).find((b) => (b.getAttribute('aria-label') || b.textContent || '').trim().startsWith(name));
const press = async (node) => {
    if (!node) throw new Error('nothing to press');
    await act(async () => { node.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true })); });
    await flush();
};
const type = async (node, value) => {
    const proto = node.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    await act(async () => {
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(node, value);
        node.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
};
/** What a screen reader is told without moving: the text of every live region. */
const announced = (el) => [...el.querySelectorAll('[role="status"],[aria-live="polite"]')].map((x) => x.textContent).join(' | ');
/** What was said through the page's own region (`announce`), which is filled a moment later. */
const heard = async () => { await flush(130); return doc.querySelector('[data-announcer]')?.textContent ?? ''; };
const refuse = async () => { throw new Error('disk full'); };

// ---------------------------------------------------------------------------
section('the vault marks the file that needs something, never the ones that are fine');
const file = (id, more = {}) => ({
    id, title: `File ${id}.md`, original_filename: `File ${id}.md`, file_type: 'text', status: 'ready',
    char_count: 1500, embedding_status: 'indexed', ...more,
});
world({ api: { getDocuments: async () => [
    file(1), file(2), file(3),
    file(4, { embedding_status: 'error' }),
    file(5, { embedding_status: 'unavailable' }),
    file(6, { embedding_status: null }),
    file(7, { file_type: 'pdf', recovery_status: 'recovered', recovery_meta: JSON.stringify({ method: 'vision', recovered: 3 }) }),
    file(8, { file_type: 'pdf', recovery_status: 'recovered', recovery_meta: JSON.stringify({ method: 'ocr', recovered: 3 }) }),
    file(9, { file_type: 'pdf', recovery_status: 'recovered', recovery_meta: JSON.stringify({ method: 'vision', recovered: 3, cancelled: true }) }),
    file(10, { file_type: 'pdf', recovery_status: 'failed', recovery_meta: JSON.stringify({ reason: 'no-gain' }) }),
    file(11, { status: 'failed', error: 'No text in it' }),
    file(12, { embedding_status: 'error' }),
    file(13, { file_type: 'pdf', recovery_status: 'recovered', recovery_meta: JSON.stringify({ method: 'vision', recovered: 1, degradedPages: [2, 3, 4] }) }),
] } });
await mounted('VaultPanel rows', h(bundled.VaultPanel, { projectId: 1 }), async (el) => {
    const row = (id) => [...el.querySelectorAll('li')].find((li) => li.textContent.includes(`File ${id}.md`))?.textContent ?? '';
    check('an indexed file says nothing about indexing', [1, 2, 3].every((id) => row(id) && !/index/i.test(row(id))), row(1));
    check('a file the index refused says so', /not indexed/i.test(row(4)), row(4));
    const mark = [...el.querySelectorAll('li [title]')].find((n) => /not indexed/i.test(n.textContent));
    check('…and says what that costs and where to try again', /Settings/.test(mark?.getAttribute('title') ?? ''), mark?.outerHTML);
    const help = el.querySelectorAll('button[aria-label^="Help:"]');
    check('…on a phone too, which has no hover: one (?) for the list, on the first such file', help.length === 1 && help[0].closest('li').textContent.includes('File 4.md'), `${help.length} marks`);
    await act(async () => { help[0]?.click(); });
    check('…whose press says it', /Settings/.test(doc.querySelector('[role="dialog"]')?.textContent ?? ''), doc.querySelector('[role="dialog"]')?.textContent);
    check('a file still waiting for a model carries no mark: it is indexed by itself later', ![5, 6].some((id) => /index/i.test(row(id))), row(5) + row(6));
    check('formulas read back cleanly are not announced', row(7) && !/math/i.test(row(7)), row(7));
    check('formulas read by OCR are: a vision model would do better', /math recovered/i.test(row(8)) && /OCR/.test(row(8)), row(8));
    check('a recovery that stopped early is said', /partial/i.test(row(9)), row(9));
    check('…and so is one that left pages unread', /partial/i.test(row(13)), row(13));
    check('a recovery that failed is said', /recovery failed/i.test(row(10)), row(10));
    check('a file that could not be read is said, with its reason', /Failed: /.test(row(11)), row(11));
});

section('files are added at once; a big batch can be taken back');
const pick = (n, from = 1) => Array.from({ length: n }, (_, i) => new window.File(['x'], `New ${from + i}.md`));
async function choose(el, files) {
    const input = el.querySelector('input[type="file"]');
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    await act(async () => { input.dispatchEvent(new window.Event('change', { bubbles: true })); });
    await flush(); await flush();
}
/** A server that keeps what it is given. */
function vaultServer({ refuses = () => false, holds = () => false, rowForRefused = false } = {}) {
    const kept = [file(900)];
    let next = 100;
    return {
        kept, removed: [],
        api: {
            getDocuments: async () => [...kept],
            uploadDocumentFiles: async (batch) => ({ documents: batch.map((f) => {
                if (refuses(f.name)) {
                    if (!rowForRefused) return { ok: false, title: f.name, status: 'failed', error: 'Not text' };
                    kept.push({ ...file(next), title: f.name, original_filename: f.name, status: 'failed', error: 'Not text' });
                    return { ok: false, id: next++, title: f.name, status: 'failed', error: 'Not text' };
                }
                const d = { ...file(next++), title: f.name, original_filename: f.name };
                kept.push(d);
                return { ok: true, id: d.id, title: d.title, status: 'ready' };
            }) }),
            deleteDocument: async (id) => {
                if (holds(id)) throw new Error('disk full');
                kept.splice(kept.findIndex((d) => d.id === id), 1);
            },
        },
    };
}
{
    const server = vaultServer();
    world({ api: server.api });
    await mounted('VaultPanel, 12 files', h(bundled.VaultPanel, { projectId: 1 }), async (el) => {
        await choose(el, pick(12));
        check('12 files go in without a question', asked.length === 0 && server.kept.length === 13, `${asked.length} asked, ${server.kept.length} kept`);
        const undo = toasts.filter((x) => x.action);
        check('one notice says what landed, with one Undo', toasts.length === 1 && undo.length === 1 && /12/.test(undo[0]?.message ?? '') && undo[0]?.action.label === 'Undo', said());
        await act(async () => { await undo[0]?.action.run(); });
        await flush();
        check('Undo takes out those 12 and leaves the file that was there', server.kept.length === 1 && server.kept[0].id === 900, `${server.kept.length} kept`);
        check('…and the list shows it', el.querySelectorAll('li').length === 1, `${el.querySelectorAll('li').length} rows`);
    });
}
{
    const server = vaultServer();
    world({ api: server.api });
    await mounted('VaultPanel, an Undo whose list cannot be read', h(bundled.VaultPanel, { projectId: 1 }), async (el) => {
        await choose(el, pick(12));
        server.api.getDocuments = async () => { throw new Error('offline'); };
        await act(async () => { await toasts.find((x) => x.action)?.action.run(); });
        await flush();
        check('files Undo took out leave the list though it cannot be read again', el.querySelectorAll('li').length === 1, `${el.querySelectorAll('li').length} rows`);
    });
}
{
    const server = vaultServer({ holds: (id) => id === 103 });
    world({ api: server.api });
    await mounted('VaultPanel, an Undo that half works', h(bundled.VaultPanel, { projectId: 1 }), async (el) => {
        await choose(el, pick(12));
        await act(async () => { await toasts.find((x) => x.action)?.action.run(); });
        await flush();
        check('a file Undo could not take out is said and stays on the list', bad().length === 1 && el.querySelectorAll('li').length === 2 && /New 4\.md/.test(el.textContent), `${said()} ${el.querySelectorAll('li').length} rows`);
    });
}
{
    const server = vaultServer({ refuses: (n) => n === 'New 2.md' });
    world({ api: server.api });
    await mounted('VaultPanel, 3 files', h(bundled.VaultPanel, { projectId: 1 }), async (el) => {
        await choose(el, pick(3));
        check('a few files make no success notice: they are on the list', good().length === 0 && toasts.every((x) => x.type === 'error'), said());
        check('…a screen reader still hears how many landed', /Added 2 files/.test(await heard()), await heard());
        check('the one that could not be read is said, by name', toasts.length === 1 && /New 2\.md/.test(bad()[0]?.message ?? ''), said());
        toasts = [];
        doc.querySelector('[data-announcer]').textContent = '';
        await choose(el, pick(3, 1).map((f, i) => i === 1 ? f : new window.File(['x'], `Again ${i}.md`)));
        check('…and hears it again when the next upload is as big', /Added 2 files/.test(await heard()), await heard());
        check('…and so is the one of the next upload, once', toasts.length === 1 && /New 2\.md/.test(bad()[0]?.message ?? ''), said());
        check('the new rows are the ones marked', [...el.querySelectorAll('li[data-just-added]')].map((li) => li.textContent.match(/(New|Again) \d+\.md/)?.[0]).join() === 'Again 0.md,Again 2.md',
            [...el.querySelectorAll('li[data-just-added]')].length + ' marked');
    });
}
{
    // A folder with files nobody can read: the server keeps a failed row for each.
    const server = vaultServer({ refuses: (n) => /[2468]\.md$/.test(n), rowForRefused: true });
    world({ api: server.api });
    let screen;
    await mounted('VaultPanel, left and opened again', h(bundled.VaultPanel, { projectId: 1 }), async (el) => {
        await choose(el, pick(12));
        screen = toasts.find((x) => x.action);
        check('a drop with failed files counts the good ones and offers Undo', /Added 7 files/.test(screen?.message ?? ''), said());
    });
    await mounted('VaultPanel, the second one', h(bundled.VaultPanel, { projectId: 1 }), async (el) => {
        const before = el.querySelectorAll('li').length;
        await act(async () => { await screen?.action.run(); });
        await flush();
        check('Undo takes the failed rows too, on whichever vault is open by then', before === 13 && el.querySelectorAll('li').length === 1, `${before} then ${el.querySelectorAll('li').length} rows`);
    });
}
{
    const server = vaultServer({ refuses: () => true, rowForRefused: true });
    world({ api: server.api });
    await mounted('VaultPanel, 12 files nobody can read', h(bundled.VaultPanel, { projectId: 1 }), async (el) => {
        await choose(el, pick(12));
        check('a drop that added nothing does not say "Added 0"', !toasts.some((x) => /Added/.test(x.message)) && bad().length > 0, said());
        const before = el.querySelectorAll('li').length;
        await act(async () => { await toasts.find((x) => x.action)?.action.run(); });
        check('…and its rows still go with one press', before === 13 && el.querySelectorAll('li').length === 1, `${before} then ${el.querySelectorAll('li').length} rows, ${said()}`);
    });
}
{
    const server = vaultServer();
    let go;
    const slow = new Promise((r) => { go = r; });
    world({ api: { ...server.api, uploadDocumentFiles: async (b) => { await slow; return server.api.uploadDocumentFiles(b); } } });
    await mounted('VaultPanel, left during the upload', h(bundled.VaultPanel, { projectId: 1 }), async (el) => { await choose(el, pick(2)); });
    go();
    await flush(20);
    check('an upload that ends after its page was left says so', good().length === 1 && /Added 2 files/.test(good()[0].message), said());
    const far = vaultServer();
    world({ api: far.api });
    await mounted('VaultPanel, new rows the page cannot show together', h(bundled.VaultPanel, { projectId: 1 }), async (el) => {
        // Sixty pixels a row, so the second new one is below the page.
        const real = window.Element.prototype.getBoundingClientRect;
        window.Element.prototype.getBoundingClientRect = function () {
            const at = this.tagName === 'LI' ? (/New 2/.test(this.textContent) ? window.innerHeight + 60 : 60) : 0;
            return { top: at, bottom: at + 60, left: 0, right: 300, width: 300, height: 60, x: 0, y: at };
        };
        try {
            await choose(el, pick(2));
            check('a new row below the page: the count is said, once', toasts.length === 1 && good().length === 1 && /Added 2 files/.test(good()[0].message), said());
            toasts = [];
            await choose(el, [new window.File(['x'], 'Near.md')]);
            check('…and not when every new row is in view: then it is only heard', toasts.length === 0 && /Added 1 file/.test(await heard()), `${said()} / ${await heard()}`);
        } finally { window.Element.prototype.getBoundingClientRect = real; }
    });
    const barred = vaultServer();
    world({ api: barred.api });
    await mounted('VaultPanel, a page that ends above a bottom bar', h('div', { 'data-page': '', style: { overflowY: 'auto' } }, h(bundled.VaultPanel, { projectId: 1 })), async (el) => {
        const page = el.querySelector('[data-page]');
        Object.defineProperty(page, 'clientHeight', { value: 400 });
        Object.defineProperty(page, 'scrollHeight', { value: 2000 });
        page.scrollTo = () => {};
        const real = window.Element.prototype.getBoundingClientRect;
        // The row is inside the window and under the bar.
        window.Element.prototype.getBoundingClientRect = function () {
            const [top, bottom] = this === page ? [0, 400] : this.tagName === 'LI' ? [500, 560] : [0, 60];
            return { top, bottom, left: 0, right: 300, width: 300, height: bottom - top, x: 0, y: top };
        };
        try {
            await choose(el, pick(1));
            check('a new row under the bar is not taken for a row in view', good().length === 1, said());
        } finally { window.Element.prototype.getBoundingClientRect = real; }
    });
    let reads = 0;
    const deaf = vaultServer();
    world({ api: { ...deaf.api, getDocuments: async () => { if (reads++) throw new Error('offline'); return deaf.api.getDocuments(); } } });
    await mounted('VaultPanel, the list not read again', h(bundled.VaultPanel, { projectId: 1 }), async (el) => {
        await choose(el, pick(2));
        check('…and so does one whose list could not be read again', good().length === 1, said());
    });
}
{
    let staged = [];
    world();
    await mounted('VaultPanel, staging', h(bundled.VaultPanel, { stagedFiles: [], onStagedFilesChange: (f) => { staged = f; } }), async (el) => {
        await choose(el, pick(12));
        check('files waiting for a new course are taken without a question', asked.length === 0 && staged.length === 12 && toasts.length === 0, `${asked.length} asked, ${staged.length} staged`);
    });
}

// ---------------------------------------------------------------------------
section('a search link goes at once and Undo brings it back as it was');
const own = {
    id: 'pubchem', kind: 'search_provider', label: 'Find on PubChem', name: 'PubChem', icon: 'microscope',
    description: 'Compounds.', urlTemplate: 'https://pubchem.ncbi.nlm.nih.gov/#query={query}', surfaces: ['topic'], enabled: false, builtin: false,
};
const theirs = { ...own, id: 'google', name: 'Google', label: 'Search Google', builtin: true, enabled: true };
{
    const calls = [];
    world({
        api: {
            getSearchProviders: async () => ({ providers: [theirs] }),
            addSearchProvider: async (m) => { calls.push(['add', m]); return { ...m, enabled: true, builtin: false }; },
            setSearchProviderEnabled: async (id, on) => { calls.push(['enabled', id, on]); },
        },
        state: {
            searchProviders: [theirs, own],
            removeSearchProvider: async (id) => { calls.push(['remove', id]); globalThis.__setState({ searchProviders: globalThis.__st.state.searchProviders.filter((p) => p.id !== id) }); return true; },
            addSearchProvider: async () => { calls.push(['store add']); return true; },
        },
    });
    await mounted('SearchProvidersPanel', h(bundled.SearchProvidersPanel), async (el) => {
        await press(byName(el, 'Remove PubChem'));
        check('Remove removes, with no question first', asked.length === 0 && calls[0]?.join() === 'remove,pubchem', JSON.stringify(calls[0]));
        const undo = toasts.find((x) => x.action);
        check('the notice names the link and offers Undo', toasts.length === 1 && /PubChem/.test(undo?.message ?? '') && undo?.action.label === 'Undo', said());
        await act(async () => { await undo?.action.run(); });
        const back = calls.find((c) => c[0] === 'add')?.[1];
        check('Undo sends back everything that was typed', ['id', 'kind', 'label', 'name', 'icon', 'description', 'urlTemplate'].every((key) => back?.[key] === own[key]) && back?.surfaces.join() === 'topic', JSON.stringify(back));
        check('…and it comes back switched off, as it was', calls.some((c) => c.join() === 'enabled,pubchem,false'), JSON.stringify(calls.map((c) => c[0])));
        check('…with no second notice about it', toasts.length === 1, said());
        // `loadSearchProviders` reads nothing here, as when the list cannot be loaded.
        check('…and it is on screen, off, though the list was not read again', globalThis.__st.state.searchProviders.some((p) => p.id === 'pubchem' && p.enabled === false) && !!byName(el, 'Remove PubChem'), JSON.stringify(globalThis.__st.state.searchProviders.map((p) => p.id)));
    });
}
{
    world({
        api: { getSearchProviders: async () => ({ providers: [] }), addSearchProvider: refuse },
        state: { searchProviders: [own], removeSearchProvider: async () => { globalThis.__setState({ searchProviders: [] }); return true; } },
    });
    await mounted('SearchProvidersPanel, Undo refused', h(bundled.SearchProvidersPanel), async (el) => {
        await press(byName(el, 'Remove PubChem'));
        await act(async () => { await toasts.find((x) => x.action)?.action.run(); });
        check('an Undo that fails is said', bad().length === 1, said());
    });
    world({
        api: { getSearchProviders: async () => ({ providers: [] }), addSearchProvider: async (m) => ({ ...m, enabled: true, builtin: false }), setSearchProviderEnabled: refuse },
        state: { searchProviders: [own], removeSearchProvider: async () => { globalThis.__setState({ searchProviders: [] }); return true; } },
    });
    await mounted('SearchProvidersPanel, back but not switched off', h(bundled.SearchProvidersPanel), async (el) => {
        await press(byName(el, 'Remove PubChem'));
        await act(async () => { await toasts.find((x) => x.action)?.action.run(); });
        check('a link that came back switched on is on screen, and only its switch is said to have failed',
            globalThis.__st.state.searchProviders[0]?.enabled === true && bad().length === 1 && /Could not change/.test(bad()[0].message), said());
    });
    const sent = [];
    const taken = { ...own, urlTemplate: 'https://example.org/?q={query}' };
    world({
        api: { getSearchProviders: async () => ({ providers: [taken] }), addSearchProvider: async (m) => { sent.push(m.id); return m; }, setSearchProviderEnabled: async (id) => { sent.push(`off ${id}`); } },
        state: { searchProviders: [own], removeSearchProvider: async () => { globalThis.__setState({ searchProviders: [] }); return true; } },
    });
    await mounted('SearchProvidersPanel, the name taken again', h(bundled.SearchProvidersPanel), async (el) => {
        await press(byName(el, 'Remove PubChem'));
        // Added since, and the list on screen has not been read again: only the server knows.
        await act(async () => { await toasts.find((x) => x.action)?.action.run(); });
        check('Undo stands beside a new link of the same name, never over it', sent.length === 2 && !sent.includes('pubchem') && sent[1] === `off ${sent[0]}`, sent.join());
    });
    world({ state: { searchProviders: [own], removeSearchProvider: async () => { globalThis.__st.state.addToast('error', 'Could not remove that search provider', 'disk full'); return false; } } });
    await mounted('SearchProvidersPanel, removal refused', h(bundled.SearchProvidersPanel), async (el) => {
        await press(byName(el, 'Remove PubChem'));
        check('a link that is still there offers no Undo', toasts.length === 1 && !toasts[0].action, said());
    });
    world({ state: { searchProviders: [own], removeSearchProvider: async () => { globalThis.__setState({ searchProviders: [{ ...own, urlTemplate: 'https://example.org/?q={query}' }] }); return true; } } });
    await mounted('SearchProvidersPanel, replaced while it was removed', h(bundled.SearchProvidersPanel), async (el) => {
        await press(byName(el, 'Remove PubChem'));
        check('a link that was removed offers Undo though another has its name by then', !!toasts[0]?.action, said());
    });
}

// ---------------------------------------------------------------------------
section('a setting that was saved is silent, a setting that was not is said');
const snapshot = (values) => ({ ok: true, values });
/** Press one control on a page twice over: a server that saves, one that refuses. */
async function pressBoth(label, name, element, api, find, after) {
    for (const [answer, set] of [['saved', async () => ({})], ['refused', refuse]]) {
        world({ api: { ...api, setSetting: set } });
        await mounted(`${label} (${answer})`, element(), async (el) => {
            await find(el);
            await flush();
            if (answer === 'saved') check(`${name}: saved, nothing pops up`, toasts.length === 0, said());
            else check(`${name}: refused, and it is said`, bad().length === 1 && good().length === 0, said());
            if (after) after(el, answer);
        });
    }
}
const emb = { embStatus: null, embModelInput: '', setEmbModelInput() { }, loadEmbStatus: async () => { } };
const jobs = (values = {}, more = {}) => () => h(bundled.ModelJobsSection, { active: true, snapshot: snapshot(values), currentModel: 'm', models: [], emb, visionModels: [], ...more });
const openRow = async (el, title) => {
    const head = buttons(el).find((b) => b.textContent.includes(title) && b.getAttribute('aria-expanded') === 'false');
    if (head) await press(head);
};
await pressBoth('Model jobs', 'link collection', jobs(), {}, async (el) => {
    await openRow(el, 'Resource hunting');
    await press(el.querySelector('[role="switch"]'));
});
await pressBoth('Web answers', 'answers from the web', () => h(bundled.WebAnswersSection, { active: true, snapshot: snapshot({ ai_web_search: 'off' }) }), {}, async (el) => {
    await press(byName(el, 'Let answers use the web') ?? el.querySelector('[role="switch"]'));
});
await pressBoth('Learning', 'how a topic is proven', () => h(bundled.LearningSettings, { active: true, snapshot: snapshot({ mastery_gate_mode: 'off' }) }), {}, async (el) => {
    const radio = [...el.querySelectorAll('input[type="radio"],[role="radio"]')].at(-1);
    await press(radio);
}, (el, answer) => {
    const on = [...el.querySelectorAll('input[type="radio"],[role="radio"]')].findIndex((r) => r.checked || r.getAttribute('aria-checked') === 'true');
    check(`how a topic is proven: ${answer}, and the choice shows what is stored`, on === (answer === 'saved' ? 2 : 0), String(on));
});
{
    // Two presses before the first answer, both refused.
    const refuse = [];
    world({ api: { setSetting: () => new Promise((_, no) => refuse.push(() => no(new Error('disk full')))) } });
    await mounted('Learning, two refused presses', h(bundled.LearningSettings, { active: true, snapshot: snapshot({ mastery_gate_mode: 'off' }) }), async (el) => {
        const radios = () => [...el.querySelectorAll('input[type="radio"],[role="radio"]')];
        await press(radios()[1]);
        await press(radios()[2]);
        check('…the second press is shown, and waits for the first answer', refuse.length === 1 && radios()[2].checked !== false && radios()[2].getAttribute('aria-checked') !== 'false', String(refuse.length));
        // The second write is asked for once the first is refused.
        for (const no of refuse) { no(); await flush(); }
        check('…and both were sent', refuse.length === 2, String(refuse.length));
        const on = radios().findIndex((r) => r.checked || r.getAttribute('aria-checked') === 'true');
        check('how a topic is proven: two refused presses end on what is stored', on === 0, String(on));
    });
    // Both saved, on a server that stores the first after the second, when it has both.
    let kept = 'off', first = true, second;
    const both = new Promise((r) => { second = r; });
    world({ api: { setSetting: async (_key, value) => {
        if (first) { first = false; await Promise.race([both, new Promise((r) => setTimeout(r, 300))]); kept = value; }
        else { kept = value; second(); }
    } } });
    await mounted('Learning, a slow first write', h(bundled.LearningSettings, { active: true, snapshot: snapshot({ mastery_gate_mode: 'off' }) }), async (el) => {
        const radios = () => [...el.querySelectorAll('input[type="radio"],[role="radio"]')];
        await press(radios()[1]);
        await press(radios()[2]);
        await act(async () => { await new Promise((r) => setTimeout(r, 600)); });
        const on = radios().findIndex((r) => r.checked || r.getAttribute('aria-checked') === 'true');
        check('…and two saved ones on the last press, on screen and on the server', on === 2 && kept === 'enforced', `${on} ${kept}`);
    });
}
for (const [name, method, values, go] of [
    ['saved', 'setSearchKey', {}, async (el) => {
        const box = el.querySelector('input[type="password"]');
        await act(async () => box.focus());
        await type(box, 'key-1');
        await act(async () => box.blur());
    }],
    ['removed', 'clearSearchKey', {}, async (el) => { await press(byName(el, 'Clear')); }],
]) {
    world({ api: { [method]: async () => ({}), getSearchKeys: async () => ({ tavily: name === 'removed' }), testSearchKey: async () => ({ ok: true, configured: true }) } });
    await mounted(`Web answers, a key ${name}`, h(bundled.WebAnswersSection, { active: true, snapshot: snapshot({ ai_web_search: 'on', ...values }) }), async (el) => {
        await go(el);
        check(`a search key ${name}: heard, not popped up`, toasts.length === 0 && new RegExp(`Search key ${name}`).test(await heard()), `${said()} / ${await heard()}`);
    });
}
await pressBoth('Learning', 'the learner profile', () => h(bundled.LearningSettings, { active: true, snapshot: snapshot({}) }), {}, async (el) => {
    const box = el.querySelector('textarea');
    await act(async () => box.focus());
    await type(box, 'Nurse, rusty at maths.');
    await act(async () => box.blur());
});

section('a job started from Settings is watched there, so no notice says it started');
{
    let indexed = 8, since = 0;
    const asks = [];
    // As the server answers: a read that skips the probe says `probe: null`.
    const status = (opts = {}) => ({
        config: { enabled: true, vecAvailable: true, model: 'embed', provider: 'ollama' }, probe: opts.probe === false ? null : { ok: true, dim: 768 },
        stats: { indexed, pending: 8 - indexed, unavailable: 0, error: 0, total: 8, vectors: indexed * 4 },
    });
    let handle;
    function Host() {
        handle = bundled.useEmbeddingStatus();
        React.useEffect(() => { void handle.loadEmbStatus(); }, []);
        return h(bundled.ModelJobsSection, { active: true, snapshot: snapshot({}), currentModel: 'm', models: [], visionModels: [], emb: handle });
    }
    world({ api: {
        getEmbeddingStatus: async (opts) => { asks.push(opts); if (opts?.probe === false && since++) indexed = Math.min(8, indexed + 4); return status(opts); },
        reindexEmbeddings: async () => { indexed = 0; since = 0; return { queued: 8 }; },
        getEmbeddingModels: async () => ({ provider: 'ollama', available: true, models: ['embed'] }),
    } });
    await mounted('Model jobs, re-index', h(Host), async (el) => {
        await flush();
        await openRow(el, 'Vault semantic search');
        await openRow(el, 'Advanced');
        const files = () => /(\d+)\s*\/ 8 files indexed/.exec(el.textContent)?.[1];
        await press(byName(el, 'Re-index all'));
        check('Re-index all starts without a notice, and is heard', toasts.length === 0 && /Re-indexing started/.test(await heard()), `${said()} / ${await heard()}`);
        const start = files();
        await flush(2100);
        const middle = files();
        const connected = /Connected/.test(el.textContent);
        await flush(2100);
        check('the count starts over with the press and moves by itself until every file is in', start === '0' && middle === '4' && files() === '8', `${start} → ${middle} → ${files()}`);
        check('the model stays "connected" while the count is read', connected);
        const settled = asks.length;
        await flush(2300);
        check('…and then it stops asking', asks.length === settled, `${asks.length - settled} more`);
        await act(async () => { handle.setEmbModelInput('nomic-em'); });
        await act(async () => { await handle.loadEmbStatus({ probe: false }); });
        check('a model name being typed is not overwritten by the count', handle.embModelInput === 'nomic-em', handle.embModelInput);
    });
}

{
    // The model went away after Settings opened: every file is skipped, none fails.
    let up = true, waits = 0;
    const status = (opts = {}) => ({
        config: { enabled: true, vecAvailable: true, model: 'embed', provider: 'ollama' },
        probe: opts.probe === false ? null : up ? { ok: true, dim: 768 } : { ok: false, reason: 'connection refused' },
        stats: { indexed: up ? 8 : 0, pending: waits, unavailable: up ? 0 : 8 - waits, error: 0, total: 8, vectors: 0 },
    });
    let handle;
    function Host() {
        handle = bundled.useEmbeddingStatus();
        React.useEffect(() => { void handle.loadEmbStatus(); }, []);
        return h(bundled.ModelJobsSection, { active: true, snapshot: snapshot({}), currentModel: 'm', models: [], visionModels: [], emb: handle });
    }
    world({ api: {
        getEmbeddingStatus: async (opts) => {
            const answer = status(opts);
            // A model that is gone answers late, after the count was read.
            if (opts?.probe !== false && !up) { await new Promise((r) => setTimeout(r, 40)); }
            else if (waits) waits = 0;
            return answer;
        },
        reindexEmbeddings: async () => { up = false; waits = 8; return { queued: 8 }; },
        getEmbeddingModels: async () => ({ provider: 'ollama', available: true, models: ['embed'] }),
    } });
    await mounted('Model jobs, re-index with no model', h(Host), async (el) => {
        await flush();
        await openRow(el, 'Vault semantic search');
        await openRow(el, 'Advanced');
        await press(byName(el, 'Re-index all'));
        await act(async () => { handle.setEmbModelInput('nomic-em'); });
        await flush(80);
        check('Re-index all against a model that is gone says so', /Searching by meaning isn't working/.test(el.textContent) && !/connected/.test(el.textContent), el.textContent.slice(-300));
        check('…and is heard saying so', /Searching by meaning isn't working/.test(await heard()), await heard());
        check('…and leaves a model name being typed', handle.embModelInput === 'nomic-em', handle.embModelInput);
        // Pressed again, and the model is back before the refusal arrives.
        await press(byName(el, 'Re-index all'));
        up = true;
        await act(async () => { await handle.loadEmbStatus({ force: true }); });
        await flush(80);
        check('a refusal that arrives after a newer answer is not shown', !/Searching by meaning isn't working/.test(el.textContent), el.textContent.slice(-300));
        // The provider is changed while the first read still waits for the old one.
        const of = (model) => ({ ...status(), config: { ...status().config, model } });
        let older;
        globalThis.__api.getEmbeddingStatus = () => new Promise((r) => { older = () => r(of('before')); });
        await act(async () => { void handle.loadEmbStatus(); });
        globalThis.__api.getEmbeddingStatus = async () => of('after');
        await act(async () => { await handle.loadEmbStatus({ force: true }); });
        await act(async () => { older(); });
        check('a read from before the change leaves the settings chosen since', handle.embStatus.config.model === 'after' && handle.embModelInput === 'after', `${handle.embStatus.config.model} / ${handle.embModelInput}`);
        // A whole read waits on the model while the count and the model are asked again.
        const held = [];
        const later = (answer) => new Promise((r) => held.push(() => r(answer)));
        globalThis.__api.getEmbeddingStatus = () => later(of('chosen'));
        await act(async () => { void handle.loadEmbStatus({ force: true }); });
        globalThis.__api.getEmbeddingStatus = async () => ({ ...of('chosen'), probe: null });
        await act(async () => { await handle.loadEmbStatus({ probe: false }); });
        globalThis.__api.getEmbeddingStatus = async () => of('chosen');
        await act(async () => { await handle.loadEmbStatus({ force: true, only: 'probe' }); });
        await act(async () => { held.shift()(); });
        check('…and the field names the model chosen, though the count was read in between', handle.embModelInput === 'chosen', handle.embModelInput);
        // The settings change while a count is being read, and that count answers first.
        globalThis.__api.getEmbeddingStatus = () => later({ ...of('older'), probe: null });
        await act(async () => { void handle.loadEmbStatus({ probe: false }); });
        globalThis.__api.getEmbeddingStatus = () => later(of('chosen'));
        await act(async () => { void handle.loadEmbStatus({ force: true }); });
        await act(async () => { held.shift()(); });
        check('settings read before a change are not shown while the change is being read', handle.embStatus.config.model === 'chosen', handle.embStatus.config.model);
        await act(async () => { held.shift()(); });
        // Two polls answered in the wrong order.
        const count = (pending) => ({ ...of('chosen'), probe: null, stats: { ...status().stats, pending } });
        globalThis.__api.getEmbeddingStatus = () => later(count(0));
        await act(async () => { void handle.loadEmbStatus({ probe: false }); });
        globalThis.__api.getEmbeddingStatus = async () => count(5);
        await act(async () => { await handle.loadEmbStatus({ probe: false }); });
        await act(async () => { held.shift()(); });
        check('a count that arrives after a newer one is not shown', handle.embStatus.stats.pending === 5, String(handle.embStatus.stats.pending));
        // The count after a re-index could not be read; the model's answer brings it.
        globalThis.__api.getEmbeddingStatus = async (opts) => { if (opts?.probe === false) throw new Error('offline'); return { ...of('chosen'), stats: { ...status().stats, pending: 8 } }; };
        await act(async () => { await handle.loadEmbStatus({ probe: false }); await handle.loadEmbStatus({ force: true, only: 'probe' }); });
        check('a count that could not be read comes with the model\'s answer', handle.embStatus.stats.pending === 8, String(handle.embStatus.stats.pending));
        globalThis.__api.getEmbeddingStatus = async () => { throw new Error('offline'); };
        await act(async () => { await handle.loadEmbStatus({ force: true }); });
        check('a question nobody answered leaves no older "connected" on screen', !/connected/.test(el.textContent), el.textContent.slice(-300));
    });
}

section('a fit answers on its own panel, once');
const model = { params: { p_T: 0.2, p_S: 0.1 }, defaults: { p_T: 0.15, p_S: 0.1 }, attempts: 500, minAttempts: 100 };
const fit = { accepted: false, reason: 'No gain', params: { p_T: 0.2, p_S: 0.1 }, w: null, stats: { valDefault: 0.5, valFitted: 0.6, valAttempts: 90, valReviews: 90, steps: 3, ms: 900 } };
const srsStatus = { params: { w: [1] }, predicted: 900, minReviews: 100, log: { rows: 900, cards: 90, anki: 0 }, retention: { reviews: 900, predicted: 0.9, actual: 0.9, logLoss: 0.3, bins: [] }, meta: null, defaults: [1], staleParams: false };
for (const [name, element, api, press1, api2] of [
    ['topic progress', () => h(bundled.MasteryTuningPanel, { active: true }), { getMasteryModel: async () => model, optimizeMastery: async () => fit, resetMasteryParams: async () => ({}) }, 'Fit to my attempts', 'optimizeMastery'],
    ['spaced repetition', () => h(bundled.SrsTuningPanel, { active: true }), { getSrsStatus: async () => srsStatus, optimizeSrs: async () => fit, resetSrsParams: async () => ({}) }, 'Fit to my reviews', 'optimizeSrs'],
]) {
    world({ api });
    await mounted(name, element(), async (el) => {
        await press(byName(el, press1));
        await flush();
        check(`${name}: the result is on the panel and in a live region, and nowhere else`, toasts.length === 0 && /already fit best/.test(announced(el)), `${said()} / ${announced(el)}`);
        await press(byName(el, 'Reset to defaults'));
        await flush();
        for (const again of ['Reset to defaults', press1]) {
            const region = [...el.querySelectorAll('[role="status"]')].find((n) => n.textContent);
            const before = announced(el);
            if (again === press1) { await press(byName(el, press1)); await flush(); }
            const heardSo = announced(el);
            let emptied = false;
            const watch = new window.MutationObserver(() => { if (!region.textContent) emptied = true; });
            watch.observe(region, { childList: true, subtree: true, characterData: true });
            await press(byName(el, again));
            await flush();
            await flush();
            watch.disconnect();
            check(`${name}: "${again}" pressed twice is heard twice`, emptied && announced(el) === heardSo && !!heardSo, `${emptied} / ${before} / ${announced(el)}`);
        }
        await press(byName(el, 'Reset to defaults'));
        await flush();
        check(`${name}: a reset is heard, not popped up`, toasts.length === 0 && /default/i.test(announced(el)), `${said()} / ${announced(el)}`);
    });
    world({ api: { ...api, [api2]: refuse } });
    await mounted(`${name}, refused`, element(), async (el) => {
        await press(byName(el, press1));
        check(`${name}: a fit that failed is said`, bad().length === 1, said());
    });
}

section('making study material: the panel in the dialog is the answer');
{
    let job = null;
    const running = { status: 'running', done: 0, total: 2, failed: 0, failures: [], current: null, etaMs: null, waiting: false };
    world({ api: {
        getBulkCandidates: async () => ({ max: 60, candidates: [{ nodeId: 1, title: 'Orbits', path: 'Sky', section: 'Sky', status: 'not_started', scheduledEnd: null, quizzes: 0, gateReady: false, flashcards: 0, questions: 0 }] }),
        getBulkStatus: async () => job, startBulkGeneration: async () => (job = running), cancelBulkGeneration: async () => { job = { ...running, status: 'cancelled' }; },
    } });
    await mounted('BulkGenerateModal', h(bundled.BulkGenerateModal, { projectId: 1, onClose() { } }), async (el) => {
        await press(buttons(el).find((b) => /^Generate/.test(b.textContent.trim()) && !b.disabled));
        check('starting says so in the dialog, and is heard', toasts.length === 0 && /0\/2/.test(el.textContent) && /Running/.test(await heard()), `${said()} / ${await heard()}`);
        await press(byName(el, 'Stop'));
        check('stopping stops it, and is heard', toasts.length === 0 && job.status === 'cancelled' && /stopped/.test(await heard()), `${said()} / ${await heard()}`);
    });
}

section('a pasted reply answers on its own page');
{
    const reply = { added: 6, topics: ['a', 'b'], unmatched: [{ title: 'Orbits', reason: 'no such topic' }], warnings: [] };
    world({ api: { authoringPhases: async () => ({ phases: [{ id: 1, title: 'Sky', leaves: 2, withMaterial: 0 }] }), materialBrief: async () => ({ prompt: 'Write', leaves: 2 }), mergeMaterial: async () => reply } });
    await mounted('MaterialPassPanel', h(bundled.MaterialPassPanel, { projectId: 1 }), async (el) => {
        await type([...el.querySelectorAll('textarea')].at(-1), '{"leaves":[]}');
        await press(buttons(el).find((b) => /Add this reply/.test(b.textContent)));
        check('what was added, and what was not, stands in the box below, and both are heard', toasts.length === 0 && /Added 6 readings/.test(el.textContent) && /no such topic/.test(el.textContent) && /Added 6 readings.*Not added \(1\): Orbits/.test(await heard()), `${said()} / ${await heard()}`);
    });
}

// A chat's Copy button takes the whole message: the model's own words around the
// course, and often an example or a second block beside it.
section('a reply copied whole, with the chat\'s own words around it, is read');
{
    const payload = { leaves: [{ title: 'Orbits', overview: 'Write `{x}`:\n```json\n{"a": 1}\n```\nDone.' }] };
    const json = JSON.stringify(payload, null, 2);
    const given = [];
    world({ api: { authoringPhases: async () => ({ phases: [{ id: 1, title: 'Sky', leaves: 2, withMaterial: 0 }] }), materialBrief: async () => ({ prompt: 'Write', leaves: 2 }),
        mergeMaterial: async (...args) => { given.push(args); return { added: 1, topics: ['a'], unmatched: [], warnings: [] }; } } });
    await mounted('MaterialPassPanel replies', h(bundled.MaterialPassPanel, { projectId: 1 }), async (el) => {
        const send = async (text) => {
            given.length = 0;
            await type([...el.querySelectorAll('textarea')].at(-1), text);
            await press(buttons(el).find((b) => /Add this reply/.test(b.textContent)));
            return JSON.stringify(given).includes(JSON.stringify(payload));
        };
        const refused = async (text) => !(await send(text)) && given.length === 0 && /not valid JSON/.test(el.textContent);
        check('the JSON alone', await send(json));
        check('...in a fence', await send('```json\n' + json + '\n```'));
        check('...in a fence, with a line before and after it', await send('Here is the phase:\n\n```json\n' + json + '\n```\n\nShall I write the next one?'));
        check('...in a fence that ends on the last line of the JSON', await send('```json\n' + json + '```') && await send('Here you go:\n```json\n' + json + '```\nEnjoy!'));
        check('...with no fence, between two lines', await send('Here is the phase:\n' + json + '\nEnjoy!'));
        check('...with braces in the words around it', await send('I used {title} as you asked.\n```json\n' + json + '\n```\nTell me if {overview} is too short.'));
        check('a reply that was cut off is still refused, never half read', await refused('Here it is:\n```json\n' + json.slice(0, -4)));
        // With two in one reply, taking either would add an example, or half of it, and say nothing.
        const example = '{"leaves": [{"title": "Example"}]}';
        const broken = json.replace(/\}$/, ',}');
        for (const [what, text] of [
            ['an example and the phase, each in a fence', 'The shape is:\n```json\n' + example + '\n```\nThe phase:\n```json\n' + json + '\n```'],
            ['an example in a fence, the phase with none', '```json\n' + example + '\n```\nThe phase:\n' + json],
            ['an example, and a phase that was cut off', 'The shape: ' + example + '\nThe phase:\n' + json.slice(0, -4)],
            ['an example, and a phase cut off before its first bracket closes', 'The shape: ' + example + '\n{"leaves": [{"title": "Orb'],
            ['an example, and a broken phase', '```json\n' + example + '\n```\n```json\n' + broken + '\n```'],
            ['the phase, and then a second part', '```json\n' + json + '\n```\nPart 2:\n```json\n' + example + '\n```'],
            ['a phase whose bracket closes too early', 'Here:\n{"leaves": []}, "more": 1}'],
            ['a phase copied without its first bracket', '"leaves": [{"title": "Orbits"}]}'],
        ]) check(`refused: ${what}`, await refused(text));
        check('a reply with no course in it is refused', await refused('Sure! What level should it be?'));
    });
}

// ---------------------------------------------------------------------------
section('a deck section says how much of it is met and what is due');
{
    const stage = (more) => ({ nodeId: 1, title: 'Colours', parentTitle: null, description: '', cards: 40, seen: 12, mature: 3, due: 5, newCards: 28, states: { new: 28, learning: 4, young: 5, mature: 3 }, map: 'n'.repeat(40), ...more });
    world();
    await mounted('DeckStages', h(bundled.DeckStages, { stages: [stage(), stage({ nodeId: 2, title: 'Food', due: 0 })], currentStageId: 1, onStudy() { }, onOpen() { } }), async (el) => {
        const [first, second] = [...el.querySelectorAll('li[data-stage-id] p')].map((p) => p.textContent.replace(/\s+/g, ' ').trim());
        check('met and due, no more', first === '12/40 met · 5 due', first);
        check('nothing due, nothing said about it', second === '12/40 met', second);
        const figure = el.querySelector('li[data-stage-id] [role="img"]')?.getAttribute('aria-label') ?? '';
        check('the bar still tells a screen reader every state its colours show', /mature/i.test(figure) && /new/i.test(figure), figure);
    });
}

section('the busiest day is counted in the reader\'s grammar');
{
    const seen = [];
    const text = {
        t: (key, vars) => { seen.push([key, vars]); return key; },
        num: (v) => (v ?? 0).toLocaleString('en'), date: (d) => d, shortDate: (d) => d, duration: () => '1 hr',
    };
    const day = (count) => ({ span: { bestDay: { date: '2026-12-15', count }, studyDays: 9, longestStreak: 4, firstDay: '2026-12-01', lastDay: '2026-12-15' }, timeline: { measure: 'count' }, time: null, work: { topics: { completed: 3 }, cards: { met: 0 } }, effort: {}, mastery: { proven: 0 } });
    bundled.completionCaption(day(1), text);
    bundled.completionCaption(day(1200), text);
    const counts = seen.filter(([key]) => key.startsWith('Busiest day')).map(([, vars]) => vars);
    // i18next picks a plural form from a NUMBER; a formatted string gets none.
    check('one thing is the number 1, so "1 thing" can be said', counts[0]?.count === 1, JSON.stringify(counts[0]));
    check('…and 1,200 is still written with its separator', counts[1]?.count === 1200 && counts[1]?.done === '1,200', JSON.stringify(counts[1]));
}

// ---------------------------------------------------------------------------
section('every success notice has a reason');
// A success notice is right when the press has no other answer on the screen,
// ends a wait the reader may have left, or carries Undo. Anything the screen
// already shows needs none. Counts may fall; a file above its number, or not
// here, fails.
const REASONS = {
    // What happened is on another screen, on disk or on the clipboard.
    'components/AnkiImportModal.tsx': [1, 'the dialog closes; the cards it took out were in the library'],
    'components/PlacementModal.tsx': [1, 'the dialog closes; the head starts it took back are on the topics'],
    'components/WordListModal.tsx': [1, 'the deck opens; says what is still being written and which lines were left out'],
    // An exported Anki deck's notice is made in utils/projectFiles.ts (`ankiDeckNotice`) for both export screens, out of
    // this count: the deck went to the downloads folder, and it says how much of it and what was left out.
    'components/settings/RecentlyDeletedSection.tsx': [1, 'the row leaves this list and the thing is back in its course'],
    'components/settings/SyncKeptList.tsx': [2, 'restored into a course, and what it replaced is listed now; copied to the clipboard'],
    'components/feed/AboutYouCard.tsx': [1, 'the card leaves with the press; says from when the answer is used'],
    'components/covers/CoverEditor.tsx': [1, 'cards were added and the next picture is up, so the page that lists them is out of sight'],
    // The end of a wait the reader may have left.
    'components/creation/CourseParts.tsx': [2, 'the dialog closes and the outline it changed is behind it; the first carries Undo'],
    'components/creation/creationRuns.ts': [1, 'a course is ready, said only when its run is not on the screen'],
    'components/dashboard/FindPhotosTool.tsx': [1, 'a search of minutes is over; its row leaves with it'],
    'components/settings/AISettings.tsx': [1, 'a model download of minutes is over'],
    'components/VaultPanel.tsx': [3, 'a recovery of minutes is over: how many pages were read again; an upload ended after its page was left; new rows the page cannot show together'],
    'utils/vaultFiles.ts': [1, 'files shared with the phone app went into a course, which may not be the page that is open; the notice opens it'],
    'hooks/useCourseFileImport.ts': [1, 'a whole library came in and one of its courses is open: how many there are'],
    // The answer to a press that asks a question.
    'components/settings/WebAnswersSection.tsx': [1, 'Test: the search server answers'],
    // Not gone through yet. Each may only fall.
    'components/AuthGate.tsx': [1, 'to go through'],
    'components/FlashcardEditor.tsx': [2, 'to go through'],
    'components/OtherDevices.tsx': [1, 'to go through'],
    'components/ResourceList.tsx': [1, 'to go through'],
    'components/ScheduleModal.tsx': [1, 'to go through, with the same notice in store.ts'],
    'components/StudyTools.tsx': [5, 'to go through; deleting the cards of a picture carries Undo and stays'],
    'components/feed/CheckpointCard.tsx': [1, 'to go through'],
    'components/projects/download.tsx': [2, 'a download that took minutes has ended, with what it lacks; one was removed from a menu that has closed'],
    'components/settings/LibrarySettings.tsx': [3, 'to go through'],
    'store.ts': [18, 'to go through; a course moved to another view, with Undo, stays; a deletion with Undo is among them and stays, and so does a check the computer passes that this device had not, sent long after its dialog closed, and the answers that had waited for the computer, sent wherever the learner is'],
};
const found = {};
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []);
for (const path of walk(join(root, 'src'))) {
    const text = readFileSync(path, 'utf8');
    if (!text.includes('addToast')) continue;
    const { program, lineOf, textOf } = parseTsx(text, path);
    const visit = (node) => {
        if (isCall(node) && /(^|\.)addToast$/.test(textOf(node.callee)) && node.arguments[0] && /(['"])success\1/.test(textOf(node.arguments[0]))) {
            const rel = relative(root, path).replace(/\\/g, '/').replace(/^src\//, '');
            (found[rel] ??= []).push(`${lineOf(node)}: ${node.arguments[1] ? textOf(node.arguments[1]).slice(0, 70) : ''}`);
        }
        forEachChild(node, visit);
    };
    visit(program);
}
if (process.argv.includes('--list')) for (const [f, lines] of Object.entries(found)) console.log(`${f} (${lines.length})\n    ${lines.join('\n    ')}`);
for (const [f, lines] of Object.entries(found)) {
    const allowed = REASONS[f]?.[0] ?? 0;
    check(`${f}: ${lines.length} success notice(s), ${allowed} with a reason`, lines.length <= allowed, `\n        ${lines.join('\n        ')}\n        Does the screen already show it? Then drop the notice (DESIGN.md, "When the app speaks"). If not, write why in REASONS here.`);
}
for (const f of Object.keys(REASONS)) if (!found[f]) check(`${f} is still a file with a success notice`, false, 'take its line out of REASONS');

console.log(`\nquiet-status: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
