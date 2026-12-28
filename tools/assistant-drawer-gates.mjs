// tools/assistant-drawer-gates.mjs — the assistant drawer at the edges of a turn.
//
// Run:  node tools/assistant-drawer-gates.mjs                (the working tree)
//       node tools/assistant-drawer-gates.mjs --base <rev>   (AssistantDrawer.tsx as it is at
//                                                            <rev>, to watch the cases fail)
//
// The REAL drawer and store are bundled into jsdom; `fetch` answers only when the gate says
// so, and a stream is a ReadableStream the gate writes frames into. Cases:
//   1. a setting change in an answer this panel watched arrive is APPLIED once, with Undo —
//      also when the socket dropped and the answer was read back from history, and when the
//      panel followed a turn already running (a reload mid-turn). Re-read history only
//      states what an old turn did; a watched turn that only stated it left the app unchanged.
//   2. a conversation that fails to open does not stay the one a send goes to;
//   3. a resize drag ends on pointercancel as well as pointerup;
//   4. a file dropped during a turn is attached, as the "+" menu and a paste attach it.
//   5. the settings block: each change stands on its own row, read from the setting as it is
//      now, with one button to take it back and do it again;
//   6. the models a chat used are named where it changed, and the header names the one in use;
//   7. the settings and search links the server changed or prepared: each says where it stands,
//      a press is judged by the server, and nothing is written by drawing one.
//   8. a question handed to a panel already open waits in the box, unsent, under what the
//      learner was writing;
//   9. one the learner asked in search is sent once, by itself, and never late, twice, or
//      together with something they were still writing.
//  10. what a talk could not save is said once it is over, in the panel or, with the panel
//      closed, at the talk's floating control, with a press that copies those words.
//  11. a change the tutor prepared in a talk is said at that control while nobody has seen it,
//      and its press opens the conversation that holds it.
import { createRequire } from 'node:module';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { resolve, dirname, relative } from 'node:path';
import { questionHash } from '../src/utils/questionHash.ts';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const BASE = process.argv.includes('--base') ? process.argv[process.argv.indexOf('--base') + 1] : null;

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

const baseFiles = {
    name: 'base-files',
    setup(build) {
        if (!BASE) return;
        build.onLoad({ filter: /[\\/]src[\\/]components[\\/]AssistantDrawer\.tsx$/ }, () => ({
            contents: execFileSync('git', ['show', `${BASE}:src/components/AssistantDrawer.tsx`], { cwd: root, encoding: 'utf8' }),
            loader: 'tsx',
        }));
        // What only the drawer of that revision imports comes from there too, with its neighbours in the
        // same folder. Not talk.ts: it holds the talk itself, which the cases set and read.
        const atBase = (path) => {
            try { return execFileSync('git', ['show', `${BASE}:${path}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
            catch { return null; }
        };
        build.onResolve({ filter: /^\./ }, ({ path, resolveDir, namespace }) => {
            const file = resolve(resolveDir, path);
            const ends = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'];
            const neighbour = namespace === 'base' && dirname(file) === resolveDir && !/[\\/]talk$/.test(file);
            if (!neighbour && ends.some(end => existsSync(file + end) && statSync(file + end).isFile())) return;
            const from = relative(root, file).replaceAll('\\', '/');
            const end = ends.slice(1).find(e => atBase(from + e) !== null);
            return end && { path: resolve(root, from + end), namespace: 'base' };
        });
        build.onLoad({ filter: /.*/, namespace: 'base' }, ({ path }) => ({
            contents: atBase(relative(root, path).replaceAll('\\', '/')), loader: 'tsx', resolveDir: dirname(path),
        }));
    },
};
const bundle = (await esbuild.build({
    stdin: {
        contents: `
            import { useStore } from './src/store'; import { useAboutYou } from './src/utils/aboutYou';
            import AssistantDrawer from './src/components/AssistantDrawer';
            import * as overlays from './src/components/overlays';
            import * as talk from './src/components/talk/talk'; import TalkFloat from './src/components/talk/TalkFloat'; import { placeAt, spotAt } from './src/components/talk/floatPlace'; import { useInertPage } from './src/hooks/useInertPage'; import { useDialogFocus } from './src/hooks/useDialogFocus'; import TalkGuide from './src/components/talk/TalkGuide';
            import { MemoryRouter } from 'react-router-dom';
            import { createElement, act, useRef } from 'react'; import { createRoot } from 'react-dom/client';
            const mount = (el, props) => {
                const root = createRoot(el);
                act(() => root.render(drawer(props)));
                return root;
            };
            const drawer = (props) => createElement(MemoryRouter, null, createElement(AssistantDrawer, props));
            const mountOverlay = (el, name, props) => {
                const root = createRoot(el);
                const draw = (p) => act(() => root.render(createElement(MemoryRouter, null, createElement(overlays[name], p))));
                draw(props);
                return { draw, close: () => act(() => root.unmount()) };
            };
            const mountTalk = (el, Part = TalkFloat) => {
                const root = createRoot(el);
                act(() => root.render(createElement(MemoryRouter, null, createElement(Part))));
                return root;
            };
            window.__gate = { useStore, useAboutYou, mount, mountOverlay, mountTalk, TalkGuide, talk, useTalk: talk.useTalk, act, drawer, placeAt, spotAt,
                /** A card review, which has no Escape, and a dialog: each over the page and the assistant, with one button. */
                Review: () => { const ref = useRef(null); useInertPage(true); useDialogFocus(true, ref); return createElement('div', { ref, tabIndex: -1, 'data-owns-keyboard': '' }, createElement('button', null, 'Flip')); },
                Dialog: () => { const ref = useRef(null); useDialogFocus(true, ref, { onEscape: () => { window.__escaped = true; } }); return createElement('div', { ref, tabIndex: -1, role: 'dialog', 'aria-modal': 'true' }, createElement('button', null, 'First'), createElement('button', null, 'Last')); } };`,
        resolveDir: root, loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    loader: { '.css': 'empty', '.svg': 'dataurl' },
    plugins: [baseFiles],
})).outputFiles[0].text;

const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r)); };
/** The talk's control, and the box `sel` in its panel, which a press opens. */
const control = (p) => p.w.document.querySelector('[data-talk-way]');
const inPanel = (p, sel) => {
    if (control(p)?.getAttribute('aria-expanded') === 'false') p.w.__gate.act(() => control(p).click());
    return [...p.w.document.querySelectorAll(sel)].find(el => !el.closest('#root')) ?? null;
};
const encoder = new TextEncoder();
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const conv = (id, title) => ({ id, title, created_at: '2026-11-20T10:00:00Z', updated_at: '2026-11-20T10:00:00Z', message_count: 2 });
const msg = (id, role, content, more = {}) => ({ id, role, content, created_at: '2026-11-20T10:00:00Z', ...more });

function page({ tasks = [] } = {}) {
    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>',
        { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
    w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
    w.IntersectionObserver = class { observe() { } unobserve() { } disconnect() { } takeRecords() { return []; } };
    w.Element.prototype.scrollTo = function () { };
    w.Element.prototype.scrollIntoView = function () { };
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    Object.assign(w, { TextDecoder, TextEncoder, ReadableStream, Response });
    // An upload that never answers: the chip stays, uploading.
    w.XMLHttpRequest = class { constructor() { this.upload = {}; } open() { } send() { } abort() { } setRequestHeader() { } };
    const requests = [];
    w.fetch = (url, init = {}) => new Promise((ok, no) => { requests.push({ url: String(url), method: init.method || 'GET', body: init.body, ok, no, answered: false }); });
    w.eval(bundle);
    const { useStore, useAboutYou, mount, mountOverlay, act } = w.__gate;
    useStore.setState({ aiTasks: tasks, themeChoice: 'light', theme: 'light', _navigate: () => { } });
    const el = w.document.getElementById('root');
    const resizes = [];
    let r = null;
    const find = (pattern, { method, last = false } = {}) => {
        const open = requests.filter(q => !q.answered && pattern.test(q.url) && (!method || q.method === method));
        return last ? open.at(-1) : open[0];
    };
    const answer = async (pattern, response, opts) => {
        const q = find(pattern, opts);
        if (!q) return false;
        q.answered = true;
        await act(async () => { q.ok(typeof response === 'function' ? response() : response); await settle(); });
        return true;
    };
    /** The request never reaches the computer: the browser's own "Failed to fetch". */
    const refuse = async (pattern, opts) => {
        const q = find(pattern, opts);
        if (!q) return false;
        q.answered = true;
        await act(async () => { q.no(new w.TypeError('Failed to fetch')); await settle(); });
        return true;
    };
    /** A response whose body the gate writes into, frame by frame. */
    const stream = () => {
        let ctrl;
        const body = new ReadableStream({ start(c) { ctrl = c; } });
        return {
            response: new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
            frame: async (obj) => { await act(async () => { ctrl.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`)); await settle(); }); },
            close: async () => { await act(async () => { ctrl.close(); await settle(); }); },
        };
    };
    const type = async (text) => {
        const ta = w.document.querySelector('textarea');
        await act(async () => {
            Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, 'value').set.call(ta, text);
            ta.dispatchEvent(new w.Event('input', { bubbles: true }));
            await settle();
        });
        await act(async () => { ta.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await settle(); });
    };
    const fire = async (target, type, props = {}) => {
        await act(async () => {
            const e = new w.MouseEvent(type, { bubbles: true, cancelable: true, clientX: props.clientX ?? 0 });
            for (const [k, v] of Object.entries(props)) if (k !== 'clientX') Object.defineProperty(e, k, { value: v });
            target.dispatchEvent(e);
            await settle();
        });
    };
    const button = (pattern) => [...w.document.querySelectorAll('button')].find(b => pattern.test(b.textContent || '') || pattern.test(b.getAttribute('aria-label') || ''));
    return {
        w, useStore, useAboutYou, act, requests, answer, refuse, stream, type, fire, button, resizes,
        mount: async () => {
            await act(async () => {
                r = mount(el, { open: true, onClose: () => { }, docked: true, width: 420, onResize: (n) => resizes.push(n) });
                await settle();
            });
        },
        /** The panel closed or opened again, still mounted, as Layout does it. */
        show: async (open, docked = true) => { await act(async () => { r.render(w.__gate.drawer({ open, onClose: () => { }, docked, width: 420, onResize: () => { } })); await settle(); }); },
        mountOverlay: (name, props) => mountOverlay(el, name, props),
        text: () => w.document.body.textContent,
        themeWrites: () => requests.filter(q => /\/settings\/theme$/.test(q.url) && q.method === 'PUT').length,
        close: () => { if (r) act(() => r.unmount()); w.close(); },
    };
}

const MARKED = 'Switching to dark now. [[set:theme:dark]]';
/** That answer as the server stores it: with what the setting held before (null when it held the change back). */
const marked = (id) => ({ ...msg(id, 'assistant', MARKED), settings_before: { theme: 'light' } });

/** One finished turn in chat 7: `question` asked here, `content` its stored answer. */
async function turn(p, question, content, extra = {}) {
    await p.type(question);
    const s = p.stream();
    await p.answer(/\/ai\/assistant\/stream$/, s.response);
    await s.frame({ taskId: `t-${extra.assistantMessageId ?? 42}` });
    await s.frame({ conversationId: 7 });
    await s.frame({ chunk: content });
    await s.frame({ done: true, content, assistantMessageId: 42, ...extra });
}

section('a setting change in an answer the panel watched arrive is applied once');
{
    // The socket drops after the turn was taken on; the turn finishes meanwhile and the
    // answer is read back from history.
    const p = page();
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([conv(7, 'Colours')]));
    await p.answer(/\/ai\/conversations\/7\/messages$/, json([]));
    await p.type('make it dark');
    const s = p.stream();
    await p.answer(/\/ai\/assistant\/stream$/, s.response);
    await s.frame({ taskId: 't1' });
    await s.frame({ conversationId: 7 });
    await s.frame({ chunk: 'Switching to dark' });
    p.useStore.setState({ aiTasks: [{ id: 't1', kind: 'today_chat', status: 'done', meta: { conversationId: 7 } }] });
    await s.close();
    await p.answer(/\/ai\/conversations\/7\/messages$/, json([msg(41, 'user', 'make it dark'), marked(42)]));
    check('dropped socket, turn finished: the stored answer applies its change', p.useStore.getState().themeChoice === 'dark',
        `theme is ${p.useStore.getState().themeChoice}`);
    check('…and offers Undo', !!p.button(/^Undo/));
    check('…written once', p.themeWrites() === 1, `${p.themeWrites()} writes`);
    p.close();
}
/** Send `question`, let the turn be taken on, then drop the socket with the task `done`. */
async function droppedTurn(p, question, taskId) {
    await p.type(question);
    const s = p.stream();
    await p.answer(/\/ai\/assistant\/stream$/, s.response);
    await s.frame({ taskId });
    await s.frame({ conversationId: 7 });
    p.useStore.setState({ aiTasks: [{ id: taskId, kind: 'today_chat', status: 'done', meta: { conversationId: 7 } }] });
    await s.close();
}
{
    // The turn finished with nothing to say: the server stores no answer and drops the
    // question, so the last row is the PREVIOUS turn's answer, which changed the theme.
    const p = page();
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([conv(7, 'Colours')]));
    const before = [msg(31, 'user', 'make it dark'), marked(32)];
    await p.answer(/\/ai\/conversations\/7\/messages$/, json(before));
    await droppedTurn(p, 'and the accent?', 't3');
    await p.answer(/\/ai\/conversations\/7\/messages$/, json(before));
    check('dropped socket, no answer stored: an older answer is not applied again',
        p.useStore.getState().themeChoice === 'light' && p.themeWrites() === 0, `theme ${p.useStore.getState().themeChoice}, ${p.themeWrites()} writes`);
    p.close();
}
{
    // Another reload (a change heard on the feed) starts after the turn's own and answers
    // first: whichever load shows the stored answer first marks it.
    const p = page();
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([conv(7, 'Colours')]));
    await p.answer(/\/ai\/conversations\/7\/messages$/, json([]));
    await droppedTurn(p, 'make it dark', 't4');
    await p.act(async () => { p.useStore.setState({ chatChange: { n: 1, at: { 7: 1 } } }); });
    const rows = [msg(41, 'user', 'make it dark'), marked(42)];
    await p.answer(/\/ai\/conversations\/7\/messages$/, json(rows), { last: true });
    await p.answer(/\/ai\/conversations\/7\/messages$/, json(rows));
    check('dropped socket, a newer reload answers first: the change is still applied',
        p.useStore.getState().themeChoice === 'dark' && p.themeWrites() === 1, `theme ${p.useStore.getState().themeChoice}, ${p.themeWrites()} writes`);
    p.close();
}
{
    // A turn already running when the panel opens (a reload mid-turn): the panel follows it
    // to its end.
    const p = page({ tasks: [{ id: 't2', kind: 'today_chat', status: 'running', meta: { conversationId: 7, message: 'make it dark' } }] });
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([conv(7, 'Colours')]));
    for (let i = 0; i < 2; i++) await p.answer(/\/ai\/conversations\/7\/messages$/, json([msg(41, 'user', 'make it dark')]));
    const s = p.stream();
    await p.answer(/\/tasks\/t2\/stream$/, s.response);
    await s.frame({ chunk: MARKED });
    await s.frame({ done: true, content: MARKED, assistantMessageId: 43, settingsBefore: { theme: 'light' } });
    while (await p.answer(/\/ai\/conversations\/7\/messages$/, json([msg(41, 'user', 'make it dark'), marked(43)]))) { /* every reload */ }
    check('followed turn: its change is applied', p.useStore.getState().themeChoice === 'dark', `theme is ${p.useStore.getState().themeChoice}`);
    check('…once, though the history reload swapped the row for the stored one', p.themeWrites() === 1, `${p.themeWrites()} writes`);
    check('…and offers Undo', !!p.button(/^Undo/));
    p.close();
}
{
    // A followed turn whose socket drops is followed again after a pause, though nothing
    // about the task changed meanwhile, and a server that stays away is asked four times
    // in all (the first follow and MAX_REATTACH more).
    const p = page({ tasks: [{ id: 't5', kind: 'today_chat', status: 'running', meta: { conversationId: 7, message: 'make it dark' } }] });
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([conv(7, 'Colours')]));
    const follows = () => p.requests.filter(q => /\/tasks\/t5\/stream$/.test(q.url)).length;
    const history = async () => { while (await p.answer(/\/ai\/conversations\/7\/messages$/, json([msg(41, 'user', 'make it dark')]))) { /* every reload */ } };
    const followed = async (n) => { for (const t = Date.now(); follows() < n && Date.now() - t < 7000;) { await p.act(async () => { await new Promise(r => setTimeout(r, 100)); }); await history(); } return follows() >= n; };
    const drop = async () => { const s = p.stream(); await p.answer(/\/tasks\/t5\/stream$/, s.response); await s.frame({ chunk: 'Switching' }); await s.close(); await history(); };
    await history();
    check('dropped follow: the running turn was followed', await followed(1), `${follows()} requests`);
    await drop();
    check('dropped follow: followed again with no change to the task', await followed(2), `${follows()} requests`);
    if (follows() === 2) {
        await drop(); await followed(3); await drop(); await followed(4); await drop();
        await p.act(async () => { await new Promise(r => setTimeout(r, 6500)); });
        await history();
        check('…and no more than MAX_REATTACH times', follows() === 4, `${follows()} requests`);
    }
    p.close();
}
{
    // The turn fails while the panel waits to follow it again: the failure is raised, not
    // passed over because its id was still held.
    const p = page({ tasks: [{ id: 't6', kind: 'today_chat', status: 'running', createdAt: '2026-11-20T10:00:00Z', meta: { conversationId: 7, message: 'make it dark' } }] });
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([conv(7, 'Colours')]));
    const history = async (rows) => { while (await p.answer(/\/ai\/conversations\/7\/messages$/, json(rows))) { /* every reload */ } };
    await history([msg(41, 'user', 'make it dark')]);
    const s = p.stream();
    await p.answer(/\/tasks\/t6\/stream$/, s.response);
    await s.close();
    await history([msg(41, 'user', 'make it dark')]);
    await p.act(async () => { p.useStore.setState({ aiTasks: [{ id: 't6', kind: 'today_chat', status: 'error', error: 'It broke.', createdAt: '2026-11-20T10:00:00Z', meta: { conversationId: 7, message: 'make it dark' } }] }); await settle(); });
    await history([]);
    for (const t = Date.now(); !p.button(/^Try again/) && Date.now() - t < 5000;) { await p.act(async () => { await new Promise(r => setTimeout(r, 100)); }); await history([]); }
    check('dropped follow, then the turn failed: the question is back with Try again', !!p.button(/^Try again/) && p.text().includes('make it dark'), p.text().slice(-200));
    p.close();
}
/** A running turn `id` in conversation 7, with two other conversations to open. */
function threeConversations(id) {
    const list = [conv(7, 'Colours'), conv(9, 'Waves'), conv(11, 'Optics')];
    const p = page({ tasks: [{ id, kind: 'today_chat', status: 'running', meta: { conversationId: 7, message: 'make it dark' } }] });
    const go = async (name) => { await p.fire(p.button(/^Conversations$/), 'click'); await p.answer(/\/ai\/conversations$/, json(list)); await p.fire(p.button(name), 'click'); };
    const history = async () => {
        for (let more = true; more;) more = await p.answer(/\/ai\/conversations\/7\/messages$/, json([msg(41, 'user', 'make it dark')]))
            || await p.answer(/\/ai\/conversations\/9\/messages$/, json([msg(51, 'user', 'hello'), msg(52, 'assistant', 'Hi.')]))
            || await p.answer(/\/ai\/conversations\/11\/messages$/, json([msg(61, 'user', 'hey'), msg(62, 'assistant', 'A lens bends light.')]));
    };
    const follows = () => p.requests.filter(q => q.url.endsWith(`/tasks/${id}/stream`)).length;
    return { p, list, go, history, follows };
}
{
    // Another conversation opened while the running one was being read: the turn is
    // followed when the reader comes back to it.
    const { p, list, go, history, follows } = threeConversations('t7');
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json(list));
    await go(/Waves/);
    await history();
    check('left before its history came: not followed over another conversation', follows() === 0, `${follows()} requests`);
    await go(/Optics/);
    await history();
    check('…nor does a third conversation give way to it', follows() === 0 && p.text().includes('A lens bends light.'), `${follows()} requests; ${p.text().slice(-120)}`);
    await go(/Colours/);
    await history();
    check('…and followed on coming back', follows() === 1, `${follows()} requests`);
    p.close();
}
{
    // The stream drops, and the reader opens another conversation in the pause before the
    // turn is followed again. A turn of its own: one left earlier would stay left anyway.
    const { p, list, go, history, follows } = threeConversations('t8');
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json(list));
    await history();
    const s = p.stream();
    await p.answer(/\/tasks\/t8\/stream$/, s.response);
    await s.close();
    await history();
    await go(/Optics/);
    await history();
    await p.act(async () => { await new Promise(r => setTimeout(r, 1900)); });
    await history();
    check('left in the pause after a drop: the conversation chosen stays', follows() === 1 && p.text().includes('A lens bends light.'), `${follows()} requests; ${p.text().slice(-120)}`);
    await go(/Colours/);
    await history();
    check('…and the turn is followed on coming back', follows() === 2, `${follows()} requests`);
    p.close();
}
{
    // History alone is never fresh: an old answer only states what it did.
    const p = page();
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([conv(7, 'Colours')]));
    await p.answer(/\/ai\/conversations\/7\/messages$/, json([msg(41, 'user', 'make it dark'), marked(42)]));
    check('an answer re-read from history changes nothing', p.useStore.getState().themeChoice === 'light' && p.themeWrites() === 0);
    p.close();
}

