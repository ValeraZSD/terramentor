#!/usr/bin/env node
/**
 * tools/answer-time-gates.mjs — an answer sent late is kept once, at the time it was given.
 *
 * Run:  node tools/answer-time-gates.mjs
 *
 * A page without a connection keeps its answers and sends them when the server
 * can be reached again: hours or days later, some of them twice (the reply was
 * lost), some for a question the server has cleared away since, from a clock
 * that may be wrong. Every request is the one the page would have sent, over
 * HTTP against the real app, with the `X-Answer` header (server/answerTime.js).
 *
 *    1  the question was cleared away before its answer arrived
 *    2  which time an answer is given, from two clock readings
 *    3  every row an answer writes is dated then, in its column's own shape
 *    4  the same answer sent twice counts once, for every kind of answer
 *    5  an older answer arriving after newer ones is counted in its place
 *    6  what the reply says became of it
 *    7  the card was answered on another device first
 *    8  the row number belongs to something else now
 *    9  its topic was deleted for good
 *   10  a topic marked done or not done while there was no connection
 *   11  study time counted while there was no connection
 *   12  a photo of written work, marked when it arrives
 *   13  what reads the newest answer reads the newest given, not the last to arrive
 *   14  a request that is not a late answer is unchanged, also one that says it is
 *
 * Scratch library, a stub model on loopback, nothing billed. DB_PATH and
 * VAULT_ROOT are set here, before any server module is imported.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const scratch = mkdtempSync(join(tmpdir(), 'answer-time-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.HOST = '127.0.0.1';
const EMBEDDER = 'https://embedder.example';
process.env.ALLOWED_ORIGINS = EMBEDDER;

// ---- the stub model ------------------------------------------------------------
let modelCalls = 0;
let modelDown = false;
let pageReadable = true;
let beforeReply = null;
const stub = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
        const page = body.includes("You are marking a learner's handwritten work");
        // Anything else the app asks for by itself (its feed being written) is not a mark.
        const account = body.includes("You read a learner's explanation, in their own words");
        if (page || account) modelCalls++;
        else { res.writeHead(400, { 'content-type': 'application/json' }); res.end('{"error":{"message":"stub: not part of this gate"}}'); return; }
        if (beforeReply) { const f = beforeReply; beforeReply = null; await f(); }
        if (modelDown) { res.writeHead(400, { 'content-type': 'application/json' }); res.end('{"error":{"message":"stub: down"}}'); return; }
        const content = page
            ? JSON.stringify({
                transcription: 'Line 1: 3x + 2 = 11. Line 2: 3x = 9. Line 3: x = 3.', readable: pageReadable,
                rubric_results: ['r1', 'r2', 'r3', 'r4'].map(id => ({ id, met: true, comment: 'shown' })), feedback: 'Every step is shown.', next_action: '',
            })
            : JSON.stringify({ verdict: 'weak', reason: `Marking ${modelCalls}.`, question: 'Why does it hold?' });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 20 } }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n--- ${s} ---`);

const B = new URL('../server/', import.meta.url).href;
const { default: db } = await import(B + 'database.js');
const { createApp } = await import(B + 'app.js');
const { LATE_ANSWERS, answerClock, answerIs, answerIsKept, answerMs, givenMs, OLDEST_ANSWER_MS } = await import(B + 'answerTime.js');
const { recordOnce } = await import(B + 'mastery.js');
const { agentMastery } = await import(B + 'agentReads.js');
const { recordClaim } = await import(B + 'claims.js');
const { getEvidenceTrail } = await import(B + 'evidenceTrail.js');
const { softDelete } = await import(B + 'softDelete.js');
const setSetting = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
const settingOf = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null;
const useAI = (on) => setSetting('ai_enabled', on ? 'true' : 'false');
useAI(false);

const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const ZONE = 'Europe/Amsterdam';
const send = async (method, path, body, headers) => {
    const res = await fetch(base + path, { method, headers: { 'x-time-zone': ZONE, ...headers }, body });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: json, text, headers: res.headers, outcome: res.headers.get('x-answer-outcome') };
};
const call = (method, path, body, headers = {}) =>
    send(method, path, body === undefined ? undefined : JSON.stringify(body), { 'content-type': 'application/json', ...headers });

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const isoAgo = (ms) => new Date(Date.now() - ms).toISOString();
const sqlAgo = (ms) => isoAgo(ms).slice(0, 19).replace('T', ' ');
const ISO_SHAPE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const SQL_SHAPE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
/** Milliseconds of a stored time of either shape. */
const msOf = (t) => (t == null ? NaN : Date.parse(SQL_SHAPE.test(t) ? `${t.replace(' ', 'T')}Z` : t));
/** Is this stored time `ago` before now? The suite itself takes seconds. */
const near = (t, ago) => Math.abs(Date.now() - ago - msOf(t)) < 20_000;
/** The header of an answer given `ago` earlier on a clock that is right. */
const late = (ago, { id = randomUUID(), ...more } = {}) => {
    const now = Date.now();
    return { 'x-answer': JSON.stringify({ id, at: now - ago, sent: now, ...more }) };
};
/** The learner's date in the zone the page names, by Intl alone. */
const dateIn = (ms, timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);

// ---- fixtures ------------------------------------------------------------------
const pid = Number(db.prepare("INSERT INTO projects (name) VALUES ('Fixture: late answers')").run().lastInsertRowid);
const topic = (title) => Number(db.prepare('INSERT INTO nodes (project_id, title) VALUES (?, ?)').run(pid, title).lastInsertRowid);
const uuidOf = (table, id) => db.prepare(`SELECT uuid FROM ${table} WHERE id = ?`).get(id)?.uuid;
const mcQ = (i) => ({ uuid: randomUUID(), question: `Q${i}?`, type: 'multiple_choice', options: ['de', 'het', 'een', 'den'], correct_answer: 'de', explanation: 'de' });
let slot = 0;
const feedRow = (nodeId, q = mcQ(0)) => Number(db.prepare("INSERT INTO feed_items (node_id, kind, seq, status, content, meta) VALUES (?, 'question', ?, 'ready', ?, ?)")
    .run(nodeId, slot += 2, JSON.stringify(q), JSON.stringify({ questionType: q.type })).lastInsertRowid);
const lessonRow = (nodeId, partIndex = 1) => Number(db.prepare("INSERT INTO feed_items (node_id, kind, seq, status, content, meta) VALUES (?, 'lesson', ?, 'ready', ?, ?)")
    .run(nodeId, slot += 2, 'A part about the article "de".', JSON.stringify({ partIndex, partTitle: 'Articles' })).lastInsertRowid);
const RUBRIC = ['r1', 'r2', 'r3', 'r4'].map((id, i) => ({ id, point: `step ${i + 1} is shown`, weight: 1 }));
const paperRow = (nodeId) => Number(db.prepare("INSERT INTO feed_items (node_id, kind, seq, status, content, meta) VALUES (?, 'practice', ?, 'ready', ?, '{}')")
    .run(nodeId, slot += 2, JSON.stringify({ mode: 'document', brief: 'Solve 3x + 2 = 11 by hand.', rubric: RUBRIC, reference_solution: '3x = 9, so x = 3.' })).lastInsertRowid);
