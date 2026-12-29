// tools/keep-read-lessons-gates.mjs — a lesson the learner read is kept.
//
// Run:  node tools/keep-read-lessons-gates.mjs [--server <dir>]
//
// A finished topic's lesson was deleted at the next start (the startup sweep
// took every feed row of a closed topic), so Study on it wrote a new lesson:
// a model call, and text the learner had never seen in place of the text
// they read. A course update took the outline of a lesson half read, and a
// rewrite of a reported part took the old text out before the new one
// existed. This asserts, against the REAL routes on a scratch library and a
// stub model on loopback (nothing billed, nothing leaves the machine), across
// a real restart (a second process opening the same library):
//
//   1. after the restart, a finished topic's read parts and its outline are
//      there, word for word and in order, and a skipped topic's too; its
//      unanswered question and its paper exercise are gone; an outline with
//      no part written from it stays too;
//   2. Study on the finished topic shows those parts, read-only, with no model
//      call and nothing written (no evidence, no mastery, no status, no feed
//      row, no log); a topic finished before parts were kept shows its
//      Overview and offers to write the lesson; Practice draws from the
//      topic's own bank and never writes one;
//   3. the next topic's writer is handed the parts as read (`courseNeighbourhood`);
//   4. a topic's first part links to the previous topic when that one has
//      parts saved, and not otherwise;
//   5. a course update keeps the outline of a lesson the learner started;
//   6. a reported part written again: a failed write leaves the old text in
//      its slot, a written one takes the slot and keeps the old text as its
//      previous version, never shown;
//   7. "Write a new version" on a finished topic writes its parts again, and
//      nothing else (no questions); "Write the lesson" on one with none saved
//      writes it; the new parts stay the topic's lesson (read, handed to the
//      next topic's writer, kept by a later course update), and a version
//      asked with no writer left on it offers the press again;
//   8. on the page, each new part replaces the old one in place, and a first
//      lesson replaces the Overview (`placeSaved`, src/utils/feedPlacement.ts).
//
// Expected texts are the fixture's literals, never read back through the code
// under test. `--server <dir>` runs the same cases against another copy of
// server/ (the pre-change code, e.g. `git archive origin/main server | tar -x
// -C temp/main`); it is expected to FAIL.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';

const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const phase = argOf('--phase');
const serverDir = argOf('--server');
const B = serverDir
    ? pathToFileURL(resolve(serverDir) + '/').href
    : new URL('../server/', import.meta.url).href;

// ---- the two processes ---------------------------------------------------------------
// The startup sweep runs when the library is opened, so the restart is a
// second process: the first writes the fixture and exits, the second opens
// the same file and checks.
if (!phase) {
    const scratch = mkdtempSync(join(tmpdir(), 'keep-read-lessons-gates-'));
    const env = { ...process.env, DB_PATH: join(scratch, 'test.db'), VAULT_ROOT: join(scratch, 'vault'), DATA_DIR: scratch };
    const self = fileURLToPath(import.meta.url);
    const pass = serverDir ? ['--server', serverDir] : [];
    let code = 1;
    try {
        const seed = spawnSync(process.execPath, [self, '--phase', 'seed', ...pass], { env, stdio: 'inherit' });
        if (seed.status !== 0) { console.log('the fixture could not be written'); process.exit(1); }
        code = spawnSync(process.execPath, [self, '--phase', 'check', ...pass], { env, stdio: 'inherit' }).status ?? 1;
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
    process.exit(code);
}

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 500)}` : ''}`); }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 15000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        if (fn()) return true;
        await sleep(50);
    }
    return !!fn();
}

// ---- the fixture: literal texts, one course in course order ---------------------------
const COURSE = 'Waves gate course';
const T = {
    A: 'Describing a wave',   // finished: two parts read, a bank
    B: 'Wave behaviour',      // skipped: one part read, no bank
    C: 'Sound waves',         // open: part 1 written, not read
    D: 'Echoes',              // open: part 1 read, part 2 written
    E: 'Heat transfer',       // finished before parts were kept: an outline, no part
    F: 'Pressure',            // open: part 1 written, not read
};
const OVERVIEW = (title) => `Overview of ${title.toLowerCase()}: what it is and why it matters.`;
const A1 = 'PART-A1 A wave carries energy from one place to another; the rope only moves up and down.';
const A2 = 'PART-A2 The amplitude is the height of a crest above the middle line of the wave.';
const B1 = 'PART-B1 A wave that meets a wall bounces back: that is reflection.';
const C1 = 'PART-C1 Sound is a pressure wave travelling through air.';
const D1 = 'PART-D1 An echo is a sound reflected back to the listener.';
const D2 = 'PART-D2 The delay of an echo tells you how far away the wall is.';
const F1 = 'PART-F1 Pressure is force spread over an area.';
const READ_AT = '2026-11-20T10:00:00.000Z';
const BANK = Array.from({ length: 8 }, (_, i) => ({
    question: `BANK-${i}: which quantity is the height of a crest?`,
    type: 'multiple_choice', options: ['amplitude', 'wavelength', 'frequency', 'speed'], correct_answer: 'amplitude',
    explanation: 'The height of a crest is the amplitude.',
}));

// The stub's lesson: what a part written again reads.
const STUB_LESSON = 'A wave carries energy from one place to another without carrying matter along with it. '
    + 'Think of a rope tied to a wall: you flick one end, a bump runs along the rope, and yet every piece of the rope only moves up and down. '
    + 'The height of the bump is the amplitude, the distance from one crest to the next is the wavelength, and the number of crests '
    + 'passing a point each second is the frequency. Multiply the wavelength by the frequency and you get the speed of the wave.';

