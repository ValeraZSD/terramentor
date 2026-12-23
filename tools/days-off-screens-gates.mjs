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
//   4. The assistant's proposals: nothing is written before the press, Undo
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
            import { CatchUpCard, DayOffCard } from './src/components/breaks/BreakCards';
            import { DaysOffSettings } from './src/components/breaks/DaysOffSection';
            import { BreakProposals } from './src/components/breaks/BreakProposals';
            const parts = { CatchUpCard, DayOffCard, DaysOffSettings, BreakProposals };
            window.__gate = { act, mount: (el, name, props) => {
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
async function page(name, props, { data = { breaks: [], current: null, catchUp: null }, preview, refuse } = {}) {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
    w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
    w.Element.prototype.scrollTo = function () { };
    w.Element.prototype.scrollIntoView = function () { };
    w.IS_REACT_ACT_ENVIRONMENT = true;
    Object.assign(w, { MessageChannel, Response, TextDecoder, TextEncoder, ReadableStream });
    const state = structuredClone(data);
    const writes = [];
    w.fetch = async (url, init = {}) => {
        const [path, method] = [String(url).replace(/^.*\/api/, ''), init.method ?? 'GET'];
        const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
        if (method !== 'GET') writes.push(`${method} ${path}${init.body ? ` ${init.body}` : ''}`);
        if (path.startsWith('/breaks/preview')) return refuse ? answer({ error: refuse }, 400) : answer(preview ?? { effects: [], waiting: { back: day(12), cards: 195, days: 10 } });
        if (path.startsWith('/breaks/spread')) {
            if (method === 'GET') return answer({ days: Number(/days=(\d+)/.exec(path)[1]), studyDays: 10, perDay: 19, until: day(9), coming: 40 });
            state.catchUp.days = JSON.parse(init.body).days;
        } else if (method === 'POST' && path === '/breaks') state.breaks.push({ id: 7, ...JSON.parse(init.body) });
        else if (method === 'DELETE') state.breaks = [];
        return answer(path.startsWith('/breaks') ? state : []);
    };
    w.eval(bundle);
    const { act, mount } = w.__gate;
    const el = w.document.getElementById('root');
    const settle = () => act(async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); });
    mount(el, name, props);
    await settle();
    const named = (words) => [...el.querySelectorAll('button, [role=radio]')].find(b => (b.getAttribute('aria-label') ?? b.textContent).trim().startsWith(words));
    return {
        el, writes, named,
        text: () => el.textContent.replace(/\s+/g, ' '),
        press: async (words) => { const b = named(words); if (!b) throw new Error(`no "${words}" in ${el.textContent}`); act(() => b.dispatchEvent(new w.MouseEvent('click', { bubbles: true, detail: 1 }))); await settle(); },
        fill: async (i, value) => {
            const input = el.querySelectorAll('input[type=date]')[i];
            act(() => { Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(input, value); input.dispatchEvent(new w.Event('input', { bubbles: true })); });
            await settle();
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
    const p = await page('DayOffCard', { off: { id: 1, first: day(-1), last: day(3) }, busy: false, onBack: () => seen.push('end'), onStudy: () => seen.push('today') });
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
    await p.fill(0, day(2)); await p.fill(1, day(11));
    check('what the dates do is said before Save, and nothing is written', p.text().includes('195') && p.text().includes('10 days off') && !p.writes.length, [p.text(), p.writes]);
    await p.press('Save');
    check('Save sends both dates, once', JSON.stringify(p.writes) === JSON.stringify([`POST /breaks ${JSON.stringify({ first: day(2), last: day(11) })}`]), p.writes);
    check('the row is in the list and the form is gone', !p.el.querySelector('input') && !!p.named('Remove days off'));
    p.close();
    const no = await page('DaysOffSettings', { active: true }, { refuse: 'Some of these days are already days off.' });
    await no.press('Add days off'); await no.fill(0, day(2)); await no.fill(1, day(4));
    check('refused dates say why and cannot be saved', no.el.querySelector('[role=alert]')?.textContent.includes('already days off') && no.named('Save').disabled, no.text());
    await no.press('Cancel');
    check('Cancel leaves without a write', !no.el.querySelector('input') && !no.writes.length, no.writes);
    no.close();
}

section('4. What the assistant proposes');
{
    const breaks = [{ first: day(2), last: day(11) }];
    const p = await page('BreakProposals', { breaks, catchUps: [] });
    check('nothing is written by showing it', !p.writes.length && p.text().includes('10 days off'), p.writes);
    await p.press('Add days off');
    check('the press adds them and says so', p.writes[0] === `POST /breaks ${JSON.stringify(breaks[0])}` && p.text().includes('Added'), p.writes);
    await p.press('Undo');
    check('Undo removes those days off', p.writes[1] === 'DELETE /breaks/7' && !!p.named('Add days off'), p.writes);
    p.close();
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
