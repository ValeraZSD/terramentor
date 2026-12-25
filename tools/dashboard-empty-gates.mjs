// tools/dashboard-empty-gates.mjs — the study dashboard's "Next up" card says what is true.
//
// Run:  node tools/dashboard-empty-gates.mjs          (the working tree)
//       node tools/dashboard-empty-gates.mjs --head   (HEAD's StudyDashboard, to watch
//                                                      the cases fail on the pre-fix code)
//
// WHY. A course with NO topics opened its dashboard on a green tick and "All caught
// up! Nothing is scheduled or overdue right now." — the wording of a finished course on the page of one that has not
// begun, with no way on. And a course with topics and NO schedule showed its first
// unfinished topic under "planned for today.", which nothing had scheduled. The
// dashboard already holds the facts (`stats.totalNodes`, `heroTask`, `todaySchedule`),
// so each state is told apart from those and gets one useful action:
//   no topics            -> say so, and the button goes to the Outline, where categories are added
//   topics, no schedule  -> say nothing is scheduled; Start Studying (the course's own stream)
//   scheduled today      -> "planned for today."   (unchanged)
//   overdue              -> "Overdue — it was due …" (unchanged)
//   everything closed    -> "All caught up!"         (unchanged)
// A project measured in cards renders DeckDashboard, never this component
// (Workspace.tsx `cardsOnly`), so it keeps whatever it shows.
//
// The REAL store and StudyDashboard are bundled into jsdom with the dashboard payload
// set directly and navigation a spy.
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
        build.onLoad({ filter: /[\\/]src[\\/]components[\\/]StudyDashboard\.tsx$/ }, (args) => {
            const rel = args.path.slice(root.length + 1).replace(/\\/g, '/');
            return { contents: execFileSync('git', ['show', `HEAD:${rel}`], { cwd: root, encoding: 'utf8' }), loader: 'tsx' };
        });
    },
};
const bundle = (await esbuild.build({
    stdin: {
        contents: `
            import { useStore } from './src/store';
            import StudyDashboard from './src/components/StudyDashboard';
            import FeedHeader from './src/components/feed/FeedHeader';
            import { api } from './src/api';
            import { createElement, act } from 'react'; import { createRoot } from 'react-dom/client';
            const Top = () => { const header = useStore(s => s.feedHeader); return header && createElement(FeedHeader, { header, loading: false }); };
            const mountTop = (el) => { const root = createRoot(el); act(() => root.render(createElement(Top))); return root; };
            const mount = (el) => { const root = createRoot(el); act(() => root.render(createElement(StudyDashboard))); return root; };
            window.__gate = { useStore, mount, mountTop, api, act };`,
        resolveDir: root, loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    loader: { '.css': 'empty', '.svg': 'dataurl' },
    plugins: [headFiles],
})).outputFiles[0].text;

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };
const project = { id: 1, name: 'Calculus', color: '#8B5CF6', icon: 'book', card_count: 0, teaches: true, topic_count: 0 };
const base = {
    todaySchedule: [], overdueTopics: [], heroTask: null, milestones: [],
    flashcardSummary: { totalCards: 0, dueCount: 0, newAvailable: 0, newPerDay: 0, introducedToday: 0, weakCount: 0, retention: null, decks: [] },
    quizSummary: { totalQuizzes: 0, averageScore: null, weakTopics: [], recentAttempts: [] },
    insights: null, pace: null,
    stats: { totalNodes: 0, completedNodes: 0, progressPercent: 0, daysUntilDeadline: null },
};
// One pinned instant for the fixtures and the page, so no assertion reads the
// clock: half past midnight on the device, where east of Greenwich the UTC
// date is still the day before. The page reads the device's date (`todayStr`).
const PINNED = new Date(2026, 5, 15, 0, 30).getTime();
const localDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const day = (n) => { const d = new Date(PINNED); d.setDate(d.getDate() + n); return localDate(d); };
const today = day(0);
const PIN_CLOCK = `(() => {
    const Real = Date;
    class Pinned extends Real {
        constructor(...a) { if (a.length) super(...a); else super(${PINNED}); }
        static now() { return ${PINNED}; }
    }
    window.Date = Pinned;
})()`;

