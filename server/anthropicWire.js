/*
 * Anthropic's native Messages API, behind the OpenAI-compatible wire.
 *
 * Every model call is written in the OpenAI chat-completions shape
 * (server/ai.js). Anthropic's own compatible endpoint is a beta that drops
 * prompt caching and extended thinking, so this module calls `/v1/messages` and
 * translates at the transport: an OpenAI-shaped request goes in, an
 * OpenAI-shaped Response (JSON or SSE) comes back.
 *
 * Translation rules:
 *   - SYSTEM. Leading system messages become the top-level `system` blocks; a
 *     later one becomes a user turn, since only a leading one may sit before the
 *     cached prefix. A system text carrying chat's per-turn tail (chatContext.js
 *     `NOW_BLOCK_HEADING`) is cut there into two blocks, and the cache
 *     breakpoint goes before the cut.
 *   - CACHING. One explicit breakpoint on the last stable system block.
 *     Automatic caching of the conversation tail only on a request with tools
 *     (lookup rounds resend the turn); on a one-shot call it writes a prefix
 *     nobody reads back.
 *   - SAMPLING. `temperature` and `top_p` are never sent: current models refuse
 *     non-default values.
 *   - THINKING. Adaptive and summarised, only on a model whose catalogue entry
 *     says it takes it; effort only at levels the catalogue lists. An
 *     undescribed model gets neither.
 *   - TOOL ROUNDS. A round ending in tool calls must be sent back with its
 *     thinking blocks verbatim (signature included), or the next round is
 *     refused. The blocks are held here, keyed by the reply's first tool-call
 *     id, and restored when that assistant message returns.
 *   - REFUSALS. A model may decline a request, also halfway through its reply
 *     (`stop_reason: refusal`, said on as `content_filter`; ai.js keeps nothing
 *     of that reply). Where the catalogue lists fallback models the request asks
 *     for them (`fallbacks`), and the API lets one finish the reply. A
 *     `fallback` block marks the handover: text on both sides is one answer, a
 *     tool call before it is dropped, and the model that answered is named in
 *     `answered_model`.
 */

import { createHash } from 'node:crypto';
import { NOW_BLOCK_HEADING } from './chatContext.js';
import { BROKE_OFF, jsonResponse } from './httpBody.js';

const ANTHROPIC_VERSION = '2023-06-01';
const OFFICIAL_ORIGIN = 'https://api.anthropic.com';
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
/** Refusals billed even before any output; every other category is free there. */
const BILLED_REFUSALS = new Set(['bio', 'frontier_llm', 'reasoning_extraction']);
/*
 * `max_tokens` caps the thinking AND the answer together, so a level that
 * thinks longer needs a larger cap or the whole budget goes to thinking. The
 * request always STREAMS upstream, even for a caller that wants one JSON
 * answer, so a large cap never meets an HTTP timeout.
 */
export const MAX_TOKENS_BY_EFFORT = { none: 16000, minimal: 16000, low: 16000, medium: 32000, high: 64000, xhigh: 128000, max: 128000 };
const DEFAULT_MAX_TOKENS = 32000;
const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'];
const CAPS_TTL_MS = 60 * 60 * 1000;
const ROUND_CACHE_MAX = 200;

/**
 * Status codes the app's retry layer acts on. Anthropic's "overloaded" 529 is
 * mapped to 503.
 */
const statusForApp = (status) => (status === 529 ? 503 : status);

const capsCache = new Map();          // `${origin}|${model}` → { caps, at }
const roundBlocks = new Map();        // first tool_use id → content blocks, insertion-ordered
const fallbackRefused = new Map();    // `${origin}|${model}|${hash of the key}` → when the API turned the field down for that account

const handoverAt = (blocks) => blocks.findLastIndex(b => b.type === 'fallback');

/** A reply as the next request must carry it: of what came before the last
 *  handover only the text, and no empty text block (the API refuses one). */
function replayable(blocks) {
    const at = handoverAt(blocks);
    return blocks.filter((b, i) => (b.type === 'text' ? !!b.text : i >= at || b.type === 'fallback'));
}

