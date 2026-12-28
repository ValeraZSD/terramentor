// tools/client-utils-gates.mjs — three small client utilities, each run for real.
//
// Run:  node tools/client-utils-gates.mjs
//
// Deterministic, no model, no network. Each section bundles the real source with
// esbuild and drives it in jsdom (or, for the language switch, with stand-ins for
// Vite's locale chunks and for the server), because every fault here is one of
// ORDER or of what happens after a gesture ends badly, which a read of the
// source cannot show.
//
//   1. A measured element width is one quantity: the first measure, an
//      observer callback and a window resize all report the content box.
//   2. Copy without the async Clipboard API: the temporary field takes focus
//      and must give it back, and must leave the page even when `execCommand`
//      throws, or a keyboard user lands outside their dialog.
//   3. Switching the interface language: two picks can overlap, and the older
//      chunk arriving last must not win, on screen or in what is stored; a chunk
//      that failed to load must not leave `<html lang>`, `Intl` and the device
//      cache naming a language the words are not in.
//   4. A topic's text, read when the topic opens (the outline carries none):
//      nothing shows before the first answer, a failed read never shows an
//      empty editor over text that is there, and an outline read again (an
//      assistant edit, an import) reads the open topic's text again.
//   5. Which addresses are this very computer's.
//
// Each section puts back the globals it set; the `finally` does so again if one
// throws.

import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const { build } = await import('esbuild');

const repo = fileURLToPath(new URL('..', import.meta.url));
// Under node_modules so the bundles resolve `react` and `i18next` from the repo.
const cache = join(repo, 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const scratch = mkdtempSync(join(cache, 'client-utils-gates-'));

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (name) => console.log(`\n${name}`);

const g = globalThis;
const GLOBALS = ['window', 'document', 'HTMLElement', 'Element', 'Node', 'MutationObserver',
    'ResizeObserver', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT', 'getComputedStyle'];
const saved = Object.fromEntries(GLOBALS.map(k => [k, Object.getOwnPropertyDescriptor(g, k)]));
const setGlobals = (values) => {
    for (const [k, value] of Object.entries(values)) {
        Object.defineProperty(g, k, { value, configurable: true, writable: true });
    }
};
const restoreGlobals = () => {
    for (const [k, d] of Object.entries(saved)) {
        if (d) Object.defineProperty(g, k, d); else delete g[k];
    }
};
const bundle = async (name, options) => {
    const outfile = join(scratch, `${name}.mjs`);
    await build({
        bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
        packages: 'external', jsx: 'automatic', ...options,
    });
    return import(pathToFileURL(outfile).href);
};
const newDom = () => new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });

