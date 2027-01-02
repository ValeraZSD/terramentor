// The shared vector plumbing, plus the Vault's own layer: the embedding provider
// call (Ollama /api/embed or an OpenAI-compatible /v1/embeddings), the vec0 table
// lifecycle, the single background chain every embedding job runs on, document
// indexing, and the KNN query used by hybrid search in server/ai.js.
// The provider call, table lifecycle and chain are shared with
// server/nodeEmbeddings.js because they belong to the embedding model. There is
// ONE chain: a local model is usually single-slot, so a second chain would only
// interleave jobs.
// Everything degrades gracefully: without sqlite-vec or a reachable model, docs
// are marked 'unavailable' and semanticSearch returns [] so callers fall back to
// FTS5.

import db, { vecAvailable } from './database.js';
import { getAISettings, NO_MODEL, normalizeOpenAIBaseUrl, nothingConnected, openAIBody, withoutKey } from './ai.js';
import { keyed } from './clientError.js';
import { wireFetch, wireOf } from './aiWire.js';
import * as tasks from './tasks.js';
import { readSetting, writeSetting } from './statements.js';

// The model used when the learner has not chosen one. A functional default, not a
// recommendation: without one the feature does nothing.
// Ollama and any other endpoint: `nomic-embed-text`.
const DEFAULT_EMBEDDING_MODEL = 'nomic-embed-text';
// OpenRouter serves no Ollama name, so the Ollama default would leave the atlas
// undrawn with nothing saying why. This model is cheap, and every one of its
// serving providers accepts zero-data-retention routing; the free entries keep
// requests for training. Re-check the catalogue before changing it: a change
// re-embeds every library that never chose a model.
export const HOSTED_EMBEDDING_DEFAULT = 'qwen/qwen3-embedding-8b';
const EMBED_BATCH = 32;          // chunks per embedding request
const DEFAULT_TOPK = 5;

const setSetting = (key, value) => writeSetting(key, String(value));

const EMBEDDING_PROVIDERS = ['auto', 'ollama', 'openai'];

function isOpenRouter(baseUrl) {
    try {
        const host = new URL(normalizeOpenAIBaseUrl(baseUrl)).hostname.toLowerCase();
        return host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
    } catch { return false; }
}

/** The model for a learner who has not chosen one, by where embeddings run. */
function defaultEmbeddingModel(provider) {
    try {
        const ai = getAISettings();
        const resolved = provider === 'auto' ? ai.provider : provider;
        if (resolved === 'openai' && isOpenRouter(ai.baseUrl)) return HOSTED_EMBEDDING_DEFAULT;
    } catch { /* settings unreadable: the compatibility default */ }
    return DEFAULT_EMBEDDING_MODEL;
}

export function getEmbeddingConfig() {
    const enabledRaw = readSetting('embedding_enabled');
    const providerRaw = readSetting('embedding_provider');
    // Embeddings may run on a different provider than chat; 'auto' follows the
    // chat provider.
    const provider = EMBEDDING_PROVIDERS.includes(providerRaw) ? providerRaw : 'auto';
    // A stored model is the learner's choice and always wins. The default is
    // never written back, so an unchosen library follows the default.
    const chosen = readSetting('embedding_model');
    return {
        // Opt-out: on by default, inert until a model is reachable.
        enabled: enabledRaw === null ? true : enabledRaw === 'true',
        model: chosen || defaultEmbeddingModel(provider),
        modelIsDefault: !chosen,
        provider,
        dim: readSetting('embedding_dim') ? Number(readSetting('embedding_dim')) : null,
        vecAvailable,
    };
}

// vecAvailable + enabled. Callers still handle an empty result (no model).
export function embeddingReady() {
    return vecAvailable && getEmbeddingConfig().enabled;
}

