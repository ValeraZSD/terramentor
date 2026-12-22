#!/usr/bin/env node
/**
 * The web client inside the phone app (src/phoneApp.ts and what reads it).
 *
 * The app carries the client in itself and answers its screens and files; the
 * API stays on the site. So some things a browser may do are wrong there, and
 * each fails without an error if it slips through:
 *
 *   - a service worker, or a reload because the site has a newer build: the
 *     same files come back, so it would reload for ever;
 *   - a signed-out answer that leads anywhere but the app's own start screen;
 *   - a file link or a blob download, which a web view ignores;
 *   - a screen the app does not know it serves (src/appRoutes.json).
 *
 * The real modules, bundled, in a jsdom page with and without the native part.
 * No model, no network.
 *
 *   node tools/phone-app-gates.mjs
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(join(root, p), 'utf8').replace(/\r\n/g, '\n');

let pass = 0, fail = 0;
const check = (name, got, want) => {
    const good = JSON.stringify(got) === JSON.stringify(want);
    good ? pass++ : fail++;
    console.log(`${good ? '  ok  ' : ' FAIL '} ${name}${good ? '' : `  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`);
};
const section = (name) => console.log(`\n--- ${name} ---`);

const bundle = (await esbuild.build({
    stdin: {
        contents: `
            import { createElement, act } from 'react';
            import { createRoot } from 'react-dom/client';
            import { MemoryRouter, useLocation } from 'react-router-dom';
            import { api } from './src/api';
            import { useStore } from './src/store';
            import * as phone from './src/phoneApp';
            import * as session from './src/phoneSession';
            import * as files from './src/utils/openOrSave';
            import { takeSharedFile } from './src/utils/sharedFile';
            import { registerSW } from './src/sw-register';
            import * as freshness from './src/utils/freshness';
            import { installNewBuild } from './src/utils/installUpdate';
            import PhoneGate from './src/components/phone/PhoneGate';
            import RouteChunk from './src/components/RouteChunk';
            import ConnectAIActions from './src/components/ConnectAIActions';
            const Path = () => createElement('i', { id: 'path' }, useLocation().pathname);
            const mount = async (...children) => {
                const el = document.getElementById('root');
                await act(async () => { createRoot(el).render(createElement(MemoryRouter, null, createElement(Path), ...children)); });
            };
            window.gate = { api, useStore, phone, session, files, takeSharedFile, registerSW, freshness, installNewBuild,
                PhoneGate, RouteChunk, ConnectAIActions, createElement, act, mount };`,
        resolveDir: root, loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env.DEV': 'false' },
    loader: { '.css': 'empty', '.svg': 'dataurl' },
})).outputFiles[0].text;

const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const SIGNED_OUT = { status: 401, body: { error: 'Sign in again', authRequired: true, site: true } };

/**
 * One page. `native` is what the phone's part answers (absent: a browser).
 * `answer(url, init)` is the server: { status, body }.
 */
