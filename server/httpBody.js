/**
 * Reading an HTTP body without trusting its size.
 *
 * `response.text()` and `response.json()` read until the server stops sending,
 * and nothing here gets to assume a server stops: a model endpoint is whatever
 * address was typed into Settings, a search engine answers with whatever it
 * likes, and a proxy in between can stall or stream forever. Every body the
 * server reads from somewhere else goes through one of these, with a limit that
 * names what a sane answer of that kind weighs.
 *
 * Two shapes of limit, because there are two shapes of body:
 *
 *   - a whole body (JSON, a page, an error) is bounded in BYTES. Text that only
 *     needs its head (a page, an error) is cut off at the limit; JSON is refused
 *     past it, since a truncated document is not a smaller answer, it is a
 *     broken one.
 *   - a stream (server-sent events) is bounded per LINE. A streamed answer is
 *     long by design and is consumed as it arrives, so its total is not the
 *     risk; a line that never ends is, because every reader above splits on
 *     newlines and keeps the unfinished tail in memory until one arrives.
 *
 * And one thing that is not a limit: what an upstream's ERROR says is reduced to
 * the fields that explain it (`errorSummary`), so a failed call reports the
 * endpoint's own reason without carrying whatever else its body held into a
 * message the page shows.
 */

/** A body a model endpoint sends in one piece: a reply, a model list (OpenRouter's
 *  whole catalogue is under 1 MB), an error. Sixteen times the largest seen. */
export const MODEL_BODY_BYTES = 16 * 1024 * 1024;
/** One line of a streamed reply. A single event carries one delta of a few
 *  hundred bytes; a megabyte with no newline is not an event, it is a fault. */
export const STREAM_LINE_BYTES = 1024 * 1024;
/** How much of an error body is read to explain the error. */
export const ERROR_BODY_BYTES = 64 * 1024;

const hasStream = (res) => !!res?.body && typeof res.body.getReader === 'function';

/**
 * Read at most `limit` bytes of a body, then stop pulling and cancel the rest.
 * `{ refuse: true }` throws instead of returning the head when the body is
 * longer than the limit.
 *
 * Decoded as UTF-8 at the end rather than per chunk, so a multi-byte character
 * split across a chunk boundary still decodes; the last one may be replaced,
 * which costs a character of a body that was already being cut.
 *
 * `sniffCharset` is for a web page, which is not always UTF-8: the bytes are
 * decoded as the response's Content-Type, else the page's own `<meta>`, says
 * (see `decodeText`). Every other body here is JSON or an error and stays UTF-8.
 *
 * A body with no stream (a stub's plain object) falls back to `.text()`: there
 * is nothing to read incrementally and nothing to bound.
 */
export async function readCappedText(res, limit, { refuse = false, sniffCharset = false } = {}) {
    if (!hasStream(res)) return typeof res?.text === 'function' ? res.text() : '';
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    let over = false;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            total += value.length;
            if (total > limit) { over = true; break; }
        }
    } finally {
        // Stops the transfer: without this the socket keeps draining a body
        // nobody is reading, which is the cost this function exists to avoid.
        await reader.cancel().catch(() => {});
    }
    if (over && refuse) throw new Error(`the response was larger than ${limit} bytes; refusing it`);
    const bytes = Buffer.concat(chunks, Math.min(total, limit));
    return sniffCharset ? decodeText(bytes, res.headers?.get?.('content-type') || '') : new TextDecoder('utf-8').decode(bytes);
}

/**
 * Bytes of a web page as text, in the charset the page names: the one in its
 * Content-Type, else a `<meta charset>` or `<meta http-equiv>` in its first
 * 2 KB, else UTF-8. A label the runtime does not know is UTF-8 too, so a
 * misspelt one costs a garbled accent, never the page.
 */