if (phase === 'seed') {
    const { default: db } = await import(`${B}database.js`);
    if (db.name !== process.env.DB_PATH) { console.log(`refusing to run: the database is ${db.name}`); process.exit(1); }
    const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    setSetting.run('ai_enabled', 'false');
    setSetting.run('time_zone', 'UTC');

    // Installed from a course file, so a later edition can update it.
    const { createApp } = await import(`${B}app.js`);
    const server = createServer(createApp());
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const uuid = (n) => `00000000-0000-4000-a000-${String(n).padStart(12, '0')}`;
    const topic = (key, n, extra = {}) => ({ title: T[key], uuid: uuid(n), description: OVERVIEW(T[key]), ...extra });
    const file = {
        exported_at: '2026-11-01T09:00:00.000Z',
        project: { name: COURSE, uuid: uuid(1), version: '1', description: 'Waves and what they carry' },
        nodes: [{ title: 'Unit 1', uuid: uuid(2), children: [
            topic('A', 10, { questions: BANK.map((q, i) => ({ ...q, uuid: uuid(100 + i) })) }),
            topic('B', 11), topic('C', 12), topic('D', 13), topic('E', 14), topic('F', 15),
        ] }],
    };
    const res = await fetch(`${base}/api/import`, { method: 'POST', headers: { 'content-type': 'application/json', connection: 'close' }, body: JSON.stringify(file) });
    const body = await res.json().catch(() => ({}));
    server.closeAllConnections();
    await new Promise(r => server.close(r));
    if (res.status !== 200 || !body.id) { console.log(`install failed: ${res.status} ${JSON.stringify(body)}`); process.exit(1); }
    const pid = body.id;
    const { setProjectTeaches } = await import(`${B}nodeRole.js`);
    setProjectTeaches(pid, true);

    const id = (key) => db.prepare('SELECT id FROM nodes WHERE project_id = ? AND title = ?').get(pid, T[key]).id;
    const plan = (key, titles) => db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'plan', 0, ?, '{}', 'internal')")
        .run(id(key), JSON.stringify({ parts: titles.map(title => ({ title, focus: title })) }));
    const part = (key, i, count, text, read) => db.prepare(`
        INSERT INTO feed_items (node_id, kind, seq, content, meta, status, consumed_at) VALUES (?, 'lesson', ?, ?, ?, ?, ?)
    `).run(id(key), i * 2 - 1, text, JSON.stringify({ partIndex: i, partCount: count, partTitle: `${T[key]} part ${i}`, generated_by: 'gate-model' }),
        read ? 'consumed' : 'ready', read ? READ_AT : null);
    const question = (key, seq, read) => db.prepare(`
        INSERT INTO feed_items (node_id, kind, seq, content, meta, status, consumed_at, result) VALUES (?, 'question', ?, ?, '{}', ?, ?, ?)
    `).run(id(key), seq, JSON.stringify({ ...BANK[0], question: `FEED-Q${seq} on ${T[key]}?` }),
        read ? 'consumed' : 'ready', read ? READ_AT : null, read ? JSON.stringify({ correct: true }) : null);

    plan('A', ['What moves', 'Measuring it']);
    part('A', 1, 2, A1, true); question('A', 2, true); part('A', 2, 2, A2, true); question('A', 4, false);
    db.prepare(`INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'practice', 100, ?, '{}', 'ready')`)
        .run(id('A'), JSON.stringify({ brief: 'PAPER-A', rubric: [{ id: 'r1', point: 'x', weight: 1 }] }));
    plan('B', ['Reflection']);
    part('B', 1, 1, B1, true);
    plan('C', ['Pressure waves', 'Speed of sound']);
    part('C', 1, 2, C1, false);
    plan('D', ['Reflected sound', 'Distance']);
    part('D', 1, 2, D1, true); part('D', 2, 2, D2, false);
    plan('E', ['Conduction', 'Convection']);
    plan('F', ['Force and area', 'Units']);
    part('F', 1, 2, F1, false);

    const close = db.prepare('UPDATE nodes SET status = ?, completed_at = ? WHERE id = ?');
    close.run('completed', READ_AT, id('A'));
    close.run('skipped', READ_AT, id('B'));
    close.run('completed', READ_AT, id('E'));
    db.prepare("UPDATE nodes SET status = 'in_progress' WHERE id IN (?, ?)").run(id('C'), id('D'));
    db.close();
    // A moment for the app's closing handles first: an exit while one is still
    // closing trips a libuv assertion on Windows.
    await new Promise(r => setTimeout(r, 300));
    process.exit(0);
}

// ---- phase: check (the restart) ---------------------------------------------------------
const stageOf = (system) =>
    system.includes('curriculum designer') ? 'outline'
    : system.includes('writing ONE segment') ? 'lesson'
    : system.includes('You write ONE question that checks') ? 'question'
    : system.includes('checking a question before it is shown') ? 'verify'
    : system.includes('checking ONE segment of a lesson') ? 'audit'
    : system.includes('You set ONE exercise the learner will work through BY HAND') ? 'practice'
    : 'other';
