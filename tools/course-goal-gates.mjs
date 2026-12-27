// tools/course-goal-gates.mjs — a course stays on the goal the learner typed:
// every call that writes its outline is shown that goal, in a fresh creation
// and in a continuation.
//
// Run:  node tools/course-goal-gates.mjs [--server <dir>]
//
// The outline is written level by level: the phase plan, then each phase's
// sections, then each section's topics (one batched call per phase, a call per
// section where the batch is not tried or missed one). The learner's goal is
// what keeps a narrow course narrow ("English grammar" must not grow
// vocabulary, listening and speaking phases). A level that is shown only the
// model's own ~40-word summary of the course, and not the goal, is free to
// widen it: the summary of "I want to improve my English grammar" already
// read "in both writing and speaking". This asserts, against the REAL routes
// on a scratch library and a stub model on loopback (nothing billed, nothing
// leaves the machine), that:
//
//   1. in a fresh creation, the learner's goal reaches the phase plan, every
//      phase's sections call, every batched topics call and every per-section
//      topics call, and each of those calls carries the rule that keeps the
//      level inside the goal; a section the batched call missed gets its
//      own call, which sees the goal too; the summary call is told to name
//      nothing the goal did not ask for;
//   2. a creation that stopped with a phase unwritten and is carried on with
//      POST /api/ai/continue-creation (the only path that writes AI topics
//      into a course that already exists) shows the same goal to every call
//      it makes, read back from the project, not from the stopped run;
//   3. a learner who typed no goal: the description the identity step wrote
//      is what every level sees, in the creation and in the continuation;
//   4. the search for links: the calls that write a topic's search queries and
//      the call that picks its links see the goal, in a creation and for one
//      topic on demand; the query calls are told to keep the learner out of the
//      query, and a course with no goal names none;
//   5. a goal the identity step rewrote keeps the learner's own words beside
//      the rewrite, in the project and in every outline call, and so does a
//      wish typed as the name; words the rewrite already holds are not said
//      twice;
//   6. a run stopped at ANY call after the project exists and then carried on
//      asks every later call exactly what the unbroken run asked it: the
//      planning notes, the summary, the size, the parts of the files. Only the
//      batch of a phase that already has some topics differs, and it names
//      them. A goal edited in between gets new notes.
//
// The goal is found by its exact text, chosen so no prompt template could
// contain it by accident; the stub's summary never repeats it, so a call that
// only sees the summary fails.
//
// `--server <dir>` runs the same cases against another copy of server/ (the
// pre-change code, e.g. `git archive origin/main server src | tar -x -C temp/head`,
// then `--server temp/head/server`). On that code the goal already reached the
// phase plan and the topics calls, so those "is shown the goal" checks pass
// there too and only guard against a regression.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';

const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const B = argOf('--server')
    ? pathToFileURL(resolve(argOf('--server')) + '/').href
    : new URL('../server/', import.meta.url).href;