/**
 * Code on the error thrown when embeddings go nowhere; callers read it as "no
 * embeddings available".
 *
 * openAIEmbeddingTarget returns where OpenAI-shaped embeddings may go, as the
 * settings to send them with, or `{ refused }` saying why. Chunks of the
 * learner's own documents go only to an endpoint someone chose. It refuses when
 * no OpenAI-compatible address is stored (getAISettings would still answer
 * api.openai.com), for an Anthropic connection (no embeddings route), and for a
 * ChatGPT sign-in (a plan covers chat only). Requests go through `wireFetch`
 * like a chat call, so they get the same rules (no redirects, bounded bodies, no
 * metadata address).
 */
const NO_EMBEDDINGS = 'NO_EMBEDDINGS';

function openAIEmbeddingTarget(ai) {
    const settings = { ...ai, provider: 'openai' };
    const wire = wireOf(settings);
    if (wire === 'anthropic' || wire === 'chatgpt') {
        return { refused: `this connection (${wire === 'anthropic' ? 'Anthropic' : 'a ChatGPT plan'}) offers no embeddings; choose another embedding provider` };
    }
    if (!process.env.AI_BASE_URL && !readSetting('ai_openai_base_url')) {
        return { refused: 'no embedding endpoint is set up; connect one, or route embeddings to Ollama' };
    }
    return { settings, base: normalizeOpenAIBaseUrl(settings.baseUrl) };
}

/** Nothing chosen gives vectors: every batch would be turned away before it is sent. */
export function embeddingRefused() {
    const ai = getAISettings(), { provider } = getEmbeddingConfig();
    return (provider === 'auto' ? ai.provider : provider) === 'openai'
        ? !!openAIEmbeddingTarget(ai).refused
        : provider === 'auto' && nothingConnected(ai);
}

// Embed strings → number[][]. Throws on any failure so callers can tell "no
// embeddings available" from "zero results".
export async function embedBatch(texts) {
    const ai = getAISettings();
    const cfg = getEmbeddingConfig();
    const model = cfg.model;
    // Both endpoint URLs are stored settings regardless of which chat provider
    // is active, so a forced embedding provider always has a target to hit.
    const provider = cfg.provider === 'auto' ? ai.provider : cfg.provider;

    if (provider === 'openai') {
        const target = openAIEmbeddingTarget(ai);
        if (target.refused) throw Object.assign(new Error(`embeddings: ${target.refused}`), { code: NO_EMBEDDINGS });
        const base = target.base;
        const res = await wireFetch(target.settings)(`${base}/embeddings`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(ai.apiKey ? { Authorization: `Bearer ${ai.apiKey}` } : {}),
            },
            // The payload is the learner's documents, so this path needs the
            // endpoint's privacy fields as a chat turn does. The Ollama branch
            // is local and takes none.
            body: openAIBody({ model, input: texts }),
            signal: AbortSignal.timeout(60000),
        });
        if (!res.ok) {
            const body = withoutKey(await res.text().catch(() => ''), ai);
            throw new Error(`embeddings ${res.status}${body ? `: ${body.slice(0, 200)}` : ''}`);
        }
        const json = await res.json();
        const data = Array.isArray(json?.data) ? json.data : [];
        if (data.length !== texts.length) throw new Error(`embeddings returned ${data.length} vectors for ${texts.length} inputs`);
        // The spec orders `data` by its `index` field, not by position; sort
        // explicitly so no vector is filed under the wrong chunk.
        const ordered = data.every(d => Number.isInteger(d?.index))
            ? [...data].sort((a, b) => a.index - b.index)
            : data;
        noteEmbeddingWorks();
        return ordered.map(d => d.embedding);
    }

    // Following a chat model nobody connected sends nothing to the default
    // Ollama address; an explicit "Ollama" choice for embeddings is sent.
    if (cfg.provider === 'auto' && nothingConnected(ai)) {
        throw Object.assign(new Error('no AI model is connected'), { code: NO_EMBEDDINGS, noModel: true });
    }

    // Ollama: /api/embed takes a batch and returns { embeddings: number[][] }.
    const res = await wireFetch({ ...ai, provider: 'ollama' })(`${ai.ollamaUrl.replace(/\/+$/, '')}/api/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, input: texts }),
        signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`ollama embed ${res.status}${body ? `: ${body.slice(0, 200)}` : ''}`);
    }
    const json = await res.json();
    const embeddings = json?.embeddings;
    if (!Array.isArray(embeddings) || embeddings.length !== texts.length) {
        throw new Error(`ollama embed returned an unexpected shape`);
    }
    noteEmbeddingWorks();
    return embeddings;
}

export function toBlob(vec) {
    return Buffer.from(new Float32Array(vec).buffer);
}

// Every vec0 table, with the state to reset when its vectors are dropped.
// `embedding_dim` is one global setting, so a model swap invalidates ALL of
// them.
const VEC_TABLES = {
    vec_chunks: () => {
        db.prepare(`UPDATE documents SET embedding_status = NULL WHERE embedding_status IS NOT NULL`).run();
        // The reset can come from a topic sweep, where nothing re-queues the
        // documents.
        healWanted = true;
        enqueueVectorJob(() => healDocuments());
    },
    vec_nodes: () => db.prepare(`DELETE FROM node_embeddings`).run(),
};

export function vecTableExists(table = 'vec_chunks') {
    return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table);
}

// Ensure `table` exists with this dimension. If the stored dimension or the
// model (`embedding_space`) differs, every stored vector is meaningless: drop
// them all, reset the index state, recreate. A same-size swap is still a
// different space. A library with no recorded space adopts the current model
// without a rebuild. Returns false if vectors can't be stored.
export function ensureVecTable(dim, table = 'vec_chunks') {
    if (!vecAvailable) return false;
    const storedDim = readSetting('embedding_dim') ? Number(readSetting('embedding_dim')) : null;
    const space = embeddingSpace();
    const storedSpace = readSetting('embedding_space');
    const spaceChanged = storedSpace !== null && storedSpace !== space;
    if (storedDim === dim && !spaceChanged && vecTableExists(table)) {
        if (storedSpace === null) setSetting('embedding_space', space);
        return true;
    }

    if ((storedDim !== null && storedDim !== dim) || spaceChanged) {
        for (const [name, resetState] of Object.entries(VEC_TABLES)) {
            if (!vecTableExists(name)) continue;
            db.exec(`DROP TABLE IF EXISTS ${name}`);
            try { resetState(); } catch (_) { /* sidecar table not created yet */ }
        }
    }
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS ${table} USING vec0(embedding float[${dim}])`);
    setSetting('embedding_dim', dim);
    setSetting('embedding_space', space);
    return true;
}

