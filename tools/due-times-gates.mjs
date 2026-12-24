#!/usr/bin/env node
/**
 * The number of reviews a phone shows is the number the app shows.
 *
 *   node tools/due-times-gates.mjs
 *
 * GET /api/due-times (server/dueTimes.js) hands out how many reviews are owed
 * now and when the later ones come due, and a phone counts from that with no
 * connection. The all-courses review screen (/review) opens from it. So:
 *
 *   1. the list is what this suite works out itself from the cards it wrote:
 *      cards of active courses, none removed, never studied or set aside;
 *   2. `owed` is Today's number, and the phone's sum for a later moment is
 *      what Today says when that moment has come;
 *   3. the review screen shows that number, its courses add up to it, and its
 *      session holds exactly those cards, no new ones;
 *   4. after a session it shows what is left, with nothing left when the next
 *      review is due, and a refused load is never "nothing to review"; it
 *      looks again when that review comes due, until it is there;
 *   5. the topics the plan has for each day are Today's too: its number now,
 *      and for a later day what Today says once that day has come; the top of
 *      Today names those same topics;
 *   6. the list is capped and read through the due-date index.
 *
 * The real app over HTTP and the real screen in jsdom, on a scratch library.
 * No model, no network.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const scratch = mkdtempSync(join(tmpdir(), 'due-times-gates-'));
process.env.DATA_DIR = scratch;
process.env.DB_PATH = join(scratch, 'gates.db');
process.env.VAULT_ROOT = join(scratch, 'vault');

const { default: db } = await import('../server/database.js');
const { createApp } = await import('../server/app.js');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const same = (label, got, want) => check(label, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

const srv = createApp().listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const get = async (path) => {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}${path}`);
    return r.ok ? r.json() : { status: r.status };
};

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const topic = (name, status = 'active') => {
    const project = Number(db.prepare('INSERT INTO projects (name, status) VALUES (?, ?)').run(name, status).lastInsertRowid);
    const node = Number(db.prepare("INSERT INTO nodes (project_id, title) VALUES (?, 'Topic')").run(project).lastInsertRowid);
    return { project, node, name, live: status === 'active' };
};
const put = db.prepare('INSERT INTO flashcards (node_id, front, back, next_review, last_reviewed, review_count, last_interval) VALUES (?, ?, ?, ?, ?, ?, 3)');
/** The suite's own record of every card: when it is due, and whether it counts at all. */
const cards = [];
const add = (course, dueMs, { counts = course.live, met = true } = {}) => {
    const due = dueMs === null ? null : new Date(dueMs).toISOString();
    const id = Number(put.run(course.node, `card ${cards.length}`, 'back', due, met ? new Date(Date.now() - 9 * DAY).toISOString() : null, met ? 1 : 0).lastInsertRowid);
    cards.push({ id, project: course.project, due: dueMs, counts: counts && dueMs !== null });
    return id;
};

const spanish = topic('Spanish'), physics = topic('Physics');
const finished = topic('Finished', 'completed'), archived = topic('Archived', 'archived'), deleted = topic('Deleted');
deleted.live = false;
const now = Date.now();
// A whole minute some way off: three cards inside it, the last one on its last instant.
const minute = Math.ceil(now / MIN) * MIN + 30 * MIN;
for (const at of [now - 3 * DAY, now - 1500, minute + 1, minute + 20_500, now + 20 * DAY, now + 59 * DAY, now + 61 * DAY]) add(spanish, at);
for (const at of [now - 2 * HOUR, minute + MIN, now + 5 * HOUR]) add(physics, at);
for (const course of [finished, archived, deleted]) for (const at of [now - DAY, now + HOUR]) add(course, at);
add(spanish, null, { met: false });
// Set aside after a report: its date is moved to the year 9999.
add(physics, Date.parse('9999-12-31T00:00:00.000Z'));
const removed = add(spanish, now - DAY, { counts: false });
const REMOVED_AT = new Date().toISOString();
db.prepare('UPDATE flashcards SET deleted_at = ? WHERE id = ?').run(REMOVED_AT, removed);
db.prepare('UPDATE projects SET deleted_at = ? WHERE id = ?').run(REMOVED_AT, deleted.project);
// A date without an answer behind it still counts as due on Today, so it does here.
add(physics, now - 4 * HOUR, { met: false });

