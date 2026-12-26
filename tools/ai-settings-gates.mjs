#!/usr/bin/env node
/**
 * Settings → AI & Models: what the panel keeps on screen after something
 * under it changes.
 *
 * The real AISettings is MOUNTED in jsdom, with the real serving-provider
 * list inside it (opened and ticked the way a learner does); the api, the
 * store and the sections that draw their own requests are stubs, and the two
 * other pieces this panel talks to (the connection list, the model picker) are
 * small stand-ins that expose what the panel hands them.
 *
 *   - The machines behind a router are listed per model. The list read for one
 *     model was kept when the model changed, and the providers ticked from it
 *     were saved as the order for the next one (a tick on the second model made
 *     "3." of two ticks on the first). A request that failed was kept
 *     as "this endpoint publishes no list" and never asked again.
 *   - Removing the Ollama model in use left it chosen: the reconcile effect
 *     keeps a saved name that is not installed, so no "Choose a model" line
 *     showed and every call named a model the server no longer had.
 *   - A server that sets the model itself (`modelFixed`): the real connection
 *     list shows one line and no service, and the page shows no "Not connected
 *     yet" and no model picker, even for a connection saved before.
 *   - A server that refuses the Labs switch: the real Labs panel shows no
 *     switch, past sessions are still there to open or delete, and a teacher
 *     already on keeps its record switch while the server takes that one.
 *
 *   node tools/ai-settings-gates.mjs
 *   node tools/ai-settings-gates.mjs --head   (AISettings as it was at HEAD, to watch the cases fail)
 */
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HEAD = process.argv.includes('--head');

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
    cond ? pass++ : fail++;
    console.log(`${cond ? '  ok  ' : ' FAIL '} ${name}${cond || !detail ? '' : `  — ${detail}`}`);
};

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { pretendToBeVisual: true, url: 'http://localhost/settings' });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
for (const k of ['HTMLElement', 'Element', 'Node', 'KeyboardEvent', 'MouseEvent', 'FocusEvent', 'Event']) if (window[k]) globalThis[k] = window[k];
globalThis.localStorage = window.localStorage;
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has none; a page inside a section is mounted before it is opened.
window.ResizeObserver = globalThis.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
window.matchMedia = (q) => ({ matches: /pointer: fine/.test(q), media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });

const settingsDir = path.join(ROOT, 'src', 'components', 'settings');
const stubs = {
    'react-i18next': `export const useTranslation = () => ({ t: (k, o) => { let s = k; for (const [a, b] of Object.entries(o ?? {})) s = s.replace('{{' + a + '}}', b); return s; }, i18n: { language: 'en' } });`,
    'i18n': `export default { t: (k) => k, language: 'en' }; export const k = (s) => s; export const currentLocale = () => 'en';`,
    'store': `const s = { addToast: () => {}, showConfirm: async () => true, aiConfigRev: 0 };
        export const useStore = (sel) => sel(s); useStore.getState = () => s;
        useStore.setState = (f) => { const p = typeof f === 'function' ? f(s) : f; if (p.aiConfigRev !== undefined) globalThis.__announced = (globalThis.__announced ?? 0) + 1; };`,
    'api': `export const api = new Proxy({}, { get: (_, name) => (...args) => globalThis.__api(name, args) });
        export const newAttemptId = () => 'attempt';`,
    'nothing': `export default function Stub() { return null; }`,
    'navigate': `export const useAppNavigate = () => () => { };`,
    // The connection in use, reported the way the real list reports it.
    'connections': `import { useEffect } from 'react';
        export default function ConnectionsPanel({ onActive, onFixed }) {
            useEffect(() => { onActive?.(globalThis.__connection); onFixed?.(!!globalThis.__fixed); }, []);
            return null;
        }`,
    // What the panel hands the picker: the chosen id, and a button per way to change it.
    'picker': `import { createElement as h } from 'react';
        export default function ModelPicker({ value, onChange, models, onDelete }) {
            return h('div', { id: 'picker', 'data-value': value },
                h('button', { id: 'pick-b', onClick: () => onChange('model-b') }, 'pick b'),
                ...(onDelete ? models.map(m => h('button', { key: m.name, className: 'del', 'data-model': m.name, onClick: () => onDelete(m.name) }, 'delete ' + m.name)) : []));
        }`,
};

