// tools/lesson-cards-gates.mjs — the words and terms a lesson teaches become
// cards, and those cards come back.
//
// Run:  node tools/lesson-cards-gates.mjs [--root <checkout>]
//
// A stub model on loopback stands in for the card writer and the card check;
// nothing here reaches a real model. What it pins:
//
//   * GROUNDED: the card writer is handed the topic's written lesson parts (a
//     part the learner reported is not taught text and stays out), and the
//     cards it returns are stored as cards FROM THE LESSON: the word or term
//     they teach, the lesson's sentence as context, provenance, and in a
//     course that teaches a language, the lines a voice reads;
//   * every card goes through the cold card check, one card alone included;
//   * CAPPED per topic when the feed writes them ahead (a count asked for by
//     hand, or a report's one replacement, is not clipped), and DEDUPED across
//     the course: a word a card already teaches anywhere in the course, or one
//     the learner removed from a lesson's list, is not written again, the
//     writer is told them (older cards by their question), and two writes at
//     once leave one card per word;
//   * TIMING: a topic's lesson cards are due once its lesson parts are
//     written, before its question bank, whatever cards the topic already
//     holds; a failure is retried after a wait, and only a run of eight stops it;
//   * unseen cards of a RECENTLY finished topic start on Today and on the
//     course's page, within the course's new-card limit, while a long-finished
//     topic's old cards stay where they were;
//   * the course's progress does not fall when a topic's lesson cards arrive,
//     the topic finished or still open;
//   * the lesson's end lists the cards it made; a card deleted elsewhere
//     (the course's cards) leaves the list, and one restored comes back.
//
// `--root <checkout>` runs the same assertions against another tree's server
// (main before this change must fail).

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const rootArg = process.argv.indexOf('--root');
const ROOT = rootArg > 0 ? pathToFileURL(resolve(process.argv[rootArg + 1]) + '/').href : new URL('../', import.meta.url).href;
const S = (f) => new URL(`server/${f}`, ROOT).href;

const scratch = mkdtempSync(join(tmpdir(), 'lesson-cards-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

// --- the stub model ----------------------------------------------------------
// The card writer's replies, by the topic named in its prompt. Each card is
// what a careful writer would return for that topic's lesson.
const card = (term, back, extra = '', say) => ({
    term, front: `What does "${term}" mean?`, back, extra, ...(say ? { say } : {}),
});
const REPLIES = {
    'Op de fiets': [
        card('de fiets', 'the bicycle', 'Mijn fiets is rood. (My bicycle is red.)',
            [{ at: 'Mijn fiets is rood. (My bicycle is red.)', text: 'Mijn fiets is rood', lang: 'nl', voices: 1 }]),
        card('de bel', 'the bell', 'De bel gaat. (The bell rings.)'),
    ],
    // "de fiets" again, asked another way: the course already teaches it.
    'Thuis': [
        { term: 'de fiets', front: 'Translate into English: de fiets', back: 'bicycle', extra: '' },
        card('het huis', 'the house', 'Het huis is groot. (The house is big.)'),
    ],
    // "de bel" was removed from the first lesson's list by the learner.
    'In de stad': [card('de bel', 'the bell'), card('de straat', 'the street')],
    'Veel woorden': Array.from({ length: 20 }, (_, i) => card(`woord${i + 1}`, `word ${i + 1}`)),
    'Eén woord': [card('de kat', 'the cat')],
    // Thirteen words, the first of which the check disputes.
    'Gelijktijdig': Array.from({ length: 14 }, (_, i) => card(`gelijk${i + 1}`, `same-time word ${i + 1}`)),
    'Betwist': [card('betwist', 'disputed'), ...Array.from({ length: 12 }, (_, i) => card(`reserve${i + 1}`, `spare word ${i + 1}`))],
    // No lesson text: the outline writer's cards, every one already a card of "Op de fiets".
    'Fietsen, zonder les': [card('de fiets', 'the bicycle'), card('de bel', 'the bell')],
    'Veel woorden, met de hand': Array.from({ length: 20 }, (_, i) => card(`hand${i + 1}`, `hand word ${i + 1}`)),
    'Tweemaal': [card('de trein', 'the train'), card('het station', 'the station')],
    // "B-cell" is not "cell", however a key is normalised.
    Immunity: [card('B-cell', 'a white blood cell that makes antibodies')],
    Leaves: [card('xylem', 'tubes that carry water up the plant')],
    Photosynthesis: [
        card('chlorophyll', 'the green pigment that absorbs light', 'Chlorophyll absorbs red and blue light.'),
        card('stomata', 'pores on a leaf that let gases in and out', 'Stomata open during the day.'),
    ],
};
const BACK_OF = new Map(Object.values(REPLIES).flat().map(c => [c.front, c.back]));
BACK_OF.set('What does "betwist" mean?', 'AMBIGUOUS'); // the check disputes it
const writerAsks = [];   // every prompt the card writer got
const checked = [];      // every front the cold card check was asked about
let duringCheck = null;  // runs while the cold check is out: another write landing meanwhile
const stub = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
        const msgs = (() => { try { return JSON.parse(body).messages || []; } catch { return []; } })();
        const all = msgs.map(m => m.content).join('\n');
        let content = null;
        if (/flashcard creator/i.test(all)) {
            writerAsks.push(all);
            const topic = (all.match(/Current Topic: (.+)/) || [])[1]?.trim();
            if (topic === 'Onbereikbaar') { // the model cannot be reached
                res.writeHead(503, { 'content-type': 'application/json' });
                res.end('{"error":{"message":"stub: service unavailable"}}');
                return;
            }
            if (REPLIES[topic]) content = JSON.stringify(REPLIES[topic]);
        } else if (/checking a practice drill/i.test(all)) {
            const prompts = (all.split('PROMPTS:\n')[1] || '').split('\n\n')[0].split('\n')
                .map(l => l.replace(/^\d+\.\s*/, '')).filter(Boolean);
            checked.push(...prompts);
            if (duringCheck) { const run = duringCheck; duringCheck = null; run(prompts); }
            content = JSON.stringify({ answers: prompts.map((p, i) => ({ n: i + 1, answer: BACK_OF.get(p) ?? 'AMBIGUOUS' })) });
        }
        if (content == null) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end('{"error":{"message":"stub: not part of this gate"}}');
            return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 20 } }));
    });
});
// A port without "502"/"503"/"504" in it (see material-lookahead-gates.mjs).
for (;;) {
    await new Promise(r => stub.listen(0, '127.0.0.1', r));
    if (!/50[234]/.test(String(stub.address().port))) break;
    await new Promise(r => stub.close(r));
}
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

