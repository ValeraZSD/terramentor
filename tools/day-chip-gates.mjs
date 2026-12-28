#!/usr/bin/env node
// day-chip-gates.mjs — the stream's header says the day in one chip.
//
// The header drew up to four chips (done, time, accuracy, cards) that all
// opened one dialog, and a reload icon beside them. On a phone they took two
// lines of a first screen. Now one chip carries what was done and how long it
// took, and the dialog it opens holds the rest, the rebuild included. On the
// real components in jsdom, with the API and the study clock stubbed:
//
//   * one chip for the day in every state, never "0 done", and never a bare
//     length of time ("2 min" was read as the last item's);
//   * the dialog behind it is reachable before anything is done, because the
//     rebuild is only there;
//   * how many were right and how many cards are in that dialog;
//   * "Rebuild the feed" asks for a new stream, and the dialog stays until it
//     has landed.
//
//   node tools/day-chip-gates.mjs

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const { build } = await import('esbuild');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    if (ok) { pass++; console.log(`  ✓ ${name}`); }
    else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

const STUBS = {
    api: `
        export const api = new Proxy({}, { get: (_, name) => async (...a) => {
            globalThis.__day.calls.push(name);
            return globalThis.__day[name] ? globalThis.__day[name](...a) : [];
        } });
        export const EVIDENCE_CHANGED = 'evidence-changed';
        export const setSignedOutHandler = () => {};
        export const newAttemptId = () => 'attempt';
        export const withModel = (start) => { start(); };
        export const setAuthRequiredHandler = () => {};
        export const goToSiteSignIn = () => {};
        export default api;`,
    clock: `
        export const useStudyTimeToday = () => globalThis.__day.studied;
        export const flushStudyTime = async () => {};
        export const useStudyClock = () => {};
        export default useStudyClock;`,
};
const stubs = {
    name: 'day-stubs',
    setup(b) {
        const ours = (a) => /[\\/]src[\\/]/.test(a.importer);
        b.onResolve({ filter: /^(\.\.?\/)+api$/ }, (a) => ours(a) ? { path: 'api', namespace: 'day-stub' } : undefined);
        b.onResolve({ filter: /\/useStudyClock$/ }, (a) => ours(a) ? { path: 'clock', namespace: 'day-stub' } : undefined);
        b.onLoad({ filter: /.*/, namespace: 'day-stub' }, (a) => ({ contents: STUBS[a.path], resolveDir: ROOT, loader: 'js' }));
        b.onResolve({ filter: /\.(css|svg|png|woff2?)$/ }, () => ({ path: 'asset', namespace: 'day-asset' }));
        b.onLoad({ filter: /.*/, namespace: 'day-asset' }, () => ({ contents: 'export default ""', loader: 'js' }));
    },
};

const g = globalThis;
const { window } = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
window.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
window.HTMLElement.prototype.scrollIntoView = function () { };
for (const name of Object.getOwnPropertyNames(window)) {
    if (!(name in g)) { try { Object.defineProperty(g, name, { value: window[name], configurable: true, writable: true }); } catch { /* not copyable */ } }
}
Object.defineProperty(g, 'navigator', { value: window.navigator, configurable: true, writable: true });
Object.assign(g, {
    window, document: window.document, localStorage: window.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
    getComputedStyle: window.getComputedStyle.bind(window), Event: window.Event, KeyboardEvent: window.KeyboardEvent, MouseEvent: window.MouseEvent,
    requestAnimationFrame: (cb) => setTimeout(cb, 0), cancelAnimationFrame: (id) => clearTimeout(id),
});

