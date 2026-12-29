// tools/answer-log-gates.mjs — every answer is recorded.
//
// Run:  node tools/answer-log-gates.mjs
//
// WHY. The evidence tables keep scores: a sitting's right and total, a
// topic's estimate. Nothing kept WHAT the learner answered, how far off it
// was or how long it took, so nothing after the fact could tell a slip from a
// misconception or a guess from a recall. `answer_log` (server/answerLog.js)
// holds one row per answer, written in the same transaction as the evidence
// it explains, on every surface that writes evidence.
//
// What this holds:
//   1. the table, its unique key and its sync class;
//   2. the pure parts: verdicts, timing, the per-format measures, the cap;
//   3. every evidence writer in server/ is FOUND in the code (each
//      `updateMasteryFromAttempt` call and each direct `mastery_evidence`
//      insert) and each is driven here once: a writer this gate does not
//      drive, or one whose drive writes no answer row, fails;
//   4. the row and the evidence are one write: a failure on either leaves
//      neither;
//   5. a report voids the item's rows and its Undo clears exactly those, in
//      the report's own transaction;
//   6. no row holds a secret or a path of the library;
//   7. a widget's `attempt` is a practice row and never evidence;
//   8. the client: the answer clock counts visible time only.
//
// Scratch library, stub model on loopback (paper marking), DB_PATH and
// VAULT_ROOT set here before any server module is imported.

import { mkdtempSync, rmSync, readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, dirname } from 'node:path';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'answer-log-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.HOST = '127.0.0.1';

// Two secrets the server holds while every surface is driven: the model key
// from the environment and one written through server/secrets.js.
const ENV_SECRET = `sk-gate-env-${randomUUID().replace(/-/g, '')}`;
const STORED_SECRET = `sk-gate-stored-${randomUUID().replace(/-/g, '')}`;

// ---- the stub model (paper marking only) ---------------------------------------
const stub = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
        if (!body.includes("You are marking a learner's handwritten work")) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end('{"error":{"message":"stub: not part of this gate"}}');
            return;
        }
        const content = JSON.stringify({
            transcription: 'Line 1: 3x + 2 = 11. Line 2: 3x = 9. Line 3: x = 3.',
            readable: true,
            rubric_results: [{ id: 'r1', met: true, comment: 'shown' }, { id: 'r2', met: false, comment: 'missing' }],
            feedback: 'One step is missing.',
            next_action: 'Check by substitution.',
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 20 } }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = ENV_SECRET;

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
/** JSON.parse that gives undefined for a missing or broken value, so a missing row fails its check instead of the run. */
const jp = (s) => { try { return JSON.parse(s); } catch { return undefined; } };
const section = (s) => console.log(`\n--- ${s} ---`);
const finish = async () => {
    console.log(`\n${pass} passed, ${fail} failed`);
    await new Promise(r => stub.close(r));
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the db */ }
    process.exit(fail ? 1 : 0);
};

const root = fileURLToPath(new URL('..', import.meta.url));
const B = new URL('../server/', import.meta.url).href;
const { default: db } = await import(B + 'database.js');
const log = await import(B + 'answerLog.js').catch((e) => { check('server/answerLog.js loads', false, e.message); return null; });
const measures = await import(B + 'answerMeasures.js').catch((e) => { check('server/answerMeasures.js loads', false, e.message); return null; });
if (!log || !measures) await finish();

db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('ai_enabled', 'true')").run();
const { setSecret } = await import(B + 'secrets.js');
setSecret('ai_openai_api_key', STORED_SECRET);
const { studyToday } = await import(B + 'studyDay.js');

// ============================================================================
section('1. the table');
{
    const cols = db.prepare('PRAGMA table_info(answer_log)').all().map(c => c.name);
    const want = ['id', 'uuid', 'surface', 'attempt_id', 'answer_index', 'node_id', 'item_ref', 'knobs', 'format', 'response', 'truncated',
        'verdict', 'measures', 'latency_ms', 'shown_ms', 'confidence', 'help', 'instrument_id', 'facets', 'evidence_id', 'voided_at', 'day', 'created_at'];
    const missing = want.filter(c => !cols.includes(c));
    check('answer_log has every column the design names, plus help and day', missing.length === 0, `missing: ${missing.join(', ')}`);
    const unique = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = 'answer_log'").all().map(r => r.sql || '').join('\n');
    check('surface, attempt_id and answer_index are unique together', /UNIQUE\s*\(\s*surface\s*,\s*attempt_id\s*,\s*answer_index\s*\)/i.test(unique), unique.slice(0, 400));
    check('evidence_id and instrument_id are plain columns (no foreign key)',
        !db.prepare('PRAGMA foreign_key_list(answer_log)').all().some(f => ['evidence_id', 'instrument_id'].includes(f.from)));
    const { SYNC_TABLES } = await import(B + 'syncTables.js');
    const spec = SYNC_TABLES?.get?.('answer_log') ?? (Array.isArray(SYNC_TABLES) ? null : SYNC_TABLES?.answer_log);
    check('answer_log is history, synced by uuid, named from its topic and its evidence row', spec?.class === 'history' && spec?.uuid === true
        && JSON.stringify(spec?.derive?.parents) === JSON.stringify([['node_id', 'nodes'], ['evidence_id', 'mastery_evidence']]), JSON.stringify(spec));
    const n = Number(db.prepare("INSERT INTO projects (name) VALUES ('Uuid probe')").run().lastInsertRowid);
    const t = Number(db.prepare('INSERT INTO nodes (project_id, title) VALUES (?, ?)').run(n, 'Uuid probe').lastInsertRowid);
    log.logAnswers('claim', 'uuid-probe', [{ nodeId: t, verdict: 'right' }]);
    const row = db.prepare("SELECT uuid, created_at, day FROM answer_log WHERE attempt_id = 'uuid-probe'").get();
    check('a new row gets a uuid', typeof row?.uuid === 'string' && row.uuid.length >= 32, JSON.stringify(row));
    check('created_at is ISO (NOW_ISO), the day is the learner\'s (studyToday)',
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(row?.created_at || '') && row?.day === studyToday(), JSON.stringify(row));
    db.prepare("DELETE FROM answer_log WHERE attempt_id = 'uuid-probe'").run();
}