/**
 * Which model's space a vector written NOW would be in: the provider that will
 * serve the embedding (with `auto` resolved to the chat provider) and the model.
 */
export function embeddingSpace() {
    const cfg = getEmbeddingConfig();
    const provider = cfg.provider === 'auto' ? getAISettings().provider : cfg.provider;
    return `${provider}:${cfg.model}`;
}

/** The stored vectors were written by another model than the one a query would use. */
export function storedSpaceIsStale() {
    const stored = readSetting('embedding_space');
    return stored !== null && stored !== embeddingSpace();
}

// Indexing has its own serial chain: routing embed jobs through the shared
// tutor queue (one task at a time) would freeze chat behind a big upload. It is
// mirrored into the TaskDock (registerExternal) for visibility only.
let indexChain = Promise.resolve();

// The one chain, shared with server/nodeEmbeddings.js. Fire-and-forget: a job
// that throws is swallowed so it can never poison the tail of the chain.
export function enqueueVectorJob(job) {
    indexChain = indexChain.then(job).catch(() => { });
    return indexChain;
}

function markDoc(documentId, status) {
    db.prepare('UPDATE documents SET embedding_status = ? WHERE id = ?').run(status, documentId);
}

// Failures that mean "no model available" (so the whole feature is just
// degraded, not broken) vs. a genuine error worth surfacing.
export function isUnavailable(err) {
    // A final refusal (aiJobs.js fallsOver) is no model for now, not a broken
    // document: the document waits to be healed.
    if (err?.final === true) return true;
    const m = String(err?.message || '').toLowerCase();
    // The NAME first: a cancellation's message cannot be trusted (ai.js throws its
    // own 'Request was cancelled', the vision path 'Cancelled'), and an abort says
    // nothing about the request. AbortSignal.timeout() reports TimeoutError.
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') return true;
    // A connection with no embeddings route (Anthropic, a ChatGPT plan, or no
    // endpoint at all) is refused before any request: no model, not a fault.
    if (err?.code === NO_EMBEDDINGS) return true;
    return m.includes('no router') || m.includes('not found') || m.includes('404')
        || m.includes('econnrefused') || m.includes('fetch failed')
        || m.includes('timeout') || m.includes('timed out')
        || m.includes('aborted') || m.includes('cancelled') || m.includes('canceled')
        // The server answered that it died (Ollama and llama-swap report a
        // crashed llama-server this way): stop and retry later instead of
        // failing item by item.
        || m.includes('process has terminated') || m.includes('startup failed')
        || m.includes('exit status')
        // Momentarily out of capacity is "not now" (a busy single-slot server,
        // a rate limit). Callers tell a transient refusal from a dead endpoint
        // by counting CONSECUTIVE failures.
        || m.includes('econnreset') || m.includes('socket hang up')
        || m.includes('429') || m.includes('502') || m.includes('503');
}

