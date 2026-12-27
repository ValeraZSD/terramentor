// tools/assistant-outline-gates.mjs — a course's outline changed by asking:
// topics added, moved, re-described and dropped, PREVIEWED, APPLIED on the
// learner's press and UNDONE from a record (server/outlineEdits.js).
//
// Run:  node tools/assistant-outline-gates.mjs
//
// Against the REAL routes on a scratch library with a stub model on loopback
// (nothing billed, nothing leaves the machine), this asserts:
//
//   1. the client reads an ```outline block into the steps the server judges;
//   2. ADD: new topics land under the named section, after what is there, as
//      topics the app teaches (WORK_LEAF, OPEN_WORK_LEAF), stamped as written
//      by a model; a new section is made for them when asked;
//   3. MOVE: a topic put in another order or another section keeps its id, its
//      siblings are numbered 0…n, and the move is marked as the learner's;
//   4. DESCRIBE: a topic's scope changes, its unread lesson items are cleared
//      (read ones stay), and the change is marked as the learner's;
//   5. REMOVE: a topic nothing was studied in is deleted (listed in Recently
//      deleted); one holding progress, cards met, answers or notes is offered
//      as a Skip and is never deleted;
//   6. a preview whose course changed since is refused at Apply (409, new
//      plan attached) and nothing is written;
//   7. UNDO puts back exactly what was there (every parent and place, every
//      status and description, the cleared lesson items by id), and keeps a
//      new topic the learner started in the meantime;
//   8. what no rule allows is refused and named, never applied;
//   9. the assistant is told the block only when its turn can read a course's
//      outline (project_state), and project_state names the sections by id.
//
// Expected items are named by this file's own definition of a topic (a
// non-note node with no non-note children, by title), never by the app's
// leaf query alone.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const ROOT = fileURLToPath(new URL('..', import.meta.url));

const scratch = mkdtempSync(join(tmpdir(), 'assistant-outline-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 500)}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

// ---- 1. the client parser --------------------------------------------------------------
section('1. an ```outline block is read into the steps the server judges');
const outWrites = join(scratch, 'assistantWrites.mjs');
await esbuild.build({
    entryPoints: [join(ROOT, 'src/utils/assistantWrites.ts')],
    bundle: true, format: 'esm', platform: 'node', outfile: outWrites, logLevel: 'silent',
});
const { splitWriteBlocks, writeBlocksAsText } = await import(pathToFileURL(outWrites).href);
const BLOCK = [
    'I would add a speaking part:', '', '```outline', 'course: 7',
    'section: top | Speaking practice',
    'add: new | Ordering in a café | Phrases for ordering food and drink',
    'add: 12 | Numbers to a hundred',
    'move: 41 | after 40', 'move: 42 | under 12', 'move: 43 | before 41',
    'describe: 40 | Greetings, introductions and small talk',
    'remove: 44', 'drop: 45', 'skip: 46',
    'nonsense: 3', 'add: | no parent',
    '```', '', 'Press Apply when it looks right.',
].join('\n');
const parsed = splitWriteBlocks(BLOCK);
const o = parsed.outlines?.[0];
ok('one proposal for course 7', parsed.outlines?.length === 1 && o.projectId === 7, JSON.stringify(parsed.outlines));
ok('each line becomes its step, in order, unknown and empty ones dropped', JSON.stringify(o?.ops) === JSON.stringify([
    { op: 'section', parent: null, title: 'Speaking practice' },
    { op: 'add', parent: 'new', title: 'Ordering in a café', description: 'Phrases for ordering food and drink' },
    { op: 'add', parent: 12, title: 'Numbers to a hundred', description: null },
    { op: 'move', node: 41, after: 40 },
    { op: 'move', node: 42, under: 12 },
    { op: 'move', node: 43, before: 41 },
    { op: 'describe', node: 40, description: 'Greetings, introductions and small talk' },
    { op: 'remove', node: 44 },
    { op: 'remove', node: 45 },
    { op: 'skip', node: 46 },
]), JSON.stringify(o?.ops));
const moveTo = (line) => splitWriteBlocks(`\`\`\`outline\ncourse: 7\n${line}\n\`\`\``).outlines?.[0]?.ops?.[0] ?? null;
ok('a move target that starts like a verb is read whole ("top", "inside 12")',
    JSON.stringify([moveTo('move: 5 | top'), moveTo('move: 5 | inside 12'), moveTo('move: 5 | to top'), moveTo('move: 5 | into 12')])
    === JSON.stringify([{ op: 'move', node: 5, under: null }, { op: 'move', node: 5, under: 12 }, { op: 'move', node: 5, under: null }, { op: 'move', node: 5, under: 12 }]),
    JSON.stringify([moveTo('move: 5 | top'), moveTo('move: 5 | inside 12'), moveTo('move: 5 | to top'), moveTo('move: 5 | into 12')]));
ok('the prose stays, the block does not', parsed.body === 'I would add a speaking part:\n\nPress Apply when it looks right.', JSON.stringify(parsed.body));
ok('a half-streamed block is hidden and proposes nothing',
    splitWriteBlocks('Here:\n\n```outline\ncourse: 7\nadd: 12 | Num', true).outlines?.length === 0
    && splitWriteBlocks('Here:\n\n```outline\ncourse: 7\nadd: 12 | Num', true).body === 'Here:');
ok('no course line, no proposal', splitWriteBlocks('```outline\nadd: 12 | X\n```').outlines?.length === 0);
const copy = writeBlocksAsText(BLOCK);
ok('a Copy carries the new titles and words, no ids', copy.includes('Ordering in a café') && copy.includes('Greetings, introductions and small talk')
    && !/\b(41|44|46)\b/.test(copy) && !copy.includes('```'), copy);
const twoBlocks = '```outline\ncourse: 7\nadd: 12 | First block topic\n```\n\n```outline\ncourse: 7\nadd: 12 | Second block topic\n```';
const twoCopy = writeBlocksAsText(twoBlocks);
ok('a Copy carries the one outline the preview offers, not a second', splitWriteBlocks(twoBlocks).outlines?.length === 1
    && twoCopy.includes('First block topic') && !twoCopy.includes('Second block topic'), twoCopy);
const inherited = splitWriteBlocks('```outline\ncourse: 7\nconstructor: 5\ntoString: 6\nskip: 8\n```').outlines?.[0]?.ops;
ok('a line named like an inherited property (constructor:, toString:) is no step', JSON.stringify(inherited) === JSON.stringify([{ op: 'skip', node: 8 }]), JSON.stringify(inherited));

// ---- stub model ---------------------------------------------------------------------------
const modelCalls = [];
const stub = createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
        if (req.url.endsWith('/models')) {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ data: [{ id: 'stub-model' }] }));
        }
        const body = JSON.parse(raw || '{}');
        modelCalls.push(body);
        const content = 'A stub answer.';
        if (body.stream) {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
            res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
            res.write('data: [DONE]\n\n');
            return res.end();
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 3 } }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

// ---- the real app on a scratch library ----------------------------------------------------
const { default: db } = await import('../server/database.js');
if (!/assistant-outline-gates-/.test(process.env.DB_PATH)) throw new Error('refusing to run against a library that is not the scratch one');
const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
setSetting.run('ai_enabled', 'true');
setSetting.run('embedding_enabled', 'false');
setSetting.run('ai_web_search', 'off');
setSetting.run('ui_language', 'en');
const { WORK_LEAF, OPEN_WORK_LEAF } = await import('../server/today.js');

