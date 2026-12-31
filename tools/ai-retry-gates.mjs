// tools/ai-retry-gates.mjs — transient upstream failures are retried, permanent ones are not.
//
// Run:  node tools/ai-retry-gates.mjs
//
// Why this exists: a retry that silently does not retry is indistinguishable
// from no retry at all. Nothing throws, nothing logs a difference, and the only
// symptom is the one it was written to remove — a learner's question thrown
// away by one 429 from a free tier. The inverse is worse and just as quiet:
// retrying a 401 sends a bad key three times and takes three times as long to
// tell anyone the key is bad.
//
// So this drives the REAL `generateResponse` against a stub endpoint that can be
// told what to answer, and counts the requests that actually arrive. Loopback
// only: no model, no internet, and a scratch DB + scratch VAULT_ROOT set
// IN-PROCESS before `ai.js` is imported — a shell `DB_PATH=` prefix has silently
// failed to apply here before, and `database.js` migrates and sweeps at import.

import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { inspect } from 'node:util';

const scratch = mkdtempSync(join(tmpdir(), 'ai-retry-gates-'));
process.env.DB_PATH = join(scratch, 'scratch.db');
process.env.VAULT_ROOT = join(scratch, 'vault');

// A stub OpenAI-compatible endpoint. `plan` is consumed one entry per request.
let plan = [];
let hits = [];
/** How many stream chunks each streamed reply managed to send before it ended or was cut. */
let streamed = [];
const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
        hits.push({ url: req.url, at: Date.now(), body });
        const step = plan.shift() ?? { status: 200 };
        if (step.retryAfter !== undefined) res.setHeader('Retry-After', String(step.retryAfter));
        if (step.stream) {
            // A streamed reply: `reasoning` lines as the reasoning channel,
            // then `content`, then [DONE]. Written a chunk at a time so the
            // reader can cut it short — a loop guard that only fires after
            // the whole body has arrived has not stopped anything.
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            const lines = step.stream.map(part => `data: ${JSON.stringify({ choices: [{ delta: part }] })}\n\n`);
            // `streamError`: the stream ends in an error EVENT, not a status —
            // OpenRouter's shape for a refusal it decides after the 200 is sent
            // ("temporarily rate-limited upstream").
            const tail = step.streamError
                ? `data: ${JSON.stringify({ error: step.streamError, choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }] })}\n\n`
                : `${step.finish ? `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: step.finish }] })}\n\n` : ''}${step.hangUp ? '' : 'data: [DONE]\n\n'}`;
            let i = 0;
            let sent = 0;
            const tick = () => {
                if (res.destroyed || res.writableEnded) { streamed.push(sent); return; }
                if (i >= lines.length) { res.write(tail); res.end(); streamed.push(sent); return; }
                res.write(lines[i++]); sent++;
                setImmediate(tick);
            };
            tick();
            return;
        }
        if (step.empty) {
            // 200 OK with no answer in it — what a reasoning-first model returns
            // when it spends the whole reply thinking. `empty` carries the
            // reply's own account of itself (finish_reason, usage), which is
            // the only thing that tells a person what happened.
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                choices: [{ message: { content: step.empty.content ?? '' }, finish_reason: step.empty.finishReason ?? 'stop' }],
                ...(step.empty.reasoningTokens
                    ? { usage: { completion_tokens_details: { reasoning_tokens: step.empty.reasoningTokens } } }
                    : {}),
            }));
        } else if (step.status === 200) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
        } else {
            res.writeHead(step.status, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: step.message ?? `stub says ${step.status}` } }));
        }
    });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

