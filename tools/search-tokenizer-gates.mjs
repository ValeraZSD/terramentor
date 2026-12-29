// tools/search-tokenizer-gates.mjs — search must find content in the script it
// is written in.
//
// `extractWords` allowlisted `a-z0-9`, Latin-1 Supplement/Extended-A and CJK
// ideographs. Everything else was replaced with a space BEFORE the length
// filter, so a query in any other script tokenised to nothing and `searchAll`
// returned an empty result for every table. The two that matter here are the
// two the library actually holds:
//
//   * **Cyrillic** — a Russian course ("Нидерландский язык: с нуля до C1") could
//     not be found by any word in its own language.
//   * **Kana** — hiragana (぀-ゟ) and katakana (゠-ヿ) are NOT
//     inside 一-鿿, so a Japanese deck was searchable by kanji and not
//     by the reading, which is how most of it is written.
//
// Neither failed loudly: search returned "nothing found", which is what it also
// says when there is genuinely nothing.
//
// The second half is the library search itself (`searchAll`, the top bar's
// search) on a small scratch library: what it finds and in which order, by the
// fixture's own titles, and that it follows every write. The search keeps the
// library's text between searches (it was read out of SQLite and lowered for
// every search, ~300 ms a search on a 5,000-topic library); a write through
// the app's connection, a write by another connection, a rename, a delete and
// a new link must each show in the next search, and searches with no write
// between them must read the library once (`searchCorpusBuilds`). Red on the
// code before the kept text (15 Dec 2026): the reading count does not exist.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// server/search.js opens the library on import: a scratch one, so this suite
// never creates the repo's default database while other suites run.
const dbScratch = mkdtempSync(join(tmpdir(), 'search-tokenizer-db-'));
process.env.DB_PATH = join(dbScratch, 'test.db');
process.env.VAULT_ROOT = join(dbScratch, 'vault');
process.on('exit', () => { try { rmSync(dbScratch, { recursive: true, force: true }); } catch { /* Windows holds the open database */ } });
const search = await import('../server/search.js');
const { extractWords, searchAll } = search;
const { default: db } = await import('../server/database.js');

