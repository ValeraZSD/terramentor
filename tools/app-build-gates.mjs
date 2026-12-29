#!/usr/bin/env node
/**
 * A newer build of the client inside the phone app, from the page's side
 * (src/utils/appBuild.ts, and what reads it).
 *
 * The app's native part fetches and checks a build by itself and then says
 * `tm:build`; a reload of the page gets it. What can go wrong in the page:
 *
 *   - it reloads without that word: the same files come back, for ever;
 *   - it reloads over a review, an answer being written or typed text;
 *   - the word comes before anything listens (behind a lock, on the start
 *     screen) and is lost;
 *   - it asks the phone to look for a build at every start, or with an address.
 *
 * The real modules, bundled, in a jsdom page. No model, no network.
 *
 *   node tools/app-build-gates.mjs
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM, VirtualConsole } = require('jsdom');

let pass = 0, fail = 0;
const check = (name, got, want) => {
    const good = JSON.stringify(got) === JSON.stringify(want);
    good ? pass++ : fail++;
    console.log(`${good ? '  ok  ' : ' FAIL '} ${name}${good ? '' : `  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`);
};
const section = (name) => console.log(`\n--- ${name} ---`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const bundle = (await esbuild.build({
    stdin: {
        contents: `
            import { createElement, act } from 'react';
            import { createRoot } from 'react-dom/client';
            import { phoneApp } from './src/phoneApp';
            import * as freshness from './src/utils/freshness';
            import UpdatePrompt from './src/components/UpdatePrompt';
            import RouteChunk from './src/components/RouteChunk';
            const mount = async (what, props) => {
                const root = createRoot(document.getElementById('root'));
                await act(async () => { root.render(createElement(what, props)); });
                return () => act(async () => { root.unmount(); });
            };
            window.gate = { phoneApp, freshness, UpdatePrompt, RouteChunk, act, mount };`,
        resolveDir: fileURLToPath(new URL('../', import.meta.url)), loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env.DEV': 'false', 'import.meta.glob': '__glob' },
    loader: { '.css': 'empty', '.svg': 'dataurl' },
})).outputFiles[0].text;

/** One page of the app; `lookForBuild` is what the native part does when asked (null: an older app without it). */
function page({ lookForBuild = async () => {}, inApp = true } = {}) {
    const p = { reloads: 0, looks: [], asked: [] };
    const reported = new VirtualConsole();
    // A reload is a navigation, which jsdom only reports.
    reported.on('jsdomError', (e) => { if (/navigation/i.test(e.message)) p.reloads++; });
    const w = new JSDOM('<!doctype html><html><head><meta name="build-id" content="own-build"></head><body><div id="root"></div><input id="field"></body></html>',
        { url: 'https://learn.example/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: reported }).window;
    p.w = w;
    w.__glob = () => ({});
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
    p.caches = new Set(['of-the-app']);
    w.caches = { keys: async () => [...p.caches], delete: async (k) => p.caches.delete(k) };
    // The site has another build than the app: nothing to the page.
    w.fetch = async (url) => { p.asked.push(String(url)); return new Response('{"buildId":"build-of-the-site"}', { status: 200 }); };
    if (inApp) {
        const Phone = {};
        if (lookForBuild) Phone.lookForBuild = (...args) => { p.looks.push(args.filter((a) => a !== undefined)); return lookForBuild(); };
        w.Capacitor = { Plugins: { Phone } };
    }
    w.eval(bundle);
    p.g = w.gate;
    p.ready = async () => { await p.g.act(async () => { w.dispatchEvent(new w.CustomEvent('tm:build')); await wait(20); }); };
    p.banner = () => w.document.querySelector('[role=status]');
    p.settle = () => p.g.act(async () => { await wait(20); });
    return p;
}
let unhandled = 0;
process.on('unhandledRejection', () => { unhandled++; });

section('the page takes a build when the phone has one');
{
    const p = page();
    await p.g.mount(p.g.UpdatePrompt);
    await p.settle();
    check('nothing without the word of the phone, whatever the site has', [p.reloads, !!p.banner(), p.asked], [0, false, []]);
    await p.g.freshness.reloadOntoNewBuild();
    check('…not even a reload that was asked for', p.reloads, 0);
    await p.ready();
    check('an idle page loads itself again, once', [p.reloads, !!p.banner()], [1, false]);
    check('what the app keeps stays', [...p.caches], ['of-the-app']);
}
{
    const p = page();
    await p.ready();
    check('a word before anything listens reloads nothing yet', p.reloads, 0);
    await p.g.mount(p.g.UpdatePrompt);
    await p.settle();
    check('…and is heard later', p.reloads, 1);
}
{
    const p = page();
    const leave = await p.g.mount(p.g.UpdatePrompt);
    await leave();
    await p.ready();
    check('a screen that is gone does nothing', p.reloads, 0);
}

section('an open page keeps its build while something would be lost');
for (const [what, hold] of [
    ['a review', (p) => p.g.freshness.holdReload('review')],
    ['typed text', (p) => { const field = p.w.document.getElementById('field'); field.value = 'half a thought'; field.focus(); }],
]) {
    const p = page();
    await p.g.mount(p.g.UpdatePrompt);
    hold(p);
    await p.ready();
    check(`${what}: no reload, the banner instead`, [p.reloads, /Update available/.test(p.banner()?.textContent ?? '')], [0, true]);
    await p.g.act(async () => { [...(p.banner()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Reload')?.click(); await wait(20); });
    check('…and its button reloads', p.reloads, 1);
}

section('asking the phone to look');
{
    const broken = { name: 'Atlas', load: () => Promise.reject(new Error('Failed to fetch dynamically imported module: /assets/a.js')) };
    const p = page();
    await p.g.mount(p.g.UpdatePrompt);
    p.g.freshness.noteServerReconnected();
    await p.settle();
    check('not at a start, nor when the connection comes back', p.looks, []);
    const q = page();
    await q.g.mount(q.g.RouteChunk, broken);
    await q.settle();
    check('when a part of this build is missing, and without a word of what or where', q.looks, [[]]);
    for (const [name, lookForBuild] of [['an app that cannot', null], ['a phone that refuses', async () => { throw new Error('no'); }]]) {
        const r = page({ lookForBuild });
        await r.g.mount(r.g.RouteChunk, broken);
        await r.settle();
        check(`${name} is no second failure`, [unhandled, r.reloads, r.w.document.getElementById('root').textContent.length > 0], [0, 0, true]);
    }
    const b = page({ inApp: false });
    await b.g.mount(b.g.RouteChunk, broken);
    await b.settle();
    check('a browser asks the server as before', b.asked.includes('/api/build'), true);
}

console.log(`\napp-build-gates: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
