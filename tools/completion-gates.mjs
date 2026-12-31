#!/usr/bin/env node
/**
 * Deterministic gates for the finished-project screen.
 *
 * Four things are checked here and they fail in four different ways:
 *
 *   **Is it finished?** The rule has to agree with `server/progress.js` exactly
 *   — including in the one case where the ring says 100% and the answer is no,
 *   because a 5,000-card deck one card short rounds up.
 *   **Does it get its screen?** Every finished project is offered one, also
 *   behind an older one that was shown before.
 *   **What did it take?** Counts that must never include an imported Anki
 *   revlog, never count a card rating twice, and never estimate.
 *   **Does it fit on the page?** The poster's layout is pure arithmetic over a
 *   text measurer, so a title in Russian, a title that is one unbreakable
 *   80-character word and a title of one letter can all be laid out here and
 *   asserted to be inside the frame — the failure a screenshot finds late.
 *   The globe's film is arithmetic too: every kind of course is walked here
 *   second by second.
 *
 * No model, no network, a throwaway database.
 *
 *   node tools/completion-gates.mjs
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { createCanvas } = require('@napi-rs/canvas');

const scratch = mkdtempSync(join(tmpdir(), 'completion-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
// …and VAULT_ROOT, or the startup media sweep runs against the learner's own
// library, and that sweep deletes real files.
process.env.VAULT_ROOT = join(scratch, 'vault');

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const S = new URL('../server/', import.meta.url).href;
const db = (await import(S + 'database.js')).default;
const {
    projectCompletion, markCelebrated, clearCelebrated, celebratedProjects,
    bucketActivity, bucketSizeFor, activitySpan, MAX_BUCKETS, MIN_BUCKETS,
} = await import(S + 'completion.js');

const { createApp } = await import(S + 'app.js');
const { loadProjectSummaries } = await import(S + 'projectSummary.js');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; } else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const eq = (label, actual, expected) =>
    check(label, Object.is(actual, expected), `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
const section = (name) => console.log(`\n${name}`);

/* ── fixtures ────────────────────────────────────────────────────────────── */

const mkProject = (name, extra = {}) => Number(db.prepare(`
    INSERT INTO projects (name, color, icon, status, start_date, deadline)
    VALUES (?, '#3B82F6', 'folder', ?, ?, ?)
`).run(name, extra.status ?? 'active', extra.start ?? null, extra.deadline ?? null).lastInsertRowid);

const mkNode = (projectId, title, extra = {}) => Number(db.prepare(`
    INSERT INTO nodes (project_id, parent_id, title, status, is_note, position, role, completed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`).run(
    projectId, extra.parent ?? null, title, extra.status ?? 'not_started',
    extra.note ? 1 : 0, extra.position ?? 0, extra.role ?? 'topic', extra.completedAt ?? null,
).lastInsertRowid);

const mkCard = (nodeId, met) => Number(db.prepare(`
    INSERT INTO flashcards (node_id, front, back, review_count, last_reviewed)
    VALUES (?, 'q', 'a', ?, ?)
`).run(nodeId, met ? 1 : 0, met ? '2026-06-01T10:00:00Z' : null).lastInsertRowid);

const mkReview = (cardId, at, source = 'app') => db.prepare(`
    INSERT INTO review_log (card_id, reviewed_at, rating, source, external_id)
    VALUES (?, ?, 3, ?, ?)
`).run(cardId, at, source, source === 'app' ? null : `ext-${cardId}-${at}-${Math.random()}`);

const mkEvidence = (nodeId, at, { type = 'quiz', score = 8, total = 10 } = {}) => db.prepare(`
    INSERT INTO mastery_evidence (node_id, evidence_type, score, total, metadata, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
`).run(nodeId, type, score, total, JSON.stringify({ source: 'feed' }), at);

/* ── is it finished? ─────────────────────────────────────────────────────── */
section('finished, and the cases where 100% is not');

{
    const empty = mkProject('nothing in it');
    const c = projectCompletion(empty);
    check('a project with no topics and no cards is never finished', c.complete === false);
    eq('…and its progress is zero, not NaN', c.work.fraction, 0);
}

{
    const course = mkProject('two topics');
    const a = mkNode(course, 'one');
    const b = mkNode(course, 'two');
    check('an open course is not finished', projectCompletion(course).complete === false);
    db.prepare(`UPDATE nodes SET status = 'completed', completed_at = '2026-06-02T09:00:00Z' WHERE id = ?`).run(a);
    check('half of it is still not finished', projectCompletion(course).complete === false);
    db.prepare(`UPDATE nodes SET status = 'completed', completed_at = '2026-06-05T09:00:00Z' WHERE id = ?`).run(b);
    const done = projectCompletion(course);
    check('closing the last topic finishes it', done.complete === true);
    eq('and the progress rule agrees', Math.round(done.work.fraction * 100), 100);
    eq('both topics counted as proven', done.work.topics.completed, 2);
    eq('none skipped', done.work.topics.skipped, 0);
}

{
    // The whole reason this is not a comparison against the rounded percentage.
    const deck = mkProject('a big deck');
    const stage = mkNode(deck, 'Stage 1', { role: 'pagination' });
    for (let i = 0; i < 5168; i++) mkCard(stage, i < 5167);
    const almost = projectCompletion(deck);
    eq('5,167 of 5,168 cards rounds to 100% on the card', Math.round(almost.work.fraction * 100), 100);
    check('…and is NOT finished', almost.complete === false);
    db.prepare(`UPDATE flashcards SET review_count = 1, last_reviewed = '2026-06-09T10:00:00Z'
                WHERE node_id = ? AND review_count = 0`).run(stage);
    check('the last card finishes it', projectCompletion(deck).complete === true);
}

{
    // The same near-miss on the OTHER code path. A pagination stage is not a
    // work leaf, so the deck above never went through the per-topic rule at all
    // — and a "finished means roughly 100%" mutation survived the suite until
    // this case existed. A topic held in cards is the path that rule is on.
    const course = mkProject('a topic held in cards');
    const topic = mkNode(course, 'Vocabulary');
    for (let i = 0; i < 5168; i++) mkCard(topic, i < 5167);
    const almost = projectCompletion(course);
    eq('a topic 1 card short of its 5,168 rounds to 100%', Math.round(almost.work.fraction * 100), 100);
    check('…and the topic is not finished', almost.complete === false);
    db.prepare(`UPDATE flashcards SET review_count = 1, last_reviewed = '2026-06-09T10:00:00Z'
                WHERE node_id = ? AND review_count = 0`).run(topic);
    check('meeting the last card finishes the topic', projectCompletion(course).complete === true);
}

{
    const skipped = mkProject('skipped end to end');
    const a = mkNode(skipped, 'one');
    const b = mkNode(skipped, 'two');
    db.prepare(`UPDATE nodes SET status = 'skipped' WHERE id IN (?, ?)`).run(a, b);
    const c = projectCompletion(skipped);
    eq('skipping everything still reads 100%', Math.round(c.work.fraction * 100), 100);
    check('…but never opens the screen: nothing was actually done', c.complete === false);
    eq('and the skipped count is kept, to be said out loud', c.work.topics.skipped, 2);
}

{
    const mixed = mkProject('one skipped, one proven');
    const a = mkNode(mixed, 'one', { status: 'completed', completedAt: '2026-06-03T09:00:00Z' });
    mkNode(mixed, 'two', { status: 'skipped' });
    mkCard(a, true);
    const c = projectCompletion(mixed);
    check('a course finished with one skip IS finished', c.complete === true);
    eq('…and says how many were skipped', c.work.topics.skipped, 1);
    eq('…without folding them into the proven count', c.work.topics.completed, 1);
}

{
    const notes = mkProject('notes are not work');
    const parent = mkNode(notes, 'topic', { status: 'completed', completedAt: '2026-06-04T09:00:00Z' });
    mkNode(notes, 'reading', { parent, note: true });
    const c = projectCompletion(notes);
    check('a topic whose only children are notes is still a leaf', c.complete === true);
    eq('…and counts once', c.work.topics.total, 1);
}

/* ── what did it take? ───────────────────────────────────────────────────── */
section('a deck met in full is on its plan, and a removed plan leaves no line');

{
    // The summary and the pace are two readers of one number. A deck with no
    // topics (stages only) must not get `no_tasks` and 0% from pace while this
    // screen calls it finished — its schedule card would say "Not started" over
    // a deck the learner has met in full.
    const { calculatePace, removeSchedule } = await import(S + 'scheduling.js');
    const day = (n) => new Date(Date.now() + n * 86400000).toISOString().split('T')[0];
    const deck = mkProject('a deck met in full', { start: day(-20), deadline: day(20) });
    const stage = mkNode(deck, 'Stage 1', { role: 'pagination' });
    for (let i = 0; i < 40; i++) mkReview(mkCard(stage, true), `${day(-1)}T10:00:00Z`);
    const c = projectCompletion(deck);
    const pace = calculatePace(deck);
    check('the deck met in full is finished', c.complete === true);
    eq('its pace reads the summary\'s own progress', pace.actualProgress, Math.round(c.work.fraction * 100));
    check('…and says it is ahead of its plan, not "no tasks"', pace.paceStatus === 'ahead', pace.paceStatus);
    check('with a window, the summary states the plan', c.schedule !== null);
    removeSchedule(deck);
    const after = projectCompletion(deck);
    check('a removed schedule leaves no plan line on the summary', after.schedule === null && after.project.deadline === null);
    check('…and removing it touched nothing that was done', after.complete === true && after.work.fraction === c.work.fraction);
}

section('counts that must not be inflated');

const effortProject = mkProject('effort', { deadline: '2026-06-30' });
{
    const topic = mkNode(effortProject, 'topic', { status: 'completed', completedAt: '2026-06-10T08:00:00Z' });
    const card = mkCard(topic, true);
    for (const day of ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-08']) {
        mkReview(card, `${day}T10:00:00Z`);
        mkReview(card, `${day}T10:05:00Z`);
    }
    // An imported Anki revlog: the learner's history, but not work done here.
    mkReview(card, '2019-04-04T10:00:00Z', 'anki');
    mkReview(card, '2019-04-05T10:00:00Z', 'anki');
    mkEvidence(topic, '2026-06-02T11:00:00Z', { score: 9, total: 10 });
    // Card evidence is a batch of ratings already counted as reviews.
    mkEvidence(topic, '2026-06-02T11:30:00Z', { type: 'flashcard', score: 18, total: 20 });

    const c = projectCompletion(effortProject);
    eq('reviews count rows this app wrote', c.effort.reviews, 8);
    eq('…and not the imported revlog', c.effort.cardsSeen, 1);
    eq('answers exclude card-derived evidence', c.effort.answers, 10);
    eq('…and so does the correct count', c.effort.correct, 9);
    eq('accuracy is the ratio of those two', Math.round((c.effort.accuracy ?? 0) * 100), 90);
    eq('the span starts at the first day of work HERE', c.span.firstDay, '2026-06-01');
    eq('…and ends at the last', c.span.lastDay, '2026-06-10');
    eq('days with any activity', c.span.studyDays, 5);
    eq('calendar days from end to end', c.span.calendarDays, 10);
    eq('the longest unbroken run', c.span.longestStreak, 3);
    eq('the busiest day is the one with the most records', c.span.bestDay.date, '2026-06-02');
    eq('…counting every record on it', c.span.bestDay.count, 3);
    eq('early is measured to the last day of work, not to today', c.schedule.daysEarly, 20);
}

{
    const quiet = mkProject('never answered anything');
    const topic = mkNode(quiet, 'topic', { status: 'completed', completedAt: '2026-06-01T09:00:00Z' });
    mkCard(topic, true);
    const c = projectCompletion(quiet);
    eq('no questions asked is null accuracy, not 0%', c.effort.accuracy, null);
    eq('no deadline is no schedule line', c.schedule, null);
}

/* ── the dismissal, and getting the ending back ──────────────────────────── */
section('seen once, and offered again if it is finished again');

