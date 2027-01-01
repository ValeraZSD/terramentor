// tools/settings-behaviour-gates.mjs — what a setting does when it is pressed.
//
// Run:  node tools/settings-behaviour-gates.mjs
//       node tools/settings-behaviour-gates.mjs --base <ref>   (the mounted files as
//                                             they were at <ref>, to watch the cases
//                                             fail on the pre-fix code)
//
// WHY. Three faults an outside review of Settings found (2026-11-01), each one
// correct-looking source and a wrong screen:
//   - the Tailscale row: the switch read ON while the line under it said "Turn
//     it on"; pressing that button spun "Show code" as well, and its answer
//     (the command to run when Tailscale refused) appeared in the "Connect a
//     phone" row above, off-screen on a phone;
//   - a setting row whose control gives way to what it opened ("Show code" to
//     the code) kept its last "stacked" answer, so the opened panel sat 24px
//     under its name instead of 12;
//   - "Offer simulations and widgets to any model" lost the line that explains
//     it to a screen reader when its tick became a switch.
// Later cases, same shape: a refused save that left the new value on screen
// (Model jobs), one busy flag that spun four buttons and a success timer that
// cleared a newer error (Security), a URL "saved" on a plain focus and blur
// (SearXNG), and the welcome key card calling an OpenRouter library its own.
// The cases MOUNT the real components in jsdom (store, api and translations
// are stubs; no server, no Tailscale CLI).
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const baseAt = process.argv.indexOf('--base');
const BASE = baseAt > 0 ? process.argv[baseAt + 1] : null;
const read = (p) => BASE
    ? execFileSync('git', ['show', `${BASE}:${p}`], { cwd: root, encoding: 'utf8' })
    : readFileSync(join(root, p), 'utf8');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

// --- jsdom, with just enough layout for SettingRow to measure -------------
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { pretendToBeVisual: true });
const { window } = dom;
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'getComputedStyle', 'MutationObserver']) {
    Object.defineProperty(globalThis, k, { value: k === 'window' ? window : window[k], configurable: true, writable: true });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.requestAnimationFrame = (f) => setTimeout(() => f(Date.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
const observers = new Set();
class RO { constructor(cb) { this.cb = cb; } observe() { observers.add(this); } unobserve() { } disconnect() { observers.delete(this); } }
globalThis.ResizeObserver = window.ResizeObserver = RO;
// A 340px row (a phone's card) and a 300px control: the control cannot sit
// beside the name, so the row stacks. Every other box measures 0. `rowW` is
// what a case widens; `resize()` then fires the observers as a browser would.
let CONTROL_W = 300;
let rowW = 340;
let panelW = 0; // the Visuals panel's width; 0 = not measured
const resize = (w) => { rowW = w; for (const o of [...observers]) o.cb([]); };
const isRow = (el) => el.hasAttribute('data-setting-line');
const isControl = (el) => /\bshrink-0\b/.test(el.className) && el.parentElement && isRow(el.parentElement);
// A control under the name fills its line: a box as wide as the row, unless it
// is being read at `max-content`.
const isFilledControl = (el) => el.hasAttribute('data-under-name') && isRow(el.parentElement);
Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get() {
    if (isRow(this)) return rowW;
    if (!panelW) return 0;
    return this.querySelector('label[for="visual-kind-p5"]') ? panelW : 0;
} });
Object.defineProperty(window.HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() {
        if (isControl(this)) return CONTROL_W;
        if (isFilledControl(this)) return this.style.width === 'max-content' ? CONTROL_W : rowW;
        return 0;
    },
});

// --- the real components, bundled ----------------------------------------
// Inside node_modules, so the bundle's external `require('react')` resolves.
mkdirSync(join(root, 'node_modules', '.cache'), { recursive: true });
const scratch = mkdtempSync(join(root, 'node_modules', '.cache', 'settings-behaviour-'));
const out = join(scratch, 'bundle.cjs');
const baseDir = join(scratch, 'base');
const FILES = ['ui/SettingRow', 'ui/Switch', 'OtherDevices', 'settings/FeedSettingsPanel', 'settings/LearningSettings',
    'settings/ModelJobsSection', 'SecuritySettings', 'settings/WebAnswersSection', 'welcome/ConnectModel', 'ui/ColorField'];
if (BASE) {
    for (const f of FILES) {
        mkdirSync(dirname(join(baseDir, `${f}.tsx`)), { recursive: true });
        writeFileSync(join(baseDir, `${f}.tsx`), read(`src/components/${f}.tsx`));
    }
}
const from = (f) => BASE ? join(baseDir, `${f}.tsx`).replace(/\\/g, '/') : `./src/components/${f}`;

