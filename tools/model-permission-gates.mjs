// tools/model-permission-gates.mjs — a deployment's `modelPermission` hook
// (server/modelPermission.js): without the learner's yes, no request that
// carries their text reaches a model, from any path; with it, everything does.
//
// Run:  node tools/model-permission-gates.mjs
//
// createApp() on a loopback port, a scratch library, and a stand-in model
// endpoint on another port that writes down every request it gets.
//
//   1. Every way out of server/. Each file that can send a request of its own
//      is on a list here with what it sends, and the ones that send to a model
//      go through the check. A new sender is not on the list: this fails until
//      somebody has decided what it is.
//   2. Every route that asks a model. Each POST under /api/ai/ is in
//      MODEL_ROUTES or named here as needing no model, and every row of
//      MODEL_ROUTES is a route the app has.
//   3. Refused. Every route in the table answers 403 before it does anything;
//      the calls behind them, the Ollama client, embeddings, the writer a topic
//      page starts, and work already queued send nothing. A model list (nothing
//      of the learner's in it) still may, and so does work that needs no model:
//      an answer the key marks, a PDF read by OCR. A hook that throws refuses too.
//   4. Allowed, the same doors send, and what waited for the yes starts; taken
//      back, they stop again, the live teacher's open socket included.
//   5. No hook: nothing is asked and nothing is refused.

import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'model-permission-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
process.env.SECRETS_PATH = join(scratch, 'test.secrets.json');
process.env.HOST = '127.0.0.1';
for (const name of ['TERRAMENTOR_EXTENSION', 'AUTH_ALLOW_OPEN_REMOTE', 'EMBEDDING_PROVIDER', 'EMBEDDING_BASE_URL']) delete process.env[name];

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });

