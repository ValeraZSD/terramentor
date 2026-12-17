// tools/soft-delete-gates.mjs — a deleted row stays in the library and is
// never shown; Restore brings back exactly what went with it.
//
// Run:  node tools/soft-delete-gates.mjs
//
// Two copies of one library can only agree on a delete if the delete is a row
// they can both see. So the five content tables (projects, nodes, resources,
// flashcards, quizzes) keep a deleted row, marked by `deleted_at`, and every
// read skips it. The cost is that a read which forgets to skip it shows a
// deleted topic again. This asserts:
//
//   * the read filter: no SQL in server/ reads one of the five tables
//     directly. A read goes through its `live_<table>` view, or says on the
//     same line that it means deleted rows too (`/* with deleted */`). Only
//     server/database.js (the migrations) and server/softDelete.js (the one
//     module that writes and reads deleted rows) are exempt; no other module
//     deletes a row of the five outright. The scan reads table NAMES: a table
//     named through a value (`FROM ${t}`) is out of its sight. Those reads
//     today (uuid claims, the course-update undo snapshot, sync backfills,
//     blob holders) mean deleted rows too; the HTTP crawl below covers what
//     a route returns either way;
//   * the schema: both columns on all five tables, the five views, and the
//     schedule-event log;
//   * the app: a course, a topic, a card, a question bank and a link deleted
//     through the HTTP API stay in their tables, keep their history, and their
//     text appears in the answer of NO GET route of the app, asked with live
//     ids or with the deleted ones;
//   * "Recently deleted" lists what the learner deleted (not what went with it,
//     not what the app replaced); Restore brings back exactly the rows that
//     went with the restored row, never one deleted on its own before;
//     removing one listed row (the route the Anki import's undo uses) and
//     "Empty" remove the rows for good, Empty only up to the newest row the
//     learner was shown;
//   * every card schedule change that is not a review (a report parking a
//     card, the edit that unparks it, a schedule written directly, a rating
//     taken back) is written to `schedule_events`.
//
// No model calls, no network. Scratch database and vault, set IN-PROCESS
// before anything is imported.

import { mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
    if (cond) pass++; else fail++;
    console.log(`${cond ? '  ok  ' : ' FAIL '} ${name}${cond || !detail ? '' : `\n        ${detail}`}`);
};

// ============================================================================
console.log('--- the read filter: every read of the five tables skips deleted rows ---');

export const CONTENT_TABLES = ['projects', 'nodes', 'resources', 'flashcards', 'quizzes'];
// A file attached to a course or topic has no mark of its own: it is deleted
// while its course or topic is, so its reads go through `live_documents` too.
// Removing a file outright stays an ordinary delete.
const READ_FILTERED = [...CONTENT_TABLES, 'documents'];
const T = READ_FILTERED.join('|');
// The modules allowed to name the tables directly: the migrations, and the one
// module whose job is the deleted rows.
const EXEMPT = new Set(['server/database.js', 'server/softDelete.js']);
const WITH_DELETED = '/* with deleted */';

function jsFiles(dir) {
    const out = [];
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) {
            if (!['node_modules', 'vault', 'logs', 'browser-profile', 'views'].includes(name)) out.push(...jsFiles(p));
        } else if (name.endsWith('.js')) out.push(p);
    }
    return out;
}

/** Each line of `src` that reads or deletes one of the five tables without the filter. */
export function unfilteredIn(src) {
    const reads = [], deletes = [];
    src.split('\n').forEach((line, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;          // a comment line names tables in prose
        // A quoted or schema-qualified name ("projects", main.nodes) is the same table.
        const re = new RegExp(`\\b(DELETE\\s+FROM|FROM|JOIN)\\s+(?:main\\.)?["\`\\[]?(${T})\\b(?!\\s*\\()`, 'g');
        let m;
        while ((m = re.exec(line))) {
            if (/^DELETE/.test(m[1])) { if (CONTENT_TABLES.includes(m[2])) deletes.push(`${i + 1}: ${line.trim()}`); }
            else if (!line.includes(WITH_DELETED)) reads.push(`${i + 1}: ${line.trim()}`);
        }
    });
    return { reads, deletes };
}

const scanned = [...jsFiles(join(repoRoot, 'server')), ...jsFiles(join(repoRoot, 'mcp'))]
    .map(p => relative(repoRoot, p).replace(/\\/g, '/'))
    .filter(f => !EXEMPT.has(f));
const unfilteredReads = [], hardDeletes = [];
for (const f of scanned) {
    const { reads, deletes } = unfilteredIn(readFileSync(join(repoRoot, f), 'utf8'));
    unfilteredReads.push(...reads.map(r => `${f}:${r}`));
    hardDeletes.push(...deletes.map(r => `${f}:${r}`));
}
console.log(`        scanned ${scanned.length} modules; ${unfilteredReads.length} unfiltered read(s), ${hardDeletes.length} hard delete(s)`);
ok('no read of a content table in server/ or mcp/ goes past the live_ views', unfilteredReads.length === 0,
    unfilteredReads.slice(0, 12).join('\n        ') + (unfilteredReads.length > 12 ? `\n        … and ${unfilteredReads.length - 12} more` : ''));
ok('no module but softDelete.js deletes a content row outright', hardDeletes.length === 0, hardDeletes.slice(0, 12).join('\n        '));
{
    // The controls: the scan finds what it is meant to find, and nothing else.
    const bad = unfilteredIn([
        "db.prepare('SELECT * FROM nodes WHERE id = ?')",
        '    JOIN flashcards f ON f.node_id = n.id',
        "db.prepare('DELETE FROM quizzes WHERE id = ?')",
        'db.prepare(\'SELECT * FROM "projects" WHERE id = ?\')',
        "db.prepare('SELECT * FROM main.resources')",
        '    JOIN documents d ON d.id = dc.document_id',
    ].join('\n'));
    ok('control: a bare, a quoted and a qualified read, two bare joins and a hard delete are each reported', bad.reads.length === 5 && bad.deletes.length === 1,
        JSON.stringify(bad));
    const good = unfilteredIn([
        "db.prepare('SELECT * FROM live_nodes WHERE id = ?')",
        "db.prepare('SELECT 1 FROM projects WHERE uuid = ? /* with deleted */')",
        '// Read FROM nodes in prose.',
        "db.prepare('SELECT * FROM nodes_fts WHERE nodes_fts MATCH ?')",
        "db.prepare('INSERT INTO nodes (title) VALUES (?)')",
        'FOREIGN KEY (node_id) REFERENCES nodes(id)',
        "db.prepare('SELECT d.title FROM documents_fts fts JOIN live_documents d ON d.id = fts.rowid')",
        "db.prepare('DELETE FROM documents WHERE id = ?')",
    ].join('\n'));
    ok('control: a view, a marked read, prose, another table, a write, a key and a file delete are not', good.reads.length === 0 && good.deletes.length === 0,
        JSON.stringify(good));
}