const course = Number(db.prepare("INSERT INTO projects (name) VALUES ('Dutch for travel')").run().lastInsertRowid);
const other = Number(db.prepare("INSERT INTO projects (name) VALUES ('Another course')").run().lastInsertRowid);
const node = (pid, parent, title, position, extra = {}) => Number(db.prepare(
    `INSERT INTO nodes (project_id, parent_id, title, position, status, description, notes, is_note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
).run(pid, parent, title, position, extra.status || 'not_started', extra.description || '', extra.notes || '', extra.is_note ? 1 : 0).lastInsertRowid);
// Two sections; topics under each. `Studied` holds progress, `Noted` a note of
// the learner's, `Carded` a card they met.
const basics = node(course, null, 'Basics', 0);
const travel = node(course, null, 'Travel', 1);
const greet = node(course, basics, 'Greetings', 0, { description: 'Saying hello.' });
const numbers = node(course, basics, 'Numbers', 1);
const colours = node(course, basics, 'Colours', 2);
const studied = node(course, basics, 'Studied', 3, { status: 'in_progress' });
const noted = node(course, travel, 'Noted', 0, { notes: 'my own note' });
const carded = node(course, travel, 'Carded', 1);
const tickets = node(course, travel, 'Tickets', 2);
const lone = node(course, null, 'Alone', 2);
const loneKid = node(course, lone, 'Only child', 0);
const elsewhere = node(other, null, 'Elsewhere', 0);
db.prepare('INSERT INTO node_mastery (node_id, mastery_score, total_attempts, correct_attempts) VALUES (?, 0.6, 5, 3)').run(studied);
db.prepare("INSERT INTO mastery_evidence (node_id, evidence_type, score, total) VALUES (?, 'quiz', 3, 5)").run(studied);
const card = Number(db.prepare("INSERT INTO flashcards (node_id, front, back, review_count, last_reviewed) VALUES (?, 'hallo', 'hello', 2, '2026-11-30T10:00:00.000Z')").run(carded).lastInsertRowid);
// Lesson items on Greetings: one read, two waiting.
const feed = (nid, seq, consumed) => Number(db.prepare(`INSERT INTO feed_items (node_id, kind, seq, content, status, consumed_at) VALUES (?, 'lesson', ?, ?, ?, ?)`)
    .run(nid, seq, `lesson ${seq}`, consumed ? 'consumed' : 'ready', consumed ? '2026-11-30T09:00:00.000Z' : null).lastInsertRowid);
const readItem = feed(greet, 0, true);
const waiting = [feed(greet, 1, false), feed(greet, 2, false)];
// A course installed from a file has a base row per field; a learner's edit flags it.
const uuidOf = (id) => db.prepare('SELECT uuid FROM nodes WHERE id = ?').get(id).uuid;
for (const [id, field] of [[greet, 'description'], [numbers, 'parent'], [colours, 'parent']]) {
    db.prepare("INSERT INTO course_base (project_id, kind, uuid, field, base_hash, edited) VALUES (?, 'node', ?, ?, 'x', 0)").run(course, uuidOf(id), field);
}
const edited = (id, field) => db.prepare("SELECT edited FROM course_base WHERE kind = 'node' AND uuid = ? AND field = ?").get(uuidOf(id), field)?.edited === 1;

const { createApp } = await import('../server/app.js');
const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const call = async (method, path, body) => {
    const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    let json = null;
    try { json = await res.json(); } catch { /* empty */ }
    return { status: res.status, json };
};
const preview = (ops, projectId = course) => call('POST', '/api/assistant/outline/preview', { projectId, ops });
const apply = (ops, stamp, source = null, projectId = course) => call('POST', '/api/assistant/outline', { projectId, ops, stamp, source });
const undo = (id) => call('POST', `/api/assistant/edits/${id}/undo`);

// This file's own idea of the tree: live rows, children by position.
const live = (id) => db.prepare('SELECT * FROM nodes WHERE id = ? AND deleted_at IS NULL').get(id);
const titlesUnder = (parent) => db.prepare('SELECT title FROM nodes WHERE project_id = ? AND parent_id IS ? AND deleted_at IS NULL ORDER BY position, id')
    .all(course, parent).map(r => r.title);
const positionsUnder = (parent) => db.prepare('SELECT position FROM nodes WHERE project_id = ? AND parent_id IS ? AND deleted_at IS NULL ORDER BY position, id')
    .all(course, parent).map(r => r.position);
/** A topic: a non-note node with no non-note child. */
const isTopic = (id) => { const n = live(id); return !!n && !n.is_note && !db.prepare('SELECT 1 FROM nodes WHERE parent_id = ? AND is_note = 0 AND deleted_at IS NULL').get(id); };
const shape = () => db.prepare('SELECT id, parent_id, position, title, description, status, completed_at, deleted_at IS NOT NULL AS gone FROM nodes WHERE project_id = ? ORDER BY id').all(course);
const feedRows = (nid) => db.prepare('SELECT id, seq, content, consumed_at FROM feed_items WHERE node_id = ? ORDER BY id').all(nid);

// ---- 2. add ------------------------------------------------------------------------------
section('2. ADD: three speaking topics into a section, previewed, applied');
const addOps = [
    { op: 'add', parent: travel, title: 'Asking the way', description: 'Questions and answers about directions.' },
    { op: 'add', parent: travel, title: 'At the station' },
    { op: 'add', parent: travel, title: 'Small talk on the train' },
];
const p1 = await preview(addOps);
ok('the preview names each new topic and where it goes', p1.status === 200 && p1.json.steps.length === 3
    && p1.json.steps.every(s => s.ok && s.op === 'add' && s.parent?.id === travel && s.parent?.title === 'Travel')
    && p1.json.steps.map(s => s.title).join('|') === 'Asking the way|At the station|Small talk on the train', JSON.stringify(p1.json));
ok('...and writes nothing', titlesUnder(travel).join('|') === 'Noted|Carded|Tickets');
if (p1.status !== 200) {
    // Without the preview route, nothing after this can be judged.
    ok('the outline routes answer', false, `preview returned ${p1.status}`);
    server.close(); stub.close();
    try { db.close(); } catch { /* closing */ }
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(1);
}
const a1 = await apply(addOps, p1.json.stamp, '900:outline:0');
ok('Apply adds them after what was there', a1.status === 200 && titlesUnder(travel).join('|') === 'Noted|Carded|Tickets|Asking the way|At the station|Small talk on the train',
    JSON.stringify(a1.json) + titlesUnder(travel).join('|'));
const added = a1.json?.created ?? [];
ok('each is a topic by this file\'s definition', added.length === 3 && added.every(isTopic));
const work = new Set(db.prepare(`SELECT n.id FROM live_nodes n WHERE n.project_id = ? AND ${WORK_LEAF}`).all(course).map(r => r.id));
const open = new Set(db.prepare(`SELECT n.id FROM live_nodes n WHERE n.project_id = ? AND ${OPEN_WORK_LEAF}`).all(course).map(r => r.id));
ok('...and one the app counts and teaches (WORK_LEAF, OPEN_WORK_LEAF)', added.every(id => work.has(id) && open.has(id)), JSON.stringify([...open]));
ok('a description given is kept; the rows say a model wrote them',
    live(added[0])?.description === 'Questions and answers about directions.' && added.every(id => /stub-model/.test(live(id)?.generated_by || '')), live(added[0])?.generated_by);
ok('siblings numbered 0…n', positionsUnder(travel).join() === '0,1,2,3,4,5');
const recA = await call('GET', '/api/assistant/edits?source=900%3Aoutline%3A0');
ok('the record is found again by source, as its steps', recA.json?.edit?.kind === 'outline' && recA.json.edit.after?.steps?.length === 3 && recA.json.edit.undone === false, JSON.stringify(recA.json));
const u1 = await undo(a1.json.id);
ok('Undo takes them out again', u1.status === 200 && titlesUnder(travel).join('|') === 'Noted|Carded|Tickets' && added.every(id => !live(id)), JSON.stringify(u1.json));
ok('...hidden from Recently deleted (the app withdrew them)', added.every(id => db.prepare('SELECT deleted_by FROM nodes WHERE id = ?').get(id).deleted_by === 'app'));

const secOps = [
    { op: 'section', parent: null, title: 'Speaking' },
    { op: 'add', parent: 'new', title: 'Ordering food' },
    { op: 'add', parent: 'new', title: 'Booking a room' },
];
const p2 = await preview(secOps);
ok('a new section with topics previews as one, its topics under it', p2.json?.steps?.every(s => s.ok) && p2.json.steps[1].parent?.new === true && p2.json.steps[1].parent?.title === 'Speaking', JSON.stringify(p2.json));
const a2 = await apply(secOps, p2.json.stamp);
const speaking = db.prepare("SELECT id FROM nodes WHERE project_id = ? AND title = 'Speaking' AND deleted_at IS NULL").get(course)?.id;
ok('Apply makes the section at the top level and its topics in it', a2.status === 200 && !!speaking && titlesUnder(speaking).join('|') === 'Ordering food|Booking a room'
    && titlesUnder(null).join('|') === 'Basics|Travel|Alone|Speaking' && !isTopic(speaking), JSON.stringify(a2.json));
await undo(a2.json.id);
ok('Undo takes the section and its topics', !live(speaking) && titlesUnder(null).join('|') === 'Basics|Travel|Alone');

// ---- 3. move -----------------------------------------------------------------------------
section('3. MOVE: another order, another section, ids kept');
const moveOps = [{ op: 'move', node: colours, before: greet }, { op: 'move', node: numbers, under: travel }];
const p3 = await preview(moveOps);
ok('the preview names where each goes and where it was', p3.json?.steps?.[0]?.anchor?.where === 'before' && p3.json.steps[0].anchor.title === 'Greetings'
    && p3.json.steps[1].parent?.title === 'Travel' && p3.json.steps[1].from?.title === 'Basics', JSON.stringify(p3.json));
const before3 = shape();
const a3 = await apply(moveOps, p3.json.stamp);
ok('Apply reorders and re-parents', a3.status === 200 && titlesUnder(basics).join('|') === 'Colours|Greetings|Studied' && titlesUnder(travel).join('|') === 'Noted|Carded|Tickets|Numbers',
    titlesUnder(basics).join('|') + ' / ' + titlesUnder(travel).join('|'));
ok('ids are kept, places are 0…n', live(colours)?.parent_id === basics && live(numbers)?.parent_id === travel
    && positionsUnder(basics).join() === '0,1,2' && positionsUnder(travel).join() === '0,1,2,3', positionsUnder(basics).join() + ' / ' + positionsUnder(travel).join());
ok('a move to another section is the learner\'s (a later course update asks first)', edited(numbers, 'parent') && !edited(colours, 'parent'));
await undo(a3.json.id);
ok('Undo puts every row back in its place', JSON.stringify(shape()) === JSON.stringify(before3));

// ---- 4. describe ---------------------------------------------------------------------------
section('4. DESCRIBE: a new scope, its unread lessons cleared');
// A waiting part the learner rated: its rating is named by the part's record.
const partOne = () => db.prepare('SELECT id, uuid FROM lessons WHERE node_id = ? AND part_index = 1 AND superseded_at IS NULL').get(greet);
const cardsOf = async (nid) => ((await call('GET', `/api/feed?nodeId=${nid}&limit=30`)).json?.items || []).filter(c => c.kind === 'lesson');
const ratedPart = partOne();
await call('PUT', `/api/feed/lessons/${ratedPart?.id}/rating`, { rating: 'good' });
const descOps = [{ op: 'describe', node: greet, description: 'Greetings, introductions and small talk.' }];
const p4 = await preview(descOps);
ok('the preview shows the old and new scope and how many waiting lessons go', p4.json?.steps?.[0]?.was === 'Saying hello.' && p4.json.steps[0].description === 'Greetings, introductions and small talk.'
    && p4.json.steps[0].clears === 2, JSON.stringify(p4.json));
ok('...under the section it sits in, so the card can draw it there', p4.json?.steps?.[0]?.parent?.id === basics && p4.json.steps[0].parent.title === 'Basics', JSON.stringify(p4.json?.steps?.[0]?.parent));
const feedBefore = feedRows(greet);
const a4 = await apply(descOps, p4.json.stamp);
ok('Apply writes the scope and marks it the learner\'s', a4.status === 200 && live(greet)?.description === 'Greetings, introductions and small talk.' && edited(greet, 'description'));
ok('the unread lesson items are gone, the read one stays', JSON.stringify(feedRows(greet).map(r => r.id)) === JSON.stringify([readItem]), JSON.stringify(feedRows(greet)));
// A lesson written from the new scope before the Undo.
db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, status) VALUES (?, 'lesson', 1, 'from the new scope', 'ready')").run(greet);
await undo(a4.json.id);
ok('Undo brings back the scope and the very lesson items it cleared, by id', live(greet)?.description === 'Saying hello.'
    && JSON.stringify(feedRows(greet)) === JSON.stringify(feedBefore), JSON.stringify(feedRows(greet)));
const ratingRows = db.prepare('SELECT lesson_id, uuid, rating FROM lesson_ratings WHERE node_id = ?').all(greet);
ok('...and the rating the learner gave one of them, on the same text', ratingRows.length === 1 && ratingRows[0].rating === 'good' && partOne()?.uuid === ratedPart?.uuid
    && ratingRows[0].lesson_id === partOne()?.id && (await cardsOf(greet)).find(c => c.lessonId === partOne()?.id)?.rating === 'good', JSON.stringify([ratingRows, ratedPart, partOne()]));
// Taken back: a rated topic is one the learner has started, and the steps below nest under this one.
await call('PUT', `/api/feed/lessons/${partOne()?.id}/rating`, { rating: null });
// A section's description changes no lesson: the preview says it clears none, and Apply keeps its items.
const sectionItem = feed(travel, 1, null);
const travelDesc = [{ op: 'describe', node: travel, description: 'Getting around by train and bus.' }];
const p4s = await preview(travelDesc);
ok('a section\'s new scope previews as clearing no lessons', p4s.json?.steps?.[0]?.ok && p4s.json.steps[0].clears === 0, JSON.stringify(p4s.json));
ok('...and a section at the top names no parent', p4s.json?.steps?.[0]?.parent === null, JSON.stringify(p4s.json?.steps?.[0]));
const a4s = await apply(travelDesc, p4s.json.stamp);
ok('...and Apply keeps the items it said it keeps', a4s.status === 200 && feedRows(travel).some(r => r.id === sectionItem), JSON.stringify(feedRows(travel)));
await undo(a4s.json.id);
db.prepare('DELETE FROM feed_items WHERE id = ?').run(sectionItem);

// ---- 5. remove ---------------------------------------------------------------------------
section('5. REMOVE an untouched topic; a studied one is skipped, never deleted');
const p5 = await preview([{ op: 'remove', node: tickets }]);
ok('a topic nothing was studied in previews as removed', p5.json?.steps?.[0]?.op === 'remove' && p5.json.steps[0].ok, JSON.stringify(p5.json));
ok('...under the section it is deleted from', p5.json?.steps?.[0]?.parent?.id === travel && p5.json.steps[0].parent.title === 'Travel', JSON.stringify(p5.json?.steps?.[0]));
const a5 = await apply([{ op: 'remove', node: tickets }], p5.json.stamp);
const ticketRow = db.prepare('SELECT deleted_at, deleted_by FROM nodes WHERE id = ?').get(tickets);
ok('Apply deletes it as the learner\'s own delete (Recently deleted lists it)', a5.status === 200 && !!ticketRow.deleted_at && ticketRow.deleted_by === null);
await undo(a5.json.id);
ok('Undo brings it back in its place', !!live(tickets) && titlesUnder(travel).join('|') === 'Noted|Carded|Tickets');
// Skip, then remove, the same untouched topic in one block: Undo brings the row back, then its status.
const ticketsWas = live(tickets).status;
const skipDrop = [{ op: 'skip', node: tickets }, { op: 'remove', node: tickets }];
const p5b = await preview(skipDrop);
const a5b = await apply(skipDrop, p5b.json?.stamp);
ok('a skip then a remove of one untouched topic applies as a delete', a5b.status === 200 && !live(tickets), JSON.stringify(p5b.json?.steps));
await undo(a5b.json.id);
ok('...and Undo brings it back, in its place, with the status it had', live(tickets)?.status === ticketsWas
    && titlesUnder(travel).join('|') === 'Noted|Carded|Tickets', JSON.stringify(live(tickets)));

for (const [id, what] of [[studied, 'progress'], [noted, 'a note'], [carded, 'a card met']]) {
    const p = await preview([{ op: 'remove', node: id }]);
    const s = p.json?.steps?.[0];
    ok(`asked to drop a topic with ${what}, the preview offers Skip, says what it holds`, s?.ok && s.op === 'skip' && s.asked === 'remove' && s.topics?.[0]?.id === id && s.topics[0].facts?.hasState === true, JSON.stringify(p.json));
}
const ps = await preview([{ op: 'remove', node: studied }]);
ok('the facts name the progress (status, answers)', ps.json.steps[0].topics[0].facts.status === 'in_progress', JSON.stringify(ps.json.steps[0].topics[0].facts));
ok('...and a skip names the section it stays in', ps.json.steps[0].parent?.id === basics && ps.json.steps[0].parent.title === 'Basics', JSON.stringify(ps.json.steps[0]));
const cardFacts = (await preview([{ op: 'remove', node: carded }])).json.steps[0].topics[0].facts;
ok('...and the cards met', cardFacts.cards === 1 && cardFacts.cardsSeen === 1, JSON.stringify(cardFacts));
const a6 = await apply([{ op: 'remove', node: studied }], ps.json.stamp);
ok('Apply skips it: still there, status skipped, its evidence kept', a6.status === 200 && live(studied)?.status === 'skipped'
    && db.prepare('SELECT COUNT(*) AS n FROM mastery_evidence WHERE node_id = ?').get(studied).n === 1);
await undo(a6.json.id);
ok('Undo puts its status back', live(studied)?.status === 'in_progress');
const pSec = await preview([{ op: 'remove', node: travel }]);
ok('a section holding a studied topic skips its open topics, deletes nothing', pSec.json?.steps?.[0]?.op === 'skip'
    && pSec.json.steps[0].topics.map(t => t.title).join('|') === 'Noted|Carded|Tickets', JSON.stringify(pSec.json));

// ---- 6. stale preview ---------------------------------------------------------------------
section('6. a preview the course moved past is refused at Apply');
const staleOps = [{ op: 'move', node: colours, before: greet }, { op: 'remove', node: tickets }];
const p6 = await preview(staleOps);
// After the preview: the learner reviews a card of the topic about to go, and
// renames another topic by hand.
db.prepare("INSERT INTO flashcards (node_id, front, back, review_count) VALUES (?, 'kaartje', 'ticket', 1)").run(tickets);
const before6 = shape();
const a7 = await apply(staleOps, p6.json.stamp);
ok('409, nothing written', a7.status === 409 && JSON.stringify(shape()) === JSON.stringify(before6), JSON.stringify(a7.json).slice(0, 300));
ok('...and the answer carries the plan as it is now: the topic is skipped now, not removed',
    a7.json?.preview?.steps?.[1]?.op === 'skip' && a7.json.preview.stamp !== p6.json.stamp, JSON.stringify(a7.json?.preview));
const a7b = await apply(staleOps, 'not-a-stamp');
ok('a made-up stamp is refused too', a7b.status === 409);
db.prepare("UPDATE nodes SET title = 'Kleuren' WHERE id = ?").run(colours);
ok('a topic renamed after the preview makes it stale', (await apply(staleOps, a7.json.preview.stamp)).status === 409);
db.prepare("UPDATE nodes SET title = 'Colours' WHERE id = ?").run(colours);

// ---- 7. undo is exact, and keeps what the learner did since -----------------------------
section('7. Undo restores exactly; a new topic started since is kept');
const mixOps = [
    { op: 'section', parent: null, title: 'Speaking' },
    { op: 'add', parent: 'new', title: 'Ordering food' },
    { op: 'add', parent: basics, title: 'Days of the week' },
    { op: 'move', node: numbers, under: travel },
    { op: 'move', node: colours, after: studied },
    { op: 'describe', node: greet, description: 'Hello and goodbye.' },
    { op: 'remove', node: tickets },
    { op: 'skip', node: carded },
];
const before7 = shape();
const feed7 = feedRows(greet);
const p7 = await preview(mixOps);
ok('every step of a mixed block is allowed', p7.json?.steps?.every(s => s.ok), JSON.stringify(p7.json?.steps?.filter(s => !s.ok)));
const a8 = await apply(mixOps, p7.json.stamp);
ok('Apply takes every step', a8.status === 200 && live(carded)?.status === 'skipped' && live(tickets)?.status === 'skipped' && live(greet)?.description === 'Hello and goodbye.'
    && titlesUnder(basics).join('|') === 'Greetings|Studied|Colours|Days of the week', JSON.stringify(a8.json).slice(0, 300) + titlesUnder(basics).join('|'));
const u8 = await undo(a8.json.id);
const old7 = new Set(before7.map(r => r.id));
ok('Undo: every row, place, status and description as it was', JSON.stringify(shape().filter(r => old7.has(r.id))) === JSON.stringify(before7), JSON.stringify(u8.json));
ok('...the rows it added are gone, the lesson items back', a8.json.created.every(id => !live(id)) && JSON.stringify(feedRows(greet)) === JSON.stringify(feed7));
ok('...and undoing twice does nothing', (await undo(a8.json.id)).json?.alreadyUndone === true);

const keepOps = [{ op: 'add', parent: basics, title: 'Weather' }, { op: 'add', parent: basics, title: 'Food' }];
const p9 = await preview(keepOps);
const a9 = await apply(keepOps, p9.json.stamp);
const [weather, food] = a9.json.created;
db.prepare("UPDATE nodes SET status = 'in_progress' WHERE id = ?").run(weather);
const u9 = await undo(a9.json.id);
ok('a new topic started before the Undo is kept and named; the other goes', !!live(weather) && !live(food) && u9.json?.kept?.includes('Weather'), JSON.stringify(u9.json));

// ---- 7b. steps that touch each other, and what Undo meets --------------------------------
section('7b. steps that touch each other apply and undo in the right order');
// A section with a started topic and an untouched one; another with two untouched.
const extras = node(course, null, 'Extras', 3);
const startedExtra = node(course, extras, 'Started extra', 0, { status: 'in_progress' });
const plainExtra = node(course, extras, 'Plain extra', 1);
const spare = node(course, null, 'Spare', 4);
const spareA = node(course, spare, 'Spare A', 0);
const spareB = node(course, spare, 'Spare B', 1);
const holder = node(course, travel, 'Holder', 3);
node(course, holder, 'A note in it', 0, { is_note: true });
const parentOf = (id) => db.prepare('SELECT parent_id FROM nodes WHERE id = ?').get(id).parent_id;

const outOps = [{ op: 'move', node: startedExtra, under: basics }, { op: 'remove', node: extras }];
const pOut = await preview(outOps);
ok('a started topic moved out first leaves its section free to delete', pOut.json?.steps?.[1]?.op === 'remove' && pOut.json.steps[1].ok, JSON.stringify(pOut.json?.steps));
const aOut = await apply(outOps, pOut.json.stamp);
ok('...Apply moves it before the delete: it stays live, in its new section', aOut.status === 200 && !!live(startedExtra) && parentOf(startedExtra) === basics
    && !live(extras) && !live(plainExtra), JSON.stringify(aOut.json).slice(0, 300));
const uOut = await undo(aOut.json.id);
ok('...Undo brings the section back with both topics in their places', !!live(extras) && titlesUnder(extras).join('|') === 'Started extra|Plain extra' && !uOut.json?.kept?.length, JSON.stringify(uOut.json));

const reasonsOf = async (ops) => (await preview(ops)).json?.steps?.map(s => (s.ok ? 'ok' : s.reason)) ?? [];
const addInto = await reasonsOf([{ op: 'add', parent: spare, title: 'Spare C' }, { op: 'remove', node: spare }]);
ok('a section this block adds a topic to is not deleted by the same block', addInto[0] === 'ok' && /puts something into/.test(addInto[1] ?? ''), addInto.join(' / '));
const moveInto = await reasonsOf([{ op: 'move', node: numbers, under: spare }, { op: 'remove', node: spare }]);
ok('...nor one it moves a topic into', moveInto[0] === 'ok' && /puts something into/.test(moveInto[1] ?? ''), moveInto.join(' / '));
const besideGone = await reasonsOf([{ op: 'remove', node: spare }, { op: 'move', node: numbers, before: spareA }, { op: 'move', node: colours, after: spareB }]);
ok('a move placed before or after a topic in a section the block deletes is refused (it would go with it)',
    besideGone[0] === 'ok' && besideGone.slice(1).every(r => /not a topic or section of this course/.test(r)), besideGone.join(' / '));

const twiceOps = [{ op: 'describe', node: greet, description: 'First new scope.' }, { op: 'describe', node: greet, description: 'Second new scope.' }];
const pTwice = await preview(twiceOps);
ok('a second description of one topic in one block is refused', pTwice.json?.steps?.[0]?.ok && !pTwice.json.steps[1].ok && /already gives it a new description/.test(pTwice.json.steps[1].reason ?? ''), JSON.stringify(pTwice.json?.steps));
const feedTwice = feedRows(greet);
const aTwice = await apply(twiceOps, pTwice.json.stamp, '930:outline:0');
const recTwice = await call('GET', '/api/assistant/edits?source=930%3Aoutline%3A0');
ok('Apply\'s answer and its record still name the step it left out, and why',
    aTwice.json?.steps?.length === 2 && aTwice.json.steps[1].ok === false && /already gives it a new description/.test(aTwice.json.steps[1].reason ?? '')
    && recTwice.json?.edit?.after?.steps?.length === 2 && recTwice.json.edit.after.steps[1].ok === false, JSON.stringify([aTwice.json?.steps, recTwice.json?.edit?.after?.steps]).slice(0, 400));
await undo(aTwice.json.id);
ok('...and Undo puts back the description from before the block, lessons and all', live(greet)?.description === 'Saying hello.' && JSON.stringify(feedRows(greet)) === JSON.stringify(feedTwice), live(greet)?.description);

const practiceOps = [{ op: 'section', parent: null, title: 'Practice' }, { op: 'move', node: numbers, under: 'new' }, { op: 'move', node: colours, under: 'new' }];
const beforePractice = shape();
const pPractice = await preview(practiceOps);
const aPractice = await apply(practiceOps, pPractice.json.stamp);
const practice = aPractice.json?.created?.[0];
ok('a new section can take existing topics', aPractice.status === 200 && titlesUnder(practice).join('|') === 'Numbers|Colours', JSON.stringify(aPractice.json).slice(0, 300));
const uPractice = await undo(aPractice.json.id);
ok('...Undo puts the topics back and takes the emptied section too', !live(practice) && !uPractice.json?.kept?.length
    && JSON.stringify(shape().filter(r => beforePractice.some(b => b.id === r.id))) === JSON.stringify(beforePractice), JSON.stringify(uPractice.json));

const nestOps = [{ op: 'remove', node: spareA }, { op: 'remove', node: spare }];
const pNest = await preview(nestOps);
const aNest = await apply(nestOps, pNest.json.stamp);
ok('a topic and then its section are deleted', aNest.status === 200 && !live(spareA) && !live(spare) && !live(spareB), JSON.stringify(aNest.json).slice(0, 300));
const uNest = await undo(aNest.json.id);
ok('...Undo brings back the section first, then the topic in it', !!live(spare) && !!live(spareA) && !!live(spareB) && parentOf(spareA) === spare && !uNest.json?.kept?.length, JSON.stringify(uNest.json));

const aBack = await apply([{ op: 'remove', node: spareB }], (await preview([{ op: 'remove', node: spareB }])).json.stamp);
db.prepare('UPDATE nodes SET deleted_at = NULL, deleted_by = NULL WHERE id = ?').run(spareB);
const uBack = await undo(aBack.json.id);
ok('a row the learner already brought back is not counted as restored', uBack.status === 200 && Array.isArray(uBack.json?.restored) && uBack.json.restored.length === 0 && !!live(spareB), JSON.stringify(uBack.json));

const aVerbs = await apply([{ op: 'add', parent: basics, title: 'Verbs' }], (await preview([{ op: 'add', parent: basics, title: 'Verbs' }])).json.stamp);
const verbs = aVerbs.json.created[0];
db.prepare("INSERT INTO flashcards (node_id, front, back) VALUES (?, 'lopen', 'to walk')").run(verbs);
const uVerbs = await undo(aVerbs.json.id);
ok('a new topic the learner added a card to is kept on Undo, with its card', !!live(verbs) && uVerbs.json?.kept?.includes('Verbs')
    && db.prepare('SELECT COUNT(*) AS n FROM flashcards WHERE node_id = ? AND deleted_at IS NULL').get(verbs).n === 1, JSON.stringify(uVerbs.json));

// The learner moves a topic's old section INTO that topic's new section after
// Apply: putting the topic back under it would make a loop.
const loopA = node(course, null, 'Loop part', 5);
const loopB = node(course, loopA, 'Loop topic', 0);
node(course, loopA, 'Loop stays', 1);
const loopHome = node(course, null, 'Loop home', 6);
node(course, loopHome, 'Home topic', 0);
const loopOps = [{ op: 'move', node: loopB, under: loopHome }];
const aLoop = await apply(loopOps, (await preview(loopOps)).json.stamp);
db.prepare('UPDATE nodes SET parent_id = ? WHERE id = ?').run(loopB, loopA);
const uLoop = await undo(aLoop.json.id);
const reachesRoot = (id) => { const seen = new Set(); let p = id; while (p != null) { if (seen.has(p)) return false; seen.add(p); p = parentOf(p); } return true; };
ok('Undo never puts a topic under a section the learner moved into it since; it names it', reachesRoot(loopA) && reachesRoot(loopB) && uLoop.json?.kept?.includes('Loop topic'), JSON.stringify(uLoop.json));

const nested = (await preview([{ op: 'section', parent: null, title: 'Outer' }, { op: 'section', parent: 'new', title: 'Inner' }])).json?.steps ?? [];
ok('a new section holding only an empty new section is refused too', nested.length === 2 && nested.every(s => !s.ok && /at least one topic/.test(s.reason ?? '')), JSON.stringify(nested));

const reorderThenRemove = await reasonsOf([{ op: 'move', node: spareB, before: spareA }, { op: 'remove', node: spare }]);
ok('a reorder inside a section does not stop that section being deleted', reorderThenRemove.join('|') === 'ok|ok', reorderThenRemove.join(' / '));

const aGone = await apply([{ op: 'remove', node: spareB }], (await preview([{ op: 'remove', node: spareB }])).json.stamp);
db.prepare('DELETE FROM nodes WHERE id = ?').run(spareB);
const uGone = await undo(aGone.json.id);
ok('a deleted topic emptied from Recently deleted before the Undo is named, not called back', uGone.json?.kept?.includes('Spare B'), JSON.stringify(uGone.json));

const pHolder = (await preview([{ op: 'remove', node: holder }])).json?.steps?.[0];
ok('a topic with a note under it is skipped, not deleted with the note', pHolder?.ok && pHolder.op === 'skip' && pHolder.asked === 'remove', JSON.stringify(pHolder));

// ---- 7c. edges a review found ----------------------------------------------------------------
section('7c. ids, scopes, closed topics, section deletes and Undo against later edits');
const badIds = await Promise.all([true, [basics], { id: basics }].map(v => preview([{ op: 'remove', node: v }])));
ok('true, an array or an object is no node id (true would read as 1)', badIds.every(r => r.status === 400), badIds.map(r => r.status).join(','));
const skipThenAdd = await reasonsOf([{ op: 'skip', node: colours }, { op: 'add', parent: colours, title: 'Shades' }]);
ok('a topic this block skips takes no new topic under it, as the next block would refuse', skipThenAdd[0] === 'ok' && /already closed/.test(skipThenAdd[1] ?? ''), skipThenAdd.join(' / '));
const longScope = await reasonsOf([{ op: 'add', parent: travel, title: 'Long scope', description: 'word '.repeat(200) }]);
ok('a new topic whose scope is refused is refused, not added without it', /one or two sentences/.test(longScope[0] ?? ''), longScope.join(' / '));
ok('...a topic with no scope given is still fine', (await reasonsOf([{ op: 'add', parent: travel, title: 'No scope' }]))[0] === 'ok');
const addThenDrop = await reasonsOf([{ op: 'add', parent: travel, title: 'Into a held section' }, { op: 'remove', node: travel }]);
ok('a section holding progress is not skipped while this block adds a topic to it (the new one would stay open)', addThenDrop[0] === 'ok' && /puts something into/.test(addThenDrop[1] ?? ''), addThenDrop.join(' / '));
const addThenSkip = await reasonsOf([{ op: 'add', parent: spare, title: 'Into a skipped section' }, { op: 'skip', node: spare }]);
ok('...nor one a skip names', addThenSkip[0] === 'ok' && /not skipped/.test(addThenSkip[1] ?? ''), addThenSkip.join(' / '));
const loneStep = (await preview([{ op: 'remove', node: lone }])).json?.steps?.[0];
ok('a section with one topic is deleted as a section, with everything in it', loneStep?.ok && loneStep.op === 'remove' && loneStep.section === true, JSON.stringify(loneStep));
const twins = await reasonsOf([
    { op: 'section', parent: null, title: 'Grammar' }, { op: 'add', parent: 'new', title: 'Articles' },
    { op: 'section', parent: 'new', title: 'Grammar' }, { op: 'add', parent: 'new', title: 'Plurals' },
]);
ok('a second new section with the name of one this block makes is refused (the preview could not tell them apart)', twins[0] === 'ok' && /already makes a new section called/.test(twins[2] ?? ''), twins.join(' / '));
const cousins = await reasonsOf([
    { op: 'section', parent: null, title: 'Spanish' }, { op: 'section', parent: 'new', title: 'Practice' }, { op: 'add', parent: 'new', title: 'Drills' },
    { op: 'section', parent: null, title: 'French' }, { op: 'section', parent: 'new', title: 'Practice' }, { op: 'add', parent: 'new', title: 'Dictation' },
]);
ok('...under another parent too, saying so (nothing of that name is in that parent yet)', /already makes a new section called/.test(cousins[4] ?? '') && !/already there/.test(cousins[4] ?? ''), cousins.join(' / '));
ok('a topic for a refused new section is refused with it, never put into the section made before it', /was not made/.test(cousins[5] ?? '') && /was not made/.test(twins[3] ?? ''), `${cousins.join(' / ')} || ${twins.join(' / ')}`);
const intoRefused = await reasonsOf([
    { op: 'section', parent: null, title: 'Made fine' }, { op: 'add', parent: 'new', title: 'Fine topic' },
    { op: 'section', parent: null, title: '' }, { op: 'move', node: spareA, under: 'new' },
]);
ok('...and a move into it too', intoRefused[0] === 'ok' && /was not made/.test(intoRefused[3] ?? ''), intoRefused.join(' / '));

// A topic whose only new content was an empty new section is a topic again:
// a new scope for it clears its unread lessons, as for any topic.
const scopeHome = node(course, null, 'Scope home', 9);
const scopeTopic = node(course, scopeHome, 'Scope topic', 0);
node(course, scopeHome, 'Scope sibling', 1);
const scopeItem = feed(scopeTopic, 1, false);
const scopeOps = [{ op: 'section', parent: scopeTopic, title: 'Nothing inside' }, { op: 'describe', node: scopeTopic, description: 'A new scope for it.' }];
const scopeSteps = (await preview(scopeOps)).json?.steps ?? [];
ok('a topic re-described beside a refused empty section inside it counts its unread lessons as cleared', !scopeSteps[0]?.ok && scopeSteps[1]?.ok && scopeSteps[1].clears === 1, JSON.stringify(scopeSteps));
const aScope = await apply(scopeOps, (await preview(scopeOps)).json.stamp);
ok('...and Apply clears them', aScope.status === 200 && !feedRows(scopeTopic).some(r => r.id === scopeItem), JSON.stringify(feedRows(scopeTopic)));

// A section re-described and then deleted in one block is still a section: its lessons stay.
const goneSec = node(course, null, 'Gone section', 13);
node(course, goneSec, 'Gone A', 0);
node(course, goneSec, 'Gone B', 1);
const goneItem = feed(goneSec, 1, false);
const goneOps = [{ op: 'describe', node: goneSec, description: 'A scope it will not keep.' }, { op: 'remove', node: goneSec }];
const goneSteps = (await preview(goneOps)).json?.steps ?? [];
const aGoneSec = await apply(goneOps, (await preview(goneOps)).json.stamp);
ok('a section re-described then deleted in one block counts no lessons cleared, and keeps them', goneSteps.every(s => s.ok) && goneSteps[0].clears === 0
    && aGoneSec.status === 200 && feedRows(goneSec).some(r => r.id === goneItem), `${JSON.stringify(goneSteps)} ${JSON.stringify(feedRows(goneSec))}`);

// A topic the learner restored from Recently deleted and deleted again: that delete is theirs.
const reHome = node(course, null, 'Redelete home', 10);
const reTopic = node(course, reHome, 'Redelete topic', 0);
node(course, reHome, 'Redelete stays', 1);
const aRe = await apply([{ op: 'remove', node: reTopic }], (await preview([{ op: 'remove', node: reTopic }])).json.stamp);
db.prepare("UPDATE nodes SET deleted_at = '2026-12-02T09:00:00.000Z', deleted_by = NULL WHERE id = ?").run(reTopic);
const uRe = await undo(aRe.json.id);
ok('Undo leaves a topic deleted again since (after a restore) deleted, and names it', !live(reTopic) && uRe.json?.kept?.includes('Redelete topic'), JSON.stringify(uRe.json));

// Moves that depend on each other: B out of A, then A under B. Undo puts A
// back first, then B under it, whichever id is lower.
const depB = node(course, null, 'Dep B', 11);
const depA = node(course, null, 'Dep A', 12);
node(course, depA, 'Dep C', 0);
db.prepare('UPDATE nodes SET parent_id = ?, position = 1 WHERE id = ?').run(depA, depB);
const depOps = [{ op: 'move', node: depB, under: null }, { op: 'move', node: depA, under: depB }];
const aDep = await apply(depOps, (await preview(depOps)).json.stamp);
ok('(set-up) Apply moved B out of A and A under B', aDep.status === 200 && parentOf(depA) === depB && parentOf(depB) == null, JSON.stringify(aDep.json));
const uDep = await undo(aDep.json.id);
ok('Undo of moves that depend on each other puts both back', parentOf(depA) == null && parentOf(depB) === depA && !(uDep.json?.kept?.length), JSON.stringify(uDep.json));

// Undo of a section's new scope leaves its lesson items alone, as Apply did.
const travelOps = [{ op: 'describe', node: travel, description: 'Trains, buses and tickets.' }];
const aTravel = await apply(travelOps, (await preview(travelOps)).json.stamp);
const laterItem = feed(travel, 7, false);
await undo(aTravel.json.id);
ok('Undo of a section\'s new scope keeps a lesson item made since', feedRows(travel).some(r => r.id === laterItem), JSON.stringify(feedRows(travel)));
db.prepare('DELETE FROM feed_items WHERE id = ?').run(laterItem);

// Undo writes a list it puts a row back into in one order: what the learner
// placed after a restored row since stays after it.
const ordHome = node(course, null, 'Order home', 7);
const ordD = node(course, ordHome, 'Order D', 0);
node(course, ordHome, 'Order keeps', 1);
const ordPart = node(course, null, 'Order part', 8);
const ordA = node(course, ordPart, 'Order A', 0);
node(course, ordPart, 'Order B', 1);
const ordOps = [{ op: 'move', node: ordA, under: ordHome }];
const aOrd = await apply(ordOps, (await preview(ordOps)).json.stamp);
db.prepare('UPDATE nodes SET parent_id = ?, position = 1 WHERE id = ?').run(ordPart, ordD);
await undo(aOrd.json.id);
ok('Undo keeps a topic placed since after the one it was put after', titlesUnder(ordPart).join('|') === 'Order A|Order B|Order D'
    && positionsUnder(ordPart).join(',') === '0,1,2', `${titlesUnder(ordPart).join('|')} @ ${positionsUnder(ordPart).join(',')}`);

// A new topic re-described or moved since its Apply is the learner's now.
const madeOps = [{ op: 'add', parent: basics, title: 'Made then edited', description: 'As the assistant wrote it.' }, { op: 'add', parent: basics, title: 'Made then moved' }];
const aMade = await apply(madeOps, (await preview(madeOps)).json.stamp);
const [madeEdited, madeMoved] = aMade.json.created;
db.prepare("UPDATE nodes SET description = 'In my own words.' WHERE id = ?").run(madeEdited);
db.prepare('UPDATE nodes SET parent_id = ?, position = 9 WHERE id = ?').run(travel, madeMoved);
const uMade = await undo(aMade.json.id);
ok('Undo keeps a new topic the learner re-described or moved since, and names both', !!live(madeEdited) && !!live(madeMoved)
    && uMade.json?.kept?.includes('Made then edited') && uMade.json.kept.includes('Made then moved'), JSON.stringify(uMade.json));
const aPlain = await apply([{ op: 'add', parent: basics, title: 'Made untouched', description: 'Left alone.' }], (await preview([{ op: 'add', parent: basics, title: 'Made untouched', description: 'Left alone.' }])).json.stamp);
await undo(aPlain.json.id);
ok('...one left alone still goes', !live(aPlain.json.created[0]));
for (const id of [madeEdited, madeMoved]) db.prepare("UPDATE nodes SET deleted_at = '2026-12-01T00:00:00.000Z' WHERE id = ?").run(id);

// ---- 8. refusals ----------------------------------------------------------------------------
section('8. what no rule allows is refused and named, never applied');
const pr = await preview([
    { op: 'add', parent: studied, title: 'Under a started topic' },
    { op: 'move', node: loneKid, under: basics },
    { op: 'section', parent: null, title: 'Empty part' },
    { op: 'remove', node: elsewhere },
    { op: 'add', parent: travel, title: 'Noted' },
    { op: 'move', node: basics, under: greet },
    { op: 'describe', node: greet, description: '' },
]);
const reasons = pr.json?.steps?.map(s => (s.ok ? 'ok' : s.reason)) ?? [];
ok('new topics never go under a topic the learner started', /you have started/.test(reasons[0] ?? ''), reasons[0]);
ok('the last topic of a section is not moved out of it', /last topic/.test(reasons[1] ?? ''), reasons[1]);
ok('a new section with nothing in it is refused', /at least one topic/.test(reasons[2] ?? ''), reasons[2]);
ok('a topic of another course is not this course\'s', /not a topic or section of this course/.test(reasons[3] ?? ''), reasons[3]);
ok('a title already in the section is refused', /already there/.test(reasons[4] ?? ''), reasons[4]);
ok('a section never goes inside itself', /inside itself/.test(reasons[5] ?? ''), reasons[5]);
ok('an empty description is refused', /one or two sentences/.test(reasons[6] ?? ''), reasons[6]);
const before8 = shape();
const a10 = await apply([{ op: 'add', parent: studied, title: 'X' }], (await preview([{ op: 'add', parent: studied, title: 'X' }])).json.stamp);
ok('a block with nothing allowed applies nothing (400)', a10.status === 400 && JSON.stringify(shape()) === JSON.stringify(before8));
ok('a course that does not exist is a 404', (await preview([{ op: 'remove', node: greet }], 99999)).status === 404);
// Twelve new topics at most: the thirteenth is refused, the twelve before it are not.
const many = Array.from({ length: 13 }, (_, i) => ({ op: 'add', parent: travel, title: `Phrase set ${i + 1}` }));
const pm = (await preview(many)).json?.steps ?? [];
ok('a thirteenth new topic is refused, the first twelve are not', pm.length === 13 && pm.slice(0, 12).every(s => s.ok)
    && !pm[12].ok && /At most \{\{max\}\} new topics/.test(pm[12].reason ?? '') && pm[12].params?.max === 12, JSON.stringify(pm[12]));

// ---- 9. what the assistant is told ---------------------------------------------------------
section('9. the assistant is told the block only when its turn can read an outline');
const { AI_PROMPTS } = await import('../server/ai.js');
const withOutline = AI_PROMPTS.assistant({}, 'add speaking', '', '', 'en', { outline: true }).system;
const without = AI_PROMPTS.assistant({}, 'add speaking', '', '', 'en', { outline: false }).system;
ok('with project_state in the turn, the block is taught', withOutline.includes('```outline') && /skip/i.test(withOutline));
ok('without it, the prompt does not mention the block, and says it cannot delete', !without.includes('```outline') && /cannot delete/.test(without));
modelCalls.length = 0;
const turn = await fetch(`${base}/api/ai/assistant/stream`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'Add more speaking to my course', context: { view: 'workspace', projectId: course }, timeZone: 'UTC' }),
});
await turn.text();
const answerCall = modelCalls.find(r => r.stream) || modelCalls[modelCalls.length - 1];
const sys = (answerCall?.messages || []).find(m => m.role === 'system')?.content || '';
ok('a real assistant turn (which holds project_state) is taught the block', sys.includes('```outline'), sys.slice(0, 200));
const { projectStateText } = await import('../server/projectState.js');
const state = projectStateText(course);
ok('project_state names the sections with their ids', new RegExp(`- ${basics} · Basics`).test(state) && new RegExp(`- ${travel} · Travel`).test(state), state);
// A long course: every open topic up to the 200th can be named by id.
const long = Number(db.prepare("INSERT INTO projects (name) VALUES ('A long course')").run().lastInsertRowid);
const longPart = node(long, null, 'Part one', 0);
const longTopics = Array.from({ length: 60 }, (_, i) => node(long, longPart, `Long topic ${i + 1}`, i));
const longState = projectStateText(long);
ok('in a 60-topic course, the 30th and the 60th topic carry their ids', longState.includes(`${longTopics[29]} · Long topic 30`) && longState.includes(`${longTopics[59]} · Long topic 60`)
    && !/more open topics not listed/.test(longState), longState.slice(-600));