const { default: db } = await import(S('database.js'));
const { generateMaterial } = await import(S('studyMaterial.js'));
const { pendingMaterial, requestNode } = await import(S('feedGen.js'));
const { composeFeed } = await import(S('feed.js'));
const { setNewPerDay } = await import(S('decks.js'));
const { projectProgress } = await import(S('progress.js'));
const { softDelete } = await import(S('softDelete.js'));
// Absent from a tree before this change: the look-ahead's own write then falls
// back to what that tree's look-ahead asked for.
const studyMaterial = await import(S('studyMaterial.js'));
const ahead = studyMaterial.writeLessonCards
    ?? ((nodeId) => generateMaterial(nodeId, 'flashcards', { cardCount: 12 }));
const lessonCardsMod = await import(S('lessonCards.js')).catch(() => ({}));

let pass = 0, fail = 0;
const ok = (name, got, want) => {
    const good = JSON.stringify(got) === JSON.stringify(want);
    good ? pass++ : fail++;
    console.log(`${good ? '  ok  ' : ' FAIL '} ${name}${good ? '' : `  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`);
};
const setSetting = (k, v) => db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
).run(k, v);
const cols = new Set(db.prepare(`PRAGMA table_info(flashcards)`).all().map(c => c.name));
/** The topic's live cards, with the columns this change adds where the tree has them. */
const cardsOf = (nodeId) => db.prepare(`SELECT * FROM live_flashcards flashcards WHERE node_id = ? ORDER BY id`).all(nodeId)
    .map(r => ({ front: r.front, back: r.back, extra: r.extra ?? null, say: r.say ?? null, generated_by: r.generated_by ?? null,
        origin: cols.has('origin') ? r.origin : undefined, term: cols.has('term') ? r.term : undefined, id: r.id }));
const iso = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString();
const planOf = (nodeId) => db.prepare(`SELECT id, meta FROM feed_items WHERE node_id = ? AND kind = 'plan'`).get(nodeId);
const metaOf = (nodeId) => JSON.parse(planOf(nodeId)?.meta || '{}');
const setMeta = (nodeId, meta) => db.prepare(`UPDATE feed_items SET meta = ? WHERE id = ?`).run(JSON.stringify(meta), planOf(nodeId).id);

// --- fixture ------------------------------------------------------------------
const project = (name, extra = {}) => db.prepare(
    `INSERT INTO projects (name, description, content_language, learning_language) VALUES (?, 'gate fixture', ?, ?)`,
).run(name, extra.content ?? 'en', extra.learning ?? null).lastInsertRowid;
let position = 0;
const topic = (projectId, title, { status = 'not_started', completedAt = null } = {}) => db.prepare(
    `INSERT INTO nodes (project_id, title, description, position, status, completed_at) VALUES (?, ?, 'A short overview.', ?, ?, ?)`,
).run(projectId, title, position++, status, completedAt).lastInsertRowid;
/**
 * A planned topic. `lessons`: the text of each written part (fewer than
 * `parts` = still being written); `questions`: write each part's question too;
 * `reported`: part numbers the learner reported as wrong.
 */
const plan = (nodeId, { parts = 2, lessons = [], questions = true, reported = [] } = {}) => {
    db.prepare(`INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'plan', 0, ?, '{}', 'internal')`)
        .run(nodeId, JSON.stringify({ parts: Array.from({ length: parts }, (_, i) => ({ title: `Part ${i + 1}`, focus: '' })) }));
    lessons.forEach((text, i) => {
        db.prepare(`INSERT INTO feed_items (node_id, kind, seq, content, meta, status, result) VALUES (?, 'lesson', ?, ?, '{}', 'consumed', ?)`)
            .run(nodeId, i * 2 + 1, text, reported.includes(i + 1) ? JSON.stringify({ reported: true }) : null);
        if (questions) db.prepare(`INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'question', ?, '{}', '{}', 'consumed')`).run(nodeId, i * 2 + 2);
    });
};
const LESSON_1 = 'On the road, de fiets (the bicycle) is everywhere.\n\nMijn fiets is rood. (My bicycle is red.)\n\nRing de bel (the bell) at a corner.';
const REPORTED = 'REPORTED-PART-TEXT about trains';

const dutch = project('Dutch for travel', { learning: 'nl' });
const fiets = topic(dutch, 'Op de fiets');
plan(fiets, { parts: 2, lessons: [LESSON_1, REPORTED], reported: [2] });

setSetting('ai_enabled', 'true');

// ---------------------------------------------------------------------------
console.log('\n--- the card writer reads the lesson, and its cards are the lesson\'s ---');
// ---------------------------------------------------------------------------
await generateMaterial(fiets, 'flashcards', { cardCount: 8 }).catch(e => console.log(`  (generateMaterial threw: ${e.message})`));
const fietsAsk = writerAsks.find(a => /Current Topic: Op de fiets/.test(a)) || '';
ok('the card writer is handed the written lesson', fietsAsk.includes('de fiets (the bicycle)') && fietsAsk.includes('Mijn fiets is rood.'), true);
ok('…but not a part the learner reported as wrong', fietsAsk.includes('REPORTED-PART-TEXT'), false);
const fietsCards = cardsOf(fiets);
ok('both glossed words became cards', fietsCards.map(c => c.back).sort(), ['the bell', 'the bicycle']);
ok('each card is marked as written from the lesson', fietsCards.map(c => c.origin), ['lesson', 'lesson']);
ok('…names the word it teaches', fietsCards.map(c => c.term), ['de fiets', 'de bel']);
ok('…carries the lesson\'s sentence as context', fietsCards[0]?.extra, 'Mijn fiets is rood. (My bicycle is red.)');
ok('…and names the model that wrote it', fietsCards.every(c => !!c.generated_by), true);
ok('in a language course its sentence is read aloud', /Mijn fiets is rood/.test(fietsCards[0]?.say || ''), true);
ok('every card went through the cold card check', fietsCards.every(c => checked.includes(c.front)), true);

const bio = project('Biology');
const photo = topic(bio, 'Photosynthesis');
plan(photo, { parts: 1, lessons: ['Plants capture light with chlorophyll, a green pigment. Gases pass through stomata, small pores on the leaf.'] });
await generateMaterial(photo, 'flashcards', { cardCount: 8 }).catch(e => console.log(`  (generateMaterial threw: ${e.message})`));
const photoAsk = writerAsks.find(a => /Current Topic: Photosynthesis/.test(a)) || '';
ok('a course that teaches no language: the writer reads its lesson too', photoAsk.includes('Gases pass through stomata'), true);
ok('…and its key terms become lesson cards', cardsOf(photo).map(c => [c.term, c.origin]), [['chlorophyll', 'lesson'], ['stomata', 'lesson']]);
ok('…with nothing for a voice to read', cardsOf(photo).every(c => c.say == null), true);

// ---------------------------------------------------------------------------
console.log('\n--- capped per topic, deduped across the course, one card still checked ---');
// ---------------------------------------------------------------------------
const thuis = topic(dutch, 'Thuis');
plan(thuis, { parts: 1, lessons: ['Thuis: het huis (the house) and de fiets (the bicycle) in the hall.'] });
await generateMaterial(thuis, 'flashcards', { cardCount: 8 }).catch(e => console.log(`  (generateMaterial threw: ${e.message})`));
ok('a word another topic of the course already teaches is not written again', cardsOf(thuis).map(c => c.back), ['the house']);

const bel = fietsCards.find(c => c.back === 'the bell');
if (bel) softDelete('flashcards', bel.id);
const stad = topic(dutch, 'In de stad');
plan(stad, { parts: 1, lessons: ['In town: de straat (the street), de bel (the bell).'] });
await generateMaterial(stad, 'flashcards', { cardCount: 8 }).catch(e => console.log(`  (generateMaterial threw: ${e.message})`));
ok('a word the learner removed from a lesson\'s list is not written back', cardsOf(stad).map(c => c.back), ['the street']);
const stadAsk = writerAsks.find(a => /Current Topic: In de stad/.test(a)) || '';
ok('…and the writer is told it, so it does not spend a card on it', /ALREADY CARDS[^\n]*de bel/.test(stadAsk), true);

const veel = topic(dutch, 'Veel woorden');
plan(veel, { parts: 1, lessons: ['Twenty words, each glossed.'] });
// Written ahead by the feed, a topic's lesson makes at most its cap, and
// writing it again adds nothing past it.
await ahead(veel).catch(e => console.log(`  (the look-ahead's write threw: ${e.message})`));
ok('written ahead, one topic\'s lesson makes at most 12 cards', cardsOf(veel).length, 12);
await ahead(veel).catch(e => console.log(`  (the look-ahead's write threw: ${e.message})`));
ok('…and writing it again adds none past the cap', cardsOf(veel).length, 12);
// A count the learner asked for (the bulk dialog's) is theirs, not the cap's.
const hand = topic(dutch, 'Veel woorden, met de hand');
plan(hand, { parts: 1, lessons: ['Twenty more words, each glossed.'] });
await generateMaterial(hand, 'flashcards', { cardCount: 15 }).catch(e => console.log(`  (generateMaterial threw: ${e.message})`));
ok('a count asked for by hand is not clipped to the look-ahead\'s cap', cardsOf(hand).length, 15);

// A learner's report has one card rewritten: the app withdraws it, and its
// replacement is written though the topic's lesson cards are at their cap.
const legacyId = db.prepare(`INSERT INTO flashcards (node_id, front, back) VALUES (?, 'An older outline card', 'x')`).run(veel).lastInsertRowid;
softDelete('flashcards', legacyId, { by: 'app' });
const asksBefore = writerAsks.length;
const rewrite = await generateMaterial(veel, 'flashcards', { cardCount: 1, priorFault: 'The answer was wrong.' })
    .catch(e => ({ count: `threw: ${e.message}` }));
ok('a reported card is replaced though the topic\'s lesson cards are at their cap', rewrite.count, 1);
const rewriteAsk = writerAsks.slice(asksBefore).join('\n');
ok('…and its writer is told the topic\'s own cards, so it writes a new one', /ALREADY CARDS[^\n]*woord1\b/.test(rewriteAsk), true);

// An older card on the topic itself, written from the outline before lessons
// made cards: it has no term, only its question, and the writer is shown it.
const leaves = topic(bio, 'Leaves');
db.prepare(`INSERT INTO flashcards (node_id, front, back) VALUES (?, 'What does phloem carry?', 'sugars')`).run(leaves);
plan(leaves, { parts: 1, lessons: ['Xylem carries water up; phloem carries sugars down.'] });
await generateMaterial(leaves, 'flashcards', { cardCount: 8 }).catch(e => console.log(`  (generateMaterial threw: ${e.message})`));
const leavesAsk = writerAsks.find(a => /Current Topic: Leaves/.test(a)) || '';
ok('the writer is shown the topic\'s older cards, which name no term', /ALREADY CARDS[^\n]*What does phloem carry\?/.test(leavesAsk), true);
const askedFor = Number((leavesAsk.match(/at most (\d+) cards/) || [])[1]);
ok('…and, the course holding cards already, it is asked for more than it may keep', askedFor > 8, true);
ok('…while the topic keeps no more than were asked for', cardsOf(leaves).filter(c => c.origin === 'lesson').length <= 8, true);

// Two writes of one topic at once (the look-ahead and a bulk run) leave one
// card per word: the course's cards are read again as they are saved.
const twice = topic(dutch, 'Tweemaal');
plan(twice, { parts: 1, lessons: ['De trein (the train) stopt bij het station (the station).'] });
await Promise.all([ahead(twice), ahead(twice)].map(p => p.catch(e => console.log(`  (a write threw: ${e.message})`))));
ok('two writes at once leave one card per word', cardsOf(twice).map(c => c.back).sort(), ['the station', 'the train']);

// A key is the word itself: "B-cell" is a different card from "cell".
const imm = topic(bio, 'Immunity');
db.prepare(`INSERT INTO flashcards (node_id, front, back${cols.has('term') ? ', term' : ''}) VALUES (?, 'What is a cell?', 'the unit of life'${cols.has('term') ? `, 'cell'` : ''})`).run(photo);
plan(imm, { parts: 1, lessons: ['A B-cell (a white blood cell) makes antibodies.'] });
await generateMaterial(imm, 'flashcards', { cardCount: 8 }).catch(e => console.log(`  (generateMaterial threw: ${e.message})`));
ok('a word is not taken for a shorter one inside it ("B-cell" is not "cell")', cardsOf(imm).map(c => c.term), ['B-cell']);

const een = topic(dutch, 'Eén woord');
plan(een, { parts: 1, lessons: ['Only de kat (the cat).'] });
const checkedBefore = checked.length;
await generateMaterial(een, 'flashcards', { cardCount: 8 }).catch(e => console.log(`  (generateMaterial threw: ${e.message})`));
ok('a lesson that yields ONE card still has it checked', checked.length > checkedBefore && checked.includes('What does "de kat" mean?'), true);

// A card the check disputes is replaced by a spare the writer returned.
const betwist = topic(dutch, 'Betwist');
plan(betwist, { parts: 1, lessons: ['Thirteen words, each glossed.'] });
await ahead(betwist).catch(e => console.log(`  (the look-ahead's write threw: ${e.message})`));
const betwistTerms = cardsOf(betwist).map(c => c.term);
ok('a disputed card is replaced by a spare draft, so the topic still gets its 12',
    { count: betwistTerms.length, disputedKept: betwistTerms.includes('betwist'), lastSpare: betwistTerms.includes('reserve12') },
    { count: 12, disputedKept: false, lastSpare: true });
// Another write saves one of these words while the cold check is out: the
// card it took is replaced by a checked spare, so the topic still gets its 12.
const sameTime = project('Same-time writes', { learning: 'nl' });
const gelijk = topic(sameTime, 'Gelijktijdig');
const elsewhereNow = topic(sameTime, 'Elders');
plan(gelijk, { parts: 1, lessons: ['Fourteen words, each glossed.'] });
duringCheck = () => db.prepare(`INSERT INTO flashcards (node_id, front, back) VALUES (?, ?, 'x')`).run(elsewhereNow, 'What does "gelijk1" mean?');
await ahead(gelijk).catch(e => console.log(`  (the look-ahead's write threw: ${e.message})`));
duringCheck = null;
const gelijkTerms = cardsOf(gelijk).map(c => c.term);
ok('a word another write saved during the check is replaced by a checked spare',
    { count: gelijkTerms.length, taken: gelijkTerms.includes('gelijk1'), spare: gelijkTerms.includes('gelijk13') },
    { count: 12, taken: false, spare: true });
// Written ahead while the lesson has no readable text (its one part reported
// since the feed picked it): nothing is written, and the outline writer is not
// asked for cards the lesson's cap never counted.
const rewriting = topic(project('Lesson being rewritten', { learning: 'nl' }), 'Fietsen, zonder les');
plan(rewriting, { parts: 1, lessons: [REPORTED], reported: [1] });
const asksAhead = writerAsks.length;
const ahead0 = await ahead(rewriting).catch(e => ({ threw: e.message }));
ok('written ahead with no lesson text, no card is written and no writer is asked',
    { count: ahead0?.count, noLesson: ahead0?.noLesson, cards: cardsOf(rewriting).length, asked: writerAsks.length - asksAhead },
    { count: 0, noLesson: true, cards: 0, asked: 0 });

// A bulk "fill in what is missing" run over a topic with no lesson text whose
// every card the course already teaches (another topic's lesson carded the
// same words): the topic is covered, not a failure in the run's report.
const { startBulk, bulkStatus } = await import(S('bulkGen.js'));
const covered = topic(dutch, 'Fietsen, zonder les');
startBulk({ projectId: dutch, nodeIds: [covered], kinds: ['flashcards'], skipExisting: true });
for (let waited = 0; waited < 20000 && bulkStatus()?.status === 'running'; waited += 100) await new Promise(r => setTimeout(r, 100));
const bulk = bulkStatus();
ok('a bulk run counts a topic whose cards the course already has as covered, not failed',
    { status: bulk?.status, done: bulk?.done, failed: bulk?.failed, cards: cardsOf(covered).length },
    { status: 'done', done: 1, failed: 0, cards: 0 });

// ---------------------------------------------------------------------------
console.log('\n--- written once the lesson is, never given up on for good ---');
// ---------------------------------------------------------------------------
const decide = (nodeId) => {
    const m = pendingMaterial(nodeId);
    return m ? m.kind : null;
};
const timing = project('Timing');
const mid = topic(timing, 'Lessons written, a question to come');
plan(mid, { parts: 2, lessons: ['Part one text.', 'Part two text.'], questions: false });
ok('cards are due once every lesson part is written, before the bank and the questions', decide(mid), 'flashcards');
const half = topic(timing, 'Half written');
plan(half, { parts: 2, lessons: ['Part one text.'], questions: false });
ok('…never while a lesson part is still unwritten', decide(half), null);
const held = topic(timing, 'Already has a card');
plan(held, { parts: 1, lessons: ['Text.'] });
db.prepare(`INSERT INTO flashcards (node_id, front, back) VALUES (?, 'Q', 'A')`).run(held);
ok('a topic that already holds cards still gets its lesson\'s cards', decide(held), 'flashcards');
setMeta(held, { skippedCards: true });
ok('an old one-time failure record does not stop them for good', decide(held), 'flashcards');
setMeta(held, { lessonCards: { tries: 1, retryAt: iso(-1) } });
ok('after a failure they wait for the retry time', decide(held), null);
setMeta(held, { lessonCards: { tries: 1, retryAt: iso(1) } });
ok('…and are asked for again once it has passed', decide(held), 'flashcards');
setMeta(held, { lessonCards: { done: true, made: 3 } });
ok('once written they are not written again', decide(held) === 'flashcards', false);
// A lesson the writer fails on every time is not asked about every day for
// ever: after a run of failures spread over days, it stops.
const failTimes = (n) => {
    let m = {};
    for (let i = 0; i < n; i++) m = lessonCardsMod.lessonCardsFailed ? lessonCardsMod.lessonCardsFailed(m, 0) : m;
    return { ...m, lessonCards: m.lessonCards && !m.lessonCards.done ? { ...m.lessonCards, retryAt: iso(1) } : m.lessonCards };
};
setMeta(held, failTimes(7));
ok('after seven failures it is still asked again', decide(held), 'flashcards');
setMeta(held, failTimes(8));
ok('…after eight it stops asking', decide(held) === 'flashcards', false);
setSetting('feed_prepare_cards', 'false');
setMeta(held, {});
ok('with the cards switch off none are written ahead', decide(held) === 'flashcards', false);
setSetting('feed_prepare_cards', 'true');

// ---------------------------------------------------------------------------
console.log('\n--- a finished topic\'s unseen cards start, within the daily limit ---');
// ---------------------------------------------------------------------------
const NOW = new Date();
const course = project('Italian', { learning: 'it' });
const open = topic(course, 'Open topic');
const recent = topic(course, 'Finished two days ago', { status: 'completed', completedAt: iso(2) });
const long = topic(course, 'Finished long ago', { status: 'completed', completedAt: iso(120) });
const backfilled = topic(course, 'Finished long ago, cards made yesterday', { status: 'completed', completedAt: iso(120) });
const addCard = (nodeId, front, createdDaysAgo) => db.prepare(
    `INSERT INTO flashcards (node_id, front, back, created_at) VALUES (?, ?, 'x', ?)`,
).run(nodeId, front, iso(createdDaysAgo).replace('T', ' ').slice(0, 19)).lastInsertRowid;
const recentIds = [addCard(recent, 'r1', 2), addCard(recent, 'r2', 2), addCard(recent, 'r3', 2)];
const longIds = [addCard(long, 'l1', 120)];
const backIds = [addCard(backfilled, 'b1', 1)];
setNewPerDay(course, 10);
const newKeys = (opts) => composeFeed({ limit: 60, now: NOW, ...opts }).items
    .filter(c => c.kind === 'flashcard' && c.isNew).map(c => c.card.id);
const onToday = newKeys({});
ok('Today starts a recently finished topic\'s unseen cards', recentIds.every(id => onToday.includes(id)), true);
ok('…and those of a topic whose cards were written recently', backIds.every(id => onToday.includes(id)), true);
ok('…but not the old cards of a topic finished long ago', longIds.some(id => onToday.includes(id)), false);
const onCourse = newKeys({ projectId: course });
ok('the course\'s own page starts them too', recentIds.every(id => onCourse.includes(id)), true);
const elsewhere = project('Another course');
topic(elsewhere, 'Open there');
ok('…and another course\'s page does not', newKeys({ projectId: elsewhere }).some(id => [...recentIds, ...backIds].includes(id)), false);
ok('no new card is served twice on Today', onToday.length, new Set(onToday).size);
setNewPerDay(course, 2);
const capped = newKeys({}).filter(id => [...recentIds, ...backIds].includes(id));
ok('…within the course\'s new cards a day', capped.length, 2);
setNewPerDay(course, 10);
db.prepare(`UPDATE nodes SET status = 'completed', completed_at = ? WHERE id = ?`).run(iso(1), open);
ok('a course with every topic finished still starts them', recentIds.every(id => newKeys({}).includes(id)), true);
ok('a topic\'s own page serves only its own cards', newKeys({ nodeId: recent }).every(id => recentIds.includes(id)), true);

// ---------------------------------------------------------------------------
console.log('\n--- a finished topic\'s progress does not fall when its cards arrive ---');
// ---------------------------------------------------------------------------
const prog = project('Progress');
const doneTopic = topic(prog, 'Done', { status: 'completed', completedAt: iso(3) });
topic(prog, 'Not yet');
const before = projectProgress(prog).fraction;
// The cards its lesson gives it after it closed: they weigh nothing, so the
// course's progress stays where it was (as lesson cards they once weighed six
// units and moved it).
for (let i = 0; i < 6; i++) {
    db.prepare(`INSERT INTO flashcards (node_id, front, back${cols.has('origin') ? ', origin' : ''}) VALUES (?, ?, 'x'${cols.has('origin') ? `, 'lesson'` : ''})`).run(doneTopic, `p${i}`);
}
const after = projectProgress(prog).fraction;
ok('the course\'s progress does not move when a finished topic\'s lesson gives it cards', after, before);
// An OPEN topic, its lesson written, its bank not yet: twelve unseen cards from
// that lesson must not make it weigh twelve topics and pull the course down.
const prog2 = project('Progress, open topic');
for (let i = 0; i < 3; i++) topic(prog2, `Closed ${i}`, { status: 'completed', completedAt: iso(3) });
const beingTaught = topic(prog2, 'Being taught');
plan(beingTaught, { parts: 1, lessons: ['The lesson, written.'] });
const before2 = projectProgress(prog2).fraction;
for (let i = 0; i < 12; i++) {
    db.prepare(`INSERT INTO flashcards (node_id, front, back${cols.has('origin') ? ', origin' : ''}) VALUES (?, ?, 'x'${cols.has('origin') ? `, 'lesson'` : ''})`).run(beingTaught, `o${i}`);
}
const after2 = projectProgress(prog2).fraction;
ok('the course\'s progress does not drop when an open topic\'s lesson gives it cards', { before: before2, after: after2 }, { before: before2, after: before2 });

// ---------------------------------------------------------------------------
console.log('\n--- the lesson\'s end lists its cards; a deleted one leaves it ---');
// ---------------------------------------------------------------------------
const { createApp } = await import(S('app.js'));
const app = createServer(createApp());
const port = await new Promise(r => app.listen(0, '127.0.0.1', () => r(app.address().port)));
const call = (path, init = {}) => fetch(`http://127.0.0.1:${port}${path}`, { ...init, headers: { 'content-type': 'application/json', ...(init.headers || {}) } });
const listOf = async (nodeId) => {
    const r = await call(`/api/ai/flashcards/${nodeId}/from-lesson`);
    if (!r.ok) return { status: r.status };
    const j = await r.json();
    return { status: r.status, terms: (j.cards || []).map(c => c.term) };
};
const listed = await listOf(fiets);
ok('the lesson\'s end lists the cards it made, removed ones aside', listed, { status: 200, terms: ['de fiets'] });
const fietsCard = cardsOf(fiets).find(c => c.term === 'de fiets');
const del = fietsCard ? await call(`/api/ai/flashcards/${fietsCard.id}`, { method: 'DELETE' }) : null;
ok('a deleted card leaves the list', del?.status === 200 && (await listOf(fiets)).terms?.length === 0, true);
const back = fietsCard ? await call(`/api/deleted/flashcards/${fietsCard.id}/restore`, { method: 'POST' }) : null;
ok('…and a restored one comes back', back?.status === 200 && (await listOf(fiets)).terms?.join(), 'de fiets');
ok('a topic with no lesson cards lists none', (await listOf(held)).terms, []);
await new Promise(r => app.close(r));

// ---------------------------------------------------------------------------
console.log('\n--- a failed write is retried later, in a real burst ---');
// ---------------------------------------------------------------------------
const broken = topic(dutch, 'Kapot');
plan(broken, { parts: 1, lessons: ['Kapot (broken).'] });
db.prepare(`INSERT INTO quizzes (node_id, title, questions) VALUES (?, 'bank', ?)`).run(broken, JSON.stringify(
    Array.from({ length: 6 }, (_, i) => ({ type: 'multiple_choice', question: `Q${i}?`, options: ['a', 'b', 'c', 'd'], correct_answer: 'a', explanation: 'x' })),
));
ok('fixture: the topic wants its lesson cards', decide(broken), 'flashcards');
// A model that cannot be reached says nothing about the lesson: the cards
// wait, so the feed does not ask on every pass (and the topic's check, which
// comes after them, is not held behind them), but no try is used up. Asked
// in the same burst, after the topic above: a failure that throws ends it.
const away = topic(dutch, 'Onbereikbaar');
plan(away, { parts: 1, lessons: ['Onbereikbaar (out of reach).'] });
db.prepare(`INSERT INTO quizzes (node_id, title, questions) VALUES (?, 'bank', ?)`).run(away, JSON.stringify(
    Array.from({ length: 6 }, (_, i) => ({ type: 'multiple_choice', question: `Q${i}?`, options: ['a', 'b', 'c', 'd'], correct_answer: 'a', explanation: 'x' })),
));
ok('fixture: the unreachable topic wants its lesson cards', decide(away), 'flashcards');
requestNode(broken);
requestNode(away);
const outcome = () => metaOf(broken);
for (let waited = 0; waited < 8000 && !outcome().lessonCards && !outcome().skippedCards; waited += 100) await new Promise(r => setTimeout(r, 100));
const after1 = outcome();
ok('a failed write records a retry time, not a skip for good',
    { skipped: !!after1.skippedCards, retryLater: !!after1.lessonCards && !after1.lessonCards.done && Date.parse(after1.lessonCards.retryAt) > Date.now() },
    { skipped: false, retryLater: true });
for (let waited = 0; waited < 12000 && !metaOf(away).lessonCards; waited += 100) await new Promise(r => setTimeout(r, 100));
const awayState = metaOf(away).lessonCards;
ok('an unreachable model leaves the cards waiting, with no try used up',
    { waits: !!awayState && !awayState.done && Date.parse(awayState.retryAt) > Date.now(), tries: awayState?.tries ?? null },
    { waits: true, tries: 0 });
ok('…so the feed does not ask for them again meanwhile', decide(away), null);

console.log(`\n${fail ? 'FAILED' : 'PASSED'} — ${pass} passed, ${fail} failed`);
try { db.close(); } catch { /* already closed */ }
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* swept by the OS */ }
process.exit(fail ? 1 : 0);