section('the settings block: one row per change, one button back and forth');
{
    const BOTH = 'Done. [[set:theme:dark]][[set:ui_scale:120]]';
    const open = async (rows = []) => {
        const p = page();
        await p.mount();
        await p.answer(/\/ai\/conversations$/, json([conv(7, 'Looks')]));
        await p.answer(/\/ai\/conversations\/7\/messages$/, json(rows));
        return p;
    };
    const blocks = (p) => [...p.w.document.querySelectorAll('[data-setting-changes]')];
    /** A row by its setting's name: its words, and the one button it may have. */
    const row = (p, name) => {
        const li = [...p.w.document.querySelectorAll('[data-setting-changes] li')].find(x => x.textContent.startsWith(name));
        const said = { says: li?.querySelector('[role="status"]')?.textContent, label: li?.querySelector('button')?.textContent.split(' · ')[0], text: li?.textContent, buttons: li?.querySelectorAll('button').length };
        // Not among what a failure prints: an element is a circle to JSON.
        return Object.defineProperty(said, 'button', { value: li?.querySelector('button') ?? null });
    };
    const puts = (p, key) => p.requests.filter(q => q.method === 'PUT' && q.url.endsWith(`/settings/${key}`));

    const p = await open();
    await turn(p, 'darker and bigger', BOTH, { settingsBefore: { theme: 'light', ui_scale: '100' } });
    check('two changes are two rows of one block', blocks(p).length === 1 && blocks(p)[0].querySelectorAll('li').length === 2, String(blocks(p).length));
    await p.answer(/\/settings\/theme$/, json({ error: 'database is locked' }, 500));
    await p.answer(/\/settings\/ui_scale$/, json({ ok: true }));
    check('the one whose save failed says so and can be tried again', row(p, 'Theme').says === 'Not changed' && row(p, 'Theme').label === 'Try again', JSON.stringify(row(p, 'Theme')));
    check('…and the other stands applied, with Undo', row(p, 'Interface size').says === 'Applied' && row(p, 'Interface size').label === 'Undo', JSON.stringify(row(p, 'Interface size')));
    check('…each with what it was and what it is', /Light.*Dark/.test(row(p, 'Theme').text) && /100%.*120%/.test(row(p, 'Interface size').text), row(p, 'Theme').text);
    check('…and one button each', row(p, 'Theme').buttons === 1 && row(p, 'Interface size').buttons === 1);

    await p.fire(row(p, 'Theme').button, 'click');
    await p.answer(/\/settings\/theme$/, json({ ok: true }));
    check('Try again applies it', p.useStore.getState().themeChoice === 'dark' && row(p, 'Theme').says === 'Applied', JSON.stringify(row(p, 'Theme')));

    // Two presses before either answers are one write; the button stays where it is.
    const toggle = row(p, 'Theme').button;
    const written = puts(p, 'theme').length;
    toggle.focus();
    await p.act(async () => { toggle.click(); toggle.click(); await settle(); });
    check('Undo pressed twice at once is one write', puts(p, 'theme').length === written + 1, `${puts(p, 'theme').length - written} writes`);
    await p.answer(/\/settings\/theme$/, json({ ok: true }));
    const back = p.useStore.getState().themeChoice;
    check('…which puts back what it was', back === 'light' && row(p, 'Theme').says === 'Undone' && row(p, 'Theme').label === 'Apply again', `${back} ${JSON.stringify(row(p, 'Theme'))}`);
    check('…on the same button, still focused', row(p, 'Theme').button === toggle && p.w.document.activeElement === toggle);
    await p.fire(toggle, 'click');
    await p.answer(/\/settings\/theme$/, json({ ok: true }));
    check('Apply again applies it, and Undo is back on that button', p.useStore.getState().themeChoice === 'dark' && row(p, 'Theme').says === 'Applied' && row(p, 'Theme').label === 'Undo' && row(p, 'Theme').button === toggle, JSON.stringify(row(p, 'Theme')));

    // Changed in Settings since: the row says what is true now.
    await p.act(async () => { p.useStore.setState({ uiScale: 90 }); await settle(); });
    check('changed since in Settings: the row says what it is now and offers to apply it', row(p, 'Interface size').says.replace(/[\u2068\u2069]/g, '') === 'Now: 90%' && row(p, 'Interface size').label === 'Apply', JSON.stringify(row(p, 'Interface size')));
    await p.fire(row(p, 'Interface size').button, 'click');
    await p.answer(/\/settings\/ui_scale$/, json({ ok: true }));
    await p.fire(row(p, 'Interface size').button, 'click');
    await p.answer(/\/settings\/ui_scale$/, json({ ok: true }));
    check('…and Undo after that returns to that value, not the first one', p.useStore.getState().uiScale === 90, String(p.useStore.getState().uiScale));
    p.close();

    // An Undo whose save fails leaves the change standing.
    const u = await open();
    await turn(u, 'make it dark', MARKED, { settingsBefore: { theme: 'light' } });
    await u.answer(/\/settings\/theme$/, json({ ok: true }));
    await u.fire(row(u, 'Theme').button, 'click');
    await u.answer(/\/settings\/theme$/, json({ error: 'database is locked' }, 500));
    check('an Undo that did not save says it is still applied', u.useStore.getState().themeChoice === 'dark' && row(u, 'Theme').says === 'Applied' && row(u, 'Theme').label === 'Undo', JSON.stringify(row(u, 'Theme')));
    u.close();

    // A chat opened again: nothing runs, each row says where its setting stands.
    const old = await open([msg(41, 'user', 'darker and bigger'), { ...msg(42, 'assistant', BOTH), settings_before: { theme: 'dark', ui_scale: '100' } }]);
    await old.act(async () => { old.useStore.setState({ themeChoice: 'dark', uiScale: 120 }); await settle(); });
    check('an old answer writes nothing', puts(old, 'theme').length === 0 && puts(old, 'ui_scale').length === 0);
    check('…a change that changed nothing has no button', row(old, 'Theme').says === 'Already like this' && !row(old, 'Theme').button, JSON.stringify(row(old, 'Theme')));
    check('…one still in force can be undone to what the server stored', row(old, 'Interface size').says === 'Applied' && row(old, 'Interface size').label === 'Undo', JSON.stringify(row(old, 'Interface size')));
    await old.fire(row(old, 'Interface size').button, 'click');
    await old.answer(/\/settings\/ui_scale$/, json({ ok: true }));
    check('…and is', old.useStore.getState().uiScale === 100 && row(old, 'Interface size').label === 'Apply again', JSON.stringify(row(old, 'Interface size')));
    old.close();

    // Stored before the app kept what a change replaced: no Undo to a value nobody knows.
    const older = await open([msg(41, 'user', 'make it dark'), msg(42, 'assistant', MARKED)]);
    check('an answer with no record of before offers the change, not an Undo', row(older, 'Theme').label === 'Apply' && !/becomes/.test(row(older, 'Theme').text), JSON.stringify(row(older, 'Theme')));
    await older.act(async () => { older.useStore.setState({ themeChoice: 'dark' }); await settle(); });
    check('…and once it is in force, says so with no button', row(older, 'Theme').says === 'Applied' && !row(older, 'Theme').button, JSON.stringify(row(older, 'Theme')));
    older.close();

    // A second device follows the turn after the first one applied it.
    const second = await open();
    await second.act(async () => { second.useStore.setState({ themeChoice: 'dark' }); await settle(); });
    await turn(second, 'make it dark', MARKED, { settingsBefore: { theme: 'light' } });
    check('a change already in force is not written again, and Undo returns to what the server stored', puts(second, 'theme').length === 0 && row(second, 'Theme').label === 'Undo' && /Light.*Dark/.test(row(second, 'Theme').text), JSON.stringify(row(second, 'Theme')));
    second.close();
}

section('settings and search links the server changed or prepared');
{
    const id = (n) => `set:00000000-0000-4000-8000-00000000000${n}`;
    const reviews = { ref: id(1), what: 'setting', state: 'waiting', entry: 'feed-reviews', key: 'feed_due_per_day', label: 'Flashcard reviews per day', before: null, after: '40', from: { n: 60 }, to: { n: 40 } };
    const google = { ref: id(2), what: 'link_switch', state: 'applied', edit: 7, entry: 'search-links', link: { id: 'google', name: 'Google', url: 'https://www.google.com/search?q={query}' }, enabled: false };
    const pubchem = { ref: id(3), what: 'link_remove', state: 'waiting', entry: 'search-links', link: { id: 'pubchem', name: 'PubChem', url: 'https://pubchem.ncbi.nlm.nih.gov/#query={query}' } };
    const call = (tool, change, more = {}) => ({ tool, arg: 'x', label: 'x', count: 1, state: 'done', change, ...more });
    const open = async (rows = []) => {
        const p = page();
        await p.mount();
        await p.answer(/\/ai\/conversations$/, json([conv(7, 'Settings')]));
        await p.answer(/\/ai\/conversations\/7\/messages$/, json(rows));
        await p.answer(/\/api\/settings$/, json({}));   // the drawer's own read on opening
        return p;
    };
    const boxes = (p) => [...p.w.document.querySelectorAll('[data-assistant-changes]')].map(b => b.dataset.assistantChanges).join();
    const row = (p, name) => {
        const li = [...p.w.document.querySelectorAll('[data-assistant-changes] li')].find(x => x.textContent.startsWith(name));
        const said = { says: li?.querySelector('[role="status"]')?.textContent, label: li?.querySelector('button')?.textContent.split(' · ')[0], text: li?.textContent.replace(/[\u2068\u2069]/g, '') };
        return Object.defineProperty(said, 'button', { value: li?.querySelector('button') ?? null });
    };
    const asked = (p, pattern, method = 'GET') => p.requests.filter(q => q.method === method && pattern.test(q.url)).length;
    const press = (p, name) => p.fire(row(p, name).button, 'click');
    const APPLY = /\/assistant\/settings$/;

    // A turn that changed something and said nothing is an answer: its boxes.
    const p = await open();
    await turn(p, 'google off, fewer reviews, drop PubChem', '', { content: null, actions: [call('switch_search_link', google), call('change_setting', reviews), call('remove_search_link', pubchem)] });
    check('a turn with no words but changes is shown, one box for settings and one for links', boxes(p) === 'settings,links' && !/gave no answer/.test(p.text()), `${boxes(p)} | ${p.text().slice(-200)}`);
    check('one that was made says so, with Undo', row(p, 'Google').says === 'Applied' && row(p, 'Google').label === 'Undo' && /On.*Off/.test(row(p, 'Google').text), JSON.stringify(row(p, 'Google')));
    check('one that waits says so, with what it is and what it would be', row(p, 'Flashcard reviews').says === 'Not changed yet' && row(p, 'Flashcard reviews').label === 'Apply' && /60.*40/.test(row(p, 'Flashcard reviews').text), JSON.stringify(row(p, 'Flashcard reviews')));
    check('a removal waits and shows the whole address', row(p, 'PubChem').says === 'Not removed yet' && row(p, 'PubChem').label === 'Remove' && row(p, 'PubChem').text.includes('https://pubchem.ncbi.nlm.nih.gov/#query={query}'), JSON.stringify(row(p, 'PubChem')));
    check('the row above says it waits, and claims no tick', /Removing the search link “x”: prepared/.test(p.text()) && /Search link “x”: saved/.test(p.text()), p.text().slice(0, 400));
    check('drawing them writes nothing', asked(p, APPLY, 'POST') === 0);
    check('the links are read again for the one that was made, the settings are not', asked(p, /\/search-providers$/) === 1 && asked(p, /\/api\/settings$/) === 1, `${asked(p, /\/search-providers$/)}, ${asked(p, /\/api\/settings$/)}`);

    const button = row(p, 'Flashcard reviews').button;
    await p.act(async () => { button.click(); button.click(); await settle(); });
    check('two presses at once are one request, with the change as it was drawn', asked(p, APPLY, 'POST') === 1 && p.requests.find(q => APPLY.test(q.url)).body === JSON.stringify(reviews), p.requests.find(q => APPLY.test(q.url))?.body);
    await p.answer(APPLY, json({ change: { ...reviews, state: 'applied', edit: 8 } }));
    check('pressed and saved: applied, with Undo on the same button', row(p, 'Flashcard reviews').says === 'Applied' && row(p, 'Flashcard reviews').label === 'Undo' && row(p, 'Flashcard reviews').button === button, JSON.stringify(row(p, 'Flashcard reviews')));
    const rev = p.useStore.getState().settingsRev;
    await p.answer(/\/api\/settings$/, json({ feed_due_per_day: '40' }));
    check('…and an open Settings page is told to read again', p.useStore.getState().settingsRev === rev + 1 && p.useStore.getState().aiConfigRev === 0, `${rev} then ${p.useStore.getState().settingsRev}`);
    await press(p, 'Flashcard reviews');
    await p.answer(/\/assistant\/edits\/8\/undo$/, json({ restored: ['value'], kept: [] }));
    check('Undo takes it back and offers it again', row(p, 'Flashcard reviews').says === 'Undone' && row(p, 'Flashcard reviews').label === 'Apply again', JSON.stringify(row(p, 'Flashcard reviews')));

    // The switch for suggested lines: the cards on screen go by it at once.
    {
        const lines = { ...reviews, ref: id(6), entry: 'remember-offers', key: 'remember_offers', label: 'Let the assistant suggest lines', before: 'true', after: 'false', from: { text: 'On' }, to: { text: 'Off' } };
        const q = await open([msg(71, 'user', 'no more suggestions'), { ...msg(72, 'assistant', 'Prepared.'), actions: [call('change_setting', lines)] }]);
        const was = q.useAboutYou.getState().offers;
        await press(q, 'Let the assistant');
        await q.answer(APPLY, json({ change: { ...lines, state: 'applied', edit: 11 } }));
        while (q.requests.some(x => /\/api\/settings$/.test(x.url) && !x.answered)) { const n = q.requests.length; await q.answer(/\/api\/settings$/, json({ remember_offers: 'false' })); if (q.requests.length === n) break; }
        check('suggested lines turned off from the chat: the cards know at once', was === null && q.useAboutYou.getState().offers === false, `${was} then ${q.useAboutYou.getState().offers}`);
        q.close();
    }

    // Changed in Settings since the box was drawn.
    await press(p, 'Flashcard reviews');
    await p.answer(APPLY, json({ error: 'This was changed after the assistant prepared it. Nothing was written.', change: { ...reviews, before: '80', from: { n: 80 } }, gone: false }, 409));
    check('one that no longer fits writes nothing, says why and shows what is there now', /Nothing was written/.test(row(p, 'Flashcard reviews').says) && /80.*40/.test(row(p, 'Flashcard reviews').text) && row(p, 'Flashcard reviews').label === 'Apply', JSON.stringify(row(p, 'Flashcard reviews')));
    await press(p, 'Flashcard reviews');
    check('…and the next press sends that', JSON.parse(p.requests.filter(q => APPLY.test(q.url)).at(-1).body).before === '80');
    await p.answer(APPLY, json({ error: 'changed', change: { ...reviews, before: '40', from: { n: 40 } }, gone: false }, 409));
    check('already as asked: said, with nothing to press', row(p, 'Flashcard reviews').says === 'Already like this' && !row(p, 'Flashcard reviews').button, JSON.stringify(row(p, 'Flashcard reviews')));

    await press(p, 'PubChem');
    await p.answer(APPLY, json({ error: 'database is locked' }, 500));
    check('a press that failed says nothing changed and can be tried again', row(p, 'PubChem').says === 'Not changed' && row(p, 'PubChem').label === 'Try again', JSON.stringify(row(p, 'PubChem')));
    await press(p, 'PubChem');
    await p.refuse(APPLY);
    await p.answer(/\/assistant\/edits\?source=/, json({ edit: null }));
    check('a press that never arrived says nothing changed', row(p, 'PubChem').says === 'Not changed', JSON.stringify(row(p, 'PubChem')));
    await press(p, 'PubChem');
    await p.refuse(APPLY);
    await p.answer(/\/assistant\/edits\?source=/, json({ edit: { id: 31, kind: 'search_link', undone: false } }));
    check('one that arrived, its answer lost on the way: applied, with Undo', row(p, 'PubChem').says === 'Removed' && row(p, 'PubChem').label === 'Undo', JSON.stringify(row(p, 'PubChem')));
    await press(p, 'PubChem');
    await p.answer(/\/assistant\/edits\/31\/undo$/, json({ restored: ['value'], kept: [] }));
    await press(p, 'PubChem');
    await p.answer(APPLY, json({ error: 'changed', change: null, gone: true }, 409));
    await p.answer(/\/assistant\/edits\?source=/, json({ edit: { id: 31, kind: 'search_link', undone: true } }));
    check('a link gone meanwhile says so, with nothing to press', /No longer one of your search links/.test(row(p, 'PubChem').says) && !row(p, 'PubChem').button, JSON.stringify(row(p, 'PubChem')));
    await press(p, 'Google');
    await p.answer(/\/assistant\/edits\/7\/undo$/, json({ restored: [], kept: ['value'] }));
    check('an Undo that kept a later change does not say it was undone', /changed again since/.test(row(p, 'Google').says) && !row(p, 'Google').button, JSON.stringify(row(p, 'Google')));
    p.close();

    // The chat opened again: what was pressed since is on record, and nothing is written.
    const old = await open([msg(41, 'user', 'fewer reviews'), { ...msg(42, 'assistant', 'Ready.'), actions: [call('change_setting', { ...reviews, ref: id(4) }), call('switch_search_link', { ...google, ref: id(5) }), call('remove_search_link', { ...pubchem, ref: id(6) })] }]);
    await old.answer(new RegExp(encodeURIComponent(id(4))), json({ edit: { id: 12, kind: 'setting', undone: false } }));
    await old.answer(new RegExp(encodeURIComponent(id(5))), json({ edit: { id: 7, kind: 'search_link', undone: true } }));
    await old.answer(new RegExp(encodeURIComponent(id(6))), json({ edit: null }));
    check('opened again: one pressed since stands applied', row(old, 'Flashcard reviews').says === 'Applied' && row(old, 'Flashcard reviews').label === 'Undo', JSON.stringify(row(old, 'Flashcard reviews')));
    check('…one taken back since stands undone', row(old, 'Google').says === 'Undone' && row(old, 'Google').label === 'Apply again', JSON.stringify(row(old, 'Google')));
    check('…one never pressed still waits', row(old, 'PubChem').says === 'Not removed yet', JSON.stringify(row(old, 'PubChem')));
    check('…and nothing is read again for changes made long ago', asked(old, APPLY, 'POST') === 0 && asked(old, /\/search-providers$/) === 0);
    old.close();

    // The line down for the press and for the question after it: the row claims neither outcome.
    const cut = await open([msg(41, 'user', 'drop PubChem'), { ...msg(42, 'assistant', 'Ready.'), actions: [call('remove_search_link', { ...pubchem, ref: id(11) }), call('change_setting', { ...reviews, ref: id(12) })] }]);
    await cut.answer(new RegExp(encodeURIComponent(id(11))), json({ edit: null }));
    await cut.answer(new RegExp(encodeURIComponent(id(12))), json({ edit: { id: 52, kind: 'setting', undone: false, from: { n: 80 } } }));
    check('opened again: a change shows the value its Undo brings back', /80.*40/.test(row(cut, 'Flashcard reviews').text) && row(cut, 'Flashcard reviews').says === 'Applied', JSON.stringify(row(cut, 'Flashcard reviews')));
    await press(cut, 'PubChem');
    await cut.refuse(APPLY);
    await cut.refuse(/\/assistant\/edits\?source=/);
    check('a press nobody can tell about does not say it was not changed', row(cut, 'PubChem').says === 'No answer yet. Try again.' && row(cut, 'PubChem').label === 'Remove', JSON.stringify(row(cut, 'PubChem')));
    await press(cut, 'PubChem');
    await cut.answer(APPLY, json({ error: 'changed', change: null, gone: true }, 409));
    await cut.answer(/\/assistant\/edits\?source=/, json({ edit: { id: 51, kind: 'search_link', undone: false } }));
    check('…and when it was made after all, the next press finds it, with Undo', row(cut, 'PubChem').says === 'Removed' && row(cut, 'PubChem').label === 'Undo', JSON.stringify(row(cut, 'PubChem')));
    await press(cut, 'PubChem');
    await cut.refuse(/\/assistant\/edits\/51\/undo$/);
    await cut.refuse(/\/assistant\/edits\?source=/);
    check('an Undo nobody can tell about is not said to have failed', row(cut, 'PubChem').says === 'No answer yet. Try again.' && row(cut, 'PubChem').label === 'Undo' && !/Could not undo/.test(cut.text()), JSON.stringify(row(cut, 'PubChem')));
    await press(cut, 'PubChem');
    await cut.refuse(/\/assistant\/edits\/51\/undo$/);
    await cut.answer(/\/assistant\/edits\?source=/, json({ edit: { id: 51, kind: 'search_link', undone: true } }));
    check('an Undo whose answer was lost says it was undone', row(cut, 'PubChem').says === 'Undone', JSON.stringify(row(cut, 'PubChem')));
    cut.close();

    // How an Undo ended is on record too, and a link refused for its name is not called the same.
    const ended = await open([msg(41, 'user', 'links'), { ...msg(42, 'assistant', 'Ready.'), actions: [
        call('switch_search_link', { ...google, ref: id(8) }),
        call('remove_search_link', { ...pubchem, ref: id(9), state: 'applied', edit: 21 }),
        call('add_search_link', { ref: 'set:00000000-0000-4000-8000-000000000010', what: 'link_add', state: 'waiting', entry: 'search-links', link: { name: 'Mine', url: 'https://other.example/?q={query}' } }),
    ] }]);
    await ended.answer(new RegExp(encodeURIComponent(id(8))), json({ edit: { id: 7, kind: 'search_link', undone: true, kept: ['value'] } }));
    await ended.answer(new RegExp(encodeURIComponent(id(9))), json({ edit: { id: 21, kind: 'search_link', undone: true, gone: true } }));
    check('opened again: an Undo that kept a later change still says it was kept', /changed again since/.test(row(ended, 'Google').says) && !row(ended, 'Google').button, JSON.stringify(row(ended, 'Google')));
    check('…and one that found nothing left says that', /No longer one of your search links/.test(row(ended, 'PubChem').says), JSON.stringify(row(ended, 'PubChem')));
    const clash = JSON.parse(JSON.stringify({ ref: 'set:00000000-0000-4000-8000-000000000010', what: 'link_add', state: 'waiting', entry: 'search-links', link: { name: 'Mine', url: 'https://other.example/?q={query}' } }));
    await press(ended, 'Mine');
    await ended.answer(APPLY, json({ error: 'There is already a search link with this name or address.', change: clash, gone: false, same: false }, 409));
    check('a link whose name another address has: not added, and it says why', /already a search link with this name/.test(row(ended, 'Mine').says) && row(ended, 'Mine').label === 'Add', JSON.stringify(row(ended, 'Mine')));
    await press(ended, 'Mine');
    await ended.answer(APPLY, json({ error: 'There is already a search link with this name or address.', change: clash, gone: false, same: true }, 409));
    check('…and one already there with that very address is', row(ended, 'Mine').says === 'Already one of your search links' && !row(ended, 'Mine').button, JSON.stringify(row(ended, 'Mine')));
    ended.close();

    // Saved before the answer broke off: the screens hear of it as it lands.
    const broke = await open();
    await broke.type('google off');
    const half = broke.stream();
    await broke.answer(/\/ai\/assistant\/stream$/, half.response);
    await half.frame({ taskId: 't-broke' });
    await half.frame({ actions: [call('switch_search_link', { ...google, ref: 'set:00000000-0000-4000-8000-000000000011' })] });
    check('a saved change reaches the screens while the answer is still being written', asked(broke, /\/search-providers$/) === 1, asked(broke, /\/search-providers$/));
    await half.frame({ actions: [call('switch_search_link', { ...google, ref: 'set:00000000-0000-4000-8000-000000000011' })] });
    await half.frame({ error: 'It broke.' });
    check('…once, and an answer that then fails takes nothing of it back', asked(broke, /\/search-providers$/) === 1, asked(broke, /\/search-providers$/));
    broke.close();

    // What answers changed: the chat asks again who is on the other end.
    const web = await open();
    const search = { ...reviews, ref: id(7), entry: 'web-answers', key: 'ai_web_search', label: 'Let answers use the web', after: 'on', from: { k: 'Off' }, to: { k: 'On' } };
    await turn(web, 'use the web', 'Ready to press.', { actions: [call('change_setting', search)] });
    await press(web, 'Let answers use the web');
    await web.answer(APPLY, json({ change: { ...search, state: 'applied', edit: 9 } }));
    await web.answer(/\/api\/settings$/, json({ ai_web_search: 'on' }));
    check('a change to what answers may do is heard by the open chat and the store', web.useStore.getState().aiConfigRev === 1 && web.useStore.getState().aiWebSearch === true);
    web.close();

    // A marker in an answer that read a page, not asked for in typed words: the server sends no "before".
    const held = await open();
    await turn(held, 'what does this page say?', MARKED, { settingsBefore: null });
    const theme = [...held.w.document.querySelectorAll('[data-setting-changes] li')][0];
    check('a setting the server held back is not applied, it waits for a press', held.themeWrites() === 0 && held.useStore.getState().themeChoice === 'light' && /^Apply/.test(theme?.querySelector('button')?.textContent ?? ''), theme?.textContent);
    held.close();
    // The same with what it would replace on record, opened again after it was pressed.
    const kept = await open([msg(41, 'user', 'what does this say?'), { ...msg(42, 'assistant', MARKED), settings_before: { theme: 'light', held: true } }]);
    const line = () => kept.w.document.querySelector('[data-setting-changes] li');
    check('…read again it still waits', kept.themeWrites() === 0 && /^Apply/.test(line()?.querySelector('button')?.textContent ?? ''), line()?.textContent);
    await kept.act(async () => { kept.useStore.setState({ themeChoice: 'system' }); });
    await kept.fire(line().querySelector('button'), 'click');
    await kept.answer(/\/settings\/theme$/, json({ success: true }));
    const note = kept.requests.find(q => /\/assistant\/settings\/pressed$/.test(q.url));
    check('…pressed, the message is told what it replaced', JSON.stringify(JSON.parse(note?.body ?? '{}')) === JSON.stringify({ messageId: 42, key: 'theme', was: 'system' }), note?.body);
    await kept.fire(line().querySelector('button'), 'click');
    await kept.answer(/\/settings\/theme$/, json({ success: true }));
    const back = kept.requests.filter(q => /\/assistant\/settings\/pressed$/.test(q.url)).at(-1);
    check('…and undone, that it was', JSON.parse(back?.body ?? '{}').undone === true && JSON.parse(back.body).was === 'system', back?.body);
    kept.close();
    const inForce = await open([msg(41, 'user', 'what does this say?'), { ...msg(42, 'assistant', MARKED), settings_before: { theme: 'light', held: true } }]);
    const set = () => inForce.w.document.querySelector('[data-setting-changes] li');
    await inForce.act(async () => { inForce.useStore.setState({ themeChoice: 'dark', theme: 'dark' }); });
    check('…and once it is in force, Undo knows the way back', /^Undo/.test(set()?.querySelector('button')?.textContent ?? '') && /Light.*Dark/.test(set()?.textContent.replace(/[\u2068\u2069]/g, '') ?? ''), set()?.textContent);
    inForce.close();
    const fresh = await open();
    await turn(fresh, 'what does this page say?', MARKED, { settingsBefore: { theme: 'light', held: true } });
    check('…and a fresh one marked held applies nothing', fresh.themeWrites() === 0 && fresh.useStore.getState().themeChoice === 'light');
    fresh.close();
}