// ============================================================================
section('2. verdicts, timing, measures, the cap');
{
    const v = log.verdictOf;
    check('verdicts: right, partly, wrong, unsure, not marked',
        v({ correct: true }) === 'right' && v({ correct: false, partial: true }) === 'partly' && v({ correct: false }) === 'wrong'
        && v({ correct: false, unsure: true }) === 'unsure' && v({ notMarked: true }) === 'not_marked' && v({}) === 'not_marked');
    const t = log.readTiming;
    check('timing: whole milliseconds kept', JSON.stringify(t({ latencyMs: 1200.6, shownMs: 3000 })) === JSON.stringify({ latencyMs: 1201, shownMs: 3000 }), JSON.stringify(t({ latencyMs: 1200.6, shownMs: 3000 })));
    check('timing: negative, NaN, text, a day or more are dropped',
        JSON.stringify(t({ latencyMs: -1, shownMs: 'x' })) === '{}' && JSON.stringify(t({ latencyMs: NaN, shownMs: 86_400_000 })) === '{}' && JSON.stringify(t(null)) === '{}',
        JSON.stringify([t({ latencyMs: -1, shownMs: 'x' }), t({ latencyMs: NaN, shownMs: 86_400_000 }), t(null)]));
    check('timing: time to answer never exceeds time on screen', JSON.stringify(t({ latencyMs: 5000, shownMs: 3000 })) === JSON.stringify({ latencyMs: 3000, shownMs: 3000 }));

    const m = measures.measureAnswer;
    const mc = { type: 'multiple_choice', options: ['het', 'de', 'een', 'den'], correct_answer: 'de' };
    check('multiple choice: which option was chosen, and the key\'s', JSON.stringify(m(mc, 'een')) === JSON.stringify({ chose: 2, key: 1 }), JSON.stringify(m(mc, 'een')));
    check('multiple choice: an answer that is no option is -1', m(mc, 'zzz').chose === -1);
    check('true/false: the side chosen', m({ type: 'true_false', correct_answer: 'True' }, 'False').chose === 'false');
    const num = m({ type: 'numeric', correct_answer: '9.81', tolerance: 0.01 }, '9.5');
    check('numeric: signed error and relative error', Math.abs(num.error - (-0.31)) < 1e-9 && Math.abs(num.relError - (-0.31 / 9.81)) < 1e-6 && m({ type: 'numeric', correct_answer: '3×10⁸' }, '3×10⁸').error === 0, JSON.stringify(num));
    check('numeric: an unreadable number says so', m({ type: 'numeric', correct_answer: '4' }, 'four').parsed === false);
    const seq = m({ type: 'sequence', items: ['c', 'a', 'b', 'd'], correct_answer: JSON.stringify(['a', 'b', 'c', 'd']) }, JSON.stringify(['b', 'a', 'c', 'd']));
    check('sequence: swap distance (one neighbour swap = 1 of 6)', seq.swaps === 1 && seq.maxSwaps === 6 && seq.inPlace === 2, JSON.stringify(seq));
    const asm = m({ type: 'assemble', template: '___ ___ ___', correct_answer: JSON.stringify(['ik', 'ben', 'hier']) }, JSON.stringify(['ik', 'hier', 'ben']));
    check('assemble: parts right of parts', asm.partsRight === 1 && asm.parts === 3, JSON.stringify(asm));
    check('typed formats: the answer\'s length', m({ type: 'short_answer', correct_answer: 'x' }, 'hello').chars === 5);
    check('an unknown format measures nothing', JSON.stringify(m({ type: 'nope' }, 'x')) === '{}' && JSON.stringify(m(null, 'x')) === '{}');

    const n = Number(db.prepare("INSERT INTO projects (name) VALUES ('Cap')").run().lastInsertRowid);
    const tp = Number(db.prepare('INSERT INTO nodes (project_id, title) VALUES (?, ?)').run(n, 'Cap').lastInsertRowid);
    log.logAnswers('claim', 'cap-1', [{ nodeId: tp, verdict: 'wrong', response: 'x'.repeat(40_000) }]);
    const big = db.prepare("SELECT length(response) AS len, truncated FROM answer_log WHERE attempt_id = 'cap-1'").get();
    check('a response over 32 KB is cut to fit and flagged', big?.len <= 32 * 1024 && big?.truncated === 1, JSON.stringify(big));
    log.logAnswers('claim', 'cap-2', [{ nodeId: tp, verdict: 'wrong', response: 'short' }]);
    check('a short one is whole and not flagged', db.prepare("SELECT truncated FROM answer_log WHERE attempt_id = 'cap-2'").get()?.truncated === 0);
    let threw = false;
    try { log.logAnswers('nowhere', 'x', [{ nodeId: tp, verdict: 'right' }]); } catch { threw = true; }
    check('an unknown surface is refused', threw);
    threw = false;
    try { log.logAnswers('claim', 'x2', [{ nodeId: tp, verdict: 'great' }]); } catch { threw = true; }
    check('an unknown verdict is refused', threw);
    log.logAnswers('claim', 'path-1', [{ nodeId: tp, verdict: 'right', response: `see ${join(process.env.VAULT_ROOT, 'media', 'a.jpg')}` }]);
    const scrubbed = db.prepare("SELECT response FROM answer_log WHERE attempt_id = 'path-1'").get()?.response || '';
    check('a library path inside a response is never stored', !scrubbed.includes(scratch) && scrubbed.includes('see'), scrubbed);
    db.prepare("DELETE FROM answer_log WHERE attempt_id IN ('cap-1', 'cap-2', 'path-1')").run();
}

// ============================================================================
// Fixtures
const pid = Number(db.prepare(`INSERT INTO projects (name) VALUES ('Fixture: answers')`).run().lastInsertRowid);
const topic = (title, projectId = pid) => Number(db.prepare('INSERT INTO nodes (project_id, title) VALUES (?, ?)').run(projectId, title).lastInsertRowid);
const mcQ = (i) => ({ uuid: randomUUID(), question: `Q${i}?`, type: 'multiple_choice', options: ['de', 'het', 'een', 'den'], correct_answer: 'de', explanation: 'de' });
const bankFor = (nodeId, n) => {
    const qs = Array.from({ length: n }, (_, i) => mcQ(i));
    const id = Number(db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)').run(nodeId, 'Bank', JSON.stringify(qs)).lastInsertRowid);
    return { id, qs };
};
const feedRow = (nodeId, q = mcQ(0)) => Number(db.prepare("INSERT INTO feed_items (node_id, kind, seq, status, content, meta) VALUES (?, 'question', ?, 'ready', ?, ?)")
    .run(nodeId, Math.floor(Math.random() * 1e6), JSON.stringify(q), JSON.stringify({ questionType: q.type })).lastInsertRowid);
const rowsOf = (surface, attemptId) => db.prepare('SELECT * FROM answer_log WHERE surface = ? AND attempt_id = ? ORDER BY answer_index').all(surface, attemptId);
const lastEvidence = (nodeId) => db.prepare('SELECT id FROM mastery_evidence WHERE node_id = ? ORDER BY id DESC LIMIT 1').get(nodeId)?.id ?? null;
const evidenceCount = (nodeId) => db.prepare('SELECT COUNT(*) AS c FROM mastery_evidence WHERE node_id = ?').get(nodeId).c;
const allRows = () => db.prepare('SELECT COUNT(*) AS c FROM answer_log').get().c;

