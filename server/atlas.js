// The library as ONE space instead of N trees.
//
//   • Regions: topics grouped by meaning, each named after its most central
//   topic. No model is called.
//   • Layout: PCA of region centroids, refined so near on screen means alike. It
//   is lossy; only the coarse structure survives. It is worked out once and then
//   kept: new topics are seated on it (server/mapPlaces.js).
//   • Bridges: cross-project pairs that mean the same thing (see
//   server/masteryTransfer.js).
//
// Everything comes from existing vectors, so a build costs zero model calls. It
// is CPU work that yields to the event loop, and the result is cached against
// `signature`.
//
// Without sqlite-vec, an embedding model or indexed topics, the atlas reports
// `available: false` with a reason, never an error or a half-drawn map.

import { createHash } from 'node:crypto';
import db, { vecAvailable } from './database.js';
import { embeddingReady, vecTableExists, getEmbeddingConfig } from './embeddings.js';
import { hasNodeVector } from './nodeEmbeddings.js';
import { TRANSFER_MIN_SIMILARITY } from './masteryTransfer.js';
import { cleanRegionLabel } from './curriculumLabel.js';
import { ROLE_PAGINATION, ROLE_TOPIC, TOPIC_NODE, projectTeaches } from './nodeRole.js';
import { countsInCards } from './progress.js';
import { writtenInPhasesSql } from './creationState.js';
import { estimateProven, PROVING_EVIDENCE_SQL, PRACTICE_EVIDENCE_SQL } from './mastery.js';
import { cachedNamesFor, scheduleRegionNaming, nameModelFor, USER_MODEL } from './regionNaming.js';
import { capsFor, gatherCourses, placeTopics, regionKeys, vectorSpace } from './mapPlaces.js';
import {
    dot, normalizeInto, powerIteration, deflate, nearestNeighbours,
    INK_SHARE, LAYOUT_NEIGHBOURS, LAYOUT_ANCHOR as ANCHOR, LAYOUT_BUDGET,
    LAYOUT_MIN_ITERATIONS, LAYOUT_MAX_ITERATIONS,
} from './vectors.js';
import { globeLayout } from './globe.js';
import { studyNext } from './studyNext.js';

export { cleanRegionLabel };

// The similarity at which topics share a region is derived from the library's own nearest-neighbour
// similarities, because it depends on the embedding model. A fixed value could refuse to group
// anything, making regions ≈ topics and leader clustering quadratic. Clamped, and overridable per
// request.
// The percentile must be LOW: a topic joins a region only if its nearest neighbour clears the
// threshold, so the median would leave half the library as singletons.
const NN_PERCENTILE = 0.2;
const MIN_REGION_SIMILARITY = 0.55;
const MAX_REGION_SIMILARITY = 0.92;
// Regions whose centroids end up this close, relative to the region threshold,
// are the same region reached from two directions.
const MERGE_MARGIN = 0.06;
// The sample used to choose the threshold and seed the regions. Pairwise work
// on the sample is quadratic, so this is the one number that bounds it.
const SAMPLE_SIZE = 600;
// `MAX_SEED_REGIONS` bounds cost: every topic is compared against every seed.
// `MAX_REGIONS` bounds legibility of the finished map. It can be higher because
// subdivision is LOCAL: a region's members are only re-compared against its own
// parts.
const MAX_SEED_REGIONS = 120;
const MAX_REGIONS = 240;

// Assignment puts every topic in its NEAREST region with no floor, so one region
// can become a landfill of unrelated topics under a generic label. A region that
// is too big or too loose is subdivided recursively, with a threshold derived
// from its OWN members. Subdivision is local, and coherent material refuses to
// split.
const REGION_SIZE_SHARE = 0.035;   // no region may hold more than this share…
const MIN_SPLIT_SIZE = 24;         // …but never split below this many topics
// A region is also split when its own members disown it: the Nth percentile of
// member-to-centroid similarity falling below the threshold that was supposed
// to define the region means the tail was assigned by proximity, not by fit.
const COHESION_PERCENTILE = 0.2;
const COHESION_MARGIN = 0.015;
const SPLIT_ROUNDS = 6;
const SPLIT_MAX_PARTS = 24;
// `INK_SHARE` — how much of the canvas the bubbles cover — is in `vectors.js`
// with the rest of the layout's tuned numbers, shared with the globe.
const MIN_RADIUS = 0.012;
const MAX_RADIUS = 0.2;
// A region below this size is real but not a landmark: it is drawn and listed,
// just not labelled on the map, the way a map labels cities and not hamlets.
const LANDMARK_MIN_SIZE = 3;
const MAX_BRIDGES = 40;
const MERGE_ROUNDS = 6;
// Bridge-hunting is pairwise inside a region, so on an oversized region only
// the most central members are compared. The pairs this can miss are peripheral
// and would not make the top-N list.
const BRIDGE_SCAN_CAP = 300;
const YIELD_EVERY = 400;       // topics processed between event-loop yields

const nextTick = () => new Promise(resolve => setImmediate(resolve));

/**
 * Every mapped topic with the metadata the atlas paints onto it. Ordered by id
 * so a whole layout is deterministic: region assignment is a single pass and
 * would otherwise depend on SQLite's row order.
 * `unreadable` counts those left out for good: their vector is there, and is not all numbers.
 * `space` is the model that wrote the vectors. Null when they were dropped for another
 * model's while they were being read.
 */
async function loadTopics() {
    const space = vectorSpace();
    const rows = db.prepare(`
        SELECT n.id, n.title, n.status, n.project_id, n.parent_id, ne.text_hash,
               COALESCE(p.status, 'active') = 'archived' AS archived,
               -- Normalised here rather than read raw, for the reason
               -- server/today.js normalises the same column: a 'T' sorts after
               -- a space, so a library holding both spellings would order the
               -- journey by storage format instead of by when things happened.
               -- strftime answers NULL on anything it cannot parse, which is
               -- the same answer as "never finished" and is handled as such.
               strftime('%Y-%m-%dT%H:%M:%SZ', n.completed_at) AS completed_iso,
               p.name AS project_name, p.color AS project_color,
               ${writtenInPhasesSql('p')} AS writing,
               -- When the COURSE began, which is not when its first topic was
               -- closed: the gap between the two is the run-up, and the paths
               -- panel draws it as the lead-in to the journey.
               --
               -- The EARLIER of the two dates a project has, not the scheduled
               -- one: a start date can be a plan made after the work had
               -- already started, and a timeline that began at the plan would
               -- crop the learner's own record off its left-hand end. A deck has no
               -- start date at all and still began somewhere.
               --
               -- Normalised through strftime for the same reason completed_at
               -- is: YYYY-MM-DD and YYYY-MM-DD HH:MM:SS are both in these
               -- columns, and only one of them is a date every browser's Date
               -- will parse. String MIN is safe across the two spellings —
               -- a bare date sorts before the same day with a time on it,
               -- which is midnight sorting before the morning.
               strftime('%Y-%m-%dT%H:%M:%SZ', MIN(
                   COALESCE(p.start_date, p.created_at),
                   COALESCE(p.created_at, p.start_date))) AS project_start,
               COALESCE(nm.mastery_score, 0) AS mastery,
               COALESCE(nm.total_attempts, 0) AS attempts,
               nm.transferred_prior,
               -- LEAF_NODE's test: a section heading is on the map too, and
               -- is not a topic the course counts.
               (SELECT COUNT(*) FROM live_nodes c WHERE c.parent_id = n.id AND c.is_note = 0) = 0 AS is_leaf,
               -- A deck cut into stages of its card order has no topic under it: it is one itself.
               EXISTS (SELECT 1 FROM live_nodes c WHERE c.parent_id = n.id AND c.is_note = 0
                       AND COALESCE(c.role, '${ROLE_TOPIC}') != '${ROLE_PAGINATION}') AS is_heading
        FROM vec_nodes v
        JOIN live_nodes n ON n.id = v.rowid
        JOIN live_projects p ON p.id = n.project_id
        LEFT JOIN node_mastery nm ON nm.node_id = n.id
        LEFT JOIN node_embeddings ne ON ne.node_id = n.id
        WHERE n.is_note = 0
          -- A slice cut out of a deck's card order is PAGINATION, not a topic:
          -- "Stage 1".."Stage 30" is thirty near-identical strings, which embed
          -- to thirty near-identical vectors and form an artificially tight
          -- region named after one of them, and it swallows genuine topics
          -- from other projects on the way.
          --
          -- The test is per node (server/nodeRole.js): testing "is this project
          -- a deck" also excludes the subdecks the deck's AUTHOR named, which
          -- are real topics, from a map of what the learner knows.
          AND ${TOPIC_NODE}
        ORDER BY n.id
    `).all();

    // vec0 returns the vector as a float32 blob; it is read per row because the
    // JOIN column is not dependable across sqlite-vec builds.
    // The blob MUST be copied out. better-sqlite3 returns a Buffer in Node's
    // shared pool at an arbitrary byteOffset, and a Float32Array view needs
    // 4-byte alignment, so viewing it throws RangeError on some rows.
    const vecStmt = db.prepare('SELECT embedding FROM vec_nodes WHERE rowid = ?');
    const out = [];
    let unreadable = 0;
    for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const raw = vecStmt.get(r.id)?.embedding;
        if (!Buffer.isBuffer(raw) || raw.byteLength < 4 || raw.byteLength % 4 !== 0) continue;
        const copy = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
        const vec = new Float32Array(copy);
        // One number that is none makes every comparison with it false.
        if (!Number.isFinite(vec.reduce((s, v) => s + v, 0))) { unreadable++; continue; }
        out.push({ ...r, vec });
        // Yield: this loop is the longest uninterrupted stretch of the build.
        if (i % YIELD_EVERY === YIELD_EVERY - 1) {
            await nextTick();
            if (vectorSpace() !== space || !vecTableExists('vec_nodes')) return null;
        }
    }
    return { read: out, unreadable, space };
}