function page({ native = null, answer = () => ({ status: 200, body: {} }) } = {}) {
    const p = {};
    // A reload is a navigation, which jsdom only reports.
    const reported = new VirtualConsole();
    reported.on('jsdomError', (e) => { if (/navigation/i.test(e.message)) p.reloads++; });
    const dom = new JSDOM('<!doctype html><html><head><meta name="build-id" content="own-build"></head><body><div id="root"></div></body></html>',
        { url: 'https://learn.example/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: reported });
    const w = dom.window;
    Object.assign(p, { w, calls: [], fetched: [], workers: { registered: 0, unregistered: 0 }, caches: new Set(['terramentor-old']), xhr: [], clicked: [], reloads: 0 });
    w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
    w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    w.Headers = Headers;
    w.isSecureContext = true;
    const reg = { waiting: null, addEventListener() { }, unregister: async () => { p.workers.unregistered++; return true; } };
    Object.defineProperty(w.navigator, 'serviceWorker', {
        configurable: true,
        value: { controller: null, addEventListener() { }, register: async () => { p.workers.registered++; return reg; }, getRegistrations: async () => [reg], getRegistration: async () => reg },
    });
    w.caches = { keys: async () => [...p.caches], delete: async (k) => p.caches.delete(k) };
    w.fetch = async (url, init = {}) => {
        p.fetched.push([String(url), init.method ?? 'GET', init]);
        const { status = 200, body = {}, headers = {} } = answer(String(url), init);
        const res = new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
        // The page's own Blob: its FileReader and File take no other.
        const bytes = res.clone();
        res.blob = async () => new w.Blob([w.Uint8Array.from(new Uint8Array(await bytes.arrayBuffer()))], { type: res.headers.get('content-type') ?? '' });
        return res;
    };
    w.XMLHttpRequest = class {
        upload = {};
        open(method, url) { this.at = [method, url]; }
        send(body) { this.body = body; p.xhr.push(this); }
        abort() { this.onabort?.(); }
        finish(status, body) { this.status = status; this.responseText = JSON.stringify(body); this.response = body; this.onload(); }
    };
    // A file save in a browser is a press on an anchor: jsdom navigates nowhere.
    w.URL.createObjectURL = () => 'blob:https://learn.example/1';
    w.URL.revokeObjectURL = () => { };
    w.HTMLAnchorElement.prototype.click = function () { p.clicked.push([this.getAttribute('href'), this.getAttribute('download')]); };
    if (native) {
        const Phone = {};
        for (const [name, value] of Object.entries({
            account: { state: 'in', email: 'a@b.example', accountId: 'x' }, signIn: { started: true }, signOut: undefined, sessionEnded: undefined,
            ready: undefined, openFile: undefined, saveFile: { saved: true }, openOutside: undefined, shared: { file: null }, sharedDone: undefined, ...native,
        })) {
            Phone[name] = async (args) => {
                p.calls.push(args === undefined ? [name] : [name, args]);
                if (value instanceof Error) throw value;
                return value;
            };
        }
        w.Capacitor = { Plugins: { Phone } };
    }
    // React's notes about updates outside act are noise here.
    w.console.error = () => { };
    w.console.warn = () => { };
    w.eval(bundle);
    p.g = w.gate;
    p.named = (name) => p.calls.filter(([n]) => n === name);
    p.text = () => w.document.getElementById('root').textContent;
    p.settle = async () => { for (let i = 0; i < 5; i++) await p.g.act(async () => { await wait(); }); };
    p.press = async (label) => {
        const b = [...w.document.querySelectorAll('button')].find((x) => x.textContent.trim() === label);
        if (!b) return false;
        await p.g.act(async () => { b.click(); });
        await p.settle();
        return true;
    };
    return p;
}
const failing = (code) => Object.assign(new Error(code), { code });

section('the native part');
{
    check('a browser has none', page().g.phone.phoneApp(), null);
    const p = page({ native: { reminder: failing('denied'), openFile: failing('SOMETHING') } });
    const code = (work) => work.then(() => 'done', (e) => e.code);
    check('a refusal keeps its code', await code(p.g.phone.phoneApp().reminder()), 'denied');
    check('an unknown one is "failed"', await code(p.g.phone.phoneApp().openFile({ path: '/api/x' })), 'failed');
    let heard = 0;
    const stop = p.g.phone.onReview(() => { heard++; });
    p.w.dispatchEvent(new p.w.Event('tm:review'));
    stop();
    p.w.dispatchEvent(new p.w.Event('tm:review'));
    check('an event is heard until it is unsubscribed', heard, 1);
}

section('no worker, no reload for a newer build');
{
    const newer = () => ({ body: { buildId: 'another-build' } });
    const drive = async (native) => {
        const p = page({ native, answer: newer });
        let stale = 0;
        p.g.registerSW();
        p.w.dispatchEvent(new p.w.Event('load'));
        p.g.freshness.watchFreshness(() => { stale++; });
        await wait(20);
        return { p, stale, ...p.workers, caches: p.caches.size };
    };
    const browser = await drive(null);
    check('a browser registers its worker and hears of the build', [browser.registered > 0, browser.unregistered, browser.stale], [true, 0, 1]);
    const app = await drive({});
    check('the app registers none and hears nothing', [app.registered, app.stale], [0, 0]);
    check('it removes a worker it finds, with its caches', [app.unregistered, app.caches], [1, 0]);
    const reloads = async (native, go) => {
        const p = page({ native, answer: newer });
        await go(p.g);
        await wait(20);
        return p.reloads;
    };
    for (const [name, go] of [['reloadOntoNewBuild', (g) => g.freshness.reloadOntoNewBuild()], ['installNewBuild', (g) => g.installNewBuild()]]) {
        check(`${name} reloads a browser, never the app`, [await reloads(null, go), await reloads({}, go)], [1, 0]);
    }
}

section('a missing part of the app is an error, not an old build');
{
    const show = async (native) => {
        const p = page({ native });
        const { RouteChunk, createElement, mount } = p.g;
        await mount(createElement(RouteChunk, { name: 'Atlas', load: () => Promise.reject(new Error('Failed to fetch dynamically imported module: /assets/a.js')) }));
        await p.settle();
        return /was updated/.test(p.text()) ? 'updated' : p.text().replace('/', '') ? 'error' : 'nothing';
    };
    check('the browser blames an update, the app does not', [await show(null), await show({})], ['updated', 'error']);
    const guard = read('public/boot-guard.js');
    const boot = async (native) => {
        const p = page({ native, answer: () => ({ body: { buildId: 'own-build' } }) });
        p.w.navigator.sendBeacon = () => true;
        p.w.eval(guard);
        const s = p.w.document.createElement('script');
        Object.defineProperty(s, 'src', { value: 'https://learn.example/assets/index-1.js' });
        p.w.document.head.appendChild(s);
        s.dispatchEvent(new p.w.Event('error'));
        await wait(50);
        return [p.reloads, p.w.document.querySelectorAll('[data-boot-guard]').length];
    };
    check('a page that never starts: the browser reloads once, the app says so', [await boot(null), await boot({})], [[1, 0], [0, 1]]);
}

section('signed out');
{
    const gate = async (native, answer) => {
        const p = page({ native, answer });
        const { mount, createElement, PhoneGate } = p.g;
        const App = () => createElement('p', null, 'THE APP');
        await mount(createElement(PhoneGate, null, createElement(App)));
        await p.settle();
        return p;
    };
    const browser = await gate(null);
    check('a browser goes straight to the app', /THE APP/.test(browser.text()), true);
    for (const state of ['out', 'ended']) {
        const p = await gate({ account: { state } });
        check(`"${state}" at start: the start screen, and nothing asked of the site`,
            [/THE APP/.test(p.text()), [...p.w.document.querySelectorAll('button')].map((b) => b.textContent), p.fetched.length], [false, ['Sign in'], 0]);
        await p.press('Sign in');
        check('  its button starts the sign-in', p.named('signIn').length, 1);
    }
    const failed = await gate({ account: { state: 'out' }, signIn: failing('offline') });
    await failed.press('Sign in');
    check('a sign-in that could not start says so and can be pressed again',
        [!!failed.w.document.querySelector('[role="alert"]')?.textContent, await failed.press('Sign in'), failed.named('signIn').length], [true, true, 2]);

    // Every kind of request can bring the answer.
    const kinds = {
        'a call': (api) => api.getSettings(),
        'the auth status': (_, g) => g.useStore.getState().loadAuth(),
        'a stream': (api) => api.attachTask('1').next(),
        'an upload': (api) => api.stageDocumentFiles([]),
        'an upload with progress': (api, g, p) => { const work = api.inspectAnkiDeck(new p.w.File(['x'], 'a.apkg')); p.xhr[0].finish(401, SIGNED_OUT.body); return work; },
    };
    for (const [name, go] of Object.entries(kinds)) {
        const p = await gate({}, (url) => (/auth\/status/.test(url) ? { body: { enabled: true, authenticated: false, site: true } } : SIGNED_OUT));
        const before = /THE APP/.test(p.text());
        await p.g.act(async () => { await Promise.resolve(go(p.g.api, p.g, p)).catch(() => { }); await wait(5); });
        await p.settle();
        const asked = p.fetched.length;
        await p.g.api.getSettings().catch(() => { });
        check(`${name} signed out: told once, start screen, and no request after it`,
            [before, p.named('sessionEnded').length, /THE APP/.test(p.text()), p.fetched.length - asked], [true, 1, false, 0]);
    }

    const p = await gate({});
    p.w.document.documentElement.removeAttribute('data-first-screen');
    await wait(150);
    check('the first screen is reported once, with the build of the page', p.named('ready'), [['ready', { buildId: 'own-build' }]]);
    await p.g.act(async () => { p.w.dispatchEvent(new p.w.Event('tm:review')); });
    check('a tapped reminder opens /review', p.w.document.getElementById('path').textContent, '/review');
    check('signing out goes through the app, or says it is a browser',
        [await p.g.session.signOutOfApp(), p.named('signOut').length, await browser.g.session.signOutOfApp()], [true, 1, false]);
}

section('leaving for OpenRouter');
{
    const p = page({ native: {} });
    await p.g.mount(p.g.createElement(p.g.ConnectAIActions, { returnTo: '/' }));
    await p.press('Open the website');
    check('the app opens the site in the browser and asks for no return', [p.named('openOutside'), p.fetched.length],
        [[['openOutside', { url: 'https://learn.example/settings#ai' }]], 0]);
}

section('opening and saving files');
{
    const link = (p, html) => {
        const box = p.w.document.createElement('div');
        box.innerHTML = html;
        p.w.document.body.appendChild(box);
        const ev = new p.w.MouseEvent('click', { bubbles: true, cancelable: true });
        // Inside the link, as a press on its icon is.
        (box.querySelector('b') ?? box.querySelector('a')).dispatchEvent(ev);
        return ev.defaultPrevented;
    };
    const p = page({ native: {}, answer: () => ({ body: 'one line', headers: { 'Content-Disposition': 'attachment; filename="log.txt"' } }) });
    const errors = [];
    p.g.files.watchFileLinks((message) => errors.push(message));
    check('a file of the site in a new tab opens in the phone', [link(p, '<a href="/api/documents/7/original#page=3" target="_blank"><b>x</b></a>'), p.named('openFile')],
        [true, [['openFile', { path: '/api/documents/7/original' }]]]);
    link(p, '<a href="/api/activity/export?tz=UTC" download>x</a>');
    await wait(50);
    // jsdom's Blob writes its type in lower case.
    check('a download is saved under its own name', p.named('saveFile'), [['saveFile', { name: 'log.txt', type: 'text/plain;charset=utf-8',base64: Buffer.from('one line').toString('base64') }]]);
    check('other links are left alone', [link(p, '<a href="https://elsewhere.example/" target="_blank">x</a>'), link(p, '<a href="/projects">x</a>')], [false, false]);
    check('a blob is saved, and its answer is the phone\'s', [await p.g.files.saveBlob(new p.w.Blob(['hi'], { type: 'text/plain' }), 'codes.txt'), p.named('saveFile')[1]],
        [true, ['saveFile', { name: 'codes.txt', type: 'text/plain', base64: 'aGk=' }]]);
    const no = page({ native: { openFile: failing('no_app'), saveFile: { saved: false } } });
    const said = [];
    no.g.files.watchFileLinks((message) => said.push(message));
    link(no, '<a href="/api/documents/7/original" target="_blank">x</a>');
    await wait(5);
    check('a file that cannot be opened is said, and a cancelled save is not a save',
        [said, await no.g.files.saveBlob(new no.w.Blob(['hi']), 'a')], [['No app on this phone can open this file.'], false]);

    const b = page();
    b.g.files.watchFileLinks(() => { });
    check('a browser keeps its link', link(b, '<a href="/api/documents/7/original" target="_blank">x</a>'), false);
    const saved = b.g.files.saveBlob(new b.w.Blob(['hi']), 'a.txt');
    check('and its save is the press it was, in the same moment', b.clicked, [['blob:https://learn.example/1', 'a.txt']]);
    check('  counted as saved', await saved, true);
}

section('uploads');
{
    const p = page({ answer: () => ({ body: { documents: [] } }) });
    await p.g.api.uploadDocumentFiles([new p.w.File(['x'], 'a.pdf')], { projectId: 3 });
    const [url, method, init] = p.fetched[0];
    check('a plain upload is one fetch of the form', [url, method, [...init.body.keys()], new Headers(init.headers).has('content-type')],
        ['/api/documents/upload', 'POST', ['files', 'projectId'], false]);
    const seen = [];
    const stop = new p.w.AbortController();
    const work = p.g.api.uploadAttachment(new p.w.Blob(['x']), 'a.png', { onProgress: (f) => seen.push(f), signal: stop.signal });
    p.xhr[0].upload.onprogress({ lengthComputable: true, loaded: 1, total: 4 });
    stop.abort();
    check('one with progress reports it, and stops when told', [p.xhr[0].at, seen, await work.catch((e) => e.name)], [['POST', '/api/ai/attachments'], [0.25], 'AbortError']);
}

section('a file shared with the app');
{
    const file = { id: 's1', name: 'Physics.pdf', size: 4, url: '/__app/shared/abc' };
    const p = page({ native: { shared: { file } }, answer: () => ({ body: '%PDF' }) });
    const got = await p.g.takeSharedFile();
    check('it becomes a File, read once and let go', [got?.name, got?.type, got?.size, p.fetched.map(([u]) => u), p.named('sharedDone')],
        ['Physics.pdf', 'application/pdf', 4, ['/__app/shared/abc'], [['sharedDone', { id: 's1' }]]]);
    check('nothing shared, or a browser: none', [await page({ native: {} }).g.takeSharedFile(), await page().g.takeSharedFile()], [null, null]);
}

section('the source');
{
    const sources = readdirSync(join(root, 'src'), { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile() && /\.tsx?$/.test(f.name))
        .map((f) => relative(root, join(f.parentPath, f.name)).replaceAll('\\', '/'));
    const holding = (re) => sources.filter((f) => re.test(read(f))).sort();
    // A web view ignores a blob download, so each goes through saveBlob; and
    // each upload through sendUpload, the one a phone build can replace.
    check('one place saves a blob', holding(/\.download\s*=/), ['src/utils/openOrSave.ts']);
    const apiSource = read('src/api.ts');
    check('one place sends an upload', [(apiSource.match(/new XMLHttpRequest\(/g) ?? []).length, (apiSource.match(/body: form\b/g) ?? []).length], [1, 1]);

    // `/x/:id?` is two patterns: the app's own matcher knows no `?`.
    const served = [...read('src/App.tsx').matchAll(/<Route\s+path="([^"]+)"/g)].map((m) => m[1]).filter((path) => path !== '*')
        .flatMap((path) => (path.endsWith('?') ? [path.replace(/\/[^/]*\?$/, ''), path.slice(0, -1)] : [path]));
    check('src/appRoutes.json lists the screens App.tsx serves', JSON.parse(read('src/appRoutes.json')).sort(), [...new Set(served)].sort());
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
