// tools/projects-library-gates.mjs — a big library on the Projects page.
//
// Run:  node tools/projects-library-gates.mjs                (the working tree)
//       node tools/projects-library-gates.mjs --base <rev>   (the page and its card files as they
//                                                           are at <rev>, e.g. origin/main before
//                                                           the one grid, to watch the cases fail)
//
// WHY. With 20 courses and 40 short ones, the page listed everything in one
// column: the active ones, then every finished and archived course below them,
// dimmed, so what was being studied sat among what was done, and a finished
// course was found by scrolling. The page now has three views of one library:
//   - Active: every course being studied, on one grid of the same card,
//     whatever its shape: a course with no phases, one in phases, one made from
//     a link while its topics are written or after that failed; nothing
//     finished or archived. A strip of its own for the courses with no phases
//     drew a second kind of course from the same tree, and a course left it the
//     moment it grew a phase;
//   - Finished and Archived: every course, newest first, one press away, with
//     their counts always on the switch so a course that left Active is never
//     "gone"; the view is in the address (`?show=finished|archived`);
//   - no find field of its own: the top bar's search finds a course in any view.
// The card says what the course holds ("2 / 5 topics"), how far along it is and
// its one action; its source is one press away in its menu; it carries the
// writing and failed states itself. The courses behind schedule are named once,
// in one line above the cards, never by a pill on each; the order changes in a
// Reorder mode, never by a handle on every card. The page's column
// is as wide as its cards and centred, so a library of one or two courses is
// not a card pinned to the left with an empty half beside it.
//
// The REAL ProjectsGrid, ProjectCard, RecordCard and store are bundled into
// jsdom inside a MemoryRouter; `fetch` answers the library from a fixture (and
// the old short-course list as the server before the one grid answered it, so
// a base build is judged fairly) and leaves every other request pending.
// Deterministic: no model, no network, no database, no clock (dates are fixed
// strings).
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const BASE = process.argv.includes('--base') ? process.argv[process.argv.indexOf('--base') + 1] : null;

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n--- ${s} ---`);

// --base: the page and its cards as they are at <rev>. A file the base has and
// the working tree no longer has (the old strip) is read from the base too.
// The client's api.ts too: the base page fetched the strip through a call this tree no longer has.
const PAGE_FILES = /[\\/]src[\\/](api|components[\\/](ProjectsGrid|ProjectCard|shortCourses[\\/](ShortCourses|shortCourseTypes)|projects[\\/](RecordCard|CompactCard|madeFrom)))\.tsx?$/;
const showAt = (rel) => execFileSync('git', ['show', `${BASE}:${rel}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const baseFiles = {
    name: 'base-files',
    setup(build) {
        if (!BASE) return;
        build.onResolve({ filter: /^\.\.?\// }, (args) => {
            const abs = resolve(args.resolveDir, args.path);
            if (['.tsx', '.ts'].some(ext => existsSync(abs + ext)) || existsSync(abs)) return undefined;
            for (const ext of ['.tsx', '.ts']) {
                const rel = (abs + ext).slice(root.length + 1).replace(/\\/g, '/');
                try { showAt(rel); return { path: abs + ext }; } catch { /* not at the base either */ }
            }
            return undefined;
        });
        build.onLoad({ filter: PAGE_FILES }, (args) => {
            const rel = args.path.slice(root.length + 1).replace(/\\/g, '/');
            // A card file the base does not have yet is the page's own concern: the working copy.
            try {
                return { contents: showAt(rel), loader: rel.endsWith('.tsx') ? 'tsx' : 'ts' };
            } catch { return undefined; }
        });
    },
};
const bundle = (await esbuild.build({
    stdin: {
        contents: `
            import { useStore } from './src/store';
            import ProjectsGrid from './src/components/ProjectsGrid';
            import { createElement as h, act } from 'react';
            import { createRoot } from 'react-dom/client';
            import { MemoryRouter, useLocation } from 'react-router-dom';
            function Where() { const l = useLocation(); window.__where = l.pathname + l.search; return null; }
            const mount = (el, path) => {
                const r = createRoot(el);
                act(() => r.render(h(MemoryRouter, { initialEntries: [path] }, h(ProjectsGrid), h(Where))));
                return r;
            };
            window.__gate = { useStore, mount, act };`,
        resolveDir: root, loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    loader: { '.css': 'empty', '.svg': 'dataurl' },
    plugins: [baseFiles],
})).outputFiles[0].text;

// ---- the fixture -------------------------------------------------------------
// Courses in phases and courses with no phases, some made from a source
// (`made_from`), in every status, as GET /api/projects answers them. Dates are
// fixed strings, so the order asserted below never depends on today.
const P = (id, name, extra = {}) => ({
    id, name, color: '#8B5CF6', icon: 'book', status: 'active', position: id,
    topic_count: 6, completed_topic_count: 2, node_count: 6, phase_count: 3, progress: 0.3, card_count: 0,
    creation_state: null, last_done_at: null, updated_at: '2026-10-01T10:00:00.000Z', ...extra,
});
// A course with no phases, made from a source.
const made = (from, extra = {}) => ({ made_from: JSON.stringify(from), topic_count: 3, node_count: 3, phase_count: 0, ...extra });
const LIB = [
    // Courses in phases.
    P(1, 'Organic chemistry', { start_date: '2026-11-16', deadline: '2027-01-11' }),
    P(2, 'Linear algebra'),
    P(3, 'Dutch grammar'),
    P(4, 'World history', { status: 'completed', completed_topic_count: 6, last_done_at: '2026-09-01T09:00:00.000Z' }),
    P(5, 'Calculus one', { status: 'completed', completed_topic_count: 6, last_done_at: '2026-10-15T09:00:00.000Z' }),
    P(6, 'Old Spanish', { status: 'archived', updated_at: '2026-08-01T09:00:00.000Z' }),
    // Courses with no phases, made from a source.
    P(11, 'Bread baking', made({ kind: 'page', host: 'example.org', url: 'https://example.org/bread' }, { completed_topic_count: 0 })),
    P(12, 'Puppy training', made({ kind: 'video', host: 'youtube.com', url: 'https://www.youtube.com/watch?v=pup', sources: 3 }, { completed_topic_count: 1, last_done_at: '2026-10-01T09:00:00.000Z' })),
    P(13, 'Tide pools', made({ kind: 'pdf', file: 'tides.pdf' }, { completed_topic_count: 1, last_done_at: '2026-10-20T09:00:00.000Z' })),
    P(14, 'Volcanoes', made({ kind: 'page', host: 'example.org', url: 'https://example.org/volcanoes' }, { topic_count: 0, node_count: 0, completed_topic_count: 0, ai_generating: 1, creation_state: 'building' })),
    P(15, 'Sailing knots', made({ kind: 'topic', title: 'Sailing knots' }, { completed_topic_count: 3, last_done_at: '2026-10-25T09:00:00.000Z' })),
    P(18, 'Coral reefs', made({ kind: 'page', host: 'example.org', url: 'https://example.org/coral' }, { topic_count: 0, node_count: 0, completed_topic_count: 0, creation_state: 'failed' })),
    P(16, 'Café roasting', made({ kind: 'page', host: 'example.org' }, { status: 'completed', completed_topic_count: 3, last_done_at: '2026-10-30T09:00:00.000Z' })),
    // Its source has no name to show (an older import of one).
    P(17, 'Chess openings', made({ kind: 'video' }, { status: 'archived', updated_at: '2026-10-02T09:00:00.000Z' })),
    // A course with no phases made by hand.
    P(19, 'Knife skills', { phase_count: 0, topic_count: 5, completed_topic_count: 2 }),
];
// As the server before the one grid answered GET /api/short-courses: the
// unarchived courses made from a source that are still one level.
const STATE = { 11: 'ready', 12: 'studying', 13: 'studying', 14: 'building', 15: 'finished', 16: 'finished', 17: 'ready', 18: 'failed' };
const rowOf = (p) => {
    const from = JSON.parse(p.made_from);
    return {
        id: p.id, name: p.name, icon: p.icon, color: p.color, kind: from.kind,
        from: from.kind === 'topic' ? null : (from.host ?? from.file ?? null), url: from.url ?? null, minutes: null,
        more: from.sources > 1 ? from.sources - 1 : 0, topics: p.topic_count, done: p.completed_topic_count, state: STATE[p.id], taskId: null,
    };
};

const settle = async (act) => { await act(async () => { for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r)); }); };

