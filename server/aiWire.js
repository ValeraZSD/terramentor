/* Which protocol an OpenAI-compatible base URL really speaks, and the `fetch`
 * that speaks it.
 *
 * Every model call in server/ai.js is written once, in the chat-completions
 * shape. Five kinds of endpoint sit behind that shape and each has its own
 * terms, so the difference lives here, at the transport, and nowhere above it:
 *
 *   openrouter  the router. Takes `reasoning.effort` and `provider` routing;
 *               which effort levels a model has is in its public catalogue.
 *   openai      api.openai.com. Refuses fields it does not know, and a
 *               non-default `temperature` on its reasoning models. Sent no
 *               thinking budget: a non-reasoning model refuses one outright,
 *               and the endpoint publishes no list to check it against.
 *   gemini      Google's OpenAI-compatible endpoint, on the same terms.
 *   anthropic   the native Messages API through anthropicWire.js.
 *   chatgpt     a ChatGPT plan through the Responses API (chatgptWire.js).
 *   deepseek    DeepSeek, Z.ai (zai), Alibaba's Model Studio (qwen) and
 *   zai         Moonshot's Kimi (kimi): the labs' own OpenAI-compatible
 *   qwen        endpoints, each with its own thinking field and quirks
 *   kimi        (LAB_RULES below).
 *   generic     anything else — llama.cpp, llama-swap, LM Studio, a proxy. Sent
 *               the plain chat-completions body.
 *
 * Decided by the base URL's HOST, so a key saved for one never travels to
 * another (that binding stays in ai.js), with `ai_api_format` forcing the
 * protocol for the two that cannot be told by host: a ChatGPT plan shares
 * api.openai.com with an API key, and a gate's stub Anthropic is loopback.
 */
import { createAnthropicFetch } from './anthropicWire.js';
import { createChatgptFetch } from './chatgptWire.js';
import { assertNotMetadata } from './netSafety.js';
import { extension } from './extension.js';
import { permitted } from './modelPermission.js';
import { ERROR_BODY_BYTES, boundedResponse, errorSummary, readCappedText, secretsOf, withoutKeyLinks, withoutSecret } from './httpBody.js';

const HOST_WIRES = {
    'openrouter.ai': 'openrouter',
    'api.anthropic.com': 'anthropic',
    'api.openai.com': 'openai',
    'generativelanguage.googleapis.com': 'gemini',
    'api.deepseek.com': 'deepseek',
    'api.z.ai': 'zai',
    'open.bigmodel.cn': 'zai',
    'api.moonshot.ai': 'kimi',
    'api.moonshot.cn': 'kimi',
};
/** The labs, and what each takes. `efforts`: the levels its `reasoning_effort`
 *  accepts, weakest first, or none, and then no thinking field is sent at all.
 *  Z.ai's and Kimi's own default is MAX, so leaving the field out is the most
 *  expensive choice there; Qwen's `enable_thinking` makes some models refuse a
 *  call that is not streamed, so it is left to each model's default. */