/**
 * Whether this topic has a place on the map: `loadTopics`' own conditions for
 * one node, without building anything. An archived course is not drawn.
 */
export function topicOnAtlas(nodeId) {
    if (!embeddingReady() || !hasNodeVector(nodeId)) return false;
    return !!db.prepare(`
        SELECT 1 FROM live_nodes n JOIN live_projects p ON p.id = n.project_id
        WHERE n.id = ? AND n.is_note = 0 AND COALESCE(p.status, 'active') != 'archived' AND ${TOPIC_NODE}
    `).get(nodeId);
}

/**
 * What is DONE under each mapped node, counted the way its project is counted (`countsInCards`):
 * the cards in its subtree and how many are met, and for a section heading how many of its topics
 * are closed.
 * One pass over the node table and one grouped card count, rolled up in JS.
 *
 * @param {{id:number, project_id:number}[]} topics the mapped set
 * @returns {Map<number, {cards:number, seen:number, topics:number, closed:number, inCards:boolean}>}
 */
export function subtreeProgress(topics) {
    const rows = db.prepare(`
        SELECT n.id, n.parent_id, n.project_id, n.is_note, n.role, n.status,
               COALESCE(fc.cards, 0) AS cards, COALESCE(fc.seen, 0) AS seen
        FROM live_nodes n
        LEFT JOIN (
            SELECT f.node_id, COUNT(*) AS cards,
                   SUM(CASE WHEN f.review_count > 0 AND f.last_reviewed IS NOT NULL THEN 1 ELSE 0 END) AS seen
            FROM live_flashcards f GROUP BY f.node_id
        ) fc ON fc.node_id = n.id
    `).all();
    const byId = new Map(rows.map(r => [r.id, r]));
    const kids = new Map();
    for (const r of rows) {
        if (r.parent_id == null || r.is_note) continue;
        if (!kids.has(r.parent_id)) kids.set(r.parent_id, []);
        kids.get(r.parent_id).push(r);
    }
    const memo = new Map();
    const agg = (row, hops = 0) => {
        if (memo.has(row.id)) return memo.get(row.id);
        const children = kids.get(row.id) || [];
        const out = { cards: Number(row.cards) || 0, seen: Number(row.seen) || 0, topics: 0, closed: 0 };
        if (children.length === 0) {
            // A leaf is a topic unless it is a slice of card order (WORK_LEAF).
            if (!row.is_note && row.role !== 'pagination') {
                out.topics = 1;
                out.closed = row.status === 'completed' || row.status === 'skipped' ? 1 : 0;
            }
        } else if (hops < MAX_ANCESTOR_HOPS) {
            for (const c of children) {
                const a = agg(c, hops + 1);
                out.cards += a.cards; out.seen += a.seen;
                out.topics += a.topics; out.closed += a.closed;
            }
        }
        memo.set(row.id, out);
        return out;
    };
    const teaches = new Map();
    const result = new Map();
    for (const t of topics) {
        const row = byId.get(t.id);
        if (!row) continue;
        const a = agg(row);
        if (!teaches.has(row.project_id)) teaches.set(row.project_id, projectTeaches(row.project_id));
        result.set(t.id, { ...a, inCards: countsInCards({ teaches: teaches.get(row.project_id), topics: a.topics, cards: a.cards }) });
    }
    return result;
}

// Lineage: the course's own shape on the map. Topics sit where their meaning
// puts them, so the parent link and finish date ride along on each topic for the
// client to draw.
// The parent recorded is the nearest MAPPED ancestor, not `parent_id`. An
// ancestor can be absent (a note, a pagination slice, no vector yet) and an edge
// to a node without coordinates cannot be drawn. Walking up keeps the course
// connected.
const MAX_ANCESTOR_HOPS = 64;

/**
 * `{ parentId, depth }` per mapped topic, keyed by topic id. `depth` counts
 * MAPPED ancestors.
 *
 * @param {{id:number, parent_id:number|null}[]} topics the mapped set
 */
export function resolveLineage(topics) {
    const mapped = new Set(topics.map(t => t.id));
    // The whole tree, not just the mapped part: an unmapped ancestor must be
    // walked THROUGH. One query is cheaper than a recursive CTE per topic.
    const parentOf = new Map();
    for (const r of db.prepare('SELECT id, parent_id FROM live_nodes nodes').all()) {
        parentOf.set(r.id, r.parent_id ?? null);
    }

    const lineage = new Map();
    for (const t of topics) {
        let parentId = null;
        let depth = 0;
        let cur = t.parent_id ?? null;
        // The hop cap is a cycle guard, not a depth limit. `parent_id` is a
        // self-referential FK with nothing in the schema forbidding a loop, and
        // a loop here is an infinite one in a request handler.
        for (let hops = 0; cur != null && hops < MAX_ANCESTOR_HOPS; hops++) {
            if (mapped.has(cur)) {
                if (parentId == null) parentId = cur;
                depth++;
            }
            cur = parentOf.get(cur) ?? null;
        }
        lineage.set(t.id, { parentId, depth });
    }
    return lineage;
}

/**
 * A stratified sample. Strided over an id-ordered list, so it is deterministic
 * and every project is represented.
 */
function sample(topics, size) {
    if (topics.length <= size) return topics;
    const stride = topics.length / size;
    const out = [];
    for (let i = 0; i < size; i++) out.push(topics[Math.floor(i * stride)]);
    return out;
}

/**
 * Pick the similarity at which topics count as "the same area": the Nth
 * percentile of each sampled topic's similarity to its nearest neighbour. It
 * adapts to the embedding model's scale.
 */
async function deriveThreshold(sampled, percentile = NN_PERCENTILE) {
    if (sampled.length < 4) return MIN_REGION_SIMILARITY;
    const nn = [];
    for (let i = 0; i < sampled.length; i++) {
        let best = -Infinity;
        for (let j = 0; j < sampled.length; j++) {
            if (i === j) continue;
            const s = dot(sampled[i].vec, sampled[j].vec);
            if (s > best) best = s;
        }
        nn.push(best);
        if (i % 64 === 63) await nextTick();
    }
    nn.sort((a, b) => a - b);
    const t = nn[Math.min(nn.length - 1, Math.floor(nn.length * percentile))];
    return Math.max(MIN_REGION_SIMILARITY, Math.min(MAX_REGION_SIMILARITY, t));
}

const likenessIn = (topics) => deriveThreshold(sample(topics, SAMPLE_SIZE));