// --- 1. every way out of server/ ---------------------------------------------
console.log('\n--- 1. every way out of server/ ---');
const serverFiles = (dir) => readdirSync(join(repoRoot, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : serverFiles(rel);
    return /\.(m?js|cjs)$/.test(e.name) ? [rel] : [];
});
const files = serverFiles('server');
const stripped = new Map();
const code = (rel) => {
    if (!stripped.has(rel)) stripped.set(rel, readFileSync(join(repoRoot, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1'));
    return stripped.get(rel);
};

// What can open a connection to somebody else. `count` is how many times the
// file does it, so a second one in a file already here is asked about too.
const SENDERS = [
    { what: 'fetch', re: /(?<![\w$.])fetch\(/g, known: {
        'server/ai.js': [3, 'the owner\'s SearXNG, DuckDuckGo and a public repository: words looked up, no model'],
        'server/routes/providers.js': [1, 'OpenRouter\'s sign-in code exchange'],
    } },
    { what: 'fetch under another name', re: /\bglobal(?:This)?\.fetch\b|\b(?:const|let|var)\s+\w+\s*=\s*fetch\b(?!\()/g, known: {
        'server/version.js': [1, 'the newest release, asked of GitHub'],
        'server/syncDriver.js': [1, 'sync: the library, to the copy its owner connected it to'],
        'server/syncHttp.js': [1, 'sync, the same'],
    } },
    { what: 'safeFetch', re: /\bsafeFetch\(/g, known: {
        'server/ai.js': [1, 'a web page opened'],
        'server/aiConnections.js': [1, 'OpenRouter\'s key facts (GET)'],
        'server/chatgptAuth.js': [4, 'ChatGPT sign-in'],
        'server/routes/installCount.js': [1, 'anonymous statistics, no text of the learner'],
        'server/searchBackends.js': [3, 'web search'],
    } },
    { what: 'localEndpointFetch', re: /\blocalEndpointFetch\(/g, known: {
        'server/ai.js': [1, 'the owner\'s own search address'],
        'server/ollamaClient.js': [1, 'every Ollama request, checked there'],
        'server/routes/providers.js': [1, 'a search address tested'],
        'server/routes/sync.js': [1, 'sync, the same'],
    } },
    { what: 'modelFetch', re: /\bmodelFetch\(/g, known: { 'server/aiWire.js': [3, 'under wireFetch, checked there'] } },
    { what: 'wireFetchOf', re: /\bwireFetchOf\(/g, known: { 'server/aiWire.js': [2, 'under wireFetch, checked there'] } },
    { what: 'a WebSocket', re: /\bsafeWebSocket\b(?=\(|[,;)\s])|new (?:Undici)?WebSocket\(/g, known: {
        'server/netSafety.js': [2, 'the guarded socket itself'],
        'server/live/gemini.js': [2, 'the live teacher, checked where it opens and at every message'],
    } },
    { what: 'the ollama package', re: /from 'ollama'/g, known: { 'server/ollamaClient.js': [1, 'the one subclass'] } },
    { what: 'undici', re: /from 'undici'/g, known: { 'server/netSafety.js': [1, 'the guarded fetch'] } },
    { what: 'a raw HTTP request', re: /\bhttps?\.(?:request|get)\b|import\s*\{[^}]*\b(?:request|get)\b[^}]*\}\s*from\s*'(?:node:)?https?'/g, known: {} },
];
for (const { what, re, known } of SENDERS) {
    const found = Object.fromEntries(files.map((f) => [f, (code(f).match(re) || []).length]).filter(([, n]) => n > 0));
    // The files that define a sender name it too.
    if (what === 'safeFetch' || what === 'localEndpointFetch') delete found['server/netSafety.js'];
    const wrong = [
        ...Object.entries(found).filter(([f, n]) => known[f]?.[0] !== n).map(([f, n]) => `${f} has ${n}, this list says ${known[f]?.[0] ?? 'none'}`),
        ...Object.keys(known).filter((f) => !found[f]).map((f) => `${f} no longer has one`),
    ];
    ok(`${what}: every use is known (${Object.keys(found).length} file${Object.keys(found).length === 1 ? '' : 's'})`, wrong.length === 0,
        `${wrong.join('; ')}. Does it carry the learner's text to a model? Then it goes through wireFetch or assertMayAskModel (server/modelPermission.js); if not, say what it sends here`);
}
const guarded = { 'server/aiWire.js': /return permitted\(/, 'server/ollamaClient.js': /permitted\(/, 'server/live/gemini.js': /function sendNow\([^)]*\) \{[^}]*refusedNow\(\)/ };
for (const [file, re] of Object.entries(guarded)) ok(`${file} asks before it sends`, re.test(code(file)));

// --- the stand-in model and the hook ------------------------------------------
const sent = [];
const said = 'A short answer.';
const model = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
        sent.push({ method: req.method, path: req.url, body });
        const json = (o) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
        if (req.url.endsWith('/models')) return json({ data: [{ id: 'stand-in' }] });
        if (req.url.endsWith('/embeddings') || req.url.endsWith('/api/embed')) {
            const v = Array.from({ length: 8 }, (_, i) => i / 8);
            const n = [].concat(JSON.parse(body || '{}').input ?? []).length || 1;
            return json(req.url.endsWith('/api/embed') ? { embeddings: Array(n).fill(v) } : { data: Array.from({ length: n }, (_, index) => ({ index, embedding: v })) });
        }
        if (req.url.endsWith('/api/chat')) return json({ message: { role: 'assistant', content: said }, done: true });
        if (/"stream"\s*:\s*true/.test(body)) {
            res.setHeader('Content-Type', 'text/event-stream');
            return res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: said } }] })}\n\ndata: [DONE]\n\n`);
        }
        return json({ choices: [{ message: { role: 'assistant', content: said }, finish_reason: 'stop' }], usage: { completion_tokens: 5 } });
    });
});
await new Promise((r) => { model.listen(0, '127.0.0.1', r); });
const modelAt = `http://127.0.0.1:${model.address().port}`;
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `${modelAt}/v1`;
process.env.AI_MODEL = 'stand-in';
process.env.AI_API_KEY = 'sk-stand-in';
const carried = () => sent.filter((r) => r.method !== 'GET' && r.method !== 'HEAD');
/** Whether the lesson writer asked for this topic's plan (its plan names the course's other topics too). */
const planned = (title) => carried().some((r) => r.body.includes(`Topic to teach: ${title}`));

const REFUSAL = 'Say yes first.';
const hook = join(scratch, 'hook.mjs');
writeFileSync(hook, `globalThis.__asked = [];
export default { modelPermission(settings) {
    globalThis.__asked.push(settings);
    if (globalThis.__throws) throw new Error('the hook broke');
    if (globalThis.__odd !== undefined) return globalThis.__odd;
    return globalThis.__allowed ? null : ${JSON.stringify(REFUSAL)};
} };
`);
const B = new URL('../server/', import.meta.url).href;
const ext = await import(`${B}extension.js`);
await ext.loadExtension(hook);
const permission = await import(`${B}modelPermission.js`);
const { default: db, DB_PATH } = await import(`${B}database.js`);
if (!DB_PATH.startsWith(scratch)) { console.error(`refusing: the library is ${DB_PATH}, not the scratch one`); process.exit(2); }
const { createApp } = await import(`${B}app.js`);
const ai = await import(`${B}ai.js`);
const { Ollama } = await import(`${B}ollamaClient.js`);
const embeddings = await import(`${B}embeddings.js`);
const feedGen = await import(`${B}feedGen.js`);
const { geminiEngine } = await import(`${B}live/gemini.js`);
const tasks = await import(`${B}tasks.js`);
const { createFinder } = await import(`${B}live/locate.js`);
const { foundPages } = await import(`${B}pageReadings.js`);

const app = createApp();
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => { server.once('listening', r); });
const port = server.address().port;
function call(path, { method = 'GET', body } = {}) {
    return new Promise((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json', Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` } }, (res) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', (c) => { text += c; });
            res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* a stream */ } resolve({ status: res.statusCode, headers: res.headers, json, text }); });
        });
        req.on('error', reject);
        if (body !== undefined) req.write(JSON.stringify(body));
        req.end();
    });
}

