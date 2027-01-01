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
 *   - a form with a file sent by the page of an iPhone, which loses its bytes;
 *   - a shared file let go before it is anywhere else, or read at an address
 *     that is no longer good;
 *   - due times that the phone's reminder never gets;
 *   - the updates of the site's own server, offered to somebody who only uses it;
 *   - a phone clock drawn dark on a dark theme;
 *   - a screen the app does not know it serves (src/appRoutes.json).
 *
 * The real modules, bundled, in a jsdom page with and without the native part.
 * No model, no network.
 *
 *   node tools/phone-app-gates.mjs
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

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
            import { createElement, useState, act } from 'react';
            import { createRoot } from 'react-dom/client';
            import { MemoryRouter, useLocation } from 'react-router-dom';
            import { api, setAuthRequiredHandler } from './src/api';
            import { useStore } from './src/store';
            import * as phone from './src/phoneApp';
            import * as session from './src/phoneSession';
            import * as files from './src/utils/openOrSave';
            import { registerSW } from './src/sw-register';
            import { canDownload } from './src/offline/downloads';
            import * as freshness from './src/utils/freshness';
            import { setModelPermissionHandler } from './src/modelPermission';
            import { isUnreached } from './src/utils/serverReach';
            import { onPlanChanged } from './src/utils/dueChanged';
            import { giveAnswer } from './src/offline/answerSender';
            import { waitingAnswers } from './src/offline/answerStore';
            import { installNewBuild } from './src/utils/installUpdate';
            import { exportBundleToFile as exportBundle } from './src/utils/projectFiles';
            import PhoneGate from './src/components/phone/PhoneGate';
            import ThisPhoneSection from './src/components/settings/ThisPhoneSection';
            import AboutSection from './src/components/settings/AboutSection';
            import GlobalFlashcardReview from './src/components/GlobalFlashcardReview';
            import NewProjectModal from './src/components/NewProjectModal';
            import RouteChunk from './src/components/RouteChunk';
            import ConnectAIActions from './src/components/ConnectAIActions';
            import AddConnectionDialog from './src/components/settings/connections/AddConnectionDialog';
            import { failureText } from './src/components/settings/connections/providers';
            import ChatTurnError from './src/components/ChatTurnError';
            import { ConnectionLine } from './src/components/ConnectionLine';
            const Path = () => { const { pathname, search } = useLocation(); return createElement('i', { id: 'path', 'data-search': search }, pathname); };
            const mount = async (...children) => {
                const root = createRoot(document.getElementById('root'));
                await act(async () => { root.render(createElement(MemoryRouter, { initialEntries: [location.pathname + location.search] }, createElement(Path), ...children)); });
                return () => act(async () => { root.unmount(); });
            };
            window.gate = { api, setAuthRequiredHandler, setModelPermissionHandler, isUnreached, onPlanChanged, giveAnswer, waitingAnswers, useStore, phone, session, files, registerSW, canDownload, freshness, installNewBuild,
                PhoneGate, ThisPhoneSection, AboutSection, GlobalFlashcardReview, NewProjectModal, RouteChunk, ConnectAIActions, AddConnectionDialog, failureText, ChatTurnError, ConnectionLine, exportBundle, createElement, useState, act, mount };`,
        resolveDir: root, loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
    // Vite's folder reader: a page with an `extension` has one, else the call throws, as in every other suite.
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env.DEV': 'false', 'import.meta.glob': '__glob' },
    loader: { '.css': 'empty', '.svg': 'dataurl' },
})).outputFiles[0].text;

const tokens = async () => {
    const code = (await esbuild.build({ entryPoints: [join(root, 'src/utils/designTokens.ts')], bundle: true, write: false, format: 'esm' })).outputFiles[0].text;
    return import(`data:text/javascript,${encodeURIComponent(code)}`);
};
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const SIGNED_OUT = { status: 401, body: { error: 'Sign in again', authRequired: true, site: true } };

/**
 * One page. `native` is what the phone's part answers (absent: a browser): a
 * value, an Error it refuses with, or a function of what it was asked.
 * `answer(url, init)` is the server: { status, body }. `extension`: a client
 * module of the site's own (src/clientExtension.ts). `kept`: the answers the
 * phone kept at an earlier start, as its storage holds them. `look`: the theme
 * and accessibility choices an earlier visit left there. `p.system(query, on)`
 * is the device changing its own dark mode or contrast. `keeps`: a disk to
 * keep courses on, which never answers here.
 */
function page({ native = null, extension = null, kept = null, look = null, keeps = false, answer = () => ({ status: 200, body: {} }), at = '/' } = {}) {
    const p = {};
    // A reload is a navigation, which jsdom only reports.
    const reported = new VirtualConsole();
    reported.on('jsdomError', (e) => { if (/navigation/i.test(e.message)) p.reloads++; });
    const dom = new JSDOM('<!doctype html><html><head><meta name="build-id" content="own-build"></head><body><div id="root"></div></body></html>',
        { url: `https://learn.example${at}`, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: reported });
    const w = dom.window;
    Object.assign(p, { w, calls: [], fetched: [], workers: { registered: 0, unregistered: 0 }, caches: new Set(['terramentor-old']), xhr: [], clicked: [], revoked: 0, reloads: 0 });
    if (extension) w.__glob = (files) => (files.startsWith('./extensions/') ? { './extensions/site.ts': { default: extension } } : {});
    const asks = new Set(), system = new Set();
    w.matchMedia = (media) => {
        const heard = new Set();
        const list = { media, get matches() { return system.has(media); }, addEventListener: (_, cb) => { heard.add(cb); asks.add(list); }, removeEventListener: (_, cb) => { heard.delete(cb); }, tell: () => heard.forEach((cb) => cb({ matches: list.matches })) };
        return list;
    };
    p.system = (media, on) => {
        if (on) system.add(media); else system.delete(media);
        for (const list of asks) if (list.media === media) list.tell();
    };
    w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    w.Headers = Headers;
    w.Response = Response;
    w.isSecureContext = true;
    if (keeps) {
        w.indexedDB = { open: () => ({}) };
        w.document.head.insertAdjacentHTML('beforeend', '<meta name="study-engine" content="/a.js /a.wasm">');
    }
    const reg = { waiting: null, addEventListener() { }, unregister: async () => { p.workers.unregistered++; return true; } };
    Object.defineProperty(w.navigator, 'serviceWorker', {
        configurable: true,
        value: { controller: null, addEventListener() { }, register: async () => { p.workers.registered++; return reg; }, getRegistrations: async () => [reg], getRegistration: async () => reg },
    });
    w.caches = { keys: async () => [...p.caches], delete: async (k) => p.caches.delete(k) };
    w.fetch = async (url, init = {}) => {
        p.fetched.push([String(url), init.method ?? 'GET', init]);
        const { status = 200, body: said = {}, headers = {} } = answer(String(url), init);
        // A page that keeps an answer asks what this server can date before it sends it.
        const body = /\/api\/build$/.test(url) && status === 200 && !Object.keys(said).length ? { buildId: 'own-build', answerTimes: 2 }
            : /\/api\/projects$/.test(url) && status === 200 && !Object.keys(said).length ? []
            : /\/embeddings\/status/.test(url) && status === 200 ? { config: { enabled: false } } : said;
        // As server/answerTime.js: a taken answer that carries its name is said to be recorded.
        const word = status === 200 && new Headers(init.headers).has('X-Answer') ? { 'X-Answer-Outcome': 'recorded' } : {};
        const res = new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { ...word, ...headers } });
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
    w.URL.revokeObjectURL = () => { p.revoked++; };
    w.HTMLAnchorElement.prototype.click = function () { p.clicked.push([this.getAttribute('href'), this.getAttribute('download')]); };
    if (native) {
        const Phone = {};
        for (const [name, value] of Object.entries({
            account: { state: 'in', email: 'a@b.example', accountId: 'x' }, signIn: { started: true }, signOut: undefined, sessionEnded: undefined,
            ready: undefined, look: undefined, openFile: undefined, saveFile: { saved: true }, openOutside: undefined, shared: { file: null }, sharedDone: undefined, setDue: undefined,
            reminder: { on: false, time: '18:00', permission: 'ask' }, setReminder: ({ on, time }) => ({ on, time, permission: 'granted' }), openNotificationSettings: undefined,
            info: { platform: 'android', appVersion: '1.2.0', buildId: 'b', host: 'site.example' }, ...native,
        })) {
            Phone[name] = async (args) => {
                p.calls.push(args === undefined ? [name] : [name, args]);
                const said = typeof value === 'function' ? value(args) : value;
                if (said instanceof Error) throw said;
                return said;
            };
        }
        w.Capacitor = { Plugins: { Phone } };
    }
    // React's notes about updates outside act are noise here.
    w.console.error = () => { };
    w.console.warn = () => { };
    for (const [key, value] of kept ?? []) w.localStorage.setItem(key, value);
    for (const [key, value] of Object.entries(look ?? {})) w.localStorage.setItem(`terramentor-${key}`, JSON.stringify(value));
    w.eval(bundle);
    p.g = w.gate;
    p.named = (name) => p.calls.filter(([n]) => n === name);
    p.text = () => w.document.getElementById('root').textContent;
    p.settle = async () => { for (let i = 0; i < 5; i++) await p.g.act(async () => { await wait(); }); };
    p.button = (label) => [...w.document.querySelectorAll('button')].find((x) => (x.getAttribute('aria-label') ?? x.textContent).trim() === label);
    p.says = () => w.document.querySelector('[role="alert"]')?.textContent ?? null;
    p.at = () => w.document.getElementById('path').textContent;
    p.send = async (event, detail) => {
        await p.g.act(async () => { w.dispatchEvent(new w.CustomEvent(event, { detail })); });
        await p.settle();
    };
    /** The app goes to the background, or comes back. */
    p.show = async (visible) => {
        Object.defineProperty(w.document, 'visibilityState', { configurable: true, value: visible ? 'visible' : 'hidden' });
        await p.g.act(async () => { w.document.dispatchEvent(new w.Event('visibilitychange')); });
        await p.settle();
    };
    p.press = async (label) => {
        const b = p.button(label);
        if (!b || b.disabled) return false;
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
    check('a course is offered for download in a browser, never in the app, which has no worker to open it with',
        [null, {}].map((native) => page({ native, keeps: true }).g.canDownload()), [true, false]);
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
    const gate = async (native, answer, at) => {
        const p = page({ native, answer, at });
        const { mount, createElement, PhoneGate } = p.g;
        const App = () => createElement('p', null, 'THE APP');
        await mount(createElement(PhoneGate, null, createElement(App)));
        await p.settle();
        return p;
    };
    const browser = await gate(null);
    check('a browser goes straight to the app', /THE APP/.test(browser.text()), true);
    const NEW = 'Create an account', HAVE = 'I already have an account';
    for (const [state, ways] of [['out', { [NEW]: true, [HAVE]: false }], ['ended', { 'Sign in': false }]]) {
        const p = await gate({ account: { state } });
        check(`"${state}" at start: the start screen, and nothing asked of the site`,
            [/THE APP/.test(p.text()), [...p.w.document.querySelectorAll('button')].map((b) => b.textContent), p.fetched.length], [false, Object.keys(ways), 0]);
        for (const [words, create] of Object.entries(ways)) {
            await p.press(words);
            check(`  "${words}" opens the browser on ${create ? 'the page for a new account' : 'the sign-in page'}`, p.named('signIn').at(-1), ['signIn', { create }]);
        }
        for (const [words, create] of Object.entries(ways)) {
            const again = await gate({ account: { state } });
            await again.press(words);
            await again.press('Open the browser again');
            check(`  waiting after "${words}", the same page opens again`, again.named('signIn'), [['signIn', { create }], ['signIn', { create }]]);
        }
        check('  the screen has one heading', p.w.document.querySelectorAll('h1').length, 1);
    }
    {
        const p = await gate({ account: { state: 'out' } });
        // Each picture of the start screen plays on a tap, once, and is left to finish.
        const pictures = [...p.w.document.querySelectorAll('[data-picture]')];
        const playing = () => pictures.filter((g) => g.classList.contains('playing')).length;
        const tap = (g) => p.g.act(async () => { g.lastElementChild.dispatchEvent(new p.w.MouseEvent('click', { bubbles: true })); });
        const ends = (at) => p.g.act(async () => { for (const name of ['animationend', 'webkitAnimationEnd']) at.dispatchEvent(new p.w.Event(name, { bubbles: true })); });
        const seen = [pictures.length, playing()];
        for (const g of pictures) { await tap(g); seen.push(playing()); }
        await tap(pictures[0]);
        await ends(pictures[0].firstElementChild);
        seen.push(playing());
        for (const g of pictures) await ends(g);
        check('  every picture plays when tapped, until its own end', [...seen, playing()], [9, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 0]);
        check('  and they stay out of the way of a screen reader and the keyboard', [...p.w.document.querySelectorAll('svg[aria-hidden="true"] [data-picture]')].length === 9 && !p.w.document.querySelector('[data-picture][tabindex], [data-picture] [tabindex]'), true);
    }
    const START = 'Finish in the browser. Your courses then open here.';
    const waiting = await gate({ account: { state: 'out' } });
    await waiting.press(HAVE);
    const before = waiting.text().includes(START);
    await waiting.send('tm:signin', { code: 'denied' });
    check('a sign-in the person cancelled is not an error: the first screen again', [before, waiting.text().includes(START), waiting.says(), !!waiting.button(HAVE)], [true, false, null, true]);
    for (const [code, words] of [['offline', /could not reach the site/], ['failed', /sign-in did not finish/]]) {
        await waiting.press(HAVE);
        await waiting.send('tm:signin', { code });
        check(`a sign-in that ended with "${code}" says so, and stops waiting`, [words.test(waiting.says() ?? ''), waiting.text().includes(START), !!waiting.button(HAVE)], [true, false, true]);
    }
    const noBrowser = await gate({ account: { state: 'out' }, signIn: failing('no_app') });
    await noBrowser.press(NEW);
    check('no browser on the phone: said as that', /web browser/.test(noBrowser.says() ?? ''), true);

    const left = await gate({});
    await left.send('tm:account', { accountId: 'x' });
    const stays = /THE APP/.test(left.text());
    await left.send('tm:account', { accountId: null });
    check('signed out in the app itself: the start screen, not "your session ended"', [stays, /THE APP/.test(left.text()), /signed out/i.test(left.text()), left.named('sessionEnded').length], [true, false, false, 0]);

    await wait(150);
    check('the start screen is reported as a first screen too', waiting.named('ready').length, 1);

    // Until the app has said who is signed in, a request would go out with no session or the wrong one.
    const silent = page({ native: { account: () => new Promise(() => { }) } });
    const long = [];
    const timeout = silent.w.setTimeout.bind(silent.w);
    silent.w.setTimeout = (run, ms = 0) => (ms >= 1000 ? long.push(run) : timeout(run, ms));
    await silent.g.mount(silent.g.createElement(silent.g.PhoneGate, null, 'THE APP'));
    void silent.g.api.getSettings().catch(() => { });
    void silent.g.api.uploadAttachment(new silent.w.Blob(['x']), 'a.png').catch(() => { });
    await silent.settle();
    check('before the app has answered: nothing drawn, nothing sent', [silent.text(), silent.fetched.length, silent.xhr.length], ['/', 0, 0]);
    await silent.g.act(async () => { long.forEach((run) => run()); });
    await silent.settle();
    check('  one that never answers, or cannot, leaves it to the site', [/THE APP/.test(silent.text()), /THE APP/.test((await gate({ account: failing('failed') })).text())], [true, true]);

    const failed = await gate({ account: { state: 'out' }, signIn: failing('offline') });
    await failed.press(NEW);
    check('a sign-in that could not start says so and can be pressed again',
        [!!failed.w.document.querySelector('[role="alert"]')?.textContent, await failed.press(NEW), failed.named('signIn').length], [true, true, 2]);

    // Every kind of request can bring the answer.
    const kinds = {
        'a call': (api) => api.getSettings(),
        'the auth status': (_, g) => g.useStore.getState().loadAuth(),
        'a stream': (api) => api.attachTask('1').next(),
        'an upload': (api) => api.stageDocumentFiles([]),
        'an upload with progress': (api, g, p) => { const work = api.inspectAnkiDeck(new p.w.File(['x'], 'a.apkg')); p.xhr[0].finish(401, SIGNED_OUT.body); return work; },
    };
    for (const [name, go] of Object.entries(kinds)) {
        const p = await gate({}, (url) => (/auth\/status/.test(url) ? { body: { enabled: true, authenticated: false, site: true } }
            : /due-times/.test(url) ? {} : SIGNED_OUT));
        const before = /THE APP/.test(p.text());
        await p.g.act(async () => { await Promise.resolve(go(p.g.api, p.g, p)).catch(() => { }); await wait(5); });
        await p.settle();
        const asked = p.fetched.length;
        await p.g.api.getSettings().catch(() => { });
        check(`${name} signed out: told once, start screen, and no request after it`,
            [before, p.named('sessionEnded').length, /THE APP/.test(p.text()), p.fetched.length - asked], [true, 1, false, 0]);
    }

    // A library that is still waking answers the start's question too late.
    let woke = false;
    const waking = page({ answer: (url) => (/auth\/status/.test(url) ? (woke ? { body: { enabled: true, authenticated: true, site: true } } : { status: 504, body: {} }) : {}) });
    const again = [], soon = waking.w.setTimeout.bind(waking.w);
    waking.w.setTimeout = (run, ms = 0) => (ms >= 1000 ? again.push([run, ms]) : soon(run, ms));
    const auth = () => waking.g.useStore.getState();
    const asks = () => waking.fetched.filter(([url]) => /auth\/status/.test(url)).length;
    // A request sets its own timeout in the same list as it starts: that one is dropped at once.
    const retry = async (due) => {
        for (let i = 0; i < 40 && !again.some(([, ms]) => ms === due); i++) await wait(25);
        const next = again.find(([, ms]) => ms === due);
        next?.[0]();
        again.length = 0;
        await waking.settle();
        return next?.[1];
    };
    const start = auth().loadAuth();
    again.length = 0;
    await start;
    const opened = [auth().authChecked, auth().authExtra.site];
    const pauses = [await retry(1000), await retry(2000)];
    woke = true;
    pauses.push(await retry(4000));
    await wait(100);
    // The start, one more at once because the server itself is there, and the three after a pause.
    const asked = asks();
    check('a start that got no answer about signing in opens, and asks again until it has one', [opened, pauses, auth().authExtra.site, auth().authenticated, asked], [[true, undefined], [1000, 2000, 4000], true, true, 5]);
    check('  and no more after that', again.some(([, ms]) => ms === 8000), false);

    const p = await gate({});
    await wait(150);
    check('the first screen is reported once, with the build of the page', p.named('ready'), [['ready', { buildId: 'own-build' }]]);
    await p.g.act(async () => { await p.g.useStore.getState().setTheme('dark'); });
    await p.g.act(async () => { await p.g.useStore.getState().setTheme('system'); });
    check('the app is told the theme on the screen and whether that is the phone\'s own, at start and when it changes', p.named('look').map(([, o]) => o),
        [{ dark: false, followsPhone: true }, { dark: true, followsPhone: false }, { dark: false, followsPhone: true }]);
    // No settings are read before someone is in, so the page follows the device without them.
    const DARK = '(prefers-color-scheme: dark)';
    const turns = async (p, media) => {
        const root = p.w.document.documentElement, seen = [];
        for (const on of [true, false]) {
            await p.g.act(async () => { p.system(media, on); await wait(50); });
            seen.push([root.classList.contains('dark'), root.dataset.contrast]);
        }
        return seen;
    };
    const out = await gate({ account: { state: 'out' } });
    check('signed out, the start screen turns dark and light with the phone, and the app is told', [await turns(out, DARK), out.named('look').map(([, o]) => o.dark), out.fetched.length],
        [[[true, 'standard'], [false, 'standard']], [false, true, false], 0]);
    const locked = page({ look: { theme: { theme: 'light', themeChoice: 'system', accentRgb: '22 101 52' }, a11y: { contrast: 'more' } } });
    await locked.g.mount(locked.g.createElement(locked.g.PhoneGate, null, 'THE LOCK SCREEN'));
    check('  and so does a lock screen in a browser, in the contrast chosen before', await turns(locked, DARK), [[true, 'more'], [false, 'more']]);
    const accent = (p) => [p.w.document.documentElement.style.getPropertyValue('--accent-rgb'), JSON.parse(p.w.localStorage.getItem('terramentor-theme')).accentRgb];
    check('  with the accent it had, and nothing is sent', [accent(locked), locked.fetched.filter(([, method]) => method !== 'GET').length], [['22 101 52', '22 101 52'], 0]);
    const chosen = page({ look: { theme: { theme: 'light', themeChoice: 'system', accentColor: '#facc15', accentRgb: '1 2 3' } } });
    check('  the accent as chosen, not as it was painted', chosen.g.useStore.getState().accentColor, '#facc15');
    const first = page();
    await first.g.mount(first.g.createElement(first.g.PhoneGate, null, 'THE LOCK SCREEN'));
    check('  and one that was never here before', (await turns(first, DARK)).map(([dark]) => dark), [true, false]);
    await p.g.act(async () => { p.w.dispatchEvent(new p.w.Event('tm:review')); });
    const place = () => p.w.document.getElementById('path').textContent;
    const review = place(), listed = () => p.g.useStore.getState().todayTopicsOpen;
    const unasked = listed();
    await p.g.act(async () => { p.w.dispatchEvent(new p.w.Event('tm:today')); });
    check('a tapped reminder opens /review, or Today with its topics when some are planned', [review, unasked, place(), listed()], ['/review', false, '/', true]);
    const starts = async (at) => {
        const { w, g } = await gate({}, undefined, at);
        const path = w.document.getElementById('path');
        return [path.textContent + path.dataset.search, g.useStore.getState().todayTopicsOpen];
    };
    check('...also when it starts the app, and the address is a plain one again', [await starts('/?topics'), await starts('/')], [['/', true], ['/', false]]);
    check('signing out goes through the app, or says it is a browser',
        [await p.g.session.signOutOfApp(), p.named('signOut').length, await browser.g.session.signOutOfApp()], [true, 1, false]);

    // Answers this phone still keeps. The app empties the page's storage at a sign-out, and only there.
    const LESSON = ['lesson:12', { kind: 'lesson', feedItemId: 12, nodeId: 5 }];
    const kept = (p) => p.g.waitingAnswers().map((a) => a.body.key);
    const reads = async (consume) => {
        let here = null;
        const p = await gate({ signOut: () => { here = kept(p); } }, (url) => (/feed\/consume/.test(url) ? consume() : /api\/projects/.test(url) ? { body: [] } : {}));
        return { p, read: () => p.g.act(() => p.g.useStore.getState().consumeFeedCard(...LESSON)), atSignOut: () => here };
    };
    const over = await reads(() => SIGNED_OUT);
    await over.read();
    await over.p.settle();
    check('an answer refused because the session is over stays on the phone, for after the next sign-in', [kept(over.p), /THE APP/.test(over.p.text())], [['lesson:12'], false]);
    // The next start may open on another screen than Today, whose feed would send it.
    const next = page({ native: {}, answer: () => ({ body: {} }), kept: Object.entries(over.p.w.localStorage).filter(([key]) => key.startsWith('terramentor.answer.')) });
    await next.settle();
    await next.g.mount(next.g.createElement(next.g.PhoneGate, null, 'THE APP'));
    await next.settle();
    check('  and goes at the next start, once the app has said who is signed in', [kept(next), next.fetched.filter(([u]) => /feed\/consume/.test(u)).length], [[], 1]);
    let up = false;
    const late = await reads(() => { if (!up) throw new TypeError('Failed to fetch'); return {}; });
    const fetching = late.p.w.fetch;
    late.p.w.fetch = (url, init) => (up ? fetching(url, init) : Promise.reject(new TypeError('Failed to fetch')));
    await late.read();
    const waits = kept(late.p);
    up = true;
    await late.p.g.act(() => late.p.g.session.signOutOfApp());
    check('an answer that waits for a connection is sent before the app signs out', [waits, late.atSignOut(), late.p.fetched.filter(([u]) => /feed\/consume/.test(u)).length], [['lesson:12'], [], 1]);
    up = false;
    await late.read();
    up = true;
    const clock = late.p.w.setTimeout.bind(late.p.w), later = [];
    late.p.w.setTimeout = (run, ms = 0) => (ms >= 1000 ? later.push(run) : clock(run, ms));
    late.p.w.fetch = (url, init) => (/feed\/consume/.test(String(url)) ? new Promise(() => { }) : fetching(url, init));
    const leaving = late.p.g.session.signOutOfApp();
    await late.p.settle();
    const held = late.p.named('signOut').length;
    later.forEach((run) => run());
    const asking = (p) => p.g.useStore.getState().confirmDialog.isOpen;
    const say = (p, yes) => p.g.act(async () => { p.g.useStore.getState().hideConfirm(yes); });
    await late.p.settle();
    const thenAsked = [asking(late.p), late.p.named('signOut').length];
    await say(late.p, true);
    await leaving;
    check('  a site that never answers it holds the sign-out for a moment, then the learner is asked', [held, thenAsked, late.p.named('signOut').length], [1, [true, 1], 2]);

    {
        // Signing out empties this phone's storage, so an answer the site could not save is not dropped without a word.
        const failingSite = async (kind = 'lesson') => {
            const r = await reads(() => ({ status: 500, body: { error: 'disk full' } }));
            if (kind === 'lesson') await r.read();
            else await r.p.g.act(() => { void r.p.g.giveAnswer({ kind, method: 'POST', path: '/study-time', body: { seconds: 60 }, subject: kind }); });
            await r.p.settle();
            const left = r.p.g.session.signOutOfApp().then(() => 'left', (e) => e.code);
            await r.p.settle();
            return { p: r.p, left };
        };
        const stays = await failingSite();
        const question = asking(stays.p);
        await say(stays.p, false);
        check('an answer the site could not save: asked first, and "no" stays signed in with it', [question, await stays.left, stays.p.named('signOut').length, kept(stays.p)], [true, 'cancelled', 0, ['lesson:12']]);
        const goes = await failingSite();
        await say(goes.p, true);
        check('  "yes" signs out', [await goes.left, goes.p.named('signOut').length], ['left', 1]);
        const minutes = await failingSite('study-time');
        check('  minutes alone are not asked about', [asking(minutes.p), await minutes.left], [false, 'left']);
        const gone = await reads(() => ({ status: 500, body: {} }));
        await gone.read();
        await gone.p.settle();
        const sends = () => gone.p.fetched.filter(([u]) => /feed\/consume/.test(u)).length, sent = sends();
        await gone.p.g.act(() => gone.p.g.session.signOutOfApp({ accountGone: true }));
        check('  nor is anything asked or sent once the account is deleted', [asking(gone.p), sends() - sent, gone.p.named('signOut').length], [false, 0, 1]);
        // With no way to the site the app cannot sign out at all, so it does not ask what to lose for it.
        const cut = await reads(() => ({}));
        cut.p.w.fetch = () => Promise.reject(new TypeError('Failed to fetch'));
        await cut.read();
        const offline = cut.p.g.session.signOutOfApp().then(() => 'left', (e) => e.code);
        await cut.p.settle();
        check('  without a connection it says so instead, and the answer stays', [asking(cut.p), asking(cut.p) || await offline, cut.p.named('signOut').length, kept(cut.p)], [false, 'offline', 0, ['lesson:12']]);
        // The connection went a moment ago and nothing has noticed: the last send hangs, and only then is it known.
        const fades = await reads(() => ({ status: 500, body: { error: 'disk full' } }));
        await fades.read();
        await fades.p.settle();
        const ticks = fades.p.w.setTimeout.bind(fades.p.w), due = [];
        fades.p.w.setTimeout = (run, ms = 0) => (ms >= 1000 ? due.push(run) : ticks(run, ms));
        fades.p.w.fetch = (url) => (/feed\/consume/.test(String(url)) ? new Promise(() => { }) : Promise.reject(new TypeError('Failed to fetch')));
        const fading = fades.p.g.session.signOutOfApp().then(() => 'left', (e) => e.code);
        await fades.p.settle();
        due.forEach((run) => run());
        await fades.p.settle();
        check('  nor when the connection was lost without the app knowing yet', [asking(fades.p), asking(fades.p) || await fading, fades.p.named('signOut').length, kept(fades.p)], [false, 'offline', 0, ['lesson:12']]);
        // One just given, its first send still under way.
        const slow = await reads(() => ({}));
        let arrive;
        slow.p.w.fetch = ((was) => async (url, init) => { if (/feed\/consume/.test(String(url))) await new Promise((r) => { arrive = r; }); return was(url, init); })(slow.p.w.fetch);
        await slow.p.g.act(async () => { void slow.p.g.useStore.getState().consumeFeedCard(...LESSON); });
        await slow.p.settle();
        const goesOn = slow.p.g.session.signOutOfApp().then(() => 'left', (e) => e.code);
        await slow.p.settle();
        const early = [asking(slow.p), slow.p.named('signOut').length];
        arrive();
        await slow.p.settle();
        check('  an answer on its way is waited for, and then there is nothing to ask', [early, asking(slow.p), asking(slow.p) || await goesOn], [[false, 0], false, 'left']);
        let back = false;
        const ends = await reads(() => SIGNED_OUT);
        ends.p.w.fetch = ((was) => (url, init) => (back || !/feed\/consume/.test(String(url)) ? was(url, init) : Promise.reject(new TypeError('Failed to fetch'))))(ends.p.w.fetch);
        await ends.read();
        back = true;
        const ended = await ends.p.g.act(() => ends.p.g.session.signOutOfApp().then(() => 'left', (e) => e.code));
        await ends.p.settle();
        check('  a session that turns out to be over shows the start screen, with the answer kept and no question nobody sees',
            [ended, asking(ends.p), kept(ends.p), /THE APP/.test(ends.p.text())], ['cancelled', false, ['lesson:12'], false]);
    }

    // A client extension reads the store, and the session reads the extension: whichever is asked for first, the page starts.
    const startsFrom = async (first) => {
        const code = (await esbuild.build({
            stdin: { contents: `import '${first}'; window.started = true;`, resolveDir: root }, bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
            define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env.DEV': 'false', 'import.meta.glob': '__glob' }, loader: { '.css': 'empty', '.svg': 'dataurl' },
            plugins: [{ name: 'extension', setup: (b) => b.onLoad({ filter: /[\\/]clientExtension\.ts$/ }, ({ path }) => ({ contents: `import './store';\n${readFileSync(path, 'utf8')}`, loader: 'ts' })) }],
        })).outputFiles[0].text;
        const { w } = page();
        try { w.eval(code); } catch (e) { return e.message; }
        return w.started;
    };
    check('with an extension that reads the store, the page starts whichever of the two comes first', [await startsFrom('./src/phoneSession'), await startsFrom('./src/store')], [true, true]);
}

