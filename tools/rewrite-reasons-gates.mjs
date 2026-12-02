// tools/rewrite-reasons-gates.mjs — an item written again because a learner
// reported it keeps what was wrong with the old one.
//
// Run:  node tools/rewrite-reasons-gates.mjs [--server <dir>]
//
// `--server` points the gate at another tree's server/ (run it against the
// main branch's to see it red). A stub model on loopback records every prompt
// (nothing billed, nothing leaves the machine), on a scratch library:
//
//   1. a paper exercise written again after a report is handed the learner's
//      words, framed as their report, as a lesson written again is;
//   2. one card written on its own (a reported card's rewrite) has its back
//      checked: cold, with no pool to copy the key from, and a long back that
//      a cold answer disagrees with goes to a second look; a wrong back is not
//      saved and a right one is;
//   3. a lesson part written again takes its unanswered paired question with
//      it (that question was written from the old text); an answered one stays.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const B = argOf('--server')
    ? pathToFileURL(resolve(argOf('--server')) + '/').href
    : new URL('../server/', import.meta.url).href;

const scratch = mkdtempSync(join(tmpdir(), 'rewrite-reasons-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 400)}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);
const wait = (ms) => new Promise(r => setTimeout(r, ms));

// ---- stub model ----------------------------------------------------------------
const seen = [];
let refuseModel = false;
// The card the card writer returns, set per case.
let cardReply = null;
const ROLES = {
    paper: 'You set ONE exercise the learner will work through BY HAND',
    cards: 'You are a flashcard creator',
    check: 'checking a practice drill before a learner plays it',
    arbiter: 'settling disagreements in a practice drill',
};
const roleOf = (system) => Object.keys(ROLES).find(k => system.includes(ROLES[k])) || 'other';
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
        const user = msgs.filter(m => m.role === 'user').map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
        const role = roleOf(system);
        seen.push({ role, system, user });
        if (refuseModel) {
            res.writeHead(400, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ error: { message: 'refused by the gate' } }));
        }
        let content = JSON.stringify({ verdict: 'ok', reason: 'fine' });
        // An exercise the validator refuses: this gate reads the prompt, not
        // what was written from it.
        if (role === 'paper') content = '{}';
        if (role === 'cards') content = JSON.stringify([cardReply]);
        // The subject's answer to the card's front, whatever the card says.
        if (role === 'check') content = JSON.stringify({ answers: [{ n: 1, answer: 'ATP' }] });
        // The second look sides with whichever candidate names ATP.
        if (role === 'arbiter') {
            const a = /\n\s*A: (.*)/.exec(user)?.[1] || '';
            const b = /\n\s*B: (.*)/.exec(user)?.[1] || '';
            const right = (s) => /\bATP\b/.test(s);
            content = JSON.stringify({ verdicts: [{ n: 1, correct: right(a) && right(b) ? 'both' : right(a) ? 'A' : right(b) ? 'B' : 'neither' }] });
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 5 } }));
    });
});
// A port without "502"/"503"/"504" in it: server code that reads those digits
// from an error's text would retry a refusal later (item-report-gates.mjs).
for (;;) {
    await new Promise(r => stub.listen(0, '127.0.0.1', r));
    if (!/50[234]/.test(String(stub.address().port))) break;
    await new Promise(r => stub.close(r));
}
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

// ---- the real app on a scratch library -----------------------------------------
const { default: db } = await import(B + 'database.js');
if (!/rewrite-reasons-gates-/.test(process.env.DB_PATH)) throw new Error('refusing to run against a library that is not the scratch one');
const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
setSetting.run('ai_enabled', 'true');
setSetting.run('embedding_enabled', 'false');
setSetting.run('ai_web_search', 'off');
setSetting.run('ui_language', 'en');

const IR = await import(B + 'itemReports.js');
const { generateForNode } = await import(B + 'feedGen.js');
const { generateMaterial } = await import(B + 'studyMaterial.js');
const { createApp } = await import(B + 'app.js');
const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const call = async (method, path, body) => {
    const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    let json = null;
    try { json = await res.json(); } catch { /* empty */ }
    return { status: res.status, json };
};
const report = (ref, reason, note) => call('POST', '/api/item-reports', { ref, reason, note, surface: 'feed' });

// ---- fixtures --------------------------------------------------------------------
const course = Number(db.prepare("INSERT INTO projects (name) VALUES ('Cell biology')").run().lastInsertRowid);
const addNode = (title, position) => Number(db.prepare(
    "INSERT INTO nodes (project_id, parent_id, title, position, status, description) VALUES (?, NULL, ?, ?, 'not_started', 'How a cell gets its energy.')",
).run(course, title, position).lastInsertRowid);
const addFeed = (nodeId, kind, seq, content, status = 'ready') => Number(db.prepare(
    'INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, ?, ?, ?, ?, ?)',
).run(nodeId, kind, seq, typeof content === 'string' ? content : JSON.stringify(content), '{}', status).lastInsertRowid);
const addPlan = (nodeId, titles) => addFeed(nodeId, 'plan', 0, { parts: titles.map(title => ({ title, focus: title })) });
const mc = (stem, key) => ({ question: stem, type: 'multiple_choice', options: [key, 'Glucose', 'Oxygen', 'Water'], correct_answer: key, explanation: `Because ${key}.` });
const feedRow = (id) => db.prepare('SELECT id, status FROM feed_items WHERE id = ?').get(id) || null;