const { createApp } = await import(B + 'app.js');
const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: json, text };
};

// Which writer each drive below covers: `file#function` as the scan names it.
const driven = new Set();

// ============================================================================
section('3a. feed');
const { consumeFeedItem } = await import(B + 'feed.js');
let feedTopic, feedItem, feedQ;
{
    feedTopic = topic('Feed');
    feedQ = mcQ(0);
    feedItem = feedRow(feedTopic, feedQ);
    const event = { key: `fi-${feedItem}`, kind: 'question', feedItemId: feedItem, nodeId: feedTopic,
        result: { correct: false, answer: 'het', gradedBy: 'local' }, attemptId: 'feed-1', timing: { latencyMs: 4200, shownMs: 5100 } };
    consumeFeedItem(event);
    const rows = rowsOf('feed', 'feed-1');
    const r = rows[0];
    check('one feed answer is one row', rows.length === 1, `${rows.length} rows`);
    check('…named by the ref its flag sends (fi:<id>), on its topic', r?.item_ref === `fi:${feedItem}` && r?.node_id === feedTopic, JSON.stringify(r));
    check('…with the format, the response, the verdict and the measures', r?.format === 'multiple_choice' && JSON.parse(r?.response) === 'het'
        && r?.verdict === 'wrong' && JSON.parse(r?.measures).chose === 1, JSON.stringify(r));
    check('…with the client\'s timing', r?.latency_ms === 4200 && r?.shown_ms === 5100, JSON.stringify(r));
    check('…and the evidence row it explains', r?.evidence_id === lastEvidence(feedTopic) && r?.evidence_id != null, `${r?.evidence_id} vs ${lastEvidence(feedTopic)}`);
    consumeFeedItem(event);
    check('a replayed attempt writes no second row', rowsOf('feed', 'feed-1').length === 1);

    const bank = bankFor(feedTopic, 3);
    consumeFeedItem({ key: `savedq-${bank.id}-1`, kind: 'question', nodeId: feedTopic, uuid: bank.qs[1].uuid,
        result: { correct: true, answer: 'de', gradedBy: 'local', helped: true }, attemptId: 'feed-2' });
    const h = rowsOf('feed', 'feed-2')[0];
    check('a bank question answered after Explain: a row named q:<uuid>, help 1, no evidence', h?.item_ref === `q:${bank.qs[1].uuid}` && h?.help === 1 && h?.evidence_id == null && h?.verdict === 'right', JSON.stringify(h));
    const unmarked = feedRow(feedTopic, { ...mcQ(5), type: 'short_answer', correct_answer: 'x' });
    consumeFeedItem({ key: `fi-${unmarked}`, kind: 'question', feedItemId: unmarked, nodeId: feedTopic,
        result: { correct: false, answer: 'y', gradedBy: 'fallback' }, attemptId: 'feed-3' });
    const u = rowsOf('feed', 'feed-3')[0];
    check('an answer no checker judged: a row marked not_marked, no evidence', u?.verdict === 'not_marked' && u?.evidence_id == null, JSON.stringify(u));
    consumeFeedItem({ key: 'lesson-1', kind: 'lesson', nodeId: feedTopic, attemptId: 'feed-4' });
    check('reading a lesson writes no answer row', rowsOf('feed', 'feed-4').length === 0);

    // The body as the card sends it (QuestionCard): half right and not marked
    // reach the row, and the evidence still reads `correct` alone.
    const half = feedRow(feedTopic, { ...mcQ(6), type: 'short_answer', correct_answer: 'oxygen and carbon dioxide' });
    consumeFeedItem({ key: `fi-${half}`, kind: 'question', feedItemId: half, nodeId: feedTopic,
        result: { correct: false, answer: 'oxygen', gradedBy: 'ai', partial: true }, attemptId: 'feed-5' });
    check('a half-right feed answer is a row marked partly', rowsOf('feed', 'feed-5')[0]?.verdict === 'partly', JSON.stringify(rowsOf('feed', 'feed-5')[0]));
    const unsure = feedRow(feedTopic, { ...mcQ(7), type: 'short_answer', correct_answer: 'gas' });
    consumeFeedItem({ key: `fi-${unsure}`, kind: 'question', feedItemId: unsure, nodeId: feedTopic,
        result: { correct: false, answer: 'vapour', gradedBy: 'ai', unsure: true }, attemptId: 'feed-6' });
    check('a feed answer the checker would not judge is a row marked unsure', rowsOf('feed', 'feed-6')[0]?.verdict === 'unsure', JSON.stringify(rowsOf('feed', 'feed-6')[0]));
    const card = readFileSync(join(root, 'src/components/feed/QuestionCard.tsx'), 'utf8');
    const sentAt = card.indexOf('const sent = (result: GradedAnswer)');
    const sent = sentAt < 0 ? '' : card.slice(sentAt, sentAt + 400);
    check('the feed card sends partial and unsure in its result', /partial: true/.test(sent) && /unsure: true/.test(sent)
        && /result: sent\(result\)/.test(card), sent.slice(0, 300));

    // A topic deleted while its question was on screen: the answer is kept
    // without it, and the write it rides in does not fail.
    const gone = 9_000_000;
    let goneErr = null;
    try {
        consumeFeedItem({ key: `savedq-${gone}-0`, kind: 'question', nodeId: gone,
            result: { correct: true, answer: 'de', gradedBy: 'local', helped: true }, attemptId: 'feed-7' });
    } catch (e) { goneErr = e; }
    const g = rowsOf('feed', 'feed-7')[0];
    check('an answer on a deleted topic does not fail its write', goneErr == null, goneErr?.message);
    check('…and its row is kept with no topic', g && g.node_id == null, JSON.stringify(g));
    driven.add('feed.js#applyConsume');
}