export const LAB_RULES = {
    deepseek: { efforts: ['low', 'high', 'max'], thinkingBack: true },
    zai: { efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'], maxTemperature: 1, thinkingKept: true },
    qwen: { efforts: [] },
    kimi: { efforts: ['low', 'high', 'max'], thinkingBack: true, noTemperature: true },
};
/** Protocols a settings row may force: two the host cannot tell, and the labs,
 *  so a gate can point a lab's wire at a stub on loopback. */
export const API_FORMATS = ['anthropic', 'chatgpt', ...Object.keys(LAB_RULES)];

/** The wire a base URL's host speaks, before any forcing. Alibaba serves Model
 *  Studio from a host per region and now per workspace, all under aliyuncs.com. */
export function hostWire(baseUrl) {
    let host;
    try { host = new URL(String(baseUrl)).hostname.toLowerCase(); } catch { return 'generic'; }
    if (HOST_WIRES[host]) return HOST_WIRES[host];
    if (host.endsWith('.aliyuncs.com')) return 'qwen';
    return 'generic';
}

/** The protocol behind one settings object (getAISettings / settingsForConnection). */
export function wireOf(settings) {
    if (settings?.provider !== 'openai') return 'ollama';
    if (API_FORMATS.includes(settings.apiFormat)) return settings.apiFormat;
    return hostWire(settings.baseUrl);
}

/** Wires that take a `provider` routing object (a router, or something that may be one). */
export const routesProviders = (wire) => wire === 'openrouter' || wire === 'generic';

/** Every level any provider names, weakest first. */
export const EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/**
 * The level to send for `desired` on a model that offers `supported`:
 * `undefined` = not known, send as asked; `[]` = the model takes no level,
 * send nothing; a list = the asked level if it is there, else the nearest one
 * ABOVE it (an automatic medium on a model offering only low/high/max becomes
 * high — never quietly less thinking than was asked for), else the strongest
 * the model has.
 */
export function pickEffort(desired, supported) {
    if (!desired) return '';
    if (supported === undefined || supported === null) return desired;
    if (!supported.length) return '';
    if (supported.includes(desired)) return desired;
    const want = EFFORT_LEVELS.indexOf(desired);
    const ranked = supported.filter(l => EFFORT_LEVELS.includes(l)).sort((a, b) => EFFORT_LEVELS.indexOf(a) - EFFORT_LEVELS.indexOf(b));
    return ranked.find(l => EFFORT_LEVELS.indexOf(l) >= want) || ranked[ranked.length - 1] || '';
}

/** A level list in display order (weakest first), unknown names dropped. */
export const orderedLevels = (levels) => [...new Set(levels)].filter(l => EFFORT_LEVELS.includes(l))
    .sort((a, b) => EFFORT_LEVELS.indexOf(a) - EFFORT_LEVELS.indexOf(b));

// OpenRouter publishes, per model, the levels it takes (`reasoning.
// supported_efforts`) and its own default, and its price. Read from the public
// catalogue the configured base URL serves, an hour at a time; until it has
// been read once a level is sent as asked.
const CATALOGUE_TTL_MS = 60 * 60 * 1000;
const catalogues = new Map();   // base → { at, models: Map(id → { levels, defaultEffort, price }) }

/** `{ levels, defaultEffort }` for one catalogue entry — `levels` as pickEffort reads it. */
export function openRouterEffortsOf(entry) {
    const r = entry?.reasoning;
    if (!r) return { levels: [], defaultEffort: '' };
    if (!('supported_efforts' in r)) return { levels: [], defaultEffort: '' };
    if (r.supported_efforts === null) return { levels: undefined, defaultEffort: r.default_effort || '' };
    return { levels: orderedLevels(Array.isArray(r.supported_efforts) ? r.supported_efforts : []), defaultEffort: r.default_effort || '' };
}

/**
 * A catalogue entry's price in US dollars per million tokens, `{ input, output }`,
 * or null when it publishes none. OpenRouter writes a free model as "0" and a
 * router whose price depends on where it sends the call (`openrouter/auto`) as
 * "-1": the first is a price, the second is not.
 */
export function openRouterPriceOf(entry) {
    const p = entry?.pricing;
    if (!p || [p.prompt, p.completion].some(v => v == null || String(v).trim() === '')) return null;
    const input = Number(p.prompt) * 1e6, output = Number(p.completion) * 1e6;
    if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) return null;
    return { input, output };
}

/** `{ levels, defaultEffort, price }` for one model, once the catalogue was read. */
export function openRouterEffortsFor(base, model) {
    return catalogues.get(base)?.models.get(model);
}

// One read in flight per base: a list of six OpenRouter models opened at once
// asks for the catalogue six times, and it is a few megabytes.
const reading = new Map();   // base → Promise

export async function warmOpenRouterCatalogue(base, { fetchImpl = fetch } = {}) {
    const have = catalogues.get(base);
    if (have && Date.now() - have.at < CATALOGUE_TTL_MS) return have;
    if (!reading.has(base)) reading.set(base, readCatalogue(base, have, fetchImpl).finally(() => reading.delete(base)));
    return reading.get(base);
}

async function readCatalogue(base, have, fetchImpl) {
    try {
        const res = await fetchImpl(`${base}/models`, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) return have;
        const json = await res.json();
        const models = new Map();
        for (const m of Array.isArray(json?.data) ? json.data : []) if (m?.id) models.set(m.id, { ...openRouterEffortsOf(m), price: openRouterPriceOf(m) });
        const entry = { at: Date.now(), models };
        catalogues.set(base, entry);
        return entry;
    } catch { return have; }
}

/** For the gate. */
export function resetWireState() { catalogues.clear(); reading.clear(); }

/** A fetch that rewrites the JSON body of a chat request with `fix`; anything
 *  else (the model list, a body that is not JSON) goes as it was. */
function bodyFetch(fetchImpl, fix) {
    return (url, init = {}) => {
        if (init.method === 'POST' && /\/chat\/completions$/.test(new URL(url).pathname) && typeof init.body === 'string') {
            let body;
            try { body = JSON.parse(init.body); } catch { return fetchImpl(url, init); }
            fix(body);
            return fetchImpl(url, { ...init, body: JSON.stringify(body) });
        }
        return fetchImpl(url, init);
    };
}

/**
 * The assistant message a tool loop sends back for a round that made calls
 * (aiTools.js runNativeAgentTurn, instruments/builder.js), with the reasoning
 * that chose them. `model` is the id the round ran on. What each endpoint gets
 * of it is decided below, at the transport.
 */
