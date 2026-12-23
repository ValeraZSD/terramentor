// The language a map region is named in.
//
// A region's name follows the course language of the project most of its
// topics come from. The prompt must name that language ("Dutch (Nederlands)"),
// never print an empty one ("undefined (undefined)"), which leaves the model
// to pick a language itself. An unset course language keeps the original
// "follow the material" line. A stub model records the prompt; no real model
// is called.
//
//   node tools/region-name-language-gates.mjs [--server <dir>]
// --server runs the same assertions against another copy of server/ (the
// pre-fix control).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';

const argServer = process.argv.indexOf('--server');
const serverDir = argServer > 0 ? resolve(process.argv[argServer + 1]) : resolve('server');

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok   ${label}`); }
    else { fail++; console.log(`  FAIL ${label}${extra ? ` — ${extra}` : ''}`); }
};

// A scratch library, never the learner's: every path set before any import.
const scratch = mkdtempSync(join(tmpdir(), 'region-name-language-'));
process.env.DB_PATH = join(scratch, 'gate.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

// A stub OpenAI-compatible endpoint: records each request, answers a name.
const seen = [];
const stub = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
        seen.push(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: '{"name": "Golven"}' } }] }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';

const db = (await import(pathToFileURL(join(serverDir, 'database.js')).href)).default;
const { nameRegion } = await import(pathToFileURL(join(serverDir, 'regionNaming.js')).href);

if (!db.name.startsWith(scratch)) {
    console.log(`  FAIL the gate is not on its scratch library — ${db.name}`);
    process.exit(1);
}
db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('ai_enabled', 'true')").run();

const addProject = (name, content, learning = null) => Number(db.prepare(
    'INSERT INTO projects (name, content_language, learning_language) VALUES (?, ?, ?)').run(name, content, learning).lastInsertRowid);

const region = (members) => ({ members, centroid: null });
const member = (projectId, title) => ({ project_id: projectId, project_name: `p${projectId}`, title, vec: null });

/** The text of the prompt the model was sent for one region. */
async function promptFor(r) {
    const before = seen.length;
    await nameRegion(r, { fallback: 'Golven' });
    const body = seen.slice(before).join('\n');
    try {
        return JSON.parse(body).messages.map(m => m.content).join('\n');
    } catch {
        return body;
    }
}

console.log('\n--- the course language reaches the region-name prompt ---');
const dutch = addProject('Natuurkunde', 'nl');
const english = addProject('Physics', 'en');
let prompt = await promptFor(region([member(dutch, 'Golven'), member(dutch, 'Licht'), member(english, 'Sound')]));
ok('a stub model was asked', prompt.length > 0);
ok('the prompt names the dominant course language', prompt.includes('Write EVERY word in Dutch (Nederlands)'),
    prompt.match(/Write EVERY word in [^—]*/)?.[0] || 'no language line');
ok('the prompt never prints an empty language', !/undefined/.test(prompt));

prompt = await promptFor(region([member(english, 'Sound'), member(english, 'Light'), member(dutch, 'Golven')]));
ok('the majority project decides', prompt.includes('Write EVERY word in English (English)'),
    prompt.match(/Write EVERY word in [^—]*/)?.[0] || 'no language line');

console.log('\n--- unset and taught languages ---');
const unset = addProject('Notes', '');
prompt = await promptFor(region([member(unset, 'Waves'), member(unset, 'Optics')]));
ok('an unset course language keeps the follow-the-material line',
    prompt.includes('Write in the same language as the topic and its Overview') && !/undefined/.test(prompt));

// A course written in Russian that teaches Dutch: a region name is a heading,
// written in the course language, not a lesson that teaches Dutch.
const teaches = addProject('Голландский', 'ru', 'nl');
prompt = await promptFor(region([member(teaches, 'Глаголы'), member(teaches, 'Предлоги')]));
ok('a course that teaches a language is named in its own course language',
    prompt.includes('Write EVERY word in Russian (Русский)') && !prompt.includes('This course teaches'),
    prompt.match(/(Write EVERY word in|This course teaches) [^—.]*/)?.[0] || 'no language line');

await new Promise(r => stub.close(r));
db.close();
rmSync(scratch, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
// Not `process.exit`: tearing down while the stub's sockets are still closing
// trips a libuv assertion on Windows (UV_HANDLE_CLOSING).
process.exitCode = fail ? 1 : 0;
