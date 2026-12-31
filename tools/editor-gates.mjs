// tools/editor-gates.mjs — an editor says "Saved" only for a write that happened,
// and nothing a learner typed is thrown away by a slip of the keyboard.
//
// Run:  node tools/editor-gates.mjs          (the working tree)
//       node tools/editor-gates.mjs --head   (MarkdownNotes as it was at HEAD,
//                                             to watch the cases fail)
//
// WHY. Two ways to lose text:
//   - MarkdownNotes called `onSave`, cleared its dirty flag, said "Saved" and left
//     edit mode in one go. The Overview and My notes pass an async callback whose
//     write can fail (the store answers `false` and toasts), so a failed write
//     showed "Saved" beside "Failed to save changes", with the unsaved text in the
//     preview as if it were kept;
//   - the notes box took Tab and Shift+Tab to insert spaces, so a keyboard could
//     not leave it, and Escape — the obvious way out — threw a dirty edit away.
// Every case MOUNTS the real component (the store, the api and Markdown are
// stubs) and presses real keys.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const HEAD = process.argv.includes('--head');
const read = (p) => HEAD
    ? execFileSync('git', ['show', `HEAD:${p}`], { cwd: root, encoding: 'utf8' })
    : readFileSync(join(root, p), 'utf8');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
for (const k of ['HTMLElement', 'Element', 'Node', 'KeyboardEvent', 'MouseEvent', 'MutationObserver', 'Event', 'File']) {
    if (window[k]) globalThis[k] = window[k];
}
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// A mouse-and-keyboard machine: the keyboard hints and first-field focus follow it.
window.matchMedia = (q) => ({ matches: /pointer: fine/.test(q), media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
window.URL.createObjectURL = () => 'blob:x';
window.URL.revokeObjectURL = () => { };
globalThis.URL = window.URL;

const scratch = mkdtempSync(join(root, 'node_modules', '.cache', 'editor-gates-'));
const out = join(scratch, 'bundle.cjs');
const headDir = join(scratch, 'head');
const files = ['MarkdownNotes'];
if (HEAD) {
    mkdirSync(headDir);
    for (const f of files) writeFileSync(join(headDir, `${f}.tsx`), read(`src/components/${f}.tsx`));
}
const from = (f) => HEAD && files.includes(f) ? join(headDir, `${f}.tsx`).replace(/\\/g, '/') : `./src/components/${f}`;

const stubs = {
    'react-i18next': `export const useTranslation = () => ({ t: (k, o) => { let s = k; for (const [a, b] of Object.entries(o ?? {})) s = s.replace('{{' + a + '}}', b); return s; } });`,
    'i18n': `export default { t: (k) => k, language: 'en' }; export const k = (s) => s; export const currentLocale = () => 'en';`,
    'store': `import { useSyncExternalStore } from 'react';
        const g = globalThis;
        g.__st = { state: { a11y: { readAloud: false, speechRate: 100, readingLine: false, confirmAnswers: false, cardAudioAutoplay: true } }, subs: new Set() };
        g.__setState = (patch) => { g.__st.state = { ...g.__st.state, ...patch }; g.__st.subs.forEach(f => f()); };
        export const useStore = (sel) => useSyncExternalStore(
            (cb) => { g.__st.subs.add(cb); return () => g.__st.subs.delete(cb); },
            () => sel(g.__st.state));
        useStore.getState = () => g.__st.state;`,
    'api': `export const api = new Proxy({}, { get: (_, name) => (...args) => globalThis.__api[name](...args) }); export const newAttemptId = () => 'attempt'; export const setSignedOutHandler = () => { }; export const EVIDENCE_CHANGED = 'evidence';`,
    // The preview renders markdown; what matters here is the text it was given.
    'Markdown': `import { createElement } from 'react'; export default function Markdown({ content }) { return createElement('div', { 'data-markdown': '' }, content); }`,
};
const stubPlugin = {
    name: 'stubs',
    setup(b) {
        b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+store$/ }, () => ({ path: 'store', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+api$/ }, () => ({ path: 'api', namespace: 'stub' }));
        b.onResolve({ filter: /^\.\/Markdown$/ }, () => ({ path: 'Markdown', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js', resolveDir: root }));
        // A HEAD copy sits in the scratch dir; its relative imports meant src/components/.
        b.onResolve({ filter: /^\.\.?\// }, async (args) => {
            if (!HEAD || !args.importer.replace(/\\/g, '/').startsWith(headDir.replace(/\\/g, '/'))) return undefined;
            return b.resolve(args.path, { resolveDir: join(root, 'src', 'components'), kind: args.kind });
        });
    },
};

await esbuild.build({
    stdin: {
        contents: `
            export { default as MarkdownNotes } from '${from('MarkdownNotes')}';
            export { default as ConfirmDialog } from './src/components/ConfirmDialog';
            export { default as AddTopicDialog } from './src/components/AddTopicDialog';
            export { canReloadNow } from './src/utils/freshness';`,
        resolveDir: root,
        loader: 'tsx',
    },
    bundle: true, format: 'cjs', platform: 'node', outfile: out,
    jsx: 'automatic', loader: { '.css': 'empty', '.svg': 'dataurl' },
    packages: 'external',
    define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
    plugins: [stubPlugin],
    logLevel: 'silent',
});
const React = require('react');
const { createRoot } = require('react-dom/client');
const { MarkdownNotes, ConfirmDialog, AddTopicDialog, canReloadNow } = require(out);
const h = React.createElement;
const doc = window.document;
const act = (fn) => React.act(fn);
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)); });

