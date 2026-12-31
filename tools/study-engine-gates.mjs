#!/usr/bin/env node
/**
 * tools/study-engine-gates.mjs — a downloaded course answers as the computer would.
 *
 * Run:  node tools/study-engine-gates.mjs
 *
 * A phone without a connection studies a course it took along: the rows of
 * `GET /api/projects/:id/offline` (server/offlineCopy.js) under the server's
 * own study code, built into one worker file (tools/lib/studyEngine.mjs). Here
 * a library is studied on the real server, downloaded, and asked the same
 * questions on both sides; then the same answers are given on both sides and it
 * is asked everything again.
 *
 *    1  every table and every setting goes along, or stays for a stated reason
 *    2  a download holds its own course and nothing of another, and changes nothing
 *    3  the engine's file: what is in it and what is not, and its database against the server's
 *    4  every read the phone answers is the server's reply, from a database it had filled before
 *    5  the same answers on both sides, then every read again
 *    6  courses downloaded at different times: each answer counts once
 *    7  what only the computer can do is said, never answered wrongly
 *    8  with some of the courses, nothing is said that only all of them can tell
 *    9  a course studied on several devices of a library that syncs
 *
 * Scratch library, no model, nothing leaves loopback. DB_PATH and VAULT_ROOT
 * are set here, before any server module is imported.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'study-engine-gates-'));
for (const k of Object.keys(process.env)) {
    if (k === 'DATA_DIR' || k === 'SECRETS_PATH' || /^(AI|OPENAI|OLLAMA|OPENROUTER|ANTHROPIC)_/i.test(k)) delete process.env[k];
}
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.HOST = '127.0.0.1';

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n--- ${s} ---`);

const B = new URL('../server/', import.meta.url).href;
const { default: db } = await import(B + 'database.js');
const { createApp } = await import(B + 'app.js');
const { COPIED, LEFT, LEFT_SETTINGS, copiesSetting } = await import(B + 'offlineCopy.js');
const { SYNC_TABLES } = await import(B + 'syncTables.js');
const { enableSync } = await import(B + 'syncChanges.js');
const { PROJECT_SETTING_PREFIXES, SETTINGS } = await import(B + 'settingsSchema.js');
const { buildStudyEngine } = await import('./lib/studyEngine.mjs');

const setSetting = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
setSetting('ai_enabled', 'false');
db.pragma('synchronous = OFF'); // a scratch library, thrown away

const server = createServer(createApp());
server.keepAliveTimeout = 10 * 60_000; // an idle connection is still good after a long step
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

// The zone where it is about midday, so no midnight falls inside the run. POSIX
// signs: Etc/GMT-3 is three hours AHEAD of UTC.
const ahead = 12 - new Date().getUTCHours();
const ZONE = ahead === 0 ? 'Etc/GMT' : `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`;

// Which question comes when is drawn with Math.random: the same draw on both
// sides, from the start of every request.
const DRAWS = `let drawn = 0; Math.random = () => { drawn = (drawn * 1103515245 + 12345) % 2147483648; return drawn / 2147483648; };`;
const redraw = (0, eval)(`(() => { ${DRAWS} return () => { drawn = 7; }; })()`);

const readReply = ({ status, text, headers }) => {
    let body = null; try { body = JSON.parse(text); } catch { /* not JSON */ }
    return { status, body, text, outcome: headers['x-answer-outcome'] ?? null };
};
const onServer = async (method, path, body, headers = {}) => {
    redraw();
    const res = await fetch(base + path, {
        method, headers: { 'x-time-zone': ZONE, 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { ...readReply({ status: res.status, text: await res.text(), headers: Object.fromEntries(res.headers) }), headers: res.headers };
};

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const isoAgo = (ms) => new Date(Date.now() - ms).toISOString();
/** The day in ZONE, `inDays` from now: a run over midnight UTC stays on its day. */
const day = (inDays) => isoAgo(-inDays * DAY - ahead * HOUR).slice(0, 10);
/** The header of an answer given `ago` earlier. */
const late = (ago, id = randomUUID()) => { const now = Date.now(); return { 'x-answer': JSON.stringify({ id, at: now - ago, sent: now }) }; };

// ---- a library that has been studied ---------------------------------------------
// The sample course as a new learner has it, a course full of what studying
// leaves behind, a finished one, and one that must not leave with the others.
const PRIVATE = 'zqprivate';
const insert = (table, row) => Number(db.prepare(`INSERT INTO ${table} (${Object.keys(row).join()}) VALUES (${Object.keys(row).map(() => '?').join()})`)
    .run(...Object.values(row).map(v => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v))).lastInsertRowid);
const mcQ = (stem, word = '') => ({ uuid: randomUUID(), question: `${stem}?`, type: 'multiple_choice', options: ['de', 'het', 'een', 'den'].map(o => o + word), correct_answer: `de${word}`, explanation: `It is "de${word}".` });

const sample = JSON.parse(readFileSync(join(repoRoot, 'src/samples/how-memory-works.json'), 'utf8'));
const sampleId = (await onServer('POST', '/api/import', sample)).body.id;

/** A course with one section of topics, each with a lesson, questions, cards, a bank and written work. */
function course(name, word, titles) {
    const id = insert('projects', { name: `${name}${word}`, description: `About ${name}${word}.`, summary: `In short${word}.`, content_language: 'en', start_date: day(-20), deadline: day(40), study_days: [1, 2, 3, 4, 5, 6, 7] });
    const part = insert('nodes', { project_id: id, title: `Section${word}`, position: 0 });
    const topics = titles.map((title, i) => {
        const node = insert('nodes', { project_id: id, parent_id: part, title: `${title}${word}`, description: `What ${title}${word} is.`, position: i, estimated_weight: 1 + i, chat_draft: `half a question ${PRIVATE}` });
        insert('nodes', { project_id: id, parent_id: node, title: `Reading${word}`, description: `## Reading\n\nThe article of ${title}${word} is "de".`, is_note: 1, position: 0 });
        insert('resources', { node_id: node, title: `Page about ${title}${word}`, url: 'https://example.org/de', type: 'link', position: 0 });
        const parts = [1, 2].map(n => insert('feed_items', { node_id: node, kind: 'lesson', seq: n * 2 - 1, content: `Part ${n} of ${title}${word}: the article is "de".`, meta: { partIndex: n, partCount: 2, partTitle: `Part ${n}${word}` } }));
        const asks = [1, 2, 3].map(n => insert('feed_items', { node_id: node, kind: 'question', seq: n * 2, content: mcQ(`${title}${word} question ${n}`, word), meta: { questionType: 'multiple_choice', partIndex: Math.min(n, 2) } }));
        const paper = insert('feed_items', {
            node_id: node, kind: 'practice', seq: 40, meta: {},
            content: { mode: 'document', brief: `Write about ${title}${word} by hand.`, rubric: ['r1', 'r2', 'r3', 'r4'].map((r, k) => ({ id: r, point: `step ${k + 1} is shown`, weight: 1 })), reference_solution: `It is "de"${word}.` },
        });
        const cards = [1, 2, 3, 4].map(n => insert('flashcards', { node_id: node, front: `${title}${word} front ${n}`, back: `back ${n}${word}` }));
        const questions = Array.from({ length: 8 }, (_, n) => mcQ(`${title}${word} bank ${n}`, word));
        const quiz = insert('quizzes', { node_id: node, title: `Bank${word}`, questions });
        return { id: node, parts, asks, paper, cards, quiz, questions };
    });
    return { id, part, topics };
}
const consume = (topic, kind, feedItemId, result, ago) => {
    const attemptId = randomUUID();
    return onServer('POST', '/api/feed/consume', { key: `fi-${feedItemId}`, kind, feedItemId, nodeId: topic.id, attemptId, result }, late(ago, attemptId));
};
const rate = (card, rating, ago) => { const attemptId = randomUUID(); return onServer('PUT', `/api/ai/flashcards/${card}`, { rating, attemptId }, late(ago, attemptId)); };
const checkOf = (topic, right, n = topic.questions.length) => {
    const attemptId = randomUUID();
    const qs = topic.questions.slice(0, n);
    return {
        attemptId, nodeId: topic.id, score: right, total: n, questions: qs.map(q => q.question),
        asked: qs.map((q, index) => ({ quizId: topic.quiz, index, uuid: q.uuid, stem: q.question, correct: index < right })),
        review: qs.map((q, index) => ({ question: q, answer: index < right ? q.correct_answer : q.options[1], correct: index < right })),
    };
};

/** Questions no device marks by itself: a model does, or a run of the code, on a page that comes from the computer. */
const inWords = ['Why is it de?', 'When is it het?'].map(question => ({ question, type: 'short_answer', correct_answer: 'It depends on the noun.', explanation: 'It does.' }));
const calls = (...n) => n.map(x => ({ call: `one(${x})`, expect: '1' }));
const runnable = { question: 'Write one(x), which returns 1.', type: 'code', language: 'python', correct_answer: 'def one(x):\n    return 1', explanation: 'It returns 1.', tests: calls(1, 2, 3) };
const inC = { ...runnable, language: 'c', correct_answer: 'int one(int x) { return 1; }' };

const studied = course('Dutch articles', '', ['Chairs', 'Tables', 'Lamps', 'Windows', 'Doors']);
const other = course('Secret plans', ` ${PRIVATE}`, ['Alpha', 'Beta']);
const shelved = course('Old French', '', ['Le', 'La']);
const setUp = [];
{
    const said = async (p) => { const r = await p; if (r.status !== 200 && r.status !== 201) setUp.push(`${r.status} ${r.text.slice(0, 160)}`); return r; };
    for (const c of [studied, other, shelved]) {
        const [a, b, d, e] = c.topics;
        await said(consume(a, 'lesson', a.parts[0], { read: true }, 9 * DAY));
        for (const [i, ask] of a.asks.entries()) await said(consume(a, 'question', ask, { correct: i !== 1, answer: i !== 1 ? 'de' : 'het', gradedBy: 'local' }, 9 * DAY - i * MIN));
        await said(consume(b, 'lesson', b.parts[0], { read: true }, 3 * DAY));
        await said(onServer('PUT', `/api/feed/lessons/${db.prepare('SELECT id FROM lessons WHERE node_id = ? AND part_index = 2').pluck().get(b.id)}/rating`, { rating: 'not_good' }));
        await said(consume(b, 'question', b.asks[0], { correct: true, answer: 'de', gradedBy: 'local' }, 3 * DAY));
        for (const [i, card] of a.cards.entries()) {
            await said(rate(card, [3, 1, 4, 2][i], 8 * DAY - i * MIN));
            if (i < 3) await said(rate(card, 3, 5 * DAY - i * MIN));
        }
        await said(rate(b.cards[0], 3, 2 * HOUR));
        await said(onServer('POST', `/api/projects/${c.id}/mastery/mastery-check`, checkOf(b, 5), late(2 * DAY)));
        await said(onServer('POST', `/api/projects/${c.id}/mastery/mastery-check`, checkOf(a, 8), late(DAY)));
        await said(onServer('POST', '/api/study-time', { flushId: randomUUID(), entries: [{ nodeId: a.id, activity: 'reading', hour: isoAgo(DAY).slice(0, 13), ms: 4 * MIN }, { nodeId: a.id, activity: 'cards', hour: isoAgo(DAY).slice(0, 13), ms: 2 * MIN }] }, late(DAY)));
        await said(onServer('POST', '/api/item-reports', { ref: `card:${b.cards[3]}`, reason: 'wrong', note: 'The back is not right.', surface: 'review' }));
        if (!d) continue;
        await said(onServer('POST', `/api/paper/${d.paper}/self-grade`, { metCount: 3 }));
        await said(onServer('POST', `/api/feed/nodes/${d.id}/pre-questions`, { outcome: 'answered', items: d.asks.slice(0, 2).map((id, i) => ({ ref: `fi:${id}`, correct: i === 0 })) }));
        insert('explain_backs', { node_id: a.id, part_index: 1, explanation: 'It is de because it is.', verdict: 'weak', reason: 'No reason given.', created_at: isoAgo(6 * DAY), uuid: randomUUID() });
        insert('mastery_claims', { node_id: d.id, source: 'chat', correct: 1, mastery_before: 0.2, mastery_after: 0.3, created_at: isoAgo(4 * DAY), uuid: randomUUID() });
        insert('topic_comparisons', { node_id: e.id, compared_id: d.id, position: 0 });
        insert('quizzes', { node_id: d.id, title: 'Words of your own', questions: [...inWords, runnable, inC].map(q => ({ ...q, uuid: randomUUID() })) });
        insert('node_photos', { uuid: randomUUID(), node_id: d.id, subject: 'A lamp', shows: 'a lamp on a desk', status: 'found', hash: 'a'.repeat(64), width: 800, height: 600, file_title: 'Lamp.jpg', author: 'A. Maker', licence: 'CC0', source_url: 'https://example.org/lamp', answer: 'lamp' });
        await said(onServer('PUT', `/api/nodes/${e.id}`, { status: 'in_progress' }));
    }
    await said(onServer('POST', '/api/study-time', { flushId: randomUUID(), entries: [{ nodeId: studied.topics[4].id, activity: 'cards', hour: isoAgo(DAY).slice(0, 13), ms: MIN }] }, late(DAY)));
    // What was thrown away goes with nobody, and what it had been still counts where it did.
    const last = studied.topics[4];
    await said(rate(last.cards[0], 3, 4 * DAY));
    await said(rate(studied.topics[1].cards[1], 3, 4 * DAY));
    await said(onServer('DELETE', `/api/ai/flashcards/${studied.topics[1].cards[1]}`));
    await said(onServer('DELETE', `/api/nodes/${last.id}`));
    await said(onServer('PUT', `/api/projects/${shelved.id}`, { status: 'archived' }));
    // Ten weeks of a course since put away, three topics a week: most of the learner's pace is in it.
    for (let i = 0; i < 30; i++) insert('nodes', { project_id: shelved.id, parent_id: shelved.part, title: `Word ${i}`, position: 10 + i, status: 'completed', completed_at: isoAgo((3 + i * 2.3) * DAY) });
    db.prepare(`UPDATE projects SET created_at = ? WHERE id IN (${[studied.id, other.id, shelved.id].join()})`).run(isoAgo(75 * DAY));
    // A head start from topics of another course, as masteryTransfer.js keeps it.
    const source = { node_id: other.topics[0].id, title: `Alpha ${PRIVATE}`, project_id: other.id, project_name: `Secret plans ${PRIVATE}`, project_color: '#123456', similarity: 0.8, mastery: 0.9, decayed: 0.9, contribution: 0.72 };
    db.prepare("INSERT INTO node_mastery (node_id) VALUES (?) ON CONFLICT DO NOTHING").run(studied.topics[2].id);
    db.prepare('UPDATE node_mastery SET transferred_prior = 0.4, transfer_sources = ?, transfer_at = ? WHERE node_id = ?').run(JSON.stringify([source]), isoAgo(DAY), studied.topics[2].id);
    for (const [k, v] of Object.entries({ user_profile: `I am ${PRIVATE}`, ai_api_key: `key-${PRIVATE}`, search_tavily_key: `key-${PRIVATE}` })) setSetting(k, v);
    const chat = insert('chat_conversations', { node_id: studied.topics[0].id, title: `Talk ${PRIVATE}`, created_at: isoAgo(DAY), updated_at: isoAgo(DAY) });
    insert('chat_messages', { conversation_id: chat, node_id: studied.topics[0].id, role: 'user', content: `Tell me ${PRIVATE}` });
}

// ---- both sides --------------------------------------------------------------------
console.log(`        ${Math.round(performance.now() / 1000)} s to study it`);
const built = await buildStudyEngine();
console.log(`        ${Math.round(performance.now() / 1000)} s with the engine built`);

/** What an engine said went wrong. */
const complaints = [];
/**
 * The built file as text in a worker that looks like a browser's: what Node has and a browser has not is not reachable
 * by name. `filled`: what an earlier one said it had made of these copies, and starts with in their place; `files`: the pictures and sounds it has.
 */
async function phoneWith(copies, filled, files) {
    const shim = `
const { parentPort } = require('node:worker_threads');
globalThis.self = globalThis; globalThis.WorkerGlobalScope = function () {}; globalThis.location = new URL('http://phone/engine.js');
self.postMessage = (m) => parentPort.postMessage(m);
console.error = (...said) => parentPort.postMessage({ said: said.join(' ') });
${DRAWS}
parentPort.on('message', (data) => { drawn = 7; self.onmessage({ data }); });
`;
    const worker = new Worker(`${shim}\n(0, eval)(${JSON.stringify(built.code)});`, { eval: true });
    const waits = new Map();
    let n = 0;
    const made = await new Promise((up, failed) => {
        worker.on('error', failed);
        worker.on('message', (m) => {
            if (m.said) return complaints.push(m.said);
            if (m.ready) return up(m.filled);
            if (m.failed) return failed(new Error(m.failed));
            const [done, no] = waits.get(m.id);
            waits.delete(m.id);
            if (m.error) no(new Error(m.error)); else done(m.reply && readReply(m.reply));
        });
        worker.postMessage({ wasm: built.wasm, files, ...(filled ? { filled } : { copies }) });
    });
    const ask = (method, url, body, headers = {}, more = {}) => new Promise((done, no) => {
        const id = ++n;
        waits.set(id, [done, no]);
        worker.postMessage({ id, method, url, body, headers: { 'X-Time-Zone': ZONE, ...headers }, ...more });
    });
    downloaded = copies.join();
    numbers = new Map();
    return { ask, filled: made, close: () => worker.terminate() };
}

const TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?Z?$/;
const msOf = (t) => Date.parse(/Z$/.test(t) ? t : `${t.replace(' ', 'T')}Z`);
/** What the newest phone took along. Rows made on both sides since then have numbers of their own on each: the same pair wherever they are named. */
let downloaded = '', numbers = new Map();
const NUMBER = /(^|\.|_)(id|evidence_id|evidenceId|from|through)$/;
const NAME = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function sameRow(place, a, b) {
    const made = typeof a === 'string' ? NAME.test(a) && NAME.test(b) && !downloaded.includes(a) : NUMBER.test(place) && b > 1_000_000_000 && a < b;
    if (!made) return false;
    const key = `${place.replace(/\.\d+/g, '')} ${a}`;
    if (!numbers.has(key)) numbers.set(key, b);
    return numbers.get(key) === b;
}
/** Where two replies differ, by path: exact, but for a clock that ran on between them. */
function differences(a, b, at = '', out = []) {
    if (Object.is(a, b) || out.length > 40) return out;
    if (typeof a === typeof b && ['number', 'string'].includes(typeof a) && sameRow(at, a, b)) return out;
    if (typeof a === 'string' && typeof b === 'string' && a[0] === '{' && b[0] === '{') return differences(JSON.parse(a), JSON.parse(b), at, out);
    if (typeof a === 'number' && typeof b === 'number' && !(Number.isInteger(a) && Number.isInteger(b)) && Math.abs(a - b) <= 1e-3 * Math.max(1, Math.abs(a))) return out;
    if (typeof a === 'string' && typeof b === 'string' && TIME.test(a) && TIME.test(b) && a.length === b.length && Math.abs(msOf(a) - msOf(b)) < 20_000) return out;
    // The forecast is simulated from the moment it is asked, then rounded to a tenth.
    if (/\.choices\.\d+\.perDay$/.test(at) && Math.abs(a - b) < 0.11) return out;
    if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
        if (Array.isArray(a) && a.length !== b.length) out.push(`${at}: ${a.length} entries, the phone ${b.length}`);
        for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!(Array.isArray(a) && (k >= a.length || k >= b.length))) differences(a[k], b[k], `${at}.${k}`, out);
        return out;
    }
    out.push(`${at}: ${JSON.stringify(a)?.slice(0, 90)}, the phone ${JSON.stringify(b)?.slice(0, 90)}`);
    return out;
}