const bank = (nodeId, n = 5) => {
    const questions = Array.from({ length: n }, (_, i) => mcQ(i));
    const id = Number(db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)').run(nodeId, 'Bank', JSON.stringify(questions)).lastInsertRowid);
    return { id, questions, asked: questions.map((q, index) => ({ quizId: id, index, uuid: q.uuid, stem: q.question, correct: true })) };
};
const count = (table, where, ...args) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...args).n;
const answersOf = (attemptId) => db.prepare('SELECT * FROM answer_log WHERE attempt_id = ? ORDER BY answer_index').all(attemptId);
const evidenceOf = (nodeId) => db.prepare('SELECT * FROM mastery_evidence WHERE node_id = ? ORDER BY id').all(nodeId);
const masteryOf = (nodeId) => db.prepare('SELECT * FROM node_mastery WHERE node_id = ?').get(nodeId);
const answerTo = (id, nodeId, attemptId, correct = true) => ({
    key: `fi-${id}`, kind: 'question', feedItemId: id, nodeId, attemptId,
    result: { correct, answer: correct ? 'de' : 'het', gradedBy: 'local' },
});
/** One feed question answered `ago` earlier; null = answered now, with a connection. */
const answer = (nodeId, ago, correct = true) => {
    const id = feedRow(nodeId);
    const attempt = randomUUID();
    return call('POST', '/api/feed/consume', answerTo(id, nodeId, attempt, correct), ago == null ? {} : late(ago, { id: attempt }))
        .then(res => ({ ...res, id, attempt }));
};
const checkBody = (nodeId, b, attemptId) => ({ nodeId, score: 5, total: 5, asked: b.asked, attemptId, questions: b.questions.map(q => q.question),
    review: b.questions.map(q => ({ question: q, userAnswer: 'de', correct: true })) });

// ============================================================================
section('1. the question was cleared away before its answer arrived');
{
    const n = topic('Finished elsewhere');
    const id = feedRow(n);
    // What the start of the server does to a topic finished on another device (server/database.js).
    db.prepare('DELETE FROM feed_items WHERE id = ?').run(id);
    const res = await call('POST', '/api/feed/consume', answerTo(id, n, 'gone-1'));
    const rows = answersOf('gone-1');
    check('the answer is kept', rows.length === 1, `HTTP ${res.status} ${res.text.slice(0, 120)}; ${rows.length} rows in answer_log`);
    check('…and not called a duplicate: nothing had recorded it before', res.body?.duplicate !== true, res.text.slice(0, 160));
    check('…as practice: whether the question was proof cannot be read any more', evidenceOf(n).length === 0);
    check('…and not under the row number, which can be handed out again', rows[0]?.item_ref == null, String(rows[0]?.item_ref));
    const again = await call('POST', '/api/feed/consume', answerTo(id, n, 'gone-1'));
    check('…once, however often it is sent', answersOf('gone-1').length === 1 && again.body?.duplicate === true, again.text.slice(0, 160));

    db.prepare("DELETE FROM settings WHERE key = 'first_lesson_read_at'").run();
    const l = lessonRow(n);
    db.prepare('DELETE FROM feed_items WHERE id = ?').run(l);
    await call('POST', '/api/feed/consume', { key: `fi-${l}`, kind: 'lesson', feedItemId: l, nodeId: n }, late(2 * DAY));
    check('a lesson read before its row went still counts as the first one read, then', near(settingOf('first_lesson_read_at'), 2 * DAY), String(settingOf('first_lesson_read_at')));
}

// ============================================================================
section('2. which time an answer is given, from two clock readings');
{
    const now = Date.UTC(2026, 11, 22, 12);
    const given = (h) => givenMs(h, now);
    const at = now - 3 * DAY;
    check('a right clock: when it says', given({ at, sent: now, contact: now - 4 * DAY, offset: 0 }) === at);
    for (const [name, wrong] of [['two hours fast', 2 * HOUR], ['a year slow', -365 * DAY], ['ten years fast', 3650 * DAY]]) {
        check(`a clock ${name}, unchanged since: the same`, given({ at: at + wrong, sent: now + wrong, contact: now - 4 * DAY, offset: -wrong }) === at);
    }
    // The clock was put right between the answer and the send, so its two readings do not subtract.
    const slow = -2 * DAY;
    check('a clock put right in between: by its reading at the last contact', given({ at: at + 5 * DAY, sent: now, contact: now - 4 * DAY, offset: -5 * DAY }) === at);
    check('a clock put right before the answer, not since: by the sending', given({ at, sent: now, contact: now - 4 * DAY, offset: 2 * DAY }) === at);
    check('…also when it was set far back', given({ at: at - 400 * DAY, sent: now, contact: now - 4 * DAY, offset: 400 * DAY }) === at);
    check('never after it arrived', given({ at: now + DAY, sent: now }) === now);
    check('never before the last contact', given({ at: now - 9 * DAY, sent: now, contact: now - 4 * DAY, offset: slow }) === now - 4 * DAY);
    check('a contact later than now came from a server clock put right since: not used', given({ at, sent: now, contact: now + 30 * DAY, offset: 33 * DAY }) === at);
    check('never older than the oldest an answer is dated', given({ at: now - 2000 * DAY, sent: now }) === now - OLDEST_ANSWER_MS);
    for (const bad of [{}, { at }, { sent: now }, { at: '5', sent: now }, { at: NaN, sent: now }, { at: null, sent: null }]) {
        check(`an unreadable header dates it now: ${JSON.stringify(bad)}`, given(bad) === now);
    }
}