section('a photo and a change in the same answer');
{
    const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const photo = { uuid, src: `/api/ai/photos/${uuid}`, title: 'A green lizard', width: 640, height: 480 };
    const STORED = `Here it is.\n\n[[photo:${uuid}]]\n\nThe page is dark now. [[set:theme:dark]]`;
    const photos = (p) => [...p.w.document.querySelectorAll(`[data-chat-photo="${uuid}"] img`)];
    const rows = (p) => [...p.w.document.querySelectorAll('button')].filter(b => /^Undo/.test(b.textContent || '')).length;
    const open = async (history) => {
        const p = page();
        await p.mount();
        await p.answer(/\/ai\/conversations$/, json([conv(7, 'Lizards')]));
        await p.answer(/\/ai\/conversations\/7\/messages$/, json(history));
        return p;
    };
    for (const [name, block] of [['days off', '```break\nfrom: 2030-06-20\nto: 2030-06-22\n```'], ['a pace', '```catchup\ndays: 5\n```']]) {
        const only = await open([msg(41, 'user', 'I need some time'), msg(42, 'assistant', block)]);
        check(`an answer that is only ${name} to confirm is an answer`, !/gave no answer/.test(only.text()), only.text().slice(-200));
        only.close();
    }
    const live = await open([]);
    await live.type('show me one, and make it dark');
    const s = live.stream();
    await live.answer(/\/ai\/assistant\/stream$/, s.response);
    await s.frame({ taskId: 't-photo' });
    await s.frame({ conversationId: 7 });
    await s.frame({ chunk: 'Here it is.\n\n[[photo:1]]\n\nThe page is dark now. [[set:theme:dark]]' });
    check('while it arrives, neither marker is on screen', !/\[\[/.test(live.text()) && photos(live).length === 0, live.text().slice(-200));
    await s.frame({ done: true, content: STORED, assistantMessageId: 42, photos: [photo], settingsBefore: { theme: 'light' } });
    await live.answer(/\/settings\/theme$/, json({ ok: true }));
    check('settled: the photo is drawn once and the change is applied, with Undo', photos(live).length === 1 && live.useStore.getState().themeChoice === 'dark' && rows(live) === 1 && !/\[\[/.test(live.text()), `${photos(live).length} photos, theme ${live.useStore.getState().themeChoice}, ${rows(live)} Undo`);
    live.close();

    const old = await open([msg(41, 'user', 'show me one, and make it dark'), { ...msg(42, 'assistant', STORED), photos: [photo], settings_before: { theme: 'light' } }]);
    await old.act(async () => { old.useStore.setState({ themeChoice: 'dark' }); await settle(); });
    check('read back from history: both are there and nothing is written', photos(old).length === 1 && rows(old) === 1 && old.themeWrites() === 0 && !/\[\[/.test(old.text()), `${photos(old).length} photos, ${rows(old)} Undo, ${old.themeWrites()} writes`);
    old.close();
}

section('the models a chat used are named where it changed');
{
    const A = { provider: 'openai', model: 'model-a', host: 'api.anthropic.com' };
    const B = { provider: 'openai', model: 'model-b', host: 'openrouter.ai' };
    const status = (chatModel, more = {}) => ({ provider: 'openai', baseUrl: 'https://api.anthropic.com/v1', model: 'model-a', enabled: true, available: true, connected: true, chatReady: true, hasApiKey: true, chatModel, ...more });
    const by = (id, who) => ({ ...msg(id, 'assistant', `answer ${id}`), answered_by: who });
    /** Each mark: the turn it stands above, and its words. */
    const marks = (p) => [...p.w.document.querySelectorAll('[data-model-mark]')].map(m => `${m.parentElement.dataset.messageId}|${m.textContent.replace(/[\u2068\u2069]/g, '')}`).join(' ; ');
    const header = (p) => p.w.document.querySelector('header').textContent;
    const open = async (rows, st) => {
        const p = page();
        await p.mount();
        await p.answer(/\/ai\/status/, json(st));
        await p.answer(/\/ai\/conversations$/, json([conv(7, 'Models')]));
        await p.answer(/\/ai\/conversations\/7\/messages$/, json(rows));
        return p;
    };
    const p = await open([msg(41, 'user', 'one'), by(42, A)], status(A));
    check('one model: no mark', marks(p) === '', marks(p));
    check('the header names the provider and the model', /Anthropic · model-a/.test(header(p)), header(p));
    // Another model is chosen in Settings; the panel asks again.
    await p.act(async () => { p.useStore.setState({ aiConfigRev: 1 }); await settle(); });
    await p.answer(/\/ai\/status/, json(status(B, { model: 'model-b', baseUrl: 'https://openrouter.ai/api/v1' })), { last: true });
    check('choosing another model marks nothing until a message is sent', marks(p) === '' && /OpenRouter · model-b/.test(header(p)), `${marks(p)} | ${header(p)}`);
    await p.type('two');
    check('the next message carries the switch at once, and the first model is named where it began',
        /^41\|Anthropic · model-a ; -\d+\|Switched to OpenRouter · model-b$/.test(marks(p)), marks(p));
    const s = p.stream();
    await p.answer(/\/ai\/assistant\/stream$/, s.response);
    await s.frame({ taskId: 'tm' });
    await s.frame({ conversationId: 7 });
    await s.frame({ chunk: 'answer 44' });
    check('…and keeps it while the answer arrives', /Switched to OpenRouter · model-b$/.test(marks(p)), marks(p));
    await s.frame({ done: true, content: 'answer 44', assistantMessageId: 44, answeredBy: B });
    check('…and after', /Switched to OpenRouter · model-b$/.test(marks(p)), marks(p));
    p.close();

    const old = await open([msg(41, 'user', 'one'), by(42, A), msg(43, 'user', 'two'), by(44, B)], status(A));
    check('the chat opened again shows the same marks', marks(old) === '41|Anthropic · model-a ; 43|Switched to OpenRouter · model-b', marks(old));
    old.close();

    // The turn that failed on the new model keeps its mark beside its card.
    const f = await open([msg(41, 'user', 'one'), by(42, A)], status(B));
    await f.type('two');
    const sf = f.stream();
    await f.answer(/\/ai\/assistant\/stream$/, sf.response);
    await sf.frame({ taskId: 'tf' });
    await sf.frame({ conversationId: 7 });
    await sf.frame({ error: 'The endpoint rejected the API key.' });
    check('a turn that failed keeps the mark of the model it was sent to', /Switched to OpenRouter · model-b$/.test(marks(f)) && !!f.button(/^Try again$/), marks(f));
    f.close();

    // The assistant has a model of its own: that is what the header names, and
    // the dot, which is the main model's health, stays out of it.
    const own = await open([], status(B));
    check('the header names the assistant\'s own model, with no health dot of another', /OpenRouter · model-b/.test(header(own)) && !own.w.document.querySelector('header [aria-label^="AI status"]'), header(own));
    own.close();

    // Never cut: a name the title's row cannot hold gets a strip of its own.
    const LONG = { provider: 'openai', model: 'nvidia/nemotron-3-super-120b-a12b-instruct:free', host: 'openrouter.ai' };
    const long = page();
    Object.defineProperty(long.w.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return this.classList.contains('w-max') ? 7 * this.textContent.length : 200; } });
    await long.mount();
    await long.answer(/\/ai\/status/, json(status(LONG)));
    await long.act(async () => { long.w.dispatchEvent(new long.w.Event('resize')); await settle(); });
    const strip = long.w.document.querySelector('[data-model-strip]');
    check('a long name moves under the header whole, and wraps', strip?.textContent === `OpenRouter · ${LONG.model}` && /overflow-wrap:anywhere/.test(strip.innerHTML) && !/truncate/.test(strip.innerHTML), strip?.outerHTML);
    long.close();
}

section('a conversation that fails to open is not where the next message goes');
{
    const p = page();
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([conv(7, 'Colours'), conv(8, 'Broken one')]));
    await p.answer(/\/ai\/conversations\/7\/messages$/, json([msg(41, 'user', 'hello'), msg(42, 'assistant', 'Hi there, colours it is.')]));
    await p.fire(p.button(/^Conversations$/), 'click');
    await p.answer(/\/ai\/conversations$/, json([conv(7, 'Colours'), conv(8, 'Broken one')]));
    await p.fire(p.button(/Broken one/), 'click');
    await p.answer(/\/ai\/conversations\/8\/messages$/, json({ error: 'database is locked' }, 500));
    check('the conversation on screen before is shown again', p.text().includes('Hi there, colours it is.'));
    await p.type('and now?');
    const sent = p.requests.find(q => /\/ai\/assistant\/stream$/.test(q.url));
    const target = sent ? JSON.parse(sent.body).conversationId : undefined;
    check('the next message goes to the conversation on screen, not the one that failed', target === 7, `sent to ${target}`);
    p.close();
}
{
    // Two opens, both failing, the second picked while the first still loads: nothing real
    // was on screen, so the panel is a new chat, not the first failed one under an empty view.
    const p = page();
    await p.mount();
    const list = [conv(7, 'Colours'), conv(8, 'Broken one'), conv(9, 'Broken two')];
    await p.answer(/\/ai\/conversations$/, json(list));
    await p.answer(/\/ai\/conversations\/7\/messages$/, json([msg(41, 'user', 'hello'), msg(42, 'assistant', 'Hi there, colours it is.')]));
    await p.fire(p.button(/^Conversations$/), 'click');
    await p.answer(/\/ai\/conversations$/, json(list));
    await p.fire(p.button(/Broken one/), 'click');
    await p.fire(p.button(/^Conversations$/), 'click');
    await p.answer(/\/ai\/conversations$/, json(list));
    await p.fire(p.button(/Broken two/), 'click');
    await p.answer(/\/ai\/conversations\/8\/messages$/, json({ error: 'database is locked' }, 500));
    await p.answer(/\/ai\/conversations\/9\/messages$/, json({ error: 'database is locked' }, 500));
    await p.type('and now?');
    const sent = p.requests.find(q => /\/ai\/assistant\/stream$/.test(q.url));
    const target = sent ? JSON.parse(sent.body).conversationId : undefined;
    check('two failed opens in a row: the next message starts a new chat', target === null, `sent to ${target}`);
    p.close();
}

section('a stored question with no answer, asked again, is shown once');
{
    // A turn the app stopped under left its question stored and unanswered; the server
    // answers that row when it is asked again (runChatTurn), so the panel adds no copy.
    const Q = 'what makes a wave a wave?';
    const count = (p) => p.text().split(Q).length - 1;
    for (const outcome of ['answered', 'refused']) {
        const p = page();
        await p.mount();
        await p.answer(/\/ai\/conversations$/, json([conv(7, 'Waves')]));
        await p.answer(/\/ai\/conversations\/7\/messages$/, json([msg(51, 'user', Q)]));
        check(`${outcome}: the stored question is on screen`, count(p) === 1, `${count(p)} times`);
        await p.type(Q);
        const s = p.stream();
        await p.answer(/\/ai\/assistant\/stream$/, s.response);
        await s.frame({ taskId: `tq-${outcome}` });
        await s.frame({ conversationId: 7 });
        if (outcome === 'answered') {
            await s.frame({ chunk: 'It carries energy, not matter.' });
            check('answered: while the answer streams, the question is shown once', count(p) === 1, `${count(p)} times`);
        } else {
            // Before the failure: a removed copy afterwards would hide a copy shown meanwhile.
            check('refused: while the turn runs, the question is shown once', count(p) === 1, `${count(p)} times`);
            // The panel stops reading on an error frame and closes the stream itself.
            await s.frame({ error: 'The endpoint rejected the API key.' });
            check('refused: after the failure the question is still shown, once', count(p) === 1, `${count(p)} times`);
        }
        p.close();
    }
}

section('a stopped question too long for its record is still offered again');
{
    // The record kept the conversation but not the question (server/taskStore.js keeps a
    // long meta's small fields): the question is the conversation's unanswered last row.
    const LONG = 'Why does a wave carry energy? '.repeat(600).trim();
    // The record holds the question's first characters and length, as keptMeta writes them.
    // It was retried once and stopped again, so the task started an hour AFTER its row.
    const stopped = { id: 'ti', kind: 'today_chat', status: 'error', createdAt: '2026-11-20T11:00:00.000Z', failure: { interrupted: true, at: '2026-11-20T11:05:00.000Z' }, meta: { conversationId: 7, messageHead: LONG.slice(0, 200), messageLength: LONG.length, messageHash: questionHash(LONG) } };
    const p = page({ tasks: [stopped] });
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([conv(7, 'Waves')]));
    while (await p.answer(/\/ai\/conversations\/7\/messages$/, json([msg(51, 'user', LONG)]))) { /* every load */ }
    const retry = p.button(/^Try again$/);
    check('the stopped turn\'s card offers Try again', !!retry);
    if (retry) await p.fire(retry, 'click');
    const sent = p.requests.find(q => /\/ai\/assistant\/stream$/.test(q.url));
    const body = sent ? JSON.parse(sent.body) : null;
    check('…which asks the stored question again, word for word, in its conversation',
        body?.message === LONG && body?.conversationId === 7, JSON.stringify({ length: body?.message?.length, conversationId: body?.conversationId }));
    p.close();

    // A different question asked since and left unanswered is not the stopped one, nor is
    // one that only starts the same way, nor one as long with the same start and another
    // ending: no card for any of them.
    const sameLength = `${LONG.slice(0, -1)}!`;
    for (const [label, other] of [['another question', 'and light?'], ['a question that starts the same way', `${LONG} And sound?`], ['a question as long, with the same start and another ending,', sameLength]]) {
        const later = page({ tasks: [{ ...stopped, id: 'tj' }] });
        await later.mount();
        await later.answer(/\/ai\/conversations$/, json([conv(7, 'Waves')]));
        while (await later.answer(/\/ai\/conversations\/7\/messages$/, json([msg(52, 'user', other)]))) { /* every load */ }
        check(`${label} asked since is not offered as the stopped one`, !later.button(/^Try again$/));
        later.close();
    }
}

section('a status check that keeps failing does not move the title');
{
    const p = page();
    await p.mount();
    const line = () => p.w.document.querySelector('header h2').parentElement.querySelectorAll(':scope > .text-caption[aria-hidden]').length;
    check('the first check keeps the line under the title', line() === 1, `${line()}`);
    check('…and it fails', await p.refuse(/\/ai\/status/));
    check('…the line goes', line() === 0, `${line()}`);
    await p.act(async () => { p.w.document.dispatchEvent(new p.w.Event('visibilitychange')); await settle(); });
    check('the next check does not bring it back', line() === 0, `${line()}`);
    check('…while it waits', await p.refuse(/\/ai\/status/));
    p.close();

    // A model was named, then the server stops answering: the name stays, its dot no longer vouches.
    const q = page();
    await q.mount();
    await q.answer(/\/ai\/status/, json({ provider: 'openai', baseUrl: 'https://api.anthropic.com/v1', model: 'model-a', enabled: true, available: true, connected: true, chatReady: true, hasApiKey: true, chatModel: { provider: 'openai', model: 'model-a', host: 'api.anthropic.com' } }));
    const shown = () => q.w.document.querySelector('header').textContent;
    const breathes = () => !!q.w.document.querySelector('header [role="img"].animate-pulse');
    const again = async () => { await q.act(async () => { q.w.document.dispatchEvent(new q.w.Event('visibilitychange')); await settle(); }); };
    const named = shown();
    check('the model is named, its dot steady', /model-a/.test(named) && !breathes(), named);
    await again();
    check('a later check fails', await q.refuse(/\/ai\/status/));
    check('…the name stays', shown() === named, shown());
    check('…and its dot breathes', breathes());
    await again();
    await q.answer(/\/ai\/status/, json({ provider: 'openai', baseUrl: 'https://api.anthropic.com/v1', model: 'model-a', enabled: true, available: true, connected: true, chatReady: true, hasApiKey: true, chatModel: { provider: 'openai', model: 'model-a', host: 'api.anthropic.com' } }));
    check('the next good check steadies it', shown() === named && !breathes());
    q.close();
}

section('a stopped question answered elsewhere loses its card');
{
    // The card is raised while the log ends on the stopped question; the question is then
    // asked again and answered on another device, and coming back here re-reads the log.
    const Q = 'what is a standing wave?';
    const stopped = { id: 'tk', kind: 'today_chat', status: 'error', createdAt: '2026-11-20T10:00:00.000Z', failure: { interrupted: true, at: '2026-11-20T10:05:00.000Z' }, meta: { conversationId: 7, message: Q } };
    const p = page({ tasks: [stopped] });
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([conv(7, 'Waves')]));
    while (await p.answer(/\/ai\/conversations\/7\/messages$/, json([msg(61, 'user', Q)]))) { /* every load */ }
    check('the stopped question has its card', !!p.button(/^Try again$/));
    await p.act(async () => { p.w.document.dispatchEvent(new p.w.Event('visibilitychange')); await settle(); });
    const answered = [msg(61, 'user', Q), msg(62, 'assistant', 'Two waves crossing that stay in place.')];
    while (await p.answer(/\/ai\/conversations\/7\/messages$/, json(answered))) { /* every load */ }
    check('…and once the log shows its answer, the card is gone', p.text().includes('stay in place') && !p.button(/^Try again$/));
    p.close();

    // Still unanswered after the same re-read: the card stays.
    const q = page({ tasks: [{ ...stopped, id: 'tl' }] });
    await q.mount();
    await q.answer(/\/ai\/conversations$/, json([conv(7, 'Waves')]));
    while (await q.answer(/\/ai\/conversations\/7\/messages$/, json([msg(61, 'user', Q)]))) { /* every load */ }
    await q.act(async () => { q.w.document.dispatchEvent(new q.w.Event('visibilitychange')); await settle(); });
    while (await q.answer(/\/ai\/conversations\/7\/messages$/, json([msg(61, 'user', Q)]))) { /* every load */ }
    check('a question still unanswered after a re-read keeps its card', !!q.button(/^Try again$/));
    q.close();
}

section('a question asked again from a stale panel shows what the server stored');
{
    // The panel still shows the question unanswered; another device answered it meanwhile,
    // so the server stores this send as a new question (runChatTurn). The log is read again
    // once the turn ends, and the new question and both answers are on screen.
    const Q = 'why is the sky blue?';
    const p = page();
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([conv(7, 'Sky')]));
    await p.answer(/\/ai\/conversations\/7\/messages$/, json([msg(71, 'user', Q)]));
    await p.type(Q);
    const s = p.stream();
    await p.answer(/\/ai\/assistant\/stream$/, s.response);
    await s.frame({ taskId: 'tq-stale' });
    await s.frame({ conversationId: 7 });
    await s.frame({ chunk: 'Short waves scatter more.' });
    await s.frame({ done: true, content: 'Short waves scatter more.', assistantMessageId: 74 });
    const stored = [msg(71, 'user', Q), msg(72, 'assistant', 'Rayleigh scattering, from the other device.'), msg(73, 'user', Q), msg(74, 'assistant', 'Short waves scatter more.')];
    const reread = await p.answer(/\/ai\/conversations\/7\/messages$/, json(stored));
    check('the conversation is read again after the turn', reread);
    const count = p.text().split(Q).length - 1;
    check('…and shows the other device\'s answer and the question stored again', p.text().includes('from the other device') && count === 2, `${count} times`);
    p.close();
}

