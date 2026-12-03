// tools/comparison-topic-gates.mjs — a course for telling things apart ends
// with a topic that compares them, and that topic's check mixes them all.
//
// Run:  node tools/comparison-topic-gates.mjs
//
// "I want to learn the differences between Vietnamese, Japanese, Chinese and
// Korean architecture" was written as one topic per tradition and nothing
// else: no place where the four are set side by side, though the differences
// are what such a course is for. This asserts, with a stub model on loopback
// and a scratch library:
//
//   1. the short course prompt asks for a comparison topic when the goal is to
//      tell things apart, and names the field that says what it compares;
//   2. the outline: a topic the model marks as comparing two or more others is
//      written LAST, whatever place the model gave it, and the course keeps
//      which topics it compares, in course order; a mark naming fewer than two
//      real topics, itself, or a second comparison is no comparison; a course
//      cut to its size keeps its comparison and drops the cut topics from it;
//   3. what the writers read: every writer and checker of the comparison topic
//      reads the topics it compares (titles and Overviews) as its material,
//      and an ordinary topic's context does not change;
//   4. its check is the mixed practice: the draw takes questions from every
//      compared topic's bank and its own, never two from one topic in a row
//      while another still has one, an ordinary topic's draw stays its own,
//      and a compared topic deleted leaves the mix;
//   5. the answers to those questions are proof for the comparison topic: a
//      passed check is recorded and completes it; a question from a topic it
//      does not compare is still not its proof;
//   6. a question reported after it was answered in a comparison check is
//      taken out of that check's evidence too, also while the comparison
//      topic is deleted; undoing reports on two compared topics in any order
//      leaves the other's answer out until it is undone as well.
// Also: a listed outline (the assistant's topics) keeps the model's mark in
// the listed numbering; a mark of `true` is no topic number; a comparison with
// no bank of its own draws nothing, so its own questions are written first.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