// ============================================================================
section('3. every row an answer writes is dated then, in its own shape');
{
    const AGO = 3 * DAY + 5 * HOUR;
    const n = topic('Answered on Saturday');
    const a = await answer(n, AGO);
    const [log] = answersOf(a.attempt);
    const [ev] = evidenceOf(n);
    const row = db.prepare('SELECT * FROM feed_items WHERE id = ?').get(a.id);
    check('the answer itself, and it says so', near(log?.created_at, AGO) && ISO_SHAPE.test(log.created_at) && a.outcome === 'recorded', `${log?.created_at} ${a.outcome}`);
    check('…on the learner\'s date then', log?.day === dateIn(Date.now() - AGO, ZONE), log?.day);
    check('its evidence', near(ev?.created_at, AGO) && SQL_SHAPE.test(ev.created_at), ev?.created_at);
    check('the topic\'s newest answer, which fading reads', near(masteryOf(n).last_updated, AGO) && SQL_SHAPE.test(masteryOf(n).last_updated), masteryOf(n).last_updated);
    check('the card', near(row.consumed_at, AGO) && ISO_SHAPE.test(row.consumed_at), row.consumed_at);

    // Midnight: 23:50 and 00:10 in Amsterdam are one UTC date, two of the learner's.
    let edge = Date.now() - 2 * DAY;
    while (dateIn(edge, ZONE) === dateIn(edge + 10 * MIN, ZONE)) edge += 10 * MIN;
    for (const [name, t] of [['before', edge], ['after', edge + 10 * MIN]]) {
        const x = await answer(topic(`Just ${name} midnight`), Date.now() - t);
        check(`an answer just ${name} the learner's midnight is on that date`, answersOf(x.attempt)[0]?.day === dateIn(t, ZONE), String(answersOf(x.attempt)[0]?.day));
    }

    await call('GET', '/api/feed?limit=1');
    const kept = settingOf('time_zone');
    const far = feedRow(topic('Answered in Tokyo'));
    const farAttempt = randomUUID();
    // A moment that is one date in Tokyo and the day before in Amsterdam, whatever the hour now.
    let ago = 30 * HOUR;
    while (dateIn(Date.now() - ago, 'Asia/Tokyo') === dateIn(Date.now() - ago - MIN, ZONE)) ago += HOUR;
    await call('POST', '/api/feed/consume', answerTo(far, db.prepare('SELECT node_id FROM feed_items WHERE id = ?').get(far).node_id, farAttempt),
        { ...late(ago, { id: farAttempt }), 'x-time-zone': 'Asia/Tokyo' });
    check('an answer given in another zone is on the date it was there', answersOf(farAttempt)[0]?.day === dateIn(Date.now() - ago, 'Asia/Tokyo'), answersOf(farAttempt)[0]?.day);
    check('…and does not move the zone the app is in now', kept === ZONE && settingOf('time_zone') === ZONE, `${kept} → ${settingOf('time_zone')}`);

    const c = topic('Checked on Saturday');
    const b = bank(c);
    const attempt = randomUUID();
    const done = await call('POST', `/api/projects/${pid}/mastery/mastery-check`, checkBody(c, b, attempt), late(AGO, { id: attempt }));
    const node = db.prepare('SELECT * FROM nodes WHERE id = ?').get(c);
    check('a passed check completes its topic then', done.body?.passed === true && node.status === 'completed' && near(node.completed_at, AGO) && ISO_SHAPE.test(node.completed_at), `${done.text.slice(0, 120)} ${node.completed_at}`);
    const dated = {
        question_log: ['asked_at', 'node_id = ?', c, ISO_SHAPE],
        quiz_attempts: ['created_at', 'quiz_id = ?', b.id, SQL_SHAPE],
        sitting_reviews: ['created_at', 'evidence_id = ?', evidenceOf(c)[0]?.id, SQL_SHAPE],
        mastery_evidence: ['created_at', 'node_id = ?', c, SQL_SHAPE],
        answer_log: ['created_at', 'node_id = ?', c, ISO_SHAPE],
    };
    for (const [table, [column, where, arg, shape]] of Object.entries(dated)) {
        const times = db.prepare(`SELECT ${column} AS t FROM ${table} WHERE ${where}`).all(arg).map(r => r.t);
        check(`…and its ${table} rows are of then`, times.length > 0 && times.every(t => near(t, AGO) && shape.test(t)), JSON.stringify(times.slice(0, 2)));
    }
    check('…while the edit time stays the server\'s now', near(node.updated_at, 0), node.updated_at);

    // The middleware alone, around a route of this gate's own.
    let route = null;
    const mw = answerClock(() => false);
    const mini = createServer((req, res) => {
        req.get = (h) => req.headers[h.toLowerCase()];
        req.path = req.url;
        mw(req, res, () => route(res));
    });
    await new Promise(r => mini.listen(0, '127.0.0.1', r));
    const through = async (fn) => {
        route = fn;
        const res = await fetch(`http://127.0.0.1:${mini.address().port}/study-time`, { method: 'POST', headers: late(AGO) });
        await res.text();
        return res.headers.get('x-answer-outcome');
    };
    // The moment of the reply on: what a request leaves running is now again.
    const seen = {};
    await through((res) => {
        seen.during = [answerIsKept(), answerMs()];
        res.end('ok');
        setTimeout(() => { seen.after = [answerIsKept(), answerMs()]; }, 20);
    });
    await delay(60);
    check('work the request leaves running after its reply is now', seen.during?.[0] === true && Date.now() - seen.during[1] > AGO - MIN && seen.after?.[0] === false && Date.now() - seen.after[1] < MIN, JSON.stringify(seen));
    check('what is recorded stays recorded, whatever fails after it', await through((res) => { answerIs('recorded'); answerIs('open'); res.statusCode = 500; res.end(); }) === 'recorded');
    check('a write that was rolled back is not recorded', await through((res) => {
        try { db.transaction(() => { recordOnce('feed', 'rolled-back', () => ({ ok: true })); throw new Error('later'); })(); } catch { /* as meant */ }
        res.end();
    }) === 'open' && count('answer_attempts', "attempt_id = 'rolled-back'") === 0);
    for (const status of [401, 403, 408, 429]) {
        check(`a ${status} is not about the answer: open`, await through((res) => { res.statusCode = status; res.end(); }) === 'open');
    }
    mini.closeAllConnections(); await new Promise(r => mini.close(r));
}