// ============================================================================
// Everything below needs the build's own modules; on a build without them the
// first import fails, and that is a failure of this gate, not a crash.
const scratch = mkdtempSync(join(tmpdir(), 'soft-delete-gates-'));
process.env.DATA_DIR = scratch;
process.env.DB_PATH = join(scratch, 'gate.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
// No model and no search: any outbound call goes to a port nothing listens on.
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = 'http://127.0.0.1:9/v1';
process.env.AI_MODEL = 'none';
process.env.AI_API_KEY = 'none';
delete process.env.TERRAMENTOR_DESKTOP;

const B = new URL('../server/', import.meta.url).href;
const { default: db } = await import(B + 'database.js');
let SD = null;
try { SD = await import(B + 'softDelete.js'); } catch (e) { ok('server/softDelete.js loads', false, e.message); }

// ============================================================================
console.log('\n--- the schema ---');
const cols = (t) => db.prepare(`SELECT name FROM pragma_table_info(?)`).pluck().all(t);
ok('every content table has deleted_at and deleted_by',
    CONTENT_TABLES.every(t => cols(t).includes('deleted_at') && cols(t).includes('deleted_by')),
    CONTENT_TABLES.filter(t => !cols(t).includes('deleted_at') || !cols(t).includes('deleted_by')).join(', '));
const views = db.prepare("SELECT name FROM sqlite_master WHERE type = 'view'").pluck().all();
ok('every content table, and documents, has its live_ view', READ_FILTERED.every(t => views.includes(`live_${t}`)),
    READ_FILTERED.filter(t => !views.includes(`live_${t}`)).join(', '));
ok('the schedule-event log exists', cols('schedule_events').length > 0);

if (!SD || fail > 0 && !views.includes('live_nodes')) {
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(1);
}

// ============================================================================
console.log('\n--- deleting through the app ---');
const set = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
set.run('ai_enabled', 'false');
set.run('embedding_enabled', 'false');
set.run('ai_ollama_url', 'http://127.0.0.1:9');
set.run('creation_find_resources', 'false');
set.run('ui_language', 'en');

const GHOST = 'zqghost';          // in the text of every row that gets deleted
const ins = (sql, ...a) => Number(db.prepare(sql).run(...a).lastInsertRowid);
const project = (name) => ins('INSERT INTO projects (name, description) VALUES (?, ?)', name, `${name} description`);
const node = (p, parent, title) => ins('INSERT INTO nodes (project_id, parent_id, title, description) VALUES (?, ?, ?, ?)', p, parent, title, `${title} body`);
const card = (n, front, by = null) => ins(`INSERT INTO flashcards (node_id, front, back, next_review, generated_by) VALUES (?, ?, ?, '2026-01-01T00:00:00.000Z', ?)`, n, front, `${front} back`, by);
const quiz = (n, title) => ins('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)', n, title,
    JSON.stringify([{ type: 'mcq', question: `${title} question`, options: ['a', 'b'], answer: 0 }]));
const link = (n, title) => ins("INSERT INTO resources (node_id, title, url) VALUES (?, ?, 'https://example.org/')", n, title);
const review = (c) => ins(`INSERT INTO review_log (card_id, rating, reviewed_at, source) VALUES (?, 3, '2026-01-02T00:00:00.000Z', 'app')`, c);
// Stored bytes are served only as what they are (fileKinds.js): a card's picture starts as a JPEG does.
const jpegBytes = (text) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(text)]);
// A file with one searchable chunk, attached to a course or to a topic.
const file = (p, n, title) => {
    const d = ins("INSERT INTO documents (project_id, node_id, title, content, status) VALUES (?, ?, ?, ?, 'ready')", p, n, title, `${title} text`);
    ins('INSERT INTO document_chunks (document_id, chunk_index, content) VALUES (?, 0, ?)', d, `${title} text`);
    return d;
};

// The course that stays, with one of everything deleted inside it.
const keep = project('Keep course');
const kPhase = node(keep, null, 'Keep phase');
const kTopic = node(keep, kPhase, 'Keep topic');
const kCard = card(kTopic, 'Keep card');
const kQuiz = quiz(kTopic, 'Keep bank');
link(kTopic, 'Keep link');
const gTopic = node(keep, kPhase, `${GHOST} topic`);
const gTopicCard = card(gTopic, `${GHOST} topic card`);
const gTopicFile = file(keep, gTopic, `${GHOST} topic file`);
file(keep, kTopic, 'Keep file');
const gCard = card(kTopic, `${GHOST} card`);
review(gCard);
const gQuiz = quiz(kTopic, `${GHOST} bank`);
const gLink = link(kTopic, `${GHOST} link`);
// The course that goes, with a topic deleted on its own BEFORE the course.
const ghost = project(`${GHOST} course`);
const gPhase = node(ghost, null, `${GHOST} phase`);
const gLeaf = node(ghost, gPhase, `${GHOST} leaf`);
const gLeafCard = card(gLeaf, `${GHOST} leaf card`);
review(gLeafCard);
quiz(gLeaf, `${GHOST} leaf bank`);
link(gLeaf, `${GHOST} leaf link`);
const gAlone = node(ghost, gPhase, `${GHOST} alone`);
card(gAlone, `${GHOST} alone card`);
const gCourseFile = file(ghost, null, `${GHOST} course file`);
file(ghost, gLeaf, `${GHOST} leaf file`);

const { createApp } = await import(B + 'app.js');
const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
async function call(method, path, body, ms = 8000) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), ms);
    try {
        const res = await fetch(base + path, {
            method, signal: ac.signal,
            headers: body ? { 'content-type': 'application/json' } : {},
            body: body ? JSON.stringify(body) : undefined,
        });
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch { }
        return { status: res.status, text, json };
    } catch (e) {
        return { status: 0, text: '', json: null, error: e.name };
    } finally { clearTimeout(timer); }
}

const raw = (t, id) => db.prepare(`SELECT * FROM ${t} WHERE id = ?`).get(id);
const counts = () => Object.fromEntries(CONTENT_TABLES.map(t => [t, db.prepare(`SELECT COUNT(*) FROM ${t}`).pluck().get()]));
const before = counts();

const r1 = await call('DELETE', `/api/nodes/${gAlone}`);
const r2 = await call('DELETE', `/api/projects/${ghost}`);
const r3 = await call('DELETE', `/api/nodes/${gTopic}`);
const r4 = await call('DELETE', `/api/ai/flashcards/${gCard}`);
const r5 = await call('DELETE', `/api/ai/quizzes/${gQuiz}`);
const r6 = await call('DELETE', `/api/resources/${gLink}`);
ok('each delete answers 200', [r1, r2, r3, r4, r5, r6].every(r => r.status === 200), [r1, r2, r3, r4, r5, r6].map(r => r.status).join(' '));
ok('…and no row left its table', JSON.stringify(counts()) === JSON.stringify(before), `${JSON.stringify(before)} -> ${JSON.stringify(counts())}`);
ok('the deleted rows are marked deleted', [['projects', ghost], ['nodes', gTopic], ['flashcards', gCard], ['quizzes', gQuiz], ['resources', gLink], ['nodes', gLeaf], ['flashcards', gLeafCard]]
    .every(([t, id]) => raw(t, id)?.deleted_at));
ok('a row deleted with its parent names that parent', raw('nodes', gLeaf)?.deleted_by === `projects:${raw('projects', ghost).uuid}`
    && raw('flashcards', gTopicCard)?.deleted_by === `nodes:${raw('nodes', gTopic).uuid}`, `${raw('nodes', gLeaf)?.deleted_by}`);
ok('a row deleted on its own, before its course, keeps its own mark', raw('nodes', gAlone)?.deleted_by === null && !!raw('nodes', gAlone)?.deleted_at);
ok('the reviews of a deleted card are kept', db.prepare('SELECT COUNT(*) FROM review_log WHERE card_id IN (?, ?)').pluck().get(gCard, gLeafCard) === 2);
ok('a second delete of a deleted row is a 404', (await call('DELETE', `/api/projects/${ghost}`)).status === 404);
const pause = await call('POST', `/api/projects/${keep}/pause-others`);
ok('"pause the other courses" leaves a deleted course alone', pause.status === 200 && Array.isArray(pause.json?.paused)
    && !pause.json.paused.includes(ghost) && !raw('projects', ghost)?.paused, `${pause.status} ${pause.text.slice(0, 80)}`);
ok('…and pressed on a deleted course is a 404', (await call('POST', `/api/projects/${ghost}/pause-others`)).status === 404);
db.prepare('UPDATE projects SET paused = 0').run();

// ============================================================================
console.log('\n--- no GET route of the app shows a deleted row ---');
const stackOf = (a) => (a.router ?? a._router).stack;
const routesOf = (stack) => stack.flatMap((layer) => {
    if (layer.route) return Object.keys(layer.route.methods).map((m) => ({ method: m, path: layer.route.path }));
    return Array.isArray(layer.handle?.stack) ? routesOf(layer.handle.stack) : [];
});
const gets = [...new Set(routesOf(stackOf(createApp())).filter(r => r.method === 'get' && typeof r.path === 'string'
    && r.path.startsWith('/api/')).map(r => r.path))];