function newRegion(t, dim) {
    const sum = new Float64Array(dim);
    for (let d = 0; d < dim; d++) sum[d] = t.vec[d];
    return { sum, centroid: Float32Array.from(t.vec), members: [t] };
}

function recentre(region, dim) {
    const c = new Float32Array(dim);
    for (let d = 0; d < dim; d++) c[d] = region.sum[d] / region.members.length;
    if (normalizeInto(c)) region.centroid = c;
}

function addMember(region, t, dim) {
    region.members.push(t);
    for (let d = 0; d < dim; d++) region.sum[d] += t.vec[d];
    recentre(region, dim);
}

/**
 * Leader clustering: join each item to the first region it is close enough to,
 * else open a new one. Chosen over k-means because the number of subject areas
 * is unknown. Order-sensitive, repaired by the merge and Lloyd passes, but
 * deterministic.
 * Past `maxParts` an item joins its nearest region however far away. That builds
 * landfills, hence `subdivide`.
 */
function leaderCluster(items, threshold, dim, maxParts) {
    const parts = [];
    for (const t of items) {
        let best = -1, bestSim = -Infinity;
        for (let r = 0; r < parts.length; r++) {
            const sim = dot(t.vec, parts[r].centroid);
            if (sim > bestSim) { bestSim = sim; best = r; }
        }
        if (best >= 0 && bestSim >= threshold) addMember(parts[best], t, dim);
        else if (parts.length < maxParts) parts.push(newRegion(t, dim));
        else if (best >= 0) addMember(parts[best], t, dim);
    }
    return parts;
}

/**
 * One Lloyd pass: re-place every item against the current centroids, then
 * re-centre on what actually arrived. This is where a seed that started on an
 * outlier gets pulled onto the material it attracted.
 */
async function assign(regions, items, dim, yieldEvery = 0) {
    const next = regions.map(r => ({
        sum: new Float64Array(dim),
        centroid: r.centroid,
        members: [],
    }));
    for (let i = 0; i < items.length; i++) {
        const t = items[i];
        let best = 0, bestSim = -Infinity;
        for (let r = 0; r < next.length; r++) {
            const sim = dot(t.vec, next[r].centroid);
            if (sim > bestSim) { bestSim = sim; best = r; }
        }
        const region = next[best];
        region.members.push(t);
        for (let d = 0; d < dim; d++) region.sum[d] += t.vec[d];
        if (yieldEvery && i % yieldEvery === yieldEvery - 1) await nextTick();
    }
    const kept = next.filter(r => r.members.length > 0);
    for (const r of kept) recentre(r, dim);
    return kept;
}

function cohesion(region, percentile) {
    const sims = region.members.map(m => dot(m.vec, region.centroid)).sort((a, b) => a - b);
    return sims[Math.min(sims.length - 1, Math.floor(sims.length * percentile))];
}

/**
 * k seeds spread across a region: Gonzalez's farthest-first traversal,
 * deterministic by starting from the LEAST central member and breaking ties
 * toward the lowest index.
 * Re-running leader clustering at a higher threshold does not split a blob: the
 * first item is a magnet and the blob survives with a shower of singletons.
 * Seeding from the extremes and letting Lloyd move the boundaries divides it.
 */
function farthestFirst(region, k) {
    const members = region.members;
    let first = 0, worst = Infinity;
    for (let i = 0; i < members.length; i++) {
        const s = dot(members[i].vec, region.centroid);
        if (s < worst) { worst = s; first = i; }
    }
    const chosen = [first];
    const taken = new Set(chosen);
    // For every member: how close it is to the NEAREST seed chosen so far.
    const near = members.map(m => dot(m.vec, members[first].vec));
    while (chosen.length < k) {
        let pick = -1, pickSim = Infinity;
        for (let i = 0; i < members.length; i++) {
            if (taken.has(i)) continue;
            if (near[i] < pickSim) { pickSim = near[i]; pick = i; }
        }
        if (pick < 0) break;
        chosen.push(pick);
        taken.add(pick);
        for (let i = 0; i < members.length; i++) {
            const s = dot(members[i].vec, members[pick].vec);
            if (s > near[i]) near[i] = s;
        }
    }
    return chosen.map(i => members[i]);
}

/**
 * Cut one region into several, or return null if it won't divide. The part
 * count is what the size cap demands. Three Lloyd passes move the boundaries
 * off the seeded extremes. A region whose members all prefer one seed is
 * coherent and left alone.
 */
async function subdivide(region, dim, cap, maxParts) {
    if (maxParts < 2 || region.members.length < 2) return null;
    const k = Math.min(maxParts, region.members.length, Math.max(2, Math.ceil(region.members.length / cap)));
    let parts = farthestFirst(region, k).map(m => newRegion(m, dim));
    for (let iter = 0; iter < 3; iter++) {
        parts = await assign(parts, region.members, dim);
        if (parts.length < 2) return null;
    }
    await nextTick();
    return parts;
}

/**
 * Break up the landfills, largest first, bounded by the same region cap as
 * everything else.
 */
async function splitOversized(regions, dim, threshold, mapped, budget) {
    const cap = Math.max(MIN_SPLIT_SIZE, Math.ceil(mapped * REGION_SIZE_SHARE));
    const tooBig = (r) => r.members.length > cap;
    // "Too loose" is a second, independent reason: a region can sit under the
    // size cap and still be a bag of unrelated things.
    const tooLoose = (r) =>
        r.members.length >= MIN_SPLIT_SIZE
        && cohesion(r, COHESION_PERCENTILE) < threshold - COHESION_MARGIN;

    let out = regions;
    for (let round = 0; round < SPLIT_ROUNDS; round++) {
        if (out.length >= budget) break;
        const order = out
            .map((_, i) => i)
            .filter(i => tooBig(out[i]) || tooLoose(out[i]))
            .sort((a, b) => out[b].members.length - out[a].members.length || a - b);
        if (order.length === 0) break;

        const replacement = new Map();
        let room = budget - out.length;
        for (const i of order) {
            if (room <= 0) break;
            const parts = await subdivide(out[i], dim, cap, Math.min(SPLIT_MAX_PARTS, room + 1));
            if (!parts) continue;
            replacement.set(i, parts);
            room -= parts.length - 1;
        }
        if (replacement.size === 0) break;
        out = out.flatMap((r, i) => replacement.get(i) || [r]);
        await nextTick();
    }
    return out;
}

/**
 * Seed regions, then assign every topic to the nearest one. Seeding runs on the
 * SAMPLE, which bounds its cost. The merge pass repairs two seeds describing the
 * same material; a Lloyd iteration after assignment re-centres a seed that
 * started on an outlier.
 */
async function buildRegions(topics, threshold) {
    const dim = topics[0]?.vec.length || 0;
    if (dim === 0) return [];

    let seeds = leaderCluster(sample(topics, SAMPLE_SIZE), threshold, dim, MAX_SEED_REGIONS);
    await nextTick();

    const mergeAt = Math.min(MAX_REGION_SIMILARITY, threshold + MERGE_MARGIN);
    for (let round = 0; round < MERGE_ROUNDS && seeds.length > 1; round++) {
        const absorbed = new Set();
        for (let a = 0; a < seeds.length; a++) {
            if (absorbed.has(a)) continue;
            for (let b = a + 1; b < seeds.length; b++) {
                if (absorbed.has(b)) continue;
                if (dot(seeds[a].centroid, seeds[b].centroid) < mergeAt) continue;
                const A = seeds[a], B = seeds[b];
                A.members.push(...B.members);
                for (let d = 0; d < dim; d++) A.sum[d] += B.sum[d];
                recentre(A, dim);
                absorbed.add(b);
            }
        }
        if (absorbed.size === 0) break;
        seeds = seeds.filter((_, i) => !absorbed.has(i));
        await nextTick();
    }
    if (seeds.length === 0) return { regions: [], seedCapped: false };

    // A library that refuses to cluster spends the seed budget exactly. Every
    // topic is still placed, but the map is coarser than the material and must
    // say so.
    // Measured AFTER the merge pass: a budget merged back was never the binding
    // constraint.
    const seedCapped = seeds.length >= MAX_SEED_REGIONS;

    // Two passes: the first against seeds from the sample, the second against
    // centroids from the real membership. A full run to convergence moves
    // little.
    let assigned = seeds;
    for (let iter = 0; iter < 2; iter++) {
        assigned = await assign(assigned, topics, dim, YIELD_EVERY);
        await nextTick();
    }

    const regions = await splitOversized(assigned, dim, threshold, topics.length, MAX_REGIONS);
    return { regions, seedCapped };
}

