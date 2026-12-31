// tools/recall-gates.mjs — a fading topic is reviewed on its own, by its hardest question.
//
// Run:  node tools/recall-gates.mjs
//
// A topic answered well here and then left alone past the decay window is
// FADING (server/fading.js). The stream brings it back by itself, with no
// button to press: a review round at the TOP of a course's stream, and on
// Today at the top of each course's block, one question from each of that
// course's fading topics, oldest first, at most `feed_recall_per_batch` of
// them, and only one round per course per visit. A topic's own page never
// carries one.
//
// Which question: picked by DIFFICULTY from the one record every surface writes
// (question_log). The hardest the learner has got right before comes first; a
// topic with no record starts from the format a guess cannot pass; a question
// only ever missed comes last; the one the topic's previous recall asked is
// never asked next. Only questions a draw could hand out at all: a usable key,
// confirmed by a verifier. A recall answer is recorded in the same log.
//
// Questions practised on purpose, from a course's weakest group of topics
// (server/weakest.js), are here too: which group it is, and a round of it.
//
// No model calls, no network, no clock: every fading stamp sits in 2020 and
// every fresh one in 2099, and the pick takes a pinned `now`.
// Scratch database, never the real library.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const scratch = mkdtempSync(join(tmpdir(), 'recall-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');

const B = new URL('../server/', import.meta.url).href;
const { default: db } = await import(B + 'database.js');
const { logAsked, recallOrder } = await import(B + 'questionLog.js');
const { getGhostQuestions } = await import(B + 'dailyPlan.js');
const { composeFeed, consumeFeedItem } = await import(B + 'feed.js');
const { markPending } = await import(B + 'questionTrust.js');

const NOW = new Date(process.env.RECALL_GATES_NOW || '2026-06-11T12:00:00.000Z');
const LONG_AGO = (d) => `2020-01-${String(d).padStart(2, '0')} 09:00:00`;
const FAR_AHEAD = '2099-01-01 09:00:00';

let pass = 0, fail = 0;
const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (ok) pass++; else fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
};

// ---- fixture ------------------------------------------------------------------
const project = (name) => db.prepare('INSERT INTO projects (name) VALUES (?)').run(name).lastInsertRowid;
const topic = (pid, title, status = 'completed', description = '') =>
    db.prepare('INSERT INTO nodes (project_id, title, status, description) VALUES (?, ?, ?, ?)').run(pid, title, status, description).lastInsertRowid;
const mastered = (nodeId, lastUpdated) => db.prepare(
    'INSERT INTO node_mastery (node_id, mastery_score, total_attempts, correct_attempts, last_updated) VALUES (?, 0.9, 6, 5, ?)',
).run(nodeId, lastUpdated);
const bank = (nodeId, questions) => db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)')
    .run(nodeId, 'bank', JSON.stringify(questions)).lastInsertRowid;
const mc = (s) => ({ question: s, type: 'multiple_choice', options: ['yes', 'no'], correct_answer: 'yes', explanation: 'e' });
const tf = (s) => ({ question: s, type: 'true_false', correct_answer: 'True', explanation: 'e' });
const typed = (s) => ({ question: s, type: 'short_answer', correct_answer: 'an answer', explanation: 'e' });
const asked = (quizId, index, right, wrong) => logAsked([
    ...Array.from({ length: right }, () => ({ quizId, index, correct: true })),
    ...Array.from({ length: wrong }, () => ({ quizId, index, correct: false })),
], 'quiz');

const physics = project('Physics');
const dutch = project('Dutch');
const broken = project('Broken bank');

// A: answer history across two rows of its bank.
const A = topic(physics, 'Optics');
mastered(A, LONG_AGO(1));
const aRow1 = bank(A, [tf('A easy, always right'), mc('A hard, right once'), typed('A only ever missed')]);
const aRow2 = bank(A, [mc('A never asked, multiple choice'), typed('A never asked, typed'),
    { ...mc('A unusable key'), correct_answer: 'maybe' }, markPending(typed('A unverified'), { now: NOW.getTime() })]);