function rememberRound(reply) {
    const blocks = replayable(reply);
    const first = blocks.find(b => b.type === 'tool_use');
    if (!first) return;
    roundBlocks.set(first.id, blocks);
    while (roundBlocks.size > ROUND_CACHE_MAX) roundBlocks.delete(roundBlocks.keys().next().value);
}

/** For the gate: forget every remembered round and model entry. */
export function resetAnthropicWireState() { capsCache.clear(); roundBlocks.clear(); fallbackRefused.clear(); }

/** A system text cut where the per-turn tail begins (chatContext.js), so the
 *  breakpoint can sit on the part that is the same every turn. */
export function splitAtVolatileTail(text) {
    if (!text) return [];
    const at = text.lastIndexOf(NOW_BLOCK_HEADING);
    if (at <= 0) return [text];
    return [text.slice(0, at), text.slice(at)];
}

function textOf(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map(p => (typeof p === 'string' ? p : p?.text || '')).join('');
    return '';
}

/** An OpenAI content part → an Anthropic block, or null for one it cannot carry. */
function partToBlock(part) {
    if (typeof part === 'string') return part ? { type: 'text', text: part } : null;
    if (part?.type === 'text') return part.text ? { type: 'text', text: part.text } : null;
    if (part?.type === 'image_url') {
        const url = String(part.image_url?.url || '');
        const data = /^data:([^;,]+);base64,(.*)$/s.exec(url);
        if (data) return { type: 'image', source: { type: 'base64', media_type: data[1], data: data[2] } };
        if (/^https:\/\//i.test(url)) return { type: 'image', source: { type: 'url', url } };
    }
    return null;
}

function userBlocks(content) {
    if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : [];
    return (Array.isArray(content) ? content : []).map(partToBlock).filter(Boolean);
}

function assistantBlocks(m) {
    const calls = Array.isArray(m.tool_calls) ? m.tool_calls : [];
    if (calls.length) {
        const kept = roundBlocks.get(calls[0]?.id);
        if (kept) return kept;
    }
    const blocks = [];
    const text = textOf(m.content);
    if (text) blocks.push({ type: 'text', text });
    for (const c of calls) {
        let input = {};
        try { input = JSON.parse(c.function?.arguments || '{}') || {}; } catch { input = {}; }
        blocks.push({ type: 'tool_use', id: c.id, name: c.function?.name || '', input });
    }
    return blocks;
}

/**
 * The OpenAI-shaped body as an Anthropic Messages body. Pure apart from the
 * remembered tool rounds; `caps` is the model's catalogue entry or null, and
 * `fallbacks` asks the API to let another model finish what this one declines.
 */
export function toAnthropicRequest(body, { caps = null, fallbacks = false } = {}) {
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const system = [];
    let stableSystemEnd = -1;     // index of the block that carries the breakpoint
    let i = 0;
    for (; i < messages.length && messages[i]?.role === 'system'; i++) {
        const c = messages[i].content;
        const parts = Array.isArray(c) && c.length > 1
            ? c.map(p => (typeof p === 'string' ? p : p?.text || '')).filter(Boolean)
            : splitAtVolatileTail(textOf(c));
        parts.forEach((text, k) => {
            system.push({ type: 'text', text });
            if (parts.length === 1 || k < parts.length - 1) stableSystemEnd = system.length - 1;
        });
    }

    const out = [];
    const push = (role, blocks) => {
        if (!blocks.length) return;
        const last = out[out.length - 1];
        // Consecutive turns of one role are merged here rather than left to the
        // API, so the tool results of one round always share ONE user message.
        if (last && last.role === role) last.content.push(...blocks);
        else out.push({ role, content: [...blocks] });
    };
    for (; i < messages.length; i++) {
        const m = messages[i] || {};
        if (m.role === 'system') push('user', [{ type: 'text', text: textOf(m.content) }].filter(b => b.text));
        else if (m.role === 'user') push('user', userBlocks(m.content));
        else if (m.role === 'assistant') push('assistant', assistantBlocks(m));
        else if (m.role === 'tool') {
            push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: textOf(m.content) || '(no result)' }]);
        }
    }
    // The API wants a conversation to open with the learner.
    if (out[0]?.role === 'assistant') out.unshift({ role: 'user', content: [{ type: 'text', text: '(continue)' }] });

    // The level actually sent (below) decides the cap, so it is settled first.
    const effort = anthropicEffort(body.reasoning?.effort || body.reasoning_effort, caps);
    const ceiling = Number(caps?.max_tokens) || DEFAULT_MAX_TOKENS;
    const req = {
        model: body.model,
        max_tokens: Math.min(ceiling, MAX_TOKENS_BY_EFFORT[effort] || DEFAULT_MAX_TOKENS),
        messages: out,
        stream: true,
    };
    if (system.length) {
        if (stableSystemEnd >= 0) system[stableSystemEnd] = { ...system[stableSystemEnd], cache_control: { type: 'ephemeral' } };
        req.system = system;
    }

    const tools = Array.isArray(body.tools) ? body.tools : [];
    if (tools.length) {
        req.tools = tools.map(t => ({
            name: t.function?.name || t.name,
            description: t.function?.description || t.description || '',
            input_schema: t.function?.parameters || t.parameters || { type: 'object', properties: {} },
        }));
        req.tool_choice = { type: 'auto' };
        // The lookup rounds resend the turn; the tail is worth caching there.
        req.cache_control = { type: 'ephemeral' };
    }

    const thinking = caps?.capabilities?.thinking;
    if (thinking?.supported && thinking?.types?.adaptive?.supported) {
        req.thinking = { type: 'adaptive', display: 'summarized' };
    }
    if (effort) req.output_config = { effort };
    if (fallbacks) req.fallbacks = 'default';
    return req;
}

