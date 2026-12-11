// The AI provider and search backends: status, keys, OpenRouter sign-in, models.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import db from '../database.js';
import {
    apiKeyOriginOf, statusHealth, clearActiveKey, deleteModel, getAISettings,
    getInstalledModels, modelEndpointPath, normalizeOpenAIBaseUrl, pullModel, saveActiveKey, servingEndpointRows,
} from '../ai.js';
import {
    SEARCH_BACKENDS, searchKeysStatus, setSearchBackendKey, testSearchBackend,
} from '../searchBackends.js';
import { MAX_URL_LENGTH, SAFE_URL_PROTOCOLS } from '../urlSafety.js';
import { routesProviders, wireFetch, wireOf } from '../aiWire.js';
import { localEndpointFetch } from '../netSafety.js';
import { readCappedJson } from '../httpBody.js';
import { hasPlanSignIn } from '../chatgptAuth.js';
import { holdOpen, releaseHold } from '../signInHold.js';
import { activeKeyOrigin, aiConnected, reconcile } from '../aiConnections.js';
import { jobReady } from '../aiJobs.js';
import { extension } from '../extension.js';
import { settingSpec } from '../settingsSchema.js';
import { wrap } from './request.js';
import { routeTable } from './routeTable.js';
import { apiError, endpointBody, errorFields, keyed, publicBody, publicMessage } from '../clientError.js';

const app = routeTable('providers');

// A SearXNG instance is deliberately exempt from `netSafety` — a private or
// loopback address is the normal case for one, so this is the one endpoint that
// fetches a private host on purpose. What it must NOT be is a general prober:
// the reply distinguishes reachable from refused from timed out, so without a
// scheme check and `redirect: 'manual'` it answers "is there something on this
// address" for any protocol the runtime speaks and any address a redirect
// points at. Both are cheap, and neither costs a real instance anything.
app.post('/api/searxng/test', async (req, res) => {
    const { url } = req.body;
    if (!url || typeof url !== 'string' || url.length > MAX_URL_LENGTH) {
        return res.status(400).json({ ok: false, ...keyed('URL is required') });
    }
    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        return res.status(400).json({ ok: false, ...keyed('Not a valid URL') });
    }
    if (!SAFE_URL_PROTOCOLS.includes(parsed.protocol)) {
        return res.status(400).json({ ok: false, ...keyed('Only http:// and https:// are supported') });
    }
    try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        // Built from the parsed address: a pasted trailing space or a query
        // string must not end up inside the path.
        const probe = new URL(parsed.href);
        probe.pathname = `${probe.pathname.replace(/\/+$/, '')}/healthz`;
        probe.search = '';
        probe.hash = '';
        const cleanUrl = probe.href;
        // localEndpointFetch: local is the normal case, a cloud metadata
        // address never is, and a redirect is answered, not followed.
        const response = await localEndpointFetch()(cleanUrl, {
            method: 'GET',
            signal: controller.signal,
        });
        await response.body?.cancel().catch(() => {});
        clearTimeout(timeout);
        if (response.ok) {
            res.json({ ok: true });
        } else {
            res.json({ ok: false, ...keyed('SearXNG responded with status {{status}}', { status: response.status }) });
        }
    } catch (e) {
        res.json({ ok: false, ...endpointBody('SearXNG', e) });
    }
});

// AI / OLLAMA

app.get('/api/ai/status', wrap(async (req, res) => {
    // Never echo the API key (it may come from .env, not just the settings the
    // client already knows) — expose only whether one is configured.
    // `chosen` is the server's own bookkeeping (ai.js), not a setting.
    const { apiKey, chosen, ...settings } = getAISettings();
    const health = await statusHealth(undefined, { fresh: req.query.fresh === '1' });
    // A ChatGPT plan has a sign-in, not a key; to everything that asks "can
    // this app reach a hosted model", the two are the same answer.
    const hasApiKey = !!apiKey || (settings.apiFormat === 'chatgpt' && hasPlanSignIn(settings.connectionId));
    // Whether the assistant's turn and a course run would find a model: read
    // from each job's own list (aiJobs.js `jobReady`), never the main model
    // alone, since a job can have a model of its own while that one is unset.
    // A deployment that sets the model itself refuses the provider setting
    // (server/extension.js `settingRefusal`): asked the same way the settings
    // writer asks, so the first-run screens skip a setup that would be refused.
    // A hook that throws fails the write it was asked about, never the status
    // every model screen reads: here it counts as "not fixed".
    let modelFixed = false;
    try {
        modelFixed = !!extension().settingRefusal?.(settingSpec('ai_provider'), 'ai_provider');
    } catch (err) {
        console.error('[AI status] the extension\'s settingRefusal threw:', err?.message || err);
    }
    res.json({
        ...settings, hasApiKey, connected: aiConnected(settings),
        chatReady: jobReady('conversation'), coursesReady: jobReady('courses'), modelFixed, ...health,
    });
}));