asked(aRow1, 0, 3, 0);
asked(aRow1, 1, 1, 2);
asked(aRow1, 2, 0, 2);

// B: no record at all, three formats.
const Bn = topic(physics, 'Waves');
mastered(Bn, LONG_AGO(20));
bank(Bn, [tf('B true/false'), mc('B multiple choice'), typed('B typed')]);

// F: fresh, never reviewed. T: an open topic the stream teaches.
const F = topic(physics, 'Fresh');
mastered(F, FAR_AHEAD);
bank(F, [mc('F fresh')]);
const T = topic(physics, 'Current topic', 'in_progress', 'y'.repeat(1300));

// C: the other course. D: fading with nothing to ask.
const C = topic(dutch, 'Lidwoorden');
mastered(C, LONG_AGO(10));
bank(C, [mc('C de or het')]);
const D = topic(dutch, 'No bank');
mastered(D, LONG_AGO(2));

// E: fading, and every question in its bank is one no draw may hand out.
const E = topic(broken, 'Unusable');
mastered(E, LONG_AGO(3));
bank(E, [{ ...mc('E unusable key'), correct_answer: 'maybe' }, markPending(mc('E unverified'), { now: NOW.getTime() })]);

// Every page is composed at the pinned instant: which topics fade, and how
// long ago, never depend on the day the gate runs.
const feed = (opts) => composeFeed({ now: NOW, ...opts });
const stems = (ghost) => ghost?.questions.map(q => q.question) ?? null;
const ghostOf = (pid, nodeId) =>
    getGhostQuestions(pid, 10, 14, NOW).find(g => g.nodeId === nodeId) ?? null;

console.log('--- which question: by difficulty ---');
check('the hardest question got right before comes first, then the rest of what was got right',
    stems(ghostOf(physics, A)), ['A hard, right once', 'A easy, always right']);
check('the whole order: got right (hardest first), then no record (typed first), then only ever missed',
    getGhostQuestions(physics, 10, 14, NOW, { perTopic: 10 }).find(g => g.nodeId === A)?.questions.map(q => q.question),
    ['A hard, right once', 'A easy, always right', 'A never asked, typed', 'A never asked, multiple choice', 'A only ever missed']);
check('the same pick every time: no lottery',
    new Set(Array.from({ length: 12 }, () => JSON.stringify(stems(ghostOf(physics, A))))).size, 1);
check('with no record, the format a guess cannot pass comes first (typed, then multiple choice)',
    stems(ghostOf(physics, Bn)), ['B typed', 'B multiple choice']);
check('a question with an unusable key or no verifier’s yes is never picked',
    getGhostQuestions(broken, 10, 14, NOW).map(g => g.nodeId), []);
check('a fresh topic is not fading, so nothing is picked from it', ghostOf(physics, F), null);
check('each pick says where it lives, so its answer is recorded against it',
    ghostOf(physics, A)?.picks?.map(p => [p.quizId, p.index]), [[aRow1, 1], [aRow1, 0]]);

console.log('\n--- the review round in the stream ---');
const recallCards = (feed) => feed.items.filter(i => i.kind === 'recall');
// The course blocks a page holds, as the client names them (`heldCourses`).
const courseOf = (i) => i.kind === 'flashcard' ? i.card.project_id : i.kind === 'notice' ? null : i.projectId;
const blocksOf = (items) => items.map(courseOf).filter((c, i, all) => c != null && c !== all[i - 1]);
const home = feed({ limit: 15, excludeKeys: new Set() });
const firstOwn = home.items.findIndex(i => i.kind !== 'notice');
const homeRecall = recallCards(home);
const firstRound = home.items.slice(firstOwn, home.items.findIndex((i, n) => n >= firstOwn && i.kind !== 'recall'));
check('Today opens on its first course, and that course’s block opens with its round',
    firstRound.length > 0 && firstRound.every(i => i.kind === 'recall' && i.projectId === physics), true);
check('Physics is taught first, so its round is Physics’: one question from each fading topic that has one, oldest first',
    firstRound.map(c => c.nodeId), [A, Bn]);