// ============================================================================
section('the library to compare on');
check('everything that was studied in it went through', setUp.length === 0, setUp.join('\n        '));

// ============================================================================
section('1. every table and every setting is decided on');
const download = async (id, headers) => onServer('GET', `/api/projects/${id}/offline`, undefined, headers);
{
    const tables = Object.keys(SYNC_TABLES);
    // Settings go row by row (copiesSetting), read below.
    const named = (t) => t in COPIED || t in LEFT || t === 'settings';
    const quiet = (t) => ['index', 'device'].includes(SYNC_TABLES[t].class);
    check('every table goes along or stays with a reason', tables.every(t => named(t) || quiet(t)), tables.filter(t => !named(t) && !quiet(t)).join(', '));
    check('none does both, and none is made up', !Object.keys(COPIED).some(t => t in LEFT) && [...Object.keys(COPIED), ...Object.keys(LEFT)].every(t => tables.includes(t)),
        [...Object.keys(COPIED), ...Object.keys(LEFT)].filter(t => !tables.includes(t) || (t in COPIED && t in LEFT)).join(', '));
    // Settings by the keys the phone's own modules write out in full.
    const texts = built.modules.filter(m => m !== 'server/settingsSchema.js').map(m => readFileSync(join(repoRoot, m), 'utf8'));
    const reads = [...Object.keys(SETTINGS), ...PROJECT_SETTING_PREFIXES, 'word_list_pending_'].filter(key => texts.some(t => ["'", '"', '`'].some(q => t.includes(q + key))));
    const goes = (key) => copiesSetting(key) || (PROJECT_SETTING_PREFIXES.includes(key) && copiesSetting(key + 'a-course', 'a-course') && !copiesSetting(key + 'a-course', 'another'));
    check('every setting its study code reads goes along or stays with a reason', reads.length > 25 && reads.every(key => goes(key) !== key in LEFT_SETTINGS),
        `${reads.length} read; ${reads.filter(key => goes(key) === key in LEFT_SETTINGS).join(', ')}`);
    // The fixture must put something in each, or a table nobody filled would pass everything below.
    const rows = new Set([sampleId, studied.id, other.id].map(String));
    const filled = Object.keys((await download(studied.id)).body?.tables ?? {});
    const EMPTY_HERE = new Set(['placement_probes', 'schedule_events', 'question_log']);
    check('the studied course has rows in every table that goes along', Object.keys(COPIED).every(t => filled.includes(t) || EMPTY_HERE.has(t)) && rows.size === 3,
        Object.keys(COPIED).filter(t => !filled.includes(t)).join(', '));
}

