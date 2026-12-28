// tools/task-restart-gates.mjs — work the app was in the middle of when it
// stopped is listed as stopped after the restart, and starting it again writes
// nothing twice.
//
// Run:  node tools/task-restart-gates.mjs [--server <dir>]
//
// The task list lived in memory only, so a server that stopped mid-task (an
// update, a crash, a closed laptop) came back with an empty dock: a course
// creation or an assistant turn the learner was waiting on was simply gone.
// Every task a person started is now kept on disk while it runs
// (server/taskStore.js), and one left running or queued is shown at the next
// start as stopped, with a keyed sentence, until the learner dismisses it.
//
// This kills a REAL server process (a child of this one, on a scratch library,
// talking to a stub model on loopback: nothing billed, nothing leaves the
// machine) in the middle of a course creation and an assistant turn, starts it
// again on the same library, and asserts:
//
//   1. both tasks are listed as stopped: an error with `interrupted` on its
//      record and the keyed line, the course's id on the creation, and the
//      conversation and question on the assistant turn (the panel's Try again
//      reads them);
//   2. the course offers Continue creating, and continuing it builds the same
//      tree an uninterrupted creation builds, with no topic written twice;
//   3. asking the assistant turn again answers the question already on
//      screen: one question row, one answer, not a second copy of the question;
//   4. a dismissed record stays gone after another restart, and one not yet
//      dismissed is still there;
//   5. importing the store marks nothing; a question too long for the record
//      leaves the record its conversation, and the question out whole;
//   6. a record the store could not delete is not lost: a dismiss is refused
//      and can be tried again, and a finished task's is deleted by the next write.
//
// `--server <dir>` runs the same steps against another copy of server/ (the
// pre-change code, e.g. `git archive origin/main server | tar -x -C temp/head`),
// which is expected to fail 1, 3 and 4.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };

// ---- the child: one server process on the library it is given ----------------
// Its environment is set here, in-process, from the arguments, before anything
// that reads it is imported: never from the shell that started it.
if (argv[0] === '--child') {
    const cfg = JSON.parse(argv[1]);
    Object.assign(process.env, cfg.env);
    const { default: db } = await import(`${cfg.serverDir}database.js`);
    const set = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    set.run('ai_enabled', 'true');
    set.run('creation_find_resources', 'false');   // no web search from a gate
    set.run('embedding_enabled', 'false');
    set.run('ai_web_search', 'off');
    set.run('ui_language', 'en');
    const { createApp } = await import(`${cfg.serverDir}app.js`);
    const server = createServer(createApp());
    server.listen(0, '127.0.0.1', () => console.log(`LISTENING ${server.address().port}`));
    await new Promise(() => { });
}

// ---- the store child: one process writing or reading the task store alone ------
// `save` writes the given task as created; `peek` only imports the store and
// prints every row's status; `read` is the next start, which opens the store
// (marking what the last process left) and prints the stopped records.
if (argv[0] === '--store-child') {
    const cfg = JSON.parse(argv[1]);
    Object.assign(process.env, cfg.env);
    const { taskStore } = await import(`${cfg.serverDir}taskStore.js`);
    if (cfg.action === 'save') taskStore.save(cfg.task);
    else if (cfg.action === 'peek' || cfg.action === 'peek-app') {
        if (cfg.action === 'peek-app') await import(`${cfg.serverDir}app.js`);
        const { default: db } = await import(`${cfg.serverDir}database.js`);
        console.log(`STATUSES ${JSON.stringify(db.prepare('SELECT id, status FROM ai_tasks').all())}`);
    } else {
        taskStore.open?.();
        console.log(`STORED ${JSON.stringify(taskStore.interrupted())}`);
    }
    process.exit(0);
}

const SERVER_DIR = argOf('--server')
    ? pathToFileURL(resolve(argOf('--server')) + '/').href
    : new URL('../server/', import.meta.url).href;

const scratch = mkdtempSync(join(tmpdir(), 'task-restart-gates-'));

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 400)}` : ''}`); }
};

// ---- the stub model -------------------------------------------------------------
// The course stages as tools/creation-timeout-gates.mjs answers them; an
// assistant answer is a short sentence. A stage in `stall` is never answered,
// and `onStall` hears it.
const stage = (system, user) =>
    system.includes('review the name and description') ? 'identity'
    : system.includes('Write out your thoughts') ? 'thinking'
    : system.includes('Summarize this learning project') ? 'summary'
    : system.includes('top-level categories') ? 'categories'
    : system.includes('Create sub-topics (elements)') ? 'elements'
    : system.includes('for EVERY topic') ? 'sub_batch'
    : system.includes('detailed sub-elements (leaf nodes)') ? 'sub_one'
    : user.includes('What makes a wave') ? 'assistant'
    : 'other';

