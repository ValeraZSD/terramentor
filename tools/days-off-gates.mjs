// tools/days-off-gates.mjs — days off set ahead, and the reviews that pile up
// while a learner is away.
//
// Run:  node tools/days-off-gates.mjs
//
// Deterministic, no model, no network. What it holds:
//   1. The arithmetic (server/daysOffModel.js): ranges, how a pile is shared.
//   2. The stored days off: what is refused, ending early, studying one day.
//   3. The gate (server/catchUp.js): nothing is asked for on a day off; after an
//      absence the pile starts itself, oldest first, and no due date is changed;
//      every count in the app agrees.
//   4. The plan around days off: topic dates, study days left, the verdict.
//   5. The routes, the assistant's snapshot, and what sync accepts.
//
// The clock is pinned to NOW; the learner's zone is UTC.

import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const scratch = mkdtempSync(join(tmpdir(), 'days-off-gates-'));
Object.assign(process.env, { DATA_DIR: scratch, DB_PATH: join(scratch, 'gate.db'), VAULT_ROOT: join(scratch, 'vault'), SECRETS_PATH: join(scratch, 'secrets.json'), TZ: 'UTC' });

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra !== '' ? ` — ${typeof extra === 'string' ? extra : JSON.stringify(extra)}` : ''}`); }
};
const same = (label, got, want) => check(label, JSON.stringify(got) === JSON.stringify(want), [got, want]);
const section = (s) => console.log(`\n--- ${s} ---`);

const DAY = 86_400_000;
const RealDate = Date;
let clock = RealDate.parse('2026-06-10T12:00:00.000Z'); // a Wednesday
globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(clock); }
    static now() { return clock; }
};
const at = (d, h = 12) => new RealDate(RealDate.parse(`${d}T00:00:00.000Z`) + h * 3_600_000).toISOString();
const plus = (d, n) => new RealDate(RealDate.parse(`${d}T00:00:00.000Z`) + n * DAY).toISOString().slice(0, 10);
const goTo = (d, h = 12) => { clock = RealDate.parse(at(d, h)); };
const TODAY = '2026-06-10';

const M = await import('../server/daysOffModel.js');
const db = (await import('../server/database.js')).default;
// SQLite reads the computer's own clock for 'now': its date functions go to a
// second connection with the pinned one written in.
{
    const clean = new (db.constructor)(':memory:');
    for (const name of ['strftime', 'datetime', 'date', 'julianday']) {
        db.function(name, { varargs: true, deterministic: true }, (...args) =>
            clean.prepare(`SELECT ${name}(${args.map(() => '?').join(',')}) AS v`).get(...args.map(a => (a === 'now' ? new RealDate(clock).toISOString() : a))).v);
    }
}
const { setSettingValue, getSetting } = await import('../server/settingsStore.js');
const off = await import('../server/daysOff.js');
const cu = await import('../server/catchUp.js');
const { breaksView, previewDaysOff } = await import('../server/breaks.js');
const decks = await import('../server/decks.js');
const { loadProjectSummaries } = await import('../server/projectSummary.js');
const { buildTodayData, buildTodayBriefingContext } = await import('../server/today.js');
const { countStudyDays } = await import('../server/studyWeek.js');
const { getValidStudyDates, studyDayShare } = await import('../server/scheduling.js');
const { learnerPace, judgeDate, weeklyTarget } = await import('../server/paceModel.js');
const { refreshTopicDates } = await import('../server/topicDates.js');
const { newCoursePace } = await import('../server/pace.js');
const { courseTime } = await import('../server/courseTime.js');
const { buildFeedHeader, composeFeed } = await import('../server/feed.js');
const sync = await import('../server/syncWire.js');
const { AI_PROMPTS } = await import('../server/ai.js');

const refused = (fn) => { try { fn(); return null; } catch (e) { return e.messageKey || e.message; } };

// ===========================================================================
section('ranges');
{
    const r = M.offRanges([{ id: 2, first: '2026-07-10', last: '2026-07-12' }, { id: 1, first: '2026-07-01', last: '2026-07-05', study_day: '2026-07-03' }, { id: 3, first: '2026-07-11', last: '2026-07-14' }]);
    check('sorted, merged where they overlap, a studied day cut out', JSON.stringify(r) === JSON.stringify([
        { first: '2026-07-01', last: '2026-07-02' }, { first: '2026-07-04', last: '2026-07-05' }, { first: '2026-07-10', last: '2026-07-14' }]), r);
    check('a stretch of one day that is studied is no range', M.offRanges([{ id: 1, first: TODAY, last: TODAY, study_day: TODAY }]).length === 0);
    check('isDayOff holds both ends', M.isDayOff('2026-07-01', r) && M.isDayOff('2026-07-14', r) && !M.isDayOff('2026-07-03', r) && !M.isDayOff('2026-07-15', r));
    check('a list with a wrong date, a twin id or an extra field is no list', !M.isDaysOffList([{ id: 1, first: '2026-02-30', last: '2026-03-02' }])
        && !M.isDaysOffList([{ id: 1, first: TODAY, last: TODAY }, { id: 1, first: '2026-07-01', last: '2026-07-01' }])
        && !M.isDaysOffList([{ id: 1, first: TODAY, last: TODAY, note: 'x' }]) && M.isDaysOffList([]));
}

section('sharing a pile');
{
    // 100 owed and 5 more due on each later day: the sum by hand.
    const coming = Array(60).fill(5);
    check('five days: (100 + 4 x 5) / 5 = 24 a day', M.perDayFor(5, 100, coming) === 24, M.perDayFor(5, 100, coming));
    check('…which ends on the fifth day', M.lastDay(24, 100, coming) === 4, M.lastDay(24, 100, coming));
    // Day 1 off: 100 + 5 x 6 = 130 owed by day 6, 6 days of 24 = 144; by day 5 only 120 of 125.
    check('a day off in between is no day of study', M.lastDay(24, 100, coming, k => k === 1) === 6, M.lastDay(24, 100, coming, k => k === 1));
    const s = M.speeds({ owed: 100, coming, usual: 10, current: 24 });
    check('the choices: all today, the learner\'s own, at most four, no two the same length',
        s.options[0].days === 1 && s.options[0].perDay === 100 && s.current === 5 && s.options.length <= 4
        && new Set(s.options.map(o => o.days)).size === s.options.length && s.options.some(o => o.days === 5), s);
    check('each choice ends when it says', s.options.every(o => o.days === 1 || M.lastDay(o.perDay, 100, coming) === o.days - 1), s.options);
    // Days 3 to 12 off, days off counted in: 100 + 5 on each of days 1 to 14, on days 0, 1, 2, 13, 14.
    const away = k => k >= 3 && k <= 12;
    check('…and those fifteen hold five days of study', M.studyDaysIn(15, away) === 5 && M.studyDaysIn(5) === 5);
    check('five days of study with ten off in between take fifteen', M.spanOf(5, away) === 15 && M.spanOf(5) === 5, M.spanOf(5, away));
    check('fifteen days, five of them study: 170 / 5 = 34 a day', M.perDayFor(15, 100, coming, away) === 34, M.perDayFor(15, 100, coming, away));
    // What a press sends is the length shown; the server works the cards a day out of it again.
    const moved = [];
    for (const owed of [21, 57, 100, 142, 400]) for (const due of [0, 1, 5, 9]) for (const [name, isOff] of [['none', () => false], ['ten off', away], ['tomorrow off', k => k === 1]]) {
        const later = Array(366).fill(due);
        const first = M.speeds({ owed, coming: later, usual: 10, current: M.perDayFor(M.spanOf(M.suggestedDays(owed, 10), isOff), owed, later, isOff), off: isOff });
        for (const o of first.options) {
            const next = M.speeds({ owed, coming: later, usual: 10, current: o.days === 1 ? null : M.perDayFor(o.days, owed, later, isOff), off: isOff });
            if (next.current !== o.days || JSON.stringify(next.options) !== JSON.stringify(first.options)) moved.push({ owed, due, name, picked: o, first: first.options, next: next.options });
        }
    }
    check('picking a choice leaves all of them as they were, that one chosen', moved.length === 0, moved.slice(0, 2));
    // Fifty of a hundred done today, ten a day after that: five days more, not nine.
    const none = Array(366).fill(0);
    const ahead = M.speeds({ owed: 100, coming: none, usual: 10, current: 10, done: 50 });
    check('what was done today beyond a share ends it sooner', ahead.current === 6 && ahead.options.find(o => o.days === 6).perDay === 10, ahead);
    const wrong = [];
    for (const done of [0, 7, 30, 95]) for (const [name, isOff] of [['none', () => false], ['ten off', away]]) {
        const at = (current) => M.speeds({ owed: 120, coming: Array(366).fill(3), usual: 10, current, off: isOff, done });
        const first = at(null);
        for (const o of first.options.filter(x => x.days > 1)) {
            const next = at(M.perDayFor(o.days, 120, Array(366).fill(3), isOff, done));
            if (next.current !== o.days) wrong.push({ done, name, picked: o, next });
        }
    }
    check('…and a choice picked then is still the one chosen', wrong.length === 0, wrong.slice(0, 2));
    const year = k => k >= 1 && k <= 366;
    const never = M.speeds({ owed: 80, coming: none, usual: 10, current: 20, off: year });
    check('a pile the next year of days off keeps open has no last day, and no speed that says so',
        M.lastDay(20, 80, none, year) === null && never.current === null && never.options.every(o => o.last < 366), never);
    check('20 cards are one sitting, 21 are not', !M.isPile(20, 5) && M.isPile(21, 5) && !M.isPile(60, 40));
}

section('the days off a learner stores');
{
    check('no days off: nothing stored, nothing read', off.daysOffRanges().length === 0 && off.daysOffOn(TODAY) === null);
    check('the last day before the first is refused', !!refused(() => off.addDaysOff('2026-06-20', '2026-06-19', TODAY)));
    check('days gone by are refused', !!refused(() => off.addDaysOff('2026-06-01', '2026-06-09', TODAY)));
    check('a date that is none is refused', !!refused(() => off.addDaysOff('soon', undefined, TODAY)));
    check('more than a year is refused', !!refused(() => off.addDaysOff('2026-06-20', '2027-06-21', TODAY)));
    const id = off.addDaysOff('2026-06-20', '2026-06-25', TODAY);
    check('added, and read back', off.daysOffOn('2026-06-20')?.id === id && off.daysOffOn('2026-06-25')?.id === id && !off.daysOffOn('2026-06-26'));
    check('days that touch it are refused', !!refused(() => off.addDaysOff('2026-06-25', '2026-06-30', TODAY)));
    check('study one of them: that day only', off.studyOnDayOff(id, '2026-06-22') && !off.daysOffOn('2026-06-22') && !!off.daysOffOn('2026-06-23'));
    check('back early: they end the day before', off.endDaysOff(id, '2026-06-24') && !!off.daysOffOn('2026-06-23') && !off.daysOffOn('2026-06-24'));
    check('ending days that are over changes nothing', off.endDaysOff(id, '2026-06-24') === false);
    check('taken out after they began: the days that passed stay days off', off.removeDaysOff(id, '2026-06-22') && !!off.daysOffOn('2026-06-20') && !off.daysOffOn('2026-06-23'), off.storedDaysOff());
    check('removed', off.removeDaysOff(id, TODAY) && off.storedDaysOff().length === 0 && off.removeDaysOff(id, TODAY) === false);
    const since = off.addDaysOff(plus(TODAY, -2), plus(TODAY, 2), TODAY);
    check('Undo of days that began before today takes all of them out', off.removeDaysOff(since, TODAY, { whole: true }) && off.storedDaysOff().length === 0, off.storedDaysOff());
    const same = off.addDaysOff(TODAY, plus(TODAY, 3), TODAY);
    check('back on the first day: they never were', off.endDaysOff(same, TODAY) && off.storedDaysOff().length === 0);
    const long = off.addDaysOff(TODAY, plus(TODAY, 9), TODAY);
    off.studyOnDayOff(long, plus(TODAY, 2)); off.studyOnDayOff(long, plus(TODAY, 5));
    check('a second day studied keeps the first', [0, 1, 2, 3, 4, 5, 6, 9].filter(n => !off.daysOffOn(plus(TODAY, n))).join() === '2,5', off.storedDaysOff());
    setSettingValue('days_off', '[]');
    // A flight west: today is an earlier date than the day studied already.
    const west = off.addDaysOff(TODAY, plus(TODAY, 9), TODAY);
    off.addDaysOff(plus(TODAY, 60), plus(TODAY, 70), TODAY);
    off.studyOnDayOff(west, plus(TODAY, 1)); off.studyOnDayOff(west, TODAY);
    check('studying again on an earlier date moves the day, and every stretch stays', off.storedDaysOff().length === 2 && !off.daysOffOn(TODAY) && !!off.daysOffOn(plus(TODAY, 1)), off.storedDaysOff());
    setSettingValue('days_off', '[]');
    const one = off.addDaysOff(TODAY, plus(TODAY, 2), TODAY);
    off.addDaysOff(plus(TODAY, 3), plus(TODAY, 6), TODAY);
    off.addDaysOff(plus(TODAY, 8), plus(TODAY, 9), TODAY);
    check('one stretch right after another: back after both', breaksView().current.back === plus(TODAY, 7), breaksView().current);
    check('…and ending them ends both, not the later ones', off.backToday(one, TODAY) && off.storedDaysOff().map(b => b.first).join() === plus(TODAY, 8), off.storedDaysOff());
    setSettingValue('days_off', '[]');
    const first = off.addDaysOff(plus(TODAY, 5), plus(TODAY, 6), TODAY);
    off.removeDaysOff(first, TODAY);
    const second = off.addDaysOff(plus(TODAY, 20), plus(TODAY, 21), TODAY);
    check('an old id never means newer days off', second !== first && off.removeDaysOff(first, TODAY) === false && off.storedDaysOff().length === 1, [first, second]);
    // One edit of the plan: some out, others in, stored together or not at all.
    const swapped = refused(() => off.addDaysOff(plus(TODAY, 30), plus(TODAY, 29), TODAY, { without: [second] }));
    check('a refused exchange leaves the days it would have taken out', !!swapped && off.storedDaysOff().map(b => b.id).join() === String(second), off.storedDaysOff());
    off.addDaysOff(plus(TODAY, 21), plus(TODAY, 24), TODAY, { without: [second] });
    check('an exchange may use the days it takes out', off.storedDaysOff().map(b => b.first).join() === plus(TODAY, 21), off.storedDaysOff());
    // Begun before today, over days off that ended: the same days off, each stored once.
    const stay = (id, from, to, over = {}) => ({ id, first: plus(TODAY, from), last: plus(TODAY, to), ...over });
    const before = [stay(1, -9, -6, { study_day: plus(TODAY, -6) }), stay(2, -4, -3), stay(3, -2, -1)];
    setSettingValue('days_off', JSON.stringify(before));
    off.removeDaysOff(off.addDaysOff(plus(TODAY, -7), plus(TODAY, 2), TODAY), TODAY, { whole: true });
    check('Undo of days off added over ones that ended leaves those as they were', JSON.stringify(off.storedDaysOff()) === JSON.stringify(before), off.storedDaysOff());
    for (let i = 0; i < 3; i++) off.removeDaysOff(off.addDaysOff(plus(TODAY, -7), plus(TODAY, 2), TODAY), TODAY);
    const joined = off.storedDaysOff().map(({ id, ...b }) => b);
    check('days off added again over ones that ended are not stored twice', JSON.stringify(joined) === JSON.stringify([stay(0, -9, -8), stay(0, -7, -1)].map(({ id, ...b }) => b)), joined);
    // As many to come as there may be, beside a year of single days gone by.
    const single = (id, n) => ({ id, first: plus(TODAY, n), last: plus(TODAY, n) });
    const gone = Array.from({ length: M.KEEP_DAYS }, (_, i) => single(1000 + i, -i - 1));
    setSettingValue('days_off', JSON.stringify([...gone, single(5000, -M.KEEP_DAYS - 1), { ...single(1, 0), last: plus(TODAY, 1) }, ...Array.from({ length: M.MAX_STRETCHES - 2 }, (_, i) => single(i + 2, 3 * i + 3))]));
    off.addDaysOff(plus(TODAY, 200), plus(TODAY, 200), TODAY);
    const ids = off.storedDaysOff().map(b => b.id);
    check('a full plan keeps every day off of the last year, and lets go of older ones', ids.length === M.MAX_STORED && gone.every(b => ids.includes(b.id)) && !ids.includes(5000), ids.length);
    check('…and one more to come is refused, everything kept', !!refused(() => off.addDaysOff(plus(TODAY, 209), plus(TODAY, 209), TODAY)) && off.storedDaysOff().length === M.MAX_STORED);
    // Studied on both days of the running one: the second day splits it.
    off.studyOnDayOff(1, TODAY);
    off.studyOnDayOff(1, plus(TODAY, 1));
    const split = off.storedDaysOff();
    check('split on a full plan: the day that passed stays, with every one to come', split.some(b => b.id === 1 && b.last === TODAY) && split.filter(b => b.last > TODAY).length === M.MAX_STRETCHES && split.some(b => b.id === 1000), split.length);
    const longest = JSON.stringify(split.map(b => ({ ...b, id: 2 ** 47 - 1, study_day: b.first })));
    check('the longest such list still fits what another computer accepts', longest.length < 49_152, longest.length);
    setSettingValue('days_off', '{broken');
    check('a broken setting is no days off, not a crash', off.daysOffRanges().length === 0);
    setSettingValue('days_off', '[]');
}

// ===========================================================================
const mkCourse = (name, deck = false) => {
    const pid = Number(db.prepare("INSERT INTO projects (name, start_date, deadline, study_days, kind) VALUES (?, '2026-05-01', '2026-07-31', '[1,2,3,4,5,6,7]', ?)").run(name, deck ? 'deck' : 'course').lastInsertRowid);
    const root = Number(db.prepare("INSERT INTO nodes (project_id, title, position) VALUES (?, 'Phase', 0)").run(pid).lastInsertRowid);
    const topics = Array.from({ length: 20 }, (_, i) => Number(db.prepare("INSERT INTO nodes (project_id, parent_id, title, position) VALUES (?, ?, ?, ?)").run(pid, root, `${name} ${i}`, i).lastInsertRowid));
    return { pid, topics };
};
const insCard = db.prepare(`INSERT INTO flashcards (node_id, front, back, difficulty, last_reviewed, next_review, review_count, stability, fsrs_difficulty, state, last_interval)
    VALUES (?, ?, 'b', 2, ?, ?, 3, 10, 5, 2, 10)`);
const insLog = db.prepare("INSERT INTO review_log (card_id, reviewed_at, rating, state_before) VALUES (?, ?, 3, 2)");
const reviewed = (id, when, next) => { insLog.run(id, when); db.prepare('UPDATE flashcards SET last_reviewed = ?, next_review = ? WHERE id = ?').run(when, next, id); };

const { pid, topics } = mkCourse('Birds');
const LAST = '2026-06-04'; // five days missed: 5, 6, 7, 8, 9 June
// 80 cards came due while away, one distinct moment each, ids in the opposite order of their dates.
const pile = Array.from({ length: 80 }, (_, i) => Number(insCard.run(topics[i % 5], `q${i}`, at('2026-05-20'), new RealDate(RealDate.parse(at('2026-06-09')) - i * 5_400_000).toISOString()).lastInsertRowid));
for (let d = 20; d > 0; d--) for (let k = 0; k < 10; k++) insLog.run(pile[(d * 7 + k) % 80], at(plus(LAST, -d + 1), 9));
for (let i = 0; i < 6; i++) db.prepare("INSERT INTO flashcards (node_id, front, back) VALUES (?, 'new', 'b')").run(topics[0]);
const dates = () => db.prepare('SELECT id, next_review FROM flashcards ORDER BY id').all();
const before = JSON.stringify(dates());
const dueList = () => decks.studyQueue ? db.prepare(`SELECT f.id, f.next_review FROM live_flashcards f WHERE ${decks.reviewDue('f')} ORDER BY f.next_review`).all() : [];
const everyCount = () => ({
    sql: dueList().length,
    summary: loadProjectSummaries().find(p => p.id === pid).due_flashcard_count,
    today: buildTodayData({ decayDays: 14 }).totals.dueFlashcards,
    deck: decks.deckCounts(pid).dueReviews,
});
const agree = (c, n) => Object.values(c).every(v => v === n);

section('after five days without study');
{
    const gate = cu.reviewGate();
    const view = cu.catchUpView();
    // 10 a day is usual: 80 / 20 = 4 days, 80 / 4 = 20 a day (nothing else comes due).
    check('the pile starts to be shared by itself: 20 a day over 4 days', gate.plan?.perDay === 20 && view.days === 4, { plan: gate.plan, view });
    check('Today’s header says there is a card about it', buildFeedHeader().away === true);
    check('it is the first look since coming back', view.begun === false && view.total === 80 && view.todayLeft === 20, view);
    const asked = dueList();
    const oldest = [...pile].reverse().slice(0, 20).sort((a, b) => a - b);
    check('today asks for the 20 owed longest', JSON.stringify(asked.map(r => r.id).sort((a, b) => a - b)) === JSON.stringify(oldest), asked.length);
    check('the course list, Today, the deck and a session count the same', agree(everyCount(), 20), everyCount());
    const session = decks.studyQueue(pid);
    const fed = composeFeed({ limit: 60, projectId: pid }).items.filter(i => i.kind === 'flashcard').map(i => i.card.id);
    check('a session asks for those twenty and no new card', session.reviews.length === 20 && !session.fresh.length && session.reviews.every(c => oldest.includes(c.id)), [session.reviews.length, session.fresh.length]);
    check('…and the feed for none but those', fed.length > 0 && fed.every(id => oldest.includes(id)), fed);
    check('no due date changed', JSON.stringify(dates()) === before);
    check('new cards wait', cu.newCardsWait() && decks.deckCounts(pid).newRemaining === 0, decks.deckCounts(pid));
    // Off from June 13: 20 a day on the 10th, 11th and 12th leave 20 of the 80 behind; all of them today leave none.
    const plan = getSetting('catch_up', ''), slow = cu.waitingAfter('2026-06-13', '2026-06-14').cards;
    cu.spreadReviews(1);
    const fast = cu.waitingAfter('2026-06-13', '2026-06-14').cards;
    // Of all 80 reviewed, `fast` come round again; the 20 not reached wait once each, and are not among those.
    check('days off soon: what the catch-up has not reached by then waits too, each card once', slow === 20 + fast * 60 / 80, [slow, fast]);
    setSettingValue('catch_up', plan);
    // The 11th off, beside the 12th to the 14th off already: back on the 15th, not the 12th.
    const next = off.addDaysOff('2026-06-12', '2026-06-14', TODAY);
    const whole = previewDaysOff('2026-06-11', '2026-06-11').waiting;
    check('days off added to others: what waits is counted for the day they are all over', whole?.back === '2026-06-15', whole);
    check('…and without the ones being taken out', previewDaysOff('2026-06-11', '2026-06-11', { without: [next] }).waiting?.back === '2026-06-12');
    off.removeDaysOff(next, TODAY);
    setSettingValue('catch_up', plan);
    const one = db.prepare('SELECT * FROM flashcards WHERE id = ?');
    const g = cu.reviewGate();
    check('a card in hand is judged as the SQL judges it', pile.every(id => cu.passesGate(one.get(id), g) === asked.some(r => r.id === id)));
    // A finished course is in no share: 3 of its cards, due later than the last one asked for today.
    const done = mkCourse('Rivers');
    db.prepare("UPDATE projects SET status = 'completed' WHERE id = ?").run(done.pid);
    for (let i = 0; i < 3; i++) insCard.run(done.topics[0], `r${i}`, at('2026-05-20'), at('2026-06-10', 1 + i));
    const counts = [loadProjectSummaries().find(p => p.id === done.pid).due_flashcard_count, decks.deckCounts(done.pid).dueReviews, decks.studyQueue(done.pid).reviews.length,
        decks.deckStages(done.pid).reduce((n, s) => n + s.due, 0), decks.deckForecast(done.pid).days[0]];
    check('a finished course keeps all its own cards due', counts.every(n => n === 3) && cu.catchUpView().todayLeft === 20, counts);
    const away = off.addDaysOff(TODAY, plus(TODAY, 1), TODAY);
    const quiet = decks.deckForecast(done.pid).days;
    check('…and on a day off its forecast waits for the first day back', decks.deckCounts(done.pid).dueReviews === 0 && quiet[0] === 0 && quiet[2] === 3, quiet);
    off.removeDaysOff(away, TODAY);
    db.prepare('DELETE FROM projects WHERE id = ?').run(done.pid);
}

section('a day of it');
{
    const first = dueList().map(r => r.id);
    for (const id of first.slice(0, 5)) reviewed(id, at(TODAY, 11), at('2026-06-25'));
    check('five done: fifteen left, not twenty again', agree(everyCount(), 15), everyCount());
    reviewed(first[5], at(TODAY, 11), at(TODAY, 11.9));
    check('a card due again today stays open beside the share', dueList().some(r => r.id === first[5]) && agree(everyCount(), 15) && cu.catchUpView().todayLeft === 15, [everyCount(), cu.catchUpView().todayLeft]);
    reviewed(first[5], at(TODAY, 11), at('2026-06-25'));
    for (const id of first.slice(6)) reviewed(id, at(TODAY, 11), at('2026-06-25'));
    check('the share done: nothing more today', agree(everyCount(), 0) && cu.catchUpView().todayLeft === 0, everyCount());
    check('do more today: another share', cu.moreToday() && agree(everyCount(), 20), everyCount());
    const more = cu.catchUpView();
    check('…the pace of the days after stays', more.todayLeft === 20 && cu.reviewGate().plan.perDay === 20, more);
    // 60 wait: 20 more today, then 20 on each of two days. Without the extra share it was four days.
    check('…and it ends a day sooner', more.days === 3 && more.options.find(o => o.days === 3)?.until === '2026-06-12', more);
    const made = more.stored;
    cu.spreadReviews(1);
    const pressed = cu.catchUpView().stored;
    check('a pace taken back is the plan from before, extra share and all', cu.restorePlan(pressed, made) && getSetting('catch_up', '') === made && cu.catchUpView().todayLeft === 20, getSetting('catch_up', ''));
    check('…only while nothing else changed it', cu.restorePlan(pressed, made) === false && cu.restorePlan(made, '{"perDay":-1}') === false && getSetting('catch_up', '') === made, getSetting('catch_up', ''));
    cu.spreadReviews(1);
    check('all today: all sixty are asked for', agree(everyCount(), 60) && cu.catchUpView().days === 1, everyCount());
    check('…and new cards still wait', cu.newCardsWait());
    cu.spreadReviews(6);
    // 60 waiting and 20 done today: today is done, and 60 over the five days after is 12 a day.
    check('six days: 12 a day, today\'s already done', cu.reviewGate().plan.perDay === 12 && cu.catchUpView().todayLeft === 0 && cu.catchUpView().days === 6, cu.reviewGate().plan);
    const counts = new Map();
    for (const day of cu.askedOn(7).values()) counts.set(day, (counts.get(day) ?? 0) + 1);
    check('the forecast puts the rest on the days that will ask', [1, 2, 3, 4, 5].every(d => counts.get(d) === 12) && !counts.get(0), [...counts]);
}

section('the days after');
{
    goTo('2026-06-11');
    check('the next day asks for its own share', agree(everyCount(), 12), everyCount());
    check('…and is not a first look any more', cu.catchUpView().begun === true);
    const kept = getSetting('catch_up', '');
    const look = cu.spreadPreview(3);
    // 60 waiting, three days, nothing else due: 20 a day until the 13th.
    check('a look at three days: 20 a day until June 13, nothing written', look.perDay === 20 && look.days === 3 && look.until === '2026-06-13' && getSetting('catch_up', '') === kept, look);
    const plan = getSetting('catch_up', '');
    goTo('2026-06-12');
    check('one day missed does not start again', cu.reviewGate().plan?.from === TODAY && getSetting('catch_up', '') === plan, getSetting('catch_up', ''));
    cu.spreadReviews(1);
    for (const r of dueList()) reviewed(r.id, at('2026-06-12', 11), at('2026-06-28'));
    check('nothing left: Today’s header has no card to wait for', buildFeedHeader().away === false);
    check('nothing left: it is over, and new cards come again', cu.catchUpView() === null && !cu.newCardsWait() && decks.deckCounts(pid).newRemaining > 0, decks.deckCounts(pid));
    goTo('2026-06-13');
    check('…and it stays over', cu.catchUpView() === null && JSON.parse(getSetting('catch_up', '')).done === true);
}

section('a day off');
{
    // One card comes due inside the days off.
    db.prepare('UPDATE flashcards SET next_review = ? WHERE id = ?').run(at('2026-06-13', 1), pile[0]);
    check('one card owed before', agree(everyCount(), 1), everyCount());
    const id = off.addDaysOff('2026-06-13', '2026-06-14', '2026-06-13');
    check('nothing is asked for, no new cards', agree(everyCount(), 0) && cu.newCardsWait() && decks.deckCounts(pid).newRemaining === 0, everyCount());
    check('Today’s header says it is a day off', buildFeedHeader().away === true);
    check('the card keeps its date', db.prepare('SELECT next_review AS n FROM flashcards WHERE id = ?').get(pile[0]).n === at('2026-06-13', 1));
    check('the forecast puts it on the first day back', cu.askedOn(7).get(pile[0]) === 2, cu.askedOn(7).get(pile[0]));
    off.studyOnDayOff(id, '2026-06-13');
    check('studying that day anyway: it is asked for', agree(everyCount(), 1), everyCount());
    off.removeDaysOff(id, '2026-06-13');
    check('two planned days with one card waiting start no catch-up', cu.catchUpView() === null);
}

section('a course that is not active');
{
    const other = mkCourse('Trees');
    const card = Number(insCard.run(other.topics[0], 'later', at('2026-06-01'), at('2026-06-16')).lastInsertRowid);
    db.prepare("UPDATE projects SET status = 'archived' WHERE id = ?").run(other.pid);
    const id = off.addDaysOff('2026-06-20', '2026-06-21', '2026-06-13');
    const f = decks.deckForecast(other.pid);
    check('its forecast keeps its own days beside days off', f.beyond === 0 && f.days[3] === 1, f);
    off.removeDaysOff(id, '2026-06-13');
    db.prepare('DELETE FROM flashcards WHERE id = ?').run(card);
}

section('two days off with a pile');
{
    goTo('2026-06-15');
    reviewed(pile[0], at('2026-06-15', 10), at('2026-07-20'));
    off.addDaysOff('2026-06-16', '2026-06-17', '2026-06-15');
    for (let i = 1; i <= 40; i++) db.prepare('UPDATE flashcards SET next_review = ? WHERE id = ?').run(at('2026-06-17', i / 4), pile[i]);
    const said = cu.waitingAfter('2026-06-16', '2026-06-17');
    check('beforehand: about how many will wait, and from when', said?.back === '2026-06-18' && said.cards >= 40 && said.days === 2, said);
    const seen = new Map();
    for (const day of cu.askedOn(7).values()) seen.set(day, (seen.get(day) ?? 0) + 1);
    check('the forecast shares it out as that day will', seen.get(3) === 20 && seen.get(4) === 20, [...seen]);
    // On the 17th, a day off: 40 wait. One open day before the next days off takes 20 of them.
    goTo('2026-06-17');
    const [current] = off.storedDaysOff();
    const after = previewDaysOff('2026-06-19', '2026-06-19').waiting, instead = previewDaysOff('2026-06-18', '2026-06-18', { without: [current.id] }).waiting;
    check('more days off, seen on a day off: what is owed now is counted', after?.cards >= 20 && after.cards < 40, after);
    check('…and when they come instead of today: today is a day of study again', instead?.cards >= 20 && instead.cards < 40, instead);
    goTo('2026-06-18');
    const view = cu.catchUpView();
    check('back from planned days off, two are enough to share the pile', view?.total === 40 && view.days === 2 && view.todayLeft === 20, view);
    check('no due date changed by it', db.prepare('SELECT next_review AS n FROM flashcards WHERE id = ?').get(pile[1]).n === at('2026-06-17', 1 / 4));
    setSettingValue('days_off', '[]'); cu.spreadReviews(1);
    for (const r of dueList()) reviewed(r.id, at('2026-06-18', 11), at('2026-08-20'));
    check('…done', cu.catchUpView() === null);
}

section('another computer studied meanwhile');
{
    goTo('2026-06-25');
    const plan = getSetting('catch_up', '');
    for (const id of pile) db.prepare('UPDATE flashcards SET next_review = ? WHERE id = ?').run(at('2026-08-20'), id);
    for (let i = 1; i <= 40; i++) db.prepare('UPDATE flashcards SET next_review = ? WHERE id = ?').run(at('2026-06-24', i / 4), pile[i]);
    check('nothing known of it: a catch-up starts', cu.catchUpView()?.total === 40);
    // Its reviews arrive: one a day, on cards not in the pile.
    for (let d = 19; d < 25; d++) insLog.run(pile[60], at(`2026-06-${d}`));
    check('its reviews arrive: there was no absence, and nothing is held back', cu.catchUpView() === null && dueList().length === 40, [cu.reviewGate().plan, dueList().length]);
    check('…on the next look too', cu.catchUpView() === null && !cu.newCardsWait());
    db.prepare("DELETE FROM review_log WHERE card_id = ? AND reviewed_at >= '2026-06-19'").run(pile[60]);
    setSettingValue('catch_up', '');
    goTo('2026-06-26');
    // One card comes due at 15:00.
    db.prepare('UPDATE flashcards SET next_review = ? WHERE id = ?').run(at('2026-06-26', 15), pile[50]);
    const noon = cu.catchUpView().total;
    goTo('2026-06-26', 16);
    check('a card that comes due in the afternoon is counted then', noon === 40 && cu.catchUpView().total === 41, [noon, cu.catchUpView().total]);
    cu.spreadReviews(1);
    for (const r of dueList()) reviewed(r.id, at('2026-06-26', 11), at('2026-08-20'));
    check('…done', cu.catchUpView() === null);
    setSettingValue('catch_up', plan);
}

section('the usual day, where the learner is');
{
    // New York: 8 pm is after midnight in UTC. Thirty reviews in one evening, 7 pm to 9 pm there.
    goTo('2026-06-28');
    const kept = db.prepare('SELECT * FROM review_log').all();
    const plan = getSetting('catch_up', '');
    db.prepare('DELETE FROM review_log').run();
    setSettingValue('time_zone', 'America/New_York');
    for (let i = 0; i < 30; i++) insLog.run(pile[i], at('2026-06-20', 23 + i / 15));
    for (let i = 0; i < 61; i++) db.prepare('UPDATE flashcards SET next_review = ? WHERE id = ?').run(at('2026-06-27', i / 10), pile[i]);
    // 61 cards at twice thirty a day: two days. At fifteen a day it would be three.
    check('one evening is one day: sixty-one cards are shared over two', cu.catchUpView()?.days === 2, [cu.reviewGate().day.timeZone, cu.catchUpView()]);
    setSettingValue('time_zone', ''); setSettingValue('catch_up', plan);
    db.prepare('DELETE FROM review_log').run();
    const back = db.prepare('INSERT INTO review_log (card_id, reviewed_at, rating, state_before) VALUES (?, ?, ?, ?)');
    for (const r of kept) back.run(r.card_id, r.reviewed_at, r.rating, r.state_before);
    for (const id of pile) db.prepare('UPDATE flashcards SET next_review = ? WHERE id = ?').run(at('2026-08-20'), id);
}

section('studied on a day off, a day off beside a chosen pace, more than a share done');
{
    const logs = db.prepare('SELECT * FROM review_log').all();
    const cards = db.prepare('SELECT id, next_review, last_reviewed, stability, review_count FROM flashcards').all();
    const kept = [getSetting('days_off', ''), getSetting('catch_up', '')];
    const back = db.prepare('INSERT INTO review_log (card_id, reviewed_at, rating, state_before) VALUES (?, ?, ?, ?)');
    const put = db.prepare('UPDATE flashcards SET next_review = ?, last_reviewed = ?, stability = ?, review_count = ? WHERE id = ?');
    const due = (n, day) => pile.forEach((id, i) => put.run(i < n ? at(day, i / 10) : at('2026-12-20'), at('2026-06-01'), 5, 3, id));
    const plan = () => JSON.parse(getSetting('catch_up', '') || 'null');
    const start = (n, day) => {
        db.prepare('DELETE FROM review_log').run();
        for (const c of cards) put.run(at('2026-12-20'), at('2026-06-01'), 5, 3, c.id);
        due(n, day);
        setSettingValue('days_off', '[]'); setSettingValue('catch_up', '');
        // A plan starts once a day, on the first look: each case gets its own.
        goTo('2026-07-30'); cu.reviewGate();
    };
    // Days off 1 to 10 August, one card reviewed on the last of them, 70 waiting on the 11th.
    start(70, '2026-08-05');
    goTo('2026-07-31');
    insLog.run(pile[75], at('2026-07-31'));
    off.addDaysOff('2026-08-01', '2026-08-10', '2026-07-31');
    insLog.run(pile[75], at('2026-08-10'));
    goTo('2026-08-11');
    check('one card done on the last day off: the pile is still shared out', cu.catchUpView()?.total === 70 && cu.catchUpView().todayLeft < 70, cu.catchUpView());

    // Nobody was away: studied on the only day off, by "Study just today" or before it was marked.
    for (const [label, before, press] of [['study just today', true, true], ['marked off after studying', false, false]]) {
        start(70, '2026-08-05');
        for (const d of [7, 8, 9]) insLog.run(pile[75], at(`2026-08-${String(d).padStart(2, '0')}`));
        goTo('2026-08-10');
        const id = before ? off.addDaysOff('2026-08-10', '2026-08-10', '2026-08-10') : null;
        if (press) off.studyOnDayOff(id, '2026-08-10');
        insLog.run(pile[75], at('2026-08-10'));
        if (!before) off.addDaysOff('2026-08-10', '2026-08-10', '2026-08-10');
        goTo('2026-08-11');
        check(`${label}: no catch-up the day after`, cu.catchUpView() === null && dueList().length === 70, plan());
    }
    // A pace chosen on the 11th and not begun, then days off from that same day: the forecast is what comes.
    for (const [days, perDay] of [[1, 5], [2, 5], [3, 5], [3, null]]) {
        start(70, '2026-08-05');
        insLog.run(pile[75], at('2026-08-01'));
        goTo('2026-08-11');
        cu.catchUpView(); cu.spreadReviews(10);
        setSettingValue('catch_up', JSON.stringify({ ...plan(), perDay }));
        off.addDaysOff('2026-08-11', plus('2026-08-10', days), '2026-08-11');
        const said = [...cu.askedOn(days + 1).values()].filter(d => d === days).length;
        goTo(plus('2026-08-11', days));
        const got = dueList().length;
        check(`${days} off at once after choosing ${perDay ?? 'all'} a day: ${days < 3 ? 'the choice stays' : 'shared out anew'}`, days < 3 ? got === perDay : got > 5 && got < 70, [got, plan()]);
        check('…and the forecast said it', said === got, [said, got]);
    }

    // 70 waiting, a pace of 7 a day chosen on the 11th and kept; the 13th is a day off.
    start(70, '2026-08-05');
    insLog.run(pile[75], at('2026-08-01'));
    goTo('2026-08-11');
    cu.catchUpView(); cu.spreadReviews(10);
    const chosen = plan();
    const share = (day) => { for (const r of dueList()) reviewed(r.id, at(day, 11), at('2026-12-20')); };
    share('2026-08-11'); goTo('2026-08-12'); share('2026-08-12');
    off.addDaysOff('2026-08-13', '2026-08-13', '2026-08-12');
    const ahead = new Map();
    for (const day of cu.askedOn(5).values()) ahead.set(day, (ahead.get(day) ?? 0) + 1);
    goTo('2026-08-14');
    check('one day off keeps the pace the learner chose', chosen.perDay === 7 && cu.catchUpView()?.todayLeft === 7 && plan().perDay === 7 && plan().chosen === true, [chosen, plan()]);
    check('…and the forecast said so', !ahead.get(0) && !ahead.get(1) && ahead.get(2) === 7 && ahead.get(3) === 7, [...ahead]);
    // Eight days off are days away: what waits after them is shared out anew.
    share('2026-08-14');
    off.addDaysOff('2026-08-15', '2026-08-22', '2026-08-14');
    goTo('2026-08-23');
    check('a holiday is an absence: a new plan, for the learner to choose again', cu.catchUpView()?.total === 49 && plan().from === '2026-08-23' && !plan().chosen, plan());

    // 70 waiting; 30 done today, then the slowest speed: today asks for nothing more.
    for (const [done, perDay, least] of [[30, 3, 2], [30, 20, 10], [20, 20, 20]]) {
        start(70, '2026-08-05');
        insLog.run(pile[75], at('2026-08-01'));
        goTo('2026-08-11');
        cu.spreadReviews(1);
        for (const r of dueList().slice(0, done)) reviewed(r.id, at('2026-08-11', 11), at('2026-12-20'));
        setSettingValue('catch_up', JSON.stringify({ ...plan(), perDay }));
        const none = cu.catchUpView().todayLeft;
        const said = cu.moreToday();
        const left = cu.catchUpView().todayLeft;
        check(`${done} done at ${perDay} a day: one press of "Do more today" gives about a day more`, none === 0 && said && left >= least && left <= perDay * 1.5, [none, said, left]);
    }

    // Away from 1 August, back on this computer's sibling on the 11th and catching up there since.
    // This one, opened on the 15th before its reviews came, wrote a plan of its own.
    start(70, '2026-08-05');
    insLog.run(pile[75], at('2026-08-01'));
    goTo('2026-08-15');
    setSettingValue('catch_up', '');
    check('opened first here: a catch-up of its own', cu.catchUpView()?.total === 70 && plan().gap === '2026-08-01', plan());
    for (const d of [11, 12, 13, 14]) insLog.run(pile[76], at(`2026-08-${d}`));
    check('the other computer\'s reviews arrive, and there were days away: the pile stays shared out', cu.catchUpView()?.total === 70 && cu.catchUpView().todayLeft < 70, [plan(), dueList().length]);

    // The same, but the other computer had caught up already: twelve due today are an ordinary day.
    start(70, '2026-08-05');
    insLog.run(pile[75], at('2026-08-01'));
    goTo('2026-08-15');
    cu.catchUpView();
    due(12, '2026-08-14');
    for (const d of [11, 12, 13, 14]) insLog.run(pile[76], at(`2026-08-${d}`));
    check('…unless it had caught up: an ordinary day, new cards and all', cu.catchUpView() === null && dueList().length === 12 && !cu.newCardsWait(), plan());

    // A phone counts by itself from one list (GET /api/due-times): the reviews due by
    // then, no more than that day asks for. Nothing is studied meanwhile.
    const { dueTimes, reviewStart } = await import('../server/dueTimes.js');
    const { buildTodayData: todayNow } = await import('../server/today.js');
    const phone = (list, when) => {
        const s = RealDate.parse(when) / 1000, k = Math.round((RealDate.parse(when.slice(0, 10)) - RealDate.parse(list.topics.from)) / DAY);
        const sum = list.due.filter(([m]) => m <= s).reduce((n, [, c]) => n + c, list.owed);
        const most = list.topics.reviews[k];
        return most < 0 ? sum : Math.min(sum, most);
    };
    /** What a phone that last heard the app on `from` says on each of `days` at noon, beside what the app says then. */
    const both = (days) => {
        const list = dueTimes();
        const says = days.map((d) => phone(list, at(d)));
        return [says, days.map((d) => { goTo(d); return todayNow({ decayDays: 14 }).totals.dueFlashcards; })];
    };
    const agrees = (label, [says, app], want) => check(label, JSON.stringify(says) === JSON.stringify(app) && JSON.stringify(says) === JSON.stringify(want), [says, app]);
    const studiedUntil = (day) => { for (let d = 1; d <= 9; d++) insLog.run(pile[75], at(plus(day, -d))); };

    start(12, '2026-08-05');
    studiedUntil('2026-08-11');
    goTo('2026-08-11');
    agrees('a phone without a day off: all that is due', both(['2026-08-11', '2026-08-12']), [12, 12]);
    goTo('2026-08-11');
    off.addDaysOff('2026-08-12', '2026-08-13', '2026-08-11');
    agrees('two days off ahead: none on them, all of it after', both(['2026-08-11', '2026-08-12', '2026-08-13', '2026-08-14']), [12, 0, 0, 12]);
    goTo('2026-08-12');
    same('on a day off the review screen names the first day back', reviewStart().next, '2026-08-14T00:00:00.000Z');
    put.run(at('2026-08-13'), at('2026-06-01'), 5, 3, pile[0]);
    for (const id of pile.slice(1, 12)) put.run(at('2026-12-20'), at('2026-06-01'), 5, 3, id);
    same('…also for a card that comes due on one', reviewStart().next, '2026-08-14T00:00:00.000Z');
    put.run(at('2026-08-14', 9), at('2026-06-01'), 5, 3, pile[0]);
    same('…and a later card keeps its own time', reviewStart().next, at('2026-08-14', 9));

    start(70, '2026-08-05');
    studiedUntil('2026-08-11');
    goTo('2026-08-11');
    off.addDaysOff('2026-08-11', '2026-08-12', '2026-08-11');
    const [piled, app] = both(['2026-08-11', '2026-08-12', '2026-08-13']);
    check('a pile after days off: the first day back asks for a share, on the phone too', piled.join() === app.join() && piled[0] === 0 && piled[2] > 0 && piled[2] < 70, [piled, app]);

    // Nobody planned to be away: the third day without study makes the next one the first day back.
    start(70, '2026-08-05');
    insLog.run(pile[75], at('2026-08-09'));
    goTo('2026-08-11');
    const [alone, meanwhile] = both(['2026-08-11', '2026-08-12', '2026-08-13', '2026-08-14']);
    check('days away without a plan: the pile until then, and a share from the fourth day on', alone.join() === meanwhile.join() && alone[1] === 70 && alone[2] > 0 && alone[2] < 70, [alone, meanwhile]);

    start(70, '2026-08-05');
    insLog.run(pile[75], at('2026-08-01'));
    goTo('2026-08-11');
    const asked = todayNow({ decayDays: 14 }).totals.dueFlashcards;
    agrees('while catching up: the day\'s share, today and tomorrow', both(['2026-08-11', '2026-08-12']), [asked, asked]);
    goTo('2026-08-11');
    const some = dueList().slice(0, 5);
    for (const r of some) reviewed(r.id, at('2026-08-11', 11), at('2026-12-20'));
    same('…five of them done: five fewer today', phone(dueTimes(), at('2026-08-11')), asked - 5);
    reviewed(some[0].id, at('2026-08-11', 11), at('2026-08-11', 11.9));
    same('…one due once more comes beside it', [phone(dueTimes(), at('2026-08-11')), dueList().length], [asked - 4, asked - 4]);
    for (const r of dueList()) reviewed(r.id, at('2026-08-11', 11), at('2026-12-20'));
    same('…the share done: none now, and the next ones tomorrow', [phone(dueTimes(), at('2026-08-11')), reviewStart().owed, reviewStart().next], [0, 0, '2026-08-12T00:00:00.000Z']);
    cu.moreToday();
    same('…"Do more today" gives the phone more too', phone(dueTimes(), at('2026-08-11')), dueList().length);

    db.prepare('DELETE FROM review_log').run();
    for (const r of logs) back.run(r.card_id, r.reviewed_at, r.rating, r.state_before);
    for (const c of cards) put.run(c.next_review, c.last_reviewed, c.stability, c.review_count, c.id);
    setSettingValue('days_off', kept[0]); setSettingValue('catch_up', kept[1]);
    goTo('2026-06-28');
}

// ===========================================================================
section('the plan around days off');
{
    goTo(TODAY);
    const ranges = [{ first: '2026-06-15', last: '2026-06-21' }];
    check('a week off is seven study days fewer', countStudyDays('2026-06-10', '2026-06-30', [1, 2, 3, 4, 5, 6, 7], ranges) === 14);
    check('…and only the ones the learner studies on', countStudyDays('2026-06-10', '2026-06-30', [1, 3], ranges) === countStudyDays('2026-06-10', '2026-06-30', [1, 3]) - 2);
    check('no topic day is a day off', getValidStudyDates('2026-06-10', '2026-06-30', [1, 2, 3, 4, 5, 6, 7], ranges).every(d => d < '2026-06-15' || d > '2026-06-21'));
    check('a stretch with nothing but days off keeps its days: the work goes somewhere', getValidStudyDates('2026-06-15', '2026-06-20', [1, 2, 3, 4, 5, 6, 7], ranges).length === 6);
    // Twenty days of study, June 1 to 20; five of them off, June 11 to 15.
    const all = [1, 2, 3, 4, 5, 6, 7], share = (d, r) => studyDayShare('2026-06-01', '2026-06-20', d, all, r);
    const ahead = [{ first: '2026-06-11', last: '2026-06-15' }];
    check('a deck: days off ahead make nobody late today', share('2026-06-10', ahead) === 0.5 && share('2026-06-10', []) === 0.5, share('2026-06-10', ahead));
    check('…the line waits while they last', share('2026-06-13', ahead) === 0.5 && share('2026-06-15', ahead) === 0.5, share('2026-06-13', ahead));
    check('…and then goes to the date: half in five days', Math.abs(share('2026-06-17', ahead) - 0.7) < 1e-9 && share('2026-06-20', ahead) === 1, share('2026-06-17', ahead));
    const planned = () => { refreshTopicDates({ today: TODAY }); return db.prepare("SELECT scheduled_start AS s, scheduled_end AS e FROM plan_nodes WHERE project_id = ? AND parent_id IS NOT NULL").all(pid); };
    const free = planned();
    check('the topics have dates, some of them that week', free.length === 20 && free.some(r => r.e >= '2026-06-15' && r.e <= '2026-06-21'), free.slice(0, 3));
    const id = off.addDaysOff('2026-06-15', '2026-06-21', TODAY);
    const moved = planned();
    check('days off set: none ends in them, none is lost', moved.length === 20 && moved.every(r => r.e && !(r.e >= '2026-06-15' && r.e <= '2026-06-21')), moved.map(r => r.e));
    const left = buildTodayData({ decayDays: 14 }).projects.find(p => p.id === pid);
    check('study days left leave them out', left.deadline.studyDaysLeft === 52 - 7, left.deadline);
    off.removeDaysOff(id, TODAY);
    // Set on June 8 for the 8th to the 12th, read on the 15th: seen from the course's start on the 1st, and gone for a new one.
    off.addDaysOff('2026-06-08', '2026-06-12', '2026-06-08');
    goTo('2026-06-15');
    const time = (pace) => courseTime({ ...pace, from: '2026-06-01', deadline: '2026-06-30', studyDays: [1, 2, 3, 4, 5, 6, 7] }).days;
    check('a course continued counts the days off since its start, a new one only those to come', time(newCoursePace({ from: '2026-06-01' })) === 25 && newCoursePace().daysOff.length === 0, time(newCoursePace({ from: '2026-06-01' })));
    goTo(TODAY);
    setSettingValue('days_off', '[]');
    check('taken out again: the old dates are back', JSON.stringify(planned()) === JSON.stringify(free));
}

section('the pace verdict');
{
    // Seven a week for eight weeks; 28 open, 28 days left: 7 a week is just enough.
    const days = Array.from({ length: 56 }, (_, i) => plus(TODAY, -i - 1));
    const pace = learnerPace(days, { since: plus(TODAY, -56), today: TODAY });
    const judge = (daysOff) => judgeDate(pace, { open: 28, deadline: plus(TODAY, 28), today: TODAY, daysOff });
    const week = [{ first: plus(TODAY, 7), last: plus(TODAY, 13) }];
    check('without days off it is on pace at 7 a week', judge([]).band === 'on_pace' && judge([]).needed === 7, judge([]).needed);
    check('a week off asks for 28 in three weeks, 9.33', judge(week).needed === 9.33 && judge(week).band !== 'on_pace', judge(week).needed);
    const free = judge([]).ranges.recent, later = judge(week).ranges.recent;
    check('the finish moves by that week', later.from === plus(free.from, free.from >= week[0].first ? 7 : 0) && later.to === plus(free.to, 7), [free, later]);
    const away = days.filter(d => d < plus(TODAY, -7));
    const quiet = learnerPace(away, { since: plus(TODAY, -56), today: TODAY });
    const holiday = learnerPace(away, { since: plus(TODAY, -56), today: TODAY, daysOff: [{ first: plus(TODAY, -7), last: plus(TODAY, -1) }] });
    check('a week of silence slows the pace, a week off does not', quiet.recent < 7 && Math.abs(holiday.recent - 7) < 1e-9, [quiet.recent, holiday.recent]);
    check('…and is no quiet week', quiet.quietWeeks === 1 && holiday.quietWeeks === 0);
    check('no days off: the same answer as before', JSON.stringify(learnerPace(days, { since: plus(TODAY, -56), today: TODAY, daysOff: [] })) === JSON.stringify(pace));
    // Four weeks of three topics, four days off in each: one on every day there was.
    const broken = [0, 1, 2, 3].flatMap(w => [1, 2, 3].map(i => plus(TODAY, -w * 7 - i)));
    const part = learnerPace(broken, { since: plus(TODAY, -28), today: TODAY, daysOff: [3, 2, 1, 0].map(w => ({ first: plus(TODAY, -w * 7 - 7), last: plus(TODAY, -w * 7 - 4) })) });
    const seven = judgeDate(part, { open: 12, deadline: plus(TODAY, 40), today: TODAY }).ranges;
    check('weeks with some days off: one a day, 12 topics in 12 days', Math.abs(part.recent - 7) < 1e-9 && Math.abs(part.best - 7) < 1e-9 && [seven.recent, seven.best].every(r => r.from === plus(TODAY, 11)), [part.recent, part.best, seven]);
    // Three topics a week, then a month off but for one day, with three on that day.
    const usual = [4, 5, 6, 7].flatMap(w => [1, 2, 3].map(i => plus(TODAY, -w * 7 - i)));
    const month = [{ first: plus(TODAY, -28), last: plus(TODAY, -2) }];
    const paceOf = (days) => learnerPace(days, { since: plus(TODAY, -56), today: TODAY, daysOff: month });
    const burst = paceOf([...usual, ...[1, 1, 1].map(i => plus(TODAY, -i))]);
    check('one good day between days off is no 21 a week', burst.recent < 6 && Math.abs(burst.best - 3) < 1e-9, [burst.recent, burst.best]);
    const worked = paceOf([...usual, ...[0, 1, 2, 3].flatMap(w => [1, 2, 3].map(i => plus(TODAY, -w * 7 - i)))]);
    check('three a week right through days off is not counted as if only the open day had them', worked.recent >= 3 && worked.recent < 4 && Math.abs(worked.best - 3) < 1e-9, [worked.recent, worked.best]);
    const target = (daysOff) => weeklyTarget({ open: 28, doneThisWeek: 0, deadline: '2026-07-06', weekStart: '2026-06-08', daysOff });
    check('this week\'s goal: 7; none when all of it is off', target([]) === 7 && target([{ first: '2026-06-08', last: '2026-06-14' }]) === null, [target([]), target([{ first: '2026-06-08', last: '2026-06-14' }])]);
    // 14 topics by Thursday: Friday to Sunday are after it. By Tuesday next week, with Thursday to Sunday off: three open days now, one then.
    const near = (deadline, daysOff) => weeklyTarget({ open: 14, doneThisWeek: 0, deadline, weekStart: '2026-06-08', daysOff });
    check('days off after the date leave this week\'s goal alone', near('2026-06-11', []) === 14 && near('2026-06-11', [{ first: '2026-06-12', last: '2026-06-14' }]) === 14
        && near('2026-06-08', [{ first: '2026-06-09', last: '2026-06-14' }]) === 14, near('2026-06-11', [{ first: '2026-06-12', last: '2026-06-14' }]));
    check('this week all off and the date next week: no goal now', near('2026-06-18', [{ first: '2026-06-08', last: '2026-06-17' }]) === null, near('2026-06-18', [{ first: '2026-06-08', last: '2026-06-17' }]));
    check('…and days off before it put their part on the open days: 14 x 3 / 4', near('2026-06-16', [{ first: '2026-06-11', last: '2026-06-14' }]) === 11, near('2026-06-16', [{ first: '2026-06-11', last: '2026-06-14' }]));
}

// ===========================================================================
section('the routes');
{
    const app = (await import('../server/app.js')).createApp();
    const server = createServer(app);
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, path, body) => {
        const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
    };
    const empty = await call('GET', '/api/breaks');
    check('GET: nothing set, nothing to catch up', empty.status === 200 && empty.body.breaks.length === 0 && empty.body.current === null, empty.body);
    const look = await call('GET', '/api/breaks/preview?first=2026-07-20&last=2026-08-05');
    const e = look.body.effects?.find(x => x.projectId === pid);
    check('preview: the course whose date is inside, and its last day of study before', look.status === 200 && e?.lastDay === '2026-07-19' && e.after > e.before && e.unit === 'topics', look.body);
    check('…writes nothing', (await call('GET', '/api/breaks')).body.breaks.length === 0);
    check('preview of wrong days: a refusal in words', (await call('GET', '/api/breaks/preview?first=2026-07-20&last=2026-07-01')).status === 400);
    const none = await call('GET', `/api/breaks/preview?first=${TODAY}&last=2026-07-31`);
    check('no study day left before the date: it does not fit', none.body.effects.find(x => x.projectId === pid)?.fits === false, none.body);
    check('a learner with too little behind them: whether the date holds is not known', e.fits === null, e);
    const added = await call('POST', '/api/breaks', { first: TODAY, last: '2026-06-12' });
    check('POST adds them and answers with the plan', added.status === 200 && added.body.current?.first === TODAY && added.body.breaks.length === 1, added.body);
    const twice = await call('POST', '/api/breaks', { first: '2026-06-12', last: '2026-06-13' });
    check('an overlap is refused with its words', twice.status === 400 && !!twice.body.messageKey, twice.body);
    check('…already when it is looked at', (await call('GET', '/api/breaks/preview?first=2026-06-12&last=2026-06-13')).status === 400);
    let id = added.body.breaks[0].id;
    check('…unless those are being taken out in the same edit', (await call('GET', `/api/breaks/preview?first=2026-06-12&last=2026-06-13&without=${id}`)).status === 200);
    const swap = await call('POST', '/api/breaks', { first: '2026-06-12', last: '2026-06-14', without: [id] });
    check('POST takes some out and adds others in one write', swap.status === 200 && swap.body.breaks.length === 1 && swap.body.breaks[0].last === '2026-06-14', swap.body);
    check('…or only takes some out', (await call('POST', '/api/breaks', { without: [swap.body.breaks[0].id] })).body.breaks?.length === 0);
    check('…and with neither it is refused', (await call('POST', '/api/breaks', {})).status === 400);
    id = (await call('POST', '/api/breaks', { first: TODAY, last: '2026-06-12' })).body.breaks[0].id;
    check('study today: no longer resting, still in the list', (await call('POST', `/api/breaks/${id}/study`)).body.current === null);
    check('DELETE takes them out; a second time is 404', (await call('DELETE', `/api/breaks/${id}`)).body.breaks.length === 0 && (await call('DELETE', `/api/breaks/${id}`)).status === 404);
    check('spread wants a whole number of days', (await call('POST', '/api/breaks/spread', { days: 0 })).status === 400 && (await call('POST', '/api/breaks/spread', { days: '3' })).status === 400);
    check('a look at a speed: nothing to catch up is null, no number is refused', (await call('GET', '/api/breaks/spread?days=3')).body === null && (await call('GET', '/api/breaks/spread?days=x')).status === 400 && (await call('GET', '/api/breaks/spread')).status === 400);
    const late = [await call('POST', '/api/breaks/spread', { days: 3 }), await call('POST', '/api/breaks/more'), await call('POST', '/api/breaks/spread/undo', { from: '{}', to: '{}' })];
    check('a pace, more, or Undo with nothing to catch up: refused in words, never a success', late.every(r => r.status === 409 && !!r.body.messageKey), late);
    server.close();
}

section('the assistant and sync');
{
    const quiet = buildTodayBriefingContext({ decayDays: 14 });
    check('nothing set: the snapshot says nothing of it', !('daysOff' in quiet) && !('catchingUp' in quiet));
    off.addDaysOff('2026-06-20', '2026-06-22', TODAY);
    check('days off are in the snapshot with their dates', JSON.stringify(buildTodayBriefingContext({ decayDays: 14 }).daysOff) === JSON.stringify([{ from: '2026-06-20', to: '2026-06-22' }]));
    const prompt = JSON.stringify(AI_PROMPTS.assistant({}, 'hi'));
    check('the assistant is taught both blocks', prompt.includes('```break') && prompt.includes('```catchup'), prompt.length);
    const takes = (key, value) => { try { sync.SERVER_SETTING_CHECKS[key](value); return true; } catch { return false; } };
    check('sync takes the two settings as this app writes them', takes('days_off', getSetting('days_off', '')) && takes('catch_up', getSetting('catch_up', '')), [getSetting('days_off', ''), getSetting('catch_up', '')]);
    check('…and refuses anything else', !takes('days_off', '[{"id":1,"first":"x","last":"y"}]') && !takes('days_off', '{}') && !takes('catch_up', '{"perDay":-1}') && !takes('catch_up', 'null'));
}

section('without the files of the cards');
{
    db.prepare("DELETE FROM settings WHERE key = 'days_off'").run();
    db.prepare("UPDATE flashcards SET next_review = ?, front = CASE WHEN id % 16 = 0 THEN front ELSE '' END").run(at('2026-08-01'));
    setSettingValue('catch_up', JSON.stringify({ gap: LAST, from: TODAY, perDay: 5, chosen: true }));
    goTo('2026-08-09');
    db.function('files_here', media => 0); (await import('../server/cardFiles.js')).filesStayBehind(() => false);
    const { plan, waiting } = cu.reviewGate(); check('a new pile that is mostly pictures starts the catch-up anew: it does not end it', plan?.from === '2026-08-09' && waiting > 0 && waiting < 20, { plan, waiting });
    // Nothing owed, and the next card due is one whose picture is not on this phone.
    db.prepare("DELETE FROM settings WHERE key = 'catch_up'").run();
    db.prepare("UPDATE flashcards SET next_review = CASE WHEN front = '' THEN ? ELSE ? END").run(at('2026-08-11'), at('2026-08-14'));
    const { next } = (await import('../server/dueTimes.js')).reviewStart({ now: new Date(Date.now()) });
    check('the next review it names is one that can be asked here', next === at('2026-08-14'), next);
}

console.log(`\ndays-off-gates: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