// --- 2. every route that asks a model -------------------------------------------
console.log('\n--- 2. every route that asks a model ---');
{
    // Under /api/ai/ and needing no model: what each does instead.
    const NO_MODEL = {
        '/api/ai/attachments': 'keeps a file for the next message',
        '/api/ai/connections': 'saves a connection; its test sends a fixed line, held where it leaves',
        '/api/ai/connections/:id/test': 'the same fixed line',
        '/api/ai/connections/:id/use': 'switches',
        '/api/ai/connections/:id/plan-notice': 'notes a notice read',
        '/api/ai/course-look': 'nobody pressed for it: refused where it leaves, and the form keeps its look',
        '/api/ai/creation-parts': 'a run\'s question answered',
        '/api/ai/chatgpt/start': 'a sign-in',
        '/api/ai/openrouter/start': 'a sign-in',
        '/api/ai/openrouter/finish': 'a sign-in',
        '/api/ai/models/pull': 'downloads a model',
        '/api/ai/cancel-creation': 'stops one',
        '/api/ai/quizzes/:quizId/attempt': 'records answers',
        '/api/ai/repair-visual/:id/unusable': 'notes a result',
        '/api/ai/visual/build-failed': 'notes a result',
    };
    const routes = (app._router ?? app.router).stack.filter((l) => l.route).flatMap((l) => Object.keys(l.route.methods).filter((m) => l.route.methods[m]).map((m) => ({ method: m.toUpperCase(), path: l.route.path, layers: l.route.stack.length })));
    const has = (method, path) => routes.filter((r) => r.method === method && r.path === path).length;
    const table = new Set(permission.MODEL_ROUTES.map(([m, p]) => `${m} ${p}`));
    const undecided = [...new Set(routes.filter((r) => r.method === 'POST' && String(r.path).startsWith('/api/ai/')).map((r) => r.path))].filter((p) => !table.has(`POST ${p}`) && !(p in NO_MODEL));
    ok('every POST under /api/ai/ is in MODEL_ROUTES or named here as needing no model', undecided.length === 0, undecided.join(', '));
    // Twice: the guard and the route's own handler.
    const gone = permission.MODEL_ROUTES.filter(([m, p]) => has(m, p) < 2).map(([m, p]) => `${m} ${p}`);
    ok(`every row of MODEL_ROUTES (${permission.MODEL_ROUTES.length}) is a route the app has, and its guard is mounted before it`, gone.length === 0, gone.join(', '));
}