const stubs = {
    'react-i18next': `export const useTranslation = () => ({ t: (k, o) => o ? k.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => String(o[n] ?? '')) : k });`,
    'i18n': `export default { t: (k) => k, language: 'en' }; export const k = (s) => s; export const currentLocale = () => 'en';`,
    'store': `import { useSyncExternalStore } from 'react';
        const g = globalThis;
        g.__st = { state: {}, subs: new Set() };
        g.__setState = (patch) => { g.__st.state = { ...g.__st.state, ...patch }; g.__st.subs.forEach(f => f()); };
        export const useStore = (sel) => useSyncExternalStore(
            (cb) => { g.__st.subs.add(cb); return () => g.__st.subs.delete(cb); },
            () => sel(g.__st.state));
        useStore.getState = () => g.__st.state;`,
    'api': `export const api = new Proxy({}, { get: (_, name) => (...args) => (globalThis.__api?.[name] ?? (() => new Promise(() => { })))(...args) });
        export const siteApi = api;
        export const newAttemptId = () => 'attempt';`,
    'QrCode': `import { createElement } from 'react'; export default function QrCode({ label }) { return createElement('div', { 'data-qr': '1', 'aria-label': label }); }`,
};
const stubPlugin = {
    name: 'stubs',
    setup(b) {
        b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+store$/ }, () => ({ path: 'store', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+api$/ }, () => ({ path: 'api', namespace: 'stub' }));
        b.onResolve({ filter: /^\.\/QrCode$/ }, () => ({ path: 'QrCode', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({ contents: stubs[args.path], loader: 'js', resolveDir: root }));
        // A copy from <ref> sits in the scratch dir, but its imports meant the
        // directory it came from.
        b.onResolve({ filter: /^\.\.?\// }, async (args) => {
            const imp = args.importer.replace(/\\/g, '/');
            const baseRoot = baseDir.replace(/\\/g, '/');
            if (!BASE || !imp.startsWith(baseRoot)) return undefined;
            const rel = dirname(imp.slice(baseRoot.length + 1));
            return b.resolve(args.path, { resolveDir: join(root, 'src', 'components', rel), kind: args.kind });
        });
    },
};
await esbuild.build({
    stdin: {
        contents: `
            export { SettingRow } from '${from('ui/SettingRow')}';
            export { default as Switch } from '${from('ui/Switch')}';
            export { default as OtherDevices } from '${from('OtherDevices')}';
            export { default as FeedSettingsPanel } from '${from('settings/FeedSettingsPanel')}';
            export { default as LearningSettings } from '${from('settings/LearningSettings')}';
            export { default as ModelJobsSection } from '${from('settings/ModelJobsSection')}';
            export { default as SecuritySettings } from '${from('SecuritySettings')}';
            export { default as WebAnswersSection } from '${from('settings/WebAnswersSection')}';
            export { default as ConnectModel } from '${from('welcome/ConnectModel')}';
            export { default as ColorField } from '${from('ui/ColorField')}';`,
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
const { SettingRow, Switch, OtherDevices, FeedSettingsPanel, LearningSettings,
    ModelJobsSection, SecuritySettings, WebAnswersSection, ConnectModel, ColorField } = require(out);
rmSync(scratch, { recursive: true, force: true });
const h = React.createElement;
const act = (fn) => React.act(fn);
const doc = window.document;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

/** Mount, run the case, unmount; a case that throws is one failure, not a crashed suite. */
async function mounted(label, render, body) {
    const el = doc.createElement('div');
    doc.body.appendChild(el);
    const r = createRoot(el);
    try {
        await act(async () => r.render(render()));
        await body(el, (next) => act(async () => r.render(next())));
    } catch (e) {
        check(`${label}: mounted and ran`, false, String(e?.message ?? e).split('\n')[0]);
    } finally {
        await act(async () => r.unmount());
        el.remove();
    }
}

// --- helpers for the cases below -------------------------------------------
const setInput = async (input, value) => {
    await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value);
        input.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
};
const buttonNamed = (el, re) => [...el.querySelectorAll('button')].find((b) => re.test(b.textContent.trim()));
const press = async (node) => { await act(async () => { node.click(); }); await flush(); };
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

// ---------------------------------------------------------------------------
section('a row whose control gives way to what it opened forgets that it was stacked');
await mounted('SettingRow', () => h(SettingRow, { label: 'Connect a phone', control: h('button', null, 'Show code') }), async (el, rerender) => {
    const row = () => [...el.querySelectorAll('div')].find(isRow);
    check('control: a 300px control in a 340px row goes under the name', row()?.classList.contains('flex-col') && !!el.querySelector('[data-under-name]'),
        row()?.className);
    await rerender(() => h(SettingRow, { label: 'Connect a phone', more: h('div', { id: 'opened' }, 'the code') }));
    check('with the control gone, the row keeps no stacked margin over the opened panel (12px, not 24)',
        row() && !row().classList.contains('flex-col'), row()?.className);
    await rerender(() => h(SettingRow, { label: 'Connect a phone', control: h('button', null, 'Show code') }));
    check('…and stacks again when the control comes back', row()?.classList.contains('flex-col'), row()?.className);
});

// ---------------------------------------------------------------------------
section('a row whose control fills its line under the name comes back beside it when there is room');
await mounted('SettingRow fill', () => h(SettingRow, { label: 'Contrast', fill: true, control: h('div', null, 'Standard | More') }), async (el) => {
    const row = () => [...el.querySelectorAll('div')].find(isRow);
    check('fill: a 300px switch in a 340px row goes under the name and fills its line',
        row()?.classList.contains('flex-col') && !!row()?.lastElementChild?.hasAttribute('data-under-name'), row()?.lastElementChild?.outerHTML.slice(0, 120));
    // Filled, the switch is as wide as the row; read at that width it would
    // never fit beside the name again, however wide the row grew.
    // 540px: 224px left for the name, past the 192px floor but inside the 48px
    // margin a filled switch needs (it measures narrower filling its line, so
    // coming back here would measure wider beside the name and go under again).
    await act(async () => resize(540));
    check('fill: at 540px it stays under the name (inside the return margin)', row()?.classList.contains('flex-col'), row()?.className);
    await act(async () => resize(900));
    check('fill: widened to 900px, the switch is back beside the name', row() && !row().classList.contains('flex-col'), row()?.className);
    await act(async () => resize(340));
    check('fill: narrowed again, it goes back under', row()?.classList.contains('flex-col'), row()?.className);
});
for (const [icon, under] of [[undefined, false], [h('svg'), true]]) {
    // 530px: 214px for the name beside a 300px control, 164px of it once a tile stands there.
    rowW = 530;
    await mounted('SettingRow, icon', () => h(SettingRow, { label: 'Photosynthesis', icon, control: h('button', null, 'Restore') }), async (el) => {
        check(`a tile before the name ${under ? 'takes its room from it' : 'takes no room where there is none'}`, !!el.querySelector('[data-under-name]') === under, el.innerHTML.slice(0, 200));
    });
}
rowW = 900;
await mounted('SettingRow, turned mid-edit', () => h(SettingRow, { label: 'Cards a day', control: h('input', { defaultValue: '20' }) }), async (el) => {
    const field = el.querySelector('input');
    field.focus();
    field.value = '4';
    await act(async () => resize(340));
    check('a field being typed in goes under its name as the same field, focus and text kept',
        [!!el.querySelector('[data-under-name] input'), el.querySelector('input') === field, window.document.activeElement === field, el.querySelector('input').value].join() === 'true,true,true,4');
    await act(async () => resize(900));
    check('…and comes back beside it the same way', !el.querySelector('[data-under-name]') && el.querySelector('input') === field && window.document.activeElement === field);
});
rowW = 340;
await mounted('SettingRow, another language', () => h(SettingRow, { label: 'Numbers', control: h('button', null, 'Same as the language') }), async (el, rerender) => {
    const row = () => [...el.querySelectorAll('div')].find(isRow);
    check('a wide control goes under its name', row()?.classList.contains('flex-col'), row()?.className);
    // Filling the line, its box is the row's width before and after: no
    // observer fires for a shorter word, only the render says it.
    CONTROL_W = 80;
    await rerender(() => h(SettingRow, { label: 'Getallen', control: h('button', null, 'Auto') }));
    check('…and is back beside it once its words are short, with no change of size to hear', row() && !row().classList.contains('flex-col'), row()?.className);
    CONTROL_W = 300;
});

// ---------------------------------------------------------------------------
section('a switch can point at the line that explains it');
await mounted('Switch', () => h(Switch, { checked: true, onChange() { }, label: 'Leave out these three for small models', describedBy: 'visual-skip-small-why' }), async (el) => {
    const sw = el.querySelector('[role="switch"]');
    check('the switch carries aria-describedby', sw?.getAttribute('aria-describedby') === 'visual-skip-small-why', sw?.outerHTML.slice(0, 160));
});
await mounted('Switch without a description', () => h(Switch, { checked: false, onChange() { }, label: 'x' }), async (el) => {
    check('…and none when it is given none', !el.querySelector('[role="switch"]').hasAttribute('aria-describedby'));
});
{
    // Read here as text; the panel itself is mounted further down.
    const panel = read('src/components/settings/VisualKindsPanel.tsx');
    check('"Leave out these three for small models" is described by its explanation',
        /<Switch\b(?:(?!\/>)[\s\S])*describedBy="visual-skip-small-why"/.test(panel) && /id="visual-skip-small-why"/.test(panel));
}

// ---------------------------------------------------------------------------
section('the Tailscale row: the switch lets your devices in, the button shares the app, and its answer lands in that row');
{
    let getDevicesCalls = 0;
    let answerServe = null;
    let served = false; // what `tailscale serve` reports on this computer
    globalThis.__api = {
        getDevices: async () => { getDevicesCalls++; return { devices: [], tailscale: { login: 'you@example.com', on: true, served } }; },
        serveOnTailnet: () => new Promise((r) => { answerServe = r; }),
    };
    globalThis.__setState({ authEnabled: false, showConfirm: async () => false, addToast() { } });

    await mounted('OtherDevices', () => h(OtherDevices, { active: true }), async (el) => {
        await flush();
        const buttons = () => [...el.querySelectorAll('button')];
        const byText = (re) => buttons().find((b) => re.test(b.textContent));
        const sw = el.querySelector('[role="switch"]');
        // The row is the SettingRow box that holds the switch (found by its
        // marker, not its padding classes, so a spacing change keeps the check).
        const tsRow = () => el.querySelector('[role="switch"]')?.closest('[data-setting-row]');
        const phoneRow = () => [...el.querySelectorAll('[data-setting-row]')].find((r) => /Connect a phone/.test(r.textContent));

        check('control: the switch is on and the app is not shared yet', sw?.getAttribute('aria-checked') === 'true');
        check('control: the two rows are found apart', !!tsRow() && !!phoneRow() && tsRow() !== phoneRow());
        check('nothing beside an ON switch asks to "Turn it on"', !/Turn it on/.test(el.textContent), tsRow()?.textContent.slice(0, 200));
        const named = byText(/Share it on Tailscale/);
        check('the row\'s button says what it does: Share it on Tailscale', !!named && tsRow()?.contains(named));
        // Under any name, the row's one button is the press the rest is about.
        // After a failed press the same button reads "Try again".
        const rowButton = () => named ? [...(tsRow()?.querySelectorAll('button') ?? [])].find((b) => /Share it on Tailscale|Try again/.test(b.textContent))
            : [...(tsRow()?.querySelectorAll('button') ?? [])].find((b) => b.getAttribute('role') !== 'switch');
        const share = rowButton();
        if (!share) { check('the row has a button to press', false); return; }

        await act(async () => { share.click(); });
        check('while it works, the row\'s own button spins', share.getAttribute('aria-busy') === 'true');
        const showCode = byText(/Show code/);
        check('…and "Show code" in the row above does not', !!showCode && showCode.getAttribute('aria-busy') !== 'true', showCode?.outerHTML.slice(0, 120));
        // The server makes a pairing code for the shared address too, and keeps
        // one code at a time: a code drawn now would be retired by the answer.
        check('…nor can it be pressed until the share has answered', !!showCode?.disabled, showCode?.outerHTML.slice(0, 120));

        await act(async () => { answerServe({ url: null, tailscale: true, failed: true, command: null, problem: null }); });
        await flush();
        check('no answer from Tailscale is said in the Tailscale row', /didn't answer/.test(tsRow()?.textContent ?? ''), tsRow()?.textContent.slice(0, 240));
        check('…and "Show code" can be pressed again', showCode?.isConnected && !showCode.disabled);
        check('…and the row\'s button now says Try again', /Try again/.test(rowButton()?.textContent ?? '') && !byText(/Share it on Tailscale/), rowButton()?.textContent);

        const press = async () => {
            const b = rowButton();
            if (!b) return false;
            await act(async () => { b.click(); });
            return true;
        };
        // Serve not turned on for the account: Tailscale's own page, as a link button beside Try again.
        if (!await press()) { check('after no answer, the press can be tried again', false); return; }
        await act(async () => { answerServe({ url: null, tailscale: true, failed: true, command: 'tailscale serve --bg --https=443 http://127.0.0.1:3282', problem: { kind: 'enable', link: 'https://login.tailscale.com/f/serve?node=nX7' } }); });
        await flush();
        const enableLink = [...(tsRow()?.querySelectorAll('a') ?? [])].find((a) => /Turn on Serve/.test(a.textContent));
        check('Serve not turned on: a Turn on Serve link to Tailscale\'s own page, in the row',
            enableLink?.getAttribute('href') === 'https://login.tailscale.com/f/serve?node=nX7' && enableLink.getAttribute('target') === '_blank', tsRow()?.textContent.slice(0, 240));
        check('…saying to allow it there, then press Try again, with no command to run',
            /allow it on the page that opens, then press Try again/.test(tsRow()?.textContent ?? '') && !/tailscale serve --bg/.test(tsRow()?.textContent ?? ''), tsRow()?.textContent.slice(0, 240));
        if (!await press()) { check('after Serve was turned on, the press can be tried again', false); return; }
        await act(async () => { answerServe({ url: null, tailscale: true, failed: true, command: 'tailscale serve --bg --https=8443 http://127.0.0.1:3282', problem: { kind: 'denied', reason: 'Access denied: serve config denied' } }); });
        await flush();
        check('a refusal shows the command to run IN the Tailscale row', /tailscale serve --bg/.test(tsRow()?.textContent ?? ''), tsRow()?.textContent.slice(0, 240));
        check('…says to press Try again once it has run', /press Try again/.test(tsRow()?.textContent ?? ''), tsRow()?.textContent.slice(0, 240));
        check('…with what Tailscale itself said', /Tailscale said: Access denied: serve config denied/.test(tsRow()?.textContent ?? ''), tsRow()?.textContent.slice(0, 240));
        check('…and the enable link from the press before is gone', ![...(tsRow()?.querySelectorAll('a') ?? [])].some((a) => /Turn on Serve/.test(a.textContent)));
        check('…and opens nothing in "Connect a phone"', !/tailscale serve --bg|Not now/.test(phoneRow()?.textContent ?? '') && /Show code/.test(phoneRow()?.textContent ?? ''),
            phoneRow()?.textContent.slice(0, 240));

        const before = getDevicesCalls;
        if (!await press()) { check('after a refusal, the press can be tried again', false); return; }
        served = true;
        await act(async () => { answerServe({ url: 'https://pc.tail1234.ts.net/#pair=abc123', expiresAt: '2026-11-01T12:10:00.000Z' }); });
        await flush();
        const said = tsRow()?.textContent ?? '';
        check('success says where the devices open it, in the row', /Shared\./.test(said) && /https:\/\/pc\.tail1234\.ts\.net/.test(said), said.slice(0, 240));
        check('…the address without the one-time code', !/pair=/.test(el.textContent));
        check('…no code appears in "Connect a phone" for a press that did not ask for one', !el.querySelector('[data-qr]'));
        check('…and the status is read again', getDevicesCalls > before);
        const focused = doc.activeElement;
        check('…focus goes to the answer that replaced the button, not to the page', !!focused && focused !== doc.body && tsRow()?.contains(focused) && /Shared\./.test(focused.textContent),
            focused?.outerHTML?.slice(0, 120));

        // Sharing was turned off on this computer by hand; the next read says so.
        served = false;
        await act(async () => { window.dispatchEvent(new window.Event('terramentor:devices-changed')); });
        await flush();
        check('once the app is no longer shared, the row stops saying "Shared." and offers the press again',
            !/Shared\./.test(tsRow()?.textContent ?? '') && !!rowButton(), tsRow()?.textContent.slice(0, 240));
    });
}

// ---------------------------------------------------------------------------
section('the Tailscale row with its switch off (a new library) does not say the devices are let in');
{
    globalThis.__api = {
        getDevices: async () => ({ devices: [], tailscale: { login: 'you@example.com', on: false, served: true } }),
    };
    globalThis.__setState({ authEnabled: false, showConfirm: async () => false, addToast() { } });
    await mounted('OtherDevices, switch off', () => h(OtherDevices, { active: true }), async (el) => {
        await flush();
        const sw = el.querySelector('[role="switch"]');
        const row = sw?.closest('[data-setting-row]');
        check('control: the switch is there and off', sw?.getAttribute('aria-checked') === 'false');
        const text = row?.textContent ?? '';
        // The sentence that is true only while the switch is on.
        check('the row does not say "Your devices … open this app without a password"',
            !/Your devices signed in to Tailscale as you@example\.com open this app/.test(text), text.slice(0, 240));
        check('…it says the switch would let them in', /Turn (it )?on/.test(text) && /you@example\.com/.test(text), text.slice(0, 240));
    });
}

// ---------------------------------------------------------------------------
section('the device list offers Remove only where the server would take it');
{
    // A phone in by its key alone, with a password set: it may remove itself,
    // not the tablet (server/routes/devices.js answers 403 there).
    const HOW_TO_REMOVE = 'Remove another device on the computer itself, or after signing in with the password.';
    const at = '2026-12-01T10:00:00.000Z';
    globalThis.__api = {
        getDevices: async () => ({
            devices: [
                { id: 1, name: 'Phone', via: 'qr', createdAt: at, lastSeenAt: at, current: true, removable: true },
                { id: 2, name: 'Tablet', via: 'qr', createdAt: at, lastSeenAt: at, current: false, removable: false },
            ],
            tailscale: { login: null, on: false, served: false },
        }),
    };
    globalThis.__setState({ authEnabled: true, showConfirm: async () => false, addToast() { } });
    await mounted('OtherDevices, a device key with a password set', () => h(OtherDevices, { active: true }), async (el) => {
        await flush();
        const rowOf = (name) => [...el.querySelectorAll('li')].find(li => li.textContent.includes(name));
        const removeIn = (name) => [...(rowOf(name)?.querySelectorAll('button') ?? [])].some(b => /^Remove$/.test(b.textContent.trim()));
        check('control: both devices are listed', !!rowOf('Phone') && !!rowOf('Tablet'));
        check('this device keeps its Remove', removeIn('Phone'));
        check('…another device it may not remove shows none', !removeIn('Tablet'), rowOf('Tablet')?.textContent);
        const hints = el.textContent.split(HOW_TO_REMOVE).length - 1;
        check('…and the list says once how to remove it', hints === 1, `said ${hints} times`);
    });
    // The same list where every row keeps its Remove: nothing to explain.
    const all = { devices: (await globalThis.__api.getDevices()).devices.map(d => ({ ...d, removable: true })), tailscale: { login: null, on: false, served: false } };
    globalThis.__api = { getDevices: async () => all };
    await mounted('OtherDevices, this computer or a password session', () => h(OtherDevices, { active: true }), async (el) => {
        await flush();
        check('control: the list shows', el.textContent.includes('Tablet'));
        check('…with Remove on every row it says nothing about removing', !el.textContent.includes(HOW_TO_REMOVE));
    });
    // With a password set the code costs it again: asked when the button is pressed, never at rest.
    const asked = [];
    globalThis.__api = { getDevices: async () => all, pairDevice: async (p) => { asked.push(p); throw new Error('Current password is incorrect'); } };
    await mounted('OtherDevices, Show code with a password set', () => h(OtherDevices, { active: true }), async (el) => {
        await flush();
        check('at rest no field asks for the password', el.querySelectorAll('input').length === 0);
        await press(buttonNamed(el, /^Show code$/));
        const field = el.querySelector('form input');
        check('Show code opens one field in the row, with the focus in it', !!field && el.querySelectorAll('input').length === 1 && doc.activeElement === field);
        if (!field) return;
        await setInput(field, 'not-the-password');
        await act(async () => { field.form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
        await flush();
        check('a refused password is said in the row, the form still open', asked.join() === 'not-the-password' && /incorrect/.test(el.querySelector('[role="status"]')?.textContent ?? '') && !!el.querySelector('form'));
        await act(async () => { field.blur(); });
        await press(buttonNamed(el, /^Cancel$/));
        check('Cancel gives the focus back to Show code', !el.querySelector('form') && doc.activeElement === buttonNamed(el, /^Show code$/), doc.activeElement?.outerHTML.slice(0, 80));
        await press(buttonNamed(el, /^Show code$/));
        check('…and keeps nothing that was typed', el.querySelector('input')?.value === '');
    });
    // Removed, this device is signed out: that also takes the courses kept on it away (src/store.ts logout).
    const did = [];
    globalThis.__api = { getDevices: async () => { did.push('list'); return all; }, removeDevice: async (id) => { if (id === 3) throw new Error('No such device'); did.push(`remove ${id}`); return { ok: true }; } };
    globalThis.__setState({ showConfirm: async () => true, logout: async () => { did.push('sign out'); }, addToast: (kind) => { did.push(kind); } });
    await mounted('OtherDevices, Remove pressed', () => h(OtherDevices, { active: true }), async (el) => {
        const removeOn = async (name) => {
            await flush();
            did.length = 0;
            const row = [...el.querySelectorAll('li')].find(li => li.textContent.includes(name));
            await act(async () => { [...row.querySelectorAll('button')].find(b => /^Remove$/.test(b.textContent.trim())).click(); });
            await flush();
            return did.join(', ');
        };
        const [other, own] = [await removeOn('Tablet'), await removeOn('Phone')];
        check('another device removed: the list is read again', other === 'remove 2, list', other);
        check('this device removed: it is signed out', own === 'remove 1, sign out', own);
        all.devices[0].id = 3;
        window.dispatchEvent(new window.Event('terramentor:devices-changed'));
        const refused = await removeOn('Phone');
        check('…and not when the server refuses it', refused === 'error', refused);
    });
}

// ---------------------------------------------------------------------------
section('a switch whose save fails goes where the stored value is, whatever order the answers come in');
{
    // On its own (it has no imports), so `--base` can say it is not there yet.
    let switchSaver = null;
    try {
        const js = esbuild.transformSync(read('src/utils/switchSaver.ts'), { loader: 'ts', format: 'cjs' }).code;
        const m = { exports: {} };
        new Function('module', 'exports', js)(m, m.exports);
        switchSaver = m.exports.switchSaver;
    } catch { /* not in this tree */ }
    check('control: src/utils/switchSaver.ts is there', typeof switchSaver === 'function');
    if (switchSaver) {
        const deferred = () => { let ok, no; const p = new Promise((a, b) => { ok = a; no = b; }); return { p, ok, no }; };
        const settle = () => new Promise((r) => setTimeout(r, 0));
        // Starts OFF; presses ON (a), then OFF (b); answers as given; returns what the switch shows at the end.
        const run = async (answers) => {
            let shown = false;
            const save = switchSaver();
            const a = deferred(), b = deferred();
            const pa = save(true, (v) => { shown = v; }, () => a.p).catch(() => { });
            const pb = save(false, (v) => { shown = v; }, () => b.p).catch(() => { });
            for (const [which, ok] of answers) { (which === 'a' ? a : b)[ok ? 'ok' : 'no'](); await settle(); }
            await Promise.all([pa, pb]);
            return shown;
        };
        check('on, off, both refused: OFF, as stored (putting each press back left it ON)', await run([['a', false], ['b', false]]) === false);
        check('on refused, off taken: OFF', await run([['a', false], ['b', true]]) === false);
        check('on taken, off refused: ON', await run([['a', true], ['b', false]]) === true);
        check('off refused first, then on taken: ON', await run([['b', false], ['a', true]]) === true);
        check('both taken, the first press answered last: OFF, the last press', await run([['b', true], ['a', true]]) === false);
        let shown = false;
        const one = switchSaver();
        await one(true, (v) => { shown = v; }, async () => { throw new Error('offline'); }).catch(() => { });
        check('one press refused: back to OFF', shown === false);
        let rejected = false;
        await one(true, (v) => { shown = v; }, async () => { }).catch(() => { rejected = true; });
        check('one press taken: stays ON, and the caller hears no error', shown === true && !rejected);
    }
}

// ---------------------------------------------------------------------------
section('Settings → Visuals: no live switch before the saved list is read, a refused save puts the card back, saves go in order, less movement stops the widget demo');
{
    // The panel draws every kind's sample through the real renderers, so those
    // (and the sample animations) are stubbed; what is mounted is the panel's own
    // state: the cards, the switches, the saves.
    const panelScratch = mkdtempSync(join(root, 'node_modules', '.cache', 'visual-kinds-'));
    const panelOut = join(panelScratch, 'bundle.cjs');
    // --base: the panel as it was at <ref>, its imports still meaning the folder it came from.
    const panelEntry = BASE ? join(panelScratch, 'VisualKindsPanel.tsx') : join(root, 'src/components/settings/VisualKindsPanel.tsx');
    if (BASE) writeFileSync(panelEntry, read('src/components/settings/VisualKindsPanel.tsx'));
    const panelStubs = {
        ...stubs,
        'store': `import { useSyncExternalStore } from 'react';
            const g = globalThis;
            export const themeKeyOf = () => 'light';
            export const useStore = (sel) => sel({ theme: 'light', themeTint: '', pageTint: '', accentColor: '#2563eb', addToast: (...a) => g.__toasts.push(a) });`,
        'registry': `export const getVisualKind = (k) => k; export const loadRenderer = () => new Promise(() => { });`,
        'palette': `export const readVisualPalette = () => ({ accent: '#2563eb', accentFg: '#1d4ed8', dark: false, bg: '#fff', fg: '#000', muted: '#888', border: '#ddd' });`,
        'drill': `import { createElement } from 'react'; export const DrillLauncher = () => createElement('button', { type: 'button' }, 'drill');`,
        'reveal': `export const reducedMotion = () => !!globalThis.__reduced; export const playSampleArrival = () => () => { };
            export const nudgeSketch = () => { }; export const muteSketch = () => { }; export const playClass = () => () => { };`,
        'still': `export const holdSampleStill = () => { }; export const stillAtNextTop = () => () => { };`,
    };
    const panelStubPlugin = {
        name: 'panel-stubs',
        setup(b) {
            const to = (re, name) => b.onResolve({ filter: re }, () => ({ path: name, namespace: 'stub' }));
            to(/^react-i18next$/, 'react-i18next');
            to(/^(\.\.\/)+store$/, 'store');
            to(/^(\.\.\/)+i18n$/, 'i18n');
            to(/^(\.\.\/)+api$/, 'api');
            to(/^\.\.\/visuals\/registry$/, 'registry');
            to(/^\.\.\/visuals\/palette$/, 'palette');
            to(/^\.\.\/drills\/DrillLauncher$/, 'drill');
            to(/^\.\/sampleReveal$/, 'reveal');
            to(/^\.\/sampleStill$/, 'still');
            b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({ contents: panelStubs[args.path], loader: 'js', resolveDir: root }));
            b.onResolve({ filter: /^\.\.?\// }, (args) => {
                if (!BASE || args.importer.replace(/\\/g, '/') !== panelEntry.replace(/\\/g, '/')) return undefined;
                return b.resolve(args.path, { resolveDir: join(root, 'src', 'components', 'settings'), kind: args.kind });
            });
        },
    };
    await esbuild.build({
        entryPoints: [panelEntry],
        bundle: true, format: 'cjs', platform: 'node', outfile: panelOut,
        jsx: 'automatic', loader: { '.css': 'empty', '.svg': 'dataurl' },
        packages: 'external',
        define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
        plugins: [panelStubPlugin],
        logLevel: 'silent',
    });
    const VisualKindsPanel = require(panelOut).default;
    rmSync(panelScratch, { recursive: true, force: true });

    const deferred = () => { let ok, no; const p = new Promise((a, b) => { ok = a; no = b; }); return { p, ok, no }; };
    const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const kindSwitch = (el, id) => el.querySelector(`#visual-kind-${id}`);
    const isOn = (el, id) => kindSwitch(el, id)?.getAttribute('aria-checked') === 'true';
    const isOff = (el, id) => kindSwitch(el, id)?.getAttribute('aria-checked') === 'false';
    const realRaf = globalThis.requestAnimationFrame;
    let rafCalls = 0;
    globalThis.requestAnimationFrame = (f) => { rafCalls++; return realRaf(f); };
    globalThis.__toasts = [];

    try {
        // The saved list cannot be read: nothing may be written over it.
        let sets = [];
        globalThis.__api = { getSettings: async () => { throw new Error('offline'); }, setSetting: async (...a) => { sets.push(a); } };
        await mounted('VisualKindsPanel (settings unreadable)', () => h(VisualKindsPanel, { active: true, model: '' }), async (el) => {
            await settle();
            const switches = [...el.querySelectorAll('[role="switch"]')];
            check('control: the nine cards and the small-models switch are drawn', switches.length === 10, String(switches.length));
            check('while the saved list is unread no switch is live', switches.every((s) => s.disabled), switches.filter((s) => !s.disabled).map((s) => s.id).join(', '));
            check('…and the failed read says so, instead of greyed cards with no reason', __toasts.length === 1 && __toasts[0][0] === 'error', JSON.stringify(__toasts));
            await act(async () => { kindSwitch(el, 'p5')?.click(); });
            await settle();
            check('…and a press on a card writes nothing over the saved list', sets.length === 0, JSON.stringify(sets));
        });

        // A saved list is read; every save is refused.
        sets = [];
        const saved = () => ({ visual_kinds_off: 'p5,widget', visual_tier: 'full' });
        globalThis.__api = { getSettings: async () => saved(), setSetting: async (...a) => { sets.push(a); throw new Error('server down'); } };
        globalThis.__toasts = [];
        await mounted('VisualKindsPanel (saves refused)', () => h(VisualKindsPanel, { active: true, model: '' }), async (el) => {
            await settle();
            check('control: the saved list is shown (Simulations and Widgets off, Diagrams on)',
                isOff(el, 'p5') && isOff(el, 'widget') && isOn(el, 'mermaid'));
            check('control: once it is read the switches are live', !kindSwitch(el, 'mermaid')?.disabled);
            await act(async () => { kindSwitch(el, 'mermaid')?.click(); });
            await settle();
            check('control: the save was tried and refused', sets.length === 1 && __toasts.length === 1, `${sets.length} write(s), ${__toasts.length} toast(s)`);
            check('a refused save puts the card back on (what is stored)', isOn(el, 'mermaid'));
            check('…and leaves the saved ones as they were', isOff(el, 'p5') && isOff(el, 'widget'));
        });

        // Two quick presses: the writes go one after the other, the last press last.
        sets = [];
        const first = deferred();
        globalThis.__api = {
            getSettings: async () => saved(),
            setSetting: (...a) => { sets.push(a); return sets.length === 1 ? first.p : Promise.resolve(); },
        };
        await mounted('VisualKindsPanel (two presses)', () => h(VisualKindsPanel, { active: true, model: '' }), async (el) => {
            await settle();
            await act(async () => { kindSwitch(el, 'mermaid')?.click(); });
            await act(async () => { kindSwitch(el, 'plot')?.click(); });
            check('the second save waits for the first (one write in flight)', sets.length === 1, `${sets.length} write(s) started`);
            first.ok();
            await settle();
            check('…then goes out carrying both presses, so the last one stored is the latest',
                sets.length === 2 && sets[1][1] === 'p5,widget,mermaid,plot', JSON.stringify(sets.map((s) => s[1])));
        });

        // The small-models switch pressed while a kind's save is still out: the
        // kind's write, which migrates a retired tier, must not land after it.
        sets = [];
        const held = deferred();
        globalThis.__api = {
            getSettings: async () => ({ visual_kinds_off: '', visual_tier: 'auto' }),
            setSetting: (...a) => { sets.push(a); return sets.length === 1 ? held.p : Promise.resolve(); },
        };
        await mounted('VisualKindsPanel (small-models switch behind a kind)', () => h(VisualKindsPanel, { active: true, model: '' }), async (el) => {
            await settle();
            await act(async () => { kindSwitch(el, 'mermaid')?.click(); });
            await act(async () => { el.querySelector('#visual-skip-small')?.click(); });
            held.ok();
            await settle();
            await settle();
            const tiers = sets.filter((s) => s[0] === 'visual_tier').map((s) => s[1]);
            check('the learner\'s last press on the small-models switch is the last write to the tier (OFF = full)',
                tiers.length > 0 && tiers[tiers.length - 1] === 'full', JSON.stringify(sets));
        });

        // What the page says about the model in use has to be what the server's
        // size gate (`p5Allowed`) does with it, and the three hard cards may not
        // read ON while that gate leaves the model out. A name without a size is
        // left out while the switch is on, and is never called small.
        const HARD = ['p5', 'scene3d', 'widget'];
        const told = async (model, tier, off = '') => {
            let out;
            const writes = [];
            globalThis.__api = { getSettings: async () => ({ visual_kinds_off: off, visual_tier: tier }), setSetting: async (...a) => { writes.push(a); } };
            await mounted(`VisualKindsPanel (${model}, ${tier})`, () => h(VisualKindsPanel, { active: true, model }), async (el) => {
                await settle();
                const sw = el.querySelector('#visual-skip-small');
                const cards = () => HARD.map((k) => (isOn(el, k) ? 'on' : 'off') + (kindSwitch(el, k).disabled ? '-locked' : '')).join(' ');
                out = { text: el.querySelector('#visual-skip-small-why').textContent, on: sw.getAttribute('aria-checked') === 'true', disabled: sw.disabled, cards: cards(), easy: isOn(el, 'mermaid') && !kindSwitch(el, 'mermaid').disabled, writes };
                await act(async () => { kindSwitch(el, 'scene3d').closest('label').click(); });
                await settle();
                out.pressWrote = writes.length;
                if (!sw.disabled) { await act(async () => { sw.click(); }); await settle(); out.after = cards(); }
            });
            return out;
        };
        const LOCKED = 'off-locked off-locked off-locked';
        const small = await told('qwen3:8b', 'full');
        check('size check off: a small model is called small and the three hard cards are on', /is small .*may get them wrong/.test(small.text) && !small.on && small.cards === 'on on on', JSON.stringify(small));
        const skipped = await told('qwen3:8b', 'auto');
        check('size check on, small model: the three show off and locked, the line says why, the easy ones stay on',
            skipped.cards === LOCKED && /qwen3:8b.* is small .*so these three are left out/.test(skipped.text) && skipped.easy, JSON.stringify(skipped));
        check('…a press on a locked card writes nothing, and turning the check off gives the three back',
            skipped.pressWrote === 0 && skipped.after === 'on on on' && skipped.writes.every((w) => w[0] === 'visual_tier'), JSON.stringify(skipped));
        const big = await told('qwen3:32b', 'auto');
        check('a large model is called large enough and keeps the three with the size check on', /is large enough/.test(big.text) && big.on && big.cards === 'on on on', JSON.stringify(big));
        const hosted = await told('z-ai/glm-5.3-flash', 'auto');
        check('a name without a size is left out too, and the reason is the missing size', hosted.cards === LOCKED && /size of .* is unknown, so these three are left out/.test(hosted.text), JSON.stringify(hosted));
        const cloud = await told('minimax-m2.5:cloud', 'auto');
        check('a ":cloud" model counts as large', /is large enough/.test(cloud.text) && cloud.cards === 'on on on', JSON.stringify(cloud));
        const stuck = await told('qwen3:8b', 'auto', 'p5,scene3d,widget');
        check('small model, check on, all three off by hand: the switch stays live, or nothing could be turned on again', !stuck.disabled && stuck.after === 'off off off', JSON.stringify(stuck));
        // The retired tier reads as three kinds off with nothing in the kinds list.
        const left = [];
        globalThis.__api = { getSettings: async () => ({ visual_kinds_off: '', visual_tier: 'basic' }), setSetting: async (...a) => { left.push(a.join('=')); } };
        await mounted('VisualKindsPanel (retired tier)', () => h(VisualKindsPanel, { active: true, model: 'qwen3:32b' }), async (el) => {
            await settle();
            await act(async () => { el.querySelector('#visual-skip-small').click(); });
            await settle();
            check('leaving the retired "basic" tier stores the three as off first, so cards that show off are off',
                HARD.every((k) => isOff(el, k)) && left.join(' ') === 'visual_kinds_off=p5,scene3d,widget visual_tier=full', left.join(' '));
        });
        const none = await told('qwen3:32b', 'auto', 'p5,scene3d,widget');
        check('with the three switched off by hand they stay pressable and the size check does not take the blame', none.cards === 'off off off' && !/left out/.test(none.text), JSON.stringify(none));
        const [under, at] = [await told('phi4:13b', 'auto'), await told('phi4:14b', 'auto')];
        check('the line is drawn at 14B: 13B is left out, 14B is not', under.cards === LOCKED && at.cards === 'on on on', `${under.cards} / ${at.cards}`);
        const num = (file, name) => Number(read(file).match(new RegExp(`${name}\\s*=\\s*(\\d+)`))?.[1]);
        check('the page and the server draw the line at the same size', num('src/utils/modelTiers.ts', 'HARD_VISUALS_MIN_B') === 14 && num('server/ai.js', 'P5_MIN_PARAMS_B') === 14);

        // Less movement: the widget sample's pointer loop does not run.
        sets = [];
        globalThis.__api = { getSettings: async () => ({}), setSetting: async () => { } };
        globalThis.__reduced = false;
        rafCalls = 0;
        await mounted('VisualKindsPanel (normal motion)', () => h(VisualKindsPanel, { active: true, model: '' }), async () => {
            await settle();
            check('control: with normal motion the widget sample\'s loop runs', rafCalls > 0, `${rafCalls} frame request(s)`);
        });
        globalThis.__reduced = true;
        rafCalls = 0;
        await mounted('VisualKindsPanel (reduced motion)', () => h(VisualKindsPanel, { active: true, model: '' }), async () => {
            await settle();
            check('a reader who asked for less movement gets no running widget demo', rafCalls === 0, `${rafCalls} frame request(s)`);
        });

        // The kinds are rows in a narrow pane and cards in a wide one. The switch must be
        // the same element in both, or a keyboard user loses their place when it changes.
        panelW = 358;
        await mounted('VisualKindsPanel (rows to cards)', () => h(VisualKindsPanel, { active: true, model: '' }), async (el) => {
            await settle();
            const sw = kindSwitch(el, 'p5');
            const shape = () => sw.closest('label').className;
            const row = shape();
            sw.focus();
            panelW = 624;
            await act(async () => { window.dispatchEvent(new window.Event('resize')); });
            check('control: the kinds change shape with the width', shape() !== row);
            check('a focused switch keeps the focus when rows become cards', document.activeElement === sw && kindSwitch(el, 'p5') === sw);
        });
    } finally {
        globalThis.requestAnimationFrame = realRaf;
        globalThis.__reduced = false;
        panelW = 0;
        globalThis.__api = undefined;
    }
}

// ---------------------------------------------------------------------------
section('a stored 0 in the feed settings is shown as 0, not as the default');
{
    globalThis.__api = {
        getSettings: async () => ({ feed_recall_per_batch: '0', feed_due_per_day: '0', feed_new_per_project: '0', feed_focus_total: '8', feed_max_parts: '0', feed_focus_per_project: '99' }),
        setSetting: async () => { },
    };
    globalThis.__setState({ addToast() { } });
    await mounted('FeedSettingsPanel', () => h(FeedSettingsPanel, { active: true }), async (el) => {
        await flush();
        const field = (key) => el.querySelector(`#feed-${key}`)?.value;
        check('control: a stored 8 is shown as 8', field('feed_focus_total') === '8', field('feed_focus_total'));
        check('"Recall questions per batch" stored as 0 reads 0 (0 turns it off)', field('feed_recall_per_batch') === '0', field('feed_recall_per_batch'));
        check('"Due per day" stored as 0 reads 0', field('feed_due_per_day') === '0', field('feed_due_per_day'));
        check('"New per project" stored as 0 reads 0', field('feed_new_per_project') === '0', field('feed_new_per_project'));
        // The server clamps a stored number into the same bounds, so a 0 where the
        // lower bound is 1 is read as 1 there and is shown as 1 here.
        check('a part count stored as 0 (lower bound 1) reads 1, as the server reads it', field('feed_max_parts') === '1', field('feed_max_parts'));
        check('a number stored above its upper bound reads as the bound', field('feed_focus_per_project') === '10', field('feed_focus_per_project'));
    });
}

// ---------------------------------------------------------------------------
section('a mastery number that was clamped or left empty goes back into its field');
{
    const saved = [];
    let offline = false;
    globalThis.__api = { setSetting: async (k, v) => { if (offline) throw new Error('offline'); saved.push([k, v]); } };
    globalThis.__setState({ addToast() { } });
    const type = async (input, value) => {
        await act(async () => {
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value);
            input.dispatchEvent(new window.Event('input', { bubbles: true }));
        });
        await act(async () => { input.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true })); });
        await flush();
    };
    await mounted('LearningSettings', () => h(LearningSettings, { active: true, snapshot: { ok: true, values: {} } }), async (el, rerender) => {
        await flush();
        const said = (radio, by) => doc.getElementById(radio.getAttribute(by) ?? '')?.textContent ?? '';
        const ways = [...el.querySelectorAll('input[type="radio"]')];
        check('each way to prove a topic is named by its name, its line the description', ways.length === 3 && ways.every((r) => said(r, 'aria-labelledby') && said(r, 'aria-describedby') && !said(r, 'aria-labelledby').includes(said(r, 'aria-describedby'))),
            ways.map((r) => `${said(r, 'aria-labelledby')} | ${said(r, 'aria-describedby')}`).join(' / '));
        const byLabel = (re) => [...el.querySelectorAll('label')].find((l) => re.test(l.textContent))?.control;
        const threshold = byLabel(/Mastery estimate to pass/);
        const pass = byLabel(/Mastery check score to pass/);
        const decay = byLabel(/Days before a proven topic fades/);
        if (!threshold || !pass || !decay) { check('the four mastery fields are found', false); return; }
        const sentence = () => [...el.querySelectorAll('p')].find((p) => /counts as proven/.test(p.textContent))?.textContent ?? '';

        // With sync on, the same number may have changed on another computer since
        // this screen opened: passing through a field must not write this one back.
        await act(async () => { threshold.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true })); });
        await act(async () => { threshold.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true })); });
        await flush();
        check('a field entered and left as it was writes nothing', saved.length === 0, JSON.stringify(saved));

        await type(threshold, '150');
        check('150% is saved as 100% and the field says 100', saved.some(([k, v]) => k === 'mastery_threshold' && v === '1') && threshold.value === '100', threshold.value);
        await type(decay, '999');
        check('999 days is saved as 365 and the field says 365', saved.some(([k, v]) => k === 'decay_days' && v === '365') && decay.value === '365', decay.value);
        check('…and so does the sentence above it', /fading after 365 days/.test(sentence()), sentence());
        saved.length = 0;
        await type(threshold, '');
        check('an empty percentage is saved as the default 85%, not 0', saved.some(([k, v]) => k === 'mastery_threshold' && v === '0.85'), JSON.stringify(saved));
        check('…and the field says 85', threshold.value === '85', threshold.value);
        await type(pass, '');
        check('an empty pass score is saved as the default 80%', saved.some(([k, v]) => k === 'mastery_check_pass' && v === '0.8') && pass.value === '80', `${JSON.stringify(saved)} ${pass.value}`);

        // The server reads a stored 0 as "unset" and runs 85% / 80% (settingsStore.js),
        // so the screen cannot offer a 0: it would say "proven at 0%" over a gate at 85%.
        check('both pass fields stop at 1', threshold.min === '1' && pass.min === '1', `${threshold.min} ${pass.min}`);
        saved.length = 0;
        await type(threshold, '0');
        check('0% to pass is saved as 1%, never as 0', saved.some(([k, v]) => k === 'mastery_threshold' && v === '0.01') && !saved.some(([, v]) => v === '0') && threshold.value === '1', `${JSON.stringify(saved)} ${threshold.value}`);
        check('…and the sentence says 1', /proven at 1% estimated/.test(sentence()), sentence());
        await type(pass, '0');
        check('a pass score of 0 is saved as 1%, never as 0', saved.some(([k, v]) => k === 'mastery_check_pass' && v === '0.01') && pass.value === '1', `${JSON.stringify(saved)} ${pass.value}`);

        // A save that failed leaves what was typed, not a clamped number that was never stored.
        offline = true;
        await type(threshold, '150');
        check('a failed save does not put a clamped number in the field', threshold.value === '150', threshold.value);
        offline = false;

        // The assistant changes a setting while a number is being typed: the page reads
        // its settings again, and the field in hand keeps what is in it.
        const again = (values) => rerender(() => h(LearningSettings, { active: true, snapshot: { ok: true, values } }));
        await again({ mastery_threshold: '0.6', decay_days: '20' });
        check('settings read again: a number whose save was refused stays, the others arrive', threshold.value === '150' && decay.value === '20', `${threshold.value} ${decay.value}`);
        await type(threshold, '150');
        await act(async () => { threshold.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true })); });
        await again({ mastery_threshold: '0.7', decay_days: '30' });
        check('settings read again: a field only stood in takes the new number', threshold.value === '70' && decay.value === '30', `${threshold.value} ${decay.value}`);
        await act(async () => { threshold.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true })); });
        await flush();
        await act(async () => {
            threshold.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }));
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(threshold, '9');
            threshold.dispatchEvent(new window.Event('input', { bubbles: true }));
        });
        await again({ mastery_threshold: '0.6', decay_days: '45' });
        check('…one being typed in keeps what was typed, and the others are read', threshold.value === '9' && decay.value === '45', `${threshold.value} ${decay.value}`);
        await act(async () => { threshold.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true })); });
        await flush();
        await again({ mastery_threshold: '0.65' });
        check('…and is read again once it was left', threshold.value === '65', threshold.value);
    });
}


