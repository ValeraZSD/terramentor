// tools/search-result-gates.mjs — a search result does one predictable thing.
//
// Run:  node tools/search-result-gates.mjs          (the working tree)
//       node tools/search-result-gates.mjs --head   (HEAD's SearchBar, to watch
//                                                    the cases fail on the pre-fix code)
//
// WHY. A RESOURCE result navigated the app AND opened the resource's URL in a new
// tab, both from one click or one Enter:
// an external tab was an unexpected second effect, and a learner who only wanted to
// see where the link lived in their course was taken off the app. Now the row's
// main action (click, Enter) is in-app only, and the link has its own labelled
// button in the row that opens it with `noopener,noreferrer` and does nothing else.
// A search that found nothing offers the assistant, and asks it the typed words.
//
// The REAL store and SearchBar are bundled into jsdom; the search API answers from a
// fixture, `window.open` is a spy and the router's location is read back.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const HEAD = process.argv.includes('--head');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

const headFiles = {
    name: 'head-files',
    setup(build) {
        if (!HEAD) return;
        build.onLoad({ filter: /[\\/]src[\\/]components[\\/]SearchBar\.tsx$/ }, (args) => {
            const rel = args.path.slice(root.length + 1).replace(/\\/g, '/');
            return { contents: execFileSync('git', ['show', `HEAD:${rel}`], { cwd: root, encoding: 'utf8' }), loader: 'tsx' };
        });
    },
};
const bundle = (await esbuild.build({
    stdin: {
        contents: `
            import { useStore } from './src/store'; import { api } from './src/api';
            import SearchBar from './src/components/SearchBar';
            import { createElement, act } from 'react'; import { createRoot } from 'react-dom/client';
            import { MemoryRouter, useLocation } from 'react-router-dom';
            const Where = () => createElement('output', { id: 'where' }, useLocation().pathname);
            const mount = (el) => {
                const root = createRoot(el);
                act(() => root.render(createElement(MemoryRouter, { initialEntries: ['/start'] },
                    createElement(SearchBar), createElement(Where))));
                return root;
            };
            window.__gate = { useStore, api, mount, act };`,
        resolveDir: root, loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic', loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [headFiles],
})).outputFiles[0].text;

const wait = (ms) => new Promise(r => setTimeout(r, ms));
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };

const resource = (over = {}) => ({
    type: 'resource', resourceId: 9, projectId: 1, nodeId: 5, nodeTitle: 'Limits', title: 'Khan Academy: limits',
    url: 'https://example.org/limits', resourceType: 'link', matchField: 'title', snippet: '', matchRanges: [], score: 1, ...over,
});
const node = { type: 'node', projectId: 1, nodeId: 6, title: 'Limits at infinity', matchField: 'title', snippet: '', matchRanges: [], score: 0.5 };