export function toolCallMessage({ text = '', thinking = '', calls, reasoningDetails, model }) {
    return {
        role: 'assistant',
        content: text.trim() || null,
        tool_calls: calls.map(c => ({
            id: c.id,
            type: 'function',
            function: { name: c.name || 'unknown', arguments: typeof c.arguments === 'string' && c.arguments ? c.arguments : '{}' },
        })),
        ...(thinking.trim() ? { reasoning_content: thinking.trim() } : {}),
        ...(reasoningDetails?.length ? { reasoning_details: reasoningDetails } : {}),
        ...(model ? { reasoning_model: model } : {}),
    };
}

/**
 * Puts streamed `delta.reasoning_details` back into their blocks, in `blocks`.
 * OpenRouter cuts one block into pieces that share an `index` with the next
 * block, so pieces are joined by type (as its own AI SDK provider does): a
 * signature closes a text block, and an encrypted block is never joined.
 */
export function addReasoningDetails(blocks, pieces) {
    for (const piece of Array.isArray(pieces) ? pieces : []) {
        if (!piece || typeof piece !== 'object') continue;
        const last = blocks[blocks.length - 1];
        const field = piece.type === 'reasoning.text' ? 'text' : piece.type === 'reasoning.summary' ? 'summary' : null;
        if (!field || last?.type !== piece.type || last.signature) { blocks.push({ ...piece }); continue; }
        last[field] = (last[field] || '') + (piece[field] || '');
        for (const key of ['signature', 'format']) if (!last[key] && piece[key]) last[key] = piece[key];
    }
}

/** Does this wire send a round's reasoning back only because it was asked to (a refusal over it can go without)? */
export const keepsReasoning = (wire) => wire === 'openrouter' || !!LAB_RULES[wire]?.thinkingKept;

const assistantMessages = (body) => (Array.isArray(body.messages) ? body.messages : []).filter(m => m?.role === 'assistant');

/** The same messages with a tool loop's reasoning, and the app's note of who wrote it, taken out. */
export const withoutReasoning = (messages) => messages.map(m => {
    if (m?.role !== 'assistant') return m;
    const { reasoning_content: _text, reasoning_details: _blocks, reasoning_model: _by, ...rest } = m;
    return rest;
});

/** Is this answer a refusal of reasoning that `messages` sent back on this wire? */
export const refusesReasoning = (wire, messages, status, said) => status === 400 && keepsReasoning(wire)
    && /reasoning|thinking|signature|encrypted/i.test(said) && messages.some(m => m?.reasoning_content || m?.reasoning_details);

// An endpoint that never asked for a round's reasoning gets none: a strict one
// refuses fields it does not know.
function dropThinkingBack(body) {
    if (Array.isArray(body.messages)) body.messages = withoutReasoning(body.messages);
}

// Z.ai and OpenRouter ask for the reasoning back beside the tool results.
// Without it the model sees its own call with no reason given for it. Only to
// the model that wrote it: after a fall-over the blocks are another model's,
// some of them signed.
function keepThinkingBack(body, { details = false } = {}) {
    for (const m of assistantMessages(body)) {
        const own = m.reasoning_model === body.model;
        if (!own || !details) delete m.reasoning_details;
        if (!own || m.reasoning_details) delete m.reasoning_content;
        delete m.reasoning_model;
    }
}

// DeepSeek: "the reasoning_content of all previous turns should be passed back"
// once tools are in play, and a tool-call message without it is a 400. Answers
// stored without it have none; LiteLLM sends a space for those.
function giveThinkingBack(body) {
    const tools = Array.isArray(body.tools) && body.tools.length > 0;
    for (const m of Array.isArray(body.messages) ? body.messages : []) {
        if (m?.role !== 'assistant') continue;
        delete m.reasoning_details;
        delete m.reasoning_model;
        if ((tools || m.tool_calls) && !(typeof m.reasoning_content === 'string' && m.reasoning_content)) m.reasoning_content = ' ';
    }
}

// api.openai.com's reasoning models refuse any temperature but the default;
// the app's graders ask for low ones. Dropped at the transport, so the call
// sites keep the values every other endpoint honours.
const openAIFetch = (fetchImpl) => bodyFetch(fetchImpl, (body) => {
    delete body.temperature;
    delete body.top_p;
    dropThinkingBack(body);
});

function labFetch(fetchImpl, rules) {
    return bodyFetch(fetchImpl, (body) => {
        if (rules.noTemperature) delete body.temperature;
        if (rules.maxTemperature != null && typeof body.temperature === 'number') body.temperature = Math.min(body.temperature, rules.maxTemperature);
        if (rules.thinkingBack) giveThinkingBack(body);
        else if (rules.thinkingKept) keepThinkingBack(body);
        else dropThinkingBack(body);
    });
}