check('...each the topic’s first pick by difficulty',
    firstRound.map(c => c.question.question), ['A hard, right once', 'B typed']);
check('every card in it is marked as the round, so the stream can say what it is',
    homeRecall.map(c => c.review), [true, true, true]);
check('the topic being taught comes after its course’s round and before the next course',
    [home.items.findIndex(i => i.nodeId === T) > home.items.indexOf(firstRound.at(-1)),
        home.items.findIndex(i => i.nodeId === T) < home.items.findIndex(i => i.nodeId === C)], [true, true]);
check('the next course’s block opens with ITS round: another course’s fading topic never joins Physics’',
    homeRecall.filter(c => c.projectId === dutch).map(c => [c.nodeId, home.items.indexOf(c) === home.items.findIndex(i => courseOf(i) === dutch)]),
    [[C, true]]);
check('one block per course: no course comes back lower on the same page',
    blocksOf(home.items), [physics, dutch]);

const setStatus = db.prepare('UPDATE nodes SET status = ? WHERE id = ?');
const setStamp = db.prepare('UPDATE node_mastery SET last_updated = ? WHERE node_id = ?');
setStamp.run(FAR_AHEAD, A);
setStamp.run(FAR_AHEAD, Bn);
check('Physics has nothing fading: its block opens with no round, and Dutch’s still opens with its own',
    recallCards(feed({ limit: 15, excludeKeys: new Set() })).map(c => c.nodeId), [C]);
setStamp.run(LONG_AGO(1), A);
setStamp.run(LONG_AGO(20), Bn);

// From here on nothing new is taught below the round.
setStatus.run('completed', T);
const allPage = feed({ limit: 15, excludeKeys: new Set() });
const all = recallCards(allPage);
check('nothing taught today: each course’s block is its own round, oldest first within it, never one round across courses',
    all.map(c => c.nodeId), [A, Bn, C]);
check('...each the topic’s first pick by difficulty',
    all.map(c => c.question.question), ['A hard, right once', 'B typed', 'C de or het']);

db.prepare(`INSERT INTO settings (key, value) VALUES ('feed_recall_per_batch', '1')`).run();
check('its size is the existing "Recall questions per batch" setting, per course',
    recallCards(feed({ limit: 15, excludeKeys: new Set() })).map(c => c.nodeId), [A, C]);
db.prepare(`UPDATE settings SET value = '0' WHERE key = 'feed_recall_per_batch'`).run();
check('...and 0 turns it off', recallCards(feed({ limit: 15, excludeKeys: new Set() })).length, 0);
db.prepare(`DELETE FROM settings WHERE key = 'feed_recall_per_batch'`).run();

const held = new Set(home.items.map(i => i.key));
check('one round per visit: the next page of the same stream carries no recall',
    recallCards(feed({ limit: 15, excludeKeys: held })).length, 0);
check('...nor when the page names the blocks it holds: no course’s round opens twice',
    recallCards(feed({ limit: 15, excludeKeys: held, courses: blocksOf(home.items) })).length, 0);
check('only the opening page starts one: a later page holding no recall card (topics faded since) has none either',
    recallCards(feed({ limit: 15, excludeKeys: new Set(home.items.filter(i => i.kind !== 'recall').map(i => i.key)) })).length, 0);
const tight = feed({ limit: 2, excludeKeys: new Set() });
check('never longer than the page asked for, and a round is never cut: the next course’s waits, and the stream is not over',
    [recallCards(tight).map(c => c.nodeId), tight.exhausted], [[A, Bn], false]);
check('...the next page opens the next course with its round',
    recallCards(feed({ limit: 2, excludeKeys: new Set(tight.items.map(i => i.key)), courses: blocksOf(tight.items) })).map(c => c.nodeId),
    [C]);
check('a course’s stream reviews that course’s topics only',
    recallCards(feed({ limit: 15, excludeKeys: new Set(), projectId: dutch })).map(c => c.nodeId), [C]);
check('a topic’s own page carries no review round',
    recallCards(feed({ limit: 15, excludeKeys: new Set(), nodeId: T })).length, 0);

