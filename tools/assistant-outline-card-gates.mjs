#!/usr/bin/env node
/**
 * tools/assistant-outline-card-gates.mjs — the card that shows an outline
 * change the assistant prepared (OutlineProposals, AssistantProposals.tsx).
 *
 *   node tools/assistant-outline-card-gates.mjs
 *
 * Mounts the real card in jsdom; only `../api`, the store, i18n and the
 * Markdown renderer are stubbed. No model, no network. Asserts that:
 *   1. the preview draws every step the server judged, a refused one with its
 *      reason, a skip with what the topic holds, and one Apply;
 *   2. Apply sends the preview's stamp and the block's source, then shows
 *      Applied with Undo and reloads the course;
 *   3. a 409 redraws the card from the plan it carries, says nothing changed,
 *      and the next Apply sends the NEW stamp;
 *   4. Undo undoes the recorded change, says it is back (or names what it
 *      kept), and reads a fresh plan so Apply can be pressed again; when that
 *      plan cannot be read, the card stays with what Undo kept, and no Apply;
 *   5. after a reload the card shows the change on record, not a new plan;
 *   6. a course that is gone draws nothing.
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
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || !detail ? '' : `  (${String(detail).slice(0, 400)})`}`);
};
const finish = () => { console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); };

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
    // A call a case does not stub never answers, except the record lookup every
    // card makes on mount: by default nothing is on record.
    'api': `const none = { getAssistantEdit: async () => ({ edit: null }) };
        export const api = new Proxy({}, { get: (_, name) => (...args) => (globalThis.__api?.[name] ?? none[name] ?? (() => new Promise(() => { })))(...args) });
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
const out = join(mkdtempSync(join(cacheDir, 'outline-card-gates-')), 'bundle.cjs');
await esbuild.build({
    stdin: { contents: `export * from './src/components/AssistantProposals.tsx'; export { useCreationRuns, takeDraft } from './src/components/creation/creationRuns.ts';`, resolveDir: repo, loader: 'tsx' },
    bundle: true, format: 'cjs', platform: 'node', outfile: out,
    jsx: 'automatic', loader: { '.css': 'empty', '.svg': 'dataurl' },
    packages: 'external',
    define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
    plugins: [stubPlugin], logLevel: 'silent',
});
const React = require('react');
const { createRoot } = require('react-dom/client');
const { OutlineProposals, CourseDraftProposals, useCreationRuns, takeDraft } = require(out);
check('the drawer has an outline card to draw', typeof OutlineProposals === 'function');
if (typeof OutlineProposals !== 'function') finish();

const h = React.createElement;
const act = (fn) => React.act(fn);
const wait = (ms = 30) => act(async () => { await new Promise(r => setTimeout(r, ms)); });

const reloads = [];
globalThis.__setState({
    addToast() { }, projects: [{ id: 1, name: 'Spanish for travel' }],
    loadProjects: async () => { reloads.push('projects'); }, refreshNodes: async () => { reloads.push('nodes'); },
});

const facts = (extra = {}) => ({ status: 'not_started', cards: 0, cardsSeen: 0, answers: 0, chats: 0, notes: false, hasState: false, ...extra });
const PLAN = {
    projectId: 1, course: 'Spanish for travel', stamp: 'stamp-1',
    steps: [
        { op: 'section', ok: true, title: 'Eating out', parent: null, description: null },
        { op: 'add', ok: true, title: 'Paying the bill', parent: { id: null, new: true, title: 'Eating out' }, description: 'Asking for the bill.' },
        { op: 'add', ok: false, title: 'Formal greetings', parent: { id: 3, title: 'Greetings' }, reason: '“{{title}}” is a topic you have started, so nothing can go inside it. Put new topics in a section instead.', params: { title: 'Greetings' } },
        { op: 'move', ok: true, node: 4, title: 'Numbers', parent: { id: 2, title: 'Getting around' }, from: { id: 1, title: 'Basics' }, anchor: { where: 'before', id: 7, title: 'Tickets' }, facts: facts({ cards: 1, cardsSeen: 1, hasState: true }) },
        { op: 'describe', ok: true, node: 8, title: 'Directions', parent: { id: 2, title: 'Getting around' }, was: 'Left and right.', description: 'Left, right and straight on.', clears: 2, facts: facts() },
        { op: 'remove', ok: true, node: 5, title: 'Colours', parent: { id: 1, title: 'Basics' }, topics: 1, section: false },
        { op: 'skip', ok: true, node: 3, title: 'Greetings', parent: { id: 1, title: 'Basics' }, asked: 'remove', topics: [{ id: 3, title: 'Greetings', facts: facts({ status: 'in_progress', cardsSeen: 2, answers: 5, hasState: true }) }] },
        { op: 'describe', ok: false, node: 7, title: 'Tickets', reason: 'It already says that.' },
    ],
};
// What the tree must show, written out from the fixture above: each section once, with its topics.
const TREE = { 'Eating out': ['Paying the bill'], 'Getting around': ['Numbers', 'Directions'], 'Basics': ['Colours', 'Greetings'] };
const SHOWN = 'section:yes add:yes move:yes describe:yes remove:yes skip:yes add:no describe:no';
const OPS = [{ op: 'section', parent: null, title: 'Eating out' }];
let turn = 0;

async function mount(turnKey = `t${++turn}`) {
    const host = document.createElement('div'); document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(h(OutlineProposals, { outlines: [{ projectId: 1, ops: OPS }], turnKey })));
    await wait(40);
    return { host, done: () => { act(() => root.unmount()); host.remove(); } };
}
const button = (host, label) => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === label);
const press = async (host, label) => { act(() => button(host, label).dispatchEvent(new window.MouseEvent('click', { bubbles: true }))); await wait(40); };
const stepsShown = (host) => [...host.querySelectorAll('[data-outline-step]')].map(li => `${li.dataset.outlineStep}:${li.dataset.ok}`).join(' ');

console.log('--- 0. a course the assistant drafted ---');
{
    // A failed run's text waits for the New course form when the draft is opened.
    const input = { name: 'Volcanoes', description: 'For my trip', documents: [{ id: 'd1' }] };
    useCreationRuns.setState({ runs: { old: { key: 'old', status: 'error', taskId: null, input } }, order: ['old'], draft: input, draftOf: 'old' });
    const host = document.createElement('div'); document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(h(CourseDraftProposals, { courses: [{ name: 'Tides', goal: 'The sea', language: null }], onOpen() { } })));
    act(() => host.querySelector('button').dispatchEvent(new window.MouseEvent('click', { bubbles: true })));
    check('the form gets the drafted course', takeDraft()?.name === 'Tides');
    check('...and the failed one keeps what was typed for it', useCreationRuns.getState().runs.old?.input === input);
    act(() => root.unmount()); host.remove();
}

console.log('--- 1. the preview ---');
{
    const calls = [];
    globalThis.__api = { previewAssistantOutline: async (b) => { calls.push(b); return PLAN; } };
    const m = await mount();
    const text = m.host.textContent;
    check('it asks the server for the plan of the block\'s steps', calls.length === 1 && calls[0].projectId === 1 && JSON.stringify(calls[0].ops) === JSON.stringify(OPS));
    check('every step is drawn: the changes by section, the refused ones last', stepsShown(m.host) === SHOWN, stepsShown(m.host));
    check('the heading names the course', /Suggested changes to the outline of “Spanish for travel”/.test(text), text.slice(0, 120));
    const groups = Object.fromEntries([...m.host.querySelectorAll('[data-outline-group]')].map(g => [g.dataset.outlineGroup,
        [...g.querySelectorAll(':scope > ul > li[data-outline-step]:not([data-outline-group])')].map(li => li.querySelector('.font-medium')?.textContent)]));
    check('each section is named once, with its changed topics under it', JSON.stringify(groups) === JSON.stringify(TREE), JSON.stringify(groups));
    check('...so no row repeats where it goes', (text.match(/Eating out/g) ?? []).length === 1 && !/ in “/.test(text), text);
    const row = (op) => m.host.querySelector(`[data-outline-step="${op}"][data-ok="yes"]`);
    check('new things are green: the new section and the new topic', /text-success/.test(row('section')?.querySelector('p')?.className) && /text-success/.test(row('add')?.querySelector('.font-medium')?.className));
    check('a deleted topic is struck through in red', row('remove')?.querySelector('del')?.textContent === 'Colours' && /text-danger/.test(row('remove')?.querySelector('del')?.className));
    check('a refused step says why once, under one "Not done"', (text.match(/Not done/g) ?? []).length === 1
        && /Formal greetings: “Greetings” is a topic you have started, so nothing can go inside it\./.test(m.host.querySelector('[data-outline-refused]')?.textContent ?? ''), text);
    check('a move across sections names the section it leaves and its place, and what the topic holds', /Numbers · from “Basics” · before “Tickets”/.test(text) && /Your progress in it stays: 1 cards met/.test(text), text);
    // The changed words carry a label for screen readers ("Removed: ", "Added: ").
    const read = text.replace(/(Removed|Added): /g, '');
    check('a new description shows the old and new words and the cleared lesson parts', /Left and right\./.test(read) && /Left, right and straight on\./.test(read)
        && /Removed: right/.test(text) && /What you have read of its lesson stays; the rest is written again/.test(text), text.slice(text.indexOf('Directions'), text.indexOf('Directions') + 300));
    check('a remove of an untouched topic is a delete you can bring back, said once', /Deleted: Colours/.test(text) && (text.match(/Recently deleted/g) ?? []).length === 1);
    check('a remove of a studied topic is a skip, with what it holds', /Skipped: Greetings/.test(text) && /Started · 2 cards met · 5 answers given/.test(text), text);
    check('...and says where a skipped topic stays', /It holds your progress, so it stays in the outline and is no longer offered to study\./.test(text), text);
    // Asked to delete, kept instead: said on the row, and the row is not greyed out like a hint.
    check('...on its own row, in plain text: skipped instead of deleted', /Greetings · skipped instead of deleted/.test(row('skip')?.textContent ?? '')
        && !/text-(muted|faint)/.test(row('skip')?.querySelector('.font-medium')?.className ?? 'text-muted'), row('skip')?.innerHTML.slice(0, 300));
    check('a refused row draws no icon that could read as "added"', !m.host.querySelector('[data-outline-refused] li svg'));
    check('one Apply, no Undo yet', !!button(m.host, 'Apply') && !button(m.host, 'Undo'));
    m.done();
}

console.log('--- 1b. two skips ---');
{
    const skip = (id, title) => ({ op: 'skip', ok: true, node: id, title, parent: { id: 1, title: 'Basics' }, asked: 'remove', topics: [{ id, title, facts: facts({ status: 'in_progress', cardsSeen: 1, hasState: true }) }] });
    globalThis.__api = { previewAssistantOutline: async () => ({ ...PLAN, steps: [skip(3, 'Greetings'), skip(5, 'Colours')] }) };
    const m = await mount();
    const text = m.host.textContent;
    check('what a skip does is said once, not on every skipped topic', stepsShown(m.host) === 'skip:yes skip:yes' && (text.match(/no longer offered to study/g) ?? []).length === 1, text);
    m.done();
    // Drawn by section, a later skip can come first: the sentence goes on the first one drawn.
    const describe = { op: 'describe', ok: true, node: 8, title: 'Directions', parent: { id: 2, title: 'Getting around' }, was: 'A.', description: 'B.', clears: 0, facts: facts() };
    const inP = { ...skip(7, 'Tickets'), parent: { id: 2, title: 'Getting around' } };
    globalThis.__api = { previewAssistantOutline: async () => ({ ...PLAN, steps: [describe, skip(3, 'Greetings'), inP] }) };
    const m2 = await mount();
    const li = (title) => [...m2.host.querySelectorAll('[data-outline-step="skip"]')].find(x => x.querySelector('.font-medium')?.textContent === title);
    check('...on the skip drawn first', /no longer offered to study/.test(li('Tickets')?.textContent ?? '') && !/no longer offered to study/.test(li('Greetings')?.textContent ?? ''), m2.host.textContent);
    m2.done();
}

console.log('--- 1c. a section deleted while a topic in it changes ---');
{
    const steps = [
        { op: 'describe', ok: true, node: 8, title: 'Directions', parent: { id: 2, title: 'Getting around' }, was: 'A.', description: 'B.', clears: 0, facts: facts() },
        { op: 'remove', ok: true, node: 2, title: 'Getting around', parent: null, topics: 2, section: true },
    ];
    globalThis.__api = { previewAssistantOutline: async () => ({ ...PLAN, steps }) };
    const m = await mount();
    const g = m.host.querySelectorAll('[data-outline-group]');
    check('the section is drawn once, struck, with the change inside it', g.length === 1 && g[0].dataset.outlineStep === 'remove' && g[0].querySelector('del')?.textContent === 'Getting around'
        && !!g[0].querySelector('[data-outline-step="describe"]') && (m.host.textContent.match(/Getting around/g) ?? []).length === 1, m.host.innerHTML.slice(0, 400));
    m.done();
}

console.log('--- 1d. a refused step says what kind of step it was ---');
{
    globalThis.__api = { previewAssistantOutline: async () => PLAN };
    const m = await mount();
    const refused = m.host.querySelector('[data-outline-refused]')?.textContent ?? '';
    check('each refused row carries its kind for a screen reader', /New topic: Formal greetings: /.test(refused) && /New description: Tickets: It already says that\./.test(refused), refused);
    m.done();
}

console.log('--- 2. Apply ---');
{
    const sent = [];
    globalThis.__api = {
        previewAssistantOutline: async () => PLAN,
        applyAssistantOutline: async (b) => { sent.push(b); return { id: 77, steps: PLAN.steps, created: [20, 21] }; },
    };
    reloads.length = 0;
    const m = await mount('501');
    await press(m.host, 'Apply');
    check('Apply sends the preview\'s stamp and the block\'s source', sent.length === 1 && sent[0].stamp === 'stamp-1' && sent[0].source === '501:outline:0', JSON.stringify(sent));
    check('...then shows Applied with Undo, and the change as made', !!button(m.host, 'Undo') && /Applied/.test(m.host.textContent) && /Changed the outline of “Spanish for travel”/.test(m.host.textContent));
    check('...and still names the steps that were not done', stepsShown(m.host) === SHOWN && /Not done/.test(m.host.textContent) && /Formal greetings: /.test(m.host.textContent), stepsShown(m.host));
    check('...and reloads the course lists and the open outline', reloads.includes('projects') && reloads.includes('nodes'), reloads.join(','));
    m.done();
}

console.log('--- 3. a course that changed since the preview ---');
{
    const NEW = { ...PLAN, stamp: 'stamp-2', steps: [PLAN.steps[0], PLAN.steps[1], { op: 'skip', ok: true, node: 5, title: 'Colours', asked: 'remove', topics: [{ id: 5, title: 'Colours', facts: facts({ cardsSeen: 1, hasState: true }) }] }] };
    const sent = [];
    globalThis.__api = {
        previewAssistantOutline: async () => PLAN,
        applyAssistantOutline: async (b) => {
            sent.push(b.stamp);
            if (b.stamp === 'stamp-1') { const e = new Error('changed'); e.status = 409; e.data = { preview: NEW }; throw e; }
            return { id: 78, steps: NEW.steps, created: [22] };
        },
    };
    const m = await mount('502');
    await press(m.host, 'Apply');
    check('nothing changed, and the card says so', /Nothing was applied: the course changed/.test(m.host.textContent) && !button(m.host, 'Undo'));
    check('...and is redrawn from the plan the refusal carried', stepsShown(m.host) === 'section:yes add:yes skip:yes' && /Skipped: Colours/.test(m.host.textContent), stepsShown(m.host));
    await press(m.host, 'Apply');
    check('the next Apply sends the new stamp', sent.join(',') === 'stamp-1,stamp-2', sent.join(','));
    check('...and once it is applied, the note about the change is gone', !!button(m.host, 'Undo') && !/Nothing was applied/.test(m.host.textContent));
    m.done();
}

console.log('--- 3a. a course that changed so that nothing can be applied any more ---');
{
    const GONE = { ...PLAN, stamp: 'stamp-3', steps: PLAN.steps.filter(s => !s.ok) };
    globalThis.__api = {
        previewAssistantOutline: async () => PLAN,
        applyAssistantOutline: async () => { const e = new Error('changed'); e.status = 409; e.data = { preview: GONE }; throw e; },
    };
    const m = await mount('504');
    await press(m.host, 'Apply');
    check('the card says none of it can be made, and never "press Apply again" with no Apply to press',
        GONE.steps.length > 0 && !button(m.host, 'Apply') && /none of these changes can be made any more/.test(m.host.textContent) && !/press Apply again/.test(m.host.textContent), m.host.textContent.slice(-300));
    m.done();
}

console.log('--- 3b. a course that changed after an Undo ---');
{
    const NEW = { ...PLAN, stamp: 'stamp-4', steps: [PLAN.steps[0], PLAN.steps[1]] };
    let applies = 0;
    globalThis.__api = {
        previewAssistantOutline: async () => PLAN,
        applyAssistantOutline: async () => {
            if (++applies === 2) { const e = new Error('changed'); e.status = 409; e.data = { preview: NEW }; throw e; }
            return { id: 79, steps: PLAN.steps, created: [] };
        },
        undoAssistantEdit: async () => ({ restored: ['outline'], kept: [] }),
    };
    const m = await mount('503');
    await press(m.host, 'Apply');
    await press(m.host, 'Undo');
    check('after an Undo the card says so', /Undone: it is back as it was/.test(m.host.textContent), m.host.textContent.slice(-200));
    await press(m.host, 'Apply again');
    check('a refused Apply after it says what happened, and no longer "Undone"', /Nothing was applied/.test(m.host.textContent) && !/Undone: it is back as it was/.test(m.host.textContent), m.host.textContent.slice(-300));
    check('...with Apply still there for the new list', !!button(m.host, 'Apply') && stepsShown(m.host) === 'section:yes add:yes', stepsShown(m.host));
    m.done();
}

console.log('--- 4a. Undo when the course cannot be read again ---');
{
    let previews = 0;
    globalThis.__api = {
        previewAssistantOutline: async () => { if (++previews > 1) { const e = new Error('gone'); e.status = 404; throw e; } return PLAN; },
        applyAssistantOutline: async () => ({ id: 81, steps: PLAN.steps.filter(s => s.ok), created: [] }),
        undoAssistantEdit: async () => ({ restored: ['outline'], kept: ['Paying the bill', 'Tickets'] }),
    };
    const m = await mount('520');
    await press(m.host, 'Apply');
    await press(m.host, 'Undo');
    check('the card stays and still names what Undo kept', /Kept as they are now: Paying the bill/.test(m.host.textContent), m.host.textContent.slice(-200));
    // The interface language's own list words, not a comma typed in English.
    check('...as a list in the interface\'s language ("A and B")', /Kept as they are now: Paying the bill and Tickets\./.test(m.host.textContent), m.host.textContent.slice(-200));
    check('...with no Apply, since there is no plan to apply', previews === 2 && ![...m.host.querySelectorAll('button')].some(b => /^Apply/.test(b.textContent) && !b.disabled), `previews ${previews}`);
    m.done();
}

console.log('--- 4. Undo ---');
for (const kept of [[], ['Paying the bill']]) {
    const asked = [];
    let previews = 0;
    globalThis.__api = {
        previewAssistantOutline: async () => { previews++; return PLAN; },
        applyAssistantOutline: async () => ({ id: 79, steps: PLAN.steps.filter(s => s.ok), created: [] }),
        undoAssistantEdit: async (id) => { asked.push(id); return { restored: ['outline'], kept }; },
    };
    const m = await mount(`53${kept.length}`);
    await press(m.host, 'Apply');
    await press(m.host, 'Undo');
    check(`Undo undoes the recorded change (${kept.length ? 'one kept' : 'all back'})`, asked.join() === '79');
    check('...the card says it is back, or names what it kept', kept.length
        ? /Kept as they are now: Paying the bill\. The rest is back as it was\./.test(m.host.textContent)
        : /Undone: it is back as it was\./.test(m.host.textContent), m.host.textContent.slice(-200));
    check('...and a fresh plan is read so it can be applied again', previews === 2 && !!button(m.host, 'Apply again'), `previews ${previews}`);
    await press(m.host, 'Apply again');
    check('...which applies it and offers Undo once more', !!button(m.host, 'Undo') && /Applied/.test(m.host.textContent), m.host.textContent.slice(-200));
    m.done();
}

console.log('--- 5. drawn again after a reload ---');
{
    let previews = 0;
    const done = PLAN.steps.filter(s => s.ok);
    globalThis.__api = {
        previewAssistantOutline: async () => { previews++; return PLAN; },
        getAssistantEdit: async (source) => (source === '601:outline:0'
            ? { edit: { id: 80, kind: 'outline', targetId: 1, before: {}, after: { steps: done }, undone: false } }
            : { edit: null }),
    };
    const m = await mount('601');
    check('an applied change on record is shown as applied, with Undo', !!button(m.host, 'Undo') && /Changed the outline of “Spanish for travel”/.test(m.host.textContent));
    check('...from the record\'s steps, without asking for a new plan', previews === 0 && stepsShown(m.host) === done.map(s => `${s.op}:yes`).join(' '), `previews ${previews}`);
    // Undo reads a new plan first: the button pressed waits for it, never leaves.
    let planned;
    globalThis.__api.undoAssistantEdit = async () => ({ restored: ['outline'], kept: [] });
    globalThis.__api.previewAssistantOutline = () => new Promise(r => { planned = () => r(PLAN); });
    const pressed = button(m.host, 'Undo');
    pressed.focus();
    await press(m.host, 'Undo');
    check('...Undo keeps its button, and the focus on it, while the new plan is read', pressed.isConnected && document.activeElement === pressed && pressed.getAttribute('aria-busy') === 'true', m.host.textContent.slice(-120));
    await act(async () => { planned(); });
    await wait(40);
    check('...and it is Apply again once the plan is there', button(m.host, 'Apply again') === pressed && document.activeElement === pressed);
    m.done();
}

console.log('--- 6. a course that is gone ---');
{
    globalThis.__api = { previewAssistantOutline: async () => { const e = new Error('gone'); e.status = 404; throw e; } };
    const m = await mount();
    check('draws nothing', m.host.textContent === '' && !m.host.querySelector('[data-outline-preview]'), m.host.innerHTML.slice(0, 200));
    m.done();
}

finish();
