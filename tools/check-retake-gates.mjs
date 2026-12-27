// tools/check-retake-gates.mjs — a mastery check taken again asks other
// questions than the one before it.
//
// Run:  node tools/check-retake-gates.mjs [--server <dir>]
//
// A topic's bank holds about ten questions and a check asks about ten, so a
// retake had nothing left but the same ten, minutes after the learner had read
// their answers. Asserted here, with a stub model on loopback (nothing billed):
//   1. a failed check has other questions written for the topic in the
//      background, once: the writer is shown the ones already asked, one that
//      only rewords them is dropped, and the next draw asks the new ones;
//   2. a check older than the ask-record (`question_log`) still counts as
//      asked, from its evidence, and opening such a check again has questions
//      written for the next one;
//   3. nothing is written after a pass, for a first check, for a check too
//      short to judge, with the look-ahead's check switched off, for a topic
//      whose bank is large, or without a model; the draw then asks the saved
//      bank as it always did, and never waits;
//   4. a writer that fails is not asked over and over; a verifier that is away
//      leaves the new questions undrawn and causes no second write.
//
// `--server <dir>` runs the same assertions against another copy of server/
// (the code before this) to prove they fail there.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createServer } from 'node:http';

const argv = process.argv.slice(2);
const si = argv.indexOf('--server');
const serverDir = si >= 0 ? resolve(argv[si + 1]) : fileURLToPath(new URL('../server/', import.meta.url));
const B = pathToFileURL(serverDir + '/').href;

const scratch = mkdtempSync(join(tmpdir(), 'check-retake-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

// Ten subjects per batch, each sentence with words of its own, so two
// questions of the fixture never read as one reworded.
const FACTS = [
    ['Which metal is liquid at room temperature', 'Mercury'], ['Which gas do plants take in', 'Carbon dioxide'],
    ['Which planet has the largest rings', 'Saturn'], ['What carries oxygen around the body', 'Haemoglobin'],
    ['Which force pulls an apple down', 'Gravity'], ['What is the hardest natural mineral', 'Diamond'],
    ['Which organ filters the blood', 'Kidney'], ['What do bees collect from flowers', 'Nectar'],
    ['Which layer shields Earth from ultraviolet', 'Ozone'], ['What is frozen water called', 'Ice'],
    ['Which animal is the tallest', 'Giraffe'], ['Which instrument measures air pressure', 'Barometer'],
    ['What is molten rock underground called', 'Magma'], ['Which bone protects the brain', 'Skull'],
    ['Which vitamin does sunlight give', 'Vitamin D'], ['What unit measures electric current', 'Ampere'],
    ['Which tree drops acorns', 'Oak'], ['What do caterpillars turn into', 'Butterflies'],
    ['Which ocean is the deepest', 'Pacific'], ['What makes bread rise', 'Yeast'],
];
const WRONG = ['Granite', 'Copper wire', 'Moonlight'];
const KEY = new Map(FACTS);
const question = ([stem, key]) => ({
    question: `${stem}?`, type: 'multiple_choice', options: [key, ...WRONG], correct_answer: key, explanation: `It is ${key}.`,
});
const OLD = FACTS.slice(0, 10).map(question);
const NEW = FACTS.slice(10).map(question);
/** The first old question in other clothes: the same words and the same answer. */
const REWORDED = { ...OLD[0], question: 'At room temperature, which metal is liquid?' };

// ---- the stub model ---------------------------------------------------------
let writer = 'new';        // 'new' | 'bad' | 'same'
let verifierAway = false;
const asks = [];
const stub = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
        const msgs = (() => { try { return JSON.parse(body).messages || []; } catch { return []; } })();
        const all = msgs.map(m => m.content).join('\n');
        let content = null;
        if (/You are a quiz generator/.test(all)) {
            asks.push(all);
            content = writer === 'bad' ? 'I cannot write these questions.' : JSON.stringify(writer === 'same' ? OLD : [REWORDED, ...NEW]);
        } else if (/checking a question before it is shown/.test(all)) {
            const hit = FACTS.find(([stem]) => all.includes(stem)) || FACTS[0];
            content = verifierAway ? 'no answer today' : JSON.stringify({ verdict: 'ok', answer: KEY.get(hit[0]), reason: 'sound', eliminable: 0 });
        }
        res.writeHead(content == null ? 400 : 200, { 'content-type': 'application/json' });
        res.end(content == null ? '{"error":{"message":"stub: not part of this gate"}}'
            : JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 20 } }));
    });
});
// A port whose digits read as a passing status would be retried (material-lookahead-gates.mjs).
for (;;) {
    await new Promise(r => stub.listen(0, '127.0.0.1', r));
    if (!/50[234]/.test(String(stub.address().port))) break;
    await new Promise(r => stub.close(r));
}
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