/**
 * Mount the page on `path` over `lib`; returns what a case reads and presses.
 * `phone` is a window under 640px, and says whether the three views fit one
 * line beside a plus and beside "New" (jsdom lays nothing out). `failed`: the
 * page opens on a list that did not come.
 */
async function page(path, lib = LIB, overview = [], phone = null) {
    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    w.matchMedia = (q) => ({ matches: !!phone && /not all and \(min-width: 640px\)/.test(q), media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
    w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
    w.IntersectionObserver = class { observe() { } unobserve() { } disconnect() { } };
    if (phone) {
        Object.defineProperty(w.HTMLElement.prototype, 'clientWidth', { get() { return 300; } });
        Object.defineProperty(w.HTMLElement.prototype, 'scrollWidth', { get() { return this.matches('[data-word]') && !(this.textContent.endsWith('New') ? phone.newFits ?? phone.viewsFit : phone.viewsFit) ? 400 : 300; } });
    }
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    const json = (body) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));
    let current = lib;
    const asked = [], saved = [];
    w.fetch = (url, init = {}) => {
        const u = String(url);
        if (init.method === 'PUT') saved.push([u.replace(/^https?:\/\/[^/]+/, ''), JSON.parse(init.body)]);
        asked.push(`${(init.method || 'GET').toUpperCase()} ${u.replace(/^https?:\/\/[^/]+/, '')}`);
        if (/\/api\/projects(\?|$)/.test(u)) return json(current);
        if (/\/api\/short-courses(\?|$)/.test(u)) return json({ courses: current.filter(p => p.made_from && !p.phase_count && p.status !== 'archived').map(rowOf) });
        if (/\/api\/short-courses\/\d+\/retry$/.test(u)) return json({ projectId: Number(u.match(/(\d+)\/retry$/)[1]), taskId: 't1' });
        if (/\/api\/schedule\/overview$/.test(u)) return json({ projects: overview });
        if (/\/api\/projects\/\d+\/nodes$/.test(u)) return json([]);
        return new Promise(() => { });
    };
    w.eval(bundle);
    const { useStore, mount, act } = w.__gate;
    useStore.setState({ projects: lib, _navigate: () => { }, ...(phone?.failed ? { projectsLoaded: false, projectsLoadError: new Error('no answer') } : {}) });
    const el = w.document.getElementById('root');
    let r;
    await act(async () => { r = mount(el, path); });
    await settle(act);
    const text = () => el.textContent ?? '';
    const radios = () => [...el.querySelectorAll('[role="radio"]')];
    const radio = (word) => radios().find(b => b.textContent.trim().startsWith(word));
    const find = () => el.querySelector('input[role="searchbox"], input[type="search"]');
    const fill = async (input, value) => {
        const set = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set;
        await act(async () => { set.call(input, value); input.dispatchEvent(new w.Event('input', { bubbles: true })); });
        await settle(act);
    };
    const grid = () => el.querySelector('[data-card-grid]');
    /** The card of course `name` on the one grid of Active, or null. */
    const card = (name) => [...(grid()?.children ?? [])].find(c => c.querySelector(`button[aria-label="Open ${name}"]`)) ?? null;
    const press = async (node) => { await act(async () => { node.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(act); };
    return {
        text, radios, radio, find, fill, el, grid, card, press, asked, saved, doc: w.document, where: () => w.__where, store: () => useStore.getState(),
        /** The library changes under the page (a course deleted, moved, finished). */
        setLib: async (next) => { current = next; await act(async () => { useStore.setState({ projects: next }); }); await settle(act); },
        /** The list comes back from the server: what is on screen is then known. */
        load: async () => { await act(async () => { await useStore.getState().loadProjects(); }); await settle(act); },
        setTasks: async (tasks) => { await act(async () => { useStore.setState({ aiTasks: tasks }); }); await settle(act); },
        setLoaded: async (yes) => { await act(async () => { useStore.setState({ projectsLoaded: yes }); }); },
        /** Names from `names` on screen, in the order they are drawn. */
        order: (names) => names.filter(n => text().includes(n)).sort((a, b) => text().indexOf(a) - text().indexOf(b)),
        count: (word) => Number((radio(word)?.textContent ?? '').replace(/\D+/g, '') || NaN),
        column: () => el.querySelector('[data-page-column]')?.style.maxWidth ?? '',
        /** The canvas veil's half-width (`--lane`), set beside the column's. */
        lane: () => el.querySelector('[data-page-canvas]')?.style.getPropertyValue('--lane') ?? '',
        type: (value) => fill(find(), value),
        close: () => { act(() => r.unmount()); w.close(); },
    };
}

const NAMES = LIB.map(p => p.name);
// Active, in the learner's own order (`position`, the fixture's order).
const ACTIVE = ['Organic chemistry', 'Linear algebra', 'Dutch grammar', 'Bread baking', 'Puppy training', 'Tide pools', 'Volcanoes', 'Sailing knots', 'Coral reefs', 'Knife skills'];
const FINISHED = ['Café roasting', 'Calculus one', 'World history'];
const ARCHIVED = ['Chess openings', 'Old Spanish'];
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// ---- 1. Active holds what is being studied ------------------------------------
section('Active: every course being studied on one grid of the same card');
{
    const pg = await page('/projects');
    const shown = pg.order(NAMES);
    check('every active course is on Active, with phases or without', ACTIVE.every(n => shown.includes(n)), shown.join(', '));
    check('no finished course is on Active', !FINISHED.some(n => shown.includes(n)), shown.join(', '));
    check('no archived course is on Active', !ARCHIVED.some(n => shown.includes(n)), shown.join(', '));
    const onGrid = ACTIVE.filter(n => pg.card(n));
    check('every active course is a card on the one grid: none on a strip of its own', same(onGrid, ACTIVE), `on the grid: ${onGrid.join(', ')}`);
    check('…and the grid holds nothing else', pg.grid()?.children.length === ACTIVE.length, String(pg.grid()?.children.length));
    // A screen reader moves card to card by heading, and the axe scan waits on `[data-card-grid] h3`.
    const heads = [...(pg.grid()?.querySelectorAll('h3') ?? [])];
    check('each card names its course in a heading under the page\'s h2',
        heads.length === ACTIVE.length && ACTIVE.every(n => pg.card(n)?.querySelector('h3 button')?.textContent.trim() === n)
            && !!pg.el.querySelector('h2'),
        heads.map(h => h.textContent.trim()).join(' | ') || 'no h3 on the grid');
    check('no "Short courses" heading, no second heading over the grid', !/Short courses/.test(pg.text()) && !/Courses ·/.test(pg.text()), pg.text().slice(0, 200));
    check('every course in the learner\'s own order', same(shown, ACTIVE), shown.join(' · '));
    // A one-line name beside the mark put the counts a line higher than a
    // two-line name did, so a row's counts and names sat at two heights. The
    // first line holds only the mark, the name and the menu, two names high;
    // the counts sit in the footer over the bar they explain.
    const heads2 = ACTIVE.map(n => pg.card(n)?.querySelector('[data-card-head]'));
    check('every card\'s first line is the mark, the name and the menu, two name lines high',
        heads2.every(h => h && h.children.length === 3 && h.querySelector('h3') && /(^|\s)min-h-11(\s|$)/.test(h.className) && !h.querySelector('[data-row="counts"], [data-row="state"]')),
        heads2.map(h => h ? `${h.children.length}:${h.className}` : 'none').join(' | '));
    // Volcanoes and Coral reefs are being written or failed: their footer says that instead.
    const written = ACTIVE.filter(n => !pg.card(n)?.querySelector('[data-row="state"]'));
    check('…and its counts sit in the footer with the bar and the percent',
        written.length === ACTIVE.length - 2 && written.every(n => { const f = pg.card(n)?.querySelector('.mt-auto'); return !!f?.querySelector('[data-row="counts"]') && !!f.querySelector('[data-row="percent"]'); }),
        written.filter(n => !pg.card(n)?.querySelector('.mt-auto [data-row="counts"]')).join(', ') || `${written.length} written`);
    check('…and a course being written or failed says so in its footer too',
        ACTIVE.filter(n => !written.includes(n)).every(n => !!pg.card(n)?.querySelector('.mt-auto [data-row="state"]')), 'a state line outside the footer');
    check(`a grid of ${ACTIVE.length} courses is not "few": its cards stay short`, pg.grid()?.hasAttribute('data-few') === false, String(pg.grid()?.getAttribute('data-few')));
    check('the page never asks for a list of short courses', !pg.asked.some(a => /\/api\/short-courses(\?|$)/.test(a)), pg.asked.join(' | '));
    check('the switch says how many are in each view',
        pg.count('Active') === ACTIVE.length && pg.count('Finished') === 3 && pg.count('Archived') === 2,
        pg.radios().map(b => b.textContent.trim()).join(' | ') || 'no switch');
    check('Active is the chosen view at /projects',
        pg.radio('Active')?.getAttribute('aria-checked') === 'true');
    pg.close();
}

// ---- 1b. what each card says ---------------------------------------------------
section('the card says what the course holds, how far along, and its one action');
{
    const pg = await page('/projects');
    const say = (name) => pg.card(name)?.textContent ?? '';
    check('a course in phases: its topics', /2 \/ 6 topics/.test(say('Organic chemistry')), say('Organic chemistry'));
    check('a course with no phases: its topics', /0 \/ 3 topics/.test(say('Bread baking')), say('Bread baking'));
    check('…made by hand too', /2 \/ 5 topics/.test(say('Knife skills')), say('Knife skills'));
    check('no card counts "items"', !ACTIVE.some(n => /\bitems?\b/.test(say(n))), ACTIVE.map(say).find(t => /\bitems?\b/.test(t)) ?? '');
    // Its title, its menu and ONE action: the dates, the pace, a drag handle
    // and a source line made a card half a phone tall.
    const controls = (name) => [...(pg.card(name)?.querySelectorAll('button, a[href]') ?? [])]
        .filter(b => b.getAttribute('data-row') !== 'title' && b.getAttribute('aria-haspopup') !== 'menu')
        .map(b => b.textContent.trim());
    check('a written course\'s card has one action besides its title and menu: Study',
        ['Organic chemistry', 'Bread baking', 'Knife skills'].every(n => same(controls(n), ['Study'])),
        ['Organic chemistry', 'Bread baking', 'Knife skills'].map(n => `${n}: ${controls(n).join(', ')}`).join(' | '));
    // A fill in each course's colour on every card made a grid of loud hues
    // that said nothing; the colour is the icon tile and the bar.
    const study = pg.card('Organic chemistry')?.querySelector('button[title="Study Organic chemistry"]');
    check('…an outlined Study, not a fill in the course colour', !!study && !study.classList.contains('bg-accent') && study.classList.contains('border'),
        study?.className ?? 'no Study');
    check('…and a course that has dates shows neither them nor a pace on its card',
        !/2026|2027|pace|behind/i.test(say('Organic chemistry')), say('Organic chemistry'));
    const menuOf = async (name) => {
        const btn = pg.card(name)?.querySelector('button[aria-haspopup="menu"]');
        if (!btn) return [];
        await pg.press(btn);
        // Every item that says it, link or not: what it opens (none = '').
        const links = [...pg.doc.querySelectorAll('[role="menuitem"]')].filter(a => /Open the source/.test(a.textContent)).map(a => a.getAttribute('href') ?? '');
        await pg.press(btn);
        return links;
    };
    const breadLinks = await menuOf('Bread baking');
    check('its menu opens the source', breadLinks.length === 1 && breadLinks[0] === 'https://example.org/bread', breadLinks.join(' | ') || 'no "Open the source"');
    const fileLinks = await menuOf('Tide pools');
    check('…and has no such item when there is no address to open', fileLinks.length === 0, fileLinks.join(' | '));
    pg.close();
}

section('a course that stopped before its first topic says so, and offers to go on');
{
    const stopped = P(30, 'Suspension bridges', { phase_count: 0, node_count: 0, topic_count: 0, completed_topic_count: 0, progress: 0, creation_finished: 0, ai_generating: 0 });
    const buttonsOf = (pg, name) => [...(pg.card(name)?.querySelectorAll('button') ?? [])].map(b => b.textContent.trim()).filter(Boolean);
    let pg = await page('/projects', [stopped]);
    check('it says its topics are missing, not "0 / 0 topics"', /could not be written/.test(pg.card(stopped.name)?.textContent ?? '') && !/0 \/ 0/.test(pg.card(stopped.name)?.textContent ?? ''), pg.card(stopped.name)?.textContent);
    check('…and offers Try again, never Study', buttonsOf(pg, stopped.name).includes('Try again') && !buttonsOf(pg, stopped.name).includes('Study'), buttonsOf(pg, stopped.name).join(', '));
    // The newest run of the course says why, and whether trying again can help.
    const run = (id, createdAt, httpStatus) => ({ id, kind: 'create_project', label: stopped.name, projectId: stopped.id, projectName: stopped.name, projectColor: '#8B5CF6', nodeId: null, status: 'error', createdAt, startedAt: null, finishedAt: createdAt, progress: { percent: 0, content: 0, thinking: 0, phase: '', message: '' }, error: 'x', failure: { kind: 'create_project', label: stopped.name, projectId: stopped.id, at: createdAt, message: 'x', httpStatus, causes: [] } });
    await pg.setTasks([run('a', '2026-10-01T10:00:00.000Z', 401), run('b', '2026-10-01T11:00:00.000Z', 500)]);
    check('…and keeps Try again when the newest run failed by chance', buttonsOf(pg, stopped.name).includes('Try again') && !buttonsOf(pg, stopped.name).includes('See why'), buttonsOf(pg, stopped.name).join(', '));
    await pg.setTasks([run('a', '2026-10-01T10:00:00.000Z', 500), run('b', '2026-10-01T11:00:00.000Z', 401)]);
    check('a cause to put right first is one press away, in place of a try that must fail', buttonsOf(pg, stopped.name).includes('See why') && !buttonsOf(pg, stopped.name).includes('Try again'), buttonsOf(pg, stopped.name).join(', '));
    await pg.press([...pg.card(stopped.name).querySelectorAll('button')].find(b => b.textContent.trim() === 'See why'));
    const said = pg.doc.querySelector('[role="dialog"]');
    const ways = [...(said?.querySelectorAll('button') ?? [])].map(b => b.textContent.trim());
    check('…and says it with the AI settings and Try again', /didn't accept your key/.test(said?.querySelector('[data-failure-reason]')?.textContent ?? '') && ways.includes('Open AI settings') && ways.includes('Try again'), ways.join(', ') || 'no dialog');
    pg.close();
    pg = await page('/projects', [{ ...stopped, ai_generating: 1 }]);
    check('one still being written is no failure', !/could not be written/.test(pg.card(stopped.name)?.textContent ?? 'could not be written'), pg.card(stopped.name)?.textContent);
    pg.close();
}

// ---- 1b'. behind schedule, said once; the order, changed in its own mode ---------
section('the courses behind schedule are named once, above the cards');
{
    const V = (band, deadline) => ({
        unit: 'topics', band, early: false, open: 4, deadline, daysLeft: 30, needed: 2, recent: 1, best: 1, bestStretch: null,
        fits: 2, weeksOfData: 4, quietWeeks: 0, ranges: { recent: null, best: null }, owner: 'learner', fixed: false, offers: [],
    });
    const R = (p, extra) => ({
        id: p.id, name: p.name, color: p.color, icon: p.icon, position: p.position, status: 'active',
        start_date: p.start_date, deadline: p.deadline, study_days: '[1,2,3,4,5]',
        openLeaves: 4, totalLeaves: 6, scheduledLeaves: 6, firstScheduledStart: p.start_date, lastScheduledEnd: p.deadline,
        cardCount: 0, seenCardCount: 0, teaches: true, verdict: V('on_track', p.deadline), ...extra,
    });
    const dated = (name, start_date, deadline) => ({ ...LIB.find(p => p.name === name), start_date, deadline });
    const lib = LIB.map(p => ({
        'Linear algebra': dated('Linear algebra', '2026-11-01', '2027-02-01'),
        'Dutch grammar': dated('Dutch grammar', '2026-11-01', '2027-02-01'),
        'Knife skills': dated('Knife skills', '2026-11-01', '2027-02-01'),
        'Bread baking': dated('Bread baking', '2026-11-01', '2027-02-01'),
        'Puppy training': dated('Puppy training', '2026-11-01', '2027-02-01'),
    })[p.name] ?? p);
    const by = (name) => lib.find(p => p.name === name);
    const overview = [
        // Under pace for the date it has: named, with its pill.
        R(by('Organic chemistry'), { verdict: V('under_pace', '2027-01-11') }),
        // On pace, but topics planned past its date: named, with the fix.
        R(by('Linear algebra'), { lastScheduledEnd: '2027-03-01' }),
        // On pace, every topic inside its dates: not named.
        R(by('Dutch grammar')),
        // Topics outside its dates, but none left open: history, not named.
        R(by('Knife skills'), { openLeaves: 0, lastScheduledEnd: '2027-03-01' }),
        // A verdict for a date it no longer has: stale, not named.
        R(by('Bread baking'), { verdict: V('out_of_reach', '2026-12-01') }),
        // On pace, topics planned before its start but none past its date: early, not behind.
        R(by('Puppy training'), { firstScheduledStart: '2026-10-01' }),
    ];
    const pg = await page('/projects', lib, overview);
    const line = pg.el.querySelector('[data-behind-line]');
    check('one line says how many are behind', /^2 courses are behind schedule/.test(line?.querySelector('summary')?.textContent?.trim() ?? ''), line?.textContent?.slice(0, 200) ?? 'no line');
    const rows = [...(line?.querySelectorAll('[data-row="behind"]') ?? [])];
    const named = rows.map(r => r.textContent);
    check('it names the course under pace and the one with topics outside its dates, and no other',
        rows.length === 2 && /Organic chemistry/.test(named[0]) && /Linear algebra/.test(named[1]), named.join(' | '));
    check('…the one under pace with its pill', /Behind schedule/.test(named[0]), named[0] ?? '');
    // The label replaces the button's content, so the pill and its sentence must be its description.
    const described = (rows[0]?.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean)
        .map(id => pg.doc.getElementById(id)?.textContent ?? '').join(' ');
    check('…and a screen reader hears that pill and its sentence, not only the name',
        /Behind schedule/.test(described) && described.length > 'Behind schedule'.length + 10, described || 'no description');
    // The list's job is to name them: cut to one line on a phone, every long name lost its end.
    check('…each name may wrap to two lines rather than being cut to one', rows.length > 0 && rows.every(r => !r.querySelector('.truncate') && r.querySelector('.line-clamp-2')),
        rows.map(r => r.querySelector('[title]')?.className ?? 'no name').join(' | '));
    check('no card carries a pace or a warning of its own', !ACTIVE.some(n => /Under pace|planned outside|behind/i.test(pg.card(n)?.textContent ?? '')));
    await pg.press(rows[0]);
    check('a name opens that course\'s plan', pg.store().showScheduleModal === true && pg.store().scheduleModalProjectId === 1,
        `${pg.store().showScheduleModal} ${pg.store().scheduleModalProjectId}`);
    const fix = [...line.querySelectorAll('button')].find(b => /Reschedule topics/.test(b.textContent));
    // The card shows no dates any more, so the sentence names whose they are.
    check('the course with topics outside its dates offers to lay them out again', !!fix && /outside the course's dates/.test(fix.closest('li')?.textContent ?? ''));
    if (fix) await pg.press(fix);
    check('…which writes the course\'s schedule over its own dates', pg.asked.includes('POST /api/projects/2/schedule'), pg.asked.filter(a => /schedule/.test(a)).join(' | '));
    pg.close();

    // Reorder mode is the order and nothing else.
    const mode = await page('/projects', lib, overview);
    const before = !!mode.el.querySelector('[data-behind-line]');
    await mode.press(mode.el.querySelector('button[data-reorder-toggle]'));
    check('in Reorder mode the line steps aside', before && !mode.el.querySelector('[data-behind-line]'), `before ${before}`);
    await mode.press(mode.el.querySelector('button[data-reorder-toggle]'));
    check('…and Done brings it back', !!mode.el.querySelector('[data-behind-line]'));
    mode.close();

    const quiet = await page('/projects');
    check('with nothing behind there is no line', !quiet.el.querySelector('[data-behind-line]'));
    quiet.close();
}

section('the order changes in Reorder mode, not on the cards');
{
    const pg = await page('/projects');
    check('no card carries a drag handle', !pg.grid()?.querySelector('[data-row="drag-handle"]'));
    const toggle = () => pg.el.querySelector('button[data-reorder-toggle]');
    // It says what it does next; a pressed state on a name that changes reads "Done, pressed".
    check('Active has a Reorder button, a plain button and not a toggle', toggle()?.textContent.trim() === 'Reorder' && !toggle()?.hasAttribute('aria-pressed'),
        toggle()?.outerHTML.slice(0, 120) ?? 'none');
    await pg.press(toggle());
    const list = pg.el.querySelector('[data-reorder-list]');
    const names = [...(list?.querySelectorAll('li') ?? [])].map(li => ACTIVE.find(n => li.textContent.includes(n)));
    check('pressed, the cards become one list in the learner\'s order', !pg.grid() && same(names, ACTIVE), names.join(' · '));
    check('…each with a handle and both arrows', [...(list?.querySelectorAll('li') ?? [])].every(li =>
        li.querySelector('[data-row="drag-handle"]') && li.querySelector('button[aria-label="Move earlier"]') && li.querySelector('button[aria-label="Move later"]')));
    const first = list?.querySelector('li');
    check('…the first cannot move earlier', first?.querySelector('button[aria-label="Move earlier"]')?.disabled === true);
    // The list's divider is each row's top border: a rounded row bends it at
    // every seam, two curves stacked between rows.
    const roundAtRest = [...(list?.querySelectorAll('li') ?? [])].filter(li => li.classList.contains('rounded-xl'));
    check('…rows are square at rest, only the end rows follow the list\'s corners', roundAtRest.length === 0
        && [...(list?.querySelectorAll('li') ?? [])].every(li => li.classList.contains('first:rounded-t-xl') && li.classList.contains('last:rounded-b-xl')),
        roundAtRest.map(li => li.className).join(' | ') || 'end-row classes missing');
    check('…and the button says Done', toggle()?.textContent.trim() === 'Done' && !toggle()?.hasAttribute('aria-pressed'));
    // Ten rows of "Move earlier": each arrow says whose row it moves.
    const firstName = first?.querySelector('bdi')?.textContent;
    const arrowSays = (b) => (b?.getAttribute('aria-describedby') ?? '').split(' ').map(id => pg.doc.getElementById(id)?.textContent ?? '').join(' ');
    check('…each arrow is described by its course\'s name', !!firstName
        && arrowSays(first.querySelector('button[aria-label="Move later"]')) === firstName
        && arrowSays(first.querySelector('button[aria-label="Move earlier"]')) === firstName,
        arrowSays(first?.querySelector('button[aria-label="Move later"]')) || 'no description');
    await pg.press(first.querySelector('button[aria-label="Move later"]'));
    check('Move later writes the new order', pg.asked.some(a => a === 'PUT /api/projects/reorder'), pg.asked.filter(a => /reorder/.test(a)).join(' | ') || 'no write');
    await pg.press(toggle());
    check('Done brings the cards back', !!pg.grid() && !pg.el.querySelector('[data-reorder-list]'));
    await pg.press(pg.radio('Finished'));
    check('Finished has no Reorder: it is in the order courses ended', !toggle());
    pg.close();
    const one = await page('/projects', LIB.map(p => (p.status ?? 'active') === 'active' && p.name !== 'Organic chemistry' ? { ...p, status: 'archived' } : p));
    check('one active course has nothing to reorder: no button', !one.el.querySelector('button[data-reorder-toggle]'));
    one.close();
}

// ---- 1c. a course while its topics are written, and after that failed -------------
section('writing and failed sit on the card itself');
{
    const pg = await page('/projects');
    const volcano = pg.card('Volcanoes');
    check('a course being written says so on its card', /Writing the topics…/.test(volcano?.textContent ?? ''), volcano?.textContent ?? 'not on the grid');
    check('…with no Study and no count',
        !!volcano && !volcano.querySelector('button[title="Study Volcanoes"]') && !/topics? ·|\d+ \/ \d+ topics?/.test(volcano.textContent),
        volcano?.textContent ?? '');
    const coral = pg.card('Coral reefs');
    check('a course whose topics could not be written says so on its card', /Its topics could not be written\./.test(coral?.textContent ?? ''), coral?.textContent ?? 'not on the grid');
    const again = coral && [...coral.querySelectorAll('button')].find(b => /Try again/.test(b.textContent));
    check('…and offers Try again instead of Study', !!again && !coral.querySelector('button[title="Study Coral reefs"]'), coral?.textContent ?? '');
    check('…a Try again that names its course, as Study does', again?.getAttribute('title') === 'Try again: Coral reefs', String(again?.getAttribute('title')));
    check('both states are read out as a status', ['Volcanoes', 'Coral reefs'].every(n => pg.card(n)?.querySelector('[data-row="state"]')?.getAttribute('role') === 'status'));
    // The menu: nothing to complete before the topics exist.
    const menuItems = async (name) => {
        const btn = pg.card(name)?.querySelector('button[aria-haspopup="menu"]');
        if (!btn) return [];
        await pg.press(btn);
        const items = [...pg.doc.querySelectorAll('[role="menuitem"]')].map(i => i.textContent.trim());
        await pg.press(btn);
        return items;
    };
    const volcanoMenu = await menuItems('Volcanoes'), coralMenu = await menuItems('Coral reefs'), breadMenu = await menuItems('Bread baking');
    check('a course with no topics written offers no Mark completed',
        volcanoMenu.length > 0 && coralMenu.length > 0 && ![...volcanoMenu, ...coralMenu].includes('Mark completed'),
        `${volcanoMenu.join(', ')} | ${coralMenu.join(', ')}`);
    check('…a course with its topics lists what manages it, dates right after Edit',
        /^(Open the source, )?Edit, (Set dates|Open plan), Export, (Summary, )?Mark completed, Archive, Delete$/.test(breadMenu.join(', ')), breadMenu.join(', '));
    // Dates live in the plan panel, reached from the menu: the card shows none.
    const plan = /^(Set dates|Open plan)$/;
    check('a written course\'s menu reaches its dates', breadMenu.some(s => plan.test(s)), breadMenu.join(', '));
    check('…a course being written has no dates to set yet', volcanoMenu.length > 0 && !volcanoMenu.some(s => plan.test(s)), volcanoMenu.join(', '));
    const before = pg.asked.length;
    if (again) await pg.press(again);
    const after = pg.asked.slice(before);
    check('Try again asks the server to write it again', after.includes('POST /api/short-courses/18/retry'), after.join(' | ') || 'nothing sent');
    check('…then reads the list again, so the card turns to Writing', after.indexOf('GET /api/projects') > after.indexOf('POST /api/short-courses/18/retry') && after.includes('POST /api/short-courses/18/retry'), after.join(' | '));
    check('a course with its topics keeps Study', !!pg.card('Bread baking')?.querySelector('button[title="Study Bread baking"]'));
    // Rows take their own height: a row of courses still being written is not
    // as tall as the tallest card on the page (a tall empty box on a phone).
    check('the grid does not make every row as tall as the tallest', !!pg.grid() && !/\bauto-rows-fr\b/.test(pg.grid().className), pg.grid()?.className);
    pg.close();
}

// ---- 1d. the page's column follows its cards --------------------------------------
section('the column is as wide as its cards, centred');
{
    const pg = await page('/projects');
    check('three or more courses: the full width, three columns', pg.column() === '72rem', pg.column() || 'no column width');
    const fin = pg.radio('Finished');
    if (fin) await pg.press(fin);
    check('…and Finished keeps it, so the switch does not move under the pointer', pg.column() === '72rem', pg.column());
    const one = await page('/projects', [LIB.find(p => p.id === 11)]);
    check('one course: the reading width of Today, not one card pinned left', one.column() === '42rem', one.column() || 'no column width');
    const two = await page('/projects', LIB.filter(p => p.id === 11 || p.id === 1));
    check('two courses: two cards side by side', two.column() === '47.5rem', two.column() || 'no column width');
    // The canvas veils the pattern half the column either side of the middle:
    // the veil narrows with the column, so no pale band runs past the cards.
    const lanes = [[pg, '36rem'], [one, '21rem'], [two, '23.75rem']].map(([p, want]) => [p.lane(), want]);
    check('the veil behind the column is as wide as the column, at every width', lanes.every(([got, want]) => got === want),
        lanes.map(([got, want]) => `${got || 'none'} (want ${want})`).join(', '));
    pg.close();
    one.close();
    two.close();
}

// ---- 2. Finished and Archived ---------------------------------------------------
section('Finished and Archived hold every course, newest first');
{
    const pg = await page('/projects?show=finished');
    const shown = pg.order(NAMES);
    check('?show=finished shows every finished course, and nothing else',
        same(shown.slice().sort(), FINISHED.slice().sort()), shown.join(', '));
    check('…newest finished first (when its last topic closed)', same(shown, FINISHED), shown.join(' · '));
    check('…and Finished is the chosen segment', pg.radio('Finished')?.getAttribute('aria-checked') === 'true');
    pg.close();
}
{
    const pg = await page('/projects?show=archived');
    const shown = pg.order(NAMES);
    check('?show=archived shows every archived course, and nothing else',
        same(shown.slice().sort(), ARCHIVED.slice().sort()), shown.join(', '));
    check('…most recently put away first', same(shown, ARCHIVED), shown.join(' · '));
    check('a record whose source has no name says "Course", never "Short course"',
        /Chess openings/.test(pg.text()) && !/Short course/.test(pg.text()) && /Chess openings.*Course/.test(pg.text()), pg.text().slice(0, 240));
    const chess = [...pg.el.querySelectorAll('[data-compact]')].find(c => c.textContent.includes('Chess openings'));
    check('…with the icon of the kind it was made from, a video', !!chess?.querySelector('svg.lucide-square-play'),
        [...(chess?.querySelectorAll('svg') ?? [])].map(s => s.getAttribute('class')).join(' | ') || 'no record');
    pg.close();
}

// ---- 3. the view is in the address ------------------------------------------------
section('the view round-trips through ?show=');
{
    const pg = await page('/projects');
    const fin = pg.radio('Finished');
    if (fin) await pg.press(fin);
    check('pressing Finished puts ?show=finished in the address', pg.where() === '/projects?show=finished', pg.where());
    check('…and the page shows the finished courses', same(pg.order(NAMES), FINISHED), pg.order(NAMES).join(' · '));
    const act = pg.radio('Active');
    if (act) await pg.press(act);
    check('pressing Active goes back to plain /projects', pg.where() === '/projects', pg.where());
    pg.close();
    const odd = await page('/projects?show=nonsense');
    check('an unknown ?show= is Active', odd.radio('Active')?.getAttribute('aria-checked') === 'true'
        && !FINISHED.some(n => odd.text().includes(n)));
    odd.close();
}

// ---- 4. one search, the top bar's ---------------------------------------------------
// A find field of the page's own sat under the top bar's search, which already
// finds a course in any view and opens it: two searches on one page, the
// second adding nothing. The page has none, however big the library.
section('the page has no search of its own: the top bar finds courses');
for (const where of ['/projects', '/projects?show=finished', '/projects?show=archived']) {
    const pg = await page(where);
    check(`${where}: no find field of the page's own, with ${LIB.length} projects`, !pg.find() && !pg.el.querySelector('input[placeholder^="Find"]'));
    pg.close();
}
{
    const big = [...LIB, ...Array.from({ length: 40 }, (_, i) => P(100 + i, `Extra course ${i + 1}`))];
    const pg = await page('/projects', big);
    check(`…nor with ${big.length}`, !pg.find() && !pg.el.querySelector('input[placeholder^="Find"]'));
    pg.close();
}

// ---- 5. what a small library does not get --------------------------------------
section('a first library gets no switch');
{
    const onlyActive = LIB.filter(p => p.status === 'active');
    const c = await page('/projects', onlyActive);
    check('nothing finished or archived: no switch to explain', c.radios().length === 0,
        c.radios().map(r => r.textContent).join(' | '));
    check('…and every active course is still on the page',
        onlyActive.every(p => c.text().includes(p.name)));
    c.close();
}

// ---- 5b. where New course stands -------------------------------------------------
section('New course: after Reorder wherever there is one, else in the row of views on a phone');
{
    // Every control that opens the way to a new course, by its name for a screen reader.
    const news = (pg) => [...pg.el.querySelectorAll('button')].filter(b => (b.getAttribute('aria-label') ?? b.textContent).trim() === 'New course');
    const inWords = (b) => b?.textContent.trim() === 'New course';
    const wide = (b) => /(^|\s)w-full(\s|$)/.test(b?.className ?? '');
    const besideViews = (pg, b) => !!b?.parentElement.querySelector('[role="radiogroup"]');
    const say = (pg) => news(pg).map(b => b.outerHTML.slice(0, 160)).join(' | ') || 'no New course';

    const pc = await page('/projects');
    check('PC: one New course, in words, in the heading\'s row, not stretched',
        news(pc).length === 1 && inWords(news(pc)[0]) && !wide(news(pc)[0]) && !!news(pc)[0].parentElement.parentElement.querySelector(':scope > h2'), say(pc));
    // Reorder and New course are one row, in that order, so neither leaves an
    // empty strip beside it: on a PC and on a phone, records or none.
    const reorder = (pg) => pg.el.querySelector('button[data-reorder-toggle]');
    const paired = (pg) => {
        const [a, b] = [reorder(pg), news(pg)[0]];
        return !!a && news(pg).length === 1 && inWords(b) && a.nextElementSibling === b && a.parentElement.children.length === 2;
    };
    check('PC: Reorder stands just before New course, in one row', paired(pc), say(pc));
    pc.close();

    const active = LIB.filter(p => p.status === 'active');
    const record = LIB.find(p => p.status === 'completed');
    const few = [active[0], ...LIB.filter(p => p.status !== 'active')];
    const ph = await page('/projects', few, [], { viewsFit: true, newFits: false });
    const plus = news(ph);
    check('phone: one New course; where only a plus fits, a plus that ends the row of views', plus.length === 1 && !inWords(plus[0]) && besideViews(ph, plus[0]), say(ph));
    check('…with the views before it', !!plus[0] && ph.radios().length === 3
        && ph.radios().every(b => b.compareDocumentPosition(plus[0]) & 4), say(ph));
    await ph.press(plus[0]);
    check('…and it opens the way to a new course', ph.doc.querySelectorAll('[role="dialog"]').length > 0 || !ph.grid(), ph.text().slice(0, 160));
    ph.close();

    // It gives its words up as the views arrive, under the open page.
    const size = (pg) => {
        const b = news(pg);
        return b.length !== 1 ? `${b.length} of them` : inWords(b[0]) && wide(b[0]) && !besideViews(pg, b[0]) ? 'words'
            : !besideViews(pg, b[0]) ? 'loose' : b[0].textContent.trim() === 'New' ? 'New' : b[0].textContent.trim() === '' ? 'plus' : 'other';
    };
    const stages = [
        ['no course', [], 'words'], ['one active course', active.slice(0, 1), 'words'], ['ten active, none ended', active, 'words'],
        ['one active, one finished', [active[0], record], 'New'], ['five courses', [...active.slice(0, 4), record], 'words'],
        ['a large library', LIB, 'words'], ['the last record gone', active.slice(0, 4), 'words'],
    ];
    const live = await page('/projects', [], [], { viewsFit: true });
    // Before the list has come its size is unknown: its place waits unseen.
    const unseen = () => /(^|\s)invisible(\s|$)/.test(news(live)[0]?.className ?? '');
    await live.setLoaded(true);
    const known = !unseen();
    await live.setLoaded(false);
    check('phone: New course is unseen until the list has come, then seen', known && unseen(), say(live));
    await live.setLoaded(true);
    for (const [why, lib, want] of stages) {
        await live.setLib(lib);
        const order = lib.filter(p => p.status === 'active').length >= 2;
        check(`phone, ${why}: ${want}${order ? ', after Reorder in one row' : ', no Reorder'}`, size(live) === want && (order ? paired(live) : !reorder(live)), `${size(live)}: ${say(live)}`);
    }
    await live.press(reorder(live));
    check('phone, in Reorder mode: Done alone in the row, no New course beside it',
        reorder(live).textContent.trim() === 'Done' && reorder(live).parentElement.children.length === 1 && news(live).length === 0, say(live));
    live.close();
    // Finished has no Reorder: New course fills the row, under the views.
    const ended = await page('/projects?show=finished', LIB, [], { viewsFit: true });
    check('phone, Finished open: New course alone in its row, in words', size(ended) === 'words' && !reorder(ended)
        && ended.radios().every(b => b.compareDocumentPosition(news(ended)[0]) & 4), say(ended));
    ended.close();
    const tight = await page('/projects', [active[0], record], [], { viewsFit: true, newFits: false });
    check('phone, no room for "New" beside the views: the plus', size(tight) === 'plus', say(tight));
    tight.close();
    // The row is measured when it is drawn, not when the page opens.
    const late = await page('/projects', [active[0], record], [], { viewsFit: true, newFits: false, failed: true });
    const none = late.radios().length === 0;
    await late.setLoaded(true);
    check('phone, a list that came after the page: the plus too', none && size(late) === 'plus', `${none} ${size(late)}: ${say(late)}`);
    late.close();

    for (const [why, lib, fit] of [
        ['the views do not fit beside a plus', few, false],
        ['nothing finished or archived, so no row of views', LIB.filter(p => p.status === 'active'), true],
        ['no active course, where the page says "New course"', LIB.filter(p => p.status !== 'active'), true],
    ]) {
        const pg = await page('/projects', lib, [], { viewsFit: fit });
        const b = news(pg);
        check(`phone, ${why}: New course in words, as wide as the page`,
            b.length === 1 && inWords(b[0]) && wide(b[0]) && !besideViews(pg, b[0]), say(pg));
        pg.close();
    }
}

// ---- 6. the library changes under the page ---------------------------------------
section('the page stays usable when the library changes under it');
{
    // The last finished course goes back to Active while Finished is open: the
    // switch goes with it, so the page must not stay on an empty Finished view.
    const one = [...LIB.filter(p => p.status === 'active'), P(4, 'World history', { status: 'completed', completed_topic_count: 6, last_done_at: '2026-09-01T09:00:00.000Z' })];
    const pg = await page('/projects?show=finished', one);
    check('one finished course: Finished shows it', pg.text().includes('World history'));
    await pg.setLib(one.map(p => (p.id === 4 ? { ...p, status: 'active' } : p)));
    check('…moved back to Active, the page shows Active, not an empty Finished with no way out',
        pg.radios().length === 0 && ACTIVE.every(n => pg.text().includes(n)) && !/Nothing finished yet/.test(pg.text()),
        pg.text().slice(0, 200));
    check('…and the address says Active too', pg.where() === '/projects', pg.where());
    // Later another course is archived: a record again, so the switch returns.
    // The page must stay where the learner is, not jump to the old ?show= view.
    await pg.setLib(one.map(p => (p.id === 4 ? { ...p, status: 'active' } : p.id === 2 ? { ...p, status: 'archived' } : p)));
    check('…a course archived later: the switch is back and Active is still the view',
        pg.radio('Active')?.getAttribute('aria-checked') === 'true' && ACTIVE.filter(n => n !== 'Linear algebra').every(n => pg.text().includes(n)),
        `${pg.where()} ${pg.text().slice(0, 160)}`);
    pg.close();
}
{
    // An imported card deck has cards and no topics: measured in cards, as its
    // Active card measures it, never "0 / 0 topics".
    const deck = [...LIB, P(30, 'Kanji deck', { status: 'archived', topic_count: 0, completed_topic_count: 0, phase_count: 0, card_count: 400, seen_card_count: 120, teaches: false, updated_at: '2026-10-31T09:00:00.000Z' })];
    const pg = await page('/projects?show=archived', deck);
    check('an archived card deck says the cards met, not a topic count',
        pg.text().includes('Kanji deck') && pg.text().includes('120 / 400 cards met') && !pg.text().includes('0 / 0 topics'),
        pg.text().slice(0, 200));
    pg.close();
}
{
    // A taught import prints both counts. The dot between them is drawn by
    // CSS in the second count's start padding, clipped when that count starts
    // a line, so a wrap never leaves "·" hanging at a line's end (Dutch at
    // laptop width did).
    const empty = await page('/projects', [P(32, 'In the kitchen', { topic_count: 1, completed_topic_count: 0, phase_count: 0, card_count: 0, list_waiting: 1, teaches: false })]);
    const waits = empty.card('In the kitchen');
    check('a deck whose words are not there yet says "No cards yet" and offers no Study', /No cards yet/.test(waits?.textContent ?? '') && !waits.querySelector('button[title^="Study"]'), waits?.textContent ?? 'no card');
    empty.close();
    const both = [...LIB, P(31, 'Dutch verbs', { topic_count: 41, completed_topic_count: 6, card_count: 297, seen_card_count: 63, teaches: true })];
    const pg = await page('/projects', both);
    const row = pg.card('Dutch verbs')?.querySelector('[data-row="counts"]');
    const units = [...(row?.querySelectorAll('.whitespace-nowrap') ?? [])].map(u => u.textContent);
    check('a course with topics and cards prints both counts, each one unit',
        units.length === 2 && units[0] === '6 / 41 topics' && units[1] === '63 / 297 cards met', units.join(' | ') || 'no counts row');
    check('…and the dot between them is no text a wrap can strand', !!row && !row.textContent.includes('·') && !!row.querySelector('[data-sep]'),
        row?.textContent ?? 'no counts row');
    pg.close();
}
{
    // Three short cards on a wide screen read as unfinished: a grid of few
    // courses says what each is about, by CSS only where it has the room
    // (a phone's one column keeps Study on the screen).
    const few = LIB.filter(p => p.status !== 'active' || ['Organic chemistry', 'Linear algebra', 'Dutch grammar'].includes(p.name))
        .map(p => (p.name === 'Linear algebra' ? { ...p, description: 'Vectors, matrices and the maps between them.' } : p));
    const pg = await page('/projects', few);
    check('a grid of three courses is "few"', pg.grid()?.hasAttribute('data-few') === true, String(pg.grid()?.outerHTML.slice(0, 120)));
    const desc = pg.card('Linear algebra')?.querySelector('[data-card-desc]');
    check('…and a card says what its course is about, under the name', desc?.textContent === 'Vectors, matrices and the maps between them.'
        && !!pg.card('Linear algebra')?.querySelector('[data-card-head] + [data-card-desc]'), desc?.outerHTML ?? 'no description');
    check('…a course with no description draws no empty line', !pg.card('Organic chemistry')?.querySelector('[data-card-desc]'), 'an empty description line');
    pg.close();
    const css = (await import('node:fs')).readFileSync(resolve(root, 'src/index.css'), 'utf8');
    const rule = css.match(/@container \(min-width: 40rem\) \{\s*\[data-card-grid\]\[data-few\] \[data-card-desc\] \{[^}]*display: -webkit-box/);
    check('the description is hidden unless the grid is few and at least 40rem wide (index.css)',
        !!rule && /\[data-card-desc\] \{\s*display: none;/.test(css) && /\[data-card-grid\]\[data-few\] \{\s*container-type: inline-size;/.test(css), rule ? 'rule found' : 'no rule');
}
{
    // The fields of Edit are as old as the moment it opened, and the course can change under them.
    const pg = await page('/projects');
    const button = (name, within = pg.doc) => [...within.querySelectorAll('button, [role="menuitem"]')].find(b => (b.getAttribute('aria-label') || b.textContent).trim() === name);
    await pg.press(button('Course options', pg.card('Linear algebra')));
    await pg.press(button('Edit'));
    await pg.setLib(LIB.map(p => (p.id === 2 ? { ...p, description: 'Written on a phone.', color: '#112233', search_words: 'matrix, vector' } : p)));
    const name = [...pg.doc.querySelectorAll('[role="dialog"] input')].find(i => i.value === 'Linear algebra');
    await pg.fill(name, 'Matrices');
    await pg.press(button('Save Changes'));
    check('Edit saves what was changed in it, and leaves what another device wrote meanwhile', same(pg.saved.map(s => JSON.stringify(s)), ['["/api/projects/2",{"name":"Matrices"}]']), JSON.stringify(pg.saved));
    pg.close();
}
{
    // An imported course can carry any string as a date.
    const odd = LIB.map(p => (p.id === 5 ? { ...p, last_done_at: 'not a date' } : p));
    const pg = await page('/projects?show=finished', odd);
    check('a finished course with an unreadable date still draws (its topic count instead)',
        pg.text().includes('Calculus one') && pg.text().includes('6 / 6 topics'), pg.text().slice(0, 160));
    pg.close();
}

{
    section('a date range wraps after its separator in every locale');
    // Polish, Swedish, Korean and Japanese write the separator with no space
    // around it ("16 lis 2026–11 sty 2027"): with every space made no-break,
    // the range would be one word that cannot wrap at all. A break is a
    // normal space or a zero-width one; there must be exactly one, right after
    // the separator.
    const out = (await esbuild.build({
        entryPoints: [resolve(root, 'src/utils/rangeWrap.ts')],
        bundle: true, write: false, format: 'esm', logLevel: 'silent',
    })).outputFiles[0].text;
    const { wrapAfterSeparator } = await import(`data:text/javascript;base64,${Buffer.from(out).toString('base64')}`);
    const ZWSP = String.fromCharCode(0x200B);
    const from = new Date(Date.UTC(2026, 10, 16)), to = new Date(Date.UTC(2027, 0, 11));
    for (const locale of ['en', 'de', 'pl', 'sv', 'fi', 'ko', 'ja']) {
        const label = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).formatRange(from, to);
        const wrapped = wrapAfterSeparator(label);
        const breaks = [...wrapped].flatMap((c, i) => (c === ' ' || c === ZWSP ? [i] : []));
        const before = [...wrapped][breaks[0] - 1];
        const same = wrapped.replaceAll(ZWSP, '').replace(/\s+/g, ' ') === label.replace(/\s+/g, ' ');
        check(`${locale}: "${label}" breaks once, after its separator`,
            breaks.length === 1 && ['–', '—', '~', '～', '-'].includes(before) && same, JSON.stringify(wrapped));
    }
}

// ---- an empty library ----------------------------------------------------------
section('No course yet: the card Today shows, with the one New course button');
{
    const pg = await page('/projects', []);
    const creates = () => [...pg.el.querySelectorAll('button')].filter(b => b.textContent.trim() === 'New course');
    check('before the list has come, New course keeps its place unseen', creates().length === 1 && creates()[0].classList.contains('invisible'), creates()[0]?.className);
    await pg.load();
    const card = pg.el.querySelector('section[aria-label="Start here"]');
    check('the empty page has one New course button, in the Start here card', creates().length === 1 && !!card?.contains(creates()[0]) && /Create your first course/.test(card.textContent), `${creates().length} buttons`);
    await pg.setLib([LIB[0]]);
    check('…and with a course, one again, in the heading row', creates().length === 1 && !/Create your first course/.test(pg.text()), `${creates().length} buttons`);
    pg.close();
}

console.log(`\n${pass} passed, ${fail} failed${BASE ? ` (the page and its cards at ${BASE})` : ''}`);
process.exit(fail ? 1 : 0);