let liveDocumentStmt = null;
const isLiveDocument = (id) =>
    !!(liveDocumentStmt ??= db.prepare('SELECT 1 FROM live_documents documents WHERE id = ?')).get(id);

async function runIndex(documentId) {
    if (!vecAvailable) { markDoc(documentId, 'unavailable'); return; }
    // Left for the first call that works once the switch is back on.
    if (!getEmbeddingConfig().enabled) { markDoc(documentId, 'pending'); healWanted = true; return; }
    // A file of a deleted course or topic is sent nowhere: it waits, pending,
    // and its Restore queues it again (routes/deleted.js).
    // Not a failure, so a heal's try is handed back.
    if (!isLiveDocument(documentId)) { markDoc(documentId, 'pending'); healAttempts.delete(documentId); return; }

    const chunks = db.prepare('SELECT id, content FROM document_chunks WHERE document_id = ? ORDER BY chunk_index').all(documentId);
    if (chunks.length === 0) { markDoc(documentId, 'indexed'); return; }

    markDoc(documentId, 'pending');
    const doc = db.prepare('SELECT title, project_id, node_id FROM documents /* with deleted */ WHERE id = ?').get(documentId);
    const label = (doc?.title || 'document').slice(0, 40);
    // App-initiated; the ids let the record go back to where the document was
    // added.
    const indexOrigin = { surface: 'app', job: 'index_document', projectId: doc?.project_id, nodeId: doc?.node_id };
    const handle = tasks.registerExternal({
        kind: 'embed', label: `Indexing "${label}"`, cancel: () => { },
        labelKey: 'Indexing “{{title}}”', labelParams: { title: label },
        origin: indexOrigin,
    });

    // Deleted while a batch was out: nothing more is written, and its Restore
    // indexes the file again. Not a failure, so its Restore's heal must not
    // find the tries used up.
    const stopIfDeleted = () => {
        if (isLiveDocument(documentId)) return false;
        markDoc(documentId, 'pending');
        healAttempts.delete(documentId);
        handle.cancelled();
        return true;
    };
    try {
        let done = 0;
        for (let i = 0; i < chunks.length; i += EMBED_BATCH) {
            if (i > 0 && stopIfDeleted()) return;
            const batch = chunks.slice(i, i + EMBED_BATCH);
            const vectors = await embedBatch(batch.map(c => c.content));
            if (stopIfDeleted()) return;
            const dim = vectors[0]?.length;
            if (!dim) throw new Error('embedding model returned empty vectors');
            if (!ensureVecTable(dim)) throw new Error('vector storage unavailable');

            const del = db.prepare('DELETE FROM vec_chunks WHERE rowid = ?');
            const ins = db.prepare('INSERT INTO vec_chunks (rowid, embedding) VALUES (?, ?)');
            db.transaction(() => {
                batch.forEach((c, j) => {
                    del.run(c.id);                    // idempotent re-index
                    // vec0 rejects a plain JS number as a rowid PK — it must be
                    // a BigInt (chunk ids come back from SELECT as numbers).
                    ins.run(BigInt(c.id), toBlob(vectors[j]));
                });
            })();
            done += batch.length;
            handle.update({ progress: Math.round((done / chunks.length) * 100), percent: Math.round((done / chunks.length) * 100) });
        }
        markDoc(documentId, 'indexed');
        healAttempts.delete(documentId);
        handle.finish();
    } catch (err) {
        if (stopIfDeleted()) return;
        const status = isUnavailable(err) ? 'unavailable' : 'error';
        markDoc(documentId, status);
        if (status === 'unavailable') {
            healWanted = true;
            console.warn(`[VEC] indexing doc ${documentId} skipped — no embedding model: ${err.message}`);
            handle.withdraw();
        }
        else { console.error(`[VEC] indexing doc ${documentId} failed: ${err.message}`); handle.fail(err.message, err); }
    }
}