// The env overrides `getAISettings` honours, so the real code path is exercised
// without touching any settings row.
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${port}/v1`;
process.env.AI_MODEL = 'stub-model';

const { generateResponse, streamResponse, reasoningLoopDetected, isReasoningLoop, LOOP_WINDOW_UNITS, aiExtraBody,
    readReplyShape, emptyReplyReason } = await import('../server/ai.js');
const db = (await import('../server/database.js')).default;
db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('ai_enabled', 'true');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (name) => console.log(`\n${name}`);

async function run(steps, timeout, call = {}) {
    plan = [...steps];
    hits = [];
    const started = Date.now();
    try {
        const content = await generateResponse('hi', '', [], { operation: 'chat', timeout, ...call });
        return { content, requests: hits.length, ms: Date.now() - started, error: null };
    } catch (e) {
        return { content: null, requests: hits.length, ms: Date.now() - started, error: e };
    }
}

section('transient failures are retried');
{
    const r = await run([{ status: 429 }, { status: 200 }]);
    check('a 429 followed by success answers, and sends 2 requests',
        r.content === 'ok' && r.requests === 2, `${r.requests} requests, err=${r.error?.message}`);
}
{
    const r = await run([{ status: 503 }, { status: 502 }, { status: 200 }]);
    check('two 5xx then success answers, and sends 3 requests',
        r.content === 'ok' && r.requests === 3, `${r.requests} requests`);
}
{
    const r = await run([{ status: 429 }, { status: 429 }, { status: 429 }]);
    check('a quota that stays spent gives up after exactly 3 attempts',
        r.error && r.requests === 3, `${r.requests} requests`);
    check('...and the error still carries the status', r.error?.httpStatus === 429, String(r.error?.httpStatus));
    check('...and records how many attempts it took', r.error?.attempts === 3, String(r.error?.attempts));
}

section('permanent failures are answers, not hiccups');
// Repeating the question does not change a bad key, an unpaid bill or a model
// that does not exist — and doing so delays the only useful message threefold.
for (const [status, what] of [[401, 'a rejected key'], [402, 'a billing refusal'], [404, 'an unknown model'], [400, 'a malformed request']]) {
    const r = await run([{ status }, { status: 200 }]);
    check(`${what} (${status}) is not retried`, r.error !== null && r.requests === 1,
        `${r.requests} requests, error=${r.error ? 'yes' : 'no'}`);
}

/* ── an account that can afford a smaller answer ─────────────────────────────
 *
 * A request with no `max_tokens` is reserved credit for the model's whole
 * output limit; OpenRouter refuses it (402) when the key cannot cover that,
 * naming what it can. Every lesson then failed, retried every few minutes,
 * for an answer a hundredth of that size. */
section('a 402 that names what the account can afford is asked once more under it');
{
    const afford = (n) => ({ status: 402, message: `This request requires more credits, or fewer max_tokens. You requested up to 131072 tokens, but can only afford ${n}. To increase, visit https://openrouter.ai/workspaces/w1/keys/${'ab12'.repeat(16)} and adjust the key's daily limit` });
    const capOf = (hit) => { try { return JSON.parse(hit.body).max_tokens; } catch { return 'unreadable'; } };
    let r = await run([afford(78309), { status: 200 }]);
    const caps = hits.map(capOf);
    check('the chat answers on the second request', r.content === 'ok' && r.requests === 2, `${r.requests} requests, err=${r.error?.message}`);
    check('…the first named no cap, the second one under what the account can afford', caps[0] === undefined && caps[1] > 0 && caps[1] < 78309, JSON.stringify(caps));
    r = await runStream([afford(78309), { stream: [{ content: 'drawn' }] }]);
    check('a streamed answer is asked again the same way', r.content === 'drawn' && r.requests === 2 && capOf(hits[1]) < 78309, `${r.requests} requests, err=${r.error?.message}`);
    r = await run([afford(78309), afford(70000), { status: 200 }]);
    check('…once: a second 402 stands', r.error?.httpStatus === 402 && r.requests === 2, `${r.requests} requests`);
    check('…and its error keeps the key page, not the key\'s hash', !!r.error && !/ab12ab12/.test(r.error.message) && /openrouter\.ai\/workspaces\/w1\/keys/.test(r.error.message), r.error?.message);
    // A deployment's own cap (AI_EXTRA_BODY) is what it sent before: no cap
    // of ours may replace it with nothing on an ordinary request.
    process.env.AI_EXTRA_BODY = JSON.stringify({ max_tokens: 1234 });
    r = await run([{ status: 200 }]);
    check('a deployment\'s own max_tokens still reaches the endpoint', r.content === 'ok' && capOf(hits[0]) === 1234, JSON.stringify(hits.map(capOf)));
    delete process.env.AI_EXTRA_BODY;
    r = await run([afford(900), { status: 200 }]);
    check('an account that can afford only a few hundred tokens is not asked again: the answer would be cut short', r.error?.httpStatus === 402 && r.requests === 1, `${r.requests} requests`);
}

/* ── a reply with no answer in it ───────────────────────────────────────────
 *
 * 200 OK, a well-formed body, an empty `content`. A bare `Model "X" returned an
 * empty response.` is true and useless: it describes the hole rather than what
 * happened, so the reader goes looking at the endpoint, the key and the app.
 * On OpenRouter/glm-5.3-flash the cause is the model spending its whole
 * allowance reasoning, which the reply itself reports in `finish_reason` and
 * `usage`.
 *
 * The control this gate is written against is that bare message: an assertion
 * that merely required an error would pass on code that stays silent, so each
 * case also demands the fact that explains it.
 */