const STUB_QUESTION = {
    question: 'What does a wave carry from one place to another?',
    type: 'multiple_choice', options: ['Energy', 'Matter', 'Air', 'Water'], correct_answer: 'Energy',
    explanation: 'Each piece of the rope only moves up and down; the energy travels along it.',
};
function answer(stage) {
    if (stage === 'outline') return JSON.stringify({ parts: [
        { title: 'What moves', focus: 'Energy travels, matter stays' },
        { title: 'Measuring it', focus: 'Amplitude, wavelength, frequency' },
    ] });
    if (stage === 'lesson') return STUB_LESSON;
    if (stage === 'question') return JSON.stringify(STUB_QUESTION);
    if (stage === 'verify') return JSON.stringify({ verdict: 'ok', answer: STUB_QUESTION.correct_answer, reason: 'agrees', eliminable: 0 });
    if (stage === 'audit') return JSON.stringify({ verdict: 'ok', quote: '', reason: '' });
    return null;
}
const calls = [];
// A part title: its lesson call is refused while set (the other topics write on).
let failLessonsFor = null;
const stub = createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
        if (req.url.endsWith('/models')) {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ data: [{ id: 'stub-model' }] }));
        }
        const body = (() => { try { return JSON.parse(raw || '{}'); } catch { return {}; } })();
        const msgs = body.messages || [];
        const system = msgs.find(m => m.role === 'system')?.content || '';
        const user = msgs.filter(m => m.role === 'user').map(m => m.content).join('\n');
        const stage = stageOf(system);
        calls.push({ stage, user });
        const content = stage === 'lesson' && failLessonsFor && user.includes(failLessonsFor) ? null : answer(stage);
        if (content == null) {
            res.writeHead(400, { 'content-type': 'application/json' });
            return res.end('{"error":{"message":"stub: refused"}}');
        }
        if (body.stream) {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
            res.write('data: [DONE]\n\n');
            return res.end();
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 20 } }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

const { default: db } = await import(`${B}database.js`);
if (db.name !== process.env.DB_PATH) { console.log(`refusing to run: the database is ${db.name}`); process.exit(1); }
const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
for (const [k, v] of [['ai_enabled', 'true'], ['ai_model', 'stub-model'], ['embedding_enabled', 'false'], ['feed_widgets', 'false'],
    ['feed_practice', 'false'], ['lesson_reads_links', 'false'], ['ui_language', 'en'], ['feed_prepare_check', 'false'], ['feed_prepare_cards', 'false']]) {
    setSetting.run(k, v);
}
const { createApp } = await import(`${B}app.js`);
const feedGen = await import(`${B}feedGen.js`);
const { courseNeighbourhood } = await import(`${B}courseContext.js`);
const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const call = async (method, path, json) => {
    const res = await fetch(`${base}${path}`, {
        method, headers: { 'content-type': 'application/json' }, body: json === undefined ? undefined : JSON.stringify(json),
    });
    return { status: res.status, json: await res.json().catch(() => null) };
};
const upload = (path, file, fields = {}) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    form.set('file', new Blob([JSON.stringify(file)], { type: 'application/json' }), 'course.json');
    return fetch(`${base}${path}`, { method: 'POST', body: form }).then(async r => ({ status: r.status, json: await r.json().catch(() => null) }));
};

const pid = db.prepare('SELECT id FROM projects WHERE name = ?').get(COURSE)?.id;
const N = Object.fromEntries(Object.entries(T).map(([k, title]) => [k, db.prepare('SELECT id FROM nodes WHERE project_id = ? AND title = ?').get(pid, title)?.id]));
const rows = (nodeId, kind) => db.prepare('SELECT * FROM feed_items WHERE node_id = ? AND kind = ? ORDER BY seq').all(nodeId, kind);
// The one earlier version a part keeps lives in the lesson record, not the stream.
const earlier = (nodeId, partIndex) => db.prepare('SELECT content FROM lessons WHERE node_id = ? AND part_index = ? AND superseded_at IS NOT NULL').get(nodeId, partIndex)?.content ?? null;
const lessonTexts = (nodeId) => rows(nodeId, 'lesson').filter(r => r.status === 'consumed').map(r => r.content);
const feedOf = async (nodeId, extra = '') => (await call('GET', `/api/feed?nodeId=${nodeId}&limit=30${extra}`)).json || {};
const lessonCards = (feed, nodeId) => (feed.items || []).filter(c => c.kind === 'lesson' && c.nodeId === nodeId);
const revisitOf = (feed, nodeId) => (feed.items || []).find(c => c.kind === 'revisit' && c.nodeId === nodeId) || null;
const json = (s) => { try { return JSON.parse(s); } catch { return null; } };
const tableCount = (name) => { try { return db.prepare(`SELECT COUNT(*) AS c FROM ${name}`).get().c; } catch { return null; } };
// Everything a visit could write about the learner's progress. A mastery row
// that holds nothing (score 0, no attempts, no prior) is not progress: reading
// a checkpoint's numbers creates one for any topic that has none yet.
const progress = () => JSON.stringify({
    evidence: db.prepare('SELECT * FROM mastery_evidence ORDER BY id').all(),
    mastery: db.prepare(`SELECT * FROM node_mastery WHERE mastery_score <> 0 OR total_attempts <> 0
        OR transferred_prior IS NOT NULL OR placement_prior IS NOT NULL ORDER BY node_id`).all(),
    nodes: db.prepare('SELECT id, status, completed_at FROM nodes ORDER BY id').all(),
    feed: db.prepare('SELECT id, node_id, kind, seq, status, consumed_at, result, meta, content FROM feed_items ORDER BY id').all(),
    questionLog: tableCount('question_log'), studyTime: tableCount('study_time'), reviews: tableCount('review_log'),
});
// What changed between two snapshots, for a failure message.
const changed = (a, b) => {
    const x = JSON.parse(a), y = JSON.parse(b);
    return Object.keys(x).filter(k => JSON.stringify(x[k]) !== JSON.stringify(y[k]))
        .map(k => `${k}: ${JSON.stringify(y[k]).slice(0, 300)}`).join(' | ');
};
// Quiet: no burst runs and no model call has come for a while.
const settle = async () => { let seen = -1; for (let i = 0; i < 40 && seen !== calls.length; i++) { seen = calls.length; await sleep(150); } };