// Routes that hold a stream open or start work no gate should start.
// And Recently deleted itself, whose answer IS the deleted rows (asserted below).
const SKIP = /\/(events|stream|watch)\b|\/tasks\/[^/]+\/stream|\/updates?\b|\/ollama|\/models\b|^\/api\/deleted\b/;
// A bare `:id` is named by the path segment before it (/projects/:id is a
// course, /flashcards/:id a card); a named one by its own name.
const BY_SEGMENT = { projects: 'project', nodes: 'node', flashcards: 'card', cards: 'card', quizzes: 'quiz', resources: 'link', documents: 'doc' };
const fill = (path, ids) => path.replace(/([^/]*)\/:(\w+)\??/g, (m, seg, p) => `${seg}/${idFor(seg, p, ids)}`);
const idFor = (seg, p, ids) => {
    const k = p.toLowerCase();
    if (k === 'id' && BY_SEGMENT[seg]) return ids[BY_SEGMENT[seg]];
    if (/project/.test(k)) return ids.project;
    if (/card|flashcard/.test(k)) return ids.card;
    if (/quiz/.test(k)) return ids.quiz;
    if (/resource|link/.test(k)) return ids.link;
    if (k === 'uuid') return ids.uuid;
    return ids.node;
};
const keepFile = db.prepare("SELECT id FROM documents WHERE title = 'Keep file'").pluck().get();
const liveIds = { project: keep, node: kTopic, card: kCard, quiz: kQuiz, link: 1, doc: keepFile, uuid: raw('nodes', kTopic).uuid };
const deadIds = { project: ghost, node: gTopic, card: gCard, quiz: gQuiz, link: gLink, doc: gCourseFile, uuid: raw('nodes', gTopic).uuid };
const shows = [], timedOut = [], liveShows = [];
let asked = 0;
// The searches, asked for the deleted rows' own words (a file of a deleted
// course or topic is found by its text, not by an id).
for (const url of [`/api/search?q=${GHOST}`, `/api/search/suggest?q=${GHOST}`, `/api/search?q=${GHOST}&projectId=${ghost}`,
    `/api/documents/${gTopicFile}/text`]) {
    const r = await call('GET', url, null, 5000);
    asked++;
    if (r.text.includes(GHOST)) shows.push(`${url} (${r.status})`);
}
ok('control: search finds a live file by its text', (await call('GET', '/api/search?q=Keep')).text.includes('Keep file'));
// A Sources line naming a file: its answer echoes the entry, so the test is
// whether a file is found for it.
const cited = async (title) => (await call('GET', `/api/documents/cited?entry=${encodeURIComponent(title)}`)).json?.[0]?.id ?? null;
ok('a Sources line naming a deleted course\'s or topic\'s file opens nothing',
    await cited(`${GHOST} course file`) === null && await cited(`${GHOST} topic file`) === null);
ok('control: …and one naming a live file opens it', await cited('Keep file') === keepFile);
{
    const all = await call('GET', '/api/documents');
    ok('the file list shows the live file and none of a deleted course or topic',
        all.text.includes('Keep file') && !all.text.includes(GHOST), all.text.slice(0, 300));
}
for (const path of gets) {
    if (SKIP.test(path)) continue;
    for (const ids of [liveIds, deadIds]) {
        const url = fill(path, ids) + (path.includes('?') ? '' : `?projectId=${ids.project}&nodeId=${ids.node}`);
        const r = await call('GET', url, null, 5000);
        asked++;
        if (r.status === 0) timedOut.push(url);
        else if (r.text.includes(GHOST)) shows.push(`${url} (${r.status})`);
        if (ids === liveIds && /Keep (course|topic)/.test(r.text)) liveShows.push(path);
    }
}
console.log(`        asked ${asked} GET requests over ${gets.length} routes; ${timedOut.length} held open past 5 s`);
ok('no answer holds the text of a deleted row', shows.length === 0, shows.slice(0, 15).join('\n        '));
// The control: the same crawl, asked with the live ids, finds the live rows'
// text, on the course's own routes among others.
ok('control: the same crawl finds a live row by its text',
    liveShows.length >= 10 && liveShows.includes('/api/projects/:id') && liveShows.includes('/api/projects/:projectId/flashcards'),
    `${liveShows.length} routes: ${liveShows.slice(0, 12).join(' ')}`);
ok('a deleted course by its id is a 404', (await call('GET', `/api/projects/${ghost}`)).status === 404);

// ============================================================================
console.log('\n--- Recently deleted, Restore, Delete forever ---');
const bin = await call('GET', '/api/deleted');
const listed = (bin.json?.items || []).map(i => `${i.table}:${i.id}`).sort();
ok('lists what the learner deleted and nothing that went with it',
    JSON.stringify(listed) === JSON.stringify([`flashcards:${gCard}`, `nodes:${gTopic}`, `projects:${ghost}`, `quizzes:${gQuiz}`, `resources:${gLink}`].sort()),
    JSON.stringify(listed));
ok('…each with its title and when', (bin.json?.items || []).every(i => i.title && i.deletedAt));
const rs = await call('POST', `/api/deleted/projects/${ghost}/restore`);
ok('restoring the course answers 200', rs.status === 200, rs.text.slice(0, 200));
ok('…and brings back the course and every row that went with it',
    !raw('projects', ghost).deleted_at && !raw('nodes', gLeaf).deleted_at && !raw('flashcards', gLeafCard).deleted_at && !raw('nodes', gPhase).deleted_at);
ok('…but not the topic deleted on its own before it', !!raw('nodes', gAlone).deleted_at);
ok('…which is now listed itself, its course being back',
    ((await call('GET', '/api/deleted')).json?.items || []).some(i => i.table === 'nodes' && i.id === gAlone));
ok('…and the restored course is in the projects list again', (await call('GET', '/api/projects')).text.includes(`${GHOST} course`));
const rt = await call('POST', `/api/deleted/nodes/${gTopic}/restore`);
ok('restoring a topic brings back its card', rt.status === 200 && !raw('nodes', gTopic).deleted_at && !raw('flashcards', gTopicCard).deleted_at);
ok('restoring a row that is not deleted is a 404', (await call('POST', `/api/deleted/nodes/${kTopic}/restore`)).status === 404);
ok('a table that has no bin is a 400', (await call('POST', `/api/deleted/settings/1/restore`)).status === 400);

const gone = await call('DELETE', `/api/deleted/flashcards/${gCard}`);
ok('Delete forever removes the row and its history', gone.status === 200 && !raw('flashcards', gCard)
    && db.prepare('SELECT COUNT(*) FROM review_log WHERE card_id = ?').pluck().get(gCard) === 0);
ok('Delete forever refuses a row that is not deleted', (await call('DELETE', `/api/deleted/flashcards/${kCard}`)).status === 404 && !!raw('flashcards', kCard));
await call('DELETE', `/api/projects/${ghost}`);
ok('Delete forever refuses a row taken along with its course', (await call('DELETE', `/api/deleted/nodes/${gLeaf}`)).status === 404 && !!raw('nodes', gLeaf));
const under = await call('POST', `/api/deleted/nodes/${gAlone}/restore`);
ok('restoring a row whose course is deleted is a 409 naming why', under.status === 409 && under.json?.code === 'parent_deleted' && !!raw('nodes', gAlone).deleted_at,
    `${under.status} ${under.text.slice(0, 120)}`);
// Empty takes only what the learner was shown: a row deleted after the list's
// newest stays.
const shownUpTo = (await call('GET', '/api/deleted')).json?.items?.[0]?.deletedAt;
const late = card(kTopic, 'Deleted after the list was shown');
db.prepare("UPDATE flashcards SET deleted_at = '2999-01-01T00:00:00.000Z' WHERE id = ?").run(late);
ok('Empty refuses an upTo that is not a time', (await call('DELETE', '/api/deleted?upTo=yesterday')).status === 400 && !!raw('projects', ghost));
const emptied = await call('DELETE', `/api/deleted?upTo=${encodeURIComponent(shownUpTo)}`);
ok('…and leaves a row deleted after the newest it was shown', !!raw('flashcards', late));
SD.purge('flashcards', late);
ok('Empty removes every deleted row, with what went with it', emptied.status === 200 && !raw('projects', ghost) && !raw('nodes', gLeaf)
    && !raw('nodes', gAlone) && !raw('quizzes', gQuiz) && !raw('resources', gLink),
    emptied.text.slice(0, 200));
ok('…and leaves every live row', !!raw('projects', keep) && !!raw('nodes', kTopic) && !!raw('flashcards', kCard) && !!raw('quizzes', kQuiz));
ok('…and the bin is empty', ((await call('GET', '/api/deleted')).json?.items || []).length === 0);