const closedConfirm = { isOpen: false, title: '', message: '', confirmLabel: '', cancelLabel: '', variant: 'info', resolvePromise: null };
const toasts = [];
globalThis.__setState({
    confirmDialog: closedConfirm,
    addToast: (type, message) => { toasts.push({ type, message }); },
    showConfirm: (o) => new Promise((resolvePromise) => globalThis.__setState({
        confirmDialog: { isOpen: true, title: o.title, message: o.message, confirmLabel: o.confirmLabel ?? 'Confirm', cancelLabel: o.cancelLabel ?? 'Cancel', variant: o.variant ?? 'info', resolvePromise },
    })),
    hideConfirm: (r) => { const p = globalThis.__st.state.confirmDialog.resolvePromise; globalThis.__setState({ confirmDialog: closedConfirm }); p?.(r); },
});

const press = (key, extra = {}, target = doc.activeElement ?? doc.body) => {
    const e = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra });
    act(() => { target.dispatchEvent(e); });
    return e;
};
const type = (el, value) => act(() => {
    const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new window.Event('input', { bubbles: true }));
});
// A missing control is a failed case further down, never a crash of the suite.
const click = (el) => { if (el) act(() => { el.click(); }); };
const buttonNamed = (re, scope = doc) => [...scope.querySelectorAll('button')].find(b => re.test((b.getAttribute('aria-label') || b.textContent).trim()));
const confirmOpen = () => [...doc.querySelectorAll('[role="dialog"]')].find(d => /Discard your changes/.test(d.textContent));
const hasSaved = (scope) => [...scope.querySelectorAll('span')].some(s => s.textContent.trim() === 'Saved');
// HEAD's editor never awaited the callback, so a rejected write surfaced as an
// unhandled rejection; that is a failed case, not a crashed suite.
let unhandled = 0;
process.on('unhandledRejection', () => { unhandled++; });

// ---------------------------------------------------------------------------
const host = doc.getElementById('root');
const notesRoot = createRoot(host);
let saves = [];
let pending = null;
let saveMode = 'deferred';    // deferred | sync | throw
const onSave = (v) => {
    saves.push(v);
    if (saveMode === 'sync') return undefined;
    if (saveMode === 'throw') return Promise.reject(new Error('offline'));
    return new Promise((res) => { pending = res; });
};
const renderNotes = (props = {}) => act(() => notesRoot.render(h(React.Fragment, null,
    h(MarkdownNotes, { value: 'Original text', onChange() { }, onSave, label: 'My notes', nodeId: 1, ...props }),
    h(ConfirmDialog))));
const textarea = () => host.querySelector('textarea');
const startEditing = async (text) => {
    click(buttonNamed(/^Edit/));
    await flush();
    type(textarea(), text);
};