// The arithmetic (power iteration, deflation, neighbour lists) is in
// `server/vectors.js`, shared with the globe layout.

/**
 * Place regions in 2D: PCA for a starting arrangement, then `refineLayout` so
 * that near on screen means alike. PCA alone keeps only the two widest
 * directions, which carry a small share of the variance of the embedding space.
 * Runs on REGIONS, not topics, so it is cheap. Deterministic (PCA uses a fixed
 * seed vector, see `powerIteration`): the same regions get the same places.
 * Falls back to a ring when there is no variance to project (one region, or
 * identical centroids).
 *
 * Exported for `tools/globe-gates.mjs`, which compares it against the sphere
 * layout on the same centroids.
 */
export function layoutRegions(regions) {
    const k = regions.length;
    const dim = regions[0]?.centroid.length || 0;
    const ring = () => regions.map((_, i) => {
        const a = (2 * Math.PI * i) / Math.max(1, k);
        return k === 1 ? { x: 0, y: 0 } : { x: Math.cos(a) * 0.75, y: Math.sin(a) * 0.75 };
    });
    if (k <= 2 || dim === 0) return ring();

    const mean = new Float64Array(dim);
    for (const r of regions) for (let d = 0; d < dim; d++) mean[d] += r.centroid[d] / k;
    const rows = regions.map(r => {
        const row = new Float64Array(dim);
        for (let d = 0; d < dim; d++) row[d] = r.centroid[d] - mean[d];
        return row;
    });

    const v1 = powerIteration(rows, dim);
    if (!v1) return ring();
    deflate(rows, v1, dim);
    const v2 = powerIteration(rows, dim);

    const raw = regions.map((r, i) => {
        let x = 0, y = 0;
        for (let d = 0; d < dim; d++) {
            const c = r.centroid[d] - mean[d];
            x += c * v1[d];
            if (v2) y += c * v2[d];
        }
        return { x, y, i };
    });

    // Scale each axis into [-1, 1] independently. Preserving the aspect ratio
    // would waste the canvas when the second component is weak, and the map has
    // no units.
    const span = (get) => {
        const vals = raw.map(get);
        const lo = Math.min(...vals), hi = Math.max(...vals);
        return hi - lo < 1e-9 ? null : { lo, hi };
    };
    const sx = span(p => p.x), sy = span(p => p.y);
    if (!sx) return ring();

    const seeded = raw.map(p => ({
        x: ((p.x - sx.lo) / (sx.hi - sx.lo)) * 1.8 - 0.9,
        y: sy ? ((p.y - sy.lo) / (sy.hi - sy.lo)) * 1.8 - 0.9 : 0,
    }));
    return refineLayout(seeded, regions);
}

/**
 * Refine the PCA seed so regions that are each other's nearest neighbours end up
 * next to each other.
 * Global MDS is worse than the seed: cosine distances between centroids sit in a
 * narrow band, so matching every pair gives a ring and spends the budget on far
 * pairs. So only NEAR pairs are optimised: each region is pulled toward its
 * nearest neighbours and pushed from anything too close. Far distances are left
 * to mean nothing.
 * Deterministic: PCA seed, stable neighbour sort, fixed step schedule.
 */
// The neighbour count and iteration budget live in `vectors.js`, shared with
// the sphere.

function refineLayout(points, regions) {
    const n = points.length;
    if (n < 4) return points;
    const near = nearestNeighbours(regions, Math.min(LAYOUT_NEIGHBOURS, n - 1));
    // Neighbours should sit about this far apart, non-neighbours no closer.
    // Derived from the point count so a big library does not pack tighter than
    // a small one: n circles of this radius cover a fixed share of the frame.
    const spacing = Math.max(0.06, 1.6 / Math.sqrt(n));
    const pts = points.map(p => ({ x: p.x, y: p.y }));

    const iterations = Math.max(
        LAYOUT_MIN_ITERATIONS,
        Math.min(LAYOUT_MAX_ITERATIONS, Math.round(LAYOUT_BUDGET / (n * n))),
    );
    for (let it = 0; it < iterations; it++) {
        const step = 0.6 * (1 - it / iterations) + 0.05;
        const force = pts.map(() => ({ x: 0, y: 0 }));

        for (let i = 0; i < n; i++) {
            for (const { j, sim } of near[i]) {
                const dx = pts[j].x - pts[i].x, dy = pts[j].y - pts[i].y;
                const d = Math.hypot(dx, dy) || 1e-9;
                // Closer in meaning → shorter target, so the ordering among a
                // region's own neighbours survives too, not just the set.
                const target = spacing * (1.4 - Math.max(0, Math.min(1, sim)));
                const pull = ((d - target) / d) * 0.5;
                force[i].x += dx * pull;
                force[i].y += dy * pull;
            }
            // A weak tether to the PCA position. PCA gives the global frame and
            // local forces give the neighbourhoods; without the tether the
            // library pulls into two clumps with an empty band between them.
            force[i].x += (points[i].x - pts[i].x) * ANCHOR;
            force[i].y += (points[i].y - pts[i].y) * ANCHOR;

            // Repulsion: only from whatever is too close, which is what keeps
            // the arrangement from collapsing into its own centre.
            for (let j = 0; j < n; j++) {
                if (i === j) continue;
                const dx = pts[i].x - pts[j].x, dy = pts[i].y - pts[j].y;
                const d = Math.hypot(dx, dy);
                if (d > spacing * 1.6) continue;
                const push = ((spacing * 1.6 - d) / (d || 1e-9)) * 0.35;
                force[i].x += dx * push;
                force[i].y += dy * push;
            }
        }
        for (let i = 0; i < n; i++) {
            pts[i].x += force[i].x * step;
            pts[i].y += force[i].y * step;
        }
    }

    const span = (get) => {
        const vals = pts.map(get);
        const lo = Math.min(...vals), hi = Math.max(...vals);
        return hi - lo < 1e-9 ? null : { lo, hi };
    };
    const sx = span(p => p.x), sy = span(p => p.y);
    if (!sx) return points;
    return pts.map(p => ({
        x: ((p.x - sx.lo) / (sx.hi - sx.lo)) * 1.8 - 0.9,
        y: sy ? ((p.y - sy.lo) / (sy.hi - sy.lo)) * 1.8 - 0.9 : 0,
    }));
}

// Iterations for the WITHIN-region projection: fewer than the region layout's,
// because it runs once per region.
const LOCAL_PCA_ITERATIONS = 20;

const clampUnit = (v) => (Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);

/**
 * Place a region's own topics inside its bubble: PCA of the member vectors around
 * their own mean, so the axes describe what varies inside THAT material.
 * Falls back to a phyllotaxis spiral when there is nothing to project (one
 * member, or no variance).
 *
 * Two load-bearing points:
 *  1. Centre on the members' own MEAN, not `region.centroid`. The centroid is
 *     renormalised onto the unit sphere, so it sits outside the cloud.
 *     Subtracting it leaves a constant offset that PCA finds as its first
 *     component, and every dot lands on one side.
 *  2. Scale each axis independently, then map the square onto the disc. A single
 *     radial scale keeps the projection's aspect ratio and draws a thin needle
 *     across the middle.
 *
 * Exported for `tools/atlas-gates.mjs`, which checks placement on a cloud built
 * to expose both faults.
 */