/** `results`: the library's answer, or a function that gives it (or never does). */
async function open(results, { typed = 'lim', state, under = '' } = {}) {
    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://localhost/', runScripts: 'outside-only' });
    const w = dom.window;
    w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    w.Element.prototype.scrollIntoView = () => { };
    const opened = [], asked = [];
    w.open = (...args) => { opened.push(args); return null; };
    w.eval(bundle);
    const { api, mount, act, useStore } = w.__gate;
    if (state) useStore.setState(state);
    // Where focus stood when the assistant was told to open: it goes back there when it closes.
    let focusAtOpen = null;
    useStore.subscribe((s, was) => { if (s.assistantOpen && !was.assistantOpen) focusAtOpen = w.document.activeElement; });
    api.search = async (q, options) => { asked.push(options); return typeof results === 'function' ? results() : results; };
    const doc = w.document;
    mount(doc.getElementById('root'));
    const opener = doc.querySelector('button[aria-label^="Search…"]');
    // What is on screen already when the search opens over it.
    doc.body.insertAdjacentHTML('beforeend', under);
    await act(async () => { opener.focus(); opener.click(); });
    const input = doc.querySelector('input[type="text"]');
    await act(async () => {
        Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(input, typed);
        input.dispatchEvent(new w.Event('input', { bubbles: true }));
    });
    await act(async () => { await wait(400); });
    await act(async () => { await settle(); });
    const rows = () => [...doc.querySelectorAll('[data-selected]')];
    const rowOf = (title) => rows().find(r => r.textContent.includes(title));
    return {
        w, doc, act, opened, asked, input, rows, rowOf,
        focusWasBack: () => focusAtOpen === opener,
        where: () => doc.getElementById('where').textContent,
        target: () => useStore.getState().searchTarget,
        // Each group's heading, then its rows' titles.
        groups: () => [...doc.querySelectorAll('[role="dialog"] .sticky')].map(h => [h.textContent.replace(/\(\d+\)/, '').trim(),
            ...[...h.parentElement.querySelectorAll('[data-selected]')].map(r => r.querySelector('p').textContent)].join(' > ')),
        searchOpen: () => !!doc.querySelector('input[type="text"]'),
        mainButton: (row) => row.querySelector('button:not([aria-label*="new tab" i])'),
        externalButton: (row) => row?.querySelector('button[aria-label*="new tab" i]'),
        enter: (props) => act(async () => { input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...props })); }),
        down: () => act(async () => { input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); }),
        ask: () => [...doc.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.includes('Ask the assistant')),
        assistant: () => { const { assistantOpen, assistantPrefill, assistantPrefillSends } = w.__gate.useStore.getState(); return { open: assistantOpen, prefill: assistantPrefill, sends: assistantPrefillSends }; },
        close: () => w.close(),
    };
}
const answer = (resources, nodes = [], documents = []) => ({ projects: [], nodes, resources, documents });

// ---------------------------------------------------------------------------
section('a resource result: the main action is in-app only');
{
    const s = await open(answer([resource()]));
    const row = s.rowOf('Khan Academy');
    check('the result is listed', !!row);
    await s.act(async () => { s.mainButton(row).click(); });
    check('clicking the row opens the topic in the app', s.where() === '/project/1/tree/5', s.where());
    check('…names the link for the topic to show', s.target()?.kind === 'resource' && s.target().id === 9, JSON.stringify(s.target()));
    check('…and opens no external tab', s.opened.length === 0, JSON.stringify(s.opened));
    s.close();
}
{
    const s = await open(answer([resource()]));
    await s.enter();
    check('Enter on the selected resource opens the topic in the app', s.where() === '/project/1/tree/5', s.where());
    check('…and opens no external tab', s.opened.length === 0, JSON.stringify(s.opened));
    s.close();
}

section('inside a course the whole library is searched, the course first');
{
    const there = { ...node, nodeId: 8, projectId: 2, projectName: 'Analysis', title: 'Limits of sequences', score: 1 };
    const file = { type: 'document', documentId: 4, projectId: 2, projectName: 'Analysis', nodeId: null, title: 'Limits.pdf', matchField: 'title', snippet: '', matchRanges: [], score: 0.9 };
    const inCourse = { view: 'workspace', currentProjectId: 1 };
    const s = await open(answer([], [node, there], [file]), { state: inCourse });
    check('the library is asked with the course named, not narrowed to it', s.asked.at(-1)?.near === 1 && !('projectId' in s.asked.at(-1)), JSON.stringify(s.asked));
    check('this course\'s matches stand first, the others\' after, each under its heading',
        s.groups().join(' | ') === 'Topics in this course > Limits at infinity | Topics in other courses > Limits of sequences | Documents in other courses > Limits.pdf', s.groups().join(' | '));
    check('another course\'s result names its course', s.rowOf('Limits of sequences').textContent.includes('Analysis'));
    check('the count says how many stand in other courses', s.doc.body.textContent.includes('3 results · 2 in other courses'));
    await s.act(async () => { s.mainButton(s.rowOf('Limits.pdf')).click(); });
    const t = s.target();
    check('a file opens on its course\'s files, with the searched words', s.where() === '/project/2/vault' && t?.kind === 'document' && t.id === 4 && t.words === 'lim', `${s.where()} ${JSON.stringify(t)}`);
    s.close();
    const missed = await open(answer([], [{ ...node, fuzzy: true }, there]), { state: inCourse });
    check('a near-miss here does not stand over a real match elsewhere', missed.groups()[0]?.startsWith('Topics in other courses'), missed.groups().join(' | '));
    missed.close();
    const mixed = await open(answer([], [node, { ...node, nodeId: 9, title: 'Limbs', fuzzy: true }, there]), { state: inCourse });
    check('… nor beside a real match here', mixed.groups().join(' | ') === 'Topics in this course > Limits at infinity | Topics in other courses > Limits of sequences | Topics in this course > Limbs', mixed.groups().join(' | '));
    mixed.close();
    const named = await open({ ...answer([], [{ ...node, matchField: 'description', score: 0.5 }, there]), projects: [{ type: 'project', projectId: 3, title: 'Limits', matchField: 'name', snippet: '', matchRanges: [], score: 2 }] }, { state: inCourse });
    check('a course named by the words stands over a weaker match in this course', named.groups().map(g => g.split(' > ')[0]).join(' | ') === 'Courses | Topics in this course | Topics in other courses', named.groups().join(' | '));
    named.close();
    const noted = await open(answer([], [{ ...node, matchField: 'description', score: 1.6 }]), { state: { ...inCourse, nodes: [{ id: 7, project_id: 1, title: 'My limits', is_note: 1 }] } });
    check('a note of this course stays among the library\'s topics, by its score', noted.groups()[0]?.startsWith('Topics in this course > My limits') && !!noted.rowOf('Limits at infinity'), noted.groups().join(' | '));
    noted.close();
    // Settings lies over the course loaded last, which is not on screen.
    const away = await open(answer([], [node, there]), { state: { view: 'settings', currentProjectId: 1 } });
    check('outside a course there is one list and no course is put first', !away.asked.at(-1)?.near && away.groups()[0]?.startsWith('Topics >'), away.groups().join(' | '));
    away.close();
}