// ============================================================================
section('4. the same answer sent twice counts once, for every kind of answer');
{
    useAI(true);
    setSetting('paper_vision', 'never');
    setSetting('mastery_gate_mode', 'off');
    const n = topic('Everything on one topic');
    const b = bank(n);
    const q1 = feedRow(n), l1 = lessonRow(n), l2 = lessonRow(n, 2), pr = paperRow(n), pre = topic('Asked first'), plain = topic('Marked done by hand');
    const deck = topic('Cards');
    const [rated, flagged] = ['Rated', 'Wrong'].map(front => Number(db.prepare("INSERT INTO flashcards (node_id, front, back) VALUES (?, ?, 'Back')").run(deck, front).lastInsertRowid));
    const pq = feedRow(pre);
    const hour = new Date(Date.now() - 2 * DAY).toISOString().slice(0, 13);
    // `body` names no attempt of its own wherever the page's request does not: the header's id does then.
    const kinds = [
        ['a feed question', 'POST', '/api/feed/consume', { key: `fi-${q1}`, kind: 'question', feedItemId: q1, nodeId: n, result: { correct: true, answer: 'de', gradedBy: 'local' } }],
        ['a question from the bank', 'POST', '/api/feed/consume', { key: `savedq-${b.id}-0`, kind: 'question', nodeId: n, uuid: b.questions[0].uuid, result: { correct: true, answer: 'de', gradedBy: 'local' } }],
        ['a lesson read', 'POST', '/api/feed/consume', { key: `fi-${l1}`, kind: 'lesson', feedItemId: l1, nodeId: n }],
        ['a drill', 'POST', `/api/nodes/${n}/mastery/drill`, { score: 2, total: 2, drillKey: 'cards', items: [{ k: 'c1', c: true }, { k: 'c2', c: true }] }],
        ['a mastery check', 'POST', `/api/projects/${pid}/mastery/mastery-check`, { ...checkBody(n, b), attemptId: undefined }],
        ['a widget\'s attempt', 'POST', '/api/answer-log/widget', { nodeId: n, response: { x: 1 } }],
        ['a pre-question', 'POST', `/api/feed/nodes/${pre}/pre-questions`, { outcome: 'answered', items: [{ ref: `fi:${pq}`, correct: true }] }],
        ['study time', 'POST', '/api/study-time', { flushId: 'flush-late-1', entries: [{ nodeId: n, activity: 'reading', hour, ms: 60_000 }] }],
        ['an explanation', 'POST', `/api/feed/lessons/${l2}/explain`, { text: 'It is the article for most words.' }],
        ['work marked by its writer', 'POST', `/api/paper/${pr}/self-grade`, { metCount: 3 }],
        ['a topic marked done', 'PUT', `/api/nodes/${plain}`, { status: 'completed' }],
        ['a card rated', 'PUT', `/api/ai/flashcards/${rated}`, { rating: 3 }],
        ['a card reported', 'POST', '/api/item-reports', { ref: `card:${flagged}`, reason: 'wrong' }],
    ];
    // A photo is sent as a form: section 12.
    const sent = [...kinds.map(([, method, path]) => [method, path]), ['POST', '/api/paper/1/grade']];
    check('every request an answer may be late in is sent twice here', LATE_ANSWERS.every(([method, path]) => sent.some(([m, p]) => m === method && path.test(p.slice(4)))),
        String(LATE_ANSWERS.filter(([method, path]) => !sent.some(([m, p]) => m === method && path.test(p.slice(4))))));
    const TABLES = ['mastery_evidence', 'answer_log', 'quiz_attempts', 'question_log', 'sitting_reviews', 'pre_questions', 'explain_backs', 'paper_attempts', 'review_log', 'item_reports', 'schedule_events'];
    const everything = () => ({
        ...Object.fromEntries(TABLES.map(t => [t, count(t, '1')])),
        minutes: db.prepare('SELECT COALESCE(SUM(active_ms), 0) AS ms FROM study_time').get().ms,
        mastery: JSON.stringify(db.prepare('SELECT node_id, mastery_score, total_attempts, correct_attempts, last_updated FROM node_mastery ORDER BY node_id').all()),
        done: db.prepare('SELECT completed_at FROM nodes WHERE id = ?').get(plain).completed_at,
        read: db.prepare('SELECT consumed_at FROM feed_items WHERE id = ?').get(l1).consumed_at,
    });
    for (const [name, method, path, body] of kinds) {
        const headers = late(2 * DAY);
        const zero = everything();
        const first = await call(method, path, body, headers);
        const one = everything();
        const calls = modelCalls;
        const second = await call(method, path, body, headers);
        const two = everything();
        check(`${name}: recorded, and said so both times`, first.outcome === 'recorded' && second.outcome === 'recorded' && (first.status === 200 || (first.status === 201 && path === '/api/item-reports')) && second.status === 200 && JSON.stringify(zero) !== JSON.stringify(one),
            `${first.status} ${first.outcome} / ${second.status} ${second.outcome} ${first.text.slice(0, 100)}`);
        check('  …once', JSON.stringify(one) === JSON.stringify(two), `${JSON.stringify(one)} → ${JSON.stringify(two)}`);
        if (name === 'an explanation' || name.startsWith('work marked')) {
            const id = (r) => r.body?.id ?? r.body?.attemptId;
            check('  …the second send gets the first one\'s mark, and asks no model', id(first) != null && id(first) === id(second) && modelCalls === calls, `${first.text.slice(0, 140)} / ${second.text.slice(0, 140)}`);
        }
    }
    const dates = {
        'the round of first questions': db.prepare('SELECT created_at AS t FROM pre_questions WHERE node_id = ?').get(pre)?.t,
        'the explanation': db.prepare('SELECT created_at AS t FROM explain_backs WHERE node_id = ?').get(n)?.t,
        'the rating': db.prepare('SELECT reviewed_at AS t FROM review_log WHERE card_id = ?').get(rated)?.t,
        'the report': db.prepare('SELECT created_at AS t FROM item_reports WHERE item_key = ?').get(`card:${flagged}`)?.t,
        'the mark of one\'s own': db.prepare('SELECT created_at AS t FROM paper_attempts WHERE node_id = ?').get(n)?.t,
    };
    for (const [name, t] of Object.entries(dates)) check(`${name} is of then, not of now`, near(t, 2 * DAY) && (name.startsWith('the mark') ? SQL_SHAPE : ISO_SHAPE).test(t), String(t));

    // Both sends in flight at once: the reply to the first was only slow.
    const l3 = lessonRow(n, 3);
    const twice = late(DAY);
    beforeReply = () => delay(120);
    const pair = await Promise.all([1, 2].map(() => call('POST', `/api/feed/lessons/${l3}/explain`, { text: 'One account.' }, twice)));
    check('an explanation sent again while the first is still being marked is stored once', count('explain_backs', "explanation = 'One account.'") === 1 && pair[0].body?.id === pair[1].body?.id, pair.map(p => p.text.slice(0, 90)).join(' / '));

    // What is done with it afterwards does not change that it was recorded.
    const gone = topic('Checked, then deleted');
    const gb = bank(gone);
    const h = late(DAY);
    await call('POST', `/api/projects/${pid}/mastery/mastery-check`, { ...checkBody(gone, gb), attemptId: undefined }, h);
    softDelete('nodes', gone);
    const after = await call('POST', `/api/projects/${pid}/mastery/mastery-check`, { ...checkBody(gone, gb), attemptId: undefined }, h);
    check('a check sent again after its topic was deleted is still recorded', after.outcome === 'recorded' && after.body?.passed === true, `${after.status} ${after.outcome} ${after.text.slice(0, 100)}`);
    for (const [name, ...bodies] of [
        ['a widget\'s attempt', 'POST', (t) => '/api/answer-log/widget', (t) => ({ nodeId: t, response: 1 })],
        ['a round of first questions', 'POST', (t) => `/api/feed/nodes/${t}/pre-questions`, () => ({ outcome: 'skipped', items: [] })],
        ['a drill', 'POST', (t) => `/api/nodes/${t}/mastery/drill`, () => ({ score: 1, total: 1 })],
    ]) {
        const [method, path, body] = bodies;
        const t = topic(`${name}, then deleted`), head = late(DAY);
        await call(method, path(t), body(t), head);
        softDelete('nodes', t);
        const r = await call(method, path(t), body(t), head);
        check(`…${name} the same`, r.status === 200 && r.outcome === 'recorded', `${r.status} ${r.outcome}`);
    }
    const pairs = [
        ['drills', (t) => ['POST', `/api/nodes/${t}/mastery/drill`, { score: 1, total: 1 }]],
        ['explanations', (t) => ['POST', `/api/feed/lessons/${lessonRow(t, slot)}/explain`, { text: 'An account.' }]],
        ['marks of one\'s own', (t) => ['POST', `/api/paper/${paperRow(t)}/self-grade`, { metCount: 1 }]],
        ['rounds of first questions', (t) => ['POST', `/api/feed/nodes/${t}/pre-questions`, { outcome: 'skipped', items: [] }]],
        ['topics marked done', (t) => ['PUT', `/api/nodes/${t}`, { status: 'completed' }]],
    ];
    for (const [name, request] of pairs) {
        const head = late(DAY);
        const one = await call(...request(topic(`One of two ${name}`)), head);
        const two = await call(...request(topic(`The other of two ${name}`)), head);
        check(`one id on two different ${name} is refused, not swallowed`, one.outcome === 'recorded' && two.status === 409 && two.outcome === 'refused', `${one.outcome} / ${two.status} ${two.outcome}`);
    }

    // A topic has one round of first questions; another device's stands.
    const round = topic('Asked first on two devices');
    const other = topic('Asked first about another topic');
    const [cleared, theirs] = [feedRow(round), feedRow(n)];
    db.prepare('DELETE FROM feed_items WHERE id = ?').run(cleared);
    for (const [on, ref] of [[round, cleared], [other, theirs]]) {
        await call('POST', `/api/feed/nodes/${on}/pre-questions`, { outcome: 'answered', items: [{ ref: `fi:${ref}`, correct: true }] }, late(DAY));
    }
    const roundOf = (t) => db.prepare('SELECT asked, correct FROM pre_questions WHERE node_id = ?').get(t);
    const [kept, dropped] = [roundOf(round), roundOf(other)];
    check('a first question cleared away since keeps its answer', kept?.asked === 1 && kept.correct === 1, JSON.stringify(kept ?? null));
    check('…and one of another topic does not count', dropped?.asked === 0 && dropped.correct === 0, JSON.stringify(dropped ?? null));
    const secondRound = await call('POST', `/api/feed/nodes/${round}/pre-questions`, { outcome: 'answered', items: [] }, late(HOUR));
    check('a second round of first questions is not kept, and is not called recorded', secondRound.outcome === 'refused' && count('pre_questions', 'node_id = ?', round) === 1, String(secondRound.outcome));

    // An answer to the marker's question back.
    const talk = lessonRow(n, 7);
    const marked = await call('POST', `/api/feed/lessons/${talk}/explain`, { text: 'A first account.' }, late(DAY));
    const reply = { replyTo: marked.body?.id, text: 'Because it is common.' };
    let inFlight = null;
    beforeReply = async () => { inFlight = await call('POST', `/api/feed/lessons/${talk}/explain`, reply, late(DAY)); };
    const answered = await call('POST', `/api/feed/lessons/${talk}/explain`, reply, late(DAY));
    check('a reply that is being marked already: open', inFlight?.status === 400 && inFlight.outcome === 'open', `${inFlight?.status} ${inFlight?.outcome}`);
    const repeated = await call('POST', `/api/feed/lessons/${talk}/explain`, reply, late(DAY));
    check('…and the same reply afterwards gets that marking', answered.outcome === 'recorded' && repeated.outcome === 'recorded' && repeated.body?.id === answered.body?.id, `${answered.text.slice(0, 80)} / ${repeated.outcome} ${repeated.text.slice(0, 80)}`);
    db.prepare("DELETE FROM settings WHERE key = 'mastery_gate_mode'").run();
    useAI(false);
}

