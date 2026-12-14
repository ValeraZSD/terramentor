// Saved AI connections: list, add (tested first), test, use, change, remove,
// the thinking levels a model offers, which models each job runs on, and
// "Continue with ChatGPT".
// Keys and tokens go in and never come back out (server/aiConnections.js).
import {
    CONNECTION_KINDS, addConnection, baseUrlOf, effortChoices, listConnections, markPlanNoticeSeen, modelFacts, modelsForConnection,
    removeConnection, settingsForConnection, testConnection, testSettings, updateConnection, useConnection,
} from '../aiConnections.js';
import { getAISettings, DEFAULT_OLLAMA_URL } from '../ai.js';
import { AI_JOBS, BACKUPS, MAX_ROUTE, getJobRoutes, getFallbackNotes, setJobRoute, clearJobRoutes } from '../aiJobs.js';
import { isLocalBrowser, startSignIn } from '../chatgptAuth.js';
import { isLocalNetworkUrl } from '../netSafety.js';
// A model connected or changed: courses still without search words are asked
// now (debounced), not at the next start.
import { scheduleSearchWords } from '../searchWords.js';
import { scheduleWordListResume } from '../wordListDeck.js';
import { apiError, endpointBody, errorBody, keyed } from '../clientError.js';
import { modelFixed } from '../extension.js';
import { wrap } from './request.js';
import { routeTable } from './routeTable.js';

const app = routeTable('connections');

const idOf = (req) => Number(req.params.id) || 0;

// The jobs word-list work runs as: writing (`questions`) and its checks (`checks`).
const WORD_LIST_JOBS = ['questions', 'checks'];
/** Whether word-list calls can reach this saved connection: a word-list job's
 *  own list names it, or the job has no list and the backups name it. */
function wordListUses(id) {
    const routes = getJobRoutes();
    const names = (places) => places.some(p => p.connectionId === id);
    return WORD_LIST_JOBS.some(job => (routes[job]?.length ? names(routes[job]) : names(routes[BACKUPS])));
}
// A refusal this module wrote (an unknown kind, no such connection) is a 4xx
// and keeps its words; anything else is clientError's fixed sentence.
const fail = (res, err) => {
    const status = Number(err?.status) || 500;
    res.status(status).json(errorBody(err, status));
};

app.get('/api/ai/connections', (req, res) => {
    // What each kind fixes, so the client draws its forms from one table.
    const kinds = Object.fromEntries(Object.entries(CONNECTION_KINDS).map(([k, v]) => [k, {
        baseUrl: v.baseUrl, key: v.key, editable: !!v.editable, keyUrl: v.keyUrl || '', modelsUrl: v.modelsUrl || '', typedModel: !!v.typedModel,
        ...(v.regions ? { regions: Object.entries(v.regions).map(([id, r]) => ({ id, baseUrl: r.baseUrl, keyUrl: r.keyUrl, modelsUrl: r.modelsUrl || '' })) } : {}),
    }]));
    // A deployment that sets the model itself: Settings says so instead of
    // offering connections it would refuse.
    res.json({ ...listConnections(), kinds, modelFixed: modelFixed() });
});

/* Add one. Nothing is saved unless its test passes — except a server on the
 * learner's own network, which may be saved (`saveAnyway`) while it is off,
 * because "start it later" is a normal answer for a machine in the room. */
app.post('/api/ai/connections', wrap(async (req, res) => {
    const { kind, apiKey = '', baseUrl, region, model = '', use = false, saveAnyway = false } = req.body || {};
    const k = CONNECTION_KINDS[kind];
    if (!k || kind === 'chatgpt') return res.status(400).json(keyed('Unknown kind of connection'));
    if (typeof apiKey !== 'string' || (baseUrl != null && typeof baseUrl !== 'string') || (region != null && typeof region !== 'string') || typeof model !== 'string') {
        return res.status(400).json(apiError('apiKey, baseUrl, region and model must be strings'));
    }
    if (k.key === 'required' && !apiKey.trim()) return res.status(400).json(keyed('This connection needs an API key'));
    let base;
    try { base = baseUrlOf(kind, { baseUrl, region }); } catch (err) { return fail(res, err); }
    // Always tested: there is no way to save an untested connection.
    let result = null;
    {
        const isOllama = kind === 'ollama';
        const settings = {
            ...getAISettings(),
            provider: isOllama ? 'ollama' : 'openai',
            ollamaUrl: isOllama ? (base || DEFAULT_OLLAMA_URL) : undefined,
            baseUrl: isOllama ? undefined : base,
            apiKey: apiKey.trim(),
            model,
            apiFormat: k.format || '',
            connectionId: null,
            providerOrder: [], providerSort: '',
        };
        result = await testSettings(settings);
        // `testOnly`: a replacement key or address is tried before it is saved
        // over the one that works.
        if (req.body?.testOnly) return res.status(result.ok ? 200 : 422).json({ test: result });
        if (!result.ok) {
            // The exception is for a server on the learner's own network, decided
            // here from the address and handed to the dialog, which offers it only then.
            const canSaveAnyway = !!k.editable && await isLocalNetworkUrl(isOllama ? (base || DEFAULT_OLLAMA_URL) : base);
            if (!(saveAnyway && canSaveAnyway)) return res.status(422).json({ test: result, canSaveAnyway });
        }
    }
    let id;
    try { id = addConnection({ kind, baseUrl, region, apiKey, model }); } catch (err) { return fail(res, err); }
    if (use || listConnections().activeId === null) useConnection(id);
    scheduleSearchWords();
    // Word-list work resumes only when the model it would use changed: a saved
    // connection left unselected changes nothing for words that wait.
    if (listConnections().activeId === id) scheduleWordListResume();
    res.json({ id, test: result, ...listConnections() });
}));

