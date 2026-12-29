/**
 * The Ollama client every server module uses: the SDK's own, with its fetch
 * held to the rules for an owner-typed address (netSafety.js
 * `localEndpointFetch`).
 *
 * An Ollama is local, so its address skips the private-address vet. But the
 * SDK's plain `fetch` would follow redirects and could ask a cloud metadata
 * service for `/api/tags`. One subclass covers every `new Ollama(…)`.
 */
import { Ollama as OllamaSdk } from 'ollama';
import { permitted } from './modelPermission.js';
import { localEndpointFetch } from './netSafety.js';

export class Ollama extends OllamaSdk {
    /**
     * `signal`, when given, rides on every request the client sends: the SDK's
     * own `abort()` reaches a streamed request only once its response arrived.
     * It is added outside `localEndpointFetch`, which resolves a typed name for
     * its metadata check only while the fetch it wraps is the real one.
     * `unreached` is outside it for the same reason: it is handed the error of
     * a request that got no answer, to say on it where that was.
     */
    constructor({ signal, unreached, ...config } = {}) {
        // Asking about a model, fetching one and removing one carry its name only.
        const checked = permitted(localEndpointFetch(config.fetch ?? fetch), { provider: 'ollama', ollamaUrl: config.host },
            (url) => /\/api\/(?:show|pull|delete)$/.test(url));
        const asked = signal
            ? (input, init = {}) => checked(input, { ...init, signal: init.signal ? AbortSignal.any([init.signal, signal]) : signal })
            : checked;
        super({
            ...config,
            fetch: unreached
                ? (input, init) => asked(input, init).catch(err => { if (err?.message === 'fetch failed') unreached(err); throw err; })
                : asked,
        });
    }
}