// ============================================================================
console.log('\n--- what the app removes is deleted softly too, and not listed ---');
const mCard = card(kTopic, `${GHOST} model card`, 'stub-model');
const rep = await call('POST', '/api/item-reports', { ref: `card:${mCard}`, reason: 'wrong', note: null, surface: 'review' });
ok('reporting a model-written card takes it away', rep.status === 201 && !!raw('flashcards', mCard)?.deleted_at, rep.text.slice(0, 200));
ok('…as the app, so it is not offered in Recently deleted', raw('flashcards', mCard)?.deleted_by === 'app'
    && !((await call('GET', '/api/deleted')).json?.items || []).some(i => i.id === mCard));
await call('DELETE', '/api/deleted');
ok('…and Empty leaves it, so the report can still be undone', !!raw('flashcards', mCard));
const undoRep = await call('DELETE', `/api/item-reports/${rep.json?.report?.id}`);
ok('undoing the report brings the same card back', undoRep.status === 200 && raw('flashcards', mCard) && !raw('flashcards', mCard).deleted_at);

// ============================================================================
console.log('\n--- schedule changes that are not reviews are logged ---');
const events = (c) => db.prepare('SELECT kind FROM schedule_events WHERE card_id = ? ORDER BY id').pluck().all(c);
const own = card(kTopic, 'Own card');
await call('POST', '/api/item-reports', { ref: `card:${own}`, reason: 'wrong', note: null, surface: 'review' });
ok('a report parking the learner\'s own card is an event', events(own).includes('park'), JSON.stringify(events(own)));
await call('PUT', `/api/ai/flashcards/${own}`, { front: 'Own card, fixed' });
ok('…the edit that unparks it is one', events(own).includes('unpark'), JSON.stringify(events(own)));
const free = card(kTopic, 'Free card');
// A card with a review behind it: a schedule the server takes has to fit the
// card's memory (server/scheduleBounds.js), and a never-reviewed card has none.
db.prepare(`UPDATE flashcards SET stability = 30, fsrs_difficulty = 5, state = 2, review_count = 3, last_interval = 30,
    last_reviewed = '2026-05-01T10:00:00.000Z', next_review = '2026-05-31T10:00:00.000Z' WHERE id = ?`).run(free);
await call('PUT', `/api/ai/flashcards/${free}`, { next_review: '2027-01-01T00:00:00.000Z', state: 2, stability: 30 });
ok('a schedule written with no rating is an event, with what it set',
    events(free).includes('set') && JSON.parse(db.prepare("SELECT schedule FROM schedule_events WHERE card_id = ? AND kind = 'set'").pluck().get(free) || '{}').next_review === '2027-01-01T00:00:00.000Z');
const stamp = '2026-06-01T10:00:00.000Z';
await call('PUT', `/api/ai/flashcards/${free}`, { rating: 3, last_reviewed: stamp, next_review: '2026-08-01T00:00:00.000Z', state: 2, stability: 40 });
ok('a rating is NOT an event (the review log holds it)', events(free).filter(k => k !== 'set').length === 0, JSON.stringify(events(free)));
const reviewUuid = db.prepare('SELECT uuid FROM review_log WHERE card_id = ? ORDER BY id DESC').pluck().get(free);
await call('PUT', `/api/ai/flashcards/${free}`, { undo_review: true, undo_of: stamp, last_reviewed: null, next_review: '2027-01-01T00:00:00.000Z', state: 2, stability: 30 });
ok('a rating taken back is an event naming the review',
    events(free).includes('undo') && db.prepare("SELECT review_uuid FROM schedule_events WHERE card_id = ? AND kind = 'undo'").pluck().get(free) === reviewUuid);
ok('every event has a uuid and a time', db.prepare('SELECT COUNT(*) FROM schedule_events WHERE uuid IS NULL OR created_at IS NULL').pluck().get() === 0);

// ============================================================================
console.log('\n--- nothing new goes under a deleted row ---');
{
    const refused = (fn) => { try { fn(); return false; } catch (e) { return /was deleted/.test(e.message); } };
    const lateCourse = project('Late course');
    const deadTopic = node(lateCourse, null, 'Late topic');
    SD.softDelete('projects', lateCourse);
    const dead = deadTopic;
    ok('a card, a bank or a link written under a deleted topic is refused',
        refused(() => card(dead, 'Late card')) && refused(() => quiz(dead, 'Late bank')) && refused(() => link(dead, 'Late link')));
    ok('a topic written into a deleted course, or under a deleted topic, is refused',
        refused(() => node(lateCourse, null, 'Late sibling'))
        && refused(() => node(keep, dead, 'Late subtopic')));
    ok('control: a card under a live topic is written', !refused(() => card(kTopic, 'On time card')));
    const before = db.prepare('SELECT COUNT(*) FROM flashcards WHERE node_id = ? /* with deleted */').pluck().get(dead);
    ins("INSERT INTO flashcards (node_id, front, back, deleted_at, deleted_by) VALUES (?, 'Arrives deleted', 'x', '2026-01-03T00:00:00.000Z', 'app')", dead);
    ok('a row that arrives already deleted is allowed', db.prepare('SELECT COUNT(*) FROM flashcards WHERE node_id = ? /* with deleted */').pluck().get(dead) === before + 1);
}

