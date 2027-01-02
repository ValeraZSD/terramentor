// server/nodeEmbeddings.js — semantic identity for TOPICS: one vector per topic node,
// so the engine can ask which other topics, in any project, mean roughly the same
// thing (mastery transfer, the atlas, semantic topic search). server/embeddings.js
// embeds document chunks; this embeds the curriculum.
//
//  1. The embedded text is title + immediate parent + Overview, curriculum numbering
//     stripped, and NOT the project name: the name differs between curricula teaching
//     the same thing and would push such pairs apart. Notes are excluded (see the
//     leaf/notes convention in docs/ARCHITECTURE.md).
//  2. Vectors are unit-normalised on write and on query. vec0 defaults to L2, which
//     for unit vectors converts exactly to cosine (cos = 1 - d²/2). This is
//     independent of the sqlite-vec build and gives a bounded 0..1 score.
//  3. Freshness is reconciled, not hooked: nodes are written from many places.
//     `node_embeddings` stores a hash of the embedded text and the model, and
//     `syncNodeEmbeddings` re-embeds only the drift. With no change it is one cheap
//     query.
//
// Like every vector feature it degrades to nothing: with no sqlite-vec, no model, or
// the feature off, `similarNodes` returns [] and consumers must treat neighbours as
// an enhancement.

import { createHash } from 'node:crypto';
import db, { vecAvailable } from './database.js';
import {
    embedBatch,
    toBlob,
    ensureVecTable,
    vecTableExists,
    isUnavailable,
    embeddingReady,
    enqueueVectorJob,
    getEmbeddingConfig,
    storedSpaceIsStale,
} from './embeddings.js';
import * as tasks from './tasks.js';
import { estimateProven } from './mastery.js';
import { cleanRegionLabel } from './curriculumLabel.js';
import { TOPIC_NODE } from './nodeRole.js';
import { publicBody } from './clientError.js';

const NODE_BATCH = 32;      // topics per embedding request
const OVERVIEW_CHARS = 1200; // an Overview is a blurb; more is noise in one vector
const DEFAULT_TOPK = 8;
// Below this cosine similarity two topics are not "the same thing" by any
// reading — consumers may raise the bar, none should lower it.
export const MIN_SIMILARITY = 0.5;

// Every pair of topic vectors sits near the same floor, because the model puts
// its outputs in one narrow cone. Subtracting the library's MEAN vector before
// comparing removes the shared direction: it drops coarse section-title pairs
// and adds the specific twins transfer exists for. Only applied once the
// library holds enough topics for a mean to be a baseline.
export const MIN_CENTRE_TOPICS = 200;
// Raw-cosine floor for the candidate fetch when re-scoring centred: wide
// enough that a twin the raw score ranks at 0.7 is still in the pool.
const CENTRE_RAW_FLOOR = 0.6;
const MEAN_TTL_MS = 10 * 60 * 1000;
let meanCache = null; // { vec: Float64Array, count, at }

/** A vec0 blob copied into an aligned Float32Array (see atlas.js on alignment). */
function blobToArray(blob) {
    if (!blob) return null;
    if (Array.isArray(blob)) return Float32Array.from(blob);
    const copy = new Uint8Array(blob.length);
    copy.set(blob);
    return new Float32Array(copy.buffer);
}

/** The library mean over every stored topic vector (cached; dropped on every sync). */
export function topicMean() {
    if (meanCache && Date.now() - meanCache.at < MEAN_TTL_MS) return meanCache;
    let count = 0, vec = null;
    try {
        if (vecTableExists('vec_nodes')) {
            for (const row of db.prepare('SELECT embedding FROM vec_nodes').iterate()) {
                const v = blobToArray(row.embedding);
                if (!v) continue;
                if (!vec) vec = new Float64Array(v.length);
                if (v.length !== vec.length) continue;
                for (let j = 0; j < v.length; j++) vec[j] += v[j];
                count++;
            }
        }
    } catch (_) { vec = null; count = 0; }
    if (vec && count) for (let j = 0; j < vec.length; j++) vec[j] /= count;
    meanCache = { vec, count, at: Date.now() };
    return meanCache;
}