// ============================================================================
section('2. what a download holds');
const copies = new Map();
{
    const there = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all());
    const tablesThere = Object.keys(SYNC_TABLES).filter(t => there.has(t) && SYNC_TABLES[t].class !== 'index');
    // But the line that the indexing of topics writes when it ends: the imports above asked for it, and it may end at any moment.
    const everything = () => JSON.stringify(tablesThere.map(t => db.prepare(`SELECT * FROM "${t}"${t === 'activity_log' ? " WHERE detail IS NOT 'embed · from index_topics'" : ''}`).all())), before = everything();
    for (const id of [sampleId, studied.id, other.id, shelved.id]) copies.set(id, await download(id));
    check('each course downloads', [...copies.values()].every(c => c.status === 200), [...copies.values()].map(c => `${c.status} ${c.text.slice(0, 120)}`).join(' | '));
    check('a download changes no row', everything() === before);
    const mine = copies.get(studied.id);
    check('nothing of another course, no chat, no key, no half-typed question', !mine.text.includes(PRIVATE), mine.text.slice(Math.max(0, mine.text.indexOf(PRIVATE) - 160), mine.text.indexOf(PRIVATE) + 20));
    check('...and every row of a topic is of its own course', Object.values(mine.body.tables).every(({ columns, rows: held }) => !columns.includes('node_id') || held.every(r => mine.body.tables.nodes.rows.some(n => n[mine.body.tables.nodes.columns.indexOf('id')] === r[columns.indexOf('node_id')]))));
    // Words that wait for a model stay on the computer; that they wait goes along (`list_waiting`).
    const wordList = `word_list_pending_${db.prepare('SELECT uuid FROM projects WHERE id = ?').pluck().get(other.id)}`;
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(wordList, JSON.stringify({ items: [{ word: 'zqwaits' }] }));
    const [listed, beside] = [await download(other.id), await download(studied.id)];
    const waits = await phoneWith([listed.text, beside.text]);
    const waiting = (await waits.ask('GET', '/api/projects')).body.map(p => [p.id, p.list_waiting]).sort((a, b) => a[0] - b[0]);
    const shown = (await waits.ask('GET', '/api/settings')).body;
    await waits.close();
    db.prepare('DELETE FROM settings WHERE key = ?').run(wordList);
    check('a word list that waits is known to wait, without its words', JSON.stringify(waiting) === JSON.stringify([[studied.id, 0], [other.id, 1]].sort((a, b) => a[0] - b[0])) && !listed.text.includes('zqwaits') && !beside.text.includes(wordList) && !(wordList in shown), JSON.stringify(waiting));
    check('...though the other course holds that word, and the library its keys', copies.get(other.id).text.includes(PRIVATE) && !!db.prepare("SELECT 1 FROM settings WHERE value LIKE '%' || ? || '%'").get(PRIVATE));
    check('it names the courses being studied and all there are, so the phone knows whether it has them all', JSON.stringify(mine.body.courses) === JSON.stringify([sampleId, studied.id, other.id].sort((a, b) => a - b))
        && JSON.stringify(mine.body.library) === JSON.stringify([sampleId, studied.id, other.id, shelved.id].sort((a, b) => a - b)), JSON.stringify([mine.body.courses, mine.body.library]));
    check('its length is said, unpacked, for a page to show how much has come', Number(mine.headers.get('x-body-length')) === Buffer.byteLength(mine.text), `${mine.headers.get('x-body-length')} of ${Buffer.byteLength(mine.text)}`);
    // Counted by hand: every topic of the fixture was given a lesson of two parts, and one of them a photo. The sample comes with neither.
    const topicsOf = (id) => db.prepare('SELECT COUNT(*) FROM live_nodes a WHERE project_id = ? AND is_note = 0 AND NOT EXISTS (SELECT 1 FROM live_nodes b WHERE b.parent_id = a.id AND b.is_note = 0)').pluck().get(id);
    const [ours, sampled] = [topicsOf(studied.id), topicsOf(sampleId)];
    const holds = async (id) => JSON.stringify((await download(id)).body.holds);
    const says = (topics, lessons, files = false) => JSON.stringify({ topics, lessons, files });
    check('no model here: no lesson is still to come, whether the topics have one or not', ours > 0 && sampled > 0 && await holds(studied.id) === says(ours, ours, true) && await holds(sampleId) === says(sampled, sampled), JSON.stringify([await holds(studied.id), await holds(sampleId), ours, sampled]));
    setSetting('ai_model', 'one-that-writes');
    setSetting('ai_enabled', 'true');
    check('with one: it says how many of its topics have their lesson, and that a photo in it is a file', await holds(studied.id) === says(ours, ours, true), JSON.stringify([await holds(studied.id), ours]));
    check('...or that none has', await holds(sampleId) === says(sampled, 0), JSON.stringify([await holds(sampleId), sampled]));
    {
        const { id } = studied.topics[0];
        const set = (column, value, part = 0) => db.prepare(`UPDATE lessons SET ${column} = ? WHERE node_id = ? AND part_index > ?`).run(value, id, part);
        set('part_count', 3);
        check('...a part still to be written: that topic has not', await holds(studied.id) === says(ours, ours - 1, true), await holds(studied.id));
        set('part_count', 2);
        set('reported', 1, 1);
        check('...nor with a part the learner has reported', await holds(studied.id) === says(ours, ours - 1, true), await holds(studied.id));
        set('reported', 0, 1);
    }
    setSetting('ai_enabled', 'false');
    db.prepare("DELETE FROM settings WHERE key = 'ai_model'").run();
    {
        const [front, back, none] = studied.topics[0].cards;
        const file = [{ hash: 'b'.repeat(64), kind: 'sound', name: 'a.mp3' }];
        const give = (id, media) => db.prepare('UPDATE flashcards SET media = ? WHERE id = ?').run(media, id);
        const photo = (status) => db.prepare("UPDATE node_photos SET status = ? WHERE hash = ?").run(status, 'a'.repeat(64)).changes;
        const one = photo('none');
        give(none, JSON.stringify({ front: [], back: [] }));
        const without = await holds(studied.id);
        check('...one that was looked for and not found is none', one === 1 && without === says(ours, ours), `${one} ${without}`);
        for (const [id, media] of [[front, { front: file, back: [] }], [back, { front: [], back: file }]]) {
            give(id, JSON.stringify(media));
            check(`...a sound on the ${id === front ? 'front' : 'back'} of a card is one`, await holds(studied.id) === says(ours, ours, true), `${without} then ${await holds(studied.id)}`);
            give(id, null);
        }
        give(none, null);
        const { quiz } = studied.topics[0];
        const { questions } = db.prepare('SELECT questions FROM quizzes WHERE id = ?').get(quiz);
        const ask = (media) => db.prepare('UPDATE quizzes SET questions = ? WHERE id = ?').run(JSON.stringify(JSON.parse(questions).map((q, i) => (i === 5 ? { ...q, media } : q))), quiz);
        ask([]);
        const asked = await holds(studied.id);
        ask(file);
        check('...and what a question shows or plays', asked === without && await holds(studied.id) === says(ours, ours, true), `${asked} then ${await holds(studied.id)}`);
        db.prepare('UPDATE quizzes SET questions = ? WHERE id = ?').run(questions, quiz);
        photo('found');
    }
    const deck = await onServer('POST', '/api/projects', { name: 'A deck' });
    db.prepare("UPDATE projects SET kind = 'deck' WHERE id = ?").run(deck.body.id);
    insert('nodes', { project_id: deck.body.id, title: 'Words' });
    check('a deck teaches no topic, so none is said to lack a lesson', await holds(deck.body.id) === says(0, 0));
    db.prepare('DELETE FROM projects WHERE id = ?').run(deck.body.id);
    const tag = mine.headers.get('etag');
    const again = () => download(studied.id, { 'if-none-match': tag });
    const same = await again();
    check('asked again with its tag: unchanged, and no body', same.status === 304 && same.text === '', `${same.status} ${same.text.length}`);
    const elsewhere = randomUUID(), card = other.topics[0].cards[3];
    await rate(card, 3, HOUR);
    await onServer('POST', '/api/feed/consume', { key: `fi-${other.topics[0].asks[0]}`, kind: 'question', feedItemId: other.topics[0].asks[0], nodeId: other.topics[0].id, attemptId: elsewhere, result: { correct: true, answer: 'de', gradedBy: 'local' } }, late(HOUR, elsewhere));
    const still = await again();
    check('...nor by answers given in another course', still.status === 304, `${still.status}`);
    const cardName = db.prepare('SELECT uuid FROM flashcards WHERE id = ?').pluck().get(card);
    const now = await download(studied.id);
    check('...of which it holds an id and nothing else', now.body.counted.includes(elsewhere) && !now.text.includes(cardName) && now.text.split(elsewhere).length === 2, `${now.text.split(elsewhere).length - 1} times, card ${now.text.includes(cardName)}`);
    copies.set(other.id, await download(other.id));
    const gone = await download(999_999);
    check('a course that is not there is said', gone.status === 404, String(gone.status));
}