// ============================================================================
section('3b. practice quiz sitting');
{
    const n = topic('Quiz');
    const bank = bankFor(n, 5);
    const body = {
        answers: { 0: 'de', 2: 'een' }, score: 1, total: 2, attemptId: 'quiz-1',
        asked: [{ index: 0, uuid: bank.qs[0].uuid, correct: true }, { index: 2, uuid: bank.qs[2].uuid, correct: false }],
    };
    const res = await call('POST', `/api/ai/quizzes/${bank.id}/attempt`, body);
    const rows = rowsOf('quiz', 'quiz-1');
    check('the sitting is recorded (200)', res.status === 200, res.text.slice(0, 200));
    check('two answers, two rows, in the order asked', rows.length === 2 && rows[0].answer_index === 0 && rows[1].answer_index === 1, JSON.stringify(rows.map(r => r.answer_index)));
    check('…each named q:<uuid> with its response and verdict',
        rows[0]?.item_ref === `q:${bank.qs[0].uuid}` && jp(rows[0].response) === 'de' && rows[0].verdict === 'right'
        && rows[1]?.item_ref === `q:${bank.qs[2].uuid}` && jp(rows[1].response) === 'een' && rows[1].verdict === 'wrong', JSON.stringify(rows));
    check('…and both point at the sitting\'s evidence row', rows.every(r => r.evidence_id === lastEvidence(n)), JSON.stringify(rows.map(r => r.evidence_id)));
    await call('POST', `/api/ai/quizzes/${bank.id}/attempt`, body);
    check('the same sitting again writes nothing more', rowsOf('quiz', 'quiz-1').length === 2);

    // A question named by a uuid the bank no longer holds is not the one now
    // at its position, and was not counted: no ref, no evidence.
    await call('POST', `/api/ai/quizzes/${bank.id}/attempt`, {
        answers: { 1: 'de', 3: 'de' }, score: 2, total: 2, attemptId: 'quiz-2',
        asked: [{ index: 1, uuid: bank.qs[1].uuid, correct: true }, { index: 3, uuid: randomUUID(), correct: true }],
    });
    const q2 = rowsOf('quiz', 'quiz-2');
    check('a question gone from the bank is not named after its position\'s question', q2[1] && q2[1].item_ref == null && q2[1].evidence_id == null, JSON.stringify(q2[1]));
    check('…while the counted one keeps its ref and evidence', q2[0]?.item_ref === `q:${bank.qs[1].uuid}` && q2[0]?.evidence_id === lastEvidence(n), JSON.stringify(q2[0]));
    driven.add('routes/quizzes.js#writeQuizAttempt');
}

// ============================================================================
section('3c. mastery check');
const { recordMasteryCheck } = await import(B + 'masteryCheck.js');
let checkTopic, checkBank;
{
    checkTopic = topic('Check');
    checkBank = bankFor(checkTopic, 6);
    const asked = [0, 1, 2, 3].map(index => ({ quizId: checkBank.id, index, uuid: checkBank.qs[index].uuid, correct: index !== 3 }));
    const review = [0, 1, 2, 3].map(i => ({ question: checkBank.qs[i], answer: i === 3 ? 'het' : 'de', correct: i !== 3, timing: { latencyMs: 1000 + i, shownMs: 2000 + i } }));
    const unscored = [{ question: checkBank.qs[4], answer: 'de', correct: true, reason: 'helped', timing: { latencyMs: 900, shownMs: 950 } }];
    recordMasteryCheck({ nodeId: checkTopic, score: 3, total: 4, questions: checkBank.qs.slice(0, 4), asked, attemptId: 'check-1', review, unscored });
    const rows = rowsOf('mastery_check', 'check-1');
    check('four answered and one helped: five rows', rows.length === 5, `${rows.length}`);
    check('the four point at the check\'s evidence, with their timing',
        rows.slice(0, 4).every((r, i) => r.evidence_id === lastEvidence(checkTopic) && r.latency_ms === 1000 + i && r.shown_ms === 2000 + i), JSON.stringify(rows.slice(0, 4)));
    check('the wrong one says which option', rows[3]?.verdict === 'wrong' && jp(rows[3].measures).chose === 1, JSON.stringify(rows[3]));
    check('the helped one is help 1 and no evidence', rows[4]?.help === 1 && rows[4]?.evidence_id == null && rows[4]?.item_ref === `q:${checkBank.qs[4].uuid}`, JSON.stringify(rows[4]));
    recordMasteryCheck({ nodeId: checkTopic, score: 3, total: 4, questions: [], asked, attemptId: 'check-1', review, unscored });
    check('the same check again writes nothing more', rowsOf('mastery_check', 'check-1').length === 5);
    driven.add('masteryCheck.js#recordMasteryCheck');
}

// ============================================================================
section('3d. drill round');
let drillTopic;
let drillCards = [];
{
    drillTopic = topic('Drill');
    // A round of the topic's own cards: its items are named c<card id>, which a report resolves.
    const card = (front, back) => Number(db.prepare('INSERT INTO flashcards (node_id, front, back) VALUES (?, ?, ?)').run(drillTopic, front, back).lastInsertRowid);
    drillCards = [card('4', 'vier'), card('7', 'zeven')];
    const body = { score: 1, total: 2, drillKey: 'cards', attemptId: 'drill-1',
        items: [{ k: `c${drillCards[0]}`, c: true }, { k: `c${drillCards[1]}`, c: false }],
        responses: ['vier', 'zes'], timings: [{ latencyMs: 800, shownMs: 900 }, { latencyMs: 1500, shownMs: 1600 }] };
    const res = await call('POST', `/api/nodes/${drillTopic}/mastery/drill`, body);
    const rows = rowsOf('drill', 'drill-1');
    check('the round is recorded (200)', res.status === 200, res.text.slice(0, 200));
    check('two items, two rows named drill:<topic>:<drill>:<item>', rows.length === 2
        && rows[0].item_ref === `drill:${drillTopic}:cards:c${drillCards[0]}` && rows[1].item_ref === `drill:${drillTopic}:cards:c${drillCards[1]}`, JSON.stringify(rows.map(r => r.item_ref)));
    check('…with responses, verdicts and timing', rows[0]?.response === JSON.stringify('vier') && rows[0].verdict === 'right' && rows[1].verdict === 'wrong'
        && rows[1].latency_ms === 1500 && rows.every(r => r.evidence_id === lastEvidence(drillTopic)), JSON.stringify(rows));
    driven.add('routes/mastery.js#POST /api/nodes/:nodeId/mastery/drill');
}