const scratch = mkdtempSync(join(tmpdir(), 'course-goal-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 400)}` : ''}`); }
};

// ---- the stub model -------------------------------------------------------------
const stage = (system, user) =>
    system.includes('review the name and description') ? 'identity'
    : system.includes('Write out your thoughts') ? 'thinking'
    : system.includes('Summarize this learning project') ? 'summary'
    : system.includes('decide what shape a new course takes') ? 'shape'
    : system.includes('top-level categories') ? 'categories'
    : system.includes('Create sub-topics (elements)') ? 'elements'
    : system.includes('for EVERY topic') ? 'sub_batch'
    : system.includes('detailed sub-elements (leaf nodes)') ? 'sub_one'
    : system.includes('You choose study links') ? 'links'
    : user.includes('For EACH topic, write 2 concise') ? 'queries_section'
    : user.includes('Generate exactly 3 concise') ? 'queries_topic'
    : 'other';
const OUTLINE = ['categories', 'elements', 'sub_batch', 'sub_one'];

// What the identity step writes when the learner typed no goal.
const WRITTEN_GOAL = 'Zq-written: the grammar of English sentences, and nothing beside it.';

// What it writes over a goal it judged not good enough, and a name for a wish.
const REWRITE = 'Zq-rewrite: a course on English tenses and clauses for an exam.';
const SHORT_NAME = 'English Grammar';
// 'keep', 'rewrite' (the description), 'wish' (the name too), or a rewrite's own text.
let identityMode = 'keep';

const NOTES = 'Zq-notes: tenses first, then clauses.';
const EDITED_GOAL = 'Zq-edited: only the past tenses.';
const NEW_NOTES = 'Zq-new-notes: the past tenses alone.';
// Case 6 plans a 'full' course of two phases, which no count of phases says.
let planSize = 'small';

// The phase "Clauses" has ONE section, so its topics come from the
// per-section call (a batch is not tried for one); "Tenses" has two and is
// batched.
function answer(st, user) {
    if (st === 'identity') {
        if (identityMode !== 'keep') return JSON.stringify({
            keep_name: identityMode !== 'wish', name: SHORT_NAME, keep_description: false,
            description: ['rewrite', 'wish'].includes(identityMode) ? REWRITE : identityMode, reason: 'not good enough',
        });
        const typed = /Learner's description:\n"""([\s\S]*?)"""/.exec(user)?.[1] || '';
        return typed.trim() && typed.trim() !== '(empty)'
            ? JSON.stringify({ keep_name: true, name: '', keep_description: true, description: '', reason: 'both are good' })
            : JSON.stringify({ keep_name: true, name: '', keep_description: false, description: WRITTEN_GOAL, reason: 'no description' });
    }
    if (st === 'shape') return JSON.stringify({ shape: 'phased' });
    if (st === 'thinking') return user.includes(EDITED_GOAL) ? NEW_NOTES : NOTES;
    // A summary that widens the goal, as a real one did.
    if (st === 'summary') return 'A course on English: reading, writing, speaking and listening.';
    if (st === 'categories') return JSON.stringify({ size: planSize, categories: [
        { title: 'Tenses', description: 'Verb tenses', sections: [1, 2] },
        { title: 'Clauses', description: 'Joining clauses', sections: [3] },
    ] });
    if (st === 'elements') return JSON.stringify({ elements: user.includes('Learning Phase: Clauses') ? [
        { title: 'Relative clauses', description: 'who, which, that', sections: [3] },
    ] : [
        { title: 'Present tenses', description: 'Simple and continuous', sections: [1] },
        { title: 'Past tenses', description: 'Simple and continuous', sections: [2] },
    ] });
    if (st === 'sub_batch') {
        const listed = [...user.matchAll(/^\d+\. (.+?)(?: — .*)?$/gm)].map(m => m[1]).filter(t => t !== batchMisses);
        return JSON.stringify({ topics: listed.map(title => ({
            element: title,
            subElements: [{ title: `${title}: form`, description: 'Form' }, { title: `${title}: use`, description: 'Use' }],
        })) });
    }
    if (st === 'sub_one') {
        const topic = /CURRENT TOPIC to expand: (.+)/.exec(user)?.[1]?.trim() || 'Topic';
        return JSON.stringify({ subElements: [
            { title: `${topic}: form`, description: 'Form' },
            { title: `${topic}: use`, description: 'Use' },
        ] });
    }
    if (st === 'queries_section') {
        const listed = [...user.matchAll(/^\d+\. (.+?)(?: — .*)?$/gm)].map(m => m[1]);
        return JSON.stringify(listed.map(title => [`${title} explained`]));
    }
    if (st === 'queries_topic') return JSON.stringify(['grammar explained']);
    if (st === 'links') return JSON.stringify([...user.matchAll(/^URL: (.+)$/gm)].slice(0, 1).map(m => ({ title: 'A page', url: m[1], type: 'article' })));
    return null;
}

// Stops the run inside the first call it is true of: `(call) => boolean`.
let stopAt = null;
// Calls told to answer with something unreadable: `(stage, user) => boolean`.
let unreadable = () => false;
// A section the batched topics call leaves out of its answer, or null.
let batchMisses = null;
let calls = [];

const stub = createServer((req, res) => {
    // The learner's own SearXNG, for the search for links.
    if (req.url.startsWith('/search?')) {
        const q = new URL(req.url, 'http://stub').searchParams.get('q');
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ results: [{ title: q, url: `https://grammar-pages.org/${encodeURIComponent(q)}`, content: 'A page.' }] }));
    }
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
        if (req.url.endsWith('/models')) {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ data: [{ id: 'stub-model' }] }));
        }
        const body = JSON.parse(raw || '{}');
        const msgs = body.messages || [];
        const system = msgs.find(m => m.role === 'system')?.content || '';
        const user = msgs.filter(m => m.role === 'user').map(m => m.content).join('\n');
        const st = stage(system, user);
        const call = { st, system, user };
        calls.push(call);
        if (stopAt?.(call)) {
            stopAt = null;
            // Never answered: the run is stopped inside this call.
            void fetch(`${base}/api/ai/cancel-creation`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
            return;
        }
        const content = unreadable(st, user) ? 'Hello from the stub model.' : answer(st, user);
        if (content == null) {
            res.writeHead(400, { 'content-type': 'application/json' });
            return res.end('{"error":{"message":"stub: not part of this gate"}}');
        }
        if (body.stream) {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
            res.write('data: [DONE]\n\n');
            return res.end();
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 20 } }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