async function show(dashboard, extra = {}, verdict = null) {
    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://localhost/', runScripts: 'outside-only' });
    const w = dom.window;
    w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    w.fetch = () => new Promise(() => { });
    w.eval(PIN_CLOCK);
    w.eval(bundle);
    const { useStore, mount, act } = w.__gate;
    const went = [], paceAsked = [];
    useStore.setState({
        currentProjectId: 1, projects: [{ ...project, ...extra }], dashboardData: { ...base, ...dashboard }, dashboardLoading: false,
        loadDashboard: async () => ({ success: true }),
        ...(verdict ? { paceData: { verdict } } : {}),
        loadPaceData: async (id) => { paceAsked.push(id); },
        _navigate: (to) => { went.push(to); },
    });
    const root = mount(w.document.getElementById('root'));
    await act(async () => { await settle(); });
    const text = () => w.document.body.textContent;
    const button = (label) => [...w.document.querySelectorAll('button')].find(b => b.textContent.trim() === label);
    return { text, button, window: w, doc: w.document, went, paceAsked, act, close: () => { act(() => root.unmount()); w.close(); } };
}

// ---------------------------------------------------------------------------
section('a course with no topics is not "all caught up"');
{
    const s = await show({});
    check('it does not say "All caught up!"', !s.text().includes('All caught up'), s.text().slice(0, 200));
    check('it does not say nothing is scheduled or overdue', !s.text().includes('Nothing is scheduled or overdue'));
    check('it says there are no topics yet', s.text().includes('No topics yet.'));
    const go = s.button('Open the Outline');
    check('it offers one action that goes where categories are added', !!go);
    if (go) await s.act(async () => { go.click(); });
    check('…and pressing it opens this course\'s Outline tab', s.went.at(-1) === '/project/1/tree', JSON.stringify(s.went));
    check('it does not offer Start Studying (nothing to study)', !s.button('Start Studying'));
    s.close();
}

section('topics but nothing scheduled: say so, and Start Studying works');
{
    const hero = { id: 3, title: 'Limits', status: 'not_started', scheduled_start: null, scheduled_end: null, parent_id: 2 };
    const s = await show({ heroTask: hero, stats: { ...base.stats, totalNodes: 4 } }, { topic_count: 4 });
    check('the topic is named', s.text().includes('Limits'));
    check('it does not claim the topic is scheduled for today', !s.text().includes('planned for today.'), s.text().slice(0, 300));
    check('it says nothing is scheduled yet', s.text().includes('Nothing is scheduled yet.'));
    const go = s.button('Start Studying');
    check('Start Studying is the action', !!go);
    if (go) await s.act(async () => { go.click(); });
    check('…and it opens the course\'s stream, no schedule needed', s.went.at(-1) === '/project/1/study', JSON.stringify(s.went));
    s.close();
}
{
    const hero = { id: 3, title: 'Limits', status: 'not_started', scheduled_start: day(5), scheduled_end: day(7), parent_id: 2 };
    const s = await show({ heroTask: hero, stats: { ...base.stats, totalNodes: 4 } }, { topic_count: 4 });
    check('scheduled for LATER: not "for today", and it says nothing is due today',
        !s.text().includes('planned for today.') && s.text().includes('Nothing is due today.'), s.text().slice(0, 300));
    s.close();
}

section('the states that were already right stay as they were');
{
    const hero = { id: 3, title: 'Limits', status: 'not_started', scheduled_start: today, scheduled_end: today, parent_id: 2 };
    const s = await show({ heroTask: hero, todaySchedule: [hero], stats: { ...base.stats, totalNodes: 4 } }, { topic_count: 4 });
    check('scheduled for today still says so', s.text().includes('planned for today.'));
    s.close();
}
{
    const hero = { id: 3, title: 'Limits', status: 'not_started', scheduled_start: day(-5), scheduled_end: day(-2), parent_id: 2 };
    const s = await show({ heroTask: hero, overdueTopics: [hero], stats: { ...base.stats, totalNodes: 4 } }, { topic_count: 4 });
    check('overdue still says it was due', s.text().includes('Overdue — it was due'));
    s.close();
}
{
    const s = await show({ stats: { ...base.stats, totalNodes: 4, completedNodes: 4, progressPercent: 100 } }, { topic_count: 4 });
    check('every topic closed: "All caught up!" is still the message', s.text().includes('All caught up!'));
    check('…and the no-topics message is not shown', !s.text().includes('No topics yet.'));
    s.close();
}