console.log('\n1. after a restart, a finished topic keeps the lesson the learner read');
ok('fixture: the course and its six topics are there', pid && Object.values(N).every(Boolean), JSON.stringify(N));
ok('the finished topic\'s parts are there, word for word, in order', JSON.stringify(lessonTexts(N.A)) === JSON.stringify([A1, A2]),
    JSON.stringify(lessonTexts(N.A)));
ok('…and the outline they were written from', rows(N.A, 'plan').length === 1 && json(rows(N.A, 'plan')[0].content)?.parts?.[1]?.title === 'Measuring it');
ok('the skipped topic\'s part is there too', JSON.stringify(lessonTexts(N.B)) === JSON.stringify([B1]), JSON.stringify(lessonTexts(N.B)));
ok('its unanswered question and its paper exercise are gone (a closed topic asks nothing more)',
    !rows(N.A, 'question').some(r => r.status === 'ready') && rows(N.A, 'practice').length === 0,
    JSON.stringify([rows(N.A, 'question').map(r => r.status), rows(N.A, 'practice').length]));
ok('a finished topic\'s outline stays even with no part written from it (as a course update keeps it)',
    rows(N.E, 'plan').length === 1 && json(rows(N.E, 'plan')[0].content)?.parts?.[1]?.title === 'Convection' && rows(N.E, 'lesson').length === 0,
    JSON.stringify([rows(N.E, 'plan').length, rows(N.E, 'lesson').length]));
ok('an open topic is untouched',JSON.stringify(rows(N.D, 'lesson').map(r => r.content)) === JSON.stringify([D1, D2]));

console.log('\n2. Study on a finished topic shows those parts, and writes nothing');
await settle();
let before = progress();
let callsBefore = calls.length;
const fa = await feedOf(N.A);
await settle();
const aCards = lessonCards(fa, N.A);
ok('its saved parts, in order, with their texts', JSON.stringify(aCards.map(c => c.markdown)) === JSON.stringify([A1, A2]),
    JSON.stringify(aCards.map(c => [c.key, c.markdown?.slice(0, 20)])));
ok('…read-only: each marked saved, with when it was read', aCards.length === 2 && aCards.every(c => c.saved === true && c.readAt === READ_AT),
    JSON.stringify(aCards.map(c => [c.saved, c.readAt])));
ok('…and the flag still names the part (its feed row)', aCards.every(c => Number.isInteger(c.feedItemId)));
ok('no model call', calls.length === callsBefore, JSON.stringify(calls.slice(callsBefore).map(c => c.stage)));
let after = progress();
ok('nothing written: no evidence, mastery, status, feed row or log', after === before, changed(before, after));
ok('no "writing the lesson" state', fa.lessonWrite == null, JSON.stringify(fa.lessonWrite));
const ra = revisitOf(fa, N.A);
ok('after the parts: Practice from its bank, and a new version on offer', !!ra && ra.practice > 0 && ra.canWrite === true && ra.saved === 2,
    JSON.stringify(ra));
ok('…and the topic still ends on its checkpoint', fa.items?.at(-1)?.kind === 'checkpoint' && fa.items.at(-1).nodeId === N.A,
    JSON.stringify(fa.items?.map(c => c.kind)));

before = progress();
callsBefore = calls.length;
const held = (fa.items || []).map(c => c.key).join(',');
const round1 = await feedOf(N.A, `&exclude=${encodeURIComponent(held)}&practice=${N.A}&rounds=1`);
await settle();
const practised = (round1.items || []).filter(c => c.kind === 'question' && c.nodeId === N.A);
const bankStems = new Set(BANK.map(q => q.question));
ok('Practice: questions from the topic\'s own bank, five at a time', practised.length === 5 && practised.every(c => bankStems.has(c.question?.question)),
    JSON.stringify(practised.map(c => c.question?.question)));
ok('…with no model call and nothing written until one is answered', calls.length === callsBefore && progress() === before,
    JSON.stringify(calls.slice(callsBefore).map(c => c.stage)));
const held2 = [held, ...practised.map(c => c.key)].join(',');
const again = await feedOf(N.A, `&exclude=${encodeURIComponent(held2)}&practice=${N.A}&rounds=1`);
ok('a page pulled again in the same round adds none', !(again.items || []).some(c => c.kind === 'question'),
    JSON.stringify((again.items || []).map(c => c.kind)));
const round2 = await feedOf(N.A, `&exclude=${encodeURIComponent(held2)}&practice=${N.A}&rounds=2`);
ok('a second press: the rest of the bank', (round2.items || []).filter(c => c.kind === 'question').length === 3,
    JSON.stringify((round2.items || []).map(c => c.kind)));

callsBefore = calls.length;
before = progress();
const fb = await feedOf(N.B);
await settle();
ok('a skipped topic: its saved part, read-only', JSON.stringify(lessonCards(fb, N.B).map(c => [c.markdown, c.saved])) === JSON.stringify([[B1, true]]),
    JSON.stringify(lessonCards(fb, N.B).map(c => [c.markdown?.slice(0, 20), c.saved])));
ok('…no bank, so no Practice; and still no model call or write', revisitOf(fb, N.B)?.practice === 0 && calls.length === callsBefore && progress() === before,
    JSON.stringify([revisitOf(fb, N.B), calls.slice(callsBefore).map(c => c.stage)]));