/** Cosine of (a − mean) and (b − mean). Pure; exported for the gate suite. */
export function centredCosine(a, b, mean) {
    let dot = 0, na = 0, nb = 0;
    for (let j = 0; j < mean.length; j++) {
        const x = a[j] - mean[j], y = b[j] - mean[j];
        dot += x * y; na += x * x; nb += y * y;
    }
    const denom = Math.sqrt(na) * Math.sqrt(nb);
    return denom > 0 ? Math.max(-1, Math.min(1, dot / denom)) : 0;
}

/**
 * The text that BECOMES a topic's position in the space; the atlas and every
 * transfer twin are downstream of it.
 *
 * Title + immediate parent + Overview, numbering stripped from both titles, no
 * project name. Numbering ("Module 9.5:", "3.3.3:") is shared by every topic of
 * one course and nothing outside it, so it pulls same-course topics together and
 * pushes apart the cross-course twins.
 *
 * Left out on purpose: a deeper ancestor chain (more course scaffolding), and a
 * fallback to Material or children's titles when the Overview is missing (such a
 * topic usually has neither, and it would cost a whole-library re-embed on every
 * node write).
 */
export function nodeEmbedText({ title, description, parent_title }) {
    const clean = (t) => cleanRegionLabel(String(t || '').trim());
    const parent = clean(parent_title);
    const head = parent ? `${parent} › ${clean(title)}` : clean(title);
    const overview = String(description || '').trim().slice(0, OVERVIEW_CHARS);
    return overview ? `${head}
${overview}` : head;
}

// The model is part of a vector's identity: two models can share a dimension
// while their spaces are unrelated.
function hashOf(text, model) {
    return createHash('sha256').update(`${model}\0${text}`).digest('hex');
}

function normalize(vec) {
    let sum = 0;
    for (const v of vec) sum += v * v;
    const norm = Math.sqrt(sum);
    if (!norm || !Number.isFinite(norm)) return null;
    return vec.map(v => v / norm);
}

// Exact for unit vectors (vec0 stores L2). Clamped: float32 round-tripping can
// push an identical pair outside [0, 1].
function distanceToSimilarity(distance) {
    const sim = 1 - (distance * distance) / 2;
    return Math.max(0, Math.min(1, sim));
}

// Notes are content, not topics, and neither is a slice the Anki importer cut
// out of a deck's card order ("Stage 7" embeds to a meaningless vector). The
// WHERE clause keeps them out.
const CANDIDATES_SQL = `
    SELECT n.id, n.title, n.description, n.project_id,
           p.title AS parent_title,
           ne.text_hash AS stored_hash
    FROM live_nodes n
    LEFT JOIN live_nodes p ON p.id = n.parent_id
    LEFT JOIN node_embeddings ne ON ne.node_id = n.id
    WHERE n.is_note = 0 AND ${TOPIC_NODE}
`;

/** The rows a vector may belong to, as a subquery for the stale sweep. */
const EMBEDDABLE_IDS = `SELECT n.id FROM live_nodes n WHERE n.is_note = 0 AND ${TOPIC_NODE}`;

// Topics whose stored vector is missing or stale. Makes no model calls.
export function pendingNodes({ force = false } = {}) {
    const model = getEmbeddingConfig().model;
    return db.prepare(CANDIDATES_SQL).all()
        .map(row => ({ ...row, hash: hashOf(nodeEmbedText(row), model) }))
        .filter(row => force || row.stored_hash !== row.hash);
}