section('a resize drag ends on pointercancel');
{
    const p = page();
    await p.mount();
    const grip = p.w.document.querySelector('[role="separator"]');
    await p.fire(grip, 'pointerdown', { clientX: 500 });
    await p.fire(p.w, 'pointermove', { clientX: 480 });
    const during = p.resizes.length;
    await p.fire(p.w, 'pointercancel', { clientX: 480 });
    await p.fire(p.w, 'pointermove', { clientX: 300 });
    check('the drag resizes while it lasts', during === 1, `${during} resizes`);
    check('after a cancel, moving the pointer resizes nothing', p.resizes.length === during, `${p.resizes.length - during} more`);
    p.close();
}

section('a file dropped during a turn is attached');
{
    const p = page();
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([]));
    await p.type('a long question');
    // The stream is never answered: the turn is still running.
    const aside = p.w.document.querySelector('aside');
    const file = new p.w.File(['some notes'], 'lecture-notes.txt', { type: 'text/plain' });
    const dataTransfer = { types: ['Files'], files: [file], dropEffect: 'none' };
    await p.fire(aside, 'dragenter', { dataTransfer });
    check('the panel says a drop attaches', p.text().includes('Drop to attach'));
    await p.fire(aside, 'drop', { dataTransfer });
    check('the dropped file is in the composer', p.text().includes('lecture-notes.txt'));
    p.close();
}

section('a refused question stays in the log, and Try again sends it again without touching the composer');
{
    const p = page();
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([conv(7, 'Colours')]));
    const before = [msg(41, 'user', 'hello'), msg(42, 'assistant', 'Hi there, colours it is.')];
    await p.answer(/\/ai\/conversations\/7\/messages$/, json(before));
    await p.type('what is a vector?');
    const s = p.stream();
    await p.answer(/\/ai\/assistant\/stream$/, s.response);
    // The server refuses the turn before a word: its error frame ends it.
    await s.frame({ error: 'The key was refused.' });
    check('the refused question stays in the log beside its card',
        p.text().includes('You said: what is a vector?') && !!p.button(/^Try again/), p.text().slice(-300));
    // Coming back to the app reads the history again: it has no row for the
    // refused turn, and another tab's turn has landed meanwhile.
    await p.act(async () => { p.w.document.dispatchEvent(new p.w.Event('visibilitychange')); await settle(); });
    const reread = await p.answer(/\/ai\/conversations\/7\/messages$/, json([...before, msg(43, 'user', 'and blue?'), msg(44, 'assistant', 'Blue works too.')]), { last: true });
    check('…and a history read after it keeps it there', reread && p.text().includes('Blue works too.') && p.text().includes('You said: what is a vector?'), `history read: ${reread}; ${p.text().slice(-300)}`);
    // A draft typed since, not sent.
    const ta = p.w.document.querySelector('textarea');
    await p.act(async () => {
        Object.getOwnPropertyDescriptor(p.w.HTMLTextAreaElement.prototype, 'value').set.call(ta, 'my next question');
        ta.dispatchEvent(new p.w.Event('input', { bubbles: true }));
        await settle();
    });
    await p.fire(p.button(/^Try again/), 'click');
    const resent = p.requests.filter(q => /\/ai\/assistant\/stream$/.test(q.url)).at(-1);
    const body = resent ? JSON.parse(resent.body) : {};
    check('Try again (a question sent with no files) sends that question again, with no files',
        p.requests.filter(q => /\/ai\/assistant\/stream$/.test(q.url)).length === 2
        && body.message === 'what is a vector?' && !(body.attachments?.length), JSON.stringify(body));
    check('…and the draft typed since stays in the composer', ta.value === 'my next question', `composer holds "${ta.value}"`);
    // The retry itself fails before the server takes it on (a 409): the
    // question came from its card, not the composer, so it stays in the log
    // with its own (empty) file list, and the draft is not touched.
    await p.answer(/\/ai\/assistant\/stream$/, json({ error: 'A turn is still running.' }, 409));
    check('a retry that fails on the way keeps its question in the log and its card',
        p.text().includes('You said: what is a vector?') && !!p.button(/^Try again/), p.text().slice(-300));
    check('…and leaves the draft in the composer', ta.value === 'my next question', `composer holds "${ta.value}"`);
    await p.fire(p.button(/^Try again/), 'click');
    const third = p.requests.filter(q => /\/ai\/assistant\/stream$/.test(q.url));
    const body3 = third.length === 3 ? JSON.parse(third[2].body) : {};
    check('…so Try again sends the question again, not the draft or its files',
        third.length === 3 && body3.message === 'what is a vector?' && !(body3.attachments?.length), `${third.length} sends; ${JSON.stringify(body3)}`);
    check('…and the draft is still there', ta.value === 'my next question', `composer holds "${ta.value}"`);
    p.close();
}

section('a pressed answer the server refuses leaves the log, so its buttons and Try again work');
{
    const p = page();
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([conv(8, 'Dutch')]));
    const offer = 'How much Dutch do you know?\n\n```choices\n- I am new to it\n- I know the basics\n```';
    await p.answer(/\/ai\/conversations\/8\/messages$/, json([msg(51, 'user', 'teach me Dutch'), msg(52, 'assistant', offer)]));
    const pick = () => p.button(/^I know the basics$/);
    check('the offer draws its buttons', !!pick() && !pick().disabled, p.text().slice(-300));
    await p.fire(pick(), 'click');
    const s = p.stream();
    await p.answer(/\/ai\/assistant\/stream$/, s.response);
    await s.frame({ error: 'The key was refused.' });
    check('the refused answer is not left in the log as if asked',
        !p.text().includes('You said: I know the basics') && !!p.button(/^Try again/), p.text().slice(-300));
    check('…and its button can be pressed again', !!pick() && !pick().disabled, pick() ? 'disabled' : 'no button');
    const ta = p.w.document.querySelector('textarea');
    await p.act(async () => {
        Object.getOwnPropertyDescriptor(p.w.HTMLTextAreaElement.prototype, 'value').set.call(ta, 'a draft of my own');
        ta.dispatchEvent(new p.w.Event('input', { bubbles: true }));
        await settle();
    });
    await p.fire(p.button(/^Try again/), 'click');
    const sends = p.requests.filter(q => /\/ai\/assistant\/stream$/.test(q.url));
    const body = sends.length === 2 ? JSON.parse(sends[1].body) : {};
    check('Try again sends the pressed answer again', sends.length === 2 && body.message === 'I know the basics', `${sends.length} sends; ${JSON.stringify(body)}`);
    check('…and the draft stays in the composer', ta.value === 'a draft of my own', `composer holds "${ta.value}"`);
    p.close();
}

section('with no model to answer, every way to send waits instead of failing after the press');
{
    const p = page();
    await p.mount();
    const answered = await p.answer(/\/ai\/status/, json({ provider: 'ollama', ollamaUrl: '', baseUrl: '', hasApiKey: false, connected: false, chatReady: false, model: '', enabled: true, available: false }));
    await p.answer(/\/ai\/conversations$/, json([]));
    check('the panel asks the status when it opens', answered, p.requests.map(q => q.url).join(' '));
    await p.type('what is a vector?');
    const ta = p.w.document.querySelector('textarea');
    const sends = () => p.requests.filter(q => /\/ai\/assistant\/stream$/.test(q.url)).length;
    check('Enter sends nothing and the question stays in the composer', sends() === 0 && ta.value === 'what is a vector?', `${sends()} sends; composer holds "${ta.value}"`);
    const send = p.button(/^Send$/);
    check('…and Send is greyed', !!send && send.disabled, send ? 'enabled' : 'no Send button');
    const chips = [...p.w.document.querySelectorAll('button')].filter(b => b.className.includes('rounded-full') && /\S/.test(b.textContent || ''));
    check('…and so is every starter question', chips.length > 0 && chips.every(b => b.disabled), chips.map(b => `${b.textContent}:${b.disabled}`).join(', '));
    // Over a greyed Send, the home page's "to start learning" reads as
    // unrelated to the question: the panel's title names the assistant.
    const titled = p.text();
    check('…and the notice over them says the assistant needs a model to answer, not the home page\'s "to start learning"',
        titled.includes('Connect an AI model so the assistant can answer') && !titled.includes('to start learning'),
        titled.slice(-400));
    check('…with the connect buttons under it', !!p.button(/^Connect OpenRouter/), titled.slice(-400));
    // A model connected in another tab: coming back asks again, and Send
    // works without waiting for the minute's poll.
    await p.act(async () => { p.w.document.dispatchEvent(new p.w.Event('visibilitychange')); await settle(); });
    const reasked = await p.answer(/\/ai\/status/, json({ provider: 'openai', ollamaUrl: '', baseUrl: 'http://127.0.0.1:9/v1', hasApiKey: false, connected: true, chatReady: true, model: 'm', enabled: true, available: true }));
    check('coming back to the page asks the status again', reasked, p.requests.map(q => q.url).join(' '));
    const again = p.button(/^Send$/);
    check('…and with a model now, Send is live again', !!again && !again.disabled, again ? 'disabled' : 'no Send button');
    await p.fire(again, 'click');
    check('…and sends the question that waited', p.requests.some(q => /\/ai\/assistant\/stream$/.test(q.url) && JSON.parse(q.body).message === 'what is a vector?'),
        p.requests.map(q => q.url).join(' '));
    p.close();
}

section('the assistant\'s own title is for nothing connected only: AI turned off keeps its own words');
{
    const p = page();
    await p.mount();
    await p.answer(/\/ai\/status/, json({ provider: 'ollama', ollamaUrl: '', baseUrl: '', hasApiKey: false, connected: false, chatReady: false, model: '', enabled: false, available: false }));
    await p.answer(/\/ai\/conversations$/, json([]));
    const off = p.text();
    check('with AI turned off, the notice says so and does not ask to connect a model',
        off.includes('AI features are turned off') && !off.includes('so the assistant can answer'), off.slice(-400));
    p.close();
}

section('a no-model refusal offers Try again while the chat job has a model of its own, the connect buttons while it has none');
{
    const p = page();
    await p.mount();
    const base = { provider: 'ollama', ollamaUrl: '', baseUrl: '', hasApiKey: false, connected: false, model: '', enabled: true, available: false };
    await p.answer(/\/ai\/status/, json({ ...base, chatReady: true }));
    await p.answer(/\/ai\/conversations$/, json([]));
    await p.type('what is a vector?');
    const s = p.stream();
    await p.answer(/\/ai\/assistant\/stream$/, s.response);
    await s.frame({ error: 'No AI model is connected. Connect one in Settings → AI & Models.', failure: { noModel: true } });
    check('with the chat job ready, the card offers Try again and no connect buttons',
        !!p.button(/^Try again/) && !p.button(/^Connect /), p.text().slice(-300));
    await p.act(async () => { p.w.document.dispatchEvent(new p.w.Event('visibilitychange')); await settle(); });
    await p.answer(/\/ai\/status/, json({ ...base, chatReady: false }), { last: true });
    check('…and with no model on its list either, the connect buttons take Try again\'s place',
        !p.button(/^Try again/) && !!p.button(/^Connect /), p.text().slice(-300));
    p.close();
}