{
    // A course whose record cannot be read: its review is left out, and the server says which course.
    const warned = [];
    const warn = console.warn;
    console.warn = (...a) => warned.push(a.join(' '));
    db.exec('ALTER TABLE question_log RENAME TO question_log_away');
    let left;
    try { left = recallCards(feed({ limit: 15, excludeKeys: new Set() })).length; } finally {
        db.exec('ALTER TABLE question_log_away RENAME TO question_log');
        console.warn = warn;
    }
    check('a course whose recall read fails is left out of the round, and the log names it',
        [left, warned.some(w => w.includes(`recall round left out project ${physics}`))], [0, true]);
}

console.log('\n--- an answer is recorded, and moves the next pick on ---');
const card = homeRecall[0];
const stampOf = (nodeId) => db.prepare('SELECT last_updated FROM node_mastery WHERE node_id = ?').get(nodeId).last_updated;
const stampBefore = stampOf(A);
consumeFeedItem({ key: card.key, kind: 'recall', nodeId: card.nodeId, result: { correct: true }, attemptId: 'recall-gate-1', uuid: card.question.uuid ?? null });
check('a recall answer is recorded in the question log, as a recall',
    db.prepare(`SELECT surface, correct FROM question_log WHERE node_id = ? AND surface = 'recall'`).all(A), [{ surface: 'recall', correct: 1 }]);
check('...and still writes its evidence',
    db.prepare(`SELECT COUNT(*) AS n FROM mastery_evidence WHERE node_id = ? AND metadata LIKE '%"ghost":true%'`).get(A).n, 1);
check('...and restarts the topic’s decay timer',
    stampOf(A) > stampBefore, true);
// The answer stamps the wall clock; pin it to NOW so the round below reads no clock.
db.prepare('UPDATE node_mastery SET last_updated = ? WHERE node_id = ?')
    .run(NOW.toISOString().replace('T', ' ').slice(0, 19), A);
check('the answered topic is no longer fading, so the next visit’s round leaves it out',
    recallCards(feed({ limit: 15, excludeKeys: new Set() })).map(c => c.nodeId), [Bn, C]);
db.prepare('UPDATE node_mastery SET last_updated = ? WHERE node_id = ?').run(LONG_AGO(1), A);
check('when it fades again, the question its last recall asked is not asked next',
    stems(ghostOf(physics, A))?.[0], 'A easy, always right');

db.prepare('UPDATE node_mastery SET last_updated = ?').run(FAR_AHEAD);
check('nothing fading: no round at all', recallCards(feed({ limit: 15, excludeKeys: new Set() })).length, 0);

console.log('\n--- ties, and an answer nobody judged ---');
// G is not fading (its own course, a stamp in 2099): only its order is read.
const G = topic(project('Ties'), 'Tied');
mastered(G, FAR_AHEAD);
const gRow = bank(G, [mc('G asked lately'), mc('G asked long ago'), mc('G never asked, first in the bank'), mc('G never asked, second in the bank')]);
asked(gRow, 0, 1, 0);
asked(gRow, 1, 1, 0);
const askedAt = db.prepare('UPDATE question_log SET asked_at = ? WHERE quiz_id = ? AND question_index = ?');
askedAt.run('2020-03-01T09:00:00.000Z', gRow, 0);
askedAt.run('2020-01-01T09:00:00.000Z', gRow, 1);
check('tied on difficulty and format: the one asked longest ago first, then the bank’s order',
    recallOrder(G).map(b => b.question.question),
    ['G asked long ago', 'G asked lately', 'G never asked, first in the bank', 'G never asked, second in the bank']);
consumeFeedItem({ key: `recall-${G}-${gRow}-2`, kind: 'recall', nodeId: G, result: { correct: false, gradedBy: 'fallback' }, attemptId: 'recall-gate-2' });
check('an answer the grader never judged is logged as asked, never as a miss',
    db.prepare('SELECT surface, correct FROM question_log WHERE quiz_id = ? AND question_index = 2').all(gRow), [{ surface: 'recall', correct: null }]);