// --- a small course to work on ---------------------------------------------------
const projectId = Number(db.prepare("INSERT INTO projects (name, color) VALUES ('Tides', '#336699')").run().lastInsertRowid);
const topic = (title) => Number(db.prepare("INSERT INTO nodes (project_id, title, description, status) VALUES (?, ?, 'What pulls the sea.', 'pending')").run(projectId, title).lastInsertRowid);
const nodeId = topic('Spring tides');
const another = topic('Neap tides');
const text = 'the words only the learner wrote';
const PARAMS = { ':projectId': projectId, ':nodeId': nodeId, ':feedItemId': 1, ':hash': 'a'.repeat(64), ':id': nodeId };
const pathOf = (p) => p.replace(/:\w+/g, (name) => PARAMS[name] ?? 1);
const BODY = {
    nodeId, projectId, name: 'Tides', description: text, message: text, question: text, correctAnswer: 'x', correct_answer: 'x', userAnswer: text, user_answer: text,
    text, selection: text, kind: 'mermaid', code: text, brief: text, spec: { goal: text }, title: text, error: text, helpLevel: 'hints',
};

/** Each door by itself: its name and what it does. A refusal may throw or answer; what counts is what was sent. */
const doors = [
    ['a plain answer', () => ai.generateResponse(text, { operation: 'summary' })],
    ['a streamed answer', async () => { for await (const _ of ai.streamResponse(text, { operation: 'chat' })) { /* read it */ } }],
    ['the Ollama client', () => new Ollama({ host: modelAt }).chat({ model: 'm', messages: [{ role: 'user', content: text }] })],
    ['embeddings', () => embeddings.embedBatch([text])],
    ['a task already in the queue', async () => {
        const { task } = tasks.createTask({ kind: 'quiz', label: 'queued', origin: { surface: 'topic' }, run: () => ai.generateResponse(text, { operation: 'questions' }) });
        for (let i = 0; i < 100 && !['done', 'error', 'cancelled'].includes(tasks.listTasks().find((t) => t.id === task.id)?.status); i++) await pause(20);
    }],
];
async function through(open) {
    const before = carried().length;
    let error = null;
    try { await open(); } catch (e) { error = e; }
    return { sent: carried().length - before, error };
}

let waiting = 0;
const embeddingOf = (id) => db.prepare('SELECT embedding_status AS s FROM documents WHERE id = ?').get(id)?.s;