/** Whether to ask for fallback models: the catalogue lists some, or it could not
 *  be read and this is Anthropic's own address (a model without any runs alone). */
function offersFallbacks(caps, origin) {
    return caps ? !!caps.allowed_fallback_models?.length : origin === OFFICIAL_ORIGIN;
}

/** A handover sent back in the history needs the header too. */
const carriesFallback = (req) => !!req.fallbacks || req.messages.some(m => m.content.some(b => b.type === 'fallback'));

function withoutFallback({ fallbacks: _asked, ...req }) {
    return { ...req, messages: req.messages.map(m => ({ ...m, content: m.content.filter(b => b.type !== 'fallback') })) };
}

/** The levels this model's catalogue entry lists, weakest first; `[]` when it
 *  takes none or the entry is unknown. */
export function anthropicEffortLevels(caps) {
    const e = caps?.capabilities?.effort;
    if (!e?.supported) return [];
    return EFFORT_ORDER.filter(l => e[l]?.supported);
}

/** The level to send: the asked one if listed, else the nearest one above,
 *  else the strongest listed; nothing for a model that lists none. */
export function anthropicEffort(desired, caps) {
    if (!desired) return '';
    const levels = anthropicEffortLevels(caps);
    if (!levels.length) return '';
    if (levels.includes(desired)) return desired;
    const want = EFFORT_ORDER.indexOf(desired);
    return levels.find(l => EFFORT_ORDER.indexOf(l) >= want) || levels[levels.length - 1];
}

/** For Settings: what the thinking control may offer for one model. */
export async function anthropicModelEfforts(baseUrl, key, model, { fetchImpl = fetch } = {}) {
    const caps = await modelCaps(new URL(baseUrl).origin, key, model, fetchImpl);
    return { levels: anthropicEffortLevels(caps), known: !!caps };
}

const FINISH = { end_turn: 'stop', stop_sequence: 'stop', pause_turn: 'stop', max_tokens: 'length', model_context_window_exceeded: 'length', tool_use: 'tool_calls', refusal: 'content_filter' };
export const finishReasonOf = (stop) => FINISH[stop] || (stop ? 'stop' : null);

/** The attempts of a reply more than one model worked on; the plain figures
 *  cover only the last. */
function attemptsOf(u) {
    const tries = Array.isArray(u?.iterations) ? u.iterations.filter(t => t?.type === 'message' || t?.type === 'fallback_message') : [];
    return tries.some(t => t.type === 'fallback_message') ? tries : [];
}

/** Anthropic usage → the OpenAI usage block, plus the raw figures kept beside.
 *  Every billed attempt counts; `declined` is why each one before the last was
 *  handed over, in order, and `last` why the last declined too (undefined when
 *  it answered). */
