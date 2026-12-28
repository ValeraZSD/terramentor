// tools/missed-question-gates.mjs — a question missed in the feed comes back once, in other words.
//
// Run:  node tools/missed-question-gates.mjs
//
// A learner who misses a question reads the explanation, and nothing asked them
// to show they understood it. Now ONE other question on the same point is served
// some cards later or in the next sitting (server/reask.js), written by the model
// and stored ahead (feedGen.js `writeReask`).
//
// "The same point", as this suite means it and not as the code decides it: one
// fact, rule or skill settles both questions. A learner who holds it answers
// both; one who lacks it can answer neither except by guessing. The labels in
// PAIRS were set by that sentence alone. The judge is a model, so what is held
// here is that it is asked, sees both questions with their keys, and that a "no",
// or no answer at all, stores nothing.
//
// Held:
//   1. what counts as a miss still open: the newest judged answer, on the
//      learner's own feed, in the last two weeks, once;
//   2. where it is served: never within three cards of the miss, at most two a
//      page, before the chapter's checkpoint, on the home, course and topic
//      pages, with AI off, and not at all while nothing is written;
//   3. evidence: one answer each, the first miss untouched, a guess floor of a
//      half, nothing on a replay or a second tab, the same numbers after a
//      rebuild from history;
//   4. the writer: every gate a generated question passes, plus two of its own
//      (not the old words, the same point); a failure stores a marker, never a
//      weaker question;
//   5. what else reads or deletes these rows.
//
// The model is a stub on loopback. Scratch database, never the real library.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { bundleTs } from './lib/bundleTs.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'missed-question-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const check = (name, got, want = true) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (ok) pass++; else fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
};
const section = (s) => console.log(`\n--- ${s} ---`);

// ---- the stub model ----------------------------------------------------------
const WRITER = /You write ONE question that checks whether the learner UNDERSTOOD/;
const VERIFIER = /checking a question before it is shown|audit the MODEL ANSWER/;
const JUDGE = /whether two questions test the SAME POINT/;
const seen = { writer: [], verifier: [], judge: [] };
const replies = { writer: [], verifier: [], judge: [] };
let down = null; // a job whose calls fail, as an unreachable model does
const stub = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
        const msgs = (() => { try { return JSON.parse(body).messages || []; } catch { return []; } })();
        const system = msgs.find(m => m.role === 'system')?.content || '';
        const user = msgs.find(m => m.role === 'user')?.content || '';
        const job = WRITER.test(system) ? 'writer' : VERIFIER.test(system) ? 'verifier' : JUDGE.test(system) ? 'judge' : null;
        if (job) seen[job].push({ system, user });
        if (!job || job === down) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end('{"error":{"message":"stub: no answer for this call"}}');
            return;
        }
        const content = replies[job].shift() ?? '{}';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 20 } }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

const B = new URL('../server/', import.meta.url).href;
// A deployment that asks for a yes before a model gets anything: given, until a check takes it back.
const { loadExtension } = await import(B + 'extension.js');
const hooks = join(scratch, 'hooks.mjs');
writeFileSync(hooks, "export default { modelPermission: () => (globalThis.__noYes ? 'Say yes first.' : null) };");
await loadExtension(hooks);
const { default: db } = await import(B + 'database.js');
const { composeFeed, consumeFeedItem, checkpointFacts } = await import(B + 'feed.js');
const { logAnswers } = await import(B + 'answerLog.js');
const { createApp } = await import(B + 'app.js');
const { getGateConfig } = await import(B + 'settingsStore.js');
const { openMisses, storeReask, pendingReask, sameWords, REASK_DAYS, REASK_GUESS } = await import(B + 'reask.js');
const { writeReask, ensureBuffer } = await import(B + 'feedGen.js');
const { rescoreNode } = await import(B + 'mastery.js');
const { fileReport, undoReport } = await import(B + 'itemReports.js');

const setting = (key, value) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
const id = (r) => Number(r.lastInsertRowid);

// ---- fixture -------------------------------------------------------------------
const mc = (question, correct_answer, others = ['first other', 'second other', 'third other']) => ({
    question, type: 'multiple_choice', options: [correct_answer, ...others], correct_answer, explanation: `Because it is ${correct_answer}.`,
});
const course = (name) => id(db.prepare('INSERT INTO projects (name) VALUES (?)').run(name));
/** A topic with a written lesson of `parts` parts, each with its question. */
function topic(pid, title, { parts = 5, status = 'not_started' } = {}) {
    const nodeId = id(db.prepare("INSERT INTO nodes (project_id, title, status, description) VALUES (?, ?, ?, '')").run(pid, title, status));
    const add = (kind, seq, content, meta = {}) => id(db.prepare(
        "INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, ?, ?, ?, ?, 'ready')",
    ).run(nodeId, kind, seq, content, JSON.stringify(meta)));
    const outline = Array.from({ length: parts }, (_, i) => ({ title: `${title} part ${i + 1}`, focus: 'f' }));
    add('plan', 0, JSON.stringify({ parts: outline }));
    const lessons = [], questions = [];
    for (let i = 1; i <= parts; i++) {
        lessons.push(add('lesson', i * 2 - 1, `The lesson of ${title}, part ${i}.`, { partIndex: i, partCount: parts, partTitle: outline[i - 1].title }));
        questions.push(add('question', i * 2, JSON.stringify(mc(`Question ${i} of ${title}?`, `answer ${i}`)),
            { partIndex: i, partCount: parts, partTitle: outline[i - 1].title, questionType: 'multiple_choice', verified: true }));
    }
    return { nodeId, lessons, questions };
}
const read = (t, i) => consumeFeedItem({ key: `fi-${t.lessons[i]}`, kind: 'lesson', feedItemId: t.lessons[i], nodeId: t.nodeId });
const answer = (rowId, nodeId, correct, { attemptId = randomUUID(), kind = 'question', ...result } = {}) =>
    consumeFeedItem({ key: `${kind === 'reask' ? 'reask' : 'fi'}-${rowId}`, kind, feedItemId: rowId, nodeId, attemptId, result: { correct, answer: 'given', ...result } });
/** Every card of a page as a short word: the reask cards by the row they are, the rest by kind. */
const short = (page) => page.items.map(c => (c.kind === 'reask' ? `reask-${c.feedItemId}` : c.kind));
const reasksOn = (page) => page.items.filter(c => c.kind === 'reask').map(c => c.feedItemId);
const feedEvidence = (nodeId) => db.prepare("SELECT score, total, evidence_type AS type, metadata FROM mastery_evidence WHERE node_id = ? ORDER BY id").all(nodeId)
    .map(r => ({ ...r, metadata: JSON.parse(r.metadata) }));