section('a failed write never says "Saved", and the text stays in the editor');
renderNotes();
await startEditing('My new notes');
click(buttonNamed(/Save/));
check('while the write is in flight the editor stays open with the draft', textarea()?.value === 'My new notes', textarea() ? textarea().value : 'editor closed');
check('and "Saved" is not shown before the write answered', !hasSaved(host));
click(buttonNamed(/Save/));
press('Enter', { ctrlKey: true }, textarea() ?? doc.body);
check('a second Save (button or Ctrl+Enter) while one is in flight is not a second write', saves.length === 1, `${saves.length} write(s)`);
await act(async () => { pending?.(false); });
await flush();
check('the write answered false: still editing, text intact', textarea()?.value === 'My new notes', textarea() ? textarea().value : 'editor closed');
check('and no "Saved"', !hasSaved(host));
const alert = host.querySelector('[role="alert"]');
check('a message beside the editor says it was not saved', !!alert && /not saved/i.test(alert.textContent), alert?.textContent ?? 'no role="alert"');
const retry = alert ? buttonNamed(/Retry/, alert) : null;
check('with a Retry control', !!retry);
if (retry) {
    click(retry);
    check('Retry writes the same text once more', saves.length === 2 && saves[1] === 'My new notes', JSON.stringify(saves));
    await act(async () => { pending?.(true); });
    await flush();
    check('a write that succeeded leaves edit mode and says "Saved"', !textarea() && hasSaved(host), textarea() ? 'still editing' : host.textContent.slice(0, 80));
}

section('a throw is a failure too; a callback that returns nothing is a save');
saves = []; saveMode = 'throw';
renderNotes({ value: 'Second', nodeId: 2 });
await flush();
await startEditing('Typed then thrown');
click(buttonNamed(/Save/));
await flush();
check('a rejected write keeps the editor open with the text', textarea()?.value === 'Typed then thrown', textarea() ? textarea().value : 'editor closed');
check('and says so', /not saved/i.test(host.querySelector('[role="alert"]')?.textContent ?? ''));
saveMode = 'sync';
click(buttonNamed(/Retry/) ?? buttonNamed(/Save/));
await flush();
check('a plain void callback still saves as before', !textarea() && hasSaved(host));

section('moving to another topic mid-write never marks the new topic saved');
saves = []; saveMode = 'deferred';
act(() => notesRoot.unmount());
const notesRoot2 = createRoot(host);
const render2 = (props) => act(() => notesRoot2.render(h(React.Fragment, null,
    h(MarkdownNotes, { value: 'Topic A', onChange() { }, onSave, label: 'My notes', nodeId: 10, ...props }),
    h(ConfirmDialog))));
render2({});
click(buttonNamed(/^Edit/)); await flush();
type(textarea(), 'A edited');
click(buttonNamed(/Save/));
render2({ value: 'Topic B', nodeId: 11 });
await act(async () => { pending?.(true); });
await flush();
check('the reply for topic A does not put "Saved" on topic B', !hasSaved(host), host.textContent.slice(0, 80));
check('and topic B shows its own text', /Topic B/.test(host.textContent) && !/A edited/.test(host.querySelector('textarea')?.value ?? ''));
act(() => notesRoot2.unmount());

section('Tab leaves the notes box like any text field');
const notesRoot3 = createRoot(host);
act(() => notesRoot3.render(h(React.Fragment, null,
    h(MarkdownNotes, { value: 'Original text', onChange() { }, onSave, label: 'My notes', nodeId: 3 }),
    h(ConfirmDialog))));
saves = []; saveMode = 'sync';
click(buttonNamed(/^Edit/)); await flush();
type(textarea(), 'abc');
const tab = press('Tab', {}, textarea());
check('Tab is not taken by the box (the browser moves focus)', !tab.defaultPrevented);
await flush();
check('and inserts nothing', textarea()?.value === 'abc', JSON.stringify(textarea()?.value));
const shiftTab = press('Tab', { shiftKey: true }, textarea());
await flush();
check('Shift+Tab is not taken either, and inserts nothing', !shiftTab.defaultPrevented && textarea()?.value === 'abc', JSON.stringify(textarea()?.value));
check('the keyboard hint no longer promises "Tab indent"', !/indent/.test(host.textContent));