export function usageOf(u = {}, declined = [], last = undefined) {
    const attempts = attemptsOf(u);
    const tries = attempts.length ? attempts : [u];
    const isBilled = (t, category) => Number(t.output_tokens) > 0 || BILLED_REFUSALS.has(category);
    const billed = tries.filter((t, i) => (i < tries.length - 1 ? isBilled(t, declined[i]) : last === undefined || isBilled(t, last)));
    const sum = (field) => billed.reduce((total, t) => total + (Number(t[field]) || 0), 0);
    const read = sum('cache_read_input_tokens');
    const wrote = sum('cache_creation_input_tokens');
    const fresh = sum('input_tokens');
    const written = sum('output_tokens');
    return {
        prompt_tokens: fresh + read + wrote,
        completion_tokens: written,
        total_tokens: fresh + read + wrote + written,
        prompt_tokens_details: { cached_tokens: read },
        cache_read_input_tokens: read,
        cache_creation_input_tokens: wrote,
        input_tokens: fresh,
    };
}

/** Why each attempt of a reply declined, as `usageOf` takes it. */
const declinesIn = (msg, blocks) => [
    blocks.filter(b => b.type === 'fallback').map(b => b.trigger?.category),
    msg?.stop_reason === 'refusal' ? msg.stop_details?.category ?? null : undefined,
];

/** The fallback model that finished the reply, or '' when the asked one did. A
 *  conversation the API keeps on it says so only in the usage. */
function answeredModel(blocks, usage) {
    return blocks.findLast(b => b.type === 'fallback')?.to?.model
        || attemptsOf(usage).findLast(t => t.type === 'fallback_message')?.model || '';
}

/** A whole Messages reply as a chat.completion. */
export function fromAnthropicMessage(msg) {
    const blocks = Array.isArray(msg?.content) ? msg.content : [];
    const refused = msg?.stop_reason === 'refusal';
    if (!refused) rememberRound(blocks);
    const by = answeredModel(blocks, msg?.usage);
    const text = blocks.filter(b => b.type === 'text').map(b => b.text).join('');
    const reasoning = blocks.filter(b => b.type === 'thinking').map(b => b.thinking || '').join('');
    const calls = blocks.slice(handoverAt(blocks) + 1).filter(b => b.type === 'tool_use' && !refused).map(b => ({
        id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
    }));
    const message = { role: 'assistant', content: text };
    if (reasoning) message.reasoning_content = reasoning;
    if (calls.length) message.tool_calls = calls;
    return {
        id: msg?.id || '',
        object: 'chat.completion',
        model: msg?.model || '',
        choices: [{ index: 0, message, finish_reason: finishReasonOf(msg?.stop_reason) }],
        usage: usageOf(msg?.usage, ...declinesIn(msg, blocks)),
        ...(by ? { answered_model: by } : {}),
    };
}

/**
 * Translate one Anthropic SSE stream into OpenAI SSE lines. A generator over
 * already-split `{event, data}` frames, so the gate can feed it recorded ones.
 * `asked` is the model of a request another may finish: one the provider starts
 * on that other model is named at once, so a reply broken off names it too.
 */
