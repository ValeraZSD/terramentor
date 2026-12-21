// How much context the app asks Ollama for, as `options.num_ctx` on every chat.
//
// Ollama gives a model a small default context unless a request asks for more,
// and cuts a longer prompt to fit, so lesson prompts came back empty.
//
// The size follows the work, in steps, and never shrinks for a model: Ollama
// reloads a model whenever num_ctx changes. A bigger step costs card memory, so
// short work starts low; long work gets a step that holds it. A model trained on
// less than the step gets its own length; Ollama clamps it.

export const CONTEXT_STEPS = [8192, 16384, 32768, 65536, 131072];
/** Room left for the answer after the prompt. */
export const ANSWER_ROOM = 4096;
/** ...and for a model that reasons before it answers. */
export const THINKING_ANSWER_ROOM = 8192;
/** What one picture is counted as. */
export const IMAGE_TOKENS = 1500;

function textOf(content) {
    if (typeof content === 'string') return content;
    if (content == null) return '';
    return JSON.stringify(content);
}

/**
 * Tokens a text takes, counted on the safe side: ASCII 3 characters per token,
 * other alphabets 2, CJK 1.
 */
export function tokensOf(text) {
    let ascii = 0, other = 0, cjk = 0;
    for (const ch of text) {
        const c = ch.codePointAt(0);
        if (c < 0x80) ascii++;
        else if (c >= 0x2E80) cjk++;
        else other++;
    }
    return ascii / 3 + other / 2 + cjk;
}

/** A cautious token count for a message list, pictures included. */
export function estimatePromptTokens(messages = []) {
    let tokens = 0;
    for (const m of messages) {
        tokens += tokensOf(textOf(m?.content));
        if (Array.isArray(m?.images)) tokens += m.images.length * IMAGE_TOKENS;
        if (Array.isArray(m?.tool_calls)) tokens += tokensOf(JSON.stringify(m.tool_calls));
    }
    return Math.ceil(tokens);
}

/** The smallest step that holds `tokens`, or the top step when none does. */
export function stepFor(tokens) {
    return CONTEXT_STEPS.find(s => s >= tokens) ?? CONTEXT_STEPS[CONTEXT_STEPS.length - 1];
}

// Per server and model: the biggest step asked for so far in this process.
const asked = new Map();

/**
 * The num_ctx to send with `messages` to `model` on the Ollama at `host`:
 * the step that holds the prompt and the answer, or the biggest step this
 * model was already given, whichever is larger. `thinking`: the call lets
 * the model reason first, which needs more room after the prompt. `answer`:
 * a call whose answer is expected to fill its num_predict (a page reading)
 * gets at least that much room.
 */
export function ollamaContextFor(host, model, messages, { thinking = false, answer = 0 } = {}) {
    const key = `${String(host ?? '').replace(/\/+$/, '')}|${model}`;
    const room = Math.max(thinking ? THINKING_ANSWER_ROOM : ANSWER_ROOM, answer);
    const need = stepFor(estimatePromptTokens(messages) + room);
    const size = Math.max(need, asked.get(key) ?? 0);
    asked.set(key, size);
    return size;
}

/** For the gates: forget every model's step. */
export function resetOllamaContext() {
    asked.clear();
}