const scoreOf = (nodeId) => db.prepare('SELECT mastery_score AS s FROM node_mastery WHERE node_id = ?').get(nodeId)?.s ?? null;
const logOf = (nodeId) => db.prepare('SELECT * FROM answer_log WHERE node_id = ? ORDER BY id').all(nodeId);
const minutes = (n) => new Date(Date.now() + n * 60_000);
const days = (n) => minutes(n * 1440);
const REWORDED = mc('Seen from the other side, what settles it?', 'the settled one');
const missOf = (nodeId) => openMisses({ nodeId })[0];
/** A miss on question `i` with its rewording stored: what the writer leaves behind. */
function missed(t, i = 0) {
    answer(t.questions[i], t.nodeId, false);
    const miss = missOf(t.nodeId);
    return { miss, row: storeReask(miss, { ...REWORDED, question: `${REWORDED.question} (${t.questions[i]})` }, { questionType: 'multiple_choice', verified: true }) };
}
/** Pages as a phone asks for them, each holding the keys of those before. */
function scroll(args, held = [], pages = 8, limit = 5) {
    const all = [];
    for (let i = 0; i < pages; i++) {
        const page = composeFeed({ limit, excludeKeys: new Set([...held, ...all.map(c => c.key)]), ...args });
        if (!page.items.length) break;
        all.push(...page.items);
    }
    return all;
}

// ---- 1. a miss still open ------------------------------------------------------
section('a miss still open');
{
    const pid = course('Misses');
    const t = topic(pid, 'Tides');
    check('nothing missed, nothing open', openMisses({ nodeId: t.nodeId }), []);
    answer(t.questions[0], t.nodeId, true);
    check('a right answer is no miss', openMisses({ nodeId: t.nodeId }).length, 0);
    answer(t.questions[1], t.nodeId, false);
    const m = missOf(t.nodeId);
    check('a wrong one is, named by its answer', [m?.itemRef, typeof m?.uuid === 'string' && m.uuid.length > 8, m?.nodeId], [`fi:${t.questions[1]}`, true, t.nodeId]);
    check('...with the question it missed and its lesson part', [m?.question?.question, m?.partIndex], ['Question 2 of Tides?', 2]);
    check('...on its course and on the whole library too', [openMisses({ projectId: pid }).length, openMisses().some(x => x.uuid === m.uuid)], [1, true]);
    check('...not on another course', openMisses({ projectId: course('Empty') }).length, 0);
    check(`...for ${REASK_DAYS} days`, [openMisses({ nodeId: t.nodeId, now: days(REASK_DAYS - 1) }).length, openMisses({ nodeId: t.nodeId, now: days(REASK_DAYS + 1) }).length], [1, 0]);
    answer(t.questions[2], t.nodeId, false, { helped: true });
    check('an answer given after help is a miss when wrong', missOf(t.nodeId)?.itemRef, `fi:${t.questions[2]}`);
    answer(t.questions[3], t.nodeId, false, { gradedBy: 'fallback' });
    check('an answer nobody marked is not', openMisses({ nodeId: t.nodeId }).length, 2);

    // A bank question can be answered twice: the newest judged answer decides.
    const b = topic(pid, 'Banked', { parts: 1 });
    const quiz = id(db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)').run(b.nodeId, 'bank', JSON.stringify([{ ...mc('Which one?', 'this one'), uuid: 'bank-q-1' }])));
    const bank = (correct, extra = {}) => consumeFeedItem({ key: `savedq-${quiz}-0`, kind: 'question', nodeId: b.nodeId, uuid: 'bank-q-1', attemptId: randomUUID(), result: { correct, answer: 'x', ...extra } });
    bank(false);
    check('a saved question missed in the feed is open, with its text', [missOf(b.nodeId)?.itemRef, missOf(b.nodeId)?.question?.question], ['q:bank-q-1', 'Which one?']);
    bank(true, { helped: true });
    check('...and still is after a right answer given with Explain pressed', openMisses({ nodeId: b.nodeId }).length, 1);
    bank(true);
    check('answered right since, it is not', openMisses({ nodeId: b.nodeId }).length, 0);
    bank(false);
    bank(true);
    db.prepare("UPDATE answer_log SET created_at = ? WHERE id = (SELECT MAX(id) FROM answer_log WHERE node_id = ?)").run(minutes(-60).toISOString(), b.nodeId);
    check('missed after that, it is open again, though an older right answer arrives later', openMisses({ nodeId: b.nodeId }).length, 1);
    const c = topic(pid, 'Right in the check');
    answer(c.questions[0], c.nodeId, false);
    logAnswers('mastery_check', randomUUID(), [{ nodeId: c.nodeId, itemRef: `fi:${c.questions[0]}`, verdict: 'right' }]);
    check('...nor when the right answer came in the mastery check', openMisses({ nodeId: c.nodeId }).length, 0);

    db.prepare("UPDATE nodes SET status = 'skipped' WHERE id = ?").run(t.nodeId);
    check('a skipped topic owes nothing', openMisses({ nodeId: t.nodeId }).length, 0);
    db.prepare("UPDATE nodes SET status = 'completed' WHERE id = ?").run(t.nodeId);
    check('a finished one still does', openMisses({ nodeId: t.nodeId }).length, 2);
    db.prepare("UPDATE projects SET status = 'archived' WHERE id = ?").run(pid);
    check('an archived course does not', openMisses({ nodeId: t.nodeId }).length, 0);
}