export function createStreamTranslator({ asked = '' } = {}) {
    const blocks = [];           // the reply as it is assembled, for tool rounds
    let calls = [];              // tool calls, held to the end: a refusal or a handover drops them
    let usage = {};
    let stop = null;
    let why = null;              // stop_details: the category of a refusal
    let ended = false;           // message_stop was read
    let head = {};               // id + model from message_start
    let failure = null;          // { status, message } from an error event
    const chunk = (delta, more = {}) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }], ...more })}\n\n`;
    const counted = () => usageOf(usage, ...declinesIn({ stop_reason: stop, stop_details: why }, blocks.filter(Boolean)));
    return {
        push(ev) {
            const out = [];
            switch (ev?.type) {
                case 'message_start':
                    usage = { ...(ev.message?.usage || {}) };
                    head = { id: ev.message?.id || '', model: ev.message?.model || '' };
                    // An alias answers under its dated id: the same model.
                    if (asked && head.model && !`${head.model}-`.startsWith(`${asked.replace(/-latest$/, '')}-`)) out.push(chunk({}, { answered_model: head.model }));
                    break;
                case 'content_block_start': {
                    const b = ev.content_block || {};
                    blocks[ev.index] = b.type === 'tool_use' ? { ...b, input: undefined, _json: '' }
                        : b.type === 'thinking' ? { type: 'thinking', thinking: b.thinking || '', signature: b.signature || '' }
                        : b.type === 'redacted_thinking' || b.type === 'fallback' ? { ...b }
                        : { type: 'text', text: b.text || '' };
                    if (b.type === 'tool_use') calls.push(blocks[ev.index]);
                    if (b.type === 'fallback') {
                        calls = [];
                        if (b.to?.model) out.push(chunk({}, { answered_model: b.to.model }));
                    }
                    break;
                }
                case 'content_block_delta': {
                    const d = ev.delta || {};
                    const b = blocks[ev.index];
                    if (d.type === 'text_delta' && d.text) { if (b) b.text += d.text; out.push(chunk({ content: d.text })); }
                    else if (d.type === 'thinking_delta' && d.thinking) { if (b) b.thinking += d.thinking; out.push(chunk({ reasoning_content: d.thinking })); }
                    else if (d.type === 'signature_delta') { if (b) b.signature = (b.signature || '') + (d.signature || ''); }
                    else if (d.type === 'input_json_delta' && typeof d.partial_json === 'string') {
                        if (b) b._json += d.partial_json;
                    }
                    break;
                }
                case 'message_delta':
                    if (ev.delta?.stop_reason) stop = ev.delta.stop_reason;
                    if (ev.delta?.stop_details) why = ev.delta.stop_details;
                    usage = { ...usage, ...(ev.usage || {}) };
                    break;
                case 'message_stop': {
                    ended = true;
                    const reply = this.message().content;
                    const by = answeredModel(reply, usage);
                    if (stop !== 'refusal') {
                        rememberRound(reply);
                        calls.forEach((c, index) => out.push(chunk({ tool_calls: [{ index, id: c.id, type: 'function', function: { name: c.name, arguments: c._json } }] })));
                    }
                    if (by) out.push(chunk({}, { answered_model: by }));
                    out.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finishReasonOf(stop) || 'stop' }], usage: counted() })}\n\n`);
                    out.push('data: [DONE]\n\n');
                    break;
                }
                case 'error': {
                    // After a refusal the reply is still a refusal, or its fragment would be kept as one that broke off.
                    if (this.refusedUnended) return this.push({ type: 'message_stop' });
                    const type = ev.error?.type || '';
                    const code = type === 'overloaded_error' ? 503 : type === 'rate_limit_error' ? 429
                        : type === 'api_error' ? 500 : type === 'billing_error' ? 402 : 400;
                    failure = { status: code, message: ev.error?.message || type || 'Anthropic stream error', type };
                    out.push(`data: ${JSON.stringify({ error: { code, message: failure.message } })}\n\n`);
                    break;
                }
                default: break; // ping and anything newer
            }
            return out;
        },
        get usage() { return counted(); },
        get failure() { return failure; },
        get ended() { return ended; },
        /** A refusal was said, and the stream has not given its end event. */
        get refusedUnended() { return stop === 'refusal' && !ended; },
        /** The stream closed and the reply was not over: no reason to stop was given, and no error. */
        get brokenOff() { return !ended && !stop && !failure; },
        /** The whole reply, as a non-streamed Messages response would have carried it. */
        message() {
            const content = blocks.filter(Boolean).map((b) => {
                if (b.type !== 'tool_use') return b;
                const { _json, ...call } = b;
                try { return { ...call, input: JSON.parse(_json || '{}') }; } catch { return { ...call, input: {} }; }
            });
            return { ...head, content, stop_reason: stop, stop_details: why, usage };
        },
    };
}

/** The longest unfinished stream event kept while waiting for its end. */
const FRAME_CHARS = 4 * 1024 * 1024;

function anthropicHeaders(key, { fallback = false } = {}) {
    return { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION, ...(fallback ? { 'anthropic-beta': FALLBACK_BETA } : {}) };
}

/** The model's catalogue entry, or null when it cannot be had. Cached an hour.
 *  Its fallback models are listed only under their header; an API that does not
 *  know the header is asked without it. */