// The provider key's own write route, beside the status endpoint that reports
// whether one exists. Write-only from the client's side: the panel types a
// replacement and never reads the old value back, and the generic settings
// dump stopped carrying the key for the same reason (isSecretSettingKey).
// An empty PUT and the DELETE both mean "no key" — the Clear button's word.
//
// A saved key is BOUND to the origin it was entered for (getAISettings sends it
// nowhere else). The panel passes the base URL it is showing, because the URL
// field autosaves on a debounce and can still be in flight when the key field
// blurs; an env AI_BASE_URL wins, since that is where calls will go.
app.put('/api/ai/key', (req, res) => {
    const { apiKey, baseUrl } = req.body || {};
    if (typeof apiKey !== 'string') return res.status(400).json(apiError('apiKey must be a string'));
    if (baseUrl != null && typeof baseUrl !== 'string') return res.status(400).json(apiError('baseUrl must be a string'));
    if (apiKey) {
        const origin = apiKeyOriginOf(process.env.AI_BASE_URL || baseUrl || getAISettings().baseUrl);
        if (!origin) return res.status(400).json(keyed('Set a valid base URL before saving a key'));
        // The key goes to the credentials file beside the library, never into
        // it; the library keeps the origin it is bound to (ai.js, secrets.js).
        saveActiveKey(apiKey, origin);
        // The connection in use takes the key now, not at the next read of
        // the list, so the activity log dates the change to this request.
        // Only when the stored address is already that origin: while the URL
        // field's save is still in flight, the rows name the OLD connection,
        // which must keep its key until the new address lands.
        if (activeKeyOrigin() === origin) reconcile();
        return res.json({ success: true, hasApiKey: true, apiKeyOrigin: origin });
    }
    clearActiveKey();
    // The same guard for a clear that names the address on screen: one for an
    // address not saved yet leaves the connection in use its key. A clear
    // that names no address (and the DELETE) means the connection in use.
    if (!baseUrl || activeKeyOrigin() === apiKeyOriginOf(process.env.AI_BASE_URL || baseUrl)) reconcile();
    res.json({ success: true, hasApiKey: false });
});
app.delete('/api/ai/key', (req, res) => {
    clearActiveKey();
    reconcile();
    res.json({ success: true, hasApiKey: false });
});

// CONNECT OPENROUTER — a key without copying one.
//
// A stranger's first problem with a hosted model is not choosing one, it is the
// key: make an account, find the keys page, create one, copy it, paste it into
// a field they have never seen. OpenRouter's OAuth PKCE flow does that in one
// press: the browser goes to openrouter.ai, the learner signs in and approves,
// and openrouter.ai sends it back here with a one-time code, which this server
// trades for a key the learner owns (and can revoke, or cap, on their site).
//
// The verifier never leaves this process: `start` makes it and hands out only
// its hash; `finish` spends it. ONE attempt is pending at a time — a single-user
// app has one person connecting — and it lapses with OpenRouter's own code, ten
// minutes after it was made. Nothing is fetched until `finish`, and then only
// the fixed exchange URL below, so the inventory in SECURITY.md gains one host
// that is only ever reached when the learner presses the button.
//
// A `state` rides along too: a random value made with the verifier, which
// openrouter.ai hands back unchanged on the return. Only a return that carries
// it spends the verifier, so a code this app did not ask for (a link that lands
// on /connect/openrouter with someone else's `?code=`) is turned away without
// costing the learner the attempt they actually started.
const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
const OPENROUTER_CONNECT_TTL_MS = 10 * 60 * 1000;
// The approval form on openrouter.ai starts with this credit limit, in US
// dollars, and this label on the key it makes. The learner sees both there and
// may change or clear the limit before approving; the app enforces nothing
// itself. A leaked key then costs at most its limit. Without `limit` the form's
// default is no limit at all.
const OPENROUTER_KEY_LIMIT_USD = '10';
const OPENROUTER_KEY_LABEL = 'Terramentor';
let openRouterPending = null;   // { verifier, state, at }

/** Do two strings match, in time that does not depend on where they differ? */
function sameSecret(a, b) {
    const x = Buffer.from(String(a)), y = Buffer.from(String(b));
    return x.length === y.length && timingSafeEqual(x, y);
}

