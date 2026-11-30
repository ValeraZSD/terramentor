// tools/stream-stall-gates.mjs — a model stream that stops sending ends, says
// why, and gives its slot back.
//
// Run:  node tools/stream-stall-gates.mjs [--server <dir>]
//
// A stream used to wait for the provider as long as the connection stayed
// open. A provider that accepted the request and then went quiet held the
// task's slot, and every task queued behind it waited too; one that kept the
// connection alive with comment lines (OpenRouter sends `: OPENROUTER
// PROCESSING` while an upstream works) held it for ever. `streamOnce` in
// server/ai.js now ends a stream that has produced nothing (no reasoning, no
// answer, no tool call) for `STREAM_IDLE.ms`. This asserts, against the real
// ai.js and tasks.js on a scratch library and a stub model on loopback that
// is told how to misbehave (nothing billed, nothing leaves the machine):
//
//   1. a slow but steady stream is never cut: the limit is per gap, not per
//      answer;
//   2. a stream that stops after one part ends with the stall error: a flag on
//      the failure record, a keyed sentence, the request to the provider closed;
//   3. the task queued behind it (one slot) then runs and finishes;
//   4. a provider that sends only keep-alive comments ends the same way;
//   5. a provider that never answers at all ends the same way;
//   6. a cancel before the limit is still a cancel, not a stall;
//   7. the activity log records the stall as a fact (`stalled`), not text;
//   8. the transport's own body timeout, after output, is a stall that reports
//      the silence since the last part, not the request's age;
//   9. …and a caller that pauses after a part has its pause left out of it;
//  10. an Ollama host that never answers has its request closed by the stall.
//
// `--server <dir>` runs the same cases against another copy of server/ (the
// pre-change code, e.g. `git archive origin/main server | tar -x -C temp/head`).
// That code has no limit, so a stalled task never ends: each case gives up
// after a few seconds of its own and fails.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';

const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const B = argOf('--server')
    ? pathToFileURL(resolve(argOf('--server')) + '/').href
    : new URL('../server/', import.meta.url).href;

const scratch = mkdtempSync(join(tmpdir(), 'stream-stall-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 400)}` : ''}`); }
};

// ---- the stub model ----------------------------------------------------------
// The learner's prompt names how the stub behaves, so a queued task and the
// stalled one ahead of it can be told apart.
const IDLE_MS = 2000;
const STEP_MS = 400;          // a steady stream's gap: well under the limit
const STEPS = 8;              // …and 3.2 s in all: well over it
const QUIET_AFTER = 8;        // parts sent before a transport stall (3.2 s of output)
const BODY_TIMEOUT_MS = 1000; // the transport's own limit in case 8
const open = new Set();       // requests the stub is still holding
let closedEarly = 0;          // requests the APP closed before the stub ended them

const sse = (res, obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
const stub = createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
        if (req.url.endsWith('/models')) {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ data: [{ id: 'stub-model' }] }));
        }
        const body = JSON.parse(raw || '{}');
        const user = (body.messages || []).filter(m => m.role === 'user').map(m => String(m.content)).join('\n');
        const timers = new Set();
        let ended = false;
        open.add(res);
        res.on('close', () => {
            open.delete(res);
            for (const t of timers) clearInterval(t), clearTimeout(t);
            if (!ended) closedEarly += 1;
        });
        const finish = () => { ended = true; sse(res, { choices: [{ delta: {}, finish_reason: 'stop' }] }); res.write('data: [DONE]\n\n'); res.end(); };
        if (user.includes('NEVER')) return; // no status line, no headers, nothing
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        if (user.includes('STEADY')) {
            let n = 0;
            const t = setInterval(() => {
                sse(res, { choices: [{ delta: { content: `p${n} ` } }] });
                if (++n === STEPS) { clearInterval(t); finish(); }
            }, STEP_MS);
            timers.add(t);
            return;
        }
        if (user.includes('PARTS_THEN_QUIET')) {
            let n = 0;
            const t = setInterval(() => {
                sse(res, { choices: [{ delta: { content: `q${n} ` } }] });
                if (++n === QUIET_AFTER) clearInterval(t); // …and nothing after them
            }, STEP_MS);
            timers.add(t);
            return;
        }
        if (user.includes('ONE_THEN_QUIET')) {
            sse(res, { choices: [{ delta: { content: 'The first words' } }] });
            return; // …and nothing after them
        }
        if (user.includes('KEEPALIVE')) {
            // Comment lines only, as an aggregator sends while its upstream works.
            const t = setInterval(() => res.write(': OPENROUTER PROCESSING\n\n'), 200);
            timers.add(t);
            return;
        }
        sse(res, { choices: [{ delta: { content: 'A quick answer.' } }] });
        finish();
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

