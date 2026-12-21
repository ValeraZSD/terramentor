// server/masteryTransfer.js — you have studied this before, somewhere else.
//
// A learner with several projects meets the same topic more than once. Transfer seeds the BKT prior
// from twin topics (vectors from server/nodeEmbeddings.js), so a few correct answers reach the bar
// instead of a dozen. It is deliberately soft:
//
//   - Transfer never closes a gate, by two independent guarantees: `TRANSFER_CEILING` caps a seeded
//     prior below any sane `mastery_threshold`, and `checkMasteryEligibility` refuses the BKT
//     clause on a transferred node until it has MIN_GATE_QUESTIONS answered questions of its own
//     (card ratings and drills do not count). What transfers is the estimate, not the evidence.
//   - Cross-project only: similar topics inside one course are its author's deliberate structure (a
//     prerequisite and what it leads to, a parent and its child).
//   - Visible: `transferred_prior` and `transfer_sources` are stored beside the score, so the UI
//     can say where the head start came from.
//
// Everything degrades: no embedding model or no vectors means no transfer, and every estimate
// starts at zero.

import db from './database.js';
import { decayedMastery, applySeededPrior } from './mastery.js';
import { similarNodes, topicSpaceReady, hasNodeVector } from './nodeEmbeddings.js';
import { publicBody } from './clientError.js';

// Well above nodeEmbeddings' MIN_SIMILARITY: a loose neighbour suits an atlas,
// not a head start.
export const TRANSFER_MIN_SIMILARITY = 0.82;
/**
 * The bar on the mean-centred similarity, used instead of the raw one once the
 * library has a baseline (nodeEmbeddings.js MIN_CENTRE_TOPICS). The scales are
 * not comparable, so it is its own constant.
 */
export const TRANSFER_MIN_CENTRED = 0.65;
// A seeded prior must stay below any mastery threshold, including ones
// configured downward.
export const TRANSFER_CEILING = 0.6;
// Below this a head start is not worth claiming: a weak claim puts a name on
// the card that the learner cannot recognise.
export const TRANSFER_MIN_PRIOR = 0.25;
const MAX_SOURCES = 3;

/**
 * The head start `nodeId` has earned from its twins elsewhere.
 *
 * Contributions combine with MAX, not a sum: two curricula covering the same
 * material are one body of knowledge, and summing would let three loose matches
 * outweigh one exact one. Each contribution is the twin's decayed mastery
 * scaled by similarity.
 */
export async function computeTransfer(nodeId, { threshold = 0.85, decayDays = 14, allowEmbed = true } = {}) {
    // "No twins" and "cannot see the twins" differ: only the first may withdraw
    // a head start, or a model outage would reset every seeded prior.
    if (!topicSpaceReady() || !hasNodeVector(nodeId)) {
        return { prior: 0, sources: [], available: false };
    }

    const twins = (await similarNodes(nodeId, {
        limit: 8,
        minSimilarity: TRANSFER_MIN_SIMILARITY,
        centred: true,
        minCentred: TRANSFER_MIN_CENTRED,
        crossProjectOnly: true,
        masteredOnly: true,
        threshold,
        allowEmbed,
    // masteredOnly asks estimateProven (server/mastery.js) before the limit:
    // a twin proven by answers, not by card reviews or drills alone.
    }));

    const sources = twins
        .map(t => {
            const decayed = decayedMastery(t.mastery_score, t.mastery_updated, decayDays);
            return {
                node_id: t.id,
                title: t.title,
                project_id: t.project_id,
                project_name: t.project_name,
                project_color: t.project_color,
                similarity: Number(t.similarity.toFixed(4)),
                mastery: Number(t.mastery_score.toFixed(4)),
                decayed: Number(decayed.toFixed(4)),
                contribution: Number((decayed * t.similarity).toFixed(4)),
            };
        })
        .filter(s => s.contribution > 0)
        .sort((a, b) => b.contribution - a.contribution)
        .slice(0, MAX_SOURCES);

    const best = sources[0]?.contribution ?? 0;
    const prior = Math.min(TRANSFER_CEILING, best);
    return { prior: prior >= TRANSFER_MIN_PRIOR ? prior : 0, sources, available: true };
}

// A node is only eligible for a seeded prior while it has no evidence of its
// own. Once the learner has answered anything here, BKT owns the estimate and
// overwriting it with a borrowed number would destroy real measurement.
const eligibleStmt = db.prepare(`
    SELECT n.id, n.status, COALESCE(nm.total_attempts, 0) AS own_attempts
    FROM live_nodes n
    LEFT JOIN node_mastery nm ON nm.node_id = n.id
    WHERE n.id = ? AND n.is_note = 0
`);

function canSeed(nodeId) {
    const row = eligibleStmt.get(nodeId);
    if (!row) return false;
    if (row.status === 'completed' || row.status === 'skipped') return false;   // nothing left to save
    return row.own_attempts === 0;
}

// Writes go through mastery.js `applySeededPrior`: placement
// (server/placement.js) seeds the same `mastery_score`, and two independent
// writers would let the later sweep decide. One author, MAX combine.

/**
 * Compute and persist the head start for one node. Idempotent; it re-runs
 * because a twin whose mastery has decayed withdraws the head start (back to
 * 0.0).
 *
 * @returns {Promise<{applied: boolean, prior: number, sources: Array}>}
 */
export async function applyTransfer(nodeId, opts = {}) {
    if (!canSeed(nodeId)) return { applied: false, prior: 0, sources: [] };

    const { prior, sources, available } = await computeTransfer(nodeId, opts);

    if (!available) return { applied: false, prior: 0, sources: [], available: false };

    if (prior <= 0) {
        // Only clears a purely seeded row: `applySeededPrior` refuses a node
        // with real attempts, and a placement seed survives.
        const had = priorStmt.get(nodeId)?.transferred_prior;
        if (had != null) applySeededPrior(nodeId, 'transfer', 0);
        return { applied: false, prior: 0, sources: [] };
    }

    applySeededPrior(nodeId, 'transfer', prior, sources);
    return { applied: true, prior, sources };
}