const countable = () => cards.filter((c) => c.counts);
const owedAt = (ms) => countable().filter((c) => c.due <= ms);

console.log('\nthe list');
{
    const got = await get('/api/due-times');
    const at = Date.parse(got.at);
    check('it says when it was read', got.v === 1 && Math.abs(at - Date.now()) < 5000, JSON.stringify(got).slice(0, 200));
    same('owed: every review due by then in an active course', got.owed, owedAt(at).length);
    const byMinute = new Map();
    for (const c of countable()) {
        if (c.due <= at || c.due > at + 60 * DAY) continue;
        const m = Math.ceil(c.due / MIN) * 60;
        byMinute.set(m, (byMinute.get(m) ?? 0) + 1);
    }
    same('due: the later ones for 60 days, by the minute they are all due in, in order', got.due, [...byMinute].sort((a, b) => a[0] - b[0]));
    check('…three cards of two courses in one minute are one entry', got.due?.some(([m, n]) => m === (minute + MIN) / 1000 && n === 3));
    check('until is 60 days on', Math.abs(got.until * 1000 - (at + 60 * DAY)) <= MIN, String(got.until));
}

console.log("\nToday's number");
{
    const list = await get('/api/due-times');
    same('owed is what Today says now', list.owed, (await get('/api/today')).totals.dueFlashcards);
    // The clock is moved by moving every card the other way.
    const shift = db.prepare("UPDATE flashcards SET next_review = ? WHERE id = ?");
    for (const [word, ahead] of [['40 minutes', 40 * MIN], ['6 hours', 6 * HOUR], ['21 days', 21 * DAY], ['60 days', 60 * DAY - HOUR]]) {
        const start = Date.now();
        for (const c of cards) if (c.due !== null && c.due < Date.parse('9000-01-01')) shift.run(new Date(c.due - ahead).toISOString(), c.id);
        const today = (await get('/api/today')).totals.dueFlashcards;
        const phone = list.owed + (list.due ?? []).filter(([m]) => m * 1000 <= start + ahead).reduce((n, [, k]) => n + k, 0);
        same(`${word} later the phone's sum is what Today says then`, phone, today);
    }
    for (const c of cards) if (c.due !== null) shift.run(new Date(c.due).toISOString(), c.id);
}

