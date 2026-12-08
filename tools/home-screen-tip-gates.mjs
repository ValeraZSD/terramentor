#!/usr/bin/env node
/**
 * tools/home-screen-tip-gates.mjs — an iPhone or iPad browser tab is told how
 * to put the app on the Home Screen, and nothing else is.
 *
 *   node tools/home-screen-tip-gates.mjs
 *
 * iOS has no install button: Share → Add to Home Screen is the only way to an
 * app icon, and few find it unasked. Two places say it, both only in an iOS
 * browser tab:
 *   - the strip under the header (src/components/HomeScreenTip.tsx), until it
 *     is closed, remembered per browser;
 *   - the phone's "Connect this device" screen (AuthGate RemoteSetup), as a
 *     step before the computer's code, so the Home Screen app is the one that
 *     gets connected.
 * Android browsers offer their own install; a desktop and an app already on the
 * Home Screen have nothing to add.
 *
 * Mounts the real components in jsdom with each device's navigator; only the
 * store, `../api` and i18n are stubbed.
 */
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync } from 'node:fs';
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
for (const k of ['HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'SVGSVGElement']) {
    if (window[k]) globalThis[k] = window[k];
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const stubs = {
    'react-i18next': `export const useTranslation = () => ({ t: (k) => k, i18n: { language: 'en' } });`,
    'i18n': `export default { t: (k) => k, language: 'en' }; export const k = (s) => s;`,
    'store': `import { useSyncExternalStore } from 'react';
        const g = globalThis;
        g.__st = { state: {}, subs: new Set() };
        g.__setState = (patch) => { g.__st.state = { ...g.__st.state, ...patch }; g.__st.subs.forEach(f => f()); };
        export const useStore = (sel) => useSyncExternalStore(
            (cb) => { g.__st.subs.add(cb); return () => g.__st.subs.delete(cb); },
            () => sel(g.__st.state));
        useStore.getState = () => g.__st.state;`,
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
const out = join(mkdtempSync(join(cacheDir, 'home-screen-tip-gates-')), 'bundle.cjs');
await esbuild.build({
    stdin: {
        contents: `export { default as HomeScreenTip } from './src/components/HomeScreenTip.tsx';
            export { default as AuthGate } from './src/components/AuthGate.tsx';`,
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
const { HomeScreenTip, AuthGate } = require(out);
const h = React.createElement;
const act = (fn) => React.act(fn);

// What each device's browser reports. The user agents are the browsers' own.
const DEVICES = {
    'iPhone Safari': { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', platform: 'iPhone', touch: 5 },
    'iPhone Chrome': { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1', platform: 'iPhone', touch: 5 },
    // iPadOS asks for the desktop site: a Mac, but with a touch screen.
    'iPad Safari': { ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', platform: 'MacIntel', touch: 5 },
    'iPad mobile site': { ua: 'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', platform: 'iPad', touch: 5 },
    // The Home Screen is told two ways; each alone must be enough.
    'iPhone from the Home Screen': { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148', platform: 'iPhone', touch: 5, standalone: true, displayMode: true },
    'Home Screen, navigator.standalone only': { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148', platform: 'iPhone', touch: 5, standalone: true },
    'Home Screen, display mode only': { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148', platform: 'iPhone', touch: 5, displayMode: true },
    // A link opened inside Instagram: its Share sheet has no Add to Home Screen.
    'Instagram on iPhone': { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 Instagram 357.0.0.25.101 (iPhone15,2; iOS 18_1; en_US; en; scale=3.00; 1179x2556; 657396624)', platform: 'iPhone', touch: 5 },
    'Android Chrome': { ua: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', platform: 'Linux armv81', touch: 5 },
    'Mac Safari': { ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', platform: 'MacIntel', touch: 0 },
    'Windows Edge': { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0', platform: 'Win32', touch: 0 },
};
const SHOWN = new Set(['iPhone Safari', 'iPhone Chrome', 'iPad Safari', 'iPad mobile site']);

function becomes(name) {
    const d = DEVICES[name];
    const nav = window.navigator;
    Object.defineProperty(nav, 'userAgent', { value: d.ua, configurable: true });
    Object.defineProperty(nav, 'platform', { value: d.platform, configurable: true });
    Object.defineProperty(nav, 'maxTouchPoints', { value: d.touch, configurable: true });
    Object.defineProperty(nav, 'standalone', { value: d.standalone ? true : undefined, configurable: true });
    window.matchMedia = (q) => ({ matches: /display-mode:\s*standalone/.test(q) && !!d.displayMode, media: q, addEventListener() { }, removeEventListener() { } });
}

async function mount(el) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => { root.render(el); });
    return { host, unmount: async () => { await act(async () => root.unmount()); host.remove(); } };
}

const TIP = 'tap Share (the square with an arrow), then Add to Home Screen.';
const STEP = 'First, add it to the Home Screen';

window.__setState?.({});
globalThis.__setState({ authSetupRequired: true, authLaunchRequired: false, authTailscale: null, recheckAuth: async () => { }, addToast: () => { } });

for (const name of Object.keys(DEVICES)) {
    becomes(name);
    localStorage.clear();
    const want = SHOWN.has(name);
    const tip = await mount(h(HomeScreenTip));
    check(`${name}: the strip ${want ? 'says Share, then Add to Home Screen' : 'is not drawn'}`, tip.host.textContent.includes(TIP) === want, tip.host.textContent.slice(0, 80));
    await tip.unmount();
    const gate = await mount(h(AuthGate));
    const text = gate.host.textContent;
    check(`${name}: the Connect screen ${want ? 'puts the Home Screen first' : 'has no Home Screen step'}`, text.includes(STEP) === want && text.includes('At the computer'), text.slice(0, 120));
    if (want) {
        // The Home Screen step comes BEFORE the computer's code.
        check(`${name}: the Home Screen step comes before At the computer`, text.indexOf(STEP) < text.indexOf('At the computer'));
    }
    await gate.unmount();
}

// Closed once, it stays closed in this browser.
becomes('iPhone Safari');
localStorage.clear();
const first = await mount(h(HomeScreenTip));
const close = first.host.querySelector('button[aria-label="Dismiss"]');
check('the strip has a Dismiss button', !!close);
if (close) await act(async () => { close.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
check('Dismiss hides the strip', !first.host.textContent.includes(TIP));
await first.unmount();
const again = await mount(h(HomeScreenTip));
check('after Dismiss, a reload does not show it again', !again.host.textContent.includes(TIP));
await again.unmount();

// Storage refused (private mode on an old iOS): shown, and Dismiss still hides it.
const realStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('SecurityError'); } });
const priv = await mount(h(HomeScreenTip));
check('without storage the strip still shows', priv.host.textContent.includes(TIP));
const close2 = priv.host.querySelector('button[aria-label="Dismiss"]');
if (close2) await act(async () => { close2.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
check('without storage Dismiss still hides it', !priv.host.textContent.includes(TIP));
await priv.unmount();
Object.defineProperty(globalThis, 'localStorage', realStorage);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