callsBefore = calls.length;
before = progress();
const fe = await feedOf(N.E);
await settle();
const eCards = lessonCards(fe, N.E);
ok('a topic with nothing saved: its Overview, read-only, standing in', eCards.length === 1 && eCards[0].degraded === true && eCards[0].saved === true
    && eCards[0].markdown.includes(OVERVIEW(T.E)), JSON.stringify(eCards));
ok('…with "Write the lesson" offered, and nothing written on its own', revisitOf(fe, N.E)?.saved === 0 && revisitOf(fe, N.E)?.canWrite === true
    && calls.length === callsBefore && progress() === before && fe.lessonWrite == null,
    JSON.stringify([revisitOf(fe, N.E), calls.slice(callsBefore).map(c => c.stage), fe.lessonWrite]));

console.log('\n3. the next topic\'s writer is handed the parts as read');
const nb = courseNeighbourhood(N.B);
ok('the previous topic of the skipped one is the finished one, as read', nb?.previous?.id === N.A && nb.previous.source === 'shown'
    && nb.previous.text.indexOf('PART-A1') >= 0 && nb.previous.text.indexOf('PART-A1') < nb.previous.text.indexOf('PART-A2'),
    JSON.stringify(nb?.previous));
const nc = courseNeighbourhood(N.C);
ok('…and of the next, the skipped one\'s part', nc?.previous?.id === N.B && nc.previous.source === 'shown' && nc.previous.text.includes('PART-B1'),
    JSON.stringify(nc?.previous));

console.log('\n4. a topic\'s first part links to the previous topic when that one has parts saved');
const prevOf = (feed, nodeId) => lessonCards(feed, nodeId).find(c => c.partIndex === 1)?.previousTopic ?? null;
ok('on a finished topic\'s page too: the skipped topic links back to the finished one',
    JSON.stringify(prevOf(fb, N.B)) === JSON.stringify({ nodeId: N.A, title: T.A }), JSON.stringify(prevOf(fb, N.B)));
ok('the first topic of a course links nowhere', prevOf(fa, N.A) == null, JSON.stringify(prevOf(fa, N.A)));
const fc = await feedOf(N.C);
ok('an open topic\'s part 1 links to the topic before it', JSON.stringify(prevOf(fc, N.C)) === JSON.stringify({ nodeId: N.B, title: T.B }),
    JSON.stringify(prevOf(fc, N.C)));
const ff = await feedOf(N.F);
ok('…and not when the topic before it has nothing saved', lessonCards(ff, N.F).length > 0 && prevOf(ff, N.F) == null,
    JSON.stringify(lessonCards(ff, N.F).map(c => [c.partIndex, c.previousTopic])));
await settle();

console.log('\n5. a course update keeps the outline of a lesson the learner started');
const dPlan = rows(N.D, 'plan')[0]?.content;
const edition2 = {
    exported_at: '2026-11-25T09:00:00.000Z',
    project: { name: COURSE, uuid: '00000000-0000-4000-a000-000000000001', version: '2', description: 'Waves and what they carry' },
    nodes: [{ title: 'Unit 1', uuid: '00000000-0000-4000-a000-000000000002', children: Object.entries(T).map(([key, title], i) => ({
        title, uuid: `00000000-0000-4000-a000-${String(10 + i).padStart(12, '0')}`,
        description: key === 'D' ? 'A new Overview of echoes.' : OVERVIEW(title),
        ...(key === 'A' ? { questions: BANK.map((q, j) => ({ ...q, uuid: `00000000-0000-4000-a000-${String(100 + j).padStart(12, '0')}` })) } : {}),
    })) }],
};
const inspected = await upload('/api/course-updates/inspect', edition2);
const committed = await upload('/api/course-updates/commit', edition2, { projectId: String(pid), choices: '{}' });
ok('fixture: the update went in, and changed the open topic\'s Overview', committed.status === 200
    && db.prepare('SELECT description FROM nodes WHERE id = ?').get(N.D)?.description === 'A new Overview of echoes.',
    JSON.stringify([inspected.status, committed.status, committed.json]));
ok('the outline its read part came from is kept', rows(N.D, 'plan')[0]?.content === dPlan, JSON.stringify(rows(N.D, 'plan')));
ok('…with the part read; the part not yet read goes, to be written again', JSON.stringify(rows(N.D, 'lesson').map(r => r.content)) === JSON.stringify([D1]),
    JSON.stringify(rows(N.D, 'lesson').map(r => r.content.slice(0, 10))));