// ============================================================================
section('3e. mocks: from the course, and a past paper');
const mock = await import(B + 'mockExams.js');
{
    const cp = Number(db.prepare("INSERT INTO projects (name) VALUES ('Mock course')").run().lastInsertRowid);
    const n = topic('Mock topic', cp);
    const bank = bankFor(n, 4);
    db.prepare("UPDATE nodes SET status = 'in_progress' WHERE id = ?").run(n); // a mock draws from topics studied
    const drawn = mock.drawCourseMock(cp, { size: 3, minutes: null, now: 0 });
    const sid = drawn?.sitting?.id;
    const qs = sid ? mock.sittingDetail(sid, { now: 0 }).course.questions : [];
    check('fixture: a course mock of three questions', qs.length === 3, JSON.stringify(drawn).slice(0, 200));
    if (qs.length === 3) {
        mock.saveAnswer(sid, { partId: qs[0].partId, answer: 'de', attemptId: 'm-a1', timing: { latencyMs: 3000, shownMs: 4000 }, now: 1000 });
        mock.saveAnswer(sid, { partId: qs[1].partId, answer: 'het', attemptId: 'm-a2', timing: { latencyMs: 2000, shownMs: 2500 }, now: 2000 });
        check('a saved answer is a draft, not a row yet', db.prepare("SELECT COUNT(*) c FROM answer_log WHERE surface = 'mock'").get().c === 0);
        mock.finishSitting(sid, { now: 5000, attemptId: 'm-fin' });
        const uuid = db.prepare('SELECT uuid FROM mock_sittings WHERE id = ?').get(sid).uuid;
        const rows = rowsOf('mock', `sitting:${uuid}`);
        check('finished: one row per answered question (the unanswered one writes none)', rows.length === 2, `${rows.length}`);
        check('…named q:<uuid>, final answer, verdict, timing as saved', rows[0]?.item_ref === qs[0].ref && jp(rows[0].response) === 'de'
            && rows[0].verdict === 'right' && rows[0].latency_ms === 3000 && rows[1]?.verdict === 'wrong' && rows[1].shown_ms === 2500, JSON.stringify(rows));
        check('…and point at their topic\'s mock evidence', rows.every(r => r.evidence_id === lastEvidence(n) && r.evidence_id != null), JSON.stringify(rows.map(r => r.evidence_id)));
        mock.finishSitting(sid, { now: 6000, attemptId: 'm-fin' });
        check('finishing again writes nothing more', rowsOf('mock', `sitting:${uuid}`).length === 2);
    }
    driven.add('mockExams.js#finishCourse');

    const pp = Number(db.prepare("INSERT INTO projects (name) VALUES ('Mock paper')").run().lastInsertRowid);
    const a = topic('Algebra', pp);
    const p = mock.createPaper(pp, { title: 'Paper', minutes: 60, gradeMin: 1, gradeMax: 10, passGrade: 5.5,
        parts: [{ question: '1', part: 'a', points: 10, nodeId: a }, { question: '1', part: 'b', points: 4, nodeId: a }, { question: '2', part: '', points: 5, nodeId: null }] });
    const s = mock.startSitting(p.id, { now: 0 });
    mock.stopWriting(s.id, { now: 60_000 });
    mock.setPartScore(s.id, p.parts[0].id, 6);
    mock.setPartScore(s.id, p.parts[1].id, 1);
    mock.finishSitting(s.id, { now: 120_000 });
    const suuid = db.prepare('SELECT uuid FROM mock_sittings WHERE id = ?').get(s.id).uuid;
    const prow = rowsOf('mock', `sitting:${suuid}`);
    check('a past paper: one row per marked part, format points', prow.length === 2 && prow.every(r => r.format === 'points'), JSON.stringify(prow));
    check('…right at half the points or more (the evidence\'s own rule), the points kept as measures',
        prow[0]?.verdict === 'right' && prow[1]?.verdict === 'wrong' && JSON.parse(prow[0].measures).earned === 6 && JSON.parse(prow[0].measures).points === 10, JSON.stringify(prow));
    check('…on the evidence row of their topic', prow.every(r => r.evidence_id === lastEvidence(a)));
    driven.add('mockExams.js#finishSitting');
}

// ============================================================================
section('3f. claim from an agent host');
{
    const { recordClaim } = await import(B + 'claims.js');
    const n = topic('Claim');
    recordClaim({ nodeId: n, correct: true, questionType: 'multiple_choice', attemptId: 'claim-1' });
    const rows = rowsOf('claim', 'claim-1');
    check('a claim is one row: its format, right, no response, no evidence', rows.length === 1 && rows[0].format === 'multiple_choice'
        && rows[0].verdict === 'right' && rows[0].response == null && rows[0].evidence_id == null, JSON.stringify(rows));
    recordClaim({ nodeId: n, correct: true, questionType: 'multiple_choice', attemptId: 'claim-1' });
    check('the same claim again writes nothing more', rowsOf('claim', 'claim-1').length === 1);
}

// ============================================================================
section('3g. photo practice');
let photoUuid, photoTopic;
{
    const { mediaStorage } = await import(B + 'vaultStorage.js');
    const sp = Number(db.prepare("INSERT INTO projects (name) VALUES ('Sight')").run().lastInsertRowid);
    const insNode = db.prepare('INSERT INTO nodes (project_id, parent_id, title, position) VALUES (?, NULL, ?, ?)');
    const insPhoto = db.prepare(`INSERT INTO node_photos (uuid, node_id, position, subject, search, shows, status, hash, width, height,
        file_title, author, licence, licence_url, source_url, checked_by, generated_by)
        VALUES (?, ?, 0, ?, ?, 'shows', 'found', ?, 1600, 1000, 'File:x.jpg', 'A', 'CC BY-SA 4.0', 'https://creativecommons.org/licenses/by-sa/4.0', 'https://commons.wikimedia.org/wiki/File:x.jpg', ?, ?)`);
    const insMedia = db.prepare(`INSERT OR IGNORE INTO media_files (project_id, hash, filename, mime, kind, size, description, described_by)
        VALUES (?, ?, ?, 'image/jpeg', 'image', ?, 'photo', 'author')`);
    const PROV = JSON.stringify({ provider: 'openai', model: 'stub-model' });
    const uuids = [];
    for (const [i, title] of ['Ming temples', 'Qing temples', 'Song temples'].entries()) {
        const t = Number(insNode.run(sp, title, i).lastInsertRowid);
        const buf = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`JFIF stub ${title} `.repeat(20))]);
        const { hash, size } = mediaStorage.put(buf);
        insMedia.run(sp, hash, `${i}.jpg`, size);
        const u = randomUUID();
        insPhoto.run(u, t, title, title, hash, PROV, PROV);
        uuids.push({ u, t, title });
    }
    const { answerPhoto, drawRound } = await import(B + 'photoPractice.js');
    const round = drawRound(sp);
    const first = round?.items?.[0] ?? null;
    const target = uuids.find(x => x.u === first?.photo) ?? uuids[0];
    photoUuid = target.u; photoTopic = target.t;
    // A wrong pick: another kind the round offered.
    const picked = (first?.options || []).find(o => o.title !== target.title)?.key ?? 'none offered';
    try {
        answerPhoto(sp, { photo: target.u, picked, attemptId: 'sight-1', timing: { latencyMs: 2100, shownMs: 2300 } });
    } catch (e) { check('fixture: the photo answer is accepted', false, e.message); }
    const rows = rowsOf('sight', 'sight-1');
    check('a photo answer is one row named photo:<uuid>', rows.length === 1 && rows[0].item_ref === `photo:${target.u}` && rows[0].node_id === target.t, JSON.stringify(rows));
    check('…multiple choice, the pick as its response, the offered count measured, timing',
        rows[0]?.format === 'multiple_choice' && typeof jp(rows[0].response) === 'string' && jp(rows[0].measures).offered >= 2 && rows[0].latency_ms === 2100, JSON.stringify(rows[0]));
    check('…on its evidence row', rows[0]?.evidence_id === lastEvidence(target.t) && rows[0]?.evidence_id != null);
    driven.add('photoPractice.js#answerPhoto');
}