// Vectors for things that are no longer topics: a deleted node, or a topic converted into
// a note.
//
// Swept separately. `node_embeddings` has a FK that cascades on delete, so a sweep driven
// by it cannot see a deleted node; `vec_nodes` (no FK) is swept against `nodes` directly.
function dropStaleRows() {
    let removed = 0;
    if (vecTableExists('vec_nodes')) {
        try {
            removed += db.prepare(
                `DELETE FROM vec_nodes WHERE rowid NOT IN (${EMBEDDABLE_IDS})`
            ).run().changes;
        } catch (_) { /* vec unavailable */ }
    }
    // Note-conversion leaves the bookkeeping row behind (the node still exists),
    // and it would otherwise claim a vector that is no longer there.
    db.prepare(
        `DELETE FROM node_embeddings WHERE node_id NOT IN (${EMBEDDABLE_IDS})`
    ).run();
    return removed;
}

const UPSERT_ROW = `
    INSERT INTO node_embeddings (node_id, text_hash, model, status, updated_at)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(node_id) DO UPDATE SET
        text_hash = excluded.text_hash,
        model = excluded.model,
        status = excluded.status,
        updated_at = CURRENT_TIMESTAMP`;
const upsertRow = () => db.prepare(UPSERT_ROW);

// A failed batch still records a row so Settings can report it, with an EMPTY
// hash no real text produces, so the next reconcile picks the topic up again. One
// that failed the same way before is left as it is: the atlas reads a newer date as
// a change, and would be built again after every try.
function markFailed(nodes, status, model) {
    const stmt = db.prepare(`${UPSERT_ROW}
        WHERE text_hash != excluded.text_hash OR status IS NOT excluded.status OR model IS NOT excluded.model`);
    db.transaction(() => { for (const n of nodes) stmt.run(n.id, '', model, status); })();
}

// `only`: one course, for a page that asks by itself, again and again, while it is written. The
// task list hears nothing of it, or a model that is away would be a new task at every try; and
// a text of another course that the model cannot take is not this one's trouble.
/** @param {{ force?: boolean, only?: number | null }} [opts] */
async function runSync({ force = false, only = null } = {}) {
    if (!vecAvailable || !embeddingReady()) return { skipped: 'unavailable', embedded: 0, removed: 0 };

    // Its first batch would drop every vector of the space before: then all of them are due, after its own.
    const whole = only !== null && storedSpaceIsStale();
    const removed = dropStaleRows();
    const due = pendingNodes({ force: force || whole }), its = due.filter(n => n.project_id === only);
    const pending = only === null ? due : whole ? [...its, ...due.filter(n => n.project_id !== only)] : its;
    if (pending.length === 0) return { embedded: 0, removed, pending: 0 };

    const model = getEmbeddingConfig().model;
    const register = () => tasks.registerExternal({
        kind: 'embed',
        label: `Mapping ${pending.length} topic${pending.length === 1 ? '' : 's'}`,
        labelKey: 'Mapping {{count}} topics',
        labelParams: { count: pending.length },
        origin: { surface: 'app', job: 'index_topics' },
        cancel: () => { },
    });
    let handle = only === null ? register() : null;

    let embedded = 0;
    try {
        while (embedded < pending.length) {
            // No text of another course in a batch of its own.
            const end = embedded < its.length ? Math.min(its.length, embedded + NODE_BATCH) : embedded + NODE_BATCH;
            const batch = pending.slice(embedded, end);
            const vectors = await embedBatch(batch.map(n => nodeEmbedText(n)));
            const dim = vectors[0]?.length;
            if (!dim) throw new Error('embedding model returned empty vectors');
            if (!ensureVecTable(dim, 'vec_nodes')) throw new Error('vector storage unavailable');

            const del = db.prepare('DELETE FROM vec_nodes WHERE rowid = ?');
            const ins = db.prepare('INSERT INTO vec_nodes (rowid, embedding) VALUES (?, ?)');
            const row = upsertRow(), bad = [];
            db.transaction(() => {
                batch.forEach((n, j) => {
                    const unit = normalize(vectors[j]);
                    if (!unit) { bad.push(n); return; }
                    del.run(n.id);              // idempotent re-index
                    // vec0 rejects a plain JS number as a rowid PK — BigInt only.
                    ins.run(BigInt(n.id), toBlob(unit));
                    row.run(n.id, n.hash, model, 'indexed');
                });
                if (bad.length) markFailed(bad, 'error', model);
            })();
            embedded += batch.length;
            // The model answers, so the long rest is said once.
            if (whole && embedded < pending.length) handle ??= register();
            const percent = Math.round((embedded / pending.length) * 100);
            handle?.update({ progress: percent, percent });
        }
        handle?.finish();
        return { embedded, removed, pending: pending.length };
    } catch (err) {
        const status = isUnavailable(err) ? 'unavailable' : 'error';
        // While nothing has been stored the other courses still have their vectors.
        markFailed(whole && !embedded ? its : pending.slice(embedded), status, model);
        if (status === 'unavailable') {
            console.warn(`[VEC] topic mapping paused — no embedding model: ${err.message}`);
            handle?.withdraw();
        } else {
            console.error(`[VEC] topic mapping failed: ${err.message}`);
            handle?.fail(err.message, err);
        }
        return { embedded, removed, ...publicBody(err), status };
    }
}