// ---- 2. where it is served --------------------------------------------------------
section('where it is served');
{
    const pid = course('Serving');
    const t = topic(pid, 'Levers');
    read(t, 0);
    const missKey = `fi-${t.questions[0]}`;
    answer(t.questions[0], t.nodeId, false);
    check('nothing written yet: nothing served', reasksOn(composeFeed({ limit: 30, projectId: pid })), []);
    const row = storeReask(missOf(t.nodeId), REWORDED, { questionType: 'multiple_choice', verified: true });
    check('stored once: a second writer of the same miss stores nothing', [Number.isInteger(row), storeReask({ ...missOf(t.nodeId) }, REWORDED, {})], [true, null]);

    const stream = scroll({ projectId: pid }, [missKey]);
    const at = stream.findIndex(c => c.kind === 'reask');
    check('straight after the miss, at least three cards come first', at >= 3);
    check('...and it is served once across the pages', stream.filter(c => c.kind === 'reask').length, 1);
    const card = stream[at];
    const parts = short(composeFeed({ limit: 30, projectId: pid, excludeKeys: new Set([missKey]) }));
    const spot = parts.findIndex(s => s.startsWith('reask'));
    check('it never comes between a lesson part and that part\'s own question', [spot > 0, parts[spot - 1] === 'lesson' && parts[spot + 1] === 'question'], [true, false]);
    // The next part's question is still being written when its lesson is read.
    const slow = topic(course('Slow writer'), 'Pumps', { parts: 2 });
    read(slow, 0);
    const slowRow = missed(slow, 0).row;
    db.prepare('DELETE FROM feed_items WHERE id = ?').run(slow.questions[1]);
    const waiting = short(composeFeed({ limit: 30, nodeId: slow.nodeId, now: days(1) }));
    check('...nor straight after a part whose question is still being written', [waiting.includes(`reask-${slowRow}`), waiting[waiting.indexOf(`reask-${slowRow}`) - 1] === 'lesson'], [true, false]);
    const heldLesson = composeFeed({ limit: 1, nodeId: slow.nodeId, now: days(1), excludeKeys: new Set([`checkpoint-${slow.nodeId}`, `fi-${slow.lessons[1]}`]) });
    check('...nor first on the page after that part', reasksOn(heldLesson), []);
    // One course ends on such a part; the next has only a second go to show.
    const pA = course('Ends on a part');
    const open = topic(pA, 'Open end', { parts: 1 });
    db.prepare('DELETE FROM feed_items WHERE id = ?').run(open.questions[0]);
    const pB = course('Only a second go');
    const closed = topic(pB, 'Closed', { parts: 1 });
    read(closed, 0);
    const closedRow = missed(closed, 0).row;
    db.prepare("UPDATE nodes SET status = 'completed' WHERE id = ?").run(closed.nodeId);
    const crossing = composeFeed({ limit: 5, projectId: pB, now: days(1), excludeKeys: new Set([`fi-${open.lessons[0]}`]) });
    check('...while another course\'s last part holds nothing back', reasksOn(crossing), [closedRow]);
    check('the card names its topic and carries the new question', [card?.nodeId, card?.nodeTitle, card?.feedItemId, card?.key, card?.question?.question, card?.projectId], [t.nodeId, 'Levers', row, `reask-${row}`, REWORDED.question, pid]);
    const checkpoint = stream.findIndex(c => c.kind === 'checkpoint' && c.nodeId === t.nodeId);
    check('it stands before its chapter ends', checkpoint === -1 || at < checkpoint);

    // The cards the page already holds after the miss count toward the gap.
    const held = [missKey, 'a', 'b', 'c'];
    const second = composeFeed({ limit: 5, projectId: pid, excludeKeys: new Set(held) });
    check('held cards after the miss count toward the three', second.items.some(c => c.kind === 'reask'));
    const one = composeFeed({ limit: 1, projectId: pid, excludeKeys: new Set([missKey]) });
    check('a page of one right after the miss is not it', reasksOn(one), []);

    // A page opened anew holds nothing: ten seconds later it could follow at once.
    check('a page opened anew minutes after the miss still puts cards first', short(composeFeed({ limit: 10, projectId: pid })).indexOf(`reask-${row}`) >= 3);

    check('the home page serves it', reasksOn(composeFeed({ limit: 30, now: days(1) })).includes(row));
    check('the topic\'s own page serves it', reasksOn(composeFeed({ limit: 30, nodeId: t.nodeId })), [row]);
    const other = topic(pid, 'Pulleys');
    check('another topic\'s page does not', reasksOn(composeFeed({ limit: 30, nodeId: other.nodeId })), []);
    const part = id(db.prepare("INSERT INTO nodes (project_id, title, status) VALUES (?, 'A section', 'not_started')").run(pid));
    const inside = topic(pid, 'Inside');
    db.prepare('UPDATE nodes SET parent_id = ? WHERE id = ?').run(part, inside.nodeId);
    const insideRow = missed(inside).row;
    check('the page of the section it is in does', reasksOn(composeFeed({ limit: 30, nodeId: part, now: days(1) })), [insideRow]);
    db.prepare('DELETE FROM nodes WHERE id IN (?, ?)').run(inside.nodeId, part);
    check('a page opened on purpose keeps the held card out', reasksOn(composeFeed({ limit: 30, projectId: pid, excludeKeys: new Set([`reask-${row}`]) })), []);

    setting('ai_enabled', 'false');
    check('with AI off a stored one is still served', reasksOn(composeFeed({ limit: 30, projectId: pid })), [row]);
    setting('ai_enabled', 'true');

    const pull = composeFeed({ limit: 30, projectId: pid, updates: true, excludeKeys: new Set([missKey, 'a', 'b', 'c']) });
    check('a background pull does not slip it in, and says the stream goes on', [reasksOn(pull), pull.exhausted], [[], false]);
    check('the question itself never comes back', stream.every(c => c.key !== missKey));

    // Several misses: two a page, spaced.
    const p2 = course('Several');
    const many = topic(p2, 'Many', { parts: 12 });
    [0, 1, 2, 3].forEach(i => read(many, i));
    const rows = [0, 1, 2, 3].map(i => missed(many, i).row);
    const page = composeFeed({ limit: 30, projectId: p2, now: days(1) });
    const spots = short(page).map((s, i) => (s.startsWith('reask') ? i : -1)).filter(i => i >= 0);
    check('two on one page, the oldest misses first', reasksOn(page), rows.slice(0, 2));
    check('...with at least three cards between them', spots.length === 2 && spots[1] - spots[0] > 3);

    // Nothing but a rewording left: the course still opens a block for it.
    const p3 = course('Finished');
    const done = topic(p3, 'Done', { parts: 1 });
    read(done, 0);
    const last = missed(done, 0).row;
    db.prepare("UPDATE nodes SET status = 'completed' WHERE id = ?").run(done.nodeId);
    check('a finished topic\'s miss is served in the next sitting', reasksOn(composeFeed({ limit: 10, projectId: p3, now: days(1) })), [last]);
    check('...and not on the finished topic\'s own page', reasksOn(composeFeed({ limit: 10, nodeId: done.nodeId, now: days(1) })), []);

    // The last question of a chapter missed: nothing of the lesson is left to keep them apart.
    const p4 = course('Short');
    const short1 = topic(p4, 'Last question', { parts: 1 });
    read(short1, 0);
    const endRow = missed(short1, 0).row;
    const endKey = `fi-${short1.questions[0]}`;
    const page4 = (over) => composeFeed({ limit: 10, projectId: p4, ...over });
    check('missed at the end of a chapter, it does not follow at once', reasksOn(page4({ excludeKeys: new Set([endKey]) })), []);
    check('...with two cards between, only after the chapter\'s end, which makes three', short(page4({ excludeKeys: new Set([endKey, 'a', 'b']) })), ['checkpoint', `reask-${endRow}`]);
    check('...and with three, at once', short(page4({ excludeKeys: new Set([endKey, 'a', 'b', 'c']) })), [`reask-${endRow}`, 'checkpoint']);
    check('nor on a page opened anew within the half hour', [reasksOn(page4({ now: minutes(20) })), reasksOn(page4({ now: minutes(40) }))], [[], [endRow]]);
    check('...and then it stands inside its chapter, before the end', short(page4({ now: days(1) })), [`reask-${endRow}`, 'checkpoint']);

    // Two owed and one card to keep them apart: the second waits.
    const p5 = course('Two owed');
    const two = topic(p5, 'Two misses', { parts: 2 });
    [0, 1].forEach(i => read(two, i));
    const [older] = [0, 1].map(i => missed(two, i).row);
    check('two owed with one card between them: the second waits', short(composeFeed({ limit: 10, projectId: p5, now: days(1) })), [`reask-${older}`, 'checkpoint']);

    // A part with a second question, a saved one: the part is asked out first.
    const p6 = course('Two questions a part');
    const past = topic(p6, 'Finished one', { parts: 1 });
    read(past, 0);
    const pastRow = missed(past, 0).row;
    db.prepare("UPDATE nodes SET status = 'completed' WHERE id = ?").run(past.nodeId);
    const wide = topic(p6, 'Wide', { parts: 3 });
    db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)').run(wide.nodeId, 'bank', JSON.stringify([{ ...mc('One more on part two?', 'yes'), uuid: 'wide-2' }]));
    db.prepare("UPDATE feed_items SET meta = ? WHERE node_id = ? AND kind = 'plan'").run(JSON.stringify({ bankParts: { map: { 'wide-2': 2 } } }), wide.nodeId);
    const wideKinds = composeFeed({ limit: 30, projectId: p6, now: days(1) }).items.slice(0, 7).map(c => (c.source === 'saved' ? 'saved' : c.kind));
    check('it waits for every question of the part before it', [wideKinds, reasksOn(composeFeed({ limit: 30, projectId: p6, now: days(1) }))],
        [['lesson', 'question', 'lesson', 'question', 'saved', 'reask', 'lesson'], [pastRow]]);

    // On the home page one course ends on a part and the next has only a second go.
    db.prepare("UPDATE feed_items SET content = ? WHERE node_id = ? AND kind = 'plan'").run(JSON.stringify({ parts: [{ title: 'one' }, { title: 'not written yet' }] }), open.nodeId);
    const live = db.prepare("SELECT id FROM projects WHERE status IS NOT 'archived' AND id NOT IN (?, ?)").pluck().all(pA, pB);
    const park = db.prepare('UPDATE projects SET status = ? WHERE id = ?');
    const was = new Map(live.map(p => [p, db.prepare('SELECT status FROM projects WHERE id = ?').pluck().get(p)]));
    for (const p of live) park.run('archived', p);
    check('...on the page where that part is, too', short(composeFeed({ limit: 10, now: days(1) })).slice(0, 2), ['lesson', `reask-${closedRow}`]);
    for (const [p, s] of was) park.run(s, p);
}

