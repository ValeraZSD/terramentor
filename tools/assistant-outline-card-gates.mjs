#!/usr/bin/env node
/**
 * tools/assistant-outline-card-gates.mjs — the card that shows an outline
 * change the assistant prepared (OutlineProposals, AssistantProposals.tsx),
 * and the one that offers a word list (WordListProposals).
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
 *   6. a course that is gone draws nothing;
 *   7. a word list says what will be made, makes nothing on "Not now", sends
 *      one request on "Make the deck", and shows its deck as the server says
 *      it stands: being made, made, failed (with Try again), or gone;
 *   8. that deck's page says what it waits for and counts its cards as they come;
 *   9. the page of a project that is gone closes, one not listed yet does not.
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
    'review': `export default function Review() { return null; }`,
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
        // The review session and the card form the deck's page opens are not part of this.
        b.onResolve({ filter: /\/(GlobalFlashcardReview|NewCard)$/ }, () => ({ path: 'review', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js', resolveDir: repo }));
    },
};
const cacheDir = join(repo, 'node_modules', '.cache');
mkdirSync(cacheDir, { recursive: true });
const out = join(mkdtempSync(join(cacheDir, 'outline-card-gates-')), 'bundle.cjs');
await esbuild.build({
    stdin: { contents: `export * from './src/components/AssistantProposals.tsx';
        export { useCreationRuns, takeDraft } from './src/components/creation/creationRuns.ts';
        export { default as CardsPanel } from './src/components/deck/CardsPanel.tsx';
        export { useLeaveGoneProject } from './src/hooks/useLeaveGoneProject.ts'; export { useReloadWithTasks } from './src/hooks/useReloadWithTasks.ts';`, resolveDir: repo, loader: 'tsx' },
    bundle: true, format: 'cjs', platform: 'node', outfile: out,
    jsx: 'automatic', loader: { '.css': 'empty', '.svg': 'dataurl' },
    packages: 'external',
    define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
    plugins: [stubPlugin], logLevel: 'silent',
});
const React = require('react');
const { createRoot } = require('react-dom/client'), { MemoryRouter } = require('react-router-dom');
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
    // Made since: the card opens that course, and no press makes a second one.
    const before = globalThis.__st.state.projects, opened = [];
    act(() => globalThis.__setState({ projects: [...before, { id: 7, name: 'tides ' }] }));
    check('a course made from the draft is named as one the learner has, with no second way to make it',
        /Already one of your courses/.test(host.textContent) && !/Nothing is created until|Open in New course/.test(host.textContent), host.textContent);
    act(() => root.render(h(CourseDraftProposals, { courses: [{ name: 'Tides', goal: 'The sea', language: null }], onOpen() { opened.push('dialog'); }, onOpenCourse(id) { opened.push(id); } })));
    await press(host, 'Open');
    check('...and its button opens it', opened.join() === '7', opened.join());
    act(() => globalThis.__setState({ projects: before }));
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

console.log('--- 7. a word list ---');
{
    const { WordListProposals } = require(out);
    const LIST = { name: 'In the kitchen', about: 'cooking at home, A2', wordLanguage: 'nl', translateTo: null, count: 40 };
    const opened = [], toasts = [];
    const show = async (turnKey, over = {}) => {
        const host = document.createElement('div'); document.body.append(host);
        const root = createRoot(host);
        act(() => root.render(h(WordListProposals, { lists: [LIST], turnKey, ready: true, onOpen: id => opened.push(id), ...over })));
        await wait(40);
        return { host, done: () => { act(() => root.unmount()); host.remove(); } };
    };
    globalThis.__setState({ aiTasks: [], projects: [], loadProjects: async () => { }, addToast: (...a) => toasts.push(a) });
    // The server, as far as the card sees it.
    let deck = null, posts = [];
    const live = (over) => ({ live: true, cards: 0, words: 0, running: false, held: false, choosing: false, ...over });
    globalThis.__api = {
        getAssistantEdit: async () => ({ edit: deck && { id: 1, kind: 'word_list', targetId: 77, before: {}, after: {}, undone: false, list: deck } }),
        makeAssistantWordList: async (b) => { posts.push(b); deck = live({ words: 40, running: true, choosing: true }); return { projectId: 77, taskId: 'a', existed: false }; },
    };
    const m = await show('701');
    const text = m.host.textContent;
    check('it says what will be made: the name, how many, both languages, what for, and a new deck',
        ['In the kitchen', 'Up to 40 words', 'Dutch', 'English', 'Cooking at home, A2', 'A new deck'].every(w => text.includes(w)) && !text.includes('at most 100'), text);
    const full = await show('702', { lists: [{ ...LIST, count: 100 }] });
    check('...and the most a list holds only where the list is that long', /at most 100 words/.test(full.host.textContent), full.host.textContent);
    full.done();
    await press(m.host, 'Not now');
    check('"Not now" makes nothing and says so', posts.length === 0 && /Nothing was made\./.test(m.host.textContent) && !button(m.host, 'Not now'));
    check('...the focus goes to the button that is left, so it can still be made', document.activeElement === button(m.host, 'Make the deck'));
    await press(m.host, 'Make the deck');
    check('one press sends one request, with the message it came from and the page\'s language for the meanings',
        posts.length === 1 && posts[0].source === '701:words:0' && posts[0].translateTo === 'en' && posts[0].count === 40 && posts[0].wordLanguage === 'nl', JSON.stringify(posts));
    check('...and the card says the deck is being made, with Open', /Making the deck/.test(m.host.textContent) && !!button(m.host, 'Open') && !button(m.host, 'Make the deck'));
    await press(m.host, 'Open');
    check('Open opens that deck', opened.join() === '77');
    deck = live({ cards: 38 });
    await act(async () => { globalThis.__setState({ aiTasks: [{ id: 'a', kind: 'flashcards', status: 'done' }] }); });
    await wait(40);
    check('when its task ends the card counts what was made', /Deck made with 38 cards/.test(m.host.textContent), m.host.textContent);
    m.done();

    const again = await show('701');
    check('a conversation read again shows the deck, not the offer', /Deck made with 38 cards/.test(again.host.textContent) && !button(again.host, 'Make the deck'));
    deck = live({ words: 40, choosing: true });
    await act(async () => { globalThis.__setState({ aiTasks: [{ id: 'a', kind: 'flashcards', status: 'error' }] }); });
    await wait(40);
    check('a run that failed before its words were chosen says so, with Open and Try again', /could not be chosen/.test(again.host.textContent) && !!button(again.host, 'Open') && !!button(again.host, 'Try again'), again.host.textContent);
    const continued = [];
    globalThis.__api.continueWordList = async (id) => { continued.push(id); deck = live({ words: 40, running: true, choosing: true }); return { taskId: 'b' }; };
    await press(again.host, 'Try again');
    check('...which goes on with that deck and makes no second one', continued.join() === '77' && posts.length === 1 && /Making the deck/.test(again.host.textContent), again.host.textContent);
    deck = live({ words: 40, choosing: true, held: true });
    await act(async () => { globalThis.__setState({ aiTasks: [{ id: 'b', kind: 'flashcards', status: 'cancelled' }] }); });
    await wait(40);
    check('one the learner stopped is not called a failure', /not chosen yet/.test(again.host.textContent) && !button(again.host, 'Try again'), again.host.textContent);
    deck = { ...live(), live: false };
    await act(async () => { globalThis.__setState({ projects: [{ id: 3, name: 'x', color: '#123456' }] }); });
    await wait(40);
    check('a deck deleted since is offered again', !!button(again.host, 'Make the deck') && !button(again.host, 'Open'), again.host.textContent);
    deck = live({ cards: 10, words: 30 });
    await act(async () => { globalThis.__setState({ aiTasks: [{ id: 'a', kind: 'flashcards', status: 'cancelled' }] }); });
    await wait(40);
    check('a deck written in part says what is there and what waits', /Deck made with 10 cards/.test(again.host.textContent) && /30 words do not have a card yet/.test(again.host.textContent), again.host.textContent);
    check('...with no tick, which would say it is finished', !again.host.querySelector('[data-action-foot] .lucide-check'), again.host.querySelector('[data-action-foot]')?.innerHTML);
    for (const [ended, says] of [['owned', /already have every word.*Ask for harder words or another topic/], ['none', /Nothing came back/], ['stopped', /Nothing was made/]]) {
        deck = { ...live(), live: false, ended };
        await act(async () => { globalThis.__setState({ aiTasks: [{ id: ended, kind: 'flashcards', status: 'error' }] }); });
        await wait(40);
        check(`a deck the app took away again (${ended}) says why, and can be made again`, says.test(again.host.textContent) && !!button(again.host, ended === 'stopped' ? 'Make the deck' : 'Try again') && !button(again.host, 'Open'), again.host.textContent);
    }
    again.done();

    // No stored id for the answer: its deck can still be asked about.
    deck = null; posts = [];
    const fresh = await show('-5'); const edits = globalThis.__api.getAssistantEdit; globalThis.__api.getAssistantEdit = async () => { throw new Error('offline'); };
    await press(fresh.host, 'Make the deck');
    globalThis.__api.getAssistantEdit = edits;
    check('an answer with no stored id still sends a place its deck is found by, and the deck shows though no look at it got through', posts.length === 1 && /^press:.+/.test(posts[0].source) && /Making the deck/.test(fresh.host.textContent) && !!button(fresh.host, 'Open'), JSON.stringify(posts)); fresh.done();

    deck = null; posts = [];
    globalThis.__api.makeAssistantWordList = async () => { throw new Error('Failed to fetch'); };
    const offline = await show('703');
    await press(offline.host, 'Make the deck');
    check('a request that fails is said, and the button can be pressed again', toasts.length === 1 && toasts[0][0] === 'error' && button(offline.host, 'Make the deck')?.disabled === false, JSON.stringify(toasts));
    offline.done();
    const noModel = await show('704', { ready: false });
    check('with no model the button is off, the card says why and there is nothing to decline', !button(noModel.host, 'Not now') && button(noModel.host, 'Make the deck')?.disabled === true && /needs an AI connection/.test(noModel.host.textContent));
    noModel.done();
}

console.log('--- 8. the page of that deck ---');
{
    const { CardsPanel } = require(out);
    const toasts = [];
    globalThis.__setState({ aiTasks: [], addToast: (...a) => toasts.push(a) });
    const data = (cards, wordList, over = {}) => ({
        project: { id: 77, name: 'In the kitchen', color: '#123456' }, totals: { cards, new: cards, learning: 0, young: 0, mature: 0, suspended: 0 },
        dueReviews: 0, newAvailable: cards, newPerDay: 20, introducedToday: 0, reviewed: 0, lapsed: 0, seen: 0, matureDays: 21, desiredRetention: 0.9,
        forecast: { days: [], total: 0, overdue: 0, later: 0 }, stages: [], currentStageId: null, ...(wordList ? { wordList: { words: 0, sentences: 0, running: false, held: false, choosing: false, modelReady: true, ...wordList } } : {}), ...over,
    });
    let now = data(0, { words: 30, choosing: true });
    globalThis.__api = { getDeck: async () => now, continueWordList: async () => ({ taskId: 'x' }) };
    const host = document.createElement('div'); document.body.append(host);
    const root = createRoot(host);
    const headers = [];
    const draw = (projectId) => act(async () => { root.render(h(MemoryRouter, null, h(CardsPanel, { key: projectId, projectId, onDeck: d => headers.push(d.project.name) }))); });
    let step = 0;
    const move = async (deck, status = 'running') => { now = deck; await act(async () => { globalThis.__setState({ aiTasks: [{ id: 't', kind: 'flashcards', projectId: 77, status, progress: { percent: ++step } }] }); }); await wait(40); };
    await draw(77); await wait(40);
    check('with no card and no words the page says choosing them failed, and offers it again', /No cards yet/.test(host.textContent) && /could not be chosen/.test(host.textContent) && !!button(host, 'Try again') && !/Done for today/.test(host.textContent), host.textContent);
    host.querySelector('p[role="status"]').focus();
    await move(data(20, { words: 10, running: true }));
    const before = (a, b) => host.textContent.includes(a) && host.textContent.indexOf(a) < host.textContent.indexOf(b);
    check('while cards are written it counts them, above the cards that are there, and keeps the focus', document.activeElement === host.querySelector('p[role="status"]') && before('Writing the cards: 20 of 30', 'Cards today'), host.textContent.slice(0, 200));
    await move(data(20, { words: 10, held: true }), 'cancelled');
    check('a deck made in part says so above its cards, with Continue', before('10 words do not have a card yet.', 'Cards today') && !!button(host, 'Continue'), host.textContent.slice(0, 200));
    const limit = [...host.querySelectorAll('button')].find(b => /new cards? a day/.test(b.textContent));
    await act(async () => { limit.click(); });
    const field = host.querySelector('input');
    await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(field, '7'); field.dispatchEvent(new window.Event('input', { bubbles: true })); });
    await move(data(25, { words: 5, running: true }));
    check('a daily number being typed is left alone by the next batch', host.querySelector('input')?.value === '7' && /25 of 30/.test(host.textContent), `${host.querySelector('input')?.value} ${host.textContent.slice(0, 80)}`);
    globalThis.__api.getDeck = async () => { const e = new Error('gone'); e.status = 404; throw e; };
    await move(now, 'error');
    check('a deck gone while its page is open raises no error over it', toasts.length === 0, JSON.stringify(toasts));

    let late;
    globalThis.__api.getDeck = (id) => id === 77 ? new Promise(r => { late = () => r(data(1)); }) : Promise.resolve(data(3, null, { project: { id, name: 'Another deck', color: '#123456' } }));
    await draw(5); await draw(77); await draw(78); await wait(40);
    headers.length = 0;
    await act(async () => { late(); }); await wait(40);
    check('an answer for a deck that was left does not reach the next one\'s header', headers.length === 0, headers.join());
    act(() => root.unmount()); host.remove();
}

console.log('--- 9. a project that is gone ---');
{
    const { useLeaveGoneProject, useReloadWithTasks } = require(out);
    let closed = 0, reads = 0, task = '';
    const close = () => { closed++; }; globalThis.__setState({ loadProjects: () => { reads++; } });
    const Page = ({ id, row }) => { useLeaveGoneProject(id, row, close); useReloadWithTasks(task); return null; };
    const root = createRoot(document.createElement('div'));
    const at = (id, listed, row = { list_waiting: 1, card_count: 0 }) => act(() => root.render(h(Page, { id, row: listed ? row : undefined })));
    at(1, false); at(1, true); at(2, false); at(2, true); at(1, true); at(1, true, {}); at(1, false); at(1, true, { list_waiting: 1, card_count: 3 }); at(1, false); at(1, true);
    check('a project not in the list yet stays open, and so do the one switched to, and a course or a deck with cards deleted elsewhere', closed === 0 && reads === 0);
    task = 't:running'; at(1, false); task = ''; at(1, false);
    check('a waiting deck that leaves the list closes its page, once; a task that is gone from the list has it read again', closed === 1 && reads === 2, `${closed} ${reads}`);
    act(() => root.unmount());
}

finish();