// ---------------------------------------------------------------------------
// The share is rounded, so 199 topics of 200 read 100%: whether the course is
// finished is the verdict's word, and only without one the share's.
section('the finish date agrees with whether the course is finished');
{
    const past = day(-3);
    const verdict = (band) => ({ band, deadline: past, daysLeft: -3, open: band === 'done' ? 0 : 1 });
    const stats = { ...base.stats, totalNodes: 200, completedNodes: 199, progressPercent: 100 };
    const course = { topic_count: 200, deadline: past };
    const row = (s) => s.doc.querySelector('[data-pace-here]')?.textContent ?? null;

    let s = await show({ stats: { ...stats, completedNodes: 200 } }, course, verdict('done'));
    check('finished, its date gone by: no row asks to finish by it', row(s) === null, String(row(s)));
    check('the verdict is read again with the page: a topic finished in Study changed both', s.paceAsked.includes(1), JSON.stringify(s.paceAsked));
    s.close();
    s = await show({ stats: { ...stats, completedNodes: 100, progressPercent: 50 } }, course, verdict('done'));
    check('a topic reopened, the old "done" still on screen: the date row is there', row(s) !== null, String(row(s)));
    s.close();
    const ahead = day(30);
    s = await show({ stats: { ...stats, completedNodes: 200 } }, { ...course, deadline: ahead }, { ...verdict('on_pace'), deadline: ahead, daysLeft: 30 });
    check('the last topic done, the old "on track" still on screen: no row asks to finish by the date', row(s) === null, String(row(s)));
    s.close();
    s = await show({ stats: { ...stats, completedNodes: 100, progressPercent: 50 } }, { ...course, deadline: ahead }, { ...verdict('done'), deadline: ahead, daysLeft: 30 });
    check('...and with the date still ahead, the old "Done" is not said beside it', /Finish by/.test(row(s) ?? '') && !/done|finished/i.test(row(s)), String(row(s)));
    s.close();
    s = await show({ stats }, course, verdict('passed'));
    check('one topic open at a rounded 100%: its date is said to have passed', /has passed/.test(row(s) ?? ''), String(row(s)));
    s.close();
    s = await show({ stats: { ...stats, completedNodes: 100, progressPercent: 50 } }, course, verdict('passed'));
    check('half finished, its date gone by: said to have passed', /has passed/.test(row(s) ?? ''), String(row(s)));
    s.close();
}

{
    const stats = { ...base.stats, totalNodes: 200, completedNodes: 199, progressPercent: 100 };
    const row = (s) => s.doc.querySelector('[data-pace-here]')?.textContent ?? null;
    let s = await show({ stats }, { topic_count: 200 });
    check('no date and one topic open at a rounded 100%: a date can still be set', /Set a finish date/.test(row(s) ?? ''), String(row(s)));
    s.close();
    s = await show({ stats: { ...stats, completedNodes: 200 } }, { topic_count: 200 });
    check('no date and every topic done: none is asked for', row(s) === null, String(row(s)));
    s.close();
}

// ---------------------------------------------------------------------------
// A changed plan re-reads Today's header; an answer given while that request is
// out brings newer counts, which the slower header must not put back.
section('Today\'s header after a plan change');
for (const [label, date, answered, expected] of [
    ['an answer given meanwhile keeps its newer counts', '2026-06-15', true, 5],
    ['with no answer meanwhile the header\'s own counts are taken', '2026-06-15', false, 0],
    ['a new day takes its own counts', '2026-06-16', true, 0],
]) {
    const s = await show({});
    const { useStore } = s.window.__gate;
    const counts = (n) => ({ itemsDoneToday: n, lessonsReadToday: 0, questionsAnsweredToday: n, accuracyToday: null, cardsReviewedToday: 0, newCardsIntroducedToday: 0 });
    let answerHeader = null;
    const reply = (body) => new s.window.Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    s.window.Response = Response;
    s.window.fetch = (url) => String(url).includes('/feed/header')
        ? new Promise(res => { answerHeader = () => res(reply({ date, stats: counts(0), catchUp: { active: false }, deadline: { name: 'Calculus' } })); })
        : Promise.resolve(reply({ success: true }));
    useStore.setState({ currentProjectId: null, loadProjects: async () => { }, feedHeader: { date: '2026-06-15', stats: counts(4), catchUp: { active: false }, deadline: null } });
    await s.act(async () => { await useStore.getState().removeSchedule(1); await settle(); });
    if (answered) useStore.getState().updateFeedStats(counts(5));
    await s.act(async () => { answerHeader?.(); await settle(); });
    const h = useStore.getState().feedHeader;
    check(`${label}, and the new plan`, h.stats.itemsDoneToday === expected && h.deadline?.name === 'Calculus', JSON.stringify(h));
    s.close();
}
{
    const s = await show({});
    const { useStore } = s.window.__gate;
    const answers = [];
    s.window.fetch = (url) => {
        const reply = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
        return String(url).includes('/feed/header')
            ? new Promise(res => { answers.push((name) => res(reply({ date: today, stats: {}, catchUp: { active: false }, deadline: { name } }))); })
            : Promise.resolve(reply({ success: true }));
    };
    useStore.setState({ currentProjectId: null, loadProjects: async () => { }, feedHeader: { date: today, stats: {}, catchUp: { active: false }, deadline: null } });
    for (let i = 0; i < 2; i++) await s.act(async () => { await useStore.getState().removeSchedule(1); await settle(); });
    await s.act(async () => { answers[1]?.('second'); await settle(); answers[0]?.('first'); await settle(); });
    check('two plan changes answered out of order: the later one stays', answers.length === 2 && useStore.getState().feedHeader.deadline?.name === 'second', JSON.stringify(useStore.getState().feedHeader));
    s.close();
}