// ============================================================================
section('5. an older answer arriving after newer ones is counted in its place');
{
    const inOrder = topic('In the order given');
    const lateOne = topic('Monday arrives last');
    const steps = [[5 * DAY, false], [3 * DAY, true], [2 * DAY, true], [DAY, true]];
    for (const [ago, ok] of steps) await answer(inOrder, ago, ok);
    for (const [ago, ok] of [...steps.slice(1), steps[0]]) await answer(lateOne, ago, ok);
    const [x, y] = [masteryOf(inOrder), masteryOf(lateOne)];
    check('the estimate is the one the order given makes', Math.abs(x.mastery_score - y.mastery_score) < 1e-9, `${x.mastery_score} / ${y.mastery_score}`);
    check('…and not what it would be with the old answer last', y.mastery_score > 0.5, String(y.mastery_score));
    check('…with every answer counted', y.total_attempts === 4 && y.correct_attempts === 3, JSON.stringify(y));
    check('…and fading still runs from the newest', near(y.last_updated, DAY), y.last_updated);

    const [placedInOrder, placedLate] = [topic('Placed, then in order'), topic('Placed, then Monday last')];
    for (const t of [placedInOrder, placedLate]) db.prepare("INSERT INTO mastery_evidence (node_id, evidence_type, score, total) VALUES (?, 'placement', 1, 2)").run(t);
    for (const [ago, ok] of steps) await answer(placedInOrder, ago, ok);
    for (const [ago, ok] of [...steps.slice(1), steps[0]]) await answer(placedLate, ago, ok);
    check('a placement taken today does not stand in the way of it', Math.abs(masteryOf(placedInOrder).mastery_score - masteryOf(placedLate).mastery_score) < 1e-9, `${masteryOf(placedInOrder).mastery_score} / ${masteryOf(placedLate).mastery_score}`);
    const refit = topic('Estimated with other rates');
    await answer(refit, 3 * DAY);
    db.prepare('UPDATE node_mastery SET mastery_score = 0.8 WHERE node_id = ?').run(refit);
    await answer(refit, DAY);
    check('an answer that is the newest is added to the estimate as it stands', masteryOf(refit).mastery_score > 0.8, String(masteryOf(refit).mastery_score));

    // Where the evidence rows are not the whole story they are not replayed.
    const claimed = topic('An agent claimed on it');
    await answer(claimed, 3 * DAY); await answer(claimed, DAY);
    recordClaim({ nodeId: claimed, correct: false, source: 'mcp' });
    const lowered = masteryOf(claimed).mastery_score;
    await answer(claimed, 5 * DAY, true);
    const both = topic('Two answers and no claim');
    await answer(both, 3 * DAY); await answer(both, DAY); await answer(both, null, true);
    check('a claim that lowered the estimate is not undone by an old answer arriving', masteryOf(claimed).mastery_score < masteryOf(both).mastery_score && lowered < 1, `${lowered} → ${masteryOf(claimed).mastery_score}, ${masteryOf(both).mastery_score} without the claim`);
    const old = topic('Counters from an older version');
    await answer(old, DAY);
    db.prepare('UPDATE node_mastery SET mastery_score = 0.9, total_attempts = 12, correct_attempts = 11 WHERE node_id = ?').run(old);
    await answer(old, 4 * DAY, true);
    check('answers an older version counted without a row are not lost', masteryOf(old).mastery_score > 0.9 && masteryOf(old).total_attempts === 13, JSON.stringify(masteryOf(old)));

    const fresh = topic('Opened today, answered last week');
    db.prepare('INSERT INTO node_mastery (node_id, mastery_score) VALUES (?, 0)').run(fresh);
    await answer(fresh, 6 * DAY);
    check('a first answer dates a topic by itself, not by the day its row was made', near(masteryOf(fresh).last_updated, 6 * DAY), masteryOf(fresh).last_updated);
    const ahead = topic('Dated by a clock that was ahead');
    await answer(ahead, DAY);
    db.prepare("UPDATE node_mastery SET last_updated = datetime('now', '+90 days') WHERE node_id = ?").run(ahead);
    await answer(ahead, HOUR);
    check('a time still to come is replaced, not kept', near(masteryOf(ahead).last_updated, HOUR), masteryOf(ahead).last_updated);
}