async function modelCaps(origin, key, model, fetchImpl, signal) {
    const ck = `${origin}|${model}`;
    const hit = capsCache.get(ck);
    if (hit && Date.now() - hit.at < CAPS_TTL_MS) return hit.caps;
    try {
        const ask = (fallback) => fetchImpl(`${origin}/v1/models/${encodeURIComponent(model)}`, {
            headers: anthropicHeaders(key, { fallback }), signal: signal ?? AbortSignal.timeout(8000),
        });
        let res = await ask(true);
        if (res.status === 400) {
            res.body?.cancel().catch(() => { });
            res = await ask(false);
        }
        if (res.status === 404) { capsCache.set(ck, { caps: null, at: Date.now() }); return null; }
        if (!res.ok) return hit?.caps ?? null;
        const caps = await res.json();
        capsCache.set(ck, { caps, at: Date.now() });
        return caps;
    } catch { return hit?.caps ?? null; }
}

function keyOf(init) {
    const h = init?.headers || {};
    const auth = h.Authorization || h.authorization || '';
    return String(auth).replace(/^Bearer\s+/i, '');
}

async function listModels(origin, key, fetchImpl, signal) {
    const data = [];
    let after = '';
    for (let page = 0; page < 5; page++) {
        const url = new URL(`${origin}/v1/models`);
        url.searchParams.set('limit', '1000');
        if (after) url.searchParams.set('after_id', after);
        const res = await fetchImpl(url.toString(), { headers: anthropicHeaders(key), signal });
        if (!res.ok) return new Response(await res.text().catch(() => ''), { status: statusForApp(res.status), headers: { 'content-type': 'application/json' } });
        const json = await res.json().catch(() => ({}));
        for (const m of Array.isArray(json.data) ? json.data : []) {
            data.push({ id: m.id, object: 'model', display_name: m.display_name || m.id,
                created: m.created_at ? Math.floor(Date.parse(m.created_at) / 1000) : 0 });
        }
        if (!json.has_more || !json.last_id) break;
        after = json.last_id;
    }
    return jsonResponse(200, { object: 'list', data });
}

/**
 * A `fetch` for an OpenAI-shaped base URL that is really Anthropic. `base` is
 * the normalised base URL (`https://api.anthropic.com/v1`); every path the app
 * asks for is answered: chat completions (JSON or SSE), the model list, one
 * model's catalogue entry in the shape `catalogueVision` reads, and the
 * embedding routes, which Anthropic does not have. `handover: false` never asks
 * for another model to finish a declined reply.
 */
