#!/usr/bin/env node
/**
 * Settings → AI & Models → Connections: the in-use row names the model that
 * answers, after a model is picked in the field under the list.
 *
 * The row's line ("key …9dde · <model>") is read from the saved connections,
 * and the picker under the list writes the model setting, not the list. The
 * list was read once, so after a pick the row still named the model before
 * while the field under it named the new one. The page announces a landed
 * write by bumping the store's `aiConfigRev`; the list now reads itself again
 * on that.
 *
 * The real ConnectionsPanel is MOUNTED in jsdom with a real zustand store; the
 * api is a stub whose in-use row follows the saved model the way the server's
 * reconcile() does, and the dialogs, menu and picker of providers are stand-ins.
 *
 *   node tools/connection-row-model-gates.mjs
 *   node tools/connection-row-model-gates.mjs --at <ref>   (the panel as it is at a git ref, e.g. the commit
 *                                                          before the fix, to watch the cases fail)
 */
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const atArg = process.argv.indexOf('--at');
const AT = atArg >= 0 ? process.argv[atArg + 1] : null;
const HEAD = !!AT;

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
for (const k of ['HTMLElement', 'Element', 'Node', 'MouseEvent', 'Event']) if (window[k]) globalThis[k] = window[k];
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const panelDir = path.join(ROOT, 'src', 'components', 'settings', 'connections');
const stubs = {
    'react-i18next': `export const useTranslation = () => ({ t: (k, o) => { let s = k; for (const [a, b] of Object.entries(o ?? {})) s = s.replace('{{' + a + '}}', b); return s; }, i18n: { language: 'en' } });`,
    'i18n': `export default { t: (k) => k, language: 'en' }; export const k = (s) => s; export const currentLocale = () => 'en';`,
    // A real zustand store, so a bump re-renders whoever reads it.
    'store': `import { create } from 'zustand';
        export const useStore = create(() => ({ addToast: () => {}, showConfirm: async () => true, aiConfigRev: 0 }));`,
    'api': `export const api = new Proxy({}, { get: (_, name) => (...args) => globalThis.__api(name, args) });`,
    'nothing': `export default function Stub() { return null; }`,
    'popover': `export const MenuPopover = () => null; export const MenuItem = () => null; export const menuTriggerKeys = () => () => {};`,
};

mkdirSync(path.join(ROOT, 'node_modules', '.cache'), { recursive: true });
const scratch = mkdtempSync(path.join(ROOT, 'node_modules', '.cache', 'connection-row-model-gates-'));
// At a ref the file is read from git into a sibling of the real one, so its relative imports still resolve.
const panelAbs = HEAD ? path.join(panelDir, `.at-ConnectionsPanel-${process.pid}.tsx`) : path.join(panelDir, 'ConnectionsPanel.tsx');
if (HEAD) writeFileSync(panelAbs, execFileSync('git', ['show', `${AT}:src/components/settings/connections/ConnectionsPanel.tsx`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }));
const out = path.join(scratch, 'bundle.cjs');
try {
    await esbuild.build({
        stdin: {
            contents: `export { default as ConnectionsPanel } from ${JSON.stringify(panelAbs.replace(/\\/g, '/'))};
                export { useStore } from ${JSON.stringify(path.join(ROOT, 'src', 'store').replace(/\\/g, '/'))};`,
            resolveDir: ROOT, loader: 'tsx',
        },
        bundle: true, format: 'cjs', platform: 'node', outfile: out,
        jsx: 'automatic', loader: { '.css': 'empty', '.svg': 'dataurl' }, packages: 'external',
        define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
        logLevel: 'silent',
        plugins: [{
            name: 'stubs',
            setup(b) {
                const to = (p) => () => ({ path: p, namespace: 'stub' });
                b.onResolve({ filter: /^react-i18next$/ }, to('react-i18next'));
                b.onResolve({ filter: /(^|\/)store$/ }, to('store'));
                b.onResolve({ filter: /^(\.\.\/)+i18n$/ }, to('i18n'));
                b.onResolve({ filter: /^(\.\.\/)+api$/ }, to('api'));
                b.onResolve({ filter: /^(\.\.\/)+ui\/Popover$/ }, to('popover'));
                b.onResolve({ filter: /^(\.\.\/)+Modal$/ }, to('nothing'));
                b.onResolve({ filter: /^\.\/(ProviderPicker|AddConnectionDialog)$/ }, to('nothing'));
                b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: stubs[a.path], loader: 'js', resolveDir: ROOT }));
            },
        }],
    });
} catch (e) {
    ok('the connections list bundles for the mounted check', false, e.message.slice(0, 300));
    rmSync(scratch, { recursive: true, force: true });
    if (HEAD) rmSync(panelAbs, { force: true });
    process.exit(1);
}
if (HEAD) rmSync(panelAbs, { force: true });

const React = require('react');
const { createRoot } = require('react-dom/client');
const { ConnectionsPanel, useStore } = require(out);
const act = (fn) => React.act(fn);
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); });
const host = window.document.getElementById('root');

// The server: the in-use row's model is whatever the model setting holds.
let savedModel = 'z-ai/glm-5.3-flash';
let reads = 0;
// A read can be held back, to answer after a later one.
let holdNext = false;
const held = [];
const listOf = (model) => ({
    kinds: {},
    connections: [{ id: 1, kind: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', hasKey: true, keyHint: '…9dde', model, active: true }],
});
globalThis.__api = async (name) => {
    if (name === 'getConnections') {
        reads++;
        const answer = listOf(savedModel);
        if (holdNext) { holdNext = false; return new Promise((r) => held.push(() => r(answer))); }
        return answer;
    }
    return { success: true };
};

let reported = null;
const root = createRoot(host);
await act(async () => root.render(React.createElement(ConnectionsPanel, { onChanged: () => {}, onActive: (c) => { reported = c; } })));
await flush();
const line = () => host.querySelector('li')?.textContent ?? '';

console.log('\nthe in-use row names the model in use');
ok('the row names the saved model', line().includes('z-ai/glm-5.3-flash'), line());

// A pick in the field under the list: the write lands, then the page bumps aiConfigRev.
savedModel = 'anthropic/claude-sonnet-5.5';
await act(async () => useStore.setState((s) => ({ aiConfigRev: s.aiConfigRev + 1 })));
await flush();
ok('after another model is picked, the row names it', line().includes('anthropic/claude-sonnet-5.5'), line());
ok('and no longer the one before', !line().includes('z-ai/glm-5.3-flash'), line());
ok('the page is told the in-use connection with its new model', reported?.model === 'anthropic/claude-sonnet-5.5', String(reported?.model));

// Nothing changed: re-rendering the list is not a reason to ask the server again.
const before = reads;
await act(async () => root.render(React.createElement(ConnectionsPanel, { onChanged: () => {}, onActive: (c) => { reported = c; } })));
await flush();
ok('a re-render with no write does not read the list again', reads === before, `${reads - before} extra read(s)`);

// Two quick picks: the first pick's read answers last, and must not win.
const bump = () => act(async () => useStore.setState((s) => ({ aiConfigRev: s.aiConfigRev + 1 })));
savedModel = 'model-first';
holdNext = true;
await bump();
savedModel = 'model-second';
await bump();
await flush();
await act(async () => { held.splice(0).forEach((release) => release()); });
await flush();
ok('an older read answering last does not put its model back', line().includes('model-second') && !line().includes('model-first'), line());
ok('nor reports it to the page', reported?.model === 'model-second', String(reported?.model));

await act(async () => root.unmount());
rmSync(scratch, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
