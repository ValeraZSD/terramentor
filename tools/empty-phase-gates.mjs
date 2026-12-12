// tools/empty-phase-gates.mjs — a phase or section waiting for its topics is never a topic.
//
// Run:  node tools/empty-phase-gates.mjs [--server <dir>]
//
// A course created in phases is written top down: every phase first, then
// each phase's sections, then each section's topics. Until a phase's topics
// exist the phase is childless, and a childless node passes the leaf rule. So
// while a course was being written (and after a run that stopped early) the
// course page's "Next up" named "Phase 2", and the lesson writer wrote lessons,
// questions and exercises about phase and section titles.
//
// The expected topics here come from the domain, not from the rule under test:
// a topic of a course in phases is a node under a section under a phase, and
// the fixture names them by title. Against the real code on a scratch library
// (no model, nothing billed), for four courses:
//
//   1. phases only, still being written: no topic at all; nothing is served,
//      "Next up" names nothing, and Today sends no "add some topics" notice;
//   2. the first phase's topics written, the rest still empty, being written:
//      only those topics are served and named;
//   3. the same tree from a run that stopped (no longer generating, never
//      finished): the same;
//   4. a finished course: unchanged; a topic added by hand right under a phase
//      is served like any other, and so is a phase or section left empty.
//
// And the New course form's Size row, as the server reads it: the choice, the
// shape it fixes, the plan size it holds the phases to, and the phase plan's
// size rule.
//
// `--server <dir>` runs the same cases against another copy of server/ (the
// pre-change code, e.g. `git archive HEAD server | tar -x -C temp/head`); it is
// expected to FAIL cases 1-3 and the Size row.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';

const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const B = argOf('--server')
    ? pathToFileURL(resolve(argOf('--server')) + '/').href
    : new URL('../server/', import.meta.url).href;