export function layoutMembers(region, point, radius) {
    const members = region.members;
    const n = members.length;
    const dim = region.centroid.length;
    const fit = radius * 0.8;

    const spiral = () => members.map((_, i) => {
        // Vogel's model: the constant-area packing sunflowers use.
        const t = n === 1 ? 0 : Math.sqrt((i + 0.5) / n);
        const a = i * 2.39996323;
        return { x: point.x + Math.cos(a) * t * fit, y: point.y + Math.sin(a) * t * fit };
    });

    if (n < 4 || dim === 0) return spiral();

    const mean = new Float64Array(dim);
    for (const m of members) for (let d = 0; d < dim; d++) mean[d] += m.vec[d] / n;

    const rows = members.map(m => {
        const row = new Float64Array(dim);
        for (let d = 0; d < dim; d++) row[d] = m.vec[d] - mean[d];
        return row;
    });
    const v1 = powerIteration(rows, dim, LOCAL_PCA_ITERATIONS);
    if (!v1) return spiral();
    deflate(rows, v1, dim);
    const v2 = powerIteration(rows, dim, LOCAL_PCA_ITERATIONS);

    const raw = members.map(m => {
        let x = 0, y = 0;
        for (let d = 0; d < dim; d++) {
            const c = m.vec[d] - mean[d];
            x += c * v1[d];
            if (v2) y += c * v2[d];
        }
        return { x, y };
    });

    // A high quantile rather than the maximum: one far outlier would squeeze the
    // rest into a knot.
    const axisScale = (get) => {
        const mag = raw.map(p => Math.abs(get(p))).sort((a, b) => a - b);
        const q = mag[Math.min(mag.length - 1, Math.floor(mag.length * 0.95))];
        return Number.isFinite(q) && q > 1e-9 ? 1 / q : 0;
    };
    const sx = axisScale(p => p.x), sy = axisScale(p => p.y);
    if (!sx && !sy) return spiral();

    // Elliptical grid mapping: takes the unit square onto the unit disc without
    // folding it, so the members fill the bubble instead of a stripe across it
    // and their order along either axis survives.
    return raw.map(p => {
        const u = clampUnit(p.x * sx), v = clampUnit(p.y * sy);
        return {
            x: point.x + u * Math.sqrt(1 - (v * v) / 2) * fit,
            y: point.y + v * Math.sqrt(1 - (u * u) / 2) * fit,
        };
    });
}

/**
 * Nudge overlapping dots apart and keep them inside their bubble. The fence is
 * circular: a dot outside its region would misstate which region it is in.
 */
function packInside(points, point, radius, dotRadius, passes = 24) {
    const pts = points.map(p => ({ ...p }));
    const fence = Math.max(0, radius - dotRadius * 0.9);
    // Separation is derived from the room available: the spacing of an even
    // packing of n dots, capped so a few topics in a big bubble still read as a
    // group.
    const want = Math.max(
        dotRadius * 2.1,
        Math.min(1.6 * fence / Math.sqrt(Math.max(1, pts.length)), dotRadius * 6, fence),
    );
    for (let pass = 0; pass < passes; pass++) {
        let moved = false;
        for (let i = 0; i < pts.length; i++) {
            for (let j = i + 1; j < pts.length; j++) {
                const dx = pts[j].x - pts[i].x, dy = pts[j].y - pts[i].y;
                let d = Math.hypot(dx, dy);
                if (d >= want) continue;
                let ux, uy;
                if (d < 1e-9) { const a = (i * 2.399963) + j; ux = Math.cos(a); uy = Math.sin(a); d = 1e-9; }
                else { ux = dx / d; uy = dy / d; }
                const push = (want - d) / 2;
                pts[i].x -= ux * push; pts[i].y -= uy * push;
                pts[j].x += ux * push; pts[j].y += uy * push;
                moved = true;
            }
        }
        for (const p of pts) {
            const dx = p.x - point.x, dy = p.y - point.y;
            const d = Math.hypot(dx, dy);
            if (d > fence && d > 1e-9) {
                p.x = point.x + (dx / d) * fence;
                p.y = point.y + (dy / d) * fence;
            }
        }
        if (!moved) break;
    }
    return pts;
}

/**
 * Push overlapping bubbles apart so labels stay readable. Gentle by design: it
 * nudges the layout, never rearranges it.
 */
function relax(points, radii, passes = 60) {
    const pts = points.map(p => ({ ...p }));
    for (let pass = 0; pass < passes; pass++) {
        let moved = false;
        for (let i = 0; i < pts.length; i++) {
            for (let j = i + 1; j < pts.length; j++) {
                const dx = pts[j].x - pts[i].x, dy = pts[j].y - pts[i].y;
                const want = radii[i] + radii[j];
                let d = Math.hypot(dx, dy);
                if (d >= want) continue;
                // Exactly-coincident points have no direction to separate along;
                // give them a deterministic one derived from their indices.
                let ux, uy;
                if (d < 1e-6) { const a = (i * 2.399963) + j; ux = Math.cos(a); uy = Math.sin(a); d = 1e-6; }
                else { ux = dx / d; uy = dy / d; }
                const push = (want - d) / 2;
                pts[i].x -= ux * push; pts[i].y -= uy * push;
                pts[j].x += ux * push; pts[j].y += uy * push;
                moved = true;
            }
        }
        if (!moved) break;
    }
    return pts;
}

/**
 * Scale and centre the arrangement to fill the frame. Clamping would pin crowded
 * bubbles to the edge; scaling preserves relative distances and scales a sparse
 * library up. Radii scale with the positions, since size is only a comparison.
 */
function fitToFrame(points, radii, margin = 0.98) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    points.forEach((p, i) => {
        x0 = Math.min(x0, p.x - radii[i]); x1 = Math.max(x1, p.x + radii[i]);
        y0 = Math.min(y0, p.y - radii[i]); y1 = Math.max(y1, p.y + radii[i]);
    });
    const w = x1 - x0, h = y1 - y0;
    if (!Number.isFinite(w) || !Number.isFinite(h)) return { points, radii };
    const s = Math.min(w > 1e-9 ? (2 * margin) / w : 1, h > 1e-9 ? (2 * margin) / h : 1);
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    return {
        points: points.map(p => ({ x: (p.x - cx) * s, y: (p.y - cy) * s })),
        radii: radii.map(r => r * s),
    };
}

// A region is named after its medoid, the member closest to the centroid. That
// costs nothing, never invents a subject, and draws identically every visit.
// Numbering is stripped by `cleanRegionLabel` (in `server/curriculumLabel.js`,
// re-exported here for the gates and tools).

// How well a title works as the name of a PLACE, independent of centrality.
// Penalties: a leftover figure, an instruction-length title, a too-short
// fragment.
function labelPenalty(cleaned) {
    let p = 0;
    if (/\d/.test(cleaned)) p += 0.02;
    if (cleaned.length > 46) p += 0.03;
    if (cleaned.length > 68) p += 0.04;
    if (cleaned.length < 6) p += 0.05;
    return p;
}

/**
 * Name the region. The medoid rule decides; this only breaks ties among the
 * effectively tied most-central members toward a title that reads as a name.
 * Penalties are smaller than the centrality spread across a region and larger
 * than across its top few.
 */
function pickLabel(region) {
    const scored = region.members
        .map(m => ({ m, centrality: dot(m.vec, region.centroid) }))
        .sort((a, b) => b.centrality - a.centrality)
        .slice(0, 15)
        .map(({ m, centrality }) => {
            const cleaned = cleanRegionLabel(m.title);
            return { m, cleaned, score: centrality - labelPenalty(cleaned) };
        });
    // Ties resolve by id via the stable sort above, so the same region always
    // gets the same name.
    let best = scored[0];
    for (const s of scored) if (s.score > best.score) best = s;
    return { label: best.cleaned, topicId: best.m.id };
}