// ============================================================================
section('3h. paper: a vision mark and a self mark');
{
    const { recordSelfGrade, gradePaperAttempt } = await import(B + 'paper.js');
    // A vision model the app trusts: the stub, marked as one (as tools/paper-trust-gates.mjs does).
    for (const [k, v] of [['ai_enabled', 'true'], ['paper_vision', 'always']]) {
        db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
    }
    const n = topic('Paper');
    const exercise = { mode: 'document', brief: 'Solve 3x + 2 = 11.', materials: '',
        rubric: [{ id: 'r1', point: 'moves the constant', weight: 1 }, { id: 'r2', point: 'divides', weight: 2 }],
        reference_solution: 'x = 3' };
    const self = recordSelfGrade({ nodeId: n, exercise, metCount: 1, timing: { latencyMs: 60_000, shownMs: 90_000 } });
    const sUuid = db.prepare('SELECT uuid FROM paper_attempts WHERE id = ?').get(self.attemptId)?.uuid;
    const srows = rowsOf('paper', `paper:${sUuid}`);
    check('a self mark is one row: format paper, the points met as response, partly right', srows.length === 1 && srows[0].format === 'paper'
        && JSON.parse(srows[0].response).met === 1 && srows[0].verdict === 'partly' && JSON.parse(srows[0].measures).partsRight === 1, JSON.stringify(srows));
    check('…on its evidence row, with timing', srows[0]?.evidence_id === lastEvidence(n) && srows[0]?.shown_ms === 90_000, JSON.stringify(srows[0]));
    const graded = await gradePaperAttempt({ nodeId: n, exercise, imageBuffer: Buffer.from('a photographed page'), timing: { latencyMs: 120_000, shownMs: 150_000 } });
    check('fixture: the stub marked the page', graded.status === 'graded', JSON.stringify(graded).slice(0, 200));
    const vUuid = db.prepare('SELECT uuid FROM paper_attempts WHERE id = ?').get(graded.attemptId)?.uuid;
    const vrows = rowsOf('paper', `paper:${vUuid}`);
    check('a vision mark is one row: the transcription and the image hash, never the photo', vrows.length === 1
        && /3x = 9/.test(JSON.parse(vrows[0].response).transcription) && /^[0-9a-f]{16,}$/.test(JSON.parse(vrows[0].response).imageHash || ''), JSON.stringify(vrows));
    check('…parts right of parts from the rubric, on its evidence row', JSON.parse(vrows[0]?.measures || '{}').partsRight === 1
        && JSON.parse(vrows[0].measures).parts === 2 && vrows[0].evidence_id === lastEvidence(n), JSON.stringify(vrows[0]));
    driven.add('paper.js#recordSelfGrade');
    driven.add('paper.js#gradePaperAttempt');
}

// ============================================================================
section('3i. placement');
let probeRef, probeTopic;
{
    const pl = await import(B + 'placement.js');
    const cp = Number(db.prepare("INSERT INTO projects (name) VALUES ('Placement')").run().lastInsertRowid);
    probeTopic = topic('Placement topic', cp);
    const probe = pl.createProbe(cp);
    const q = { ...mcQ(0), node_id: probeTopic };
    pl.setProbeQuestions(probe.id, [q]);
    await pl.answerProbeQuestion(probe.id, 0, 'het', { timing: { latencyMs: 7000, shownMs: 7100 } });
    const rows = rowsOf('placement', `probe:${probe.id}:0`);
    probeRef = `probe:${probe.id}:0`;
    check('a probe answer is one row named probe:<id>:<index>', rows.length === 1 && rows[0].item_ref === probeRef && rows[0].node_id === probeTopic, JSON.stringify(rows));
    check('…with the response, the verdict, the measures and timing', jp(rows[0]?.response) === 'het' && rows[0].verdict === 'wrong'
        && jp(rows[0].measures).chose === 1 && rows[0].latency_ms === 7000, JSON.stringify(rows[0]));
    check('…on its placement evidence row', rows[0]?.evidence_id === lastEvidence(probeTopic) && rows[0]?.evidence_id != null);
    driven.add('placement.js#recordPlacementEvidence');
}

