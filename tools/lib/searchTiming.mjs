// tools/lib/searchTiming.mjs — the library search timed on a big scratch library.
//
//   node tools/lib/searchTiming.mjs        (DB_PATH and VAULT_ROOT must name a scratch library)
//
// Run by tools/perf-budget-gates.mjs in a process of its own, so the search's
// module state (the text it keeps between searches) starts empty. Seeds 30
// courses of 100 topics, each topic with ~1,500 characters of text and one
// link, as a big real library has, then times `searchAll` the way the top bar
// calls it (limit 8, whole library). Prints one JSON line:
//   { warm, afterWrite }  the median ms per search, a write between each search for the second.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

if (!process.env.DB_PATH || !process.env.VAULT_ROOT || existsSync(process.env.DB_PATH)) {
    console.error('searchTiming: set DB_PATH (a file that does not exist yet) and VAULT_ROOT to a scratch library');
    process.exit(2);
}

const root = resolve(import.meta.dirname, '..', '..');
const { default: db } = await import(new URL(`file:///${root.replace(/\\/g, '/')}/server/database.js`).href);
const { searchAll } = await import(new URL(`file:///${root.replace(/\\/g, '/')}/server/search.js`).href);

// Words from a fixed generator, so every run seeds the same library and a
// topic's text has as many distinct trigrams as prose does.
let seed = 20261215;
// 32-bit arithmetic (Math.imul): a plain product passes 2^53 and loses the low bits.
const next = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed >>> 8; };
const SYLLABLES = ['ka', 'lo', 'mer', 'tin', 'sor', 'va', 'pel', 'dru', 'ix', 'on', 'sta', 'qui', 'ber', 'nal', 'fo', 'gem', 'rha', 'ut', 'wex', 'zy'];
const word = () => Array.from({ length: 2 + (next() % 3) }, () => SYLLABLES[next() % SYLLABLES.length]).join('');
const sentence = (n) => Array.from({ length: n }, word).join(' ');

db.transaction(() => {
    const project = db.prepare('INSERT INTO projects (name, position) VALUES (?, ?)');
    const node = db.prepare('INSERT INTO nodes (project_id, title, description, position) VALUES (?, ?, ?, ?)');
    const link = db.prepare('INSERT INTO resources (node_id, title, url, type) VALUES (?, ?, ?, ?)');
    for (let p = 0; p < 30; p++) {
        const pid = project.run(`Course ${sentence(2)}`, p).lastInsertRowid;
        for (let t = 0; t < 100; t++) {
            const nid = node.run(pid, sentence(3), `${sentence(220)}.`, t).lastInsertRowid;
            link.run(nid, sentence(4), `https://example.org/${word()}/${word()}`, 'article');
        }
    }
})();

const QUERIES = ['ka', 'merti', 'sorva pel', 'kalomer', 'xyzzy', 'stabernal'];
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const timeOne = (q) => { const t = performance.now(); searchAll(q, { limit: 8 }); return performance.now() - t; };
const touch = db.prepare('UPDATE projects SET name = name WHERE id = (SELECT min(id) FROM projects)');

for (const q of QUERIES) timeOne(q); // warm-up
const warm = [], afterWrite = [];
for (let i = 0; i < 5; i++) for (const q of QUERIES) warm.push(timeOne(q));
for (let i = 0; i < 3; i++) for (const q of QUERIES) { touch.run(); afterWrite.push(timeOne(q)); }
console.log(JSON.stringify({ warm: median(warm), afterWrite: median(afterWrite) }));
process.exit(0);