section('a message sent while the computer cannot be reached goes back to the box, with no card after it');
{
    // The connection line says why, and Send and the suggestions are greyed until
    // the computer answers, as every control that needs it is: a card under the
    // log saying the same again is a failure after the press.
    const p = page();
    await p.mount();
    await p.answer(/\/ai\/status/, json({ provider: 'ollama', ollamaUrl: '', baseUrl: '', hasApiKey: false, connected: true, chatReady: true, model: 'm', enabled: true, available: true }));
    await p.answer(/\/ai\/conversations$/, json([]));
    await p.type('what is a vector?');
    const refused = await p.refuse(/\/ai\/assistant\/stream$/);
    // The app asks whether the computer is there at all before it says it is not.
    for (let i = 0; i < 3 && await p.refuse(/\/api\/build/); i++) { /* every probe gets no answer */ }
    const ta = p.w.document.querySelector('textarea');
    check('the send got no answer', refused, p.requests.map(q => q.url).join(' '));
    check('…the question is back in the box', ta?.value === 'what is a vector?', `box holds "${ta?.value}"`);
    check('…and no card says it again under the log', !p.w.document.querySelector('[data-turn-error]'),
        p.w.document.querySelector('[data-turn-error]')?.textContent);
    const send = p.button(/^Send$/);
    check('…Send is greyed while the computer is away', !!send && send.disabled, send ? 'enabled' : 'no Send button');
    p.close();
}

section('a question handed to a panel that is already open waits in its box, unsent');
{
    // Search opens over a docked panel, so the panel's own opening is not the
    // only moment a question can arrive.
    const p = page();
    await p.mount();
    await p.answer(/\/ai\/status/, json({ provider: 'ollama', ollamaUrl: '', baseUrl: '', hasApiKey: false, connected: true, chatReady: true, model: 'm', enabled: true, available: true }));
    await p.answer(/\/ai\/conversations$/, json([]));
    const box = () => p.w.document.querySelector('textarea');
    const hand = (text) => p.act(async () => { p.useStore.getState().openAssistant(text); await settle(); });
    const sends = () => p.requests.filter(q => /\/ai\/assistant\/stream$/.test(q.url)).length;
    const key = (props) => p.act(async () => { box().dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...props })); await settle(); });
    await hand('where is the text size?');
    check('the question is in the box', box().value === 'where is the text size?', box().value);
    await hand('how do I export?');
    check('a second one takes the place of the first, which the learner never touched', box().value === 'how do I export?', box().value);
    // The Enter that chose the offer, still held down when the box takes focus.
    await key({ repeat: true });
    check('a held Enter sends nothing', sends() === 0);
    await p.act(async () => {
        Object.getOwnPropertyDescriptor(p.w.HTMLTextAreaElement.prototype, 'value').set.call(box(), 'my half-written message');
        box().dispatchEvent(new p.w.Event('input', { bubbles: true }));
        await settle();
    });
    await hand('where is the text size?');
    check('what the learner was writing stays, above the question', box().value === 'my half-written message\n\nwhere is the text size?', JSON.stringify(box().value));
    await hand('how do I export?');
    check('…and a second question takes the place of the first under it', box().value === 'my half-written message\n\nhow do I export?', JSON.stringify(box().value));
    check('nothing was sent', sends() === 0);
    // Safari ends the composition before the Enter that confirmed it.
    await key({ keyCode: 229 });
    check('the Enter that confirms an IME conversion sends nothing', sends() === 0);
    await key({});
    check('a pressed Enter sends it', sends() === 1);
    // It comes back to the box when the computer cannot be reached. Sent once, it is the learner's.
    await p.refuse(/\/ai\/assistant\/stream$/);
    for (let i = 0; i < 3 && await p.refuse(/\/api\/build/); i++) { /* every probe gets no answer */ }
    const back = box().value;
    await hand('where is the text size?');
    check('a question that was sent and came back is kept', back.endsWith('how do I export?') && box().value === `${back}\n\nwhere is the text size?`, JSON.stringify([back, box().value]));
    p.close();
}

section('a question the learner asked in search goes out by itself, once, when it can');
{
    const ready = { provider: 'ollama', ollamaUrl: '', baseUrl: '', hasApiKey: false, connected: true, chatReady: true, model: 'm', enabled: true, available: true };
    const Q = 'where do I turn off sounds';
    const start = async () => {
        const p = page();
        const box = () => p.w.document.querySelector('textarea');
        return {
            p, box,
            hand: (text = Q) => p.act(async () => { p.useStore.getState().openAssistant(text, { send: true }); await settle(); }),
            type: (text) => p.act(async () => {
                Object.getOwnPropertyDescriptor(p.w.HTMLTextAreaElement.prototype, 'value').set.call(box(), text);
                box().dispatchEvent(new p.w.Event('input', { bubbles: true }));
                await settle();
            }),
            status: (over = {}) => p.answer(/\/ai\/status/, json({ ...ready, ...over })),
            list: () => p.answer(/\/ai\/conversations$/, json([])),
            sends: () => p.requests.filter(q => /\/ai\/assistant\/stream$/.test(q.url)).length,
        };
    };
    {
        const s = await start();
        await s.p.mount();
        await s.hand();
        check('it waits in the box while the panel is still finding its conversation and model', s.sends() === 0 && s.box().value === Q, `${s.sends()} ${s.box().value}`);
        await s.status();
        check('…still, with only the model known', s.sends() === 0);
        await s.list();
        check('…then it is sent once, and the box is empty', s.sends() === 1 && s.box().value === '', `${s.sends()} "${s.box().value}"`);
        await s.hand('and the music?');
        check('one asked while the answer is running waits in the box', s.sends() === 1 && s.box().value === 'and the music?', `${s.sends()} "${s.box().value}"`);
        s.p.close();
    }
    {
        const s = await start();
        await s.p.mount(); await s.status({ chatReady: false }); await s.list();
        await s.hand();
        check('with no model it stays in the box', s.sends() === 0 && s.box().value === Q);
        await s.p.act(async () => { s.p.w.document.dispatchEvent(new s.p.w.Event('visibilitychange')); await settle(); });
        await s.status();
        check('…and does not leave by itself when one connects later', s.sends() === 0 && s.box().value === Q);
        s.p.close();
    }
    {
        const s = await start();
        await s.p.mount(); await s.status(); await s.list();
        await s.type('my half-written message');
        await s.hand();
        check('a half-written message is never sent with it', s.sends() === 0 && s.box().value === `my half-written message\n\n${Q}`, `${s.sends()} ${JSON.stringify(s.box().value)}`);
        s.p.close();
    }
    {
        const s = await start();
        await s.p.mount(); await s.status();
        await s.hand();
        await s.type(`${Q} at night`);
        await s.list();
        check('one edited before it left is the learner\'s to send', s.sends() === 0 && s.box().value === `${Q} at night`, `${s.sends()} ${s.box().value}`);
        s.p.close();
    }
    {
        // Closed with a model connected, reopened by the question after it went away.
        const s = await start();
        await s.p.mount(); await s.status(); await s.list();
        await s.p.show(false);
        await s.hand();
        await s.p.show(true);
        check('a reopened panel asks again whether a model answers before it sends', s.sends() === 0 && s.box().value === Q);
        await s.status({ chatReady: false });
        check('…and holds the question when none does', s.sends() === 0 && s.box().value === Q);
        s.p.close();
    }
    {
        const s = await start();
        await s.p.mount(); await s.list();
        await s.hand();
        await s.p.refuse(/\/ai\/status/);
        check('a failed check sends nothing', s.sends() === 0 && s.box().value === Q);
        s.p.close();
    }
    {
        // The name a failed check leaves in the header is not a model that answers.
        const s = await start();
        const again = () => s.p.act(async () => { s.p.w.document.dispatchEvent(new s.p.w.Event('visibilitychange')); await settle(); });
        await s.p.mount(); await s.status(); await s.list();
        await again();
        await s.hand();
        check('a check still running holds it, though a model was named before', s.sends() === 0 && s.box().value === Q);
        await s.p.refuse(/\/ai\/status/);
        check('…and when that check fails it stays in the box', s.sends() === 0 && s.box().value === Q);
        s.p.close();
    }
    {
        const s = await start();
        await s.p.mount(); await s.status(); await s.list();
        await s.p.act(async () => { s.p.w.document.dispatchEvent(new s.p.w.Event('visibilitychange')); await settle(); });
        await s.p.refuse(/\/ai\/status/);
        await s.hand();
        check('one asked after a failed check stays in the box too', s.sends() === 0 && s.box().value === Q);
        s.p.close();
    }
    {
        const s = await start();
        await s.p.mount(); await s.list();
        await s.hand();
        await s.p.show(false); await s.p.show(true);
        while (await s.status()) { /* every check answers */ }
        check('closing the panel while it waits keeps it unsent', s.sends() === 0 && s.box().value === Q);
        s.p.close();
    }
    {
        const s = await start();
        await s.p.mount(); await s.list();
        await s.hand();
        const file = new s.p.w.File(['some notes'], 'notes.txt', { type: 'text/plain' });
        await s.p.fire(s.p.w.document.querySelector('aside'), 'drop', { dataTransfer: { types: ['Files'], files: [file], items: [], getData: () => '' } });
        check('(the file is in the composer)', s.p.text().includes('notes.txt'));
        await s.status();
        check('a file added while it waits is not sent with it', s.sends() === 0 && s.box().value === Q);
        s.p.close();
    }
    {
        // Another device's turn, which this panel has not started following yet.
        const s = await start();
        await s.p.mount(); await s.list(); await s.status();
        await s.p.act(async () => {
            s.p.useStore.setState({ aiTasks: [{ id: 't9', kind: 'today_chat', status: 'running', meta: { conversationId: 7 } }] });
            s.p.useStore.getState().openAssistant(Q, { send: true });
            await settle();
        });
        check('an answer running elsewhere holds it too', s.sends() === 0 && s.box().value === Q);
        s.p.close();
    }
    {
        const s = await start();
        await s.p.mount(); await s.p.answer(/\/ai\/conversations$/, json([conv(7, 'Colours')])); await s.p.answer(/conversations\/7\/messages$/, json([msg(41, 'user', 'a'), msg(42, 'assistant', 'b')]));
        await s.hand();
        await s.p.act(async () => { s.p.button(/^New (chat|conversation)/)?.click(); await settle(); });
        await s.status();
        check('another conversation opened while it waits does not get it', s.sends() === 0, `${s.sends()}`);
        s.p.close();
    }
    {
        const s = await start();
        const list = [conv(7, 'Colours'), conv(8, 'Waves')];
        await s.p.mount(); await s.p.answer(/\/ai\/conversations$/, json(list)); await s.p.answer(/conversations\/7\/messages$/, json([msg(41, 'user', 'a'), msg(42, 'assistant', 'b')]));
        await s.hand();
        await s.p.fire(s.p.button(/^Conversations$/), 'click');
        await s.p.answer(/\/ai\/conversations$/, json(list));
        await s.p.fire(s.p.button(/Waves/), 'click');
        await s.p.answer(/conversations\/8\/messages$/, json([msg(51, 'user', 'c'), msg(52, 'assistant', 'the tide')]));
        check('(the other conversation is on screen)', s.p.text().includes('the tide'));
        await s.status();
        check('nor does one picked from the list', s.sends() === 0, `${s.sends()}`);
        s.p.close();
    }
    {
        const s = await start();
        const list = [conv(7, 'Colours'), conv(8, 'Broken one')];
        await s.p.mount(); await s.status(); await s.p.answer(/\/ai\/conversations$/, json(list)); await s.p.answer(/conversations\/7\/messages$/, json([msg(41, 'user', 'a'), msg(42, 'assistant', 'b')]));
        await s.p.fire(s.p.button(/^Conversations$/), 'click');
        await s.p.answer(/\/ai\/conversations$/, json(list));
        await s.p.fire(s.p.button(/Broken one/), 'click');
        await s.hand();
        await s.p.answer(/conversations\/8\/messages$/, json({ error: 'database is locked' }, 500));
        check('one asked of a conversation that fails to open does not go to the one before', s.sends() === 0 && s.box().value === Q, `${s.sends()} "${s.box().value}"`);
        s.p.close();
    }
    {
        // The newest conversation cannot be read; what makes the panel good again.
        const broken = () => json({ error: 'database is locked' }, 500);
        const good = () => json([msg(41, 'user', 'a'), msg(42, 'assistant', 'the tide')]);
        const list = () => json([conv(7, 'Colours'), conv(8, 'Waves')]);
        const unread = async () => {
            const s = await start();
            await s.p.mount(); await s.status(); await s.p.answer(/\/ai\/conversations$/, list); await s.p.answer(/conversations\/7\/messages$/, broken);
            s.pick = async (title) => { await s.p.fire(s.p.button(/^Conversations$/), 'click'); await s.p.answer(/\/ai\/conversations$/, list); await s.p.fire(s.p.button(title), 'click'); };
            return s;
        };
        {
            const s = await unread();
            await s.pick(/Colours/);
            await s.p.answer(/conversations\/7\/messages$/, good);
            check('a conversation that could not be read is read again when picked', s.p.text().includes('the tide'));
            await s.hand();
            check('…and takes the question then', s.sends() === 1, `${s.sends()}`);
            s.p.close();
        }
        {
            const s = await unread();
            await s.p.type('typed by hand');
            const turn = s.p.stream();
            await s.p.answer(/\/ai\/assistant\/stream$/, turn.response);
            await turn.frame({ conversationId: 7 });
            await turn.frame({ chunk: 'An answer.' });
            await turn.frame({ done: true, content: 'An answer.', assistantMessageId: 60 });
            while (await s.status()) { /* the check after a turn */ }
            await s.hand();
            check('a message typed by hand and answered makes room for the next question', s.sends() === 2, `${s.sends()}`);
            s.p.close();
        }
        {
            const s = await unread();
            await s.pick(/Waves/);
            await s.p.answer(/conversations\/8\/messages$/, broken);
            await s.hand();
            check('a second one that fails leaves it unread', s.sends() === 0 && s.box().value === Q, `${s.sends()}`);
            s.p.close();
        }
        {
            // The first read ends while the picked conversation is still on its way.
            const s = await start();
            await s.p.mount(); await s.status(); await s.p.answer(/\/ai\/conversations$/, list);
            await s.p.fire(s.p.button(/^Conversations$/), 'click'); await s.p.answer(/\/ai\/conversations$/, list); await s.p.fire(s.p.button(/Waves/), 'click');
            await s.p.answer(/conversations\/7\/messages$/, good);
            await s.hand();
            check('a picked conversation still on its way gets nothing', s.sends() === 0 && s.box().value === Q, `${s.sends()}`);
            await s.p.answer(/conversations\/8\/messages$/, good);
            await s.hand();
            check('…and takes the question once it is read', s.sends() === 1, `${s.sends()}`);
            s.p.close();
        }
        {
            // Picked twice: the second read answers, then the first one fails.
            const s = await start();
            await s.p.mount(); await s.status(); await s.p.answer(/\/ai\/conversations$/, list); await s.p.answer(/conversations\/7\/messages$/, json([]));
            for (let i = 0; i < 2; i++) { await s.p.fire(s.p.button(/^Conversations$/), 'click'); await s.p.answer(/\/ai\/conversations$/, list); await s.p.fire(s.p.button(/Waves/), 'click'); }
            await s.p.answer(/conversations\/8\/messages$/, good, { last: true });
            await s.p.answer(/conversations\/8\/messages$/, broken);
            check('one picked twice stays on screen when only the first read fails', s.p.text().includes('the tide'));
            s.p.close();
        }
        {
            // Picked, left, picked again: the first pick's read fails while the last one is on its way.
            const s = await start();
            await s.p.mount(); await s.status(); await s.p.answer(/\/ai\/conversations$/, list); await s.p.answer(/conversations\/7\/messages$/, json([]));
            for (const title of [/Waves/, /Colours/, /Waves/]) { await s.p.fire(s.p.button(/^Conversations$/), 'click'); await s.p.answer(/\/ai\/conversations$/, list); await s.p.fire(s.p.button(title), 'click'); }
            await s.p.answer(/conversations\/8\/messages$/, broken);
            await s.p.answer(/conversations\/8\/messages$/, good);
            check('the last pick opens when an older pick of the same one fails', s.p.text().includes('the tide'));
            s.p.close();
        }
        {
            // A refused key: the question stays in the log of a conversation still not read.
            const s = await unread();
            await s.p.type('typed by hand');
            const turn = s.p.stream();
            await s.p.answer(/\/ai\/assistant\/stream$/, turn.response);
            await turn.frame({ conversationId: 7 });
            await turn.frame({ error: 'The key was refused.' });
            while (await s.status()) { /* the check after a turn */ }
            await s.hand();
            check('a message that failed leaves the conversation unread', s.sends() === 1 && s.box().value === Q, `${s.sends()} "${s.box().value}"`);
            s.p.close();
        }
        {
            // Written to while its read was on its way: the late failure takes nothing away.
            const s = await start();
            await s.p.mount(); await s.status(); await s.p.answer(/\/ai\/conversations$/, list); await s.p.answer(/conversations\/7\/messages$/, json([]));
            await s.p.fire(s.p.button(/^Conversations$/), 'click'); await s.p.answer(/\/ai\/conversations$/, list); await s.p.fire(s.p.button(/Waves/), 'click');
            await s.p.type('typed by hand');
            const turn = s.p.stream();
            await s.p.answer(/\/ai\/assistant\/stream$/, turn.response);
            await turn.frame({ conversationId: 8 });
            await turn.frame({ error: 'The key was refused.' });
            await s.p.answer(/conversations\/8\/messages$/, broken);
            check('a refused question stays when the read it overtook fails', s.p.text().includes('typed by hand'));
            s.p.close();
        }
        {
            // The list never answers, but a conversation was picked and read.
            const s = await start();
            await s.p.mount(); await s.status(); await s.p.answer(/\/ai\/conversations$/, broken);
            await s.p.fire(s.p.button(/^Conversations$/), 'click'); await s.p.answer(/\/ai\/conversations$/, list); await s.p.fire(s.p.button(/Waves/), 'click');
            await s.p.answer(/conversations\/8\/messages$/, good);
            await s.p.show(false); await s.p.show(true);
            await s.p.answer(/\/ai\/conversations$/, broken);
            while (await s.status()) { /* every check answers */ }
            await s.hand();
            check('a conversation on screen takes the question though the list fails again', s.sends() === 1, `${s.sends()} "${s.box().value}"`);
            s.p.close();
        }
        {
            // The conversation it was asked of is deleted while it waits.
            const s = await start();
            await s.p.mount(); await s.p.answer(/\/ai\/conversations$/, list); await s.p.answer(/conversations\/7\/messages$/, good);
            await s.hand();
            await s.p.fire(s.p.button(/^Conversations$/), 'click'); await s.p.answer(/\/ai\/conversations$/, list);
            await s.p.fire(s.p.button(/^Delete conversation .Colours/), 'click');
            await s.p.fire(s.p.button(/^Delete conversation .Colours/), 'click');
            await s.status();
            const early = s.sends();
            const gone = await s.p.answer(/conversations\/7$/, json({ ok: true }), { method: 'DELETE' });
            check('a deleted conversation takes the waiting question with it, unsent', gone && early === 0 && s.sends() === 0, `deleted ${gone}, ${early} then ${s.sends()} sent`);
            s.p.close();
        }
        {
            // Neither the list nor the pick could be read: the panel shows a new chat, and is one.
            const s = await start();
            await s.p.mount(); await s.status(); await s.p.answer(/\/ai\/conversations$/, broken);
            await s.p.fire(s.p.button(/^Conversations$/), 'click'); await s.p.answer(/\/ai\/conversations$/, list); await s.p.fire(s.p.button(/Waves/), 'click');
            await s.p.answer(/conversations\/8\/messages$/, broken);
            await s.p.show(false); await s.p.show(true);
            await s.p.answer(/\/ai\/conversations$/, list);
            while (await s.status()) { /* every check answers */ }
            await s.hand();
            check('the new chat left by a pick that failed takes the question', s.sends() === 1, `${s.sends()} "${s.box().value}"`);
            s.p.close();
        }
        {
            // The socket drops and the read after it fails too: nothing of the conversation was ever read.
            const s = await unread();
            await s.p.type('typed by hand');
            const turn = s.p.stream();
            await s.p.answer(/\/ai\/assistant\/stream$/, turn.response);
            await turn.frame({ taskId: 't1', conversationId: 7 });
            await turn.close();
            while (await s.p.answer(/conversations\/7\/messages$/, broken)) { /* every read fails */ }
            while (await s.status()) { /* the check after a turn */ }
            await s.hand();
            check('a dropped answer that cannot be read back leaves it unread', s.sends() === 1 && s.box().value === Q, `${s.sends()} "${s.box().value}"`);
            s.p.close();
        }
        {
            // The first read fails late, after another conversation was picked and read.
            const s = await start();
            await s.p.mount(); await s.status(); await s.p.answer(/\/ai\/conversations$/, list);
            await s.p.fire(s.p.button(/^Conversations$/), 'click'); await s.p.answer(/\/ai\/conversations$/, list); await s.p.fire(s.p.button(/Waves/), 'click');
            await s.p.answer(/conversations\/8\/messages$/, good);
            await s.p.answer(/conversations\/7\/messages$/, broken);
            await s.hand();
            check('a first read that fails after another was read holds nothing', s.sends() === 1, `${s.sends()}`);
            s.p.close();
        }
    }
    {
        // Another device deletes the conversation while it is on its way.
        const s = await start();
        await s.p.mount(); await s.status();
        await s.hand();
        await s.p.answer(/\/ai\/conversations$/, json([conv(7, 'Colours')]));
        await s.p.answer(/conversations\/7\/messages$/, json({ error: 'Conversation not found' }, 404));
        check('with the conversation it would join deleted it stays in the box', s.sends() === 0 && s.box().value === Q, `${s.sends()} "${s.box().value}"`);
        s.p.close();
    }
    {
        // The running answer ends before the panel knows whether a model can answer.
        const s = await start();
        const chat = (status) => s.p.act(async () => { s.p.useStore.setState({ aiTasks: [{ id: 't9', kind: 'today_chat', status, meta: { conversationId: 7 } }] }); await settle(); });
        await s.p.mount(); await s.p.answer(/\/ai\/conversations$/, json([conv(7, 'Colours')])); await s.p.answer(/conversations\/7\/messages$/, json([]));
        await chat('running');
        while (await s.p.answer(/conversations\/7\/messages$/, json([]))) { /* its question */ }
        const turn = s.p.stream();
        const followed = await s.p.answer(/\/tasks\/t9\/stream$/, turn.response);
        await s.hand();
        await chat('done');
        await turn.frame({ done: true });
        while (await s.p.answer(/conversations\/7\/messages$/, json([]))) { /* what the finished answer left */ }
        while (await s.status()) { /* the model is known only now */ }
        check('asked while an answer ran, it does not leave once that one ends', followed && s.sends() === 0 && s.box().value === Q, `${s.sends()} "${s.box().value}"`);
        s.p.close();
    }
    for (const [what, fail] of [
        ['the list of conversations', async (s) => { await s.p.answer(/\/ai\/conversations$/, json({ error: 'database is locked' }, 500)); }],
        ['the conversation it would join', async (s) => {
            await s.p.answer(/\/ai\/conversations$/, json([conv(7, 'Colours')]));
            await s.p.answer(/conversations\/7\/messages$/, json({ error: 'database is locked' }, 500));
        }],
    ]) {
        const s = await start();
        await s.p.mount(); await s.status();
        await s.hand();
        await fail(s);
        check(`with ${what} unread it stays in the box`, s.sends() === 0 && s.box().value === Q, `${s.sends()} "${s.box().value}"`);
        // From the list, where New chat is offered over an empty chat too.
        await s.p.fire(s.p.button(/^Conversations$/), 'click');
        await s.p.answer(/\/ai\/conversations$/, json([conv(7, 'Colours')]));
        await s.p.fire(s.p.button(/^New chat$/), 'click');
        await s.hand();
        check('…and a new chat, begun by hand, takes the next one', s.sends() === 1, `${s.sends()}`);
        s.p.close();
    }
}