app.post('/api/ai/connections/:id/test', wrap(async (req, res) => {
    try { res.json(await testConnection(idOf(req))); } catch (err) { fail(res, err); }
}));

app.post('/api/ai/connections/:id/use', (req, res) => {
    try { useConnection(idOf(req)); scheduleSearchWords(); scheduleWordListResume(); res.json(listConnections()); } catch (err) { fail(res, err); }
});

app.patch('/api/ai/connections/:id', (req, res) => {
    const { model, apiKey, baseUrl, region } = req.body || {};
    for (const v of [model, apiKey, baseUrl, region]) {
        if (v !== undefined && typeof v !== 'string') return res.status(400).json(apiError('Fields must be strings'));
    }
    try {
        updateConnection(idOf(req), { model, apiKey, baseUrl, region });
        scheduleSearchWords();
        const list = listConnections();
        if (list.activeId === idOf(req) || wordListUses(idOf(req))) scheduleWordListResume();
        res.json(list);
    } catch (err) { fail(res, err); }
});

app.delete('/api/ai/connections/:id', wrap(async (req, res) => {
    try {
        const { revoked } = await removeConnection(idOf(req));
        res.json({ revoked, ...listConnections() });
    } catch (err) { fail(res, err); }
}));

app.get('/api/ai/connections/:id/models', wrap(async (req, res) => {
    try { res.json({ success: true, models: await modelsForConnection(idOf(req)) }); }
    catch (err) { res.json({ success: false, models: [], ...endpointBody('The endpoint', err) }); }
}));

app.post('/api/ai/connections/:id/plan-notice', (req, res) => {
    markPlanNoticeSeen(idOf(req));
    res.json({ success: true });
});

/* The thinking levels the control may offer: the model's own list, or null
 * when its provider publishes none (the control is then not drawn). */
app.get('/api/ai/efforts', wrap(async (req, res) => {
    const id = Number(req.query.connection) || null;
    const settings = id ? settingsForConnection(id) : getAISettings();
    if (!settings) return res.status(404).json(keyed('No such connection'));
    const model = typeof req.query.model === 'string' && req.query.model ? req.query.model : settings.model;
    try { res.json(await effortChoices(settings, model)); } catch { res.json({ levels: null }); }
}));

/* What the per-job screen shows beside one model of one saved connection:
 * reasoning levels, price (where published) and whether it reads pictures. */
app.get('/api/ai/model-facts', wrap(async (req, res) => {
    const settings = settingsForConnection(Number(req.query.connection) || 0);
    if (!settings) return res.status(404).json(keyed('No such connection'));
    const model = typeof req.query.model === 'string' && req.query.model ? req.query.model : settings.model;
    res.json(await modelFacts(settings, model, { pictures: req.query.pictures === '1' }));
}));

/* Which models each job runs on, in the order they are tried
 * (server/aiJobs.js). PUT replaces one job's list; an empty list gives the
 * job back to the main model. `backups` is the list behind the main model. */
app.get('/api/ai/jobs', (req, res) => {
    res.json({ jobs: AI_JOBS, backups: BACKUPS, maxRoute: MAX_ROUTE, routes: getJobRoutes(), fallbacks: getFallbackNotes() });
});

/* Every job back on the main model and no backups, in one write. */
app.delete('/api/ai/jobs', (req, res) => {
    clearJobRoutes();
    // The word-list jobs are back on the main model: words that waited are asked for again.
    scheduleWordListResume();
    res.json({ routes: getJobRoutes(), fallbacks: getFallbackNotes() });
});

app.put('/api/ai/jobs/:job', (req, res) => {
    try {
        setJobRoute(req.params.job, req.body?.route);
        // A word-list job got other models: words that waited are asked for again.
        if (WORD_LIST_JOBS.includes(req.params.job) || req.params.job === BACKUPS) scheduleWordListResume();
        res.json({ routes: getJobRoutes(), fallbacks: getFallbackNotes() });
    } catch (err) { fail(res, err); }
});

/* "Continue with ChatGPT". The callback is OpenAI's rule, not ours:
 * http://127.0.0.1:<port>/auth/callback on THIS machine, so a browser anywhere
 * else is told so instead of being sent to its own 127.0.0.1. */
app.post('/api/ai/chatgpt/start', wrap(async (req, res) => {
    const origin = req.get('origin') || `${req.protocol}://${req.get('host')}`;
    if (!isLocalBrowser(origin)) return res.status(409).json(apiError('not-local'));
    const { returnPath = '/settings#ai', connectionId = null } = req.body || {};
    if (typeof returnPath !== 'string' || returnPath.length > 200) return res.status(400).json(apiError('returnPath must be a short path'));
    try { res.json(await startSignIn({ appOrigin: origin, returnPath, connectionId: Number(connectionId) || null })); }
    catch (err) { fail(res, err); }
}));

export const routes = app.takeRoutes();