// ---- 3. evidence ------------------------------------------------------------------
section('evidence counts once');
{
    const pid = course('Evidence');
    const start = 0.4;
    const seeded = (title) => {
        const t = topic(pid, title);
        db.prepare('INSERT INTO node_mastery (node_id, mastery_score, total_attempts, correct_attempts) VALUES (?, ?, 4, 2)').run(t.nodeId, start);
        return t;
    };
    const round = (n) => Math.round(n * 1000) / 1000;

    const r = seeded('Right again');
    const { miss, row } = missed(r);
    const afterMiss = scoreOf(r.nodeId);
    check('the miss lowers the estimate as it always did', round(afterMiss), 0.173);
    const attemptId = randomUUID();
    const first = answer(row, r.nodeId, true, { attemptId, kind: 'reask' });
    check('the second answer is saved', [first.ok, first.duplicate ?? false], [true, false]);
    const [e1, e2, ...rest] = feedEvidence(r.nodeId);
    check('one piece of evidence each, no more', rest.length, 0);
    check('the first miss is untouched', [e1.score, e1.total], [0, 1]);
    check('the second is one ordinary feed answer', [e2?.score, e2?.total, e2?.type, e2?.metadata.source, e2?.metadata.key], [1, 1, 'quiz', 'feed', `fi-${row}`]);
    check('...at a guess floor of a half: the answer was explained cards ago', [e2?.metadata.guess, REASK_GUESS], [0.5, 0.5]);
    check('right lifts it, to less than a first answer would', round(scoreOf(r.nodeId)), 0.347);
    check('the answer row names the miss it answers', JSON.parse(logOf(r.nodeId).at(-1).facets ?? '{}').reaskOf, miss.uuid);
    const settled = scoreOf(r.nodeId);
    check('the same answer sent twice adds nothing', answer(row, r.nodeId, true, { attemptId, kind: 'reask' }).duplicate, true);
    check('...nor a second tab\'s own answer', answer(row, r.nodeId, false, { kind: 'reask' }).duplicate, true);
    check('...in evidence or estimate', [feedEvidence(r.nodeId).length, scoreOf(r.nodeId)], [2, settled]);
    check('...and what the second tab said is kept, as an answer to the same miss', logOf(r.nodeId).slice(2).map(a => [a.verdict, a.evidence_id, JSON.parse(a.facets).reaskOf]), [['wrong', null, miss.uuid]]);
    const facts = checkpointFacts(r.nodeId, getGateConfig());
    check('the chapter\'s own count holds both answers', [facts.feedCorrect, facts.feedTotal], [1, 2]);
    db.prepare("UPDATE answer_log SET item_ref = NULL WHERE node_id = ? AND facets IS NOT NULL").run(r.nodeId);
    const own = db.prepare("SELECT id FROM feed_items WHERE node_id = ? AND kind = 'question' AND status = 'consumed'").all(r.nodeId).map(x => x.id);
    const mark = (status) => own.forEach(x => db.prepare('UPDATE feed_items SET status = ? WHERE id = ?').run(status, x));
    mark('swept');
    check('...and never a second go alone, once the questions are gone', checkpointFacts(r.nodeId, getGateConfig()).feedTotal, 0);
    mark('consumed');
    const results = own.map(x => db.prepare('SELECT result FROM feed_items WHERE id = ?').get(x).result);
    own.forEach(x => db.prepare("UPDATE feed_items SET result = json_set(result, '$.reported', json('true')) WHERE id = ?").run(x));
    check('...nor beside questions that were all reported', checkpointFacts(r.nodeId, getGateConfig()).feedTotal, 0);
    own.forEach((x, i) => db.prepare('UPDATE feed_items SET result = ? WHERE id = ?').run(results[i], x));
    check('an answer row that lost its item still ends the miss', openMisses({ nodeId: r.nodeId }).length, 0);
    check('it is not asked a third time', [openMisses({ nodeId: r.nodeId }).length, reasksOn(composeFeed({ limit: 30, nodeId: r.nodeId, now: days(1) }))], [0, []]);
    db.prepare('DELETE FROM feed_items WHERE id = ?').run(row);
    check('...not even once its row is gone', openMisses({ nodeId: r.nodeId }).length, 0);

    const w = seeded('Wrong again');
    const again = missed(w);
    answer(again.row, w.nodeId, false, { kind: 'reask' });
    check('wrong again lowers it', round(scoreOf(w.nodeId)), 0.136);
    check('...and a second miss is not asked again', openMisses({ nodeId: w.nodeId }).length, 0);

    // The client's word decides nothing: the row does.
    const l = seeded('Mislabelled');
    const lied = missed(l);
    answer(lied.row, l.nodeId, true, { kind: 'question' });
    check('sent as an ordinary question it is still weighed as asked again', [feedEvidence(l.nodeId).at(-1).metadata.guess, JSON.parse(logOf(l.nodeId).at(-1).facets).reaskOf], [0.5, lied.miss.uuid]);
    answer(l.questions[1], l.nodeId, true, { kind: 'reask' });
    check('...and an ordinary one sent as asked again is an ordinary one', [feedEvidence(l.nodeId).at(-1).metadata.guess ?? null, logOf(l.nodeId).at(-1).facets], [null, null]);

    for (const [what, extra] of [['after help', { helped: true }], ['nobody marked', { gradedBy: 'fallback' }]]) {
        const t = seeded(`No evidence ${what}`);
        const m = missed(t);
        const before = scoreOf(t.nodeId);
        answer(m.row, t.nodeId, false, { kind: 'reask', ...extra });
        check(`an answer ${what} is no evidence, and ends it`, [feedEvidence(t.nodeId).length, scoreOf(t.nodeId) === before, openMisses({ nodeId: t.nodeId }).length], [1, true, 0]);
    }

    // Rebuilt from its history, a topic lands on the number it was given live.
    const h = topic(pid, 'Rebuilt');
    const m = missed(h);
    answer(m.row, h.nodeId, true, { kind: 'reask' });
    const live = scoreOf(h.nodeId);
    rescoreNode(h.nodeId);
    check('a rebuild from history gives the same estimate', round(scoreOf(h.nodeId)), round(live));
}