// Debounced so a burst of writes (AI creation, import, drag-reorder) collapses
// into one sweep.
const SYNC_DEBOUNCE_MS = 5000;
// A pure debounce starves under steady writes, so a sweep waiting this long runs
// anyway.
const SYNC_MAX_WAIT_MS = 60_000;
let syncTimer = null;
let syncRequestedAt = 0;

export function scheduleNodeSync({ delay = SYNC_DEBOUNCE_MS, force = false } = {}) {
    meanCache = null;   // the baseline moves with the library
    if (!vecAvailable) return;
    const now = Date.now();
    if (!syncTimer) syncRequestedAt = now;
    else if (now - syncRequestedAt >= SYNC_MAX_WAIT_MS) return;  // already overdue; let it fire
    else clearTimeout(syncTimer);

    const wait = Math.min(delay, Math.max(0, syncRequestedAt + SYNC_MAX_WAIT_MS - now));
    syncTimer = setTimeout(() => {
        syncTimer = null;
        enqueueVectorJob(() => runSync({ force }));
    }, wait);
    syncTimer.unref?.();   // never hold the process open for a background sweep
}

// Force a full re-embed (Settings → re-index, or after switching model).
export function reindexAllNodes() {
    const total = db.prepare(`SELECT COUNT(*) AS c FROM (${EMBEDDABLE_IDS})`).get()?.c || 0;
    db.prepare('DELETE FROM node_embeddings').run();
    enqueueVectorJob(() => runSync({ force: true }));
    return { queued: total };
}

// Awaitable variant — used by tools and tests that need the sweep to finish.
export function syncNodeEmbeddings(opts = {}) {
    return enqueueVectorJob(() => runSync(opts));
}

/** Is the topic space usable at all right now? */
export function topicSpaceReady() {
    return embeddingReady() && vecTableExists('vec_nodes');
}

/**
 * Is this specific topic mapped? An empty neighbour list means "nothing
 * similar" only for a node WITH a vector; otherwise it means "cannot see".
 */
export function hasNodeVector(nodeId) {
    if (!vecTableExists('vec_nodes')) return false;
    try { return !!db.prepare('SELECT 1 FROM vec_nodes WHERE rowid = ?').get(nodeId); } catch (_) { return false; }
}

function readVector(nodeId) {
    if (!vecTableExists('vec_nodes')) return null;
    let raw;
    try {
        raw = db.prepare('SELECT embedding FROM vec_nodes WHERE rowid = ?').get(nodeId)?.embedding;
    } catch (_) { return null; }
    if (!raw) return null;
    // sqlite-vec returns the raw float32 blob; tolerate a JSON-text build too.
    if (Buffer.isBuffer(raw)) return raw;
    if (typeof raw === 'string') {
        try { const arr = JSON.parse(raw); return Array.isArray(arr) ? toBlob(arr) : null; } catch (_) { return null; }
    }
    return null;
}