// ---- the real modules on a scratch library -----------------------------------
const { default: db } = await import(`${B}database.js`);
const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
setSetting.run('ai_enabled', 'true');
setSetting.run('embedding_enabled', 'false');
setSetting.run('ui_language', 'en');
const ai = await import(`${B}ai.js`);
const tasks = await import(`${B}tasks.js`);
const { readActivity } = await import(`${B}activityLog.js`);
// One slot, as on a local model server: what waits behind a stall is the point.
tasks.setConcurrencyProvider(() => 1);
// The limit, shrunk so a stall costs seconds; still far above the stub's gaps.
if (ai.STREAM_IDLE && typeof ai.STREAM_IDLE.ms === 'number') ai.STREAM_IDLE.ms = IDLE_MS;
else console.log('  (no STREAM_IDLE in that tree: a stalled stream there has no limit to shrink)');

/** A task that streams one answer through the app's own stream path. */
function streamTask(prompt) {
    return tasks.createTask({
        kind: 'today_chat',
        label: prompt,
        origin: { surface: 'assistant' },
        run: async ({ emit, signal }) => {
            let text = '';
            for await (const part of ai.streamResponse(prompt, 'You are a stub.', [], { signal })) {
                if (part?.type === 'content' && part.content) { text += part.content; emit({ chunk: part.content }); }
            }
            return { text };
        },
    }).task;
}

const summary = (id) => tasks.listTasks().find(t => t.id === id);
/** Wait until the task settles, or `ms` passes; the summary either way. */
async function settled(id, ms) {
    const until = Date.now() + ms;
    for (;;) {
        const s = summary(id);
        if (s && s.status !== 'running' && s.status !== 'queued') return s;
        if (Date.now() > until) return s;
        await new Promise(r => setTimeout(r, 50));
    }
}
// Long enough for the limit and a busy CI host; a pre-change stall never ends.
const WAIT_MS = IDLE_MS + 5000;
const STALL_KEY = 'The model stopped sending for {{count}} seconds, so the request was ended. Try again; if it keeps happening, the provider is overloaded or another model in Settings → AI & Models may answer.';

function assertStall(label, s, startedAt) {
    ok(`${label}: the task ends in an error`, s?.status === 'error', JSON.stringify(s?.status));
    const f = s?.failure || {};
    ok(`${label}: the failure record carries the stall flag`, f.stalled === true, JSON.stringify(f).slice(0, 300));
    ok(`${label}: …and the limit it waited (${IDLE_MS} ms)`, f.idleMs === IDLE_MS, String(f.idleMs));
    ok(`${label}: the dock line is the keyed stall sentence`, s?.errorKey === STALL_KEY && s?.errorParams?.count === IDLE_MS / 1000,
        JSON.stringify({ key: s?.errorKey, params: s?.errorParams }));
    ok(`${label}: the record names the model`, f.model === 'stub-model', String(f.model));
    // Elapsed time is what is under test here; the upper bound only says it
    // was the limit that ended it (the stub never ends a stall itself), with
    // room for a loaded CI host.
    const took = Date.now() - startedAt;
    ok(`${label}: it ended at the limit, not before (${took} ms)`, took >= IDLE_MS && took < WAIT_MS);
}

// ---- 1. slow but steady ---------------------------------------------------------
console.log('\n=== a slow but steady stream is never cut ===');
{
    const t = streamTask('STEADY please');
    const s = await settled(t.id, STEPS * STEP_MS + WAIT_MS);
    ok('the task finishes', s?.status === 'done', JSON.stringify(s?.failure?.message || s?.status));
    ok(`every part arrived (${STEPS})`, (t.content.match(/p\d /g) || []).length === STEPS, t.content);
}