const originOf = (url) => { try { return new URL(String(url)).origin; } catch { return 'the endpoint'; } };

function errorResponse(status, body, from) {
    const headers = { 'content-type': body.startsWith('{') ? 'application/json' : 'text/plain' };
    const retryAfter = from.headers?.get?.('retry-after');
    if (retryAfter) headers['retry-after'] = retryAfter;
    return new Response(body, { status, statusText: from.statusText, headers });
}

/**
 * The fetch underneath every wire, holding each request to three rules.
 *
 * NO REDIRECTS. A request carries the learner's key and material, and following a
 * redirect would send both on: Node drops `Authorization` across origins but not
 * `x-api-key` or `x-goog-api-key`, a 307 replays the body, and https may hand over
 * to http. The 3xx comes back as a failure naming where it pointed.
 *
 * BOUNDED BODIES. `boundedResponse` caps every reply (httpBody.js).
 *
 * ERRORS SAY WHY AND NO MORE. A failed call's body is reduced to the endpoint's own
 * error fields (`errorSummary`), because callers put it into messages the page
 * shows.
 *
 * First, the address is checked against the cloud metadata ranges
 * (`assertNotMetadata`): an owner may point the app at a local server, never at the
 * machine's own credentials. Names are resolved only when the fetch underneath is
 * the real one.
 */
export function modelFetch(fetchImpl = fetch) {
    const resolveNames = fetchImpl === fetch;
    return async (url, init = {}) => {
        await assertNotMetadata(url, { resolveNames });
        const res = await fetchImpl(url, { ...init, redirect: 'manual' });
        if (!res || typeof res.status !== 'number') return res;
        if (res.status >= 300 && res.status < 400) {
            await res.body?.cancel?.().catch(() => { });
            let where = '';
            try { where = new URL(res.headers.get('location'), url).origin; } catch { /* no usable Location */ }
            const message = `The endpoint answered with a redirect${where ? ` to ${where}` : ''}. Model requests are not sent on to another address; if that one is right, enter it in Settings.`;
            return errorResponse(res.status === 304 ? 502 : res.status, JSON.stringify({ error: { message } }), res);
        }
        if (!res.ok) {
            // The key this request carried is cut out of the whole body first:
            // the summary clips its fields, and a clipped key is not found again.
            const raw = secretsOf(init.headers).reduce(withoutSecret, await readCappedText(res, ERROR_BODY_BYTES).catch(() => ''));
            const summary = withoutKeyLinks(errorSummary(raw));
            if (raw.trim() && raw.trim() !== summary) {
                // Length only: an endpoint's error body can quote the request
                // back, and the request is the learner's prompt.
                console.warn(`[AI] ${originOf(url)} answered ${res.status}; kept only its error fields of a ${raw.length}-character body`);
            }
            return errorResponse(res.status, summary, res);
        }
        return boundedResponse(res);
    };
}

const guardedFetch = modelFetch(fetch);
const anthropicFetch = createAnthropicFetch({ fetchImpl: guardedFetch });
const anthropicFetchOneModel = createAnthropicFetch({ fetchImpl: guardedFetch, handover: false });

/**
 * The fetch an OpenAI-shaped request to this settings object's endpoint goes
 * through. An extension may wrap it (server/extension.js `modelFetch`): it sees
 * the OpenAI-shaped request and answer whatever wire carries them.
 */
export function wireFetch(settings, options = {}) {
    const inner = wireFetchOf(settings, options);
    const wrap = extension().modelFetch;
    // The learner's yes is asked for before anything else sees the request (modelPermission.js).
    return permitted(typeof wrap === 'function' ? wrap(inner, settings) : inner, settings);
}

function wireFetchOf(settings, { fetchImpl = fetch } = {}) {
    const send = fetchImpl === fetch ? guardedFetch : modelFetch(fetchImpl);
    switch (wireOf(settings)) {
        // `oneModel` (ai.js sentOn): no other model may finish this call.
        case 'anthropic':
            if (fetchImpl !== fetch) return createAnthropicFetch({ fetchImpl: send, handover: !settings.oneModel });
            return settings.oneModel ? anthropicFetchOneModel : anthropicFetch;
        case 'chatgpt': return createChatgptFetch({
            fetchImpl: send,
            apiBase: process.env.CHATGPT_API_BASE || 'https://api.openai.com/v1',
            accessToken: async () => (await import('./chatgptAuth.js')).accessTokenFor(settings.connectionId),
        });
        case 'openai': return openAIFetch(send);
        case 'openrouter': return bodyFetch(send, (body) => keepThinkingBack(body, { details: true }));
        default: {
            const rules = LAB_RULES[wireOf(settings)];
            return rules ? labFetch(send, rules) : bodyFetch(send, dropThinkingBack);
        }
    }
}