// Documents on the chain right now, by id → how many runs are queued for it.
const onChain = new Map();

// Fire-and-forget: enqueue a document for background embedding. Safe to call
// even when vec/embeddings are off (it just records the 'unavailable' state).
export function indexDocument(documentId) {
    if (!documentId) return;
    onChain.set(documentId, (onChain.get(documentId) || 0) + 1);
    enqueueVectorJob(async () => {
        try { await runIndex(documentId); }
        finally {
            const left = (onChain.get(documentId) || 1) - 1;
            if (left > 0) onChain.set(documentId, left); else onChain.delete(documentId);
        }
    });
}

// A document indexed while no model answered is 'unavailable', and one a restart
// cut short stays 'pending'. The first embedding call that SUCCEEDS queues them:
// no timer, since a call that already went out is the evidence a model is back.
// 'error' is left alone: the model answered with a fault and the same request
// would fail the same way.

// Is there anything to heal? True at start, since the last run may have left
// documents behind; set again whenever a document misses its model.
let healWanted = true;
// Caps retries: a model that answers other calls but keeps refusing one
// document would be asked about it after every success. Reset by a successful
// index, "Re-index all" and a restart.
const MAX_HEAL_ATTEMPTS = 3;
const healAttempts = new Map();

function noteEmbeddingWorks() {
    if (!healWanted) return;
    try { healDocuments(); } catch { /* never let healing break the call that succeeded */ }
}

export function healDocuments() {
    if (!embeddingReady()) return { queued: 0 };
    healWanted = false;
    const ids = db.prepare(
        `SELECT id FROM live_documents documents WHERE status = 'ready'
           AND (embedding_status IS NULL OR embedding_status IN ('unavailable', 'pending'))`
    ).all().map(r => r.id)
        .filter(id => !onChain.has(id) && (healAttempts.get(id) || 0) < MAX_HEAL_ATTEMPTS);
    for (const id of ids) {
        healAttempts.set(id, (healAttempts.get(id) || 0) + 1);
        indexDocument(id);
    }
    return { queued: ids.length };
}

// Delete the vectors for a set of chunk ids (used when a document is removed —
// vec_chunks is not a real FK so the cascade can't reach it).
export function removeChunkVectors(chunkIds) {
    if (!vecAvailable || !vecTableExists() || !chunkIds?.length) return;
    const del = db.prepare('DELETE FROM vec_chunks WHERE rowid = ?');
    db.transaction(() => { chunkIds.forEach(id => del.run(id)); })();
}