// ---- 2 + 3. one part, then nothing; a task waits behind it --------------------
console.log('\n=== a stream that stops after one part ===');
{
    const before = closedEarly;
    const fromId = readActivity({ limit: 1 })[0]?.id ?? 0;
    const startedAt = Date.now();
    const stalled = streamTask('ONE_THEN_QUIET please');
    const behind = streamTask('quick please');
    await new Promise(r => setTimeout(r, 300));
    ok('the task behind it waits in the queue', summary(behind.id)?.status === 'queued', summary(behind.id)?.status);
    const s = await settled(stalled.id, WAIT_MS);
    assertStall('one part then quiet', s, startedAt);
    ok('what arrived before the stall stays on the task', stalled.content === 'The first words', stalled.content);
    await new Promise(r => setTimeout(r, 200));
    ok('the request to the provider was closed by the app', closedEarly === before + 1, `${closedEarly - before} closed`);
    const b = await settled(behind.id, 5000);
    ok('the queued task then runs and finishes: the slot was given back', b?.status === 'done', JSON.stringify(b?.status));
    // 7. the activity log
    const rows = readActivity({ limit: 50, area: 'ai' }).filter(r => r.id > fromId && r.event === 'ai.stream_failed');
    ok('the activity log holds one failed stream', rows.length === 1, JSON.stringify(rows.map(r => r.detail)));
    ok('…recorded as a stall, by its fact', /\bstalled\b/.test(rows[0]?.detail || ''), rows[0]?.detail);
}

// ---- 4. keep-alive comments only -----------------------------------------------
console.log('\n=== a provider that only keeps the connection alive ===');
{
    const startedAt = Date.now();
    const t = streamTask('KEEPALIVE please');
    assertStall('keep-alive only', await settled(t.id, WAIT_MS), startedAt);
}

// ---- 5. no answer at all --------------------------------------------------------
console.log('\n=== a provider that never answers ===');
{
    const startedAt = Date.now();
    const t = streamTask('NEVER please');
    assertStall('never answers', await settled(t.id, WAIT_MS), startedAt);
}

// ---- 6. a cancel before the limit ----------------------------------------------
console.log('\n=== a cancel while a stream is quiet ===');
{
    const t = streamTask('ONE_THEN_QUIET again');
    await new Promise(r => setTimeout(r, IDLE_MS / 3));
    tasks.cancelTask(t.id);
    const s = await settled(t.id, WAIT_MS);
    ok('it is cancelled, not failed', s?.status === 'cancelled', JSON.stringify({ status: s?.status, failure: s?.failure?.message }));
}
// The queue settles any aborted task as cancelled whatever was thrown, so the
// stream itself is asked: a caller's abort comes out as that abort, never as
// a stall, and well before the limit.
{
    const ctl = new AbortController();
    const startedAt = Date.now();
    setTimeout(() => ctl.abort(), IDLE_MS / 3);
    let thrown = null;
    try {
        for await (const part of ai.streamResponse('ONE_THEN_QUIET direct', 'You are a stub.', [], { signal: ctl.signal })) void part;
    } catch (err) { thrown = err; }
    const took = Date.now() - startedAt;
    ok('the stream ends on the abort, not at the limit', thrown != null && took < IDLE_MS, `${took} ms`);
    ok('…and what it throws is not a stall', thrown?.stalled !== true && thrown?.name !== 'TimeoutError',
        JSON.stringify({ name: thrown?.name, stalled: thrown?.stalled, message: String(thrown?.message).slice(0, 120) }));
}

// ---- 8. the transport's own limit, after output ---------------------------------
// Node's fetch ends a silent body by itself (undici's body timeout, 300 s in
// the app; shrunk here through the global dispatcher, with the app's limit
// raised above it). The silence it reports is the gap since the last part, not
// the request's age: 3.2 s of steady output came first.
console.log('\n=== the transport ends a body that went silent after output ===');
{
    const require = createRequire(import.meta.url);
    const { Agent, getGlobalDispatcher, setGlobalDispatcher } = require('undici');
    const was = getGlobalDispatcher();
    setGlobalDispatcher(new Agent({ bodyTimeout: BODY_TIMEOUT_MS }));
    if (ai.STREAM_IDLE) ai.STREAM_IDLE.ms = 60_000;
    let thrown = null;
    try {
        for await (const part of ai.streamResponse('PARTS_THEN_QUIET please', 'You are a stub.', [], {})) void part;
    } catch (err) { thrown = err; }
    setGlobalDispatcher(was);
    if (ai.STREAM_IDLE) ai.STREAM_IDLE.ms = IDLE_MS;
    ok('it ends as a stall', thrown?.stalled === true, JSON.stringify({ name: thrown?.name, code: thrown?.cause?.code, message: String(thrown?.message).slice(0, 160) }));
    // undici's timers tick coarsely (up to about twice the limit); the request's
    // age is the output time plus that, so anything under the output time is
    // the gap alone.
    const outputMs = QUIET_AFTER * STEP_MS;
    ok(`…and reports the silence since the last part, not the request's age (${thrown?.idleMs} ms, output took ${outputMs} ms)`,
        typeof thrown?.idleMs === 'number' && thrown.idleMs >= BODY_TIMEOUT_MS / 2 && thrown.idleMs < outputMs, String(thrown?.idleMs));
}