function answer(st, user) {
    if (st === 'identity') return JSON.stringify({ keep_name: true, name: '', keep_description: true, description: '', reason: 'both are good' });
    if (st === 'thinking') return 'Plan: waves first, then light.';
    if (st === 'summary') return 'A course on waves and light.';
    if (st === 'categories') return JSON.stringify({ categories: [
        { title: 'Waves', description: 'What a wave is' },
        { title: 'Light', description: 'Light as a wave' },
    ] });
    if (st === 'elements') return JSON.stringify({ elements: user.includes('Learning Phase: Light') ? [
        { title: 'Describing light', description: 'Rays and wavefronts' },
        { title: 'Lenses and mirrors', description: 'Images' },
    ] : [
        { title: 'Describing a wave', description: 'Amplitude, wavelength, frequency' },
        { title: 'Wave behaviour', description: 'Reflection, refraction, interference' },
    ] });
    if (st === 'sub_batch') {
        const listed = [...user.matchAll(/^\d+\. (.+?)(?: — .*)?$/gm)].map(m => m[1]);
        return JSON.stringify({ topics: listed.map(title => ({
            element: title,
            subElements: [{ title: `${title}: the idea`, description: 'The idea' }, { title: `${title}: in practice`, description: 'Practice' }],
        })) });
    }
    if (st === 'sub_one') return JSON.stringify({ subElements: [{ title: 'One leaf', description: 'One' }] });
    if (st === 'assistant') return 'A wave carries energy from place to place without carrying matter.';
    return 'NONE';
}


// Which calls the stub leaves unanswered: `(stage, n)` with n the stage's
// call count, 1 for its first call. `onStall` hears each one it holds.
let stallIf = () => false;
let onStall = () => { };
// Which stages the stub refuses at once (HTTP 401, never retried).
let refuseIf = () => false;
let calls = {};
const held = new Set();
const stub = createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
        if (req.url.endsWith('/models')) {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ data: [{ id: 'stub-model' }] }));
        }
        const body = JSON.parse(raw || '{}');
        const msgs = body.messages || [];
        const text = (m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
        const system = msgs.filter(m => m.role === 'system').map(text).join('\n');
        const user = msgs.filter(m => m.role === 'user').map(text).join('\n');
        const st = stage(system, user);
        calls[st] = (calls[st] || 0) + 1;
        if (refuseIf(st)) {
            res.writeHead(401, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ error: { message: 'stub refuses this key' } }));
        }
        if (stallIf(st, calls[st])) {
            held.add(res);
            res.on('close', () => held.delete(res));
            onStall(st);
            return;
        }
        const content = answer(st, user);
        if (body.stream) {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
            res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
            res.write('data: [DONE]\n\n');
            return res.end();
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 20 } }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));

const childEnv = {
    DB_PATH: join(scratch, 'test.db'),
    VAULT_ROOT: join(scratch, 'vault'),
    DATA_DIR: scratch,
    AI_PROVIDER: 'openai',
    AI_BASE_URL: `http://127.0.0.1:${stub.address().port}/v1`,
    AI_MODEL: 'stub-model',
    AI_API_KEY: 'stub-key',
};