section('a reply with no answer in it says why');
{
    const r = await run([{ empty: { reasoningTokens: 1200, finishReason: 'length' } }]);
    check('a model that thought instead of answering is an error, not an empty lesson', r.error !== null, r.content);
    check('…that is not the old six words', !/returned an empty response/.test(r.error?.message || ''), r.error?.message);
    check('…and names what it spent', /1,200 tokens of reasoning/.test(r.error?.message || ''), r.error?.message);
    check('…and points at the setting that fixes it', /think less/.test(r.error?.message || ''), r.error?.message);
    check('…flagged for the failure record', r.error?.emptyReply === true && r.error?.reasoningTokens === 1200,
        `${r.error?.emptyReply} / ${r.error?.reasoningTokens}`);
    // Asking a second time buys the same silence at twice the price.
    check('…and is asked exactly once', r.requests === 1, `${r.requests} requests`);
}
{
    const r = await run([{ empty: { finishReason: 'length' } }]);
    check('an output limit reached with nothing to show for it says so',
        /output limit/.test(r.error?.message || ''), r.error?.message);
}
{
    const r = await run([{ empty: { finishReason: '' } }]);
    check('an endpoint that explains nothing is not given an invented explanation',
        /reported no reason/.test(r.error?.message || '') && !/reasoning/.test(r.error?.message || ''), r.error?.message);
}
{
    // The same failure arriving a chunk at a time: thinking, then the end of the
    // stream. Without a check the turn simply stops — a blank answer, no error,
    // nothing to retry.
    plan = [{ stream: [{ reasoning_content: 'still thinking. ' }, { reasoning_content: 'and thinking. ' }] }];
    hits = []; streamed = [];
    let err = null, got = '';
    try {
        for await (const part of streamResponse('hi', '', [], {})) { if (part.type === 'content') got += part.content; }
    } catch (e) { err = e; }
    check('a stream that only ever thinks ends in an error, not a blank answer',
        err !== null && got === '', `${err?.message} / "${got}"`);
    check('…counting the reasoning it did send', /characters of reasoning/.test(err?.message || ''), err?.message);
}
{
    // Pure halves, against the shapes real endpoints send.
    check('OpenRouter\'s usage block is read', readReplyShape({
        choices: [{ finish_reason: 'length' }],
        usage: { completion_tokens_details: { reasoning_tokens: 42 } },
    }).reasoningTokens === 42);
    check('llama.cpp, which sends no completion_tokens_details, is read without throwing',
        readReplyShape({ choices: [{ finish_reason: 'stop' }], usage: { completion_tokens: 9 } }).reasoningTokens === 0);
    check('a body with nothing in it at all is read without throwing',
        readReplyShape({}).finishReason === '' && readReplyShape(undefined).reasoningTokens === 0);
    check('a local engine is not sent to a settings control it does not draw',
        !/Settings/.test(emptyReplyReason({ thinkingChars: 50, provider: 'ollama' })),
        emptyReplyReason({ thinkingChars: 50, provider: 'ollama' }));
}

/* ── an error inside a 200 stream ───────────────────────────────────────────
 *
 * OpenRouter sends the SSE headers before it knows whether the upstream will
 * serve the request, so a rate limit it learns about afterwards arrives as
 * HTTP 200 and then one `{"error":{"code":429}}` event. `aiFetchWithRetry`
 * only ever sees the 200, so without a check every one of those is a failed
 * request with nothing streamed. Retrying is safe exactly while nothing has
 * been yielded — the rule the status retry already follows.
 */
async function runStream(steps, call = {}) {
    plan = [...steps];
    hits = []; streamed = [];
    let content = '', thinking = '', error = null, done = false;
    try {
        for await (const part of streamResponse('hi', '', [], call)) {
            done ||= part.type === 'done';
            if (part.type === 'content') content += part.content;
            if (part.type === 'thinking') thinking += part.content;
        }
    } catch (e) { error = e; }
    return { content, thinking, error, done, requests: hits.length };
}
const rateLimited = { code: 429, message: 'stub-model is temporarily rate-limited upstream. Please retry shortly.' };
section('an error inside a 200 stream');
{
    const r = await runStream([{ stream: [], streamError: rateLimited }, { stream: [{ content: 'drawn' }] }]);
    check('an in-stream 429 before any token is retried, and the retry answers',
        r.content === 'drawn' && r.requests === 2, `${r.requests} requests, "${r.content}", err=${r.error?.message}`);
}
{
    const r = await runStream([{ stream: [], streamError: { code: 502, message: 'upstream bad gateway' } },
        { stream: [], streamError: { code: 503, message: 'overloaded' } }, { stream: [{ content: 'drawn' }] }]);
    check('in-stream 5xx are retried like their status twins',
        r.content === 'drawn' && r.requests === 3, `${r.requests} requests, err=${r.error?.message}`);
}
{
    const r = await runStream([{ stream: [], streamError: rateLimited }, { stream: [], streamError: rateLimited },
        { stream: [], streamError: rateLimited }, { stream: [{ content: 'never asked' }] }]);
    check('a rate limit that persists gives up after exactly 3 attempts', r.error !== null && r.requests === 3,
        `${r.requests} requests`);
    check('…with the endpoint\'s own sentence', /rate-limited upstream/.test(r.error?.message || ''), r.error?.message);
    check('…the code recorded as the status', r.error?.httpStatus === 429, String(r.error?.httpStatus));
    check('…and how many attempts it took', r.error?.attempts === 3, String(r.error?.attempts));
}
{
    const r = await runStream([{ stream: [], streamError: { code: 402, message: 'Insufficient credits' } }, { stream: [{ content: 'x' }] }]);
    check('an in-stream billing refusal (402) is an answer, asked once',
        r.error !== null && r.requests === 1 && r.error?.httpStatus === 402, `${r.requests} requests, ${r.error?.httpStatus}`);
}
{
    // Tokens on the learner's screen: a second attempt would splice two answers.
    const r = await runStream([{ stream: [{ content: 'half an ans' }], streamError: rateLimited }, { stream: [{ content: 'other' }] }]);
    check('an in-stream 429 after the answer began is NOT retried', r.error !== null && r.requests === 1,
        `${r.requests} requests, "${r.content}"`);
}
{
    const r = await runStream([{ stream: [{ reasoning_content: 'thinking…' }], streamError: rateLimited }, { stream: [{ content: 'other' }] }]);
    check('…nor after reasoning was shown', r.error !== null && r.requests === 1, `${r.requests} requests`);
}
{
    const r = await runStream([{ stream: [], streamError: rateLimited }, { status: 429, retryAfter: 0 }, { status: 429, retryAfter: 0 }, { stream: [{ content: 'never asked' }] }]);
    check('refusals in the stream and by status share one budget of 3 requests', r.error?.httpStatus === 429 && r.requests === 3, `${r.requests} requests, "${r.content}"`);
}