// ============================================================================
console.log('\n--- a delete or a restore reaches what is worked out from the rows ---');
{
    // Topic dates are laid from the live topics: a deleted topic frees its
    // days for the others, and its restore takes them back.
    const { topicDatesOf } = await import(B + 'topicDates.js');
    const day = '2026-03-02';
    const at = { today: day, timeZone: 'UTC' };
    const windowed = ins('INSERT INTO projects (name, start_date, deadline, study_days) VALUES (?, ?, ?, ?)',
        'Window course', day, '2026-03-11', JSON.stringify([1, 2, 3, 4, 5, 6, 7]));
    const wPhase = node(windowed, null, 'Window phase');
    const first = node(windowed, wPhase, 'Window first');
    const second = node(windowed, wPhase, 'Window second');
    db.prepare('UPDATE nodes SET position = id WHERE project_id = ?').run(windowed);
    const laid = topicDatesOf(windowed, at).get(second)?.start;
    SD.softDelete('nodes', first);
    const without = topicDatesOf(windowed, at).get(second)?.start;
    SD.restore('nodes', first);
    const back = topicDatesOf(windowed, at).get(second)?.start;
    ok('deleting a topic re-lays the others\' dates, and its restore lays them back',
        laid > day && without === day && back === laid, `${laid} -> ${without} -> ${back}`);
    const deck = ins("INSERT INTO projects (name, kind, start_date, deadline, study_days) VALUES (?, 'deck', ?, ?, ?)",
        'Window deck', day, '2026-03-11', JSON.stringify([1, 2, 3, 4, 5, 6, 7]));
    const dTopic = node(deck, null, 'Window deck topic');
    const dCard = card(dTopic, 'Window deck card');
    const inCards = topicDatesOf(deck, at).size;
    SD.softDelete('flashcards', dCard);
    const byTopics = topicDatesOf(deck, at).size;
    SD.restore('flashcards', dCard);
    ok('deleting a deck\'s last card re-lays it by topics, and its restore by cards',
        inCards === 0 && byTopics > 0 && topicDatesOf(deck, at).size === 0, `${inCards} -> ${byTopics} -> ${topicDatesOf(deck, at).size}`);

    // A course file's uuid names the course: importing the file again after
    // the course was deleted gives the new copy that uuid, and the deleted one
    // a fresh uuid that still names everything deleted with it.
    const { claimUuid } = await import(B + 'courseFiles.js');
    const old = project('Old copy');
    const oldTopic = node(old, null, 'Old copy topic');
    const fileUuid = raw('projects', old).uuid;
    const PROJECT_DIAL = 'deck_new_per_day_';
    const dial = PROJECT_DIAL + fileUuid;
    set.run(dial, '7');
    ok('control: a live course keeps its uuid from an import', claimUuid('projects', fileUuid) === null && raw('projects', old).uuid === fileUuid);
    SD.softDelete('projects', old);
    ok('…a deleted one gives it up to the import', claimUuid('projects', fileUuid) === fileUuid && raw('projects', old).uuid !== fileUuid);
    const renamed = raw('projects', old).uuid;
    ok('…and what went with it, and its dials, follow its new uuid',
        raw('nodes', oldTopic).deleted_by === `projects:${renamed}`
        && db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(PROJECT_DIAL + renamed) === '7'
        && !db.prepare('SELECT 1 FROM settings WHERE key = ?').get(dial));
    SD.restore('projects', old);
    ok('…so its restore still brings them back', !raw('nodes', oldTopic).deleted_at);
    const loneCard = card(kTopic, 'Card deleted inside a live course');
    const loneUuid = raw('flashcards', loneCard).uuid;
    SD.softDelete('flashcards', loneCard);
    ok('a row deleted inside a live course keeps its uuid from an import', claimUuid('flashcards', loneUuid) === null && raw('flashcards', loneCard).uuid === loneUuid);

    // An Anki deck imported again after the deck was deleted: the review
    // history goes to the new cards. A card deleted inside a live deck keeps
    // its reviews, for its own restore.
    const { importAnkiRevlog } = await import(B + 'reviewLog.js');
    const holder = (id) => db.prepare("SELECT card_id FROM review_log WHERE source = 'anki' AND external_id = ?").pluck().get(String(id));
    const revlog = [{ cid: 1, id: 1_700_000_000_000, ease: 3, type: 1, lastIvl: 1 }];
    const ankiDeck = project('Anki deck');
    const ankiTopic = node(ankiDeck, null, 'Anki deck topic');
    const ankiOld = card(ankiTopic, 'Anki card, first import');
    importAnkiRevlog(revlog, () => ankiOld);
    const ankiNew = card(kTopic, 'Anki card, second import');
    const live = importAnkiRevlog(revlog, () => ankiNew);
    ok('control: a review already on a live card is not imported twice', live.imported === 0 && holder(revlog[0].id) === ankiOld);
    SD.softDelete('flashcards', ankiOld);
    const alone = importAnkiRevlog(revlog, () => ankiNew);
    ok('a review on a card deleted inside a live deck stays with it', alone.imported === 0 && holder(revlog[0].id) === ankiOld, JSON.stringify(alone));
    SD.restore('flashcards', ankiOld);
    SD.softDelete('projects', ankiDeck);
    const again = importAnkiRevlog(revlog, () => ankiNew);
    ok('a review on a card whose deck is deleted moves to the card imported again', again.imported === 1 && holder(revlog[0].id) === ankiNew, JSON.stringify(again));

    // Undo of that second import removes its deck for good (AnkiImportModal:
    // delete, then purge). The reviews it took over go back to the deleted
    // deck's card, so restoring that deck brings its history.
    const undoLog = [{ cid: 2, id: 1_700_000_500_000, ease: 3, type: 1, lastIvl: 1 }];
    const firstDeck = project('Anki deck to undo');
    const firstCard = card(node(firstDeck, null, 'First import topic'), 'Anki card, first import');
    importAnkiRevlog(undoLog, () => firstCard);
    SD.softDelete('projects', firstDeck);
    const redo = project('Anki deck to undo, imported again');
    const redoCard = card(node(redo, null, 'Second import topic'), 'Anki card, second import');
    const taken = importAnkiRevlog(undoLog, () => redoCard);
    ok('control: the second import takes the review from the deleted deck', taken.imported === 1 && holder(undoLog[0].id) === redoCard, JSON.stringify(taken));
    SD.softDelete('projects', redo);
    const purged = SD.purge('projects', redo);
    ok('Undo of an import that took a deleted deck\'s review gives it back to that deck\'s card', purged.purged === true && holder(undoLog[0].id) === firstCard,
        `${JSON.stringify(purged)} holder ${holder(undoLog[0].id)}`);
    SD.restore('projects', firstDeck);
    ok('…so restoring that deck brings its imported review', !raw('projects', firstDeck).deleted_at && holder(undoLog[0].id) === firstCard);
    // A review the app logged on the second import's card is that card's own:
    // it goes with the purge.
    const ownDeck = project('Anki deck, own reviews');
    const ownCard = card(node(ownDeck, null, 'Own topic'), 'Anki card reviewed here');
    db.prepare("INSERT INTO review_log (card_id, reviewed_at, rating, source) VALUES (?, '2026-11-01T10:00:00.000Z', 3, 'app')").run(ownCard);
    SD.softDelete('projects', ownDeck);
    SD.purge('projects', ownDeck);
    ok('control: a purge still removes the reviews logged on its own cards',
        db.prepare('SELECT COUNT(*) FROM review_log WHERE card_id = ?').pluck().get(ownCard) === 0);
    // Imported three times, the first two copies deleted: the review keeps the
    // first copy's card, so emptying the second copy and then undoing the
    // third still leaves it with the first.
    const chainLog = [{ cid: 3, id: 1_700_000_600_000, ease: 3, type: 1, lastIvl: 1 }];
    const copy = (n) => {
        const p = project(`Anki deck, copy ${n}`);
        const c = card(node(p, null, `Copy ${n} topic`), `Anki card, copy ${n}`);
        importAnkiRevlog(chainLog, () => c);
        return { p, c };
    };
    const copy1 = copy(1);
    SD.softDelete('projects', copy1.p);
    const copy2 = copy(2);
    SD.softDelete('projects', copy2.p);
    const copy3 = copy(3);
    ok('control: the third copy holds the review', holder(chainLog[0].id) === copy3.c);
    SD.purge('projects', copy2.p);
    SD.softDelete('projects', copy3.p);
    SD.purge('projects', copy3.p);
    ok('…and with the second copy emptied, Undo of the third gives it back to the first copy\'s card',
        holder(chainLog[0].id) === copy1.c, `holder ${holder(chainLog[0].id)}`);
}