// A clean checkout has no node_modules/.cache yet.
mkdirSync(path.join(ROOT, 'node_modules', '.cache'), { recursive: true });
const scratch = mkdtempSync(path.join(ROOT, 'node_modules', '.cache', 'ai-settings-gates-'));
// At HEAD the file is read from git into a sibling of the real one, so its relative imports still resolve.
const settingsAbs = HEAD ? path.join(settingsDir, `.head-AISettings-${process.pid}.tsx`) : path.join(settingsDir, 'AISettings.tsx');
if (HEAD) writeFileSync(settingsAbs, execFileSync('git', ['show', 'HEAD:src/components/settings/AISettings.tsx'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }));
const out = path.join(scratch, 'bundle.cjs');
try {
    await esbuild.build({
        stdin: { contents: `export { default as AISettings } from ${JSON.stringify(settingsAbs.replace(/\\/g, '/'))};
            export { default as RealConnectionsPanel } from ${JSON.stringify(path.join(settingsDir, 'connections', 'ConnectionsPanel.tsx').replace(/\\/g, '/'))};
            export { default as RealLabsPanel } from ${JSON.stringify(path.join(settingsDir, 'LabsPanel.tsx').replace(/\\/g, '/'))};`, resolveDir: ROOT, loader: 'tsx' },
        bundle: true, format: 'cjs', platform: 'node', outfile: out,
        jsx: 'automatic', loader: { '.css': 'empty', '.svg': 'dataurl' }, packages: 'external',
        define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
        logLevel: 'silent',
        plugins: [{
            name: 'stubs',
            setup(b) {
                const to = (p) => () => ({ path: p, namespace: 'stub' });
                b.onResolve({ filter: /^react-i18next$/ }, to('react-i18next'));
                b.onResolve({ filter: /^(\.\.\/)+store$/ }, to('store'));
                b.onResolve({ filter: /^(\.\.\/)+i18n$/ }, to('i18n'));
                b.onResolve({ filter: /^(\.\.\/)+api$/ }, to('api'));
                b.onResolve({ filter: /^\.\/connections\/ConnectionsPanel$/ }, to('connections'));
                b.onResolve({ filter: /^\.\.\/ModelPicker$/ }, to('picker'));
                b.onResolve({ filter: /^\.\/(VisualKindsPanel|ModelJobsSection|ThinkingSlider|LabsPanel)$/ }, to('nothing'));
                b.onResolve({ filter: /\/useAppNavigate$/ }, to('navigate'));
                b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: stubs[a.path], loader: 'js', resolveDir: ROOT }));
            },
        }],
    });
} catch (e) {
    ok('the Settings panel bundles for the mounted check', false, e.message.slice(0, 300));
    rmSync(scratch, { recursive: true, force: true });
    if (HEAD) rmSync(settingsAbs, { force: true });
    process.exit(1);
}
if (HEAD) rmSync(settingsAbs, { force: true });

const React = require('react');
const { createRoot } = require('react-dom/client');
const { AISettings, RealConnectionsPanel, RealLabsPanel } = require(out);
const act = (fn) => React.act(fn);
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); });
const doc = window.document;
const host = doc.getElementById('root');
const click = async (el) => { await act(async () => { el.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); }); await flush(); };

let root = null;
const mount = async (values) => {
    if (root) await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(React.createElement(AISettings, { active: true, snapshot: { ok: true, values } })));
    await flush();
};