// `finish_reason: "length"` with text in it was once saved as a finished lesson, stopped mid-sentence.
section('a reply cut off at the length limit is a failure, not an answer');
{
    const half = 'A wave carries energy without';
    let r = await run([{ empty: { content: half, finishReason: 'length' } }]);
    check('a one-shot reply that hit the limit is not returned', r.content === null && r.error?.cutShort === true, JSON.stringify(r.content));
    check('…says so in a sentence the screen can translate', /cut off at its length limit/.test(r.error?.messageKey || ''), r.error?.message);
    check('…keeps the text and the reason for the failure record', r.error?.rawResponse === half && r.error?.finishReason === 'length', JSON.stringify(r.error?.rawResponse));
    check('…and is not paid for a second time', r.requests === 1, `${r.requests} requests`);
    r = await runStream([{ stream: [{ content: half }], finish: 'length' }]);
    check('a streamed one shows its text, then ends in that failure and not in "done"', r.error?.cutShort === true && r.content === half && !r.done, `${r.error?.message} ${r.content}`);
    r = await runStream([{ stream: [{ content: 'whole.' }], finish: 'stop' }]);
    check('a stream that says it finished still ends whole', !r.error && r.done && r.content === 'whole.', r.error?.message);
    // JSON or a drawing that closed before the limit is the answer, whatever a small model rambled on with. Drawings
    // nest, and may open with an XML line; prose may open with a bracket of its own that closes at once.
    for (const [reply, closed] of [
        ['{"items":[{"t":"a } b"}]}\n\nNote that the above', true], ['```json\n{"items":[{"t":"a"},{"t":"b', false],
        ['<svg viewBox="0 0 9 9"><path d="M0 0"/></svg>\n\nThis drawing', true], ['<svg viewBox="0 0 9 9"><path d="M0', false],
        ['<svg><svg viewBox="0 0 1 1"/><g></g></svg>\n\nThis drawing', true], ['<svg><svg></svg><path d="M0', false],
        ['<?xml version="1.0"?>\n<svg><g></g></svg>\n\nThis drawing', true], ['<?xml version="1.0"?>\n<svg><g>', false],
        ['[[photo:1]]\n\nThis photo shows the', false], ['[ ] Read the chapter\n[ ] Work out the', false],
        ['[1] says that the wave', false], ['[[1]](https://example.org) says that', false],
    ]) {
        r = await run([{ empty: { content: reply, finishReason: 'length' } }]);
        check(`${JSON.stringify(reply.slice(0, 34))} is ${closed ? 'a whole answer' : 'cut short'}`, closed ? r.content?.startsWith(reply.slice(0, 20)) : r.error?.cutShort === true, r.error?.message ?? r.content);
    }
    // An answer written to be read is not over where its first block is.
    for (const opening of ['```json\n{"name":"x"}\n```', '<svg viewBox="0 0 9 9"></svg>', '```html\n<!doctype html><html></html>\n```']) {
        const text = `${opening}\n\nThe name field is what npm uses to`;
        const said = await runStream([{ stream: [{ content: text }], finish: 'length' }], { job: 'conversation' });
        const explained = await run([{ empty: { content: text, finishReason: 'length' } }], undefined, { operation: 'explain' });
        check(`a conversation or an explanation that opens with ${JSON.stringify(opening.slice(0, 12))} and stops halfway is cut short`,
            said.error?.cutShort === true && explained.error?.cutShort === true, `${said.error?.message ?? 'whole'} / ${explained.error?.message ?? 'whole'}`);
    }
    const block = '```json\n{"items":[]}\n```\n\nThe list is';
    for (const [call, prose] of [[{ operation: 'authoring', callId: 'feed.lesson' }, true], [{ operation: 'summary', job: 'courses', callId: 'create.summary' }, true],
        [{ operation: 'summary', callId: 'atlas.region_name' }, false], [{ operation: 'summary', job: 'conversation', callId: 'assistant.lookup_decision' }, false],
        [{ operation: 'assistant_check', job: 'conversation', callId: 'settings.asked' }, false]]) {
        r = await run([{ empty: { content: block, finishReason: 'length' } }], undefined, call);
        check(`${call.callId}: its closed block is ${prose ? 'the start of what is read' : 'the whole answer, whatever follows'}`, prose ? r.error?.cutShort === true : r.content?.startsWith('```json'), r.error?.message ?? r.content);
    }
    r = await run([{ empty: { content: 'It says that', finishReason: 'length' } }]);
    check('a failure printed to the log does not print the reply', !inspect(r.error).includes('says that') && r.error?.rawResponse.includes('says that'));
    // The same two endings in other services' words.
    for (const [word, sort] of [['model_length', e => e?.cutShort === true], ['insufficient_system_resource', e => e?.httpStatus === 502], ['aborted', e => e?.httpStatus === 502]]) {
        r = await run([{ empty: { content: half, finishReason: word } }]);
        const streamed = await runStream([{ stream: [{ content: half }], finish: word }]);
        check(`"${word}" is no finished answer either, one-shot or streamed`, sort(r.error) && sort(streamed.error), `${r.error?.message ?? r.content} / ${streamed.error?.message}`);
    }
    r = await runStream([{ stream: [{ tool_calls: [{ index: 0, id: 'c1', function: { name: 'x', arguments: '{"q":' } }] }], finish: 'length' }]);
    check('a round of tool calls is still its reader\'s to judge', !r.error, r.error?.message);
    // The app asked for the short reply itself: the account is the reason it was cut.
    const poor = { status: 402, message: 'This request requires more credits. You requested up to 131072 tokens, but can only afford 5000.' };
    r = await run([poor, { empty: { content: 'half', finishReason: 'length' } }]);
    check('a reply cut at the cap the account can pay for is reported as the refusal it follows', r.error?.httpStatus === 402 && !r.error?.cutShort && /can only afford/.test(r.error?.responseBody || ''), `${r.error?.httpStatus} ${r.error?.message}`);
    r = await runStream([poor, { stream: [{ content: 'half' }], finish: 'length' }]);
    check('…streamed too', r.error?.httpStatus === 402 && r.content === 'half', `${r.error?.httpStatus} ${r.error?.message}`);
    const opened = '```json\n{"name":"x"}\n```\n\nThe name';
    r = await runStream([poor, { stream: [{ content: opened }], finish: 'length' }], { job: 'conversation' });
    check('…and where the answer opens with a code block', r.error?.httpStatus === 402 && r.content === opened, r.error?.message ?? 'whole');
    // Endpoints of the learner's own may never say a stream ended; the known services always do.
    r = await runStream([{ stream: [{ content: 'no finish, no DONE' }], hangUp: true }]);
    check('a local server that never says it finished is still believed', !r.error && r.content === 'no finish, no DONE', r.error?.message);
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('ai_api_format', 'deepseek');
    r = await runStream([{ stream: [{ content: 'half an ans' }], hangUp: true }, { stream: [{ content: 'other' }] }]);
    check('a known service that hangs up halfway ends in a failure, and is not asked again', r.error?.httpStatus === 502 && r.requests === 1 && r.content === 'half an ans', `${r.requests} requests, ${r.error?.message}`);
    db.prepare("DELETE FROM settings WHERE key = 'ai_api_format'").run();
}

