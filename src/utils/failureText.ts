import { plainCause } from './failureCause';
import { serverText } from './serverText';

/** The line server/ai.js writes when a model's endpoint refused: the request,
 *  its address, the status, then the reply. */
const MODEL_REFUSAL = /^(?:(?:Chat|Vision) request to|GET) (\S+) failed \((\d{3})\)/;

/**
 * Why a model's endpoint refused, in the interface language, from the line the
 * server wrote about it; null for any other text. The task bar names the same
 * cause for the same run, so a pop-up beside it must not say "try again" about
 * an account with no credit.
 */
function modelRefusal(text: string): string | null {
    const line = MODEL_REFUSAL.exec(text);
    const cause = line && plainCause({ message: text, endpoint: line[1], httpStatus: Number(line[2]) });
    if (!cause) return null;
    const english = cause.messageKey.replace(/\{\{(\w+)\}\}/g, (_, name) => String(cause.params?.[name] ?? ''));
    return serverText({ error: english, ...cause }) ?? null;
}

/**
 * Why the AI made nothing, for a screen whose work can fail in two ways: the
 * model could not be asked (no model, no credit, a key refused), or what it
 * made does not work. Null for the second, which the screen says itself.
 */
export function aiFailure(text: string): string | null {
    const refusal = modelRefusal(text.trim());
    if (refusal) return refusal;
    // Nothing connected: the app's own sentence, kept as it is.
    if (/^no AI model is connected/i.test(text.trim())) return serverText({ error: text.trim(), messageKey: text.trim() }) ?? null;
    if (!/^(no model selected|fetch failed)/i.test(text.trim())) return null;
    const cause = plainCause({ message: text });
    return cause && (serverText({ error: cause.messageKey, ...cause }) ?? null);
}

/** A status line the api client (`api.ts`) writes when a reply had no body it
 *  could read: "API error: 502", "Upload failed (HTTP 413)", "Export failed: 500",
 *  "caption request failed (500)", "Server returned 502: Bad Gateway". Only an
 *  HTTP reason phrase may follow the number; a line with more after it is
 *  `isTechnicalText`'s to judge. */
const CLIENT_STATUS_LINE = /^([A-Za-z][A-Za-z ]* )?([Ee]rror|[Ff]ailed|[Rr]eturned)\W*(HTTP )?\d{3}\)?(:? [A-Z0-9][A-Za-z0-9-]*( [A-Z0-9][A-Za-z0-9-]*)*)?$/;

/** Sentences the api client writes itself when a request broke on the way
 *  (no answer, a stream cut short, a stop). `tools/i18n-source-gates.mjs` reads
 *  every sentence `api.ts` puts into an Error and fails when one is not here. */
const CLIENT_SENTENCES = new Set([
    'Unknown fetch error',
    'Cannot reach the API server. Is the backend running?',
    'Request cancelled.',
    'Service unavailable. Is Ollama running?',
    'No response body',
    'No response body received from server',
    'the connection went quiet — reconnecting.',
    'Generation was cancelled.',
    'Failed to pull model',
    'The upload could not reach the app.',
    'The connection to the AI server closed before the quiz finished generating. Check that your model server is running and try again.',
    'the rebuild was cancelled.',
    'the widget build was cancelled.',
    'the build produced no HTML.',
    'the widget build stream ended without a result.',
    'the drawing was cancelled.',
    'the specialist produced nothing.',
    'the visual authoring stream ended without a result.',
    'Flashcard stream ended without a result',
    'The upload failed before it reached the server.',
    'Placement was cancelled.',
    'The placement stream ended without finishing.',
]);

/** Errors the BROWSER raises, in its own words: no answer at all ("Failed to
 *  fetch", "Load failed"), a timeout or a stop, and a reply that was not JSON. */
const BROWSER_ERRORS = new Set(['TypeError', 'AbortError', 'TimeoutError', 'SyntaxError']);
/** What those look like when they come from a request, not from a bug. */
const REQUEST_BREAK = /fetch|network|load failed|abort|time ?out|timed out|offline|JSON|unexpected (token|end)/i;

/** Written for a program or its log, not for the person reading the screen: a
 *  request line with its status, a JSON or HTML body, an error code, an
 *  exception's wording. Our own sentences come through: a removed path is
 *  written `<path>`, and "That is not valid JSON" quotes no text. */
const TECHNICAL = [
    /\b(GET|POST|PUT|PATCH|DELETE) https?:\/\/|https?:\/\/\S+ (failed|returned|responded)/,
    /failed \(\d{3}\)|\bHTTP \d{3}\b|\bstatus (code )?\d{3}\b|^\w+ \d{3}: /i,
    /\{\s*"|"\s*:\s*[{"[]|\[object \w+\]|<(?!path>)\/?[a-z][^>]*>/i,
    /\b(ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EHOSTUNREACH|EAI_AGAIN|EACCES|EPERM|ENOENT|ENOSPC|EBUSY|EPIPE|ERR_[A-Z_]+|SQLITE_[A-Z]+)\b/,
    /\b(\w*Error|Exception): |\bis not (a function|defined|iterable|an object)\b|cannot read propert|constraint failed|^(database is locked|disk i\/o error|database disk image)|unexpected (token|end of)|" is not valid JSON|\[native code\]/i,
    /\bundefined\b/,
];
export const isTechnicalText = (text: string): boolean => TECHNICAL.some(r => r.test(text));

/** Whether a text ends as a sentence does, in any of the app's languages. */
export const isSentence = (text: string | null | undefined): boolean => /[.!?…。！？।؟]\s*$/.test(text ?? '');

/**
 * The reason a notice may say aloud, or null when what it was handed is not
 * for a person to read: nothing, a line the browser or the api client wrote,
 * or a program's own words. Those stay behind "Technical details". A model's
 * refusal is said as its cause (`modelRefusal`).
 */
export function plainReason(details: string | null | undefined): string | null {
    const text = details?.trim();
    const refusal = text ? modelRefusal(text) : null;
    if (refusal) return refusal;
    if (!text || CLIENT_STATUS_LINE.test(text) || CLIENT_SENTENCES.has(text)) return null;
    if (/^(failed to fetch|load failed|networkerror)/i.test(text) || isTechnicalText(text)) return null;
    return text;
}

/**
 * What a screen says when a request it made failed, in the interface language:
 * the server's own reason ("Too many attempts. Try again in 30s."), else the
 * screen's sentence, `fallback`, already translated. The browser's words, the
 * api client's and a program's (`isTechnicalText`) all give way to it.
 */
export function failureText(err: unknown, fallback: string): string {
    const e = (err && typeof err === 'object' ? err : {}) as { name?: unknown; message?: unknown };
    const message = typeof e.message === 'string' ? e.message.trim() : '';
    if (!message) return fallback;
    if (typeof e.name === 'string' && BROWSER_ERRORS.has(e.name)) {
        // A TypeError that is not a broken request is a bug in the screen:
        // the learner still reads the screen's sentence, the console keeps it.
        if (!REQUEST_BREAK.test(message)) console.error(err);
        return fallback;
    }
    if (CLIENT_STATUS_LINE.test(message) || CLIENT_SENTENCES.has(message)) return fallback;
    const refusal = modelRefusal(message);
    if (refusal) { console.error(err); return refusal; }
    if (isTechnicalText(message)) { console.error(err); return fallback; }
    return message;
}