const scratch = mkdtempSync(join(tmpdir(), 'comparison-topic-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');

let failures = 0;
let passes = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { passes++; console.log(`  ok   ${label}`); }
    else { failures++; console.log(`  FAIL ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (t) => console.log(`\n${t}`);

// ---- the stub model -------------------------------------------------------------------
const TRADITIONS = ['Vietnamese Architecture', 'Japanese Architecture', 'Chinese Architecture', 'Korean Architecture'];
const COMPARE_TITLE = 'Telling the Four Traditions Apart';
let answer = 'compareMid';
const bodies = [];
const topic = (title, extra = {}) => ({ title, description: `What marks ${title} and where it is seen.`, ...extra });
const ANSWERS = {
    // The comparison written third: the code puts it last.
    compareMid: () => [topic(TRADITIONS[0]), topic(TRADITIONS[1]), topic(COMPARE_TITLE, { compares: [1, 2, 4, 5] }), topic(TRADITIONS[2]), topic(TRADITIONS[3])],
    plain: () => TRADITIONS.map(t => topic(t)),
    // One real topic, itself, a number past the end and a word: no comparison.
    tooFew: () => [...TRADITIONS.map(t => topic(t)), topic('Side by Side', { compares: [1, 5, 9, 'two'] })],
    // Two marked: the first is the comparison, the second an ordinary topic.
    two: () => [...TRADITIONS.map(t => topic(t)), topic(COMPARE_TITLE, { compares: [1, 2, 3, 4] }), topic('Another Comparison', { compares: [1, 2] })],
    // More topics than a short course holds, the comparison last: it stays,
    // and the topics cut are not in it.
    tooMany: () => [...Array.from({ length: 14 }, (_, i) => topic(`Building Type ${i + 1}`)), topic(COMPARE_TITLE, { compares: Array.from({ length: 14 }, (_, i) => i + 1) })],
    // `true` is not topic 1: one real topic left, so no comparison.
    boolMark: () => [...TRADITIONS.map(t => topic(t)), topic('Side by Side', { compares: [true, 2] })],
    // A listed outline answered in another order: the comparison first,
    // numbering the four as the model wrote them (2 to 5).
    listed: () => [topic(COMPARE_TITLE, { compares: [2, 3, 4, 5] }), ...TRADITIONS.map(t => topic(t))],
    // The last of the four retitled by the model: its listed place (4) holds
    // the model's item 4, which the third listed title already matched, so
    // item 4 must not stand for two listed topics.
    listedRetitled: () => [topic(COMPARE_TITLE, { compares: [2, 3, 4, 5] }), ...TRADITIONS.slice(0, 3).map(t => topic(t)), topic('Hanok and palaces')],
};
const stub = createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
        if (req.url.endsWith('/models')) {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ data: [{ id: 'stub-model' }] }));
        }
        const body = JSON.parse(raw || '{}');
        const msgs = body.messages || [];
        const system = msgs.find(m => m.role === 'system')?.content || '';
        const user = msgs.filter(m => m.role === 'user').map(m => m.content).join('\n');
        if (!/SHORT COURSE/.test(system)) {
            res.writeHead(400, { 'content-type': 'application/json' });
            return res.end('{"error":{"message":"stub: not part of this gate"}}');
        }
        bodies.push({ system, user });
        const content = JSON.stringify({
            name: 'Four Asian Architectures',
            description: 'Tell Vietnamese, Japanese, Chinese and Korean buildings apart.',
            topics: ANSWERS[answer](),
        });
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

const { default: db } = await import('../server/database.js');
const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
setSetting.run('ai_enabled', 'true');
setSetting.run('embedding_enabled', 'false');
setSetting.run('ui_language', 'en');
setSetting.run('creation_find_resources', 'false');
const short = await import('../server/shortCourses.js');
const { nodeContext, questionSource } = await import('../server/promptContext.js');
const { softDelete } = await import('../server/softDelete.js');
const { provenSitting } = await import('../server/questionTrust.js');
const { createApp } = await import('../server/app.js');
const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const api = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: body ? { 'content-type': 'application/json', origin: base } : { origin: base }, body: body ? JSON.stringify(body) : undefined });
    let json = null;
    try { json = await r.json(); } catch { /* empty */ }
    return { status: r.status, json };
};

const hasTable = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'topic_comparisons'").get();
const topicsOf = (projectId) => db.prepare('SELECT id, title FROM nodes WHERE project_id = ? AND parent_id IS NULL ORDER BY position, id').all(projectId);
const comparedOf = (nodeId) => hasTable
    ? db.prepare('SELECT n.title FROM topic_comparisons c JOIN nodes n ON n.id = c.compared_id WHERE c.node_id = ? ORDER BY c.position').all(nodeId).map(r => r.title)
    : [];
const comparisonsIn = (projectId) => hasTable
    ? db.prepare('SELECT DISTINCT c.node_id FROM topic_comparisons c JOIN nodes n ON n.id = c.node_id WHERE n.project_id = ?').all(projectId).map(r => r.node_id)
    : [];
const write = async (mode, goal = 'I want to learn the differences between Vietnamese, Japanese, Chinese and Korean architecture') => {
    answer = mode;
    return short.writeShortCourseNow({ name: 'Asian architecture', goal });
};

try {
    // ---- 1. the prompt ------------------------------------------------------------------
    section('1. the short course prompt asks for a comparison topic when the goal is to tell things apart');
    const made = await write('compareMid');
    const { system } = bodies.at(-1) || {};
    ok('the prompt names the "compares" field', /"compares"/.test(system || ''));
    ok('the prompt says when: telling several things apart', /tell[^.\n]*apart/i.test(system || ''));
    ok('the prompt puts the comparison topic last', /\blast\b/i.test((system || '').split('\n').find(l => /"compares"/.test(l)) || ''));

    // ---- 2. the outline -----------------------------------------------------------------
    section('2. the outline: the comparison topic comes last and keeps what it compares');
    const titles = topicsOf(made.projectId).map(t => t.title);
    ok('the course has the four traditions and the comparison', titles.length === 5, JSON.stringify(titles));
    ok('the comparison topic is last, where the model put it third', titles.at(-1) === COMPARE_TITLE, JSON.stringify(titles));
    ok('the four keep their order', JSON.stringify(titles.slice(0, 4)) === JSON.stringify(TRADITIONS), JSON.stringify(titles));
    const compNode = topicsOf(made.projectId).at(-1);
    ok('the course keeps which topics it compares, in course order', JSON.stringify(comparedOf(compNode.id)) === JSON.stringify(TRADITIONS), JSON.stringify(comparedOf(compNode.id)));
    ok('the run answers with the comparison last too', made.topics.at(-1)?.title === COMPARE_TITLE);

    const plain = await write('plain', 'Vietnamese, Japanese, Chinese and Korean architecture');
    ok('a course with no topic marked has no comparison', topicsOf(plain.projectId).length === 4 && comparisonsIn(plain.projectId).length === 0);

    const few = await write('tooFew');
    ok('a mark naming fewer than two other real topics is no comparison', comparisonsIn(few.projectId).length === 0 && topicsOf(few.projectId).length === 5);

    const two = await write('two');
    const twoTitles = topicsOf(two.projectId).map(t => t.title);
    ok('of two marked topics only the first compares', comparisonsIn(two.projectId).length === 1, JSON.stringify(comparisonsIn(two.projectId)));
    ok('and it is the last topic', twoTitles.at(-1) === COMPARE_TITLE, JSON.stringify(twoTitles));

    const many = await write('tooMany');
    const manyTopics = topicsOf(many.projectId);
    const { SHORT } = short;
    ok('a course cut to its size keeps its comparison, last', manyTopics.length === SHORT.maxTopics && manyTopics.at(-1).title === COMPARE_TITLE, `${manyTopics.length} topics, last "${manyTopics.at(-1)?.title}"`);
    const manyCompared = comparedOf(manyTopics.at(-1).id);
    ok('and compares only the topics kept', manyCompared.length === SHORT.maxTopics - 1 && manyCompared.every(t => manyTopics.some(m => m.title === t)), JSON.stringify(manyCompared));

    const boolMark = await write('boolMark');
    ok('a mark of true and one topic number is no comparison', comparisonsIn(boolMark.projectId).length === 0);

    // The assistant's listed topics: the model numbers its own answer, the
    // course keeps the listed order.
    answer = 'listed';
    const listedRun = await short.createShortCourse({ name: 'Listed architecture', fromTopic: { title: 'Asian architecture' }, topics: [...TRADITIONS, COMPARE_TITLE] });
    for (let i = 0; i < 100 && topicsOf(listedRun.projectId).length < 5; i++) await new Promise(r => setTimeout(r, 100));
    const listedTopics = topicsOf(listedRun.projectId);
    const listedSystem = bodies.at(-1)?.system || '';
    ok('a listed outline is not asked for a topic on top', /Add no topic/.test(listedSystem) && !/on top of the count/.test(listedSystem));
    ok('a listed outline keeps the comparison the model marked', listedTopics.at(-1)?.title === COMPARE_TITLE
        && JSON.stringify(comparedOf(listedTopics.at(-1)?.id)) === JSON.stringify(TRADITIONS), JSON.stringify({ titles: listedTopics.map(t => t.title), compared: comparedOf(listedTopics.at(-1)?.id) }));

    answer = 'listedRetitled';
    const retitledRun = await short.createShortCourse({ name: 'Retitled architecture', fromTopic: { title: 'Asian architecture' }, topics: [...TRADITIONS, COMPARE_TITLE] });
    for (let i = 0; i < 100 && topicsOf(retitledRun.projectId).length < 5; i++) await new Promise(r => setTimeout(r, 100));
    const retitled = topicsOf(retitledRun.projectId);
    const retitledCompared = comparedOf(retitled.at(-1)?.id);
    ok('one model topic never stands for two listed ones: a retitled topic keeps its own number', retitled.at(-1)?.title === COMPARE_TITLE
        && JSON.stringify(retitledCompared) === JSON.stringify(TRADITIONS), JSON.stringify({ titles: retitled.map(t => t.title), compared: retitledCompared }));
    const retitledKorean = db.prepare('SELECT description FROM nodes WHERE id = ?').get(retitled.find(t => t.title === TRADITIONS[3])?.id)?.description || '';
    ok('and its Overview is the retitled item\'s, not a neighbour\'s', retitledKorean.includes('Hanok and palaces'), retitledKorean);

    // ---- 3. what the writers read ---------------------------------------------------------
    section('3. every writer and checker of the comparison topic reads what it compares');
    const plainTopic = topicsOf(made.projectId)[0];
    for (const call of ['feed.lesson', 'material.check', 'material.cards']) {
        let text = '';
        try { text = nodeContext(compNode.id, { call }).text; } catch (e) { text = `threw: ${e.message}`; }
        ok(`${call}: names all four traditions with their Overviews`, TRADITIONS.every(t => text.includes(t) && text.includes(`What marks ${t}`)), text.slice(0, 200));
    }
    const verify = questionSource(compNode.id);
    ok('the answer check reads them too', TRADITIONS.every(t => verify.includes(t)));
    const plainContext = nodeContext(plainTopic.id, { call: 'material.check' }).text;
    ok('an ordinary topic\'s context names no other tradition', !TRADITIONS.slice(1).some(t => plainContext.includes(t)) && !/compar/i.test(plainContext));

    // ---- 4. the check draws from all of them ----------------------------------------------
    section('4. the comparison topic\'s check mixes every compared topic');
    const nodes = topicsOf(made.projectId);
    const addBank = (nodeId, n, label) => {
        const qs = Array.from({ length: n }, (_, i) => ({
            uuid: randomUUID(), type: 'multiple_choice', question: `${label} question ${i + 1}?`,
            options: ['A', 'B', 'C', 'D'], correct_answer: 'A', explanation: 'Because.',
        }));
        const quizId = Number(db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)').run(nodeId, `${label} bank`, JSON.stringify(qs)).lastInsertRowid);
        return { quizId, qs };
    };
    const banks = new Map();
    for (const n of nodes) if (n.id !== compNode.id) banks.set(n.id, addBank(n.id, 4, n.title));
    // No comparison questions yet: the check draws nothing, so its own bank
    // is written first, never a check of the four topics' questions alone.
    const bare = await api('GET', `/api/nodes/${compNode.id}/mastery-check/draw`);
    ok('with no bank of its own the comparison draws nothing yet', bare.status === 200 && (bare.json?.questions || []).length === 0 && bare.json?.bankSize === 0, JSON.stringify(bare.json).slice(0, 200));
    banks.set(compNode.id, addBank(compNode.id, 2, compNode.title));
    const nodeOfQuiz = new Map([...banks].map(([nodeId, b]) => [b.quizId, nodeId]));
    const draw = await api('GET', `/api/nodes/${compNode.id}/mastery-check/draw`);
    const drawn = (draw.json?.questions || []).map(q => nodeOfQuiz.get(q.quizId));
    ok('the draw answers', draw.status === 200, JSON.stringify(draw.json).slice(0, 200));
    ok('it holds the check\'s size', drawn.length === 10, `${drawn.length}`);
    const tradIds = nodes.slice(0, 4).map(n => n.id);
    ok('every one of the four traditions is in it', tradIds.every(id => drawn.includes(id)), JSON.stringify(drawn));
    ok('and the comparison topic\'s own questions', drawn.includes(compNode.id), JSON.stringify(drawn));
    ok('never two from one topic in a row', drawn.every((id, i) => i === 0 || id !== drawn[i - 1]), JSON.stringify(drawn));
    const plainDraw = await api('GET', `/api/nodes/${plainTopic.id}/mastery-check/draw`);
    ok('an ordinary topic draws only its own', (plainDraw.json?.questions || []).length === 4 && (plainDraw.json?.questions || []).every(q => nodeOfQuiz.get(q.quizId) === plainTopic.id));

    // ---- 5. the answers are its proof -------------------------------------------------------
    section('5. answers to the compared topics\' questions are proof for the comparison topic');
    const asked = (draw.json?.questions || []).map(q => ({ quizId: q.quizId, index: q.index, uuid: q.uuid, stem: q.question, correct: true }));
    const submit = await api('POST', `/api/projects/${made.projectId}/mastery/mastery-check`, {
        nodeId: compNode.id, score: asked.length, total: asked.length, asked, attemptId: `cmp-${Date.now()}`,
    });
    ok('the check is judged on all ten', submit.json?.proven_total === 10, JSON.stringify(submit.json).slice(0, 300));
    ok('it passes', submit.json?.passed === true);
    ok('and completes the comparison topic', db.prepare('SELECT status FROM nodes WHERE id = ?').get(compNode.id)?.status === 'completed');
    // A course that does not compare: its questions are not this topic's proof.
    const other = topicsOf(plain.projectId)[0];
    const stranger = addBank(other.id, 4, 'Unrelated');
    const strangerAsked = stranger.qs.map((q, index) => ({ quizId: stranger.quizId, index, uuid: q.uuid, stem: q.question, correct: true }));
    const refused = await api('POST', `/api/projects/${made.projectId}/mastery/mastery-check`, {
        nodeId: compNode.id, score: 4, total: 4, asked: strangerAsked, attemptId: `cmp-stranger-${Date.now()}`,
    });
    ok('questions of a topic it does not compare are not its proof', refused.json?.unproven === true && !refused.json?.passed, JSON.stringify(refused.json).slice(0, 200));
    const loose = provenSitting({ nodeIds: [compNode.id], asked: strangerAsked, score: 4, total: 4 });
    ok('named by its topics alone, a sitting still proves only their questions', loose.total === 0, JSON.stringify(loose));

    // ---- 6. a report takes the answer out of the comparison's evidence -----------------------
    section('6. a reported question leaves the comparison check it was answered in');
    const first = (draw.json?.questions || []).find(q => nodeOfQuiz.get(q.quizId) === tradIds[0]);
    const evidenceBefore = db.prepare("SELECT total FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'mastery_check' ORDER BY id DESC LIMIT 1").get(compNode.id)?.total;
    const report = await api('POST', '/api/item-reports', { ref: `q:${first?.uuid}`, reason: 'wrong', surface: 'mastery_check' });
    const evidenceAfter = db.prepare("SELECT total FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'mastery_check' ORDER BY id DESC LIMIT 1").get(compNode.id)?.total;
    ok('the report is filed', report.status === 201 || report.status === 200, JSON.stringify(report.json).slice(0, 200));
    ok('the comparison check\'s evidence holds one answer fewer', evidenceBefore === 10 && evidenceAfter === 9, `${evidenceBefore} -> ${evidenceAfter}`);
    // A second report, on another compared topic's question, then the first
    // undone: the second still holds its answer out.
    const checkTotal = () => db.prepare("SELECT total FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'mastery_check' ORDER BY id DESC LIMIT 1").get(compNode.id)?.total;
    const second = (draw.json?.questions || []).find(q => nodeOfQuiz.get(q.quizId) === tradIds[1]);
    const report2 = await api('POST', '/api/item-reports', { ref: `q:${second?.uuid}`, reason: 'wrong', surface: 'mastery_check' });
    const afterTwo = checkTotal();
    const undoFirst = await api('DELETE', `/api/item-reports/${report.json?.report?.id}`);
    const afterUndo = checkTotal();
    ok('two reports on two compared topics take two answers out', afterTwo === 8, `${afterTwo}`);
    ok('undoing the first leaves the second\'s answer out', undoFirst.status === 200 && afterUndo === 9, `${undoFirst.status} ${afterUndo}`);
    await api('DELETE', `/api/item-reports/${report2.json?.report?.id}`);
    ok('undoing both gives the check back whole', checkTotal() === 10, `${checkTotal()}`);

    // ---- 4b. a deleted compared topic leaves the mix ------------------------------------------
    section('4b. a compared topic deleted leaves the mix');
    softDelete('nodes', tradIds[3]);
    const after = await api('GET', `/api/nodes/${compNode.id}/mastery-check/draw`);
    const afterNodes = (after.json?.questions || []).map(q => nodeOfQuiz.get(q.quizId));
    ok('no question of the deleted topic is drawn', afterNodes.length > 0 && !afterNodes.includes(tradIds[3]), JSON.stringify(afterNodes));
    const ctxAfter = nodeContext(compNode.id, { call: 'material.check' }).text;
    ok('and the writers no longer read it', !ctxAfter.includes(TRADITIONS[3]) && ctxAfter.includes(TRADITIONS[0]));

    // ---- 6b. a report while the comparison topic is deleted -----------------------------------
    section('6b. a question reported while its comparison topic is deleted leaves that check too');
    softDelete('nodes', compNode.id);
    const beforeDeletedReport = checkTotal();
    const third = (draw.json?.questions || []).find(q => nodeOfQuiz.get(q.quizId) === tradIds[2]);
    const report3 = await api('POST', '/api/item-reports', { ref: `q:${third?.uuid}`, reason: 'wrong', surface: 'mastery_check' });
    ok('the report is filed', report3.status === 201 || report3.status === 200, JSON.stringify(report3.json).slice(0, 200));
    ok('the deleted comparison\'s check holds one answer fewer, ready for a restore', checkTotal() === beforeDeletedReport - 1, `${beforeDeletedReport} -> ${checkTotal()}`);
} finally {
    await new Promise(r => server.close(r));
    await new Promise(r => stub.close(r));
    try { db.close(); } catch { /* closed */ }
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the file */ }
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