section('Retry-After is honoured, up to a minute');
{
    const r = await run([{ status: 429, retryAfter: 1 }, { status: 200 }]);
    check('a 1-second Retry-After is waited out', r.content === 'ok' && r.ms >= 950, `${r.ms}ms`);
}
{
    // A free tier answering "3600" is telling us to give up, not to hold the request open for an hour. And waiting past
    // the call's own deadline would end in a timeout, which no other model is asked after: half of it is the most.
    for (const [what, retryAfter, timeout] of [['An hour-long Retry-After', 3600], ['One longer than half the call\'s own time', 3, 4000]]) {
        const r = await run([{ status: 429, retryAfter }, { status: 200 }], timeout);
        check(`${what} ends the call at once with the refusal, asked only once`, r.error?.httpStatus === 429 && r.requests === 1 && r.ms < 1000, `${r.requests} requests, ${r.ms}ms, ${r.error?.message}`);
    }
}

section('a model looping in its reasoning is stopped, not waited for');
{
    // A real reply: two lines in strict alternation for 29,824 characters.
    const loop = Array.from({ length: 300 }, (_, i) => (i % 2
        ? 'One detail: "write 100 words" might be interpreted as "write 100 words of explanation". I\'ll provide the paragraph.\n'
        : 'I will output the response.\n')).join('');
    check('the alternating pair is a loop', reasoningLoopDetected(loop) === true);
    const prose = Array.from({ length: 120 }, (_, i) => `Step ${i}: the ${['force', 'mass', 'field', 'charge'][i % 4]} on element ${i} is ${(i * 7) % 13} units, so the next term differs by ${i}. `).join('');
    check('a long derivation that varies is not', reasoningLoopDetected(prose) === false);
    check('too little text is never a loop', reasoningLoopDetected('I will output the response.\n'.repeat(20)) === false);
    check('a window of the same line is a loop', reasoningLoopDetected('x'.repeat(1300) + 'I will output the response.\n'.repeat(LOOP_WINDOW_UNITS)) === true);
    check('an answer repeating a word on request is not watched', reasoningLoopDetected('word '.repeat(100)) === false);

    // Streamed: the guard must CUT the request, so the server sees the socket
    // close well before it has sent everything.
    const chunks = Array.from({ length: 900 }, (_, i) => ({ reasoning_content: i % 2 ? 'One detail: the count might be words or letters. ' : 'I will verify the count.\n' }));
    chunks.push({ content: 'never reached' });
    plan = [{ stream: chunks }]; hits = []; streamed = [];
    let err = null, yielded = 0;
    try {
        for await (const part of streamResponse('hi', '', [], { think: true })) { if (part.type === 'thinking') yielded++; }
    } catch (e) { err = e; }
    await new Promise(r => setTimeout(r, 150));
    check('the loop is thrown as a tagged error', err !== null && isReasoningLoop(err), err?.message);
    check('…which names the cause in words', /repeating itself/.test(err?.message || ''), err?.message);
    check('…and the stream was cut, not drained', yielded < chunks.length && (streamed[0] ?? chunks.length) < chunks.length, `${yielded} yielded, ${streamed[0]} sent of ${chunks.length}`);

    const fine = Array.from({ length: 200 }, (_, i) => ({ reasoning_content: `Point ${i}: consider term ${i} and its neighbour ${i + 1}. ` }));
    fine.push({ content: 'the answer' });
    plan = [{ stream: fine }]; hits = [];
    let content = '', thrown = null;
    try {
        for await (const part of streamResponse('hi', '', [], { think: true })) { if (part.type === 'content') content += part.content; }
    } catch (e) { thrown = e; }
    check('a reply that reasons at length without looping is left alone', thrown === null && content === 'the answer', thrown?.message);
}

