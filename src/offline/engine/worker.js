// The engine's Worker (src/offline/engineClient.ts is its page side). First
// `{ wasm, copies }`, each copy as the text it was stored as; then requests,
// each with an `id` its reply carries.
import { startEngine } from './engine.js';

let engine = null;

self.onmessage = async ({ data }) => {
    if (!engine) {
        engine = startEngine({ wasm: data.wasm, copies: data.copies.map(text => JSON.parse(text)) });
        engine.then(() => self.postMessage({ ready: true }), err => self.postMessage({ failed: String(err?.message ?? err) }));
        return;
    }
    const { id, ...request } = data;
    try {
        self.postMessage({ id, reply: await (await engine)(request) });
    } catch (err) {
        self.postMessage({ id, error: String(err?.message ?? err) });
    }
};