function summarise(region, threshold, positions, lineage, namedLabel = null, nameSource = null) {
    // The map keeps the topic a plain label was read off until the region outgrows it.
    const kept = region.members.find(m => m.id === region.labelId);
    const { label: medoidLabel, topicId } = kept ? { label: cleanRegionLabel(kept.title), topicId: kept.id } : pickLabel(region);
    // A cached model-written name wins; otherwise the medoid stands, including
    // on every failure path. `labelSource` is provenance.
    const label = namedLabel || medoidLabel;
    const byProject = new Map();
    let proven = 0, learning = 0, untouched = 0, masterySum = 0;

    const topics = region.members.map((m, i) => {
        const p = byProject.get(m.project_id)
            || {
                id: m.project_id, name: m.project_name, color: m.project_color,
                start: m.project_start || null, count: 0, topics: 0,
            };
        p.count++;
        if (!m.is_heading) p.topics++;
        byProject.set(m.project_id, p);

        const sub = m.sub || null;
        // Topics are counted, as the course counts them: a heading has a place on the map and is none.
        if (!m.is_heading) {
            if (m.status === 'completed') proven++;
            // Cards met, or a topic skipped, are not a topic nobody has touched.
            else if (m.attempts > 0 || m.status === 'in_progress' || sub?.seen > 0 || sub?.closed > 0) learning++;
            else untouched++;
        }
        masterySum += m.mastery;

        return {
            id: m.id,
            // Numbering comes off EVERY name on the map: it states a position in
            // one course, which the atlas dissolves. Cleaning server-side keeps
            // the map, region list and topic card consistent. `cleanRegionLabel`
            // is idempotent, so a region named after this topic still matches.
            title: cleanRegionLabel(m.title),
            status: m.status,
            projectId: m.project_id,
            projectName: m.project_name,
            projectColor: m.project_color,
            mastery: m.mastery,
            attempts: m.attempts,
            // What is done under it (`subtreeProgress`), each field only when
            // non-empty, to keep the payload small.
            ...(sub?.cards > 0 ? { cards: sub.cards, seen: sub.seen } : {}),
            ...(!m.is_leaf && sub?.topics > 0 ? { topics: sub.topics, closed: sub.closed } : {}),
            ...(sub?.inCards ? { inCards: true } : {}),
            transferred: m.transferred_prior != null,
            // The nearest mapped ancestor and the drawn depth. Null parent = a
            // root, or the only mapped one of its line.
            parentId: lineage.get(m.id)?.parentId ?? null,
            depth: lineage.get(m.id)?.depth ?? 0,
            // A topic the course COUNTS (no non-note children), as opposed
            // to a section heading drawn on the map beside its topics.
            leaf: !!m.is_leaf,
            // When this topic was closed, or null. The journey is ordered by
            // this alone; a topic with no usable timestamp has no place in a
            // sequence.
            completedAt: m.completed_iso || null,
            // How representative this topic is of its region — the ordering
            // that makes an expanded region readable rather than alphabetical.
            centrality: Number(dot(m.vec, region.centroid).toFixed(4)),
            x: Number(positions[i].x.toFixed(5)),
            y: Number(positions[i].y.toFixed(5)),
        };
    }).sort((a, b) => b.centrality - a.centrality);

    return {
        id: region.id,
        label,
        /** Which member the name came from — the map's provenance, in one id. */
        labelTopicId: topicId,
        /**
         * Where this name came from: 'medoid' = read off the most central
         * topic, 'model' = written for this region, 'user' = typed by the
         * learner.
         */
        labelSource: namedLabel ? (nameSource === 'user' ? 'user' : 'model') : 'medoid',
        /**
         * The region's stable identity: the hash of the topics it started with
         * (`mapPlaces.js`). The client addresses a rename by it.
         */
        signature: region.key,
        /** What the medoid rule would have said, so a model name is auditable. */
        medoidLabel,
        /** Everything on it, headings too. */
        size: region.members.length,
        projects: [...byProject.values()].sort((a, b) => b.count - a.count),
        // A region drawing from more than one project is where the library
        // actually overlaps — the thing worth spotting on the map.
        crossProject: byProject.size > 1,
        mastery: {
            proven, learning, untouched,
            avg: region.members.length ? masterySum / region.members.length : 0,
        },
        isLandmark: region.members.length >= LANDMARK_MIN_SIZE,
        threshold,
        topics,
    };
}

const percent = (mastery) => Math.round(mastery * 100);

async function findBridges(regions, minSimilarity) {
    const bridges = [];
    // Bridges are found within a region: topics similar enough to bridge share
    // one, so cost is region size squared.
    // Proven side: over 0.85 on proving evidence, the bar transfer applies to a
    // source. "Completed" alone lends nothing.
    const provenMemo = new Map();
    const isProven = (t) => {
        if (!provenMemo.has(t.id)) {
            provenMemo.set(t.id, t.mastery >= 0.85 && estimateProven(t.id, 0.85));
        }
        return provenMemo.get(t.id);
    };
    for (const region of regions) {
        const m = region.members.length <= BRIDGE_SCAN_CAP
            ? region.members
            : [...region.members]
                .sort((a, b) => dot(b.vec, region.centroid) - dot(a.vec, region.centroid))
                .slice(0, BRIDGE_SCAN_CAP);
        for (let i = 0; i < m.length; i++) {
            for (let j = i + 1; j < m.length; j++) {
                if (m[i].project_id === m[j].project_id) continue;
                const sim = dot(m[i].vec, m[j].vec);
                if (sim < minSimilarity) continue;
                // Order the pair by what the learner can DO with it: a proven
                // side first; between equals, the higher estimate, compared in
                // whole percents (the precision of the cache key,
                // `drawnPrint`).
                const pi = isProven(m[i]), pj = isProven(m[j]);
                const iFirst = pi !== pj ? pi : percent(m[i].mastery) >= percent(m[j].mastery);
                const [a, b] = iFirst ? [m[i], m[j]] : [m[j], m[i]];
                bridges.push({
                    similarity: Number(sim.toFixed(4)),
                    proven: isProven(a),
                    a: { id: a.id, title: a.title, projectId: a.project_id, projectName: a.project_name, projectColor: a.project_color, status: a.status, mastery: a.mastery },
                    b: { id: b.id, title: b.title, projectId: b.project_id, projectName: b.project_name, projectColor: b.project_color, status: b.status, mastery: b.mastery },
                });
            }
        }
        await nextTick();
    }
    // Actionable first (a proven side is a head start waiting), then closest.
    return bridges
        .sort((x, y) => (Number(y.proven) - Number(x.proven)) || (y.similarity - x.similarity))
        .slice(0, MAX_BRIDGES);
}

// The cache key: what the atlas would draw. WHERE things go comes from the
// vectors (topics added or removed, re-embedding, an embedding-model switch).
// WHAT is drawn there is `drawnPrint`.
function signature(includeArchived = false) {
    let vectors = 0;
    try { vectors = db.prepare('SELECT COUNT(*) c FROM vec_nodes').get()?.c || 0; } catch (_) { }
    const sidecar = db.prepare(
        `SELECT COUNT(*) c, MAX(updated_at) m FROM node_embeddings`
    ).get() || {};
    return `${vectors}:${sidecar.c || 0}:${sidecar.m || ''}:${getEmbeddingConfig().model}:${drawnPrint(includeArchived)}`;
}

/**
 * Every value the page shows for the topics it can draw, at the precision it shows them,
 * and nothing else. Hashed as text: weighted sums can cancel, and a count says nothing
 * about which row a value sits on.
 *
 * Per topic (every non-note node of a course on the map, mapped or not, since a heading's
 * card counts what is UNDER it and a topic's place is found by walking up through unmapped
 * nodes): title, status, finish date, parent, role, course; mastery in whole percents and
 * whether it clears the 0.85 a bridge calls proven; answer count; transferred and
 * placement prior flags; how many agent claims lowered it; proving-answer count (only over
 * 0.85 with card or drill evidence, where the gate's replay decides the flag); cards held
 * and met. Per course: name, colour, status, kind, both dates, and the teaching switch.
 * Also the fitted BKT rates (`bkt_params`), which the replay runs on.
 *
 * So a rating on an already-met card, an estimate moving in its third decimal, or a card
 * text edit costs no rebuild.
 */
function drawnPrint(includeArchived) {
    const h = createHash('sha1');
    const [topics, courses, teaching] = drawnStatements();
    h.update(topics.get(includeArchived ? 1 : 0) || '');
    h.update('\n');
    h.update(courses.get(includeArchived ? 1 : 0) || '');
    h.update('\n');
    h.update(teaching.get() || '');
    return h.digest('hex').slice(0, 16);
}