section('Escape or Cancel on a changed edit asks first; on an unchanged one it just leaves');
press('Escape', {}, textarea());
await flush();
check('Escape on a changed edit opens a confirm', !!confirmOpen());
check('the editor is still there under it, text intact', textarea()?.value === 'abc', textarea() ? textarea().value : 'editor closed');
const keep = confirmOpen() ? buttonNamed(/Keep editing/, confirmOpen()) : null;
check('the safe answer is "Keep editing" and it has focus', !!keep && doc.activeElement === keep, doc.activeElement?.textContent);
press('Escape');
await flush();
check('Escape in the confirm keeps editing', !confirmOpen() && textarea()?.value === 'abc');
click(buttonNamed(/^Cancel/, host));
await flush();
check('Cancel on a changed edit asks too', !!confirmOpen());
if (confirmOpen()) click(buttonNamed(/^Discard$/, confirmOpen()));
await flush();
check('Discard throws the edit away and shows the saved text', !textarea() && /Original text/.test(host.textContent));
check('nothing was written', saves.length === 0, JSON.stringify(saves));
click(buttonNamed(/^Edit/)); await flush();
press('Escape', {}, textarea());
await flush();
check('Escape on an unchanged edit leaves at once, no confirm', !textarea() && !confirmOpen());
click(buttonNamed(/^Edit/)); await flush();
type(textarea(), 'saved by keys');
press('Enter', { ctrlKey: true }, textarea());
await flush();
check('Ctrl+Enter still saves', saves.length === 1 && saves[0] === 'saved by keys', JSON.stringify(saves));
click(buttonNamed(/^Edit/)); await flush();
type(textarea(), 'saved by Ctrl+S');
const ctrlS = press('ы', { ctrlKey: true, code: 'KeyS' }, textarea());
await flush();
check('Ctrl+S saves too, as Ctrl+Enter does (any layout: "ы" on the key printed S)',
    ctrlS.defaultPrevented && saves.length === 2 && saves[1] === 'saved by Ctrl+S' && !textarea(), JSON.stringify(saves));
click(buttonNamed(/^Edit/)); await flush();
type(textarea(), 'not by Ctrl+Shift+S');
press('S', { ctrlKey: true, shiftKey: true, code: 'KeyS' }, textarea());
press('s', { ctrlKey: true, code: 'KeyS', repeat: true }, textarea());
await flush();
check('Ctrl+Shift+S and a held-down repeat save nothing', saves.length === 2 && !!textarea(), JSON.stringify(saves));
act(() => notesRoot3.unmount()); await flush(); // the draft left in it is saved

section('Escape while an input method is composing belongs to the input method');
{
    const root4 = createRoot(host);
    act(() => root4.render(h(React.Fragment, null,
        h(MarkdownNotes, { value: 'Original text', onChange() { }, onSave, label: 'My notes', nodeId: 4 }),
        h(ConfirmDialog))));
    saves = []; saveMode = 'sync';
    click(buttonNamed(/^Edit/)); await flush();
    // Unchanged, so a plain Escape would leave at once: the clearest sign it
    // was taken for the editor's own. A dialog around the editor listens on
    // the document; it must not hear the IME's Escape either.
    let heard = 0;
    const onDoc = (e) => { if (e.key === 'Escape') heard++; };
    doc.addEventListener('keydown', onDoc);
    press('Escape', { isComposing: true }, textarea());
    await flush();
    check('Escape mid-composition does not leave the editor', !!textarea() && !confirmOpen(), textarea() ? 'asked to discard' : 'editor closed');
    // WebKit ends a composition with an Escape that says isComposing false
    // and key 229.
    const legacy = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    Object.defineProperty(legacy, 'keyCode', { value: 229 });
    if (textarea()) act(() => { textarea().dispatchEvent(legacy); });
    await flush();
    check('…nor does one a browser reports as key 229 (the IME\'s)', !!textarea() && !confirmOpen());
    check('…and neither reaches a dialog listening on the page', heard === 0, `${heard} heard`);
    doc.removeEventListener('keydown', onDoc);
    if (textarea()) type(textarea(), 'mid-word');
    press('Enter', { ctrlKey: true, isComposing: true }, textarea() ?? doc.body);
    await flush();
    check('Ctrl+Enter that commits a composition does not save', saves.length === 0 && !!textarea(), JSON.stringify(saves));
    if (textarea()) type(textarea(), 'Original text');
    if (textarea()) press('Escape', {}, textarea());
    await flush();
    check('Escape after composition ends leaves as before', !textarea());
    act(() => root4.unmount());
}

