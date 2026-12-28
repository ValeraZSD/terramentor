// tools/question-trust-gates.mjs — a question no verifier confirmed is
// PRACTICE, NEVER PROOF.
//
// Run:  node tools/question-trust-gates.mjs [--server <dir>]
//
// Every model-written question is answered cold by a second pass before it is
// served (verifyQuestion, server/feedQuality.js). When that pass gives no
// verdict the question is still served — re-authoring would meet the same
// verifier — but before server/questionTrust.js it was then treated exactly
// like a checked one: its answer wrote mastery evidence, it sat in the
// mastery-check bank and was drawn, and a placement probe built on it seeded a
// prior. This asserts, on a scratch library, that each of those shapes now
// counts for nothing, and that a later successful verification makes it count:
//
//   1. a feed question stamped unverified (and the pre-fix shape, where only
//      the row's meta said `verified: false`) writes no evidence; a checked
//      one does; the old meta flag is carried onto the question at startup;
//   2. a bank question stamped unverified is never drawn — not by the check,
//      not by a practice sitting — and a recall card built from one writes no
//      evidence; a practice sitting's evidence leaves it out of the total;
//   3. vetQuiz, handed a verifier that answers nothing parseable, STAMPS what it
//      keeps (a stub model on loopback; nothing billed);
//   4. a placement probe question with `verified: false` or the stamp seeds no
//      prior and writes no evidence; a checked one does both;
//   5. the feed's background chain asks the verifier again about questions a
//      draw held back: a confirmed one loses its stamp and COUNTS (drawn, and
//      its feed answer writes evidence), a disputed one is deleted, a silent one
//      waits longer — each asked once, never in a loop;
//   6. a sitting's answers are found by the question's uuid, so a veto that
//      splices the bank while a sitting is open cannot land a stamped
//      question's answer on a checked one's place (evidence and ask-record);
//      an entry that cannot be identified, or a sitting with no `asked`, is
//      not proof in a bank holding a stamped question;
//   7. finalizeQuiz stores a model's bank stamped PENDING, so nothing of it is
//      proof while vetQuiz runs; vetQuiz confirms, deletes or re-stamps each
//      question by uuid; a cancelled vetting leaves the rest stamped for the
//      chain; an imported question is stamped only when its file says
//      `unchecked`;
//      a quiz somebody waits for replaces each question that fails (7b);
//   8. capture's enrichment questions are stamped pending, due at once.
//
// `--server <dir>` runs the same assertions against another copy of server/
// (the pre-fix code) to prove they fail there.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';

const argv = process.argv.slice(2);
const si = argv.indexOf('--server');
const B = si >= 0
    ? pathToFileURL(resolve(argv[si + 1]) + '/').href
    : new URL('../server/', import.meta.url).href;