// Shared tail of both lookups: KNN, then hydrate with everything a consumer
// (transfer, atlas, the assistant) needs to decide what to do about a hit.
function knn(queryBlob, { limit, minSimilarity, excludeNodeId, projectId, excludeProjectId, masteredOnly, threshold }) {
    // vec0 has no metadata filtering here (kept portable, as vec_chunks), so
    // over-fetch and filter in SQL.
    const overfetch = Math.min(Math.max(limit * 8, 40), 400);
    let hits;
    try {
        hits = db.prepare(
            `SELECT rowid AS node_id, distance FROM vec_nodes
             WHERE embedding MATCH ? ORDER BY distance LIMIT ?`
        ).all(queryBlob, overfetch);
    } catch (err) {
        console.error('[VEC] topic KNN failed:', err.message);
        return [];
    }
    if (hits.length === 0) return [];

    const distById = new Map(hits.map(h => [h.node_id, h.distance]));
    const ids = hits.map(h => h.node_id).filter(id => id !== excludeNodeId);
    if (ids.length === 0) return [];

    const filters = [];
    const params = [];
    if (projectId) { filters.push('n.project_id = ?'); params.push(projectId); }
    if (excludeProjectId) { filters.push('n.project_id != ?'); params.push(excludeProjectId); }
    // Mastered HERE: a seed alone (placement 0.52, transfer 0.6) clears a low
    // threshold, and a twin that was only ever seeded must not seed another.
    if (masteredOnly) { filters.push('nm.mastery_score >= ? AND nm.total_attempts > 0'); params.push(threshold); }

    const rows = db.prepare(`
        SELECT n.id, n.title, n.description, n.status, n.project_id, n.is_note,
               p.name AS project_name, p.color AS project_color, p.status AS project_status,
               nm.mastery_score, nm.last_updated AS mastery_updated
        FROM live_nodes n
        JOIN live_projects p ON p.id = n.project_id
        LEFT JOIN node_mastery nm ON nm.node_id = n.id
        WHERE n.id IN (${ids.map(() => '?').join(',')})
          AND n.is_note = 0
          ${filters.length ? `AND ${filters.join(' AND ')}` : ''}
    `).all(...ids, ...params);

    return rows
        .map(r => ({ ...r, similarity: distanceToSimilarity(distById.get(r.id) ?? Infinity) }))
        .filter(r => r.similarity >= minSimilarity)
        // Proven by answers, not card reviews or drills (server/mastery.js
        // estimate). Before the slice, so card-held near-duplicates cannot
        // crowd out a proven twin.
        .filter(r => !masteredOnly || estimateProven(r.id, threshold))
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, limit);
}

/**
 * Topics that mean roughly the same thing as `nodeId`.
 *
 * @param {number} nodeId
 * @param {object} [opts]
 * @param {number} [opts.limit]            max neighbours (default 8)
 * @param {number} [opts.minSimilarity]    cosine floor (default MIN_SIMILARITY)
 * @param {boolean} [opts.crossProjectOnly] drop neighbours in the node's own project
 * @param {boolean} [opts.masteredOnly]    keep only neighbours already proven
 * @param {number} [opts.threshold]        mastery bar for `masteredOnly`
 * @param {boolean} [opts.allowEmbed]      may embed the node live if unindexed
 * @returns {Promise<Array>} neighbours, most similar first; [] when unavailable
 */