const writes = [];
let installed = [];
let status = {};
let endpointsFor = () => ({ available: true, endpoints: [] });
// What GET /api/ai/connections answers the real connection list.
let connectionsReply = { connections: [], activeId: null, kinds: {} };
// What GET /api/live/history answers the real Labs panel.
let talkReply = { on: false, refused: true, ready: true, model: 'gemini-live-1', limitUsd: 0.5, session: null };
let historyReply = { pricedAt: '2026-12-16', switchRefused: false, recordRefused: false, sessions: [] };
// GET /api/ai/jobs, for the real "which model does each job"; false: it fails.
let jobsAnswer = true;
const jobsReply = { backups: 'backups', maxRoute: 5, routes: {}, fallbacks: {} };
const endpointCalls = [];
// The server answers for the model asked for, else for the one saved.
let savedModel = 'model-a';
globalThis.__api = async (name, args) => {
    if (name === 'setSetting') { writes.push([args[0], args[1]]); if (args[0] === 'ai_openai_model') savedModel = args[1]; return { success: true }; }
    if (name === 'getAIStatus') return status;
    if (name === 'getConnections') return connectionsReply;
    if (name === 'liveHistory') return historyReply;
    if (name === 'talkStatus') return talkReply;
    if (name === 'removeConnection') { connectionsReply = { ...connectionsReply, connections: connectionsReply.connections.filter((c) => c.id !== args[0]) }; return { ...connectionsReply, revoked: null }; }
    if (name === 'getAIJobs') { if (!jobsAnswer) throw new Error('stub'); return jobsReply; }
    if (name === 'getModels') return { success: true, models: installed };
    if (name === 'getEfforts') return { levels: null };
    if (name === 'getEmbeddingStatus') throw new Error('stub');
    if (name === 'getServingEndpoints') { endpointCalls.push(args[0]); return endpointsFor(args[0] ?? savedModel); }
    if (name === 'deleteModel') { installed = installed.filter((m) => m.name !== args[0]); return { success: true }; }
    return { success: true };
};

// The real list: a <details> that asks when it is opened, one tickbox per machine.
const details = () => [...doc.querySelectorAll('details')].find((d) => d.querySelector('summary')?.textContent.includes('Where the model runs'));
// jsdom does not fire the `toggle` event a browser fires when `open` changes.
const setOpen = async (open) => { await act(async () => { details().open = open; details().dispatchEvent(new window.Event('toggle')); }); await flush(); };
const slugs = () => [...doc.querySelectorAll('input[id^="serving-"]')].map((i) => i.id.slice('serving-'.length)).sort().join(',');
const tick = async (slug) => { await click(doc.getElementById(`serving-${slug}`)); };
const said = (text) => (details()?.textContent ?? '').includes(text);
const NO_LIST = 'does not publish a list';
const lastOrder = () => { const w = writes.filter(([k]) => k === 'ai_provider_order').at(-1); return w ? JSON.parse(w[1]) : null; };

