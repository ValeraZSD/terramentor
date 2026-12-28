// tools/course-goal-gates.mjs — a course stays on the goal the learner typed:
// every call that writes its outline is shown that goal, in a fresh creation
// and in a continuation.
//
// Run:  node tools/course-goal-gates.mjs [--server <dir>]
//
// The REAL routes on a scratch library, a stub model on loopback:
//   1. the goal and the rule that keeps a level inside it reach every outline call;
//   2. with no goal typed, every level sees the identity step's description;
//   3. the calls that write search queries and pick links see the goal, and a query keeps the learner out;
//   4. a rewritten goal, or a wish typed as the name, keeps the learner's words;
//   5. a run stopped at ANY call and carried on asks every later call what the unbroken run
//      asked, to the letter; a goal edited in between gets new notes.
//
// The goal is found by its exact text, chosen so no prompt template could
// contain it by accident; the stub's summary never repeats it, so a call that
// only sees the summary fails.
//
// `--server <dir>` runs the same cases against another copy of server/ (`git
// archive origin/main server src | tar -x -C temp/head`, `--server temp/head/server`).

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

// It starts at noon, so the day a dated course is planned from cannot turn meanwhile.
const RealDate = Date, shift = new Date().setUTCHours(12, 0, 0, 0) - Date.now(), noon = () => RealDate.now() + shift;
globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [noon()])); } static now() { return noon(); } };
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
const ECHOED_GOAL = 'Zq-echo: English tenses and clauses.';
const EDITED_GOAL = 'Zq-edited: only the past tenses.';
const NEW_NOTES = 'Zq-new-notes: the past tenses alone.';
const NEW_SUMMARY = 'Zq-new-summary: the past tenses.';
// Case 5 plans a 'full' course of two phases, which no count of phases says.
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
    if (st === 'summary' && user.includes(ECHOED_GOAL)) return ECHOED_GOAL;
    if (st === 'summary') return user.includes(EDITED_GOAL) ? NEW_SUMMARY : 'A course on English: reading, writing, speaking and listening.';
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
        const listed = [...user.matchAll(/^\d+\. (.+?)(?: — .*)?$/gm)].map(m => m[1]);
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
    if (st === 'queries_section') return JSON.stringify([...user.matchAll(/^\d+\. (.+?)(?: — .*)?$/gm)].map(m => [`${m[1]} explained`]));
    if (st === 'queries_topic') return JSON.stringify(['grammar explained']);
    if (st === 'links') return JSON.stringify([...user.matchAll(/^URL: (.+)$/gm)].slice(0, 1).map(m => ({ title: 'A page', url: m[1], type: 'article' })));
    return null;
}

let stopAt = null;
// Calls told to answer with something unreadable: `(stage, user) => boolean`.
let unreadable = () => false;
let calls = [];

