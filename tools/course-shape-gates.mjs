// tools/course-shape-gates.mjs — adding, moving and deleting rows never changes
// what a studied topic is, and never leaves a phase with nothing in it.
//
// Run:  node tools/course-shape-gates.mjs [--server <dir>]
//
// A course is one tree: a row with no rows under it is a topic, a row with rows
// under it is a phase (a section below the top). Two writes changed that shape
// without a word:
//
//   - a row added under a topic, or dropped onto it, made the topic a phase.
//     A topic the learner had studied stopped being a topic, and its read
//     lessons, cards and answers sat on a row nothing serves or counts;
//   - the last topic deleted or moved out of a phase left the phase empty, and
//     an empty phase is a row with nothing under it, so the plan, the feed and
//     the counts took it for a topic.
//
// This asserts, against the real routes on a scratch library:
//
//   1. each kind of study, alone on a topic, makes every door that would nest
//      a row under it answer 409 `topic_has_work` and write nothing: a status
//      past not started, a card, a read lesson, an answer (on the topic or on
//      its question bank), mastery evidence, a claim, an answered attempt, a
//      placement answer, study time, a paper attempt, an explain-back. A
//      lesson written ahead and never read, a head start carried over from
//      other topics, and a topic with nothing on it do not; a note may always
//      go under a topic; a row with rows under it is asked nothing;
//   2. the wrap route puts a topic in a new phase or section in one step: the
//      topic keeps its id, its cards, its lessons and its status, the new row
//      takes its place, and the add and drop variants put the second topic in
//      after it; a bad request writes nothing;
//   3. a phase made from the header comes with its first topic, in one write,
//      and a blank first topic writes nothing;
//   4. deleting the last topic of a phase deletes the phase with it, as one
//      entry in Recently deleted that brings both back with their ids, places
//      and names; a phase with cards, material or a link of its own stays, and
//      so does one with another topic left; a chain of phases and sections
//      that held only that topic goes as one; `delete-effect` says beforehand
//      what goes;
//   5. moving the last topic out of a phase, by any of the three move doors,
//      removes the phase; moving within it, up into the phase above, or a
//      note away from its topic does not; undo-move brings the phase back
//      between the same neighbours, with its id, and the topic back into it,
//      and refuses once the topic has moved on or for a row outside the one
//      it brings back.
//
// Lines marked "(control)" pass on the old code too: they fail when the guard
// refuses too much (a note, a topic with nothing studied, a phase still
// holding something).
//
// `--server <dir>` runs it against another copy of server/ (the pre-change
// code), where it must fail.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';

const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const B = argOf('--server')
    ? pathToFileURL(resolve(argOf('--server')) + '/').href
    : new URL('../server/', import.meta.url).href;

const scratch = mkdtempSync(join(tmpdir(), 'course-shape-gates-'));
// In-process, before any import reaches database.js: never the real library.
process.env.DATA_DIR = scratch;
process.env.DB_PATH = join(scratch, 'gate.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
// No model and no search: any outbound call goes to a port nothing listens on.
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = 'http://127.0.0.1:9/v1';
process.env.AI_MODEL = 'none';
process.env.AI_API_KEY = 'none';
delete process.env.TERRAMENTOR_DESKTOP;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 400)}` : ''}`); }
};

const { default: db } = await import(B + 'database.js');
const set = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
set.run('ai_enabled', 'false');
set.run('embedding_enabled', 'false');
set.run('ai_ollama_url', 'http://127.0.0.1:9');
set.run('ui_language', 'en');

const ins = (sql, ...a) => Number(db.prepare(sql).run(...a).lastInsertRowid);
const project = (name) => ins('INSERT INTO projects (name, description) VALUES (?, ?)', name, '');
let nextPos = 0;
const node = (p, parent, title, { note = 0, status = 'not_started' } = {}) =>
    ins('INSERT INTO nodes (project_id, parent_id, title, is_note, status, position) VALUES (?, ?, ?, ?, ?, ?)',
        p, parent, title, note, status, nextPos++);
const card = (n) => ins(`INSERT INTO flashcards (node_id, front, back, next_review) VALUES (?, 'f', 'b', '2026-01-01T00:00:00.000Z')`, n);
const quiz = (n) => ins(`INSERT INTO quizzes (node_id, title, questions) VALUES (?, 'bank', '[]')`, n);
const feed = (n, status) => ins(`INSERT INTO feed_items (node_id, kind, content, status) VALUES (?, 'lesson', 'text', ?)`, n, status);
const link = (n) => ins(`INSERT INTO resources (node_id, title, url) VALUES (?, 'a link', 'https://example.org/')`, n);
const AT = '2026-01-02T00:00:00.000Z';

// The rows under a parent, in their order, read straight from the table.
const childrenOf = (parent) => db.prepare(
    'SELECT id, title, position FROM nodes WHERE parent_id IS ? AND deleted_at IS NULL /* with deleted */ ORDER BY position, id').all(parent);
const topRows = (p) => db.prepare(
    'SELECT id, title, position FROM nodes WHERE project_id = ? AND parent_id IS NULL AND deleted_at IS NULL /* with deleted */ ORDER BY position, id').all(p);