let drawnSql = null;
function drawnStatements() {
    drawnSql ??= [
        db.prepare(
            `SELECT group_concat(
                    quote(n.id) || ',' || quote(n.status) || ',' || quote(n.completed_at) || ',' || quote(n.title)
                    || ',' || quote(n.parent_id) || ',' || quote(n.role) || ',' || quote(n.project_id)
                    || ',' || quote(ROUND(COALESCE(nm.mastery_score, 0) * 100)) || ',' || quote(COALESCE(nm.mastery_score, 0) >= 0.85)
                    || ',' || quote(COALESCE(nm.total_attempts, 0)) || ',' || quote(nm.transferred_prior IS NOT NULL)
                    || ',' || quote(nm.placement_prior IS NOT NULL)
                    || ',' || quote(COALESCE(mc.lowered, 0))
                    || ',' || quote(CASE WHEN ev.practice AND COALESCE(nm.mastery_score, 0) >= 0.85 THEN ev.proving END)
                    || ',' || quote(COALESCE(fc.cards, 0)) || ',' || quote(COALESCE(fc.seen, 0)),
                    char(10) ORDER BY n.id)
             FROM live_nodes n
             JOIN live_projects p ON p.id = n.project_id
             LEFT JOIN node_mastery nm ON nm.node_id = n.id
             LEFT JOIN (SELECT node_id, COUNT(*) AS cards,
                               SUM(review_count > 0 AND last_reviewed IS NOT NULL) AS seen
                        FROM live_flashcards flashcards GROUP BY node_id) fc ON fc.node_id = n.id
             LEFT JOIN (SELECT node_id, COUNT(*) AS lowered FROM mastery_claims
                        WHERE correct = 0 AND mastery_after < mastery_before
                        GROUP BY node_id) mc ON mc.node_id = n.id
             LEFT JOIN (SELECT node_id, SUM(${PROVING_EVIDENCE_SQL}) AS proving,
                               MAX(${PRACTICE_EVIDENCE_SQL}) AS practice
                        FROM mastery_evidence GROUP BY node_id) ev ON ev.node_id = n.id
             WHERE n.is_note = 0 AND (? OR COALESCE(p.status, 'active') != 'archived')`).pluck(),
        db.prepare(
            `SELECT group_concat(
                    quote(id) || ',' || quote(name) || ',' || quote(color) || ',' || quote(status)
                    || ',' || quote(kind) || ',' || quote(start_date) || ',' || quote(created_at),
                    char(10) ORDER BY id)
             FROM live_projects projects WHERE ? OR COALESCE(status, 'active') != 'archived'`).pluck(),
        db.prepare(
            `SELECT group_concat(quote(key) || ',' || quote(value), char(10) ORDER BY key)
             FROM settings WHERE key GLOB 'teach_topics_*' OR key = 'bkt_params'`).pluck(),
    ];
    return drawnSql;
}

/** Topics the map would draw if every one had a vector. */
const countTopics = () => db.prepare(
    `SELECT COUNT(*) c FROM live_nodes n JOIN live_projects p ON p.id = n.project_id
     WHERE n.is_note = 0 AND ${TOPIC_NODE}`
).get()?.c || 0;

let cache = { key: null, value: null };
/** Goes up when places or names change, which the key does not say: a build begun before is not kept. */
let edition = 0;
let drawnSignatures = null;

/** `off`: this computer makes no vectors at all, so waiting for the map to fill is no use. */
function unavailable(reason, off = false) {
    return {
        available: false, reason, ...(off && { off }),
        stats: { topics: 0, mapped: 0, projects: 0, regions: 0, proven: 0, learning: 0, untouched: 0 },
        regions: [], bridges: [],
    };
}

/**
 * A whole layout: the regions, where each lies on the globe (`u`, three components,
 * `server/globe.js`) and where each topic lies inside its region (`off`, in radii of it).
 */
async function layoutAfresh(topics, threshold) {
    const { regions, seedCapped } = await buildRegions(topics, threshold);
    const globe = await globeLayout(regions);
    const flat = flatLayout(regions);
    for (let i = 0; i < regions.length; i++) {
        const r = regions[i], at = flat.placed[i], radius = flat.sized[i];
        const packed = packInside(layoutMembers(r, at, radius), at, radius, dotRadiusOf(r, radius));
        r.u = globe.dirs[i];
        r.off = new Map(r.members.map((m, k) => [m.id, [(packed[k].x - at.x) / radius, (packed[k].y - at.y) / radius]]));
        if (i % 8 === 7) await nextTick();
    }
    await gatherCourses(regions);
    return { regions, threshold, seedCapped };
}

/** The inside of one new region, laid out like the rest: each topic's place in radii of it. */
function arrangeRegion(region) {
    const at = { x: 0, y: 0 };
    const packed = packInside(layoutMembers(region, at, 1), at, 1, 0.55 / Math.sqrt(region.members.length));
    return new Map(region.members.map((m, k) => [m.id, [packed[k].x, packed[k].y]]));
}

const dotRadiusOf = (region, radius) =>
    Math.max(0.003, Math.min(0.02, radius / Math.sqrt(region.members.length) * 0.55));

/** The regions as bubbles on a flat canvas: where each lies and how wide it is. */
function flatLayout(regions) {
    // Radius scales with the SQUARE ROOT of the topic count, so drawn area
    // tracks size. The constant is derived from the library: together the
    // bubbles cover a fixed share of the canvas (INK_SHARE), however many there
    // are.
    const inked = regions.reduce((a, r) => a + r.members.length, 0) || 1;
    const unit = Math.sqrt((INK_SHARE * 4) / (Math.PI * inked));
    const radii = regions.map(r => Math.max(MIN_RADIUS, Math.min(MAX_RADIUS, unit * Math.sqrt(r.members.length))));
    const fitted = fitToFrame(relax(layoutRegions(regions), radii), radii);
    return { placed: fitted.points, sized: fitted.radii };
}

/**
 * The map at another similarity than the library's own (`?similarity=`, a tuning aid): laid
 * out for this one answer. The stored map is neither read nor changed.
 */
async function drawApart(topics, threshold) {
    const { regions, seedCapped } = await layoutAfresh(topics, threshold);
    const caps = capsFor(regions.map(r => r.u), regions.map(r => r.members.length));
    const keys = regionKeys(regions);
    return { regions: regions.map((r, i) => ({ ...r, id: i, key: keys[i], cap: caps[i] })), threshold, seedCapped };
}

/**
 * One build at a time per set of options: a second caller arriving mid-build
 * joins the first. Keyed on the options AND the progress signature, so a request
 * after a topic was finished does not join a build that read the library before
 * it; and on the edition, so one that comes while the map is drawn again does not
 * join a build of the old map. A second redraw does join the first, whatever was
 * finished since: the page asks again when the first takes longer than it can wait.
 *
 * @param {object} [opts]
 * @param {number} [opts.regionSimilarity] override the derived region threshold
 * @param {boolean} [opts.includeArchived]
 * @param {boolean} [opts.refresh] rebuild even if the cache is warm
 * @param {boolean} [opts.redraw] lay the whole map out again: every place moves
 * @param {boolean} [opts.names] false: ask no model for region names now. The next
 *   build asked for without it does, also one answered from the cache.
 */
const inflight = new Map();
const redrawKey = (/** @type {boolean | undefined} */ archived) => `redraw|${!!archived}`;
/** The presses the map was drawn again for since the server started. */
const pressesDone = new Set();

/** The naming a build with `names: false` left for the next one, or null. @type {(() => void) | null} */
let namesOwed = null;

export function buildAtlas(opts = {}) {
    const built = joinBuild(opts);
    // On the side: whoever joins a running build gets that same promise back.
    if (opts.names !== false) built.then((map) => {
        if (!map.available) return; // its topics may be gone; the next map drawn replaces them
        const name = namesOwed;
        namesOwed = null;
        name?.();
    }, () => { /* the caller hears of a failed build */ });
    return built;
}

function joinBuild(opts) {
    // Read once per request. Synchronous, so it holds the event loop while it
    // runs.
    const sig = signature(!!opts.includeArchived);
    const key = opts.redraw ? redrawKey(opts.includeArchived)
        : `${sig}|${opts.regionSimilarity ?? null}|${!!opts.includeArchived}|${!!opts.refresh}|${edition}`;
    const running = inflight.get(key);
    if (running) return running;
    const promise = buildAtlasNow(opts, sig).finally(() => inflight.delete(key));
    inflight.set(key, promise);
    return promise;
}