console.log('\n6. a reported part written again keeps its old text until the new one exists');
// The open topics opened above finish their own writing first.
await until(() => feedGen.nextMissing(N.C) == null && feedGen.nextMissing(N.F) == null, 30000);
await settle();
const d1 = rows(N.D, 'lesson')[0];
failLessonsFor = 'Reflected sound';
const filed = await call('POST', '/api/item-reports', { ref: `fi:${d1.id}`, reason: 'unclear', note: 'The second example skips a step.', surface: 'lesson' });
const asked = await call('POST', `/api/item-reports/${filed.json?.report?.id}/rewrite`);
ok('fixture: reported, and a new one asked for', filed.status === 201 && asked.status === 200, JSON.stringify([filed.status, asked.status, asked.json]));
await until(() => calls.some(c => c.stage === 'lesson' && c.user.includes('Reflected sound')), 15000);
await settle();
const afterFail = db.prepare('SELECT id, content FROM feed_items WHERE node_id = ? AND kind = ? AND seq = 1').get(N.D, 'lesson');
ok('the write failed: the old text is still in its slot', afterFail?.id === d1.id && afterFail.content === D1, JSON.stringify(afterFail));
const dFeed = await feedOf(N.D);
ok('…and, reported, it is not shown', !JSON.stringify(dFeed.items || []).includes('PART-D1'));
failLessonsFor = null;
feedGen.retryLessonWrite(N.D);
await until(() => rows(N.D, 'lesson').some(r => r.seq === 1 && r.content === STUB_LESSON), 20000);
await settle();
const d1New = rows(N.D, 'lesson').find(r => r.seq === 1);
ok('written: the new part takes the slot', d1New?.content === STUB_LESSON && d1New.id !== d1.id, JSON.stringify(d1New));
ok('…keeping the old text as its previous version', earlier(N.D, 1) === D1, earlier(N.D, 1));
const dFeed2 = await feedOf(N.D);
ok('…which is not shown', !JSON.stringify(dFeed2.items || []).includes('PART-D1'));

console.log('\n7. a new version is written only when asked, and only the lesson');
// The open topic's own writing (its part 2, its questions) ends first.
await until(() => feedGen.nextMissing(N.D) == null, 30000);
await settle();
callsBefore = calls.length;
const renew = await call('POST', `/api/feed/nodes/${N.A}/lesson/write`);
ok('"Write a new version" on a finished topic is taken', renew.status === 200 && renew.json?.newVersion === true, JSON.stringify(renew));
const aRenewing = revisitOf(await feedOf(N.A), N.A);
ok('…its page says a new version is being written, and still shows the old one', aRenewing?.writing === true, JSON.stringify(aRenewing));
await until(() => rows(N.A, 'lesson').length === 2 && rows(N.A, 'lesson').every(r => r.content === STUB_LESSON), 20000);
await settle();
const aNew = rows(N.A, 'lesson');
ok('both parts written again, in their slots', JSON.stringify(aNew.map(r => [r.seq, r.content === STUB_LESSON])) === JSON.stringify([[1, true], [3, true]]),
    JSON.stringify(aNew.map(r => [r.seq, r.content.slice(0, 12)])));
ok('…each keeping the text the learner read as its previous version', JSON.stringify([earlier(N.A, 1), earlier(N.A, 2)]) === JSON.stringify([A1, A2]));
const aCalls = calls.slice(callsBefore).filter(c => c.user.includes(T.A));
ok('…and nothing else was written for it (no question, no exercise)', !aCalls.some(c => c.stage === 'question' || c.stage === 'practice')
    && !rows(N.A, 'question').some(r => r.status === 'ready') && rows(N.A, 'practice').length === 0,
    JSON.stringify([aCalls.map(c => c.stage), rows(N.A, 'question').map(r => r.status), rows(N.A, 'practice').length]));
const aAfter = await feedOf(N.A);
ok('the page shows the new version, read-only', JSON.stringify(lessonCards(aAfter, N.A).map(c => [c.markdown === STUB_LESSON, c.saved])) === JSON.stringify([[true, true], [true, true]])
    && revisitOf(aAfter, N.A)?.writing === false, JSON.stringify(lessonCards(aAfter, N.A).map(c => c.key)));

callsBefore = calls.length;
const write = await call('POST', `/api/feed/nodes/${N.E}/lesson/write`);
ok('"Write the lesson" on a finished topic with nothing saved is taken', write.status === 200 && write.json?.lessonWrite?.state === 'writing',
    JSON.stringify(write));
await until(() => rows(N.E, 'lesson').length === 2, 20000);
await settle();
const eCalls = calls.slice(callsBefore).filter(c => c.user.includes(T.E));
ok('…its outline and parts are written, and nothing else', rows(N.E, 'plan').length === 1 && rows(N.E, 'lesson').length === 2
    && !eCalls.some(c => c.stage === 'question' || c.stage === 'practice'), JSON.stringify(eCalls.map(c => c.stage)));
const eAfter = await feedOf(N.E);
ok('…and shown read-only on its page', lessonCards(eAfter, N.E).length === 2 && lessonCards(eAfter, N.E).every(c => c.saved === true && !c.degraded),
    JSON.stringify(lessonCards(eAfter, N.E).map(c => [c.key, c.saved])));

console.log('\n7b. a new version stays the finished topic\'s lesson');
ok('its new parts take the old ones\' place as read, on the day it was read (nothing counts as read today)', aNew.every(r => r.status === 'consumed' && r.consumed_at === READ_AT),
    JSON.stringify(aNew.map(r => [r.status, r.consumed_at])));
const nbNew = courseNeighbourhood(N.B);
ok('…so the next topic\'s writer is handed the new version as read', nbNew?.previous?.id === N.A && nbNew.previous.source === 'shown'
    && nbNew.previous.text.includes(STUB_LESSON.slice(0, 40)), JSON.stringify(nbNew?.previous)?.slice(0, 300));
const edition3 = {
    ...edition2,
    exported_at: '2026-11-26T09:00:00.000Z',
    project: { ...edition2.project, version: '3' },
    nodes: [{ ...edition2.nodes[0], children: edition2.nodes[0].children.map(c => (c.title === T.A || c.title === T.E)
        ? { ...c, description: `A newer Overview of ${c.title}.` } : c) }],
};
await upload('/api/course-updates/inspect', edition3);
const committed3 = await upload('/api/course-updates/commit', edition3, { projectId: String(pid), choices: '{}' });
ok('fixture: a later update changed the Overview of both finished topics', committed3.status === 200
    && db.prepare('SELECT description FROM nodes WHERE id = ?').get(N.E)?.description === `A newer Overview of ${T.E}.`,
    JSON.stringify([committed3.status, committed3.json]));
