/**
 * What to say when an AI generation took too long.
 *
 * "Try a smaller model" helps someone whose model runs on their own computer
 * and is wrong for anyone pointed at a hosted one or an Ollama `:cloud` model.
 * The runtime is knowable from settings, so say the true thing, and when it
 * isn't, say something that is true either way.
 */

import { k } from '../i18n';

export type AIRuntime = 'local' | 'remote' | 'unknown';

/**
 * Where the model actually runs. Note that provider alone is not enough:
 * Ollama also serves `:cloud` tags, which execute on Ollama's GPUs, not here.
 */
export function aiRuntime(provider?: string | null, model?: string | null): AIRuntime {
    if (provider === 'openai') return 'remote';
    if (provider === 'ollama') return /:cloud\b/i.test(model ?? '') ? 'remote' : 'local';
    return 'unknown';
}

/** What to try after a request actually timed out. */
export function timeoutHint(runtime: AIRuntime): string {
    return runtime === 'local'
        ? k("This took too long, so it was stopped. A smaller or faster model may help: pick one in Settings → AI & Models.")
        : k("The AI model did not answer in time. Try again, or pick another model in Settings → AI & Models.");
}
