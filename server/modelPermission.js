// May this library ask a model now? A deployment that must have the learner's
// yes before their text goes to somebody else's model answers it with the
// extension's `modelPermission` hook (server/extension.js); with no such hook
// the answer is always yes and nothing here does anything.
//
// Asked in three places, so no path is left to remember it:
//
//   - where every model request leaves: `wireFetch` (aiWire.js), the Ollama
//     client (ollamaClient.js) and every message on the live teacher's socket
//     (live/gemini.js).
//     A request that carries nothing of the learner's (a model list, a GET) is
//     let through. This one is the guarantee: a new feature is held by it
//     without knowing it is there.
//   - before a route starts work it would only stop half-way (`MODEL_ROUTES`,
//     `modelRouteGuard`): a 403 with `modelPermission: true`, on which the app
//     asks the learner and sends the same request again (src/api.ts).
//   - by the background writers (`mayAskModel`), which stay quiet: nobody
//     pressed anything, so nobody is asked.
//
// tools/model-permission-gates.mjs walks the three: every sender in server/ is
// one of those above, and every route that reaches a model is in the table.
import { extension } from './extension.js';
import { KeyedError, k, keyed } from './clientError.js';
import { markedByKey } from './answerTokens.js';

const UNREADABLE = k('Your permission for AI could not be checked, so nothing was sent.');
/** The hook's last fault, logged once: a broken hook is asked on every request. */
let faultSaid = '';

/**
 * Why the model `settings` names may not be asked now, as a keyed sentence, or
 * null. `settings` may be a function that reads them, so nothing is read where
 * no hook asks. A hook that throws, or answers anything but a sentence or null,
 * has not said yes: that is a refusal like any other, never an error of the
 * caller's.
 */
export function modelRefusal(settings) {
    const ask = extension().modelPermission;
    if (typeof ask !== 'function') return null;
    let fault;
    try {
        const answer = ask(typeof settings === 'function' ? settings() : settings);
        if (answer === null) return null;
        if (typeof answer === 'string' && answer) return answer;
        fault = 'it answered neither a sentence nor null';
    } catch (e) {
        fault = String(e?.message || e);
    }
    if (fault !== faultSaid) {
        faultSaid = fault;
        console.error(`[model-permission] the extension's hook failed, so no model is asked: ${fault}`);
    }
    return UNREADABLE;
}

/** The refusal as an error: final (no other model is asked, nothing retries). */
export function permissionError(sentence) {
    return Object.assign(new KeyedError(sentence), { modelPermission: true, final: true, unavailable: true, noRetry: true, expose: true, status: 403 });
}

/** Throws the refusal, for a request about to leave. */
export function assertMayAskModel(settings) {
    const sentence = modelRefusal(settings);
    if (sentence) throw permissionError(sentence);
}

/** What a route answers when a yes is missing: the app reads the header, asks, and sends the request again. */
export function answerRefused(res, sentence) {
    res.setHeader('X-Model-Permission', 'needed');
    return res.status(403).json({ ...keyed(sentence), modelPermission: true });
}

/** For work nobody pressed for: false while the learner's yes is missing. */
export const mayAskModel = (settings) => modelRefusal(settings) === null;

/**
 * `send`, held to the learner's yes: a request with a body asks first.
 * `plain(url)` names the ones whose body holds nothing of the learner's.
 */
export function permitted(send, settings, plain = () => false) {
    if (typeof extension().modelPermission !== 'function') return send;
    return async (url, init = {}) => {
        const method = String(init?.method || 'GET').toUpperCase();
        if (method !== 'GET' && method !== 'HEAD' && !plain(String(url?.url ?? url))) assertMayAskModel(settings);
        return send(url, init);
    };
}

/**
 * The learner has just said yes: work that stayed quiet for want of it starts,
 * as it does when a model is connected. Called by the extension that keeps the
 * answer. What the learner pressed is sent again by the app itself.
 */