ok('…and kept the finished topic\'s new version and its outline', rows(N.A, 'lesson').length === 2 && rows(N.A, 'lesson').every(r => r.content === STUB_LESSON)
    && rows(N.A, 'plan').length === 1, JSON.stringify(rows(N.A, 'lesson').map(r => r.seq)));
ok('…and the parts written for the other, not read yet', rows(N.E, 'lesson').length === 2 && rows(N.E, 'plan').length === 1,
    JSON.stringify(rows(N.E, 'lesson').map(r => [r.seq, r.status])));
// A new version asked for with no writer on it any more (the request ran
// out, the app restarted): the press is offered again, not a spinner.
const { askNewVersion } = await import(`${B}savedLessons.js`);
askNewVersion(N.B);
const bStuck = revisitOf(await feedOf(N.B), N.B);
ok('a new version asked with no writer on it: the press is offered again', bStuck?.writing === false && bStuck?.canWrite === true,
    JSON.stringify(bStuck));
// The press after a failed try writes now, not after the failure's backoff.
failLessonsFor = T.B;
const bPress = await call('POST', `/api/feed/nodes/${N.B}/lesson/write`);
let lastFeed = {};
for (let i = 0; i < 60 && revisitOf(lastFeed, N.B)?.failed !== true; i++) { await sleep(250); lastFeed = await feedOf(N.B); }
ok('pressed, and the write failed: the card says so and offers the press again', bPress.status === 200 && revisitOf(lastFeed, N.B)?.failed === true
    && revisitOf(lastFeed, N.B)?.writing === false && JSON.stringify(lessonTexts(N.B)) === JSON.stringify([B1]), JSON.stringify(revisitOf(lastFeed, N.B)));
failLessonsFor = null;
await call('POST', `/api/feed/nodes/${N.B}/lesson/write`);
// Well inside the 15 s the first failure's backoff would hold it for.
await until(() => rows(N.B, 'lesson').some(r => r.content === STUB_LESSON), 8000);
ok('…pressed again, it is written at once, in the old part\'s slot and as read', JSON.stringify(rows(N.B, 'lesson').map(r => [r.seq, r.content === STUB_LESSON, r.status])) === JSON.stringify([[1, true, 'consumed']]),
    JSON.stringify(rows(N.B, 'lesson').map(r => [r.seq, r.content.slice(0, 12), r.status])));
await settle();

// Practice pressed on a section's page: the press names the finished topic
// under it (its revisit card's node), and the round is that topic's own.
const unit = db.prepare('SELECT parent_id FROM nodes WHERE id = ?').get(N.A)?.parent_id;
const onUnit = await feedOf(unit);
const heldOnUnit = (onUnit.items || []).map(c => c.key).join(',');
const unitRound = await feedOf(unit, `&exclude=${encodeURIComponent(heldOnUnit)}&practice=${N.A}&rounds=1`);
const unitPractised = (unitRound.items || []).filter(c => c.kind === 'question' && c.nodeId === N.A && c.practice === true);
ok('on its section\'s page: the finished topic\'s card, and Practice there asks five of its own bank',
    Number.isInteger(unit) && unit !== N.A && !!revisitOf(onUnit, N.A) && unitPractised.length === 5
    && unitPractised.every(c => bankStems.has(c.question?.question)),
    JSON.stringify([unit, !!revisitOf(onUnit, N.A), (unitRound.items || []).map(c => [c.kind, c.nodeId])]));
await settle();

// The earlier version a new part keeps names the model that wrote it: the
// part's record in `lessons` is what stays as that version, and it carries
// the model. The insert throws here, so the swap rolls back and the part and
// its record stay as they were.
const { replaceLessonPart } = await import(`${B}savedLessons.js`);
const aPart = rows(N.A, 'lesson')[0];
const recordOfPart = () => db.prepare('SELECT generated_by, superseded_at FROM lessons WHERE node_id = ? AND part_index = ? AND superseded_at IS NULL')
    .get(N.A, (aPart.seq + 1) / 2);
let handedOver = null;
try { replaceLessonPart(aPart.id, () => true, (previous) => { handedOver = previous; throw new Error('roll back'); }); } catch { /* expected */ }
ok('a part written again keeps which model wrote the one it replaces', json(aPart.meta)?.model === 'stub-model'
    && json(recordOfPart()?.generated_by)?.model === 'stub-model' && handedOver != null,
    JSON.stringify([json(aPart.meta)?.model, recordOfPart(), handedOver]));
ok('…and a failed insert puts the old part back', rows(N.A, 'lesson')[0]?.id === aPart.id && rows(N.A, 'lesson')[0]?.content === aPart.content);

// A finished topic's parts written but not read are part of its lesson too:
// Study shows them in their slots, read-only, with no read date.
const eSaved = rows(N.E, 'lesson');
const eShown = lessonCards(await feedOf(N.E), N.E);
ok('a finished topic\'s parts not read yet are shown, read-only and with no read date',
    eSaved.length === 2 && eSaved.every(r => r.status === 'ready' && r.consumed_at == null)
    && JSON.stringify(eShown.map(c => [c.feedItemId, c.saved, c.readAt ?? null])) === JSON.stringify(eSaved.map(r => [r.id, true, null])),
    JSON.stringify([eSaved.map(r => [r.id, r.status]), eShown.map(c => [c.feedItemId, c.saved, c.readAt])]));