// ---- 1. a paper exercise written again -------------------------------------------
section('1. a paper exercise written again is handed what the learner said');
const paperTopic = addNode('Cellular respiration', 0);
addPlan(paperTopic, ['Where ATP is made']);
addFeed(paperTopic, 'lesson', 1, 'Mitochondria turn glucose and oxygen into ATP.', 'consumed');
addFeed(paperTopic, 'question', 2, mc('What do mitochondria make?', 'ATP'), 'consumed');
const EXERCISE = {
    mode: 'document',
    brief: 'Work out how many ATP one glucose molecule yields, showing each stage.',
    materials: '',
    rubric: [{ id: 'r1', point: 'each stage is shown', weight: 1 }],
    reference_solution: 'Glycolysis 2, Krebs 2, chain 34: 38.',
};
const P1 = addFeed(paperTopic, 'practice', 100, EXERCISE);
const NOTE = 'The reference solution counts the chain twice.';
const rp = await report(`fi:${P1}`, 'wrong', NOTE);
ok('fixture: the exercise is reported as a paper exercise', rp.status === 201 && rp.json?.report?.kind === 'paper', JSON.stringify([rp.status, rp.json?.report?.kind]));
// What the rewrite route does for a paper exercise: its row leaves the slot and
// the report is marked as asking for a rewrite. Done here rather than through
// the route, because the route also wakes the feed's own generator, which would
// write the slot beside the one this gate drives (section 3 drives the route).
db.prepare('DELETE FROM feed_items WHERE id = ?').run(P1);
IR.setRewrite(rp.json.report.id, { state: 'requested', at: new Date().toISOString() });
seen.length = 0;
{
    const ac = new AbortController();
    try {
        await generateForNode(paperTopic, { signal: ac.signal, onStep: (label) => { if (label !== 'paper exercise') ac.abort(); } });
    } catch { /* the abort, by design */ }
}
const paperCalls = seen.filter(s => s.role === 'paper');
ok('the paper exercise\'s writer was asked (fixture)', paperCalls.length > 0, JSON.stringify(seen.map(s => s.role)));
ok('its prompt carries the learner\'s words', paperCalls.length > 0 && paperCalls.every(s => s.user.includes(NOTE)),
    paperCalls[0]?.user.slice(-400));
