// tools/days-off-screens-gates.mjs — what a learner can press about days off
// and catching up, and what each press sends.
//
// Run:  node tools/days-off-screens-gates.mjs   (a few seconds)
//
// The real components in jsdom, `/api/breaks` answered here. The arithmetic and
// the routes are tools/days-off-gates.mjs. What this holds:
//   1. Today after days away: every speed offered can be chosen, the speed in
//      force is the one marked, and Start names today's share. Nothing is a
//      dead end once today's share is done.
//   2. A day off: study only today, or end the days off.
//   3. Settings: a new row takes the focus, says what the dates do before Save,
//      and dates the app refuses cannot be saved and say why.
//   4. A course's plan: a removed row and a new one are written, days off that
//      came from elsewhere meanwhile stay, and unfinished dates stop Save.
//   5. The assistant's proposals: nothing is written before the press, Undo
//      takes back exactly that, and old dates or a pace already in force offer
//      no press.
//   6. A lesson part written again leaves the next one on the page.

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');
const root = fileURLToPath(new URL('..', import.meta.url));

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra !== '' ? ` — ${typeof extra === 'string' ? extra : JSON.stringify(extra)}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

const bundle = (await esbuild.build({
    stdin: {
        contents: `
            import { act, createElement } from 'react'; import { createRoot } from 'react-dom/client';
            import { MemoryRouter } from 'react-router-dom';
            import BreakCard, { CatchUpCard, DayOffCard } from './src/components/breaks/BreakCards';
            import { useBreaks } from './src/components/breaks/useBreaks';
            import ScheduleModal from './src/components/ScheduleModal';
            import { useStore } from './src/store';
            import { DaysOffSettings } from './src/components/breaks/DaysOffSection';
            import { BreakProposals } from './src/components/breaks/BreakProposals';
            import FeedScreen from './src/components/feed/FeedScreen';
            import { api } from './src/api';
            import { rateCard } from './src/offline/ratings';
            import { sendNow } from './src/offline/answerSender';
            const TodayCard = () => createElement(BreakCard, { breaks: useBreaks(true) });
            const Early = ({ first, last }) => {
                const { asked, write } = useBreaks(true);
                return createElement('button', { onClick: () => { void write(api.addDaysOff(first, last)); } }, 'Add', asked ? ' answered' : ' waiting');
            };
            const parts = { TodayCard, ScheduleModal, CatchUpCard, DayOffCard, DaysOffSettings, BreakProposals, FeedScreen, Early };
            window.__gate = { act, useStore, rateCard, sendNow, mount: (el, name, props) => {
                const r = createRoot(el);
                act(() => r.render(createElement(MemoryRouter, null, createElement(parts[name], props))));
            } };`,
        resolveDir: root, loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    loader: { '.css': 'empty', '.svg': 'dataurl' },
})).outputFiles[0].text;

// The page's clock stands still, and every date here is counted from it.
const NOW = Date.parse('2026-06-10T12:00:00.000Z');
const day = (n) => new Date(NOW + n * 864e5).toISOString().slice(0, 10);
const header = { date: day(0), stats: { itemsDoneToday: 0, lessonsReadToday: 0, questionsAnsweredToday: 0, accuracyToday: null, cardsReviewedToday: 0, newCardsIntroducedToday: 0 }, catchUp: { active: false, overdueLeaves: 0, projects: [] }, deadline: null };
const plan = (over = {}) => ({
    total: 142, begun: false, days: 8, stored: 'pace 8', todayLeft: 23,
    options: [
        { days: 1, studyDays: 1, perDay: 142, until: day(0), coming: 0 },
        { days: 4, studyDays: 4, perDay: 40, until: day(3), coming: 15 },
        { days: 8, studyDays: 8, perDay: 23, until: day(7), coming: 35 },
    ],
    ...over,
});

/** One page: a component, and the answers `/api/breaks` gives. */
async function page(name, props, { data = { breaks: [], current: null, catchUp: null }, preview, refuse, store, noCards } = {}) {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
    w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
    w.IntersectionObserver = w.ResizeObserver;
    w.Element.prototype.scrollTo = function () { };
    w.Element.prototype.scrollIntoView = function () { };
    w.IS_REACT_ACT_ENVIRONMENT = true;
    Object.assign(w, { MessageChannel, Response, TextDecoder, TextEncoder, ReadableStream });
    const state = structuredClone(data);
    const writes = [], reads = [], calls = [];
    w.fetch = async (url, init = {}) => {
        const [path, method] = [String(url).replace(/^.*\/api/, ''), init.method ?? 'GET'];
        const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
        calls.push(`${method} ${path}`);
        if (state.hold && path.startsWith(state.hold)) await new Promise(r => { state.release = r; });
        if (path === '/build') return answer({ buildId: 'x', answerTimes: 2 });
        if (method === 'PUT' && path.startsWith('/ai/flashcards/')) {
            if (state.away) throw new TypeError('Failed to fetch');
            state.catchUp.total--;
            return new Response('{}', { headers: { 'content-type': 'application/json', 'x-answer-outcome': 'recorded' } });
        }
        if (method === 'GET') reads.push(path);
        if (method !== 'GET') writes.push(`${method} ${path}${init.body ? ` ${init.body}` : ''}`);
        if (path.startsWith('/breaks/preview')) return refuse && (refuse !== 'taken' || state.breaks.length) ? answer({ error: refuse }, 400) : answer(preview ?? { effects: [], waiting: { back: day(12), cards: 195, days: 10 } });
        if (path.startsWith('/breaks/spread')) {
            if (method === 'GET') return answer({ days: Number(/days=(\d+)/.exec(path)[1]), studyDays: 10, perDay: 19, until: day(9), coming: 40 });
            const body = JSON.parse(init.body);
            if (path.endsWith('/undo') && body.from !== state.catchUp.stored) return answer({ error: 'changed' }, 409);
            state.catchUp.stored = path.endsWith('/undo') ? body.to : `pace ${body.days}`;
            state.catchUp.days = Number(state.catchUp.stored.slice(5));
        } else if (method === 'POST' && path === '/breaks') {
            const { without = [], ...dates } = JSON.parse(init.body);
            if (state.refuseWrite) return answer({ error: state.refuseWrite }, 400);
            state.breaks = state.breaks.filter(b => !without.includes(b.id));
            if (dates.first) state.breaks.push({ id: 7, ...dates });
        }
        else if (method === 'DELETE') state.breaks = state.breaks.filter(b => b.id !== parseInt(path.split('/').at(-1)));
        if (path === '/projects/5/schedule') return answer({ success: true, nodes: state.planned });
        if (path === '/feed/header') return answer(header);
        if (/^\/feed(\?|$)/.test(path)) return answer({ date: day(0), header: { ...header, away: !!(state.current || state.catchUp) }, items: state.feed ?? [], exhausted: true });
        return answer(path.startsWith('/breaks') ? state : path === '/projects/5/nodes' ? state.rows?.shift() ?? [] : []);
    };
    // The code of the stream's cards waits for the fonts of its formulas: here that goes wrong.
    if (noCards) Object.defineProperty(w.document, 'fonts', { value: { get load() { throw new Error('gone'); } } });
    w.eval(`{ const Real = Date; window.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(${NOW}); } static now() { return ${NOW}; } }; }`);
    w.eval(bundle);
    const { act, mount, useStore, rateCard, sendNow } = w.__gate;
    if (store) act(() => useStore.setState(store));
    const el = w.document.getElementById('root');
    const settle = () => act(async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); });
    mount(el, name, props);
    await settle();
    const named = (words) => [...el.querySelectorAll('button, [role=radio]')].find(b => (b.getAttribute('aria-label') ?? b.textContent).trim().startsWith(words));
    const fill = async (i, value) => {
        const input = el.querySelectorAll('input[type=date]')[i];
        act(() => { Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(input, value); input.dispatchEvent(new w.Event('input', { bubbles: true })); });
        await settle();
    };
    return {
        el, state, writes, reads, calls, named, act, settle, useStore, rateCard, sendNow, body: w.document.body,
        text: () => el.textContent.replace(/\s+/g, ' '),
        press: async (words) => { const b = named(words); if (!b) throw new Error(`no "${words}" in ${el.textContent}`); act(() => b.dispatchEvent(new w.MouseEvent('click', { bubbles: true, detail: 1 }))); await settle(); },
        fill,
        /** The dates of the new days off, in a dialog that has dates of its own before them. */
        fillOff: async (i, value) => {
            const inputs = [...el.querySelectorAll('input[type=date]')];
            await fill(inputs.length - 2 + i, value);
        },
        focused: () => w.document.activeElement,
        close: () => w.close(),
    };
}

section('1. Today, after days away');
{
    const seen = [];
    const props = { plan: plan(), busy: false, onSpread: d => seen.push(d), onMore: () => seen.push('more'), onReview: () => seen.push('start') };
    const p = await page('CatchUpCard', props);
    check('it says how many wait, and Start names today’s share', p.text().includes('142 cards are waiting') && !!p.named('Start with 23 cards'), p.text());
    const marked = [...p.el.querySelectorAll('[aria-checked=true], [aria-pressed=true]')].map(e => e.textContent);
    check('the speed in force is the one marked', marked.length === 1 && marked[0].startsWith('8 days'), marked);
    await p.press('4 days'); await p.press('Today'); await p.press('Start with');
    check('each speed sends its own days, Start starts', JSON.stringify(seen) === '[4,1,"start"]', seen);
    p.close();
    let answered;
    const slow = await page('CatchUpCard', { ...props, onSpread: () => new Promise(r => { answered = r; }) });
    await slow.press('4 days');
    const now = () => [...slow.el.querySelectorAll('[aria-checked=true]')].map(e => [e.textContent.slice(0, 6), e.tabIndex]);
    check('the press shows before the answer comes, and holds the keyboard’s place', JSON.stringify(now()) === '[["4 days",0]]', now());
    await slow.act(async () => { answered(); await new Promise(r => setImmediate(r)); });
    check('…and the plan has the last word', now()[0][0] === '8 days', now());
    slow.close();
    const sent = [], answers = [];
    const quick = await page('CatchUpCard', { ...props, onSpread: d => { sent.push(d); return new Promise(r => answers.push(r)); } });
    await quick.press('4 days'); await quick.press('8 days'); await quick.press('Today');
    const alone = [...sent];
    await quick.act(async () => { answers[0](); await new Promise(r => setImmediate(r)); });
    check('speeds pressed quickly: one write at a time, and the last one pressed is the last sent', String(alone) === '4' && String(sent) === '4,1', sent);
    quick.close();
    const card = { key: 'card:9', kind: 'flashcard', isNew: false, card: { id: 9, node_id: 1, front: 'a', back: 'b' } };
    const today = await page('TodayCard', {}, { data: { breaks: [], current: null, catchUp: plan() }, store: { feedScope: null, feedHeader: header, feedCards: [card] } });
    await today.press('Start with');
    const before = today.reads.filter(r => r.startsWith('/feed')).length;
    const leave = [...today.body.querySelectorAll('button')].find(b => /^(Close|Done|Back|Exit|End)/.test((b.getAttribute('aria-label') ?? b.textContent).trim()));
    await today.act(async () => { leave?.click(); for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); });
    check('after the session Today is read again: a card reviewed there is not asked twice', !!leave && today.reads.filter(r => r.startsWith('/feed')).length > before
        && today.useStore.getState().feedCards.length === 0 && today.useStore.getState().feedLoadError == null, [today.useStore.getState().feedCards.length, String(today.useStore.getState().feedLoadError), leave?.textContent, today.reads, today.body.textContent.slice(0, 300)]);
    today.close();
    const kept = await page('TodayCard', {}, { data: { breaks: [], current: null, catchUp: plan({ begun: true }), away: true } });
    await kept.act(async () => { for (const id of [1, 2]) await kept.rateCard({ id, node_id: 1, review_count: 0 }, 'good', 0.9); });
    const asked = () => kept.reads.filter(r => r === '/breaks').length;
    const [waited, askedBefore] = [kept.text(), asked()];
    kept.state.away = false;
    await kept.act(async () => { kept.sendNow(); for (let i = 0; i < 40 && !kept.text().includes('140 cards'); i++) await new Promise(r => setTimeout(r, 50)); });
    check('cards rated while the computer was gone leave the count once it has them, asked for once', waited.includes('142 cards are still waiting') && kept.text().includes('140 cards are still waiting') && asked() === askedBefore + 1, [waited, kept.text(), askedBefore, asked()]);
    kept.close();
    const off = await page('CatchUpCard', { ...props, plan: plan({ days: 14, options: [{ days: 14, studyDays: 4, perDay: 40, until: day(13), coming: 15 }] }) });
    check('days off in between: named by its days of study, and it says so', !!off.named('4 days') && off.text().includes('Your days off are not counted'), off.text());
    off.close();
    const done = await page('CatchUpCard', { ...props, plan: plan({ begun: true, todayLeft: 0, total: 119 }) });
    await done.press('Do more today');
    check('today’s share done: what is left, and more for who wants it', done.text().includes('119 cards are still waiting') && seen.at(-1) === 'more', done.text());
    done.close();
}

{
    const picked = [], data = plan({ days: null });
    const p = await page('CatchUpCard', { plan: data, busy: false, onSpread: d => picked.push(d), onMore: () => { }, onReview: () => { } });
    const speeds = [...p.el.querySelectorAll('[role=radio]')], w = p.el.ownerDocument.defaultView;
    check('a pace none of the choices is: the first one can be reached by Tab', speeds.length > 2 && speeds.map(s => s.tabIndex).join() === speeds.map((_, i) => i ? -1 : 0).join(), speeds.map(s => s.tabIndex));
    for (const key of ['ArrowLeft', 'ArrowRight']) { p.act(() => { speeds[0].dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true })); }); await p.settle(); }
    check('…and the arrows start at the ends', JSON.stringify(picked) === JSON.stringify([data.options.at(-1).days, data.options[0].days]), picked);
    p.close();
}

section('2. A day off');
{
    const seen = [];
    const p = await page('DayOffCard', { off: { id: 1, first: day(-1), last: day(3), back: day(7) }, busy: false, onBack: () => seen.push('end'), onStudy: () => seen.push('today') });
    check('it names the day the server says, after every day off in a row', p.text().includes(new Date(day(7) + 'T00:00:00Z').toLocaleDateString('en', { month: 'long', day: 'numeric', timeZone: 'UTC' })), p.text());
    await p.press('Study just today'); await p.press('End my days off');
    check('study only today, or end them', JSON.stringify(seen) === '["today","end"]', seen);
    p.close();
    const store = { feedScope: null, feedHeader: header, feedCards: [], projects: [], projectsLoaded: true, feedLoading: false };
    const current = { id: 1, first: day(-1), last: day(3), back: day(4) };
    const empty = await page('FeedScreen', {}, { data: { breaks: [current], current, catchUp: null }, store });
    check('with no course yet it is there too, with its way out', !!empty.named('End my days off') && !empty.text().includes('first course'), empty.text());
    empty.close();
    const first = await page('FeedScreen', {}, { store });
    check('…and without a day off that screen is the first step', !first.named('End my days off') && first.text().length > 20, first.text());
    const words = first.text();
    first.close();
    // Asked after the stream, the days off queue behind the other screens' code: 3.6 s more on a slow phone.
    const cold = { ...store, feedHeader: null };
    const usual = await page('FeedScreen', {}, { data: { breaks: [], current: null, catchUp: null, hold: '/breaks' }, store: cold });
    check('on a usual day Today does not wait to hear about days off', usual.text() === words && usual.calls.includes('GET /breaks'), usual.text());
    usual.close();
    const off = await page('FeedScreen', {}, { data: { breaks: [current], current, catchUp: null, hold: '/breaks' }, store: cold });
    check('on a day off the stream is not shown and taken away again', off.text() !== words && !off.named('End my days off'), off.text());
    off.state.hold = null;
    off.state.release();
    await off.settle();
    check('…its card is the first thing there', !!off.named('End my days off'), off.text());
    off.close();
    const broken = await page('FeedScreen', {}, { noCards: true, store: { ...store, feedHeader: null, feedCards: [{ key: 'fi-1', kind: 'lesson', nodeId: 1, projectId: 1, content: 'Text.' }] } });
    check('the code of the cards did not come: the screen says so, with its way out', broken.text().includes('needs a reload') && broken.el.querySelectorAll('button').length === 1, broken.text());
    broken.close();
    // A phone draws the stream from its downloaded courses while the computer is gone, and says nothing of days off.
    const phone = await page('FeedScreen', {}, { data: { breaks: [current], current, catchUp: null, hold: '/breaks' }, store: { ...store, feedHeader: { ...header, away: false } } });
    const drawn = phone.el.querySelector('.page-canvas') ?? phone.el.firstElementChild;
    const asks = () => phone.calls.filter(c => c === 'GET /breaks').length, before = asks();
    phone.act(() => phone.useStore.setState({ feedHeader: { ...header, away: true } }));
    await phone.settle();
    check('the computer back on a day off: the stream stays while the days off are asked for again', phone.el.contains(drawn) && phone.text() === words && asks() === before + 1, [phone.text(), before, asks()]);
    phone.state.hold = null;
    phone.state.release();
    await phone.settle();
    check('…and then the card is there', !!phone.named('End my days off'), phone.text());
    phone.act(() => phone.useStore.setState({ feedHeader: { ...header, date: day(3), away: false } }));
    await phone.settle();
    check('the computer gone again, on their last day it stays', !!phone.named('End my days off'), phone.text());
    phone.act(() => phone.useStore.setState({ feedHeader: { ...header, date: day(4), away: false } }));
    await phone.settle();
    check('…and the day after, the stream is back', !phone.named('End my days off') && phone.text() === words, phone.text());
    phone.close();
}

section('3. Settings');
{
    const p = await page('DaysOffSettings', { active: true });
    await p.press('Add days off');
    check('the new row takes the focus', p.focused().type === 'date' && p.focused() === p.el.querySelector('input'));
    check('nothing to save without dates', p.named('Save').disabled);
    await p.fill(1, day(3));
    check('one date alone: it asks for both', p.text().includes('Choose a first and a last day') && p.named('Save').disabled, p.text());
    await p.fill(0, day(5));
    check('the last before the first: it says so', p.text().includes('The last day is before the first day') && p.named('Save').disabled, p.text());
    await p.fill(0, day(2)); await p.fill(1, day(11));
    check('what the dates do is said before Save, and nothing is written', p.text().includes('195') && p.text().includes('10 days off') && !p.writes.length, [p.text(), p.writes]);
    p.state.hold = '/breaks/preview';
    await p.fill(1, day(12));
    const early = p.named('Save').disabled;
    p.state.hold = null;
    await p.act(async () => { p.state.release(); }); await p.settle();
    check('other dates: Save waits until what they do is on screen', early && !p.named('Save').disabled, p.text());
    await p.fill(1, day(11));
    await p.press('Save');
    check('Save sends both dates, once', JSON.stringify(p.writes) === JSON.stringify([`POST /breaks ${JSON.stringify({ first: day(2), last: day(11) })}`]), p.writes);
    check('the row is in the list and the form is gone', !p.el.querySelector('input') && !!p.named('Remove days off'));
    p.close();
    const no = await page('DaysOffSettings', { active: true }, { refuse: 'Some of these days are already days off.' });
    await no.press('Add days off'); await no.fill(0, day(2)); await no.fill(1, day(4));
    check('refused dates say why and cannot be saved', no.el.querySelector('[aria-live]')?.textContent.includes('already days off') && no.named('Save').disabled, no.text());
    const taken = await page('DaysOffSettings', { active: true }, { refuse: 'taken', data: { breaks: [{ id: 1, first: day(1), last: day(3) }], current: null, catchUp: null } });
    await taken.press('Add days off'); await taken.fill(0, day(2)); await taken.fill(0, day(3));
    check('a first day alone is one day off: the last day follows it', [...taken.el.querySelectorAll('input')].map(i => i.value).join() === [day(3), day(3)].join(), taken.text());
    const stuck = taken.named('Save').disabled;
    await taken.press('Remove days off');
    check('the days in the way taken out: Save is free again', stuck && !taken.named('Save').disabled, taken.text());
    taken.close();
    const soon = await page('Early', { first: day(2), last: day(4) }, { data: { breaks: [], current: null, catchUp: null, hold: '/breaks' } });
    const before = soon.text();
    soon.state.hold = null;
    await soon.press('Add');
    check('a write answered before the first look is the first look', before.endsWith('waiting') && soon.text().endsWith('answered'), [before, soon.text()]);
    soon.close();
    no.named('Cancel').focus();
    await no.press('Cancel');
    check('Cancel leaves without a write', !no.el.querySelector('input') && !no.writes.length, no.writes);
    check('…and the keyboard stands on "Add days off", not at the top of the page', no.focused() === no.named('Add days off'), no.focused()?.tagName);
    no.close();
    const out = await page('DaysOffSettings', { active: true }, { data: { breaks: [{ id: 1, first: day(1), last: day(3) }], current: null, catchUp: null } });
    check('opening the list takes no focus', out.focused() === out.body, out.focused()?.tagName);
    out.named('Remove days off').focus();
    await out.press('Remove days off');
    check('the last row taken out: the same', out.focused() === out.named('Add days off'), out.focused()?.tagName);
    out.close();
    const both = await page('DaysOffSettings', { active: true }, { data: { breaks: [{ id: 1, first: day(1), last: day(3) }], current: null, catchUp: null } });
    await both.press('Add days off');
    both.named('Remove days off').focus();
    await both.press('Remove days off');
    check('…and with a new row open, to its first date', both.focused() === both.el.querySelector('input'), both.focused()?.tagName);
    both.close();
    const typed = await page('DaysOffSettings', { active: true }, { refuse: 'Choose a first and a last day.' });
    await typed.press('Add days off'); await typed.fill(0, `0002${day(2).slice(4)}`); const alone = typed.text(); await typed.fill(1, day(4));
    check('a year half typed is asked about nowhere and called wrong nowhere', !typed.reads.some(r => r.includes('preview')) && !`${alone}${typed.text()}`.includes('Choose a first') && typed.named('Save').disabled, [typed.reads, typed.text()]);
    typed.close();
    const course = { projectId: 5, name: 'Dutch', unit: 'topics', before: 3, after: 4, best: 6, deadline: day(60) };
    for (const [label, fits, says] of [['every date holds: it says so', true, true], ['too early to tell: it promises nothing', null, false]]) {
        const look = await page('DaysOffSettings', { active: true }, { preview: { effects: [{ ...course, best: fits ? 6 : null, fits }], waiting: { back: day(12), cards: 195, days: 10 } } });
        await look.press('Add days off'); await look.fill(0, day(2)); await look.fill(1, day(11));
        check(label, look.text().includes('You still meet every deadline') === says && !look.text().includes('may not be done') && look.text().includes('195') && !look.named('Save').disabled, look.text());
        look.close();
    }
}

section('4. In a course’s plan');
{
    const trip = { id: 1, first: day(2), last: day(4) };
    const open = () => page('ScheduleModal', {}, {
        data: { breaks: [trip], current: null, catchUp: null },
        store: { showScheduleModal: true, scheduleModalProjectId: 5, projects: [{ id: 5, name: 'Dutch', start_date: day(-10), deadline: day(60), study_days: '[1,2,3,4,5]', status: 'active' }] },
    });
    const p = await open();
    p.state.breaks.push({ id: 2, first: day(20), last: day(22) }); // another computer's
    p.named('Remove days off').focus();
    await p.press('Remove days off');
    check('a row taken out: the keyboard goes to "Add days off"', p.focused() === p.named('Add days off'), p.focused()?.tagName);
    await p.press('Add days off'); await p.fillOff(1, day(6));
    check('half a row stops Save', p.named('Save').disabled, p.text().slice(-300));
    await p.fillOff(0, day(3));
    check('new days are looked at without the ones taken out', p.reads.at(-1).includes('without=1') && !p.named('Save').disabled, p.reads.at(-1));
    p.state.refuseWrite = 'No room';
    await p.press('Save');
    check('refused: the days it would have taken out are still there', p.state.breaks.map(b => b.id).join() === '1,2' && !p.named('Save').disabled, p.state.breaks);
    p.state.refuseWrite = null;
    p.writes.length = 0;
    await p.press('Save');
    check('Save takes out the one removed and adds the new one in one write, nothing else', JSON.stringify(p.writes) === JSON.stringify([`POST /breaks ${JSON.stringify({ first: day(3), last: day(6), without: [1] })}`]), p.writes);
    p.close();
    const gone = await open();
    // Only 3 and 4 moved: 1 holds them, 2 is a note, 5 is done, 6 stays.
    const rows = (a, b) => [[1, null, a], [2, 1, a, { is_note: 1 }], [3, 1, a], [4, 1, b], [5, 1, b, { status: 'completed' }], [6, 1, day(9)]].map(([id, parent_id, scheduled_end, more]) => ({ id, parent_id, scheduled_end, status: 'not_started', ...more }));
    gone.state.rows = [rows(day(2), day(5)), rows(day(3), day(12))];
    await gone.press('Remove days off'); await gone.press('Save');
    check('one taken out and none added: that alone is sent', String(gone.writes) === 'POST /breaks {"without":[1]}', gone.writes);
    const said = gone.useStore.getState().toasts.at(-1);
    check('the toast says how many topics moved in this course and its new last day', said?.message === 'Plan saved' && /^2 topics moved in this course\. .*Jun 22/.test(said.details), said);
    gone.close();
    const both = await open();
    // The days off move topic 3, the new end date topic 4: read once more in between, the line would say one.
    both.state.rows = [rows(day(2), day(5)), rows(day(3), day(5))];
    both.state.planned = rows(day(3), day(12));
    await both.press('Remove days off'); await both.fill(1, day(50)); await both.press('Save');
    const once = both.useStore.getState().toasts.filter(t => t.message === 'Plan saved');
    check('dates and days off saved together: one line counts what both moved', both.writes.map(w => w.split(' ')[1]).join() === '/breaks,/projects/5/schedule' && once.length === 1 && /^2 topics moved in this course\. .*Jun 22/.test(once[0].details), [both.writes, once]);
    both.close();
    const alone = await open();
    alone.state.rows = [rows(day(2), day(5))];
    alone.state.planned = rows(day(3), day(12));
    await alone.fill(1, day(50)); await alone.press('Save');
    check('…and dates alone, which move no other course, say only how many', /^2 topics moved\. /.test(alone.useStore.getState().toasts.at(-1)?.details), alone.useStore.getState().toasts);
    alone.close();
}

section('5. What the assistant proposes');
{
    const breaks = [{ first: day(2), last: day(11) }];
    const p = await page('BreakProposals', { breaks, catchUps: [] });
    check('nothing is written by showing it', !p.writes.length && p.text().includes('10 days off'), p.writes);
    await p.press('Add days off');
    check('the press adds them and says so', p.writes[0] === `POST /breaks ${JSON.stringify(breaks[0])}` && p.text().includes('Added'), p.writes);
    await p.press('Undo');
    check('Undo removes those days off', p.writes[1] === 'DELETE /breaks/7?whole=1' && !!p.named('Add days off'), p.writes);
    p.close();
    // As in a browser, where each state is drawn by itself: `act` would draw them as one.
    for (const [words, done, props, data] of [
        ['Add days off', 'Added', { breaks, catchUps: [] }, undefined],
        ['Set this pace', 'Pace set', { breaks: [], catchUps: [10] }, { breaks: [], current: null, catchUp: plan() }],
    ]) {
        const real = await page('BreakProposals', props, data && { data });
        const w = real.el.ownerDocument.defaultView;
        w.IS_REACT_ACT_ENVIRONMENT = false;
        const button = real.named(words), shown = [];
        new w.MutationObserver(() => shown.push(real.text())).observe(real.el, { childList: true, subtree: true, characterData: true });
        button.focus();
        button.dispatchEvent(new w.MouseEvent('click', { bubbles: true, detail: 0 }));
        for (let i = 0; i < 100 && !real.text().includes(done); i++) await new Promise(r => setTimeout(r, 10));
        check(`"${words}": the button pressed keeps the focus, and nothing says it was like this already`,
            real.text().includes(done) && real.focused() === button && button.isConnected && !shown.some(s => s.includes('Already like this')), [real.focused()?.tagName, shown.at(-1)]);
        real.close();
    }
    const running = { first: day(-9), last: day(9) };
    const long = await page('BreakProposals', { breaks: [running], catchUps: [] }, { data: { breaks: [{ id: 3, ...running }], current: null, catchUp: null } });
    check('days off that no press here added: nothing to press, so no Undo of what was set elsewhere', !long.el.querySelector('button') && long.text().includes('Already like this'), long.text());
    long.close();
    const wait = await page('BreakProposals', { breaks, catchUps: [] }, { data: { breaks: [], current: null, catchUp: null, hold: '/breaks/preview' } });
    const early = wait.named('Add days off').disabled;
    wait.state.hold = null;
    await wait.act(async () => { wait.state.release(); }); await wait.settle();
    check('the press waits until what the days do is on screen', early && !wait.named('Add days off').disabled && wait.text().includes('195'), wait.text());
    wait.close();
    const clash = await page('BreakProposals', { breaks, catchUps: [] }, { refuse: 'Some of these days are already days off.' });
    check('days that are days off already: it says so and offers no press', !clash.el.querySelector('button') && clash.text().includes('already days off'), clash.text());
    clash.close();
    const old = await page('BreakProposals', { breaks: [{ first: day(-9), last: day(-2) }], catchUps: [] });
    check('days that are over offer no press', !old.el.querySelector('button') && old.text().includes('8 days off'), old.text());
    old.close();

    const pace = await page('BreakProposals', { breaks: [], catchUps: [10] }, { data: { breaks: [], current: null, catchUp: plan() } });
    await pace.press('Set this pace');
    check('a pace is set on the press', pace.writes[0] === 'POST /breaks/spread {"days":10}' && pace.text().includes('Pace set'), pace.writes);
    await pace.press('Undo');
    check('Undo gives back the very plan from before', pace.writes[1] === 'POST /breaks/spread/undo {"from":"pace 10","to":"pace 8"}' && !!pace.named('Set this pace'), pace.writes);
    await pace.press('Set this pace');
    Object.assign(pace.state.catchUp, { days: 4, stored: 'pace 4', total: 100 }); // another window's
    const looks = pace.reads.filter(r => r.startsWith('/breaks/spread')).length;
    await pace.press('Undo');
    check('a pace chosen elsewhere since is not overwritten, and the box offers its press again', pace.state.catchUp.stored === 'pace 4' && !!pace.named('Set this pace') && !pace.text().includes('Pace set'), pace.text());
    check('…and what the pace asks is read again', pace.reads.filter(r => r.startsWith('/breaks/spread')).length > looks);
    pace.close();
    const same = await page('BreakProposals', { breaks: [], catchUps: [10] }, { data: { breaks: [], current: null, catchUp: plan({ days: 10 }) } });
    check('a pace already in force offers no press', !same.el.querySelector('button') && same.text().includes('Already like this'), same.text());
    same.close();
    const none = await page('BreakProposals', { breaks: [], catchUps: [10] });
    check('nothing to catch up: no box', none.el.textContent === '', none.text());
    none.close();
}

section('6. A lesson part written again');
{
    const part = (key, partIndex) => ({ key, kind: 'lesson', saved: true, nodeId: 1, nodeTitle: 'Light', projectId: 1, projectName: 'Optics', partIndex, partCount: 2, markdown: `Text ${key}.`, degraded: false, source: 'generated', done: true });
    const reading = await page('FeedScreen', {}, { store: { feedScope: null, feedHeader: header, projects: [], projectsLoaded: true, feedLoading: false, feedCards: [part('a', 1), part('b', 2)] } });
    const second = [...reading.el.querySelectorAll('.chapter-section')].at(-1);
    reading.act(() => reading.useStore.setState({ feedCards: [part('c', 1), part('b', 2)] }));
    check('a new version of part 1 leaves part 2 on the page', second?.isConnected && reading.text().includes('Text c'), reading.text());
    reading.close();
}

console.log(`\ndays-off-screens-gates: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