// KNN over the vault, scoped to a node and/or project. Returns chunk rows with
// a `distance` (smaller = closer), or [] whenever semantic search can't run, so
// the caller falls back to keyword search.
//
// `projectWide` widens a project scope to every document the course holds:
// those filed on the project and those filed on any of its topics (a node_id
// and a NULL project_id).
export async function semanticSearch(query, { nodeId = null, projectId = null, projectWide = false } = {}, limit = DEFAULT_TOPK) {
    if (!embeddingReady() || !vecTableExists() || !query?.trim()) return [];
    // A query from one model measured against another model's vectors ranks
    // noise; keyword search is the honest answer until the re-index lands.
    if (storedSpaceIsStale()) return [];
    let qvec;
    try {
        [qvec] = await embedBatch([query]);
    } catch (err) {
        if (!isUnavailable(err)) console.error('[VEC] query embedding failed:', err.message);
        return [];
    }
    if (!qvec?.length) return [];

    // Over-fetch, then filter by scope in SQL (vec0 metadata filtering is
    // avoided for portability — vault sizes are small, so this is cheap).
    const overfetch = Math.min(Math.max(limit * 8, 40), 200);
    let hits;
    try {
        hits = db.prepare(
            `SELECT rowid AS chunk_id, distance FROM vec_chunks
             WHERE embedding MATCH ? ORDER BY distance LIMIT ?`
        ).all(toBlob(qvec), overfetch);
    } catch (err) {
        console.error('[VEC] KNN query failed:', err.message);
        return [];
    }
    if (hits.length === 0) return [];

    const distById = new Map(hits.map(h => [h.chunk_id, h.distance]));
    const placeholders = hits.map(() => '?').join(',');

    let scope = '';
    const scopeParams = [];
    if (projectWide && projectId) {
        scope = ' AND (d.project_id = ? OR d.node_id IN (SELECT id FROM live_nodes nodes WHERE project_id = ?))';
        scopeParams.push(projectId, projectId);
    }
    else if (nodeId && projectId) { scope = ' AND (d.node_id = ? OR d.project_id = ?)'; scopeParams.push(nodeId, projectId); }
    else if (nodeId) { scope = ' AND d.node_id = ?'; scopeParams.push(nodeId); }
    else if (projectId) { scope = ' AND d.project_id = ?'; scopeParams.push(projectId); }

    const rows = db.prepare(
        `SELECT dc.id AS chunk_id, dc.content, dc.chunk_index, dc.document_id, d.title AS doc_title
         FROM document_chunks dc JOIN live_documents d ON d.id = dc.document_id
         WHERE dc.id IN (${placeholders})${scope}`
    ).all(...hits.map(h => h.chunk_id), ...scopeParams);

    return rows
        .map(r => ({ ...r, distance: distById.get(r.chunk_id) ?? Infinity }))
        .sort((a, b) => a.distance - b.distance)
        .slice(0, limit);
}

// Probe whether an embedding model answers (settings UI). Cached briefly.
let probeCache = { at: 0, result: null };
export async function probeEmbedding({ force = false } = {}) {
    const now = Date.now();
    if (!force && probeCache.result && now - probeCache.at < 15000) return probeCache.result;
    if (!vecAvailable) {
        return (probeCache = { at: now, result: { ok: false, reason: 'sqlite-vec extension not loaded', dim: null } }).result;
    }
    try {
        const [v] = await embedBatch(['semantic search probe']);
        const dim = v?.length || null;
        return (probeCache = { at: now, result: { ok: !!dim, dim, model: getEmbeddingConfig().model } }).result;
    } catch (err) {
        // Nothing connected: the app's one sentence for it, keyed, and no model name.
        // Not cached: connecting a model does not reset the cache, and this
        // answer costs no request.
        if (err?.noModel) return { ok: false, noModel: true, reason: NO_MODEL, ...keyed(NO_MODEL), model: null, dim: null };
        // Nor is a missing yes (modelPermission.js): it may be given the next moment.
        if (err?.modelPermission) return { ok: false, reason: err.message, model: getEmbeddingConfig().model, dim: null };
        return (probeCache = { at: now, result: { ok: false, reason: err.message, model: getEmbeddingConfig().model, dim: null } }).result;
    }
}

/**
 * The embedding models a catalogue lists, read off either shape an
 * OpenAI-compatible endpoint publishes: a dedicated embeddings list (every
 * entry is one), or the general model list where an entry SAYS it outputs
 * embeddings (`architecture.output_modalities`). An entry that says nothing is
 * left out — a chat model offered as an embedding model is the failure this
 * list exists to prevent. Pure, for the gate.
 */
