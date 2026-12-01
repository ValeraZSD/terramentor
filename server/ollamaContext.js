// How much context the app asks Ollama for, as `options.num_ctx` on every chat.
//
// Ollama gives a model 4,096 tokens of context on a card under 24 GiB unless a
// request asks for more (docs.ollama.com/context-length), and it cuts a longer
// prompt to fit. A lesson prompt is about 10,800 tokens and an assistant turn
// about 21,000, so on an 8 GB card every lesson came back empty: Ollama logged
// "truncating input prompt limit=2050 prompt=7215" and the model answered a
// fragment of its instructions.
//
// The size follows the work, in steps, and never shrinks for a model: Ollama
// reloads a model whenever num_ctx changes, so a feed that alternates lessons
// and quizzes would otherwise reload it on every switch. A bigger step costs
// memory on the card, which is why short work does not start at the top one.
// A model trained on less than the step gets its own length; Ollama clamps it.

export const CONTEXT_STEPS = [8192, 16384, 32768];
/** Room left for the answer (and a thinking model's reasoning) after the prompt. */
export const ANSWER_ROOM = 4096;
/** What one picture is counted as. */
export const IMAGE_TOKENS = 1500;
/** Characters per token, on the safe side for the languages courses are written in. */
const CHARS_PER_TOKEN = 3;

function textOf(content) {
    if (typeof content === 'string') return content;
    if (content == null) return '';
    return JSON.stringify(content);
}

/** A cautious token count for a message list: characters / 3, plus each picture. */
export function estimatePromptTokens(messages = []) {
    let chars = 0;
    let images = 0;
    for (const m of messages) {
        chars += textOf(m?.content).length;
        if (Array.isArray(m?.images)) images += m.images.length;
        if (Array.isArray(m?.tool_calls)) chars += JSON.stringify(m.tool_calls).length;
    }
    return Math.ceil(chars / CHARS_PER_TOKEN) + images * IMAGE_TOKENS;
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
 * model was already given, whichever is larger.
 */
export function ollamaContextFor(host, model, messages) {
    const key = `${host}|${model}`;
    const need = stepFor(estimatePromptTokens(messages) + ANSWER_ROOM);
    const size = Math.max(need, asked.get(key) ?? 0);
    asked.set(key, size);
    return size;
}

/** For the gates: forget every model's step. */
export function resetOllamaContext() {
    asked.clear();
}