// The built-in search engines are never reached from a gate: only loopback is.
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
    const { hostname } = new URL(typeof input === 'string' ? input : input.url ?? String(input));
    return hostname === '127.0.0.1' ? realFetch(input, init) : Promise.reject(new Error('gate: outside host refused'));
};

// DuckDuckGo is asked 3 to 6 random seconds apart (ai.js ddgSearch), and here it
// is never reached: the only wait that is no whole number of milliseconds.
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => realTimeout(fn, ms >= 3000 && ms <= 6000 && !Number.isInteger(ms) ? 0 : ms, ...args);

// ---- the real app on a scratch library ------------------------------------------
const { default: db } = await import(`${B}database.js`);
const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
setSetting.run('ai_enabled', 'true');
setSetting.run('creation_find_resources', 'false');   // no web search from a gate
setSetting.run('embedding_enabled', 'false');
setSetting.run('ui_language', 'en');
const { createApp } = await import(`${B}app.js`);

const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

async function stream(route, body) {
    const res = await fetch(`${base}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const frames = [];
    for (const block of (await res.text()).split('\n\n')) if (block.startsWith('data: ')) frames.push(JSON.parse(block.slice(6)));
    return frames;
}
const titlesOf = (id) => db.prepare('SELECT title FROM nodes WHERE project_id = ? AND is_note = 0 ORDER BY id').all(id).map(n => n.title);

/** Every outline call in `list` shows `goal`, and carries the scope rule; by stage. */
function checkCalls(label, list, goal, stages) {
    for (const st of stages) {
        const of = list.filter(c => c.st === st);
        ok(`${label}: at least one ${st} call was made`, of.length > 0, JSON.stringify(list.map(c => c.st)));
        if (!of.length) continue;
        const missing = of.filter(c => !c.user.includes(goal));
        ok(`${label}: every ${st} call (${of.length}) is shown the goal`, missing.length === 0,
            missing.map(c => c.user.slice(0, 160)).join(' | '));
        const unruled = of.filter(c => !/GOAL SCOPE:/.test(c.system));
        ok(`${label}: every ${st} call carries the rule that keeps it inside the goal`, unruled.length === 0,
            unruled.map(c => c.system.slice(0, 120)).join(' | '));
    }
}

const TYPED_GOAL = 'Zq-typed: only my English grammar, tenses and clauses.';

// ---- 1. a fresh creation ----------------------------------------------------------
console.log('\n=== a fresh creation: every outline call sees the goal ===');
unreadable = () => false; calls = [];
let frames = await stream('/api/ai/create-project', { name: 'English', description: TYPED_GOAL, content_language: 'en' });
let done = frames.find(f => f.phase === 'complete');
ok('the run completes', !!done, JSON.stringify(frames.find(f => f.phase === 'error')));
const freshId = done?.projectId;
ok('its outline: 2 phases, 3 sections, 6 topics', freshId && titlesOf(freshId).length === 11, JSON.stringify(freshId && titlesOf(freshId)));
checkCalls('creation', calls, TYPED_GOAL, OUTLINE);
const summaries = calls.filter(c => c.st === 'summary');
ok('the summary call is told to name nothing the goal did not ask for',
    summaries.length > 0 && summaries.every(c => /name no skill or area they did not ask for/.test(c.system)),
    summaries.map(c => c.system.slice(0, 200)).join(' | '));

console.log('\n=== a section the batched topics call missed: its own call sees the goal ===');
batchMisses = 'Past tenses'; calls = [];
frames = await stream('/api/ai/create-project', { name: 'English 1b', description: TYPED_GOAL, content_language: 'en' });
batchMisses = null;
done = frames.find(f => f.phase === 'complete');
ok('the run completes', !!done, JSON.stringify(frames.find(f => f.phase === 'error')));
ok('the missed section is filled by its own call', done && titlesOf(done.projectId).includes('Past tenses: form'), JSON.stringify(done && titlesOf(done.projectId)));
const fallback = calls.filter(c => c.st === 'sub_one' && c.user.includes('CURRENT TOPIC to expand: Past tenses'));
ok('that call was made', fallback.length === 1, String(fallback.length));
checkCalls('missed by the batch', fallback, TYPED_GOAL, ['sub_one']);

// ---- 2. stopped with a phase unwritten, then carried on --------------------------
console.log('\n=== a stopped creation carried on: the continuation sees the goal ===');
unreadable = (st, user) => st === 'elements' && user.includes('Learning Phase: Clauses');
calls = [];
frames = await stream('/api/ai/create-project', { name: 'English 2', description: TYPED_GOAL, content_language: 'en' });
const stoppedId = frames.findLast(f => f.projectId)?.projectId;
ok('the first run stops with the second phase empty', !!frames.find(f => f.phase === 'error') && stoppedId
    && !titlesOf(stoppedId).includes('Relative clauses'), JSON.stringify(stoppedId && titlesOf(stoppedId)));
unreadable = () => false; calls = [];
frames = await stream('/api/ai/continue-creation', { projectId: stoppedId });
ok('the continuation completes', !!frames.find(f => f.phase === 'complete'), JSON.stringify(frames.find(f => f.phase === 'error')));
ok('…and writes the missing phase', titlesOf(stoppedId).includes('Relative clauses: form'), JSON.stringify(titlesOf(stoppedId)));
checkCalls('continuation', calls, TYPED_GOAL, ['elements', 'sub_one']);

// ---- 3. no goal typed: the identity step's description ---------------------------
console.log('\n=== no goal typed: the description the identity step wrote ===');
unreadable = (st, user) => st === 'elements' && user.includes('Learning Phase: Clauses');
calls = [];
frames = await stream('/api/ai/create-project', { name: 'English grammar', description: '', content_language: 'en' });
const untypedId = frames.findLast(f => f.projectId)?.projectId;
ok('the first run stops with the second phase empty', !!frames.find(f => f.phase === 'error') && untypedId
    && !titlesOf(untypedId).includes('Relative clauses'), JSON.stringify(untypedId && titlesOf(untypedId)));
checkCalls('creation, no goal typed', calls, WRITTEN_GOAL, ['categories', 'elements', 'sub_batch']);
unreadable = () => false; calls = [];
frames = await stream('/api/ai/continue-creation', { projectId: untypedId });
ok('the continuation completes', !!frames.find(f => f.phase === 'complete'), JSON.stringify(frames.find(f => f.phase === 'error')));
checkCalls('continuation, no goal typed', calls, WRITTEN_GOAL, ['elements', 'sub_one']);

// ---- 4. the search for links -----------------------------------------------------
console.log('\n=== the search for links sees the goal ===');
setSetting.run('searxng_url', `http://127.0.0.1:${stub.address().port}`);
const LINK_CALLS = ['queries_section', 'queries_topic', 'links'];
const goalMissing = (list, goal) => list.filter(c => !c.user.includes(goal)).map(c => c.user.slice(0, 200)).join(' | ');
setSetting.run('creation_find_resources', 'true');
// One section's plan is unreadable, so its topics each plan their own queries.
unreadable = (st, user) => st === 'queries_section' && user.includes('Relative clauses');
calls = [];
frames = await stream('/api/ai/create-project', { name: 'English 4', description: TYPED_GOAL, content_language: 'en' });
unreadable = () => false;
done = frames.find(f => f.phase === 'complete');
ok('the run completes, with links', done?.stats?.resources > 0, JSON.stringify(done?.stats || frames.find(f => f.phase === 'error')));
for (const st of LINK_CALLS) {
    const of = calls.filter(c => c.st === st);
    ok(`creation: every ${st} call (${of.length}) is shown the goal`, of.length > 0 && of.every(c => c.user.includes(TYPED_GOAL)), goalMissing(of, TYPED_GOAL));
    if (st !== 'links') ok(`creation: every ${st} call is told to keep the learner out of a query`,
        of.every(c => /never anything about the learner/i.test(c.user)), of[0]?.user);
}
const oneTopic = db.prepare("SELECT id FROM nodes WHERE project_id = ? AND title = 'Past tenses: use'").get(done.projectId).id;
calls = [];
const found = await fetch(`${base}/api/ai/nodes/${oneTopic}/find-resources`, { method: 'POST' });
ok('links for one topic on demand: found', found.ok, String(found.status));
for (const st of ['queries_topic', 'links']) {
    const of = calls.filter(c => c.st === st);
    ok(`on demand: the ${st} call is shown the goal`, of.length === 1 && of[0].user.includes(TYPED_GOAL), goalMissing(of, TYPED_GOAL));
}
// No goal and no usable identity: the row's description is the course's name, which is no goal.
unreadable = (st) => st === 'identity'; calls = [];
frames = await stream('/api/ai/create-project', { name: 'English grammar', description: '', content_language: 'en' });
unreadable = () => false;
const linkish = calls.filter(c => LINK_CALLS.includes(c.st));
ok('a course with no goal: its link calls name none', linkish.length > 0 && !linkish.some(c => /goal|learner wants/i.test(c.user)),
    linkish.find(c => /goal|learner wants/i.test(c.user))?.user);
setSetting.run('creation_find_resources', 'false');

// ---- 5. the learner's own words ---------------------------------------------------
console.log('\n=== a rewritten goal keeps the learner\'s own words ===');
const OWN = 'Zq-own: i wanna finally get tenses + clauses, exam in june!!';
const descriptionOf = (id) => db.prepare('SELECT description FROM projects WHERE id = ?').get(id)?.description ?? '';
identityMode = 'rewrite'; calls = [];
frames = await stream('/api/ai/create-project', { name: 'English 5', description: OWN, content_language: 'en' });
let id5 = frames.find(f => f.phase === 'complete')?.projectId;
ok('the course says the rewrite, then the learner\'s words as typed', descriptionOf(id5) === `${REWRITE}\n\n${OWN}`, descriptionOf(id5));
checkCalls('rewritten goal', calls, OWN, OUTLINE);
ok('and the calls see the rewrite too', calls.filter(c => OUTLINE.includes(c.st)).every(c => c.user.includes(REWRITE)));
const WISH = 'Zq-wish I want to learn English grammar for my visa interview';
identityMode = 'wish'; calls = [];
frames = await stream('/api/ai/create-project', { name: WISH, description: '', content_language: 'en' });
id5 = frames.find(f => f.phase === 'complete')?.projectId;
ok('a wish typed as the name stays in the course when the name is rewritten',
    db.prepare('SELECT name FROM projects WHERE id = ?').get(id5)?.name === SHORT_NAME && descriptionOf(id5) === `${REWRITE}\n\n${WISH}`, descriptionOf(id5));
checkCalls('wish as the name', calls, WISH, OUTLINE);
identityMode = `This course is for one aim: ${OWN} It covers both parts.`;
frames = await stream('/api/ai/create-project', { name: 'English 5c', description: OWN, content_language: 'en' });
id5 = frames.find(f => f.phase === 'complete')?.projectId;
ok('words the rewrite already holds are not said twice', descriptionOf(id5) === identityMode, descriptionOf(id5));
identityMode = 'keep';

// ---- 6. stopped anywhere, then carried on ------------------------------------------
console.log('\n=== a run stopped at any call asks the same of every later call ===');
planSize = 'full';
/** Which call of the outline this is: its stage and what it writes for. */
const keyOf = (c) => `${c.st}|${(
    c.st === 'sub_one' ? /CURRENT TOPIC to expand: (.+)/.exec(c.user)
    : ['elements', 'sub_batch'].includes(c.st) ? /Learning Phase: (.+?) — /.exec(c.user)
    : c.st === 'queries_section' ? /Section "(.+?)"/.exec(c.user)
    : c.st === 'links' ? /^Topic: "(.+)"$/m.exec(c.user) : null)?.[1] ?? ''}`;
const BEFORE_PROJECT = ['identity', 'shape', 'thinking'];
const isCreation = (c) => c.st !== 'other';
/** Where two texts part, for a failure line. */
const firstDiff = (a, b) => {
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    return `…${a.slice(Math.max(0, i - 40), i + 120)} ≠ …${b.slice(Math.max(0, i - 40), i + 120)}`;
};
const contextTable = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'creation_context'").get();
const keptOf = (id) => (contextTable ? db.prepare('SELECT * FROM creation_context WHERE project_id = ?').get(id) : undefined);

/** A file as the dialog staged it, its contents from bookmarks the stored text cannot give back. */
let books = 0;
function stageBook() {
    const id = `book-${++books}`;
    const pages = ['Present forms are used for habits.', 'Past forms are used for finished events.', 'A relative clause adds a fact.'];
    let content = '';
    const at = [];
    pages.forEach((text, i) => {
        content += `${i ? '\n' : ''}-- ${i + 1} of 3 --\n`;
        at.push(content.length);
        content += `${text} ${'More about it. '.repeat(30)}`;
    });
    const map = {
        title: 'The Grammar Book', titleFrom: 'info', method: 'bookmarks', pages: 3,
        // The second part ends on the page the third begins on.
        sections: ['Bookmark one', 'Bookmark two', 'Bookmark three'].map((title, i) => ({
            depth: 0, title, from: i + 1, to: Math.min(i + 2, 3), start: at[i], end: at[i + 1] ?? content.length,
        })),
    };
    db.prepare(`INSERT INTO staged_documents (id, title, original_filename, file_type, content, page_count, source_map, created_at)
        VALUES (?, 'scan-0041', 'scan-0041.pdf', 'pdf', ?, 3, ?, ?)`).run(id, content, JSON.stringify(map), new Date().toISOString());
    return [id];
}

async function everyStop(label, body, { files = false, links = false, only = null } = {}) {
    setSetting.run('creation_find_resources', String(links));
    const make = () => stream('/api/ai/create-project', { content_language: 'en', ...body, ...(files ? { documentIds: stageBook() } : {}) });
    calls = [];
    let run = await make();
    const whole = calls.filter(isCreation);
    const wholeId = run.find(f => f.phase === 'complete')?.projectId;
    ok(`${label}: the unbroken run completes`, !!wholeId, JSON.stringify(run.find(f => f.phase === 'error')));
    if (contextTable) ok(`${label}: and keeps nothing for a continuation`, !keptOf(wholeId), JSON.stringify(keptOf(wholeId)));
    const asked = new Map(whole.map(c => [keyOf(c), c]));
    const stops = [...asked.keys()].filter(k => !BEFORE_PROJECT.includes(k.split('|')[0]) && (!only || only(k)));
    for (const stop of stops) {
        calls = [];
        stopAt = (c) => keyOf(c) === stop;
        run = await make();
        const id = run.findLast(f => f.projectId)?.projectId;
        const cancelled = run.some(f => f.phase === 'cancelled');
        calls = [];
        run = await stream('/api/ai/continue-creation', { projectId: id });
        const later = calls.filter(isCreation);
        const wrong = [];
        for (const c of later) {
            const same = asked.get(keyOf(c));
            if (!same) { wrong.push(`${keyOf(c)} was never asked by the unbroken run`); continue; }
            if (c.user !== same.user) wrong.push(`${keyOf(c)}: ${firstDiff(c.user, same.user)}`);
            else if (c.system !== same.system) wrong.push(`${keyOf(c)}, rules: ${firstDiff(c.system, same.system)}`);
        }
        ok(`${label}: stopped at ${stop.replace('|', ' ').trim()}, the ${later.length} later calls are the unbroken run's`,
            cancelled && !!run.find(f => f.phase === 'complete') && later.length > 0 && !wrong.length,
            wrong[0] || JSON.stringify([cancelled, run.at(-1)]));
        ok(`${label}: …and the outline is the same`, JSON.stringify(titlesOf(id).sort()) === JSON.stringify(titlesOf(wholeId).sort()), JSON.stringify(titlesOf(id)));
        if (contextTable) ok(`${label}: …and nothing is kept once it is whole`, !keptOf(id));
    }
    setSetting.run('creation_find_resources', 'false');
}
const inFortyDays = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
await everyStop('typed goal', { name: 'English 6', description: TYPED_GOAL });
await everyStop('with a date', { name: 'English 6b', description: TYPED_GOAL, deadline: inFortyDays });
await everyStop('from a file', { name: 'English 6c', description: TYPED_GOAL }, { files: true });
await everyStop('links', { name: 'English 6d', description: TYPED_GOAL }, {
    links: true, only: k => ['queries_section|Past tenses', 'links|Relative clauses: use'].includes(k),
});
unreadable = (st) => st === 'identity';
await everyStop('no goal at all', { name: 'English grammar', description: '' });
unreadable = () => false;

console.log('\n=== a phase half written: the batch for the rest names what the phase has ===');
// Three sections, the first with its topic: the other two are asked together.
calls = []; stopAt = (c) => c.st === 'categories';
frames = await stream('/api/ai/create-project', { name: 'English 7', description: TYPED_GOAL, content_language: 'en' });
const half = frames.findLast(f => f.projectId).projectId;
const addNode = db.prepare("INSERT INTO nodes (project_id, parent_id, title, description, position, generated_by) VALUES (?, ?, ?, 'x', ?, '{}')");
const halfPhase = addNode.run(half, null, 'Tenses', 0).lastInsertRowid;
const sectionIds = ['Future tenses', 'Present tenses', 'Past tenses'].map((title, i) => addNode.run(half, halfPhase, title, i).lastInsertRowid);
addNode.run(half, sectionIds[0], 'will and going to', 0);
calls = [];
frames = await stream('/api/ai/continue-creation', { projectId: half });
const partial = calls.filter(c => c.st === 'sub_batch');
ok('one batch, for the two empty sections', partial.length === 1 && /^1\. Present tenses/m.test(partial[0].user) && !/^\d\. Future tenses/m.test(partial[0].user), partial[0]?.user);
ok('it names the section that is written, and its topic', /Future tenses: will and going to/.test(partial[0]?.user || ''), partial[0]?.user);

console.log('\n=== a goal edited after the stop: the plan notes are written for the new one ===');
calls = []; stopAt = (c) => c.st === 'categories';
frames = await stream('/api/ai/create-project', { name: 'English 8', description: TYPED_GOAL, content_language: 'en' });
const editedId = frames.findLast(f => f.projectId).projectId;
db.prepare('UPDATE projects SET description = ? WHERE id = ?').run(EDITED_GOAL, editedId);
calls = [];
frames = await stream('/api/ai/continue-creation', { projectId: editedId });
const plan8 = calls.find(c => c.st === 'categories')?.user || '';
ok('the phase plan reads notes for the edited goal, never the old ones', plan8.includes(EDITED_GOAL) && plan8.includes(NEW_NOTES) && !plan8.includes(NOTES), plan8);
ok('and the course completes', !!frames.find(f => f.phase === 'complete'), JSON.stringify(frames.at(-1)));

await new Promise(r => server.close(r));
await new Promise(r => stub.close(r));
console.log(`\n${pass} passed, ${fail} failed`);
try { db.close(); rmSync(scratch, { recursive: true, force: true }); } catch { /* swept by the OS */ }
process.exit(fail ? 1 : 0);