// Open topics with no answers yet: completed, skipped and already measured
// nodes are excluded.
const CANDIDATES_SQL = `
    SELECT n.id
    FROM live_nodes n
    LEFT JOIN node_mastery nm ON nm.node_id = n.id
    JOIN live_projects p ON p.id = n.project_id
    WHERE n.is_note = 0
      AND n.status NOT IN ('completed', 'skipped')
      AND COALESCE(nm.total_attempts, 0) = 0
      AND COALESCE(p.status, 'active') != 'archived'
`;

let sweeping = false;

// Prepared once: asked per candidate.
const priorStmt = db.prepare('SELECT transferred_prior FROM node_mastery WHERE node_id = ?');

// How long the sweep holds the thread before handing it back.
//
// `await` is not a yield here. Each candidate costs a synchronous sqlite-vec KNN,
// so `await applyTransfer(...)` resolves as a microtask, and the microtask queue
// drains without returning to the event loop: no timer runs and no socket is
// read, so the loop blocks and a large library answers nothing.
//
// `setImmediate` is a macrotask, so it does yield. Slicing by elapsed time keeps
// the cost proportional whatever one KNN costs.
const SLICE_MS = 20;

/**
 * Refresh every open topic's head start.
 *
 * Each candidate costs one sqlite-vec KNN and no model call: `allowEmbed:
 * false` guarantees it, and an unmapped node is skipped until the next
 * embedding sweep.
 */
export async function sweepTransfers({ threshold = 0.85, decayDays = 14 } = {}) {
    if (sweeping) return { skipped: 'in-progress' };
    // Without the topic space every candidate would read as "no twins".
    if (!topicSpaceReady()) return { skipped: 'unavailable' };
    sweeping = true;
    let seeded = 0, cleared = 0, scanned = 0;
    try {
        const ids = db.prepare(CANDIDATES_SQL).all().map(r => r.id);
        let sliceStart = Date.now();
        for (const id of ids) {
            scanned++;
            const before = priorStmt.get(id)?.transferred_prior ?? null;
            const { applied } = await applyTransfer(id, { threshold, decayDays, allowEmbed: false });
            if (applied) seeded++;
            else if (before != null) cleared++;
            // Hand the thread back so the app stays answerable.
            if (Date.now() - sliceStart >= SLICE_MS) {
                await new Promise(resolve => setImmediate(resolve));
                sliceStart = Date.now();
            }
        }
        return { scanned, seeded, cleared };
    } catch (err) {
        // Never fatal — a failed sweep costs a head start, not a session.
        console.error('[Transfer] sweep failed:', err.message);
        return { scanned, seeded, cleared, ...publicBody(err) };
    } finally {
        sweeping = false;
    }
}

// Debounced trigger. Fired where the answer is about to be needed (a feed
// load) and after the topic map changes, rather than on a timer.
const SWEEP_DEBOUNCE_MS = 10_000;
let sweepTimer = null;
let sweepOpts = {};

export function scheduleTransferSweep(opts = {}) {
    sweepOpts = { ...sweepOpts, ...opts };
    if (sweepTimer) return;              // already pending; one sweep covers everything
    sweepTimer = setTimeout(() => {
        sweepTimer = null;
        const o = sweepOpts;
        sweepOpts = {};
        sweepTransfers(o).catch(() => { });
    }, opts.delay ?? SWEEP_DEBOUNCE_MS);
    sweepTimer.unref?.();
}

const infoStmt = db.prepare(`
    SELECT nm.transferred_prior, nm.transfer_sources, nm.transfer_at, nm.total_attempts
    FROM node_mastery nm WHERE nm.node_id = ?
`);

/**
 * The head start on one node for display: `{prior, sources, spent}`, or null
 * when there is none.
 *
 * Stored sources are re-validated against the live tables on every read: the
 * JSON is a snapshot, and a source topic may have been renamed, moved or
 * deleted since.
 *
 * `spent` marks a node the learner has since answered: the head start is
 * history, but still explains where the estimate started.
 */
export function getTransferInfo(nodeId) {
    const row = infoStmt.get(nodeId);
    if (!row || row.transferred_prior == null) return null;

    let stored = [];
    try { stored = JSON.parse(row.transfer_sources || '[]'); } catch (_) { stored = []; }
    if (!Array.isArray(stored) || stored.length === 0) return null;

    const ids = stored.map(s => s.node_id).filter(Boolean);
    if (ids.length === 0) return null;
    const live = new Map(db.prepare(`
        SELECT n.id, n.title, n.project_id, p.name AS project_name, p.color AS project_color
        FROM live_nodes n JOIN live_projects p ON p.id = n.project_id
        WHERE n.id IN (${ids.map(() => '?').join(',')}) AND n.is_note = 0
    `).all(...ids).map(r => [r.id, r]));

    const sources = stored
        .filter(s => live.has(s.node_id))
        .map(s => ({ ...s, ...live.get(s.node_id), node_id: s.node_id }));
    if (sources.length === 0) return null;

    return {
        prior: row.transferred_prior,
        sources,
        at: row.transfer_at,
        spent: (row.total_attempts || 0) > 0,
    };
}

/** Batch form for the feed, which needs the head start for a screenful of nodes. */
export function getTransferInfoMap(nodeIds = []) {
    const out = {};
    for (const id of new Set(nodeIds)) {
        const info = getTransferInfo(id);
        if (info) out[id] = info;
    }
    return out;
}