const cache = path.join(ROOT, 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const scratch = mkdtempSync(path.join(cache, 'day-chip-gates-'));
try {
    const outfile = path.join(scratch, 'day.cjs');
    await build({
        plugins: [stubs],
        stdin: {
            contents: `
                import * as React from 'react';
                import { createRoot } from 'react-dom/client';
                import { i18nReady } from './src/i18n';
                import FeedHeader from './src/components/feed/FeedHeader';
                export const ready = () => i18nReady;
                export const act = (fn) => React.act(fn);
                export const mount = (el, header) => {
                    const r = createRoot(el);
                    React.act(() => r.render(React.createElement(FeedHeader, { header })));
                    return () => React.act(() => r.unmount());
                };`,
            resolveDir: ROOT, loader: 'tsx',
        },
        bundle: true, format: 'cjs', platform: 'browser', outfile, jsx: 'automatic', logLevel: 'error',
        define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true', 'import.meta.env.MODE': '"test"' },
    });
    const app = require(outfile);
    await app.ready();
    const doc = window.document;
    const settle = () => app.act(async () => { await new Promise(r => setTimeout(r, 10)); });
    const click = async (b) => { await app.act(async () => { b.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); }); await settle(); };
    const buttons = (el) => [...el.querySelectorAll('button')];
    // A number never parts from its unit, so the time holds a no-break space.
    const words = (el) => (el.textContent || '').replace(/\u00a0/g, ' ').trim();

    const today = {
        date: '2026-10-05', projects: [], truncated: 0,
        events: [{ at: '2026-10-05T09:00:00.000Z', kind: 'topic', projectId: 1, projectName: 'Bread', projectColor: null, nodeId: 2, nodeTitle: 'Oven spring', title: 'Oven spring', correct: null }],
        summary: { cards: 5, cardAnswers: 5, againAnswers: 0, lessonsRead: 0, topicsClosed: 0, topicsSkipped: 0, questionsAnswered: 4, questionsCorrect: 3, accuracy: 0.75, otherAssessments: 0 },
        time: { totalMs: 720000, byActivity: {}, topics: [], week: [] },
    };
    const withHeader = async (stats, studied, fn, over = {}) => {
        g.__day = { calls: [], studied, getTodayActivity: async () => today, ...over };
        const el = doc.createElement('div');
        doc.body.append(el);
        const unmount = app.mount(el, {
            date: '2026-10-05', deadline: null,
            stats: { itemsDoneToday: 0, cardsReviewedToday: 0, accuracyToday: null, ...stats },
        });
        try { await fn(el); } finally { unmount(); el.remove(); }
    };

    console.log('\n--- one chip for the day ---');
    for (const [what, stats, studied, want] of [
        ['done and timed', { itemsDoneToday: 3, cardsReviewedToday: 2, accuracyToday: 0.67 }, 720000, '3 done · 12 min'],
        ['done, no time counted', { itemsDoneToday: 3, accuracyToday: 1 }, null, '3 done'],
        ['time, nothing done yet', {}, 120000, '2 min studied'],
        ['nothing yet', {}, null, 'Today so far'],
        ['nothing yet, the clock at zero', {}, 0, 'Today so far'],
    ]) {
        await withHeader(stats, studied, async (el) => {
            const said = buttons(el).map(words);
            check(`${what}: "${want}", and no other control`, said.length === 1 && said[0] === want, JSON.stringify(said));
        });
    }

    console.log('\n--- the rest is in the dialog it opens ---');
    let land;
    await withHeader({}, null, async (el) => {
        await click(buttons(el)[0]);
        const dialog = doc.querySelector('[role=dialog]');
        check('with nothing done yet the chip still opens the day', !!dialog, doc.body.textContent.slice(0, 200));
        const text = dialog ? words(dialog) : '';
        check('the dialog says how many were right, and how many cards', /75% correct/.test(text) && /5 ?cards reviewed/.test(text), text.slice(0, 300));
        const rebuild = dialog && buttons(dialog).find(b => words(b) === 'Rebuild the feed');
        check('the rebuild is in it', !!rebuild);
        if (!rebuild) return;
        await click(rebuild);
        check('pressed over a feed with cards: a new stream is asked for, and the dialog waits for it',
            g.__day.calls.includes('getFeed') && !!doc.querySelector('[role=dialog]') && rebuild.getAttribute('aria-busy') === 'true',
            `${JSON.stringify(g.__day.calls)} aria-busy=${rebuild.getAttribute('aria-busy')}`);
        await app.act(async () => { land({ items: [], header: null, transfers: {} }); });
        await settle();
        check('landed: the dialog closes', !doc.querySelector('[role=dialog]'));
    }, { getFeed: () => new Promise(r => { land = r; }) });
} finally {
    rmSync(scratch, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