app.post('/api/ai/openrouter/start', (req, res) => {
    const { callbackUrl } = req.body || {};
    let callback;
    try { callback = new URL(String(callbackUrl || '')); } catch { callback = null; }
    if (!callback || !/^https?:$/.test(callback.protocol)) {
        return res.status(400).json(apiError('callbackUrl must be an http(s) URL'));
    }
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(24).toString('base64url');
    openRouterPending = { verifier, state, at: Date.now() };
    // The page is about to leave for openrouter.ai: hold the desktop server
    // open for the return (server/signInHold.js) until the attempt is spent.
    holdOpen('openrouter', OPENROUTER_CONNECT_TTL_MS);
    const url = new URL('https://openrouter.ai/auth');
    url.searchParams.set('callback_url', callback.toString());
    url.searchParams.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'));
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('state', state);
    url.searchParams.set('limit', OPENROUTER_KEY_LIMIT_USD);
    url.searchParams.set('key_label', OPENROUTER_KEY_LABEL);
    res.json({ url: url.toString() });
});

app.post('/api/ai/openrouter/finish', wrap(async (req, res) => {
    const { code, state } = req.body || {};
    if (typeof code !== 'string' || !code.trim() || code.length > 512) {
        return res.status(400).json(apiError('code must be a string'));
    }
    const pending = openRouterPending;
    if (!pending || Date.now() - pending.at > OPENROUTER_CONNECT_TTL_MS) {
        openRouterPending = null;
        releaseHold('openrouter');
        return res.status(400).json(keyed('This connection attempt has expired. Press Connect again.'));
    }
    // Checked BEFORE the attempt is spent: a return that is not this one
    // leaves the learner's own attempt pending.
    if (typeof state !== 'string' || state.length > 512 || !sameSecret(state, pending.state)) {
        return res.status(400).json(keyed('This sign-in did not come from the Connect button on this app. Press Connect again.'));
    }
    openRouterPending = null;   // single use, whatever happens next
    releaseHold('openrouter');
    let key = '';
    try {
        const upstream = await fetch(`${OPENROUTER_BASE_URL}/auth/keys`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: code.trim(), code_verifier: pending.verifier, code_challenge_method: 'S256' }),
            // The verifier is in the body; a redirect does not get to carry it on.
            redirect: 'error',
            signal: AbortSignal.timeout(15000),
        });
        const json = await readCappedJson(upstream, 64 * 1024).catch(() => ({}));
        if (!upstream.ok) {
            // The provider's words, bounded and with any path removed.
            const why = typeof json?.error?.message === 'string' ? publicMessage(json.error.message.slice(0, 200)) : `HTTP ${upstream.status}`;
            return res.status(502).json(keyed('OpenRouter did not issue a key: {{why}}', { why }));
        }
        key = typeof json?.key === 'string' ? json.key : '';
    } catch (e) {
        return res.status(502).json(endpointBody('OpenRouter', e));
    }
    if (!key) return res.status(502).json(keyed('OpenRouter answered without a key'));

    // The key is bound to OpenRouter's origin like any key saved by hand, and
    // the provider and base URL move with it, so the next model call uses it.
    saveActiveKey(key, apiKeyOriginOf(OPENROUTER_BASE_URL));
    const put = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    db.transaction(() => {
        put.run('ai_provider', 'openai');
        put.run('ai_openai_base_url', OPENROUTER_BASE_URL);
        put.run('ai_enabled', 'true');
        db.prepare("DELETE FROM settings WHERE key = 'ai_api_format'").run();
    })();
    // The keyring follows: OpenRouter becomes (or is found as) a saved connection, in use.
    reconcile();
    res.json({ success: true, hasApiKey: true, baseUrl: OPENROUTER_BASE_URL });
}));