export function createAnthropicFetch({ fetchImpl = fetch, handover = true } = {}) {
    return async function anthropicFetch(url, init = {}) {
        const u = new URL(url);
        const origin = u.origin;
        const path = u.pathname.replace(/^\/v1/, '');
        const key = keyOf(init);
        const signal = init.signal;

        if (path === '/models' && (!init.method || init.method === 'GET')) return listModels(origin, key, fetchImpl, signal);
        const ep = /^\/models\/(.+)\/endpoints$/.exec(path);
        if (ep) {
            const caps = await modelCaps(origin, key, decodeURIComponent(ep[1]), fetchImpl, signal);
            if (!caps) return jsonResponse(404, { error: { message: 'Not in the catalogue' } });
            const image = !!caps.capabilities?.image_input?.supported;
            return jsonResponse(200, { data: { id: caps.id, architecture: { input_modalities: image ? ['text', 'image'] : ['text'] } } });
        }
        if (path.startsWith('/embeddings')) {
            return jsonResponse(404, { error: { message: 'Anthropic offers no embedding models. Choose another embedding provider under Model jobs.' } });
        }
        if (path !== '/chat/completions') return jsonResponse(404, { error: { message: `No such route: ${path}` } });

        let body;
        try { body = JSON.parse(init.body || '{}'); } catch { return jsonResponse(400, { error: { message: 'Request body is not JSON' } }); }
        const caps = await modelCaps(origin, key, String(body.model || ''), fetchImpl, signal);
        const ck = `${origin}|${body.model}|${createHash('sha256').update(String(key || '')).digest('base64')}`;
        const turnedDown = Date.now() - (fallbackRefused.get(ck) ?? -Infinity) < CAPS_TTL_MS;
        const built = toAnthropicRequest(body, { caps, fallbacks: handover && !turnedDown && offersFallbacks(caps, origin) });
        const req = turnedDown ? withoutFallback(built) : built;
        const send = (r) => fetchImpl(`${origin}/v1/messages`, {
            method: 'POST', headers: anthropicHeaders(key, { fallback: carriesFallback(r) }), body: JSON.stringify(r), signal,
        });
        let sent = req;
        let res = await send(sent);
        let text = res.ok ? '' : await res.text().catch(() => '');
        // A beta can end or be closed to an account: the call goes on without it.
        if (res.status === 400 && carriesFallback(req) && /fallback|anthropic-(beta|version)/i.test(text)) {
            sent = withoutFallback(req);
            res = await send(sent);
            if (res.ok) fallbackRefused.set(ck, Date.now());
            text = res.ok ? '' : await res.text().catch(() => '');
        }
        if (!res.ok) {
            return new Response(text, { status: statusForApp(res.status), headers: { 'content-type': 'application/json', ...(res.headers.get('retry-after') ? { 'retry-after': res.headers.get('retry-after') } : {}) } });
        }
        const translator = createStreamTranslator({ asked: carriesFallback(sent) ? String(body.model || '') : '' });
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        const events = async function* () {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) return;
                buffer += decoder.decode(value, { stream: true });
                const frames = buffer.split(/\r?\n\r?\n/);
                buffer = frames.pop() || '';
                // One event is a few hundred bytes; an unfinished one this
                // large never will be (the transport bounds each line, not a
                // frame of many: aiWire.js modelFetch).
                if (buffer.length > FRAME_CHARS) throw new Error('Anthropic sent a streamed event too large to read');
                for (const frame of frames) {
                    const data = frame.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('');
                    if (!data) continue;
                    try { yield JSON.parse(data); } catch { /* a malformed frame is skipped */ }
                }
            }
        };

        if (body.stream !== true) {
            // The caller wants one answer; the upstream still streamed it.
            try { for await (const ev of events()) translator.push(ev); }
            catch (err) { if (!translator.refusedUnended) throw err; } // broken off or stopped after a refusal: still the refusal
            finally { reader.cancel().catch(() => { }); }
            const failed = translator.failure;
            if (failed) return jsonResponse(failed.status, { type: 'error', error: { type: failed.type, message: failed.message } });
            if (translator.brokenOff) return jsonResponse(502, { error: { message: BROKE_OFF } });
            return jsonResponse(200, fromAnthropicMessage(translator.message()));
        }

        const encoder = new TextEncoder();
        const it = events();
        // Closed or broken off without its end event: the refusal is still said on, or the fragment reads as an answer.
        const endReply = (controller) => {
            if (translator.brokenOff) controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: { code: 502, message: BROKE_OFF } })}\n\n`));
            else if (!translator.ended && !translator.failure) for (const l of translator.push({ type: 'message_stop' })) controller.enqueue(encoder.encode(l));
        };
        const endRefusal = (controller) => {
            if (translator.refusedUnended) for (const l of translator.push({ type: 'message_stop' })) controller.enqueue(encoder.encode(l));
        };
        const stream = new ReadableStream({
            async pull(controller) {
                // A failed read (an event past FRAME_CHARS, a dropped
                // connection) errors this stream AND cancels the upstream
                // reader: an error alone leaves the endpoint's connection open
                // behind it, still sending to nobody.
                try {
                    for (;;) {
                        const { done, value } = await it.next();
                        if (done) {
                            endReply(controller);
                            controller.close();
                            return;
                        }
                        const lines = translator.push(value);
                        if (lines.length) { for (const l of lines) controller.enqueue(encoder.encode(l)); return; }
                    }
                } catch (err) {
                    reader.cancel(err).catch(() => { });
                    if (translator.refusedUnended) {
                        endRefusal(controller);
                        controller.close();
                        return;
                    }
                    controller.error(err);
                }
            },
            cancel(reason) { try { reader.cancel(reason).catch(() => { }); } catch { } },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
}