// ============================================================================
console.log('\n--- what a deleted course or topic holds is sent, served and exported nowhere ---');
{
    // Text only the deleted course's rows hold. Every model call below goes to
    // a stub on loopback that keeps what it was sent.
    const LEAK = 'zqleak';
    const sent = [];
    // Runs on each request before the stub answers: a row below deletes a
    // topic while its file's embedding call is out.
    let onRequest = null;
    // A vision model's answer, when a row below wants one.
    let chatReply = null;
    const stub = createServer((req, res) => {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
            sent.push(body);
            onRequest?.(body);
            let input = [];
            try { input = JSON.parse(body || '{}').input ?? []; } catch { }
            const texts = Array.isArray(input) ? input : [input];
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({
                embeddings: texts.map(() => [0.5, 0.5, 0.5, 0.5]),
                ...(chatReply ? { choices: [{ message: { role: 'assistant', content: chatReply } }] } : {}),
            }));
        });
    });
    await new Promise(r => stub.listen(0, '127.0.0.1', r));
    const leaked = () => sent.filter(b => b.includes(LEAK)).length;
    const waitFor = async (cond, ms = 20_000) => {
        const end = Date.now() + ms;
        while (Date.now() < end) { if (cond()) return true; await new Promise(r => setTimeout(r, 100)); }
        return cond();
    };
    const { mediaStorage, default: vaultStorage } = await import(B + 'vaultStorage.js');
    const mock = await import(B + 'mockExams.js');
    const { listReports } = await import(B + 'itemReports.js');
    const { describeMedia, pendingDescriptions } = await import(B + 'mediaDescribe.js');
    const { healDocuments, reindexAll, indexDocument } = await import(B + 'embeddings.js');
    const { resumePendingRecovery, queueRecovery } = await import(B + 'pdfRecovery.js');
    const { vecAvailable } = await import(B + 'database.js');

    const lc = project(`${LEAK} course`);
    const lPhase = node(lc, null, `${LEAK} phase`);
    const lTopic = node(lc, lPhase, `${LEAK} topic`);
    const doc = (p, n, title, extra = {}) => {
        const d = ins(`INSERT INTO documents (project_id, node_id, title, content, status, file_type, file_hash, recovery_status)
            VALUES (?, ?, ?, ?, 'ready', ?, ?, ?)`, p, n, title, `${title} text`, extra.type ?? 'text', extra.hash ?? null, extra.recovery ?? null);
        ins('INSERT INTO document_chunks (document_id, chunk_index, content) VALUES (?, 0, ?)', d, `${title} text`);
        return d;
    };
    // Files: one waiting to be indexed, one PDF waiting for recovery (its
    // bytes are not a PDF, so a run marks it failed), each with a live twin.
    const deadIndex = doc(lc, lTopic, `${LEAK} unindexed file`);
    const deadPdf = doc(lc, lTopic, `${LEAK} pdf`, { type: 'pdf', hash: vaultStorage.put(Buffer.from(`${LEAK} not a pdf`)).hash, recovery: 'pending' });
    const liveIndex = doc(keep, kTopic, 'Keep unindexed file');
    const livePdf = doc(keep, kTopic, 'Keep pdf', { type: 'pdf', hash: vaultStorage.put(Buffer.from('Keep, not a pdf')).hash, recovery: 'pending' });
    // Pictures: one of the deleted course, one only a deleted card of a live
    // course shows, one a live card shows.
    const picture = (p, n, name, { deleteCard = false } = {}) => {
        const { hash } = mediaStorage.put(jpegBytes(`${name} picture bytes`));
        ins("INSERT INTO media_files (project_id, hash, filename, mime, kind, size) VALUES (?, ?, ?, 'image/png', 'image', 20)", p, hash, `${name}.png`);
        const c = ins('INSERT INTO flashcards (node_id, front, back, media) VALUES (?, ?, ?, ?)', n, `${name} card`, 'back',
            JSON.stringify({ front: [{ hash, kind: 'image', name: `${name}.png` }] }));
        if (deleteCard) SD.softDelete('flashcards', c);
        return hash;
    };
    const hCourse = picture(lc, lTopic, `${LEAK}-course`);
    const hCard = picture(keep, kTopic, `${LEAK}-card`, { deleteCard: true });
    const hLive = picture(keep, kTopic, 'keep-live');
    // One picture in two courses: the deleted course's row has a description,
    // the live course's row none.
    const hTwice = picture(lc, lTopic, 'twice');
    db.prepare("UPDATE media_files SET description = ?, described_by = 'author' WHERE hash = ? AND project_id = ?").run(`${LEAK} author text`, hTwice, lc);
    ins("INSERT INTO media_files (project_id, hash, filename, mime, kind, size) VALUES (?, ?, 'twice.png', 'image/png', 'image', 20)", keep, hTwice);
    ins('INSERT INTO flashcards (node_id, front, back, media) VALUES (?, ?, ?, ?)', kTopic, 'twice card', 'back',
        JSON.stringify({ front: [{ hash: hTwice, kind: 'image', name: 'twice.png' }] }));
    // One in the course about to be deleted and in a live English course, its
    // rows undescribed: the description race below.
    const hRace = picture(lc, lTopic, 'race');
    const raceCourse = project('Race course');
    db.prepare("UPDATE projects SET content_language = 'en' WHERE id = ?").run(raceCourse);
    picture(raceCourse, node(raceCourse, null, 'Race topic'), 'race');
    // And one in two live courses: the first course's card was deleted and its
    // row has a description, the second course's card is live and its row has none.
    const hMoved = picture(keep, kTopic, 'moved', { deleteCard: true });
    db.prepare("UPDATE media_files SET description = ?, described_by = 'author' WHERE hash = ? AND project_id = ?").run(`${LEAK} old text`, hMoved, keep);
    const other = project('Second live course');
    picture(other, node(other, null, 'Second topic'), 'moved');
    // Each course declares its own language: the description is asked in the
    // language of the course whose card shows it.
    db.prepare("UPDATE projects SET content_language = 'de' WHERE id = ?").run(keep);
    db.prepare("UPDATE projects SET content_language = 'nl' WHERE id = ?").run(other);
    // Paper practice: an exercise and a marked attempt with its photo.
    const exercise = ins("INSERT INTO feed_items (node_id, kind, content, status) VALUES (?, 'practice', ?, 'ready')", lTopic,
        JSON.stringify({ prompt: `${LEAK} exercise`, reference_solution: `${LEAK} solution`, rubric: [{ criterion: `${LEAK} step`, points: 1 }] }));
    const attempt = ins("INSERT INTO paper_attempts (node_id, feed_item_id, image_hash, score, total, graded_by) VALUES (?, ?, ?, 0, 1, 'self')",
        lTopic, exercise, vaultStorage.put(jpegBytes(`${LEAK} photo`)).hash);
    // Placement: a probe ready to answer.
    const probe = ins("INSERT INTO placement_probes (project_id, state, targets, questions) VALUES (?, 'ready', ?, ?)", lc,
        JSON.stringify([{ node_id: lTopic }]),
        JSON.stringify([{ type: 'multiple_choice', node_id: lTopic, question: `${LEAK} probe question`, options: ['a', 'b'], answer: 0 }]));
    // A report naming a card of the course, with the card's text.
    ins(`INSERT INTO item_reports (kind, item_key, node_id, project_id, reason, item, created_at)
        VALUES ('card', 'card:999999', ?, ?, 'wrong', ?, '2026-01-01T00:00:00.000Z')`, lTopic, lc, JSON.stringify({ view: { front: `${LEAK} reported card` } }));
    // Mocks: a paper and a sitting of the course, and in the live course a
    // sitting with a part on a topic deleted before it is finished.
    const lPaper = mock.createPaper(lc, { title: `${LEAK} paper`, minutes: 60, parts: [{ question: '1', part: '', points: 10, nodeId: lTopic }] });
    const lSitting = mock.startSitting(lPaper.id, { now: 0 });
    const mTopic = node(keep, kPhase, 'Mock topic deleted');
    const kPaper = mock.createPaper(keep, { title: 'Keep paper', minutes: 60, parts: [
        { question: '1', part: '', points: 10, nodeId: mTopic }, { question: '2', part: '', points: 10, nodeId: kTopic }] });
    const kSitting = mock.startSitting(kPaper.id, { now: 0 });
    mock.stopWriting(kSitting.id, { now: 60_000 });
    for (const p of kPaper.parts) mock.setPartScore(kSitting.id, p.id, 10);

    const del = await call('DELETE', `/api/projects/${lc}`);
    const delTopic = await call('DELETE', `/api/nodes/${mTopic}`);
    ok('control: the course and the topic are deleted', del.status === 200 && delTopic.status === 200 && !!raw('projects', lc).deleted_at);

    // 1. Indexing. Embeddings on, against the stub.
    set.run('ai_ollama_url', `http://127.0.0.1:${stub.address().port}`);
    set.run('embedding_provider', 'ollama');
    set.run('embedding_model', 'stub-embed');
    set.run('embedding_enabled', 'true');
    const embedStatus = (id) => db.prepare('SELECT embedding_status FROM documents WHERE id = ?').pluck().get(id);
    if (vecAvailable) {
        healDocuments();
        reindexAll();
        indexDocument(deadIndex);
        const settled = await waitFor(() => embedStatus(liveIndex) === 'indexed');
        await new Promise(r => setTimeout(r, 300));
        ok('control: a live file waiting to be indexed is indexed', settled, `${embedStatus(liveIndex)}`);
        ok('a deleted course\'s file is never sent to the embedding model (heal, re-index all, a direct queue)',
            leaked() === 0 && embedStatus(deadIndex) !== 'indexed', `${leaked()} request(s) held its text; status ${embedStatus(deadIndex)}`);
        // Deleted while its one embedding call is out: the answer is dropped,
        // the file waits as pending for its Restore.
        const midTopic = node(keep, null, 'Mid-call topic');
        const midDoc = doc(keep, midTopic, 'midcall file');
        let deletedMidCall = false;
        onRequest = (body) => {
            if (deletedMidCall || !body.includes('midcall file')) return;
            deletedMidCall = true;
            SD.softDelete('nodes', midTopic);
        };
        indexDocument(midDoc);
        await waitFor(() => deletedMidCall, 5_000);
        await new Promise(r => setTimeout(r, 500));
        onRequest = null;
        const midVectors = db.prepare(`SELECT COUNT(*) FROM vec_chunks WHERE rowid IN
            (SELECT id FROM document_chunks WHERE document_id = ?)`).pluck().get(midDoc);
        ok('a file deleted while its embedding call is out keeps no vectors and waits as pending',
            deletedMidCall && midVectors === 0 && embedStatus(midDoc) === 'pending',
            `deleted mid-call ${deletedMidCall}, ${midVectors} vector(s), status ${embedStatus(midDoc)}`);
    } else console.log('        (sqlite-vec is not available here: the indexing rows are skipped)');

    // 2. PDF recovery.
    const recovery = (id) => db.prepare('SELECT recovery_status FROM documents WHERE id = ?').pluck().get(id);
    resumePendingRecovery();
    queueRecovery(deadPdf);
    const recovered = await waitFor(() => recovery(livePdf) !== 'pending');
    await new Promise(r => setTimeout(r, 300));
    ok('control: a live PDF waiting for recovery is run', recovered, `${recovery(livePdf)}`);
    ok('a deleted course\'s PDF is not run, and stays pending', recovery(deadPdf) === 'pending', `${recovery(deadPdf)}`);
    // A restart while its run was going, with no live file waiting: it waits
    // as pending for its Restore, and is not run.
    db.prepare("UPDATE documents SET recovery_status = 'running' WHERE id = ?").run(deadPdf);
    resumePendingRecovery();
    await new Promise(r => setTimeout(r, 300));
    ok('a deleted PDF caught running by a restart is pending again, and not run', recovery(deadPdf) === 'pending', `${recovery(deadPdf)}`);
    // Deleted after the run picked it up, while it is analysed: its bytes are
    // not a PDF, so the analysis fails, and the file must stay pending for its
    // Restore rather than be marked failed.
    const midTopic = node(keep, kPhase, 'Keep topic deleted mid-analysis');
    const midPdf = doc(keep, midTopic, 'Keep pdf deleted mid-analysis', { type: 'pdf', hash: vaultStorage.put(Buffer.from('Mid, not a pdf')).hash, recovery: 'pending' });
    const midHash = db.prepare('SELECT file_hash FROM documents WHERE id = ?').pluck().get(midPdf);
    const readBuffer = vaultStorage.readBuffer;
    let deletedMidAnalysis = false;
    // The run has read the live row; its topic is deleted as the bytes are read.
    vaultStorage.readBuffer = function (hash) {
        if (hash === midHash && !deletedMidAnalysis) deletedMidAnalysis = SD.softDelete('nodes', midTopic) > 0;
        return readBuffer.call(this, hash);
    };
    // Runs go one at a time, so a live file queued after it is marked failed
    // only once that run has settled: its outcome is read after that.
    const afterPdf = doc(keep, kTopic, 'Keep pdf queued after', { type: 'pdf', hash: vaultStorage.put(Buffer.from('After, not a pdf')).hash, recovery: 'pending' });
    let settled = false;
    try {
        queueRecovery(midPdf);
        queueRecovery(afterPdf);
        settled = await waitFor(() => recovery(afterPdf) === 'failed');
    } finally { vaultStorage.readBuffer = readBuffer; }
    ok('a PDF deleted while it is analysed stays pending, not failed', settled && deletedMidAnalysis && recovery(midPdf) === 'pending',
        `run settled ${settled}, deleted mid-analysis ${deletedMidAnalysis}, ${recovery(midPdf)}`);

    // 3. Pictures: listed, counted, swept, described, served.
    const listedHashes = ((await call('GET', '/api/media-descriptions?limit=200')).json?.items || []).map(i => i.hash);
    ok('control: a live card\'s picture is listed', listedHashes.includes(hLive));
    ok('a picture of a deleted course, or of only a deleted card, is not listed', !listedHashes.includes(hCourse) && !listedHashes.includes(hCard));
    const stats = (await call('GET', `/api/media-descriptions/status?projectId=${lc}`)).json;
    ok('…nor counted', stats?.images === 0, JSON.stringify(stats));
    const pending = pendingDescriptions().map(p => p.hash);
    ok('…nor queued for the description sweep', pending.includes(hLive) && !pending.includes(hCourse) && !pending.includes(hCard), JSON.stringify(pending));
    const described = await describeMedia(hCourse, { model: 'stub' });
    ok('…nor sent to a vision model when asked for by its hash', !described.ok && described.reason === 'no such media' && leaked() === 0, JSON.stringify(described));
    const twice = await describeMedia(hTwice, { model: 'stub' });
    ok('a picture also in a live course is described from the live course\'s row, not the deleted one\'s',
        twice.reason !== 'already described' && twice.reason !== 'no such media' && !String(twice.description ?? '').includes(LEAK), JSON.stringify(twice));
    // AI on for this one call, so its request reaches the stub and its prompt
    // can be read; the stub's answer is no description, so nothing is stored.
    const sentBefore = sent.length;
    const closedPort = process.env.AI_BASE_URL;
    process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
    set.run('ai_enabled', 'true');
    const moved = await describeMedia(hMoved, { model: 'stub' });
    // While the model works on a picture, the live course's author writes its
    // description. The author's text wins, and the model's answer must not
    // land on the deleted course's row and report itself stored.
    const raceRow = (p) => db.prepare('SELECT description, described_by FROM media_files WHERE hash = ? AND project_id = ?').get(hRace, p);
    const priorHook = onRequest;
    chatReply = 'A red circle on a white background, with a black arrow pointing at it from the left side.';
    onRequest = () => db.prepare("UPDATE media_files SET description = 'Written by the author', described_by = 'author' WHERE hash = ? AND project_id = ?").run(hRace, raceCourse);
    const raced = await describeMedia(hRace, { model: 'stub' });
    onRequest = priorHook;
    chatReply = null;
    set.run('ai_enabled', 'false');
    process.env.AI_BASE_URL = closedPort;
    ok('a description an author wrote while the model worked wins, and the deleted course\'s row is left as it was',
        raced.reason === 'already described' && raced.description === 'Written by the author' && !raceRow(lc)?.description,
        `${JSON.stringify(raced)} deleted row ${JSON.stringify(raceRow(lc))}`);
    ok('…and one in two live courses from the row of the course whose card shows it',
        moved.reason !== 'already described' && moved.reason !== 'no such media' && !String(moved.description ?? '').includes(LEAK), JSON.stringify(moved));
    const askedIn = sent.slice(sentBefore).join('\n');
    ok('…and asked in that course\'s language, not the first row\'s',
        askedIn.includes('Write the description in Dutch') && !askedIn.includes('Write the description in German'),
        askedIn ? askedIn.match(/Write the description in \w+/)?.[0] ?? 'no language line' : `no request reached the stub: ${JSON.stringify(moved)}`);
    const served = async (h) => [(await call('GET', `/api/media/${h}`)).status, (await call('GET', `/api/media/${h}/info`)).status];
    ok('control: a live card\'s picture is served', (await served(hLive)).every(s => s === 200));
    ok('…and one of a deleted course or of only a deleted card is a 404', [...await served(hCourse), ...await served(hCard)].every(s => s === 404),
        JSON.stringify([await served(hCourse), await served(hCard)]));
    const twiceInfo = await call('GET', `/api/media/${hTwice}/info`);
    ok('a picture also in a live course reads its info from the live course\'s row, not the deleted one\'s',
        twiceInfo.status === 200 && twiceInfo.json?.project_id === keep && !twiceInfo.text.includes(LEAK),
        `${twiceInfo.status} ${twiceInfo.text.slice(0, 200)}`);

    // A sitting the learner can open again shows each question as it was
    // asked, picture included, after its bank was deleted: the study it
    // records still counts, so the record still reads. Kept records are a
    // mastery check's or quiz's (`sitting_reviews`) and a course mock's parts.
    const bankPicture = (p, n, name) => {
        const { hash } = mediaStorage.put(jpegBytes(`${name} bank picture bytes`));
        ins("INSERT INTO media_files (project_id, hash, filename, mime, kind, size) VALUES (?, ?, ?, 'image/png', 'image', 20)", p, hash, `${name}.png`);
        const question = { type: 'multiple_choice', question: `${name}?`, options: ['a', 'b'], correct_answer: 'a', media: [{ hash, kind: 'image', name: `${name}.png` }] };
        const bank = ins('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)', n, `${name} bank`, JSON.stringify([question]));
        return { hash, bank, question };
    };
    const kept = (n, question) => {
        const ev = ins("INSERT INTO mastery_evidence (node_id, evidence_type, score, total) VALUES (?, 'quiz', 1, 1)", n);
        ins('INSERT INTO sitting_reviews (evidence_id, items) VALUES (?, ?)', ev, JSON.stringify([{ question, answer: 'a', correct: true }]));
    };
    const sat = bankPicture(keep, kTopic, 'sat');
    kept(kTopic, sat.question);
    const mocked = bankPicture(keep, kTopic, 'mocked');
    const paper = ins("INSERT INTO exam_papers (project_id, title, minutes, source) VALUES (?, 'From this course', 5, 'course')", keep);
    ins("INSERT INTO exam_paper_parts (paper_id, position, question, part, points, node_id, item) VALUES (?, 0, '1', '', 1, ?, ?)", paper, kTopic, JSON.stringify(mocked.question));
    ok('control: a bank\'s picture is served while the bank is live', (await served(sat.hash)).every(s => s === 200));
    SD.softDelete('quizzes', sat.bank);
    SD.softDelete('quizzes', mocked.bank);
    ok('a picture of a deleted bank is still served to the kept record of a sitting that asked it',
        (await served(sat.hash)).every(s => s === 200), JSON.stringify(await served(sat.hash)));
    ok('…and to a course mock that asked it', (await served(mocked.hash)).every(s => s === 200), JSON.stringify(await served(mocked.hash)));
    // The same file in a deleted course too, that row first: a kept record of
    // the live course reads the live course's own row and description.
    const { hash: twinHash } = mediaStorage.put(jpegBytes('twin sat bank picture bytes'));
    ins("INSERT INTO media_files (project_id, hash, filename, mime, kind, size, description, described_by) VALUES (?, ?, 'twin.png', 'image/png', 'image', 20, ?, 'author')",
        lc, twinHash, `${LEAK} deleted course's description`);
    ins("INSERT INTO media_files (project_id, hash, filename, mime, kind, size, description, described_by) VALUES (?, ?, 'twin.png', 'image/png', 'image', 20, 'Live course text', 'author')",
        keep, twinHash);
    kept(kTopic, { ...sat.question, media: [{ hash: twinHash, kind: 'image', name: 'twin.png' }] });
    const twinInfo = await call('GET', `/api/media/${twinHash}/info`);
    ok('…its info read from the live course\'s row, never a deleted course\'s copy',
        twinInfo.status === 200 && twinInfo.json?.project_id === keep && twinInfo.json?.description === 'Live course text' && !twinInfo.text.includes(LEAK),
        `${twinInfo.status} ${twinInfo.text.slice(0, 200)}`);
    const listedNow = ((await call('GET', '/api/media-descriptions?limit=200')).json?.items || []).map(i => i.hash);
    const queuedNow = pendingDescriptions().map(p => p.hash);
    ok('…but neither is listed or queued for a description, as no live card or bank shows them',
        [sat.hash, mocked.hash].every(h => !listedNow.includes(h) && !queuedNow.includes(h)), JSON.stringify({ listedNow, queuedNow }));
    const unasked = bankPicture(keep, kTopic, `${LEAK}-unasked`);
    ok('control: a live bank\'s picture is queued for a description', pendingDescriptions().map(p => p.hash).includes(unasked.hash));
    SD.softDelete('quizzes', unasked.bank);
    ok('a picture only a deleted bank showed, asked in no sitting, is a 404 and not queued',
        (await served(unasked.hash)).every(s => s === 404) && !pendingDescriptions().map(p => p.hash).includes(unasked.hash),
        JSON.stringify(await served(unasked.hash)));
    const { hash: goneHash } = mediaStorage.put(jpegBytes(`${LEAK} sat bank picture bytes`));
    ins("INSERT INTO media_files (project_id, hash, filename, mime, kind, size) VALUES (?, ?, 'gone.png', 'image/png', 'image', 20)", lc, goneHash);
    kept(lTopic, { ...sat.question, media: [{ hash: goneHash, kind: 'image', name: 'gone.png' }] });
    ok('a sitting of a deleted course does not serve its pictures', (await served(goneHash)).every(s => s === 404), JSON.stringify(await served(goneHash)));
    const elsewhere = project('Course that never showed it');
    kept(node(elsewhere, null, 'Topic'), { ...sat.question, media: [{ hash: goneHash, kind: 'image', name: 'gone.png' }] });
    ok('…nor does a sitting of a course that holds no copy of the file', (await served(goneHash)).every(s => s === 404), JSON.stringify(await served(goneHash)));

    // 4. The course file carries only the files its live cards show.
    const bundle = await fetch(`${base}/api/export/${keep}/bundle`);
    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(Buffer.from(await bundle.arrayBuffer()));
    const media = Object.keys(zip.files).filter(f => f.startsWith('media/'));
    ok('control: the export carries a live card\'s picture', bundle.status === 200 && media.includes('media/keep-live.png'), JSON.stringify(media));
    ok('…and not one only a deleted card shows', !media.some(f => f.includes(LEAK)), JSON.stringify(media));

    // 5. Paper practice.
    const solution = await call('GET', `/api/paper/${exercise}/solution`);
    const selfGrade = await call('POST', `/api/paper/${exercise}/self-grade`, { metCount: 1 });
    const photo = await call('GET', `/api/paper/attempts/${attempt}/image`);
    ok('a deleted topic\'s exercise, its marking and its photo are 404s', solution.status === 404 && selfGrade.status === 404 && photo.status === 404
        && db.prepare('SELECT COUNT(*) FROM paper_attempts WHERE node_id = ?').pluck().get(lTopic) === 1,
        `${solution.status} ${selfGrade.status} ${photo.status}`);

    // 6. Placement.
    const evidence = (n, type) => db.prepare('SELECT COUNT(*) FROM mastery_evidence WHERE node_id = ? AND evidence_type = ?').pluck().get(n, type);
    const status = await call('GET', `/api/placement/${lc}`);
    const answer = await call('POST', `/api/placement/probe/${probe}/answer`, { questionIndex: 0, answer: 0 });
    const finish = await call('POST', `/api/placement/probe/${probe}/finish`);
    const discard = await call('DELETE', `/api/placement/${lc}`);
    ok('a deleted course\'s probe is not read, answered, finished or discarded',
        [status, answer, finish, discard].every(r => r.status === 404 && !r.text.includes(LEAK)),
        [status, answer, finish, discard].map(r => `${r.status} ${r.text.slice(0, 60)}`).join(' | '));
    ok('…and nothing is written for it', evidence(lTopic, 'placement') === 0
        && db.prepare('SELECT state FROM placement_probes WHERE id = ?').pluck().get(probe) === 'ready');

    // 7. Mocks.
    const sitting = await call('GET', `/api/mock-sittings/${lSitting.id}`);
    const again = await call('POST', `/api/mock-exams/papers/${lPaper.id}/sittings`, {});
    ok('a deleted course\'s mock and paper are 404s', sitting.status === 404 && again.status === 404 && !sitting.text.includes(LEAK),
        `${sitting.status} ${again.status}`);
    const finished = await call('POST', `/api/mock-sittings/${kSitting.id}/finish`, {});
    ok('finishing a mock writes no evidence for a topic deleted since', finished.status === 200
        && evidence(mTopic, 'mock') === 0 && evidence(kTopic, 'mock') === 1,
        `${finished.status} deleted ${evidence(mTopic, 'mock')} live ${evidence(kTopic, 'mock')}`);

    // 8. Reports.
    const reports = await call('GET', `/api/item-reports?projectId=${lc}`);
    ok('a deleted course\'s reports are not listed', reports.status === 200 && !reports.text.includes(LEAK)
        && !listReports({ includeSettled: true, limit: 200 }).some(r => JSON.stringify(r).includes(LEAK)), reports.text.slice(0, 200));

    // 9. A file of a deleted course is not removed outright: its Restore needs it.
    const gone = await call('DELETE', `/api/documents/${deadIndex}`);
    ok('deleting a deleted course\'s file by its id is a 404, and the file stays', gone.status === 404
        && !!db.prepare('SELECT 1 FROM documents WHERE id = ?').get(deadIndex), `${gone.status}`);

    // The Restore gives back what the delete held.
    const back = await call('POST', `/api/deleted/projects/${lc}/restore`);
    ok('control: the course is restored', back.status === 200);
    if (vecAvailable) {
        ok('…and its file is indexed again', await waitFor(() => embedStatus(deadIndex) === 'indexed'), `${embedStatus(deadIndex)}`);
    }
    ok('…and its PDF\'s recovery runs', await waitFor(() => recovery(deadPdf) !== 'pending'), `${recovery(deadPdf)}`);
    ok('…and its probe and its pictures are back', (await call('GET', `/api/placement/${lc}`)).status === 200
        && (await call('GET', `/api/media/${hCourse}`)).status === 200);
    set.run('embedding_enabled', 'false');
    stub.close();
}

server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