// The hosted search backends' keys, on the same pattern as /api/ai/key:
// write-only, one route family, the status endpoint answers only WHETHER a key
// is saved. Saving one adds that engine's host to the outbound set (the model
// will send it search terms) — that trade is named in SECURITY.md, which is
// why the generic settings dump and the generic writer refuse these rows
// (isSecretSettingKey covers them).
app.get('/api/search/keys', (req, res) => {
    res.json(searchKeysStatus());
});
app.put('/api/search/keys/:provider', (req, res) => {
    if (!Object.hasOwn(SEARCH_BACKENDS, req.params.provider)) {
        return res.status(400).json(keyed('Unknown search backend'));
    }
    const { key } = req.body || {};
    if (typeof key !== 'string') return res.status(400).json(apiError('key must be a string'));
    const saved = setSearchBackendKey(req.params.provider, key);
    res.json({ success: true, hasKey: saved });
});
app.delete('/api/search/keys/:provider', (req, res) => {
    if (!Object.hasOwn(SEARCH_BACKENDS, req.params.provider)) {
        return res.status(400).json(keyed('Unknown search backend'));
    }
    setSearchBackendKey(req.params.provider, '');
    res.json({ success: true, hasKey: false });
});
// Whether the saved key WORKS, which "a key is saved" does not answer — a
// mistyped key looks identical until an answer quietly arrives with no sources.
// POST, not GET: it spends one search against the learner's own quota, so it
// happens when they ask for it and never on a page load.
app.post('/api/search/keys/:provider/test', wrap(async (req, res) => {
    if (!Object.hasOwn(SEARCH_BACKENDS, req.params.provider)) {
        return res.status(400).json(keyed('Unknown search backend'));
    }
    res.json(await testSearchBackend(req.params.provider));
}));

app.get('/api/ai/models', wrap(async (req, res) => {
    const result = await getInstalledModels();
    res.json(result);
}));

/* Who can actually serve the chosen model.
 *
 * A model id on a router is a list of machines, not one: they can differ by a
 * factor of five in speed, in quantisation, and in how much the model thinks
 * before it answers. This is what fills the provider list in Settings so the
 * choice is made from what the endpoint reports rather than from a static table.
 *
 * It asks THE ENDPOINT THE LEARNER CONFIGURED and nowhere else — the path is
 * built from their own base URL — so this adds no outbound host to the
 * inventory in SECURITY.md. An endpoint that does not publish the route (every
 * local engine, OpenAI itself) says so with `available:false`, which is an
 * answer: the panel hides the control rather than showing an empty list.
 * The path is built by `modelEndpointPath` (ai.js), which the vision probe
 * shares.
 */

app.get('/api/ai/endpoints', wrap(async (req, res) => {
    const settings = getAISettings();
    const model = typeof req.query.model === 'string' && req.query.model ? req.query.model : settings.model;
    if (settings.provider !== 'openai' || !model) return res.json({ available: false, endpoints: [] });
    // Only a router has serving providers to choose between; Anthropic, OpenAI,
    // Gemini and a ChatGPT plan are each one service, and are not asked.
    if (!routesProviders(wireOf(settings))) return res.json({ available: false, endpoints: [] });

    const base = normalizeOpenAIBaseUrl(settings.baseUrl);
    const path = modelEndpointPath(model);
    // The same answer an endpoint that does not publish the route gets: the
    // panel hides the control. Nothing is fetched.
    if (path === null) return res.json({ available: false, endpoints: [] });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
        // Through the wire, like every model call: no redirect followed, the
        // body bounded (aiWire.js modelFetch).
        const upstream = await wireFetch(settings)(`${base}/models/${path}/endpoints`, {
            headers: settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {},
            signal: controller.signal,
        });
        // Only "there is no such route" is the endpoint saying it has no list.
        // A timeout, a refused key, no credit left or a 5xx is a read that did
        // not happen: it is told apart (502), so the panel asks again later
        // rather than printing that the endpoint publishes nothing.
        if (upstream.status === 404 || upstream.status === 405) return res.json({ available: false, endpoints: [] });
        if (!upstream.ok) return res.status(502).json(endpointBody('The endpoint', { httpStatus: upstream.status }));
        const json = await upstream.json();
        const raw = Array.isArray(json?.data?.endpoints) ? json.data.endpoints : [];
        if (!raw.length) return res.json({ available: false, endpoints: [] });
        // Only the fields the panel draws, one row per slug it can send back.
        res.json({ available: true, model, endpoints: servingEndpointRows(raw) });
    } catch (e) {
        res.status(502).json(endpointBody('The endpoint', e));
    } finally {
        clearTimeout(timer);
    }
}));

app.post('/api/ai/models/pull', async (req, res) => {
    const { name } = req.body;
    if (!name || typeof name !== 'string') {
        return res.status(400).json(keyed('Model name is required'));
    }
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    try {
        for await (const progress of pullModel(name.trim())) {
            res.write(`data: ${JSON.stringify(progress)}\n\n`);
        }
        res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
        res.end();
    } catch (error) {
        console.error('Model pull error:', error);
        res.write(`data: ${JSON.stringify(publicBody(error))}\n\n`);
        res.end();
    }
});

app.delete('/api/ai/models/:name', wrap(async (req, res) => {
    const result = await deleteModel(req.params.name);
    if (result.success) {
        res.json({ success: true });
    } else {
        res.status(500).json(errorFields(result));
    }
}));

export const routes = app.takeRoutes();