section('signed out in a browser');
{
    const drive = async (native, takes) => {
        const asked = [];
        let locks = 0;
        const p = page({ native, extension: { onSignedOut: (body) => { asked.push(body.site); return takes; } }, answer: () => SIGNED_OUT });
        if (native) await p.g.session.askPhoneSession();
        p.g.setAuthRequiredHandler(() => { locks++; });
        const work = p.g.api.uploadAttachment(new p.w.Blob(['x']), 'a.png').catch(() => { });
        await p.g.api.getSettings().catch(() => { });
        p.xhr[0].finish(401, SIGNED_OUT.body);
        await work;
        return [asked, locks];
    };
    check('a call and an attachment each ask the site\'s own module, which may take it', await drive(null, true), [[true, true], 0]);
    check('  when it does not, the lock screen comes up', await drive(null, false), [[true, true], 2]);
    check('  in the app it is never asked', await drive({}, true), [[], 0]);
}

{
    // public/theme-boot.js, before the first paint, with no cached theme.
    const boot = (Capacitor, dark) => {
        const attributes = new Set(), classes = new Set();
        runInNewContext(readFileSync(join(root, 'public/theme-boot.js'), 'utf8'), {
            window: { Capacitor, matchMedia: (q) => ({ matches: dark && q.includes('dark') }) },
            document: { documentElement: { setAttribute: (k) => attributes.add(k), classList: { toggle: (c, on) => on ? classes.add(c) : classes.delete(c) }, style: {} } },
            localStorage: { getItem: () => null },
        });
        return [attributes.has('data-phone-app'), classes.has('dark'), attributes.has('data-starting')];
    };
    check('before a library is known the page is dark when the device is, in the app and in a browser',
        [boot({}, true), boot({}, false), boot(undefined, true)].map(([, dark]) => dark), [true, false, true]);
    check('  the app\'s start-up mark stands from the first paint, in the app only', [boot({}, true), boot(undefined, true)].map(([app, , mark]) => [app, mark]), [[true, true], [false, false]]);
}