export function embeddingModelIds(json, { dedicated = false } = {}) {
    const list = Array.isArray(json?.data) ? json.data : [];
    const seen = new Set();
    const out = [];
    for (const m of list) {
        const id = typeof m?.id === 'string' ? m.id.trim() : '';
        if (!id || seen.has(id)) continue;
        const outputs = m?.architecture?.output_modalities;
        if (!dedicated && !(Array.isArray(outputs) && outputs.includes('embeddings'))) continue;
        seen.add(id);
        out.push(id);
    }
    return out;
}

/**
 * What the embedding picker offers: the models the endpoint that serves
 * EMBEDDINGS says can embed. The chat provider's list would hold chat models
 * and no embedding model. It asks only the configured endpoint, so it adds no
 * host to SECURITY.md's inventory. `available: false` is an answer: an endpoint
 * that publishes neither shape leaves the picker on the general list.
 */
export async function listEmbeddingModels() {
    const ai = getAISettings();
    const cfg = getEmbeddingConfig();
    const provider = cfg.provider === 'auto' ? ai.provider : cfg.provider;
    if (provider !== 'openai') return { provider, available: false, models: [] };
    const target = openAIEmbeddingTarget(ai);
    if (target.refused) return { provider, available: false, models: [] };
    const { base } = target;
    const send = wireFetch(target.settings);
    const headers = ai.apiKey ? { Authorization: `Bearer ${ai.apiKey}` } : {};
    const read = async (path) => {
        try {
            const res = await send(`${base}${path}`, { headers, signal: AbortSignal.timeout(10000) });
            return res.ok ? await res.json() : null;
        } catch { return null; }
    };
    let models = embeddingModelIds(await read('/embeddings/models'), { dedicated: true });
    if (!models.length) models = embeddingModelIds(await read('/models?output_modalities=embeddings'));
    return { provider, available: models.length > 0, models };
}

export function embeddingStats() {
    const byStatus = db.prepare(
        `SELECT COALESCE(embedding_status, 'pending') AS s, COUNT(*) AS c
         FROM live_documents documents WHERE status = 'ready' GROUP BY s`
    ).all();
    const counts = Object.fromEntries(byStatus.map(r => [r.s, r.c]));
    let vectors = 0;
    try { vectors = db.prepare('SELECT COUNT(*) AS c FROM vec_chunks').get()?.c || 0; } catch (_) { }
    return {
        indexed: counts.indexed || 0,
        pending: (counts.pending || 0),
        unavailable: counts.unavailable || 0,
        error: counts.error || 0,
        total: Object.values(counts).reduce((a, b) => a + b, 0),
        vectors,
    };
}

export function setEmbeddingSettings({ enabled, model, provider }) {
    if (typeof enabled === 'boolean') setSetting('embedding_enabled', enabled ? 'true' : 'false');
    if (typeof model === 'string' && model.trim()) setSetting('embedding_model', model.trim());
    if (typeof provider === 'string' && EMBEDDING_PROVIDERS.includes(provider)) setSetting('embedding_provider', provider);
    probeCache = { at: 0, result: null };
    // A new model makes every stored document vector unusable (see
    // ensureVecTable), so documents are re-queued now.
    if (storedSpaceIsStale() && getEmbeddingConfig().enabled) {
        const indexed = db.prepare(`SELECT COUNT(*) AS c FROM documents /* with deleted */ WHERE status = 'ready' AND embedding_status = 'indexed'`).get().c;
        if (indexed > 0) return { reindexQueued: reindexAll().queued };
    }
    return {};
}

// Re-embed every ready document. Clears index state so the badges reflect the
// fresh run. A file of a deleted course or topic is cleared but not sent: its
// Restore heals it.
export function reindexAll() {
    healAttempts.clear();
    const docs = db.prepare(`SELECT id FROM live_documents documents WHERE status = 'ready'`).all();
    db.prepare(`UPDATE documents SET embedding_status = NULL WHERE status = 'ready'`).run();
    docs.forEach(d => indexDocument(d.id));
    return { queued: docs.length };
}