section('reasoning still waiting to be drawn when the turn ends is kept');
{
    const p = page();
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([conv(7, 'Vectors')]));
    await p.answer(/\/ai\/conversations\/7\/messages$/, json([]));
    await p.type('what is a vector?');
    const s = p.stream();
    await p.answer(/\/ai\/assistant\/stream$/, s.response);
    await s.frame({ taskId: 't50' });
    await s.frame({ thinkingChunk: 'It has a size ' });
    await s.frame({ thinkingChunk: 'and a direction.' });
    await s.frame({ chunk: 'An arrow.' });
    await s.frame({ done: true, assistantMessageId: 91, content: 'An arrow.' });
    const header = p.button(/^Thinking/);
    check('the finished answer has its reasoning', !!header, p.text().slice(-300));
    if (header && !p.text().includes('It has a size and a direction.')) await p.fire(header, 'click');
    check('…the whole of it', p.text().includes('It has a size and a direction.'), p.text().slice(-300));
    p.close();
}

/** Holds what a panel waits for: its code is handed over once the faces are here. */
function heldFonts(p) {
    let release;
    const held = new Promise(r => { release = r; });
    Object.defineProperty(p.w.document, 'fonts', { value: { load: () => held }, configurable: true });
    return async () => { await p.act(async () => { release([]); await settle(); }); };
}
if (!BASE) {
    section('the assistant over a page, opened before its code is here');
    const p = page();
    const arrive = heldFonts(p);
    const opener = p.w.document.createElement('button');
    p.w.document.body.appendChild(opener);
    opener.focus();
    let closed = 0;
    const props = { open: true, onClose: () => { closed++; }, docked: false, width: 420, onResize: () => { } };
    const o = p.mountOverlay('AssistantDrawer', props);
    await p.act(async () => { await settle(); });
    const dialog = () => p.w.document.querySelector('[role="dialog"]');
    check('its place is a dialog that waits', !!dialog()?.querySelector('[aria-busy="true"]') && !p.w.document.querySelector('textarea'));
    check('…with focus in it', !!dialog()?.contains(p.w.document.activeElement));
    // The panel's own header, less its buttons: the name does not move when they come.
    const name = () => { const h = p.w.document.querySelector('aside header h2'); return h && [h.className, h.parentElement.className, h.parentElement.children.length, h.parentElement.previousElementSibling?.outerHTML.replace(/tm-cull-[a-z0-9_]+/g, '')].join('|'); };
    const waiting = name();
    await p.act(async () => { p.w.document.activeElement.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle(); });
    check('…and Escape closes it', closed === 1, `${closed} times`);
    await arrive();
    check('its code arrives: the panel is there', !!p.w.document.querySelector('textarea') && !p.w.document.querySelector('aside[aria-busy="true"]'));
    check('…with focus still in it', !!dialog()?.contains(p.w.document.activeElement));
    check('…under the same mark and name, in the same place', !!waiting && waiting === name(), `${waiting}\n${name()}`);
    o.draw({ ...props, open: false });
    await p.act(async () => { await settle(); });
    check('closed, focus is back on the button that opened it', p.w.document.activeElement === opener, p.w.document.activeElement?.outerHTML.slice(0, 80));
    o.close(); p.close();
}
if (!BASE) {
    section('a question asked before the assistant is here is neither lost nor sent late');
    const Q = 'why does ice float?';
    const store = (p, f) => p.act(async () => { f(p.useStore.getState()); await settle(); });
    for (const [what, meanwhile, sent] of [
        ['the assistant opened again meanwhile', (p) => store(p, s => s.openAssistant()), true],
        ['it was closed and opened again', async (p) => { await store(p, s => s.closeAssistant()); await store(p, s => s.openAssistant()); }, false],
        ['a mock exam began and ended', async (p) => { await store(p, s => s.setExamFocus(true)); await store(p, s => s.setExamFocus(false)); }, false],
    ]) {
        const p = page();
        const arrive = heldFonts(p);
        await store(p, s => s.openAssistant(Q, { send: true }));
        const o = p.mountOverlay('AssistantDrawer', { open: true, onClose: () => { }, docked: true, width: 420, onResize: () => { } });
        await p.act(async () => { await settle(); });
        const waited = !p.w.document.querySelector('textarea');
        await meanwhile(p);
        await arrive();
        await p.answer(/\/ai\/status/, json({ provider: 'ollama', ollamaUrl: '', baseUrl: '', hasApiKey: false, connected: true, chatReady: true, model: 'm', enabled: true, available: true }));
        await p.answer(/\/ai\/conversations$/, json([]));
        const sends = p.requests.filter(q => /\/ai\/assistant\/stream$/.test(q.url)).length;
        const box = p.w.document.querySelector('textarea')?.value;
        check(`${what}: ${sent ? 'it is sent, once' : 'it waits in the box'}`, waited && sends === (sent ? 1 : 0) && box === (sent ? '' : Q), `${waited} ${sends} "${box}"`);
        o.close(); p.close();
    }
}
if (!BASE) {
    section('a dialog pressed before its code is here says so and can be taken back');
    const p = page();
    const arrive = heldFonts(p);
    let closed = 0;
    const o = p.mountOverlay('AnkiImportModal', { open: true, onClose: () => { closed++; }, onImported: () => { } });
    await p.act(async () => { await settle(); });
    const dialog = p.w.document.querySelector('[role="dialog"]');
    const beside = () => dialog?.querySelector('[aria-hidden="true"]').click();
    beside();
    check('a second press on what opened it does not take it back', closed === 0, `${closed} times`);
    await p.act(async () => { await new Promise(r => setTimeout(r, 1100)); });
    beside();
    check('a press beside it later does', closed === 1, `${closed} times`);
    closed = 0;
    check('it says it is loading, with focus in it', /Loading/.test(dialog?.textContent ?? '') && !!dialog?.contains(p.w.document.activeElement));
    await p.act(async () => { p.w.document.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle(); });
    check('…and Escape takes the press back', closed === 1, `${closed} times`);
    o.close();
    await arrive();
    p.close();
}
if (!BASE) {
    section('a selection made before Explain is here is not lost');
    const p = page();
    const arrive = heldFonts(p);
    const o = p.mountOverlay('SelectionExplain', {});
    const text = p.w.document.createElement('p');
    text.textContent = 'A wave carries energy.';
    p.w.document.body.appendChild(text);
    const range = p.w.document.createRange();
    range.selectNodeContents(text);
    p.w.document.getSelection().addRange(range);
    await p.act(async () => { p.w.document.dispatchEvent(new p.w.Event('selectionchange')); await settle(); });
    let heard = 0;
    p.w.document.addEventListener('selectionchange', () => { heard++; });
    await arrive();
    check('its code arrives: it hears of the selection already made', heard === 1, `${heard} times`);
    o.close(); p.close();
}

section('the words a talk could not save');
{
    // The real panel, and the talk's control over the page beside it.
    const p = page();
    const { useTalk, mountTalk } = p.w.__gate;
    const copied = [];
    Object.defineProperty(p.w.navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { copied.push(text); } } });
    const set = (s) => p.act(async () => { useTalk.setState(s); await settle(); });
    const open = async (yes) => { await p.act(async () => { p.useStore.setState({ assistantOpen: yes }); await settle(); }); await p.show(yes); };
    const turn = (n, id, role, text) => ({ key: `k${n}`, n, id, role, text, talk: 't1', sure: true });
    const header = p.w.document.body.appendChild(p.w.document.createElement('div'));
    const line = () => inPanel(p, '[data-lost-words]');
    const panel = () => p.w.document.querySelector('#root [data-lost-words]');
    const notice = () => p.w.document.querySelector('#root [data-talk-notice]');
    const tick = () => notice()?.querySelector('.lucide-circle-check, .lucide-circle-check-big');
    const over = { why: '', liveMs: 90_000, usd: 0.1 };
    await p.mount();
    let root = null;
    await p.act(async () => { root = mountTalk(header); await settle(); });
    await open(true);

    const newChat = () => p.text().includes('Ask about your day') || p.text().includes('What should I do today?');
    await set({ over, lost: [] });
    check('a talk that left no words leaves the new chat as it was', newChat(), p.text());
    check('a talk that kept everything ends with its tick and no warning', !!tick() && !panel() && !line());
    const lost = [turn(2, null, 'user', 'Why green?'), turn(3, null, 'assistant', 'Chlorophyll.')];
    await set({ lost, turns: lost });
    const times = p.text().split('The last words could not be saved').length - 1;
    check('words lost: the open panel says so, once, and no tick stands beside it', times === 1 && !!panel() && !line() && !!notice() && !tick(), p.text());
    check('...and the words do not stand in a chat that calls itself new', !newChat(), p.text());
    await set({ lost: lost.map(x => ({ ...x, sure: false })) });
    check('...which it does not claim before the server has said so', p.text().includes('The last words may not have been saved') && !p.text().includes('could not be saved'), p.text());
    await set({ lost });
    await p.fire(notice().querySelector('[aria-label="Dismiss"]'), 'click');
    check('putting the cost away leaves the warning', !notice() && !!panel());
    await open(false);
    check('with it closed a screen reader hears of them, before anything is pressed', /last words could not be saved/.test(p.w.document.querySelector('[data-talk-said]').textContent) && /last words could not be saved/.test(control(p).getAttribute('aria-label')), control(p)?.outerHTML.slice(0, 300));
    check('with the assistant closed, its control says it', !!line());
    const copy = () => [...line().querySelectorAll('button')].find(b => /^Cop(y|ied)$/.test(b.textContent));
    check('...and which words', line().textContent.includes('Why green?'), line().textContent);
    await p.fire(copy(), 'click');
    check('its press says that it copied', copy()?.textContent === 'Copied', copy()?.textContent);
    check('...and all the words that were lost', copied[0] === 'You said: Why green?\n\nAssistant said: Chlorophyll.', JSON.stringify(copied));
    await set({ phase: 'live' });
    check('a talk that runs shows its control and says nothing of the words yet', !!control(p) && !line());
    const said = () => p.w.document.querySelector('[data-talk-said]')?.textContent;
    const goes = said();
    await set({ speaking: true });
    const talks = said();
    await set({ speaking: false, phase: 'paused', why: 'quiet' });
    check('...a screen reader is told that it goes on and that it paused, and never whose turn it is', goes === 'The talk goes on.' && talks === goes && said() === 'Paused: nobody spoke for 3 minutes', [goes, talks, said()].join(' / '));
    // A card review covers the page and the assistant, and makes the page inert.
    const cover = p.w.document.body.appendChild(p.w.document.createElement('div'));
    let review = null;
    await p.act(async () => { review = mountTalk(cover, p.w.__gate.Review); await settle(); });
    const region = p.w.document.querySelectorAll('[data-talk-said]');
    check('over a card review it is still told, by one region outside the inert page', region.length === 1 && region[0].parentElement === p.w.document.body && /nobody spoke/.test(said()), `${region.length}: ${said()}`);
    await p.act(async () => { p.useStore.setState({ assistantOpen: true }); await settle(); });
    check('...also with the assistant open under the review', /nobody spoke/.test(said()), said());
    await p.act(async () => { review.unmount(); await settle(); });
    check('...and not twice once the assistant is in sight again', said() === '', said());
    await p.act(async () => { p.useStore.setState({ assistantOpen: false }); await settle(); });
    await set({ phase: 'idle', problem: { kind: 'server', text: '', reason: 'key' } });
    await p.fire(line().querySelector('[aria-label="Dismiss"]'), 'click');
    await open(true);
    check('its Dismiss puts away the words and not the reason the talk ended', !line() && !panel() && notice()?.dataset.talkNotice === 'key', p.text());
    const box = { ...turn(5, null, 'assistant', ''), changes: 1 };
    await set({ problem: null, over, lost: [box], turns: [] });
    const only = panel()?.textContent ?? '';
    await set({ lost: [turn(4, null, 'user', 'Make a card.'), box] });
    const both = panel()?.textContent ?? '';
    check('a prepared change that could not be saved is said, with nothing to copy', /A change the tutor prepared could not be saved/.test(only) && !/last words|Copy/.test(only), only);
    await set({ lost: [{ ...box, sure: false, open: true }] });
    check('a change nobody can speak for any more may be lost, and where to look for it is said', /may not have been saved. If it is not in the conversation/.test(panel()?.textContent ?? '') && !/Copy/.test(panel()?.textContent ?? ''), panel()?.textContent);
    await set({ lost: [{ ...box, sure: false }] });
    check('...and one that may still be saved is not spoken of', !panel() && !!tick(), panel()?.textContent);
    await set({ lost: [turn(4, null, 'user', 'Make a card.'), box] });
    check('...and beside the words that were lost', /A change the tutor prepared could not be saved/.test(both) && /The last words could not be saved/.test(both) && /Make a card\./.test(both), both);
    await p.fire(panel().querySelector('[aria-label="Dismiss"]'), 'click');
    await set({ problem: null, over });
    check('...nor leaves them in the conversation, as if they were kept', !p.text().includes('Chlorophyll.'), p.text());
    await p.act(async () => { root.unmount(); }); p.close();
}

