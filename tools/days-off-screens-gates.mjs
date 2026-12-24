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
            import { rateCard } from './src/offline/ratings';
            import { sendNow } from './src/offline/answerSender';
            const TodayCard = () => createElement(BreakCard, { breaks: useBreaks(true) });
            const parts = { TodayCard, ScheduleModal, CatchUpCard, DayOffCard, DaysOffSettings, BreakProposals };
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

const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const plan = (over = {}) => ({
    total: 142, begun: false, days: 8, todayLeft: 23,
    options: [
        { days: 1, studyDays: 1, perDay: 142, until: day(0), coming: 0 },
        { days: 4, studyDays: 4, perDay: 40, until: day(3), coming: 15 },
        { days: 8, studyDays: 8, perDay: 23, until: day(7), coming: 35 },
    ],
    ...over,
});

/** One page: a component, and the answers `/api/breaks` gives. */
async function page(name, props, { data = { breaks: [], current: null, catchUp: null }, preview, refuse, store } = {}) {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
    w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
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
            state.catchUp.days = JSON.parse(init.body).days;
        } else if (method === 'POST' && path === '/breaks') state.breaks.push({ id: 7, ...JSON.parse(init.body) });
        else if (method === 'DELETE') state.breaks = state.breaks.filter(b => b.id !== parseInt(path.split('/').at(-1)));
        return answer(path.startsWith('/breaks') ? state : []);
    };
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
        el, state, writes, reads, calls, named, act, rateCard, sendNow, body: w.document.body,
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
    const today = await page('TodayCard', {}, { data: { breaks: [], current: null, catchUp: plan() }, store: { feedScope: null, feedHeader: { date: day(0), stats: {} } } });
    await today.press('Start with');
    const before = today.reads.filter(r => r.startsWith('/feed')).length;
    const leave = [...today.body.querySelectorAll('button')].find(b => /^(Close|Done|Back|Exit|End)/.test((b.getAttribute('aria-label') ?? b.textContent).trim()));
    await today.act(async () => { leave?.click(); for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); });
    check('after the session Today is read again: a card reviewed there is not asked twice', !!leave && today.reads.filter(r => r.startsWith('/feed')).length > before, [leave?.textContent, today.reads, today.body.textContent.slice(0, 300)]);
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

section('2. A day off');
{
    const seen = [];
    const p = await page('DayOffCard', { off: { id: 1, first: day(-1), last: day(3), back: day(7) }, busy: false, onBack: () => seen.push('end'), onStudy: () => seen.push('today') });
    check('it names the day the server says, after every day off in a row', p.text().includes(new Date(day(7) + 'T00:00:00Z').toLocaleDateString('en', { month: 'long', day: 'numeric', timeZone: 'UTC' })), p.text());
    await p.press('Study just today'); await p.press('End my days off');
    check('study only today, or end them', JSON.stringify(seen) === '["today","end"]', seen);
    p.close();
}

section('3. Settings');
{
    const p = await page('DaysOffSettings', { active: true });
    await p.press('Add days off');
    check('the new row takes the focus', p.focused().type === 'date' && p.focused() === p.el.querySelector('input'));
    check('nothing to save without dates', p.named('Save').disabled);
    await p.fill(0, day(5));
    check('one date alone: it asks for both', p.text().includes('Choose a first and a last day') && p.named('Save').disabled, p.text());
    await p.fill(1, day(3));
    check('the last before the first: it says so', p.text().includes('The last day is before the first day') && p.named('Save').disabled, p.text());
    await p.fill(0, day(2)); await p.fill(1, day(11));
    check('what the dates do is said before Save, and nothing is written', p.text().includes('195') && p.text().includes('10 days off') && !p.writes.length, [p.text(), p.writes]);
    await p.press('Save');
    check('Save sends both dates, once', JSON.stringify(p.writes) === JSON.stringify([`POST /breaks ${JSON.stringify({ first: day(2), last: day(11) })}`]), p.writes);
    check('the row is in the list and the form is gone', !p.el.querySelector('input') && !!p.named('Remove days off'));
    p.close();
    const no = await page('DaysOffSettings', { active: true }, { refuse: 'Some of these days are already days off.' });
    await no.press('Add days off'); await no.fill(0, day(2)); await no.fill(1, day(4));
    check('refused dates say why and cannot be saved', no.el.querySelector('[aria-live]')?.textContent.includes('already days off') && no.named('Save').disabled, no.text());
    const taken = await page('DaysOffSettings', { active: true }, { refuse: 'taken', data: { breaks: [{ id: 1, first: day(1), last: day(3) }], current: null, catchUp: null } });
    await taken.press('Add days off'); await taken.fill(0, day(2)); await taken.fill(1, day(4));
    const stuck = taken.named('Save').disabled;
    await taken.press('Remove days off');
    check('the days in the way taken out: Save is free again', stuck && !taken.named('Save').disabled, taken.text());
    taken.close();
    await no.press('Cancel');
    check('Cancel leaves without a write', !no.el.querySelector('input') && !no.writes.length, no.writes);
    no.close();
}

section('4. In a course’s plan');
{
    const trip = { id: 1, first: day(2), last: day(4) };
    const p = await page('ScheduleModal', {}, {
        data: { breaks: [trip], current: null, catchUp: null },
        store: { showScheduleModal: true, scheduleModalProjectId: 5, projects: [{ id: 5, name: 'Dutch', start_date: day(-10), deadline: day(60), study_days: '[1,2,3,4,5]', status: 'active' }] },
    });
    p.state.breaks.push({ id: 2, first: day(20), last: day(22) }); // another computer's
    await p.press('Remove days off');
    await p.press('Add days off'); await p.fillOff(0, day(3));
    check('half a row stops Save', p.named('Save').disabled, p.text().slice(-300));
    await p.fillOff(1, day(6));
    check('new days are looked at without the ones taken out', p.reads.at(-1).includes('without=1') && !p.named('Save').disabled, p.reads.at(-1));
    const asked = p.calls.length;
    await p.press('Save');
    check('Save asks about the new days before it takes any out', /^GET \/breaks\/preview.*without=1/.test(p.calls[asked]), p.calls.slice(asked));
    check('Save takes out the one removed and adds the new one, nothing else', JSON.stringify(p.writes) === JSON.stringify(['DELETE /breaks/1', `POST /breaks ${JSON.stringify({ first: day(3), last: day(6) })}`]), p.writes);
    p.close();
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
    const running = { first: day(-9), last: day(9) };
    const long = await page('BreakProposals', { breaks: [running], catchUps: [] }, { data: { breaks: [{ id: 3, ...running }], current: null, catchUp: null } });
    await long.press('Undo');
    check('Undo of days off added long ago leaves the days that passed', long.writes[0] === 'DELETE /breaks/3', long.writes);
    long.close();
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
    check('Undo sets the pace from before', pace.writes[1] === 'POST /breaks/spread {"days":8}', pace.writes);
    pace.close();
    const same = await page('BreakProposals', { breaks: [], catchUps: [10] }, { data: { breaks: [], current: null, catchUp: plan({ days: 10 }) } });
    check('a pace already in force offers no press', !same.el.querySelector('button') && same.text().includes('Already like this'), same.text());
    same.close();
    const none = await page('BreakProposals', { breaks: [], catchUps: [10] });
    check('nothing to catch up: no box', none.el.textContent === '', none.text());
    none.close();
}

console.log(`\ndays-off-screens-gates: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