ok('...and a topic past the detailed rows names its section by id', longState.includes(`${longTopics[59]} · Long topic 60 (in ${longPart})`), longState.slice(-300));
// Two sections may share a name: the detailed rows and the section list carry the parent's id too.
const twinCourse = Number(db.prepare("INSERT INTO projects (name) VALUES ('Twin practice')").run().lastInsertRowid);
const twinTravel = node(twinCourse, null, 'Travel', 0);
const twinWork = node(twinCourse, null, 'Work', 1);
const twinP1 = node(twinCourse, twinTravel, 'Practice', 0);
const twinP2 = node(twinCourse, twinWork, 'Practice', 0);
const twinR1 = node(twinCourse, twinP1, 'Review', 0);
node(twinCourse, twinR1, 'Drills', 0);
const twinR2 = node(twinCourse, twinP2, 'Review', 0);
node(twinCourse, twinR2, 'Drills', 0);
const twinState = projectStateText(twinCourse);
ok('a detailed topic row names its section by id as well as title', twinState.includes(`· Drills (in Review, id ${twinR1}) ·`) && twinState.includes(`· Drills (in Review, id ${twinR2}) ·`), twinState);
ok('...and a nested section row names the section it is in by id', twinState.includes(`- ${twinR1} · Review · in Practice, id ${twinP1}`) && twinState.includes(`- ${twinR2} · Review · in Practice, id ${twinP2}`), twinState);
ok('the prompt shows how to add a topic at the top level', /\nadd: top \|/.test(withOutline), withOutline.slice(withOutline.indexOf('```outline'), withOutline.indexOf('```outline') + 400));
ok('the prompt never promises that Undo restores everything', /never promise that Undo restores everything/.test(withOutline) && !/Undo puts the course back\./.test(withOutline));
const { readFileSync } = await import('node:fs');
const turnSrc = readFileSync(join(ROOT, 'server/chatTurn.js'), 'utf8');
const fallback = turnSrc.slice(turnSrc.indexOf('isToolRefusalError(e) && !nativeSawOutput'), turnSrc.indexOf('A turn that streamed and then died'));
ok('a turn whose endpoint refuses native tools gets the text lookup lines (so it can still run project_state)', /system = `\$\{system\}\$\{toolTailRule\(ragTools\)\}`/.test(fallback) && /nativeRefusedNow = true/.test(fallback), fallback.slice(0, 300));
ok('...and a picture retry in the same turn does not try native tools again with those lines in its prompt', /if \(tryNativeTools && !nativeRefusedNow && ragTools\.length\)/.test(turnSrc));
// Apply clears a re-described topic's unread lessons; a step still writing from
// the old scope must not store one after it. Every feed write of a teaching
// step checks the scope first (a model call cannot run here, so the source).
const genSrc = readFileSync(join(ROOT, 'server/feedGen.js'), 'utf8').replace(/\r\n/g, '\n');
const genOne = genSrc.slice(genSrc.indexOf('async function generateOne('), genSrc.indexOf('\nfunction pickTarget('));
const feedWrites = [...genOne.matchAll(/INSERT INTO feed_items|writePlan\(/g)].map(m => m.index);
// Guarded = the check stands between the last `await` before the write and the write.
const unguarded = feedWrites.filter((at, i) => {
    const gap = genOne.slice(i ? feedWrites[i - 1] : 0, at);
    const guard = gap.lastIndexOf('if (scopeMoved()) return;');
    return guard < 0 || /\bawait\b/.test(gap.slice(guard));
});
ok('every lesson, question, exercise and plan a step writes is dropped when the topic\'s scope changed meanwhile', feedWrites.length >= 4 && unguarded.length === 0 && /scopeOf\(f\.nodeId\) === scope/.test(genOne),
    `${feedWrites.length} writes, ${unguarded.length} unguarded`);
const genStep = genSrc.slice(genSrc.indexOf('async function generateStep('), genSrc.indexOf('\n}\n', genSrc.indexOf('async function generateStep(')));
ok('...against the scope read before the first try, so a retry after a new scope is dropped too', /const scope = scopeOf\(target\.nodeId\)/.test(genStep)
    && (genStep.match(/generateOne\(target, missing, signal, scope\)/g) ?? []).length === 2, genStep);
ok('...and nothing is written for a topic deleted meanwhile (no scope is never "unchanged")', /if \(scope != null && scopeOf\(f\.nodeId\) === scope\) return false;/.test(genOne));

// A new scope leaves the lesson a learner was taught or has started
// (`WRITTEN_FROM_OLD_TEXT`, server/savedLessons.js): a finished topic keeps its
// parts, read or not, and its outline; an open one keeps its outline once a
// part of it is read, and only its unread parts go.
section('DESCRIBE keeps a finished topic\'s lesson and a started lesson\'s outline');
const outlineOf = (nid) => Number(db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, status) VALUES (?, 'plan', 0, '{}', 'ready')").run(nid).lastInsertRowid);
const finishedTopic = node(course, basics, 'Finished topic', 10, { status: 'completed', description: 'Its old scope.' });
const finishedRows = [feed(finishedTopic, 1, true), feed(finishedTopic, 3, false), outlineOf(finishedTopic)];
const startedTopic = node(course, basics, 'Started topic', 11, { status: 'in_progress', description: 'Its old scope.' });
const startedRead = feed(startedTopic, 1, true);
const startedUnread = feed(startedTopic, 3, false);
const startedOutline = outlineOf(startedTopic);
const taughtOps = [{ op: 'describe', node: finishedTopic, description: 'A new scope.' }, { op: 'describe', node: startedTopic, description: 'A new scope.' }];
const pKeep = await preview(taughtOps);
ok('the preview counts only what goes: none of the finished topic\'s, the started one\'s unread part',
    pKeep.json?.steps?.[0]?.ok && pKeep.json.steps[0].clears === 0 && pKeep.json.steps[1]?.clears === 1, JSON.stringify(pKeep.json?.steps));
const aKeep = await apply(taughtOps, pKeep.json?.stamp);
const idsOf = (nid) => feedRows(nid).map(r => r.id).sort((a, b) => a - b);
ok('Apply keeps the finished topic\'s parts, read or not, and its outline', aKeep.status === 200
    && JSON.stringify(idsOf(finishedTopic)) === JSON.stringify([...finishedRows].sort((a, b) => a - b)), JSON.stringify(feedRows(finishedTopic)));
ok('...and the started lesson\'s outline; only its unread part goes', JSON.stringify(idsOf(startedTopic)) === JSON.stringify([startedRead, startedOutline])
    && !idsOf(startedTopic).includes(startedUnread), JSON.stringify(feedRows(startedTopic)));

server.close(); stub.close();
try { db.close(); } catch { /* closing */ }
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the file a moment */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