// A finished topic whose only part was reported as wrong (a report closes the
// row with the report's time) has nothing saved to show. The press writes that
// part again in its slot, and the new text is shown unread: the reported text
// was never taught.
const [bReported] = rows(N.B, 'lesson');
db.prepare('UPDATE feed_items SET result = ? WHERE id = ?').run(JSON.stringify({ reported: true }), bReported.id);
const bBefore = lessonCards(await feedOf(N.B), N.B);
ok('fixture: the skipped topic\'s one part is reported, so nothing is saved to show', rows(N.B, 'lesson').length === 1
    && !bBefore.some(c => c.feedItemId != null) && bReported.status === 'consumed',
    JSON.stringify([rows(N.B, 'lesson').map(r => [r.id, r.seq, r.status]), bBefore.map(c => [c.key, c.feedItemId])]));
const bAgain = await call('POST', `/api/feed/nodes/${N.B}/lesson/write`);
await until(() => !rows(N.B, 'lesson').some(r => r.id === bReported.id), 8000);
const bNew = rows(N.B, 'lesson');
ok('pressed: the reported part is written again in its slot, one row, shown unread',
    bAgain.json?.newVersion === true && bNew.length === 1 && bNew[0].id !== bReported.id && bNew[0].seq === bReported.seq
    && bNew[0].status === 'ready' && bNew[0].consumed_at == null && !json(bNew[0].result)?.reported,
    JSON.stringify([bAgain.json, bNew.map(r => [r.id, r.seq, r.status, r.consumed_at, r.result])]));
const bShown = lessonCards(await feedOf(N.B), N.B);
ok('…and the page shows it, with no read date', bShown.length === 1 && bShown[0].feedItemId === bNew[0]?.id && bShown[0].readAt == null,
    JSON.stringify(bShown.map(c => [c.feedItemId, c.readAt])));
await settle();

server.close();
stub.close();

console.log('\n8. on the page, a new version lands where the old text was');
{
    // The client's merge (src/utils/feedPlacement.ts), bundled as the app is.
    const { createRequire } = await import('node:module');
    const esbuild = createRequire(import.meta.url)('esbuild');
    const bundleDir = mkdtempSync(join(tmpdir(), 'keep-read-lessons-place-'));
    try {
        const out = join(bundleDir, 'feedPlacement.mjs');
        await esbuild.build({
            entryPoints: [fileURLToPath(new URL('../src/utils/feedPlacement.ts', import.meta.url))],
            bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
        });
        const { placeSaved, placeCheckpoints } = await import(pathToFileURL(out).href);
        const part = (key, nodeId, partIndex, extra = {}) => ({ key, kind: 'lesson', nodeId, partIndex, saved: true, degraded: false, ...extra });
        const revisit = (key, nodeId) => ({ key, kind: 'revisit', nodeId });
        const q = (key, nodeId) => ({ key, kind: 'question', nodeId, practice: true });
        const keys = (cards) => cards.map(c => c.key).join(' ');
        const screen = [part('saved-1', 7, 1), part('saved-2', 7, 2), revisit('revisit-7-new', 7), { key: 'checkpoint-7', kind: 'checkpoint', nodeId: 7 }];
        const one = placeSaved(screen, [part('saved-9', 7, 1)]);
        ok('a new part 1 takes the old part 1\'s place, nothing appended', keys(one.cards) === 'saved-9 saved-2 revisit-7-new checkpoint-7' && one.rest.length === 0 && one.cards[0].newVersion && !one.cards[1].newVersion, keys(one.cards));
        const done = placeSaved(one.cards, [part('saved-9', 7, 1), part('saved-10', 7, 2), revisit('revisit-7', 7)]);
        ok('…then part 2, and the card under them goes back to its presses', keys(done.cards) === 'saved-9 saved-10 revisit-7 checkpoint-7' && done.cards[0].newVersion, keys(done.cards));
        const overview = [part('read-8', 8, 1, { degraded: true }), revisit('revisit-8-new', 8), { key: 'checkpoint-8', kind: 'checkpoint', nodeId: 8 }];
        const first = placeSaved(overview, [part('saved-20', 8, 1), part('saved-21', 8, 2)]);
        ok('a first lesson replaces the Overview, its next part goes above the card under it',
            keys(first.cards) === 'saved-20 saved-21 revisit-8-new checkpoint-8' && !first.cards.some(c => c.newVersion), keys(first.cards));
        const drawn = placeSaved(screen, [q('savedq-3-0', 7), q('savedq-3-1', 7)]);
        ok('Practice questions are left to the chapter\'s placing', drawn.rest.length === 2 && keys(drawn.cards) === keys(screen));
        ok('…which puts them under the card, before the checkpoint',
            keys(placeCheckpoints(drawn.cards, drawn.rest)) === 'saved-1 saved-2 revisit-7-new savedq-3-0 savedq-3-1 checkpoint-7');
    } finally {
        rmSync(bundleDir, { recursive: true, force: true });
    }
    // "Write the lesson" on a finished topic: the page keeps its Overview and
    // checkpoint (the card under it says it is writing), never the whole-page
    // wait an open topic's first lesson gets.
    const view = readFileSync(new URL('../src/components/feed/FeedView.tsx', import.meta.url), 'utf8');
    ok('a finished topic\'s page stays in place while its lesson is written',
        /const revisiting = lessonWrite != null && feedCards\.some\(c => c\.kind === 'revisit' && c\.nodeId === lessonWrite\.nodeId\)/.test(view)
        && /const pending = studying && !revisiting && lessonPending\(/.test(view));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