// A page of the stream asked for before the change carries the old plan's header.
for (const [label, go] of [['the next page', (st) => st.extendFeed()], ['a background pull', (st) => st.pullFeedUpdates({ force: true })], ['a reload', (st) => st.loadFeed()]]) {
    const s = await show({});
    const { useStore } = s.window.__gate;
    const plan = (name, n) => ({ date: today, stats: { itemsDoneToday: n }, topics: name ? [{ nodeId: 1, title: 'Limits', projectId: 1, project: name }] : [], catchUp: { active: false }, deadline: name && { name } });
    let landPage = null;
    s.window.fetch = (url) => {
        const reply = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
        if (String(url).includes('/feed/header')) return Promise.resolve(reply(plan(null, 1)));
        if (/\/feed(\?|$)/.test(String(url))) return new Promise(res => { landPage = () => res(reply({ items: [], header: { ...plan('removed', 7), catchUp: { active: true } }, exhausted: true })); });
        return Promise.resolve(reply({ success: true }));
    };
    useStore.setState({ currentProjectId: null, loadProjects: async () => { }, feedCards: [], feedLoading: false, feedExhausted: false, feedHeader: plan('removed', 1) });
    let asked;
    await s.act(async () => { asked = go(useStore.getState()); await settle(); });
    await s.act(async () => { await useStore.getState().removeSchedule(1); await settle(); });
    await s.act(async () => { landPage?.(); await asked; await settle(); });
    const h = useStore.getState().feedHeader;
    check(`${label} asked for before a date was removed does not bring it back, and its counts are taken`, !!landPage && h.deadline === null && h.topics.length === 0 && !h.catchUp.active && h.stats.itemsDoneToday === 7, JSON.stringify(h));
    s.close();
}