{
    // The phone shows its own start-up screen, then the page: one mark in one place on one colour.
    const res = 'mobile/android/app/src/main/res';
    const made = mkdtempSync(join(tmpdir(), 'tm-icon-'));
    try {
        const page = join(made, 'start-mark.svg');
        execFileSync(process.execPath, [join(root, 'mobile/tools/make-icon.mjs'), '--out', join(made, 'res'), '--page', page]);
        const files = readdirSync(join(made, 'res'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
            .map((f) => relative(join(made, 'res'), join(f.parentPath, f.name)).replaceAll('\\', '/'));
        const lf = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
        check('the app\'s icons are the ones its drawing gives', [files.length, files.filter((f) => lf(join(made, 'res', f)) !== read(`${res}/${f}`))], [9, []]);
        check('  and so is the mark the page draws while it starts', lf(page) === read('src/assets/start-mark.svg'), true);
    } finally { rmSync(made, { recursive: true, force: true }); }
    const css = read('src/index.css');
    const rule = css.match(/html\[data-starting\]::after \{[^}]*\}/)?.[0] ?? '';
    check('  at the size of the phone\'s own, in the middle', [/width: 288px;\s+height: 288px;/.test(rule), /inset: 0;/.test(rule), /margin: auto;/.test(rule)], [true, true, true]);
    // A file of its own is asked for by the first paint and missing from it: an empty page between the two marks.
    // Vite writes a drawing under 4 KiB that the stylesheet names by a relative path into the stylesheet.
    check('  inside the stylesheet, so the first paint has it', [/url\("\.\/assets\/start-mark\.svg"\)/.test(rule), statSync(join(root, 'src/assets/start-mark.svg')).size < 4096, /assetsInlineLimit/.test(read('vite.config.ts'))], [true, true, false]);
    // The app's own colours are the client's tokens without a tint, by day and by night.
    const { BG_TOKENS, TEXT_TOKENS, BORDER_TOKENS } = await tokens();
    const ramp = Object.fromEntries([...css.matchAll(/--c-(?:slate-)?(white|\d+): (\d+) (\d+) (\d+);/g)].reverse()
        .map(([, name, ...rgb]) => [name, `#${rgb.map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`]));
    const blue = [...css.matchAll(/--accent-fg-rgb: (\d+) (\d+) (\d+);/g)].map(([, ...rgb]) => `#${rgb.map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`);
    const want = (mode) => ({ page: ramp[BG_TOKENS.canvas[mode]], card: ramp[BG_TOKENS.surface[mode]], ink: ramp[TEXT_TOKENS.strong[mode]], ink_soft: ramp[TEXT_TOKENS.secondary[mode]], count: blue[mode], line: ramp[BORDER_TOKENS.line[mode]] });
    const has = (folder) => Object.fromEntries([...read(`${res}/${folder}/colors.xml`).matchAll(/<color name="(\w+)">(#\w+)</g)].map(([, name, hex]) => [name, hex.toLowerCase()]));
    check('  the app around the page has the page\'s colours', [has('values'), has('values-night')], [want(0), want(1)]);
}

section('no connection');
{
    const line = async (native) => {
        const p = page({ native, answer: () => { throw new TypeError('Failed to fetch'); } });
        if (native) await p.g.session.askPhoneSession();
        await p.g.mount(p.g.createElement(p.g.ConnectionLine));
        await p.g.act(async () => { await p.g.api.getDueTimes().catch(() => { }); });
        await p.settle();
        return p.w.document.querySelector('[data-connection-line]')?.textContent ?? '';
    };
    // One key for both: a hosted site says it in its own words through its texts, which the app carries too.
    const inApp = await line({});
    check('the line under the header comes up in the app, from the text a site can replace', [/^Can't reach Terramentor/.test(inApp), inApp], [true, await line()]);
}

section('leaving for OpenRouter');
{
    const p = page({ native: {} });
    await p.g.mount(p.g.createElement(p.g.ConnectAIActions, { returnTo: '/' }));
    await p.press('Open the website');
    check('the app opens the site in the browser and asks for no return', [p.named('openOutside'), p.fetched.length],
        [[['openOutside', { url: 'https://site.example/settings#ai' }]], 0]);
}

section('nobody is sent to pay elsewhere');
{
    const said = async (native) => {
        const p = page({ native });
        const { createElement, AddConnectionDialog, ChatTurnError } = p.g;
        const at = (props) => createElement(AddConnectionDialog, { kinds: {}, onClose() { }, onDone() { }, open: true, ...props });
        const failure = { message: 'failed (402): {"error":{"message":"Insufficient credits"}}', status: 402, endpoint: 'https://openrouter.ai/api/v1/chat/completions' };
        const close = await p.g.mount(at({ initialKind: 'openrouter' }));
        await p.settle();
        const form = p.w.document.body.textContent;
        const way = !!p.button(native ? 'Open the website' : 'Sign in with OpenRouter');
        const limit = [...p.w.document.querySelectorAll('a')].some((a) => /openrouter\.ai\/settings/.test(a.href));
        await close();
        const back = await p.g.mount(at({}));
        await p.settle();
        const offered = [...p.w.document.querySelectorAll('ul[aria-labelledby] button')].map((b) => b.textContent);
        const chatgpt = [offered.length, /ChatGPT|Log in on their own page/.test(p.w.document.body.textContent), offered.some((b) => b.includes('OpenRouter'))];
        await back();
        const stop = await p.g.mount(createElement(ChatTurnError, { failure, message: failure.message, onRetry() { }, onDismiss() { } }));
        const links = [...p.w.document.querySelectorAll('a')].map((a) => a.href);
        const retry = !!p.button('Try again');
        const why = p.text().match(/[^/.]*out of credit\.( Add credit there)?/)?.[0];
        await stop();
        const tested = p.g.failureText('credit');
        return [/add credit on openrouter/.test(form), /paid as you use/.test(form), /Or paste a key you already have/.test(form), way, limit, chatgpt, links, retry, why, tested];
    };
    check('the app names no price and sends nobody to add credit', await said({}), [false, false, true, true, false, [10, false, true], [], true, 'The account at the AI provider is out of credit.', 'The account at the AI provider is out of credit.']);
    check('a browser says what OpenRouter costs and links its credits page', await said(null),
        [true, true, true, true, true, [11, true, true], ['https://openrouter.ai/settings/credits'], true, 'Your OpenRouter account is out of credit. Add credit there', "The key works, but the account has no credit left. Add credit on the provider's site, then test again."]);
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
    const p = page({ native: {} });
    const errors = [];
    p.g.files.watchFileLinks((e) => errors.push(e.message));
    check('a file of the site in a new tab opens in the phone', [link(p, '<a href="/api/documents/7/original#page=3" target="_blank"><b>x</b></a>'), p.named('openFile')],
        [true, [['openFile', { path: '/api/documents/7/original' }]]]);
    link(p, '<a href="/api/activity/export?tz=UTC" download>x</a>');
    link(p, '<a href="/site/export/library.zip" download="Library.zip">x</a>');
    await wait(5);
    check('a download is fetched by the app, never into the page', [p.named('saveFile'), p.fetched.length],
        [[['saveFile', { name: '', path: '/api/activity/export?tz=UTC' }], ['saveFile', { name: 'Library.zip', path: '/site/export/library.zip' }]], 0]);
    check('other links are left alone', [link(p, '<a href="https://elsewhere.example/" target="_blank">x</a>'), link(p, '<a href="/projects">x</a>'), link(p, '<a href="/site/logo.svg" download>x</a>')], [false, false, false]);
    check('a blob is saved, and its answer is the phone\'s', [await p.g.files.saveBlob(new p.w.Blob(['hi'], { type: 'text/plain' }), 'codes.txt'), p.named('saveFile')[2]],
        [true, ['saveFile', { name: 'codes.txt', type: 'text/plain', base64: 'aGk=' }]]);
    const no = page({ native: { openFile: failing('no_app'), saveFile: { saved: false } } });
    const said = [];
    no.g.files.watchFileLinks((e) => said.push(e.message));
    link(no, '<a href="/api/documents/7/original" target="_blank">x</a>');
    await wait(5);
    check('a file that cannot be opened is said, and a cancelled save is not a save',
        [said, await no.g.files.saveBlob(new no.w.Blob(['hi']), 'a')], [['No app on this phone can open this file.'], false]);

    const bundle = page({ native: {} });
    bundle.g.useStore.setState({ projects: [] });
    check('a course with its files is fetched by the app too: in the page it can be too big to hand over',
        [await bundle.g.exportBundle(4, { includeNotes: true }).catch((e) => e.message), bundle.fetched.length, bundle.named('saveFile')],
        [true, 0, [['saveFile', { name: '', path: '/api/export/4/bundle?includeNotes=true&includeProgress=false&includeResources=true' }]]]);
    const twice = page({ native: { saveFile: failing('busy') } });
    twice.g.files.watchFileLinks((e) => said.push(e.message));
    link(twice, '<a href="/api/activity/export" download>x</a>');
    await wait(5);
    check('a second press while the first is being saved says nothing', said.length, 1);
    // The app's own fetch met a session that is over: the page asks, and the start screen takes over.
    const over = page({ native: { saveFile: failing('denied') }, answer: (url) => (/auth\/status/.test(url) ? { body: { enabled: true, authenticated: false, site: true } } : { body: {} }) });
    await over.g.mount(over.g.createElement(over.g.PhoneGate, null, 'THE APP'));
    await over.settle();
    link(over, '<a href="/api/activity/export" download>x</a>');
    await over.settle();
    check('a download refused as signed out leads to the start screen, without an error', [!!over.button('Sign in'), over.g.useStore.getState().toasts.length], [true, 0]);
    const ended = page({ native: { saveFile: failing('denied') }, answer: (url) => (/auth\/status/.test(url) ? { body: { enabled: true, authenticated: false, site: true } } : { body: {} }) });
    await ended.g.mount(ended.g.createElement(ended.g.PhoneGate, null, 'THE APP'));
    await ended.settle();
    await ended.g.exportBundle(4, {}).catch(() => { });
    await ended.settle();
    check('  and so does a course export', !!ended.button('Sign in'), true);

    const b = page();
    b.g.files.watchFileLinks(() => { });
    check('a browser keeps its link', link(b, '<a href="/api/documents/7/original" target="_blank">x</a>'), false);
    const saved = b.g.files.saveBlob(new b.w.Blob(['hi']), 'a.txt');
    check('and its save is the press it was, in the same moment', b.clicked, [['blob:https://learn.example/1', 'a.txt']]);
    check('  counted as saved, and its address is good after the press', [await saved, b.revoked], [true, 0]);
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
    const may = [p.g.freshness.canReloadNow()];
    const sending = [p.g.api.uploadAttachment(new p.w.Blob(['x']), 'a.png'), p.g.api.uploadDocumentFiles([new p.w.File(['x'], 'b.pdf')], { projectId: 3 })];
    may.push(p.g.freshness.canReloadNow());
    await sending[1];
    may.push(p.g.freshness.canReloadNow());
    p.xhr.at(-1).onerror();
    await sending[0].catch(() => { });
    check('the page does not load itself again while a file is on its way', [...may, p.g.freshness.canReloadNow()], [true, false, false, true]);
    const attach = (end) => { const sent = p.g.api.uploadAttachment(new p.w.Blob(['x']), 'a.png'); end(p.xhr.at(-1)); return Promise.race([sent.catch((e) => e.message), wait(500).then(() => 'still waiting')]); };
    const large = await attach((x) => x.finish(413, { error: 'Files can be 20 MB.', reason: 'too_many' }));
    check('a file the server will not take is an answer with its reason', large, { ok: false, name: 'a.png', reason: 'too_many', error: 'Files can be 20 MB.' });
    check('a dropped connection ends the upload', await attach((x) => x.onerror?.()), 'The upload could not reach the app.');
    const percent = [];
    void p.g.api.inspectAnkiDeck(new p.w.File(['x'], 'a.apkg'), (n) => percent.push(n)).catch(() => { });
    p.xhr.at(-1).upload.onprogress({ lengthComputable: true, loaded: 1, total: 4 });
    check('an Anki deck reports it in percent', percent, [25]);
}
{
    // The iPhone's web view loses a file's bytes on their way to the app, so the page hands the form over in pieces.
    const site = { answers: [], headers: { 'Content-Type': 'application/json' } };
    const iphone = async (native = {}) => {
        const p = page({ native: { uploadStart: { id: 'u1' }, uploadPart: undefined, uploadDrop: undefined, uploadSend: () => ({ status: 200, headers: site.headers, body: '{"documents":[]}', ...site.answers.shift() }), ...native } });
        await p.g.session.askPhoneSession();
        return p;
    };
    const within = (work) => Promise.race([work, wait(1000).then(() => 'still waiting')]);
    const MIB = 1024 * 1024;
    const bytes = Buffer.alloc(2 * MIB + 5, 7);
    bytes.write('%PDF-1.7');
    let p = await iphone();
    const plans = [];
    p.g.onPlanChanged(() => plans.push('plan'));
    const said = await p.g.api.uploadDocumentFiles([new p.w.File([p.w.Uint8Array.from(bytes)], 'big.pdf', { type: 'application/pdf' }), new p.w.File([], 'empty'), new p.w.File(['ab'], 'b.txt', { type: 'text/plain' })], { projectId: 3 });
    const start = p.named('uploadStart')[0]?.[1];
    check('on an iPhone a form goes through the app, file by file', [start?.path, start?.zone, start?.parts, said, p.fetched.length, p.xhr.length], ['/api/documents/upload', Intl.DateTimeFormat().resolvedOptions().timeZone, [
        { name: 'files', filename: 'big.pdf', type: 'application/pdf', size: bytes.length }, { name: 'files', filename: 'empty', type: 'application/octet-stream', size: 0 }, { name: 'files', filename: 'b.txt', type: 'text/plain', size: 2 },
        { name: 'projectId', value: '3' }], { documents: [] }, 0, 0]);
    const pieces = p.named('uploadPart').map(([, { part, base64 }]) => [part, Buffer.from(base64, 'base64')]);
    check('  in pieces, in order and whole', [pieces.map(([part, b]) => [part, b.length]), Buffer.concat(pieces.filter(([part]) => part === 0).map(([, b]) => b)).equals(bytes), String(pieces.at(-1)?.[1])], [[[0, MIB], [0, MIB], [0, 5], [2, 2]], true, 'ab']);
    await p.g.api.importBundle(new p.w.File(['x'], 'a.zip'));
    await p.g.api.updateCoverSet(5, {}).catch(() => { });
    check('  and a write that moves what is due is told, a picture with fewer parts too', plans, ['plan', 'plan']);

    site.answers = [{ status: 403, headers: { ...site.headers, 'X-Model-Permission': 'needed' }, body: '{"error":"Not yet"}' }];
    let asked = 0;
    p.g.setModelPermissionHandler(async () => { asked++; return 'allowed'; });
    await p.g.api.gradePaperAttempt(4, new p.w.Blob(['x'], { type: 'image/jpeg' }));
    check('  a form that waits for the yes to the model is sent again after it', [asked, p.named('uploadStart').slice(2).map(([, { path, parts }]) => [path, parts[0].filename])], [1, [['/api/paper/4/grade', 'scan.jpg'], ['/api/paper/4/grade', 'scan.jpg']]]);

    let refuse = () => { };
    p = await iphone({ uploadSend: () => new Promise((_, no) => { refuse = no; }) });
    const seen = [];
    const stop = new p.w.AbortController();
    const work = p.g.api.uploadAttachment(new p.w.Blob(['x']), 'a.png', { onProgress: (f) => seen.push(f), signal: stop.signal }).catch((e) => e.name);
    await p.settle();
    await p.send('tm:upload', { id: 'another', fraction: 0.9 });
    await p.send('tm:upload', { id: 'u1', fraction: 0.25 });
    stop.abort();
    refuse(failing('failed'));
    check('  its progress is its own, and a stop drops it', [seen, await within(work), p.named('uploadDrop')], [[0.25], 'AbortError', [['uploadDrop', { id: 'u1' }]]]);

    const refused = async (code, at = 'uploadSend') => { p = await iphone({ [at]: failing(code) }); return within(p.g.api.uploadAttachment(new p.w.Blob(['x']), 'a.png').then((r) => r.reason, (e) => [e.message, p.g.isUnreached(e)])); };
    check('  no connection is no answer; what the app cannot do is not', [await refused('offline'), await refused('failed'), await refused('too_big', 'uploadStart')],
        [['The upload could not reach the app.', true], ['The upload could not reach the app.', false], 'too_large']);
    site.answers = [{ status: 401, body: JSON.stringify(SIGNED_OUT.body) }];
    p = await iphone();
    await within(p.g.api.uploadAttachment(new p.w.Blob(['x']), 'a.png').catch(() => { }));
    await p.settle();
    check('  and a session that is over ends in the app', p.named('sessionEnded').length, 1);
}

const COURSES = [
    { id: 1, name: 'Physics', status: 'active', color: '#6366f1', icon: 'atom' },
    { id: 2, name: 'Old Greek', status: 'archived', color: '#6366f1', icon: 'book' },
];
const READ = { ok: true, id: 'st1', title: 'Physics.pdf', suggestedTitle: 'Physics', titleFrom: 'name', file_size: 4, char_count: 40, page_count: 1, structure: { method: 'none', topCount: 0 } };

section('a file shared with the app');
{
    /**
     * The signed-in app with files waiting in the phone, as the native part
     * keeps them: one at a time, each ask gives a new address and ends the
     * last one, and the file stays until it is let go by its id.
     */
    const app = async ({ file = 's1', courses = COURSES, native = {}, answer = () => null } = {}, ...inside) => {
        let held = file, turn = 0, good = '';
        const p = page({
            native: {
                shared: () => ({ file: held ? { id: held, name: `${held}.pdf`, size: 2048, url: (good = `/__app/shared/${++turn}`) } : null }),
                sharedDone: ({ id }) => { if (id === held) held = null; },
                ...native,
            },
            answer: (url, init) => answer(url, init) ?? (/^\/__app/.test(url) ? { status: url === good ? 200 : 404, body: '%PDF' }
                : /documents\/staged$/.test(url) ? { body: { documents: [READ] } } : { body: /languages/.test(url) ? [] : {} }),
        });
        p.share = async (id) => { held = id; await p.send('tm:shared'); };
        p.g.useStore.setState({ projects: courses, projectsLoaded: true, welcome: 'done', authChecked: true });
        const { mount, createElement, PhoneGate } = p.g;
        await mount(createElement(PhoneGate, null, createElement('p', null, 'THE APP'), ...inside.map((make) => make(p.g))));
        await p.settle();
        p.titles = () => [...p.w.document.querySelectorAll('[role="dialog"] h2')].map((h) => h.textContent);
        p.dialog = () => p.w.document.querySelector('[role="dialog"]')?.textContent ?? '';
        p.sent = () => p.xhr.map((x) => [x.at[1], x.body.getAll('files').map((f) => f.name), x.body.get('projectId')]);
        /** The window's own way out, and yes to losing what is in it. */
        p.close = async () => {
            await p.press('Close dialog');
            await p.g.act(async () => { p.g.useStore.getState().hideConfirm(true); });
            await p.settle();
        };
        p.finish = async (i, status, body) => { await p.g.act(async () => { p.xhr[i]?.finish(status, body); }); await p.settle(); };
        return p;
    };
    const added = { documents: [{ ok: true, id: 9, title: 's1.pdf' }] };

    let p = await app();
    check('one waiting at start is asked about: its name and size, a new course or one of the courses',
        [/s1\.pdf/.test(p.dialog()), /2 KB/.test(p.dialog()), !!p.button('Physics'), !!p.button('Old Greek'), p.named('sharedDone').length], [true, true, true, false, 0]);
    await p.press('Physics');
    check('a course takes it through its own upload', p.sent(), [['/api/documents/upload', ['s1.pdf'], '1']]);
    check('  it is kept until it is there', p.named('sharedDone').length, 0);
    await p.finish(0, 200, added);
    check('  then let go, and the course\'s files open', [p.named('sharedDone'), p.at(), p.titles()], [[['sharedDone', { id: 's1' }]], '/project/1/vault', []]);

    p = await app();
    await p.press('Physics');
    await p.g.act(async () => { p.xhr[0]?.onerror(); });
    await p.settle();
    const kept = [/could not reach the site/.test(p.says() ?? ''), p.named('sharedDone').length];
    await p.press('Try again');
    check('an upload that fails keeps the file and sends it again', [kept, p.sent().map(([, names]) => names)], [[true, 0], [['s1.pdf'], ['s1.pdf']]]);

    // A library with no room refuses a file and nothing is wrong with it: it is asked about again, not let go.
    const full = (id) => ({ ok: false, title: `${id}.pdf`, status: 'failed', reason: 'no_room', error: 'Gate: 99.5 of 100 MB used.' });
    p = await app();
    await p.share('s2');
    await p.press('Physics');
    await p.finish(0, 200, { documents: [added.documents[0], full('s2')] });
    const refusal = [/99\.5 of 100 MB/.test(p.says() ?? ''), /s2\.pdf/.test(p.dialog()), /s1\.pdf/.test(p.dialog()), p.at(),
        p.named('sharedDone').map(([, a]) => a.id), p.g.useStore.getState().toasts.map((t) => t.type)];
    await p.press('Try again');
    await p.finish(1, 200, { documents: [{ ok: true, id: 10, title: 's2.pdf' }] });
    check('a file the library has no room for stays in the question with the reason, and Try again sends it alone',
        [refusal, p.sent()[1]?.[1], p.named('sharedDone').map(([, a]) => a.id), p.at()], [[true, true, false, '/', ['s1'], ['success']], ['s2.pdf'], ['s1', 's2'], '/project/1/vault']);

    // A list longer than the screen, chosen from near its end.
    p = await app();
    const pane = [...p.w.document.querySelectorAll('[role="dialog"] *')].find((e) => /overflow-y-auto/.test(e.className));
    Object.defineProperty(p.w.HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return this.parentElement === pane ? 1400 : 0; } });
    if (pane) {
        Object.defineProperties(pane, { scrollHeight: { value: 1432 }, clientHeight: { value: 532 } });
        pane.scrollTop = 900;
    }
    await p.press('Physics');
    check('  what follows is as tall as the question was on the screen, and read from its top', [pane?.firstElementChild?.style.minHeight, pane?.scrollTop], ['500px', 0]);

    let gone = false;
    p = await app({ answer: () => { if (gone) throw new TypeError('Failed to fetch'); return null; } });
    await p.press('Physics');
    gone = true;
    await p.g.act(async () => { p.xhr[0]?.onerror(); });
    await p.settle();
    await p.press('Back');
    check('  with no connection the question says so, and nothing in it can be pressed but Cancel',
        [/could not reach the site/.test(p.dialog()), p.button('Physics')?.disabled, p.button('Cancel')?.disabled], [true, true, false]);

    p = await app();
    await p.press('Cancel');
    check('closing the question lets the file go and sends nothing', [p.named('sharedDone'), p.titles(), p.xhr.length], [[['sharedDone', { id: 's1' }]], [], 0]);

    p = await app();
    await p.share('s2');
    const both = [/s1\.pdf/.test(p.dialog()), /s2\.pdf/.test(p.dialog())];
    await p.press('Physics');
    await p.finish(0, 200, added);
    check('a second file joins the question, and both are added', [both, p.sent()[0]?.[1], p.named('sharedDone').map(([, a]) => a.id)], [[true, true], ['s1.pdf', 's2.pdf'], ['s1', 's2']]);

    // More than one request carries (20): what is in the course by then is not sent twice.
    const many = Array.from({ length: 21 }, (_, i) => `s${i + 1}`);
    const twenty = { documents: many.slice(0, 20).map((id, i) => ({ ok: true, id: i + 1, title: `${id}.pdf` })) };
    const halfWay = async () => {
        const p = await app();
        p.vault = 0;
        p.w.addEventListener('terramentor:vault-changed', () => { p.vault++; });
        for (const id of many.slice(1)) await p.share(id);
        await p.press('Physics');
        await p.finish(0, 200, twenty);
        return p;
    };
    p = await halfWay();
    await p.g.act(async () => { p.xhr[1]?.onerror(); });
    await p.settle();
    await p.press('Try again');
    check('of many files, Try again sends only those that did not arrive', [p.sent().map(([, names]) => names.length), p.sent()[2]?.[1], p.named('sharedDone').length], [[20, 1, 1], ['s21.pdf'], 20]);
    p = await halfWay();
    await p.press('Cancel');
    check('  stopped half way: what is in the course is said, and the rest is asked about again',
        [p.g.useStore.getState().toasts.map((t) => t.type), p.vault, p.at(), /s21\.pdf/.test(p.dialog()), /s20\.pdf/.test(p.dialog()), !!p.button('Physics')], [['success'], 1, '/', true, false, true]);

    p = await app();
    await p.press('Physics');
    await p.share('s2');
    const apart = p.sent()[0]?.[1];
    await p.finish(0, 200, added);
    check('one that comes while another is sent is asked about after it', [apart, /s2\.pdf/.test(p.dialog()), /s1\.pdf/.test(p.dialog()), !!p.button('Physics')], [['s1.pdf'], true, false, true]);

    // Two asks at once would end the first one's address before it is read.
    p = await app({ file: null });
    p.w.dispatchEvent(new p.w.Event('tm:shared'));
    await p.share('s3');
    check('the file is read at an address that is still good', [/s3\.pdf/.test(p.dialog()), p.fetched.filter(([u]) => /^\/__app/.test(u)).length], [true, 1]);

    p = await app({ answer: (url) => (/^\/__app/.test(url) ? { status: 404 } : null) });
    const refused = () => [p.titles(), p.g.useStore.getState().toasts.map((t) => t.type), p.named('sharedDone').length];
    check('one that cannot be read is said, let go, and not asked about', refused(), [[], ['error'], 1]);
    p = await app({ file: null, answer: (url) => (/^\/__app/.test(url) ? { status: 404 } : null) });
    const first = p.share('s1');
    p.w.dispatchEvent(new p.w.Event('tm:shared'));
    await first;
    check('  also when the phone says it once more meanwhile', refused(), [[], ['error'], 1]);

    p = await app({ courses: [] });
    check('no courses yet: only a new one is offered', [!!p.button('Physics'), /Add to a course/.test(p.dialog()), /New course/.test(p.dialog())], [false, false, true]);

    p = await app({ native: { account: { state: 'out' } } });
    check('signed out: the phone keeps it until there is an account', [p.named('shared').length, p.titles()], [0, []]);

    /** A New course window of the page's own, open before the file came. */
    const Theirs = ({ g }) => { const [open, setOpen] = g.useState(true); return g.createElement(g.NewProjectModal, { isOpen: open, draft: null, onClose: () => setOpen(false) }); };
    const pressNew = async (p) => {
        await p.g.act(async () => { p.w.document.querySelector('[role="dialog"] [data-tile]')?.click(); });
        await p.settle();
    };
    /** The form's parts from the top: the same order with a shared file in it as without. */
    const order = (p) => {
        const form = [...p.w.document.querySelectorAll('[role="dialog"]')].at(-1);
        const at = { name: form.querySelector('input'), goal: form.querySelector('textarea'), material: form.querySelector('[data-material]'), language: [...form.querySelectorAll('*')].find((e) => !e.children.length && /^Lessons written in/.test(e.textContent.trim())) };
        return Object.keys(at).filter((k) => at[k]).sort((a, b) => (at[a].compareDocumentPosition(at[b]) & p.w.Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    };
    const ORDER = ['name', 'goal', 'material', 'language'];
    const staged = (p) => p.fetched.filter(([u]) => /documents\/staged$/.test(u)).map(([, , init]) => init.body.getAll('files').map((f) => f.name));
    p = await app();
    await pressNew(p);
    check('a new course opens on its form with the file in it', [p.titles(), staged(p), /s1\.pdf|Physics/.test(p.dialog())], [['New course'], [['s1.pdf']], true]);
    check('  in its usual place: after the goal, above the language', order(p), ORDER);
    const inForm = p.named('sharedDone').length;
    const held = p.g.freshness.canReloadNow();
    await p.close();
    check('  the page does not load itself again with material in that form', [held, p.g.freshness.canReloadNow()], [false, true]);
    check('  the phone keeps its copy until that window is closed', [inForm, p.titles(), p.named('sharedDone')], [0, [], [['sharedDone', { id: 's1' }]]]);

    p = await app({ file: null }, (g) => g.createElement(Theirs, { g }));
    await p.share('s1');
    await pressNew({ ...p, w: { document: { querySelector: () => [...p.w.document.querySelectorAll('[role="dialog"]')].at(-1)?.querySelector('[data-tile]') } } });
    check('a New course form that is already open takes it, and there is no second one', [p.titles(), staged(p)], [['New course'], [['s1.pdf']]]);
    check('  and nothing in it moves', order(p), ORDER);
    const inTheirs = p.named('sharedDone').length;
    await p.close();
    check('  and the phone keeps its copy until that one is closed', [inTheirs, p.titles(), p.named('sharedDone').length], [0, [], 1]);

    let down = true;
    p = await app({ answer: (url) => (/documents\/staged$/.test(url) && down ? { status: 503, body: {} } : null) });
    await pressNew(p);
    down = false;
    await p.press('Try again');
    check('a file the form could not send is sent again from its row', staged(p), [['s1.pdf'], ['s1.pdf']]);
}

section('this phone, in Settings');
{
    const open = async (native) => {
        const p = page({ native });
        await p.g.mount(p.g.createElement(p.g.ThisPhoneSection, { active: true }));
        await p.settle();
        p.switch = () => p.w.document.querySelector('[role="switch"]')?.getAttribute('aria-checked') ?? null;
        p.time = () => p.w.document.querySelector('input[type="time"]')?.value ?? null;
        return p;
    };
    check('a browser has no such group', (await open(null)).text(), '/');
    let p = await open({});
    const off = [p.switch(), p.time(), /1\.2\.0/.test(p.text())];
    await p.g.act(async () => { p.w.document.querySelector('[role="switch"]')?.click(); });
    await p.settle();
    check('the reminder is one switch, and its time shows once it is on', [off, p.named('setReminder'), p.switch(), p.time()],
        [['false', null, true], [['setReminder', { on: true, time: '18:00' }]], 'true', '18:00']);

    const old = await open({ info: { platform: 'android', appVersion: '1.2.0', appTooOld: true, buildId: 'b', host: 'site.example' } });
    check('an app too old for the newest client says so beside its version', [/Update available/.test(p.text()), /Update available/.test(old.text())], [false, true]);

    p = await open({ reminder: { on: true, time: '08:30', permission: 'granted' }, setReminder: failing('failed') });
    await p.g.act(async () => { p.w.document.querySelector('[role="switch"]')?.click(); });
    await p.settle();
    check('a change the phone refused is put back and said', [p.switch(), p.g.useStore.getState().toasts.map((t) => t.type)], ['true', ['error']]);

    let permission = 'denied';
    p = await open({ reminder: () => ({ on: permission === 'granted', time: '08:30', permission }), setReminder: ({ time }) => ({ on: false, time, permission }) });
    const blocked = p.switch();
    await p.press('Open phone settings');
    const asked = [p.named('setReminder').map(([, a]) => a), p.named('openNotificationSettings').length];
    permission = 'granted';
    await p.show(true);
    check('blocked by the phone: a way to its settings, and what changed there is read on the way back', [blocked, asked, p.switch(), p.time()],
        [null, [[{ on: true, time: '08:30' }], 1], 'true', '08:30']);
}

section('the version, in Settings');
{
    // A site with a newer release out: whoever runs it sees that, the app never does.
    const answer = (url) => ({ body: /\/api\/updates/.test(url)
        ? { available: true, latest: { version: '9.9.9' }, enabled: true, channel: 'stable', repoUrl: 'https://example.org' }
        : /\/api\/version/.test(url) ? { version: '1.2.3', commitShort: 'abc1234', deployment: 'source', node: '24.0.0', repoUrl: 'https://example.org' } : {} });
    const about = async (native, offered) => {
        const p = page({ native, answer: (url) => { const a = answer(url); return /\/api\/updates/.test(url) ? { body: { ...a.body, offered, controls: offered } } : a; } });
        await p.g.session.askPhoneSession();
        await p.g.useStore.getState().loadVersion();
        await p.g.mount(p.g.createElement(p.g.AboutSection, { active: true, quitting: false, onStillRunning() { } }));
        await p.settle();
        return [/1\.2\.3/.test(p.text()), !!p.button('Get the source code') || /Get the source code/.test(p.text()), /9\.9\.9|Check automatically|Channel/.test(p.text()),
            p.g.useStore.getState().updateStatus !== null, p.fetched.some(([u]) => /\/api\/updates/.test(u))];
    };
    check('a browser shows the version, the source and the updates', await about(null), [true, true, true, true, true]);
    check('a browser on a server whose updates are not offered shows the version and the source alone', await about(null, false), [true, true, false, true, true]);
    check('the app shows the version and the source, and never asks for the updates', await about({}), [true, true, false, false, false]);

    // The licences of what the app is built from: a build that has no list says so and asks again.
    let list = false;
    const p = page({ native: {}, answer: (url) => (!/licenses\.json/.test(url) ? answer(url) : !list ? { status: 404 }
        : { body: [{ name: 'Capacitor', identifier: 'MIT', text: 'Copyright (c) Somebody\nand others', url: 'https://example.org/capacitor' }, { name: '@a/b', version: '1.0.0', identifier: 'ISC' }] }) });
    await p.g.session.askPhoneSession();
    await p.g.mount(p.g.createElement(p.g.AboutSection, { active: true, quitting: false, onStillRunning() { } }));
    await p.press('Show licences');
    const missing = /The list could not be loaded/.test(p.w.document.body.textContent);
    list = true;
    await p.press('Try again');
    const rows = [...p.w.document.querySelectorAll('[role="dialog"] details')];
    const closed = /Somebody/.test(p.w.document.body.textContent);
    await p.g.act(async () => { for (const row of rows) { row.open = true; row.dispatchEvent(new p.w.Event('toggle')); } });
    check('the licences: a missing list is said and asked for again, then each part with its text and its page', {
        missing, closed, text: rows.map((r) => /Copyright \(c\) Somebody and others/.test(r.textContent)), links: rows.map((r) => r.querySelector('a').getAttribute('href')),
    }, { missing: true, closed: false, text: [true, false], links: ['https://example.org/capacitor', 'https://www.npmjs.com/package/@a/b/v/1.0.0'] });
}

section('due times for the reminder');
{
    const DUE = { v: 1, at: '2026-12-22T10:00:00.000Z', owed: 3, due: [], until: 1, topics: { from: '2026-12-22', days: [2, 0, 1] } };
    let up = true, held = null;
    const start = async (native = {}, ...inside) => {
        const p = page({ native, answer: (url) => (/due-times/.test(url) ? (up ? { body: DUE } : { status: 503 }) : { body: { id: 1 } }) });
        const send = p.w.fetch;
        p.w.fetch = async (url, init) => { const said = await send(url, init); if (held && /due-times/.test(String(url))) await held; return said; };
        const { mount, createElement, PhoneGate } = p.g;
        const html = p.w.document.documentElement;
        html.setAttribute('data-starting', '');
        p.stop = await mount(createElement(PhoneGate, null, createElement('p', null, 'THE APP'), ...inside.map((make) => make(p.g))));
        await wait(80);
        await p.settle();
        p.early = p.named('setDue').length;
        html.removeAttribute('data-starting');
        await wait(120);
        await p.settle();
        p.handed = () => p.named('setDue').length;
        return p;
    };
    const rate = (p, kind = 'rating') => p.g.giveAnswer({ kind, method: 'PUT', path: '/ai/flashcards/1', subject: 'card:1', body: kind === 'undo' ? { undo_review: true } : { rating: 3 } });
    let p = await start();
    check('handed over once the first screen is up and its mark gone', [p.early, p.calls.findIndex(([n]) => n === 'ready') < p.calls.findIndex(([n]) => n === 'setDue'), p.named('setDue')], [0, true, [['setDue', { due: DUE }]]]);
    await p.show(false);
    const idle = p.handed();
    await p.g.api.updateFlashcard(1, { front: 'x' });
    await p.show(false);
    const edited = p.handed();
    await rate(p);
    await p.show(true);
    const shown = p.handed();
    await p.show(false);
    const answered = p.handed();
    await p.show(false);
    check('  to the background: again only after an answer, once', [idle, edited, shown, answered, p.handed()], [1, 1, 1, 2, 2]);
    // Cards that leave or come back without a review, and topics that leave today's plan or come into it; a topic renamed and a list of courses put in order move none.
    const { api } = p.g;
    const moved = [];
    for (const write of [() => api.updateProject(1, { status: 'archived' }), () => api.deleteFlashcard(1), () => api.deleteNode(4), () => api.restoreDeleted('nodes', 4), () => api.importProject({}),
        () => api.importBundle(new p.w.Blob(['x'])), () => api.updateNode(4, { status: 'completed' }), () => api.updateNode(4, { is_note: 1 }), () => api.submitMasteryCheck(1, 4, 3, 3),
        () => api.createNode({ title: 'x' }), () => api.moveNode(4, null, 0), () => api.reorderNodes([4], null), () => api.scheduleProject(1, {}), () => api.removeSchedule(1),
        () => api.updateNode(4, { title: 'x' }), () => api.reorderProjects([1])]) {
        const before = p.handed();
        await write();
        await p.show(false);
        moved.push(p.handed() - before);
    }
    check('  and after a write that moves what is due', moved, [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0]);
    const before = p.handed();
    await rate(p, 'undo');
    up = false;
    await p.show(false);
    const failed = [p.handed(), p.g.useStore.getState().toasts.length];
    up = true;
    await p.show(false);
    check('  one that fails is silent and goes at the next chance', [failed, p.handed()], [[before, 0], before + 1]);
    // An answer given while the last count is still on its way is not in it.
    let let_go = () => { };
    held = new Promise((go) => { let_go = go; });
    await rate(p);
    await p.show(false);
    await rate(p);
    await p.show(false);
    const under = p.handed();
    held = null;
    let_go();
    await p.settle();
    check('  an answer given meanwhile goes with one more', [under, p.handed()], [before + 1, before + 3]);
    p = await start({ account: { state: 'out' } });
    check('  never while signed out', [p.handed(), p.fetched.length], [0, 0]);

    p = await start({}, (g) => g.createElement(g.GlobalFlashcardReview, { title: 'Review', fetchCards: async () => [], onClose() { }, onComplete() { } }));
    const opened = p.handed();
    await rate(p);
    const during = p.handed();
    await p.stop();
    await p.settle();
    check('  after a review session', [opened, during, p.handed()], [1, 1, 2]);
    p = page({ answer: () => ({ body: { id: 1 } }) });
    const close = await p.g.mount(p.g.createElement(p.g.PhoneGate, null, 'THE APP'));
    await rate(p);
    await p.show(false);
    await close();
    check('a browser asks for none', p.fetched.filter(([u]) => /due-times/.test(u)).length, 0);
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