try {
    // -----------------------------------------------------------------------
    section('an element\'s measured width is one quantity, whichever event measured it');
    {
        const { window } = newDom();
        const doc = window.document;
        // jsdom lays nothing out: 332px including 16px padding on each side.
        Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 332 });
        let observed = null;
        setGlobals({
            window, document: doc, HTMLElement: window.HTMLElement, Element: window.Element, Node: window.Node,
            MutationObserver: window.MutationObserver, IS_REACT_ACT_ENVIRONMENT: true,
            getComputedStyle: window.getComputedStyle.bind(window),
            ResizeObserver: class { constructor(cb) { observed = cb; } observe() {} disconnect() {} },
        });
        const probe = await bundle('width', {
            stdin: {
                contents: `
                    import * as React from 'react';
                    import { createRoot } from 'react-dom/client';
                    import { useElementWidth } from './src/hooks/useElementWidth';
                    export function mount(el, seen) {
                        const root = createRoot(el);
                        function Probe() {
                            const ref = React.useRef(null);
                            const w = useElementWidth(ref);
                            seen.push(w);
                            return React.createElement('div', { ref, style: { padding: '0 16px' } });
                        }
                        React.act(() => root.render(React.createElement(Probe)));
                        return () => React.act(() => root.unmount());
                    }
                    export const act = (fn) => React.act(fn);`,
                resolveDir: repo, loader: 'tsx',
            },
        });
        const host = doc.createElement('div');
        doc.body.append(host);
        const seen = [];
        const unmount = probe.mount(host, seen);
        check('the first measure is the content width, as the observer reports it', seen.at(-1) === 300, String(seen.at(-1)));
        probe.act(() => observed([{ contentRect: { width: 300, height: 0 } }]));
        probe.act(() => window.dispatchEvent(new window.Event('resize')));
        check('a window resize after an observer callback does not add the padding back', seen.at(-1) === 300, seen.join(','));
        unmount();
    }
    restoreGlobals();

    // -----------------------------------------------------------------------
    section('copying without the Clipboard API gives focus back and leaves nothing behind');
    {
        const { window } = newDom();
        const doc = window.document;
        // Browsers focus a field that `select()` is called on; jsdom does not.
        window.HTMLTextAreaElement.prototype.select = function select() { this.focus(); };
        setGlobals({ window, document: doc, HTMLElement: window.HTMLElement });
        const { copyText } = await bundle('clipboard', { entryPoints: [join(repo, 'src/utils/clipboard.ts')] });

        const button = doc.createElement('button');
        button.id = 'copy';
        doc.body.append(button);
        const fields = () => doc.querySelectorAll('textarea').length;

        let heldFocus = false;
        doc.execCommand = () => { heldFocus = doc.activeElement?.tagName === 'TEXTAREA'; return true; };
        button.focus();
        const ok = await copyText('hello');
        check('the copy reports success', ok === true);
        check('the temporary field had the selection while it copied', heldFocus);
        check('focus is back on the button that was pressed', doc.activeElement === button, doc.activeElement?.tagName);
        check('the temporary field is gone', fields() === 0, `${fields()} left`);

        doc.execCommand = () => { throw new Error('refused'); };
        button.focus();
        const failed = await copyText('hello');
        check('a throwing copy reports failure', failed === false);
        check('...leaves no field in the page', fields() === 0, `${fields()} left`);
        check('...and still gives focus back', doc.activeElement === button, doc.activeElement?.tagName);

        doc.execCommand = () => false;
        button.blur();
        check('with nothing focused a refused copy reports failure and leaves the page clean',
            (await copyText('hello')) === false && fields() === 0 && doc.activeElement === doc.body);
    }
    restoreGlobals();

    // `await navigator.clipboard?.writeText(x)` resolves to undefined where the
    // API is missing (plain http), so the "Copied" tick that follows it shows
    // for a copy that never happened. Copy goes through `copyText`, which says
    // whether the text arrived.
    section('no copy button reads `navigator.clipboard?.writeText` for itself');
    {
        const srcDir = join(repo, 'src');
        const files = readdirSync(srcDir, { recursive: true })
            .map((f) => String(f).replace(/\\/g, '/'))
            .filter((f) => /\.(ts|tsx)$/.test(f) && f !== 'utils/clipboard.ts');
        const offenders = files.filter((f) => /clipboard\?\.writeText/.test(readFileSync(join(srcDir, f), 'utf8')));
        check('every optional-chained clipboard write is in utils/clipboard.ts', offenders.length === 0, offenders.join(', '));
    }

    // -----------------------------------------------------------------------
    section('switching the interface language: the newest pick wins, a failed chunk is not shown');
    {
        const { window } = newDom();
        const doc = window.document;
        const store = new Map();
        const storage = {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => { store.set(k, String(v)); },
        };
        setGlobals({ document: doc, localStorage: storage });

        // Vite's `import.meta.glob`, replaced at build time, is the one thing the
        // runtime takes from outside; here each locale is a chunk the test
        // releases, rejects or never asks for.
        const defer = () => { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; };
        const chunks = {};
        g.__localeLoaders = () => new Proxy({}, {
            get: (_, key) => {
                const code = /locales\/([a-z]+)\.json$/.exec(String(key))?.[1];
                return code && chunks[code] ? () => chunks[code].promise.then(() => ({ default: { '{{n}} items': `${code} {{n}}` } })) : undefined;
            },
        });
        const i18n = await bundle('i18n', {
            entryPoints: [join(repo, 'src/i18n/index.ts')],
            define: { 'import.meta.glob': 'globalThis.__localeLoaders' },
        });
        await i18n.i18nReady;
        const state = () => `${i18n.currentLocale()} / lang ${doc.documentElement.lang} / cached ${storage.getItem(i18n.LANGUAGE_STORAGE_KEY)}`;

        // German is picked, then French; French arrives first, German last.
        chunks.de = defer();
        chunks.fr = defer();
        const first = i18n.setUiLanguage('de');
        const second = i18n.setUiLanguage('fr');
        chunks.fr.resolve();
        await second;
        chunks.de.resolve();
        await first;
        check('a later pick is not overwritten by an earlier chunk arriving after it',
            i18n.currentLocale() === 'fr' && doc.documentElement.lang === 'fr' && storage.getItem(i18n.LANGUAGE_STORAGE_KEY) === 'fr', state());

        // The same two picks arriving in order are the control.
        chunks.pt = defer();
        chunks.ru = defer();
        const third = i18n.setUiLanguage('pt');
        const fourth = i18n.setUiLanguage('ru');
        chunks.pt.resolve();
        await third;
        chunks.ru.resolve();
        await fourth;
        check('picks whose chunks arrive in order end on the last one', i18n.currentLocale() === 'ru' && doc.documentElement.lang === 'ru', state());

        // A chunk that fails to load leaves English words.
        chunks.ja = defer();
        const failing = i18n.setUiLanguage('ja');
        chunks.ja.reject(new Error('offline'));
        await failing;
        check('a chunk that failed to load leaves the interface, <html lang> and Intl on English',
            i18n.currentLocale() === 'en' && doc.documentElement.lang === 'en', state());
        check('...and is not saved as the device language', storage.getItem(i18n.LANGUAGE_STORAGE_KEY) !== 'ja', state());

        // The next try is not poisoned by the failure.
        chunks.ja = defer();
        const retry = i18n.setUiLanguage('ja');
        chunks.ja.resolve();
        await retry;
        check('picking the language again after the failure loads it',
            i18n.currentLocale() === 'ja' && doc.documentElement.lang === 'ja' && storage.getItem(i18n.LANGUAGE_STORAGE_KEY) === 'ja', state());

        await i18n.setUiLanguage('en');
        check('English needs no chunk', i18n.currentLocale() === 'en' && storage.getItem(i18n.LANGUAGE_STORAGE_KEY) === 'en', state());
        delete g.__localeLoaders;
    }
    restoreGlobals();

    // -----------------------------------------------------------------------
    section('the store saves only the newest language pick');
    {
        const { window } = newDom();
        setGlobals({ window, document: window.document, localStorage: window.localStorage, HTMLElement: window.HTMLElement });
        // The store, with the server and the language applier replaced: what is
        // under test is which pick it WRITES, not how a chunk loads.
        const stubs = [
            [/(^|\/)api$/, 'export const api = globalThis.__api;\nexport const goToSiteSignIn = () => {};\nexport const EVIDENCE_CHANGED = "evidence";\nexport const setSignedOutHandler = () => {};\nexport const newAttemptId = () => Math.random().toString(36).slice(2, 14);'],
            [/(^|\/)i18n$/, `export default { t: (k) => k, language: 'en' };
                export const setUiLanguage = (code) => globalThis.__apply(code);
                export const resolveLanguagePreference = (code) => code;
                export const currentLocale = () => 'en';
                export const k = (text) => text;`],
            [/creationRuns$/, 'export const openCreationRunForTask = () => {};'],
            [/runner\/load$/, 'export const loadedRunner = () => null;'],
        ];
        // Set before the bundle loads: the stand-in `api` reads it at import.
        const writes = [];
        const releases = {};
        g.__api = { setSetting: async (key, value) => { writes.push(`${key}=${value}`); } };
        // Applying a language takes as long as the test lets its chunk take, and
        // resolves either way, as the real applier does for a pick it drops.
        g.__apply = (code) => new Promise((resolve) => { releases[code] = resolve; });
        const { useStore } = await bundle('store', {
            entryPoints: [join(repo, 'src/store.ts')],
            plugins: [{
                name: 'stand-ins',
                setup(b) {
                    b.onResolve({ filter: /.*/ }, (a) => {
                        if (a.kind === 'entry-point' || !a.path.startsWith('.')) return undefined;
                        const i = stubs.findIndex(([re]) => re.test(a.path));
                        return i < 0 ? undefined : { path: String(i), namespace: 'stand-in' };
                    });
                    b.onLoad({ filter: /.*/, namespace: 'stand-in' }, (a) => ({ contents: stubs[Number(a.path)][1], loader: 'js' }));
                },
            }],
        });

        // German is picked, then French; French lands first, German last.
        const first = useStore.getState().setUiLanguage('de');
        const second = useStore.getState().setUiLanguage('fr');
        releases.fr();
        await second;
        releases.de();
        await first;
        check('an older pick that finishes last is not written after the newer one',
            writes.join(' ') === 'ui_language=fr' && useStore.getState().uiLanguage === 'fr', `${writes.join(' ')} / screen ${useStore.getState().uiLanguage}`);

        // Picks that finish in order are both the newest at their turn.
        writes.length = 0;
        const third = useStore.getState().setUiLanguage('pt');
        releases.pt();
        await third;
        check('a single pick is written', writes.join(' ') === 'ui_language=pt', writes.join(' '));

        // A search link is removed, and the list cannot be read again.
        useStore.setState({ searchProviders: [{ id: 'a' }, { id: 'b' }] });
        Object.assign(g.__api, { removeSearchProvider: async () => ({}), getSearchProviders: async () => { throw new Error('offline'); } });
        const removed = await useStore.getState().removeSearchProvider('a');
        check('a removed search link is gone though the list cannot be read again', removed === true && useStore.getState().searchProviders.map(p => p.id).join() === 'b', JSON.stringify(useStore.getState().searchProviders));
        g.__api.removeSearchProvider = async () => { throw new Error('refused'); };
        const refused = await useStore.getState().removeSearchProvider('b');
        check('...and one the server refused to remove stays', refused === false && useStore.getState().searchProviders.map(p => p.id).join() === 'b');
        delete g.__api;
        delete g.__apply;
    }

    // -----------------------------------------------------------------------
    section('a topic\'s text is read when it opens, and again when the outline is');
    {
        const { window } = newDom();
        const doc = window.document;
        setGlobals({
            window, document: doc, HTMLElement: window.HTMLElement, Element: window.Element, Node: window.Node,
            MutationObserver: window.MutationObserver, IS_REACT_ACT_ENVIRONMENT: true,
            getComputedStyle: window.getComputedStyle.bind(window),
        });
        // The server: what each topic holds now, and whether it answers.
        const server = { 1: { description: 'Waves carry energy.', notes: 'mine' }, 2: { description: 'Light bends.', notes: '' } };
        let reachable = true;
        let reads = 0;
        let delay = 5;
        g.__getNodeText = async (id) => {
            reads++;
            // What the server holds when the read reaches it, answered a moment later.
            const row = { id, ...server[id] };
            await new Promise(r => setTimeout(r, delay));
            if (!reachable) throw new Error('offline');
            return row;
        };
        const probe = await bundle('nodeText', {
            stdin: {
                contents: `
                    import * as React from 'react';
                    import { createRoot } from 'react-dom/client';
                    import { useNodeText, outlineReread, rememberNodeText } from './src/utils/nodeText';
                    export { outlineReread, rememberNodeText };
                    export function mount(el, seen) {
                        const root = createRoot(el);
                        const render = (id) => React.act(() => root.render(React.createElement(Probe, { id })));
                        function Probe({ id }) {
                            const s = useNodeText(id);
                            seen.push({ id, text: s.text, error: !!s.error, stale: s.stale, loading: s.loading });
                            return null;
                        }
                        return { render, unmount: () => React.act(() => root.unmount()) };
                    }
                    export const act = (fn) => React.act(fn);`,
                resolveDir: repo, loader: 'tsx',
            },
            plugins: [{ name: 'stub-api', setup(b) {
                b.onResolve({ filter: /^\.\.\/api$/ }, () => ({ path: 'api', namespace: 'stub' }));
                b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
                    contents: 'export const api = { getNodeText: (id) => globalThis.__getNodeText(id) };', loader: 'js',
                }));
            } }],
        });
        const settle = () => probe.act(() => new Promise(r => setTimeout(r, 30)));
        const host = doc.createElement('div');
        doc.body.append(host);
        const seen = [];
        const view = probe.mount(host, seen);
        const last = () => seen.at(-1);

        view.render(1);
        check('before the first answer no text shows', last().text === null && last().loading, JSON.stringify(last()));
        await settle();
        check('an opened topic shows its Overview and notes', last().text?.description === 'Waves carry energy.' && last().text?.notes === 'mine', JSON.stringify(last()));

        view.render(2);
        check('another topic never shows the last one\'s text while it is read', seen.filter(s => s.id === 2).every(s => s.text?.description !== 'Waves carry energy.'), JSON.stringify(seen.filter(s => s.id === 2)));
        await settle();

        // Rewritten on the server while closed: an editor opened on the kept
        // copy would lose a draft typed there when the fresh text arrived.
        server[1] = { description: 'Waves carry energy and momentum.', notes: 'mine' };
        const from = seen.length;
        view.render(1);
        await settle();
        const reopened = seen.slice(from).filter(s => s.id === 1);
        check('a topic opened again shows nothing until its fresh read answers, never the older kept copy',
            reopened.every(s => s.text === null || s.text.description === 'Waves carry energy and momentum.') && last().text?.description === 'Waves carry energy and momentum.',
            JSON.stringify(reopened));
        view.render(2);
        await settle();

        // Something else rewrote the open topic, then the outline was read again.
        server[2] = { description: 'Light bends at a boundary.', notes: '' };
        const before = reads;
        probe.act(() => probe.outlineReread());
        await settle();
        check('an outline read again reads the open topic\'s text again', reads === before + 1, `${reads - before} reads`);
        check('…and shows what the server holds now', last().text?.description === 'Light bends at a boundary.', JSON.stringify(last()));

        reachable = false;
        probe.act(() => probe.outlineReread());
        await settle();
        check('a read again that fails keeps the text on screen', last().text?.description === 'Light bends at a boundary.' && !last().error, JSON.stringify(last()));
        check('…and marks it to be read again when the server is back', last().stale === true, JSON.stringify(last()));

        view.render(1);
        await settle();
        check('a topic read before shows its kept text while the server cannot be reached', last().text?.description === 'Waves carry energy and momentum.' && !last().error, JSON.stringify(last()));

        probe.rememberNodeText(1, { notes: 'mine, longer' });
        view.render(2);
        await settle();
        view.render(1);
        await settle();
        check('a save updates the kept copy shown while the server cannot be reached', last().text?.notes === 'mine, longer', JSON.stringify(last()));

        // A slow read reaches the server, then a save overtakes it.
        reachable = true;
        delay = 60;
        server[1] = { description: 'Waves carry energy.', notes: 'mine, longer' };
        probe.act(() => probe.outlineReread());
        server[1] = { description: 'Waves carry energy.', notes: 'mine, longer still' };
        probe.rememberNodeText(1, { notes: 'mine, longer still' });
        await probe.act(() => new Promise(r => setTimeout(r, 120)));
        delay = 5;
        check('a read a save overtook shows what was saved, not the older text it found', last().text?.notes === 'mine, longer still', JSON.stringify(last()));
        check('a read that answers is no longer marked to be read again', last().stale === false, JSON.stringify(last()));
        view.render(2);
        await settle();
        reachable = false;
        view.render(1);
        await settle();
        check('…and keeps what was saved for the next open', last().text?.notes === 'mine, longer still', JSON.stringify(last()));

        server[3] = { description: 'Sound.', notes: '' };
        view.render(3);
        await settle();
        check('a topic with text never read, and no answer, is an error, not an empty editor', last().text === null && last().error, JSON.stringify(last()));

        // A first read a save overtook, with no copy kept yet: the read is
        // made again, never the older text it found.
        reachable = true;
        delay = 60;
        server[5] = { description: 'Echo.', notes: '' };
        const readsBefore5 = reads;
        view.render(5);
        server[5] = { description: 'Echo.', notes: 'saved first' };
        probe.rememberNodeText(5, { notes: 'saved first' });
        await probe.act(() => new Promise(r => setTimeout(r, 200)));
        delay = 5;
        check('a first read a save overtook, with nothing kept, shows what was saved', last().text?.notes === 'saved first', JSON.stringify(last()));
        check('…from the read and the save, with no read made again', reads === readsBefore5 + 1, `${reads - readsBefore5} reads`);

        // A save of the status changes no text: the read it lands beside is kept.
        delay = 60;
        server[6] = { description: 'Pitch.', notes: '' };
        view.render(6);
        probe.rememberNodeText(6, { status: 'completed' });
        await probe.act(() => new Promise(r => setTimeout(r, 200)));
        delay = 5;
        view.render(2);
        await settle();
        reachable = false;
        view.render(6);
        await settle();
        check('a status save during a first read still lets that read be kept', last().text?.description === 'Pitch.' && !last().error, JSON.stringify(last()));
        reachable = true;

        view.unmount();
        const after = reads;
        probe.act(() => probe.outlineReread());
        await new Promise(r => setTimeout(r, 30));
        check('a closed panel reads nothing when the outline is read again', reads === after, `${reads - after} reads`);
        delete g.__getNodeText;
    }

    // -----------------------------------------------------------------------
    section('5. This very computer, whichever way its address is written');
    {
        const { isThisComputer, urlIsThisComputer } = await bundle('this-computer', { entryPoints: [join(repo, 'src', 'utils', 'thisComputer.ts')] });
        const own = ['localhost', 'LOCALHOST', 'app.localhost', '127.0.0.1', '127.0.1.1', '127.255.255.254', '::1', '[::1]', '0.0.0.0'];
        const others = ['', '192.168.1.20', '10.0.0.127', '100.101.102.103', 'pc.tail1234.ts.net', 'localhost.example.com', 'mylocalhost', '127.example.com', '127.0.0.1.example.com', '1.127.0.0', '[::2]', '[fd00::1]'];
        check('every name and number of this computer is one', own.every(isThisComputer), own.filter(h => !isThisComputer(h)).join());
        check('...and no other device or site is', !others.some(isThisComputer), others.filter(isThisComputer).join());
        const urls = { 'http://localhost:11434': true, 'http://127.1:3001/v1': true, 'https://[::1]:8080/v1': true, 'http://0.0.0.0:11434': true, 'https://openrouter.ai/api/v1': false, 'http://192.168.1.20:11434': false, 'not a url': false, '': false };
        const wrong = Object.keys(urls).filter(u => urlIsThisComputer(u) !== urls[u]);
        check('an address is judged by its host, and one that cannot be read is not this computer', !wrong.length && urlIsThisComputer(undefined) === false, wrong.join(' '));
    }
} finally {
    restoreGlobals();
    rmSync(scratch, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