// --- 3. refused --------------------------------------------------------------------
console.log('\n--- 3. refused ---');
{
    globalThis.__allowed = false;
    const answers = [];
    for (const [method, path] of permission.MODEL_ROUTES) answers.push([path, await call(pathOf(path), { method, body: BODY })]);
    const let_ = answers.filter(([, r]) => !(r.status === 403 && r.json?.modelPermission === true && r.json?.messageKey === REFUSAL && r.headers['x-model-permission'] === 'needed'));
    ok(`each of the ${answers.length} routes answers 403 with the hook's sentence and the flag the app reads`, let_.length === 0, let_.map(([p, r]) => `${p} ${r.status} ${r.text.slice(0, 90)}`).join('; '));

    const leaks = [];
    const flags = [];
    for (const [name, open] of doors) {
        const r = await through(open);
        if (r.sent) leaks.push(`${name}: ${r.sent}`);
        if (r.error && !(r.error.modelPermission === true && r.error.final === true)) flags.push(`${name}: ${r.error.message}`);
    }
    ok('no door behind them sends anything', leaks.length === 0, leaks.join('; '));
    ok('...and each refusal is the final one, so nothing retries it or asks another model', flags.length === 0, flags.join('; '));

    let opened = 0;
    const engine = (() => { try { return geminiEngine({ key: 'k', onEvent() { }, open: async () => { opened++; throw new Error('no socket here'); }, retryDelaysMs: [] }); } catch { return null; } })();
    try { await engine?.start?.({ instructions: text }); } catch { /* refused */ }
    await pause(30);
    ok('the live teacher opens no socket', opened === 0, `${opened}`);

    let pictures = 0;
    const find = () => createFinder({ key: 'k', fetch: async () => { pictures++; throw new Error('no network here'); } }).find(Buffer.from('jpeg'), ['the hat']).catch(() => { });
    await find();
    const without = pictures;
    globalThis.__allowed = true;
    await find();
    globalThis.__allowed = false;
    ok('a picture of the window goes to the model that finds a thing in it only after the yes', without === 0 && pictures === 1, `${without}, ${pictures}`);

    const scan = 'b'.repeat(64);
    db.prepare("INSERT INTO documents (project_id, title, original_filename, file_type, file_hash, status, content) VALUES (?, 'Scan', 'scan.pdf', 'pdf', ?, 'ready', '')").run(projectId, scan);
    foundPages(scan, [1]);
    const read = await call(`/api/scans/${scan}/read`, { method: 'POST', body: {} });
    ok('scanned pages a model would read are not sent, and the app is told to ask', read.status === 403 && read.headers['x-model-permission'] === 'needed' && carried().length === 0, `${read.status} ${read.text.slice(0, 120)}`);

    // Opening a topic asks the writer for its lesson: nobody pressed an AI control.
    feedGen.requestNode(nodeId);
    const page = await call(`/api/feed?nodeId=${nodeId}`);
    await pause(400);
    const write = feedGen.lessonWriteState(nodeId);
    ok('a topic opened starts no writer, and its page is told what is missing', carried().length === 0 && write?.state === 'failed' && write?.modelPermission === true && write?.final === true && write?.messageKey === REFUSAL, JSON.stringify({ sent: carried().length, write, page: page.status }));
    const cached = await call('/api/ai/visual/author', { method: 'POST', body: { kind: 'animation', code: 'a wave', brief: 'a wave', cacheOnly: true } });
    ok('a drawing looked up in the cache is not a question to a model: not refused', cached.status !== 403, `${cached.status}`);

    // A model list says nothing about the learner.
    const status = await call('/api/ai/status?fresh=1');
    ok('the status still reads the model list, says the model is there, and that the yes is missing', status.json?.available === true && status.json?.modelPermission === 'needed' && sent.some((r) => r.method === 'GET' && r.path.endsWith('/models')), JSON.stringify(status.json)?.slice(0, 300));
    ok('and through all of it nothing carried a word of the learner\'s', !sent.some((r) => r.body.includes(text)) && carried().length === 0, `${carried().length} sent`);
    ok('the hook is told which model would be asked', globalThis.__asked.some((s) => s?.provider === 'openai' && s.baseUrl === `${modelAt}/v1`) && globalThis.__asked.some((s) => s?.provider === 'ollama'), JSON.stringify(globalThis.__asked.map((s) => [s?.provider, s?.baseUrl])).slice(0, 200));
    for (const odd of [undefined, true, Promise.resolve(null)]) {
        globalThis.__odd = odd === undefined ? 0 : odd;
        const r = await through(doors[0][1]);
        ok(`a hook that answers ${odd === undefined ? '0' : typeof odd} fails the request, never lets it by`, r.sent === 0 && !!r.error, `${r.sent}`);
    }
    delete globalThis.__odd;
    globalThis.__throws = true;
    const broken = await through(doors[0][1]);
    ok('a hook that throws refuses the request for good: nothing is sent and nothing retries it', broken.sent === 0 && broken.error?.final === true && broken.error?.modelPermission === true, String(broken.error));
    const brokenStatus = await call('/api/ai/status?fresh=1');
    ok('...and the status still answers, with the yes missing', brokenStatus.status === 200 && brokenStatus.json?.modelPermission === 'needed', `${brokenStatus.status} ${brokenStatus.text.slice(0, 120)}`);
    globalThis.__throws = false;

    // Work the server does by itself.
    const mark = (correctAnswer, userAnswer, more = {}) => call('/api/ai/check-answer', { method: 'POST', body: { question: 'What pulls the sea?', correctAnswer, userAnswer, ...more } });
    const same = await mark('The Moon and the Sun', 'the moon and the sun');
    const near = await mark('the moon', 'moon');
    ok('an answer the key itself marks is marked', same.json?.correct === true && near.json?.correct === true, `${same.status} ${near.status}`);
    const other = await mark('the moon', 'gravity of the moon');
    const spelt = await mark('Der Mond', 'der mond', { testsForm: true });
    ok('...and one it does not mark asks for the yes', [other, spelt].every((x) => x.status === 403 && x.json?.modelPermission === true), `${other.status} ${spelt.status}`);
    const pdf = Number(db.prepare("INSERT INTO documents (project_id, title, content, file_type, file_hash, status) VALUES (?, 'Tables', 'tides', 'pdf', ?, 'ready')").run(projectId, 'b'.repeat(64)).lastInsertRowid);
    ok('a PDF is read again by OCR', (await call(`/api/documents/${pdf}/recover`, { method: 'POST' })).status === 200);

    // A test of a connection that was never made says nothing about it.
    const made = await call('/api/ai/connections', { method: 'POST', body: { kind: 'custom', baseUrl: `${modelAt}/v1`, model: 'stand-in', apiKey: 'sk-x', saveAnyway: true } });
    const row = () => db.prepare('SELECT id, tested_at, test_ok FROM ai_connections ORDER BY id DESC LIMIT 1').get();
    const tried = await call(`/api/ai/connections/${row()?.id}/test`, { method: 'POST' });
    ok('a connection test that was refused is not kept as a failed one', !!row() && tried.json?.ok === false && row().test_ok !== 0, JSON.stringify([made.status, tried.text.slice(0, 160), row()]));
    waiting = Number(db.prepare("INSERT INTO documents (project_id, title, content, file_type, status) VALUES (?, 'My notes', 'x', 'text', 'ready')").run(projectId).lastInsertRowid);
    db.prepare('INSERT INTO document_chunks (document_id, chunk_index, content) VALUES (?, 0, ?)').run(waiting, 'why the harbour empties twice a day');
    embeddings.indexDocument(waiting);
    for (let i = 0; i < 100 && embeddingOf(waiting) !== 'unavailable'; i++) await pause(20);
    ok('the search model does not answer without the yes', (await embeddings.probeEmbedding()).ok === false);
    ok('a document added now waits for its place in the search', embeddingOf(waiting) === 'unavailable', String(embeddingOf(waiting)));
}