// ============================================================================
section('3. the file');
{
    const kb = (bytes) => Math.round(gzipSync(bytes).length / 1000);
    const [code, sqlite] = [kb(built.code), kb(built.wasm)];
    console.log(`        ${built.modules.length} server modules, ${code} kB compressed, and SQLite's file, ${sqlite} kB`);
    check('the phone fetches no more than 750 kB for it', code + sqlite <= 750, `${code} + ${sqlite} kB`);
    const never = ['ai', 'aiConnections', 'auth', 'embeddings', 'httpBody', 'netSafety', 'secrets', 'syncChanges', 'tasks', 'vaultStorage'];
    const inside = never.filter(m => built.modules.includes(`server/${m}.js`));
    check('no sign-in, key, model, file or network code is in it', inside.length === 0 && built.modules.includes('server/feed.js'), inside.join(', '));

    // The study code was written against better-sqlite3: each of these is asked of that and of the phone's.
    const { default: startSqlite } = await import('@sqlite.org/sqlite-wasm');
    const { driverOf } = await import('../src/offline/engine/driver.js');
    const [Server, Phone] = [db.constructor, driverOf(await startSqlite())];
    const table = (d) => d.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT UNIQUE, b)') && d;
    const put = (d, ...values) => table(d).prepare('INSERT INTO t (a, b) VALUES (?, ?)').run(...values);
    const words = (call) => { try { return call(); } catch (e) { return e.message; } };
    const CALLS = {
        'a whole number put into text': d => { put(d, 5, 5); return d.prepare('SELECT a, b, typeof(b) AS type FROM t').get(); },
        'a whole number to divide by': d => d.prepare('SELECT 7 / ? AS half, typeof(?) AS type').get(2, 2),
        'a number too long for 32 bits': d => d.prepare('SELECT ? AS n').get(1_766_460_000_000),
        'a number counted in a row limit': d => { put(d, 'x', 1); return d.prepare('SELECT a FROM t LIMIT ?').all(1); },
        'a whole number from a function of ours': d => { d.function('two', () => 2); return d.prepare('SELECT 5 / two() AS n, typeof(two()) AS type').get(); },
        'one row asked of a write': d => table(d).prepare("INSERT INTO t (a) VALUES ('x')").get(),
        'all rows asked of a write': d => table(d).prepare("INSERT INTO t (a) VALUES ('x')").all(),
        'each row asked of a write': d => [...table(d).prepare("INSERT INTO t (a) VALUES ('x')").iterate()],
        '...and what such a write has done': d => { table(d); try { d.prepare("INSERT INTO t (a) VALUES ('x')").get(); } catch { /* told above */ } return d.prepare('SELECT COUNT(*) AS n FROM t').get(); },
        'a write that returns its row': d => table(d).prepare("INSERT INTO t (a) VALUES ('x') RETURNING a").get(),
        'two statements in one': d => d.prepare('SELECT 1 AS n; SELECT 2 AS n').get(),
        'two with a remark between them': d => d.prepare('SELECT 1 AS n; /* and */ SELECT 2 AS n').get(),
        'one with a remark behind it': d => d.prepare('SELECT 1 AS n; -- done\n /* a; b */ ;').get(),
        'a value missing': d => d.prepare('SELECT ? AS a, ? AS b').get(1),
        'a value too many': d => d.prepare('SELECT ? AS a').get(1, 2),
        'a name missing': d => d.prepare('SELECT @a AS a').get({ b: 1 }),
        'undefined, and by name': d => d.prepare('SELECT ? AS a, @b AS b').get(undefined, { b: undefined }),
        'not a number': d => d.prepare('SELECT ? AS a, typeof(?) AS type').get(NaN, Infinity),
        'true': d => d.prepare('SELECT ? AS a').get(true),
        'a date': d => d.prepare('SELECT ? AS a').get(new Date(0)),
        'bytes': d => d.prepare('SELECT typeof(?) AS type').get(new Uint8Array([1])),
        'a database as one file, opened again and written to': d => {
            put(d, 'x', 1);
            const again = new d.constructor(d.serialize());
            again.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000) INSERT INTO t (a, b) SELECT 'row ' || i, hex(zeroblob(50)) FROM n`);
            try { again.transaction(() => { again.exec('DELETE FROM t'); throw new Error('taken back'); })(); } catch { /* as it was */ }
            const said = [again.prepare('SELECT COUNT(*) AS n, MAX(a) AS a FROM t').get(), again.pragma('foreign_keys', { simple: true }), words(() => again.prepare('INSERT INTO t (a) VALUES (?)').run('x')), d.prepare('SELECT COUNT(*) AS n FROM t').get()];
            again.close();
            return said;
        },
        'the same text twice': d => { put(d, 'x', 1); return d.prepare('INSERT INTO t (a) VALUES (?)').run('x'); },
        'what a write says': d => put(d, 'x', 1),
        'a whole number too long to be exact': d => d.prepare('SELECT 9007199254740993 AS n, -9007199254740993 AS m').get(),
        '...and as one value, in a list, and one by one': d => { const s = d.prepare('SELECT 9007199254740993 AS n'); return [s.pluck().get(), s.raw().all(), [...s.pluck().iterate()]]; },
        '...and given to a function of ours': d => { d.function('kind', (n) => typeof n); return d.prepare('SELECT kind(9007199254740993) AS n').get(); },
        'a row whose parent is not there': d => d.exec('CREATE TABLE p (id INTEGER PRIMARY KEY); CREATE TABLE c (p INTEGER REFERENCES p(id))').prepare('INSERT INTO c VALUES (1)').run(),
        'how long it waits for a lock': d => d.pragma('busy_timeout', { simple: true }),
        'what it says of the same text twice': d => { put(d, 'x', 1); return words(() => d.prepare('INSERT INTO t (a) VALUES (?)').run('x')); },
        '...of a table that is not there': d => words(() => d.prepare('SELECT * FROM nowhere')),
        '...and of one asked for in a run of statements': d => words(() => d.exec('SELECT 1; SELECT * FROM nowhere')),
    };
    const tried = (d, call) => { try { return JSON.stringify(call(d)); } catch (e) { return e.code ?? e.name; } finally { d.close(); } };
    const unlike = Object.entries(CALLS).map(([what, call]) => [what, tried(new Server(':memory:'), call), tried(new Phone(), call)]).filter(([, a, b]) => a !== b);
    check(`its database answers ${Object.keys(CALLS).length} calls as the server's does`, unlike.length === 0, unlike.map(([what, a, b]) => `${what}: ${a}, the phone ${b}`).join('\n        '));

    // Three cannot share 2 ** 53 numbers evenly: the last of them is drawn first, then a 4.
    const { randomInt } = await import('../src/offline/engine/node/crypto.js');
    const draws = [[2 ** 32 - 1, 2 ** 32 - 1], [0, 4 * 2 ** 11]];
    Object.defineProperty(globalThis.crypto, 'getRandomValues', { configurable: true, value: (into) => { into.set(draws.shift()); return into; } });
    const drawn = words(() => randomInt(10, 13));
    delete globalThis.crypto.getRandomValues;
    check('a number it draws is no likelier than another', drawn === 11 && draws.length === 0, `${drawn}, ${draws.length} draws left`);
    check('...and asked for one it cannot draw, it says so', words(() => randomInt(4)) === 'no number is drawn from 4 to undefined on the phone', words(() => randomInt(4)));
}

// ============================================================================
section('4. the same replies');
/** The checks and quizzes of a course that came with the copy, each with its questions and answers. */
const sittingsOf = (course) => db.prepare('SELECT evidence_id AS id, uuid FROM sitting_reviews WHERE evidence_id IN (SELECT id FROM mastery_evidence WHERE node_id IN (SELECT id FROM live_nodes WHERE project_id = ?))').all(course).filter(r => downloaded.includes(r.uuid)).map(r => r.id);
/** Every read of the phone about these courses, and those about no course. */
function reads(courses) {
    const out = ['/api/settings', '/api/projects', '/api/feed?limit=15', '/api/feed?limit=50', '/api/feed/header', '/api/flashcards/due', '/api/paper/capability', '/api/today/activity', '/api/schedule/overview'];
    out.push(`/api/today/activity?date=${day(-9)}`, `/api/today/activity?date=${day(-1)}`, '/api/schedule/overview?series=1');
    for (const id of courses) {
        out.push(`/api/projects/${id}`, `/api/projects/${id}/nodes`, `/api/projects/${id}/nodes?shape=titles`, `/api/feed?projectId=${id}&limit=20`, `/api/feed?projectId=${id}&limit=20&updates=1`,
            ...['flashcards', 'flashcards/due', 'deck', 'deck/queue', 'deck/queue?newLimit=5&ahead=1', 'deck/retention-forecast', 'mastery', 'daily-plan', 'ghost-questions', 'quizzes', 'study-dashboard', 'pace', 'photo-practice', 'photo-practice/round']
                .map(p => `/api/projects/${id}/${p}`), `/api/study-time/projects/${id}`, `/api/item-reports?projectId=${id}`);
        for (const { id: node } of db.prepare('SELECT id FROM live_nodes nodes WHERE project_id = ?').all(id)) {
            out.push(...['text', 'resources', 'mastery', 'evidence', 'drill-scores', 'mastery-check/draw', 'photos'].map(p => `/api/nodes/${node}/${p}`),
                `/api/feed?nodeId=${node}&limit=20`, `/api/feed?nodeId=${node}&limit=20&practice=${node}&rounds=1`, `/api/feed/nodes/${node}/lesson`, `/api/feed/nodes/${node}/read-parts?before=2`, `/api/feed/nodes/${node}/checkpoint`,
                `/api/ai/flashcards/${node}`, `/api/ai/flashcards/${node}/from-lesson`, `/api/ai/quizzes/${node}`, `/api/study-time/nodes/${node}`, `/api/item-reports?nodeId=${node}`);
        }
        for (const { id: quiz } of db.prepare('SELECT id FROM live_quizzes quizzes WHERE node_id IN (SELECT id FROM live_nodes WHERE project_id = ?)').all(id)) out.push(`/api/ai/quizzes/${quiz}/draw`);
        for (const { id: card } of db.prepare('SELECT id FROM live_flashcards flashcards WHERE node_id IN (SELECT id FROM live_nodes WHERE project_id = ?)').all(id)) out.push(`/api/item-reports/target?ref=card:${card}`, `/api/item-reports?refs=card:${card}`);
        for (const { id: item, kind } of db.prepare('SELECT id, kind FROM feed_items WHERE node_id IN (SELECT id FROM live_nodes WHERE project_id = ?)').all(id)) {
            out.push(`/api/item-reports/target?ref=fi:${item}`);
            if (kind === 'practice') out.push(`/api/paper/${item}/solution`);
        }
        for (const { id: report } of db.prepare('SELECT id, uuid FROM item_reports WHERE project_id = ?').all(id).filter(r => downloaded.includes(r.uuid))) out.push(`/api/item-reports/${report}`);
        out.push(...sittingsOf(id).map(sitting => `/api/today/sittings/${sitting}`));
    }
    return out;
}
const ONLY_THERE = Symbol('only the computer knows'), SKIP = Symbol('not compared');
/** What differs on every phone (across.js), written out here. */
const AWAY = 'Without your computer, the feed shows lessons already written, your notes, saved questions and reviews.';
const inTheStream = (i) => (i.key === 'notice-ai' ? { ...i, message: AWAY, away: true } : i.kind === 'revisit' ? { ...i, needsComputer: true } : i);
const everywhere = [sampleId, studied.id, other.id, shelved.id];
/** Where a head start came from, without the name of the other course: that is looked up when it is shown. */
const unnamed = (sources) => sources && JSON.stringify(JSON.parse(sources).map(({ title, project_id, project_name, project_color, ...rest }) => rest));
/** Topics whose check asks fewer questions here: what a device cannot mark stays out (below). */
const mixed = [studied, other].flatMap(c => c.topics.slice(2, 4)).map(topic => `/api/nodes/${topic.id}/mastery-check/draw`);
const hereOnly = (body, url) => (mixed.includes(url) ? SKIP : url.startsWith('/api/today/activity') ? { ...body, time: null }
    : /^\/api\/nodes\/\d+\/mastery$/.test(url) ? { ...body, transfer_sources: unnamed(body.transfer_sources) }
    : /^\/api\/feed\?/.test(url) ? { ...body, items: body.items.map(inTheStream) } : body);