// ============================================================================
section('3j. every evidence writer in server/ is driven above');
{
    const files = [];
    const walk = (dir) => {
        for (const f of readdirSync(dir)) {
            const p = join(dir, f);
            if (statSync(p).isDirectory()) walk(p);
            else if (f.endsWith('.js')) files.push(p);
        }
    };
    walk(join(root, 'server'));
    // Not answers: the writer itself, the card batches (cards keep review_log),
    // and Undo putting back a row a report took out.
    const EXEMPT = new Set(['mastery.js#applyAttempt', 'cardEvidence.js#foldCardEvidence', 'itemReports.js#restoreEvidence']);
    const found = new Set();
    for (const file of files) {
        const lines = readFileSync(file, 'utf8').split('\n');
        const rel = relative(join(root, 'server'), file).replace(/\\/g, '/');
        lines.forEach((line, i) => {
            const writes = (/updateMasteryFromAttempt\(/.test(line) && !/function updateMasteryFromAttempt|^import|^\s*\*|^\s*\/\//.test(line))
                || /INSERT INTO mastery_evidence/.test(line);
            if (!writes) return;
            let name = '?';
            for (let j = i; j >= 0; j--) {
                const l = lines[j];
                let m;
                if ((m = /^(?:export\s+)?(?:async\s+)?function\s+(\w+)/.exec(l))) { name = m[1]; break; }
                if ((m = /^(?:export\s+)?const\s+(\w+)\s*=/.exec(l))) { name = m[1]; break; }
                if ((m = /^app\.(post|put|patch)\('([^']+)'/.exec(l))) { name = `${m[1].toUpperCase()} ${m[2]}`; break; }
            }
            found.add(`${rel}#${name}`);
        });
    }
    const exemptSeen = [...found].filter(k => EXEMPT.has(k) || /^cardEvidence\.js#/.test(k));
    const writers = [...found].filter(k => !exemptSeen.includes(k));
    const undriven = writers.filter(k => !driven.has(k));
    check('the scan finds the writers (at least the ten driven here)', writers.length >= 10, writers.join(', '));
    check('every evidence writer is driven by this gate', undriven.length === 0, `not driven: ${undriven.join(', ')}`);
    const stale = [...driven].filter(k => !found.has(k));
    check('every drive names a writer that still exists', stale.length === 0, `gone: ${stale.join(', ')}`);

    const surfaces = new Set();
    for (const file of files) for (const m of readFileSync(file, 'utf8').matchAll(/recordOnce\('(\w+)'/g)) surfaces.add(m[1]);
    // Written once, and no answer of this log: a card rating's record is review_log (cards keep
    // it; the agent's check is a mastery_check), a report's is item_reports, an explanation's is
    // explain_backs and a round of first questions is pre_questions (none is evidence), and a topic
    // marked done answers nothing.
    const OWN_RECORD = ['agent_review', 'card_rating', 'explain', 'item_report', 'pre_questions', 'status'];
    const unknown = [...surfaces].filter(s => !OWN_RECORD.includes(s) && !log.ANSWER_SURFACES.includes(s));
    check('every recordOnce surface is an answer_log surface, or keeps its own record', unknown.length === 0, unknown.join(', '));
    check('the retired score-only route is gone', !readFileSync(join(root, 'server/routes/mastery.js'), 'utf8').includes("'/api/nodes/:nodeId/mastery/quiz'"));
}

// ============================================================================
section('4. the row and the evidence are one write');
{
    const failOn = (name, when) => db.exec(`CREATE TEMP TRIGGER ${name} ${when} BEGIN SELECT RAISE(ABORT, 'injected write failure'); END`);
    const unfail = (name) => db.exec(`DROP TRIGGER IF EXISTS ${name}`);
    const n = topic('Fault');
    const item = feedRow(n);
    failOn('fail_answer', 'BEFORE INSERT ON answer_log');
    let threw = '';
    try { consumeFeedItem({ key: `fi-${item}`, kind: 'question', feedItemId: item, nodeId: n, result: { correct: true, answer: 'de' }, attemptId: 'fault-1' }); }
    catch (e) { threw = e.message; }
    unfail('fail_answer');
    check('a failed answer row fails the feed answer…', /injected/.test(threw), threw || 'no error');
    check('…and leaves no evidence and the card still ready', evidenceCount(n) === 0
        && db.prepare('SELECT status FROM feed_items WHERE id = ?').get(item).status === 'ready');
    failOn('fail_answer', 'BEFORE INSERT ON answer_log');
    const res = await call('POST', `/api/nodes/${n}/mastery/drill`, { score: 1, total: 1, attemptId: 'fault-2', items: [{ k: 'i0000cccc', c: true }], drillKey: 'fabcdef01' });
    unfail('fail_answer');
    check('a drill round whose row fails is refused and writes no evidence', res.status === 500 && evidenceCount(n) === 0, `${res.status} evidence ${evidenceCount(n)}`);
    failOn('fail_evidence', 'BEFORE INSERT ON mastery_evidence');
    const before = allRows();
    try { recordMasteryCheck({ nodeId: n, score: 4, total: 4, questions: [], asked: [], attemptId: 'fault-3', review: [] }); } catch { /* expected */ }
    try { consumeFeedItem({ key: `fi-${item}`, kind: 'question', feedItemId: item, nodeId: n, result: { correct: true, answer: 'de' }, attemptId: 'fault-4' }); } catch { /* expected */ }
    unfail('fail_evidence');
    check('a failed evidence write leaves no answer row', allRows() === before, `${allRows() - before} rows written`);
}

// ============================================================================
section('5. a report voids the item\'s rows; Undo clears exactly those');
{
    const { fileReport, undoReport } = await import(B + 'itemReports.js');
    const voided = (ref) => db.prepare('SELECT COUNT(*) AS c FROM answer_log WHERE item_ref = ? AND voided_at IS NOT NULL').get(ref).c;
    const live = (ref) => db.prepare('SELECT COUNT(*) AS c FROM answer_log WHERE item_ref = ? AND voided_at IS NULL').get(ref).c;

    const qref = `q:${checkBank.qs[3].uuid}`;
    check('fixture: the check\'s wrong answer has a row', live(qref) === 1);
    const r1 = fileReport({ ref: qref, reason: 'wrong', surface: 'mastery_check' });
    check('reporting a bank question voids its rows', voided(qref) === 1 && live(qref) === 0, `voided ${voided(qref)} live ${live(qref)}`);
    const stored = JSON.parse(db.prepare('SELECT undo FROM item_reports WHERE id = ?').get(r1.report.id).undo);
    check('…and the report keeps the ids it voided in its undo', Array.isArray(stored.answers) && stored.answers.length === 1, JSON.stringify(stored.answers));
    const otherBefore = db.prepare('SELECT COUNT(*) AS c FROM answer_log WHERE voided_at IS NOT NULL').get().c;
    undoReport(r1.report.id);
    check('Undo clears them', voided(qref) === 0 && live(qref) === 1);
    check('…and only them', db.prepare('SELECT COUNT(*) AS c FROM answer_log WHERE voided_at IS NOT NULL').get().c === otherBefore - 1);

    const fref = `fi:${feedItem}`;
    const r2 = fileReport({ ref: fref, reason: 'wrong', surface: 'feed' });
    check('reporting a feed row voids its row', voided(fref) === 1);
    undoReport(r2.report.id);
    check('…Undo brings it back', voided(fref) === 0);

    const r3 = fileReport({ ref: probeRef, reason: 'wrong', surface: 'placement' });
    check('reporting a probe question voids its row', voided(probeRef) === 1);
    undoReport(r3.report.id);
    check('…Undo brings it back', voided(probeRef) === 0);

    const dref = `drill:${drillTopic}:cards:c${drillCards[1]}`;
    const keptRef = `drill:${drillTopic}:cards:c${drillCards[0]}`;
    const r4 = fileReport({ ref: dref, reason: 'wrong', surface: 'drill' });
    check('reporting a drill item voids its row and not its neighbour\'s', voided(dref) === 1 && voided(keptRef) === 0);
    undoReport(r4.report.id);
    check('…Undo brings it back', voided(dref) === 0);
    const r4b = fileReport({ ref: `card:${drillCards[0]}`, reason: 'wrong', surface: 'review' });
    check('reporting a card voids its answers in a round of cards', voided(keptRef) === 1 && voided(dref) === 0);
    undoReport(r4b.report.id);
    check('…Undo brings them back', voided(keptRef) === 0);

    const pref = `photo:${photoUuid}`;
    const r5 = fileReport({ ref: pref, reason: 'wrong', surface: 'sight' });
    check('reporting a photo voids its row', voided(pref) === 1, JSON.stringify(r5.report?.kind));
    undoReport(r5.report.id);
    check('…Undo brings it back', voided(pref) === 0);

    // Voided and cleared inside the report's own transaction: a failure later in
    // it leaves the rows as they were.
    db.exec("CREATE TEMP TRIGGER fail_report BEFORE INSERT ON item_reports BEGIN SELECT RAISE(ABORT, 'injected write failure'); END");
    try { fileReport({ ref: qref, reason: 'wrong', surface: 'mastery_check' }); } catch { /* expected */ }
    db.exec('DROP TRIGGER IF EXISTS fail_report');
    check('a report that fails to save voids nothing', voided(qref) === 0);
    const src = readFileSync(join(root, 'server/itemReports.js'), 'utf8');
    check('voidAnswers and unvoidAnswers are called only inside the report and undo transactions',
        (src.match(/\bvoidAnswers\(/g) || []).length === 1 && (src.match(/unvoidAnswers\(/g) || []).length === 1
        && /const reportTx = db\.transaction[\s\S]*?voidAnswers\([\s\S]*?\n\}\);/.test(src)
        && /const undoTx = db\.transaction[\s\S]*?unvoidAnswers\([\s\S]*?\n\}\);/.test(src));
}

// ============================================================================
section('7. a widget attempt is practice, never evidence');
{
    const n = topic('Widget');
    const ev = evidenceCount(n);
    const ok = await call('POST', '/api/answer-log/widget', { nodeId: n, attemptId: 'w-1', response: { angle: 42 }, measures: { error: -3, correct: true }, timing: { latencyMs: 9000, shownMs: 12000 }, build: 'abc123def4567890' });
    const rows = rowsOf('widget', 'w-1');
    check('accepted (200), one row', ok.status === 200 && rows.length === 1, `${ok.status} ${ok.text.slice(0, 120)}`);
    check('…not marked by the harness, the widget\'s own measures kept, no evidence', rows[0]?.verdict === 'not_marked'
        && jp(rows[0].measures).error === -3 && rows[0].evidence_id == null && evidenceCount(n) === ev, JSON.stringify(rows[0]));
    const again = await call('POST', '/api/answer-log/widget', { nodeId: n, attemptId: 'w-1', response: { angle: 1 } });
    check('the same attempt id again writes nothing', again.status === 200 && rowsOf('widget', 'w-1').length === 1);
    const bad = await call('POST', '/api/answer-log/widget', { nodeId: n, attemptId: 'bad id!', response: 1 });
    check('a malformed attempt id is refused', bad.status === 400);
    const gone = await call('POST', '/api/answer-log/widget', { nodeId: 999999, attemptId: 'w-2', response: 1 });
    check('a topic that is not there is refused', gone.status === 404);
    const huge = await call('POST', '/api/answer-log/widget', { nodeId: n, attemptId: 'w-3', measures: { blob: 'x'.repeat(10_000) } });
    check('measures over their cap are refused', huge.status === 400);
}

// ============================================================================
section('6. no row holds a secret or a path of the library');
{
    const rows = db.prepare('SELECT * FROM answer_log').all();
    const text = JSON.stringify(rows);
    check(`rows to scan (${rows.length})`, rows.length >= 20);
    check('no row holds the model key from the environment', !text.includes(ENV_SECRET));
    check('no row holds a stored credential', !text.includes(STORED_SECRET));
    const roots = [scratch, process.env.VAULT_ROOT, process.env.DB_PATH].flatMap(p => [p, p.replace(/\\/g, '/'), p.replace(/\\/g, '\\\\')]);
    check('no row holds a path of the library', !roots.some(p => text.includes(p)), roots.find(p => text.includes(p)) || '');
    check('no row holds an absolute file path of any kind', !/(?:[A-Za-z]:[\\/]|\/(?:home|Users|tmp|var)\/)/.test(text), (text.match(/.{20}(?:[A-Za-z]:[\\/]|\/(?:home|Users|tmp|var)\/).{20}/) || [''])[0]);
}

// ============================================================================
section('8. the client\'s answer clock counts visible time only');
{
    const file = join(root, 'src/utils/answerClock.ts');
    const outfile = join(scratch, 'answerClock.mjs');
    let mod = null;
    try {
        await createRequire(import.meta.url)('esbuild').build({ entryPoints: [file], bundle: true, format: 'esm', platform: 'neutral', outfile, logLevel: 'silent' });
        mod = await import(pathToFileURL(outfile).href);
    } catch (e) { check('src/utils/answerClock.ts builds', false, e.message); }
    if (mod) {
        let now = 1000;
        let hidden = false;
        const env = { now: () => now, hidden: () => hidden };
        const clock = mod.createAnswerClock(env);
        now += 2000;                  // 2 s on screen
        clock.input();                // first change at 2 s
        hidden = true; clock.visibility(); now += 60_000; // a minute in another tab
        hidden = false; clock.visibility(); now += 1000;
        clock.input();                // last change at 3 s visible
        now += 500;
        const t = clock.read();
        check('time on screen leaves out the hidden minute', t.shownMs === 3500, JSON.stringify(t));
        check('time to answer runs to the last change of the answer', t.latencyMs === 3000, JSON.stringify(t));
        const quiet = mod.createAnswerClock(env);
        now += 1200;
        check('an answer sent with no change before it: both are the time on screen', JSON.stringify(quiet.read()) === JSON.stringify({ latencyMs: 1200, shownMs: 1200 }), JSON.stringify(quiet.read()));
    }
    const surfaces = {
        'src/components/feed/QuestionCard.tsx': 'feed',
        'src/components/MasteryGateModal.tsx': 'mastery check',
        'src/components/drills/DrillPlayer.tsx': 'drill',
        'src/components/mockExam/CourseMock.tsx': 'course mock',
        'src/components/PhotoPractice.tsx': 'photo practice',
        'src/components/feed/PracticeCard.tsx': 'paper',
        'src/components/PlacementModal.tsx': 'placement',
    };
    for (const [path, name] of Object.entries(surfaces)) {
        const src = readFileSync(join(root, path), 'utf8');
        check(`the ${name} sends its answer clock`, /useAnswerClock|createAnswerClock/.test(src) && /timing|clocks?\.read\(/.test(src));
    }
    const widget = readFileSync(join(root, 'src/components/visuals/renderWidget.ts'), 'utf8');
    check('a widget can post an attempt, and the host sends it on', /type === 'attempt'/.test(widget) && /recordWidgetAttempt/.test(widget));
}

server.close();
await finish();
