// tools/assistant-conversations-gates.mjs — one assistant, many conversations.
//
// Run:  node tools/assistant-conversations-gates.mjs [--library <terramentor.db>]
//
// There is one assistant. It takes the open topic's whole context from the
// page it is asked on, with no switch, and keeps a LIST of conversations
// instead of one thread that only Clear could reset. This asserts, against the
// REAL routes on a scratch library and a stub model on loopback (nothing
// billed, nothing leaves the machine):
//
//   1. a conversation's title is the first line of its first question, cut at
//      a word, and never empty for a real question;
//   2. the migration files the old global thread into one conversation and
//      each topic's tutor thread into one titled by the topic, loses no
//      message, frees the messages from their node (deleting the topic no
//      longer deletes them), and a second run changes nothing;
//   3. a turn asked with a topic open gets that topic's Overview, its next
//      topic WITH its id, and the teaching rules — and every library tool, with
//      no "Use docs" switch anywhere;
//   4. a turn with no conversation starts one (titled, remembering the topic),
//      a turn naming one continues it with ITS history and no other's, an
//      unknown id starts a new one rather than failing, and a first turn that
//      produced nothing takes its empty conversation with it;
//   5. the list is newest first, delete takes a conversation's messages, and
//      the tutor's routes are gone.
//
// `--library <path>` also runs the migration on a backup copy of a real
// library in a second process and checks every message landed somewhere.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const LIBRARY = argv.includes('--library') ? argv[argv.indexOf('--library') + 1] : null;