section('a draft is kept when the same topic\'s text is read again and changed');
{
    const root6 = createRoot(host);
    const show = (value, nodeId) => act(() => root6.render(h(React.Fragment, null,
        h(MarkdownNotes, { value, onChange() { }, onSave, label: 'My notes', nodeId }),
        h(ConfirmDialog))));
    saves = []; saveMode = 'sync';
    show('Server text', 20);
    await flush();
    await startEditing('My draft');
    show('Server text, rewritten', 20);
    await flush();
    check('a changed re-read of the same topic leaves the draft in the editor', textarea()?.value === 'My draft', textarea() ? textarea().value : 'editor closed');
    click(buttonNamed(/Save/));
    await flush();
    check('…and Save writes the draft', saves.at(-1) === 'My draft', JSON.stringify(saves));
    show('Server text, again', 20);
    await flush();
    check('a clean editor takes the text read again', /Server text, again/.test(host.textContent), host.textContent.slice(0, 80));
    await startEditing('Draft for topic 20');
    show('Topic 21', 21);
    await flush();
    check('another topic still resets the editor to its own text', !textarea() && /Topic 21/.test(host.textContent) && !/Draft for topic 20/.test(host.textContent), host.textContent.slice(0, 80));
    act(() => root6.unmount());
}

section('a draft whose editor is left is saved, and a refused one is there on the way back');
{
    const open = (nodeId, value = 'Stored text') => {
        const r = createRoot(host);
        act(() => r.render(h(React.Fragment, null, h(MarkdownNotes, { value, onChange() { }, onSave, label: 'My notes', nodeId }), h(ConfirmDialog))));
        return r;
    };
    const leave = async (r) => { act(() => r.unmount()); await flush(); };
    await flush();
    saves = []; saveMode = 'sync';
    let r = open(30);
    await leave(r);
    check('an editor left as it was writes nothing', saves.length === 0, JSON.stringify(saves));
    r = open(30);
    await startEditing('Typed, then another topic');
    act(() => textarea().blur());
    check('an app update waits while a draft is open', !canReloadNow());
    await leave(r);
    check('a draft left behind is written, once', JSON.stringify(saves) === '["Typed, then another topic"]', JSON.stringify(saves));
    check('…and an update may go ahead', canReloadNow());
    r = open(30, 'Typed, then another topic');
    await flush();
    check('…and the topic opened again reads as saved', !textarea(), textarea()?.value);
    await leave(r);

    for (const refused of ['throw', 'deferred']) {
        saves = []; saveMode = refused;
        r = open(31);
        await startEditing(`Refused by ${refused}`);
        await leave(r);
        if (refused === 'deferred') { await act(async () => { pending?.(false); }); await flush(); }
        const other = open(32);
        await flush();
        check(`${refused}: another topic does not show that draft`, !textarea(), textarea()?.value);
        await leave(other);
        r = open(31);
        await flush();
        check(`${refused}: the topic opened again holds the draft, in the editor`, textarea()?.value === `Refused by ${refused}`, textarea()?.value ?? 'editor closed');
        check('…and says it was not saved', /not saved/i.test(host.querySelector('[role="alert"]')?.textContent ?? ''));
        saveMode = 'sync';
        click(buttonNamed(/Retry/));
        await flush();
        check('…and Retry writes it', saves.at(-1) === `Refused by ${refused}` && !textarea(), JSON.stringify(saves));
        await leave(r);
        r = open(31);
        await flush();
        check('…after which the topic opens on its stored text', !textarea(), textarea()?.value);
        await leave(r);
    }

    // The stored text changed under the draft (an edit applied from the chat): leaving must not write over it.
    saves = []; saveMode = 'sync';
    r = open(34);
    await startEditing('Typed over the old text');
    const rewritten = h(React.Fragment, null, h(MarkdownNotes, { value: 'Rewritten since', onChange() { }, onSave, label: 'My notes', nodeId: 34 }), h(ConfirmDialog));
    act(() => r.render(rewritten));
    await leave(r);
    r = open(34, 'Rewritten since');
    await flush();
    check('a draft whose stored text changed since is not written on leaving, and is there on the way back', saves.length === 0 && textarea()?.value === 'Typed over the old text',
        JSON.stringify([saves, textarea()?.value]));
    await leave(r);
    check('…nor on the next leave', saves.length === 0, JSON.stringify(saves));
    r = open(34, 'Rewritten since');
    await flush();
    click(buttonNamed(/Retry/));
    await flush();
    check('…only when it is asked for', JSON.stringify(saves) === '["Typed over the old text"]', JSON.stringify(saves));
    await leave(r);

    // Left while its Save is still on the way: one write, and its refusal keeps the text.
    saves = []; saveMode = 'deferred';
    r = open(33);
    await startEditing('Left mid-save');
    click(buttonNamed(/Save/));
    await leave(r);
    check('leaving during a save is not a second write', saves.length === 1, JSON.stringify(saves));
    await act(async () => { pending?.(false); });
    await flush();
    r = open(33);
    await flush();
    check('…and if it is refused the text is kept', textarea()?.value === 'Left mid-save', textarea()?.value ?? 'editor closed');
    saveMode = 'sync';
    click(buttonNamed(/Retry/));
    await flush();
    await leave(r);
}