section('the link has its own labelled button');
{
    const s = await open(answer([resource()]));
    const row = s.rowOf('Khan Academy');
    const ext = s.externalButton(row);
    check('the row carries a button named for opening the link in a new tab', !!ext, row?.innerHTML.slice(0, 200));
    check('its name says which link', !!ext && ext.getAttribute('aria-label').includes('Khan Academy: limits'), ext?.getAttribute('aria-label'));
    check('it is a sibling of the main button, never nested inside it', !!ext && !ext.closest('button:not([aria-label*="new tab" i])'));
    if (ext) await s.act(async () => { ext.click(); });
    check('pressing it opens the URL once, in a new tab, without opener or referrer',
        s.opened.length === 1 && s.opened[0][0] === 'https://example.org/limits' && s.opened[0][1] === '_blank'
        && /noopener/.test(s.opened[0][2]) && /noreferrer/.test(s.opened[0][2]), JSON.stringify(s.opened));
    check('…and does nothing else: the app stays where it was', s.where() === '/start', s.where());
    check('…with the search still open for the next result', s.searchOpen());
    s.close();
}
{
    const s = await open(answer([resource({ url: '' })], [node]));
    check('a resource with no URL has no external button', !s.externalButton(s.rowOf('Khan Academy')));
    check('a topic result has none either', !s.externalButton(s.rowOf('Limits at infinity')));
    s.close();
}

section('a link the app would not render anywhere else gets no button');
{
    const s = await open(answer([resource({ url: 'javascript:alert(1)' })]));
    const row = s.rowOf('Khan Academy');
    check('a javascript: address has no open-link button', !!row && !s.externalButton(row), row?.innerHTML.slice(0, 200));
    if (row) await s.act(async () => { s.mainButton(row).click(); });
    check('…and nothing in the row opens it', s.opened.length === 0, JSON.stringify(s.opened));
    s.close();
}
{
    const s = await open(answer([resource({ url: 'https://user:pw@example.org/x' })]));
    check('nor does an address carrying a user name and password', !s.externalButton(s.rowOf('Khan Academy')));
    s.close();
}