// K's second question answered right as a copy inside G's practice quiz: the
// log row is G's quiz, matched back to K by the uuid the copy keeps.
const K = topic(project('Copies'), 'Copied');
mastered(K, FAR_AHEAD);
const kRow = bank(K, [mc('K one'), mc('K two, answered as a copy elsewhere')]);
const kTwo = JSON.parse(db.prepare('SELECT questions FROM quizzes WHERE id = ?').get(kRow).questions)[1];
const hostRow = bank(G, [{ ...kTwo, isGhost: true, ghostNodeId: K }]);
logAsked([{ quizId: hostRow, uuid: kTwo.uuid, correct: true }], 'quiz');
check('an answer to a copy in another topic’s practice quiz counts in the question’s record',
    recallOrder(K).map(b => b.question.question), ['K two, answered as a copy elsewhere', 'K one']);

{
    // The clocks go forward between the two: 30 days are still 30 times 24 hours.
    const zone = process.env.TZ;
    process.env.TZ = 'Europe/Amsterdam';
    check('a clock change does not move the day a topic starts fading', (await import(B + 'fading.js')).fadingCutoff(30, new Date('2026-04-10T10:00:00Z')), '2026-03-11 10:00:00');
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
}

console.log('\n--- a finished library with one topic fading ---');
db.prepare(`UPDATE nodes SET status = 'completed'`).run();
db.prepare('UPDATE node_mastery SET last_updated = ? WHERE node_id = ?').run(LONG_AGO(10), C);
const done1 = feed({ limit: 15, excludeKeys: new Set() });
check('the round is the whole stream, with no "all caught up" under it',
    done1.items.map(i => i.key), [`recall-${C}-${db.prepare('SELECT id FROM quizzes WHERE node_id = ?').get(C).id}-0`]);
check('...and the next page does not claim "no reviews due" below the round either',
    feed({ limit: 15, excludeKeys: new Set(done1.items.map(i => i.key)) }).items.map(i => i.key), []);

console.log('\n--- past the oldest ten ---');
// Eleven fading topics: the ten oldest have nothing to ask, the youngest does.
const crowded = project('Crowded');
for (let d = 1; d <= 10; d++) mastered(topic(crowded, `Nothing to ask ${d}`), LONG_AGO(d));
const asks = topic(crowded, 'Has a question');
mastered(asks, LONG_AGO(20));
bank(asks, [mc('the eleventh topic’s question')]);
check('a fading topic behind ten with nothing to ask still gets its recall',
    getGhostQuestions(crowded, 4, 14, NOW).map(g => g.nodeId), [asks]);