/** The preferences of the page and of these courses; the zone is the one both sides were asked in. */
const settingsOf = (all, courses) => Object.fromEntries(Object.entries(all).filter(([key]) => key === 'time_zone'
    || [null, ...courses.map(id => db.prepare('SELECT uuid FROM projects WHERE id = ?').pluck().get(id))].some(uuid => copiesSetting(key, uuid ?? undefined))));
async function compare(phone, what, { courses = everywhere, least = 300, expected = hereOnly } = {}) {
    const bad = new Map();
    let same = 0, notHere = 0;
    const again = new Set();
    const all = reads(courses);
    for (const url of all) {
        const from = isoAgo(0);
        const [a, b] = await Promise.all([onServer('GET', url), phone.ask('GET', url).catch(err => ({ status: 0, body: err.message }))]);
        // Of the courses there are, those that are here.
        if (url === '/api/projects') a.body = a.body.filter(p => courses.includes(p.id));
        if (url === '/api/settings') a.body = settingsOf(a.body, courses);
        a.body = expected(a.body, url);
        if (a.body === SKIP) continue;
        if (a.body === ONLY_THERE) { if (b) bad.set(url, ['the phone answers, and cannot know']); else same++; continue; }
        if (!b) {
            if (a.status === 404) notHere++; else bad.set(url, ['the phone says it needs the computer']);
            continue;
        }
        const d = differences({ status: a.status, body: a.body }, { status: b.status, body: b.body });
        // Only where a card came due between the two replies are both asked once more.
        if (d.length && !again.has(url) && db.prepare('SELECT 1 FROM flashcards WHERE next_review BETWEEN ? AND ?').get(from, isoAgo(0))) { again.add(url); all.push(url); continue; }
        if (d.length) bad.set(url, d); else same++;
    }
    const lines = [...bad].map(([url, d]) => `${url}\n            ${d.slice(0, process.env.ALL ? 40 : 6).join('\n            ')}`);
    check(`${what}: ${same + bad.size} replies, each the server's`, bad.size === 0 && same >= least, `${same} the same, ${notHere} not found on either; ${bad.size} not:\n        ${lines.slice(0, process.env.ALL ? 999 : 15).join('\n        ')}`);
}
const texts = [...copies.values()].map(c => c.text);
const filler = await phoneWith(texts);
const phone = await phoneWith(texts, filler.filled);
{
    // Without its rows a copy tells the engine little; without the texts nothing else would.
    const kept = new db.constructor(Buffer.from(filler.filled.bytes));
    const rows = (d, table) => d.prepare(`SELECT COUNT(*) FROM "${table}"`).pluck().get();
    const sent = Object.fromEntries(Object.keys(COPIED).filter(t => t !== 'topic_comparisons').map(t => [t, [...copies.values()].reduce((n, c) => n + (c.body.tables[t]?.rows.length ?? 0), 0)]));
    const off = Object.entries(sent).filter(([t, n]) => rows(kept, t) !== n);
    check('an engine hands over what it has filled its database with: the rows of these courses, and it needs no copy to start again', off.length === 0 && phone.filled === undefined && filler.filled.bytes.length > 100_000,
        `${off.map(([t, n]) => `${t}: ${n} sent, ${rows(kept, t)} there`).join(', ')}; ${filler.filled.bytes.length} bytes`);
    kept.close();
}
await filler.close();
const opened = (await phone.ask('GET', `/api/today/sittings/${sittingsOf(studied.id)[0]}`))?.body;
check('a check of the day opens with its questions and what was answered', opened?.items?.length === 8 && opened.items.some(i => i.correct && i.answer) && opened.items.some(i => !i.correct && i.answer), JSON.stringify(opened)?.slice(0, 300));
await compare(phone, 'after the download');
{
    const draw = async (ask, topic) => (await ask('GET', `/api/nodes/${topic.id}/mastery-check/draw`)).body;
    const kinds = (d) => d.questions.map(q => (q.type === 'code' ? q.language : q.type)).sort().join();
    const [, , lamps, windows] = studied.topics;
    const closed = (n) => Array(n).fill('multiple_choice').join();
    const [there, here] = [await draw(onServer, lamps), await draw(phone.ask, lamps)];
    check('a check on the phone asks what the phone can mark: no open question, and no code', kinds(here) === closed(8), kinds(here));
    check('...says how many of the topic\'s questions wait for the computer, and how many there are', here.needsComputer === 4 && here.bankSize === 12 && there.bankSize === 12, JSON.stringify({ ...here, questions: undefined }));
    check('...and the computer asks all of them', there.needsComputer === undefined && there.questions.length === 10 && /short_answer|\bc\b/.test(kinds(there)), kinds(there));
    const both = await draw(phone.ask, windows);
    check('the check of a topic that compares two leaves them out of either', both.questions.length === 10 && kinds(both) === closed(10) && both.needsComputer === 4, JSON.stringify([kinds(both), both.needsComputer]));
}
console.log(`        ${Math.round(performance.now() / 1000)} s so far`);