export function decodeText(bytes, contentType = '') {
    let label = /charset\s*=\s*["']?\s*([^\s;"']+)/i.exec(contentType)?.[1];
    if (!label) {
        // Comments are skipped, as a browser skips them, and `data-charset` is
        // not a charset.
        const head = Buffer.from(bytes.subarray(0, 2048)).toString('latin1').replace(/<!--[\s\S]*?(?:-->|$)/g, '');
        label = /<meta\s[^<>]*?(?<![-\w])charset\s*=\s*["']?\s*([^\s"';/>]+)/i.exec(head)?.[1];
        // A page in UTF-16 would not be readable here as ASCII markup: a meta
        // tag that says so is wrong, and browsers read such a page as UTF-8.
        if (/^utf-?16/i.test(label || '')) label = 'utf-8';
    }
    try {
        return new TextDecoder(label || 'utf-8').decode(bytes);
    } catch {
        return new TextDecoder('utf-8').decode(bytes);
    }
}

/** `res.json()`, refused past `limit` bytes. */
export async function readCappedJson(res, limit) {
    if (!hasStream(res)) return res.json();
    return JSON.parse(await readCappedText(res, limit, { refuse: true }));
}

/** A byte stream that errors once more than `limit` bytes have passed. */
function byteLimit(limit) {
    let total = 0;
    return new TransformStream({
        transform(chunk, controller) {
            total += chunk.byteLength;
            if (total > limit) controller.error(new Error(`the response was larger than ${limit} bytes; stopped reading it`));
            else controller.enqueue(chunk);
        },
    });
}

/** A byte stream that errors once a line runs past `limit` bytes without a newline. */
function lineLimit(limit) {
    // Bytes of the line still open, carried over from earlier chunks: a line
    // can span any number of them, and it is the line that is bounded.
    let open = 0;
    const fault = () => new Error(`a streamed line ran past ${limit} bytes; stopped reading it`);
    return new TransformStream({
        transform(chunk, controller) {
            let start = 0;
            for (let i = chunk.indexOf(0x0a); i !== -1; i = chunk.indexOf(0x0a, start)) {
                if (open + i - start > limit) return controller.error(fault());
                open = 0;
                start = i + 1;
            }
            open += chunk.byteLength - start;
            if (open > limit) return controller.error(fault());
            controller.enqueue(chunk);
        },
    });
}

/** The same response, its body bounded: per line for an event stream, in total
 *  for anything else. A response with no body (204, a stub) is returned as is. */
export function boundedResponse(res, { bodyBytes = MODEL_BODY_BYTES, lineBytes = STREAM_LINE_BYTES } = {}) {
    if (!hasStream(res) || typeof res.body.pipeThrough !== 'function') return res;
    const streaming = /text\/event-stream/i.test(res.headers?.get?.('content-type') || '');
    const body = res.body.pipeThrough(streaming ? lineLimit(lineBytes) : byteLimit(bodyBytes));
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/** A provider may echo the key it refused. What it said is shown to the learner
 *  and kept on the failed task, so the key is cut out where the body is read,
 *  before anything clips it: a key cut in half by a clip is no longer found. */
export function withoutSecret(text, key) {
    if (!key || typeof key !== 'string') return text;
    const body = String(text);
    // The key as written, and as JSON writes it (a quote or backslash in it is
    // escaped once the body has been through a serialiser).
    const forms = [...new Set([key, JSON.stringify(key).slice(1, -1)])];
    if (!forms.some(f => body.includes(f))) return text;
    // A short key could be a piece of ordinary words: cutting it out would
    // garble the text and still show where it was, so the body is withheld.
    if (key.length < 8) return '';
    const out = forms.reduce((s, f) => s.split(f).join('[key]'), body);
    return forms.some(f => out.includes(f)) ? '' : out;
}

/** A provider's link to the page of the key it refused names that key by its
 *  hash (OpenRouter's 402: "To increase, visit …/keys/<64 hex> and adjust the
 *  key's daily limit"), and the text goes to the log and onto failed tasks.
 *  The link is kept up to `/keys`, the provider's key page, without the key. */
const KEY_LINK = /(https?:\/\/[^\s"'<>\\]*?\/keys)\/[^\s"'<>\\)]+/gi;
export function withoutKeyLinks(text) {
    return typeof text === 'string' ? text.replace(KEY_LINK, '$1') : text;
}

/** The credentials a request carries, read from its headers. */
export function secretsOf(headers) {
    const out = [];
    const entries = typeof headers?.entries === 'function' ? [...headers.entries()] : Object.entries(headers || {});
    for (const [name, value] of entries) {
        if (typeof value !== 'string' || !value) continue;
        const n = name.toLowerCase();
        if (n === 'authorization') out.push(value.replace(/^\S+\s+/, ''));
        else if (n === 'x-api-key' || n === 'api-key' || n === 'x-goog-api-key') out.push(value);
    }
    return out;
}

const clip = (v, n = 500) => (typeof v === 'string' ? v.slice(0, n) : typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/**
 * What an upstream's error body says, and nothing else it held.
 *
 * Endpoints explain a refusal in a few well-known places: OpenAI's and every
 * compatible server's `{"error":{"message","code","type"}}`, a bare
 * `{"error":"…"}` (Ollama, llama.cpp), `{"detail":"…"}` or a list of
 * `{"msg"}` under it (FastAPI proxies, the ChatGPT backend), `{"message":"…"}`,
 * OAuth's `error_description`, Gemini's one-element array around the OpenAI
 * shape, and OpenRouter's `error.metadata.raw` (kept as `raw`). Those fields
 * are kept, each clipped; the code and type stay because the app reads them (a
 * plan limit, an exhausted balance, a missing model). A body that is not JSON
 * keeps its first line only when that line reads as a sentence (a proxy's
 * "upstream command exited prematurely"), never a page of markup.
 *
 * Returns the replacement body as a string: JSON `{"error":{…}}`, a short line,
 * or '' when nothing in it explained anything.
 */
export function errorSummary(text) {
    const raw = String(text || '').trim();
    if (!raw) return '';
    let json = null;
    try { json = JSON.parse(raw); } catch { /* not JSON */ }
    // Gemini's OpenAI-compatible endpoint sends its error as a one-element
    // array, `[{"error":{…}}]`; anything longer is not an error shape.
    if (Array.isArray(json)) json = json.length === 1 && json[0] && typeof json[0] === 'object' ? json[0] : null;
    if (json && typeof json === 'object') {
        const e = json.error;
        const out = {};
        if (typeof e === 'string') {
            // OAuth's shape names the code in `error` and explains it beside it.
            if (typeof json.error_description === 'string') { out.code = clip(e, 120); out.message = clip(json.error_description); }
            else out.message = clip(e);
        } else {
            // FastAPI's validation errors are a list under `detail`, each with
            // its own `msg`; the first says what was wrong.
            const detail = Array.isArray(json.detail) ? json.detail[0] : json.detail;
            const message = clip(e?.message) ?? clip(e?.msg) ?? clip(json.message) ?? clip(detail)
                ?? clip(detail?.msg) ?? clip(detail?.message) ?? clip(json.error_description) ?? clip(json.msg);
            if (message !== undefined) out.message = message;
            for (const [key, value] of [['code', e?.code ?? json.code], ['type', e?.type ?? json.type], ['param', e?.param]]) {
                const v = clip(value, 120);
                if (v !== undefined && v !== '') out[key] = v;
            }
            // OpenRouter's own message is often just "Provider returned error";
            // the serving provider's answer, the actual reason, rides in
            // `metadata.raw` (a string, sometimes an object). Kept, clipped.
            const upstream = e?.metadata?.raw;
            const upstreamText = typeof upstream === 'string' ? upstream
                : upstream && typeof upstream === 'object' ? JSON.stringify(upstream) : '';
            if (upstreamText.trim()) out.raw = clip(upstreamText.trim());
            // Which of OpenRouter's limits refused it (`openrouter_key_limit`,
            // `openrouter_workspace_budget`…): the message alone does not
            // always say it was a limit the learner set (SPEND_LIMIT_RE, ai.js).
            const source = clip(e?.metadata?.limit_source, 60);
            if (source) out.source = source;
        }
        return Object.keys(out).length ? JSON.stringify({ error: out }) : '';
    }
    const line = raw.split(/\r?\n/, 1)[0].trim();
    return line.length <= 300 && !/[<>{}]/.test(line) ? line : '';
}