async function buildAtlasNow({
    regionSimilarity = null,
    includeArchived = false,
    refresh = false,
    redraw = false,
    names: nameNow = true,
} = {}, sig) {
    // A library with no topics has nothing to map, whatever the model; that
    // is the reason to give, not the embedding model.
    if (!db.prepare('SELECT 1 FROM live_nodes n JOIN live_projects p ON p.id = n.project_id WHERE n.is_note = 0 LIMIT 1').get()) {
        return { ...unavailable('There is nothing to map yet.'), empty: true };
    }
    if (!vecAvailable) return unavailable('sqlite-vec is not loaded on this build, so topics are not mapped.', true);
    if (!embeddingReady()) return unavailable('Semantic search is switched off, so topics are not mapped.', true);

    const key = `${sig}|${regionSimilarity}|${includeArchived}`;
    if (!refresh && !redraw && cache.key === key && cache.value) return cache.value;
    // Whoever asks from here on waits for the new map.
    if (redraw) invalidateAtlas();
    let began = edition;

    let loaded = null;
    while (!loaded) {
        if (!vecTableExists('vec_nodes')) return unavailable('No topics have been mapped yet.');
        loaded = await loadTopics();
    }
    const { read: everything, unreadable, space } = loaded;
    const active = everything.filter(t => !t.archived);
    const topics = includeArchived ? everything : active;
    const totalTopics = db.prepare(
        `SELECT COUNT(*) c FROM live_nodes n JOIN live_projects p ON p.id = n.project_id
         WHERE n.is_note = 0 ${includeArchived ? '' : `AND COALESCE(p.status, 'active') != 'archived'`}`
    ).get()?.c || 0;

    if (topics.length === 0) {
        return unavailable('No topics have been mapped yet.');
    }

    // Where everything lies is stored; only new topics are seated (`mapPlaces.js`). Archived
    // courses have their places too, shown or not.
    const { regions, threshold, seedCapped } = regionSimilarity == null
        ? await placeTopics(everything, {
            space, archived: includeArchived, redraw, limit: MAX_REGIONS,
            waiting: () => countTopics() - everything.length - unreadable,
            layout: async (some) => layoutAfresh(some, await likenessIn(some)),
            likeness: likenessIn,
            arrange: arrangeRegion,
            labelOf: (r) => pickLabel(r).topicId,
        })
        : await drawApart(topics, regionSimilarity);
    // One that read the library after this was asked for may still have been drawn on the old map.
    if (redraw) { invalidateAtlas(); began = edition; }
    if (regions.length === 0) return unavailable('The mapped topics could not be read as vectors.');

    // Topics are not sent twice: the client places them on the globe from the flat
    // offsets, on the cap's tangent plane.
    const { placed, sized } = flatLayout(regions);

    // Names already earned for these regions. Pure SQLite: nothing on
    // the request path may wait on a model.
    const names = cachedNamesFor(regions);
    // One pass over the whole mapped set before the per-region loop: a topic's
    // nearest mapped ancestor is usually in a DIFFERENT region.
    const lineage = resolveLineage(topics);
    // What is done under each topic, read off the whole tree for the same
    // reason (a heading's topics can sit in any region). Regions hold these same
    // objects, so `summarise` finds it on each member.
    const progress = subtreeProgress(topics);
    for (const t of topics) t.sub = progress.get(t.id) || null;

    const summaries = [];
    for (let i = 0; i < regions.length; i++) {
        const r = regions[i];
        const dotRadius = dotRadiusOf(r, sized[i]);
        const positions = r.members.map(m => {
            const [x, y] = r.off.get(m.id);
            return { x: placed[i].x + x * sized[i], y: placed[i].y + y * sized[i] };
        });
        const named = names.get(i) || null;
        summaries.push({
            ...summarise(r, threshold, positions, lineage, named,
                named && nameModelFor(r.key) === USER_MODEL ? 'user' : 'model'),
            x: Number(placed[i].x.toFixed(5)),
            y: Number(placed[i].y.toFixed(5)),
            radius: Number(sized[i].toFixed(5)),
            topicRadius: Number(dotRadius.toFixed(5)),
            u: r.u.map(v => Number(v.toFixed(5))),
            cap: Number(r.cap.toFixed(5)),
        });
        if (i % 8 === 7) await nextTick();
    }
    summaries.sort((a, b) => b.size - a.size);

    const bridges = await findBridges(regions, TRANSFER_MIN_SIMILARITY);

    const stats = {
        topics: totalTopics,
        mapped: summaries.reduce((a, s) => a + s.size, 0),
        projects: new Set(topics.map(t => t.project_id)).size,
        regions: summaries.length,
        crossProjectRegions: summaries.filter(s => s.crossProject).length,
        proven: summaries.reduce((a, s) => a + s.mastery.proven, 0),
        learning: summaries.reduce((a, s) => a + s.mastery.learning, 0),
        untouched: summaries.reduce((a, s) => a + s.mastery.untouched, 0),
        // How many finishes can be placed in time, and how many cannot
        // (completed with no timestamp), so a shorter path is explained.
        dated: topics.filter(t => !!t.completed_iso).length,
        undated: topics.filter(t => !t.completed_iso && t.status === 'completed').length,
        // Reported so a coarse map is explainable and the query param can be
        // tuned.
        regionSimilarity: Number(threshold.toFixed(4)),
        regionCap: MAX_REGIONS,
        // True when EITHER ceiling bound the result: the seed cap on a library
        // with no structure, the region cap on one with too much.
        capped: summaries.length >= MAX_REGIONS || seedCapped,
        // The size a region must exceed before it is subdivided.
        regionSizeCap: Math.max(MIN_SPLIT_SIZE, Math.ceil(topics.length * REGION_SIZE_SHARE)),
        largestRegion: summaries[0]?.size || 0,
    };

    // What to study next: arithmetic over the vectors and statuses, no model
    // (`server/studyNext.js`). Courses under way are read off every finished
    // topic, embedded or not.
    const finishes = db.prepare(`
        SELECT n.project_id, MAX(strftime('%Y-%m-%dT%H:%M:%SZ', n.completed_at)) AS completed_iso
        FROM live_nodes n JOIN live_projects p ON p.id = n.project_id
        WHERE n.is_note = 0 AND n.status = 'completed'
          ${includeArchived ? '' : `AND COALESCE(p.status, 'active') != 'archived'`}
          AND ${TOPIC_NODE}
        GROUP BY n.project_id
    `).all();
    const next = await studyNext(regions, { finishes });

    const value = { available: true, reason: null, stats, regions: summaries, bridges, next, builtAt: new Date().toISOString() };
    // The build yields, so a write meanwhile can split the result. Answer with
    // it, but cache only if the library is still the one the key describes.
    if (edition === began && signature(includeArchived) === sig) {
        cache = { key, value, plain: regionSimilarity == null && !includeArchived };
        if (cache.plain) drawnSignatures = summaries.map(r => r.signature).filter(Boolean);
    }

    // Earn names for unnamed regions in the background on the shared vector
    // chain. Fire-and-forget: this request already answered with medoid labels,
    // names appear on the next build, and a naming sweep must never fail an atlas
    // request.
    // `onNamed` drops the atlas cache, because the cache key does not read region
    // names. It is a callback, not an import: regionNaming.js importing this
    // module back would be a cycle that `node --check` cannot see.
    const name = () => { scheduleRegionNaming(regions, { onNamed: () => invalidateAtlas() }); };
    namesOwed = nameNow ? null : name;
    if (nameNow) name();

    return value;
}

/**
 * Lay the whole map out again, on the learner's word: every region and topic may move. Names stay.
 *
 * `press` names the press it is for. A page that could not wait for the answer asks again with the
 * same name: one that is done is answered with its map, and only one that is not is drawn.
 */
export async function redrawAtlas({ includeArchived = false, press = '' } = {}) {
    if (pressesDone.has(press) && !inflight.has(redrawKey(includeArchived))) return buildAtlas({ includeArchived });
    const map = await buildAtlas({ includeArchived, redraw: true });
    if (press) pressesDone.add(press);
    return map;
}

/** Drop the cached atlas (used by the reindex endpoints). */
export function invalidateAtlas() {
    edition++;
    cache = { key: null, value: null };
}

/**
 * The signatures of the regions on the last atlas built with default options,
 * or null when none was built since the server started. Never builds: Settings
 * asks how many drawn regions the naming model gave up on. Kept apart from the
 * cache because a finished naming sweep drops the cache.
 */
export function drawnRegionSignatures() {
    return drawnSignatures;
}