ok('…framed as the learner\'s report on the previous exercise, not as an instruction of the app',
    paperCalls.length > 0 && paperCalls.every(s => /A learner reported that the previous paper exercise is wrong\. They wrote: "/.test(s.user)),
    paperCalls[0]?.user.slice(-400));
ok('…and the exercise they reported, so the new one does not repeat it',
    paperCalls.length > 0 && paperCalls.every(s => s.user.includes(EXERCISE.brief)));
ok('…and comes last in the prompt, after the topic\'s context',
    paperCalls.length > 0 && paperCalls.every(s => s.user.indexOf(NOTE) > s.user.indexOf('CONTEXT:')));
// A topic with no report standing is written as before: no fault in its prompt.
const plainTopic = addNode('Photosynthesis', 1);
addPlan(plainTopic, ['Light reactions']);
addFeed(plainTopic, 'lesson', 1, 'Chloroplasts turn light into chemical energy.', 'consumed');
addFeed(plainTopic, 'question', 2, mc('What do chloroplasts capture?', 'Light'), 'consumed');
seen.length = 0;
{
    const ac = new AbortController();
    try {
        await generateForNode(plainTopic, { signal: ac.signal, onStep: (label) => { if (label !== 'paper exercise') ac.abort(); } });
    } catch { /* the abort, by design */ }
}
const plainCalls = seen.filter(s => s.role === 'paper');
ok('an exercise nobody reported is written with no report in its prompt',
    plainCalls.length > 0 && plainCalls.every(s => !/REPORTED BY THE LEARNER|A learner reported/.test(s.user)), JSON.stringify(plainCalls.map(s => s.user.slice(-200))));

// ---- 2. one card written on its own ------------------------------------------------
section('2. one card written again has its back checked, cold, long backs included');
const cardTopic = addNode('The mitochondrion', 2);
const FRONT = 'What does the mitochondrion make for the cell?';
const cardsOf = () => db.prepare('SELECT front, back FROM flashcards WHERE node_id = ?').all(cardTopic);
// A long, wrong back: past the 4 words a free answer is compared with.
cardReply = { front: FRONT, back: 'Glucose, which the rest of the cell burns for energy' };
seen.length = 0;
let wrongOut = null, wrongErr = null;
try { wrongOut = await generateMaterial(cardTopic, 'flashcards', { cardCount: 1, priorFault: 'A learner reported that the previous flashcard is wrong.' }); } catch (e) { wrongErr = e; }
const checks = seen.filter(s => s.role === 'check');
ok('the card writer was asked for one card (fixture)', seen.some(s => s.role === 'cards'), JSON.stringify(seen.map(s => s.role)));
ok('its back is checked: the checker is asked the card\'s front', checks.length > 0 && checks.every(s => s.user.includes(FRONT)), JSON.stringify(seen.map(s => s.role)));
ok('…cold: no pass shows a pool holding the card\'s own back', checks.length > 0 && checks.every(s => !s.user.includes('POOL') && !s.user.includes(cardReply.back)),
    checks.map(s => s.user.slice(-200)).join(' | '));
ok('…and the cold answer that disagrees with the long back goes to a second look', seen.some(s => s.role === 'arbiter'), JSON.stringify(seen.map(s => s.role)));
ok('the wrong back is not saved', !cardsOf().some(c => c.back === cardReply.back), JSON.stringify([cardsOf(), wrongOut, wrongErr?.message]));
// A right long back passes the same check and is saved.
cardReply = { front: FRONT, back: 'ATP, the molecule the cell spends for energy' };
seen.length = 0;
let rightOut = null, rightErr = null;
try { rightOut = await generateMaterial(cardTopic, 'flashcards', { cardCount: 1 }); } catch (e) { rightErr = e; }
ok('a right back is checked too, and saved', seen.some(s => s.role === 'check') && cardsOf().some(c => c.back === cardReply.back),
    JSON.stringify([seen.map(s => s.role), cardsOf(), rightOut, rightErr?.message]));

// ---- 3. a lesson part written again ------------------------------------------------
section('3. a lesson part written again takes its unanswered question with it');
const lessonTopic = addNode('The electron transport chain', 3);
addPlan(lessonTopic, ['The chain', 'The gradient', 'The yield']);
const L1 = addFeed(lessonTopic, 'lesson', 1, 'The chain pumps protons into the matrix.');
const Q1 = addFeed(lessonTopic, 'question', 2, mc('Where does the chain pump protons?', 'Into the matrix'));
const L2 = addFeed(lessonTopic, 'lesson', 3, 'The gradient drives ATP synthase.', 'consumed');
const Q2 = addFeed(lessonTopic, 'question', 4, mc('What does the gradient drive?', 'ATP synthase'), 'consumed');
addFeed(lessonTopic, 'lesson', 5, 'Each glucose yields about thirty ATP.');
const Q3 = addFeed(lessonTopic, 'question', 6, mc('About how many ATP does one glucose yield?', 'About thirty'));
const rl1 = await report(`fi:${L1}`, 'wrong', 'Protons are pumped out of the matrix, not into it.');
const rl2 = await report(`fi:${L2}`, 'unclear', null);
ok('fixture: both parts reported as lessons', rl1.status === 201 && rl1.json?.report?.kind === 'lesson' && rl2.status === 201 && rl2.json?.report?.kind === 'lesson',
    JSON.stringify([rl1.status, rl2.status]));
// The route wakes the feed's generator: every model call is refused while it
// runs, so nothing is written into the slots this section reads.
refuseModel = true;
const rw1 = await call('POST', `/api/item-reports/${rl1.json?.report?.id}/rewrite`);
const rw2 = await call('POST', `/api/item-reports/${rl2.json?.report?.id}/rewrite`);
setSetting.run('ai_enabled', 'false');
ok('both rewrites are asked for', rw1.status === 200 && rw2.status === 200 && rw1.json?.report?.rewrite?.state === 'requested',
    JSON.stringify([rw1.status, rw2.status, rw1.json]));
ok('the unanswered question written from the old part is gone, to be written again from the new one', !feedRow(Q1), JSON.stringify(feedRow(Q1)));
ok('a question the learner already answered stays: it is their record', feedRow(Q2)?.status === 'consumed', JSON.stringify(feedRow(Q2)));
ok('the unanswered question of a part nobody reported is left alone', feedRow(Q3)?.status === 'ready', JSON.stringify(feedRow(Q3)));
for (let i = 0, n = -1; i < 50 && n !== seen.length; i++) { n = seen.length; await wait(120); }

console.log(`\n${pass} passed, ${fail} failed`);
await new Promise(r => server.close(r));
await new Promise(r => stub.close(r));
try { db.close(); } catch { /* already closed */ }
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the WAL a moment */ }
process.exit(fail ? 1 : 0);