// ---- 9. the same, with a caller that pauses after the last part -----------------
// The caller holds the last part for longer than the transport's limit before it
// asks for the next one. That pause is the caller's, not the provider's: the
// reported silence is the app's own wait for the part, so it stays under the
// pause (counted from the last part it would be the pause and more).
console.log('\n=== a caller that pauses after the last part is not counted ===');
{
    const PAUSE_MS = 4000;
    const require = createRequire(import.meta.url);
    const { Agent, getGlobalDispatcher, setGlobalDispatcher } = require('undici');
    const was = getGlobalDispatcher();
    setGlobalDispatcher(new Agent({ bodyTimeout: BODY_TIMEOUT_MS }));
    if (ai.STREAM_IDLE) ai.STREAM_IDLE.ms = 60_000;
    let thrown = null;
    let seen = 0;
    try {
        for await (const part of ai.streamResponse('PARTS_THEN_QUIET slowly', 'You are a stub.', [], {})) {
            if (part?.type === 'content' && ++seen === QUIET_AFTER) await new Promise(r => setTimeout(r, PAUSE_MS));
        }
    } catch (err) { thrown = err; }
    setGlobalDispatcher(was);
    if (ai.STREAM_IDLE) ai.STREAM_IDLE.ms = IDLE_MS;
    ok('it ends as a stall after every part was read', thrown?.stalled === true && seen === QUIET_AFTER,
        JSON.stringify({ seen, name: thrown?.name, code: thrown?.cause?.code, message: String(thrown?.message).slice(0, 160) }));
    ok(`…and the caller's ${PAUSE_MS} ms pause is not reported as silence (${thrown?.idleMs} ms)`,
        typeof thrown?.idleMs === 'number' && thrown.idleMs < PAUSE_MS - 500, String(thrown?.idleMs));
}

// ---- 10. an Ollama host that never answers ----------------------------------------
// The Ollama client's own abort() reaches a streamed request only after its
// response arrived, so a stall before the headers left the request open on the
// host while the slot moved on. The stall must close it, as case 2 asks of the
// OpenAI-compatible path.
console.log('\n=== an Ollama host that never answers: the request is closed ===');
{
    const env = { provider: process.env.AI_PROVIDER, url: process.env.AI_OLLAMA_URL };
    process.env.AI_PROVIDER = 'ollama';
    process.env.AI_OLLAMA_URL = `http://127.0.0.1:${stub.address().port}`;
    const before = closedEarly;
    let thrown = null;
    try {
        for await (const part of ai.streamResponse('NEVER on ollama', 'You are a stub.', [], {})) void part;
    } catch (err) { thrown = err; }
    process.env.AI_PROVIDER = env.provider;
    if (env.url === undefined) delete process.env.AI_OLLAMA_URL; else process.env.AI_OLLAMA_URL = env.url;
    ok('it ends as a stall', thrown?.stalled === true, JSON.stringify({ name: thrown?.name, message: String(thrown?.message).slice(0, 160) }));
    // The close travels over loopback; give it a moment, not a limit's worth.
    for (let i = 0; i < 20 && closedEarly === before; i++) await new Promise(r => setTimeout(r, 50));
    ok('…and the request to the Ollama host was closed by the app', closedEarly === before + 1, `${closedEarly - before} closed`);
}

for (const res of open) res.destroy();
await new Promise(r => stub.close(r));
stub.closeAllConnections?.();
try { db.close(); } catch { /* already closed */ }
try { rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a held file; the OS temp sweep gets it */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