/** Start a server process on the scratch library; resolves with its handle. */
async function startServer() {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--child', JSON.stringify({ env: childEnv, serverDir: SERVER_DIR })], {
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    child.stderr.on('data', d => { log += d; });
    const port = await new Promise((resolvePort, reject) => {
        const timer = setTimeout(() => reject(new Error(`server did not start: ${log.slice(-800)}`)), 60000);
        createInterface({ input: child.stdout }).on('line', (line) => {
            log += `${line}\n`;
            const m = /^LISTENING (\d+)$/.exec(line);
            if (m) { clearTimeout(timer); resolvePort(Number(m[1])); }
        });
        child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited (${code}): ${log.slice(-800)}`)); });
    });
    const base = `http://127.0.0.1:${port}`;
    return {
        get: (path) => fetch(`${base}${path}`).then(r => r.json()),
        post: (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        del: (path) => fetch(`${base}${path}`, { method: 'DELETE' }).then(r => r.json()),
        /** One file through the real upload route; its attachment row. */
        upload: async (name, text) => {
            const form = new FormData();
            form.append('files', new Blob([text], { type: 'text/plain' }), name);
            const r = await fetch(`${base}/api/ai/attachments`, { method: 'POST', body: form });
            return (await r.json().catch(() => null))?.attachments?.[0] ?? null;
        },
        /** Killed outright, as a crash or a closed laptop ends it: no shutdown code runs. */
        kill: () => new Promise(r => {
            if (child.exitCode !== null) return r();
            child.once('exit', r);
            child.kill('SIGKILL');
        }),
    };
}

/** SSE frames of a response, read to its end. */
async function frames(res) {
    const text = await res.text();
    return text.split('\n\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6)));
}

const INTERRUPTED_KEY = 'The app stopped before this finished.';
const COURSE = 'Waves and Light';
const QUESTION = 'What makes a wave a wave?';

// ---- a creation nothing stops: the tree to compare with ------------------------
console.log('\n=== a creation nothing stops ===');
let srv = await startServer();
const control = await frames(await srv.post('/api/ai/create-project', { name: 'Control course', description: 'Waves, then light as a wave.', content_language: 'en' }));
const controlId = control.find(f => f.phase === 'complete')?.projectId;
ok('the control creation completes', !!controlId, JSON.stringify(control.find(f => f.phase === 'error')));
const titlesOf = async (s, id) => (await s.get(`/api/projects/${id}/nodes`)).filter(n => !n.is_note).map(n => `${n.parent_id == null ? '' : '·'}${n.title}`).sort();
const controlTitles = controlId ? await titlesOf(srv, controlId) : [];
ok(`its tree: 2 phases × 2 sections × 2 topics = 14 nodes (got ${controlTitles.length})`, controlTitles.length === 14);

// ---- the server stops under two tasks -------------------------------------------
console.log('\n=== the app stops in the middle of a creation and an assistant turn ===');
calls = {};
// The assistant's answer is never sent (its question row is written by then);
// the course's second sections call is never answered (the first phase is
// written by then).
stallIf = (st, n) => st === 'assistant' || (st === 'elements' && n >= 2);
const holding = (want) => new Promise(r => { const seen = new Set(); onStall = (st) => { seen.add(st); if (want.every(w => seen.has(w))) r(); }; });
const bothHeld = holding(['assistant', 'elements']);
// The question carries a file, so asking it again must keep that file.
const notes = await srv.upload('wave-notes.txt', 'A wave is a disturbance that moves energy.');
ok('the question\'s file uploads', Number.isInteger(notes?.id), JSON.stringify(notes));
srv.post('/api/ai/assistant/stream', { message: QUESTION, context: {}, attachments: notes ? [notes.id] : [] }).then(r => r.text()).catch(() => null);
srv.post('/api/ai/create-project', { name: COURSE, description: 'Waves, then light as a wave.', content_language: 'en' }).then(r => r.text()).catch(() => null);
await Promise.race([bothHeld, new Promise(r => setTimeout(r, 60000))]);
const before = await srv.get('/api/tasks');
ok('both tasks are running when the app stops', ['today_chat', 'create_project'].every(kind => before.some(t => t.kind === kind && t.status === 'running')),
    JSON.stringify(before.map(t => [t.kind, t.status])));
// The control's settled task is still listed beside it: the running one is this course.
const courseId = before.find(t => t.kind === 'create_project' && t.status === 'running')?.projectId ?? null;
ok('the course being created already has its row', courseId != null && courseId !== controlId, String(courseId));
await srv.kill();
for (const res of held) res.destroy();
stallIf = () => false;

// ---- after the restart -----------------------------------------------------------
console.log('\n=== after the restart ===');
srv = await startServer();
let list = await srv.get('/api/tasks');
const course = list.find(t => t.kind === 'create_project' && t.projectId !== controlId);
const turn = list.find(t => t.kind === 'today_chat');
for (const [name, t] of [['the creation', course], ['the assistant turn', turn]]) {
    ok(`${name} is listed`, !!t, JSON.stringify(list.map(x => [x.kind, x.status])));
    ok(`${name} is an error, not running`, t?.status === 'error', t?.status);
    ok(`${name}'s record says the app stopped under it`, t?.failure?.interrupted === true, JSON.stringify(t?.failure)?.slice(0, 300));
    ok(`${name}'s line is the keyed sentence`, t?.errorKey === INTERRUPTED_KEY && t?.error === INTERRUPTED_KEY, JSON.stringify({ key: t?.errorKey, error: t?.error }));
    ok(`${name} keeps where it came from`, !!t?.failure?.origin?.surface, JSON.stringify(t?.failure?.origin));
}
ok('the creation keeps its course and its name', course?.projectId === courseId && courseId != null && course?.label === COURSE, JSON.stringify({ projectId: course?.projectId, courseId, label: course?.label }));
ok('…and leads back to that course', course?.failure?.origin?.surface === 'project' && course?.failure?.origin?.projectId === courseId, JSON.stringify(course?.failure?.origin));
ok('the assistant turn keeps its conversation and question (the panel\'s Try again reads them)',
    Number.isInteger(turn?.meta?.conversationId) && turn?.meta?.message === QUESTION, JSON.stringify(turn?.meta));

// Neither dismissed nor continued: another restart keeps both.
await srv.kill();
srv = await startServer();
list = await srv.get('/api/tasks');
ok('after another restart both are still there, still stopped',
    [course, turn].every(x => list.some(t => t.id === x?.id && t.status === 'error' && t.failure?.interrupted === true)), JSON.stringify(list.map(t => [t.kind, t.status])));

// Continue creating: the safe retry of a course.
const offer = courseId ? await srv.get(`/api/ai/continue-creation/${courseId}`) : null;
ok('the course offers Continue creating', offer?.canContinue === true, JSON.stringify(offer));
const cont = courseId ? await frames(await srv.post('/api/ai/continue-creation', { projectId: courseId })) : [];
ok('continuing it completes', cont.some(f => f.phase === 'complete'), JSON.stringify(cont.find(f => f.phase === 'error')));
list = await srv.get('/api/tasks');
ok('its stopped record leaves the list: the new run took over', !list.some(t => t.id === course?.id), JSON.stringify(list.map(t => [t.kind, t.status])));
const courseTitles = courseId ? await titlesOf(srv, courseId) : [];
ok(`the continued course has the control's tree, nothing written twice (${courseTitles.length} nodes)`,
    JSON.stringify(courseTitles) === JSON.stringify(controlTitles), JSON.stringify(courseTitles));

// Ask the turn again, as the panel's Try again does.
// The conversation from the library itself, so this is asked even where the
// record does not say which (the only one there is).
const convId = (await srv.get('/api/ai/conversations'))[0]?.id;
ok('the turn\'s record names that conversation', turn?.meta?.conversationId === convId, JSON.stringify({ record: turn?.meta?.conversationId, convId }));
const filesOn = (msgs) => msgs.find(m => m.role === 'user' && m.content === QUESTION)?.attachments?.length ?? 0;
ok('the stopped question still has its file', filesOn(convId ? await srv.get(`/api/ai/conversations/${convId}/messages`) : []) === 1);
// A retry the provider refuses before it writes anything leaves the
// question as it was, its file with it: it is not this retry's to drop.
refuseIf = (st) => st === 'assistant';
const refused = convId ? await frames(await srv.post('/api/ai/assistant/stream', { message: QUESTION, conversationId: convId, context: {} })) : [];
refuseIf = () => false;
ok('a refused retry ends in an error', refused.some(f => f.error) && !refused.some(f => f.done), JSON.stringify(refused.slice(-1)));
const afterRefusal = convId ? await srv.get(`/api/ai/conversations/${convId}/messages`) : [];
ok('…and the question is still there, once', afterRefusal.filter(m => m.role === 'user' && m.content === QUESTION).length === 1,
    JSON.stringify(afterRefusal.map(m => [m.role, m.content.slice(0, 30)])));
ok('…with its file', filesOn(afterRefusal) === 1, JSON.stringify(afterRefusal.map(m => m.attachments)));
const again = convId ? await frames(await srv.post('/api/ai/assistant/stream', { message: QUESTION, conversationId: convId, context: {} })) : [];
ok('asking again is answered', again.some(f => f.done), JSON.stringify(again.find(f => f.error)));
const rows = convId ? await srv.get(`/api/ai/conversations/${convId}/messages`) : [];
ok('the answered question still has its file', filesOn(rows) === 1, JSON.stringify(rows.map(m => m.attachments)));
const asked = rows.filter(m => m.role === 'user' && m.content === QUESTION).length;
ok(`the question is in the conversation once, not twice (${asked})`, asked === 1, JSON.stringify(rows.map(m => [m.role, m.content.slice(0, 30)])));
ok('…followed by its one answer', rows.length === 2 && rows[1]?.role === 'assistant', JSON.stringify(rows.map(m => m.role)));

// ---- dismissed stays dismissed ------------------------------------------------
console.log('\n=== a dismissed record and a continued one, across another restart ===');
if (turn) await srv.del(`/api/tasks/${turn.id}`);
list = await srv.get('/api/tasks');
ok('the dismissed record leaves the list', !list.some(t => t.id === turn?.id));
await srv.kill();
srv = await startServer();
list = await srv.get('/api/tasks');
ok('after another restart it is still gone', !list.some(t => t.id === turn?.id), JSON.stringify(list.map(t => [t.kind, t.status])));
ok('and so is the one of the course that was continued', !list.some(t => t.id === course?.id),
    JSON.stringify(list.map(t => [t.kind, t.status])));
ok('and nothing that finished is listed as stopped', !list.some(t => t.failure?.interrupted && t.id !== course?.id), JSON.stringify(list.map(t => [t.kind, t.id])));
await srv.kill();

// ---- a question too long for the record -----------------------------------------
// The record's meta has a size limit; past it, the record still names the
// conversation, and the question is left out whole, never cut (a retry is
// matched to the stored question by its exact words).
console.log('\n=== a stopped question too long for the record ===');
{
    const storeDir = mkdtempSync(join(scratch, 'store-'));
    const env = { DB_PATH: join(storeDir, 'store.db'), VAULT_ROOT: join(storeDir, 'vault'), DATA_DIR: storeDir };
    const runStore = (action, task) => new Promise((done, reject) => {
        const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--store-child', JSON.stringify({ env, serverDir: SERVER_DIR, action, task })],
            { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        child.stdout.on('data', d => { out += d; });
        child.stderr.on('data', d => { out += d; });
        child.on('exit', code => (code === 0 ? done(out) : reject(new Error(`store child exited ${code}: ${out.slice(-600)}`))));
    });
    const LONG = 'Why does a wave carry energy? '.repeat(800);
    const now = new Date().toISOString();
    await runStore('save', {
        id: 'long-q', kind: 'today_chat', label: 'Why does a wave carry energy?', origin: { surface: 'assistant' },
        publicMeta: { message: LONG, conversationId: 42, attachments: [], picked: true }, status: 'running', createdAt: now, startedAt: now,
    });
    // A process that only imports the store (a tool, a link test) is not a start:
    // a task another process is running must stay running.
    const peeked = JSON.parse(/^STATUSES (.*)$/m.exec(await runStore('peek'))?.[1] ?? '[]');
    ok('importing the store marks nothing: the running task is still running', peeked.some(r => r.id === 'long-q' && r.status === 'running'), JSON.stringify(peeked));
    const peekedApp = JSON.parse(/^STATUSES (.*)$/m.exec(await runStore('peek-app'))?.[1] ?? '[]');
    ok('…nor does importing the app (a link test): only creating it does', peekedApp.some(r => r.id === 'long-q' && r.status === 'running'), JSON.stringify(peekedApp));
    const out = await runStore('read');
    const rows = JSON.parse(/^STORED (.*)$/m.exec(out)?.[1] ?? '[]');
    const meta = rows.find(r => r.id === 'long-q')?.meta;
    ok(`the record keeps its conversation (${LONG.length} characters of question)`, meta?.conversationId === 42 && meta?.picked === true, JSON.stringify(meta));
    ok('…and leaves the question out whole, never cut', meta != null && !('message' in meta), JSON.stringify(meta)?.slice(0, 200));
    // What the assistant panel matches the conversation's last row against.
    ok('…keeping its first 200 characters, its length and a hash of the whole to name it by',
        meta?.messageHead === LONG.slice(0, 200) && meta?.messageLength === LONG.length && /^[0-9a-f]{16}$/.test(meta?.messageHash ?? ''),
        JSON.stringify({ head: meta?.messageHead?.length, length: meta?.messageLength }));
}

// ---- the store fails to delete a record ------------------------------------------
// tasks.js against a store whose delete throws while `failing` is set.
console.log('\n=== a record the store could not delete ===');
{
    const tasks = await import(`${SERVER_DIR}tasks.js`);
    const rows = new Map();
    let failing = false;
    const stopped = { id: 'stopped-1', kind: 'today_chat', label: 'An old question', origin: { surface: 'assistant' }, meta: { conversationId: 1 }, createdAt: '2026-01-01T00:00:00.000Z', interruptedAt: '2026-01-01T00:01:00.000Z' };
    // A project's own task the app stopped under, and one of a topic in that project.
    const deckRun = { ...stopped, id: 'stopped-2', kind: 'flashcards', label: 'A deck', projectId: 7, meta: null };
    const topicRun = { ...deckRun, id: 'stopped-3', nodeId: 70 };
    for (const r of [stopped, deckRun, topicRun]) rows.set(r.id, r);
    tasks.setTaskStore({
        save(task) { rows.set(task.id, task); },
        started() { }, project() { }, origin() { },
        drop(id) { if (failing) throw new Error('disk I/O error'); rows.delete(id); },
        interrupted() { return [stopped, deckRun, topicRun]; },
    });
    const listed = () => tasks.listTasks().some(t => t.id === stopped.id);
    ok('the stopped record is listed', listed());
    tasks.forgetFailed('word-list:7', { kind: 'flashcards', projectId: 7 });
    ok('work that starts again takes its own stopped record along, and no other', !rows.has(deckRun.id) && !tasks.listTasks().some(t => t.id === deckRun.id) && rows.has(topicRun.id) && listed());
    tasks.dismissTask(topicRun.id);
    failing = true;
    const refused = tasks.dismissTask(stopped.id);
    ok('a dismiss the store could not write is refused', refused?.ok === false && !!refused?.messageKey, JSON.stringify(refused));
    ok('…and the record stays listed, so it can be dismissed again', listed());
    failing = false;
    ok('dismissed again, it goes', tasks.dismissTask(stopped.id)?.ok === true && !listed() && !rows.has(stopped.id), JSON.stringify([...rows.keys()]));

    // A task that finished in this process has no stopped record to lose: its
    // dismiss goes through even while the store fails.
    const done = tasks.createTask({ kind: 'today_chat', label: 'Done', origin: { surface: 'assistant' }, run: async () => ({ text: 'ok' }) }).task;
    for (let i = 0; i < 100 && done.status !== 'done'; i++) await new Promise(r => setTimeout(r, 20));
    failing = true;
    ok('a finished task is dismissed even while the store fails', tasks.dismissTask(done.id)?.ok === true && !tasks.listTasks().some(t => t.id === done.id));
    failing = false;

    const run = (label) => tasks.createTask({ kind: 'today_chat', label, origin: { surface: 'assistant' }, run: async () => ({ text: 'ok' }) }).task;
    const settled = async (t) => { for (let i = 0; i < 100 && t.status !== 'done'; i++) await new Promise(r => setTimeout(r, 20)); return t.status; };
    failing = true;
    const first = run('First');
    await settled(first);
    ok('a task that finished while the delete failed is still on disk for now', rows.has(first.id));
    failing = false;
    const second = run('Second');
    await settled(second);
    ok('the next write to the store deletes it: it never comes back as stopped', !rows.has(first.id) && !rows.has(second.id), JSON.stringify([...rows.keys()]));

    // A failed course is announced by its row alone, so no clock takes it.
    console.log('\n=== a course that failed stays listed ===');
    const clock = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...rest) => clock(fn, ms >= 60_000 ? 1 : ms, ...rest);
    const creation = (projectId) => {
        const handle = tasks.registerExternal({ kind: 'create_project', label: 'Volcanoes', origin: { surface: 'projects' }, cancel: () => { } });
        if (projectId != null) handle.setProject(projectId, 'Volcanoes');
        return handle;
    };
    const has = (handle) => tasks.listTasks().some(t => t.id === handle.id);
    const [unmade, half, other, finished] = [creation(null), creation(71), creation(72), creation(73)];
    for (const handle of [unmade, half, other]) handle.fail('fetch failed');
    finished.finish();
    await new Promise(r => clock(r, 60));
    globalThis.setTimeout = clock;
    ok('past the time a finished one is cleared, the failed ones are still there', !has(finished) && has(unmade) && has(half) && has(other), JSON.stringify([finished, unmade, half, other].map(has)));
    const again = creation(71);
    ok('continuing that course drops its failed row and no other', !has(half) && has(again) && has(other) && has(unmade));
    again.finish();
    tasks.forgetFailedCreation(72);
    ok('...and so does deleting the course', !has(other) && has(unmade));
    ok('one with no course goes when it is dismissed', tasks.dismissTask(unmade.id)?.ok === true && !has(unmade));
}

await new Promise(r => stub.close(r));
try { rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a held file; the OS temp sweep gets it */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