// ============================================================================
section('5. the same answers, then every read again');
{
    const [, , c, d] = studied.topics;
    const both = async (label, method, path, body, headers) => {
        const [a, b] = await Promise.all([onServer(method, path, body, headers), phone.ask(method, path, body, headers)]);
        if (path === '/api/study-time') delete a.body.todayMs;
        const diff = b ? differences({ status: a.status, outcome: a.outcome, body: a.body }, { status: b.status, outcome: b.outcome, body: b.body }) : ['the phone says it needs the computer'];
        check(label, diff.length === 0, `\n            ${a.status} ${a.text.slice(0, 200)}\n            ${diff.slice(0, 8).join('\n            ')}`);
        return a;
    };
    let given = 0; // a second after the one before: two in one moment have no order the day's list could keep
    const as = (ago) => { const id = randomUUID(); return { id, headers: late(ago - 1000 * given++, id) }; };
    const rating = (card, n, { id, headers }) => ['PUT', `/api/ai/flashcards/${card}`, { rating: n, attemptId: id }, headers];
    const one = as(9 * MIN), two = as(8 * MIN), three = as(7 * MIN), undo = as(6 * MIN);
    const first = await both('a new card rated', ...rating(c.cards[0], 3, one));
    check('...and it is a review: the card is due later', first.outcome === 'recorded' && first.body?.review_count === 1, first.text.slice(0, 200));
    await both('the same rating sent again', ...rating(c.cards[0], 3, one));
    await both('a card known for days, forgotten', ...rating(studied.topics[0].cards[3], 1, two));
    await both('a third card, by mistake', ...rating(c.cards[1], 4, three));
    const back = await both('...and taken back', 'PUT', `/api/ai/flashcards/${c.cards[1]}`, { undo_answer: three.id }, undo.headers);
    check('...so it is new again', back.outcome === 'recorded' && back.body?.review_count === 0, back.text.slice(0, 200));
    const feed = (topic, kind, id, result) => { const a = as(5 * MIN); return ['POST', '/api/feed/consume', { key: `fi-${id}`, kind, feedItemId: id, nodeId: topic.id, attemptId: a.id, result }, a.headers]; };
    await both('a lesson part read', ...feed(c, 'lesson', c.parts[0], { read: true }));
    await both('a question of it, right', ...feed(c, 'question', c.asks[0], { correct: true, answer: 'de', gradedBy: 'local' }));
    await both('a question of it, wrong', ...feed(c, 'question', c.asks[1], { correct: false, answer: 'het', gradedBy: 'local' }));
    await both('its opening questions, skipped', 'POST', `/api/feed/nodes/${c.id}/pre-questions`, { outcome: 'skipped', items: [] }, as(5 * MIN).headers);
    const drill = as(4 * MIN);
    await both('a drill', 'POST', `/api/nodes/${c.id}/mastery/drill`, { score: 2, total: 3, attemptId: drill.id, drillKey: 'f0000abcd', items: [1, 2, 3].map(n => ({ k: `i0000000${n}`, c: n < 3 })) }, drill.headers);
    const failed = as(3 * MIN), passed = as(2 * MIN);
    const no = await both('a check, not passed', 'POST', `/api/projects/${studied.id}/mastery/mastery-check`, { ...checkOf(d, 3), attemptId: failed.id }, failed.headers);
    const yes = await both('a check, passed', 'POST', `/api/projects/${studied.id}/mastery/mastery-check`, { ...checkOf(c, 8), attemptId: passed.id }, passed.headers);
    check('...the one closes its topic, the other does not', no.body?.passed === false && yes.body?.passed === true, `${no.text.slice(0, 120)} | ${yes.text.slice(0, 120)}`);
    await both('written work marked by the learner', 'POST', `/api/paper/${c.paper}/self-grade`, { metCount: 2 }, as(2 * MIN).headers);
    await both('a topic marked done', 'PUT', `/api/nodes/${other.topics[1].id}`, { status: 'completed' }, as(MIN).headers);
    await both('a card reported', 'POST', '/api/item-reports', { ref: `card:${c.cards[3]}`, reason: 'wrong', surface: 'review' }, as(MIN).headers);
    await both('time studied', 'POST', '/api/study-time', { flushId: randomUUID(), entries: [{ nodeId: c.id, activity: 'cards', hour: isoAgo(0).slice(0, 13), ms: 3 * MIN }] }, as(MIN).headers);
    // Gone there, or of a course that is not here: the phone cannot tell, so the answer waits for the computer.
    const gone = await phone.ask('POST', '/api/feed/consume', { key: 'fi-1', kind: 'question', feedItemId: 999_999, nodeId: 999_999, attemptId: 'gone-1', result: { correct: true } }, late(MIN, 'gone-1'));
    check('an answer to a topic the phone has not is the computer\'s to take or refuse', gone === null, JSON.stringify(gone)?.slice(0, 200));
    // Drawn at the computer, which had written more questions since the download: the copy has six of the eight, all six answered right.
    const topic = studied.topics[0], whole = checkOf(topic, 6, 8);
    const stateOf = async () => { const { status, completed_at } = (await phone.ask('GET', `/api/projects/${studied.id}/nodes`)).body.find(n => n.id === topic.id); return JSON.stringify([status, completed_at, (await phone.ask('GET', `/api/projects/${studied.id}/mastery`))?.body]); };
    const before = await stateOf();
    for (const [what, asked] of [
        ['asked two questions this copy has not', whole.asked.map((a, i) => (i < 6 ? a : { ...a, index: 90 + i, uuid: randomUUID(), stem: `Written since ${i}` }))],
        ['names a bank this copy has not', whole.asked.map((a, i) => (i < 6 ? a : { ...a, quizId: 999_999 }))],
        ['has too few of its questions here', whole.asked.map((a, i) => (i < 3 ? a : { ...a, index: 90 + i, uuid: randomUUID(), stem: `Written since ${i}` }))],
    ]) {
        const a = as(MIN);
        const said = await phone.ask('POST', `/api/projects/${studied.id}/mastery/mastery-check`, { ...whole, asked, attemptId: a.id }, a.headers);
        check(`a check that ${what} is the computer's to judge`, said === null, said?.text.slice(0, 300));
    }
    check('...and nothing of it is counted here', await stateOf() === before, `${before.slice(0, 300)}\n            ${(await stateOf()).slice(0, 300)}`);
    // Nor may the questions this copy has say another outcome than the whole: a failed check would read as passed, or the other way round.
    for (const [what, right, known] of [['failed on the questions this copy has not', 4, (i) => i < 4], ['passed by them', 7, (i) => i > 3]]) {
        const a = as(MIN), sat = checkOf(topic, right, 8);
        const said = await phone.ask('POST', `/api/projects/${studied.id}/mastery/mastery-check`, { ...sat, asked: sat.asked.map((q, i) => (known(i) ? q : { ...q, index: 90 + i, uuid: randomUUID(), stem: `Written since ${i}` })), attemptId: a.id }, a.headers, { recorded: true });
        check(`one the computer has, ${what}, does not count here`, said === null && await stateOf() === before, said?.text.slice(0, 300));
    }
    // The computer has this one, and the copy was made before it: the phone may not show the topic as if it had not been done.
    const had = as(MIN), right = checkOf(topic, 8, 8), taken = { ...right, asked: right.asked.map((a, i) => (i < 6 ? a : { ...a, index: 90 + i, uuid: randomUUID(), stem: `Written since ${i}` })), attemptId: had.id };
    const [there, here] = [await onServer('POST', `/api/projects/${studied.id}/mastery/mastery-check`, taken, had.headers), await phone.ask('POST', `/api/projects/${studied.id}/mastery/mastery-check`, taken, had.headers, { recorded: true })];
    check('one the computer has already counts here, with the questions of it this copy has', there.status === 200 && JSON.stringify({ ...here?.body, evidence_id: 0 }) === JSON.stringify({ ...there.body, evidence_id: 0 }) && await stateOf() !== before, `${there.text.slice(0, 200)}\n            ${here?.text.slice(0, 200)}`);
}
await compare(phone, 'after the answers');
{
    const notices = (await phone.ask('GET', '/api/feed?limit=50')).body.items.filter(i => i.kind === 'notice');
    check('the stream says what it is made of here, and sends nobody to the settings of a model', notices.length === 1 && notices[0].message === AWAY, JSON.stringify(notices));
    const done = (await phone.ask('GET', `/api/feed?nodeId=${studied.topics[2].id}&limit=20`)).body.items.find(i => i.kind === 'revisit');
    check('a finished topic says that its lesson is written on the computer', done?.needsComputer === true && done.canWrite === false, JSON.stringify(done));
}

// ============================================================================
section('6. courses downloaded at different times');
{
    const [mine, theirs] = [studied.topics[3], other.topics[1]];
    const older = new Map();
    for (const id of everywhere) older.set(id, (await download(id)).text);
    // Given on the phone a minute apart, and taken by the computer. The time is of topics in both courses.
    const given = [];
    const give = async (method, path, body, node, card) => {
        const id = body.flushId ?? randomUUID(), now = Date.now();
        const name = (table, row) => [row, db.prepare(`SELECT uuid FROM ${table} WHERE id = ?`).pluck().get(row)];
        const sent = body.attemptId === undefined ? body : { ...body, attemptId: id };
        const request = [method, path, sent, { 'x-answer': JSON.stringify({ id, at: now - (30 - given.length) * MIN, sent: now, ...(node ? { node: name('nodes', node.id) } : {}), ...(card ? { card: name('flashcards', card) } : {}) }) }];
        given.push(request);
        return onServer(...request);
    };
    /** Given to a phone as its page does it (`asRequest` in engineClient.ts): the time it leaves is now, whenever that is. */
    const asGiven = ([method, path, body, headers]) => [method, path, body, { 'x-answer': JSON.stringify({ ...JSON.parse(headers['x-answer']), sent: Date.now() }) }];
    const said = [];
    for (const topic of [mine, theirs]) {
        const course = topic === mine ? studied : other;
        said.push(await give('PUT', `/api/ai/flashcards/${topic.cards[2]}`, { rating: 3 }, topic, topic.cards[2]));
        said.push(await give('POST', '/api/feed/consume', { key: `fi-${topic.parts[1]}`, kind: 'lesson', feedItemId: topic.parts[1], nodeId: topic.id, attemptId: '', result: { read: true } }, topic));
        said.push(await give('POST', `/api/projects/${course.id}/mastery/mastery-check`, { ...checkOf(topic, 6), attemptId: '' }, topic));
        said.push(await give('POST', '/api/item-reports', { ref: `card:${topic.cards[1]}`, reason: 'wrong', surface: 'review' }, topic));
    }
    said.push(await give('POST', '/api/study-time', { flushId: randomUUID(), entries: [mine, theirs].map(t => ({ nodeId: t.id, activity: 'reading', hour: isoAgo(2 * HOUR).slice(0, 13), ms: 4 * MIN })) }));
    check('the computer takes them', said.every(r => r.outcome === 'recorded'), said.map(r => `${r.status} ${r.outcome} ${r.text.slice(0, 80)}`).join(' | '));
    const newer = new Map();
    for (const id of everywhere) newer.set(id, (await download(id)).text);
    for (const [what, fresh] of [['neither course has them', []], ['only the first has them', [studied.id]], ['only the second has them', [other.id]], ['both have them', [studied.id, other.id]]]) {
        const held = everywhere.map(id => (fresh.includes(id) ? newer : older).get(id));
        const first = await phoneWith(held);
        // From what that one has filled, which has to say too which answers are in it.
        const two = await phoneWith(held, first.filled);
        await first.close();
        const replies = [];
        for (const request of given) replies.push(await two.ask(...asGiven(request)));
        await compare(two, `${what}, and all are given to the phone`);
        const [a, b] = [fresh.includes(studied.id), fresh.includes(other.id)];
        const theComputers = [a, a, a, a, b, b, b, b, a && b];
        check('...which leaves to the computer the reply to those it has', replies.every((r, i) => (r === null) === theComputers[i]) && replies.every(r => !r || r.status < 300), replies.map(r => r && r.status).join());
        await two.close();
    }
    copies.clear();
    for (const id of everywhere) copies.set(id, { text: newer.get(id) });
}

// ============================================================================
section('7. what only the computer can do');
{
    // Everything being studied is here, and the course put away is not: the pace of both is not to be told from these.
    const most = await phoneWith([sampleId, studied.id, other.id].map(id => copies.get(id).text));
    const header = (await most.ask('GET', '/api/feed/header')).body, there = (await onServer('GET', '/api/feed/header')).body;
    check('without a course that was put away, the day is counted and no date is judged', header.stats && differences(there.stats, header.stats).length === 0 && there.deadline && header.deadline === null, JSON.stringify([there, header]).slice(0, 400));
    const pace = (await most.ask('GET', `/api/projects/${studied.id}/pace`)).body, paceThere = (await onServer('GET', `/api/projects/${studied.id}/pace`)).body;
    check('...nor any pace', paceThere.verdict && paceThere.verdict.band !== 'learning' && pace.verdict === null && pace.learnerPace === null, JSON.stringify([paceThere.verdict?.band, pace.verdict]));
    const coursesIn = async (ask) => new Set((await ask('GET', '/api/feed?limit=50')).body.items.map(i => i.projectId ?? i.card?.project_id).filter(Boolean));
    const [served, servedThere] = [await coursesIn(most.ask), await coursesIn(onServer)];
    check('...and no course the computer serves waits its turn for it', servedThere.size > 1 && [...servedThere].every(id => served.has(id)), JSON.stringify([[...servedThere], [...served]]));
    await most.close();
    const thrown = course('Thrown away', '', ['Ape']);
    await rate(thrown.topics[0].cards[0], 3, 2 * DAY);
    await onServer('DELETE', `/api/projects/${thrown.id}`);
    check('a course thrown away with reviews in it is one the phone cannot have', (await download(studied.id)).body.library.includes(thrown.id));

    const only = await phoneWith([(await download(studied.id)).text]);
    // Written out here, not taken from the engine's own list (across.js).
    await compare(only, 'one course of three, without what counts them all', {
        courses: [studied.id], least: 100,
        expected: (body, url) => {
            const path = url.split('?')[0];
            const header = (h) => ({ date: h.date, stats: null, catchUp: { active: false, overdueLeaves: 0, projects: [] }, deadline: null, away: false });
            if (/^\/api\/feed\?limit=/.test(url)) return SKIP; // read below
            // A head start from a topic that is not here is not told of.
            const known = (all) => Object.fromEntries(Object.entries(all).filter(([, t]) => t.sources.some(s => s.project_id === studied.id)));
            if (path === '/api/feed') return { ...hereOnly(body, url), header: header(body.header), transfers: known(body.transfers) };
            if (path === '/api/feed/header') return header(body);
            if (path === '/api/today/activity') return ONLY_THERE;
            if (path === '/api/flashcards/due') return body.filter(c => studied.topics.some(t => t.cards.includes(c.id)));
            if (path === '/api/schedule/overview') return { ...body, projects: body.projects.filter(p => p.id === studied.id).map(p => ({ ...p, verdict: null })) };
            if (path.endsWith('/pace')) return { ...body, verdict: null, learnerPace: null, weekSoFar: null, workSoFar: null };
            return hereOnly(body, url);
        },
    });
    const silent = async (label, ...request) => { const r = await only.ask(...request); check(label, r === null, JSON.stringify(r)?.slice(0, 200)); };
    const stream = (await only.ask('GET', '/api/feed?limit=50')).body;
    // A flashcard names its course inside the card; a notice is of no course.
    const courses = stream.items.filter(i => i.kind !== 'notice').map(i => i.projectId ?? i.card?.project_id);
    check('...and its stream is of that course alone', courses.length > 10 && courses.every(id => id === studied.id) && stream.header.stats === null,
        `${courses.length} ${JSON.stringify([...new Set(courses)])} ${JSON.stringify(stream.header)}`);
    await silent('a course that was not downloaded is not "gone"', 'GET', `/api/projects/${other.id}/nodes`);
    await silent('...nor empty', 'GET', `/api/feed?projectId=${other.id}`);
    await silent('...nor are the cards of its topics', 'GET', `/api/ai/flashcards/${other.topics[0].id}`);
    await silent('...nor is a topic of it', 'GET', `/api/nodes/${other.topics[0].id}/mastery`);
    await silent('...and its cards take no rating here', 'PUT', `/api/ai/flashcards/${other.topics[0].cards[0]}`, { rating: 3 }, late(0));
    await silent('a model is asked on the computer', 'POST', '/api/ai/flashcards', { nodeId: studied.topics[0].id });
    await silent('a course is changed there', 'PUT', `/api/projects/${studied.id}`, { name: 'Another name' });
    await silent('...and deleted there', 'DELETE', `/api/projects/${studied.id}`);
    await silent('an address nobody has', 'GET', '/api/nothing-here');
    const still = await only.ask('GET', `/api/projects/${studied.id}`);
    check('none of that changed the copy', still?.body?.name === 'Dutch articles', JSON.stringify(still)?.slice(0, 200));
    await only.close();
}