// ---------------------------------------------------------------------------
section('Model jobs: a refused save puts the control back and says so');
{
    const toasts = [];
    const stored = { pdf_math_recovery: 'auto', pdf_recovery_vision: 'auto' };
    let refuse = () => true;
    globalThis.__api = {
        setSetting: async (k, v) => { if (refuse(k)) throw new Error('server down'); stored[k] = v; },
        getSettings: async () => ({ ...stored }),
        setEmbeddingSettings: async () => { throw new Error('server down'); },
        getAtlasNaming: async () => null,
        getMediaDescriptionStatus: async () => null,
        getEmbeddingModels: async () => ({ provider: 'ollama', available: false, models: [] }),
    };
    globalThis.__setState({ addToast: (kind, title) => toasts.push(`${kind}:${title}`) });
    const emb = {
        embStatus: { config: { enabled: true, vecAvailable: true, provider: 'auto', model: 'nomic-embed-text', modelIsDefault: false } },
        embModelInput: 'nomic-embed-text', setEmbModelInput() { }, loadEmbStatus: async () => { },
    };
    const props = {
        active: true, snapshot: { ok: true, values: { ...stored } }, models: [], modelsLoading: false,
        loadModels() { }, currentModel: '', emb,
    };
    await mounted('ModelJobsSection', () => h(ModelJobsSection, props), async (el) => {
        await flush();
        const radio = (v) => el.querySelector(`input[name="recovery-mode"][value="${v}"]`);
        if (!radio('ocr')) {
            // The row may start closed: open it by its own button.
            const row = buttonNamed(el, /PDF math recovery|math recovery/i);
            if (row) await press(row);
        }
        if (!radio('ocr')) { check('the PDF recovery choices are found', false); return; }
        check('control: the stored mode is chosen', radio('auto').checked);

        await press(radio('ocr'));
        check('a refused mode change goes back to the stored mode', radio('auto').checked && !radio('ocr').checked,
            ['auto', 'ocr', 'vision', 'off'].filter((v) => radio(v).checked).join(','));
        check('…and a toast says it was not saved', toasts.includes("error:That wasn't saved"), toasts.join(' | '));

        // Half written: the on/off half is stored, the vision half refused.
        // What is stored is "off", which is neither the old mode nor a guess.
        refuse = (k) => k === 'pdf_recovery_vision';
        await press(radio('off'));
        await flush();
        check('when one of the pair was written, the control shows what is stored', radio('off').checked && stored.pdf_math_recovery === 'off',
            ['auto', 'ocr', 'vision', 'off'].filter((v) => radio(v).checked).join(','));

        // Nothing is read back. With the settings read failing, a half write
        // still shows the pair it left: from off/auto, "ocr" writes the on/off
        // half (auto) and the vision half is refused, so the pair is auto/auto.
        const getSettings = globalThis.__api.getSettings;
        globalThis.__api.getSettings = async () => { throw new Error('server down'); };
        await press(radio('ocr'));
        await flush();
        check('a half write with the settings read failing shows the stored pair', radio('auto').checked
            && stored.pdf_math_recovery === 'auto' && stored.pdf_recovery_vision === 'auto',
            ['auto', 'ocr', 'vision', 'off'].filter((v) => radio(v).checked).join(','));
        // A later press refused whole keeps showing that pair.
        refuse = () => true;
        await press(radio('vision'));
        await flush();
        check('…and a later press refused whole still shows it', radio('auto').checked,
            ['auto', 'ocr', 'vision', 'off'].filter((v) => radio(v).checked).join(','));
        globalThis.__api.getSettings = getSettings;

        toasts.length = 0;
        const sw0 = () => el.querySelector('[role="switch"][aria-label="Enable semantic search"]');
        if (!sw0()) {
            const row = buttonNamed(el, /Vault semantic search/);
            if (row) await press(row);
        }
        const sw = sw0();
        if (!sw) { check('the semantic search switch is found', false); return; }
        await press(sw);
        check('a refused semantic-search switch says it was not saved', toasts.includes("error:That wasn't saved"), toasts.join(' | ') || 'no toast');
    });
    globalThis.__api = undefined;
}

