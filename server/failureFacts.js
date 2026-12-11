// What a failure WAS, in words that may go anywhere a sentence may not, such as
// the activity log (server/activityLog.js). No import here touches the
// database, so a process without a library can use it too.

/** A network failure's own code (`ECONNREFUSED`, `UND_ERR_SOCKET`): a closed
 *  vocabulary by shape, so it may travel where a sentence may not. */
const NETWORK_CODE = /^(?:E[A-Z]{2,20}|UND_ERR_[A-Z_]{2,30})$/;
const FINISH_REASONS = new Set(['stop', 'length', 'content_filter', 'tool_calls']);

/**
 * Why the app itself turned a model's answer down, set by the code that threw
 * as `rejection` on the error (`rejected(err, word)`): the answer was not the
 * shape asked for (`unusableReply`), or a check refused what it said
 * (`vetoed`). Anything else in the field is ignored.
 */
export const REJECTIONS = new Set(['unusableReply', 'vetoed']);

/**
 * The HTTP status a failed model call ended on, NaN when it says none: the
 * status ai.js tags the error with (`httpStatus`; the Ollama client's
 * `status_code`), else the one its message gives as "failed (NNN)". Addresses
 * are cut from the message first: one holding "503" is not a status. The
 * burst's retry test (feedGen.isTransient) and a build's refused account
 * (visualBuilds.refusedTheAccount) both read it here.
 */
export function httpStatusOf(err) {
    const tagged = Number(err?.httpStatus ?? err?.status_code);
    if (Number.isInteger(tagged) && tagged > 0) return tagged;
    const msg = String(err?.message || '').replace(/[a-z][a-z0-9+.-]*:\/\/\S*/gi, ' ');
    return Number(/failed \((\d{3})\)/i.exec(msg)?.[1]);
}

/** Mark a thrown error with why its answer was turned down; returns the error. */
export function rejected(err, word) {
    if (REJECTIONS.has(word)) err.rejection = word;
    return err;
}

/**
 * What a failure WAS, from its structured fields only — never its message.
 *
 * An error's message is free text, and a provider's is whatever it chose to
 * send back: OpenRouter and llama.cpp both echo the request into a 400, so the
 * message of a failed call can hold the learner's prompt, a line of their
 * document, or the key the request carried. So a failed event says which kind
 * of failure (`stalled`, `interrupted`, a word from REJECTIONS, `timeout`, `aborted`, `looped`,
 * `emptyReply`, `http`, a network code, else `error`), the HTTP status, how many attempts and the finish
 * reason — every one a number or a word from a fixed list. Takes a thrown
 * error or the task's failure record (tasks.js `describeFailure`), which carry
 * the same field names.
 */
export function failureFacts(err) {
    const e = err && typeof err === 'object' ? err : {};
    const status = Number(e.httpStatus);
    const http = Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
    const net = [e.code, e.cause?.code].find(c => typeof c === 'string' && NETWORK_CODE.test(c)) || null;
    let kind = 'error';
    if (e.emptyReply === true) kind = 'emptyReply';
    else if (e.looped === true) kind = 'looped';
    // A stream that went quiet (ai.js STREAM_IDLE) is a timeout of its own
    // kind; a task the app stopped under (tasks.js) failed at nothing.
    else if (e.stalled === true) kind = 'stalled';
    else if (e.interrupted === true) kind = 'interrupted';
    else if (REJECTIONS.has(e.rejection)) kind = e.rejection;
    else if (e.name === 'TimeoutError') kind = 'timeout';
    else if (e.name === 'AbortError') kind = 'aborted';
    else if (http) kind = 'http';
    else if (net) kind = net;
    // A refusal is just its status ("http 400"); any other kind keeps its word.
    const bits = kind === 'http' ? [] : [kind];
    if (http) bits.push(`http ${http}`);
    if (net && net !== kind) bits.push(net);
    const attempts = Number(e.attempts);
    if (Number.isInteger(attempts) && attempts > 0 && attempts < 100) bits.push(`${attempts} attempt${attempts === 1 ? '' : 's'}`);
    if (FINISH_REASONS.has(e.finishReason)) bits.push(`finish ${e.finishReason}`);
    return bits.join(' · ');
}