{
    const again = mkProject('finished twice');
    const a = mkNode(again, 'one', { status: 'completed', completedAt: '2026-06-01T09:00:00Z' });
    check('finished', projectCompletion(again).complete === true);
    check('not yet seen', projectCompletion(again).celebrated === false);
    markCelebrated(again);
    check('seen', projectCompletion(again).celebrated === true);
    check('the set holds it', celebratedProjects().has(again));

    mkNode(again, 'a new chapter');
    check('adding a topic unfinishes it', projectCompletion(again).complete === false);
    check('…which forgets the dismissal, so the next ending is shown', celebratedProjects().has(again) === false);

    db.prepare(`UPDATE nodes SET status = 'completed', completed_at = '2026-07-01T09:00:00Z'
                WHERE project_id = ? AND status != 'completed'`).run(again);
    const second = projectCompletion(again);
    check('finishing it again is a fresh ending', second.complete === true && second.celebrated === false);
    check('the first topic is still counted', second.work.topics.completed === 2, String(a));

    // The app lists its courses all the time and reads the summary of an
    // unfinished one never, so the list has to notice it too.
    markCelebrated(again);
    loadProjectSummaries();
    check('listing a finished course keeps it as shown', celebratedProjects().has(again));
    const more = mkNode(again, 'one more chapter');
    loadProjectSummaries();
    check('listing it with new work in it forgets that', !celebratedProjects().has(again));
    db.prepare("UPDATE nodes SET status = 'completed', completed_at = '2026-08-01T09:00:00Z' WHERE id = ?").run(more);
    check('…so the next ending is shown', projectCompletion(again).complete === true && projectCompletion(again).celebrated === false);

    // Added and done with no list read in between.
    markCelebrated(again);
    const server = createServer(createApp());
    server.listen(0, '127.0.0.1');
    await new Promise((ok) => server.once('listening', ok));
    const post = (path, body) => fetch(`http://127.0.0.1:${server.address().port}/api/nodes${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).then(r => r.status);
    const add = (body) => post('', { project_id: again, ...body });
    eq('a note is added', await add({ title: 'a note', is_note: 1 }), 200);
    check('a note is no new work', celebratedProjects().has(again));
    eq('a topic is added', await add({ title: 'the last one' }), 200);
    check('a new topic is', !celebratedProjects().has(again));
    const finishAndSee = () => {
        db.prepare("UPDATE nodes SET status = 'completed', completed_at = '2026-08-02T09:00:00Z' WHERE project_id = ? AND status <> 'completed'").run(again);
        markCelebrated(again);
    };
    finishAndSee();
    eq('a topic is put in a phase', await post(`/${a}/wrap`, { title: 'a phase' }), 200);
    check('which is no new work', celebratedProjects().has(again));
    eq('a topic is added under a studied one', await post(`/${a}/wrap`, { title: 'a section', add: 'deeper' }), 200);
    check('which is', !celebratedProjects().has(again));
    finishAndSee();
    db.exec("CREATE TEMP TRIGGER refuse_deeper BEFORE INSERT ON nodes WHEN NEW.title = 'refused' BEGIN SELECT RAISE(ABORT, 'refused'); END");
    const quiet = console.error; console.error = () => {};
    eq('adding one that cannot be saved fails', await post(`/${a}/wrap`, { title: 'a section', add: 'refused' }), 500);
    console.error = quiet;
    db.exec('DROP TRIGGER refuse_deeper');
    check('and leaves the ending as shown', celebratedProjects().has(again));
    server.closeAllConnections();
    server.close();
}

/* ── the chart's arithmetic ──────────────────────────────────────────────── */
section('the activity series');

const daysFrom = (start, count, step = 1) => Array.from({ length: count }, (_, i) => ({
    day: new Date(Date.parse(`${start}T00:00:00Z`) + i * step * 86_400_000).toISOString().slice(0, 10),
    n: i + 1,
}));

check('two days of work draw no chart — a sentence says it better',
    bucketActivity(daysFrom('2026-06-01', 2)) === null);
check('three do', bucketActivity(daysFrom('2026-06-01', 3))?.buckets.length === 3);

for (const spanDays of [3, 7, 29, 30, 31, 60, 90, 180, 365, 900, 3650]) {
    const rows = [{ day: '2024-01-01', n: 1 }, {
        day: new Date(Date.parse('2024-01-01T00:00:00Z') + (spanDays - 1) * 86_400_000).toISOString().slice(0, 10),
        n: 1,
    }];
    const chart = bucketActivity(rows);
    check(`a ${spanDays}-day span fits the bar budget`,
        chart != null && chart.buckets.length <= MAX_BUCKETS && chart.buckets.length >= MIN_BUCKETS,
        `${chart?.buckets.length} bars of ${chart?.days}d`);
}

{
    const rows = daysFrom('2026-01-01', 200);
    const chart = bucketActivity(rows);
    const charted = chart.buckets.reduce((a, b) => a + b.count, 0);
    const real = rows.reduce((a, b) => a + b.n, 0);
    eq('bucketing loses nothing', charted, real);
    eq('the first bucket starts on the first day', chart.buckets[0].start, '2026-01-01');
    check('and the last bucket holds the last day',
        Date.parse(`${chart.buckets[chart.buckets.length - 1].start}T00:00:00Z`) + chart.days * 86_400_000
        > Date.parse('2026-07-19T00:00:00Z'));
}

eq('one day of work is one bucket wide', bucketSizeFor(1), 1);
check('a decade still buckets', bucketSizeFor(3650) >= 180);

{
    const span = activitySpan([
        { day: '2026-03-01', n: 5 }, { day: '2026-03-02', n: 40 }, { day: '2026-03-03', n: 1 },
        { day: '2026-03-09', n: 2 },
    ]);
    eq('the streak breaks on a gap', span.longestStreak, 3);
    eq('the busiest day is the busiest, not the last', span.bestDay.date, '2026-03-02');
    eq('study days are days, not records', span.studyDays, 4);
}
check('no activity at all has no span', activitySpan([]) === null);

/* ── the record the globe draws ──────────────────────────────────────────── */
section('the walk through a finished course');

const { completionScene } = await import(S + 'completionScene.js');
const mkTime = (nodeId, hour, minutes) => db.prepare(
    `INSERT INTO study_time (node_id, hour, activity, active_ms) VALUES (?, ?, 'reading', ?)`,
).run(nodeId, hour, minutes * 60_000);
// The day the clock started. A new library's is today, so work dated before
// today would be work the clock never saw.
const clockSince = (day) => db.prepare(`INSERT INTO settings (key, value) VALUES ('study_time_since', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(day);
const clockWas = db.prepare(`SELECT value FROM settings WHERE key = 'study_time_since'`).get().value;
clockSince('2019-01-01');

{
    // Finished out of outline order, with a day without study, a skip, a note and a deck slice.
    const course = mkProject('a walk');
    const late = mkNode(course, 'Section B', { position: 1 });
    const early = mkNode(course, 'Section A', { position: 0 });
    const b1 = mkNode(course, 'B one', { parent: late, status: 'completed', completedAt: '2026-05-01T18:00:00Z' });
    const a1 = mkNode(course, 'A one', { parent: early, position: 0, status: 'completed', completedAt: '2026-05-04T18:00:00Z' });
    const a2 = mkNode(course, 'A two', { parent: early, position: 1, status: 'skipped', completedAt: '2026-05-04T18:05:00Z' });
    mkNode(course, 'a note', { parent: a1, note: true, status: 'completed', completedAt: '2026-05-02T18:00:00Z' });
    mkTime(b1, '2026-05-01T18', 30);
    mkTime(a1, '2026-05-02T18', 10);
    mkTime(a1, '2026-05-04T18', 15);
    const s = completionScene(course);
    eq('topics come in the order they were finished', s.topics.map(t => t.id).join(','), [b1, a1, a2].join(','));
    eq('each names its section', s.topics.map(t => t.section).join(','), 'Section B,Section A,Section A');
    eq('and its place in the outline', s.topics.map(t => t.order).join(','), '2,0,1');
    eq('a skipped topic says so', s.topics.map(t => t.skipped).join(','), 'false,false,true');
    eq('the time is that topic’s own', s.topics.map(t => t.ms).join(','), `${30 * 60_000},${25 * 60_000},0`);
    eq('the day it was finished', s.topics[0].day, '2026-05-01');
    eq('every calendar day has a bar, the day without study too', s.days.map(d => `${d.day}:${d.value}`).join(' '),
        `2026-05-01:${30 * 60_000} 2026-05-02:${10 * 60_000} 2026-05-03:0 2026-05-04:${15 * 60_000}`);
    eq('the bars are time', s.measure, 'time');
    eq('and a course of topics no cards', s.cards, null);
    eq('the section headings are named, they are not topics', s.headings.join(','), [early, late].join(','));
    eq('an unknown course has no record', completionScene(999_999), null);
}
{
    // Part of the work is older than the clock: its minutes are not the whole.
    const course = mkProject('older than the clock');
    const one = mkNode(course, 'one', { status: 'completed', completedAt: '2020-01-01T09:00:00Z' });
    const two = mkNode(course, 'two', { status: 'completed', completedAt: '2020-01-03T09:00:00Z' });
    mkTime(two, '2020-01-03T09', 20);
    clockSince('2020-01-02');
    const s = completionScene(course);
    check('the clock missed some of it', projectCompletion(course).time?.partial === true);
    eq('so the bars count things done, on every day alike', s.measure, 'count');
    eq('one a day and none on the day without study', s.days.map(d => d.value).join(','), '1,0,1');
    eq('the topic nobody timed has no time, not zero', s.topics.find(t => t.id === one).ms, null);
    mkTime(two, '2020-01-02T09', 20);
    const [, read, done] = completionScene(course).days;
    check('a day that was only read on is not one without study', read.value > 0 && read.value < done.value, JSON.stringify(read));
    clockSince('2019-01-01');
}
{
    // A deck: its cards in the order they were met.
    const deck = mkProject('a walk of cards');
    const stage = mkNode(deck, 'Stage 1', { role: 'pagination' });
    for (let i = 0; i < 5; i++) {
        const card = mkCard(stage, true);
        mkReview(card, `2026-07-0${i < 3 ? 1 : 2}T10:0${i}:00Z`);
        mkReview(card, '2026-07-04T10:00:00Z');
    }
    const known = mkCard(stage, true);
    mkReview(known, '2025-01-01T10:00:00Z', 'anki');
    mkCard(stage, true);
    const s = completionScene(deck);
    eq('a deck has no topics to walk', s.topics.length, 0);
    eq('its cards stand by the day they were first met here; one met elsewhere has no day',
        s.cards.map(c => `${c.day}:${c.n}`).join(' '), 'null:2 2026-07-01:3 2026-07-02:2');
    eq('and every met card is there', s.cards.reduce((a, c) => a + c.n, 0), projectCompletion(deck).work.cards.met);
}
{
    // A topic finished by meeting its cards has no closing date of its own.
    const course = mkProject('closed and carded');
    const closed = mkNode(course, 'closed', { status: 'completed', completedAt: '2026-07-09T10:00:00Z' });
    const carded = mkNode(course, 'carded', { position: 1 });
    mkReview(mkCard(carded, true), '2026-07-08T10:00:00Z');
    const undated = mkNode(course, 'no date', { position: 2, status: 'completed' });
    const s = completionScene(course);
    eq('it takes the day of its last new card, and one with no date at all ends the line undated',
        s.topics.map(t => `${t.id}:${t.day}`).join(' '), `${carded}:2026-07-08 ${closed}:2026-07-09 ${undated}:null`);
    mkReview(mkCard(undated, true), '2026-07-20T10:00:00Z');
    eq('a card met later does not date a topic that was finished without one', completionScene(course).topics.find(t => t.id === undated).day, null);
    const passed = mkNode(course, 'passed over', { position: 3, status: 'skipped' });
    mkReview(mkCard(passed, true), '2026-07-21T10:00:00Z');
    eq('…nor one that was skipped', completionScene(course).topics.find(t => t.id === passed).day, null);
    const learnt = mkNode(course, 'learnt elsewhere', { position: 4 });
    const met = mkReview(mkCard(learnt, true), '2026-07-22T10:00:00Z').lastInsertRowid;
    eq('a topic is finished by its last new card', completionScene(course).topics.find(t => t.id === learnt).day, '2026-07-22');
    db.prepare('UPDATE review_log SET state_before = 2 WHERE id = ?').run(met);
    eq('…not by the first review here of a card that came already learnt', completionScene(course).topics.find(t => t.id === learnt).day, null);
    markCelebrated(course);
    check('a finished course can be marked as seen', celebratedProjects().has(course));
    mkNode(course, 'added since', { position: 3 });
    clearCelebrated(course);
    markCelebrated(course);
    check('…an open one cannot, or its first ending would be a repeat', !celebratedProjects().has(course));
    eq('a course with something open again has no walk', completionScene(course).topics.length, 0);
}
{
    // Topics closed only by their cards are still topics, not a deck; and with no
    // minute on the clock none of them has a time.
    const course = mkProject('closed by its cards');
    ['one', 'two'].forEach((name, i) =>
        mkReview(mkCard(mkNode(course, name, { position: i }), true), `2026-07-2${i}T10:00:00Z`));
    const s = completionScene(course);
    eq('a course finished through its cards is walked topic by topic', `${s.topics.length} ${s.cards}`, '2 null');
    eq('nobody timed it, so no topic has a time', s.topics.map(t => t.ms).join(), ',');

    // One topic that holds a whole deck is a deck: 40 days of cards, not one field.
    const flat = mkProject('one topic, a whole deck');
    const all = mkNode(flat, 'one');
    ['01', '02', '02'].forEach(d => mkReview(mkCard(all, true), `2026-07-${d}T10:00:00Z`));
    const deck = completionScene(flat);
    eq('one topic closed by its cards is walked card by card', `${deck.topics.length} ${deck.cards?.map(d => d.n)}`, '0 1,2');
    db.prepare(`UPDATE nodes SET status = 'completed', completed_at = '2026-07-03T10:00:00Z' WHERE id = ?`).run(all);
    eq('one topic the learner finished is a topic', `${completionScene(flat).topics.length} ${completionScene(flat).cards}`, '1 null');
}
{
    // The day is the learner's, not UTC's.
    const course = mkProject('late in Auckland');
    mkNode(course, 'one', { status: 'completed', completedAt: '2026-08-01T13:30:00Z' });
    const server = createServer(createApp());
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const get = (id, zone) => fetch(`http://127.0.0.1:${server.address().port}/api/projects/${id}/completion/scene`,
        { headers: zone ? { 'X-Time-Zone': zone } : {} });
    const there = await (await get(course, 'Pacific/Auckland')).json();
    eq('the page asks over the network and gets its own day', there.topics?.[0]?.day, '2026-08-02');
    eq('an unknown course is a 404', (await get(999_999)).status, 404);
    server.close();
}
{
    const course = mkProject('finished twice');
    const id = mkNode(course, 'one', { status: 'completed', completedAt: '2026-08-05T10:00:00Z' });
    eq('the first ending is the first', projectCompletion(course).again, false);
    markCelebrated(course);
    eq('looking at it again is not finishing it again', projectCompletion(course).again, false);
    db.prepare(`UPDATE nodes SET status = 'in_progress', completed_at = NULL WHERE id = ?`).run(id);
    projectCompletion(course);
    db.prepare(`UPDATE nodes SET status = 'completed', completed_at = '2026-08-06T10:00:00Z' WHERE id = ?`).run(id);
    eq('opened up and finished again, it says so', projectCompletion(course).again, true);
}
clockSince(clockWas);

/* ── what the screen says ────────────────────────────────────────────────── */
section('the tiles and the sentence');

const stub = join(scratch, 'stub.js');
writeFileSync(stub, 'export const api = { getCompletionScene: (id) => globalThis.__ask.scene(id), getAtlas: () => globalThis.__ask.atlas() };\nexport const k = (s) => s;\nexport const currentLocale = () => "en";\nexport default { t: (key, vars) => String(key).replace(/{{(\\w+)}}/g, (_, name) => String(vars?.[name])) };\n');
async function bundleClient(entry) {
    const outfile = join(scratch, entry.replace(/[\\/]/g, '_').replace(/\.tsx?$/, '.mjs'));
    await esbuild.build({
        entryPoints: [join(repoRoot, entry)],
        bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
        plugins: [{
            name: 'stub-runtime',
            setup(build) { build.onResolve({ filter: /(^|\/)(api|i18n)$/ }, () => ({ path: stub })); },
        }],
    });
    return outfile;
}

const summary = await import(pathToFileURL(await bundleClient('src/components/completion/summary.ts')).href);
const cert = await import(pathToFileURL(await bundleClient('src/components/completion/certificate.ts')).href);

// An identity translator with visible interpolation: a gate must never assert
// English, only that the right VALUES reach the right slot.
const text = {
    t: (key, vars) => String(key).replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars?.[k] ?? `{{${k}}}`)),
    num: (v) => String(v),
    date: (d) => d,
    shortDate: (d) => d,
};

{
    const rich = projectCompletion(effortProject);
    const stats = summary.completionStats(rich, text);
    check('the tiles stop at six', stats.length <= summary.MAX_STATS, String(stats.length));
    check('no tile reads a number nobody measured', stats.every(s => s.value !== '' && s.value != null));
    check('topics come first', stats[0].key === 'topics');

    const quiet = projectCompletion(mkProject('quiet'));
    check('a project with nothing in it offers no tiles', summary.completionStats(quiet, text).length === 0);

    const deckOnly = mkProject('cards only');
    const stage = mkNode(deckOnly, 'Stage 1', { role: 'pagination' });
    mkCard(stage, true);
    const deckStats = summary.completionStats(projectCompletion(deckOnly), text);
    check('a deck has no topic tile', deckStats.every(s => s.key !== 'topics'));
    check('…and no accuracy tile, because nothing was asked',
        deckStats.every(s => s.key !== 'accuracy'));

    const eyebrow = summary.completionEyebrow(projectCompletion(deckOnly), text);
    check('a collection of cards is not called a course', /Deck/.test(eyebrow), eyebrow);
    const called = (topics, met) => summary.completionEyebrow({ work: { topics, cards: { total: met, met } } }, text);
    check('…nor is one topic that holds them all', /Deck/.test(called({ total: 1, completed: 0, skipped: 0 }, 195)));
    check('a course of one proven topic is a course, whatever its cards', /Course/.test(called({ total: 1, completed: 1, skipped: 0 }, 195)));
    check('a course whose topics were all skipped is still a course', /Course/.test(called({ total: 4, completed: 0, skipped: 4 }, 9)));

    const story = summary.completionStory(rich, text);
    check('the sentence says how many of the days were study, and no date: the ends of the chart are the dates',
        new RegExp(`${rich.span.studyDays} of ${rich.span.calendarDays}\\D`).test(story.replaceAll('\u00a0', ' ')) && !/\d{4}-/.test(story), story);
    check('…and how it sat against the plan', /days early/.test(story), story);
    for (const [timeline, says] of [
        [{ days: 1, measure: 'time' }, /is a day, longer for more study/], [{ days: 7, measure: 'time' }, /is 7 days, longer for more study/],
        [{ days: 1, measure: 'count' }, /is a day, longer when you did more/], [{ days: 7, measure: 'count' }, /is 7 days, longer when you did more/],
    ]) check(`a bar of the chart is explained: ${timeline.days} by ${timeline.measure}`, says.test(summary.chartLine(timeline, text)), summary.chartLine(timeline, text));

    const skippedOne = projectCompletion(
        db.prepare('SELECT id FROM projects WHERE name = ?').get('one skipped, one proven').id,
    );
    check('a skip is stated in the footnote', summary.completionFootnote(skippedOne, text).includes('1'));
    // …and is not quietly added to the headline. Both projects have two topics;
    // only one of them proved both, and the tiles have to be able to say so.
    const skippedTile = summary.completionStats(skippedOne, text).find(s => s.key === 'topics');
    eq('the topics tile counts what was PROVEN', skippedTile.value, '1');
    eq('…and not what the project contains', skippedOne.work.topics.total, 2);
    // Every topic skipped, no card ever met: a tile that says 0 is no summary.
    const work = { ...skippedOne.work, topics: { ...skippedOne.work.topics, completed: 0 }, cards: { ...skippedOne.work.cards, total: 5, met: 0 } };
    const nothingYet = summary.completionStats({ ...skippedOne, work }, text).map(s => s.key);
    eq('a count of zero gets no tile', nothingYet.filter(k => k === 'topics' || k === 'cards').join(), '');
    check('…and the footnote still names the skipped topics', /topics were skipped/.test(summary.completionFootnote({ ...skippedOne, work }, text)), summary.completionFootnote({ ...skippedOne, work }, text));

    // The same fact is not said twice on one screen.
    const keysOf = (patch) => summary.completionStats({ ...rich, effort: { ...rich.effort, reviews: 0, answers: 0, accuracy: null }, ...patch }, text).map(s => s.key);
    const everyDay = { ...rich.span, calendarDays: 41, studyDays: 41, longestStreak: 41 };
    check('a run of every day is in the sentence, not in a tile or the caption too',
        !keysOf({ span: everyDay }).includes('streak') && !/in a row/.test(summary.completionCaption({ ...rich, span: everyDay }, text).join()));
    check('…a shorter run is news', keysOf({ span: { ...everyDay, longestStreak: 12 } }).includes('streak'));
    const labelOf = (key, patch) => summary.completionStats({ ...rich, effort: { ...rich.effort, reviews: 0, answers: 0, accuracy: null }, ...patch }, { ...text, duration: () => '3 hr' }).find(s => s.key === key)?.label;
    eq('two dates carry their year unless both are of this one', [[2026, 2026], [2025, 2026], [2025, 2025]].map(([a, b]) => summary.withYears(`${a}-02-01`, `${b}-03-01`, 2026)).join(), 'false,true,true');
    eq('the run is the longest there was, not one still going', labelOf('streak', { span: { ...everyDay, longestStreak: 12 } }), 'most days in a row');
    eq('time the clock saw only a part of is "timed since", not "studied since"', labelOf('time', { time: { totalMs: 9e6, partial: true, since: '2026-06-03' } }), 'timed since 2026-06-03');
    const provenOf = (proven) => keysOf({ work: { ...rich.work, topics: { total: 5, completed: 5, skipped: 0 } }, mastery: { ...rich.mastery, proven } }).includes('proven');
    check('topics proven has a tile only when it is another number than topics finished', provenOf(3) && !provenOf(5));

    // A label asked for without its count has no translation in any language
    // whose words change with the number, and is shown in English.
    const asked = new Map();
    const spy = { ...text, t: (key, vars) => { asked.set(key, vars); return key; } };
    const full = { ...rich, work: { topics: { total: 9, completed: 5, skipped: 2 }, cards: { total: 9, met: 9 } }, mastery: { ...rich.mastery, proven: 3 } };
    summary.completionStats(full, spy);
    summary.completionStats({ ...full, work: { ...full.work, topics: { total: 9, completed: 0, skipped: 2 }, cards: { total: 0, met: 0 } }, effort: { ...full.effort, reviews: 0, answers: 0, accuracy: null } }, spy);
    summary.completionStats({ ...full, time: { totalMs: 9e6, partial: true, since: '2026-06-03' } }, { ...spy, duration: () => '3 hr' });
    summary.completionFootnote(full, spy);
    for (const measure of ['time', 'count']) for (const days of [1, 7]) summary.chartLine({ days, measure }, spy);
    for (const [studyDays, calendarDays] of [[1, 1], [9, 9], [4, 9]]) for (const daysEarly of [3, 0, -3]) summary.completionStory({ span: { studyDays, calendarDays }, schedule: { daysEarly } }, spy);
    summary.filingNote(full, spy);
    summary.filingNote({ ...full, work: { ...full.work, cards: { total: 0, met: 0 } } }, spy);
    const missing = [];
    const dir = join(repoRoot, 'src/locales');
    for (const file of readdirSync(dir).filter(f => f.endsWith('.json'))) {
        const words = JSON.parse(readFileSync(join(dir, file), 'utf8'));
        const forms = new Intl.PluralRules(file.slice(0, -5)).resolvedOptions().pluralCategories;
        for (const [key, vars] of asked) {
            const needs = vars?.count === undefined ? [key] : forms.map(f => `${key}_${f}`);
            for (const need of needs) if (!(need in words)) missing.push(`${file} ${need}`);
        }
    }
    check('every number and footnote on the screen is said in every language', asked.size >= 11 && missing.length === 0, `${asked.size} asked; ${missing.slice(0, 6).join(', ')}`);
    eq('…and nothing is said when nothing was skipped', summary.completionFootnote(rich, text), '');
}

/* ── the poster fits ─────────────────────────────────────────────────────── */
section('the poster');

const probe = createCanvas(8, 8).getContext('2d');
const measure = cert.measurerFor(probe);
const palette = {
    bg: '#ffffff', fg: '#0f172a', muted: '#64748b', border: '#e2e8f0',
    accent: '#7c3aed', accentFg: '#ffffff',
};
const baseContent = {
    emoji: '📘', eyebrow: 'Course complete', title: 'A short name',
    subtitle: '14 September 2026',
    stats: [{ value: '48', label: 'topics finished' }, { value: '3,412', label: 'card reviews' }],
    story: 'Ninety days from June to September.', caption: 'Busiest day 3 Aug',
    chart: { buckets: [3, 0, 9, 4], startLabel: '1 Jun', endLabel: '14 Sep' },
};

const POSTER_CASES = {
    'a one-letter name': { title: 'A' },
    'a long Russian name': {
        title: 'Универсальная программа технических наук: интегрированный путь 4TU и RUG',
        eyebrow: 'Курс завершён',
    },
    'one unbreakable 80-character word': { title: 'x'.repeat(80) },
    'a name of two hundred characters': { title: 'Advanced '.repeat(22) },
    'no chart at all': { chart: null, caption: '', story: '' },
    'thirty buckets': { chart: { buckets: Array.from({ length: 30 }, (_, i) => i % 5), startLabel: '1 Jan 2024', endLabel: '14 Sep 2026' } },
    'a single bucket': { chart: { buckets: [7], startLabel: '1 Jun', endLabel: '1 Jun' } },
    'six statistics': {
        stats: Array.from({ length: 6 }, (_, i) => ({ value: String(1000 + i), label: `a statistic number ${i}` })),
    },
    'one statistic': { stats: [{ value: '1', label: 'card met' }] },
    'no statistics at all': { stats: [] },
    'no emoji on this machine': { emoji: '' },
};

{
    // The only place the saved card says since when the time was counted.
    const long = 'de estudio desde el 23 de septiembre';
    const { stats } = cert.layoutCertificate({ ...baseContent, stats: [{ value: '61 h', label: long }, { value: '3', label: 'x' }] }, measure);
    eq('a long label on the saved card is set smaller, its date is not cut', stats[0].label, long);
    check('…and it stays in its column', measure(long, stats[0].labelSize, 400) <= stats[0].w, stats[0].labelSize);
}

for (const [name, patch] of Object.entries(POSTER_CASES)) {
    const content = { ...baseContent, ...patch };
    const layout = cert.layoutCertificate(content, measure);
    const left = layout.inner.x;
    const right = layout.inner.x + layout.inner.w;

    check(`${name}: the poster has a real height`, layout.height > 400 && layout.height < 4000, String(layout.height));
    check(`${name}: the title stays inside the frame`,
        layout.titleLines.every(line => measure(line, layout.titleSize, 600) <= layout.inner.w + 0.5),
        layout.titleLines.map(l => Math.round(measure(l, layout.titleSize, 600))).join(','));
    check(`${name}: the title is at most three lines`, layout.titleLines.length <= 3, String(layout.titleLines.length));
    // Cutting a name is the last resort, not the first. An unbreakable word is
    // always going to lose its tail, but it must lose it at the SMALLEST size —
    // fitting by line count alone truncates it at 66px and throws away twice as
    // much of the name for no reason, which the "inside the frame" check above
    // cannot see.
    if (layout.titleLines.some(line => line.endsWith('…'))) {
        check(`${name}: a cut title was shrunk as far as it goes first`,
            layout.titleSize === Math.min(...cert.TITLE_SIZES), `cut at ${layout.titleSize}px`);
    }
    check(`${name}: every statistic sits between the margins`,
        layout.stats.every(s => s.x > left && s.x < right));
    check(`${name}: nothing is drawn below the frame`,
        layout.stats.every(s => s.y < layout.height)
        && layout.storyY <= layout.height
        && (!layout.chart || layout.chart.y + layout.chart.h <= layout.height));
    if (layout.chart) {
        const bars = layout.chart.bars;
        check(`${name}: the bars fill the width exactly`,
            bars[0].x >= left - 0.5 && bars[bars.length - 1].x + bars[bars.length - 1].w <= right + 0.5,
            `${bars[0].x} → ${bars[bars.length - 1].x + bars[bars.length - 1].w} in ${left}…${right}`);
        check(`${name}: every bar is drawable`, bars.every(b => b.w > 0 && b.h > 0));
        check(`${name}: a bar never escapes its box`,
            bars.every(b => b.y >= layout.chart.y - 0.5 && b.y + b.h <= layout.chart.y + layout.chart.h + 0.5));
    }

    // …and it really paints. A layout that is arithmetically fine and throws on
    // an empty string is still a broken download button.
    const canvas = createCanvas(layout.width, layout.height);
    let painted = true;
    try { cert.paintCertificate(canvas.getContext('2d'), layout, content, palette); } catch (e) { painted = false; console.log(`        ${e.message}`); }
    check(`${name}: paints without throwing`, painted);
    const png = canvas.toBuffer('image/png');
    check(`${name}: the picture is not blank`, png.length > 2000, `${png.length} bytes`);

    // The tick on the badge went out twice in one sitting, painted in the
    // accent ON the accent — invisible, and invisible in a way no layout
    // assertion can see. So this one is a PIXEL check: read the badge back off
    // the canvas and demand more than one colour in it.
    if (content.emoji) {
        const bx = Math.round(layout.disc.cx + layout.disc.r * 0.72);
        const by = Math.round(layout.disc.cy + layout.disc.r * 0.72);
        const size = 34;
        const pixels = canvas.getContext('2d').getImageData(bx - size / 2, by - size / 2, size, size).data;
        const seen = new Set();
        for (let i = 0; i < pixels.length; i += 4) {
            seen.add(`${pixels[i] >> 4},${pixels[i + 1] >> 4},${pixels[i + 2] >> 4}`);
        }
        check(`${name}: the tick on the badge is actually visible`, seen.size >= 3, `${seen.size} colours in the badge`);
    }
}

/* ── the walk over the globe ─────────────────────────────────────────────── */
section('the film of any course');
{
    const from = (name) => `export * from './src/components/completion/globe/${name}';`;
    const outfile = join(scratch, 'globe.mjs');
    await esbuild.build({
        stdin: { contents: ['build', 'data', 'plan', 'route', 'fill', 'camera', 'film', 'words', 'tale', 'poster', 'ring'].map(from).join('\n'), resolveDir: repoRoot, loader: 'ts' },
        bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent', packages: 'external',
        plugins: [{ name: 'stub-runtime', setup(b) { b.onResolve({ filter: /(^|\/)(api|i18n)$/ }, () => ({ path: stub })); } }],
    });
    const linked = join(repoRoot, 'node_modules', '.cache');
    mkdirSync(linked, { recursive: true });
    const inside = join(linked, `completion-globe-${process.pid}.mjs`); // beside react, which the icons need
    copyFileSync(outfile, inside);
    let globe;
    try { globe = await import(pathToFileURL(inside).href); } finally { rmSync(inside, { force: true }); }

    const day = (i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    /** `n` topics in sections of eight, a topic every other day. */
    const course = (n, { skip = 0, undated = false } = {}) => ({
        topics: Array.from({ length: n }, (_, i) => ({
            id: i + 1, title: `Topic ${i + 1}`, section: `Section ${i >> 3}`, sectionId: 5000 + (i >> 3), order: i,
            day: undated ? null : day(i * 2), ms: 60_000, skipped: i >= n - skip,
        })),
        headings: [], cards: null, measure: 'time',
        days: undated ? [] : Array.from({ length: 2 * n - 1 }, (_, i) => ({ day: day(i), value: i % 2 ? 0 : 60_000 })),
    });
    /** The first `n` of its topics have a date, the rest none. */
    const dated = (scene, n) => ({ ...scene, topics: scene.topics.map((t, i) => (i < n ? t : { ...t, day: null })) });
    const deck = (cards) => ({ ...course(0), cards: cards.map((n, i) => ({ day: i ? day(i) : null, n })), days: cards.map((n, i) => ({ day: day(i), value: n })) });
    /** A library of 30 countries of 12 topics; the course's topics are ids 1 to `mine`, side by side. */
    const map = (mine) => {
        const at = (z, a) => { const w = Math.sqrt(1 - z * z); return [w * Math.cos(a), w * Math.sin(a), z]; };
        return Array.from({ length: 30 }, (_, r) => {
            const [z, a] = [1 - (2 * r + 1) / 30, r * 2.39996];
            return {
                id: 9000 + r, u: at(z, a), cap: 0.22, ground: { light: '#ccc', dark: '#333' }, others: r * 12 + 12 > mine,
                topics: Array.from({ length: 12 }, (_, i) => ({
                    id: r * 12 + i < mine ? r * 12 + i + 1 : 1000 + r * 12 + i,
                    u: at(Math.max(-0.999, Math.min(0.999, z + 0.1 * Math.sin(i * 2.4) * Math.sqrt((i + 1) / 12))), a + 0.12 * Math.cos(i * 2.4) * Math.sqrt((i + 1) / 12) / Math.sqrt(1 - z * z + 0.05)),
                })),
            };
        });
    };
    /** The same map with the course's topics `ids` all in one spot. */
    const heaped = (mine, ids) => map(mine).map(c => ({ ...c, topics: c.topics.map(v => (ids.includes(v.id) ? { ...v, u: c.topics.find(o => o.id === ids[0]).u } : v)) }));
    /** The same map with every eight topics of the course in a country of their own, far from the last. */
    const scattered = (mine) => {
        const mineAt = (r) => (r % 7 ? -1 : r / 7) * 8;
        return map(0).map((c, r) => ({ ...c, others: true, topics: c.topics.map((v, i) => (mineAt(r) >= 0 && i < 8 && mineAt(r) + i < mine ? { ...v, id: mineAt(r) + i + 1 } : v)) }));
    };
    /** The same map with every topic of the course in a country of its own. */
    const apart = (mine) => map(0).map((c, r) => ({ ...c, others: true, topics: c.topics.map((v, i) => (!i && r < mine ? { ...v, id: r + 1 } : v)) }));
    const said = { t: (key, vars = {}) => key.replace(/\{\{(\w+)\}\}/g, (_, v) => vars[v]), num: String, date: String, shortDate: String, duration: () => '1 hr' };
    const COURSES = {
        'one topic': [course(1)], 'two topics': [course(2)], 'three topics': [course(3)], 'ten topics': [course(10)],
        'forty topics, some skipped': [course(40, { skip: 5 })], 'three hundred topics': [course(300)],
        'topics nobody dated': [course(12, { undated: true })], 'a deck of one card': [deck([1])], 'a deck of 195 cards': [deck([40, 60, 0, 95])],
        'thirty topics on the library’s map': [course(30), map(30)], 'a topic the map has no place for': [course(31), map(30)],
        'a map still being filled': [course(60), map(30)], 'a deck mostly met elsewhere': [deck([150, 20, 30])],
        'a topic in every country, to and fro': [course(18), apart(18)], 'twelve topics, five without a date': [dated(course(12), 7)],
        'sixty topics, fifteen without a date': [dated(course(60), 45), map(60)], 'sixty topics, three nobody dated': [dated(course(60), 57)],
        'three countries far apart': [course(24), scattered(24)], 'finished again': [course(30), null, true], 'a small course finished again': [course(6), null, true], 'five topics, three in one spot': [course(5), heaped(5, [2, 3, 4])], 'five topics, all in one spot': [course(5), heaped(5, [1, 2, 3, 4, 5])],
    };
    const STAGES = { phone: [390, 844], desktop: [1280, 800], 'a phone on its side': [844, 390], 'a small phone': [320, 568] };
    const near = (a, b, by) => Math.abs(a - b) <= by;

    /** The line and the filling, frame by frame, measured on the land itself. */
    const minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const dotOf = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    /** Land as the eye finds it: the outlines laid flat round the field's middle, crossed an odd number of times. */
    const landOf = (loops, at) => {
        const size = (v) => Math.hypot(...v);
        const flat = (q) => { const e = Math.abs(at[2]) < 0.9 ? [at[1], -at[0], 0] : [0, at[2], -at[1]]; const f = [at[1] * e[2] - at[2] * e[1], at[2] * e[0] - at[0] * e[2], at[0] * e[1] - at[1] * e[0]]; const d = 1 + dotOf(q, at); return [2 * dotOf(q, e) / size(e) / d, 2 * dotOf(q, f) / size(f) / d]; };
        const rings = loops.map(l => Array.from({ length: l.length / 3 }, (_, i) => flat([l[3 * i], l[3 * i + 1], l[3 * i + 2]])));
        const has = (q) => {
            const [x, y] = flat(q);
            let odd = false;
            for (const ring of rings) for (let i = 0; i < ring.length; i++) {
                const [[ax, ay], [bx, by]] = [ring.at(i - 1), ring[i]];
                if (ay > y !== by > y && x < ax + (bx - ax) * (y - ay) / (by - ay)) odd = !odd;
            }
            return odd;
        };
        const grains = [];
        for (const l of loops) for (let i = 0; i < l.length; i += 9) for (const k of [0.15, 0.4, 0.65, 0.9]) {
            const p = [0, 1, 2].map(j => at[j] + (l[i + j] - at[j]) * k);
            const q = p.map(v => v / size(p));
            if (has(q)) grains.push(q);
        }
        // Some thirty grains of it are enough to tell how full it is.
        return { has, grains: grains.filter((_, i) => i % Math.ceil(grains.length / 32) === 0) };
    };
    const motionOf = (name, { world, plan }) => {
        const { start, end, stops, route, arrive } = plan;
        const wrong = [];
        const lands = new Map(world.countries.flatMap(c => c.fields.map(f => [f.topic, landOf(c.fields.length < 2 ? c.loops : f.loops, f.at)])));
        const share = (k, t) => {
            const { grains } = lands.get(plan.steps[k].id) ?? { grains: [] };
            const l = plan.lighting.get(plan.steps[k].id);
            const fill = globe.filling(plan, t);
            return grains.length ? grains.reduce((n, p) => n + globe.filledAt(l, p, fill), 0) / grains.length : null;
        };
        const early = plan.steps.filter((_, k) => share(k, start) > 1e-6).length;
        const late = plan.steps.filter((_, k) => share(k, end) < 0.999).length;
        check(`${name}: no land is lit before the line sets out, and all of it is when the line is home`, !early && !late, `${early} early, ${late} not full`);
        if (stops.length < 2 || globe.travelled(plan, end) === 0) return;

        const frames = Math.round((end - start) * 60);
        const head = Array.from({ length: frames + 1 }, (_, i) => globe.pointAt(route, globe.travelled(plan, start + i / 60)));
        const speed = head.slice(1).map((p, i) => Math.hypot(...minus(p, head[i])));
        const under = speed.slice(30, -54);
        const usual = [...under].sort((a, b) => a - b)[under.length >> 1];
        if (!plan.brief) {
            const [least, most] = [Math.min(...under) / usual, Math.max(...under) / usual];
            if (least < 0.3) wrong.push(`the line all but stops: ${least.toFixed(2)} of its usual speed`);
            if (most > 2.2) wrong.push(`the line leaps: ${most.toFixed(2)} times its usual speed`);
        }
        if (!(usual > 0)) wrong.push('the line is too short to be judged');
        const jolt = Math.max(...speed.slice(1).map((v, i) => Math.abs(v - speed[i]))) / usual;
        if (jolt > 0.25) wrong.push(`from one frame to the next its speed changes by ${jolt.toFixed(2)} of the usual`);

        if (plan.each) {
            const shareAt = (k, i) => share(k, start + i / 60);
            plan.steps.forEach((step, k) => {
                const land = lands.get(step.id);
                let i = Math.min(frames, Math.round((arrive[k] - start) * 60));
                if (!land?.grains.length || !land.has(head[i])) return;
                let [into, out] = [i, i];
                while (into > 0 && land.has(head[into - 1])) into--;
                while (out < frames && land.has(head[out + 1])) out++;
                if (shareAt(k, Math.min(frames, out + 1)) < 0.98) wrong.push(`topic ${k + 1} is ${shareAt(k, Math.min(frames, out + 1)).toFixed(2)} full when the line leaves it`);
                // A field crossed in a moment may begin a moment before.
                const before = Math.min(into, out - 11) - 2;
                if (before >= 0 && shareAt(k, before) > 0.02) wrong.push(`topic ${k + 1} is ${shareAt(k, before).toFixed(2)} full before the line is there`);
            });
            let two = 0;
            for (let i = 0; i <= frames; i += 3) if (plan.steps.filter((_, k) => { const s = shareAt(k, i); return s > 0.1 && s < 0.9; }).length > 1) two += 3;
            if (!plan.brief && two > frames * 0.1) wrong.push(`two fields stand part filled in ${two} of ${frames} frames`);
        }
        check(`${name}: the line runs evenly, and a topic is full when it leaves it`, !wrong.length, wrong.slice(0, 5).join(' | '));
    };
    let arrowed = 0;
    for (const [name, [scene, regions = null, brief = false]] of Object.entries(COURSES)) {
        const walk = globe.walkOf(scene);
        const built = structuredClone(globe.buildGlobe(JSON.parse(JSON.stringify({ ...walk, regions, brief })))); // as the worker hands it over
        const { plan } = built;
        check(`${name}: every finished topic has its land, but one the map does not know`,
            built.walk.steps.filter(s => !s.at).length === (/no place/.test(name) && !plan.own ? 1 : 0), String(built.walk.steps.filter(s => !s.at).length));
        motionOf(name, built);
        const open = built.world.countries.flatMap(c => [...c.loops, ...c.fields.flatMap(f => f.loops)]).filter(l => l.slice(0, 3).join() !== l.slice(-3).join()).length;
        check(`${name}: every outline is drawn all the way round`, !open, `${open} with a gap`);
        const strayed = plan.each ? plan.stops.filter((s, k) => s.of[0] !== k).length : 0;
        check(`${name}: a line that counts by its stops takes the topics in order`, !strayed, `${strayed} out of order`);
        if (/to and fro/.test(name)) check(`${name}: its line stops at every topic, in another order`, plan.stops.length === plan.steps.length && plan.stops.some((s, k) => s.of[0] !== k));
        const whole = scene.cards ? scene.cards.reduce((n, c) => n + c.n, 0) : scene.topics.filter(t => !t.skipped).length;
        eq(`${name}: the count ends at the whole course`, globe.countAt(plan, plan.secs), whole);
        check(`${name}: it takes ${brief ? 'seven' : 'fourteen'} seconds at most`, plan.secs <= (brief ? 7 : 14), String(plan.secs));

        const wrong = [];
        for (const [stageName, [w, h]] of Object.entries(STAGES)) {
            const wide = w > h * 1.1 && w >= 560;
            const stage = { w, h, wide };
            const home = wide ? { x: w * 0.3, y: h * 0.485, r: h * 0.33 } : { x: w / 2, y: h * 0.26, r: Math.min(w * 0.39, h * 0.2) };
            const text = wide ? { left: w * 0.61, top: h * 0.2, right: w * 0.96 } : { left: 16, top: home.y + home.r * 1.225, right: w - 16 };
            const film = globe.filmOf(plan, globe.direct(plan, stage, home, { x: w / 2, y: h / 2 }), stage, home, text);
            const say = (what, t) => wrong.push(`${stageName} ${t.toFixed(2)} s: ${what}`);
            let before = null;
            let [readable, hintOn] = [0, false];
            for (let t = 0; t <= plan.secs; t += 1 / 20) {
                const m = film.at(t);
                if (![m.x, m.y, m.r, m.ring, m.words, m.look.head, m.look.fill, m.look.f, ...m.look.C, ...m.look.headAt].every(Number.isFinite)) { say('not a number', t); break; }
                if (m.words > 0.35 && !(wide ? m.x + m.r < text.left + 24 : m.y + m.r < text.top + 24)) say('the words stand on the globe', t);
                if (before && Math.hypot(m.x - before.x, m.y - before.y) > Math.max(w, h) * 0.12) say('the globe jumps', t);
                before = m;
                const hint = globe.hintShown(plan, t);
                if (hint > 0.9) readable += 1 / 20;
                if (hint > 0) hintOn = true;
                if (hint > 0.02 && m.words > 0.02) say('the line that explains the picture is still up under the summary', t);
            }
            if (hintOn && readable < (plan.stops.length > 8 ? 5 : 2.4)) say(`the line that explains the picture is up for ${readable.toFixed(1)} s`, plan.start);
            if (hintOn !== globe.explains(plan)) say('the line that explains the picture is missing, or up in a film too short for it', plan.start);
            const end = film.at(plan.secs);
            if (!near(end.x, home.x, 2) || !near(end.y, home.y, 2) || !near(end.r, home.r, 2)) say(`it rests at ${[end.x, end.y, end.r].map(Math.round)}, not ${[home.x, home.y, home.r].map(Math.round)}`, plan.secs);
            if (end.words < 0.999 || end.ring < 0.999) say('the summary is not all there', plan.secs);
            const skipped = film.at(2, globe.SKIPPING);
            // The last frame of a skip that is cut short leaves the buttons deaf to a tap.
            if (globe.atRest(film, film.over + 1, 0.3)) say('the film stops in the middle of a skip', film.over);
            if (!globe.atRest(film, film.over, -1)) say('the film never stops', film.over);
            if (!near(skipped.x, home.x, 1) || !near(skipped.r, home.r, 1) || skipped.words < 0.999 || skipped.look.done < 0.999) say('a skip does not end on the finished picture', 2);
        }
        eq(`${name}: on every screen the globe comes to rest clear of the words`, wrong.slice(0, 4).join('; '), '');

        const sky = globe.skyWords(plan, built.walk, said, 'en', Math.max(1, scene.days.length));
        // Said while the line is there, not once it has left: by its stop, give or take the count's own lag (a long one runs in ninths of a second, a small one has none).
        if (plan.each && plan.stops.length > 1) {
            const behind = [];
            const lag = plan.whole > 60 ? 0.22 : plan.few ? 0 : 0.12;
            plan.steps.forEach((step, k) => {
                const upTo = built.walk.steps.slice(0, built.walk.steps.findIndex(s => s.id === step.id) + 1).reduce((n, s) => n + s.counts, 0);
                if (globe.countAt(plan, plan.arrive[k] + lag) < upTo) behind.push(`topic ${k + 1} is not counted when the line is at it`);
                const name = sky.names.find(v => v.pieces[0].text === step.title);
                if (plan.few && k && step.title && !(name?.from <= plan.arrive[k] && name.to > plan.arrive[k])) behind.push(`topic ${k + 1} is not named when the line is at it`);
            });
            check(`${name}: a topic is counted, and named, by the time the line is at its stop`, !behind.length, behind.slice(0, 5).join(' | '));
            // Two stops close together were counted as one: 18, then 20.
            const brief = plan.beat.slice(1).map((b, k) => b - plan.beat[k]).map((gap, k) => [k + 2, gap])
                .filter(([, gap]) => gap < Math.min(0.14, (plan.end - plan.start) / plan.stops.length / 1.6) - 1e-6);
            const outside = plan.beat.filter((b, k) => b < plan.start - 1e-6 || b > plan.arrive[k] + 1e-6).length;
            check(`${name}: nothing is counted before the line sets out or after its stop`, !outside, `${outside} of ${plan.beat.length}`);
            check(`${name}: every number of the count is up long enough to be read`, !brief.length, brief.slice(0, 5).map(([k, gap]) => `topic ${k} follows in ${gap.toFixed(3)} s`).join(' | '));
        }
        {
            const { points, stops: lengths } = plan.route;
            const hops = lengths.slice(1).map((to, k) => points.filter(p => p.s > lengths[k] && p.s < to && p.jump > 0.9)).filter(on => on.length > 3);
            const wrong = plan.arrows.length === (plan.jumpy ? hops.length : 0) ? [] : [`${plan.arrows.length} arrowheads on ${hops.length} long hops`];
            plan.arrows.forEach(({ at, along }, k) => {
                const i = points.findIndex(p => p.g === at);
                const next = points[i + 1].g;
                if (at.reduce((n, v, j) => n + along[j] * (next[j] - v), 0) <= 0) wrong.push(`arrowhead ${k + 1} points back`);
                if (plan.stops.some(s => Math.hypot(...minus(s.p, at)) < 0.03)) wrong.push(`arrowhead ${k + 1} is on a stop`);
            });
            check(`${name}: the long hops of the finished line say which way they go`, !wrong.length, wrong.slice(0, 4).join(' | '));
            if (plan.arrows.length) arrowed++;
            // Fields that touch look like one, so there the dots are what a person counts.
            if (!built.walk.deck && plan.steps.length > 1) eq(`${name}: the words under the globe call a topic by what can be counted`, /^Each dot/.test(globe.landLine(plan, built.walk, said)), plan.each && plan.steps.length > 10);
        }
        const crowded = [sky.dates, sky.names].some(line => line.some((v, i) => v.to - v.from < 0.25 || (line[i + 1] && line[i + 1].from < v.to - 1e-6)));
        if (/a map still/.test(name)) check(`${name}: a planet of its own`, plan.own);
        // Where the line does not take the topics in turn, a date may stand over one or two of the undated, never over most of what lights.
        if (/without a date/.test(name)) {
            const lights = plan.steps.map((s, i) => ({ t: plan.beat[i], day: s.day }));
            const undated = Math.min(...lights.filter(l => !l.day).map(l => l.t));
            const over = sky.dates.map(d => lights.filter(l => l.t > d.from && l.t < d.to - 0.12)).map(under => [under.filter(l => !l.day).length, under.length]);
            check(`${name}: the sky has no date over them`, sky.dates.length > 0 && (plan.each ? sky.dates.every(d => d.to <= undated + 0.02) : over.every(([not, all]) => not <= all * 0.4)), JSON.stringify([undated, sky.dates.map(d => [d.from, d.to]), over]));
        }
        if (/three nobody dated/.test(name)) check(`${name}: the others keep their dates`, !plan.each && sky.dates.length > 0 && sky.dates.at(-1).to > plan.beat.toSorted((a, b) => a - b).at(-8), JSON.stringify([plan.end, sky.dates.map(d => [d.from, d.to])]));
        const alone = [sky.dates, sky.names].flatMap(line => line.filter((v, i) => (v.cutOut && line[i + 1]?.from !== v.to) || (v.cutIn && line[i - 1]?.to !== v.from)));
        check(`${name}: a heading goes without a fade only where the next one takes its place`, !alone.length, JSON.stringify(alone));
        if (/met elsewhere/.test(name)) check(`${name}: the sky has no date for them`, sky.dates.length > 0 && sky.dates[0].from >= plan.end / 2, JSON.stringify(sky.dates.map(d => d.from)));
        check(`${name}: no two headings in one place, none a flicker`, !crowded, JSON.stringify([sky.dates, sky.names].map(l => l.map(v => [v.from.toFixed(2), v.to.toFixed(2)]))));
    }

    check('one of these courses has long hops to mark', arrowed > 0);
    {
        // Frames of a length, the film's step for each, and the frames a skip then takes.
        const frames = (ms, step) => { let at = 0, count = 0; while (at <= globe.SKIPPING && count < 1000) { at += globe.skipStep(step, ms); count++; } return count; };
        eq('a skip at one frame a second is over with its first frame', frames(1000, 0.1), 1);
        eq('…and at four a second within a second', frames(250, 0.1), 4);
        eq('on an ordinary screen it moves with the film', globe.skipStep(1 / 60, 1000 / 60), 1 / 60);
        eq('…and a dropped frame does not make it leap', globe.skipStep(1.6 / 60, 50), 1.6 / 60);
    }
    const old = JSON.parse(JSON.stringify(course(3)).replaceAll('"2026-', '"2001-'));
    const earlier = projectCompletion(mkProject('of an earlier year'));
    const RealDate = globalThis.Date;
    globalThis.Date = class extends RealDate {
        constructor(...args) { super(...(args.length ? args : ['2026-06-15T12:00:00Z'])); }
        static now() { return RealDate.parse('2026-06-15T12:00:00Z'); }
    };
    let tale;
    try { tale = globe.taleOf(earlier, old, globe.buildGlobe({ ...globe.walkOf(old), regions: null, brief: false }), said); }
    finally { globalThis.Date = RealDate; }
    check('a course of an earlier year has the year at both ends of its ring', /2001/.test(tale.from) && /2001/.test(tale.to), `${tale.from} to ${tale.to}`);

    const counted = (scene) => {
        const { walk, plan } = globe.buildGlobe({ ...globe.walkOf(scene), regions: null, brief: false });
        return globe.countText(plan, walk, said, plan.whole);
    };
    eq('the count over the globe ends at the topics there are', counted(course(40)), '40 of 40 topics');
    eq('…and leaves the skipped ones open', counted(course(40, { skip: 5 })), '35 of 40 topics finished');

    // One day is one bar, so its ring is closed, however many hours were studied.
    {
        const id = mkProject('one evening');
        [18, 20, 22].forEach((hour, i) => mkTime(mkNode(id, `part ${i}`, { position: i, status: 'completed', completedAt: `2026-06-10T${hour}:30:00Z` }), `2026-06-10T${hour}`, 20 + i));
        eq('three hours of one evening are one bar', globe.ringOf(completionScene(id)).bars.join(), '1');
    }

    // What the lines under the numbers say is what the picture shows.
    {
        const built = (scene, regions = null) => globe.buildGlobe({ ...globe.walkOf(scene), regions, brief: false });
        const linesOf = (scene) => { const { walk, plan } = built(scene); return globe.explain(plan, walk, globe.ringOf(scene), said); };
        check('bars of time are said to be study', /more study/.test(linesOf(course(12)).join(' ')), linesOf(course(12)).join(' '));
        const counted = linesOf({ ...course(12), measure: 'count' }).join(' ');
        check('…bars of things done are not', !/more study/.test(counted) && /did more/.test(counted), counted);
        const long = linesOf({ ...course(200), measure: 'count' }).join(' ');
        check('…nor are bars of several days', /did more/.test(long) && !/more study/.test(long), long);
        eq('one topic in one day: a planet and a closed ring that need no telling', linesOf(course(1)).join(' '), '');
        const deckLine = linesOf(deck([40, 60, 0, 95])).join(' ');
        check('a number stays on the line of its word', /\d\u00a0cards/.test(deckLine), deckLine);

        // The least bar still reads as a bar.
        for (const n of [3, 40]) {
            const radii = [];
            const paper = new Proxy({}, { get: (_, k) => (k === 'arc' ? (x, y, r) => radii.push(r) : k === 'moveTo' || k === 'lineTo' ? (x, y) => radii.push(Math.hypot(x, y)) : k === 'globalAlpha' ? 1 : () => { }), set: () => true });
            const thick = (value) => { radii.length = 0; globe.drawRing(paper, { bars: [value, ...Array(n - 1).fill(value)] }, {}, 0, 0, 100, 1); const own = radii.filter(r => r > 109); return Math.max(...own) - Math.min(...own); };
            check(`${n} bars: the least one is a fifth of the longest or more`, thick(1e-6) >= thick(1) * 0.2, `${thick(1e-6)} of ${thick(1)}`);
        }
    }

    // What the globe waits for, and what ends the wait.
    {
        const never = () => new Promise(() => { });
        const made = [];
        globalThis.Worker = class {
            constructor() { made.push(this); this.stopped = false; }
            postMessage(job) { this.job = job; setTimeout(() => this.onmessage?.({ data: { built: { walk: job.walk } } }), 0); }
            terminate() { this.stopped = true; }
        };
        const topics = { total: 5, completed: 5, skipped: 0 };
        const about = (work) => ({ project: { id: 1 }, work: { topics, cards: { total: 0, met: 0 }, ...work } });
        const ended = (promise) => Promise.race([promise.then(() => 'drawn', () => 'given up'), new Promise(r => setTimeout(r, 300, 'still waiting'))]);
        let maps = 0;
        const ask = (scene, atlas = async () => { maps++; return { available: false }; }) => { globalThis.__ask = { scene, atlas }; };
        try {
            ask(async () => course(5));
            eq('a course and its map: the globe', await ended(globe.globeData(about({}), false, new AbortController().signal)), 'drawn');
            eq('…with the map asked for once', maps, 1);
            ask(async () => deck([4]));
            eq('a deck gets its globe', await ended(globe.globeData(about({ topics: { total: 0, completed: 0, skipped: 0 }, cards: { total: 4, met: 4 } }), false, new AbortController().signal)), 'drawn');
            eq('…and the library is not mapped for it', maps, 1);
            ask(async () => course(3));
            eq('a course too small for the map gets its globe', await ended(globe.globeData(about({ topics: { total: 3, completed: 3, skipped: 0 } }), false, new AbortController().signal)), 'drawn');
            eq('…and the library is not mapped for that either', maps, 1);

            const byCards = await ended(globe.globeData(about({ topics: { total: 5, completed: 0, skipped: 0 }, cards: { total: 9, met: 9 } }), false, new AbortController().signal));
            check('a course whose topics were all closed by their cards is looked for on the map', byCards === 'drawn' && maps === 2, `${byCards}, ${maps} asked`);

            // The library's map stands for the course or nothing does: a slow
            // computer must not show another planet than a fast one.
            const slowly = async (atlas) => {
                const went = globalThis.setTimeout;
                globalThis.setTimeout = (f, ms, ...a) => went(f, ms > 1000 && ms < 60_000 ? 5 : ms, ...a);
                try {
                    ask(async () => course(5), atlas);
                    const gone = new AbortController();
                    const promise = globe.globeData(about({}), false, gone.signal);
                    const how = await Promise.race([promise.then(() => 'drawn', () => 'given up'), new Promise(r => went(r, 100, 'still waiting'))]);
                    gone.abort();
                    return how;
                } finally { globalThis.setTimeout = went; }
            };
            eq('a map that is late is waited for, no other planet is drawn', await slowly(never), 'still waiting');
            eq('a map that cannot be had: no globe', await slowly(async () => { throw new Error('500'); }), 'given up');

            ask(never, never);
            const broken = globe.globeData(about({}), false, new AbortController().signal);
            made.at(-1).onerror();
            eq('a worker that cannot load ends the wait at once', await ended(broken), 'given up');
            const gone = new AbortController();
            const left = globe.globeData(about({}), false, gone.signal);
            gone.abort();
            eq('so does leaving the screen', await ended(left), 'given up');
            check('and no worker is left running', made.length === 8 && made.every(w => w.stopped));
        } finally {
            delete globalThis.Worker;
            delete globalThis.__ask;
        }
    }

    // Every word of the saved picture, in the frame and clear of the globe.
    const base = { eyebrow: 'Course complete', name: 'A short name', finishedOn: '14 September 2026', undatedRing: false, story: 'Studied on 30 of 48 days.', footnote: '',
        stats: [{ key: 'a', value: '48', label: 'topics finished' }], lines: ['Each coloured field is a topic, and the line is your route, from the circle to the tick.'], from: '1 Jun', to: '14 Sep', kept: ['1 Jun 2026', '14 Sep 2026'], ring: {} };
    for (const [name, patch] of Object.entries({
        'the usual': {}, 'a name of two hundred characters': { name: 'Advanced '.repeat(22) }, 'one unbreakable word': { name: 'x'.repeat(80) },
        'no numbers, no dates': { stats: [], finishedOn: '', from: '', to: '', kept: ['', ''], story: '', lines: [] },
        'six long numbers and every line': {
            stats: Array.from({ length: 6 }, (_, i) => ({ key: String(i), value: '1 hr, 2 min', label: 'a fairly long label here' })),
            footnote: 'Only part of the time was counted. '.repeat(3), lines: ['A line about the land that says a little more than usual. '.repeat(2), 'A line about the ring. '.repeat(4)],
        },
    })) {
        for (const rtl of [false, true]) {
            const widthOf = (text, weight, px) => { probe.font = `${weight} ${px}px sans-serif`; return probe.measureText(text).width; };
            const { words, home, rules } = globe.layPoster({ ...base, ...patch }, widthOf, 'en', rtl);
            if (!patch.name && !rtl && name === 'the usual') {
                const all = words.map(w => w.text).join(' | ');
                check('the saved picture says the last day once, with its year, and explains no fields', all.split('14 Sep').length === 2 && /14 Sep 2026/.test(all) && !/field/.test(all), all);
            }
            const out = words.filter(word => {
                const w = widthOf(word.text, word.weight, word.px);
                const left = word.x - (word.align === 'center' ? w / 2 : word.align === 'right' ? w : 0);
                return left < 20 || left + w > 1060 || word.y > 1340 || word.y < 40;
            });
            check(`the saved picture, ${name}${rtl ? ', right to left' : ''}: every word is on it and the globe is not a dot`,
                !out.length && home.r > 120 && rules.every(y => y > home.y + home.r), `${out.map(w => w.text.slice(0, 20)).join('|')} r ${Math.round(home.r)}`);
        }
    }
}

/* ── the screen's own wiring ─────────────────────────────────────────────── */
section('the screen');

// The real screen, mounted on a stand-in store: what a press does, not what
// the source looks like.
{
    const { JSDOM } = require('jsdom');
    // Inside node_modules, so the bundle's own `require('react')` resolves.
    const cache = join(repoRoot, 'node_modules', '.cache');
    mkdirSync(cache, { recursive: true });
    const screenScratch = mkdtempSync(join(cache, 'completion-screen-gates-'));
    const outfile = join(screenScratch, 'screen.cjs');
    const stubs = {
        name: 'completion-screen-stubs',
        setup(b) {
            b.onResolve({ filter: /^(\.\.\/)+(store|api|i18n)$/ }, (a) => ({ path: a.path.split('/').pop(), namespace: 'stub' }));
            b.onResolve({ filter: /^stub:store$/ }, () => ({ path: 'store', namespace: 'stub' }));
            // jsdom has no graphics card: the globe is a stand-in that `globalThis.__globe` steers.
            b.onResolve({ filter: /globe\/(canPaint|FinishedGlobe)$/ }, (a) => ({ path: a.path.split('/').pop(), namespace: 'stub' }));
            b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({
                resolveDir: repoRoot, loader: 'js',
                contents: a.path === 'canPaint' ? 'export const canPaint = () => !!globalThis.__globe;'
                    : a.path === 'FinishedGlobe' ? `import { createElement } from 'react';
                        export const globeData = (...a) => globalThis.__globe.data(...a);
                        export default (p) => { globalThis.__globe.props = p; return createElement('div', { id: 'globe' }, p.note, p.actions(false)); };`
                    : a.path === 'store'
                    ? `import { create } from 'zustand';
                       export const themeKeyOf = () => 'light';
                       export const isDarkTheme = (t) => t === 'dark';
                       export const useStore = create(() => ({ completion: null, theme: 'light', themeTint: null, pageTint: null, projects: [] }));`
                    : a.path === 'api'
                        ? 'export const api = {}; export const newAttemptId = () => "x";'
                        : "import i18next from 'i18next'; export const currentLocale = () => i18next.language || 'en'; export const k = (s) => s; export default i18next;",
            }));
        },
    };
    const built = esbuild.build({
        plugins: [stubs],
        stdin: {
            contents: `
                import * as React from 'react';
                import { createRoot } from 'react-dom/client';
                import i18n from 'i18next';
                import { initReactI18next } from 'react-i18next';
                import CompletionSummary from './src/components/completion/CompletionSummary';
                export { useStore } from 'stub:store';
                export const ready = i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: {} } },
                    keySeparator: false, nsSeparator: false, interpolation: { escapeValue: false }, react: { useSuspense: false }, initAsync: false });
                export function mount(el) { const r = createRoot(el); React.act(() => r.render(React.createElement(CompletionSummary))); return () => React.act(() => r.unmount()); }
                export const act = (fn) => React.act(fn);`,
            resolveDir: repoRoot, loader: 'tsx',
        },
        bundle: true, format: 'cjs', platform: 'node', outfile,
        jsx: 'automatic', packages: 'external', logLevel: 'silent',
    });
    // The offer runs on the REAL store and the real hook; only the network is
    // stubbed, and it answers from `globalThis.__offer`.
    const offerFile = join(screenScratch, 'offer.cjs');
    const offerBuilt = esbuild.build({
        plugins: [{
            name: 'offer-stubs',
            setup(b) {
                b.onResolve({ filter: /^(\.\.?\/)+api$/ }, () => ({ path: 'api', namespace: 'offer-stub' }));
                b.onLoad({ filter: /.*/, namespace: 'offer-stub' }, () => ({
                    loader: 'js',
                    contents: `
                        const h = () => globalThis.__offer;
                        export const newAttemptId = () => 'x';
                        export const setAuthRequiredHandler = () => {};
                        export const setSignedOutHandler = () => {};
                        export const goToSiteSignIn = () => {};
                        export const EVIDENCE_CHANGED = 'evidence-changed';
                        export const api = new Proxy({
                            getProjectCompletion: async (id) => { h().asked.push(id); await new Promise(r => setTimeout(r, 5)); return h().answer(id); },
                            markCompletionSeen: async (id) => { h().seen.add(id); },
                        }, { get: (t, k) => t[k] ?? (async () => []) });
                        export default api;`,
                }));
                b.onResolve({ filter: /\.(css|svg|png|woff2?)$/ }, () => ({ path: 'asset', namespace: 'offer-asset' }));
                b.onLoad({ filter: /.*/, namespace: 'offer-asset' }, () => ({ contents: 'export default ""', loader: 'js' }));
            },
        }],
        stdin: {
            contents: `
                import * as React from 'react';
                import { createRoot } from 'react-dom/client';
                import { useFinishedProjects } from './src/hooks/useFinishedProjects';
                export { useStore } from './src/store';
                export { holdReload } from './src/utils/freshness';
                const Page = () => { useFinishedProjects(); return null; };
                export function mount(el) { const r = createRoot(el); React.act(() => r.render(React.createElement(Page))); return () => React.act(() => r.unmount()); }
                export const act = (fn) => React.act(fn);`,
            resolveDir: repoRoot, loader: 'tsx',
        },
        bundle: true, format: 'cjs', platform: 'node', outfile: offerFile,
        jsx: 'automatic', packages: 'external', logLevel: 'silent',
        define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true', 'import.meta.env.BASE_URL': '"/"', 'import.meta.env': '{}' },
    });
    // A failed build still removes its scratch folder.
    await Promise.all([built, offerBuilt]).catch((e) => { rmSync(screenScratch, { recursive: true, force: true }); throw e; });
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
    const { window } = dom;
    const g = globalThis;
    const GLOBALS = ['window', 'document', 'HTMLElement', 'Element', 'Node', 'MutationObserver', 'KeyboardEvent', 'MouseEvent',
        'getComputedStyle', 'IS_REACT_ACT_ENVIRONMENT', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'navigator', 'localStorage', '__offer', '__globe'];
    const saved = Object.fromEntries(GLOBALS.map(k => [k, Object.getOwnPropertyDescriptor(g, k)]));
    window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
    class RO { observe() { } unobserve() { } disconnect() { } }
    try {
        for (const [k, v] of Object.entries({
            window, document: window.document, HTMLElement: window.HTMLElement, Element: window.Element, Node: window.Node,
            MutationObserver: window.MutationObserver, KeyboardEvent: window.KeyboardEvent, MouseEvent: window.MouseEvent,
            getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: RO,
            requestAnimationFrame: (f) => setTimeout(f, 0), cancelAnimationFrame: (t) => clearTimeout(t), navigator: window.navigator,
            localStorage: window.localStorage,
        })) Object.defineProperty(g, k, { value: v, configurable: true, writable: true });
        window.ResizeObserver = RO;
        const view = require(outfile);
        await view.ready;
        const doc = window.document;
        const settle = async () => { for (let i = 0; i < 4; i++) await view.act(async () => { await new Promise(r => setTimeout(r, 0)); }); };
        const data = projectCompletion(effortProject);
        let closed = 0;
        let writes = 0;
        let answer = false;
        view.useStore.setState({
            completion: { ...data, project: { ...data.project, status: 'active' } },
            closeCompletion: () => { closed++; view.useStore.setState({ completion: null }); },
            updateProject: async () => { writes++; return answer; },
            addToast: () => { },
        });
        const host = doc.createElement('div'); doc.body.append(host);
        const unmount = view.mount(host);
        await settle();
        const fileButton = () => [...doc.querySelectorAll('button')].find(b => b.textContent.trim() === 'Move it to Finished');
        check('the screen is up, offering "Move it to Finished"', !!fileButton(), doc.body.textContent.slice(0, 120));
        /** What the first button is described by. */
        const noteOf = () => doc.getElementById(fileButton()?.getAttribute('aria-describedby') ?? '')?.textContent ?? '';
        check('…and saying what that does', /daily reviews|daily study/.test(noteOf()), noteOf());

        // Filing is a write that can fail (the server restarting, a phone
        // offline): `updateProject` toasts and answers false. Closing anyway
        // marked a screen shown only once as seen and left the project Active.
        await view.act(async () => { fileButton()?.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); }); await settle();
        check('a failed filing leaves the screen open, so the press can be repeated', writes === 1 && closed === 0 && !!fileButton(),
            `${writes} write(s), ${closed} close(s)`);
        answer = true;
        await view.act(async () => { fileButton()?.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); }); await settle();
        check('a filing that went through closes it', writes === 2 && closed === 1, `${writes} write(s), ${closed} close(s)`);

        // The activity chart is a group named by the period it covers; its
        // bars name their own days. A bare bucket size ("7") is no name.
        view.useStore.setState({ completion: { ...data, project: { ...data.project, status: 'active' } } });
        await settle();
        const chart = doc.querySelector('[role="group"]');
        const name = chart?.getAttribute('aria-label') ?? '';
        check('the activity chart is named by the period it covers',
            !!data.span && name !== '' && !/^\d+( days?)?$/.test(name.trim()) && /\d{4}/.test(name), name || 'no chart');

        const lastDay = new Date(`${data.span.lastDay}T00:00:00Z`).toLocaleDateString('en', { day: 'numeric', month: 'short', timeZone: 'UTC' });
        const seen = [...doc.querySelectorAll('[role="dialog"] p, [role="dialog"] span')].filter(e => !e.className.includes('sr-only') && !e.children.length).map(e => e.textContent).join(' | ');
        const says = seen.split(lastDay.split(' ')[0]).length - 1;
        check('the card says the day it was finished once, at the end of its chart', says >= 1 && seen.split(' | ').filter(s => s.includes(String(Number(data.span.lastDay.slice(8)))) && s.includes(lastDay.split(' ')[0])).length === 1, `${lastDay} in ${seen}`);
        check('…and what a bar is', /Each bar is/.test(seen), seen);

        section('the globe, and what stands in when there is none');
        const press = async (key) => { await view.act(async () => { (doc.activeElement ?? doc.body).dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); }); await settle(); };
        const buttonNamed = (label) => [...doc.querySelectorAll('button')].find(b => b.textContent.trim() === label || b.getAttribute('aria-label') === label);
        const open = async (globe, more = {}, kept = false) => {
            await view.act(async () => { view.useStore.setState({ completion: null }); });
            g.__globe = globe;
            closed = 0;
            await view.act(async () => { view.useStore.setState({ completionKept: kept, completion: { ...data, project: { ...data.project, status: 'active' }, ...more } }); });
            await settle();
        };
        const card = () => !!doc.querySelector('[role="group"]') && !!fileButton();
        const later = g.setTimeout;
        try {
            const ready = async () => ({});
            await open({ data: ready });
            let globe = g.__globe;
            check('a finished course opens on the globe, with a way past it', !!doc.getElementById('globe') && !card() && doc.activeElement === buttonNamed('Skip'), doc.activeElement?.outerHTML.slice(0, 80));
            check('the globe says what filing does, too', /daily reviews|daily study/.test(noteOf()), noteOf());
            for (const [total, says] of [[0, /daily study/], [4, /daily reviews/]]) {
                await open({ data: ready }, { work: { ...data.work, cards: { total, met: total } } });
                check(`…for a course with ${total} cards`, says.test(noteOf()), noteOf());
            }
            await open({ data: ready }, { project: { ...data.project, status: 'completed' } });
            check('a course that is filed already has nothing to say about it', !!doc.getElementById('globe') && !doc.getElementById('completion-note'));
            await open({ data: ready });
            globe = g.__globe;
            await view.act(async () => globe.props.onBegin()); await settle();
            await press('Escape');
            check('Escape in the film skips it and closes nothing', globe.props.skipped === true && closed === 0);
            await view.act(async () => globe.props.onEnd()); await settle();
            check('at the end the first action has the focus, and Skip is gone', doc.activeElement === fileButton() && !buttonNamed('Skip'));
            await view.act(async () => { buttonNamed('Watch again').click(); }); await settle();
            check('it can be watched again', globe.props.showing === 1 && !globe.props.skipped && !!buttonNamed('Skip'));
            await view.act(async () => globe.props.onEnd()); await settle();
            await press('Escape');
            eq('an Escape meant for the film does not close the end', closed, 0);
            let painted = 0;
            const paint = async () => { painted++; throw new Error('no picture here'); };
            await view.act(async () => globe.props.onSave(paint));
            eq('…and a tap meant for Skip saves no picture', painted, 0);
            await view.act(async () => { await new Promise(r => later(r, 700)); });
            await view.act(async () => g.__globe.props.onSave(paint)); await settle();
            eq('…which a press a moment later does', painted, 1);
            await press('Escape');
            eq('Escape at the end closes', closed, 1);

            await open({ data: ready }, {}, true);
            await view.act(async () => { g.__globe.props.onBegin(); g.__globe.props.onEnd(); }); await settle();
            await view.act(async () => { buttonNamed('Watch again').click(); }); await settle();
            await press('Escape');
            check('opened from the menu and watched again, Escape skips the film too', g.__globe.props.atEnd && g.__globe.props.skipped && closed === 0);

            await open({ data: ready });
            await view.act(async () => g.__globe.props.onFail()); await settle();
            check('a graphics card that gives up leaves the summary', card() && closed === 0);

            await open({ data: ready });
            await press('Escape');
            check('Escape before the globe has drawn: the summary, not a closed screen', card() && closed === 0);

            await open({ data: async () => { throw new Error('no such chunk'); } });
            check('a globe that cannot be had: the summary, at once', card());

            // The globe's own two waits, no other: a step back in the history has a limit too, and one that lands after it reads as a press of Back.
            const quick = (card, late) => { g.setTimeout = (f, ms, ...a) => later(f, ms === 30_000 ? late ?? ms : ms === 5000 ? card : ms, ...a); };
            quick(5, 5); await open({ data: () => new Promise(() => { }) });
            await view.act(async () => { await new Promise(r => later(r, 30)); });
            check('a globe that never comes is not waited for', card());
            // The map can take the server seconds: the words and the buttons do not wait for it.
            const pause = (ms) => view.act(async () => { await new Promise(r => later(r, ms)); });
            const until = async (there) => { for (let i = 0; i < 100 && !there(); i++) await pause(50); };
            const says = () => /Drawing your atlas/.test(doc.querySelector('[role="status"]')?.textContent ?? '');
            let come;
            const slow = { data: () => new Promise(r => { come = () => r({}); }) };
            const toGlobe = () => buttonNamed('See it on your atlas');
            quick(1000);
            await open(slow);
            check('the first moment is the globe\'s own, and names the course', !card() && /^Course complete · ./.test(doc.querySelector('[role="dialog"] > p[aria-hidden]')?.textContent ?? ''), doc.querySelector('[role="dialog"]')?.textContent);
            await until(() => card() && says());
            check('a slow globe is waited for on the summary, which says so', card() && says() && !toGlobe());
            check('…with the focus on the screen itself, on no button', doc.activeElement === doc.querySelector('[role="dialog"]') && closed === 0);
            await press('Escape');
            check('…and an Escape meant for it does not close the summary', card() && closed === 0);
            { const before = writes; await view.act(async () => { fileButton().click(); }); await settle(); check('…nor does a tap where Skip stood', writes === before && !fileButton().disabled); }
            await view.act(async () => come()); await until(toGlobe); await pause(300);
            check('the summary someone is using stays when the globe is there, and offers it', card() && !doc.getElementById('globe') && !says() && !!toGlobe());
            { const box = doc.getElementById(fileButton().getAttribute('aria-describedby')).parentElement; check('…apart from the note, which stands with the two buttons it speaks of', box.querySelectorAll('button').length === 2 && box.contains(fileButton()) && !box.contains(toGlobe())); }
            await pause(700);
            await view.act(async () => { toGlobe().click(); });
            check('…covered while it leaves', !!doc.querySelector('[role="dialog"]').nextElementSibling);
            { const before = writes; await view.act(async () => { fileButton().click(); }); check('…and no press under the cover files the course', writes === before); }
            await until(() => doc.getElementById('globe'));
            check('…and its button opens it', !!doc.getElementById('globe') && !doc.querySelector('[role="group"]') && closed === 0);
            await view.act(async () => g.__globe.props.onFail()); await settle();
            check('a globe that fails there leaves the summary, and is not offered again', card() && !toGlobe() && closed === 0);

            await open(slow); await press('Escape'); await pause(1200);
            check('skipped before the summary was due, the summary stays', card() && !says() && closed === 0);
            await view.act(async () => come()); await pause(300);
            check('…for good', card() && !doc.getElementById('globe') && !toGlobe());

            quick(5);
            let filed;
            view.useStore.setState({ updateProject: () => new Promise(r => { filed = r; }) });
            await open(slow); await until(card); await pause(700);
            await view.act(async () => { fileButton().click(); come(); }); await until(toGlobe);
            check('the globe is not opened over a course being filed', card() && toGlobe()?.disabled === true);
            await view.act(async () => filed(true)); await settle();
            eq('…and filing closes the screen', closed, 1);
            await open(slow); await until(card); await pause(700);
            await view.act(async () => { fileButton().click(); });
            await open(slow, { project: { ...data.project, id: data.project.id + 1, status: 'active' } }); await until(() => card() && !fileButton().disabled);
            check('the next course is not busy with the one before', card() && !fileButton().disabled);
            const first = filed;
            await pause(700);
            await view.act(async () => { fileButton().click(); });
            await view.act(async () => first(true)); await settle();
            check('…and is not closed when that one is filed', card() && closed === 0);
            check('…and stays busy with its own filing', fileButton().disabled);
            await view.act(async () => filed(false)); await settle();

            quick(5, 100);
            await open(slow); await until(() => card() && !says());
            check('a globe that never comes is given up without a word', card() && !says() && !toGlobe() && !!doc.querySelector('[role="status"]'));
            await view.act(async () => come()); await pause(50);
            check('…and one that comes after that is not offered', !toGlobe());
            quick(5);
            for (const [name, kept, motion] of [['opened from the menu', true, ''], ['with reduced motion', false, 'reduce']]) {
                doc.documentElement.setAttribute('data-motion', motion);
                await open(slow, {}, kept); await until(() => card() && says());
                const waited = card() && says();
                await view.act(async () => come()); await until(toGlobe);
                check(`a slow globe is waited for and offered ${name}, too`, waited && card() && !!toGlobe());
            }
            doc.documentElement.removeAttribute('data-motion');
            g.setTimeout = later;

            await open({ data: ready }, { complete: false });
            check('a course still under way gets no globe', card() && !doc.getElementById('globe'));
            await view.act(async () => { buttonNamed('Keep it in Active').click(); }); await settle();
            check('…and a press already on its way when the screen came does nothing', card() && closed === 0);

            doc.documentElement.setAttribute('data-motion', 'reduce');
            await open({ data: ready });
            check('reduced motion: the finished picture, no film to skip or to watch again', g.__globe.props.still === true && !buttonNamed('Skip') && !buttonNamed('Watch again'));
        } finally {
            g.setTimeout = later;
            doc.documentElement.removeAttribute('data-motion');
            await view.act(async () => { view.useStore.setState({ completion: null }); });
        }
        unmount();

        section('every finished project gets its screen');
        // A finished project left in Active answers "already shown" for good.
        // It is asked first, and the asking used to end there: a deck whose
        // last card was met in a review session never got its own screen.
        const offer = require(offerFile);
        const wait = (ms) => offer.act(async () => { await new Promise(r => setTimeout(r, ms)); });
        // Up to 6 s for `cond`, then a beat more so a wrong extra ask shows too.
        const until = async (cond) => { for (let i = 0; i < 300 && !cond(); i++) await wait(20); await wait(40); };
        const project = (id, progress) => ({ id, name: `Course ${id}`, status: 'active', color: '#3B82F6', icon: 'folder', progress_fraction: progress });
        const run = async (projects, seen, body) => {
            const state = { asked: [], seen: new Set(seen), answer: (id) => ({ complete: true, celebrated: state.seen.has(id), project: { id, status: 'active' } }) };
            g.__offer = state;
            offer.useStore.setState({ projects, completion: null, completionPending: null, completionWaiting: [] });
            const el = doc.createElement('div'); doc.body.append(el);
            const off = offer.mount(el);
            const shown = () => offer.useStore.getState().completion?.project.id ?? null;
            const set = (p) => offer.act(async () => { offer.useStore.setState({ projects: p }); });
            const close = () => offer.act(async () => { offer.useStore.getState().closeCompletion(); });
            try { await body({ state, shown, set, close }); } finally { off(); el.remove(); }
        };
        await run([project(1, 1), project(2, 0.99)], [1], async ({ state, shown, set }) => {
            await until(() => state.asked.length === 1);
            eq('an older finished project, shown before, stays quiet', shown(), null);
            await set([project(1, 1), project(2, 1)]);
            await until(() => shown() === 2);
            eq('a deck finished by its last card gets its screen beside it', shown(), 2);
            eq('each of the two is asked about once', state.asked.join(','), '1,2');
        });
        await run([project(1, 1), project(2, 1), project(3, 1)], [1, 2], async ({ state, shown, close }) => {
            await until(() => shown() === 3);
            eq('two already shown do not hide a third waiting at start', shown(), 3);
            await close();
            await wait(40);
            check('nothing opens again after it is closed', shown() === null && state.asked.join(',') === '1,2,3', state.asked.join(','));
        });
        await run([project(1, 1), project(2, 1)], [], async ({ state, shown, close }) => {
            await until(() => shown() === 1);
            eq('two new endings: the first one shows', shown(), 1);
            await close();
            await until(() => shown() === 2);
            eq('and the second follows when it is closed', shown(), 2);
            eq('never both asked at once', state.asked.join(','), '1,2');
        });
        await run([project(1, 1)], [1], async ({ state, shown, set }) => {
            await until(() => state.asked.length === 1);
            await set([project(1, 0.6)]);
            state.seen.delete(1); // the server forgets it too, once the work is open again
            await set([project(1, 1)]);
            await until(() => shown() === 1);
            eq('a course opened up again and finished again is offered again', shown(), 1);
        });
        await run([project(1, 0.999)], [], async ({ state, shown, set }) => {
            // 999 cards of 1000 rounds up to finished here, never on the server.
            const finished = state.answer;
            state.answer = (id) => ({ ...finished(id), complete: false });
            await until(() => state.asked.length === 1);
            eq('a large deck one card short shows nothing', shown(), null);
            state.answer = finished;
            await set([project(1, 1)]);
            await until(() => shown() === 1);
            eq('and its last card brings the screen', shown(), 1);
        });
        await run([project(1, 1)], [], async ({ state, shown, close }) => {
            // A session begins and another ending takes the waiting place while
            // the first one is asked about.
            let end = null;
            await offer.act(async () => {
                end = offer.holdReload('gate');
                offer.useStore.setState({ completionPending: 7 });
                await new Promise(r => setTimeout(r, 40));
            });
            eq('asked while the session began', state.asked.join(','), '1');
            end();
            await until(() => shown() === 7);
            eq('the one that waited shows', shown(), 7);
            await close();
            await until(() => shown() === 1);
            eq('and the first one is asked again, not lost', shown(), 1);
        });
        const session = offer.holdReload('gate');
        await run([project(1, 1), project(2, 0.5)], [], async ({ shown, close }) => {
            // A topic closed in another course while the first one waits.
            const { checkProjectCompletion } = offer.useStore.getState();
            await until(() => offer.useStore.getState().completionPending === 1);
            await offer.act(() => checkProjectCompletion(2));
            eq('a waiting ending keeps its place', offer.useStore.getState().completionPending, 1);
            session();
            await offer.act(() => checkProjectCompletion(9));
            // Which of the two comes first is the retry timer's; neither is lost.
            await until(() => shown() != null);
            const first = shown();
            await close();
            await until(() => shown() != null);
            eq('an ending that opens beside it does not drop it', [first, shown()].sort().join(','), '1,9');
        });
        await run([], [], async ({ shown, close }) => {
            let release = null;
            await offer.act(async () => {
                const answer = offer.useStore.getState().checkProjectCompletion(4);
                release = offer.holdReload('gate'); // a session begins before the answer is in
                await answer;
            });
            eq('an answer that arrives inside a session waits', shown(), null);
            release();
            await until(() => shown() === 4);
            eq('and shows when the session is over', shown(), 4);
            await offer.act(async () => {
                offer.useStore.setState({ completion: null });
                await Promise.all([offer.useStore.getState().checkProjectCompletion(5), offer.useStore.getState().checkProjectCompletion(6)]);
            });
            eq('two asked at the same moment: one opens', shown(), 5);
            await close();
            await until(() => shown() === 6);
            eq('and the other follows it', shown(), 6);
        });
        await run([project(2, 1), project(1, 1)], [2], async ({ state, shown, set, close }) => {
            // An older one gets work and is finished again behind an open screen.
            await until(() => shown() === 1);
            state.seen.delete(2); // the server forgets it with the new work
            await set([project(2, 0.9995), project(1, 1)]);
            await set([project(2, 1), project(1, 1)]);
            await close();
            await until(() => shown() === 2);
            eq('a small drop and a return behind an open screen is a new ending', shown(), 2);
        });
        await run([project(1, 0.5)], [], async ({ state, shown }) => {
            // The topic's own trigger asks while the server restarts, before
            // the list says the course is finished.
            const finished = state.answer;
            state.answer = () => { throw new Error('offline'); };
            await offer.act(() => offer.useStore.getState().checkProjectCompletion(1));
            await wait(300);
            eq('a question that got no answer is not repeated at once', state.asked.length, 1);
            state.answer = finished;
            await until(() => shown() === 1);
            eq('and is asked again a little later', shown(), 1);
        });
        await run([project(1, 1)], [], async ({ state }) => {
            state.answer = () => { throw Object.assign(new Error('broken'), { status: 500 }); };
            await until(() => state.asked.length === 1);
            await wait(2000);
            eq('an error the server answered with is not asked for ever', state.asked.length, 1);
        });
        await run([project(3, 1)], [], async ({ state, shown, close }) => {
            // Its last topics are skipped, so the first answer is "not finished";
            // then three courses end at the same moment.
            const finished = state.answer;
            state.answer = (id) => ({ ...finished(id), complete: false });
            await until(() => state.asked.length === 1);
            state.answer = finished;
            await offer.act(() => Promise.all([1, 2, 3].map(id => offer.useStore.getState().checkProjectCompletion(id))));
            const order = [];
            for (let i = 0; i < 3; i++) { await until(() => shown() != null); order.push(shown()); await close(); }
            eq('three that end together all get their screen, in order', order.join(','), '1,2,3');
        });
        await run([], [], async ({ shown, close }) => {
            await offer.act(() => offer.useStore.getState().checkProjectCompletion(1));
            await offer.act(() => offer.useStore.getState().checkProjectCompletion(2));
            eq('one that ends behind an open screen does not replace it', shown(), 1);
            await close();
            await until(() => shown() === 2);
            eq('and follows when it is closed', shown(), 2);
        });
        await run([project(3, 0.5)], [], async ({ state, shown, close }) => {
            // Two wait behind an open screen; a session begins while the first
            // of them is being asked about.
            const check1 = (id) => offer.act(() => offer.useStore.getState().checkProjectCompletion(id));
            await check1(1); await check1(2); await check1(3);
            const finished = state.answer;
            let release = null;
            state.answer = (id) => { release ??= offer.holdReload('gate'); return finished(id); };
            await close();
            await until(() => release != null);
            await wait(40);
            state.answer = finished;
            release();
            await until(() => shown() != null);
            eq('one put off while it was being asked about keeps its place', shown(), 2);
            await close();
            await until(() => shown() === 3);
            eq('and the one behind it still follows', shown(), 3);
        });
        await run([project(9, 0.5)], [], async ({ state, shown }) => {
            // A skipped topic is finished while an older "not finished" answer
            // is on its way, and a session holds the new question back.
            const finished = state.answer;
            const check1 = () => offer.useStore.getState().checkProjectCompletion(9);
            for (const [name, late] of [
                ['"not finished"', () => ({ ...finished(9), complete: false })],
                ['error', () => { throw Object.assign(new Error('broken'), { status: 500 }); }],
            ]) {
                let arrive, out = false;
                const slow = new Promise(r => { arrive = r; });
                state.answer = () => { out = true; return slow.then(late); };
                const older = check1();
                await until(() => out);
                const release = offer.holdReload('gate');
                await offer.act(check1);
                state.answer = finished;
                arrive();
                await offer.act(() => older);
                eq(`an older ${name} answer leaves the newer question in the line`, offer.useStore.getState().completionPending, 9);
                release();
                await until(() => shown() === 9);
                eq('and its ending shows after the session', shown(), 9);
                await offer.act(() => { offer.useStore.setState({ completion: null }); });
            }
        });
        await run([project(8, 0.5)], [], async ({ state }) => {
            state.answer = () => { throw new SyntaxError('Unexpected token <'); };
            await offer.act(() => offer.useStore.getState().checkProjectCompletion(8));
            eq('an answer nobody can read does not hold up the line', offer.useStore.getState().completionPending, null);
        });
        await run([project(8, 0.5)], [], async ({ state }) => {
            for (const [name, body] of [['an empty', null], ['a half', { complete: true, celebrated: false }]]) {
                state.answer = () => body;
                await offer.act(() => offer.useStore.getState().checkProjectCompletion(8));
                eq(`${name} answer does not hold up the line`, offer.useStore.getState().completionPending, null);
            }
        });
        await run([], [], async ({ state, shown, close }) => {
            // Two wait out a session; the second is asked about again before
            // the first has had its turn.
            const check1 = (id) => offer.act(() => offer.useStore.getState().checkProjectCompletion(id));
            const session2 = offer.holdReload('gate');
            await check1(1); await check1(2);
            session2();
            await check1(2);
            eq('one that waits second does not open first', shown(), null);
            await until(() => shown() != null);
            eq('the first in the line opens first', shown(), 1);
            await close();
            await until(() => shown() === 2);
            eq('and the second follows it, asked about once', `${shown()} ${state.asked.join(',')}`, '2 1,2');
        });
        await run([project(9, 0.5)], [], async ({ state, shown, close }) => {
            // Two questions about one course cross, and the older answer comes
            // in after the screen was closed.
            const finished = state.answer;
            const check1 = () => offer.useStore.getState().checkProjectCompletion(9);
            let arrive, out = false;
            const slow = new Promise(r => { arrive = r; });
            state.answer = () => { out = true; return slow.then(() => ({ ...finished(9), celebrated: false })); };
            const older = check1();
            await until(() => out);
            state.answer = finished;
            await offer.act(check1);
            eq('the newer answer opens the screen', shown(), 9);
            await close();
            arrive();
            await offer.act(() => older);
            eq('and an older one does not open it again', shown(), null);
        });
        await run([project(9, 0.5)], [], async ({ state, shown, close }) => {
            // The summary is opened from the course's menu while a check is out.
            const finished = state.answer;
            const S1 = offer.useStore.getState();
            for (const works of [true, false]) {
                let arrive, out = false;
                const slow = new Promise(r => { arrive = r; });
                state.answer = () => { out = true; return slow.then(() => ({ ...finished(9), celebrated: false })); };
                const older = S1.checkProjectCompletion(9);
                await until(() => out);
                state.answer = works ? finished : () => { throw Object.assign(new Error('broken'), { status: 500 }); };
                await offer.act(() => S1.openCompletion(9));
                eq(works ? 'the menu opens the summary' : 'a menu that fails opens nothing', shown(), works ? 9 : null);
                if (works) await close();
                arrive();
                await offer.act(() => older);
                eq(works ? 'closed again, an older check does not reopen it' : 'and the check still shows its ending', shown(), works ? null : 9);
            }
        });
        await run([project(1, 0.5), project(2, 0.5)], [], async ({ state, shown }) => {
            // Both endings wait for a session to end, and the summary of the
            // first is opened by hand meanwhile. The write that says it was
            // seen never arrives, so the server would still offer it.
            const line = () => { const s = offer.useStore.getState(); return [s.completionPending, ...s.completionWaiting].join(','); };
            const S1 = offer.useStore.getState();
            const finished = state.answer;
            const busy = offer.holdReload('gate');
            await offer.act(async () => { await S1.checkProjectCompletion(1); await S1.checkProjectCompletion(2); });
            eq('two endings wait for the session', line(), '1,2');
            state.answer = () => { throw Object.assign(new Error('broken'), { status: 500 }); };
            await offer.act(() => S1.openCompletion(1));
            eq('a summary that cannot open keeps its place', line(), '1,2');
            state.answer = finished;
            await offer.act(() => S1.openCompletion(1));
            eq('one opened by hand leaves the line', `${shown()} ${line()}`, '1 2');
            await offer.act(async () => { S1.closeCompletion(false); });
            state.asked.length = 0;
            busy();
            await until(() => shown() != null);
            eq('closed again, only the other one opens', `${shown()} ${state.asked.join(',')}`, '2 2');
        });
        const release = offer.holdReload('gate');
        await run([project(1, 1), project(2, 1)], [1], async ({ state, shown }) => {
            await wait(40);
            check('nothing is asked in the middle of a session', shown() === null && state.asked.length === 0, state.asked.join(','));
            release();
            await until(() => shown() === 2);
            eq('after the session both get their turn', shown(), 2);
            eq('in order, once each', state.asked.join(','), '1,2');
        });
    } finally {
        for (const k of GLOBALS) {
            if (saved[k]) Object.defineProperty(g, k, saved[k]); else delete g[k];
        }
        window.close();
        rmSync(screenScratch, { recursive: true, force: true });
    }
}

/* ── done ────────────────────────────────────────────────────────────────── */
console.log(`\n${pass} passed, ${fail} failed`);
try { db.close(); } catch { /* already closed */ }
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows holds the wal briefly */ }
process.exit(fail === 0 ? 0 : 1);