section('a change the tutor prepared, with the assistant closed');
{
    const p = page();
    const { useTalk, mountTalk } = p.w.__gate;
    const set = (s) => p.act(async () => { useTalk.setState(s); await settle(); });
    /** The answer 41 of conversation 7, with one change. */
    const B7 = [{ id: 41, in: 7, n: 1 }];
    // Everything fills the view until a test says where it stands.
    p.w.Element.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 300, height: 300, left: 0, right: 0, width: 0 });
    /** An answer at `rect`, its box with it: the row of small buttons under the box is `foot` lower. */
    const put = (row, rect, foot = 0) => {
        if (!row) return;
        row.getBoundingClientRect = () => { const r = rect(); return { ...r, bottom: r.bottom + foot, height: r.height + foot }; };
        const box = row.querySelector('[data-answer-foot]')?.previousElementSibling;
        if (box) box.getBoundingClientRect = rect;
    };
    const watched = new Map();
    p.w.ResizeObserver = class { constructor(f) { this.f = f; } observe(el) { watched.set(this, [...(watched.get(this) ?? []), el]); } unobserve() { } disconnect() { watched.delete(this); } };
    /** What is in view is looked at from the next frame. */
    const frame = () => p.act(async () => { await new Promise(r => setTimeout(r, 40)); await settle(); });
    const open = async (yes) => { await p.act(async () => { p.useStore.setState({ assistantOpen: yes }); await settle(); }); await p.show(yes); await frame(); };
    const header = p.w.document.body.appendChild(p.w.document.createElement('div'));
    const line = () => inPanel(p, '[data-talk-line="prepared"]');
    const press = (name) => [...line().querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === name);
    const said = () => p.w.document.querySelector('[data-talk-said]')?.textContent;
    const card = 'It is on your screen.\n\n```card\ntopic: 1:12\nfront: Where is ATP made?\nback: In the thylakoid.\n```';
    const read = async () => { for (let more = true; more;) more = await p.answer(/\/ai\/conversations\/7\/messages$/, json([msg(41, 'assistant', card)])) || await p.answer(/\/ai\/conversations\/9\/messages$/, json([msg(51, 'assistant', 'A wave carries energy.')])); await frame(); };
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([conv(9, 'Waves'), conv(7, 'Leaves')]));
    await read();
    let root = null;
    await p.act(async () => { root = mountTalk(header); await settle(); });
    await open(false);
    check('with no talk a screen reader hears nothing', said() === '', said());
    // Open, the box in view at once: seen by the eye, so a screen reader is told once.
    await open(true);
    await set({ phase: 'live', conversationId: 7, begun: 1, prepared: B7, kept: 1 });
    await read();
    await frame(); await frame();
    const once = p.w.document.querySelector('[data-talk-said]').firstElementChild;
    await set({ prepared: [{ id: 42, in: 7, n: 1 }] });
    const anew = p.w.document.querySelector('[data-talk-said]').firstElementChild;
    check('the next one right after it is told anew, in the same words', !!anew && anew !== once && /Nothing changes until/.test(anew.textContent), anew?.outerHTML);
    await set({ prepared: [] });
    check('...and once: the words stand while it is seen', p.w.document.querySelector('[data-talk-said]').firstElementChild === anew);
    check('a change seen at once is still told to a screen reader', useTalk.getState().prepared.length === 0 && /Nothing changes until you confirm it/.test(said()), `${useTalk.getState().prepared.length}: ${said()}`);
    await open(false);
    check('...and not again once the assistant closes', !/Nothing changes until/.test(said()), said());
    await set({ phase: 'live', conversationId: 7, begun: 1, prepared: B7, kept: 1 });
    check('it is said while the talk goes on, and that nothing changes by itself', /Nothing changes until you confirm it/.test(line()?.textContent ?? ''), line()?.textContent);
    check('...and to a screen reader', /Nothing changes until you confirm it/.test(said()), said());
    await set({ prepared: [{ id: 41, in: 7, n: 2 }] });
    check('more than one is counted', /: 2\. Nothing changes until you confirm them/.test(line()?.textContent ?? ''), line()?.textContent);
    await set({ prepared: B7 });
    await set({ phase: 'paused', why: 'quiet' });
    check('a talk that paused by itself is said beside it', /nobody spoke/.test(line()?.parentElement.textContent ?? ''), line()?.parentElement.textContent);
    check('a screen reader also hears that the talk paused meanwhile', /Nothing changes until/.test(said()) && /nobody spoke/.test(said()), said());
    await set({ phase: 'live', why: '' });
    // A card review lies over the assistant too: opening it would show nothing.
    const cover = p.w.document.body.appendChild(p.w.document.createElement('div'));
    let review = null;
    await p.act(async () => { review = mountTalk(cover, p.w.__gate.Review); await settle(); });
    check('over a card review it is said without a press that would show nothing', !!line() && !press('Show') && !!press('Dismiss'), line()?.textContent);
    await open(true); await read();
    check('...and an assistant open under the review has not shown it', !!line() && useTalk.getState().prepared.length === 1);
    await p.act(async () => { review.unmount(); await settle(); });
    await frame();
    check('seen in the open assistant, it is not said any more', !line() && useTalk.getState().prepared.length === 0 && p.text().includes('It is on your screen.'), p.text().slice(-300));

    // The talk is over, and the reader is in another conversation when the line is pressed.
    await set({ phase: 'idle', over: null, turns: [] });
    await p.fire(p.button(/^Conversations$/), 'click');
    await p.answer(/\/ai\/conversations$/, json([conv(9, 'Waves'), conv(7, 'Leaves')]));
    await p.fire(p.button(/Waves/), 'click');
    await read();
    await set({ prepared: B7 });
    check('another conversation on screen is not the one that holds it', useTalk.getState().prepared.length === 1 && p.text().includes('A wave carries energy.'), p.text().slice(-300));
    await open(false);
    await p.fire(press('Show'), 'click');
    await p.show(true); await read();
    check('Show opens the conversation that holds it', p.useStore.getState().assistantOpen && p.text().includes('It is on your screen.') && useTalk.getState().prepared.length === 0, p.text().slice(-300));

    // The box grows while its change is checked: the button under it stays in sight, until the reader takes over.
    let log = null, height = 900;
    /** The panel's log, a new one each time it opens. */
    const findLog = () => { log = p.w.document.querySelector('#root [role="log"]'); Object.defineProperty(log, 'scrollHeight', { configurable: true, get: () => height }); };
    findLog();
    const grow = (to) => p.act(async () => { height = to; for (const [one, els] of [...watched]) if (els.some(el => log.contains(el))) one.f([]); await settle(); });
    await grow(1000);
    check('the box is kept whole in sight while it grows', log.scrollTop === 1000, log.scrollTop);
    await p.act(async () => { log.dispatchEvent(new p.w.Event('pointerdown', { bubbles: true })); await settle(); });
    await grow(1300);
    check('...and nothing moves once the reader has touched the log', log.scrollTop === 1000, log.scrollTop);

    // Left and opened again: it was seen, so nothing holds the log at its end any more.
    await open(false);
    await set({ prepared: B7 });
    await open(true); await read(); findLog();
    await grow(1500);
    const held = log.scrollTop;
    await open(false); await open(true); await read(); findLog();
    log.scrollTop = 200;
    await grow(1700);
    check('opened again later, the log stays where the reader is', held === 1500 && log.scrollTop === 200, [held, log.scrollTop]);

    // Words after the box (a spoken yes, the tutor's answer) push it up the log: the press brings the box itself, not the log's end.
    const placed = async (boxTop, boxHeight) => {
        await open(false);
        await set({ prepared: B7 });
        await p.fire(press('Show'), 'click');
        await open(true); await read(); findLog();
        Object.defineProperty(log, 'clientHeight', { configurable: true, value: 300 });
        log.getBoundingClientRect = () => ({ top: 50, bottom: 350, height: 300 });
        const box = log.querySelector('[data-message-id="41"]');
        put(box, () => ({ top: 50 + boxTop - log.scrollTop, bottom: 50 + boxTop - log.scrollTop + boxHeight, height: boxHeight }));
        await grow(2000);
        return log.scrollTop;
    };
    const tops = [await placed(1500, 200), await placed(1500, 700), await placed(1900, 100)];
    check('...and one at the very end stands there whole', tops[2] === 1900, tops);
    check('Show brings the whole box into view, not the words after it', tops[0] === 1500, tops);
    check('...the foot of one taller than the view, where its button is', tops[1] === 1900, tops);
    check('...which stays there while the talk goes on, and is let go at a touch', await (async () => {
        await placed(1500, 200); await grow(2600); const kept = log.scrollTop === 1500;
        await p.act(async () => { log.dispatchEvent(new p.w.Event('wheel', { bubbles: true })); await settle(); });
        log.scrollTop = 900; await grow(2700);
        return kept && log.scrollTop === 900;
    })(), log.scrollTop);
    // The window made narrower or wider rebuilds the log: a reader who left the box is not taken back to it.
    await placed(1500, 200);
    await p.act(async () => { log.dispatchEvent(new p.w.Event('wheel', { bubbles: true })); log.scrollTop = 900; log.dispatchEvent(new p.w.Event('scroll', { bubbles: true })); await settle(); });
    await p.show(true, false); findLog();
    const undocked = log.scrollTop;
    await p.show(true, true); findLog();
    check('...nor is it held again when the panel is docked or let loose', undocked === 900 && log.scrollTop === 900, [undocked, log.scrollTop]);
    await placed(1500, 200);
    // Words run on under the box, so the button that goes on to them is there.
    const under = log.firstElementChild.lastElementChild;
    under.getBoundingClientRect = () => ({ top: 1550 - log.scrollTop, bottom: 2050 - log.scrollTop, height: 200 });
    await grow(2050);
    const down = p.button(/^More below$/);
    log.scrollTo = ({ top }) => { log.scrollTop = top; };
    await p.fire(down, 'click');
    log.scrollTop = 1700;
    await grow(2600);
    check('"More below" goes on from the box, and nothing pulls the reader back', !!down && log.scrollTop === 1700, [!!down, log.scrollTop]);

    // While the talk goes on, and the reader had scrolled up in it before leaving.
    await set({ phase: 'live', conversationId: 7, title: 'Leaves', nodeId: 12, turns: [] });
    await open(true); await read(); findLog();
    Object.defineProperty(log, 'clientHeight', { configurable: true, value: 300 });
    log.scrollTop = 0;
    await p.act(async () => { log.dispatchEvent(new p.w.Event('scroll', { bubbles: true })); await settle(); });
    const live = await placed(1500, 200);
    check('Show brings the box up in a running talk too, also for a reader who had scrolled up', live === 1500, live);

    // The message box is hidden while a talk goes on: the keyboard goes to the talk's bar.
    await open(false);
    const cheap = p.w.matchMedia;
    p.w.matchMedia = (q) => ({ ...cheap(q), matches: /hover|pointer/.test(q) ? /hover: ?hover|pointer: ?fine/.test(q) : cheap(q).matches });
    await open(true);
    const at = p.w.document.activeElement;
    check('opened in a talk, the keyboard is on its bar and not in the hidden message box', at !== p.w.document.body && at?.tagName !== 'TEXTAREA' && !at?.closest('.hidden') && !!at?.closest('#root'), at?.outerHTML.slice(0, 160));
    p.w.matchMedia = cheap;

    // The words at the top name the topic only while the learner is on it: the tutor goes along to the next one.
    const top = () => [...p.w.document.querySelectorAll('#root *')].map(e => e.childElementCount ? '' : e.textContent).find(x => /^Google Gemini/.test(x ?? ''));
    const on = (id) => p.act(async () => { p.useStore.setState({ selectedNodeId: id }); await settle(); });
    await on(12); const there = top();
    await on(13); const next = top();
    await on(null);
    check('the topic the talk began on is not named on another topic', there === 'Google Gemini · Leaves' && next === 'Google Gemini · Talk with the tutor', [there, next]);

    // Prepared while the list lay over the conversation: it waited there as well.
    await open(true);
    await set({ phase: 'idle', over: null });
    await p.fire(p.button(/^Conversations$/), 'click');
    await p.answer(/\/ai\/conversations$/, json([conv(9, 'Waves'), conv(7, 'Leaves')]));
    await set({ prepared: B7 });
    await p.fire(p.button(/Leaves/), 'click');
    await read(); findLog();
    Object.defineProperty(log, 'clientHeight', { configurable: true, value: 300 });
    log.getBoundingClientRect = () => ({ top: 50, bottom: 350, height: 300 });
    const behind = log.querySelector('[data-message-id="41"]');
    put(behind, () => ({ top: 1550 - log.scrollTop, bottom: 1750 - log.scrollTop, height: 200 }));
    await grow(2000);
    check('a box that waited behind the list of conversations is brought up as well', log.scrollTop === 1500, log.scrollTop);

    // Several answers with boxes, one of them only a setting (a row of its own, no words in the answer): the first
    // unseen is brought up, and what is below the view still waits.
    const NINE = [msg(61, 'assistant', 'I prepared that.', { actions: [{ tool: 'change_setting', arg: 'x', change: { ref: 'r1', what: 'setting', state: 'waiting', entry: 'cards', key: 'new_cards_per_day', label: 'New cards', before: null, after: '30' } }] }), msg(62, 'user', 'And?'), msg(63, 'assistant', 'Which one?\n\n```choices\nRed\nBlue\n```'), msg(64, 'assistant', card)];
    const nine = async (tops, clientHeight = 300, foot = 0) => {
        for (let more = true; more;) more = await p.answer(/\/ai\/conversations\/9\/messages$/, json(NINE));
        findLog();
        Object.defineProperty(log, 'clientHeight', { configurable: true, value: clientHeight });
        log.getBoundingClientRect = () => ({ top: 50, bottom: 50 + clientHeight, height: clientHeight });
        for (const [id, top] of Object.entries(tops)) {
            const row = log.querySelector(`[data-message-id="${id}"]`);
            put(row, () => ({ top: 50 + top - log.scrollTop, bottom: 250 + top - log.scrollTop, height: 200 }), foot);
        }
    };
    const left = () => useTalk.getState().prepared.map(b => b.id).join();
    const scrollTo = (top) => p.act(async () => { log.dispatchEvent(new p.w.Event('wheel', { bubbles: true })); log.scrollTop = top; log.dispatchEvent(new p.w.Event('scroll', { bubbles: true })); await settle(); });
    await open(false);
    // Not on screen until the conversation is read: its rows have their places by then.
    p.w.Element.prototype.getBoundingClientRect = function () { return this.matches?.('[data-message-id]') ? { top: 9000, bottom: 9200, height: 200, left: 0, right: 0, width: 0 } : { top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0 }; };
    await set({ prepared: [{ id: 61, in: 9, n: 1 }, { id: 64, in: 9, n: 1 }] });
    await p.fire(press('Show'), 'click');
    await p.show(true);
    await nine({ 61: 400, 64: 1500 });
    await grow(2000);
    check('Show brings up a setting that waits, the first of two answers', log.scrollTop === 400 && left() === '64', [log.scrollTop, left()]);
    await open(false);
    check('...and the one still below the view goes on being said', !!line(), left());
    await p.fire(press('Show'), 'click');
    await p.show(true);
    await nine({ 61: 400, 64: 1500 });
    await grow(2000);
    check('...and is what the next press brings up', log.scrollTop === 1500 && left() === '', [log.scrollTop, left()]);

    // The reader is up in the log when it comes: it stays unseen, and they are not moved, also not by End.
    await open(true);
    await set({ phase: 'live', conversationId: 9, title: 'Waves', turns: [] });
    await nine({ 61: 400, 64: 1500 });
    await scrollTo(300);
    await set({ prepared: [{ id: 64, in: 9, n: 1 }] });
    await grow(2000);
    const during = [log.scrollTop, left()];
    await set({ phase: 'idle' });
    await grow(2050);
    check('...it is said to a screen reader, whose log is silent', /Nothing changes until you confirm it/.test(said()), said());
    check('a change that comes while the reader is further up moves nobody, nor does the end of the talk', during.join() === '300,64' && log.scrollTop === 300 && left() === '64', [during, log.scrollTop, left()]);
    // A photo opened from the log, and closed.
    let photo = null;
    await p.act(async () => { photo = mountTalk(p.w.document.body.appendChild(p.w.document.createElement('div')), p.w.__gate.Dialog); await settle(); });
    await p.act(async () => { photo.unmount(); await settle(); }); await frame();
    check('...nor does a dialog opened over the log and closed again', log.scrollTop === 300 && left() === '64', [log.scrollTop, left()]);
    await scrollTo(1500);
    check('...and is seen once they scroll to it', left() === '', left());

    // Only what stands under the box is in view, or only its last line: the box is not seen. The box whole, with that under it out of view: it is.
    await nine({ 61: 400, 64: 1500 }, 300, 60);
    await set({ prepared: [] });
    await scrollTo(1730);
    await set({ prepared: [{ id: 64, in: 9, n: 1 }] });
    await frame();
    const footOnly = left();
    await scrollTo(1695);
    const lastLine = left();
    await scrollTo(1400);
    check('a box is seen when its own foot is, whatever stands under it', footOnly === '64' && lastLine === '64' && left() === '', [footOnly, lastLine, left()]);
    await nine({ 61: 400, 64: 1500 });

    // Read before it was stored: read again, and a change that is not in its conversation any more is not said for ever.
    await open(false);
    await set({ prepared: [{ id: 64, in: 9, n: 1 }, { id: 99, in: 9, n: 1 }] });
    await open(true);
    await p.answer(/\/ai\/conversations\/9\/messages$/, json(NINE)); await nine({ 61: 400, 64: 1500 });
    await scrollTo(1500);
    check('a change that is no longer in its conversation is let go', left() === '', left());

    // Two came while something lay over the open conversation, its reader at the end of the talk: the first is
    // brought up, also when the second stood in view at the log's end before that and a frame is drawn before the log moves.
    const TWO = [{ id: 61, in: 9, n: 1 }, { id: 64, in: 9, n: 1 }];
    const under9 = async (then) => {
        let lid = null;
        await p.act(async () => { lid = mountTalk(cover, p.w.__gate.Review); await settle(); });
        await then();
        await p.act(async () => { lid.unmount(); await settle(); });
        await frame();
    };
    await set({ phase: 'live', conversationId: 9, title: 'Waves', begun: 2, turns: [] });
    await nine({ 61: 400, 64: 1500 });
    await set({ phase: 'idle', over: null });
    await nine({ 61: 400, 64: 1500 });
    await grow(2000);
    const drawn = p.w.requestAnimationFrame; await under9(async () => { await set({ prepared: TWO }); log.scrollTop = 1500; p.w.requestAnimationFrame = (f) => setImmediate(f, 0); });
    await grow(2050);
    check('of two that waited under a card review the first is brought up, and the second still waits', log.scrollTop === 400 && left() === '64', [log.scrollTop, left()]);

    // A page that is not looked at draws no frames: what comes then has not been seen.
    await set({ prepared: [] });
    await scrollTo(1500);
    const draws = p.w.requestAnimationFrame = drawn;
    const waiting = [];
    p.w.requestAnimationFrame = (f) => waiting.push(f);
    await set({ prepared: [{ id: 64, in: 9, n: 1 }] });
    const hidden = left();
    p.w.requestAnimationFrame = draws;
    await p.act(async () => { for (const f of waiting) f(0); await settle(); });
    check('a change that comes while the page is in the background waits until the page is looked at', hidden === '64' && left() === '', [hidden, left()]);

    // Asked again for a conversation that lacked it, and a question goes out before the answer: what is on screen says nothing about it.
    await open(false);
    await set({ prepared: [{ id: 65, in: 9, n: 1 }] });
    await open(true);
    await frame();
    const asked = p.requests.some(q => !q.answered && /\/ai\/conversations\/9\/messages$/.test(q.url));
    await p.type('And then?');
    await p.answer(/\/ai\/conversations\/9\/messages$/, json([...NINE, msg(65, 'assistant', card)]));
    check('an older reading of the conversation does not take a change for deleted', asked && left() === '65', [asked, left()]);
    const reply = p.stream();
    await p.answer(/\/ai\/assistant\/stream$/, reply.response);
    await reply.frame({ taskId: 't9' });
    await reply.frame({ conversationId: 9 });
    await reply.frame({ done: true, content: 'Next.', assistantMessageId: 67 });
    await nine({ 61: 400, 64: 1500 });

    // A press the assistant could not follow yet is over with what it was for, and with the assistant closed again.
    await set({ prepared: B7, showPrepared: true });
    await p.act(async () => { p.w.__gate.talk.preparedSeen([41]); await settle(); });
    check('a press for a change that was seen meanwhile is over', useTalk.getState().showPrepared === false);
    await under9(async () => {
        await set({ prepared: B7, showPrepared: true });
        await open(false);
        check('...as is one whose assistant was closed again', useTalk.getState().showPrepared === false && left() === '41', left());
    });

    // Pressed while an answer is still being written in another conversation: the line stays until the assistant can go there.
    await open(false);
    await set({ prepared: B7, showPrepared: false });
    await p.act(async () => { useTalk.setState({ showPrepared: true }); p.useStore.setState({ assistantOpen: true }); await settle(); });
    check('until the assistant can show it, it still waits, and says so', useTalk.getState().prepared.length === 1 && !!line() && !press('Show'), line()?.textContent);
    await p.show(true); await read();
    check('...and goes once it is there', !line() && p.text().includes('It is on your screen.'), [useTalk.getState().prepared, p.text().slice(-200)]);

    // On the feed no topic is open: the card in view says where the learner is.
    await open(true);
    await set({ phase: 'live', conversationId: 7, title: 'Leaves', nodeId: 12, feedItemId: 5, turns: [], prepared: [] });
    const onCard = (id) => p.act(async () => { p.useStore.setState({ selectedNodeId: null, feedFocusItemId: id }); await settle(); });
    await onCard(5); const same = top();
    await onCard(6); const card6 = top();
    await onCard(null);
    check('the topic is not named on another card of the feed', same === 'Google Gemini · Leaves' && card6 === 'Google Gemini · Talk with the tutor', [same, card6]);
    await set({ phase: 'idle', over: null });

    const assistant = p.w.document.body.appendChild(p.w.document.createElement('button'));
    assistant.setAttribute('data-assistant', '');
    assistant.getBoundingClientRect = () => ({ left: 980, right: 1020, top: 700, bottom: 740, width: 40, height: 40, x: 980, y: 700 });
    p.w.document.elementFromPoint = () => assistant;
    await open(false);
    await set({ prepared: B7 });
    press('Dismiss').focus();
    await p.fire(press('Dismiss'), 'click');
    await p.act(async () => { await new Promise(r => setTimeout(r, 60)); });
    check('the keyboard goes on at the assistant\'s own button', p.w.document.activeElement === assistant, p.w.document.activeElement?.outerHTML.slice(0, 200));
    check('Dismiss puts it away, and the control with it', !line() && useTalk.getState().prepared.length === 0);

    // An answer that is only the change: no empty words around it, in the talk's log or above the next question.
    await open(true);
    await set({ phase: 'live', conversationId: 7, turns: [{ key: 'k1', n: 1, id: 77, role: 'assistant', text: '' }] });
    check('an answer without words draws no empty paragraph', !p.w.document.querySelector('#root [data-talk-log] p'), p.w.document.querySelector('#root [data-talk-log]')?.outerHTML);
    await p.act(async () => { root.unmount(); }); p.close();
}