export async function permissionGiven() {
    const [{ ensureBuffer }, { scheduleWordListResume }, { scheduleSearchWords }, { healDocuments }, { scheduleNodeSync }] = await Promise.all([
        import('./feedGen.js'), import('./wordListDeck.js'), import('./searchWords.js'), import('./embeddings.js'), import('./nodeEmbeddings.js'),
    ]);
    ensureBuffer();
    scheduleWordListResume();
    scheduleSearchWords();
    // Files and topics added before the yes are not in the search by meaning yet.
    healDocuments();
    scheduleNodeSync();
}

const notCached = (req) => req.body?.cacheOnly !== true;
/** An answer the key itself does not mark (routes/quizzes.js check-answer). */
const keyCannotMark = ({ body }) => typeof body?.correctAnswer !== 'string' || typeof body?.userAnswer !== 'string'
    || !markedByKey(body.correctAnswer, body.userAnswer, { exact: body.format === 'code' || body.testsForm === true });

/**
 * Every route whose work is a model's: method, path, and where only some of
 * its requests need one, which. A route that does part of its work without a
 * model is not here (a word list becomes cards at once, a PDF is read again by
 * OCR): the model's part of it is held where it would leave, or its own handler
 * asks once it knows (a scan read, parts put back in a course). A course made of a
 * link or a file is here: reading the source is a request of its own, and what
 * is left is a model's.
 */
export const MODEL_ROUTES = Object.freeze([
    ['POST', '/api/ai/assistant/stream'],
    ['POST', '/api/ai/create-project'],
    ['POST', '/api/ai/continue-creation'],
    ['POST', '/api/ai/quiz'],
    ['POST', '/api/ai/quiz/stream'],
    ['POST', '/api/ai/flashcards'],
    ['POST', '/api/ai/flashcards/stream'],
    ['POST', '/api/ai/bulk'],
    ['POST', '/api/ai/explain-question'],
    ['POST', '/api/ai/explain-selection'],
    ['POST', '/api/ai/check-answer', keyCannotMark],
    ['POST', '/api/ai/repair-visual'],
    ['POST', '/api/ai/visual/caption'],
    ['POST', '/api/ai/visual/author', notCached],
    ['POST', '/api/ai/widget/compile', notCached],
    ['POST', '/api/ai/nodes/:id/find-resources'],
    ['POST', '/api/feed/nodes/:id/lesson/retry'],
    ['POST', '/api/feed/nodes/:id/lesson/write'],
    ['POST', '/api/feed/lessons/:id/explain'],
    ['POST', '/api/paper/:feedItemId/grade'],
    ['POST', '/api/placement/:projectId/start'],
    ['POST', '/api/item-reports/:id/rewrite'],
    ['POST', '/api/media/:hash/describe'],
    ['POST', '/api/media-descriptions/run'],
    ['POST', '/api/nodes/:id/photos/find'],
    ['POST', '/api/projects/:id/photos/find'],
    ['POST', '/api/projects/:projectId/deck/word-list/continue'],
    ['POST', '/api/short-courses'],
    ['POST', '/api/short-courses/:projectId/retry'],
    ['POST', '/api/live/sessions'],
]);

/**
 * Mounts the table on the app, after the sign-in and the body parser: a listed
 * request is refused before its own handler does anything. `settings()` is the
 * model in use, and the hook's answer for it stands for whatever model the
 * route's job would ask (server/extension.js); with AI off or none connected the route says so itself.
 */
export function mountModelRouteGuard(app, settings) {
    if (typeof extension().modelPermission !== 'function') return;
    for (const [method, path, when] of MODEL_ROUTES) {
        app[method.toLowerCase()](path, (req, res, next) => {
            if (when && !when(req)) return next();
            const s = settings();
            const sentence = s.enabled && s.model ? modelRefusal(s) : null;
            if (!sentence) return next();
            return answerRefused(res, sentence);
        });
    }
}