/* ── the endpoint's own request fields ──────────────────────────────────────
 *
 * `AI_EXTRA_BODY` exists so a deployment can say something the /v1 protocol has
 * no word for — the case it was built for is OpenRouter's
 * `{"provider":{"zdr":true,"data_collection":"deny"}}`, which is the only way
 * to keep a request on Zero-Data-Retention endpoints and is per-request, not an
 * account setting. A privacy flag that silently stops being sent is the worst
 * kind of bug here: nothing fails, the answers keep arriving, and the only
 * thing that changed is a promise made to whoever's notes are in the prompt.
 * So this asserts it on the WIRE, from the stub's own record of what arrived,
 * and then scans the source so a fifth call site cannot quietly skip it.
 */
section('extra request fields reach the endpoint');
{
    delete process.env.AI_EXTRA_BODY;
    await run([{ status: 200 }]);
    const sent = JSON.parse(hits[0].body);
    // `reasoning` is the automatic thinking level (effortFor in ai.js), which
    // every OpenAI-compatible call carries; the env adds nothing beside it.
    check('unset by default — nothing is added to the body',
        Object.keys(sent).sort().join(',') === 'messages,model,reasoning,stream,temperature,top_p', Object.keys(sent).join(','));

    process.env.AI_EXTRA_BODY = '{"provider":{"zdr":true,"data_collection":"deny","order":["baseten","fireworks"]}}';
    await run([{ status: 200 }]);
    const withExtra = JSON.parse(hits[0].body);
    check('a provider block arrives verbatim',
        withExtra.provider?.zdr === true
        && withExtra.provider?.data_collection === 'deny'
        && JSON.stringify(withExtra.provider?.order) === '["baseten","fireworks"]', hits[0].body);
    check('…and the app\'s own fields are still there',
        withExtra.model === 'stub-model' && Array.isArray(withExtra.messages) && withExtra.stream === false);

    // The whole point of merging the extra object FIRST. A deployment file is
    // edited by hand, on a machine nobody is watching, by someone who is not
    // reading this code — it may add a field, never re-point a request.
    process.env.AI_EXTRA_BODY = '{"model":"hijacked","stream":true,"temperature":9,"messages":[],"provider":{"zdr":true}}';
    await run([{ status: 200 }]);
    const clash = JSON.parse(hits[0].body);
    check('it cannot override the model, the stream flag, the temperature or the messages',
        clash.model === 'stub-model' && clash.stream === false && clash.temperature !== 9 && clash.messages.length > 0,
        hits[0].body);
    check('…while the fields it is allowed to add still arrive', clash.provider?.zdr === true);

    // An unparseable env var must cost the extra fields, never the app.
    process.env.AI_EXTRA_BODY = '{"provider":{ oops';
    const broken = await run([{ status: 200 }]);
    check('malformed JSON is dropped, and the request still answers',
        broken.content === 'ok' && !('provider' in JSON.parse(hits[0].body)), broken.error?.message);

    process.env.AI_EXTRA_BODY = '["provider"]';
    check('a JSON value that is not an object is dropped', Object.keys(aiExtraBody()).length === 0);
    process.env.AI_EXTRA_BODY = '"just a string"';
    check('…a bare string too', Object.keys(aiExtraBody()).length === 0);
    delete process.env.AI_EXTRA_BODY;
    check('unsetting it empties the cache rather than keeping the last value', Object.keys(aiExtraBody()).length === 0);
}

