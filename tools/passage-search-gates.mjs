#!/usr/bin/env node
/**
 * tools/passage-search-gates.mjs: the assistant finds what is in the learner's files.
 *
 * Run:  node tools/passage-search-gates.mjs [--table]
 *
 * A question typed the way people type ("Why doesn't a plant cell burst?") used
 * to reach FTS5 as it stood: `?`, `'`, `-`, `"` and a bare AND are syntax there,
 * and the words that were left all had to match. No question in
 * tools/fixtures/passage-search.mjs found its passage. Each one names the right
 * passage by hand, in twelve languages, three of them written without spaces. `--table` prints the hit table by language.
 *
 * Keyword search only: a scratch library, no embedding model, no network.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DOCUMENTS, HELD_OUT_DOCUMENTS, HELD_OUT_QUESTIONS, QUESTIONS, WORDING_DOCUMENTS, WORDING_QUESTIONS } from './fixtures/passage-search.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'passage-search-gates-'));
process.env.DB_PATH = join(scratch, 'gate.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
mkdirSync(process.env.VAULT_ROOT, { recursive: true });

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? `: ${String(extra).slice(0, 600)}` : ''}`); }
};

const db = (await import('../server/database.js')).default;
const { searchDocuments } = await import('../server/ai.js');
const { questionWords } = await import('../server/passageSearch.js');

const keyOf = new Map();
const addDocument = (title, passages, { projectId = null, nodeId = null } = {}) => {
    const id = db.prepare("INSERT INTO documents (title, content, status, project_id, node_id) VALUES (?, ?, 'ready', ?, ?)")
        .run(title, passages.map(p => p[1]).join('\n\n'), projectId, nodeId).lastInsertRowid;
    passages.forEach(([key, text], i) => {
        db.prepare('INSERT INTO document_chunks (document_id, content, chunk_index) VALUES (?, ?, ?)').run(id, text, i);
        keyOf.set(text, key);
    });
    return id;
};
for (const [title, passages] of Object.entries({ ...DOCUMENTS, ...HELD_OUT_DOCUMENTS })) addDocument(title, passages);
const found = async (q, nodeId = null, projectId = null) => (await searchDocuments(q, nodeId, projectId, 3)).map(r => keyOf.get(r.content));

console.log('\nthe right passage is among the first three');
const rows = new Map();
const lost = [], noise = [];
let asked = 0, hits = 0;
for (const [q, right, lang] of [...QUESTIONS, ...HELD_OUT_QUESTIONS]) {
    const got = await found(q);
    if (!right) { if (got.length) noise.push(`${q} -> ${got}`); continue; }
    const row = rows.get(lang) || { n: 0, first: 0, three: 0 };
    rows.set(lang, row);
    asked++; row.n++;
    if (got[0] === right) row.first++;
    if (got.includes(right)) { hits++; row.three++; } else lost.push(`${q} -> ${got.join(', ') || 'nothing'}`);
}
if (process.argv.includes('--table')) for (const [lang, r] of rows) console.log(`  ${lang}  first ${r.first}/${r.n}  top three ${r.three}/${r.n}`);
ok(`at least 95% of the questions find their passage (${hits} of ${asked})`, hits / asked >= 0.95, lost.join(' | '));
ok('every language finds at least two thirds of its questions', [...rows.values()].every(r => r.three / r.n >= 0.66), JSON.stringify([...rows]));
ok('a question no document answers is handed nothing', noise.length === 0, noise.join(' | '));

console.log('\nnothing typed is read as query syntax');
for (const q of ['"', "'", '?', 'AND', 'NEAR(', 'osmosis AND', 'NEAR(osmosis membrane)', 'content:osmosis', '^osmosis*', '-osmosis', 'osmosis"', '{osmosis}', 'osmosis\0', '%', '_']) {
    let got = null;
    try { got = await found(q); } catch (e) { got = e; }
    const wants = q.includes('osmosis') ? 'en-osmosis' : null;
    ok(`${JSON.stringify(q)} ${wants ? 'finds the passage' : 'finds nothing'}`, Array.isArray(got) && (wants ? got[0] === wants : got.length === 0), got);
}
ok('a name in capitals is no filler word', questionWords('What does the IT department do?').some(w => w.text === 'it') && !questionWords('What does it do?').length);
ok('a function\'s name is no filler word of a language nobody wrote in', questionWords('ord()').some(w => w.text === 'ord'));
ok('an accent typed apart is the same word', questionWords('Wie heißt der Zöllner?'.normalize('NFD')).some(w => w.text === 'zöllner'));
ok('a word said before the question and in it belongs to the question', questionWords('I read about osmosis. What does osmosis do?').find(w => w.text === 'osmosis')?.asks === true);
ok('with no question mark the last sentence asks, words said before included',
    questionWords('Water moves by osmosis. Our canteen served pizza. Tell me about osmosis and water.').filter(w => w.asks).map(w => w.text).join() === 'water,osmosis');
ok('a full-width question mark asks', questionWords('\u6E17\u900F\uFF1F')[0]?.asks === true);
for (const q of [undefined, null, '', '   ', 42]) ok(`${JSON.stringify(q)} is no error`, Array.isArray(await searchDocuments(q)));
ok('a German article is a word of an English question', questionWords('What started the war?').some(w => w.text === 'war'));

console.log('\nof two passages holding the question\'s words, which comes first');
{
    const p = db.prepare("INSERT INTO projects (name, position) VALUES ('Order of passages', 0)").run().lastInsertRowid;
    addDocument('Order.md', [
        ['apart', 'A zeppelin needs a hangar.'],
        ['together', 'Visitors see the zeppelin hangar in the morning, long before the brakes, the ropes and the engines are inspected.'],
        ['ending', 'Capybaralike.'],
        ['itself', 'A marmoset sleeps while other small creatures wander.'],
        ['itself too', 'Every marmoset that was counted in the reserve had been seen there in an earlier year.'],
        ['once', 'A quokka is a small animal that lives on an island with trees, grass, sand, rocks, birds and a lighthouse.'],
        ['often', 'Quokka food, quokka sleep, quokka young: the quokka.'],
    ], { projectId: p });
    const first = async (q) => (await found(q, null, p))[0];
    ok('the one that says them side by side', await first('What is a zeppelin hangar?') === 'together', await found('What is a zeppelin hangar?', null, p));
    ok('the one with the word itself, before one with only the beginning of a rarer word', await first('Is a marmoset a capybara?') === 'itself', await found('Is a marmoset a capybara?', null, p));
    ok('the one that says the word more', await first('What is a quokka?') === 'often', await found('What is a quokka?', null, p));
}

console.log('\nthe open course first, and its weak match gives way');
{
    const course = (name) => db.prepare('INSERT INTO projects (name, position) VALUES (?, 0)').run(name).lastInsertRowid;
    const [a, b] = [course('Course A'), course('Course B')];
    addDocument('A.pdf', [['a-tide', 'Tides rise and fall twice a day because the Moon pulls the ocean toward it.']], { projectId: a });
    addDocument('B.pdf', [['b-tide', 'Spring tides happen at new and full moon, when the Sun and the Moon pull in line; neap tides happen at the quarters.']], { projectId: b });
    ok('a question the course answers stays in it', String(await found('Why do tides rise twice a day?', null, a)) === 'a-tide');
    ok('a question only another file answers finds nothing in the course', (await found('When do neap tides happen compared with spring tides?', null, a)).length === 0);
    ok('...and finds that file in the library', (await found('When do neap tides happen compared with spring tides?'))[0] === 'b-tide');
    addDocument('Weak.pdf', [['a-weak', 'A harpsichord maker cuts each plectrum by hand.']], { projectId: a });
    addDocument('Strong.pdf', [['b-strong', 'Harpsichord strings are plucked by a plectrum set in a jack.']], { projectId: b });
    const strong = 'harpsichord plucked plectrum jack';
    ok('a passage holding under half of the best one is left out', String(await found(strong)) === 'b-strong');
    ok('no topic and no course sent as "" or 0 is the whole library', (await found(strong, '', 0))[0] === 'b-strong');
    {
        const { buildSourceContext } = await import('../server/chatTurn.js');
        const topic = db.prepare("INSERT INTO nodes (project_id, title, position) VALUES (?, 'Tides', 0)").run(a).lastInsertRowid;
        const sources = async (q) => (await buildSourceContext(topic, a, q, { native: true })).items.map(i => keyOf.get(i.content));
        const both = await sources('When do neap tides happen compared with spring tides?');
        ok('with a topic open, the file elsewhere that answers is handed over too', both.includes('b-tide') && both[0] === 'a-tide', both);
        ok('...a turn that names nothing reads the topic', (await sources('Explain this again?'))[0] === 'a-tide');
        addDocument('Contract.pdf', [['b-contract', 'The tenancy may continue for one more time period if the tenant still agrees to follow the rules.']], { projectId: b });
        for (const q of ['I still do not get it', 'continue', 'one more time please', 'I do not follow this part', 'Can you make it simpler?', 'Why is this so hard?']) ok(`..."${q}" reads the topic too`, (await sources(q))[0] === 'a-tide');
        addDocument('Same course.pdf', [['a-charts', 'Sailors go over the charts before leaving harbour, and it is hard to keep a lighthouse going in winter.']], { projectId: a });
        for (const q of ['Can you go over the charts again?', 'Why is this so hard?']) {
            const got = await sources(q);
            ok(`"${q}" keeps the topic beside the course's own match`, got.includes('a-charts') && got.includes('a-tide'), got);
        }
        ok('a passage is handed over once', String(await sources('Why do tides rise twice a day?')) === 'a-tide', await sources('Why do tides rise twice a day?'));
        ok('...and so does a question no file answers', (await sources('Who composed the Goldberg variations?'))[0] === 'a-tide');
    }
    db.prepare("UPDATE projects SET deleted_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(b);
    const after = await found('When do neap tides happen compared with spring tides?');
    ok("a deleted course's file is never handed over", !after.includes('b-tide'), after);
    addDocument('Live.md', [['theremin', 'A theremin is played without being touched.']]);
    addDocument('Deleted.pdf', Array.from({ length: 30 }, (_, i) => [`dead-${i}`, `Theremin lesson number ${i}.`]), { projectId: b });
    ok("...and its words do not make the learner's own word common", String(await found('Does a theremin have an antenna?')) === 'theremin');
}

console.log('\na request in other words, and words the index cuts');
for (const [title, passages] of Object.entries(WORDING_DOCUMENTS)) addDocument(title, passages);
for (const [q, right] of WORDING_QUESTIONS) { const got = await found(q); ok(q, got[0] === right, got.join(', ') || 'nothing'); }

ok('a short Hindi word is not every word with its first letter', String(await found('माँ का दूध क्यों ज़रूरी है?')) === 'hi-mother');
{
    const got = await found('Osmosis, membrane, timetable. And protons?');
    ok('a one-word closing question leaves the rest of the message its passage', got.includes('en-osmosis') && got.includes('en-atp'), got);
}

console.log('\nthe topic earlier in the course that is not proven yet');
{
    const { buildPageContext } = await import('../server/pageContext.js');
    const p = db.prepare("INSERT INTO projects (name, position) VALUES ('Order', 0)").run().lastInsertRowid;
    const node = (title, position, status = 'not_started', parent = null, isNote = 0) => db.prepare(
        'INSERT INTO nodes (project_id, parent_id, title, position, status, is_note) VALUES (?, ?, ?, ?, ?, ?)').run(p, parent, title, position, status, isNote).lastInsertRowid;
    const phase = node('Phase', 0);
    const first = node('Limits', 0, 'not_started', phase);
    const second = node('Slopes', 1, 'completed', phase);
    node('A note', 2, 'not_started', phase, 1);
    const open = node('Derivatives', 3, 'not_started', phase);
    const last = node('Integrals', 4, 'not_started', phase);
    const line = (id) => buildPageContext({ nodeId: id }).text.split('\n').find(l => l.startsWith('Earlier in this course')) || '';
    ok('it is the nearest one not completed, past a completed topic and a note', line(open).includes(`"Limits" (nodeId ${first}, status not_started)`), line(open));
    ok('...said as order, not as a prerequisite', /not proven yet/.test(line(open)) && /not a known prerequisite/.test(line(open)));
    ok('the first topic has none, and a later one is never named', line(first) === '' && !line(open).includes('Integrals'));
    ok('the topic after it names the open one', line(last).includes('"Derivatives"'));
    db.prepare("UPDATE nodes SET status = 'skipped' WHERE id = ?").run(first);
    ok('a skipped topic is not proven', line(second).includes('"Limits"') && line(second).includes('status skipped'), line(second));
    const { updateMasteryFromAttempt } = await import('../server/mastery.js');
    for (let i = 0; i < 4; i++) updateMasteryFromAttempt(open, 5, 5, 'mastery_check');
    ok('a topic its answers prove is passed over, completed or not', line(last).includes('"Limits"'), line(last));
    // A course written phase by phase: a phase with nothing under it yet is no topic.
    const q = db.prepare("INSERT INTO projects (name, position, creation_finished) VALUES ('Being written', 0, 0)").run().lastInsertRowid;
    const row = (title, position, parent) => db.prepare('INSERT INTO nodes (project_id, parent_id, title, position) VALUES (?, ?, ?, ?)').run(q, parent, title, position).lastInsertRowid;
    row('An empty phase', 0, null);
    const topic = row('A topic', 0, row('A section', 0, row('A written phase', 1, null)));
    ok('a phase still waiting for its topics is not named', line(topic) === '', line(topic));
}

console.log(`\n${pass} passed, ${fail} failed`);
db.close();
rmSync(scratch, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