// ---- 4. the writer -----------------------------------------------------------------
section('the writer');
// Labelled by the sentence at the top of this file: [missed, candidate, same point?]
const PAIRS = [
    ['plain', mc('What gas do plants take in for photosynthesis?', 'Carbon dioxide', ['Oxygen', 'Nitrogen', 'Argon']),
        mc('A sealed greenhouse runs short of one gas and its leaves stop making sugar in full light. Which gas ran out?', 'Carbon dioxide', ['Oxygen', 'Nitrogen', 'Helium']), true],
    ['a neighbour', mc('How many semitones are in a perfect fourth?', 'Five', ['Four', 'Six', 'Seven']),
        mc('Two strings are tuned a perfect fifth apart. By how many frets on one string is that?', 'Seven', ['Five', 'Six', 'Eight']), false],
];
{
    setting('ai_enabled', 'true');
    const pid = course('Writing');
    const J = (o) => JSON.stringify(o);
    const ok = (q) => J({ verdict: 'ok', answer: q.correct_answer, reason: 'fine', eliminable: 0, form: false });
    const same = (yes) => J({ first_point: 'one', second_point: yes ? 'one' : 'two', same: yes });
    const clear = () => { for (const k of ['writer', 'verifier', 'judge']) { seen[k].length = 0; replies[k].length = 0; } };
    /** Miss `question` on a fresh topic, queue the replies, write once; what was stored. */
    async function run(title, question, queue) {
        const t = topic(pid, title);
        db.prepare('UPDATE feed_items SET content = ? WHERE id = ?').run(J(question), t.questions[1]);
        answer(t.questions[1], t.nodeId, false, { answer: question.options?.[1] ?? 'something else' });
        clear();
        for (const [k, list] of Object.entries(queue)) replies[k].push(...list);
        const miss = missOf(t.nodeId);
        await writeReask({ nodeId: t.nodeId, title }, miss);
        const row = db.prepare("SELECT id, seq, status, content, meta FROM feed_items WHERE node_id = ? AND kind = 'reask'").get(t.nodeId);
        return { t, miss, row, meta: row ? JSON.parse(row.meta) : null, content: row ? JSON.parse(row.content) : null };
    }

    const [, old, good] = PAIRS[0];
    topic(pid, 'Before it');
    const a = await run('Accepted', old, { writer: [J({ point: 'Plants take in carbon dioxide.', ...good })], verifier: [ok(good)], judge: [same(true)] });
    check('a sound rewording on the same point is stored, ready', [a.row?.status, a.content?.question, a.meta?.missed], ['ready', good.question, a.miss.uuid]);
    check('...marked checked, with its format, its part and the model that wrote it', [a.meta?.verified, a.meta?.questionType, a.meta?.partIndex, a.meta?.model], [true, 'multiple_choice', 2, 'stub-model']);
    check('one call each: writer, checker, judge', [seen.writer.length, seen.verifier.length, seen.judge.length], [1, 1, 1]);
    const w = seen.writer[0]?.user ?? '';
    check('the writer reads the missed question, its answer and what the learner said', [old.question, old.correct_answer, old.options[1]].map(s => w.includes(s)), [true, true, true]);
    check('the writer states the point before it writes, and the card never carries it: it is the answer', [seen.writer[0]?.system.includes('"point"'), 'point' in a.content, seen.verifier[0]?.user.includes('Plants take in')], [true, false, false]);
    check('...and the lesson part it was asked on', w.includes('The lesson of Accepted, part 2.'));
    check('...and never the course around the topic', (seen.writer[0]?.system + w).includes('WHERE THIS TOPIC SITS'), false);
    check('the checker solves it cold: no key, no missed question', [seen.verifier[0]?.user.includes(old.question), seen.verifier[0]?.user.includes(good.question)], [false, true]);
    check('...with the lesson part to check it against', seen.verifier[0]?.user.includes('The lesson of Accepted, part 2.'));
    const j = seen.judge[0]?.user ?? '';
    check('the judge reads both questions with both answers', [old.question, old.correct_answer, good.question].map(s => j.includes(s)), [true, true, true]);
    check('it is served as it was written', reasksOn(composeFeed({ limit: 30, nodeId: a.t.nodeId })), [a.row?.id]);
    check('nothing more to write for it', pendingReask({ nodeId: a.t.nodeId }), null);

    const [, fourth, fifth] = PAIRS[1];
    const n = await run('Neighbour', fourth, { writer: Array(9).fill(J(fifth)), verifier: Array(9).fill(ok(fifth)), judge: Array(9).fill(same(false)) });
    check('a neighbouring point is not served: a marker says nothing good was written', [n.row?.status, n.content, typeof n.meta?.reason], ['skipped', null, 'string']);
    check('...and is not written again', pendingReask({ nodeId: n.t.nodeId }), null);
    check('...nor served', reasksOn(composeFeed({ limit: 30, nodeId: n.t.nodeId })), []);

    const sameText = { ...good, question: 'What gas do plants take in for  photosynthesis ?' };
    const s = await run('Old words', old, { writer: Array(9).fill(J(sameText)) });
    check('the old text again never reaches the checker', [s.row?.status, seen.verifier.length, seen.judge.length], ['skipped', 0, 0]);

    const part1 = mc('Question 1 of Copied?', 'answer 1');
    const c = await run('Copied', old, { writer: Array(9).fill(J(part1)) });
    check('nor another question the topic already asks', [c.row?.status, seen.verifier.length], ['skipped', 0]);

    const second = await run('Second try', old, { writer: [J(sameText), J(good)], verifier: [ok(good)], judge: [same(true)] });
    check('a refused draft is written again, told why', [second.row?.status, seen.writer.length, /REJECTED/.test(seen.writer[1]?.user ?? '')], ['ready', 2, true]);

    const wrongKey = await run('Wrong key', old, { writer: Array(9).fill(J(good)), verifier: Array(9).fill(ok({ correct_answer: 'Oxygen' })) });
    check('a disputed key is not served, and never reaches the judge', [wrongKey.row?.status, seen.judge.length], ['skipped', 0]);

    const easy = await run('Easy', old, { writer: Array(9).fill(J(good)), verifier: Array(9).fill(J({ verdict: 'ok', answer: good.correct_answer, reason: '', eliminable: 3 })), judge: Array(9).fill(same(true)) });
    check('a weak one is dropped, where a first question would be kept', easy.row?.status, 'skipped');

    const broken = await run('Not JSON', old, { writer: Array(9).fill('no question here') });
    check('nothing readable: a marker', broken.row?.status, 'skipped');

    const quiet = await run('Judge silent', old, { writer: Array(9).fill(J(good)), verifier: Array(9).fill(ok(good)) });
    check('no word from the judge is not a yes: nothing stored', quiet.row ?? null, null);
    check('...and it is not asked again at once', pendingReask({ nodeId: quiet.t.nodeId }), null);
    check('...but later', pendingReask({ nodeId: quiet.t.nodeId, now: days(1) })?.miss?.uuid, quiet.miss.uuid);

    // The model away three times, then one try the judge leaves open.
    down = 'writer';
    const away = topic(pid, 'Model away');
    answer(away.questions[0], away.nodeId, false);
    const lost = missOf(away.nodeId);
    let threw = 0;
    for (let i = 0; i < 3; i++) await writeReask({ nodeId: away.nodeId, title: 'Model away' }, lost).catch(() => { threw++; });
    down = null;
    clear();
    replies.writer.push(...Array(9).fill(J(good))); replies.verifier.push(...Array(9).fill(ok(good)));
    await writeReask({ nodeId: away.nodeId, title: 'Model away' }, lost);
    check('a model that was away does not use up the tries', [threw, pendingReask({ nodeId: away.nodeId, now: days(3) })?.miss?.uuid], [3, lost.uuid]);

    // The learner's yes taken back during the step: no wait once it is given again.
    const unasked = topic(pid, 'Yes taken back');
    answer(unasked.questions[0], unasked.nodeId, false);
    const kept = missOf(unasked.nodeId);
    globalThis.__noYes = true;
    const refused = await writeReask({ nodeId: unasked.nodeId, title: 'Yes taken back' }, kept).then(() => null, e => e.modelPermission);
    globalThis.__noYes = false;
    check('a yes taken back leaves the miss to be written at once', [refused, pendingReask({ nodeId: unasked.nodeId })?.miss?.uuid], [true, kept.uuid]);

    const pic = topic(pid, 'With a picture');
    db.prepare('UPDATE feed_items SET content = ? WHERE id = ?').run(J({ ...old, media: [{ kind: 'image', url: 'x' }] }), pic.questions[0]);
    answer(pic.questions[0], pic.nodeId, false);
    check('a question about a picture is left alone', [openMisses({ nodeId: pic.nodeId }).length, pendingReask({ nodeId: pic.nodeId })], [1, null]);
    for (const [title, fence, due] of [['Drawn', 'plot\ny = x^2', false], ['Listing', 'python\nprint(1)', true]]) {
        const d = topic(pid, title);
        db.prepare('UPDATE feed_items SET content = ? WHERE id = ?').run(J({ ...old, question: `What does this show?\n\n\`\`\`${fence}\n\`\`\`` }), d.questions[0]);
        answer(d.questions[0], d.nodeId, false);
        check(due ? '...while a program in the question is text like any other' : '...also one the app draws from the text of the question', !!pendingReask({ nodeId: d.nodeId }), due);
    }

    const coin = { question: 'Plants give off carbon dioxide to build sugar.', type: 'true_false', correct_answer: 'False', explanation: 'They take it in.' };
    const flip = await run('Coin flip', { ...old, type: 'true_false', correct_answer: 'True', options: undefined }, { writer: Array(9).fill(J(coin)), verifier: Array(9).fill(ok(coin)), judge: Array(9).fill(same(true)) });
    check('a true/false written where a choice was asked for is refused before the checker', [flip.row?.status, seen.verifier.length], ['skipped', 0]);

    const built = { question: 'Build the sentence.', type: 'assemble', template: 'Ich ___ gestern nach Hause ___.', correct_answer: J(['bin', 'gegangen']), tokens: ['gegangen', 'habe', 'bin'], explanation: 'Gehen takes sein.' };
    await run('Gaps', built, { writer: [J(good)], verifier: [ok(good)], judge: [same(true)] });
    check('the writer and the judge see where the gaps of a built sentence are, and what fills them',
        [seen.writer[0], seen.judge[0]].map(c => ['Ich ___ gestern nach Hause ___.', 'bin | gegangen'].every(x => c?.user.includes(x))), [true, true]);

    const moved = topic(pid, 'Rescoped');
    answer(moved.questions[0], moved.nodeId, false);
    clear();
    replies.writer.push(J(good)); replies.verifier.push(ok(good)); replies.judge.push(same(true));
    await writeReask({ nodeId: moved.nodeId, title: 'Rescoped' }, missOf(moved.nodeId), undefined, () => true);
    check('a topic changed while it was written: nothing stored', db.prepare("SELECT COUNT(*) c FROM feed_items WHERE node_id = ? AND kind = 'reask'").get(moved.nodeId).c, 0);

    down = 'verifier';
    const offline = await run('Checker away', old, { writer: Array(9).fill(J(good)), judge: Array(9).fill(same(true)) });
    check('no checker: nothing stored, never "practice only"', offline.row ?? null, null);
    for (let i = 0; i < 3; i++) { replies.writer.push(J(good)); await writeReask({ nodeId: offline.t.nodeId, title: 'Checker away' }, offline.miss); }
    check('...however often it was out of reach, it is asked again later', pendingReask({ nodeId: offline.t.nodeId, now: days(3) })?.miss?.uuid, offline.miss.uuid);
    down = null;

    // Formats a second question cannot be written in from another side.
    for (const [type, extra] of [['true_false', { correct_answer: 'True', options: undefined }]]) {
        const q = { ...old, type, ...extra };
        await run(`Format ${type}`, q, { writer: [J(good)], verifier: [ok(good)], judge: [same(true)] });
        check(`a ${type} miss is asked again as multiple choice`, /type must be exactly "multiple_choice"/.test(seen.writer[0]?.system ?? ''));
    }

    // A miss settled while the model wrote.
    const t = topic(pid, 'Overtaken');
    answer(t.questions[0], t.nodeId, false);
    const miss = missOf(t.nodeId);
    clear();
    replies.writer.push(J(good)); replies.verifier.push(ok(good)); replies.judge.push(same(true));
    db.prepare("UPDATE nodes SET status = 'skipped' WHERE id = ?").run(t.nodeId);
    await writeReask({ nodeId: t.nodeId, title: 'Overtaken' }, miss);
    check('a miss no longer open when the text is ready stores nothing', db.prepare("SELECT COUNT(*) c FROM feed_items WHERE node_id = ? AND kind = 'reask'").get(t.nodeId).c, 0);
    db.prepare("UPDATE nodes SET status = 'not_started' WHERE id = ?").run(t.nodeId);

    // A few ahead, not one per miss of a bad evening.
    const p2 = course('Many misses');
    const many = topic(p2, 'Evening');
    [0, 1, 2, 3, 4].forEach(i => answer(many.questions[i], many.nodeId, false));
    let made = 0;
    for (let next; made < 9 && (next = pendingReask({ projectId: p2 })); made++) storeReask(next.miss, { ...REWORDED, question: `${REWORDED.question} ${made}` }, { questionType: 'multiple_choice', verified: true });
    check('three are kept ready per course, no more', made, 3);

    check('same words: spacing, case and numbers do not make a new question', [
        sameWords(mc('What is 5% of 200 euros?', '10'), mc('what is 8% of  300 euros', '24')),
        sameWords(old, good),
        sameWords(mc('光合作用需要什么气体？', '二氧化碳'), mc('光合作用需要什么气体', '二氧化碳')),
    ], [true, false, true]);
}