// ============================================================================
section('8. some of the courses');
{
    // A library of its own, for what is said here depends on every course in it.
    db.prepare('DELETE FROM projects').run();
    /** A course begun ten weeks ago: `done` topics finished in each of the last five weeks, and `open` ones with a lesson each. */
    const begun = (name, { done = 0, open = 0, due = null, status = 'active' }) => {
        const id = insert('projects', { name, status, content_language: 'en', start_date: due === null ? null : day(-60), deadline: due === null ? null : day(due), study_days: [1, 2, 3, 4, 5, 6, 7], created_at: isoAgo(75 * DAY) });
        const part = insert('nodes', { project_id: id, title: 'Section', position: 0 });
        const topic = (title, position, row = {}) => insert('nodes', { project_id: id, parent_id: part, title, position, ...row });
        for (let i = 0; i < done * 5; i++) topic(`${name} done ${i}`, i, { status: 'completed', completed_at: isoAgo((2 + 7 * Math.floor(i / done)) * DAY) });
        const topics = Array.from({ length: open }, (_, i) => topic(`${name} ${i}`, 100 + i));
        for (const node_id of topics) insert('feed_items', { node_id, kind: 'lesson', seq: 1, content: 'Text.', meta: { partIndex: 1, partCount: 1 } });
        return { id, name, topics };
    };
    const holding = async (...those) => phoneWith(await Promise.all(those.map(async c => (await download(c.id)).text)));
    const feedOf = async (ask, query = '') => (await ask('GET', `/api/feed?limit=50${query}`)).body.items;
    const noticesOf = async (...of) => (await feedOf(...of)).filter(i => i.kind === 'notice').map(i => i.message);
    const servedOf = async (ask) => new Set((await feedOf(ask)).map(i => i.projectId ?? i.card?.project_id).filter(Boolean));

    // One finished, one with nothing in it yet, one with its cards for today done; and a card due in a course that is not here.
    const finished = begun('Finished', { done: 1 }), empty = { id: insert('projects', { name: 'Empty', content_language: 'en' }), name: 'Empty' }, dayDone = begun('Cards', { done: 1 }), waits = begun('Waits', { done: 1 });
    const cardIn = (c) => insert('flashcards', { node_id: db.prepare('SELECT MIN(id) FROM nodes WHERE project_id = ? AND parent_id IS NOT NULL').pluck().get(c.id), front: `Of ${c.name}`, back: 'back' });
    const due = cardIn(waits);
    db.prepare('UPDATE flashcards SET state = 2, stability = 3, difficulty = 5, review_count = 2, last_reviewed = ?, next_review = ? WHERE id = ?').run(isoAgo(4 * DAY), isoAgo(DAY), due);
    cardIn(dayDone);
    setSetting('deck_new_per_day', '0');
    check('the computer has a review to do', (await feedOf(onServer)).some(i => i.card?.id === due), JSON.stringify(await feedOf(onServer)).slice(0, 300));
    const HERE = "That's everything for now from the courses on this device. Your other courses are on your computer.";
    for (const [c, what] of [[finished, 'finished'], [empty, 'still empty'], [dayDone, 'done for today']]) {
        const p = await holding(c);
        const home = await noticesOf(p.ask);
        check(`a phone whose one course is ${what} does not say that there is nothing left`, home.length === 1 && home[0] === HERE, JSON.stringify(home));
        const [own, there] = await Promise.all([p.ask, onServer].map(ask => noticesOf(ask, `&projectId=${c.id}`)));
        check(`...and of that course it says what the computer does: "${there[0]?.slice(0, 40)}..."`, there.length === 1 && JSON.stringify(own) === JSON.stringify(there), JSON.stringify([own, there]));
        await p.close();
    }
    setSetting('deck_new_per_day', '20');
    {
        // Put away on the computer, which has another one being studied. Its stream is no other than that of a phone with nothing to study.
        const p = await holding(begun('Put away', { done: 1, open: 1, status: 'archived' }));
        const home = await noticesOf(p.ask);
        check('a phone whose one course is put away does not say that there is none to study', home.length === 1 && home[0] === HERE, JSON.stringify(home));
        check('...once: the next page brings nothing', (await feedOf(p.ask, '&exclude=notice-clear')).length === 0, JSON.stringify(await feedOf(p.ask, '&exclude=notice-clear')));
        await p.close();
    }
    db.prepare('DELETE FROM projects').run();
    {
        // Nothing left in it but the look back, or before an exam the practice exam. Both are drawn and sat on the computer.
        const learnt = begun('Learnt', { done: 1 });
        for (const { id } of db.prepare("SELECT id FROM nodes WHERE project_id = ? AND status = 'completed'").all(learnt.id)) insert('quizzes', { node_id: id, title: 'Bank', questions: [1, 2, 3].map(n => mcQ(`Of ${id}, ${n}`)) });
        for (const [offered, exam] of [['look_back', { deadline: null, deadline_fixed: 0 }], ['mock', { deadline: day(10), deadline_fixed: 1 }]]) {
            db.prepare('UPDATE projects SET look_back_skipped_at = ?, deadline = @deadline, deadline_fixed = @deadline_fixed WHERE id = ?').run(isoAgo(15 * DAY), learnt.id, exam);
            const there = await feedOf(onServer), p = await holding(learnt), here = await feedOf(p.ask);
            check(`the computer's offer of a ${offered.replace('_', ' ')} is not made on the phone, which says that nothing is left`, there.some(i => i.offer?.kind === offered) && here.length === 1 && here[0].key === 'notice-clear', JSON.stringify([there, here]).slice(0, 600));
            await p.close();
        }
    }
    db.prepare('DELETE FROM projects').run();

    // Days off are the learner's in every course; days away are told from what was studied in all of them.
    {
        const still = begun('Still', { open: 1 }), busy = begun('Busy', { open: 1 });
        const reviewed = (c, i, ago) => {
            const card = insert('flashcards', { node_id: c.topics[0], front: `${c.name} ${i}`, back: 'back', state: 2, stability: 3, difficulty: 5, review_count: 2, last_reviewed: isoAgo(ago), next_review: isoAgo(ago / 2) });
            insert('review_log', { card_id: card, rating: 3, state_before: 2, reviewed_at: isoAgo(ago), source: 'app' });
        };
        for (let i = 0; i < 40; i++) reviewed(still, i, (9 + i % 20) * DAY);
        reviewed(busy, 0, DAY);
        /** What is asked for today: the cards of the one course, and whether Today waits for a card about days off. */
        const asked = async (ask, c = still) => [(await ask('GET', `/api/projects/${c.id}/flashcards/due`)).body.length, (await ask('GET', '/api/feed/header')).body.away, (await ask('GET', '/api/feed?limit=50')).body.header.away].join();
        const on = async (...those) => { const p = await holding(...those); const got = await asked(p.ask); await p.close(); return got; };
        const all = [await asked(onServer), await on(still), await on(still, busy)];
        check('a course left alone while another was studied is not days away', all.every(a => a === '40,false,false'), all.join(' | '));

        await onServer('POST', '/api/breaks', { first: day(0), last: day(1) });
        const off = [await asked(onServer), await on(still), await on(still, busy)];
        check('on a day off nothing is asked for on the phone either, and Today waits for no card', off.join(' | ') === '0,true,true | 0,false,false | 0,false,false', off.join(' | '));
        {
            const read = begun('Read', { done: 1 }), REST = 'Nothing is planned and your reviews wait.';
            db.prepare('UPDATE flashcards SET state = 2, stability = 3, difficulty = 5, review_count = 2, last_reviewed = ?, next_review = ? WHERE id = ?').run(isoAgo(4 * DAY), isoAgo(DAY), cardIn(read));
            const p = await holding(read), said = [await noticesOf(onServer, `&projectId=${read.id}`), await noticesOf(p.ask, `&projectId=${read.id}`), await noticesOf(p.ask)];
            check('...and that it is a day off is said, also with some of the courses', said.every(s => s.length === 1 && s[0] === REST), JSON.stringify(said));
            await p.close();
            db.prepare('DELETE FROM projects WHERE id = ?').run(read.id);
        }
        await onServer('DELETE', `/api/breaks/${(await onServer('GET', '/api/breaks')).body.breaks[0].id}?whole=1`);

        setSetting('catch_up', JSON.stringify({ gap: day(-9), from: day(0), perDay: 12 }));
        const back = [await asked(onServer), await on(still), await on(still, busy)];
        check('while the computer shares out what waited, the phone asks for no more a day', back.join(' | ') === '12,true,true | 12,false,false | 12,false,false', back.join(' | '));
        {
            // Nothing waits in this one, and what waits in the other is not seen here.
            const none = begun('None waits', { open: 1 });
            for (let i = 0; i < 3; i++) insert('flashcards', { node_id: none.topics[0], front: `New ${i}`, back: 'back' });
            const p = await holding(none), fresh = async (ask) => JSON.stringify((await ask('GET', `/api/projects/${none.id}/deck/queue`)).body).match(/New \d/g)?.length ?? 0;
            await asked(p.ask, none);
            const during = [await fresh(onServer), await fresh(p.ask)];
            await p.close();
            setSetting('catch_up', '');
            const after = await fresh(onServer);
            check('...and a course in which nothing waits does not end it: new cards wait there too', during.join() === '0,0' && after === 3, `${during}, then ${after}`);
        }
    }
    db.prepare('DELETE FROM projects').run();

    // Two with a date, which their own record gives no pace for: the learner's is in a course since put away.
    const near = begun('Near', { done: 1, open: 6, due: 14 }), far = begun('Far', { open: 6, due: 60 });
    begun('Away', { done: 6, status: 'archived' });
    const names = (ids) => [near, far].filter(c => ids.has(c.id)).map(c => c.name).join();
    {
        const p = await holding(near, far);
        const [there, here] = [await servedOf(onServer), await servedOf(p.ask)];
        check('no course the computer serves waits its turn on a phone without the one put away', names(there) === 'Near,Far' && names(here) === names(there), `${names(there)}, the phone ${names(here)}`);
        await p.close();
    }
    // The other way round: the computer holds one back, and what is overdue in it is not work to catch up on.
    db.prepare('DELETE FROM projects WHERE id NOT IN (?, ?)').run(near.id, far.id);
    begun('Away', { done: 1, status: 'archived' });
    db.prepare('UPDATE projects SET start_date = NULL, deadline = NULL WHERE id = ?').run(far.id);
    db.prepare(`UPDATE nodes SET scheduled_start = ?, scheduled_end = ? WHERE id IN (${far.topics.join()})`).run(day(-20), day(-10));
    {
        const p = await holding(near, far);
        const [there, here] = [(await onServer('GET', '/api/feed/header')).body, (await p.ask('GET', '/api/feed/header')).body];
        const inStream = (await p.ask('GET', '/api/feed?limit=50')).body.header;
        check('topics of a course the computer holds back are not called late', there.catchUp.active === false && [here, inStream].every(h => h.catchUp.active === false && h.catchUp.overdueLeaves === 0), JSON.stringify([there.catchUp, here.catchUp, inStream.catchUp]));
        await p.close();
    }

    // A card that asks with a picture or a sound: that is a file, and files are not in a download.
    {
        const shown = begun('Shown', { done: 1, open: 1 }), [node_id] = shown.topics;
        const on = (kind, more = {}) => JSON.stringify({ front: [{ hash: 'c'.repeat(64), kind, ...more }], back: [] });
        const ofKind = {
            words: { front: 'In words' }, illustrated: { front: 'With a picture beside it', media: on('image') },
            photo: { front: '', media: on('image', { prompt: true }), photo_uuid: randomUUID() }, covered: { front: 'The bicycle', media: on('image'), covers: JSON.stringify({ v: 1, ask: 1, hide: 'all', shapes: [] }), cover_set: 's' }, sound: { front: '', media: on('sound') },
        };
        const met = { state: 2, stability: 3, difficulty: 5, review_count: 2, last_reviewed: isoAgo(4 * DAY), next_review: isoAgo(DAY) };
        const due = Object.values(ofKind).map(c => insert('flashcards', { node_id, back: 'back', ...c, ...met })), unseen = Object.values(ofKind).map(c => insert('flashcards', { node_id, back: 'back', ...c, ...(c.photo_uuid && { photo_uuid: randomUUID() }) }));
        const p = await holding(shown);
        /** The cards each place asks, and the number each place says. */
        const asks = async (ask) => {
            const get = async (path) => (await ask('GET', path)).body;
            const [all, own, queue, deck, dashboard, courses, stream] = await Promise.all(['/api/flashcards/due', `/api/projects/${shown.id}/flashcards/due`, `/api/projects/${shown.id}/deck/queue`, `/api/projects/${shown.id}/deck`, `/api/projects/${shown.id}/study-dashboard`, '/api/projects', `/api/feed?projectId=${shown.id}&limit=50`].map(get));
            const ids = (cards) => cards.map(c => c.id).sort((a, b) => a - b).join();
            return {
                sessions: [all, own, queue.cards].map(ids), stream: ids(stream.items.filter(i => i.card).map(i => i.card)),
                due: [deck.dueReviews, dashboard.flashcardSummary?.dueCount, courses.find(c => c.id === shown.id).due_flashcard_count], fresh: deck.newAvailable, cards: [deck.totals.cards, deck.askable], behind: deck.behind,
            };
        };
        const [there, here] = [await asks(onServer), await asks(p.ask)], inWords = [...due.slice(0, 2), ...unseen.slice(0, 2)].join();
        check('the computer asks every card, with its picture or sound', there.sessions.every(s => s === [...due, ...unseen].join()) && there.due.every(n => n === 5) && there.fresh === 5, JSON.stringify(there));
        check('a phone asks those with words on their front, in a session and in the stream', here.sessions.every(s => s === inWords) && here.stream === inWords, JSON.stringify([here, inWords]));
        check('...and says that many are due, and that many new', here.due.every(n => n === 2) && here.fresh === 2 && here.behind === 6 && there.behind === 0, JSON.stringify(here));
        check('...of a course with as many cards as ever, and how many of them it can ask', here.cards.join() === '10,4' && there.cards.join() === '10,10', JSON.stringify([here.cards, there.cards]));
        await p.close();
        const withFiles = await phoneWith([(await download(shown.id)).text], undefined, ['c'.repeat(64)]), has = await asks(withFiles.ask);
        check('a phone that has their files asks every card, as the computer does', JSON.stringify(has) === JSON.stringify(there), JSON.stringify(has));
        await withFiles.close();
        // What waits is shared out over days: the picture cards, owed the longest, take no part of a day's share there.
        db.prepare('DELETE FROM flashcards').run();
        const owes = (front, days) => insert('flashcards', { node_id, front, back: 'back', media: front ? null : on('sound'), ...met, next_review: isoAgo(days * DAY) });
        for (let i = 0; i < 3; i++) owes('', 20 + i);
        const inTurn = [owes('First', 9), owes('Second', 8), owes('Third', 7)];
        setSetting('catch_up', JSON.stringify({ gap: day(-9), from: day(0), perDay: 2 }));
        const plan = await holding(shown), share = await asks(plan.ask);
        const ahead = (await plan.ask('GET', `/api/projects/${shown.id}/deck`)).body.forecast.days;
        check('while catching up, a phone gives a day its share of the cards it can ask', share.sessions.every(s => s === inTurn.slice(0, 2).join()) && share.stream === inTurn.slice(0, 2).join() && share.due.every(n => n === 2), JSON.stringify(share));
        check('...and foresees no others', ahead[0] === 2 && ahead.reduce((a, b) => a + b, 0) === 3, JSON.stringify(ahead));
        await plan.close();
        setSetting('catch_up', '');
        db.prepare("DELETE FROM flashcards WHERE front <> ''").run();
        // A line before its words is still words.
        const worded = ['\n', '\u00a0'].map(blank => insert('flashcards', { node_id, front: `${blank}Word`, back: 'back', ...met }));
        const odd = await holding(shown), both = await asks(odd.ask);
        check('a front that begins with an empty line or a wide space is asked and counted', both.sessions.every(s => s === worded.join()) && both.due.every(n => n === 2), JSON.stringify(both));
        await odd.close(); db.prepare('UPDATE flashcards SET next_review = ?').run(isoAgo(-7 * DAY));
        const later = await holding(shown), topicSays = (await later.ask('GET', `/api/feed?nodeId=${node_id}&limit=50`)).body.topicCards;
        check('a card with a picture or a sound that is due another day does not wait for the computer', (await asks(later.ask)).behind === 0 && topicSays?.total === 2 && !topicSays.behind, JSON.stringify(topicSays));
        await later.close(); db.prepare('UPDATE flashcards SET next_review = ?').run(isoAgo(DAY));
        db.prepare('DELETE FROM flashcards WHERE id IN (?, ?)').run(...worded);
        db.prepare("UPDATE nodes SET status = 'completed' WHERE id = ?").run(node_id);
        const bare = await holding(shown), said = await noticesOf(bare.ask, `&projectId=${shown.id}`);
        check('with only sounds left to ask, a phone says what they wait for', said.length === 1 && said[0] === 'Cards that ask with a picture or a sound wait for your computer.', JSON.stringify(said));
        await bare.close();
        db.prepare('DELETE FROM projects WHERE id = ?').run(shown.id);
    }

    // ========================================================================
    section('9. a library that syncs');
    // Two devices' time on one topic, in one hour and at one thing, is two rows there.
    const [topic] = near.topics, hour = isoAgo(HOUR).slice(0, 13);
    const studiedFor = (ms) => ['POST', '/api/study-time', { flushId: randomUUID(), entries: [{ nodeId: topic, activity: 'cards', hour, ms }] }, late(MIN)];
    await onServer(...studiedFor(4 * MIN));
    enableSync(db);
    insert('study_time', { node_id: topic, hour, activity: 'cards', active_ms: 5 * MIN, device: randomUUID(), uuid: randomUUID() });
    const p = await holding(near).catch(err => ({ ask: async () => ({ status: 0, body: err.message }), close() { } }));
    const read = () => Promise.all([onServer, p.ask].map(async ask => (await ask('GET', `/api/study-time/nodes/${topic}`)).body));
    const [before, opened] = await read();
    check('a course that two devices studied in the same hour opens, with the time of both', JSON.stringify(before).includes(String(9 * MIN)) && differences(before, opened).length === 0, JSON.stringify([before, opened]).slice(0, 400));
    const more = studiedFor(3 * MIN), taken = await Promise.all([onServer(...more), p.ask(...more)]);
    const [after, here] = await read();
    check('...and takes more of that hour', taken.every(r => r.status === 200) && JSON.stringify(after).includes(String(12 * MIN)) && differences(after, here).length === 0, JSON.stringify([taken.map(r => r.status), after, here]).slice(0, 400));
    await p.close();
}

await phone.close();
check('every row of every download went in, and no engine complained', complaints.length === 0, complaints.slice(0, 5).join('\n        '));
server.close();
server.closeAllConnections();
db.close();
rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