// ---------------------------------------------------------------------------
section('Security: closed until asked, only the pressed button spins, and an error is not cleared by an older success');
{
    const signOut = deferred(), disable = deferred();
    globalThis.__api = {
        getApiKey: async () => ({ apiKey: null }),
        disableAuth: () => disable.promise,
        signOutEverywhere: () => signOut.promise,
    };
    globalThis.__setState({ authSite: false, authEnabled: true, loadAuth: async () => { }, addToast() { } });
    // The success line clears itself after 4 s. Those timers are held here and
    // run by hand; every other timer runs as usual.
    const realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout;
    const held = new Map();
    let nextId = 1e9;
    globalThis.setTimeout = (fn, ms, ...a) => {
        if (ms !== 4000) return realSet(fn, ms, ...a);
        const id = nextId++;
        held.set(id, fn);
        return id;
    };
    globalThis.clearTimeout = (id) => { if (held.has(id)) held.delete(id); else realClear(id); };
    // The panel tells the device list to reload with a DOM event.
    const realEvent = globalThis.Event;
    globalThis.Event = window.Event;
    try {
        await mounted('SecuritySettings', () => h(SecuritySettings), async (el) => {
            await flush();
            // A password is asked for when its job is chosen, so the rare jobs are
            // rows with a button and no field or filled button stands at rest.
            check('no password field is open at rest', el.querySelectorAll('input').length === 0, `${el.querySelectorAll('input').length} open`);
            check('…and no button is the main one', !el.querySelector('.bg-accent'));
            const changeBtn = buttonNamed(el, /^Change password$/);
            const openSignOut = buttonNamed(el, /^Sign out$/);
            const openRemove = () => buttonNamed(el, /^Remove$/);
            const removeBtn = openRemove();
            if (!changeBtn || !openSignOut || !removeBtn) { check('the three password rows are found', false); return; }
            await press(openSignOut);
            const signOutBtn = buttonNamed(el, /^Sign out everywhere$/);
            if (!signOutBtn) { check('the sign-out form opens in its row', false); return; }
            check('opening a row leaves one form open', el.querySelectorAll('form').length === 1 && el.querySelectorAll('input').length === 1);
            await setInput(signOutBtn.closest('form').querySelector('input'), 'a-long-password');
            await press(signOutBtn);
            check('control: the pressed button reports busy', signOutBtn.getAttribute('aria-busy') === 'true');
            check('"Change password" does not spin while signing out', changeBtn.getAttribute('aria-busy') !== 'true');
            check('"Remove" does not spin while signing out', removeBtn.getAttribute('aria-busy') !== 'true');
            check('…but both wait until it answers', changeBtn.disabled && removeBtn.disabled);

            // Gone on to something else while it is pending: the answer does not pull the focus back.
            const elsewhere = doc.body.appendChild(doc.createElement('input'));
            elsewhere.focus();
            await act(async () => { signOut.resolve({}); });
            await flush();
            check('an answer that comes late leaves the focus where the reader has gone', doc.activeElement === elsewhere, doc.activeElement?.outerHTML.slice(0, 80));
            elsewhere.remove();
            const status = () => [...el.querySelectorAll('[role="status"]')].map((s) => s.textContent).join('');
            check('control: the success line is shown', /signed out/i.test(status()), status());
            check('…in the row it was made in, whose form has closed', /signed out/i.test(el.querySelector('[data-security-row="signout"] [role="status"]')?.textContent ?? '') && !el.querySelector('form'));
            // An error within the 4 s: a new password that is too short.
            await press(buttonNamed(el, /^Change password$/));
            await press(buttonNamed(el, /^Update password$/));
            check('control: the error is shown', /at least 10 characters/.test(status()), status());
            await act(async () => { for (const fn of [...held.values()]) fn(); held.clear(); });
            check('the earlier success\'s timer does not clear the newer error', /at least 10 characters/.test(status()), status() || 'nothing shown');

            const inputs = () => [...el.querySelectorAll('input')];
            check('an open form has the focus in its first field', doc.activeElement === inputs()[0]);
            await setInput(inputs()[0], 'typed-before');
            await press(openRemove());
            check('another row\'s form takes the place of the open one, empty and with the focus', el.querySelectorAll('form').length === 1 && inputs().length === 1 && inputs()[0].value === '' && doc.activeElement === inputs()[0]);
            // A browser takes the focus from a button that is disabled while it works; jsdom does not.
            await setInput(inputs()[0], 'not-the-password');
            await press(buttonNamed(el, /^Remove password$/));
            await act(async () => { doc.activeElement.blur(); disable.reject(new Error('Current password is incorrect')); });
            await flush();
            check('a refused password is said in its row, and the focus is back in the form', /incorrect/.test(el.querySelector('[data-security-row="disable"] [role="status"]')?.textContent ?? '') && doc.activeElement === inputs()[0]);
            await act(async () => { inputs()[0].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
            await flush();
            check('Escape closes the form, the focus on the button that opened it', !el.querySelector('form') && doc.activeElement === openRemove(), doc.activeElement?.outerHTML.slice(0, 80));
            check('that Remove has a name of its own, beside each device\'s Remove', openRemove().getAttribute('aria-label') === 'Remove password');
            await press(openRemove());
            await act(async () => { globalThis.__setState({ authEnabled: false }); });
            await act(async () => { globalThis.__setState({ authEnabled: true }); });
            check('a password removed elsewhere closes the open form', !el.querySelector('form'));
        });
    } finally {
        globalThis.setTimeout = realSet;
        globalThis.clearTimeout = realClear;
        globalThis.Event = realEvent;
        globalThis.__api = undefined;
    }
}

// ---------------------------------------------------------------------------
section('Security: the pressed API-key button spins, the other only waits');
{
    for (const [label, call] of [[/^Regenerate key$/, 'regenerateApiKey'], [/^Delete key$/, 'deleteApiKey']]) {
        const answer = deferred();
        globalThis.__api = {
            getApiKey: async () => ({ apiKey: 'tm_test_key' }),
            regenerateApiKey: () => (call === 'regenerateApiKey' ? answer.promise : new Promise(() => { })),
            deleteApiKey: () => (call === 'deleteApiKey' ? answer.promise : new Promise(() => { })),
        };
        globalThis.__setState({ authSite: false, authEnabled: true, loadAuth: async () => { }, addToast() { } });
        const realEvent = globalThis.Event;
        globalThis.Event = window.Event;
        try {
            await mounted('SecuritySettings', () => h(SecuritySettings), async (el) => {
                await flush();
                const pressed = buttonNamed(el, label);
                const other = buttonNamed(el, call === 'regenerateApiKey' ? /^Delete key$/ : /^Regenerate key$/);
                if (!pressed || !other) { check('the two API-key buttons are found', false); return; }
                await press(pressed);
                check(`"${pressed.textContent.trim()}" spins while it works`, pressed.getAttribute('aria-busy') === 'true', pressed.outerHTML.slice(0, 120));
                check('…the other key button does not spin, but waits', other.getAttribute('aria-busy') !== 'true' && other.disabled);
                await act(async () => { answer.resolve({ apiKey: 'tm_new_key' }); });
                await flush();
            });
        } finally {
            globalThis.Event = realEvent;
            globalThis.__api = undefined;
        }
    }
}

// ---------------------------------------------------------------------------
section('SearXNG: leaving the address unchanged saves nothing and says nothing');
{
    const sets = [], toasts = [];
    globalThis.__api = { setSetting: async (k, v) => { sets.push([k, v]); } };
    globalThis.__setState({ addToast: (kind, title) => toasts.push(`${kind}:${title}`) });
    await mounted('WebAnswersSection', () => h(WebAnswersSection, {
        active: true, snapshot: { ok: true, values: { searxng_url: 'http://localhost:8080' } },
    }), async (el) => {
        await flush();
        let input = el.querySelector('input[placeholder="http://localhost:8080"]');
        if (!input) {
            const row = buttonNamed(el, /Advanced search/i);
            if (row) await press(row);
            input = el.querySelector('input[placeholder="http://localhost:8080"]');
        }
        if (!input) { check('the SearXNG field is found', false); return; }
        check('control: the stored address is shown', input.value === 'http://localhost:8080', input.value);
        await act(async () => { input.focus(); });
        await act(async () => { input.blur(); });
        await flush();
        check('a focus and blur with no change writes nothing', sets.length === 0, JSON.stringify(sets));
        check('…and shows no "saved" toast', toasts.length === 0, toasts.join(' | '));
        await act(async () => { input.focus(); });
        await setInput(input, 'http://search.lan:8080');
        await act(async () => { input.blur(); });
        await flush();
        check('control: a changed address is saved on blur', sets.some(([k, v]) => k === 'searxng_url' && v === 'http://search.lan:8080'), JSON.stringify(sets));
    });
    globalThis.__api = undefined;
}

// ---------------------------------------------------------------------------
section('a field still holding what was typed is saved when its screen goes');
{
    const sets = [];
    const type = async (input, value) => { await act(async () => { input.focus(); }); await setInput(input, value); };
    globalThis.__api = { setSetting: async (k, v) => { sets.push([k, v]); } };
    globalThis.__setState({ addToast() { } });
    const learning = () => h(LearningSettings, { active: true, snapshot: { ok: true, values: { decay_days: '30' } } });
    const decayOf = (el) => [...el.querySelectorAll('label')].find((l) => /Days before a proven topic fades/.test(l.textContent))?.control;
    await mounted('LearningSettings', learning, async (el) => { await flush(); await act(async () => { decayOf(el).focus(); }); });
    await flush();
    check('a number only stood in writes nothing', sets.length === 0, JSON.stringify(sets));
    await mounted('LearningSettings', learning, async (el) => { await flush(); await type(decayOf(el), '45'); });
    await flush();
    check('a number typed when the screen goes is saved, once', JSON.stringify(sets) === '[["decay_days","45"]]', JSON.stringify(sets));

    sets.length = 0;
    const web = () => h(WebAnswersSection, { active: true, snapshot: { ok: true, values: { searxng_url: 'http://localhost:8080' } } });
    const address = async (el) => {
        await flush();
        const find = () => el.querySelector('input[placeholder="http://localhost:8080"]');
        if (!find()) await press(buttonNamed(el, /Advanced search/i));
        return find();
    };
    await mounted('WebAnswersSection', web, async (el) => { const input = await address(el); await act(async () => { input.focus(); }); });
    await flush();
    check('an address only stood in writes nothing', sets.length === 0, JSON.stringify(sets));
    await mounted('WebAnswersSection', web, async (el) => { await type(await address(el), 'http://search.lan:8080'); });
    await flush();
    check('an address typed when the screen goes is saved, once', JSON.stringify(sets.filter(([k]) => k === 'searxng_url')) === '[["searxng_url","http://search.lan:8080"]]', JSON.stringify(sets));

    // Back presses blur the field first, and the screen goes while that save is still out.
    const keys = [];
    globalThis.__api = { ...globalThis.__api, setSearchKey: (p, v) => { keys.push(v); return new Promise(() => { }); } };
    await mounted('WebAnswersSection', web, async (el) => {
        await address(el);
        const key = [...el.querySelectorAll('label')].find((l) => /Tavily/.test(l.textContent))?.control;
        await type(key, 'made-up-key');
        await act(async () => { key.blur(); });
    });
    await flush();
    check('a search key whose save is still out when the screen goes is sent once', JSON.stringify(keys) === '["made-up-key"]', JSON.stringify(keys));
    globalThis.__api = undefined;
}

// ---------------------------------------------------------------------------
section('welcome: the "another hosted provider" card does not claim an OpenRouter library');
{
    globalThis.__api = {
        getAIStatus: async () => ({
            enabled: true, available: true, provider: 'openai', baseUrl: 'https://openrouter.ai/api/v1',
            hasApiKey: true, model: 'some/model',
        }),
        getModels: async () => ({ success: true, models: [] }),
        setSetting: async () => { },
        setAIKey: async () => { },
    };
    await mounted('ConnectModel', () => h(ConnectModel, { onStatus() { } }), async (el) => {
        await flush();
        await flush();
        const way = (v) => el.querySelector(`input[name="welcome_model_way"][value="${v}"]`);
        if (!way('key')) { check('the three ways are found', false); return; }
        check('control: an OpenRouter library opens on the OpenRouter card', way('openrouter').checked);
        check('control: …which says it is connected', /Connected to OpenRouter/.test(el.textContent));
        await press(way('key'));
        check('the key card does not say "Connected to openrouter.ai"', !/Connected to openrouter\.ai/.test(el.textContent),
            el.textContent.match(/Connected to [^.]*/)?.[0] ?? '');
        const address = [...el.querySelectorAll('label')].find((l) => /API address/.test(l.textContent));
        check('…it shows the address and key fields', !!address);
        const hint = () => /A key is already saved for this address/.test(el.textContent);
        check('control: the saved-key hint shows for the saved address', hint());
        const anthropic = buttonNamed(el, /^Anthropic$/);
        if (!anthropic) { check('the Anthropic preset is found', false); return; }
        await press(anthropic);
        check('the saved-key hint is gone once another address is typed', !hint());

        // An OpenRouter address saved from this card lands on the OpenRouter card.
        const openrouter = buttonNamed(el, /^OpenRouter$/);
        const key = el.querySelector('input[type="password"]');
        const save = buttonNamed(el, /^Save and connect$/);
        if (!openrouter || !key || !save) { check('the preset, key field and save button are found', false); return; }
        await press(openrouter);
        await setInput(key, 'sk-or-test');
        await press(save);
        await flush();
        check('saving an OpenRouter address moves to the OpenRouter card', way('openrouter').checked && /Connected to OpenRouter/.test(el.textContent),
            ['openrouter', 'key', 'local'].filter((v) => way(v).checked).join(','));
    });
    globalThis.__api = undefined;
}

// ---------------------------------------------------------------------------
section('welcome: an OpenRouter address saved with no key says the key is missing');
{
    // OpenRouter answers its address without a key, so the status after the
    // save is available but keyless: ready on neither card.
    let status = {
        enabled: true, available: true, provider: 'openai', baseUrl: 'https://api.anthropic.com/v1',
        hasApiKey: false, model: '',
    };
    globalThis.__api = {
        getAIStatus: async () => status,
        getModels: async () => ({ success: true, models: [] }),
        setSetting: async (k, v) => { if (k === 'ai_openai_base_url') status = { ...status, baseUrl: v }; },
        setAIKey: async () => { status = { ...status, hasApiKey: true }; },
    };
    await mounted('ConnectModel', () => h(ConnectModel, { onStatus() { } }), async (el) => {
        await flush();
        await flush();
        const way = (v) => el.querySelector(`input[name="welcome_model_way"][value="${v}"]`);
        if (!way('key')) { check('the three ways are found', false); return; }
        check('control: a keyless library opens on the key card', way('key').checked);
        const openrouter = buttonNamed(el, /^OpenRouter$/);
        const save = buttonNamed(el, /^Save and connect$/);
        if (!openrouter || !save) { check('the preset and save button are found', false); return; }
        await press(openrouter);
        await press(save);
        await flush();
        const alert = el.querySelector('[role="alert"]');
        check('a save with no key says the key is missing', /Paste the key first/.test(alert?.textContent ?? ''), alert?.textContent ?? '(no alert)');
        check('…and stays beside the key field', way('key').checked && !!el.querySelector('input[type="password"]'));
        await setInput(el.querySelector('input[type="password"]'), 'sk-or-test');
        await press(buttonNamed(el, /^Save and connect$/));
        await flush();
        check('control: with the key typed it moves to the OpenRouter card', way('openrouter').checked && /Connected to OpenRouter/.test(el.textContent),
            ['openrouter', 'key', 'local'].filter((v) => way(v).checked).join(','));
    });
    globalThis.__api = undefined;
}

// ---------------------------------------------------------------------------
section('the colour that adds nothing is named, and typing over it replaces it');
await mounted('ColorField', () => h(ColorField, { value: '#ffffff', onChange() { }, colors: ['#cae5f2', '#ffffff'], names: ['Sky', 'Paper'], label: 'Background', none: '#ffffff' }), async (el, rerender) => {
    const field = () => el.querySelector('input[type="text"], input:not([type])');
    const shown = () => field()?.value || field()?.placeholder;
    check('at rest it reads "No tint", not a code', shown() === 'No tint', shown());
    await act(async () => { field().focus(); });
    await flush(); await flush();
    check('focused, it holds the code', field().value === '#ffffff', field().value);
    check('…all of it selected, so a typed colour replaces it', field().selectionStart === 0 && field().selectionEnd === 7, `${field().selectionStart}-${field().selectionEnd}`);
    await act(async () => { field().blur(); });
    check('left again, it reads "No tint"', shown() === 'No tint', shown());
    await rerender(() => h(ColorField, { value: '#cae5f2', onChange() { }, colors: ['#cae5f2', '#ffffff'], names: ['Sky', 'Paper'], label: 'Background', none: '#ffffff' }));
    check('a colour that does tint shows its code', field().value === '#cae5f2', field().value);
});

// ---------------------------------------------------------------------------
section('welcome: an address is OpenRouter by its host name, not by text inside it');
{
    let isOpenRouter = null;
    try {
        const js = esbuild.buildSync({ stdin: { contents: read('src/components/welcome/modelWay.ts'), resolveDir: join(root, 'src/components/welcome'), loader: 'ts' }, bundle: true, write: false, format: 'cjs' }).outputFiles[0].text;
        const m = { exports: {} };
        new Function('module', 'exports', js)(m, m.exports);
        isOpenRouter = m.exports.isOpenRouter;
    } catch { /* not in this tree */ }
    check('control: modelWay.ts exports isOpenRouter', typeof isOpenRouter === 'function');
    if (isOpenRouter) {
        for (const url of ['https://openrouter.ai/api/v1', 'openrouter.ai/api/v1', 'HTTPS://OpenRouter.AI/api/v1/', 'https://eu.openrouter.ai/api/v1', 'https://openrouter.ai:443/api/v1']) {
            check(`OpenRouter: ${url}`, isOpenRouter(url) === true);
        }
        for (const url of ['https://proxy.example/x.openrouter.ai/v1', 'https://proxy.example/?to=https://openrouter.ai/api', 'https://notopenrouter.ai/v1',
            'https://openrouter.ai.example.com/v1', '', 'not a url']) {
            check(`not OpenRouter: ${url || '(empty)'}`, isOpenRouter(url) === false);
        }
    }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