export async function similarNodes(nodeId, {
    limit = DEFAULT_TOPK,
    minSimilarity = MIN_SIMILARITY,
    crossProjectOnly = false,
    masteredOnly = false,
    threshold = 0.85,
    allowEmbed = true,
    // Re-score the raw KNN candidates against the library mean (see
    // MIN_CENTRE_TOPICS) and gate on `minCentred`; `similarity` then IS the
    // centred value and the raw one rides along as `similarity_raw`. Ignored,
    // with the raw `minSimilarity` gate, while the library is too small.
    centred = false,
    minCentred = 0,
} = {}) {
    if (!embeddingReady() || !vecTableExists('vec_nodes')) return [];

    let queryBlob = readVector(nodeId);
    // A bulk caller (the transfer sweep) must never turn a missing vector into a
    // model call per node; it uses only what is mapped.
    if (!queryBlob && !allowEmbed) return [];
    if (!queryBlob) {
        // Never indexed (or unreadable) — embed it live rather than returning
        // nothing, and let the background sweep store it properly later.
        const node = db.prepare(`
            SELECT n.id, n.title, n.description, p.title AS parent_title
            FROM live_nodes n LEFT JOIN live_nodes p ON p.id = n.parent_id
            WHERE n.id = ? AND n.is_note = 0
        `).get(nodeId);
        if (!node) return [];
        try {
            const [vec] = await embedBatch([nodeEmbedText(node)]);
            const unit = normalize(vec || []);
            if (!unit) return [];
            queryBlob = toBlob(unit);
        } catch (err) {
            if (!isUnavailable(err)) console.error('[VEC] topic query embedding failed:', err.message);
            return [];
        }
        scheduleNodeSync();
    }

    const own = db.prepare('SELECT project_id FROM live_nodes nodes WHERE id = ?').get(nodeId)?.project_id;
    const mean = centred ? topicMean() : null;
    const useCentre = !!(mean && mean.vec && mean.count >= MIN_CENTRE_TOPICS);
    const rows = knn(queryBlob, {
        limit: useCentre ? Math.max(limit * 4, 24) : limit,
        minSimilarity: useCentre ? Math.min(minSimilarity, CENTRE_RAW_FLOOR) : minSimilarity,
        excludeNodeId: Number(nodeId),
        excludeProjectId: crossProjectOnly ? own : null,
        projectId: null,
        masteredOnly,
        threshold,
    });
    if (!useCentre) return rows;
    const q = blobToArray(queryBlob);
    return rows
        .map(r => {
            const v = blobToArray(readVector(r.id));
            const c = v && q ? centredCosine(q, v, mean.vec) : -1;
            return { ...r, similarity_raw: r.similarity, similarity: c };
        })
        .filter(r => r.similarity >= minCentred)
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, limit);
}

/**
 * Free-text → topics: `semanticSearch` for the curriculum rather than the
 * vault.
 */
export async function searchNodesSemantic(query, {
    limit = DEFAULT_TOPK,
    minSimilarity = MIN_SIMILARITY,
    projectId = null,
} = {}) {
    if (!embeddingReady() || !vecTableExists('vec_nodes') || !query?.trim()) return [];
    let unit;
    try {
        const [vec] = await embedBatch([query.trim()]);
        unit = normalize(vec || []);
    } catch (err) {
        if (!isUnavailable(err)) console.error('[VEC] topic search embedding failed:', err.message);
        return [];
    }
    if (!unit) return [];
    return knn(toBlob(unit), {
        limit,
        minSimilarity,
        excludeNodeId: null,
        projectId,
        excludeProjectId: null,
        masteredOnly: false,
        threshold: 0,
    });
}

export function nodeEmbeddingStats() {
    const topics = db.prepare(`SELECT COUNT(*) AS c FROM (${EMBEDDABLE_IDS})`).get()?.c || 0;
    const byStatus = db.prepare(
        `SELECT status AS s, COUNT(*) AS c FROM node_embeddings GROUP BY status`
    ).all();
    const counts = Object.fromEntries(byStatus.map(r => [r.s, r.c]));
    let vectors = 0;
    try { vectors = db.prepare('SELECT COUNT(*) AS c FROM vec_nodes').get()?.c || 0; } catch (_) { }
    // `pending` is derived the same way the sweep decides, so the panel cannot
    // say "all indexed" while edits are stale.
    return {
        topics,
        indexed: counts.indexed || 0,
        unavailable: counts.unavailable || 0,
        error: counts.error || 0,
        pending: pendingNodes().length,
        vectors,
    };
}
