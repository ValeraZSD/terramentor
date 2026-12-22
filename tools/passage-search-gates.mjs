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
import { DOCUMENTS, HELD_OUT_DOCUMENTS, HELD_OUT_QUESTIONS, QUESTIONS } from './fixtures/passage-search.mjs';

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
for (const q of [undefined, null, '', '   ', 42]) ok(`${JSON.stringify(q)} is no error`, Array.isArray(await searchDocuments(q)));
ok('a German article is a word of an English question', questionWords('What started the war?').some(w => w.text === 'war'));

console.log('\nthe open course first, and its weak match gives way');
{
    const course = (name) => db.prepare('INSERT INTO projects (name, position) VALUES (?, 0)').run(name).lastInsertRowid;
    const [a, b] = [course('Course A'), course('Course B')];
    addDocument('A.pdf', [['a-tide', 'Tides rise and fall twice a day because the Moon pulls the ocean toward it.']], { projectId: a });
    addDocument('B.pdf', [['b-tide', 'Spring tides happen at new and full moon, when the Sun and the Moon pull in line; neap tides happen at the quarters.']], { projectId: b });
    ok('a question the course answers stays in it', String(await found('Why do tides rise twice a day?', null, a)) === 'a-tide');
    ok('a question only another file answers finds nothing in the course', (await found('When do neap tides happen compared with spring tides?', null, a)).length === 0);
    ok('...and finds that file in the library', (await found('When do neap tides happen compared with spring tides?'))[0] === 'b-tide');
    db.prepare("UPDATE projects SET deleted_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(b);
    const after = await found('When do neap tides happen compared with spring tides?');
    ok("a deleted course's file is never handed over", !after.includes('b-tide'), after);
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
}

console.log(`\n${pass} passed, ${fail} failed`);
db.close();
rmSync(scratch, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