/** /review as the app draws it, its requests answered by the scratch server unless `refuse`. */
const bundle = await esbuild.build({
    stdin: {
        contents: `
            import ReviewView from './src/components/ReviewView';
            import { MemoryRouter } from 'react-router-dom';
            import { createElement, act } from 'react'; import { createRoot } from 'react-dom/client';
            window.__screen = { act, open: (el) => { const r = createRoot(el); act(() => r.render(createElement(MemoryRouter, { initialEntries: ['/review'] }, createElement(ReviewView)))); return () => act(() => r.unmount()); } };`,
        resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' }, loader: { '.css': 'empty', '.svg': 'dataurl' },
}).then((b) => b.outputFiles[0].text, () => '');
/** `ahead`: how far the page's clock is ahead of the server's. Waits of a second or more end when `wake` says so. */
async function openScreen({ refuse = false, ahead = 0 } = {}) {
    const w = new JSDOM('<!doctype html><body><main id="main-content"></main></body>', { url: 'http://localhost/review', runScripts: 'outside-only', pretendToBeVisual: true }).window;
    w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
    w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    w.Date.now = () => Date.now() + ahead;
    const sleeping = new Map(), { setTimeout: start, clearTimeout: stop } = w;
    let turn = 0;
    w.setTimeout = (run, ms = 0, ...rest) => { if (ms < 1000) return start.call(w, run, ms, ...rest); sleeping.set(--turn, { run, ms }); return turn; };
    w.clearTimeout = (id) => { if (!sleeping.delete(id)) stop.call(w, id); };
    const server = { refuse, gone: false };
    w.fetch = (url, { signal: _, ...init } = {}) => (server.gone ? Promise.reject(new TypeError('Failed to fetch')) : server.refuse && String(url).startsWith('/api/review')
        ? Promise.resolve(new Response('{"error":"The library is locked."}', { status: 500, headers: { 'content-type': 'application/json' } }))
        : fetch(new URL(url, `http://127.0.0.1:${srv.address().port}`), init));
    w.eval(bundle);
    const close = w.__screen?.open(w.document.getElementById('main-content'));
    const text = () => w.document.body.textContent.replace(/\s+/g, ' ');
    const until = async (cond) => {
        for (let i = 0; i < 100 && !cond(); i++) await w.__screen?.act(() => new Promise((r) => setTimeout(r, 20)));
        return !!cond();
    };
    const button = (name) => [...w.document.querySelectorAll('button')].find((b) => name.test(b.getAttribute('aria-label') ?? b.textContent));
    const press = async (name) => { if (await until(() => button(name) && !button(name).disabled)) await w.__screen.act(async () => button(name).click()); };
    const wake = async () => {
        const due = [...sleeping.values()];
        sleeping.clear();
        await w.__screen.act(async () => { due.forEach((x) => x.run()); await new Promise((r) => setTimeout(r, 100)); });
        return due.map((x) => x.ms);
    };
    const show = async (visible) => {
        Object.defineProperty(w.document, 'visibilityState', { configurable: true, value: visible ? 'visible' : 'hidden' });
        await w.__screen.act(async () => { w.document.dispatchEvent(new w.Event('visibilitychange')); await new Promise((r) => setTimeout(r, 100)); });
    };
    return {
        w, server, wake, show, focused: () => w.document.activeElement?.tagName,
        text, until, press, heading: () => w.document.querySelector('main h1')?.textContent.replace(/\s+/g, ' ').trim(),
        rows: () => [...w.document.querySelectorAll('main li')].map((li) => li.textContent.trim()), close: () => { close?.(); w.close(); },
    };
}

console.log('\nthe review screen');
{
    const want = owedAt(Date.now());
    const start = await get('/api/review');
    same('it shows the same number', start.owed, want.length);
    same('…from the courses it comes from, and only those', start.courses?.map((c) => [c.id, c.name, c.owed]),
        [spanish, physics].map((p) => [p.project, p.name, want.filter((c) => c.project === p.project).length]));
    const session = await get('/api/flashcards/due?only=reviews');
    same('its session holds exactly those cards, longest due first', Array.isArray(session) && session.map((c) => c.id),
        want.sort((a, b) => a.due - b.due).map((c) => c.id));
    check('…each with its course', Array.isArray(session) && session.every((c) => c.project_name && c.node_title));

    const screen = await openScreen();
    const says = (n) => screen.until(() => screen.heading() === `${n} to review`);
    check('drawn, its heading is that number', await says(want.length), screen.heading());
    same('…over a row for each course with its share', screen.rows(), [spanish, physics].map((p) => `${p.name}${want.filter((c) => c.project === p.project).length}`));
    await screen.press(/^Start$/);
    check('its session is that many cards, the new one not among them', await screen.until(() => screen.text().includes(`1 / ${want.length}`)), screen.text().slice(-300));
    await screen.press(/^Reveal/);
    await screen.press(/^Good/);
    await screen.until(() => screen.text().includes(`2 / ${want.length}`));
    await screen.press(/^Close review$/);
    check('closed after one answer, it shows what is left', await says(want.length - 1), screen.heading());
    await screen.press(/^Start$/);
    await screen.until(() => screen.text().includes(`1 / ${want.length - 1}`));
    screen.w.history.back();
    check('Back ends a session and not the screen, with the focus on its number',
        await screen.until(() => !screen.text().includes(`1 / ${want.length - 1}`)) && await says(want.length - 1) && screen.focused() === 'H1', `${screen.focused()}: ${screen.heading()}`);
    screen.close();

    db.prepare('UPDATE flashcards SET next_review = ? WHERE next_review <= ?').run(new Date(now + 70 * DAY).toISOString(), new Date().toISOString());
    const none = await get('/api/review');
    same('nothing to review: no courses, and when the next one is due', [none.owed, none.courses, Date.parse(none.next)], [0, [], minute + 1]);
    const empty = await openScreen();
    const clock = new Date(minute + 1).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' });
    check('drawn, it says so and at what time', await empty.until(() => empty.heading() === 'Nothing to review' && empty.text().includes(clock)), `${clock}: ${empty.text().slice(0, 200)}`);
    empty.close();

    const card = cards.find((c) => c.due === minute + 1).id;
    const comesDue = (yes) => db.prepare('UPDATE flashcards SET next_review = ? WHERE id = ?').run(new Date(yes ? Date.now() - 1000 : minute + 1).toISOString(), card);
    // What happens before the waits end; the tab case is looked at without that.
    for (const [label, ahead, meanwhile, waited = true] of [
        ['when it is due, it is there', 0, async () => comesDue(true)],
        ['…with the page\'s clock ahead', 2 * HOUR, async (s) => { await s.wake(); comesDue(true); }],
        ['…after a look the server refused', 0, async (s) => { s.server.refuse = true; await s.wake(); s.server.refuse = false; comesDue(true); }],
        ['…on the way back to the tab', 0, async (s) => { await s.show(false); comesDue(true); await s.show(true); }, false],
        ['…when the server can be reached again', 0, async (s) => { s.server.gone = true; await s.show(true); comesDue(true); s.server.gone = false; }],
    ]) {
        const s = await openScreen({ ahead });
        const before = await s.until(() => s.heading() === 'Nothing to review');
        await meanwhile(s);
        const waits = waited ? await s.wake() : [];
        check(label, before && await s.until(() => s.heading() === '1 to review') && (!ahead || Math.min(...waits) >= 5000), `${s.heading()}, after waits of ${waits} ms`);
        s.close();
        comesDue(false);
    }

    // As the store says it when a rating that waited on this device has been sent (utils/dueChanged.ts).
    comesDue(true);
    const sent = await openScreen();
    const old = await sent.until(() => sent.heading() === '1 to review');
    comesDue(false);
    for (let i = 0; i < 3; i++) sent.w.dispatchEvent(new sent.w.Event('terramentor:due-changed'));
    check('a kept rating that reaches the server is no longer in the number', old && await sent.until(() => sent.heading() === 'Nothing to review'), sent.heading());
    sent.close();

    const refused = await openScreen({ refuse: true });
    check('a refused load says so with a way to retry, never "nothing"', await refused.until(() => /Try again/.test(refused.text())) && !/Nothing/.test(refused.text()), refused.text().slice(0, 200));
    refused.close();
    db.prepare("UPDATE flashcards SET next_review = '9999-12-31T00:00:00.000Z' WHERE next_review IS NOT NULL").run();
    same('…and a card set aside is not a next one', (await get('/api/review')).next, null);
}

console.log('\nthe topics planned for each day');
{
    const ZONE = 'Pacific/Kiritimati'; // Always a day or more ahead of UTC-10, so a wrong zone shows.
    const as = async (path, zone = ZONE) => (await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { headers: { 'X-Time-Zone': zone } })).json();
    const dateIn = (zone, ms = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(ms);
    const plus = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
    const today = dateIn(ZONE);
    const setPlan = db.prepare('UPDATE projects SET start_date = ?, deadline = ?, study_days = ? WHERE id = ?');
    const setDates = db.prepare('UPDATE nodes SET scheduled_start = ?, scheduled_end = ? WHERE id = ?');
    const ALL_WEEK = [1, 2, 3, 4, 5, 6, 7];
    /** A course of `n` equal topics, planned from `from` to `to` days from today. */
    const planned = (name, n, from, to, { days = ALL_WEEK, status = 'active' } = {}) => {
        const id = Number(db.prepare('INSERT INTO projects (name, status) VALUES (?, ?)').run(name, status).lastInsertRowid);
        const topics = Array.from({ length: n }, (_, i) => Number(db.prepare('INSERT INTO nodes (project_id, title, position) VALUES (?, ?, ?)').run(id, `${name} ${i}`, i).lastInsertRowid));
        const plan = { id, topics, from, to, days };
        setPlan.run(plus(today, from), plus(today, to), JSON.stringify(days), id);
        return plan;
    };
    const days = async () => (await as('/api/due-times')).topics;
    const none = await days();
    same('no course with dates: a zero for each day from the learner\'s today', [none?.from, new Set(none?.days).size, none?.days?.[0]], [today, 1, 0]);
    const LAST = (none?.days?.length ?? 1) - 1;
    check('…for two weeks, so that no weekend is the last a phone knows', LAST === 13, String(LAST + 1));
    same('…which is another date in another zone', (await as('/api/due-times', 'Pacific/Honolulu')).topics?.from, dateIn('Pacific/Honolulu'));

    const even = planned('Even', 10, 0, 4);
    same('ten topics over five days: two today', (await days())?.days[0], 2);
    db.prepare("INSERT INTO nodes (project_id, parent_id, title, is_note) VALUES (?, ?, 'A note', 1)").run(even.id, even.topics[0]);
    planned('Archived plan', 10, 0, 4, { status: 'archived' });
    same('…a note and an archived course add none', (await days())?.days[0], 2);

    const weekday = ((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
    const later = planned('From tomorrow', 6, 1, 3);
    const gaps = planned('Not today', 4, -3, 20, { days: ALL_WEEK.filter((d) => d !== weekday) });
    const over = planned('Over', 5, -20, -2);
    // Dates of its own and no window, as an import has them: one for today and tomorrow, one that was yesterday's.
    const own = planned('Own dates', 3, 0, 1);
    setPlan.run(null, null, null, own.id);
    const ownDates = [[0, 1], [-4, -1], [1, 1]];
    const shiftOwn = (by) => own.topics.forEach((id, i) => setDates.run(...ownDates[i].map((d) => plus(today, d - by)), id));
    shiftOwn(0);
    db.prepare("UPDATE nodes SET status = 'completed', completed_at = ? WHERE id = ?").run(new Date(Date.now() - 3 * DAY).toISOString(), even.topics[0]);

    const got = await days();
    same('today is what Today says', got?.days[0], (await as('/api/today')).totals.today);
    // The page opened from the phone's "3 topics for today" says the same three, by name.
    const onToday = async () => (await as('/api/feed/header')).topics;
    const shown = await onToday();
    const listed = (await as('/api/today')).projects.flatMap((p) => p.todayTasks.map((t) => ({ nodeId: t.id, title: t.title, projectId: p.id, project: p.name })));
    const byId = (list) => [...(list ?? [])].sort((a, b) => a.nodeId - b.nodeId);
    same('…and the top of Today has those topics, each with its course', byId(shown), byId(listed));
    const review = Number(put.run(even.topics[1], 'Q', 'A', new Date(Date.now() - 60_000).toISOString(), new Date(Date.now() - 3 * DAY).toISOString(), 1).lastInsertRowid);
    const [counted, due] = [(await as('/api/feed/header')).reviews, (await as('/api/due-times')).owed];
    same('…and as many cards to review as the phone counts', [counted, due], [1, 1]);
    db.prepare('DELETE FROM flashcards WHERE id = ?').run(review);
    // The day is moved by moving every plan the other way, its days of the week with it.
    for (let ahead = 1; ahead <= LAST; ahead++) {
        for (const p of [even, later, gaps, over]) {
            setPlan.run(plus(today, p.from - ahead), plus(today, p.to - ahead), JSON.stringify(p.days.map((d) => ((d - ahead + 13) % 7) + 1).sort()), p.id);
        }
        shiftOwn(ahead);
        same(`${ahead} day${ahead > 1 ? 's' : ''} on, with nothing studied, it is what Today says then`, got?.days[ahead], (await as('/api/today')).totals.today);
    }
    for (const p of [even, later, gaps, over]) setPlan.run(plus(today, p.from), plus(today, p.to), JSON.stringify(p.days), p.id);
    shiftOwn(0);
    check('…and those days differ', new Set(got?.days).size > 2, JSON.stringify(got));

    // Two sections that share a day: the one before comes first, whatever a topic's place inside its own.
    const inOrder = planned('In order', 0, 0, 0);
    const section = (title, position) => Number(db.prepare('INSERT INTO nodes (project_id, title, position) VALUES (?, ?, ?)').run(inOrder.id, title, position).lastInsertRowid);
    const [second, first] = [section('Section 2', 1), section('Section 1', 0)];
    for (const [parent, title, position] of [[second, 'Third', 0], [first, 'Second', 1], [first, 'First', 0]]) {
        db.prepare('INSERT INTO nodes (project_id, parent_id, title, position) VALUES (?, ?, ?, ?)').run(inOrder.id, parent, title, position);
    }
    same('…a course\'s topics in the order it teaches them', (await onToday())?.filter((t) => t.projectId === inOrder.id).map((t) => t.title), ['First', 'Second', 'Third']);
    const many = planned('Many', 12, 0, 0);
    same('…all of them, with more in one course than a short list holds', (await onToday())?.length, (await days())?.days[0]);
    for (const p of [inOrder, many]) setPlan.run(null, null, null, p.id);
    same('…and none from a course whose dates were taken away', byId(await onToday()), byId(listed));

    const before = (await days())?.days[0];
    const open = (await as('/api/today')).projects.flatMap((p) => p.todayTasks)[0].id;
    db.prepare("UPDATE nodes SET status = 'completed', completed_at = ? WHERE id = ?").run(new Date().toISOString(), open);
    same('a topic finished today is one less, and none of tomorrow\'s comes in its place', (await days())?.days[0], before - 1);
    check('…and gone from the top of Today', shown?.some((t) => t.nodeId === open) && (await onToday()).length === before - 1 && !(await onToday()).some((t) => t.nodeId === open), JSON.stringify(await onToday()));
    db.prepare('DELETE FROM nodes WHERE project_id IN (SELECT id FROM projects WHERE id >= ?)').run(even.id);
    db.prepare('DELETE FROM projects WHERE id >= ?').run(even.id);
}

console.log('\na large library');
{
    const base = Math.ceil(Date.now() / MIN) * MIN + HOUR;
    db.transaction(() => { for (let i = 0; i < 20_000; i++) put.run(spanish.node, `big ${i}`, 'b', new Date(i % 4 ? base + (i % 4999) * MIN : Date.now() - i * 1000).toISOString(), REMOVED_AT, 1); })();
    const { dueTimes, dueTimesPlan } = await import('../server/dueTimes.js').catch(() => ({}));
    const got = await get('/api/due-times');
    same('at most 4,000 moments, and until is the last one kept', [got.due?.length, got.until === got.due?.at(-1)?.[0]], [4000, true]);
    const plan = dueTimesPlan ? dueTimesPlan().join(' | ') : '(none)';
    check('read through the due-date index', /idx_flashcards_next_review/.test(plan) && !/SCAN (f|flashcards)\b/.test(plan), plan);
    check('the list can be timed on its own', typeof dueTimes === 'function');
    if (dueTimes) {
        const times = Array.from({ length: 20 }, () => { const t = performance.now(); dueTimes(); return performance.now() - t; }).sort((a, b) => a - b);
        console.log(`  info  20,000 cards: median ${times[10].toFixed(1)} ms, slowest of 20 ${times[19].toFixed(1)} ms`);
        // Twelve planned courses of 150 topics: far more than anyone studies at once.
        const day = new Date().toISOString().slice(0, 10), end = new Date(Date.now() + 90 * DAY).toISOString().slice(0, 10);
        db.transaction(() => {
            for (let c = 0; c < 12; c++) {
                const id = Number(db.prepare("INSERT INTO projects (name, status, start_date, deadline, study_days) VALUES (?, 'active', ?, ?, '[1,2,3,4,5,6,7]')").run(`Planned ${c}`, day, end).lastInsertRowid);
                for (let s = 0; s < 15; s++) {
                    const section = Number(db.prepare('INSERT INTO nodes (project_id, title, position) VALUES (?, ?, ?)').run(id, `S${s}`, s).lastInsertRowid);
                    for (let n = 0; n < 10; n++) db.prepare('INSERT INTO nodes (project_id, parent_id, title, position) VALUES (?, ?, ?, ?)').run(id, section, `T${n}`, n);
                }
            }
        })();
        const planned = Array.from({ length: 9 }, () => { const t = performance.now(); dueTimes(); return performance.now() - t; }).sort((a, b) => a - b);
        check('…and twelve courses of 150 planned topics in under two seconds', planned[4] < 2000, `${planned[4].toFixed(0)} ms`);
        console.log(`  info  1,800 planned topics: median ${planned[4].toFixed(1)} ms, slowest of 9 ${planned[8].toFixed(1)} ms`);
    }
}

await new Promise((r) => srv.close(r));
db.close();
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* the runner removes it */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