const { default: db } = await import(B + 'database.js');
const { drawForCheck } = await import(B + 'questionLog.js');
const { recordMasteryCheck } = await import(B + 'masteryCheck.js');
const { needsFreshCheck } = await import(B + 'feedGen.js');
const { shapeQuizReply } = await import(B + 'studyMaterial.js');
const { saveComparison } = await import(B + 'comparisonTopics.js').catch(() => ({}));

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || !detail ? '' : `  (${detail})`}`);
};
const setSetting = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
setSetting('ai_enabled', 'true');

// Archived, so the feed has no focus topics of its own to write for.
const pid = db.prepare("INSERT INTO projects (name, status) VALUES ('General science', 'archived')").run().lastInsertRowid;
const topic = (title, questions = OLD) => {
    const id = Number(db.prepare("INSERT INTO nodes (project_id, title, description, position) VALUES (?, ?, 'Facts about nature.', 0)").run(pid, title).lastInsertRowid);
    const quizId = db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)').run(id, title, JSON.stringify(questions)).lastInsertRowid;
    return { id, quizId, title };
};
const draw = (t, size = 10) => drawForCheck(t.id, size);
const stems = (d) => d.questions.map(b => b.question.question);
let attempts = 0;
/** Sit the check that was drawn, `right` of them answered right. */
const sit = (t, d, right) => recordMasteryCheck({
    nodeId: t.id, score: right, total: d.questions.length, questions: d.questions.map(b => b.question),
    asked: d.questions.map((b, i) => ({ quizId: b.quizId, index: b.index, uuid: b.question.uuid, correct: i < right })),
    attemptId: `retake-gate-${++attempts}`, review: [],
});
const ownOf = (t) => db.prepare('SELECT questions FROM live_quizzes quizzes WHERE node_id = ?').all(t.id).flatMap(r => JSON.parse(r.questions));
const asksFor = (t) => asks.filter(a => a.includes(t.title)).length;
const waitFor = async (pred, ms = 6000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (pred()) return true; await new Promise(r => setTimeout(r, 50)); }
    return pred();
};
/** Long enough for a burst that was kicked to reach the stub, and for a second one to follow. */
const settle = () => new Promise(r => setTimeout(r, 700));
const isNew = (s) => NEW.some(q => q.question === s);

// ---------------------------------------------------------------------------
console.log('--- 1. a failed check has other questions written for the next one ---');
// ---------------------------------------------------------------------------
const failed = topic('Failed once');
const first = draw(failed);
check('fixture: the first check asks the whole bank of ten', stems(first).sort().join() === OLD.map(q => q.question).sort().join());
const recorded = sit(failed, first, 5);
check('fixture: it is recorded as failed', recorded.outcome.passed === false && !recorded.outcome.unproven, JSON.stringify(recorded.outcome));
check('new questions are written and checked without the learner asking',
    await waitFor(() => ownOf(failed).filter(q => isNew(q.question) && !q.unverified).length === NEW.length), `${ownOf(failed).length} questions`);
const second = draw(failed);
check('the retake asks none of the first check\'s questions', second.questions.length === 10 && !stems(second).some(s => stems(first).includes(s)),
    `${stems(second).filter(s => stems(first).includes(s)).length} of ${second.questions.length} repeated`);
const prompt = asks.find(a => a.includes(failed.title)) || '';
check('the writer was shown every question already asked', OLD.every(q => prompt.includes(q.question)));
check('...and told the learner has been asked them', /ALREADY BEEN ASKED THESE QUESTIONS/.test(prompt));
check('a question that only rewords an old one is not kept', !ownOf(failed).some(q => q.question === REWORDED.question));
check('the first bank is still there, with the answers given to it',
    OLD.every(q => ownOf(failed).some(o => o.question === q.question))
    && db.prepare('SELECT COUNT(*) FROM question_log WHERE quiz_id = ?').pluck().get(failed.quizId) === 10);
await settle();
check('the model was asked once', asksFor(failed) === 1, String(asksFor(failed)));

// ---------------------------------------------------------------------------
console.log('\n--- 2. a check older than the ask-record counts as asked ---');
// ---------------------------------------------------------------------------
const evidenceOnly = (t) => db.prepare("INSERT INTO mastery_evidence (node_id, evidence_type, score, total, metadata, created_at) VALUES (?, 'mastery_check', 6, 10, ?, '2026-07-01 10:00:00')")
    .run(t.id, JSON.stringify({ questions: OLD, type: 'mastery_check' }));
const oldAndNew = topic('Checked long ago, twenty questions', [...OLD, ...NEW]);
evidenceOnly(oldAndNew);
check('the ten the old check never asked come first', stems(draw(oldAndNew)).every(isNew), stems(draw(oldAndNew)).filter(s => !isNew(s)).join(' | '));
check('...then the ten it asked', stems(draw(oldAndNew, 20)).slice(10).every(s => !isNew(s)));
await settle();
check('...and with ten left to ask nothing is written', asksFor(oldAndNew) === 0, String(asksFor(oldAndNew)));
const longAgo = topic('Checked long ago, ten questions');
evidenceOnly(longAgo);
const reopened = draw(longAgo);
check('opened again it asks the saved bank at once', reopened.questions.length === 10 && !stems(reopened).some(isNew));
check('...and other questions are written for the check after it',
    await waitFor(() => ownOf(longAgo).filter(q => isNew(q.question) && !q.unverified).length === NEW.length), `${ownOf(longAgo).length} questions`);
check('...which asks them', stems(draw(longAgo)).every(isNew));

// ---------------------------------------------------------------------------
console.log('\n--- 3. when nothing is written ---');
// ---------------------------------------------------------------------------
const untouched = topic('Never checked');
draw(untouched);
const passed = topic('Passed at once');
check('fixture: a pass is a pass', sit(passed, draw(passed), 10).outcome.passed === true);
const tooShort = topic('Three questions only', OLD.slice(0, 3));
check('fixture: three answers are no check', sit(tooShort, draw(tooShort), 0).outcome.unproven === true);
const large = topic('Fifty questions', Array.from({ length: 50 }, (_, i) => ({ ...OLD[i % 10], question: `Case ${i}: ${OLD[i % 10].question}` })));
db.prepare('INSERT INTO question_log (quiz_id, question_index, question_uuid, node_id, surface, correct, asked_at) SELECT ?, je.key, json_extract(je.value, \'$.uuid\'), ?, \'mastery_check\', 0, \'2026-10-01T10:00:00.000Z\' FROM quizzes q, json_each(q.questions) je WHERE q.id = ?')
    .run(large.quizId, large.id, large.quizId);
sit(large, draw(large), 2);
await settle();
check('a first check writes nothing', asksFor(untouched) === 0);
check('a pass writes nothing', asksFor(passed) === 0);
check('a check too short to judge writes nothing', asksFor(tooShort) === 0);
check('a bank of fifty gets no more', asksFor(large) === 0);
setSetting('feed_prepare_check', 'false');
const switchedOff = topic('Look-ahead off');
sit(switchedOff, draw(switchedOff), 3);
await settle();
check('with the look-ahead\'s check off nothing is written', asksFor(switchedOff) === 0);
setSetting('feed_prepare_check', 'true');
setSetting('ai_enabled', 'false');
const noModel = topic('No model');
sit(noModel, draw(noModel), 3);
await settle();
check('without a model nothing is asked', asksFor(noModel) === 0);
check('...and the retake asks the saved bank, as before', draw(noModel).questions.length === 10);
setSetting('ai_enabled', 'true');

// ---------------------------------------------------------------------------
console.log('\n--- 4. a writer that fails, a verifier that is away ---');
// ---------------------------------------------------------------------------
writer = 'bad';
const unlucky = topic('Writer fails');
sit(unlucky, draw(unlucky), 3);
await waitFor(() => asksFor(unlucky) > 0);
await settle();
check('a reply with no questions is not asked for over and over', asksFor(unlucky) === 1, String(asksFor(unlucky)));
check('...and the saved bank is still asked', draw(unlucky).questions.length === 10);
for (let i = 0; i < 3; i++) { draw(unlucky); await settle(); }
check('...nor paid for again each time the check is opened', asksFor(unlucky) === 1, String(asksFor(unlucky)));
writer = 'same';
const repeats = topic('Writer repeats itself');
sit(repeats, draw(repeats), 3);
await waitFor(() => asksFor(repeats) > 0);
for (let i = 0; i < 3; i++) { draw(repeats); await settle(); }
check('a reply that only repeats the bank is not paid for again either', asksFor(repeats) === 1 && ownOf(repeats).length === 10, `${asksFor(repeats)} asks, ${ownOf(repeats).length} questions`);
writer = 'new';
verifierAway = true;
const unjudged = topic('Verifier away');
sit(unjudged, draw(unjudged), 3);
check('questions nobody could check are kept', await waitFor(() => ownOf(unjudged).filter(q => q.unverified?.tries === 1).length === NEW.length), `${ownOf(unjudged).length} questions`);
check('...but not asked', !stems(draw(unjudged)).some(isNew));
await settle();
check('...and no second set is written while they wait', asksFor(unjudged) === 1, String(asksFor(unjudged)));

// ---------------------------------------------------------------------------
console.log('\n--- 5. which question is a repeat, and whose share runs out ---');
// ---------------------------------------------------------------------------
const kept = (known, written) => {
    try { return shapeQuizReply(untouched.id, JSON.stringify(written), { known }).map(q => q.question); } catch { return []; }
};
const sum = (stem, key, ...wrong) => ({ question: stem, type: 'multiple_choice', options: [key, ...wrong], correct_answer: key, explanation: `It is ${key}.` });
const HALF = sum('What is one half as a decimal?', '0.5', '0.2', '0.25', '2');
const HALF_TEX = sum('What is one half as a decimal?', '$0.5$', '$0.2$', '$0.25$', '$2$');
check('a key set in maths signs is the same key', kept([HALF], [HALF_TEX, NEW[0]]).join() === NEW[0].question, kept([HALF], [HALF_TEX, NEW[0]]).join(' | '));
check('...within one reply too', kept([], [HALF, HALF_TEX]).length === 1);
const CO = sum('Which of these is it?', 'Co', 'CO2', 'C', 'O');
check('...but keys that differ in a capital or a sign are two questions', kept([], [CO, sum('Which of these is it?', 'CO', 'CO2', 'C', 'O')]).length === 2
    && kept([], [sum('Which sign fits?', ',', '!', '?', ':'), sum('Which sign fits?', ';', '!', '?', ':')]).length === 2);
check('...also against a question the topic has', kept([CO], [sum('Which of these is it?', 'CO', 'CO2', 'C', 'O')]).length === 1);
const FIVE = sum('What is 2 + 3?', '5', '6', '7', '8');
const FIVE_AGAIN = sum('What is 4 + 1?', '5', '6', '7', '8');
check('the same sentence with other numbers is another case', kept([FIVE], [FIVE_AGAIN]).length === 1);
check('...and with the same numbers it is a repeat', kept([FIVE], [{ ...FIVE, question: '2 + 3 is what?' }, NEW[0]]).join() === NEW[0].question);
if (saveComparison) {
    // Two of its own ten questions were never asked and the topics it compares hold none.
    const mixed = topic('Compares two topics without questions');
    saveComparison(mixed.id, [topic('Compared, no questions', []).id, topic('Compared too, no questions', []).id]);
    sit(mixed, { questions: draw(mixed).questions.slice(0, 8) }, 8);
    check('a comparison topic whose compared topics have no questions counts its whole draw', needsFreshCheck(mixed.id) === true);
}

stub.close();
db.close?.();
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows holds the WAL a moment */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