// --- 4. allowed, then taken back ------------------------------------------------------
console.log('\n--- 4. allowed, then taken back ---');
{
    globalThis.__allowed = true;
    ok('the search model answers the moment the yes is there', (await embeddings.probeEmbedding()).ok === true);
    // Asked for in section 3 and never written: the yes alone starts its writer.
    const early = planned('Spring tides');
    await permission.permissionGiven();
    // The search model's requests may go first: it is the writer's that is waited for.
    for (let i = 0; i < 500 && !planned('Spring tides'); i++) await pause(20);
    ok('...and the topic opened before it is written, with nothing pressed again', !early && planned('Spring tides'), String(early));
    for (let i = 0; i < 150 && embeddingOf(waiting) !== 'indexed'; i++) await pause(20);
    ok('...and the document that waited is indexed', embeddingOf(waiting) === 'indexed', String(embeddingOf(waiting)));
    const silent = [];
    for (const [name, open] of doors) if ((await through(open)).sent === 0) silent.push(name);
    ok('after the yes every door sends', silent.length === 0, silent.join(', '));
    // The routes that would search the web or fetch photos stay shut here: no gate leaves the machine.
    const OUTSIDE = ['/api/ai/nodes/:id/find-resources', '/api/nodes/:id/photos/find', '/api/projects/:id/photos/find', '/api/ai/create-project', '/api/ai/continue-creation', '/api/live/sessions'];
    const answers = [];
    for (const [method, path] of permission.MODEL_ROUTES.filter(([, p]) => !OUTSIDE.includes(p))) answers.push([path, await call(pathOf(path), { method, body: BODY })]);
    const still = answers.filter(([, r]) => r.status === 403 && r.json?.modelPermission);
    ok('no route is refused any more', still.length === 0, still.map(([p]) => p).join(', '));
    ok('the status says nothing is missing', (await call('/api/ai/status?fresh=1')).json?.modelPermission === undefined);

    // A lesson with the live teacher, its socket open.
    const live = { sent: [], closed: 0, on: {}, readyState: 1, addEventListener(t, f) { this.on[t] = f; }, send(m) { this.sent.push(m); }, close() { this.closed++; } };
    const heard = [];
    let sockets = 0;
    const teacher = geminiEngine({ key: 'k', onEvent: (e) => heard.push(e), open: async () => { sockets++; return live; }, retryDelaysMs: [0, 0] });
    const begun = teacher.start({ instructions: text, tools: [], proactiveVideo: false });
    await pause(10);
    live.on.message({ data: JSON.stringify({ setupComplete: {}, sessionResumptionUpdate: { resumable: true, newHandle: 'h' } }) });
    await begun;
    teacher.audio(Buffer.from([1, 2]));
    const spoken = live.sent.length;

    globalThis.__allowed = false;
    teacher.audio(Buffer.from([3, 4]));
    teacher.frame(Buffer.from([5]));
    teacher.answer('c', 'note', { kept: true });
    teacher.instruct('more of ' + text);
    await pause(30);
    ok('taken back during a live lesson: its open socket gets nothing more and is closed', spoken === 2 && live.sent.length === spoken && live.closed === 1 && sockets === 1, JSON.stringify({ spoken, sent: live.sent.length, closed: live.closed, sockets }));
    const ends = heard.filter((e) => e.type === 'closed');
    ok('...and the lesson ends with the sentence, said once', ends.length === 1 && ends[0].error?.kind === 'permission' && ends[0].error.message === REFUSAL, JSON.stringify(ends));
    // What was under way when it was taken back may finish the request it is in.
    for (let last = -1; last !== carried().length;) { last = carried().length; await pause(250); }
    feedGen.requestNode(another);
    await pause(300);
    ok('taken back: a topic opened starts no writer again', !planned('Neap tides') && feedGen.lessonWriteState(another)?.modelPermission === true, JSON.stringify(feedGen.lessonWriteState(another)));
    const leaks = [];
    for (const [name, open] of doors) if ((await through(open)).sent) leaks.push(name);
    ok('taken back: every door is shut again at once', leaks.length === 0, leaks.join(', '));
}

// --- 5. no hook --------------------------------------------------------------------------
console.log('\n--- 5. no hook ---');
{
    writeFileSync(join(scratch, 'none.mjs'), 'export default {};\n');
    await ext.loadExtension(join(scratch, 'none.mjs'));
    const r = await through(doors[0][1]);
    const routed = await call('/api/ai/check-answer', { method: 'POST', body: BODY });
    ok('without the hook a request leaves as it always did, and no route is refused', r.sent > 0 && !routed.json?.modelPermission, `${r.sent} ${routed.status}`);
}

server.close();
model.close();
db.close();
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows still holds a file */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