section('an answer that is only a setting to change');
{
    const p = page();
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([conv(7, 'Leaves')]));
    await p.answer(/\/ai\/conversations\/7\/messages$/, json([msg(41, 'user', 'Bigger text.'), msg(42, 'assistant', '[[set:ui_scale:120]]')]));
    check('it is not called an answer that was never given', /120%/.test(p.text()) && !/gave no answer/.test(p.text()), p.text().slice(-300));
    p.close();
}

section('the talk has one control, over every screen');
{
    const p = page();
    const { useTalk, mountTalk, placeAt, spotAt, Dialog, act } = p.w.__gate;
    const doc = p.w.document;
    const set = (s) => p.act(async () => { useTalk.setState(s); await settle(); });
    const app = (s) => p.act(async () => { p.useStore.setState(s); await settle(); });
    const slot = () => doc.body.appendChild(doc.createElement('div'));
    const bounds = { left: 0, top: 40, right: 400, bottom: 740 };
    const spot = { x: 1, y: 0.5 };
    const at = (s, rtl) => { const r = placeAt(s, 44, bounds, rtl); return [r.left, r.top].map(Math.round).join(); };
    check('it stands at the end edge, in either direction of reading', at(spot, false) === '348,368' && at(spot, true) === '8,368', [at(spot, false), at(spot, true)]);
    const thrown = spotAt(9000, -9000, 44, bounds, false, spot);
    check('dragged past the edge it stays whole on the screen, and where it was put is kept', at(thrown, false) === '348,48' && at(spotAt(100, 200, 44, bounds, true, spot), true) === '100,200', at(thrown, false));

    await p.act(async () => { mountTalk(slot()); await settle(); });
    check('no talk, no control', !control(p));
    await set({ phase: 'live' });
    const pointer = (type, x, y, pointerType = 'mouse') => act(() => { const e = new p.w.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y, detail: type === 'click' ? 1 : 0 }); Object.assign(e, { pointerId: 1, isPrimary: true, pointerType }); control(p).dispatchEvent(e); });
    const left = () => Math.round(parseFloat(doc.getElementById('talk-float').style.left));
    const start = left();
    pointer('pointerdown', 500, 300); pointer('pointermove', 400, 320); pointer('pointerup', 400, 320);
    pointer('click', 400, 320);
    check('a drag moves it, is remembered and opens nothing', left() === start - 100 && control(p).getAttribute('aria-expanded') === 'false' && JSON.parse(p.w.localStorage.getItem('terramentor-talk-place')).x < 1, [start, left()]);
    await new Promise(r => setTimeout(r, 5));
    // Lifted before the screen drew the last move.
    await act(() => { for (const [type, x] of [['pointerdown', 400], ['pointermove', 390], ['pointermove', 380], ['pointerup', 380]]) { const e = new p.w.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: 320 }); Object.assign(e, { pointerId: 1, isPrimary: true, pointerType: 'mouse' }); control(p).dispatchEvent(e); } });
    const kept = JSON.parse(p.w.localStorage.getItem('terramentor-talk-place'));
    check('...where it was let go, not one move before', Math.round(placeAt(kept, 0, { left: 0, top: 0, right: p.w.innerWidth, bottom: p.w.innerHeight }, false).left) === left(), [kept, left()]);
    pointer('pointerdown', 380, 320); pointer('pointermove', 400, 320); pointer('pointerup', 400, 320);
    await new Promise(r => setTimeout(r, 5));
    pointer('pointerdown', 400, 320); pointer('pointermove', 402, 321); pointer('pointerup', 402, 321); pointer('click', 402, 321);
    check('a press that slips a little is still a press', control(p).getAttribute('aria-expanded') === 'true' && left() === start - 100);
    // A finger that slid a little further: its click still comes, in a later task than its lift.
    pointer('click', 402, 321);
    pointer('pointerdown', 400, 320, 'touch'); pointer('pointermove', 412, 320, 'touch'); pointer('pointerup', 412, 320, 'touch');
    await new Promise(r => setTimeout(r, 5));
    pointer('click', 412, 320, 'touch');
    check('a finger that moved it a little has not pressed it', control(p).getAttribute('aria-expanded') === 'false' && left() === start - 88, left());
    pointer('pointerdown', 412, 320); pointer('pointermove', 400, 320); pointer('pointerup', 400, 320);
    const key = (key, target = control(p), more = {}) => act(() => { target.dispatchEvent(new p.w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })); });
    key('ArrowLeft');
    check('the arrow keys move it', left() === start - 116, [start, left()]);

    // Resume that the server refused, with the assistant closed.
    await set({ phase: 'paused', problem: { kind: 'server', text: 'The server is busy.' } });
    const why = inPanel(p, '[data-talk-problem]');
    check('why a talk could not go on is in its panel, on the button and said aloud', /server is busy/.test(why?.textContent) && /server is busy/.test(control(p).getAttribute('aria-label')) && /server is busy/.test(doc.querySelector('[data-talk-said]').textContent), why?.outerHTML);
    await set({ phase: 'live', mic: false, problem: { kind: 'mic-missing' } });
    check('...and a microphone that was not found can be tried again there', /^Try again$/.test([...inPanel(p, '[data-talk-problem]').querySelectorAll('button')].pop()?.textContent));
    await set({ mic: true, problem: null });
    inPanel(p, 'button');

    // A dialog over everything, with two buttons.
    let dialog = null;
    const opened = control(p).getAttribute('aria-expanded');
    await p.act(async () => { dialog = mountTalk(slot(), Dialog); await settle(); });
    check('a dialog that opens over its panel closes it', opened === 'true' && control(p).getAttribute('aria-expanded') === 'false');
    const modal = doc.querySelector('[role="dialog"][aria-modal="true"]');
    const [first, last] = modal.querySelectorAll('button');
    const owned = () => modal.getAttribute('aria-owns').split(' ').filter(id => doc.getElementById(id)).join();
    check('a dialog over the page has it for a screen reader too', owned() === 'talk-float', owned());
    last.focus(); key('Tab', last); const on = doc.activeElement === control(p);
    key('Tab'); const round = doc.activeElement === first;
    key('Tab', first, { shiftKey: true });
    check('Tab goes from the dialog to it and round, both ways', on && round && doc.activeElement === control(p), [on, round, doc.activeElement?.outerHTML.slice(0, 80)]);
    await app({ assistantOpen: true });
    check('over a dialog it shows although the assistant is open, and offers no way to what lies under it', !!inPanel(p, '[aria-label="Talk with the tutor"][role="dialog"]') && !p.button(/^Open the talk$/));
    check('...and has the open panel for a screen reader', owned() === 'talk-float,talk-float-panel', owned());
    key('Escape', doc.activeElement);
    check('Escape closes its panel first, then the dialog', control(p).getAttribute('aria-expanded') === 'false' && !p.w.__escaped);
    await settle(); key('Escape'); check('...which the next one reaches', p.w.__escaped === true);
    await p.act(async () => { dialog.unmount(); await settle(); });
    check('it steps aside where the talk is in sight, in the open assistant', !control(p));
    await app({ assistantOpen: false });
    const shown = !!control(p);
    await app({ examFocus: true });
    check('an exam has no tutor in it', shown && !control(p));
    await app({ examFocus: false });
    inPanel(p, 'button');
    p.button(/^End the talk$/, doc)?.focus();
    const over = () => ({ phase: 'idle', over: { why: 'elsewhere', liveMs: 90_000, usd: 0.1 } });
    await set(over());
    check('a talk that ended by itself is said at the control, until it is put away', !!inPanel(p, '[aria-label="Dismiss"]') && /another window/.test(control(p).getAttribute('aria-label')));
    check('...and the keyboard stays in the panel, whose buttons went', doc.activeElement?.id === 'talk-float-panel', doc.activeElement?.outerHTML.slice(0, 120));
    await p.fire(inPanel(p, '[aria-label="Dismiss"]'), 'click');
    const away = !control(p);
    await set(over()); const again = !!control(p);
    await app({ assistantOpen: true }); await app({ assistantOpen: false });
    check('...or read in the assistant', away && again && !control(p), [away, again]);

    // The microphone refused while the talk was starting, with the assistant closed.
    const refused = () => ({ phase: 'idle', over: null, problem: { kind: 'mic-blocked' } });
    await set({ phase: 'starting', over: null }); await set(refused());
    check('a talk that could not begin says why at the control and aloud', /microphone is blocked/.test(inPanel(p, '[aria-label="Talk with the tutor"][role="dialog"]')?.textContent) && /microphone is blocked/.test(control(p).getAttribute('aria-label')) && /microphone is blocked/.test(doc.querySelector('[data-talk-said]').textContent), control(p)?.outerHTML);
    await p.fire(inPanel(p, '[aria-label="Dismiss"]'), 'click');
    const quiet = !control(p);
    await set(refused()); const back = !!control(p);
    await app({ assistantOpen: true }); await app({ assistantOpen: false });
    check('...until it is put away or read in the assistant', quiet && back && !control(p), [quiet, back]);
    // The quota ran out in the talk: the server names it, then ends the talk.
    await set({ over: { why: 'engine-error', liveMs: 90_000, usd: 0.1 }, problem: { kind: 'server', text: '', reason: 'quota' } });
    check('a talk that ended on a spent quota says that, as the assistant does', /run out of quota/.test(control(p)?.getAttribute('aria-label')), control(p)?.getAttribute('aria-label'));
    // No microphone was found in a talk the learner then ended, with a change waiting.
    await set({ over: { why: 'user', liveMs: 90_000, usd: 0.1 }, problem: { kind: 'mic-missing' }, prepared: [{ id: 41, in: 7, n: 1 }] });
    check('a microphone missing in a talk now over is no warning', !!control(p) && !doc.querySelector('#talk-float .bg-warning'), doc.querySelector('[data-talk-waits]')?.outerHTML);
    // What opens reads where the keyboard is, to give it back there.
    const assistant = doc.body.appendChild(doc.createElement('button'));
    assistant.setAttribute('data-assistant', '');
    await set({ phase: 'live', over: null, problem: null, prepared: [] });
    inPanel(p, 'button');
    p.button(/^Open the talk$/).focus();
    let from = null;
    const was = p.useStore.getState().openAssistant;
    await app({ openAssistant: () => { from = doc.activeElement; } });
    await p.fire(p.button(/^Open the talk$/), 'click');
    await app({ openAssistant: was });
    check('the assistant opened from the panel can give the keyboard back to its own button', from === assistant, from?.outerHTML);
    p.close();
}

section('a line about the talk points at its button');
{
    const p = page();
    const { useTalk, mountTalk, TalkGuide } = p.w.__gate;
    const doc = p.w.document;
    // The one button on the screen, and whether a screen lies over it.
    const button = doc.body.appendChild(doc.createElement('button'));
    let covered = false, presses = 0;
    button.addEventListener('click', () => { presses++; });
    p.w.Element.prototype.getBoundingClientRect = () => ({ left: 980, right: 1020, top: 700, bottom: 740, width: 40, height: 40, x: 980, y: 700 });
    doc.elementFromPoint = () => (covered ? doc.body : button);
    const is = (name) => { for (const a of ['data-talk-way', 'data-assistant']) button.removeAttribute(a); button.setAttribute(name, ''); };
    const hint = () => doc.querySelector('[data-talk-hint]');
    const shown = () => (hint() && hint().style.visibility !== 'hidden' ? hint().textContent : null);
    const set = (s) => p.act(async () => { useTalk.setState(s); await settle(); });
    const open = (yes) => p.act(async () => { p.useStore.setState({ assistantOpen: yes }); await settle(); });
    const later = (ms) => p.act(async () => { await new Promise(r => setTimeout(r, ms)); await settle(); });
    let root = null;
    await p.act(async () => { root = mountTalk(doc.body.appendChild(doc.createElement('div')), TalkGuide); await settle(); });
    await open(true);
    is('data-talk-way'); covered = true;
    await set({ phase: 'live' });
    await open(false); await later(1200);
    check('a line with nothing to point at goes by itself, unseen', !hint());
    covered = false;
    await open(true); await open(false);
    check('...so it is still said the first time the button can be seen', /The talk goes on/.test(shown()), shown());
    await later(200);
    await open(true); await open(false);
    check('...and again when the assistant was opened before it came into sight', /The talk goes on/.test(shown()), shown());
    await later(800);
    await open(true); await open(false);
    check('...and never again', !hint(), shown());
    await set({ phase: 'paused', why: 'quiet' });
    check('a talk that paused by itself is said over a card review too', /nobody spoke/.test(shown()), shown());
    await p.fire(hint().querySelector('button'), 'click');
    check('...and its press is the press of the button it points at', presses === 1 && !hint(), presses);
    is('data-assistant');
    await set({ phase: 'idle', why: '', over: { why: 'elsewhere', liveMs: 90_000, usd: 0.1 }, prepared: [{ id: 41, in: 7, n: 1 }] });
    check('a talk that ended with a change waiting says both in one line', /another window/.test(shown()) && /The tutor prepared a change/.test(shown()), shown());
    await set({ prepared: [] });
    check('a talk that ended by itself is said there too', /another window/.test(shown()), shown());
    await open(true); await open(false);
    check('...and not again once the assistant was open', !hint(), shown());
    await set({ over: null, problem: { kind: 'mic-missing' } });
    check('...and why a talk could not begin', /No working microphone/.test(shown()), shown());
    check('Tab passes the line by: its button is the control beside it', hint().querySelector('button').tabIndex === -1);
    // A phone's topic page covers the bar, so the button in its own header is the one in sight.
    check('the topic page marks its own assistant button for it', /<IconButton[^<]*data-assistant=""[^<]*openAssistant\(\)/.test(readFileSync(new URL('../src/components/DetailPanel.tsx', import.meta.url), 'utf8')));
    await p.act(async () => { root.unmount(); }); p.close();
}

section('a talk and the conversation on screen');
{
    const p = page();
    const { useTalk } = p.w.__gate;
    const set = (s) => p.act(async () => { useTalk.setState(s); await settle(); });
    const kept = () => useTalk.getState().kept + 1;
    const list = [conv(7, 'Leaves'), conv(9, 'Waves')];
    const read = async () => {
        for (let more = true; more;) more = await p.answer(/\/ai\/conversations\/7\/messages$/, json([msg(41, 'assistant', 'What does a leaf need?')]))
            || await p.answer(/\/ai\/conversations\/9\/messages$/, json([msg(51, 'assistant', 'A wave carries energy.')]));
    };
    const box = () => p.w.document.querySelector('textarea');
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([]));

    // A new talk; its End saves the first words, which make the conversation.
    await set({ phase: 'live', begun: 1, conversationId: null, turns: [], draft: 'And the stroma?' });
    await set({ phase: 'idle', conversationId: 7, kept: kept(), over: { why: 'learner', liveMs: 60_000, usd: 0.1 } });
    await read();
    check('a conversation made by the End of its talk comes on screen', p.text().includes('What does a leaf need?'), p.text().slice(-300));
    check('...and what was typed and not sent waits in the message box', box()?.value === 'And the stroma?', box()?.value);

    await p.fire(p.button(/^Conversations$/), 'click');
    await p.answer(/\/ai\/conversations$/, json(list));
    await p.fire(p.button(/Waves/), 'click');
    await read();
    await set({ kept: kept() });
    await read();
    check('once a talk is over, its words put away or saved late do not take the reader back to it', p.text().includes('A wave carries energy.') && !p.text().includes('What does a leaf need?'), p.text().slice(-300));
    p.close();
}
for (const [how, changed, left] of [['is taken out of the message box again', false, 'My note'], ['stays when it was changed there', true, 'My note\n\nWhy green? And red?']]) {
    // Typed to the tutor, ended before the answer came: the tutor did get it.
    const p = page();
    const { talk } = p.w.__gate;
    p.w.AudioContext = class { constructor() { this.currentTime = 0; this.destination = {}; this.audioWorklet = { addModule: async () => { } }; } createMediaStreamSource() { return { connect: (to) => to, disconnect() { } }; } createGain() { return { gain: {}, connect: (to) => to, disconnect() { } }; } resume() { return Promise.resolve(); } close() { return Promise.resolve(); } };
    p.w.AudioWorkletNode = class { constructor() { this.port = { postMessage() { } }; } connect(to) { return to; } disconnect() { } };
    Object.defineProperty(p.w.navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [], getAudioTracks: () => [] }), enumerateDevices: async () => [], addEventListener() { }, removeEventListener() { } } });
    const state = (over = {}) => json({ id: 't1', seq: 1, state: 'live', why: '', epoch: 0, liveMs: 0, link: true, usd: 0, limitUsd: 1, moreUsd: 1, unsaved: 0, turns: 0, nodeId: 5, title: 'Leaves', conversationId: null, ...over });
    const box = () => p.w.document.querySelector('textarea');
    const write = (text) => p.act(async () => { Object.getOwnPropertyDescriptor(p.w.HTMLTextAreaElement.prototype, 'value').set.call(box(), text); box().dispatchEvent(new p.w.Event('input', { bubbles: true })); await settle(); });
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([]));
    await write('My note');
    await p.act(async () => { void talk.startTalk({ nodeId: 5 }); await settle(); });
    await p.answer(/\/api\/talk$/, state(), { method: 'POST' });
    await p.act(async () => { talk.typeInTalk('Why green?'); void talk.sayInTalk('Why green?'); await settle(); });
    await p.act(async () => { void talk.endTalk(); await settle(); });
    await p.answer(/\/talk\/t1\/end$/, state({ seq: 2, state: 'ended', lost: [] }));
    const offered = box()?.value;
    if (changed) await write('My note\n\nWhy green? And red?');
    await p.answer(/\/talk\/t1\/say$/, json({ ok: true }));
    check(`a question the tutor got after the talk ended ${how}`, offered === 'My note\n\nWhy green?' && box()?.value === left, JSON.stringify([offered, box()?.value]));
    p.close();
}
{
    // The last read after a talk is still on its way when the next question is sent.
    const p = page();
    const { useTalk } = p.w.__gate;
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([conv(7, 'Leaves')]));
    await p.answer(/\/ai\/conversations\/7\/messages$/, json([msg(41, 'user', 'Why green?')]));
    const turn = (n, id, role, text) => ({ key: `k${n}`, n, id, role, text });
    await p.act(async () => { useTalk.setState({ conversationId: 7, over: { why: 'learner', liveMs: 60_000, usd: 0.1 }, turns: [turn(1, 41, 'user', 'Why green?'), turn(2, 42, 'assistant', 'Chlorophyll reflects it.')] }); await settle(); });
    await p.type('And in autumn?');
    const text = p.text(), at = (words) => text.indexOf(words);
    check('a saved word of a talk, not read back yet, stays above the next question', at('Chlorophyll reflects it.') > at('Why green?') && at('And in autumn?') > at('Chlorophyll reflects it.'), text.slice(-300));
    check('...and each is there once', text.split('Why green?').length === 2 && text.split('Chlorophyll reflects it.').length === 2, text.slice(-300));
    p.close();
}
{
    // A turn started elsewhere, followed once its history is read; a talk begins before that.
    const p = page({ tasks: [{ id: 't9', kind: 'today_chat', status: 'running', meta: { conversationId: 7, message: 'make it dark' } }] });
    const { useTalk } = p.w.__gate;
    const history = async () => { while (await p.answer(/\/ai\/conversations\/7\/messages$/, json([msg(41, 'user', 'make it dark')]))) { /* every reload */ } };
    const follows = () => p.requests.filter(q => /\/tasks\/t9\/stream$/.test(q.url)).length;
    await p.mount();
    await p.answer(/\/ai\/conversations$/, json([conv(7, 'Colours')]));
    await p.act(async () => { useTalk.setState({ phase: 'live', begun: 1, conversationId: 7 }); await settle(); });
    await history();
    check('a turn is not followed into a talk that began while it was read', follows() === 0, `${follows()} requests`);
    await p.act(async () => { useTalk.setState({ phase: 'idle' }); await settle(); });
    await history();
    check('...and is once the talk is over', follows() === 1, `${follows()} requests`);
    p.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