// ============================================================================
section('6. what the reply says became of it');
{
    const n = topic('Outcomes');
    const l = lessonRow(n);
    const off = await call('POST', `/api/feed/lessons/${l}/explain`, { text: 'An account.' }, late(HOUR));
    check('no model to mark it: open, to be sent again', off.status === 409 && off.outcome === 'open', `${off.status} ${off.outcome}`);
    useAI(true); modelDown = true;
    const down = await call('POST', `/api/feed/lessons/${l}/explain`, { text: 'An account.' }, late(HOUR));
    check('the model failed: open', down.status >= 500 && down.outcome === 'open' && count('explain_backs', 'node_id = ?', n) === 0, `${down.status} ${down.outcome}`);
    modelDown = false; useAI(false);
    const bad = await call('POST', '/api/feed/consume', { kind: 'nonsense' }, late(HOUR));
    check('not an answer: refused', bad.status === 400 && bad.outcome === 'refused', `${bad.status} ${bad.outcome}`);
    softDelete('nodes', n);
    const gone = await call('POST', `/api/nodes/${n}/mastery/drill`, { score: 1, total: 1 }, late(HOUR));
    check('its topic was deleted: refused', gone.status === 404 && gone.outcome === 'refused', `${gone.status} ${gone.outcome}`);
    const nowhere = await call('POST', '/api/no-such-route', {}, late(HOUR));
    check('a reply that knows nothing of it says nothing', nowhere.status === 404 && nowhere.outcome == null, `${nowhere.status} ${nowhere.outcome}`);
    const broken = await send('POST', '/api/feed/consume', '{"kind":', { 'content-type': 'application/json', ...late(HOUR) });
    check('a body cut short on the way is not refused for good', broken.status === 400 && broken.outcome == null, `${broken.status} ${broken.outcome}`);
    await call('POST', `/api/nodes/${topic('Its id is no id')}/mastery/drill`, { score: 1, total: 1 }, { 'x-answer': JSON.stringify({ id: 'a b', at: Date.now() - DAY, sent: Date.now() }) });
    check('a text that is no id is not stored as one', count('answer_attempts', "attempt_id = 'a b'") === 0);
    for (const [name, raw] of [['not JSON', '{nope'], ['a number', '5'], ['a list', '[1]'], ['far too long', JSON.stringify({ id: 'x'.repeat(5000) })], ['a bad id', JSON.stringify({ id: 'a b', at: Date.now() - DAY, sent: Date.now() })],
        ['times no clock shows', '{"id":"huge","at":1e308,"sent":-1e308,"contact":-1e308,"offset":1e308}']]) {
        const m = topic(`Header: ${name}`);
        const row = feedRow(m);
        const r = await call('POST', '/api/feed/consume', answerTo(row, m, randomUUID()), { 'x-answer': raw });
        check(`a header that is ${name} never costs the answer`, r.outcome === 'recorded' && evidenceOf(m).length === 1, `${r.status} ${r.outcome}`);
    }
}

// ============================================================================
section('7. the card was answered on another device first');
{
    const n = topic('Answered twice, by two people\'s thumbs');
    const id = feedRow(n);
    await call('POST', '/api/feed/consume', answerTo(id, n, 'computer-1', true));
    const before = masteryOf(n);
    const res = await call('POST', '/api/feed/consume', answerTo(id, n, 'phone-1', false), late(2 * DAY, { id: 'phone-1' }));
    const [log] = answersOf('phone-1');
    check('the second answer is kept as given', log?.verdict === 'wrong' && near(log.created_at, 2 * DAY) && res.outcome === 'recorded', `${JSON.stringify(log ?? null)} ${res.outcome}`);
    check('…and one card is one piece of evidence', evidenceOf(n).length === 1 && log?.evidence_id == null && masteryOf(n).mastery_score === before.mastery_score && res.body?.duplicate === true, res.text.slice(0, 120));
    check('…and keeps the result it was answered with', JSON.parse(db.prepare('SELECT result FROM feed_items WHERE id = ?').get(id).result).correct === true);
}

// ============================================================================
section('8. the row number belongs to something else now');
{
    const [mine, other] = [topic('Mine'), topic('Someone else\'s number')];
    const id = feedRow(other);
    const res = await call('POST', '/api/feed/consume', answerTo(id, mine, 'moved-1'), late(DAY, { id: 'moved-1' }));
    const row = db.prepare('SELECT status FROM feed_items WHERE id = ?').get(id);
    check('another topic\'s card is not answered', row.status === 'ready' && evidenceOf(other).length === 0 && evidenceOf(mine).length === 0, row.status);
    check('…and the answer is kept on its own topic, without that card\'s name', answersOf('moved-1')[0]?.node_id === mine && answersOf('moved-1')[0].item_ref == null && res.outcome === 'recorded', JSON.stringify(answersOf('moved-1')[0] ?? null));
    const l = lessonRow(mine);
    await call('POST', '/api/feed/consume', answerTo(l, mine, 'moved-2'), late(DAY, { id: 'moved-2' }));
    check('a lesson that has the number is not read by a question\'s answer', db.prepare('SELECT status FROM feed_items WHERE id = ?').get(l).status === 'ready');

    const q = feedRow(mine);
    const named = (node) => late(DAY, { node });
    const wrong = await call('POST', '/api/feed/consume', answerTo(q, mine, randomUUID()), named([mine, randomUUID()]));
    check('a topic number that is another topic\'s is refused and writes nothing', wrong.status === 409 && wrong.body?.code === 'answer_item_changed' && wrong.outcome === 'refused' && evidenceOf(mine).length === 0, `${wrong.status} ${wrong.text.slice(0, 120)}`);
    const right = await call('POST', '/api/feed/consume', answerTo(q, mine, randomUUID()), named([mine, uuidOf('nodes', mine)]));
    check('…the topic it was given on is not', right.outcome === 'recorded' && evidenceOf(mine).length === 1, `${right.status} ${right.outcome}`);
    const card = Number(db.prepare("INSERT INTO flashcards (node_id, front, back) VALUES (?, 'a', 'b')").run(mine).lastInsertRowid);
    const wrongCard = await call('POST', '/api/answer-log/widget', { nodeId: mine }, late(DAY, { card: [card, randomUUID()] }));
    check('a card number the same', wrongCard.status === 409 && wrongCard.outcome === 'refused', `${wrongCard.status}`);
    // Found by a card's number alone: the topic the page names has to be the card's.
    useAI(true); setSetting('paper_vision', 'never');
    const onMine = () => late(DAY, { node: [mine, uuidOf('nodes', mine)] });
    for (const [name, path, body] of [
        ['a mark of one\'s own', `/api/paper/${paperRow(other)}/self-grade`, { metCount: 4 }],
        ['an explanation', `/api/feed/lessons/${lessonRow(other)}/explain`, { text: 'An account.' }],
    ]) {
        const r = await call('POST', path, body, onMine());
        check(`${name} does not land on another topic's exercise`, r.status === 404 && r.outcome === 'refused' && evidenceOf(other).length === 0 && count('explain_backs', 'node_id = ?', other) === 0, `${r.status} ${r.outcome}`);
    }
    useAI(false);
    softDelete('nodes', other);
    const binnedOther = await call('POST', '/api/feed/consume', answerTo(feedRow(other), other, randomUUID()), late(DAY, { node: [other, randomUUID()] }));
    check('a number a deleted topic has is still that topic\'s', binnedOther.status === 409 && evidenceOf(other).length === 0, `${binnedOther.status}`);
    softDelete('nodes', mine);
    const binned = await call('POST', '/api/feed/consume', answerTo(feedRow(mine), mine, 'binned-1'), late(DAY, { id: 'binned-1', node: [mine, uuidOf('nodes', mine)] }));
    check('a topic in the bin is still itself: its answer comes back with it', binned.outcome === 'recorded' && evidenceOf(mine).length === 2, `${binned.status} ${binned.outcome}`);
}

// ============================================================================
section('9. its topic was deleted for good');
{
    const n = topic('Gone for good');
    const b = bank(n);
    db.prepare('DELETE FROM nodes WHERE id = ?').run(n);
    const res = await call('POST', '/api/feed/consume', { key: `savedq-${b.id}-0`, kind: 'question', nodeId: n, result: { correct: true, answer: 'de', gradedBy: 'local' } }, late(DAY, { id: 'nowhere-1' }));
    check('its answer is kept without it, not lost in an error', res.status === 200 && res.outcome === 'recorded' && answersOf('nowhere-1').length === 1, `${res.status} ${res.outcome} ${res.text.slice(0, 100)}`);
}