const scratch = mkdtempSync(join(tmpdir(), 'assistant-conversations-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 400)}` : ''}`); }
};

// ---- 1. titles --------------------------------------------------------------------
console.log('\n1. a conversation is titled by its first question');
const { conversationTitle, migrateToConversations, TITLE_MAX } = await import('../server/chatConversations.js');
ok('a short question is its own title', conversationTitle('What is entropy?') === 'What is entropy?');
ok('the first non-empty line, whitespace collapsed', conversationTitle('\n\n  Why   is the sky\tblue?\nsecond line') === 'Why is the sky blue?');
const long = conversationTitle('Explain the difference between the electric field and the electric potential around a charged sphere please');
ok(`a long one is cut at a word, within ${TITLE_MAX} characters, and says it was cut`,
    long.length <= TITLE_MAX + 1 && long.endsWith('…') && !/\s…$/.test(long) && 'Explain the difference between the electric field and the electric potential'.startsWith(long.slice(0, -1)), long);
ok('one unbroken word longer than the limit is cut, not dropped', conversationTitle('x'.repeat(200)).length === TITLE_MAX + 1);

// ---- stub model --------------------------------------------------------------------
const requests = [];
let failNext = false;
let downModel = null; // the model that answers 500, by name
let answerText = 'A stub answer.';
let refuseTools = false; // an endpoint without native tool calls
let replies = []; // streamed replies to give first, as [text, finish_reason]
const stub = createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
        if (req.url.endsWith('/models')) {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ data: [{ id: 'stub-model' }] }));
        }
        const body = JSON.parse(raw || '{}');
        requests.push(body);
        if (failNext) {
            res.writeHead(400, { 'content-type': 'application/json' });
            return res.end('{"error":{"message":"stub: refused on purpose"}}');
        }
        if (downModel && body.model === downModel) {
            res.writeHead(500, { 'content-type': 'application/json' });
            return res.end('{"error":{"message":"stub: down on purpose"}}');
        }
        if (refuseTools && body.tools) {
            res.writeHead(400, { 'content-type': 'application/json' });
            return res.end('{"error":{"message":"this model does not support tools"}}');
        }
        const [content, finish] = (body.stream && replies.shift()) || [answerText, 'stop'];
        if (body.stream) {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
            res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }] })}\n\n`);
            res.write('data: [DONE]\n\n');
            return res.end();
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 3 } }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

// ---- the real app on a scratch library -------------------------------------------
const { default: db } = await import('../server/database.js');
const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
setSetting.run('ai_enabled', 'true');
setSetting.run('embedding_enabled', 'false');
setSetting.run('ai_web_search', 'off');
setSetting.run('ui_language', 'en');
if (!/assistant-conversations-gates-/.test(process.env.DB_PATH)) throw new Error('refusing to run against a library that is not the scratch one');

const project = Number(db.prepare("INSERT INTO projects (name) VALUES ('Wave physics')").run().lastInsertRowid);
const addNode = (title, description, position) => Number(db.prepare(
    'INSERT INTO nodes (project_id, parent_id, title, description, position, status) VALUES (?, NULL, ?, ?, ?, ?)',
).run(project, title, description, position, 'not_started').lastInsertRowid);
const topicA = addNode('Standing waves', 'OVERVIEW-MARKER: nodes and antinodes on a string fixed at both ends.', 0);
const topicB = addNode('Doppler effect', 'The pitch of a moving source.', 1);

// ---- 2. migration ------------------------------------------------------------------
console.log('\n2. the migration files every old message into a conversation');
const oldRow = db.prepare("INSERT INTO chat_messages (node_id, project_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)");
oldRow.run(null, null, 'user', 'What should I do today?', '2026-09-01 10:00:00');
oldRow.run(null, null, 'assistant', 'Physics first.', '2026-09-01 10:00:05');
oldRow.run(topicA, project, 'user', 'Why do nodes not move?', '2026-09-02 09:00:00');
oldRow.run(topicA, project, 'assistant', 'Because the two waves cancel there.', '2026-09-02 09:00:09');
oldRow.run(topicA, project, 'user', 'And antinodes?', '2026-09-03 09:00:00');
oldRow.run(topicB, project, 'user', 'Is it like a siren?', '2026-09-04 09:00:00');
const before = db.prepare('SELECT COUNT(*) AS n FROM chat_messages').get().n;
const made = migrateToConversations(db);
const convs = db.prepare('SELECT * FROM chat_conversations ORDER BY id').all();
ok('three threads become three conversations', made === 3 && convs.length === 3, JSON.stringify(convs));
ok('no message is lost and every one is filed', db.prepare('SELECT COUNT(*) AS n FROM chat_messages').get().n === before
    && db.prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE conversation_id IS NULL').get().n === 0);
const tutorA = convs.find(c => c.node_id === topicA);
ok("a topic's tutor thread is titled by the topic and remembers it", tutorA?.title === 'Standing waves');
ok('the global thread is titled by its first question', convs.some(c => c.node_id == null && c.title === 'What should I do today?'));
ok('timestamps are ISO, from the first and last message', tutorA?.created_at === '2026-09-02T09:00:00.000Z' && tutorA?.updated_at === '2026-09-03T09:00:00.000Z', JSON.stringify(tutorA));
ok('messages no longer hang off their node', db.prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE node_id IS NOT NULL OR project_id IS NOT NULL').get().n === 0);
ok('a second run changes nothing', migrateToConversations(db) === 0 && db.prepare('SELECT COUNT(*) AS n FROM chat_conversations').get().n === 3);
const scratchTopic = addNode('Scratch topic', '', 9);
db.prepare('UPDATE chat_conversations SET node_id = ? WHERE id = ?').run(scratchTopic, tutorA.id);
db.prepare('DELETE FROM nodes WHERE id = ?').run(scratchTopic);
ok('deleting the topic keeps the conversation and its messages, and forgets the topic',
    db.prepare('SELECT node_id FROM chat_conversations WHERE id = ?').get(tutorA.id)?.node_id == null
    && db.prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE conversation_id = ?').get(tutorA.id).n === 3);
// The gate's own seeded threads go, so the route half starts from an empty list.
db.prepare('DELETE FROM chat_messages').run();
db.prepare('DELETE FROM chat_conversations').run();

// ---- routes --------------------------------------------------------------------------
const { createApp } = await import('../server/app.js');
const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

/** One assistant turn, read to its end. Returns the frames. */
async function ask(message, { conversationId, context } = {}) {
    requests.length = 0;
    const res = await fetch(`${base}/api/ai/assistant/stream`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message, conversationId, context, untyped: [], timeZone: 'UTC' }),
    });
    const text = await res.text();
    const frames = text.split('\n').filter(l => l.startsWith('data: ')).map(l => { try { return JSON.parse(l.slice(6)); } catch { return {}; } });
    return { status: res.status, frames, conversationId: frames.find(f => typeof f.conversationId === 'number')?.conversationId ?? null };
}
const list = async () => (await fetch(`${base}/api/ai/conversations`)).json();
const messagesOf = async (id) => (await fetch(`${base}/api/ai/conversations/${id}/messages`)).json();
const systemOf = (body) => (body?.messages || []).find(m => m.role === 'system')?.content || '';

console.log('\n3. a turn asked with a topic open knows the topic, with no switch');
const first = await ask('Why are there nodes?', { context: { view: 'workspace', projectId: project, nodeId: topicA } });
const answerCall = requests.find(r => r.stream) || requests[requests.length - 1];
const sys = systemOf(answerCall);
ok('the turn finished', first.status === 200 && first.frames.some(f => f.done), JSON.stringify(first.frames.slice(-2)));
ok("the topic's Overview reaches the prompt", sys.includes('OVERVIEW-MARKER'));
ok('the next topic is named WITH its id, so the answer can point at it', sys.includes(`Next topic in this project: Doppler effect (nodeId ${topicB})`));
ok('the teaching rules are in the prompt', /TEACHING\. When the learner asks about something they are learning/.test(sys));
const toolNames = (answerCall?.tools || []).map(t => t.function?.name);
ok('every library tool rides with it — listing and reading documents too', ['find_in_library', 'project_state', 'list_documents', 'read_document', 'read_topic'].every(n => toolNames.includes(n)), toolNames.join(', '));
ok('and no web tool while the web is off', !toolNames.includes('search_web'));

console.log('\n4. conversations: start, continue, keep apart');
let rows = await list();
ok('the first turn started a conversation and said which', first.conversationId != null && rows.length === 1 && rows[0].id === first.conversationId);
ok('titled by the question, remembering the topic it began on', rows[0].title === 'Why are there nodes?' && rows[0].nodeId === topicA && rows[0].nodeTitle === 'Standing waves', JSON.stringify(rows[0]));
ok('holding the question and the answer', rows[0].messageCount === 2);

const second = await ask('And antinodes?', { conversationId: first.conversationId });
const histSecond = (requests.find(r => r.stream)?.messages || []).map(m => m.content).join('\n');
ok('naming a conversation continues it', second.conversationId === first.conversationId && (await messagesOf(first.conversationId)).length === 4);
ok('with its own history in the prompt', histSecond.includes('Why are there nodes?'));

const third = await ask('Plan my week');
const histThird = (requests.find(r => r.stream)?.messages || []).map(m => m.content).join('\n');
rows = await list();
ok('no id starts a new conversation', third.conversationId != null && third.conversationId !== first.conversationId && rows.length === 2);
ok("which does not carry another conversation's history", !histThird.includes('Why are there nodes?'));
ok('the list is newest first', rows[0].id === third.conversationId, JSON.stringify(rows.map(r => r.id)));

const ghost = await ask('Hello again', { conversationId: 999999 });
ok('an unknown id starts a new conversation rather than failing', ghost.status === 200 && ghost.conversationId != null && ghost.conversationId !== 999999 && (await list()).length === 3);

failNext = true;
const failed = await ask('This one will fail');
failNext = false;
ok('a first turn that produced nothing takes its conversation with it',
    failed.frames.some(f => f.error) && (await list()).length === 3 && !(await list()).some(r => r.title === 'This one will fail'));

console.log('\n4b. an answer says which model wrote it, and what its setting change replaced');
{
    const isStub = (who) => who?.provider === 'openai' && who.model === 'stub-model' && who.host === '127.0.0.1';
    const done = second.frames.find(f => f.done);
    ok('the last frame names the model, its provider and its host', isStub(done?.answeredBy), JSON.stringify(done));
    const stored = await messagesOf(first.conversationId);
    ok('…and so does the stored answer, read back', stored.filter(m => m.role === 'assistant').every(m => isStub(m.answered_by)), JSON.stringify(stored.map(m => m.answered_by)));
    ok('a question names no model', stored.filter(m => m.role === 'user').every(m => m.answered_by == null));
    ok('…only the one it was sent to', stored.every(m => (m.role === 'user' ? isStub(m.asked_with) : m.asked_with == null)), JSON.stringify(stored.map(m => m.asked_with)));
    ok('the raw column stays on the server', stored.every(m => !('generated_by' in m)));
    {
        // Naming the model is the last step before the answer is stored.
        const { chatModelIdentity } = await import('../server/ai.js');
        let named = 'threw';
        try { named = chatModelIdentity(() => { throw new Error('no route'); }); } catch { /* checked below */ }
        ok('a model that cannot be named costs the name, never the answer', named === null, String(named));
    }
    setSetting.run('theme', 'light');
    answerText = 'Dark it is. [[set:theme:dark]]';
    const changed = await ask('Make it dark', { conversationId: first.conversationId });
    answerText = 'A stub answer.';
    ok('a setting change carries what it replaces, on the frame and on the stored row',
        changed.frames.find(f => f.done)?.settingsBefore?.theme === 'light' && (await messagesOf(first.conversationId)).at(-1).settings_before?.theme === 'light',
        JSON.stringify(changed.frames.find(f => f.done)));
    ok('…and an answer that changed nothing carries none', stored.every(m => m.settings_before == null) && done?.settingsBefore == null);
    const stamp = db.prepare("UPDATE chat_messages SET generated_by = ?, settings_before = ? WHERE conversation_id = ? AND role = 'assistant'");
    stamp.run('not json', '[1', first.conversationId);
    const broken = await messagesOf(first.conversationId);
    ok('an unreadable stamp reads as none, never as a failed chat', Array.isArray(broken) && broken.every(m => m.answered_by == null && m.settings_before == null));
    stamp.run(JSON.stringify({ provider: 'openai', model: 'old' }), null, first.conversationId);
    ok('a stamp from before hosts were kept has the model and no host',
        (await messagesOf(first.conversationId)).filter(m => m.role === 'assistant').every(m => m.answered_by?.model === 'old' && !m.answered_by.host));
    const st = await (await fetch(`${base}/api/ai/status`)).json();
    ok('the status names the model the chat is answered by', isStub(st.chatModel), JSON.stringify(st.chatModel));
}

console.log('\n4c. the model a question was sent to, beside the one that answered');
{
    // A model named in the environment overrules every list, so it is lifted here.
    const env = Object.fromEntries(['AI_PROVIDER', 'AI_BASE_URL', 'AI_MODEL', 'AI_API_KEY'].map(k => [k, process.env[k]]));
    for (const k of Object.keys(env)) delete process.env[k];
    const { addConnection, removeConnection } = await import('../server/aiConnections.js');
    const { setJobRoute, clearJobRoutes } = await import('../server/aiJobs.js');
    const connect = (model) => addConnection({ kind: 'custom', baseUrl: env.AI_BASE_URL, model });
    const mainConn = connect('model-main');
    const spare = addConnection({ kind: 'custom', baseUrl: env.AI_BASE_URL.replace('127.0.0.1', 'localhost'), model: 'model-first' });
    const route = (job, connectionId, model) => setJobRoute(job, model ? [{ connectionId, model, effort: '' }] : []);
    try {
        setJobRoute('conversation', [{ connectionId: mainConn, model: 'model-first', effort: '' }, { connectionId: mainConn, model: 'model-backup', effort: '' }]);
        downModel = 'model-first';
        const covered = await ask('Who answers this?');
        downModel = null;
        const [q, a] = await messagesOf(covered.conversationId);
        ok('a backup that answered is named on the answer, the first choice on the question',
            q?.asked_with?.model === 'model-first' && a?.answered_by?.model === 'model-backup', JSON.stringify([q?.asked_with, a?.answered_by]));

        // A question left without an answer, asked again word for word.
        const again = async () => (await ask('Who answers this?', { conversationId: covered.conversationId }));
        const drop = () => db.prepare("DELETE FROM chat_messages WHERE conversation_id = ? AND role = 'assistant'").run(covered.conversationId);
        drop();
        route('conversation', mainConn, 'model-second');
        await again();
        let rows2 = await messagesOf(covered.conversationId);
        ok('asked again after a change of model, the question names the new one', rows2.length === 2 && rows2[0].id === q.id && rows2[0].asked_with?.model === 'model-second', JSON.stringify(rows2.map(m => m.asked_with)));

        drop();
        route('conversation', spare, 'model-first');
        await removeConnection(spare);
        // A main model that works: it must not be named in the removed one's place.
        for (const [k, v] of [['ai_provider', 'openai'], ['ai_openai_base_url', env.AI_BASE_URL], ['ai_openai_model', 'model-main']]) setSetting.run(k, v);
        const refused = await again();
        rows2 = await messagesOf(covered.conversationId);
        ok('asked again with the chosen connection removed: refused, and the question keeps the model it really went to',
            refused.frames.some(f => f.error) && rows2.length === 1 && rows2[0].asked_with?.model === 'model-second' && !requests.length, JSON.stringify({ frames: refused.frames.slice(-1), asked: rows2.map(m => m.asked_with), sent: requests.map(r => r.model) }));
        const gone = await (await fetch(`${base}/api/ai/status`)).json();
        ok('…and the status names no model for the chat, though the main one works', gone.chatModel === null && gone.model === 'model-main', JSON.stringify([gone.model, gone.chatModel]));
        await fetch(`${base}/api/ai/conversations/${covered.conversationId}`, { method: 'DELETE' });
    } finally {
        downModel = null;
        clearJobRoutes();
        Object.assign(process.env, env);
    }
}

console.log('\n5. delete, and the tutor routes are gone');
const del = await fetch(`${base}/api/ai/conversations/${first.conversationId}`, { method: 'DELETE' });
ok('delete removes the conversation and its messages', del.status === 200
    && !(await list()).some(r => r.id === first.conversationId)
    && db.prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE conversation_id = ?').get(first.conversationId).n === 0);
ok('a deleted conversation is a 404', (await fetch(`${base}/api/ai/conversations/${first.conversationId}/messages`)).status === 404);
for (const [method, path] of [['POST', '/api/ai/chat/stream'], ['POST', '/api/ai/chat'], ['GET', `/api/ai/chat/${topicA}`], ['POST', '/api/ai/today-chat/stream'], ['GET', '/api/ai/today-chat']]) {
    const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'POST' ? '{"message":"x","nodeId":1}' : undefined });
    ok(`${method} ${path} no longer answers`, r.status === 404, r.status);
}

console.log('\n6. what the assembled prompt tells the model');
// A setting that names another model: the env override wins in getAISettings,
// so the turn is SENT to stub-model, and the prompt must say that one.
setSetting.run('ai_openai_model', 'a-setting-that-differs');
setSetting.run('ai_model', 'a-setting-that-differs');
// Nine active projects, eight with an overdue topic: the snapshot lists six.
// "Yesterday" stays overdue if the date rolls before the turn reads it.
const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
for (let i = 1; i <= 8; i++) {
    const pid = Number(db.prepare('INSERT INTO projects (name) VALUES (?)').run(`Urgent course ${i}`).lastInsertRowid);
    db.prepare("INSERT INTO nodes (project_id, title, status, position, scheduled_start, scheduled_end) VALUES (?, ?, 'not_started', 0, ?, ?)")
        .run(pid, `Overdue topic ${i}`, yesterday, yesterday);
}
const identity = await ask('What model are you?');
const turnCall = requests.find(r => r.stream) || requests[requests.length - 1];
const turnSys = systemOf(turnCall);
ok('the turn finished', identity.status === 200 && identity.frames.some(f => f.done));
ok('the prompt names the model id the request is sent to', turnCall?.model === 'stub-model'
    && /^.*model.*\bstub-model\b.*$/im.test(turnSys) && !turnSys.includes('a-setting-that-differs'),
    (turnSys.split('\n').find(l => /stub-model|setting-that-differs/.test(l)) || '(no line names a model)'));
const count = (s, needle) => s.split(needle).length - 1;
ok('the gloss rule is in the prompt exactly once', count(turnSys, 'FOREIGN WORDS ARE GLOSSED.') === 1, `${count(turnSys, 'FOREIGN WORDS ARE GLOSSED.')} times`);
const filingLines = turnSys.split('\n').filter(l => l.includes('The topic is the one the card is ABOUT'));
ok('the card-filing sentence is there once, on a line of its own', filingLines.length === 1 && !/GLOSSED|brackets/.test(filingLines[0]), filingLines.join(' | ').slice(0, 300));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
ok("the documentation it points at is the package's own homepage", turnSys.includes(pkg.homepage)
    && !/point at the app's documentation rather/.test(turnSys.replace(/\s+/g, ' ')), pkg.homepage);
const { buildTodayBriefingContext } = await import('../server/today.js');
db.prepare("INSERT INTO projects (name, status) VALUES ('Shelved course', 'archived')").run();
const snap = buildTodayBriefingContext({ projectTool: 'project_state' });
const active = db.prepare("SELECT id, name FROM projects WHERE COALESCE(status, 'active') = 'active'").all();
const unlisted = active.filter(p => !snap.projects.some(s => s.projectId === p.id));
const otherLine = JSON.stringify(snap).match(/"otherActiveProjects":"((?:[^"\\]|\\.)*)"/)?.[1] || '';
ok('nine active projects: six listed and the other three named, with ids', active.length === 9 && snap.projects.length === 6
    && unlisted.length === 3 && unlisted.every(p => otherLine.includes(`${p.name} (projectId ${p.id})`)), otherLine || JSON.stringify(Object.keys(snap)));
ok('...and never an archived one', !otherLine.includes('Shelved course'), otherLine);

console.log('\n7. an answer cut off after a lookup it asked for');
{
    const shown = (turn) => turn.frames.map(f => f.chunk ?? '').join('');
    const keptOf = async (turn) => (await messagesOf(turn.conversationId)).find?.(m => m.role === 'assistant')?.content ?? null;
    const lookup = `project_state: ${project}`;
    // With native tool calls nothing is held back: a line that only looks like a lookup was read.
    replies = [[`Type this in the box:\n\n${lookup}`, 'length']];
    const plain = await ask('How do I ask for it?');
    const stored = await keptOf(plain);
    ok('where a line was on the screen, a cut reply keeps it', stored === shown(plain) && stored.endsWith(lookup), JSON.stringify([stored, shown(plain)]));
    // Without native tool calls a reply asks for a lookup on its last line, and
    // the rest of the answer is a second reply. That one can be cut too.
    refuseTools = true;
    const cutAfter = async (first) => {
        replies = [[first, 'stop'], ['The wave carries energy without', 'length']];
        const turn = await ask('What does a wave carry?');
        return { turn, failed: turn.frames.some(f => f.error), answer: await keptOf(turn), asked: replies.length === 0 };
    };
    const lone = await cutAfter(lookup);
    ok('what was shown of it is kept with its question, and the turn says it failed', lone.asked && lone.failed && lone.answer === 'The wave carries energy without',
        JSON.stringify([lone.asked, lone.failed, lone.answer, shown(lone.turn)]));
    const after = await cutAfter(`Two things.\n${lookup}`);
    ok('…after the words that came before the lookup, too', after.asked && after.failed && after.answer === 'Two things.\n\nThe wave carries energy without', JSON.stringify([after.failed, after.answer]));
    replies = [[`Two things.\n${lookup}`, 'length']];
    const first = await ask('And what else?');
    const kept = await keptOf(first);
    ok('a reply cut at its lookup line keeps its words and not the line', first.frames.some(f => f.error) && kept === 'Two things.', JSON.stringify(kept));
    const doc = Number(db.prepare("INSERT INTO documents (project_id, title, content, status) VALUES (?, 'Tide tables', ?, 'ready')").run(project, 'High water comes twice a day. '.repeat(20)).lastInsertRowid);
    replies = [[`One thing.\nread_document: ${doc}`, 'stop'], ['High water comes twice a day [[src:1]]. And without', 'length']];
    const cited = await keptOf(await ask('When is high water?'));
    ok('…and what a lookup brought stays named under the part that is kept', /Tide tables/.test(cited) && !/src:1/.test(cited), JSON.stringify(cited));
    // A last line that may still turn into a lookup waits; broken off there, it is part of the answer.
    replies = [['Two things.\n2. ', 'length']];
    const held = await ask('And then?');
    ok('a line held back when the reply broke off is shown, as it is kept', shown(held).trimEnd() === 'Two things.\n2.', JSON.stringify(shown(held)));
    refuseTools = false;
}
ok('...and the assistant turn carries that line', turnSys.includes(otherLine) && otherLine.length > 0);
// Built with no `projectTool` (a turn that cannot read one of them), it gets no such line.
ok('a snapshot built with no projectTool gets no list of ids', !('otherActiveProjects' in buildTodayBriefingContext()));
ok('a listed project says how far behind in STUDY days, like the days it has left',
    snap.projects.every(p => 'studyDaysBehind' in p && !('daysBehind' in p)), JSON.stringify(snap.projects[0]));

server.close();
stub.close();

// ---- a real library, in a second process ------------------------------------------
if (LIBRARY) {
    console.log('\n6. the migration on a copy of a real library');
    const copyDir = mkdtempSync(join(tmpdir(), 'assistant-conversations-real-'));
    const Database = (await import('better-sqlite3')).default;
    const src = new Database(LIBRARY, { readonly: true });
    const copy = join(copyDir, 'copy.db');
    await src.backup(copy);
    const beforeRows = src.prepare('SELECT COUNT(*) AS n FROM chat_messages').get().n;
    const beforeThreads = src.prepare('SELECT COUNT(DISTINCT COALESCE(node_id, -1)) AS n FROM chat_messages').get().n;
    src.close();
    const boot = `process.env.DB_PATH=${JSON.stringify(copy)};process.env.VAULT_ROOT=${JSON.stringify(join(copyDir, 'vault'))};process.env.DATA_DIR=${JSON.stringify(copyDir)};await import(${JSON.stringify(new URL('../server/database.js', import.meta.url).href)});`;
    const run = () => spawnSync(process.execPath, ['--input-type=module', '-e', boot], { encoding: 'utf8', cwd: fileURLToPath(new URL('..', import.meta.url)) });
    const r1 = run();
    const after = new Database(copy, { readonly: true });
    const rowsAfter = after.prepare('SELECT COUNT(*) AS n FROM chat_messages').get().n;
    const unfiled = after.prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE conversation_id IS NULL').get().n;
    const convCount = after.prepare('SELECT COUNT(*) AS n FROM chat_conversations').get().n;
    after.close();
    console.log(`  (${beforeRows} messages in ${beforeThreads} threads; boot said: ${(r1.stdout.match(/filed .*/) || ['nothing'])[0]})`);
    ok('every message is still there and filed', rowsAfter === beforeRows && unfiled === 0, `${rowsAfter}/${beforeRows}, unfiled ${unfiled}${r1.stderr ? `; ${r1.stderr.slice(0, 300)}` : ''}`);
    ok('one conversation per old thread', convCount === beforeThreads, `${convCount} vs ${beforeThreads}`);
    run();
    const again = new Database(copy, { readonly: true });
    ok('a second boot changes nothing', again.prepare('SELECT COUNT(*) AS n FROM chat_conversations').get().n === convCount);
    again.close();
    rmSync(copyDir, { recursive: true, force: true });
}

try { db.close(); } catch { /* closed */ }
rmSync(scratch, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