const scratch = mkdtempSync(join(tmpdir(), 'empty-phase-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 400)}` : ''}`); }
};
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

const { default: db } = await import(`${B}database.js`);
if (db.name !== process.env.DB_PATH) {
    console.log(`refusing to run: the database is ${db.name}, not the scratch file`);
    process.exit(1);
}
const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
setSetting.run('ai_enabled', 'false');
setSetting.run('embedding_enabled', 'false');
setSetting.run('ui_language', 'en');

const { createApp } = await import(`${B}app.js`);
const feed = await import(`${B}feed.js`);
const { studyToday } = await import(`${B}studyDay.js`);

const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

// ---- the fixture: four courses, each built the way a creation writes one --------
const addProject = db.prepare(`INSERT INTO projects (name, position, ai_generating, creation_finished)
    VALUES (?, ?, ?, ?)`);
const addNode = db.prepare('INSERT INTO nodes (project_id, parent_id, title, position) VALUES (?, ?, ?, ?)');
const node = (projectId, parentId, title, position) =>
    Number(addNode.run(projectId, parentId, title, position).lastInsertRowid);

/** A course whose first phase has one section of two topics and a second
 *  section still waiting; phases 2 and 3 have nothing under them yet. */
function course(name, position, { generating, finished, topics = true, handTopic = false }) {
    const id = Number(addProject.run(name, position, generating ? 1 : 0, finished).lastInsertRowid);
    const p1 = node(id, null, `${name}: Phase 1`, 0);
    node(id, null, `${name}: Phase 2`, 1);
    // Once the course is finished, a phase or section left empty is the
    // learner's to fill or study, as any childless node is (unchanged).
    const leftEmpty = finished === 1 ? [`${name}: Phase 2`, `${name}: Section 1.2`] : [];
    const p3 = node(id, null, `${name}: Phase 3`, 2);
    const titles = [];
    if (topics) {
        const s1 = node(id, p1, `${name}: Section 1.1`, 0);
        node(id, p1, `${name}: Section 1.2`, 1);
        for (const [i, t] of ['first topic', 'second topic'].entries()) {
            node(id, s1, `${name}: ${t}`, i);
            titles.push(`${name}: ${t}`);
        }
    }
    if (handTopic) {
        node(id, p3, `${name}: added by hand`, 0);
        titles.push(`${name}: added by hand`);
    }
    return { id, titles: [...titles, ...(topics ? leftEmpty : leftEmpty.slice(0, 1))] };
}

// Each course in its own run of the checks, alone in the library: the feed's
// caps are shared between courses, and one course must not hide another's.
const titleOf = db.prepare('SELECT title FROM nodes WHERE id = ?').pluck();
const archive = db.prepare("UPDATE projects SET status = 'archived' WHERE id = ?");

async function check(label, c, { building }) {
    const { focus } = feed.getFocusNodes({ projectId: c.id });
    const served = focus.map(f => f.nodeId).map(id => titleOf.get(id));
    ok(`${label}: the lesson writer's topics are the course's topics`,
        served.every(t => c.titles.includes(t)) && (c.titles.length === 0 || served.length > 0),
        `served ${JSON.stringify(served)}, topics ${JSON.stringify(c.titles)}`);

    const home = feed.getFocusNodes({});
    const homeServed = home.focus.map(f => titleOf.get(f.nodeId));
    // Each case runs alone in the library, so a course with topics must put
    // some on Today: an empty list would pass the subset check unseen.
    ok(`${label}: Today's topics are the course's topics`,
        homeServed.every(t => c.titles.includes(t)) && (c.titles.length === 0 || homeServed.length > 0),
        JSON.stringify(homeServed));

    const r = await fetch(`${base}/api/projects/${c.id}/study-dashboard`);
    const dash = await r.json();
    const hero = dash.heroTask ? dash.heroTask.title : null;
    ok(`${label}: "Next up" names a topic or nothing`,
        r.ok && (c.titles.length ? c.titles.includes(hero) : hero === null), `${r.status} hero ${JSON.stringify(hero)}`);

    const { items } = feed.composeFeed({ limit: 15 });
    const nodeCards = items.filter(i => i.nodeId != null).map(i => titleOf.get(i.nodeId));
    // With AI off the feed draws no topic cards here (its topics are the list
    // checked non-empty above); this guards the other card sources only.
    ok(`${label}: no card on Today is about a phase or section`, nodeCards.every(t => c.titles.includes(t)),
        JSON.stringify(nodeCards));
    if (building) {
        ok(`${label}: no "add some topics" notice while it is written`, !items.some(i => i.key === 'notice-empty'),
            JSON.stringify(items.map(i => i.key)));
    }
}

const cases = [
    ['1. phases only, being written', { generating: true, finished: 0, topics: false }, true],
    ['2. first phase written, being written', { generating: true, finished: 0 }, true],
    ['3. a run that stopped', { generating: false, finished: 0 }, false],
    ['4. a finished course', { generating: false, finished: 1, handTopic: true }, false],
];
for (const [i, [label, opts, building]] of cases.entries()) {
    const c = course(`Course ${i + 1}`, i, opts);
    console.log(label);
    await check(label, c, { building });
    archive.run(c.id);
}

// A course being written with AI on and a model chosen, and nothing on Today
// yet but notices: Today's "Start here" card says the first lesson is on its
// way, so the feed must not say "being prepared" beside it (the client also
// drew "That's everything for now" under the pair).
{
    setSetting.run('ai_enabled', 'true');
    setSetting.run('ai_model', 'stub-model');
    const c = course('Course W', 10, { generating: true, finished: 0 });
    console.log('2b. being written, AI on');
    const { items } = feed.composeFeed({ limit: 15 });
    const onlyNotices = items.every(i => i.kind === 'notice');
    ok('2b. no "being prepared" notice beside the Start here card',
        !onlyNotices || !items.some(i => /being prepared/.test(i.message ?? '')),
        JSON.stringify(items.map(i => [i.key, i.kind])));
    archive.run(c.id);
    setSetting.run('ai_enabled', 'false');
    setSetting.run('ai_model', '');
}

// The finished course: its empty phase is a leaf like any other, as before.
{
    console.log('4b. a finished course keeps its childless phase');
    const id = Number(addProject.run('Finished', 9, 0, 1).lastInsertRowid);
    node(id, null, 'Finished: a phase with nothing under it', 0);
    const served = feed.getFocusNodes({ projectId: id }).focus.map(f => titleOf.get(f.nodeId));
    ok('4b. a finished course: a childless phase is still served (unchanged)',
        same(served, ['Finished: a phase with nothing under it']), JSON.stringify(served));
    archive.run(id);
}

// Case 4 again for the hand-added topic alone: it must be served, not only
// allowed (a subset check would pass with it hidden).
{
    const c = course('Hand', 10, { generating: false, finished: 1, handTopic: true });
    const served = feed.getFocusNodes({ projectId: c.id, maxTotal: 50 }).focus.map(f => titleOf.get(f.nodeId));
    ok('4c. a finished course: the topic added by hand under a phase is served', served.includes('Hand: added by hand'),
        JSON.stringify(served));
    archive.run(c.id);
}

// A dated course: its dates put every childless node, phases included, on
// the calendar, and the course page's overdue and today lists are read from
// the dates, not only from the undated fallback.
{
    console.log('5. a dated course from a run that stopped');
    // The dashboard route asks studyToday() for its day, so the fixture's dates
    // come from the same call, moved by calendar days: a month back and one day
    // ahead keep every assertion true across a midnight between the two reads.
    // Every weekday is a study day: with the Monday-to-Friday default, a
    // Saturday or Sunday run has no study day left before the deadline, and
    // nothing gets a date.
    const today = studyToday();
    const day = (n) => {
        const d = new Date(`${today}T00:00:00.000Z`);
        d.setUTCDate(d.getUTCDate() + n);
        return d.toISOString().slice(0, 10);
    };
    const c = course('Dated', 11, { generating: false, finished: 0 });
    db.prepare('UPDATE projects SET start_date = ?, deadline = ?, study_days = ? WHERE id = ?').run(day(-30), day(1), '[1,2,3,4,5,6,7]', c.id);
    const r = await fetch(`${base}/api/projects/${c.id}/study-dashboard`);
    const dash = await r.json();
    const phaseDated = db.prepare("SELECT scheduled_end FROM plan_nodes WHERE project_id = ? AND title = 'Dated: Phase 2'").pluck().get(c.id);
    ok('5. the fixture: the empty phase got a date (else this case tests nothing)', !!phaseDated, String(phaseDated));
    const listed = [...(dash.overdueTopics || []), ...(dash.todaySchedule || [])].map(t => t.title);
    ok('5. the overdue and today lists hold topics only', listed.length > 0 && listed.every(t => c.titles.includes(t)),
        JSON.stringify(listed));
    ok('5. "Next up" is a topic', c.titles.includes(dash.heroTask?.title), JSON.stringify(dash.heroTask?.title));
    archive.run(c.id);
}

// Courses the rule must leave alone while they are being written or never were.
{
    console.log('6. a short course being written, a course made by hand');
    const addOther = db.prepare(`INSERT INTO projects (name, position, ai_generating, creation_finished, made_from)
        VALUES (?, ?, ?, ?, ?)`);
    const short = Number(addOther.run('Short', 12, 1, null, 'file').lastInsertRowid);
    for (const [i, t] of ['Short: one', 'Short: two'].entries()) node(short, null, t, i);
    let served = feed.getFocusNodes({ projectId: short }).focus.map(f => titleOf.get(f.nodeId));
    ok('6. a short course: its topics (one level) are served while it is written', same(served, ['Short: one', 'Short: two']),
        JSON.stringify(served));
    archive.run(short);
    const hand = Number(addOther.run('By hand', 13, 0, null, null).lastInsertRowid);
    for (const [i, t] of ['By hand: one', 'By hand: two'].entries()) node(hand, null, t, i);
    served = feed.getFocusNodes({ projectId: hand }).focus.map(f => titleOf.get(f.nodeId));
    ok('6. a course made by hand: its top-level topics are served', same(served, ['By hand: one', 'By hand: two']),
        JSON.stringify(served));
    archive.run(hand);
}

// ---- the Size row ----------------------------------------------------------------
console.log('7. the Size row');
let size = null, shape = null, ai = null;
try {
    size = await import(`${B}courseSize.js`);
    shape = await import(`${B}courseShape.js`);
    ai = await import(`${B}ai.js`);
} catch (err) { ok('7. the modules load', false, err.message); }
if (size && typeof size.readSizeChoice === 'function' && typeof size.sizeFromChoice === 'function'
    && typeof shape?.shapeByChoice === 'function' && typeof ai?.courseSizeRule === 'function') {
    ok('7. a request with no size, or one we do not know, is Auto',
        size.readSizeChoice(undefined) === 'auto' && size.readSizeChoice('huge') === 'auto' && size.readSizeChoice(' Medium ') === 'medium');
    ok('7. the plan never chooses Medium itself', size.readCourseSize('medium') === size.DEFAULT_COURSE_SIZE);
    ok('7. Auto leaves the shape to the model', shape.shapeByChoice('auto', [100]) === null);
    ok('7. Short makes a short course', shape.shapeByChoice('short', [100])?.shape === 'short');
    ok('7. Short with material too long for one level is phased, and says why',
        shape.shapeByChoice('short', [10_000_000])?.by === 'bounds');
    ok('7. Medium and Long are courses in phases, the learner\'s call',
        ['medium', 'full'].every(c => shape.shapeByChoice(c, [])?.shape === 'phased' && shape.shapeByChoice(c, []).by === 'learner'));
    ok('7. Medium holds the phases to medium, whatever the plan says',
        ['small', 'standard', 'full'].every(p => size.sizeFromChoice('medium', p) === 'medium'));
    ok('7. Long raises a plan\'s small to standard and keeps standard and full',
        size.sizeFromChoice('full', 'small') === 'standard' && size.sizeFromChoice('full', 'standard') === 'standard'
        && size.sizeFromChoice('full', 'full') === 'full');
    ok('7. Auto keeps the plan\'s size', ['small', 'standard', 'full'].every(p => size.sizeFromChoice('auto', p) === p));
    // The form states each size in topics: Short, Medium and Long must climb
    // with no gap between them, or a course of a size in the gap has no row,
    // and Long must start above Medium, or it reads as smaller than Medium can
    // be. A phased size's fewest topics are its fewest phases × sections ×
    // topics; Long's fewest is a standard course's (sizeFromChoice('full', …)
    // is standard or full).
    const fewest = ({ phases, sections, topics }) => phases[0] * sections[0] * topics[0];
    const most = ({ phases, sections, topics }) => phases[1] * sections[1] * topics[1];
    const mMin = fewest(size.COURSE_SIZES.medium), mMax = most(size.COURSE_SIZES.medium);
    const lMin = fewest(size.COURSE_SIZES.standard);
    ok('7. Short ends where Medium starts, and Medium ends below Long',
        size.SHORT_TOPICS[1] === mMin && mMax < lMin, `short ..${size.SHORT_TOPICS[1]}, medium ${mMin}-${mMax}, long ${lMin}..`);
    const rule = (c) => ai.courseSizeRule(c);
    ok('7. the phase plan is told the Medium range and to answer "medium"',
        rule('medium').keys === 'medium' && rule('medium').rule.includes('2 to 3 phases'));
    ok('7. Short that reaches the phases is the smallest phased size, and the plan is told so',
        ['small', 'standard', 'full'].every(p => size.sizeFromChoice('short', p) === 'small') && rule('short').keys === 'small' && rule('short').rule.includes('2 to 4 phases'));
    const cols = db.prepare('SELECT name FROM pragma_table_info(?)').pluck().all('projects');
    ok('7. a course keeps its Size row choice, for a continued creation', cols.includes('size_choice'));
    ok('7. Long offers the plan standard or full only', rule('full').keys === 'standard or full' && !/\b(short|small)\b/.test(rule('full').keys));
    ok('7. Auto offers all three', rule('auto').keys === 'small, standard or full');
} else if (size) {
    ok('7. the server reads the Size row', false, 'readSizeChoice / sizeFromChoice / shapeByChoice / courseSizeRule missing');
}

server.close();
db.close();
rmSync(scratch, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