section('"Add topic": one press adds one topic, and a refused one keeps its name');
{
    const asked = [];
    let answer = null;
    let closed = 0;
    globalThis.__setState({
        createNode: (data) => { asked.push(data); return new Promise((res) => { answer = res; }); },
        openForNow() { },
    });
    const r = createRoot(host);
    act(() => r.render(h(AddTopicDialog, { isOpen: true, onClose: () => { closed++; }, parentId: 5 })));
    const nameBox = () => doc.querySelector('[role="dialog"] input');
    type(nameBox(), 'Fractions');
    press('Enter', { isComposing: true }, nameBox());
    check('Enter that ends a composition adds nothing', asked.length === 0, `${asked.length} asked`);
    press('Enter', {}, nameBox());
    press('Enter', {}, nameBox());
    check('Enter pressed twice adds one topic, under its section', JSON.stringify(asked) === '[{"title":"Fractions","parent_id":5}]', JSON.stringify(asked));
    check('…and the dialog waits for the answer', closed === 0, `${closed} close(s)`);
    await act(async () => { answer(null); });
    await flush();
    check('a refused add leaves the dialog open with the name in it', closed === 0 && nameBox()?.value === 'Fractions', `${closed} close(s), ${nameBox()?.value}`);
    press('Enter', {}, nameBox());
    check('…from which it can be sent again', asked.length === 2, `${asked.length} asked`);
    await act(async () => { answer({ id: 77 }); });
    await flush();
    check('an added topic closes it and empties the box', closed === 1 && nameBox()?.value === '', `${closed} close(s), ${nameBox()?.value}`);
    type(nameBox(), 'Decimals');
    press('Enter', {}, nameBox());
    globalThis.__setState({ wrapAsk: { topic: { id: 5, title: 'Numbers', parent_id: null }, add: 'Decimals' } });
    await act(async () => { answer(null); });
    await flush();
    check('where the app asks to put the section in a phase first, that question takes over', closed === 2 && nameBox()?.value === '', `${closed} close(s), ${nameBox()?.value}`);
    globalThis.__setState({ wrapAsk: null });
    act(() => r.unmount());
}

section('the word count counts words in languages written without spaces');
{
    const root5 = createRoot(host);
    const countShown = () => (host.textContent.match(/(\d+) words/) || [])[1];
    const show = (value, nodeId) => act(() => root5.render(h(MarkdownNotes, { value, onChange() { }, onSave, label: 'My notes', nodeId })));
    // Bounds, not exact numbers: the word breaks come from the runtime's ICU
    // data, which moves a little between versions (Node 24: 9 and 6). The
    // punctuation 。 is never a word.
    const between = (lo, hi) => { const n = Number(countShown()); return n >= lo && n <= hi; };
    show('今日は晴れです。散歩に行きましょう。', 5);
    await flush();
    check('a Japanese sentence counts its words (7 to 11)', between(7, 11), `${countShown()} words`);
    show('ฉันชอบเรียนภาษาไทยมาก', 6);
    await flush();
    check('so does a Thai one (5 to 7)', between(5, 7), `${countShown()} words`);
    show('AI技术 iPhone15を買う', 8);
    await flush();
    check('a run mixing Latin and CJK counts both parts (4 to 6)', between(4, 6), `${countShown()} words`);
    show('A well-known rule, stated twice: 3.14 is pi.', 7);
    await flush();
    check('English counts as it always did (one per space-separated run)', countShown() === '8', `${countShown()} words`);
    act(() => root5.unmount());
}

try { rmSync(scratch, { recursive: true, force: true }); } catch { /* swept later */ }
console.log(`\neditor gates: ${pass} passed, ${fail} failed${HEAD ? ' (against HEAD)' : ''}`);
process.exit(fail ? 1 : 0);