// ── the machines behind a router ──────────────────────────────────────────
console.log('\nthe list of machines behind a router follows the model');
globalThis.__connection = { id: 3, kind: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', hasKey: true, active: true };
status = { available: true, provider: 'openai', model: 'model-a' };
installed = [];
await mount({ ai_enabled: 'true', ai_provider: 'openai', ai_openai_model: 'model-a' });
const row = (slug) => ({ slug, name: slug, promptPrice: 0, completionPrice: 0, quantization: null, contextLength: null, uptime: null });
const rowsFor = (...s) => ({ available: true, endpoints: s.map(row) });
ok('the list is drawn closed, and nothing has been asked', !!details() && !details().open && endpointCalls.length === 0, `${endpointCalls.length} request(s)`);
endpointsFor = (m) => rowsFor(m === 'model-a' ? 'a1' : 'b1');
await setOpen(true);
ok('opened, it is the saved model\'s list', slugs() === 'a1', slugs());
ok('and the request names that model', endpointCalls.at(-1) === 'model-a', String(endpointCalls.at(-1)));
const announcedBefore = globalThis.__announced ?? 0;
await click(doc.getElementById('pick-b'));
// The connections list (and the open assistant) re-read on this bump: without
// it the in-use connection's row kept naming the model before.
ok('a pick announces the landed write to the page', (globalThis.__announced ?? 0) > announcedBefore, `${(globalThis.__announced ?? 0) - announcedBefore} bump(s)`);
ok('after another model is chosen, the list is the new model\'s, not the old one\'s', slugs() === 'b1', slugs());
ok('asked for the new model by name', endpointCalls.at(-1) === 'model-b', String(endpointCalls.at(-1)));

// A slow answer for the model before must not land on the one after it.
await mount({ ai_enabled: 'true', ai_provider: 'openai', ai_openai_model: 'model-a' });
let release;
endpointsFor = (m) => (m === 'model-a'
    ? new Promise((r) => { release = () => r(rowsFor('a-late')); })
    : rowsFor('b1'));
await setOpen(true);
await click(doc.getElementById('pick-b'));
await act(async () => { release?.(); });
await flush();
ok('a slow answer for the model before is dropped', slugs() === 'b1', slugs());

// A request that failed is not an answer: the server answers a failed read with
// an error (it is not "available:false"), and the list stays unasked.
await mount({ ai_enabled: 'true', ai_provider: 'openai', ai_openai_model: 'model-a' });
endpointsFor = () => { throw new Error('The endpoint timed out'); };
await setOpen(true);
ok('a failed read does not say the endpoint publishes no list', !said(NO_LIST) && slugs() === '', said(NO_LIST) ? 'says it' : slugs());
ok('and nothing is left showing as asking', !said('Asking the endpoint'));
// Unasked is not silent: the section says the read failed and offers to ask.
const retryButton = () => [...(details()?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === 'Try again');
ok('the failure is said, in the server\'s words', said('The endpoint timed out'), (details()?.textContent ?? '').slice(-160));
ok('with a Try again button beside it', !!retryButton());
endpointsFor = () => rowsFor('a1');
const callsBefore = endpointCalls.length;
await click(retryButton());
ok('Try again asks again and draws the list', endpointCalls.length === callsBefore + 1 && slugs() === 'a1', `${endpointCalls.length - callsBefore} request(s), ${slugs()}`);
ok('and the failure line is gone', !said('The endpoint timed out') && !retryButton());
// A failure for one model is not carried to the next.
await mount({ ai_enabled: 'true', ai_provider: 'openai', ai_openai_model: 'model-a' });
endpointsFor = (m) => { if (m === 'model-a') throw new Error('The endpoint timed out'); return rowsFor('b1'); };
await setOpen(true);
await click(doc.getElementById('pick-b'));
ok('another model drops the old model\'s failure', !said('The endpoint timed out') && slugs() === 'b1', slugs());
// Closing and opening again also asks again.
await mount({ ai_enabled: 'true', ai_provider: 'openai', ai_openai_model: 'model-a' });
endpointsFor = () => { throw new Error('The endpoint timed out'); };
await setOpen(true);
endpointsFor = () => rowsFor('a1');
await setOpen(false);
await setOpen(true);
ok('opening it again asks again', slugs() === 'a1', slugs());

// An endpoint that does answer "no list" is the one that gets the sentence.
await mount({ ai_enabled: 'true', ai_provider: 'openai', ai_openai_model: 'model-a' });
endpointsFor = () => ({ available: false, endpoints: [] });
await setOpen(true);
ok('an endpoint with no list is told so', said(NO_LIST));

// The order is saved as one list but ticked on one model's machines.
await mount({ ai_enabled: 'true', ai_provider: 'openai', ai_openai_model: 'model-a' });
endpointsFor = (m) => (m === 'model-a' ? rowsFor('a1', 'a2') : rowsFor('b1'));
writes.length = 0;
await setOpen(true);
await tick('a1'); await tick('a2');
ok('ticked in order on the first model', JSON.stringify(lastOrder()) === '["a1","a2"]', JSON.stringify(lastOrder()));
await click(doc.getElementById('pick-b'));
await tick('b1');
ok('a tick on the next model starts its own order, not "3." after the first model\'s', JSON.stringify(lastOrder()) === '["b1"]', JSON.stringify(lastOrder()));
ok('and the count shown is that order\'s', /(^|\D)1 preferred providers/.test(details()?.querySelector('summary')?.textContent ?? ''), details()?.querySelector('summary')?.textContent);

// ── removing the model in use ─────────────────────────────────────────────
console.log('\nremoving the Ollama model in use clears the choice');
globalThis.__connection = { id: 1, kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', hasKey: false, active: true };
status = { available: true, provider: 'ollama', model: 'm1:latest' };
installed = [{ name: 'm1:latest', size: 1 }, { name: 'm2:latest', size: 1 }];
await mount({ ai_enabled: 'true', ai_provider: 'ollama', ai_model: 'm1:latest' });
const chosen = () => doc.getElementById('picker')?.getAttribute('data-value');
ok('the saved model shows as chosen', chosen() === 'm1:latest', chosen());
writes.length = 0;
await click(doc.querySelector('.del[data-model="m2:latest"]'));
ok('removing another model keeps the choice and writes nothing', chosen() === 'm1:latest' && !writes.some(([k]) => k === 'ai_model'), `${chosen()} ${JSON.stringify(writes)}`);
await click(doc.querySelector('.del[data-model="m1:latest"]'));
ok('removing the one in use clears it on screen', chosen() === '', JSON.stringify(chosen()));
ok('…and saves the empty choice, so no call names a model that is gone', writes.some(([k, v]) => k === 'ai_model' && v === ''), JSON.stringify(writes));

// ── a server that sets the model itself ───────────────────────────────────
console.log('\na model the server sets itself shows no connection state');
const stateText = () => doc.getElementById('ai-connection-state')?.textContent ?? '';
globalThis.__connection = null;
await mount({ ai_enabled: 'true' });
ok('with nothing connected, the line says "Not connected yet"', stateText().includes('Not connected yet'), stateText());
globalThis.__fixed = true;
await mount({ ai_enabled: 'true' });
ok('with the model fixed by the server, the connection state line is not drawn at all', !doc.getElementById('ai-connection-state'), stateText());
// A connection saved before the server set the model must not bring the pickers back.
globalThis.__connection = { id: 1, kind: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', hasKey: true, active: true };
await mount({ ai_enabled: 'true', ai_provider: 'openai', ai_openai_model: 'model-a' });
ok('with the model fixed, a connection saved earlier shows no model picker', !doc.getElementById('picker'));
globalThis.__fixed = false;
await mount({ ai_enabled: 'true', ai_provider: 'openai', ai_openai_model: 'model-a' });
ok('…and without it, that connection does show one', !!doc.getElementById('picker'));

// ── which model does each job, when its list cannot be read ───────────────
console.log('\nwhich model does each job: a list that will not load');
{
    connectionsReply = { connections: [{ id: 1, kind: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'model-a', hasKey: true, active: true }], activeId: 1, kinds: {} };
    jobsAnswer = false;
    await mount({ ai_enabled: 'true', ai_provider: 'openai', ai_openai_model: 'model-a' });
    const part = () => doc.getElementById('setting-job-models');
    const alert = () => part()?.querySelector('[role="alert"]');
    const again = () => [...(part()?.querySelectorAll('button') ?? [])].find((b) => b.textContent.includes('Try again'));
    ok('it says so and offers another try', !!alert() && !!again(), part()?.textContent);
    const first = alert();
    again()?.focus();
    if (again()) await click(again());
    ok('a second failure is announced again (a new alert, not the one already read)', !!alert() && alert() !== first);
    again()?.focus();
    jobsAnswer = true;
    if (again()) await click(again());
    ok('a try that works shows the list', !!part() && !again() && part().textContent.includes('Every job uses the main model'), part()?.textContent);
    ok('…and leaves the keyboard on its title, not on the page body', doc.activeElement?.tagName === 'H2' && part().contains(doc.activeElement), doc.activeElement?.tagName);
    connectionsReply = { connections: [], activeId: null, kinds: {} };
}

// ── the real connection list, on a server that sets the model ─────────────
console.log('\nthe real connection list says there is nothing to connect');
await act(async () => root.unmount());
root = createRoot(host);
const fixedSaid = [];
const mountPanel = async (fixed) => {
    connectionsReply = { connections: [], activeId: null, kinds: {}, modelFixed: fixed };
    fixedSaid.length = 0;
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(React.createElement(RealConnectionsPanel, { onChanged: () => {}, onFixed: (f) => fixedSaid.push(f) })));
    await flush();
};
await mountPanel(false);
ok('a server that leaves the model to the learner offers the services', !!host.querySelector('button'), host.textContent.slice(0, 120));
ok('…and reports "not fixed"', fixedSaid.at(-1) === false, JSON.stringify(fixedSaid));
await mountPanel(true);
ok('a server that sets the model says something, and offers no service, key or button', host.textContent.trim().length > 0 && !host.querySelector('button, input, a'), host.innerHTML.slice(0, 160));
ok('…and reports "fixed" to the page', fixedSaid.at(-1) === true, JSON.stringify(fixedSaid));

// The jobs and the backups can name a connection that is not in use, and their
// list stands under this one on the same page.
console.log('\nremoving a spare connection is told to the page');
{
    const conn = (id, active) => ({ id, kind: active ? 'openrouter' : 'deepseek', baseUrl: 'https://example.test/v1', model: 'model-a', hasKey: true, active });
    connectionsReply = { connections: [conn(1, true), conn(2, false)], activeId: 1, kinds: {} };
    let told = 0;
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(React.createElement(RealConnectionsPanel, { onChanged: () => { told++; }, onFixed: () => {} })));
    await flush();
    const more = [...host.querySelectorAll('button[aria-haspopup]')].at(-1);
    if (more) await click(more);
    const remove = [...doc.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent === 'Remove');
    if (remove) await click(remove);
    ok('the spare connection is gone from the list', connectionsReply.connections.length === 1 && connectionsReply.activeId === 1, host.textContent.slice(0, 200));
    ok('…and the page hears of it, so the jobs under it are read again', told === 1, String(told));
}

// ── Labs, where the server refuses its switch ─────────────────────────────
console.log('\nLabs offers its switch only where the server takes it');
const pastSession = { id: 7, startedAt: '2026-12-01T10:00:00.000Z', endedAt: '2026-12-01T10:05:00.000Z', liveMs: 300000, replies: 4, marks: 2, usd: 0.12, recorded: true };
const mountLabs = async (switchRefused, sessions, { recordRefused = false, talkRefused = true, values = {} } = {}) => {
    talkReply = { ...talkReply, refused: talkRefused };
    historyReply = { pricedAt: '2026-12-16', switchRefused, recordRefused, sessions };
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(React.createElement(RealLabsPanel, { active: true, snapshot: { ok: true, values } })));
    await flush();
};
const labsSwitch = () => host.querySelector('[role="switch"]');
await mountLabs(false, []);
ok('where the switch is taken, Labs offers it', !!labsSwitch(), host.innerHTML.slice(0, 160));
await mountLabs(true, []);
ok('where it is refused and nothing is past, Labs is not drawn', host.innerHTML === '', host.innerHTML.slice(0, 160));
await mountLabs(true, [pastSession]);
ok('where it is refused, past sessions stay and the switch does not', !labsSwitch() && host.textContent.includes('Past sessions') && !!host.querySelector('button'), host.innerHTML.slice(0, 200));
const labsSwitches = () => [...host.querySelectorAll('[role="switch"]')].map((s) => s.getAttribute('aria-label')).join(', ');
const limitControl = () => host.querySelector('[aria-label="Spending limit for one talk"]');
const teacherOn = { labs_screen_teacher: 'on', labs_screen_teacher_record: 'on' };
await mountLabs(true, [], { values: teacherOn });
ok('where only the Labs switch is refused, a teacher already on keeps its record switch', labsSwitches() === 'Keep a record of each session', labsSwitches());
await act(async () => labsSwitch()?.click());
await flush();
ok('…and pressing it turns the record off', writes.some(([key, value]) => key === 'labs_screen_teacher_record' && value === 'off'), JSON.stringify(writes.slice(-2)));
await mountLabs(true, [], { recordRefused: true, values: teacherOn });
ok('where both are refused, a teacher already on brings back neither', host.innerHTML === '', host.innerHTML.slice(0, 160));
await mountLabs(false, [], { recordRefused: true, values: teacherOn });
ok('where only the record is refused, only the Labs switch is offered', labsSwitches() === 'Screen teacher', labsSwitches());
await mountLabs(true, [], { recordRefused: true, talkRefused: false });
ok('where only talking is taken, Labs offers that switch alone, and no limit while it is off', labsSwitches() === 'Talk with the tutor' && !limitControl(), labsSwitches());
const before = writes.length;
await act(async () => labsSwitch()?.click());
await flush();
ok('…and pressing it asks before it writes', writes.length === before && document.body.textContent.includes('Turn on talking with the tutor?'), JSON.stringify(writes.slice(before)));
await mountLabs(true, [], { recordRefused: true, talkRefused: false, values: { labs_talk: 'on', labs_talk_limit: '1' } });
ok('while it is on, its limit is shown', !!limitControl(), host.textContent.slice(0, 300));
await act(async () => labsSwitch()?.click());
await flush();
ok('…and turning it off is written at once', writes.some(([key, value]) => key === 'labs_talk' && value === 'off'), JSON.stringify(writes.slice(-2)));

await act(async () => root.unmount());
rmSync(scratch, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed${HEAD ? ' (against HEAD)' : ''}`);
process.exit(fail ? 1 : 0);