const rowOf = (id) => db.prepare('SELECT * FROM nodes WHERE id = ? /* with deleted */').get(id);
const isLive = (id) => { const r = rowOf(id); return !!r && r.deleted_at == null; };
const nodeCount = () => db.prepare('SELECT COUNT(*) FROM nodes /* with deleted */').pluck().get();
const cardsOn = (n) => db.prepare('SELECT COUNT(*) FROM flashcards WHERE node_id = ? AND deleted_at IS NULL /* with deleted */').pluck().get(n);

const { createApp } = await import(B + 'app.js');
const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
async function call(method, path, body) {
    const res = await fetch(base + path, {
        method,
        headers: body ? { 'content-type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { }
    return { status: res.status, json, text };
}
const deletedList = async () => (await call('GET', '/api/deleted')).json?.items ?? [];

try {
    // ========================================================================
    console.log('--- 1. a studied topic: no door nests a row under it ---');
    const c1 = project('Kinds');
    const ph = node(c1, null, 'Phase one');
    // A question bank of another topic: an answer can be logged on a topic
    // from a bank that is not its own (a mock exam's, a phase's).
    const elsewhere = quiz(node(c1, ph, 'A neighbour topic'));

    // Each kind of study, alone on a topic of its own. The list is written
    // from what a learner does on a topic, not read from the server's query.
    const KINDS = [
        ['in progress', (t) => db.prepare("UPDATE nodes SET status = 'in_progress' WHERE id = ?").run(t)],
        ['completed', (t) => db.prepare("UPDATE nodes SET status = 'completed' WHERE id = ?").run(t)],
        ['skipped', (t) => db.prepare("UPDATE nodes SET status = 'skipped' WHERE id = ?").run(t)],
        ['a card', (t) => card(t)],
        ['a lesson read', (t) => feed(t, 'consumed')],
        ['an answer on the topic', (t) => ins(`INSERT INTO question_log (quiz_id, question_index, node_id, surface, correct, asked_at) VALUES (?, 0, ?, 'feed', 1, ?)`, elsewhere, t, AT)],
        ['an answer on its question bank only', (t) => ins(`INSERT INTO question_log (quiz_id, question_index, node_id, surface, correct, asked_at) VALUES (?, 0, NULL, 'quiz', 0, ?)`, quiz(t), AT)],
        ['mastery evidence', (t) => ins(`INSERT INTO mastery_evidence (node_id, evidence_type, score, total) VALUES (?, 'quiz', 1, 2)`, t)],
        ['a mastery claim', (t) => ins(`INSERT INTO mastery_claims (node_id, source, correct, created_at) VALUES (?, 'feed', 1, ?)`, t, AT)],
        ['an answered attempt', (t) => ins(`INSERT INTO node_mastery (node_id, mastery_score, total_attempts, correct_attempts) VALUES (?, 0.4, 2, 1)`, t)],
        ['a placement answer', (t) => ins(`INSERT INTO node_mastery (node_id, placement_prior, placement_at) VALUES (?, 0.6, ?)`, t, AT)],
        ['study time', (t) => ins(`INSERT INTO study_time (node_id, hour, activity, active_ms) VALUES (?, '2026-01-02T10', 'feed', 60000)`, t)],
        ['a paper attempt', (t) => ins(`INSERT INTO paper_attempts (node_id, mode) VALUES (?, 'document')`, t)],
        ['an explain-back', (t) => ins(`INSERT INTO explain_backs (node_id, part_index, explanation, verdict, created_at) VALUES (?, 0, 'words', 'good', ?)`, t, AT)],
        ['a rated lesson part', (t) => ins(`INSERT INTO lesson_ratings (node_id, part_index, rating, rated_at) VALUES (?, 1, 'good', ?)`, t, AT)],
    ];
    // A row that tries the three move doors onto each kind.
    const roamer = node(c1, ph, 'A row that tries every door');
    for (const [kind, add] of KINDS) {
        const t = node(c1, ph, `Topic with ${kind}`);
        add(t);
        const before = nodeCount();
        const r = await call('POST', '/api/nodes', { project_id: c1, parent_id: t, title: 'Under it' });
        ok(`${kind}: adding a row under the topic is refused (409 topic_has_work)`,
            r.status === 409 && r.json?.code === 'topic_has_work' && r.json?.topic?.id === t,
            `${r.status} ${r.text.slice(0, 160)}`);
        ok(`${kind}: nothing was written`, nodeCount() === before && childrenOf(t).length === 0);
        const moves = [
            await call('PUT', `/api/nodes/${roamer}/move`, { parent_id: t, position: 0 }),
            await call('PUT', '/api/nodes/reorder', { nodeIds: [roamer], parentId: t }),
            await call('PUT', `/api/nodes/${roamer}`, { parent_id: t }),
        ];
        ok(`${kind}: /move, /reorder and PUT onto the topic are refused too (409), the row stays put`,
            moves.every(m => m.status === 409 && m.json?.code === 'topic_has_work') && rowOf(roamer).parent_id === ph,
            moves.map(m => m.status).join());
    }

    // The 409 is a keyed message a learner reads, naming the topic.
    const studied = node(c1, ph, 'Fractions');
    card(studied);
    const refused = await call('POST', '/api/nodes', { project_id: c1, parent_id: studied, title: 'x' });
    ok('the refusal is keyed for the learner and names the topic',
        typeof refused.json?.messageKey === 'string' && refused.json?.params?.title === 'Fractions'
            && /Fractions/.test(refused.json?.error ?? ''), refused.text.slice(0, 200));

    // What is not study.
    const NOT_WORK = [
        ['nothing on it', () => {}],
        ['a lesson written ahead, never read', (t) => feed(t, 'ready')],
        ['a head start carried over from other topics', (t) => ins(`INSERT INTO node_mastery (node_id, transferred_prior) VALUES (?, 0.5)`, t)],
        ['an answer-less mastery row', (t) => ins(`INSERT INTO node_mastery (node_id) VALUES (?)`, t)],
        ['study time of zero', (t) => ins(`INSERT INTO study_time (node_id, hour, activity, active_ms) VALUES (?, '2026-01-02T10', 'feed', 0)`, t)],
    ];
    for (const [kind, add] of NOT_WORK) {
        const t = node(c1, ph, `Fresh topic, ${kind}`);
        add(t);
        const r = await call('POST', '/api/nodes', { project_id: c1, parent_id: t, title: 'Goes under' });
        ok(`${kind}: a row may still go under the topic (control)`, r.status === 200 && childrenOf(t).length === 1,
            `${r.status} ${r.text.slice(0, 160)}`);
    }
    const noted = await call('POST', '/api/nodes', { project_id: c1, parent_id: studied, title: 'A note', is_note: true });
    ok('a note may go under a studied topic (control)', noted.status === 200 && childrenOf(studied).length === 1,
        `${noted.status} ${noted.text.slice(0, 160)}`);
    // A phase the learner marked in progress already has rows: it is asked nothing.
    const busyPhase = node(c1, null, 'A phase in progress', { status: 'in_progress' });
    node(c1, busyPhase, 'Its topic');
    const r1 = await call('POST', '/api/nodes', { project_id: c1, parent_id: busyPhase, title: 'Second topic' });
    ok('a row with rows under it takes another, whatever its status (control)', r1.status === 200, `${r1.status} ${r1.text.slice(0, 160)}`);

    // The three move doors.
    const mover = node(c1, ph, 'A topic to move');
    const moveR = await call('PUT', `/api/nodes/${mover}/move`, { parent_id: studied, position: 0 });
    ok('/move onto a studied topic is refused (409) and the row stays put',
        moveR.status === 409 && moveR.json?.code === 'topic_has_work' && rowOf(mover).parent_id === ph,
        `${moveR.status} ${moveR.text.slice(0, 160)}`);
    const reorderR = await call('PUT', '/api/nodes/reorder', { nodeIds: [mover], parentId: studied });
    ok('/reorder into a studied topic is refused (409) and the row stays put',
        reorderR.status === 409 && reorderR.json?.code === 'topic_has_work' && rowOf(mover).parent_id === ph,
        `${reorderR.status} ${reorderR.text.slice(0, 160)}`);
    const putR = await call('PUT', `/api/nodes/${mover}`, { parent_id: studied });
    ok('PUT /:id with a studied topic as parent is refused (409) and the row stays put',
        putR.status === 409 && putR.json?.code === 'topic_has_work' && rowOf(mover).parent_id === ph,
        `${putR.status} ${putR.text.slice(0, 160)}`);
    const noteRow = node(c1, ph, 'Loose note', { note: 1 });
    const noteMove = await call('PUT', `/api/nodes/${noteRow}/move`, { parent_id: studied });
    ok('a note may be moved onto a studied topic (control)', noteMove.status === 200 && rowOf(noteRow).parent_id === studied,
        `${noteMove.status} ${noteMove.text.slice(0, 160)}`);
    // The fourth door: a note under a studied topic turned into a topic.
    const studied2 = node(c1, ph, 'Percentages');
    card(studied2);
    const noteOn = node(c1, studied2, 'Percentages notes', { note: 1 });
    const unNote = await call('PUT', `/api/nodes/${noteOn}`, { is_note: 0 });
    ok('a note under a studied topic turned into a topic is refused (409) and stays a note',
        unNote.status === 409 && unNote.json?.code === 'topic_has_work' && rowOf(noteOn).is_note === 1,
        `${unNote.status} ${unNote.text.slice(0, 160)}`);
    const fresh = node(c1, ph, 'Ratios');
    const noteOnFresh = node(c1, fresh, 'Ratios notes', { note: 1 });
    const unNote2 = await call('PUT', `/api/nodes/${noteOnFresh}`, { is_note: 0 });
    ok('a note under a topic with nothing studied may become a topic (control)', unNote2.status === 200 && rowOf(noteOnFresh).is_note === 0,
        `${unNote2.status} ${unNote2.text.slice(0, 160)}`);

    // ========================================================================
    console.log('\n--- 2. wrap: the topic goes into a new phase or section, keeping itself ---');
    const c2 = project('Wraps');
    const p2 = node(c2, null, 'Numbers');
    const before2 = node(c2, p2, 'Counting');
    const t2 = node(c2, p2, 'Fractions', { status: 'in_progress' });
    const after2 = node(c2, p2, 'Decimals');
    card(t2); card(t2);
    const lesson2 = feed(t2, 'consumed');
    const w = await call('POST', `/api/nodes/${t2}/wrap`, { title: '  Fractions, in depth  ' });
    const cont = w.json?.container;
    ok('wrap answers with the new section', w.status === 200 && Number.isInteger(cont?.id), `${w.status} ${w.text.slice(0, 200)}`);
    if (cont) {
        ok('the new section takes the topic\'s name as given, trimmed, and its place',
            cont.title === 'Fractions, in depth' && cont.parent_id === p2
                && JSON.stringify(childrenOf(p2).map(r => r.id)) === JSON.stringify([before2, cont.id, after2]),
            JSON.stringify(childrenOf(p2)));
        const t2row = rowOf(t2);
        ok('the topic keeps its id and is the section\'s first row', t2row.parent_id === cont.id && t2row.position === 0
            && childrenOf(cont.id)[0]?.id === t2, JSON.stringify(childrenOf(cont.id)));
        ok('the topic keeps its cards, its read lesson and its status',
            cardsOn(t2) === 2 && db.prepare('SELECT node_id FROM feed_items WHERE id = ?').pluck().get(lesson2) === t2
                && t2row.status === 'in_progress');
        ok('the answer carries the course\'s rows', Array.isArray(w.json?.nodes) && w.json.nodes.some(n => n.id === cont.id));
        const more = await call('POST', '/api/nodes', { project_id: c2, parent_id: cont.id, title: 'Adding fractions' });
        ok('the new section takes rows like any other', more.status === 200, `${more.status} ${more.text.slice(0, 160)}`);
    }

    // A sibling on the same number as the topic (rows written by another
    // device, an old import): the new row still takes the topic's place, and
    // the group is numbered again from 0.
    const pTie = node(c2, null, 'Measures');
    const tTie = node(c2, pTie, 'Length', { status: 'in_progress' });
    const sTie = node(c2, pTie, 'Mass');
    db.prepare('UPDATE nodes SET position = ? WHERE id = ?').run(rowOf(tTie).position, sTie);
    const wTie = await call('POST', `/api/nodes/${tTie}/wrap`, { title: 'Length, in depth' });
    const tieGroup = childrenOf(pTie);
    ok('wrap beside a sibling on the same number: the new row is where the topic was, the group numbered 0..n',
        wTie.status === 200 && JSON.stringify(tieGroup.map(r => r.id)) === JSON.stringify([wTie.json?.container?.id, sTie])
            && tieGroup.every((r, i) => r.position === i),
        `${wTie.status} ${JSON.stringify(tieGroup)}`);

    // The add door: the second topic is made in the same step.
    const t3 = node(c2, null, 'Geometry');
    card(t3);
    const wa = await call('POST', `/api/nodes/${t3}/wrap`, { title: 'Shapes', add: '  Triangles ' });
    const ca = wa.json?.container;
    const kidsA = ca ? childrenOf(ca.id) : [];
    ok('wrap with add: a phase at the top, holding the topic and then the new one',
        wa.status === 200 && ca?.parent_id === null && kidsA.length === 2 && kidsA[0].id === t3 && kidsA[1].title === 'Triangles'
            && kidsA.map(r => r.position).join() === '0,1'
            && rowOf(kidsA[1].id).status === 'not_started' && rowOf(kidsA[1].id).is_note === 0,
        `${wa.status} ${JSON.stringify(kidsA)} ${wa.text.slice(0, 160)}`);

    // The drop door: the dropped row moves in after it, and the phase it left
    // had nothing else, so that phase goes.
    const t4 = node(c2, null, 'Algebra');
    card(t4);
    const lonely = node(c2, null, 'Old phase');
    const dropped = node(c2, lonely, 'Equations');
    const wm = await call('POST', `/api/nodes/${t4}/wrap`, { title: 'Algebra phase', move: dropped });
    const cm = wm.json?.container;
    ok('wrap with move: the dropped row is the second row of the new phase',
        wm.status === 200 && cm && JSON.stringify(childrenOf(cm.id).map(r => [r.id, r.position])) === JSON.stringify([[t4, 0], [dropped, 1]]),
        `${wm.status} ${wm.text.slice(0, 200)}`);
    ok('wrap with move: the phase the row left, now empty, is gone and not offered in Recently deleted',
        !isLive(lonely) && !(await deletedList()).some(i => i.table === 'nodes' && i.id === lonely)
            && (wm.json?.removed ?? []).some(r => r.id === lonely),
        JSON.stringify(wm.json?.removed));

    // The drop door from a phase that keeps rows: they are numbered again.
    const t4b = node(c2, null, 'Calculus');
    card(t4b);
    const keeper = node(c2, null, 'Phase that keeps rows');
    const k0 = node(c2, keeper, 'Limits');
    const kMove = node(c2, keeper, 'Derivatives');
    const k2 = node(c2, keeper, 'Integrals');
    const wk = await call('POST', `/api/nodes/${t4b}/wrap`, { title: 'Calculus phase', move: kMove });
    ok('wrap with move: the rows left behind are numbered again from 0',
        wk.status === 200 && JSON.stringify(childrenOf(keeper).map(r => [r.id, r.position])) === JSON.stringify([[k0, 0], [k2, 1]]),
        `${wk.status} ${JSON.stringify(childrenOf(keeper))}`);

    // A section one level down: the wrap makes a row at that depth.
    const deep = node(c2, cm?.id ?? null, 'Linear equations');
    card(deep);
    const wd = await call('POST', `/api/nodes/${deep}/wrap`, { title: 'Linear, in depth' });
    ok('wrap below a phase makes a section there',
        wd.status === 200 && wd.json?.container?.parent_id === (cm?.id ?? null) && rowOf(deep).parent_id === wd.json?.container?.id,
        `${wd.status} ${wd.text.slice(0, 160)}`);

    // Bad requests write nothing.
    const t5 = node(c2, null, 'Statistics');
    const n0 = nodeCount();
    const bads = [
        ['a blank name', { title: '   ' }],
        ['no name', {}],
        ['a blank added topic', { title: 'P', add: ' ' }],
        ['add and move together', { title: 'P', add: 'A', move: t3 }],
        ['moving the topic into itself', { title: 'P', move: t5 }],
    ];
    for (const [what, body] of bads) {
        const r = await call('POST', `/api/nodes/${t5}/wrap`, body);
        ok(`wrap with ${what} is refused (400) and writes nothing`, r.status === 400 && nodeCount() === n0 && rowOf(t5).parent_id === null,
            `${r.status} ${r.text.slice(0, 160)}`);
    }
    const anc = await call('POST', `/api/nodes/${deep}/wrap`, { title: 'P', move: cm?.id ?? -1 });
    ok('wrap moving a row of the topic\'s own line in is refused (400) and writes nothing',
        anc.status === 400 && nodeCount() === n0, `${anc.status} ${anc.text.slice(0, 160)}`);
    // The refusal names what the learner was making.
    const blankPhase = await call('POST', `/api/nodes/${t5}/wrap`, { title: ' ' });
    const lvl = node(c2, cm?.id ?? null, 'Inequalities');
    const blankSection = await call('POST', `/api/nodes/${lvl}/wrap`, { title: ' ' });
    ok('a blank name is refused as a phase\'s at the top and as a section\'s below',
        blankPhase.json?.messageKey === 'A phase needs a name.' && blankSection.json?.messageKey === 'A section needs a name.',
        `${blankPhase.text.slice(0, 100)} / ${blankSection.text.slice(0, 100)}`);
    const aNote = node(c2, t5, 'Statistics notes', { note: 1 });
    const n1 = nodeCount();
    const wn = await call('POST', `/api/nodes/${aNote}/wrap`, { title: 'P' });
    ok('a note cannot be wrapped (400), nothing written', wn.status === 400 && nodeCount() === n1, `${wn.status} ${wn.text.slice(0, 160)}`);

    // ========================================================================
    console.log('\n--- 3. a phase comes with its first topic ---');
    const c3 = project('Phases');
    node(c3, null, 'Existing phase');
    const mk = await call('POST', '/api/nodes', { project_id: c3, parent_id: null, title: 'The basics', first_topic: ' Fractions ' });
    const phaseId = mk.json?.id;
    const firsts = phaseId ? childrenOf(phaseId) : [];
    ok('POST with first_topic makes the phase and its one topic',
        mk.status === 200 && firsts.length === 1 && firsts[0].title === 'Fractions' && rowOf(firsts[0].id).is_note === 0,
        `${mk.status} ${JSON.stringify(firsts)} ${mk.text.slice(0, 160)}`);
    ok('the phase goes at the end of the top level', topRows(c3).at(-1)?.id === phaseId, JSON.stringify(topRows(c3)));
    ok('the answer names the first topic too', Number.isInteger(firsts[0]?.id) && mk.json?.first_topic?.id === firsts[0].id,
        mk.text.slice(0, 200));
    for (const [what, extra] of [['a blank first topic', { first_topic: '  ' }], ['a first topic that is not text', { first_topic: 4 }],
        ['a first topic on a note', { first_topic: 'x', is_note: true }]]) {
        const n2 = nodeCount();
        const r = await call('POST', '/api/nodes', { project_id: c3, parent_id: null, title: 'Half a phase', ...extra });
        ok(`${what} is refused (400) and writes nothing`, r.status === 400 && nodeCount() === n2, `${r.status} ${r.text.slice(0, 160)}`);
    }

    // ========================================================================
    console.log('\n--- 4. deleting the last topic of a phase ---');
    const c4 = project('Deletes');
    node(c4, null, 'First phase');
    const lastPhase = node(c4, null, 'Phase with one topic');
    node(c4, null, 'Third phase');
    const only = node(c4, lastPhase, 'The only topic');
    card(only);
    const lastPos = rowOf(lastPhase).position;
    const eff = await call('GET', `/api/nodes/${only}/delete-effect`);
    ok('delete-effect says the phase goes too', eff.status === 200 && eff.json?.removes?.id === lastPhase
        && eff.json?.removes?.title === 'Phase with one topic', `${eff.status} ${eff.text.slice(0, 160)}`);
    const del = await call('DELETE', `/api/nodes/${only}`);
    ok('deleting the phase\'s last topic deletes the phase with it',
        del.status === 200 && !isLive(only) && !isLive(lastPhase) && del.json?.removed?.id === lastPhase,
        `${del.status} ${del.text.slice(0, 160)}`);
    const listed = (await deletedList()).filter(i => i.table === 'nodes' && (i.id === lastPhase || i.id === only));
    ok('Recently deleted lists it as one entry: the phase', listed.length === 1 && listed[0].id === lastPhase, JSON.stringify(listed));
    const back = await call('POST', `/api/deleted/nodes/${lastPhase}/restore`);
    const pRow = rowOf(lastPhase);
    ok('restoring it brings back the phase with its id, place and name, and the topic with its card',
        back.status === 200 && isLive(lastPhase) && pRow.position === lastPos && pRow.title === 'Phase with one topic'
            && isLive(only) && rowOf(only).parent_id === lastPhase && cardsOn(only) === 1,
        `${back.status} ${back.text.slice(0, 160)}`);

    // A phase with something of its own stays: it is then a topic of its own.
    const OWN = [
        ['its own cards', (p) => card(p)],
        ['material (a note)', (p) => node(c4, p, 'Phase notes', { note: 1 })],
        ['a saved link', (p) => link(p)],
        ['an overview a reading long', (p) => db.prepare('UPDATE nodes SET description = ? WHERE id = ?').run('A long overview. '.repeat(100), p)],
        ['the learner\'s own notes', (p) => db.prepare("UPDATE nodes SET notes = 'Remember the units' WHERE id = ?").run(p)],
        ['an attached file', (p) => ins("INSERT INTO documents (node_id, project_id, title, content) VALUES (?, ?, 'a file', 'text')", p, c4)],
        ['a question bank', (p) => quiz(p)],
    ];
    for (const [what, add] of OWN) {
        const p = node(c4, null, `Phase with ${what}`);
        add(p);
        const t = node(c4, p, 'Its one topic');
        const e = await call('GET', `/api/nodes/${t}/delete-effect`);
        const d = await call('DELETE', `/api/nodes/${t}`);
        ok(`a phase with ${what} stays when its last topic is deleted`,
            e.status === 200 && e.json?.removes == null && d.status === 200 && !isLive(t) && isLive(p) && d.json?.removed == null,
            `${e.status} ${e.text.slice(0, 100)} / ${d.status} ${d.text.slice(0, 100)}`);
    }
    // A short summary (here 403 characters) is not material: the phase still goes.
    const summed = node(c4, null, 'Phase with a short summary');
    db.prepare('UPDATE nodes SET description = ? WHERE id = ?').run('Waves on strings and in pipes. '.repeat(13), summed);
    const summedT = node(c4, summed, 'Its one topic');
    const sd = await call('DELETE', `/api/nodes/${summedT}`);
    ok('a phase with only a short summary goes with its last topic', sd.status === 200 && !isLive(summed) && sd.json?.removed?.id === summed,
        `${sd.status} ${sd.text.slice(0, 160)}`);
    const pc = db.prepare("SELECT id FROM nodes WHERE title = 'Phase with its own cards'").pluck().get();
    ok('...and its cards stay live (control)', cardsOn(pc) === 1);

    const two = node(c4, null, 'Phase with two topics');
    const twoA = node(c4, two, 'One');
    node(c4, two, 'Two');
    const d2 = await call('DELETE', `/api/nodes/${twoA}`);
    ok('a phase with another topic left stays (control)', d2.status === 200 && isLive(two) && d2.json?.removed == null, d2.text.slice(0, 160));

    // A chain: a phase whose one section holds one topic.
    const chainP = node(c4, null, 'Chain phase');
    const chainS = node(c4, chainP, 'Chain section');
    const chainT = node(c4, chainS, 'Chain topic');
    const dc = await call('DELETE', `/api/nodes/${chainT}`);
    ok('a phase and section that held only that topic go as one',
        dc.status === 200 && dc.json?.removed?.id === chainP && !isLive(chainP) && !isLive(chainS) && !isLive(chainT),
        dc.text.slice(0, 160));
    const rc = await call('POST', `/api/deleted/nodes/${chainP}/restore`);
    ok('...and come back as one', rc.status === 200 && isLive(chainP) && isLive(chainS) && isLive(chainT)
        && rowOf(chainS).parent_id === chainP && rowOf(chainT).parent_id === chainS);

    // Deleting a phase itself, or a note, takes nothing more than before.
    const keepP = node(c4, null, 'Keeps its topic');
    const keepT = node(c4, keepP, 'Kept topic');
    const keepN = node(c4, keepT, 'A note on it', { note: 1 });
    const dn = await call('DELETE', `/api/nodes/${keepN}`);
    ok('deleting a note takes no topic or phase with it (control)', dn.status === 200 && isLive(keepT) && isLive(keepP), dn.text.slice(0, 160));

    // ========================================================================
    console.log('\n--- 5. moving the last topic out of a phase ---');
    const c5 = project('Moves');
    const home = node(c5, null, 'Home phase');
    node(c5, home, 'A topic at home');
    const doors = [
        ['/move', (t) => call('PUT', `/api/nodes/${t}/move`, { parent_id: home, position: 0 })],
        ['/reorder', (t) => call('PUT', '/api/nodes/reorder', { nodeIds: [...childrenOf(home).map(r => r.id), t], parentId: home })],
        ['PUT /:id', (t) => call('PUT', `/api/nodes/${t}`, { parent_id: home })],
    ];
    const undoCases = [];
    for (const [door, go] of doors) {
        const p = node(c5, null, `Phase left by ${door}`);
        // The row before it at the top level: it comes back right after that one.
        const tops = topRows(c5).map(r => r.id);
        const prev = tops[tops.indexOf(p) - 1];
        const t = node(c5, p, `Topic moved by ${door}`);
        const r = await go(t);
        ok(`${door}: moving the phase's last topic out removes the phase`,
            r.status === 200 && rowOf(t).parent_id === home && !isLive(p),
            `${r.status} ${r.text.slice(0, 160)}`);
        // The only way a caller learns which row to offer Undo for: /move
        // answers the course's rows without it, the others name it.
        ok(`${door}: the answer tells which phase went`,
            door === '/move'
                ? Array.isArray(r.json) && r.json.length > 0 && !r.json.some(x => x.id === p)
                : Array.isArray(r.json?.removed) && r.json.removed.some(x => x.id === p),
            r.text.slice(0, 160));
        ok(`${door}: the removed phase is not offered in Recently deleted`,
            !isLive(p) && !(await deletedList()).some(i => i.table === 'nodes' && i.id === p));
        // Undo, as the toast offers it right after the move.
        const un = await call('POST', `/api/nodes/${t}/undo-move`, { parent_id: p, position: 0, restore: p, from: home });
        const after = topRows(c5).map(r => r.id);
        ok(`${door}: undo-move brings the phase back with its id, place and name, and the topic into it`,
            un.status === 200 && isLive(p) && after[after.indexOf(p) - 1] === prev && rowOf(p).title === `Phase left by ${door}`
                && rowOf(t).parent_id === p,
            `${un.status} ${un.text.slice(0, 160)}`);
        undoCases.push({ door, p, t });
    }
    const { p: up, t: ut } = undoCases[0];
    // The topic is still in `up`, so `from: up` holds and only the live phase
    // can refuse.
    const again = await call('POST', `/api/nodes/${ut}/undo-move`, { parent_id: up, position: 0, restore: up, from: up });
    ok('undo-move of a phase that is live again is refused (409)',
        again.status === 409 && again.json?.code === 'not_undoable' && isLive(up) && rowOf(ut).parent_id === up,
        `${again.status} ${again.text.slice(0, 160)}`);
    // A phase another topic's move removed is not this topic's to bring back,
    // though it stands where that topic's own Undo would ask.
    const otherP = node(c5, null, 'Removed by another move');
    const otherT = node(c5, otherP, 'The topic that left it');
    await call('PUT', `/api/nodes/${otherT}/move`, { parent_id: home, position: 0 });
    const stranger = node(c5, home, 'A topic that never was in it');
    const foreign = await call('POST', `/api/nodes/${stranger}/undo-move`, { parent_id: otherP, position: 0, restore: otherP, from: home });
    ok('undo-move never brings back a phase another move removed (409)',
        !isLive(otherP) && foreign.status === 409 && foreign.json?.code === 'not_undoable' && rowOf(stranger).parent_id === home,
        `${foreign.status} ${foreign.text.slice(0, 160)}`);
    const own = await call('POST', `/api/nodes/${otherT}/undo-move`, { parent_id: otherP, position: 0, restore: otherP, from: home });
    ok('the move that removed it can still undo it (control)', own.status === 200 && isLive(otherP) && rowOf(otherT).parent_id === otherP,
        `${own.status} ${own.text.slice(0, 160)}`);
    const learnerDeleted = node(c5, null, 'Deleted by the learner');
    await call('DELETE', `/api/nodes/${learnerDeleted}`);
    const notApp = await call('POST', `/api/nodes/${ut}/undo-move`, { parent_id: learnerDeleted, restore: learnerDeleted, from: up });
    ok('undo-move never restores a row the learner deleted (409)', notApp.status === 409 && !isLive(learnerDeleted),
        `${notApp.status} ${notApp.text.slice(0, 160)}`);
    // Stale: the topic moved on after the move that removed its phase. Taking
    // it back now would empty the phase it is in.
    const staleP = node(c5, null, 'Phase for a stale undo');
    const staleT = node(c5, staleP, 'Moves twice');
    await call('PUT', `/api/nodes/${staleT}/move`, { parent_id: home });
    const lone = node(c5, null, 'Lone phase');
    node(c5, lone, 'Was alone');
    await call('PUT', `/api/nodes/${staleT}/move`, { parent_id: lone });
    const stale = await call('POST', `/api/nodes/${staleT}/undo-move`, { parent_id: staleP, position: 0, restore: staleP, from: home });
    ok('undo-move after the topic moved on is refused (409) and brings nothing back',
        stale.status === 409 && !isLive(staleP) && rowOf(staleT).parent_id === lone, `${stale.status} ${stale.text.slice(0, 160)}`);
    // The topic goes only into what the undo brings back.
    const wrongP = node(c5, null, 'Phase for a wrong parent');
    const wrongT = node(c5, wrongP, 'Goes home');
    await call('PUT', `/api/nodes/${wrongT}/move`, { parent_id: home });
    const wrongParent = await call('POST', `/api/nodes/${wrongT}/undo-move`, { parent_id: lone, restore: wrongP, from: home });
    ok('undo-move into a row outside the one it brings back is refused (409) and brings nothing back',
        wrongParent.status === 409 && !isLive(wrongP) && rowOf(wrongT).parent_id === home,
        `${wrongParent.status} ${wrongParent.text.slice(0, 160)}`);

    // Back between the same neighbours, though they were numbered again
    // after it went and the one after it is older (lower id).
    const c6 = project('Undo place');
    const pA = node(c6, null, 'A');
    const pC = node(c6, null, 'C');
    const pP = node(c6, null, 'P');
    await call('PUT', '/api/nodes/reorder', { nodeIds: [pA, pP, pC], parentId: null });
    node(c6, pA, 'A topic');
    const tP = node(c6, pP, 'P topic');
    await call('PUT', `/api/nodes/${tP}/move`, { parent_id: pA });
    await call('PUT', '/api/nodes/reorder', { nodeIds: [pA, pC], parentId: null });
    const ub = await call('POST', `/api/nodes/${tP}/undo-move`, { parent_id: pP, position: 0, restore: pP, from: pA });
    ok('undo-move puts the phase back between the same neighbours, after they were numbered again',
        ub.status === 200 && topRows(c6).map(r => r.title).join() === 'A,P,C', `${ub.status} ${JSON.stringify(topRows(c6))}`);

    // Moves that leave the phase holding something.
    const stay = node(c5, null, 'Stays');
    const s1 = node(c5, stay, 'First');
    node(c5, stay, 'Second');
    const within = await call('PUT', `/api/nodes/${s1}/move`, { parent_id: stay, position: 1 });
    ok('moving within a phase removes nothing (control)', within.status === 200 && isLive(stay), within.text.slice(0, 160));
    // Up out of a section into its own phase: the section empties and goes,
    // the phase the topic lands in stays.
    const lineP = node(c5, null, 'Line phase');
    const lineS = node(c5, lineP, 'Line section');
    const lineT = node(c5, lineS, 'Line topic');
    const upMove = await call('PUT', `/api/nodes/${lineT}/move`, { parent_id: lineP });
    ok('moving a topic up into its own phase removes the emptied section, never the phase',
        upMove.status === 200 && isLive(lineP) && !isLive(lineS) && rowOf(lineT).parent_id === lineP,
        `${upMove.status} ${upMove.text.slice(0, 160)}`);
    // A note leaving its topic: the topic was never a phase, so it stays.
    const noteDoors = [
        ['/move', (n, to) => call('PUT', `/api/nodes/${n}/move`, { parent_id: to })],
        ['/reorder', (n, to) => call('PUT', '/api/nodes/reorder', { nodeIds: [n], parentId: to })],
        ['PUT /:id', (n, to) => call('PUT', `/api/nodes/${n}`, { parent_id: to })],
    ];
    for (const [door, go] of noteDoors) {
        const holder = node(c5, home, `Topic whose note leaves by ${door}`);
        const n = node(c5, holder, `Its note, moved by ${door}`, { note: 1 });
        const to = node(c5, home, `Topic the note goes to by ${door}`);
        const r = await go(n, to);
        ok(`${door}: moving a topic's only note away keeps the topic (control)`, r.status === 200 && rowOf(n).parent_id === to && isLive(holder),
            `${r.status} ${r.text.slice(0, 160)}`);
    }
    // The edit door can change a row's kind as it moves: what it was when it
    // left decides. A note that leaves as a topic empties nothing...
    const kindHolder = node(c5, home, 'Topic whose note leaves as a topic');
    const kindNote = node(c5, kindHolder, 'Its note, now a topic', { note: 1 });
    const asTopic = await call('PUT', `/api/nodes/${kindNote}`, { is_note: 0, parent_id: home });
    ok('PUT /:id: a topic\'s only note that leaves as a topic keeps the topic',
        asTopic.status === 200 && rowOf(kindNote).parent_id === home && rowOf(kindNote).is_note === 0 && isLive(kindHolder),
        `${asTopic.status} ${asTopic.text.slice(0, 160)}`);
    // ...and a phase's last topic that leaves as a note empties the phase.
    const kindPhase = node(c5, null, 'Phase whose topic leaves as a note');
    const kindTopic = node(c5, kindPhase, 'Its topic, now a note');
    const kindTo = node(c5, home, 'Topic the note lands under');
    const asNote = await call('PUT', `/api/nodes/${kindTopic}`, { is_note: 1, parent_id: kindTo });
    ok('PUT /:id: a phase\'s last topic that leaves as a note removes the emptied phase',
        asNote.status === 200 && rowOf(kindTopic).parent_id === kindTo && rowOf(kindTopic).is_note === 1 && !isLive(kindPhase),
        `${asNote.status} ${asNote.text.slice(0, 160)}`);
    const ownCards = node(c5, null, 'Phase with cards, left');
    card(ownCards);
    const oc = node(c5, ownCards, 'Leaves it');
    const ocMove = await call('PUT', `/api/nodes/${oc}/move`, { parent_id: home });
    ok('moving the last topic out of a phase with its own cards keeps the phase (control)', ocMove.status === 200 && isLive(ownCards),
        ocMove.text.slice(0, 160));
} finally {
    server.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