let failures = 0;
let passed = 0;
const check = (label, actual, expected) => {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    const ok = a === e;
    if (ok) passed++; else failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok ? '' : ` — got ${a}, want ${e}`}`);
};

// --- the scripts the library contains --------------------------------------
check('Cyrillic survives', extractWords('предлог'), ['предлог']);
check('Cyrillic, mixed case', extractWords('Теория и примеры'),
    ['теория', 'примеры']);          // "и" is one letter, below MIN_QUERY_LENGTH
check('Cyrillic beside Latin', extractWords('предлог artikel'),
    ['предлог', 'artikel']);
check('hiragana survives', extractWords('ひらがな'), ['ひらがな']);
check('katakana survives', extractWords('カタカナ'), ['カタカナ']);
check('kanji still survives', extractWords('日本語'), ['日本語']);
check('Greek survives', extractWords('γλώσσα'), ['γλώσσα']);

// --- what must NOT change ---------------------------------------------------
check('plain Latin unchanged', extractWords('the article'), ['the', 'article']);
check('Dutch diacritics unchanged', extractWords('één café'), ['één', 'café']);
check('digits kept', extractWords('lesson 12'), ['lesson', '12']);
check('punctuation still splits', extractWords('de/het, man!'), ['de', 'het', 'man']);
check('single letters still dropped', extractWords('a b cd'), ['cd']);
check('empty query stays empty', extractWords('   '), []);
check('punctuation-only stays empty', extractWords('!!! ???'), []);

// --- the library search -----------------------------------------------------
// A topic's text is long, as a taught topic's is: a word in it is found by
// `contains`, and a misspelt word must not reach it by trigram similarity.
const filler = (seed) => Array.from({ length: 60 }, (_, i) => `${seed} paragraph ${i} explains one more idea with ordinary words`).join('. ');
const physics = db.prepare("INSERT INTO projects (name, position) VALUES ('Physics course', 0)").run().lastInsertRowid;
const biology = db.prepare("INSERT INTO projects (name, position) VALUES ('Biology course', 1)").run().lastInsertRowid;
const addNode = db.prepare('INSERT INTO nodes (project_id, title, description, notes, is_note, position) VALUES (?, ?, ?, ?, ?, 0)');
const node = (project, title, description = null, notes = null, isNote = 0) => addNode.run(project, title, description, notes, isNote).lastInsertRowid;
const energy = node(physics, 'Energy and work', `${filler('Mechanics')}. Kinetic energy is half the mass times the speed squared.`);
node(physics, 'Momentum', `${filler('Collisions')}. Energy is conserved only in an elastic collision.`);
const leaf = node(biology, 'Photosynthesis', filler('Plants'), 'my own mnemonic: zebrafinch');
node(biology, 'Нидерландский язык', 'Курс с нуля');
node(physics, 'Energy in a note', null, null, 1);
const addResource = db.prepare('INSERT INTO resources (node_id, title, url, type) VALUES (?, ?, ?, ?)');
const link = addResource.run(energy, 'Work and power explained', 'https://example.org/joule-lesson', 'article').lastInsertRowid;

const titles = (res, kind = 'nodes') => res[kind].map(r => r.title);
check('a misspelt word finds the short title (trigram)', titles(searchAll('enrgy')), ['Energy and work']);
check('a title match ranks above a match in a topic\'s text', titles(searchAll('energy')), ['Energy and work', 'Momentum']);
const kinetic = searchAll('kinetic').nodes;
check('a word only in the long text is found there', kinetic.map(r => [r.title, r.matchField]), [['Energy and work', 'description']]);
check('… its snippet shows the word it was found by', /kinetic/i.test(kinetic[0]?.snippet ?? ''), true);
{
    // The word at the line's end is longer than the usual step back from it.
    const waves = node(biology, 'Brain waves', `${'context '.repeat(20)}alphawave ${'sample '.repeat(8)}electroencephalographically recorded signals.`);
    const line = searchAll('alphawave').nodes.find(r => r.nodeId === Number(waves))?.snippet ?? '';
    check('… and ends at a whole word, a long one too', [/alphawave/.test(line), /sample…$/.test(line)], [true, true]);
    node(biology, 'Painters', `We start here. ${'context '.repeat(30)}Then the art history of Rome.`);
    check('… and shows the words together, not a piece of another word', /art history of Rome/.test(searchAll('art history').nodes[0]?.snippet), true);
}
check('a word only in the notes is found by the app', titles(searchAll('zebrafinch')), ['Photosynthesis']);
check('… and not by a reader without the notes', titles(searchAll('zebrafinch', { notes: false })), []);
check('a word in Cyrillic finds its topic', titles(searchAll('язык')), ['Нидерландский язык']);
check('a note is never a result', titles(searchAll('note')), []);
check('a search in one course stays in it', titles(searchAll('energy', { projectId: biology })), []);
{
    const course = name => Number(db.prepare('INSERT INTO projects (name) VALUES (?)').run(name).lastInsertRowid);
    const topic = (p, title) => Number(db.prepare('INSERT INTO nodes (project_id, title) VALUES (?, ?)').run(p, title).lastInsertRowid);
    const file = (p, node, title, content, status) => {
        const id = Number(db.prepare('INSERT INTO documents (project_id, node_id, title, content, file_type, status) VALUES (?, ?, ?, ?, ?, ?)').run(p, node, title, content, 'txt', status).lastInsertRowid);
        for (let i = 0; i < (status === 'ready' ? 12 : 0); i++) db.prepare('INSERT INTO document_chunks (document_id, chunk_index, content) VALUES (?, ?, ?)').run(id, i, content);
        return id;
    };
    const small = course('Small'), big = course('Big');
    for (const t of ['diet', 'habitat', 'smile', 'young']) topic(small, `Quokka ${t}`);
    for (let i = 0; i < 9; i++) topic(big, `Quokka ${i}`);
    const places = near => searchAll('quokka', { near, limit: 6 }).nodes.map(r => (r.projectId === near ? 'here' : 'other')).join(' ');
    check('the open course comes first, the rest fills what it leaves', places(small), 'here here here here other other other');
    check('… and a big open course keeps its full list without pushing the others out', places(big), 'here here here here here here other other other');
    const near = searchAll('quoka', { near: small }).nodes[0];
    check('a misspelt word\'s result says it is a near-miss', [near?.title, near?.fuzzy], ['Quokka diet', true]);
    db.prepare('UPDATE nodes SET notes = ? WHERE id = ?').run('seen: quoll', topic(small, 'Quol'));
    check('… and one whose notes hold the word as typed does not', searchAll('quoll', { near: small }).nodes.map(r => [r.title, !!r.fuzzy])[0], ['Quol', false]);
    db.prepare('UPDATE nodes SET notes = ? WHERE id = ?').run('a quoll at dusk', topic(small, 'Night walk'));
    for (let i = 0; i < 12; i++) topic(big, `Quol ${i}`);
    check('… nor is it left out for a longer list of near-misses', titles(searchAll('quoll', { limit: 10 })).includes('Night walk'), true);
    // One long file has a piece for every place; the short one is still found.
    const long = file(big, null, 'Reader', 'wombat habits', 'ready'), short = file(null, topic(small, 'Burrows'), 'Wombat sheet', 'nothing else', 'ready');
    file(big, null, 'Wombat scan', '', 'failed');
    const found = searchAll('wombat', { limit: 3 }).documents;
    check('a file is found by its name and by its text, once, and never one that failed', found.map(d => d.documentId), [short, long]);
    check('… in its topic\'s course when it hangs on a topic', found[0]?.projectId, small);
}
check('a link is found by its title', titles(searchAll('power'), 'resources'), ['Work and power explained']);
check('… and by its address', titles(searchAll('joule'), 'resources'), ['Work and power explained']);

// --- the next search sees every write ----------------------------------------
const builds = () => (typeof search.searchCorpusBuilds === 'function' ? search.searchCorpusBuilds() : NaN);
searchAll('energy');
let before = builds();
searchAll('photosynthesis');
searchAll('momentum', { projectId: physics });
check('searches with no write between them read the library once', builds() - before, 0);

db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Chlorophyll and light', leaf);
before = builds();
check('a renamed topic is found by its new title', titles(searchAll('chlorophyll')), ['Chlorophyll and light']);
check('… and no longer by its old one', titles(searchAll('photosynthesis')), []);
check('… after reading the library again, once', builds() - before, 1);

db.prepare('UPDATE resources SET deleted_at = ? WHERE id = ?').run(new Date().toISOString(), link);
check('a deleted link is gone from the next search', titles(searchAll('power'), 'resources'), []);
addResource.run(leaf, 'Light reactions video', 'https://example.org/thylakoid', 'video');
check('a new link is in the next search', titles(searchAll('thylakoid'), 'resources'), ['Light reactions video']);

// A search inside a transaction that is then rolled back: a rollback moves
// neither the write count nor data_version, so what it read must not be kept.
searchAll('light');
db.exec('BEGIN');
db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Zeta rolled back', leaf);
check('a search inside a transaction sees its write', titles(searchAll('zeta')), ['Zeta rolled back']);
db.exec('ROLLBACK');
check('… and after a rollback the write is gone from the next search', titles(searchAll('zeta')), []);
check('… and the topic is found by its title again', titles(searchAll('chlorophyll')), ['Chlorophyll and light']);

// Another connection: a tool, a second server process, the MCP server.
const Database = (await import('better-sqlite3')).default;
const other = new Database(process.env.DB_PATH);
const added = other.prepare('INSERT INTO nodes (project_id, title, position) VALUES (?, ?, 0)').run(biology, 'Mitochondria').lastInsertRowid;
check('a topic another connection wrote is found', titles(searchAll('mitochondria')), ['Mitochondria']);
other.prepare('UPDATE nodes SET deleted_at = ? WHERE id = ?').run(new Date().toISOString(), added);
check('… and gone once that connection deletes it', titles(searchAll('mitochondria')), []);
other.close();

// `tools/run-gates.mjs` reads the assertion count out of this line with
// /(\d+)\s+(?:passed|\w*\s?assertions)/i — without it the suite is reported
// with "?" assertions and counted as a failure however it exited.
console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