// ---------------------------------------------------------------------------
// A phone's reminder says "3 topics for today" and opens this page, which showed
// one lesson and no three. The number and the list are one answer of the server.
section('the topics planned for today, at the top of Today');
{
    const s = await show({});
    const { useStore, mountTop, api } = s.window.__gate;
    const topic = (nodeId, title, projectId, project) => ({ nodeId, title, projectId, project });
    const planned = [topic(11, 'Limits', 1, 'Calculus'), topic(12, 'Series', 1, 'Calculus'), topic(21, 'Waves', 2, 'Physics')];
    const header = (topics) => ({ date: today, stats: { itemsDoneToday: 0, cardsReviewedToday: 0, accuracyToday: null }, topics, catchUp: { active: false }, deadline: null });
    let left = planned, asked = 0, reviews = 0;
    s.window.fetch = (url, init) => {
        if (String(url).includes('/feed/header')) { asked++; return Promise.resolve(new Response(JSON.stringify({ ...header(left), reviews }), { status: 200, headers: { 'Content-Type': 'application/json' } })); }
        const done = /\/nodes\/(\d+)$/.exec(String(url));
        if (done && JSON.parse(init?.body ?? '{}').status) left = left.filter(t => t.nodeId !== Number(done[1]));
        return Promise.resolve(new Response('{"success":true}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    };
    const set = (h) => s.act(async () => { useStore.setState({ feedHeader: h }); await settle(); });
    const top = s.doc.body.appendChild(s.doc.createElement('div'));
    await set(header(planned));
    const root = mountTop(top);
    const chip = () => [...top.querySelectorAll('button')].find(b => /for today$/.test(b.textContent.trim()));
    const dialog = () => s.doc.querySelector('[role="dialog"]');
    check('the page says how many', chip()?.textContent.trim() === '3 topics for today', String(chip()?.textContent));
    await s.act(async () => { chip()?.click(); await settle(); });
    const rows = () => [...(dialog()?.querySelectorAll('[data-row="today-topic"]') ?? [])];
    check('…and opens to exactly those, by name and in order', rows().map(r => r.textContent.trim()).join() === 'Limits,Series,Waves', rows().map(r => r.textContent).join());
    check('…under their courses, each named once', [...(dialog()?.querySelectorAll('section') ?? [])].map(x => `${x.querySelector('h2, h3')?.textContent}:${x.querySelectorAll('li').length}`).join() === 'Calculus:2,Physics:1', String(dialog()?.textContent));
    await s.act(async () => { rows()[2]?.click(); await settle(); });
    check('a row opens its topic to study, and the list closes', s.went.at(-1) === '/project/2/study/21' && !dialog(), JSON.stringify(s.went));

    asked = 0;
    await s.act(async () => { await api.updateNode(12, { status: 'completed' }); await settle(); });
    check('a topic finished on any screen is one less, without a reload', asked === 1 && chip()?.textContent.trim() === '2 topics for today', `${asked} asked, ${chip()?.textContent}`);
    await s.act(async () => { await api.updateFlashcard(5, { rating: 3 }); await api.updateNode(11, { title: 'Limits, again' }); await settle(); });
    check('a card reviewed and a topic renamed ask for nothing', asked === 1, String(asked));
    await set(header([planned[0]]));
    check('one topic is said as one', chip()?.textContent.trim() === '1 topic for today', String(chip()?.textContent));
    await set(header([]));
    check('nothing planned for today: no such number', !chip() && top.textContent.length > 0, top.textContent);
    await set(header(undefined));
    check('…nor from a server that does not say it yet', !chip() && top.textContent.length > 0, top.textContent);

    // A reminder that says "3 topics for today" was tapped: the app asks for the list, not for a press on the chip.
    const tapped = () => s.act(async () => { useStore.getState().showTodayTopics(); await settle(); });
    const shut = () => s.act(async () => { dialog()?.querySelector('button')?.click(); await settle(); });
    left = planned;
    await set(header([planned[0]]));
    await tapped();
    check('a tapped reminder opens the list, as the plan is now', rows().length === 3, rows().map(r => r.textContent).join());
    await shut();
    check('…and it closes like any other', !dialog());
    await set(header([]));
    await tapped();
    check('…also when the page on the screen knew of none', rows().length === 3, rows().map(r => r.textContent).join());
    await shut();
    left = [];
    await tapped();
    left = planned;
    await set(header(planned));
    check('nothing left by then: no list, and none that opens by itself later', !dialog(), String(dialog()?.textContent));
    await set(null);
    await tapped();
    await set(header(planned));
    check('tapped before the page has loaded: the list opens with it', rows().length === 3, rows().map(r => r.textContent).join());
    const cards = () => dialog()?.querySelector('[data-row="today-reviews"]');
    check('no card to review: the list says nothing of cards', !cards() && !/card/.test(dialog()?.textContent ?? ''), String(dialog()?.textContent));
    await shut();

    // The reminder says "3 topics for today" and "8 cards to review": the list has both.
    reviews = 8;
    await s.act(async () => { chip()?.click(); await settle(); });
    check('cards to review stand under the topics, counted as they are now', cards()?.textContent.trim() === '8 cards to review' && rows().at(-1)?.compareDocumentPosition(cards()) === 4, String(dialog()?.textContent));
    await s.act(async () => { cards()?.click(); await settle(); });
    check('…and open the review, and the list closes', s.went.at(-1) === '/review' && !dialog(), JSON.stringify(s.went));
    s.act(() => root.unmount());
    s.close();
}

// ---------------------------------------------------------------------------
// A phase's ticks differ by fill alone (emerald, slate, an empty track), which a
// screen reader does not see: each tick's name carries its state in words.
section('a phase\'s ticks say whether their topic is finished');
{
    const milestone = {
        id: 10, title: 'Phase 1', percentage: 50, completed: 1, total: 3,
        segments: [
            { id: 11, title: 'Limits', completed: true },
            { id: 12, title: 'Series', completed: true, skipped: true },
            { id: 13, title: 'Integrals', completed: false },
        ],
    };
    const s = await show({ milestones: [milestone], stats: { ...base.stats, totalNodes: 3, completedNodes: 2, progressPercent: 50 } }, { topic_count: 3 });
    const names = new Map([...s.doc.querySelectorAll('[role="button"][title]')].map(e => [e.getAttribute('title'), e.getAttribute('aria-label')]));
    check('a finished tick names its topic and says finished', /^Limits\b.*\bFinished$/.test(names.get('Limits') ?? ''), String(names.get('Limits')));
    check('a skipped tick says skipped, not finished', /^Series\b.*\bSkipped$/.test(names.get('Series') ?? ''), String(names.get('Series')));
    check('an open tick says not finished', /^Integrals\b.*\bNot finished$/.test(names.get('Integrals') ?? ''), String(names.get('Integrals')));
    s.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