section('every OpenAI-compatible request is built the same way');
{
    // The gate rather than the inspection: the failure this prevents is a new
    // call site written with a bare JSON.stringify, which sends a body that is
    // correct in every way except that the deployment's privacy flags are
    // missing from it. Matches only a URL built as a template literal
    // (`${base}/chat/completions`), so prose and the suffix-stripping regex in
    // normalizeOpenAIBaseUrl are not call sites.
    const target = /`\$\{[^`]*\}\/(?:chat\/completions|embeddings)`/g;
    let found = 0, bare = [];
    for (const file of ['../server/ai.js', '../server/embeddings.js']) {
        const src = readFileSync(new URL(file, import.meta.url), 'utf8');
        for (const m of src.matchAll(target)) {
            found++;
            const after = src.slice(m.index, m.index + 900);
            const body = after.match(/body:\s*([\w.]+)\s*\(/);
            if (!body) bare.push(`${file}: no body: within 900 chars of ${m[0]}`);
            else if (body[1] !== 'openAIBody') bare.push(`${file}: ${m[0]} sends body: ${body[1]}(`);
        }
    }
    check('all four OpenAI-compatible POSTs were found', found === 4, `${found} found`);
    check('every one of them builds its body with openAIBody()', bare.length === 0, bare.join('; '));

    // And the other direction, which a scan for the hosted call sites cannot
    // see: Ollama is a local engine on the learner's own machine. Handing it a
    // hosted endpoint's routing fields is meaningless at best, and it muddles
    // the one thing this mechanism is for — a flag that only makes sense where
    // the data actually leaves.
    const emb = readFileSync(new URL('../server/embeddings.js', import.meta.url), 'utf8');
    // Anchored on the template literal that BUILDS the URL, not on the first
    // mention of the path — which is in this module's header comment.
    const ollama = emb.slice(emb.indexOf('}/api/embed`'));
    check('the local Ollama endpoint is NOT handed them',
        /body:\s*JSON\.stringify\(/.test(ollama.slice(0, 400)) && !/body:\s*openAIBody\(/.test(ollama.slice(0, 400)));
}

section('an error event that quotes the key');
{
    process.env.AI_API_KEY = 'sk-test-12345678';
    const r = await runStream([{ stream: [], streamError: { code: 401, message: 'Incorrect API key provided: sk-test-12345678.' } }]);
    delete process.env.AI_API_KEY;
    check('the stream ends in an error', r.error !== null);
    check('…whose message does not carry the key', !!r.error && !r.error.message.includes('sk-test-12345678') && r.error.message.includes('[key]'), r.error?.message);
}

section('the feed retries a busy endpoint, never a refusal');
{
    const { isTransient } = await import('../server/feedGen.js');
    const refused = (await run([{ status: 400 }])).error;
    check('the real error of a 400 is not transient', !!refused && !isTransient(refused), refused?.message);
    const busy = (await run([{ status: 503 }, { status: 503 }, { status: 503 }])).error;
    check('the real error of a 503 is transient', !!busy && isTransient(busy), busy?.message);
    // An address or a reply may hold the digits "503": only the status counts.
    const at = (status, text) => Object.assign(new Error(`Chat request to http://127.0.0.1:35030/v1 failed (${status}): ${text}`), { httpStatus: status });
    const ollama = (status, text) => Object.assign(new Error(text), { name: 'ResponseError', status_code: status });
    for (const [want, err] of [
        [false, at(400, 'no such model')], [false, at(401, 'invalid key')], [false, at(400, 'malformed request, upstream returned 502 before')],
        [true, at(503, 'overloaded')], [true, at(502, 'bad gateway')], [true, at(400, 'rate limit reached for this key')],
        [true, new Error('fetch failed')], [true, new Error('Chat request failed (504)')],
        [true, new Error('stream ended: upstream answered 503 Service Unavailable')], [true, new Error('stream ended: upstream returned 503.')],
        [true, new Error('stream ended, error:503')], [true, new Error('proxy said HTTP/1.1 502 Bad Gateway')], [true, new Error('stream ended: 504 Gateway Timeout')],
        [false, new Error('the reply ran past max 502 tokens')], [false, new Error('model v1.503 refused the prompt')],
        [false, new Error('connect refused by 127.0.0.1:35030 (bad key)')], [false, new Error('GET https://api503.example/v1/models failed (404)')],
        [true, ollama(502, 'Error 502: Bad Gateway')], [true, ollama(503, '<html><title>Service Temporarily Unavailable</title></html>')],
        [false, ollama(404, 'model "x" not found, try pulling it first')],
    ]) check(`${want ? 'transient' : 'a refusal'}: ${err.message.slice(0, 90)}`, isTransient(err) === want);
    check('a cancel is never transient', isTransient(new Error('fetch failed'), AbortSignal.abort()) === false);
}

server.close();
// Close the handle before deleting: on Windows an open better-sqlite3 file
// cannot be removed, and a scratch directory left in TEMP must not be the thing
// that fails a suite.
try { db.close(); } catch { /* already closed */ }
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* the OS will */ }
console.log('\n--- a provider that quotes the key it refused ---');
{
    const { withoutKey } = await import('../server/ai.js');
    const quoted = 'abc"defgh';
    check('the key is cut out of the error text', withoutKey('Incorrect key sk-test-12345678.', { apiKey: 'sk-test-12345678' }) === 'Incorrect key [key].');
    check('...also as a serialiser wrote it', !withoutKey(JSON.stringify({ error: { message: `key ${quoted}` } }), { apiKey: quoted }).includes('defgh'));
    check('a short key withholds the text it appears in', withoutKey('the cat sat', { apiKey: 'cat' }) === '');
    check('text without the key is left as it is', withoutKey('no such model', { apiKey: 'cat' }) === 'no such model' && withoutKey('plain', undefined) === 'plain');
    const hash = 'f0'.repeat(32);
    check('a link to the key\'s own page keeps the page and loses the key\'s hash',
        withoutKey(`visit https://openrouter.ai/settings/keys/${hash} and adjust`, { apiKey: 'sk-test-12345678' }) === 'visit https://openrouter.ai/settings/keys and adjust');

    // The wire reduces an error body to its fields and clips each one. A key
    // that straddles a clip, or sits in the nested upstream answer, must be
    // gone before that happens.
    const { modelFetch } = await import('../server/aiWire.js');
    const key = 'sk-test-ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const ask = async (body, headers) => {
        const stub = async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 401, headers: { 'content-type': 'application/json' } });
        const quiet = console.warn; console.warn = () => { };
        try { return await (await modelFetch(stub)('http://127.0.0.1:9/v1/chat/completions', { headers })).text(); }
        finally { console.warn = quiet; }
    };
    const bearer = { Authorization: `Bearer ${key}` };
    const leaks = (text) => { for (let n = 8; n <= key.length; n++) if (text.includes(key.slice(0, n))) return true; return false; };
    const atClip = await ask({ error: { message: 'bad key', code: 'x'.repeat(110) + key } }, bearer);
    check('a key across the clip of the code field leaves no piece behind', !leaks(atClip), atClip);
    const atMessage = await ask({ error: { message: 'y'.repeat(490) + key } }, bearer);
    check('…nor across the clip of the message', !leaks(atMessage), atMessage);
    const nested = await ask({ error: { message: 'Provider returned error', metadata: { raw: { error: { message: `Incorrect key ${key}` } } } } }, bearer);
    check('a key in the nested upstream answer is cut out', !leaks(nested) && nested.includes('[key]'), nested);
    const xKey = await ask({ error: { message: `invalid x-api-key ${key}` } }, { 'x-api-key': key });
    check('a key sent as x-api-key is cut out too', !leaks(xKey), xKey);
    const asHeaders = await ask({ error: { message: `Incorrect key ${key}` } }, new Headers(bearer));
    check('…and one carried in a Headers object', !leaks(asHeaders) && asHeaders.includes('[key]'), asHeaders);
    // A body cut off at the read limit is not JSON any more and is not one
    // short line, so nothing of it is kept.
    const cut = await ask(JSON.stringify({ error: { message: 'z'.repeat(70000) } }).slice(0, 65536 - 12) + key, bearer);
    check('a body cut off at the read limit inside the key keeps nothing', cut === '', cut.slice(0, 80));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