// ---- 4b. from the answer to the next card, through the real routes -------------------
section('answered over HTTP, written in the background, served');
{
    const J = (o) => JSON.stringify(o);
    const [, old, good] = PAIRS[0];
    db.prepare("UPDATE projects SET status = 'archived'").run();
    const pid = course('Whole way');
    const t = topic(pid, 'Leaves', { parts: 4 });
    db.prepare('UPDATE feed_items SET content = ? WHERE id = ?').run(J(old), t.questions[0]);
    read(t, 0);
    for (const k of ['writer', 'verifier', 'judge']) { seen[k].length = 0; replies[k].length = 0; }
    replies.writer.push(J(good)); replies.verifier.push(J({ verdict: 'ok', answer: good.correct_answer, reason: '', eliminable: 0, form: false })); replies.judge.push(J({ first_point: 'a', second_point: 'a', same: true }));
    const server = createServer(createApp());
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/api/feed`;
    const send = (body) => fetch(`${base}/consume`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: J(body) });
    const missKey = `fi-${t.questions[0]}`;
    await send({ key: missKey, kind: 'question', feedItemId: t.questions[0], nodeId: t.nodeId, attemptId: randomUUID(), result: { correct: false, answer: 'Oxygen' } });
    const rowOf = () => db.prepare("SELECT id, status FROM feed_items WHERE node_id = ? AND kind = 'reask'").get(t.nodeId);
    for (let i = 0; i < 100 && !rowOf(); i++) await new Promise(r => setTimeout(r, 100));
    check('a miss sent in is written again with no one asking', rowOf()?.status, 'ready');
    const page = await (await fetch(`${base}?limit=15&projectId=${pid}&exclude=${missKey}`)).json();
    const card = page.items.find(c => c.kind === 'reask');
    check('...and the next page brings it', [card?.feedItemId, card?.question?.question], [rowOf()?.id, good.question]);
    const refused = await send({ key: card?.key, kind: 'reask', nodeId: t.nodeId, attemptId: randomUUID(), result: { correct: true, answer: good.correct_answer } });
    check('an answer that does not say which row is refused', refused.status, 400);
    const saved = await send({ key: card?.key, kind: 'reask', feedItemId: card?.feedItemId, nodeId: t.nodeId, attemptId: randomUUID(), result: { correct: true, answer: good.correct_answer } });
    check('its answer is saved against it', [saved.status, rowOf()?.status, openMisses({ nodeId: t.nodeId }).length], [200, 'consumed', 0]);

    // An answer kept on the page and sent later (server/answerTime.js).
    const HOUR = 3_600_000;
    const late = (body, hoursAgo) => {
        const sent = Date.now();
        return fetch(`${base}/consume`, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Answer': J({ id: randomUUID(), at: sent - hoursAgo * HOUR, sent }) }, body: J(body) });
    };
    const k = topic(pid, 'Sent later', { parts: 4 });
    const kept = missed(k);
    const keptBody = { key: `reask-${kept.row}`, kind: 'reask', feedItemId: kept.row, nodeId: k.nodeId, attemptId: randomUUID(), result: { correct: true, answer: good.correct_answer } };
    const out = [];
    for (let i = 0; i < 2; i++) { const res = await late(keptBody, 0.001); out.push(res.headers.get('X-Answer-Outcome'), (await res.json()).duplicate ?? false); }
    check('a second go sent later is recorded, once however often it is sent', out, ['recorded', false, 'recorded', true]);
    check('...as evidence of its own weight, for its miss', [feedEvidence(k.nodeId).length, feedEvidence(k.nodeId).at(-1).metadata.guess, JSON.parse(logOf(k.nodeId).at(-1).facets).reaskOf], [2, 0.5, kept.miss.uuid]);

    // Two devices, one card, each answer sent with the time it was given.
    const devices = async (title, ...given) => {
        const d = topic(pid, title, { parts: 4 });
        const q = { key: `fi-${d.questions[0]}`, kind: 'question', feedItemId: d.questions[0], nodeId: d.nodeId };
        for (const [correct, hoursAgo] of given) await late({ ...q, attemptId: randomUUID(), result: { correct, answer: 'x' } }, hoursAgo);
        return d;
    };
    const open = (d) => openMisses({ nodeId: d.nodeId }).length;
    check('a miss from before the right answer, arriving after it, is not asked again', open(await devices('Right first', [true, 1], [false, 3])), 0);
    check('...nor one the other device had answered right by then', open(await devices('Right after', [false, 3], [true, 1])), 0);
    const before = await devices('Right before', [false, 3], [true, 5]);
    check('...while a right answer from before the miss settles nothing, whenever it arrives', open(before), 1);
    db.prepare("UPDATE answer_log SET created_at = (SELECT created_at FROM answer_log WHERE node_id = ? AND verdict = 'wrong') WHERE node_id = ? AND verdict = 'right'").run(before.nodeId, before.nodeId);
    check('...and of two given in the same instant the later row counts', open(before), 0);

    // With every topic finished there are no lessons to count, and the line names
    // the step all the same: an open feed looks for new cards when it changes.
    db.prepare("UPDATE projects SET status = 'archived'").run();
    const done = topic(course('All finished'), 'Finished', { parts: 4 });
    db.prepare('UPDATE feed_items SET content = ? WHERE id = ?').run(J(old), done.questions[0]);
    answer(done.questions[0], done.nodeId, false);
    db.prepare("UPDATE nodes SET status = 'completed' WHERE id = ?").run(done.nodeId);
    replies.writer.push(...Array(9).fill(J(good)));
    const { listTasks } = await import(B + 'tasks.js');
    const lines = new Set();
    const look = setInterval(() => { for (const x of listTasks()) if (x.progress?.message?.includes('Finished')) lines.add(`${x.progress.messageKey}|${x.progress.message}`); }, 2);
    ensureBuffer();
    for (let i = 0; i < 100 && !lines.size; i++) await new Promise(r => setTimeout(r, 50));
    clearInterval(look);
    check('with nothing left to count, the progress line still says which step it is on', [...lines], ['null|Finished — a missed question again']);
    replies.writer.length = 0;
    server.closeAllConnections?.();
    server.close();
}

// ---- 5. everything else that touches the row ------------------------------------------
section('reports, sweeps, the page that holds the cards');
{
    const pid = course('Around');
    const t = topic(pid, 'Reported');
    const { row } = missed(t);
    answer(row, t.nodeId, false, { kind: 'reask' });
    const before = feedEvidence(t.nodeId).length;
    const rep = fileReport({ ref: `fi:${row}`, reason: 'wrong' });
    check('a rewording can be reported like any question: its answer stops counting', [!!rep.report, feedEvidence(t.nodeId).length], [true, before - 1]);
    check('...and it is not asked again', openMisses({ nodeId: t.nodeId }).length, 0);

    const u = topic(pid, 'Reported unread');
    const unread = missed(u).row;
    const r2 = fileReport({ ref: `fi:${unread}`, reason: 'unclear' });
    check('reported before it is answered, it leaves the stream for good', [reasksOn(composeFeed({ limit: 30, nodeId: u.nodeId, now: days(1) })), pendingReask({ nodeId: u.nodeId })], [[], null]);
    undoReport(r2.report.id);
    check('...until that report is undone', reasksOn(composeFeed({ limit: 30, nodeId: u.nodeId, now: days(1) })), [unread]);
    const r3 = fileReport({ ref: `fi:${unread}`, reason: 'unclear' });
    answer(unread, u.nodeId, true, { kind: 'reask' });
    undoReport(r3.report.id);
    check('...also when a page that still showed it answered it in between, which counted for nothing', [reasksOn(composeFeed({ limit: 30, nodeId: u.nodeId, now: days(1) })), feedEvidence(u.nodeId).length], [[unread], 1]);

    const v = topic(pid, 'First one reported');
    const first = missed(v);
    fileReport({ ref: `fi:${v.questions[0]}`, reason: 'wrong' });
    check('the missed question reported as wrong: nothing to ask again', [openMisses({ nodeId: v.nodeId }).length, reasksOn(composeFeed({ limit: 30, nodeId: v.nodeId, now: days(1) })).includes(first.row)], [0, false]);

    // The missed card answered once more, from a tab or a device that still showed it.
    const w = topic(pid, 'Answered twice');
    const again = missed(w);
    answer(w.questions[0], w.nodeId, false);
    check('the missed card answered wrong once more is the same miss: its second go still comes', [openMisses({ nodeId: w.nodeId }).map(m => m.uuid), reasksOn(composeFeed({ limit: 30, nodeId: w.nodeId, now: days(1) }))], [[again.miss.uuid], [again.row]]);
    answer(again.row, w.nodeId, true, { kind: 'reask' });
    answer(w.questions[0], w.nodeId, false);
    check('...and after it, no other', [openMisses({ nodeId: w.nodeId }), pendingReask({ nodeId: w.nodeId }), feedEvidence(w.nodeId).length], [[], null, 2]);
    answer(v.questions[0], v.nodeId, false);
    check('nor does an answer that comes after the question was reported', openMisses({ nodeId: v.nodeId }), []);
    const x = topic(pid, 'Reported, then answered');
    fileReport({ ref: `fi:${x.questions[0]}`, reason: 'wrong' });
    answer(x.questions[0], x.nodeId, false);
    check('...even the first one', [openMisses({ nodeId: x.nodeId }), feedEvidence(x.nodeId).length], [[], 0]);

    // The second go still open in another tab when its miss is settled.
    const tab = (title) => { const n = topic(pid, title); return { n, ...missed(n), before: feedEvidence(n.nodeId).length }; };
    const facts = (n) => checkpointFacts(n.nodeId, getGateConfig()).feedTotal;
    const flagged = tab('Reported behind it');
    fileReport({ ref: `fi:${flagged.n.questions[0]}`, reason: 'wrong' });
    const left0 = [feedEvidence(flagged.n.nodeId).length, facts(flagged.n)];
    answer(flagged.row, flagged.n.nodeId, true, { kind: 'reask' });
    check('its question reported meanwhile: the answer is logged and counts for nothing', [feedEvidence(flagged.n.nodeId).length, facts(flagged.n), logOf(flagged.n.nodeId).length], [...left0, 2]);

    // The same saved question, asked by the check of another topic.
    const lent = tab('Lent');
    const borrower = topic(pid, 'Borrower');
    const quiz = id(db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)').run(lent.n.nodeId, 'bank', JSON.stringify([{ ...mc('Which is lent?', 'this one'), uuid: 'lent-1' }])));
    consumeFeedItem({ key: `savedq-${quiz}-0`, kind: 'question', nodeId: lent.n.nodeId, uuid: 'lent-1', attemptId: randomUUID(), result: { correct: false, answer: 'x' } });
    const ofLent = () => openMisses({ nodeId: lent.n.nodeId }).filter(m => m.itemRef === 'q:lent-1');
    const lentMiss = ofLent()[0];
    const lentRow = storeReask(lentMiss, { ...REWORDED, question: 'Which one was lent out?' }, { questionType: 'multiple_choice', verified: true });

    const { buildPageContext } = await import(B + 'pageContext.js');
    read(lent.n, 0);
    const beside = buildPageContext({ feedItemId: lentRow }).text;
    check('a second go that names no part gives the assistant the parts reached, none ahead', [1, 2, 3, 4, 5].map(i => beside.includes(`The lesson of Lent, part ${i}.`)), [true, false, false, false, false]);

    // Both answers carry one timestamp: a fast machine writes them in the same
    // millisecond, and the clock here must not decide whether that is tested.
    const RealDate = globalThis.Date;
    const moment = RealDate.now();
    globalThis.Date = class StoppedDate extends RealDate {
        constructor(...args) { super(...(args.length ? args : [moment])); }
        static now() { return moment; }
    };
    try {
        logAnswers('mastery_check', randomUUID(), [{ nodeId: borrower.nodeId, itemRef: 'q:lent-1', format: 'multiple_choice', response: 'this one', verdict: 'right' }]);
        check('a saved question answered right in another topic\'s check settles its miss', [!!lentMiss, ofLent().length], [true, 0]);
        const counted = feedEvidence(lent.n.nodeId).length;
        answer(lentRow, lent.n.nodeId, true, { kind: 'reask' });
        check('...and its second go, still open in a tab, counts for nothing, in the same millisecond too', feedEvidence(lent.n.nodeId).length, counted);
    } finally {
        globalThis.Date = RealDate;
    }

    const { heldKeys } = await bundleTs('src/utils/feedPlacement.ts', scratch, { what: 'the held keys', needs: ['heldKeys'] }) ?? {};
    check('the page sends its cards last, so what follows a card can be counted', heldKeys?.([{ key: 'x' }, { key: 'y' }], ['gone']), ['gone', 'x', 'y']);

    // The startup sweeps run when the database opens: a second process opens it.
    const s = topic(pid, 'Swept');
    const [fresh, old] = [missed(s, 0).row, missed(s, 1).row];
    answer(s.questions[2], s.nodeId, true);
    db.prepare("UPDATE feed_items SET created_at = datetime('now', '-40 days') WHERE id = ?").run(old);
    // A minute short of the limit, on the limit's own day: kept, whatever format the stamp is in.
    db.prepare("UPDATE feed_items SET created_at = datetime('now', '-30 days', '+1 minute') WHERE id = ?").run(fresh);
    db.prepare("UPDATE nodes SET status = 'completed' WHERE id = ?").run(s.nodeId);
    const { execFileSync } = await import('node:child_process');
    execFileSync(process.execPath, ['--input-type=module', '-e', `const { default: db } = await import(${JSON.stringify(B + 'database.js')}); db.close();`], { env: process.env, stdio: 'pipe' });
    const left = db.prepare("SELECT id, kind FROM feed_items WHERE node_id = ? AND kind NOT IN ('lesson', 'plan') ORDER BY id").all(s.nodeId);
    check('at startup a finished topic keeps its unasked rewording and its answered questions, and a month-old one goes',
        left, [0, 1, 2].map(i => ({ id: s.questions[i], kind: 'question' })).concat({ id: fresh, kind: 'reask' }));
    const kept = checkpointFacts(s.nodeId, getGateConfig());
    check('...so its checkpoint still counts the right ones', [kept.feedCorrect, kept.feedTotal], [1, 3]);
}

console.log(`\n${pass} passed, ${fail} failed`);
stub.close();
db.close();
rmSync(scratch, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