const scratch = mkdtempSync(join(tmpdir(), 'question-trust-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

// ---- the stub model: loopback only, set BEFORE any module can call out ------
// Routed by what the question SAYS, so one burst can confirm one question,
// dispute another and get nothing parseable about a third.
const verifierCalls = new Map();
const stub = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
        const msgs = (() => { try { return JSON.parse(body).messages || []; } catch { return []; } })();
        const system = msgs.find(m => m.role === 'system')?.content || '';
        const user = msgs.find(m => m.role === 'user')?.content || '';
        let content;
        if (/checking a question before it is shown|checking an ORDERING question|audit the MODEL ANSWER/.test(system)) {
            const tag = (user.match(/\b(CONFIRM|DISPUTE|SILENT|WORKING|UNSURE|LOWERSEQ|NUMSEQ|NUMWRONG|NUMBADIDX|NUMBERED|NUMGUARD)\w*/) || [])[0] || 'SILENT';
            verifierCalls.set(tag, (verifierCalls.get(tag) || 0) + 1);
            content = tag === 'WORKING'
                // Working first, TeX braces and all, then the verdict in a fence.
                ? 'Since $\\dfrac{f\'(h) - f\'(0)}{h} = \\dfrac{2}{h^4}e^{-1/h^2}$, that is $\\dfrac{e^{-1/h^2}}{h^k}$ with $k = 4$; likewise $2 + 2 = 4$.\n\n```json\n'
                    + JSON.stringify({ verdict: 'ok', answer: '4', eliminable: 0, reason: 'With f\'(0)=0 the quotient is 2e^{-1/h^2}/h^4.' }) + '\n```'
                : tag.startsWith('CONFIRM') ? JSON.stringify({ verdict: 'ok', answer: '4', reason: 'agrees', eliminable: 0 })
                : tag.startsWith('DISPUTE') ? JSON.stringify({ verdict: 'ok', answer: '5', reason: 'the key is wrong', eliminable: 0 })
                // The order solved cold, every step written in lower case.
                : tag.startsWith('LOWERSEQ') ? JSON.stringify({ verdict: 'ok', answer: ['boil', 'cool', 'serve'], reason: 'agrees', eliminable: 0 })
                // The order solved cold, each step copied with the number the prompt listed it under.
                : tag.startsWith('NUMSEQ') ? JSON.stringify({ verdict: 'ok', answer: ['2) Boil', '3. Cool', '1. Serve'], reason: 'agrees', eliminable: 0 })
                : tag.startsWith('NUMWRONG') ? JSON.stringify({ verdict: 'ok', answer: ['3. Cool', '2. Boil', '1. Serve'], reason: 'cool first', eliminable: 0 })
                // The right steps in the right order, each under a number it was not listed under.
                : tag.startsWith('NUMBADIDX') ? JSON.stringify({ verdict: 'ok', answer: ['1. Boil', '2. Cool', '3. Serve'], reason: 'agrees', eliminable: 0 })
                // Steps whose own text starts with a number, copied exactly.
                : tag.startsWith('NUMBERED') ? JSON.stringify({ verdict: 'ok', answer: ['1. Boil', '2. Cool', '3. Serve'], reason: 'agrees', eliminable: 0 })
                // "1. Boil" is a shown step of its own, and step 1 is "Boil".
                : tag.startsWith('NUMGUARD') ? JSON.stringify({ verdict: 'ok', answer: ['1. Boil', 'Boil', 'Cool'], reason: 'agrees', eliminable: 0 })
                // A word the prompt never offered, with an answer that matches the key.
                : tag.startsWith('UNSURE') ? JSON.stringify({ verdict: 'unsure', answer: '4', reason: 'not certain', eliminable: 0 })
                : 'I would rather not say.';
        } else if (/checking a practice drill/.test(system)) {
            // A cold drill answer: the prompt repeated in lower case for "Mercury", the key for the rest.
            const keyOf = { Sodium: 'Na', Iron: 'Fe' };
            const answers = [...user.matchAll(/^(\d+)\. (.+)$/gm)].map(m => ({ n: Number(m[1]), answer: m[2] === 'Mercury' ? 'mercury' : keyOf[m[2]] ?? 'x' }));
            content = JSON.stringify({ answers });
        } else {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end('{"error":{"message":"stub: not part of this gate"}}');
            return;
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

const { default: db } = await import(B + 'database.js');
const { consumeFeedItem } = await import(B + 'feed.js');
const { drawFromNode, drawFromQuiz } = await import(B + 'questionLog.js');
const { vetQuiz } = await import(B + 'studyMaterial.js');
const { setProbeQuestions, recordProbeAnswer, createProbe } = await import(B + 'placement.js');
await import(B + 'feedGen.js'); // subscribes to the draw's held-back notice
let trust = null;
try { trust = await import(B + 'questionTrust.js'); } catch { /* the pre-fix tree has no such module */ }

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || !detail ? '' : `  (${detail})`}`);
};
const setSetting = (k, v) => db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
).run(k, v);
setSetting('ai_enabled', 'true');

const evidence = (nodeId) => db.prepare('SELECT COUNT(*) AS n FROM mastery_evidence WHERE node_id = ?').get(nodeId).n;
const mc = (text, extra = {}) => ({ question: text, type: 'multiple_choice', options: ['3', '4', '5', '6'], correct_answer: '4', explanation: 'Two and two make four.', ...extra });
/** The stamp as the authoring paths write it, `minutesAgo` old (so it may already be due). */
const stamp = (q, minutesAgo = 0) => {
    const at = Date.now() - minutesAgo * 60000;
    return { ...q, unverified: { reason: 'verifier returned nothing usable', tries: 1, at: new Date(at).toISOString(), next: new Date(at + 15 * 60000).toISOString() } };
};
// Archived, so the burst's focus window is empty and the only work it can
// find is what this gate puts in front of it.
const mkProject = (name) => db.prepare("INSERT INTO projects (name, status) VALUES (?, 'archived')").run(name).lastInsertRowid;
const mkNode = (pid, title, position = 0) => db.prepare('INSERT INTO nodes (project_id, title, position) VALUES (?, ?, ?)').run(pid, title, position).lastInsertRowid;
const feedRow = (nodeId, seq, content, meta) => db.prepare(
    "INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'question', ?, ?, ?, 'ready')",
).run(nodeId, seq, JSON.stringify(content), JSON.stringify(meta)).lastInsertRowid;
const answer = (nodeId, feedItemId, key, kind = 'question') =>
    consumeFeedItem({ key, kind, feedItemId, nodeId, result: { correct: true, gradedBy: 'local' } });

// ---- 1. the feed ----------------------------------------------------------------
console.log('--- 1. a feed question nobody confirmed writes no evidence ---');
const feedProject = mkProject('Feed');
const fnode = mkNode(feedProject, 'Adding small numbers');
const checked = feedRow(fnode, 2, mc('What is 2 + 2?'), { questionType: 'multiple_choice', verified: true });
const legacy = feedRow(fnode, 4, mc('What is 1 + 3?'), { questionType: 'multiple_choice', verified: false, unverified: 'verifier returned nothing usable' });
const stamped = feedRow(fnode, 6, stamp(mc('What is 3 + 1?')), { questionType: 'multiple_choice', verified: false });

answer(fnode, checked, `fi-${checked}`);
check('control: a checked feed question\'s answer writes evidence', evidence(fnode) === 1, `${evidence(fnode)} rows`);
answer(fnode, legacy, `fi-${legacy}`);
check('the pre-fix shape (only the meta says verified:false) writes none', evidence(fnode) === 1, `${evidence(fnode)} rows`);
answer(fnode, stamped, `fi-${stamped}`);
check('a question stamped unverified on its content writes none', evidence(fnode) === 1, `${evidence(fnode)} rows`);

const legacy2 = feedRow(fnode, 8, mc('What is 0 + 4?'), { questionType: 'multiple_choice', verified: false, unverified: 'verifier unavailable (fetch failed)' });
const moved = trust?.adoptLegacyFeedFlags ? trust.adoptLegacyFeedFlags() : 0;
const legacyContent = JSON.parse(db.prepare('SELECT content FROM feed_items WHERE id = ?').get(legacy2).content);
check('at startup the old meta flag is carried onto the question, so the card can show it',
    !!legacyContent.unverified && legacyContent.unverified.reason === 'verifier unavailable (fetch failed)', `moved ${moved}`);
check('...and doing it again moves nothing', (trust?.adoptLegacyFeedFlags ? trust.adoptLegacyFeedFlags() : -1) === 0);

// ---- 2. the bank ------------------------------------------------------------------
console.log('\n--- 2. a bank question nobody confirmed is never drawn ---');
const bankProject = mkProject('Bank');
const bnode = mkNode(bankProject, 'Kirchhoff\'s laws');
const bankQs = [
    ...Array.from({ length: 8 }, (_, i) => mc(`Checked question ${i + 1}: what is 2 + 2?`)),
    stamp(mc('Unchecked question A: what is 2 + 2?')),
    stamp(mc('Unchecked question B: what is 2 + 2?')),
];
const bankQuiz = db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)').run(bnode, 'Bank', JSON.stringify(bankQs)).lastInsertRowid;
const checkDraw = drawFromNode(bnode, 50);
check('the mastery check\'s draw hands out only the checked questions',
    checkDraw.questions.length === 8 && !checkDraw.questions.some(q => q.question.unverified), `${checkDraw.questions.length} drawn`);
check('...and says how many it held back', checkDraw.unverified === 2 && checkDraw.bankSize === 8, JSON.stringify({ bankSize: checkDraw.bankSize, unverified: checkDraw.unverified }));
const sitting = drawFromQuiz(bankQuiz, 50);
check('a practice sitting\'s draw holds them back too', sitting.questions.length === 8, `${sitting.questions.length} drawn`);

const before = evidence(bnode);
answer(bnode, null, `recall-${bnode}-${bankQuiz}-8`, 'recall');
check('a recall card built from one writes no evidence', evidence(bnode) === before, `${evidence(bnode) - before} written`);
answer(bnode, null, `recall-${bnode}-${bankQuiz}-0`, 'recall');
check('control: a recall card from a checked one does', evidence(bnode) === before + 1);

// Named the way the sitting names them: by uuid (section 6 is why).
const bankUuids = JSON.parse(db.prepare('SELECT questions FROM quizzes WHERE id = ?').get(bankQuiz).questions).map(q => q.uuid);
const proven = trust?.provenSitting
    ? trust.provenSitting({ quizId: bankQuiz, asked: [...Array.from({ length: 8 }, (_, i) => ({ index: i, uuid: bankUuids[i], correct: i < 6 })), { index: 8, uuid: bankUuids[8], correct: true }, { index: 9, uuid: bankUuids[9], correct: false }], score: 7, total: 10 })
    : null;
check('a whole-row practice sitting\'s evidence leaves them out: 7/10 sat, 6/8 counted',
    proven?.score === 6 && proven?.total === 8, JSON.stringify(proven));

// ---- 2b. the stream, beside a bank it cannot ask from ---------------------------------
console.log('\n--- 2b. a bank nobody confirmed does not stand in for the parts\' own questions ---');
const { nextMissing, pendingMaterial } = await import(B + 'feedGen.js');
const snode = mkNode(bankProject, 'Series circuits', 2);
db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'plan', 0, ?, '{}', 'internal')")
    .run(snode, JSON.stringify({ parts: [{ title: 'Current', focus: '' }, { title: 'Voltage', focus: '' }] }));
db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'lesson', 1, 'Part one.', '{}', 'ready')").run(snode);
db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)')
    .run(snode, 'Bank', JSON.stringify(Array.from({ length: 10 }, (_, i) => stamp(mc(`Unchecked ${i}: what is 2 + 2?`)))));
check('a topic whose whole bank is unconfirmed still gets its part\'s own question written',
    nextMissing(snode)?.type === 'question', JSON.stringify(nextMissing(snode)?.type ?? null));
db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'question', 2, ?, '{}', 'ready')").run(snode, JSON.stringify(mc('Part one question: what is 2 + 2?')));
db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'lesson', 3, 'Part two.', '{}', 'ready')").run(snode);
db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'question', 4, ?, '{}', 'ready')").run(snode, JSON.stringify(mc('Part two question: what is 2 + 2?')));
db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'practice', 100, '{}', '{}', 'ready')").run(snode);
check('...but it is not written a SECOND bank while the verifier is down (that would repeat every burst)',
    nextMissing(snode) === null && pendingMaterial(snode)?.kind === 'flashcards', JSON.stringify({ next: nextMissing(snode), material: pendingMaterial(snode)?.kind }));

// ---- 3. vetQuiz stamps what it keeps ------------------------------------------------
console.log('\n--- 3. a bank written while the verifier answers nothing is stamped ---');
const vnode = mkNode(bankProject, 'Ohm\'s law', 1);
const vqs = [mc('SILENT one: what is 2 + 2?'), mc('SILENT two: what is 2 + 2?')];
const vquiz = db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)').run(vnode, 'Vetted', JSON.stringify(vqs)).lastInsertRowid;
const vres = await vetQuiz(vnode, { id: vquiz, questions: vqs });
const vstored = JSON.parse(db.prepare('SELECT questions FROM quizzes WHERE id = ?').get(vquiz).questions);
check('both are kept (the feed is not starved)', vstored.length === 2, `${vstored.length} kept`);
check('...and both are STAMPED on the stored row', vstored.every(q => q.unverified && q.unverified.reason), JSON.stringify(vstored.map(q => q.unverified ?? null)));
check('...and counted as unverified in what the route returns', vres.unverified === 2);
check('...so the check draws neither', drawFromNode(vnode, 10).questions.length === 0);

// ---- 4. placement ---------------------------------------------------------------------
console.log('\n--- 4. an unconfirmed probe question seeds nothing ---');
const seededIn = (pid) => db.prepare(`
    SELECT COUNT(*) AS n FROM node_mastery nm JOIN nodes n ON n.id = nm.node_id
    WHERE n.project_id = ? AND nm.placement_prior IS NOT NULL`).get(pid).n;
const placementEvidence = (pid) => db.prepare(`
    SELECT COUNT(*) AS n FROM mastery_evidence me JOIN nodes n ON n.id = me.node_id
    WHERE n.project_id = ? AND me.evidence_type = 'placement'`).get(pid).n;
const probeCase = (label, shape) => {
    const pid = db.prepare('INSERT INTO projects (name) VALUES (?)').run(`Probe ${label}`).lastInsertRowid;
    const phase = db.prepare('INSERT INTO nodes (project_id, title, position) VALUES (?, ?, 0)').run(pid, 'Phase').lastInsertRowid;
    for (let i = 0; i < 8; i++) db.prepare('INSERT INTO nodes (project_id, parent_id, title, position) VALUES (?, ?, ?, ?)').run(pid, phase, `Topic ${i + 1}`, i);
    const probe = createProbe(pid, { limit: 4 });
    setProbeQuestions(probe.id, probe.targets.map((t, i) => shape({
        node_id: t.node_id, seq: t.seq, type: 'multiple_choice', question: `Probe question ${i}?`,
        options: ['a', 'b', 'c', 'd'], correct_answer: 'a', explanation: 'because', verified: true,
    })));
    recordProbeAnswer(probe.id, { questionIndex: 3, correct: true });
    // Archived afterwards, so the burst in section 5 does not try to teach it.
    db.prepare("UPDATE projects SET status = 'archived' WHERE id = ?").run(pid);
    return { seeded: seededIn(pid), evidence: placementEvidence(pid) };
};
const good = probeCase('checked', q => q);
check('control: a checked probe answer seeds its topic and the ones before it', good.seeded > 1 && good.evidence === 1, JSON.stringify(good));
const old = probeCase('pre-fix', q => ({ ...q, verified: false }));
check('a probe stored with verified:false (the pre-fix shape) seeds nothing', old.seeded === 0, JSON.stringify(old));
check('...and records no evidence', old.evidence === 0, JSON.stringify(old));
const st = probeCase('stamped', q => stamp(q));
check('a probe question stamped unverified seeds nothing', st.seeded === 0 && st.evidence === 0, JSON.stringify(st));

// ---- 5. asked again later -------------------------------------------------------------
console.log('\n--- 5. a later verdict decides it, asked once each, off the request path ---');
const rproject = mkProject('Reverify');
const rnode = mkNode(rproject, 'Adding small numbers again');
const rqs = [
    ...Array.from({ length: 7 }, (_, i) => mc(`Checked ${i + 1}: what is 2 + 2?`)),
    stamp(mc('CONFIRM me: what is 2 + 2?'), 60),
    stamp(mc('DISPUTE me: what is 2 + 2?'), 60),
    stamp(mc('SILENT me: what is 2 + 2?'), 60),
];
const rquiz = db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)').run(rnode, 'Bank', JSON.stringify(rqs)).lastInsertRowid;
const rfeed = feedRow(rnode, 2, stamp(mc('CONFIRMED in the feed: what is 2 + 2?'), 60), { questionType: 'multiple_choice', verified: false });
verifierCalls.clear();
const heldDraw = drawFromNode(rnode, 50); // the check opens: 3 held back → the chain is told
check('the draw that holds them back does not wait for a verdict', heldDraw.questions.length === 7 && verifierCalls.size === 0);

const waitFor = async (pred, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (pred()) return true; await new Promise(r => setTimeout(r, 100)); }
    return pred();
};
const bankNow = () => JSON.parse(db.prepare('SELECT questions FROM quizzes WHERE id = ?').get(rquiz)?.questions || '[]');
const settled = await waitFor(() => {
    const qs = bankNow();
    const feed = JSON.parse(db.prepare('SELECT content FROM feed_items WHERE id = ?').get(rfeed).content);
    return !qs.some(q => /DISPUTE/.test(q.question)) && !feed.unverified && (qs.find(q => /SILENT/.test(q.question))?.unverified?.tries ?? 1) > 1;
});
check('the chain reached every due question', settled);
const after = bankNow();
const confirmed = after.find(q => /CONFIRM me/.test(q.question));
check('a confirmed question loses its stamp and records when', !!confirmed && !confirmed.unverified && !!confirmed.verifiedAt, JSON.stringify(confirmed ?? null));
check('...and the check now draws it', drawFromNode(rnode, 50).questions.some(q => /CONFIRM me/.test(q.question.question)));
check('a disputed question is deleted, like any vetoed one', !after.some(q => /DISPUTE/.test(q.question)));
const silent = after.find(q => /SILENT me/.test(q.question));
check('a question still without a verdict stays stamped, and waits longer', !!silent?.unverified && silent.unverified.tries === 2 && Date.parse(silent.unverified.next) > Date.now() + 20 * 60000, JSON.stringify(silent?.unverified ?? null));
check('each was asked exactly once (no loop on a silent verifier)',
    verifierCalls.get('CONFIRM') === 1 && verifierCalls.get('CONFIRMED') === 1 && verifierCalls.get('DISPUTE') === 1 && verifierCalls.get('SILENT') === 1, JSON.stringify([...verifierCalls]));
const beforeFeed = evidence(rnode);
answer(rnode, rfeed, `fi-${rfeed}`);
check('a feed question confirmed later counts: its answer writes evidence', evidence(rnode) === beforeFeed + 1, `${evidence(rnode) - beforeFeed} written`);

// ---- 6. a position is not an identity ---------------------------------------------------
console.log('\n--- 6. an asked question is found by its uuid; one that cannot be identified is not proof ---');
const { logAsked } = await import(B + 'questionLog.js');
const unode = mkNode(bankProject, 'Shifted bank', 3);
const uquiz = db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)').run(unode, 'Bank', JSON.stringify([
    stamp(mc('Shift S0: what is 2 + 2?')), stamp(mc('Shift S1: what is 2 + 2?')),
    mc('Shift C2: what is 2 + 2?'), mc('Shift C3: what is 2 + 2?'), mc('Shift C4: what is 2 + 2?'), mc('Shift C5: what is 2 + 2?'),
])).lastInsertRowid;
const uBank = () => JSON.parse(db.prepare('SELECT questions FROM quizzes WHERE id = ?').get(uquiz).questions);
const drawnCopy = uBank(); // what a whole-row sitting drew, with each question's place in it
// The background chain disputes S0 while the sitting is open: the row is spliced.
trust?.applyVerdict?.({ where: 'bank', quizId: uquiz, index: 0, uuid: drawnCopy[0].uuid, question: drawnCopy[0] }, { available: true, ok: false, reason: 'the key is wrong' });
check('fixture: the veto moved every later question up one place', uBank().length === 5 && uBank()[1].question.startsWith('Shift C2'));
// The learner answered S1 (unchecked, marked) and C2..C5, all right, with the
// positions the copy was drawn at.
const shiftedAsked = drawnCopy.slice(1).map((q, i) => ({ index: i + 1, uuid: q.uuid, correct: true }));
const shifted = trust?.provenSitting?.({ quizId: uquiz, asked: shiftedAsked, score: 5, total: 5 });
check('the stamped S1 stays out of the evidence after the shift: 4/4, not 5/5 (by position, index 1 is now the checked C2)',
    shifted?.score === 4 && shifted?.total === 4, JSON.stringify(shifted));
const logBefore = db.prepare('SELECT COUNT(*) AS n FROM question_log').get().n;
logAsked([{ quizId: uquiz, index: 1, uuid: drawnCopy[1].uuid, correct: true }], 'quiz');
const logged = db.prepare('SELECT question_uuid, question_index FROM question_log ORDER BY id DESC LIMIT 1').get();
check('the ask-record names the question answered (S1, now at 0), not whatever moved into its old place',
    db.prepare('SELECT COUNT(*) AS n FROM question_log').get().n === logBefore + 1 && logged?.question_uuid === drawnCopy[1].uuid && logged?.question_index === 0, JSON.stringify(logged));
const blind = trust?.provenSitting?.({ quizId: uquiz, asked: [{ index: 1, correct: true }], score: 1, total: 1 });
check('an entry with no uuid and no stem, in a bank holding a stamped question, is not proof', blind?.total === 0, JSON.stringify(blind));
const wrongStem = trust?.provenSitting?.({ quizId: uquiz, asked: [{ index: 1, stem: drawnCopy[1].question, correct: true }], score: 1, total: 1 });
check('...and one whose stem no longer matches its position is not either', wrongStem?.total === 0, JSON.stringify(wrongStem));
const rightStem = trust?.provenSitting?.({ quizId: uquiz, asked: [{ index: 1, stem: uBank()[1].question, correct: true }], score: 1, total: 1 });
check('control: a stem that matches its position counts', rightStem?.score === 1 && rightStem?.total === 1, JSON.stringify(rightStem));
const noAsked = trust?.provenSitting?.({ quizId: uquiz, asked: [], score: 5, total: 5 });
const nullAsked = trust?.provenSitting?.({ quizId: uquiz, asked: null, score: 5, total: 5 });
check('no `asked` at all, for a bank holding a stamped question: the client\'s 5/5 counts for nothing',
    noAsked?.total === 0 && nullAsked?.total === 0, JSON.stringify([noAsked, nullAsked]));
const plainBank = db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)').run(unode, 'Plain', JSON.stringify([mc('Plain P1: what is 2 + 2?')])).lastInsertRowid;
const plain = trust?.provenSitting?.({ quizId: plainBank, asked: null, score: 1, total: 1 });
check('control: with nothing stamped in the row, the client\'s numbers stand', plain?.score === 1 && plain?.total === 1, JSON.stringify(plain));
const twice = trust?.provenSitting?.({ quizId: uquiz, asked: [2, 2, 2, 2].map(() => ({ index: 1, uuid: uBank()[1].uuid, correct: true })), score: 4, total: 4 });
check('one question named four times counts once', twice?.score === 1 && twice?.total === 1, JSON.stringify(twice));

// ---- 7. a bank is stamped from the moment it is stored ---------------------------------
console.log('\n--- 7. a written bank is pending until vetQuiz confirms it; a cancelled vetting leaves it stamped ---');
const { finalizeQuiz } = await import(B + 'studyMaterial.js');
const pnode = mkNode(bankProject, 'Pending bank', 4);
const written = (tag) => JSON.stringify(['CONFIRM p1', 'DISPUTE p2', 'SILENT p3', 'CONFIRM p4'].map(s => mc(`${s} ${tag}: what is 2 + 2?`)));
const pquiz = finalizeQuiz(pnode, written('vetted'), false);
const pBank = (id) => JSON.parse(db.prepare('SELECT questions FROM quizzes WHERE id = ?').get(id)?.questions || '[]');
const stored = pBank(pquiz.id);
check('finalizeQuiz stores every question stamped pending ("not checked yet", no try spent)',
    stored.length === 4 && stored.every(q => q.unverified?.tries === 0 && q.unverified?.reason === 'not checked yet'), JSON.stringify(stored.map(q => q.unverified ?? null)));
check('...so while the vetting runs, the check draws none of them', drawFromNode(pnode, 10).questions.length === 0);
check('...and the background chain leaves them to vetQuiz for now (not due yet)', (trust?.pendingVerifications?.(pnode) ?? []).length === 0);
check('...and hands the caller the uuids the database gave them', pquiz.questions.every(q => typeof q.uuid === 'string') && pquiz.questions.map(q => q.uuid).join() === stored.map(q => q.uuid).join());
verifierCalls.clear();
const pvetted = await vetQuiz(pnode, pquiz);
const pafter = pBank(pquiz.id);
const pq = (t) => pafter.find(q => q.question.startsWith(t));
check('vetQuiz: a confirmed question loses the stamp and records when', ['CONFIRM p1', 'CONFIRM p4'].every(t => pq(t) && !pq(t).unverified && pq(t).verifiedAt), JSON.stringify(pafter));
check('vetQuiz: a disputed question is deleted', !pq('DISPUTE p2') && pafter.length === 3);
check('vetQuiz: a question with no verdict (asked twice) becomes a failed verification the chain retries', pq('SILENT p3')?.unverified?.tries === 1 && verifierCalls.get('SILENT') === 2, JSON.stringify(pq('SILENT p3')?.unverified ?? null));
check('the questions keep the uuids they were stored with (a rewrite from memory would re-mint them)', pafter.every(q => stored.some(s => s.uuid === q.uuid)));
check('...and the check now draws the two confirmed ones', drawFromNode(pnode, 10).questions.length === 2);
check('what vetQuiz returns is the stored row', pvetted.questions.length === 3 && pvetted.unverified === 1);

const anode = mkNode(bankProject, 'Cancelled vetting', 5);
const aquiz = finalizeQuiz(anode, written('cancelled'), false);
const cancel = new AbortController();
cancel.abort();
let abortedThrow = false;
try { await vetQuiz(anode, aquiz, { signal: cancel.signal }); } catch { abortedThrow = true; }
const astored = pBank(aquiz.id);
check('a vetting cancelled from the dock throws', abortedThrow);
check('...and leaves every question it did not decide stamped, never proof', astored.length === 4 && astored.every(q => q.unverified) && drawFromNode(anode, 10).questions.length === 0,
    JSON.stringify(astored.map(q => q.unverified ?? null)));
check('...where the background chain picks them up once the wait is over',
    (trust?.pendingVerifications?.(anode, { now: Date.now() + 16 * 60000, limit: 10 }) ?? []).length === 4);
check('a question a person wrote (an import) is stored unstamped; one a file marks unchecked is stamped pending',
    !!trust?.importedQuestion && !trust.importedQuestion(mc('Hand-written')).unverified && trust.importedQuestion({ ...mc('Marked'), unchecked: true }).unverified?.tries === 0
    && !('unchecked' in trust.importedQuestion({ ...mc('Marked'), unchecked: true })));

// ---- 7b. a quiz somebody waits for replaces what fails ----------------------------------
console.log('\n--- 7b. written question by question: a failed one is replaced, and nothing half checked is drawn ---');
const { writeCheckedQuiz } = await import(B + 'quizWriter.js');
let wseq = 0;
/** One run against scripted replies: `rounds[i]` is the i-th reply's questions, or the error it ends in. */
async function writeRun(rounds, { target = 4, together = true, hold = false, signal, during } = {}) {
    const nodeId = mkNode(bankProject, `Written ${++wseq}`, 20 + wseq);
    const asks = [], steps = [];
    let quiz = null, error = null, drawnEarly = 0;
    try {
        quiz = await writeCheckedQuiz({
            nodeId, target, questionType: 'both', together, signal,
            write: async (ask) => {
                asks.push(ask);
                during?.({ nodeId, round: asks.length });
                const reply = rounds[asks.length - 1] ?? [];
                if (reply instanceof Error) throw reply;
                const text = typeof reply === 'function' ? reply() : JSON.stringify(reply.map(s => (typeof s === 'string' ? mc(`${s} [w${wseq}]: what is {2} + "2"?`) : s)));
                for (let i = 0; i < text.length; i += 37) {
                    // The last words wait until a first check is back, when checks run beside the writing.
                    const last = i + 37 >= text.length;
                    for (let n = 0; last && hold && n < 500 && !steps.some(s => s.ready > 0); n++) await new Promise(r => setTimeout(r, 10));
                    ask.onText(text.slice(i, i + 37));
                    await new Promise(r => setImmediate(r));
                }
                if (reply.thenThrow) throw Object.assign(new Error('stub: broken off'), reply.thenThrow);
                return text;
            },
            onStep: (s) => { steps.push(s); drawnEarly += drawFromNode(nodeId, 10).questions.length; during?.({ nodeId, step: s }); },
        });
    } catch (e) { error = e; }
    const row = db.prepare('SELECT questions FROM live_quizzes WHERE node_id = ?').get(nodeId);
    const bank = row ? JSON.parse(row.questions) : null;
    const back = steps.some((s, i) => i && ((s.written < steps[i - 1].written && !(s.replacing && s.writing && !steps[i - 1].writing)) || s.ready < steps[i - 1].ready || s.total !== target || s.written > target || s.ready > target));
    return { nodeId, asks, steps, quiz, error, bank, drawnEarly, back, counts: asks.map(a => a.count).join(), good: bank?.filter(q => !q.unverified).length ?? 0 };
}
const said = (w) => JSON.stringify({ counts: w.counts, bank: w.bank?.map(q => [q.question.slice(0, 12), !!q.unverified]), error: w.error?.message, last: w.steps.at(-1) });
const GOOD3 = ['CONFIRM a', 'DISPUTE b', 'CONFIRM c', 'CONFIRM d'];

// Not said (undefined): worked out from the models, and the stub's is on this computer.
for (const together of [true, false, undefined]) {
    verifierCalls.clear();
    const w = await writeRun([GOOD3, ['CONFIRM e']], { together: together ?? null, hold: together === true });
    const last = w.steps.at(-1);
    check(`a failed question is replaced: only the missing one is asked for (checked ${together ? 'while' : 'after'} writing${together === undefined ? ', by its own choice' : ''})`,
        w.counts === '4,1' && w.good === 4 && w.bank.length === 4 && !w.bank.some(q => q.question.startsWith('DISPUTE')), said(w));
    check('...the writer is told what the quiz has and what failed, each question is checked once, and the count goes back only by the one that failed',
        w.asks[1].more.written.length === 4 && w.asks[1].more.failed.length === 1 && w.asks[1].more.failed[0].question.startsWith('DISPUTE b')
        && [...verifierCalls.values()].reduce((a, b) => a + b, 0) === 5 && !w.back && w.steps.some(s => s.writing && s.replacing === 1 && s.written === 3) && last.written === 4 && last.ready === 4, said(w) + JSON.stringify([...verifierCalls]));
    check('...and not one of them could be drawn before the end', w.drawnEarly === 0 && drawFromNode(w.nodeId, 10).questions.length === 4, String(w.drawnEarly));
    check(together ? '...with the first ones ready before the last is written' : '...with none checked before all are written',
        w.steps.some(s => s.ready > 0 && s.written < 4 && !s.replacing) === !!together, JSON.stringify(w.steps));
}
{
    const w = await writeRun([GOOD3, ['DISPUTE e'], ['CONFIRM f']]);
    check('a replacement that fails is replaced too', w.counts === '4,1,1' && w.good === 4 && w.bank.length === 4, said(w));
    const short = await writeRun([GOOD3, ['DISPUTE e'], ['DISPUTE f'], ['CONFIRM g']]);
    check('...but not for ever: two more rounds, then the questions that passed are the quiz', short.counts === '4,1,1' && short.good === 3 && short.bank.length === 3 && !short.error, said(short));
    const broken = await writeRun([GOOD3, new Error('stub: the writer went away')]);
    check('a replacement call that fails costs nothing that passed', !broken.error && broken.good === 3 && broken.bank.length === 3, said(broken));
    // The reply ends inside its second question, which no repair can close.
    const cut = await writeRun([['CONFIRM a', 'DISPUTE b', 'DISPUTE c', 'CONFIRM d'], () => JSON.stringify([mc('CONFIRM e: what is 2 + 2?'), mc('CONFIRM f: what is 2 + 2?')]).slice(0, -90) + '\\', ['CONFIRM g']]);
    check('a replacement that arrived whole before its reply was cut off is kept, and ready never passes written',
        cut.counts === '4,2,1' && cut.good === 4 && cut.bank.length === 4 && cut.bank.some(q => q.question.startsWith('CONFIRM e')) && cut.steps.every(s => s.ready <= s.written), said(cut) + JSON.stringify(cut.steps));
    const threw = await writeRun([GOOD3, Object.assign(['CONFIRM e'], { thenThrow: true })]);
    check('...and so is one whose call broke after it', threw.counts === '4,1' && threw.good === 4 && !threw.error, said(threw));
    const refused = await writeRun([GOOD3, Object.assign(['CONFIRM e'], { thenThrow: { finishReason: 'content_filter' } })]);
    check('...but not one from a reply the model declined: the questions that passed are the quiz', refused.counts === '4,1' && refused.good === 3 && refused.bank.length === 3 && !refused.error, said(refused));
    const none = await writeRun([['DISPUTE a', 'DISPUTE b', 'DISPUTE c', 'DISPUTE d'], ['CONFIRM e', 'CONFIRM f']]);
    check('a first round in which every question fails ends there, says so and leaves no bank', none.counts === '4' && /failed the answer check/.test(none.error?.message) && none.bank === null, said(none));
    const one = await writeRun([['DISPUTE a'], ['CONFIRM b']], { target: 1 });
    check('...but one failure in a set of one is replaced', one.counts === '1,1' && one.good === 1 && !one.error, said(one));
    const three = await writeRun([['DISPUTE a', 'DISPUTE b', 'DISPUTE c'], ['CONFIRM d']], { target: 3 });
    const two = await writeRun([['DISPUTE a', 'DISPUTE b'], ['DISPUTE c'], ['CONFIRM d']], { target: 2 });
    check('...three failures are enough to stop, two are not, and replacements that all fail leave no bank either',
        three.counts === '3' && two.counts === '2,1' && [three, two].every(w => /failed the answer check/.test(w.error?.message) && w.bank === null), said(three) + said(two));
    const echo = await writeRun([['CONFIRM a', 'DISPUTE b', 'DISPUTE c', 'CONFIRM d'], ['CONFIRM a', 'CONFIRM d'], ['CONFIRM e', 'CONFIRM f']]);
    check('a replacement reply that adds nothing does not use up the limit', echo.counts === '4,2,2' && echo.good === 4, said(echo));
    // Six fail of ten: five more are written, never the sixth, whatever becomes of the five.
    const ten = ['CONFIRM a', 'CONFIRM b', 'CONFIRM c', 'CONFIRM d', ...[...'efghij'].map(c => `DISPUTE ${c}`)];
    const capped = await writeRun([ten, [...'klmno'].map(c => `DISPUTE ${c}`), ['CONFIRM p']], { target: 10 });
    check('at most half as many again are written: fifteen for ten, then the questions that passed are the quiz',
        capped.counts === '10,5' && capped.good === 4 && capped.bank.length === 4 && !capped.error && !capped.back, said(capped));
    const split = await writeRun([[...ten.slice(0, 4), 'CONFIRM e', 'CONFIRM f', 'CONFIRM g', ...ten.slice(7)], ['DISPUTE k', 'DISPUTE l', 'DISPUTE m'], ['CONFIRM n', 'CONFIRM o']], { target: 10 });
    check('...over both rounds together: three and then two', split.counts === '10,3,2' && split.good === 9 && split.bank.length === 9 && split.steps.at(-1).ready === 9, said(split));
    const drip = await writeRun([[...'abcdefghi'].map(c => `CONFIRM ${c}`).concat('DISPUTE j'), ['DISPUTE k'], ['DISPUTE l'], ['CONFIRM m']], { target: 10 });
    check('...and never a third round, however few were added', drip.counts === '10,1,1' && drip.good === 9 && !drip.error, said(drip));
    const silent = await writeRun([['SILENT a', 'SILENT b', 'SILENT c', 'SILENT d'], ['CONFIRM e']]);
    check('a verifier that answers about none is asked about no more: all kept, all stamped', silent.asks.length === 1 && silent.bank?.length === 4 && silent.good === 0 && silent.steps.at(-1).ready === 0, said(silent));
    const flaky = await writeRun([['SILENT a', 'DISPUTE b', 'CONFIRM c', 'CONFIRM d'], ['CONFIRM e']]);
    check('...while one missing verdict among others does not stop a replacement', flaky.counts === '4,1' && flaky.good === 3 && flaky.bank.length === 4, said(flaky));
    const few = await writeRun([['CONFIRM a', 'CONFIRM b'], ['CONFIRM c', 'CONFIRM d', 'CONFIRM e']]);
    check('a writer that stops short is asked for the rest, and one that writes more than the rest is cut', few.counts === '4,2' && few.good === 4 && few.bank.length === 4 && !few.back && few.steps.every(s => s.replacing === 0), said(few));
    const many = await writeRun([['CONFIRM a', 'CONFIRM b', 'CONFIRM c', 'DISPUTE d', 'CONFIRM e', 'CONFIRM f']]);
    check('one that wrote more at first needs no replacement', many.asks.length === 1 && many.good === 5 && !many.back, said(many));
    const twin = await writeRun([['CONFIRM a', 'CONFIRM a', 'CONFIRM b', 'CONFIRM c'], ['CONFIRM b'], ['CONFIRM d']]);
    check('a question written twice is kept once, and a replacement that repeats one is asked for again', twin.counts === '4,1,1' && twin.good === 4 && new Set(twin.bank.map(q => q.question)).size === 4, said(twin));
}
{
    const mid = new AbortController();
    const w = await writeRun([GOOD3, ['CONFIRM e']], { signal: mid.signal, during: ({ step }) => { if (step?.ready === 2) mid.abort(); } });
    check('cancelled while checking: it throws, and what was not decided stays stamped', !!w.error && w.asks.length === 1 && w.bank?.some(q => q.unverified?.tries === 0), said(w));
    const late = new AbortController();
    const r = await writeRun([GOOD3, new Error('aborted')], { signal: late.signal, during: ({ round }) => { if (round === 2) late.abort(); } });
    check('cancelled while a replacement is written: it throws, and the three that passed are kept', !!r.error && r.good === 3 && r.bank.length === 3, said(r));
    const gone = await writeRun([GOOD3, ['CONFIRM e']], { during: ({ nodeId, round }) => { if (round === 2) db.prepare('DELETE FROM quizzes WHERE node_id = ?').run(nodeId); } });
    check('a quiz deleted meanwhile is not written back', gone.error?.message === 'Quiz not found' && gone.bank === null, said(gone));
    // The stub answers 5 to a DISPUTE question, so the one whose key is 5 passes.
    const stem = 'DISPUTE Which statement is true?';
    const same = await writeRun([[mc(stem, { correct_answer: '5' }), 'DISPUTE b', 'CONFIRM d', 'CONFIRM e'], [mc(stem)], ['CONFIRM c']]);
    check('two questions may share their first line: a replacement with another answer is taken and checked',
        same.counts === '4,1,1' && same.good === 4 && same.asks[2].more.failed.some(f => f.question === stem), said(same));
}
{
    // The question read early is the question stored, in every format whose
    // choices are shuffled; one put right in a distractor is another question.
    const { questionKey, readQuizQuestion, shapeQuizReply } = await import(B + 'studyMaterial.js');
    const shuffled = [
        mc('What is 2 + 2?'),
        { question: 'Put these in order.', type: 'sequence', items: ['Boil the water', 'Add the pasta', 'Drain it', 'Serve it'], correct_answer: ['Boil the water', 'Add the pasta', 'Drain it', 'Serve it'], explanation: 'It cooks in hot water.' },
        { question: 'Build the sentence.', type: 'assemble', template: 'Ich ___ heute ins ___.', correct_answer: ['gehe', 'Kino'], distractors: ['geht', 'Haus'], explanation: 'First person.' },
    ];
    const keys = (q) => new Set(Array.from({ length: 12 }, (_, i) => questionKey(i % 2 ? readQuizQuestion(JSON.stringify(q), feedProject) : shapeQuizReply(feedProject, JSON.stringify([q]))[0])));
    const sizes = shuffled.map(q => keys(q).size);
    check('one question has one key however its choices were shuffled', sizes.join() === '1,1,1', sizes.join());
    const equation = (template) => ({ ...shuffled[2], question: 'Balance the equation.', template, correct_answer: ['2', '1'], distractors: ['3'] });
    check('two sentences to build under one instruction are two questions', shapeQuizReply(feedProject, JSON.stringify([equation('___ Mg + ___ O2 = 2 MgO'), equation('___ H2 + ___ O2 = 2 H2O')])).length === 2);
    check('...and another once a distractor is changed', [...keys(shuffled[2])][0] !== [...keys({ ...shuffled[2], distractors: ['gehst', 'Haus'] })][0]);
}

// ---- 9. a verdict written after the working ---------------------------------------------
// A lesson question was stamped "verifier
// returned nothing usable" although the verifier had answered `ok` with the
// key: it worked the limit out in TeX first, and the reader took the JSON to
// start at the first `{` of `\dfrac{f'(h)}{h}`. Its reply, shape for shape.
console.log('\n--- 9. a verifier that shows its working before the verdict is read ---');
const { verifyQuestion } = await import(B + 'feedQuality.js');
const working = await verifyQuestion('Two and two', mc('WORKING out: what is 2 + 2?'));
check('a verdict after TeX working is a verdict: available, confirmed',
    working.available === true && working.ok === true && working.reason === 'verified', JSON.stringify(working));
check('...and the stub really sent the working first', verifierCalls.get('WORKING') >= 1);
// A verdict outside "ok" | "broken" is no verdict: never a pass, even when the
// answer it gave matches the key, and never an audit passed for an open question.
const unsureMc = await verifyQuestion('Two and two', mc('UNSURE mc: what is 2 + 2?'));
check('a verdict the prompt never offered ("unsure") is not a verification', unsureMc.available === false, JSON.stringify(unsureMc));
const unsureOpen = await verifyQuestion('Two and two', { ...mc('UNSURE open: what is 2 + 2?'), type: 'short_answer', options: undefined });
check('...nor an audit passed for an open question', unsureOpen.available === false, JSON.stringify(unsureOpen));
// A verifier writes free-hand: "boil" for "Boil", "mercury" for "Mercury". Case
// is no disagreement about an order or a drill's key.
const orderQ = { question: 'LOWERSEQ put these steps in order', type: 'sequence', options: ['Serve', 'Boil', 'Cool'], correct_answer: JSON.stringify(['Boil', 'Cool', 'Serve']), explanation: 'Boil, then cool, then serve.' };
const lowerOrder = await verifyQuestion('Cooking', orderQ);
check('a verifier that writes the steps in lower case still agrees with the order of the key',
    lowerOrder.ok === true && lowerOrder.available === true, JSON.stringify(lowerOrder));
// The prompt lists the items as "1. Serve", "2. Boil", "3. Cool", and a verifier
// may copy that number along with the text. The number is the prompt's, not
// the item's: a right order must still agree, a wrong one must still be disputed.
const shownSteps = { type: 'sequence', items: ['Serve', 'Boil', 'Cool'], correct_answer: JSON.stringify(['Boil', 'Cool', 'Serve']), explanation: '' };
const numbered = await verifyQuestion('Cooking', { ...shownSteps, question: 'NUMSEQ put these steps in order' });
check('a verifier that copies the list numbers with the steps still agrees with the order of the key',
    numbered.ok === true && numbered.available === true, JSON.stringify(numbered));
const numberedWrong = await verifyQuestion('Cooking', { ...shownSteps, question: 'NUMWRONG put these steps in order' });
check('...and a wrong order with the list numbers is still disputed',
    numberedWrong.ok === false && /^order disputed/.test(numberedWrong.reason), JSON.stringify(numberedWrong));
const badIndex = await verifyQuestion('Cooking', { ...shownSteps, question: 'NUMBADIDX put these steps in order' });
check('...and a number the step was not listed under is part of the answer, not dropped',
    badIndex.ok === false && /^order disputed/.test(badIndex.reason), JSON.stringify(badIndex));
const guard = await verifyQuestion('Cooking', { type: 'sequence', question: 'NUMGUARD put these steps in order', items: ['Boil', '1. Boil', 'Cool'], correct_answer: JSON.stringify(['1. Boil', 'Boil', 'Cool']), explanation: '' });
check('...and an answer that is a shown step as written is never cut down to another step',
    guard.ok === true, JSON.stringify(guard));
const ownNumbers = await verifyQuestion('Cooking', { type: 'sequence', question: 'NUMBERED put these steps in order', items: ['3. Serve', '1. Boil', '2. Cool'], correct_answer: JSON.stringify(['1. Boil', '2. Cool', '3. Serve']), explanation: '' });
check('...while steps whose own text starts with a number are compared whole',
    ownNumbers.ok === true, JSON.stringify(ownNumbers));
const { checkItemKeys } = await import(B + 'feedQuality.js');
const echoDrill = { title: 'Symbols', items: [{ prompt: 'Mercury', answer: 'Hg' }, { prompt: 'Sodium', answer: 'Na' }, { prompt: 'Iron', answer: 'Fe' }] };
const echoCheck = await checkItemKeys('Chemistry', echoDrill);
check('a checker that repeats a prompt in lower case is excused as an echo, not disputed',
    echoCheck.gone.size === 0 && echoCheck.unchecked === null, JSON.stringify({ gone: [...echoCheck.gone], unchecked: echoCheck.unchecked }));
const { parseAnswerVerdict } = await import(B + 'ai.js');
const graded = parseAnswerVerdict(String.raw`Since $\dfrac{f'(h)}{h} = \dfrac{2}{h^4}e^{-1/h^2}$, the learner's $k = 4$ is right.
` + '```json\n{"correct": true, "explanation": "k = 4."}\n```');
check('the open-answer grader reads its verdict after working the same way', graded?.verdict === 'correct', JSON.stringify(graded));

// The reader itself, on the shapes a reply takes around its answer.
const { parseObjectResponse, parseQuestionReply } = await import(B + 'agentic.js');
const bare = parseAnswerVerdict(String.raw`Since $\dfrac{f'(h)}{h} = \dfrac{2}{h^4}e^{-1/h^2}$, $k = 4$ is right. {"correct": true, "explanation": "k = 4."}`);
check('working with no fence, then the verdict: read', bare?.verdict === 'correct', JSON.stringify(bare));
const nuclide = parseAnswerVerdict('The nuclide ${}^{14}_{6}C$ decays to ${}^{14}_{7}N$. {"correct": false, "explanation": "It is beta decay."}');
check('an empty TeX brace pair ({}^{14}C) is never taken for the reply', nuclide?.verdict === 'incorrect', JSON.stringify(nuclide));
const trailing = parseObjectResponse('{"verdict": "ok", "answer": "4"} The decay is ${}^{14}_{6}C \\to {}^{14}_{7}N$.');
check('...not even after the answer, by a reader that names no shape', trailing?.answer === '4', JSON.stringify(trailing));
const echoed = parseObjectResponse('Format: {"verdict": "ok|wrong", "answer": "..."}. My reply:\n{"verdict": "wrong", "answer": "5"}', { key: 'verdict' });
check('a format example echoed before the answer loses to the answer', echoed?.answer === '5', JSON.stringify(echoed));
const redone = parseObjectResponse('```json\n{"verdict": "ok", "answer": "4"}\n```\nWait, 2 + 2 here is in base 3. Redone:\n```json\n{"verdict": "wrong", "answer": "11"}\n```', { key: 'verdict' });
check('a draft the model corrected loses to the correction', redone?.answer === '11', JSON.stringify(redone));
const shaped = parseObjectResponse('Note {"hint": "x"} first. {"verdict": "ok", "answer": "4"} then {"aside": 1}.', { key: 'verdict' });
check('an object of another shape on either side is skipped', shaped?.answer === '4', JSON.stringify(shaped));
const fencedDraft = parseAnswerVerdict('```json\n{"correct": false, "explanation": "k = 3."}\n```\nWait, I misread the exponent. Corrected: {"correct": true, "explanation": "k = 4."}');
check('a fenced draft loses to a bare correction written after it', fencedDraft?.verdict === 'correct', JSON.stringify(fencedDraft));
const openSet = parseObjectResponse('Take the set {x : x > 0, x real,\n```json\n{"verdict": "ok", "answer": "4"}\n```\nand nothing else}.', { key: 'verdict' });
check('...and a brace opened before a fence and closed after it does not swallow the fence', openSet?.answer === '4', JSON.stringify(openSet));
const texSet = parseObjectResponse(String.raw`The set is $\{x: x > 0\}$, so {"verdict": "ok", "answer": "4"}`, { key: 'verdict' });
check('a TeX set ($\\{x: x > 0\\}$) before the verdict is not read as a cut-off object', texSet?.answer === '4', JSON.stringify(texSet));
const bareKey = parseAnswerVerdict(String.raw`Since $\dfrac{2}{h^4}$, $k = 4$. {correct: true, explanation: "k = 4."}`);
check('a verdict with bare keys after TeX working is read', bareKey?.verdict === 'correct', JSON.stringify(bareKey));
const singleKey = parseAnswerVerdict(String.raw`Since $\dfrac{2}{h^4}$, $k = 4$. {'correct': true}`);
check("...and one with 'single-quoted' keys", singleKey?.verdict === 'correct', JSON.stringify(singleKey));
// A cut-off outer object keyed the same loose ways is never scanned into: its
// nested `{"correct": true}` is not the grader's reply.
for (const reply of [`{'answer': {"correct": true}`, `{answer: {"correct": true}`]) {
    const v = parseAnswerVerdict(reply);
    check(`a cut-off ${reply.slice(0, 9)}… reply is not read as its inner object`, v?.verdict !== 'correct', JSON.stringify(v));
}
const cut = typeof parseQuestionReply === 'function'
    ? parseQuestionReply('{"question": "What is 2 + 2?", "plot": {"fn": "x"}, "explanation": "Two and tw')
    : { fn: 'no parseQuestionReply' };
check('a cut-off reply never yields an object from inside it', !cut || (cut.question === 'What is 2 + 2?' && !('fn' in cut)), JSON.stringify(cut));

console.log(`\n${pass} passed, ${fail} failed`);
await new Promise(r => stub.close(r));
db.close();
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the WAL */ }
process.exitCode = fail ? 1 : 0;