const stub = createServer((req, res) => {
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
// DuckDuckGo's random 3 to 6 s wait (ai.js ddgSearch) is the only one that is no whole number of milliseconds.
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => realTimeout(fn, ms >= 3000 && ms <= 6000 && !Number.isInteger(ms) ? 0 : ms, ...args);

// ---- the real app on a scratch library ------------------------------------------
const { default: db } = await import(`${B}database.js`);
const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
setSetting.run('ai_enabled', 'true');
setSetting.run('creation_find_resources', 'false');   // no web search from a gate
setSetting.run('embedding_enabled', 'false');
setSetting.run('ui_language', 'en');
const { buildSourceMap } = await import(`${B}sourceMap.js`);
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

// ---- 2. no goal typed: the identity step's description ---------------------------
console.log('\n=== no goal typed: the description the identity step wrote ===');
calls = [];
await stream('/api/ai/create-project', { name: 'English grammar', description: '', content_language: 'en' });
checkCalls('creation, no goal typed', calls, WRITTEN_GOAL, ['categories', 'elements', 'sub_batch']);

// ---- 3. the search for links -----------------------------------------------------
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
// ---- 4. the learner's own words ---------------------------------------------------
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
identityMode = 'keep';
// ---- 5. stopped anywhere, then carried on ------------------------------------------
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
const keptOf = (id) => { try { return db.prepare('SELECT * FROM creation_context WHERE project_id = ?').get(id); } catch { return null; } };
/** A file as the dialog staged it, its contents from bookmarks the stored text cannot give back. */
let books = 0;
function stageBook(numbered) {
    const id = `book-${++books}`;
    const pages = numbered ? ['1. Present\nHabits.', '1.1 Simple\nHabits.\n1.2 Continuous\nNow.', 'A relative clause adds a fact.']
        : ['Present forms are used for habits.', 'Past forms are used for finished events.', 'A relative clause adds a fact.'];
    const at = [];
    let content = '';
    pages.forEach((text, i) => {
        at.push(content.length);
        content += `\n${text}${' More about it.'.repeat(numbered ? 2 : 30)}\n-- ${i + 1} of 3 --`;
    });
    content += `\n${' '.repeat(60)}`;
    const map = numbered ? buildSourceMap({ text: content, kind: 'pdf' }) : {
        title: 'The Grammar Book', titleFrom: 'info', method: 'bookmarks', pages: 3,
        sections: ['Bookmark one', 'Bookmark two', 'Bookmark three'].map((title, i) => ({
            depth: 0, title, from: i + 1, to: Math.min(i + 2, 3), start: at[i], end: at[i + 1] ?? content.length,
        })),
    };
    const add = db.prepare(`INSERT INTO staged_documents (id, title, original_filename, file_type, content, page_count, source_map, created_at)
        VALUES (?, 'scan-0041', 'scan-0041.pdf', 'pdf', ?, 3, ?, ?)`);
    add.run(`${id}-scan`, '\n-- 1 of 1 --', JSON.stringify({ ...map, method: 'none', sections: [] }), new Date().toISOString());
    add.run(id, content, JSON.stringify(map), new Date().toISOString());
    return [`${id}-scan`, id];
}

async function everyStop(label, body, { files = false, links = false, only = null, meanwhile = null } = {}) {
    setSetting.run('creation_find_resources', String(links));
    const make = () => stream('/api/ai/create-project', { content_language: 'en', ...body, ...(files ? { documentIds: stageBook(files === 'numbered') } : {}) });
    calls = [];
    let run = await make();
    const whole = calls.filter(isCreation);
    const wholeId = run.find(f => f.phase === 'complete')?.projectId;
    ok(`${label}: the unbroken run completes`, !!wholeId, JSON.stringify(run.find(f => f.phase === 'error')));
    ok(`${label}: and keeps nothing for a continuation`, !keptOf(wholeId));
    const asked = new Map(whole.map(c => [keyOf(c), c]));
    const stops = [...asked.keys()].filter(k => !BEFORE_PROJECT.includes(k.split('|')[0]) && (!only || only(k)));
    for (const stop of stops) {
        calls = [];
        stopAt = (c) => keyOf(c) === stop;
        run = await make();
        const id = run.findLast(f => f.projectId)?.projectId;
        const cancelled = run.some(f => f.phase === 'cancelled');
        meanwhile?.(id);
        calls = [];
        run = await stream('/api/ai/continue-creation', { projectId: id });
        for (const c of calls) c.user = c.user.replace(/\s*Zq-math\./g, '');
        const later = calls.filter(isCreation);
        const wrong = [];
        for (const c of later) {
            const same = asked.get(keyOf(c));
            if (c.user !== same?.user || c.system !== same.system) wrong.push(`${keyOf(c)}: ${same ? firstDiff(c.user + c.system, same.user + same.system) : 'never asked by the unbroken run'}`);
        }
        ok(`${label}: stopped at ${stop.replaceAll('|', ' ').trim()}, the ${later.length} later calls are the unbroken run's`,
            cancelled && !!run.find(f => f.phase === 'complete') && later.length > 0 && !wrong.length,
            wrong[0] || JSON.stringify([cancelled, run.at(-1)]));
        ok(`${label}: …the outline is the same, and nothing is kept`, String(titlesOf(id).sort()) === String(titlesOf(wholeId).sort()) && !keptOf(id), JSON.stringify(titlesOf(id)));
    }
    setSetting.run('creation_find_resources', 'false');
}
// PDF recovery writes a file's text again, with the same pages; here it is as long as it was.
const readAgain = (id) => db.prepare("UPDATE documents SET content = substr(replace(content, char(10) || '-- ', ' Zq-math.' || char(10) || '-- '), 1, length(content)) WHERE project_id = ?").run(id);
const partsLost = (id) => db.prepare('UPDATE creation_context SET parts = NULL WHERE project_id = ?').run(id);
const inElements = (k) => /^elements/.test(k);
const inFortyDays = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
await everyStop('typed goal', { name: 'English 6', description: TYPED_GOAL });
await everyStop('with a date', { name: 'English 6b', description: TYPED_GOAL, deadline: inFortyDays });
await everyStop('from a file', { name: 'English 6c', description: TYPED_GOAL }, { files: true });
await everyStop('from a file read again since', { name: 'English 6c2', description: TYPED_GOAL }, { files: true, meanwhile: readAgain, only: inElements });
await everyStop('from a file, parts known only by their ranges', { name: 'English 6c5', description: TYPED_GOAL }, { files: true, meanwhile: partsLost, only: k => k === 'elements|Clauses' });
await everyStop('a summary that repeats the goal', { name: 'English 6e', description: ECHOED_GOAL }, { only: k => /^(categories|elements)/.test(k) });
calls = []; await fetch(`${base}/api/ai/nodes/${db.prepare("SELECT MAX(n.id) AS id FROM nodes n JOIN projects p ON p.id = n.project_id WHERE p.name = 'English 6e'").get().id}/find-resources`, { method: 'POST' });
ok('...and links on demand are still shown it', ['queries_topic', 'links'].every(st => calls.find(c => c.st === st)?.user.includes(ECHOED_GOAL)), JSON.stringify(calls));
await everyStop('from numbered headings read again since', { name: 'English 6c3', description: TYPED_GOAL }, { files: 'numbered', meanwhile: readAgain, only: inElements });
await everyStop('links', { name: 'English 6d', description: TYPED_GOAL }, { links: true, only: k => ['queries_section|Past tenses', 'links|Relative clauses: use'].includes(k) });
await everyStop('no goal typed', { name: 'English grammar', description: '' });
await everyStop('no goal typed, from a file', { name: 'English 6f', description: '' }, { files: true, only: k => /^(categories|summary)/.test(k) });
unreadable = (st) => st === 'identity'; await everyStop('no goal at all', { name: 'English grammar', description: '' });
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

console.log('\n=== a name or goal edited after the stop: the notes and the summary are written for the new one ===');
calls = []; stopAt = (c) => c.st === 'categories';
frames = await stream('/api/ai/create-project', { name: 'English 8', description: TYPED_GOAL, content_language: 'en', documentIds: stageBook() });
const editedId = frames.findLast(f => f.projectId).projectId;
db.prepare('UPDATE projects SET description = ? WHERE id = ?').run(EDITED_GOAL, editedId);
// Stopped once more, between the new notes and the new summary.
stopAt = (c) => c.st === 'summary';
await stream('/api/ai/continue-creation', { projectId: editedId });
calls = [];
frames = await stream('/api/ai/continue-creation', { projectId: editedId });
const plan8 = calls.find(c => c.st === 'categories')?.user || '';
ok('the phase plan reads the notes and summary of the edited goal', [EDITED_GOAL, NEW_NOTES, NEW_SUMMARY].every(t => plan8.includes(t)) && !plan8.includes(NOTES), plan8);
ok('...and the edited goal is what may ask for part of the files', plan8.includes(`THE LEARNER TYPED: """${EDITED_GOAL}"""`), plan8);
ok('and the course completes', !!frames.find(f => f.phase === 'complete'), JSON.stringify(frames.at(-1)));
unreadable = (st) => st === 'identity'; stopAt = (c) => c.st === 'categories';
frames = await stream('/api/ai/create-project', { name: 'English 9', description: '', content_language: 'en', documentIds: stageBook() });
const addedId = frames.findLast(f => f.projectId).projectId;
db.prepare("UPDATE projects SET description = description || ' Zq-exam on 12 March.' WHERE id = ?").run(addedId);
const summed = descriptionOf(addedId);
calls = []; stopAt = null;
await stream('/api/ai/continue-creation', { projectId: addedId });
const plan9 = calls.find(c => c.st === 'categories')?.user || '';
ok('a line added to the description the app wrote: only that line is the learner\'s', summed.length > 40 && plan9.includes('THE LEARNER TYPED: """Zq-exam on 12 March."""'), `${summed} | ${plan9}`);
stopAt = (c) => c.st === 'categories';
frames = await stream('/api/ai/create-project', { name: 'English 10', description: '', content_language: 'en', documentIds: stageBook() });
const wishedId = frames.findLast(f => f.projectId).projectId;
db.prepare("UPDATE projects SET name = 'I want to learn only the tenses' WHERE id = ?").run(wishedId);
calls = []; stopAt = null;
await stream('/api/ai/continue-creation', { projectId: wishedId });
const plan10 = calls.find(c => c.st === 'categories')?.user || '';
ok('a wish typed as the new name is the learner\'s too', plan10.includes('THE LEARNER TYPED: """I want to learn only the tenses"""'), plan10);
unreadable = (st) => st === 'identity'; stopAt = (c) => c.st === 'summary';
frames = await stream('/api/ai/create-project', { name: 'Zq-old name', description: '', content_language: 'en' });
unreadable = () => false;
const renamedId = frames.findLast(f => f.projectId).projectId;
db.prepare("UPDATE projects SET name = 'Zq-new name' WHERE id = ?").run(renamedId);
calls = [];
stopAt = (c) => c.st === 'thinking' && !db.prepare("UPDATE projects SET description = 'Zq-typed' WHERE id = ?").run(renamedId).changes;
await stream('/api/ai/continue-creation', { projectId: renamedId });
stopAt = null;
ok('a description typed while the notes are written stays', descriptionOf(renamedId) === 'Zq-typed', descriptionOf(renamedId));
ok('a renamed course with no goal: its old name is not read as one', calls.length > 3 && !calls.some(c => c.user.includes('Zq-old')), calls.find(c => c.user.includes('Zq-old'))?.user);
// Finished by another copy of the library: the row goes at the next start, an unfinished course's stays.
for (const id of [freshId, half]) db.prepare("INSERT INTO creation_context (project_id, name, goal, notes) VALUES (?, 'x', 'x', 'x')").run(id);
db.prepare('UPDATE projects SET creation_finished = 0 WHERE id = ?').run(half);
await import(`${B}creationContext.js?next-start`);
ok('what was kept for a course finished elsewhere is gone at the next start', !keptOf(freshId) && !!keptOf(half));

await new Promise(r => server.close(r));
await new Promise(r => stub.close(r));
console.log(`\n${pass} passed, ${fail} failed`);
try { db.close(); rmSync(scratch, { recursive: true, force: true }); } catch { /* swept by the OS */ }
process.exit(fail ? 1 : 0);
