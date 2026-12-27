#!/usr/bin/env node
/**
 * tools/offer-foot-gates.mjs — the foot under a card, a link or a course
 * change the assistant offers says only what the button does not.
 *
 *   node tools/offer-foot-gates.mjs
 *
 * The previews live in src/components/AssistantProposals.tsx. Under each one
 * sits a button (Add card, Save link, Apply) and, until it is pressed, what the
 * check found. The button already says nothing was done yet, so no line says
 * it again; the check's result stands beside the button it unlocks; after the
 * press the foot says it worked and offers Undo.
 *
 * Mounts the real previews in jsdom; only `../api`, the store, i18n and the
 * Markdown renderer are stubbed. No model, no network.
 */
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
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
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
for (const k of ['HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'MutationObserver', 'SVGSVGElement', 'ResizeObserver', 'getComputedStyle']) {
    if (window[k]) globalThis[k] = window[k];
}
if (!globalThis.ResizeObserver) globalThis.ResizeObserver = window.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const stubs = {
    'react-i18next': `export const useTranslation = () => ({ t: (k, o) => o ? k.replace(/{{(\\w+)}}/g, (_, n) => String(o[n])) : k, i18n: { language: 'en' } });`,
    'i18n': `export default { t: (k) => k, language: 'en' }; export const k = (s) => s;
        export const currentLocale = () => 'en'; export const LANGUAGES = [{ code: 'en', name: 'English' }]; export const DEFAULT_LANGUAGE = 'en';
        export const languageLabel = (c) => c; export const isSupportedLanguage = () => true;`,
    'store': `import { useSyncExternalStore } from 'react';
        const g = globalThis;
        g.__st = { state: {}, subs: new Set() };
        g.__setState = (patch) => { g.__st.state = { ...g.__st.state, ...patch }; g.__st.subs.forEach(f => f()); };
        export const useStore = (sel) => useSyncExternalStore(
            (cb) => { g.__st.subs.add(cb); return () => g.__st.subs.delete(cb); },
            () => sel(g.__st.state));
        useStore.getState = () => g.__st.state;`,
    'api': `export const api = new Proxy({}, { get: (_, name) => (...args) => (globalThis.__api?.[name] ?? (() => new Promise(() => { })))(...args) });
        export const newAttemptId = () => 'a1'; export const EVIDENCE_CHANGED = 'evidence'; export const SSE_STALE_MS = 50000; export const siteApi = {};`,
    'markdown': `import { createElement } from 'react'; export default function Markdown({ content, className }) { return createElement('div', { className }, content); }`,
};
const stubPlugin = {
    name: 'stubs',
    setup(b) {
        b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+store$/ }, () => ({ path: 'store', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
        b.onResolve({ filter: /^(\.\.\/)+api$/ }, () => ({ path: 'api', namespace: 'stub' }));
        b.onResolve({ filter: /^\.\/Markdown$/ }, () => ({ path: 'markdown', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js', resolveDir: repo }));
    },
};
const cacheDir = join(repo, 'node_modules', '.cache');
mkdirSync(cacheDir, { recursive: true });
const out = join(mkdtempSync(join(cacheDir, 'offer-foot-gates-')), 'bundle.cjs');
await esbuild.build({
    stdin: {
        contents: `export { CardProposals, LinkProposals, ProjectChangeProposals, TopicChangeProposals } from './src/components/AssistantProposals.tsx';`,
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
const { CardProposals, LinkProposals, ProjectChangeProposals, TopicChangeProposals } = require(out);
const h = React.createElement;
const act = (fn) => React.act(fn);
const wait = (ms) => act(async () => { await new Promise(r => setTimeout(r, ms)); });

globalThis.__setState({ addToast() { }, loadProjects: async () => { }, projects: [] });

const TOPIC = { id: 11, title: 'Ordering in a café', projectId: 3, projectName: 'Dutch A1', kind: 'topic', status: 'in_progress', projectStatus: 'active' };
const labels = { 11: TOPIC };
const NOT_YET = /Nothing has changed yet/;
let turn = 0;

async function mount(el) {
    const host = document.createElement('div'); document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(el));
    await wait(30);
    return { host, done: () => { act(() => root.unmount()); host.remove(); } };
}
const button = (host, label) => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === label);
/** The foot `label`'s button stands in: the state in words, then the control. */
const footOf = (b) => b?.closest('[data-action-foot]') ?? null;
const rowOf = (host, label) => footOf(button(host, label));
/** jsdom draws nothing, so the order and the class are the evidence: the words come first and
 *  the row wraps, so a narrow one puts them ABOVE the button, never under it, where they read
 *  as what pressing it did. */
const wordsWrapAbove = (row) => row?.firstElementChild?.getAttribute('role') === 'status' && row.children.length === 2
    && /\bflex-wrap\b(?!-)/.test(row.className) && !!row.lastElementChild.querySelector('button');

/** A card preview whose check answers `verdict` (a Promise that never settles = still checking). */
async function card(verdict) {
    const calls = [];
    globalThis.__api = {
        getFlashcards: async () => [],
        checkAssistantProposals: () => (verdict ? Promise.resolve({ cards: [verdict] }) : new Promise(() => { })),
        addAssistantCard: async (b) => { calls.push(['add', b.nodeId]); return { id: 90, existed: false }; },
        undoAssistantCard: async (id) => { calls.push(['undo', id]); return { kept: false }; },
    };
    const m = await mount(h(CardProposals, { cards: [{ nodeId: 11, front: 'Een koffie, alstublieft', back: 'A coffee, please' }], labels, turnKey: `t${++turn}` }));
    return { ...m, calls };
}

console.log('--- a card the assistant offers ---');
{
    const m = await card(null);
    const add = button(m.host, 'Add card');
    check('while the check runs, Add card is there but held', !!add && add.disabled, add ? 'live' : 'no button');
    check('...and the row beside it says it is checking', /Checking the answer…/.test(rowOf(m.host, 'Add card')?.textContent ?? ''), m.host.textContent);
    check('...the preview names the topic and the course', /Ordering in a café/.test(m.host.textContent) && /Dutch A1/.test(m.host.textContent));
    check('...and no line says nothing has changed yet', !NOT_YET.test(m.host.textContent), m.host.textContent);
    m.done();
}
{
    const m = await card({ verdict: 'ok' });
    const row = rowOf(m.host, 'Add card');
    check('a card the check agreed with: Add card is live', !!button(m.host, 'Add card') && !button(m.host, 'Add card').disabled);
    check('...and the row holds the button alone: a passed check says nothing', /^Add card$/.test(row?.textContent ?? '') && !/Double-checked|second AI|Checked:/.test(m.host.textContent), row?.textContent);
    check('...and a narrow row wraps it above the button, not under it', wordsWrapAbove(row), row?.outerHTML);
    check('...and no line says nothing has changed yet', !NOT_YET.test(m.host.textContent), m.host.textContent);
    await act(async () => { button(m.host, 'Add card').click(); });
    await wait(20);
    check('pressing Add card adds it through the card route, once', JSON.stringify(m.calls) === '[["add",11]]', JSON.stringify(m.calls));
    check('...then says Added, offers Undo, and drops the check line', /Added/.test(m.host.textContent) && !!button(m.host, 'Undo') && !/Double-checked/.test(m.host.textContent), m.host.textContent);
    await act(async () => { button(m.host, 'Undo').click(); });
    await wait(20);
    check('Undo removes it and offers Add again, with Removed beside it',
        m.calls.at(-1)?.[0] === 'undo' && !!button(m.host, 'Add again') && /Removed/.test(rowOf(m.host, 'Add again')?.textContent ?? '') && !/Double-checked/.test(m.host.textContent),
        m.host.textContent);
    // Back and forth, on one button: what was pressed is never taken off the page.
    const toggle = button(m.host, 'Add again');
    await act(async () => { toggle.click(); });
    await wait(20);
    check('Add again adds it again, and the same button is Undo', m.calls.map(c => c[0]).join() === 'add,undo,add' && toggle.isConnected && button(m.host, 'Undo') === toggle && /Added/.test(m.host.textContent),
        `${JSON.stringify(m.calls)} ${m.host.textContent}`);
    m.done();
}
{
    const m = await card({ verdict: 'disputed', reason: 'x', detail: { answer: 'A tea, please' } });
    check('a card the check disputed has no Add card', !button(m.host, 'Add card'), m.host.textContent);
    check('...and says why, naming the other answer', /Not offered: this answer looks wrong/.test(m.host.textContent) && /A tea, please/.test(m.host.textContent), m.host.textContent);
    const refusal = [...m.host.querySelectorAll('p')].find(p => /Not offered/.test(p.textContent));
    check('...once, alone in the foot row', m.host.textContent.split('Not offered').length === 2 && footOf(refusal)?.textContent === refusal?.textContent && !footOf(refusal)?.querySelector('button'), m.host.textContent);
    m.done();
}
{
    const m = await card({ verdict: 'unchecked', reason: 'no second model is set up' });
    const row = rowOf(m.host, 'Add card');
    check('a card the check could not reach: Add card is live and the row says it was not checked',
        !!button(m.host, 'Add card') && !button(m.host, 'Add card').disabled && /Not checked: \u2068no second model is set up\u2069\./.test(row?.textContent ?? ''), m.host.textContent);
    m.done();
}

console.log('--- a message that grows: each item waits for its own check ---');
/** Every check request, answered by hand: `answer(i, list)` settles the i-th. */
function heldChecks(field) {
    const asked = [];
    globalThis.__api = {
        getFlashcards: async () => [],
        checkAssistantProposals: (body) => new Promise((res, rej) => { asked.push({ body, res: list => res({ [field]: list }), rej }); }),
        saveAssistantLink: () => new Promise(() => { }),
    };
    return { asked, answer: async (i, list) => { await act(async () => { asked[i].res(list); }); await wait(10); }, fail: async (i, msg) => { await act(async () => { asked[i].rej(new Error(msg)); }); await wait(10); } };
}
async function growing(el) {
    const host = document.createElement('div'); document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(el));
    await wait(30);
    return { host, render: async (next) => { act(() => root.render(next)); await wait(30); }, done: () => { act(() => root.unmount()); host.remove(); } };
}
const addButtons = (host) => [...host.querySelectorAll('button')].filter(b => b.textContent.trim() === 'Add card');
{
    const coffee = { nodeId: 11, front: 'Een koffie, alstublieft', back: 'A coffee, please' };
    const tea = { nodeId: 11, front: 'Een thee, alstublieft', back: 'A tea, please' };
    const q = heldChecks('cards');
    const turnKey = `t${++turn}`;
    const m = await growing(h(CardProposals, { cards: [coffee], labels, turnKey }));
    await q.answer(0, [{ verdict: 'ok' }]);
    check('one card, checked: its Add card is live', addButtons(m.host).length === 1 && !addButtons(m.host)[0].disabled, m.host.textContent);
    await m.render(h(CardProposals, { cards: [coffee, tea], labels, turnKey }));
    let adds = addButtons(m.host);
    check('the message grows a second card: its own check is asked', q.asked.length === 2 && q.asked[1].body.cards?.some(c => c.front === tea.front), JSON.stringify(q.asked.map(a => a.body)));
    check('...the new card is held until that check returns, never lent the first card\'s verdict', adds.length === 2 && adds[1].disabled, adds.map(b => b.disabled).join());
    check('...and its row says it is checking', /Checking the answer…/.test(footOf(adds[1])?.textContent ?? ''), footOf(adds[1])?.textContent);
    check('...while the first card keeps its own verdict: Add card stays live', adds[0] && !adds[0].disabled, adds.map(b => b.disabled).join());
    await q.answer(1, [{ verdict: 'ok' }, { verdict: 'disputed', reason: 'x', detail: { answer: 'A coffee, please' } }]);
    adds = addButtons(m.host);
    check('its own check disputes it: the second card is refused, the first still offered',
        adds.length === 1 && !adds[0].disabled && /Not offered: this answer looks wrong/.test(m.host.textContent), m.host.textContent);
    m.done();
}
{
    const coffee = { nodeId: 11, front: 'Een koffie, alstublieft', back: 'A coffee, please' };
    const tea = { nodeId: 11, front: 'Een thee, alstublieft', back: 'A tea, please' };
    const q = heldChecks('cards');
    const turnKey = `t${++turn}`;
    const m = await growing(h(CardProposals, { cards: [coffee], labels, turnKey }));
    // The first request is still out when the second card arrives.
    await m.render(h(CardProposals, { cards: [coffee, tea], labels, turnKey }));
    await q.answer(0, [{ verdict: 'ok' }]);
    const adds = addButtons(m.host);
    check('a late answer for the one-card request does not offer the card it never asked about',
        adds.length === 2 && adds[1].disabled, adds.map(b => b.disabled).join());
    await q.fail(1, 'the server is down');
    const rows = addButtons(m.host).map(b => footOf(b)?.textContent ?? '');
    check('the two-card request fails: the card it alone asked about says it was not checked, the first keeps the verdict it was given',
        addButtons(m.host).length === 2 && addButtons(m.host).every(b => !b.disabled)
        && /^Add card$/.test(rows[0]) && /Not checked: \u2068the server is down\u2069\./.test(rows[1]), JSON.stringify(rows));
    m.done();
}
{
    const coffee = { nodeId: 11, front: 'Een koffie, alstublieft', back: 'A coffee, please' };
    const tea = { nodeId: 11, front: 'Een thee, alstublieft', back: 'A tea, please' };
    const q = heldChecks('cards');
    const turnKey = `t${++turn}`;
    const m = await growing(h(CardProposals, { cards: [coffee], labels, turnKey }));
    await m.render(h(CardProposals, { cards: [coffee, tea], labels, turnKey }));
    await q.fail(1, 'the server is down');
    check('both requests out, the two-card one fails: both cards say they were not checked',
        m.host.textContent.split('Not checked: \u2068the server is down\u2069.').length === 3, m.host.textContent);
    // Nothing renders the parent again: the late answer alone must reach the preview.
    await q.answer(0, [{ verdict: 'disputed', reason: 'x', detail: { answer: 'A tea, please' } }]);
    check('...then the one-card request disputes the first card: it is refused at once, with no other render',
        addButtons(m.host).length === 1 && /Not offered: this answer looks wrong/.test(m.host.textContent), m.host.textContent);
    m.done();
}
{
    const coffee = { nodeId: 11, front: 'Een koffie, alstublieft', back: 'A coffee, please' };
    const tea = { nodeId: 11, front: 'Een thee, alstublieft', back: 'A tea, please' };
    const q = heldChecks('cards');
    const turnKey = `t${++turn}`;
    const m = await growing(h(CardProposals, { cards: [coffee], labels, turnKey }));
    await m.render(h(CardProposals, { cards: [coffee, tea], labels, turnKey }));
    await q.answer(1, [{ verdict: 'ok' }, { verdict: 'ok' }]);
    await q.answer(0, [{ verdict: 'disputed', reason: 'x', detail: { answer: 'A tea, please' } }]);
    check('an older request answering last does not replace the verdict the newer one gave',
        addButtons(m.host).length === 2 && addButtons(m.host).every(b => !b.disabled) && !/Not offered/.test(m.host.textContent), m.host.textContent);
    m.done();
}
{
    const a = { projectId: 3, nodeId: 11, url: 'https://example.org/koffie', title: 'Koffie bestellen' };
    const b = { projectId: 3, nodeId: 11, url: 'https://example.org/missing', title: 'Gone' };
    const q = heldChecks('links');
    const turnKey = `t${++turn}`;
    const m = await growing(h(LinkProposals, { links: [a], labels, turnKey }));
    await q.answer(0, [{ verdict: 'ok' }]);
    await m.render(h(LinkProposals, { links: [a, b], labels, turnKey }));
    const saves = [...m.host.querySelectorAll('button')].filter(x => x.textContent.trim() === 'Save link');
    check('a second link is not lent the first link\'s look-up: its Save link is held while its own is out, the first stays live',
        saves.length === 2 && !saves[0].disabled && saves[1].disabled, saves.map(x => x.disabled).join());
    await q.answer(1, [{ verdict: 'ok' }, { verdict: 'disputed', reason: 'the page does not exist' }]);
    check('...and its own look-up refuses it', /Not offered: \u2068the page does not exist\u2069\./.test(m.host.textContent), m.host.textContent);
    m.done();
}

console.log('--- a link the assistant offers ---');
/** A link preview whose look-up answers `found`; Save never settles, so the press can be watched. */
async function link(found) {
    globalThis.__api = { checkAssistantProposals: async () => ({ links: [found] }), saveAssistantLink: () => new Promise(() => { }) };
    return mount(h(LinkProposals, { links: [{ projectId: 3, nodeId: 11, url: 'https://example.org/koffie', title: 'Koffie bestellen' }], labels, turnKey: `t${++turn}` }));
}
{
    const m = await link({ verdict: 'unchecked', unopened: true, reason: 'not opened' });
    const save = button(m.host, 'Save link');
    check('a link not opened yet: Save link is live', !!save && !save.disabled, m.host.textContent);
    check('...and beside it the row says saving checks the page', /^Saving checks that the page opens\.\s*Save link$/.test(rowOf(m.host, 'Save link')?.textContent ?? ''), rowOf(m.host, 'Save link')?.textContent);
    check('...and no line says nothing has changed yet', !NOT_YET.test(m.host.textContent), m.host.textContent);
    await act(async () => { button(m.host, 'Save link').click(); });
    check('while Save opens the page, the row says so beside the held button', /Opening the page…/.test(rowOf(m.host, 'Save link')?.textContent ?? ''), m.host.textContent);
    m.done();
}
{
    const m = await link({ verdict: 'ok' });
    check('a link whose page opened: the row holds Save link alone', /^Save link$/.test(rowOf(m.host, 'Save link')?.textContent ?? ''), m.host.textContent);
    check('...and a narrow row wraps it above the button, as a card does', wordsWrapAbove(rowOf(m.host, 'Save link')), rowOf(m.host, 'Save link')?.outerHTML);
    m.done();
}
{
    const m = await link({ verdict: 'disputed', reason: 'the page does not exist' });
    check('a link to a missing page: no Save link, only the refusal',
        !button(m.host, 'Save link') && /Not offered: \u2068the page does not exist\u2069\./.test(m.host.textContent) && m.host.textContent.split('Not offered').length === 2, m.host.textContent);
    m.done();
}

console.log('--- a course change the assistant offers ---');
{
    globalThis.__api = {
        getAssistantTarget: async () => ({ name: 'Dutch', icon: 'book', color: '#3b82f6', status: 'active', description: 'Everyday Dutch for a café.' }),
        applyAssistantEdit: async () => ({ current: { name: 'Dutch A1', icon: 'book', color: '#3b82f6', status: 'active', description: 'Everyday Dutch for a café.' }, id: 5 }),
        undoAssistantEdit: async () => ({ current: { name: 'Dutch', icon: 'book', color: '#3b82f6', status: 'active', description: 'Everyday Dutch for a café.' }, kept: [] }),
    };
    const m = await mount(h(ProjectChangeProposals, { projects: [{ projectId: 3, changes: { name: 'Dutch A1' }, refused: [] }], turnKey: `t${++turn}` }));
    check('a rename: the button names it', !!button(m.host, 'Rename the course'), m.host.textContent);
    check('...and the foot holds the button and nothing else', rowOf(m.host, 'Rename the course')?.textContent === 'Rename the course', rowOf(m.host, 'Rename the course')?.textContent);
    // The side-by-side card's look: one pair, an arrow on the line, only the changed words marked.
    const pair = m.host.querySelectorAll('[data-change-pair]');
    const side = (i) => m.host.querySelector(`[data-change-side="${i}"]`);
    check('the change is one now/after pair, as the side-by-side card draws a fix', pair.length === 1
        && /^Now/.test(side(0)?.textContent ?? '') && /^After you apply/.test(side(1)?.textContent ?? ''), m.host.textContent);
    check('...with the arrow on the line between them, read as "becomes"',
        pair[0]?.querySelector('[data-compare-seam="flow"] [role="img"]')?.getAttribute('aria-label') === 'becomes');
    check('...the added word marked on the after side, nothing struck on the now side',
        [...(side(1)?.querySelectorAll('ins') ?? [])].map(e => e.textContent.replace(/^Added: /, '')).join('') === 'A1'
        && !side(0)?.querySelector('del'), side(1)?.innerHTML);
    check('...the name drawn alike on both sides (no tinted card, no lit name)',
        !!pair[0] && !pair[0].querySelector('[class*="accent/10"], [class*="bg-slate-50"], [class*="shadow"]'), pair[0]?.innerHTML.slice(0, 400));
    check('...and what does not change is not drawn twice: no description, no "What changes" line',
        !/Everyday Dutch/.test(m.host.textContent) && !/What changes/.test(m.host.textContent), m.host.textContent);
    await act(async () => { button(m.host, 'Rename the course').click(); });
    await wait(20);
    check('applied: it says so and offers Undo', /Applied/.test(m.host.textContent) && !!button(m.host, 'Undo'), m.host.textContent);
    check('...and the pair is a record now: Before and After, never Now',
        /^Before/.test(side(0)?.textContent ?? '') && /^After(?! you apply)/.test(side(1)?.textContent ?? ''), m.host.textContent);
    await act(async () => { button(m.host, 'Undo').click(); });
    await wait(20);
    check('undone: it says it is back as it was, and offers the change again',
        /Undone: it is back as it was\./.test(m.host.textContent) && !!button(m.host, 'Apply again'), m.host.textContent);
    const toggle = button(m.host, 'Apply again');
    await act(async () => { toggle.click(); });
    await wait(20);
    check('...and Apply again applies it, on the same button, which is Undo again',
        toggle.isConnected && button(m.host, 'Undo') === toggle && /Applied/.test(m.host.textContent) && !/Undone/.test(m.host.textContent), m.host.textContent);
    m.done();
}
{
    // An Undo that keeps a name changed since: the kept line says so, and the
    // foot must not say "back as it was" beside it.
    globalThis.__api = {
        getAssistantTarget: async () => ({ name: 'Dutch', icon: 'book', color: '#3b82f6', status: 'active', description: 'Everyday Dutch for a café.' }),
        applyAssistantEdit: async () => ({ current: { name: 'Dutch A1', icon: 'book', color: '#3b82f6', status: 'active', description: 'Everyday Dutch for a café.' }, id: 6 }),
        undoAssistantEdit: async () => ({ current: { name: 'Dutch B1', icon: 'book', color: '#3b82f6', status: 'active', description: 'Everyday Dutch for a café.' }, kept: ['name'] }),
    };
    const m = await mount(h(ProjectChangeProposals, { projects: [{ projectId: 3, changes: { name: 'Dutch A1' }, refused: [] }], turnKey: `t${++turn}` }));
    await act(async () => { button(m.host, 'Rename the course').click(); });
    await wait(20);
    await act(async () => { button(m.host, 'Undo').click(); });
    await wait(20);
    check('undone with a field kept: the kept line says so, and the foot does not claim all is back',
        /Kept what you changed since/.test(m.host.textContent) && !/Undone: it is back as it was\./.test(m.host.textContent), m.host.textContent);
    m.done();
}
{
    // A stored message drawn again after a reload, its Apply undone earlier:
    // the record does not say whether that Undo kept a field, so the foot
    // offers the change again and claims nothing about what came back.
    globalThis.__api = {
        getAssistantTarget: async () => ({ name: 'Dutch B1', icon: 'book', color: '#3b82f6', status: 'active', description: 'Everyday Dutch for a café.' }),
        getAssistantEdit: async (source) => { reads.push(source); return { edit: { id: 6, undone: true, before: { name: 'Dutch' } } }; },
    };
    const reads = [];
    const m = await mount(h(ProjectChangeProposals, { projects: [{ projectId: 3, changes: { name: 'Dutch A1' }, refused: [] }], turnKey: '4101' }));
    await wait(20);
    check('undone, read back after a reload: the record is read, the change is offered again, with no "back as it was"',
        reads.length === 1 && reads[0] === '4101:project:0'
        && !!button(m.host, 'Apply again') && /Undone/.test(m.host.textContent) && !/Undone: it is back as it was\./.test(m.host.textContent), `${JSON.stringify(reads)} ${m.host.textContent}`);
    m.done();
}
for (const back of ['Dutch', 'Dutch A1']) {
    // An Undo the server finds already done (another tab undid it first,
    // perhaps keeping a field): its answer names no fields, so the foot
    // claims nothing about what came back.
    let name = 'Dutch';
    globalThis.__api = {
        getAssistantTarget: async () => ({ name, icon: 'book', color: '#3b82f6', status: 'active', description: 'Everyday Dutch for a café.' }),
        applyAssistantEdit: async () => (name = 'Dutch A1', { current: { name: 'Dutch A1', icon: 'book', color: '#3b82f6', status: 'active', description: 'Everyday Dutch for a café.' }, id: 6 }),
        undoAssistantEdit: async () => (name = back, { alreadyUndone: true }),
    };
    const m = await mount(h(ProjectChangeProposals, { projects: [{ projectId: 3, changes: { name: 'Dutch A1' }, refused: [] }], turnKey: `t${++turn}` }));
    await act(async () => { button(m.host, 'Rename the course').click(); });
    await wait(20);
    await act(async () => { button(m.host, 'Undo').click(); });
    await wait(20);
    if (back === 'Dutch') check('an Undo already done elsewhere: the change is offered again, with no "back as it was"',
        !!button(m.host, 'Apply again') && !/Undone: it is back as it was\./.test(m.host.textContent), m.host.textContent);
    // ...and where the course already reads as the change would make it, there is nothing to press.
    else check('an Undo already done elsewhere, the name since typed by hand: it says it is already like this, with no button',
        /Already like this/.test(m.host.textContent) && !button(m.host, 'Apply again') && !button(m.host, 'Undo'), m.host.textContent);
    m.done();
}
{
    // A description change: under its name, removed words struck, added ones marked.
    globalThis.__api = {
        getAssistantTarget: async () => ({ name: 'Dutch A1', icon: 'book', color: '#3b82f6', status: 'active', description: 'Dutch for a café.' }),
    };
    const m = await mount(h(ProjectChangeProposals, { projects: [{ projectId: 3, changes: { description: 'Dutch for a café and a train.' }, refused: [] }], turnKey: `t${++turn}` }));
    const side = (i) => m.host.querySelector(`[data-change-side="${i}"]`);
    check('a description change is named once on each side, the course name not drawn',
        /Description/.test(side(0)?.textContent ?? '') && !/Dutch A1/.test((side(0)?.textContent ?? '') + (side(1)?.textContent ?? '')), m.host.textContent);
    check('...and only the added words are marked', [...(side(1)?.querySelectorAll('ins') ?? [])].map(e => e.textContent.replace(/^Added: /, '')).join('').includes('and a train')
        && !/Dutch|café/.test([...(side(1)?.querySelectorAll('ins') ?? [])].map(e => e.textContent).join('')), side(1)?.innerHTML);
    m.done();
}
{
    // A new icon only: the course row, the name unmarked, the look said in words and marked.
    globalThis.__api = {
        getAssistantTarget: async () => ({ name: 'Dutch A1', icon: 'book', color: '#3b82f6', status: 'active', description: 'Dutch for a café.' }),
    };
    const m = await mount(h(ProjectChangeProposals, { projects: [{ projectId: 3, changes: { icon: 'languages' }, refused: [] }], turnKey: `t${++turn}` }));
    const side = (i) => m.host.querySelector(`[data-change-side="${i}"]`);
    const marked = (i, tag) => [...(side(i)?.querySelectorAll(tag) ?? [])].map(e => e.textContent).join('');
    check('a new icon: the course drawn on both sides, its name unmarked',
        /Dutch A1/.test(side(0)?.textContent ?? '') && /Dutch A1/.test(side(1)?.textContent ?? '') && !/Dutch/.test(marked(0, 'del') + marked(1, 'ins')), m.host.textContent);
    check('...the look said in words, the old icon struck and the new one marked', marked(0, 'del').length > 0 && marked(1, 'ins').length > 0, side(1)?.innerHTML);
    check('...and each side is named by its visible heading', (() => {
        const g = side(0); const by = g && document.getElementById(g.getAttribute('aria-labelledby') ?? '');
        return by?.textContent === 'Now' && !g.hasAttribute('aria-label');
    })());
    m.done();
}
{
    // A status change: named, its words marked.
    globalThis.__api = {
        getAssistantTarget: async () => ({ name: 'Dutch A1', icon: 'book', color: '#3b82f6', status: 'active', description: '' }),
    };
    const m = await mount(h(ProjectChangeProposals, { projects: [{ projectId: 3, changes: { status: 'archived' }, refused: [] }], turnKey: `t${++turn}` }));
    const side = (i) => m.host.querySelector(`[data-change-side="${i}"]`);
    check('a status change: "Status" on each side, Active struck, Archived marked',
        /Status/.test(side(0)?.textContent ?? '') && /Active/.test(side(0)?.querySelector('del')?.textContent ?? '')
        && /Archived/.test(side(1)?.querySelector('ins')?.textContent ?? '') && !!button(m.host, 'Archive the course'), m.host.textContent);
    m.done();
}
{
    // Every field refused: the refusal, and no empty pair or "already like this".
    globalThis.__api = {
        getAssistantTarget: async () => ({ name: 'Dutch A1', icon: 'book', color: '#3b82f6', status: 'active', description: '' }),
    };
    const m = await mount(h(ProjectChangeProposals, { projects: [{ projectId: 3, changes: {}, refused: [{ field: 'icon', value: 'unicorn' }] }], turnKey: `t${++turn}` }));
    check('every field refused: the refusal is said, with no empty now/after pair and no "Already like this"',
        /unicorn/.test(m.host.textContent) && !m.host.querySelector('[data-change-pair]') && !/Already like this/.test(m.host.textContent) && !m.host.querySelector('button'),
        m.host.textContent);
    m.done();
}

console.log('--- a topic rename the assistant offers ---');
{
    globalThis.__api = {
        getAssistantTarget: async () => ({ title: 'Koffie' }),
    };
    const m = await mount(h(TopicChangeProposals, { topics: [{ projectId: 3, nodeId: 11, title: 'Koffie bestellen' }], labels, turnKey: `t${++turn}` }));
    const side = (i) => m.host.querySelector(`[data-change-side="${i}"]`);
    check('a topic rename is the same pair as a course change', m.host.querySelectorAll('[data-change-pair]').length === 1
        && /^Now/.test(side(0)?.textContent ?? '') && !!m.host.querySelector('[data-compare-seam="flow"]'), m.host.textContent);
    check('...with only the added word marked', [...(side(1)?.querySelectorAll('ins') ?? [])].map(e => e.textContent.replace(/^Added: /, '')).join('') === 'bestellen', side(1)?.innerHTML);
    m.done();
}
{
    // Several changed words in a row are one highlight, not one per word with gaps.
    globalThis.__api = {
        getAssistantTarget: async () => ({ title: 'Ordering in a café' }),
    };
    const m = await mount(h(TopicChangeProposals, { topics: [{ projectId: 3, nodeId: 11, title: 'Ordering coffee politely' }], labels, turnKey: `t${++turn}` }));
    const side = (i) => m.host.querySelector(`[data-change-side="${i}"]`);
    const runs = (i, tag) => [...(side(i)?.querySelectorAll(tag) ?? [])].map(e => e.textContent.replace(/^(Added|Removed): /, ''));
    check('words changed side by side are one mark on each side',
        JSON.stringify(runs(0, 'del')) === '["in a café"]' && JSON.stringify(runs(1, 'ins')) === '["coffee politely"]',
        JSON.stringify([runs(0, 'del'), runs(1, 'ins')]));
    m.done();
}

console.log('--- a double-click ---');
{
    const calls = [];
    globalThis.__api = {
        getAssistantTarget: async () => ({ title: 'Koffie' }),
        applyAssistantEdit: async () => { calls.push('apply'); return { current: { title: 'Thee' }, id: 12 }; },
        undoAssistantEdit: async () => { calls.push('undo'); return { current: { title: 'Koffie' }, kept: [] }; },
    };
    const m = await mount(h(TopicChangeProposals, { topics: [{ projectId: 3, nodeId: 11, title: 'Thee' }], labels, turnKey: `t${++turn}` }));
    // `detail` is the click's number in a row: 2 is a double-click's second, 0 a key press.
    const click = async (label, detail) => {
        await act(async () => { button(m.host, label)?.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail })); });
        await wait(20);
    };
    await click('Rename', 1);
    await click('Undo', 2);
    check('a double-click applies once and does not undo it', calls.join(' ') === 'apply' && !!button(m.host, 'Undo'), calls.join(' '));
    await click('Undo', 1);
    check('...and the next single click undoes it', calls.join(' ') === 'apply undo', calls.join(' '));
    await click('Apply again', 0);
    check('...and so does the keyboard, either way', calls.join(' ') === 'apply undo apply', calls.join(' '));
    m.done();
}

console.log('--- a pair in a narrow box: side by side when both sides fit on one line ---');
{
    // jsdom lays nothing out: 8px a letter, a given box, and a side's natural
    // width only while it is asked for unwrapped. Names held invisibly count.
    const proto = window.HTMLElement.prototype;
    const kept = ['clientWidth', 'getBoundingClientRect'].map(n => [n, Object.getOwnPropertyDescriptor(proto, n)]);
    let box = 0, loose = 0;
    const lines = (el) => [...el.querySelectorAll('p, [dir="auto"]')].flatMap(e => [e.textContent.replace(/(Added|Removed): /g, ''), e.dataset.other ?? '']);
    Object.defineProperty(proto, 'clientWidth', { configurable: true, get() { return this.hasAttribute('data-change-pair') ? box : 0; } });
    proto.getBoundingClientRect = function () {
        const asked = this.hasAttribute('data-change-text') && this.style.width === 'max-content';
        if (asked && !this.closest('[data-change-pair]').style.height) loose++;
        const w = asked ? 8 * Math.max(...lines(this).map(s => s.length)) : 0;
        return { x: 0, y: 0, top: 0, left: 0, right: w, bottom: 0, width: w, height: 0 };
    };
    const sideBySide = (host) => /\bgrid-cols-/.test(host.querySelector('[data-change-pair]')?.className ?? '');
    const rename = async (width, from, to) => {
        box = width;
        globalThis.__api = {
            getAssistantTarget: async () => ({ title: from }),
            applyAssistantEdit: async () => ({ current: { title: to }, id: 9 }),
            undoAssistantEdit: async () => ({ current: { title: from }, kept: [] }),
        };
        const m = await mount(h(TopicChangeProposals, { topics: [{ projectId: 3, nodeId: 11, title: to }], labels, turnKey: `t${++turn}` }));
        const seen = [sideBySide(m.host)];
        let pressed = 0;
        for (const label of ['Rename', 'Undo', 'Apply again']) {
            await act(async () => { const b = button(m.host, label); if (b) { b.click(); pressed++; } });
            await wait(20);
            seen.push(sideBySide(m.host));
        }
        check(`(${width}px: applied, undone and applied again)`, pressed === 3 && !!button(m.host, 'Undo'), m.host.textContent);
        m.done();
        return seen.join(' ');
    };
    const LONG = 'Ordering coffee and cake in a busy café';
    let got = await rename(326, 'Koffie', 'Koffie kopen');
    check('a short rename on a phone is side by side, through Undo and back', got === 'true true true true', got);
    got = await rename(326, 'Koffie', LONG);
    check('a title that would wrap keeps the whole width, one above the other', got === 'false false false false', got);
    got = await rename(326, LONG, 'Koffie');
    check('...whichever side is the long one', got === 'false false false false', got);
    got = await rename(500, 'Koffie', LONG);
    check('a wide box is side by side whatever the length', got === 'true true true true', got);
    // "After" would fit where "After you apply" does not: the press must not turn the pair.
    got = await rename(260, 'Thee', 'Koffie');
    check('a press never turns the pair, though its names get shorter', got === 'false false false false', got);
    got = await rename(0, 'Koffie', 'Koffie kopen');
    check('a box not measured yet is one above the other', got === 'false false false false', got);
    check('the box keeps its height while it is measured, so the chat does not scroll', loose === 0, loose);
    for (const [n, d] of kept) { if (d) Object.defineProperty(proto, n, d); else delete proto[n]; }
}

console.log(`\n${pass} passed, ${fail} failed`);
try { rmSync(dirname(out), { recursive: true, force: true }); } catch { /* Windows may hold the file a moment */ }
process.exit(fail ? 1 : 0);