// ============================================================================
section('10. a topic marked done or not done while there was no connection');
{
    const put = (n, body, headers) => call('PUT', `/api/nodes/${n}`, body, headers);
    const nodeOf = (n) => db.prepare('SELECT status, completed_at FROM nodes WHERE id = ?').get(n);
    const n = topic('Marked done on the train');
    const h = late(2 * DAY);
    const refusedByGate = await put(n, { status: 'completed' }, h);
    check('the gate still asks for proof', refusedByGate.status === 400 && refusedByGate.body?.mastery_gate === true && refusedByGate.outcome === 'refused', `${refusedByGate.status} ${refusedByGate.outcome}`);
    const done = await put(n, { status: 'completed', override: true }, h);
    check('marked done then', done.outcome === 'recorded' && near(nodeOf(n).completed_at, 2 * DAY) && ISO_SHAPE.test(nodeOf(n).completed_at), nodeOf(n).completed_at);
    const again = await put(n, { status: 'completed' }, h);
    check('sent again, it does not meet the gate a second time', again.status === 200 && again.outcome === 'recorded', `${again.status} ${again.outcome}`);

    const undo = late(DAY);
    await put(n, { status: 'in_progress' }, undo);
    check('taken back later: not done', nodeOf(n).status === 'in_progress' && nodeOf(n).completed_at == null, JSON.stringify(nodeOf(n)));
    await put(n, { status: 'completed', override: true });
    const resent = await put(n, { status: 'in_progress' }, undo);
    check('…and sending that again does not take back what was done since', nodeOf(n).status === 'completed' && resent.outcome === 'recorded', JSON.stringify(nodeOf(n)));
    const older = await put(n, { status: 'skipped' }, late(3 * DAY));
    check('a skip from before the topic was completed does not undo it', nodeOf(n).status === 'completed' && nodeOf(n).completed_at != null && older.outcome === 'recorded', `${JSON.stringify(nodeOf(n))} ${older.outcome}`);
    await put(n, { status: 'in_progress' });
    check('with a connection it is not done at once, as before', nodeOf(n).status === 'in_progress');
}

// ============================================================================
section('11. study time counted while there was no connection');
{
    const n = topic('Read on the train');
    const hourOf = (ms) => new Date(ms).toISOString().slice(0, 13);
    const rows = () => db.prepare('SELECT hour, active_ms FROM study_time WHERE node_id = ? ORDER BY hour').all(n);
    const flush = (flushId, hour, headers) => call('POST', '/api/study-time', { flushId, entries: [{ nodeId: n, activity: 'reading', hour, ms: 5 * MIN }] }, headers);
    const then = Date.now() - 40 * DAY;
    const a = await flush('flush-40-days', hourOf(then), late(40 * DAY));
    check('time from forty days ago is kept', a.body?.written === 1 && rows()[0]?.hour === hourOf(then), `${a.text.slice(0, 120)}`);
    db.prepare('DELETE FROM study_time WHERE node_id = ?').run(n);
    // The page's clock is three hours fast: so are the hours it names.
    const at = Date.now() - 2 * DAY, fast = 3 * HOUR;
    await flush('flush-fast', hourOf(at + fast), { 'x-answer': JSON.stringify({ id: randomUUID(), at: at + fast, sent: Date.now() + fast }) });
    check('hours read off a clock three hours fast are put back', rows().length === 1 && rows()[0].hour === hourOf(at), `${JSON.stringify(rows())}, not ${hourOf(at)}`);
    // Twenty minutes is no other hour.
    db.prepare('DELETE FROM study_time WHERE node_id = ?').run(n);
    await flush('flush-20-min-fast', hourOf(at), { 'x-answer': JSON.stringify({ id: randomUUID(), at: at + 20 * MIN, sent: Date.now() + 20 * MIN }) });
    check('…and off one twenty minutes fast are left', rows().length === 1 && rows()[0].hour === hourOf(at), `${JSON.stringify(rows())}, not ${hourOf(at)}`);
    db.prepare('DELETE FROM study_time WHERE node_id = ?').run(n);
    await flush('flush-half-a-header', hourOf(at), { 'x-answer': JSON.stringify({ id: randomUUID(), at }) });
    check('…and a header with one clock reading moves none', rows().length === 1 && rows()[0].hour === hourOf(at), `${JSON.stringify(rows())}, not ${hourOf(at)}`);
    const tooOld = [1, 2].map(() => () => flush('flush-too-old', hourOf(Date.now() - 70 * DAY), late(70 * DAY)));
    const [old1, old2] = [await tooOld[0](), await tooOld[1]()];
    check('time nothing of which is counted is refused, the second time too', old1.outcome === 'refused' && old2.outcome === 'refused' && old2.body?.duplicate === false, `${old1.outcome} / ${old2.outcome}`);
    const deleted = topic('Read, then deleted'); softDelete('nodes', deleted);
    const partly = await call('POST', '/api/study-time', { flushId: 'flush-partly', entries: [deleted, n].map(nodeId => ({ nodeId, activity: 'reading', hour: hourOf(at), ms: MIN })) }, late(2 * DAY));
    check('…and time some of which is counted is recorded', partly.outcome === 'recorded' && partly.body?.written === 1 && partly.body?.dropped === 1, partly.text.slice(0, 120));
    db.prepare("INSERT INTO study_time_flushes (id, at) VALUES ('flush-remembered', ?)").run(isoAgo(50 * DAY));
    await flush('flush-other', hourOf(at), late(2 * DAY));
    const ms = rows()[0].active_ms;
    const again = await flush('flush-remembered', hourOf(then), late(40 * DAY));
    check('a flush is remembered as long as its hours are taken', again.body?.duplicate === true && again.outcome === 'recorded' && rows()[0].active_ms === ms, again.text.slice(0, 120));
}