section('the highlight marks the text the match was found in');
{
    // The server measures matchRanges in the snippet when there is one
    // (server/search.js), so the title must not borrow them.
    const described = { ...node, nodeId: 7, title: 'Sequences and series', matchField: 'description',
        snippet: 'Where limits of partial sums decide', matchRanges: [{ start: 6, end: 9 }] };
    const s = await open(answer([], [described]));
    const row = s.rowOf('Sequences and series');
    const [titleLine, snippetLine] = row ? [...row.querySelectorAll('p')] : [];
    check('a match in the description marks nothing in the title', !!titleLine && titleLine.querySelectorAll('mark').length === 0, titleLine?.innerHTML);
    check('…and marks the matched word in the snippet',
        !!snippetLine && [...snippetLine.querySelectorAll('mark')].map(m => m.textContent).join('|') === 'lim', snippetLine?.innerHTML);
    s.close();
}
{
    const titled = { ...node, matchRanges: [{ start: 0, end: 3 }] };
    const s = await open(answer([], [titled]));
    const titleLine = s.rowOf('Limits at infinity')?.querySelector('p');
    check('a match in the title (no snippet) still marks the title',
        !!titleLine && [...titleLine.querySelectorAll('mark')].map(m => m.textContent).join('|') === 'Lim', titleLine?.innerHTML);
    s.close();
}

section('keyboard selection stays in sync with the row you are on');
{
    const s = await open(answer([resource()], [node]));
    const selected = () => s.rows().find(r => r.getAttribute('data-selected') === 'true');
    const first = s.rows()[0];
    check('the first row starts selected', selected() === first);
    const ext = s.externalButton(s.rowOf('Khan Academy'));
    if (ext) await s.act(async () => { ext.focus(); });
    check('focusing a row\'s link button selects that row', !!ext && selected() === s.rowOf('Khan Academy'));
    await s.down();
    await s.enter();
    check('Enter after ArrowDown still opens the row the highlight is on', s.where().startsWith('/project/1/tree/'), s.where());
    check('…and never an external tab', s.opened.length === 0, JSON.stringify(s.opened));
    s.close();
}

section('a search that finds nothing offers the sentence to the assistant');
{
    const typed = '  where do I turn off sounds ';
    for (const [how, press] of [
        ['the button', (s) => s.act(async () => { s.ask()?.click(); })],
        ['Enter in the box', (s) => s.enter()],
    ]) {
        const s = await open(answer([]), { typed });
        check(`${how}: the offer is drawn`, !!s.ask());
        await press(s);
        const a = s.assistant();
        check('…the assistant opens and is asked the typed words', a.open && a.prefill === typed.trim() && a.sends, JSON.stringify(a));
        check('…and the search closes, with focus back on its button first', !s.searchOpen() && s.focusWasBack());
        s.close();
    }
}
{
    // Enter does something only when the offer is on screen.
    for (const [when, results, typed, state] of [
        ['while the library has not answered', () => new Promise(() => { }), 'lim'],
        ['when the search failed', () => { throw new Error('gate: no answer'); }, 'lim'],
        ['when there are results', answer([resource()]), 'lim'],
        ['with one letter typed', answer([]), 'l'],
        // The assistant is put away until the exam ends; Ctrl+K still opens search.
        ['during a mock exam', answer([]), 'lim', { examFocus: true }],
    ]) {
        const s = await open(results, { typed, state });
        const drawn = !!s.ask();
        await s.enter();
        check(`no offer ${when}`, !drawn && !s.assistant().open, JSON.stringify(s.assistant()));
        s.close();
    }
    // Ctrl+K opens search over a surface that covers the page; the assistant
    // would open behind it, out of reach. Over the assistant itself it is fine.
    for (const [over, html, offered] of [
        ['a review session', '<div data-owns-keyboard=""></div>', false],
        ['another dialog', '<div role="dialog" aria-modal="true"></div>', false],
        ['the assistant', '<div data-assistant-overlay="" role="dialog" aria-modal="true"></div>', true],
    ]) {
        const s = await open(answer([]), { typed: 'lim', under: html });
        const drawn = !!s.ask();
        await s.enter();
        check(`${offered ? 'an' : 'no'} offer over ${over}`, drawn === offered && s.assistant().open === offered, `${drawn} ${JSON.stringify(s.assistant())}`);
        s.close();
    }
    {
        // Safari ends the composition before the Enter that confirmed it.
        const s = await open(answer([]), { typed: 'lim' });
        await s.enter({ keyCode: 229 });
        check('the Enter that confirms an IME conversion asks nothing', !!s.ask() && !s.assistant().open, JSON.stringify(s.assistant()));
        s.close();
    }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