console.log('\n--- practising the weakest topics of a course ---');
{
    const { updateMasteryFromAttempt } = await import(B + 'mastery.js');
    const { weakestGroup } = await import(B + 'weakest.js');
    const { projectStateText } = await import(B + 'projectState.js');
    const under = (pid, parent, title, status = 'in_progress') => db.prepare('INSERT INTO nodes (project_id, parent_id, title, status) VALUES (?, ?, ?, ?)')
        .run(pid, parent, title, status).lastInsertRowid;
    const answered = (id, right, total) => { for (let i = 0; i < total; i++) updateMasteryFromAttempt(id, i < right ? 1 : 0, 1, 'quiz', { source: 'feed' }); };
    const many = (name, n) => Array.from({ length: n }, (_, i) => mc(`${name} ${i}`));

    const mech = project('Mechanics');
    const forces = topic(mech, 'Forces'), energy = topic(mech, 'Energy');
    const [friction, torque, levers] = ['Friction', 'Torque', 'Levers'].map(t => under(mech, forces, t));
    const [work, power] = ['Work', 'Power'].map(t => under(mech, energy, t, 'completed'));
    for (const [id, name] of [[friction, 'friction'], [torque, 'torque'], [levers, 'levers'], [work, 'work'], [power, 'power']]) bank(id, many(name, 8));
    check('a course nobody has answered in names no weakest group', weakestGroup(mech), null);
    answered(friction, 0, 4); answered(torque, 1, 4);
    answered(levers, 0, 2);                       // two answers say nothing yet
    answered(work, 2, 4); answered(power, 3, 4);
    const group = weakestGroup(mech);
    check('the section with the lowest scores, weakest topic first, without a topic too little answered',
        [group?.section, group?.title, group?.topics.map(t => t.title)], [forces, 'Forces', ['Friction', 'Torque']]);
    check('the assistant reads the same group', /Weakest topics[^\n]*Forces[^\n]*Friction, Torque[^\n]*\[\[practise:\d+:\d+\]\]/.test(projectStateText(mech)), true);
    check('...and a reader with no buttons is given no marker', /\[\[/.test(projectStateText(mech, { markers: false })), false);

    const round = (opts = {}, held = []) => feed({ projectId: mech, weakest: { section: forces, rounds: 1, ...opts }, excludeKeys: new Set(held) });
    const one = round();
    const from = (page) => page.items.reduce((n, i) => ({ ...n, [i.nodeTitle]: (n[i.nodeTitle] ?? 0) + 1 }), {});
    check('a round is ten questions shared by the group, as questions of one mixed set',
        [from(one).Friction, from(one).Torque, one.items.every(i => i.kind === 'question' && i.practice && i.mixed)], [5, 5, true]);
    check('...the page is told what it practises and how many questions are left',
        [one.weakest?.title, one.weakest?.left, one.exhausted], ['Forces', 6, true]);
    db.prepare('UPDATE nodes SET description = ?, generated_by = ? WHERE id = ?').run(' Friction opposes sliding. ', '{"model":"m1"}', friction);
    const overviews = new Map(round().items.map(i => [i.nodeId, i.overview]));
    check('a question brings its topic\'s Overview and who wrote it, or nothing', [overviews.get(friction), overviews.get(torque)],
        [{ markdown: 'Friction opposes sliding.', writtenBy: { model: 'm1' } }, undefined]);
    const held = one.items.map(i => i.key);
    check('a pull in the middle of a round adds nothing', round({}, held).items.length, 0);
    const two = round({ rounds: 2 }, held);
    check('More practice asks the rest, none of them twice', [two.items.length, two.items.some(i => held.includes(i.key)), two.weakest?.left], [6, false, 0]);
    const first = one.items[0];
    consumeFeedItem({ key: first.key, kind: 'question', nodeId: first.nodeId, result: { correct: true, answer: 'yes' }, attemptId: 'weakest-1' });
    check('an answer there counts for its topic as any saved question does',
        db.prepare(`SELECT COUNT(*) c FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'quiz'`).get(first.nodeId).c, 5);

    // Friction is being taught: one of its two parts is read, and two questions belong to it.
    db.prepare('UPDATE quizzes SET questions = ? WHERE node_id = ?').run(JSON.stringify(many('friction', 8).map((q, i) => ({ ...q, uuid: `friction-uuid-${i}` }))), friction);
    const row = db.prepare('INSERT INTO feed_items (node_id, seq, kind, content, meta, status) VALUES (?, ?, ?, ?, ?, ?)');
    row.run(friction, 0, 'plan', JSON.stringify({ parts: ['a', 'b'] }), JSON.stringify({ bankParts: { map: { 'friction-uuid-3': 1, 'friction-uuid-5': 1 } } }), 'consumed');
    row.run(friction, 1, 'lesson', 'Part one', '{"partIndex":1}', 'consumed');
    const taught = round().items.filter(i => i.nodeId === friction).map(i => i.question.question).sort();
    check('a topic still being taught is asked only about the parts already read', taught, ['friction 3', 'friction 5']);

    for (const id of [friction, torque]) updateMasteryFromAttempt(id, 10, 10, 'mastery_check');
    check('topics that pass leave the group: the next weakest section takes its place', weakestGroup(mech)?.title, 'Energy');
    check('...and the section that was practised has nothing more to ask', [round().items.length, round().weakest?.left], [0, 0]);
    updateMasteryFromAttempt(power, 10, 10, 'mastery_check');
    check('one weak topic is no group', weakestGroup(mech), null);
    const flat = project('No sections');
    for (const t of ['One', 'Two', 'Three']) { const id = topic(flat, t, 'in_progress'); bank(id, many(t, 3)); if (t !== 'Three') answered(id, 0, 3); }
    check('a course without sections is one group with no name', [weakestGroup(flat)?.section, weakestGroup(flat)?.title, weakestGroup(flat)?.topics.length], [null, null, 2]);
    const inside = under(flat, topic(flat, 'Section'), 'Inside'); bank(inside, many('inside', 3)); answered(inside, 0, 5);
    check('the topics named are the ones a round asks, a weaker one inside a section too',
        [...new Set(feed({ projectId: flat, weakest: { section: null, rounds: 1 } }).items.map(i => i.nodeTitle))].sort(), weakestGroup(flat).topics.map(t => t.title).sort());
    check('...all three of them', weakestGroup(flat).topics.length, 3);
    db.prepare("UPDATE nodes SET status = 'skipped' WHERE project_id = ?").run(flat);
    check('a skipped topic is not offered', weakestGroup(flat), null);
    const nested = project('Nested');
    const outer = topic(nested, 'Outer'), inner = under(nested, outer, 'Inner');
    for (const [t, parent, right] of [['Near', outer, 1], ['Nearer', outer, 1], ['Deep', inner, 0]]) {
        const id = under(nested, parent, t);
        bank(id, many(t, 3)); answered(id, right, 5);
    }
    check('a named section names the weak topic in its subsection too, as its round asks it',
        [weakestGroup(nested)?.title, weakestGroup(nested)?.topics.map(t => t.title).sort(), [...new Set(feed({ projectId: nested, weakest: { section: outer, rounds: 1 } }).items.map(i => i.nodeTitle))].sort()],
        ['Outer', ['Deep', 'Near', 'Nearer'], ['Deep', 'Near', 'Nearer']]);
    const uneven = project('Uneven');
    const shared = topic(uneven, 'Shared'), low = under(uneven, shared, 'Low');
    for (const [t, parent] of [['High up', shared], ['Lower down', low], ['Elsewhere', topic(uneven, 'Other')]]) {
        const id = under(uneven, parent, t);
        bank(id, many(t, 3)); answered(id, 0, 5);
    }
    check('two weak topics at different depths are the group of the section they share, not the whole course',
        [weakestGroup(uneven)?.title, weakestGroup(uneven)?.topics.map(t => t.title).sort()], ['Shared', ['High up', 'Lower down']]);
    const lone = project('Lone');
    const whole = topic(lone, 'Whole'), part = under(lone, whole, 'Part');
    for (const [t, parent, right] of [['Worst', whole, 0], ['Fair', part, 3], ['Fair too', part, 3]]) {
        const id = under(lone, parent, t);
        bank(id, many(t, 3)); answered(id, right, 5);
    }
    check('the weakest topic is not left out when only its neighbours share a smaller section',
        [weakestGroup(lone)?.title, weakestGroup(lone)?.topics[0].title], ['Whole', 'Worst']);
    const wide = project('Wide'), all = topic(wide, 'All');
    for (let n = 1; n <= 7; n++) { const id = under(wide, all, `Topic ${n}`); bank(id, many(`wide ${n}`, 2)); answered(id, 0, 4); }
    const deal = (rounds, held = []) => feed({ projectId: wide, weakest: { section: all, rounds }, excludeKeys: new Set(held) });
    const opening = deal(1), rest = deal(2, opening.items.map(i => i.key));
    check('weak topics after the first five are asked in the next round, not said to be finished',
        [new Set(opening.items.map(i => i.nodeId)).size, opening.weakest.left, rest.items.length, new Set(rest.items.map(i => i.nodeId)).size, rest.weakest.left], [5, 4, 4, 2, 0]);
    db.prepare("UPDATE projects SET status = 'completed' WHERE id = ?").run(nested);
    check('the assistant reads the group of a finished course, which its page offers', /Weakest topics \(in Outer\)/.test(projectStateText(nested)), true);
}

console.log(`\n${pass} passed, ${fail} failed`);
db.close();
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* a Windows handle may linger */ }
process.exit(fail ? 1 : 0);
