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
// The card says what the course holds ("2 / 5 topics", "· 3 phases" when it
// has phases), names its source under its name when it was made from a link or
// a file, and carries the writing and failed states itself. The page's column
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

/** Mount the page on `path` over `lib`; returns what a case reads and presses. */
async function page(path, lib = LIB) {
    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    w.matchMedia = (q) => ({ matches: false, media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
    w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
    w.IntersectionObserver = class { observe() { } unobserve() { } disconnect() { } };
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    const json = (body) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));
    let current = lib;
    const asked = [];
    w.fetch = (url, init = {}) => {
        const u = String(url);
        asked.push(`${(init.method || 'GET').toUpperCase()} ${u.replace(/^https?:\/\/[^/]+/, '')}`);
        if (/\/api\/projects(\?|$)/.test(u)) return json(current);
        if (/\/api\/short-courses(\?|$)/.test(u)) return json({ courses: current.filter(p => p.made_from && !p.phase_count && p.status !== 'archived').map(rowOf) });
        if (/\/api\/short-courses\/\d+\/retry$/.test(u)) return json({ projectId: Number(u.match(/(\d+)\/retry$/)[1]), taskId: 't1' });
        return new Promise(() => { });
    };
    w.eval(bundle);
    const { useStore, mount, act } = w.__gate;
    useStore.setState({ projects: lib, _navigate: () => { } });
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
        text, radios, radio, find, fill, el, grid, card, press, asked, doc: w.document, where: () => w.__where,
        /** The library changes under the page (a course deleted, moved, finished). */
        setLib: async (next) => { current = next; await act(async () => { useStore.setState({ projects: next }); }); await settle(act); },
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
    check('no "Short courses" heading, no second heading over the grid', !/Short courses/.test(pg.text()) && !/Courses ·/.test(pg.text()), pg.text().slice(0, 200));
    check('every course in the learner\'s own order', same(shown, ACTIVE), shown.join(' · '));
    check('the page never asks for a list of short courses', !pg.asked.some(a => /\/api\/short-courses(\?|$)/.test(a)), pg.asked.join(' | '));
    check('the switch says how many are in each view',
        pg.count('Active') === ACTIVE.length && pg.count('Finished') === 3 && pg.count('Archived') === 2,
        pg.radios().map(b => b.textContent.trim()).join(' | ') || 'no switch');
    check('Active is the chosen view at /projects',
        pg.radio('Active')?.getAttribute('aria-checked') === 'true');
    pg.close();
}

// ---- 1b. what each card says ---------------------------------------------------
section('the card says what the course holds, and where it came from');
{
    const pg = await page('/projects');
    const say = (name) => pg.card(name)?.textContent ?? '';
    check('a course in phases: "2 / 6 topics · 3 phases"', /2 \/ 6 topics · 3 phases/.test(say('Organic chemistry')), say('Organic chemistry'));
    check('a course with no phases: its topics, and no phase count', /0 \/ 3 topics/.test(say('Bread baking')) && !/phase/i.test(say('Bread baking')), say('Bread baking'));
    check('…made by hand too', /2 \/ 5 topics/.test(say('Knife skills')) && !/phase/i.test(say('Knife skills')), say('Knife skills'));
    // A narrow card wraps the range after its dash, never inside a date ("Jan" over "11, 2027").
    const strip = [...(pg.card('Organic chemistry')?.querySelectorAll('button') ?? [])].map(b => b.textContent ?? '').find(s => /2027/.test(s)) ?? '';
    const ends = strip.replace(/^.*?:\s*/, '').split(/[–—]/).map(s => s.trim());
    check('a course\'s dates wrap only at the dash, never inside a date',
        ends.length === 2 && ends.every(e => /\d/.test(e) && !/[ \t\n]/.test(e)), JSON.stringify(strip));
    check('no card counts "items"', !ACTIVE.some(n => /\bitems?\b/.test(say(n))), ACTIVE.map(say).find(t => /\bitems?\b/.test(t)) ?? '');
    const sourceOf = (name) => pg.card(name)?.querySelector('[data-row="source"]')?.textContent?.trim() ?? null;
    check('a course made from a page names its site under its name', sourceOf('Bread baking') === 'example.org', String(sourceOf('Bread baking')));
    check('…from a file, the file', sourceOf('Tide pools') === 'tides.pdf', String(sourceOf('Tide pools')));
    check('…from several sources, the first and how many more', /^youtube\.com\s*\+2 more$/.test(sourceOf('Puppy training') ?? ''), String(sourceOf('Puppy training')));
    check('a course written from its title alone, or made by hand, names no source',
        sourceOf('Sailing knots') === null && sourceOf('Knife skills') === null && sourceOf('Organic chemistry') === null,
        [sourceOf('Sailing knots'), sourceOf('Knife skills'), sourceOf('Organic chemistry')].join(' | '));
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

// ---- 1c. a course while its topics are written, and after that failed -------------
section('writing and failed sit on the card itself');
{
    const pg = await page('/projects');
    const volcano = pg.card('Volcanoes');
    check('a course being written says so on its card', /Writing the topics…/.test(volcano?.textContent ?? ''), volcano?.textContent ?? 'not on the grid');
    check('…with no Study, no count and no dates to set yet',
        !!volcano && !volcano.querySelector('button[title="Study Volcanoes"]') && !/topics? ·|\d+ \/ \d+ topics?/.test(volcano.textContent) && !/Set dates/.test(volcano.textContent),
        volcano?.textContent ?? '');
    const coral = pg.card('Coral reefs');
    check('a course whose topics could not be written says so on its card', /Its topics could not be written\./.test(coral?.textContent ?? ''), coral?.textContent ?? 'not on the grid');
    const again = coral && [...coral.querySelectorAll('button')].find(b => /Try again/.test(b.textContent));
    check('…and offers Try again instead of Study', !!again && !coral.querySelector('button[title="Study Coral reefs"]'), coral?.textContent ?? '');
    check('…a Try again that names its course, as Study does', again?.getAttribute('title') === 'Try again: Coral reefs', String(again?.getAttribute('title')));
    check('both states are read out as a status', ['Volcanoes', 'Coral reefs'].every(n => pg.card(n)?.querySelector('[data-row="state"]')?.getAttribute('role') === 'status'));
    // The menu: nothing to complete or add material to before the topics exist.
    const menuItems = async (name) => {
        const btn = pg.card(name)?.querySelector('button[aria-haspopup="menu"]');
        if (!btn) return [];
        await pg.press(btn);
        const items = [...pg.doc.querySelectorAll('[role="menuitem"]')].map(i => i.textContent.trim());
        await pg.press(btn);
        return items;
    };
    const shut = ['Mark completed', 'Add material'];
    const volcanoMenu = await menuItems('Volcanoes'), coralMenu = await menuItems('Coral reefs'), breadMenu = await menuItems('Bread baking');
    check('a course with no topics written offers no Mark completed and no Add material',
        volcanoMenu.length > 0 && coralMenu.length > 0 && !shut.some(s => volcanoMenu.includes(s) || coralMenu.includes(s)),
        `${volcanoMenu.join(', ')} | ${coralMenu.join(', ')}`);
    check('…a course with its topics still offers both', shut.every(s => breadMenu.includes(s)), breadMenu.join(', '));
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

console.log(`\n${pass} passed, ${fail} failed${BASE ? ` (the page and its cards at ${BASE})` : ''}`);
process.exit(fail ? 1 : 0);