// ============================================================================
section('12. a photo of written work, marked when it arrives');
{
    const AGO = 2 * DAY;
    const photo = (row, headers, bytes = 'photo') => {
        const form = new FormData();
        form.append('image', new Blob([Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(bytes.padEnd(200, '.'))])], { type: 'image/jpeg' }), 'page.jpg');
        return send('POST', `/api/paper/${row}/grade`, form, headers);
    };
    const n = topic('Worked on paper');
    useAI(false); setSetting('paper_vision', 'always');
    const row = paperRow(n);
    const h = late(AGO);
    const blind = await photo(row, h);
    check('no model that sees: open', blind.outcome === 'open' && blind.body?.status === 'no_vision', `${blind.outcome} ${blind.text.slice(0, 100)}`);
    useAI(true); modelDown = true;
    const down = await photo(row, h);
    check('a model that failed: open', down.outcome === 'open', `${down.outcome} ${down.text.slice(0, 100)}`);
    modelDown = false;
    const first = await photo(row, h);
    const attempt = db.prepare('SELECT * FROM paper_attempts WHERE node_id = ?').get(n);
    check('marked, and dated when it was done', first.body?.status === 'graded' && first.outcome === 'recorded' && near(attempt?.created_at, AGO) && SQL_SHAPE.test(attempt.created_at), `${first.outcome} ${attempt?.created_at} ${first.text.slice(0, 120)}`);
    check('…with its evidence and its answer', near(evidenceOf(n)[0]?.created_at, AGO) && near(db.prepare("SELECT created_at FROM answer_log WHERE node_id = ? AND surface = 'paper'").get(n)?.created_at, AGO));
    const calls = modelCalls;
    const second = await photo(row, h);
    check('sent again: the same mark, and no model is asked', second.outcome === 'recorded' && second.body?.attemptId === attempt.id && modelCalls === calls && count('paper_attempts', 'node_id = ?', n) === 1, `${second.outcome} ${second.text.slice(0, 100)}`);
    db.prepare('DELETE FROM feed_items WHERE id = ?').run(row);
    const third = await photo(row, h);
    check('…also after the exercise was cleared away', third.outcome === 'recorded' && third.body?.attemptId === attempt.id, `${third.status} ${third.outcome}`);
    const other = paperRow(n);
    await call('POST', `/api/paper/${other}/self-grade`, { metCount: 4 });
    const lost = await photo(other, late(AGO));
    check('an exercise marked elsewhere first: refused, and the learner sees that mark', lost.outcome === 'refused' && lost.body?.duplicate === true, `${lost.outcome} ${lost.text.slice(0, 100)}`);
    const selfLost = await call('POST', `/api/paper/${other}/self-grade`, { metCount: 1 }, late(AGO));
    check('…and a mark of one\'s own the same', selfLost.outcome === 'refused' && count('paper_attempts', 'feed_item_id = ?', other) === 1, String(selfLost.outcome));
    pageReadable = false;
    const blurred = await photo(paperRow(n), late(AGO));
    check('nothing to read on it: refused, though the reply is a 200', blurred.status === 200 && blurred.body?.status === 'unreadable' && blurred.outcome === 'refused', `${blurred.status} ${blurred.outcome}`);
    pageReadable = true;
    const both = paperRow(n);
    const same = late(AGO);
    beforeReply = () => delay(150);
    const pair = await Promise.all([photo(both, same), photo(both, same)]);
    check('sent twice at once: one mark, and both sends say recorded', count('paper_attempts', 'feed_item_id = ?', both) === 1 && pair.every(p => p.outcome === 'recorded'), pair.map(p => `${p.outcome} ${p.text.slice(0, 60)}`).join(' / '));
    // Another answer to the exercise gets there while the model has the photo.
    const race = paperRow(n);
    beforeReply = async () => { await call('POST', `/api/paper/${race}/self-grade`, { metCount: 4 }); };
    const beaten = await photo(race, late(AGO));
    check('marked elsewhere while the model looked: refused, one mark', beaten.outcome === 'refused' && beaten.body?.duplicate === true && count('paper_attempts', 'feed_item_id = ?', race) === 1, `${beaten.outcome} ${beaten.text.slice(0, 80)}`);
    // The first send is marked while the second is being looked at, and that look finds nothing.
    const overlap = paperRow(n), id = late(AGO);
    let firstSend = null;
    beforeReply = async () => { firstSend = await photo(overlap, id); pageReadable = false; };
    const lateLook = await photo(overlap, id);
    pageReadable = true;
    check('sent twice, and only one look could read it: both say recorded', firstSend?.outcome === 'recorded' && lateLook.outcome === 'recorded', `${firstSend?.outcome} / ${lateLook.outcome} ${lateLook.text.slice(0, 80)}`);
    const elsewhere = topic('Another\'s exercise');
    const theirs = await photo(paperRow(elsewhere), late(AGO, { node: [n, uuidOf('nodes', n)] }));
    check('a photo does not land on another topic\'s exercise', theirs.status === 404 && theirs.outcome === 'refused' && evidenceOf(elsewhere).length === 0, `${theirs.status} ${theirs.outcome}`);
    useAI(false); setSetting('paper_vision', 'never');
}

// ============================================================================
section('13. what reads the newest answer reads the newest given, not the last to arrive');
{
    const n = topic('Read back');
    const drill = (score, ago) => call('POST', `/api/nodes/${n}/mastery/drill`, { score, total: 2, drillKey: 'cards' }, late(ago));
    await drill(2, DAY);
    await drill(0, 4 * DAY);
    const scores = await call('GET', `/api/nodes/${n}/drill-scores`);
    check('the last round of a drill', scores.body?.cards?.correct === 2, JSON.stringify(scores.body));
    const trail = getEvidenceTrail(n, { threshold: 0.85, checkPass: 0.8, decayDays: 14 });
    const order = (trail.rows ?? trail.evidence ?? []).map(r => r.score);
    check('the list of what moved a topic', order[0] === 2 && order.at(-1) === 0, JSON.stringify(order));

    const c = topic('Checked twice');
    const b = bank(c);
    const sit = (score, ago) => call('POST', `/api/projects/${pid}/mastery/mastery-check`, {
        ...checkBody(c, b), score, attemptId: undefined,
        review: b.questions.map((q, i) => ({ question: q, userAnswer: i < score ? 'de' : 'het', correct: i < score })),
    }, late(ago));
    await sit(5, DAY);
    await sit(1, 4 * DAY);
    const told = agentMastery(c);
    check('the last check an agent is told of', told?.mastery.lastCheck?.score === 5, JSON.stringify(told?.mastery.lastCheck).slice(0, 200));
    const lines = (told?.text ?? '').split('\n').filter(l => /mastery check: \d\/5/.test(l));
    check('…and the list it is given', lines.length === 2 && lines[0].endsWith('5/5'), JSON.stringify(lines));
}

// ============================================================================
section('14. a request that is not a late answer is unchanged');
{
    const n = topic('Answered with a connection');
    const a = await answer(n, null);
    check('it says nothing about lateness', a.outcome == null, String(a.outcome));
    check('…and is dated now, in the same shapes', near(answersOf(a.attempt)[0].created_at, 0) && ISO_SHAPE.test(answersOf(a.attempt)[0].created_at)
        && near(evidenceOf(n)[0].created_at, 0) && SQL_SHAPE.test(evidenceOf(n)[0].created_at) && SQL_SHAPE.test(masteryOf(n).last_updated));
    const read = await call('GET', '/api/build', undefined, late(DAY));
    const sameAddress = await call('GET', `/api/nodes/${n}`, undefined, late(DAY));
    check('a read carries no outcome, at the address of a late answer either', read.outcome == null && sameAddress.outcome == null, `${read.outcome} / ${sameAddress.status} ${sameAddress.outcome}`);
    check('the server says that it dates late answers', read.body?.answerTimes === 2, read.text);
    // A request that is not in the list could count twice, so it is never told "recorded".
    const q = topic('A quiz with the header');
    const b = bank(q);
    const quiz = await call('POST', `/api/ai/quizzes/${b.id}/attempt`, { score: 5, total: 5, answers: { 0: 'de' }, asked: b.asked }, late(3 * DAY));
    check('any other request with the header is dated now and says nothing of it', quiz.status === 200 && quiz.outcome == null && near(evidenceOf(q)[0]?.created_at, 0) && near(db.prepare('SELECT created_at FROM answer_log WHERE node_id = ?').get(q)?.created_at, 0), `${quiz.status} ${quiz.outcome} ${evidenceOf(q)[0]?.created_at}`);
    const seen = await send('GET', '/api/build', undefined, { origin: EMBEDDER });
    check('a page of another allowed origin may read the outcome', /x-answer-outcome/i.test(seen.headers.get('access-control-expose-headers') || ''), String(seen.headers.get('access-control-expose-headers')));
}

console.log(`\n${pass} passed, ${fail} failed`);
for (const s of [server, stub]) { s.closeAllConnections(); await new Promise(r => s.close(r)); }
try { db.close(); rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the db */ }
process.exitCode = fail ? 1 : 0;
// Timers of the app's own may still be waiting; nothing is left to wait for.
setTimeout(() => process.exit(), 500).unref();
