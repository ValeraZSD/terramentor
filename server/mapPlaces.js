// server/mapPlaces.js — the map keeps its places.
//
// A map laid out afresh from the vectors moves everything when one course is
// added, so the learner has to find their way again. Here the layout is stored:
// one row per region (where it lies on the globe) and one per topic (which region,
// and where inside it). A later build reads the rows and seats only what is new.
//
//   seat    a topic joins the region it is most like, beside the topics it is
//           most like. Nothing else inside that region moves.
//   found   three or more alike topics no region is like become a region of
//           their own, on free ground beside the regions they are most like.
//   cut     a region grown past the size limit becomes two where it lies.
//   join    past the limit on regions, the smallest goes to the one it is most like.
//
// Caps are never stored: they come from how many topics each region shows. A region
// may still be nudged when a neighbour grows or a new one needs the room; the new
// one takes nearly all of that push.
//
// The whole layout is drawn again in two cases only: the learner asks for it
// (`redraw`), or the embedding model changed and the old places mean nothing.
//
// The functions down to `growMap` are arithmetic without a database. `atlas.js`
// hands its own layout functions in, so this module does not import it back.

import db from './database.js';
import { regionSignature, nameModelFor, RENAME_GROWTH, USER_MODEL } from './regionNaming.js';
import { dot, normalizeInto } from './vectors.js';
import {
    CAP_GAP, angleBetween, capRadius, fibonacciSphere, moveAlong, scaleCaps, shortOfPole,
    spareTangent, tangentToward, worstOverlap,
} from './globe.js';

const nextTick = () => new Promise((resolve) => setImmediate(resolve));

/** The share of a push an existing region takes when a new one needs the room. */
const OLD_SHARE = 0.08;
/** Fewer alike topics than this are no region: they stay guests of the nearest one. */
export const MIN_FOUND = 3;
/** No region above this share of the topics, and none cut below this many (as `atlas.js` splits). */
const CUT_SHARE = 0.035;
const CUT_MIN = 24;
/** The fewest regions the limit may allow, however few the last whole layout had. */
export const MIN_REGION_LIMIT = 130;
/** A rewritten topic leaves its region when it is this far below the likeness that makes a region. */
const FAR_OUTSIDE = 0.1;
/** The share of the library that may still wait for a vector when a whole layout is stored. */
const MAX_WAITING = 0.1;
const SEPARATE_PASSES = 400;
/** Seats tried inside a region, and directions tried on the globe. */
const SEATS = 240;
const SPOTS = fibonacciSphere(6000);
const GOLDEN_ANGLE = 2.39996323;

function centroidOf(members) {
    const dim = members[0].vec.length;
    const c = new Float32Array(dim);
    for (const m of members) for (let d = 0; d < dim; d++) c[d] += m.vec[d];
    return normalizeInto(c) ? c : Float32Array.from(members[0].vec);
}

/** The most alike of `regions` (those with a centroid), and how alike. */
function nearestRegion(regions, vec) {
    let best = null, sim = -Infinity;
    for (const r of regions) {
        if (!r.centroid) continue;
        const s = dot(r.centroid, vec);
        if (s > sim) { sim = s; best = r; }
    }
    return { region: best, sim };
}

/** Three most alike of `items`, each weighed so that the closest one decides. */
function pullOf(items, simOf) {
    const near = items.map(item => ({ item, s: simOf(item) })).sort((a, b) => b.s - a.s).slice(0, 3);
    return near.map(n => ({ item: n.item, w: Math.max(0.02, n.s) ** 6 }));
}

/**
 * Put a topic inside a region, beside the members it is most like. Every seat of an
 * even net is tried; one that crowds a topic already there costs more. Offsets are in
 * radii of the region, so they hold whatever size it is drawn at.
 */
function seat(region, topic, loose = false) {
    const seated = region.members.filter(m => region.off.has(m.id));
    region.members.push(topic);
    region.size++;
    region.gained = true;
    if (loose) region.loose.add(topic.id);
    if (seated.length === 0) { region.off.set(topic.id, [0, 0]); return; }
    const pull = pullOf(seated, m => dot(m.vec, topic.vec));
    let x = 0, y = 0, sum = 0;
    for (const { item, w } of pull) {
        const o = region.off.get(item.id);
        x += o[0] * w; y += o[1] * w; sum += w;
    }
    x /= sum; y /= sum;
    const gap = 1.5 / Math.sqrt(region.members.length);
    let best = [x, y], least = Infinity;
    for (let i = 0; i < SEATS; i++) {
        const r = Math.sqrt((i + 0.5) / SEATS) * 0.95, a = i * GOLDEN_ANGLE;
        const px = Math.cos(a) * r, py = Math.sin(a) * r;
        let cost = Math.hypot(px - x, py - y);
        for (const m of seated) {
            if (cost >= least) break;
            const o = region.off.get(m.id);
            const d = Math.hypot(o[0] - px, o[1] - py);
            if (d < gap) cost += (gap - d) * 4;
        }
        if (cost < least) { least = cost; best = [px, py]; }
    }
    region.off.set(topic.id, best);
}

function unseat(region, topic) {
    region.lost = true;
    region.members = region.members.filter(m => m !== topic);
    region.size--;
    region.off.delete(topic.id);
    region.loose.delete(topic.id);
}

/** Free ground for a new region: beside the three it is most like, off its neighbours and off the poles. */
function findSpot(regions, made) {
    const known = regions.filter(r => r.centroid && r.u);
    if (known.length === 0) return [0, 1, 0];
    const pull = pullOf(known, r => dot(r.centroid, made.centroid));
    let best = null, least = Infinity;
    for (const p of SPOTS) {
        let cost = 0;
        for (const { item, w } of pull) cost += (w / pull[0].w) * angleBetween(p, item.u);
        cost += Math.max(0, shortOfPole(Math.asin(p[2]), made.cap)) * 12;
        for (const r of regions) {
            if (cost >= least) break;
            const over = (r.cap + made.cap) * CAP_GAP + 0.02 - angleBetween(p, r.u);
            if (over > 0) cost += over * 12;
        }
        if (cost < least) { least = cost; best = p; }
    }
    return best;
}

/** Two tangents at `u`, the pair the client draws a region's offsets on. */
function tangents(u) {
    const e1 = spareTangent(u, 0);
    const e2 = spareTangent(u, Math.PI / 2);
    return [e1, e2];
}

/** Two groups of a region's members, each around one of its extremes; null when they will not part. */
function halves(region) {
    const farthest = (vec) => {
        let pick = region.members[0], least = Infinity;
        for (const m of region.members) { const s = dot(m.vec, vec); if (s < least) { least = s; pick = m; } }
        return pick;
    };
    const first = farthest(region.centroid);
    let a = first.vec, b = farthest(first.vec).vec, one = [], two = [];
    for (let i = 0; i < 4; i++) {
        one = []; two = [];
        for (const m of region.members) (dot(m.vec, a) >= dot(m.vec, b) ? one : two).push(m);
        if (one.length === 0 || two.length === 0) return null;
        a = centroidOf(one); b = centroidOf(two);
    }
    return Math.min(one.length, two.length) < MIN_FOUND ? null : [one, two];
}

/**
 * Cut one region in two where it lies: each half stays on its own side, and the half
 * holding more of the earlier members stays the region it was (row, name, label).
 */
function cutRegion(region, parts, isNew) {
    const [e1, e2] = tangents(region.u);
    const old = (ms) => ms.filter(m => !isNew(m)).length;
    if (old(parts[1]) > old(parts[0])) parts.reverse();
    const made = parts.map((members, i) => {
        const at = members.map(m => region.off.get(m.id));
        const mx = at.reduce((s, o) => s + o[0], 0) / at.length;
        const my = at.reduce((s, o) => s + o[1], 0) / at.length;
        const reach = Math.max(0.2, ...at.map(o => Math.hypot(o[0] - mx, o[1] - my)));
        const away = Math.hypot(mx, my);
        const t = away > 1e-9
            ? [0, 1, 2].map(k => (e1[k] * mx + e2[k] * my) / away)
            : spareTangent(region.u, i * Math.PI);
        return {
            ...(i === 0 ? region : { id: null, key: null, labelId: null, labelSize: 0 }),
            members,
            size: members.length,
            centroid: centroidOf(members),
            old: region.old,
            gained: true,
            u: moveAlong(region.u, t, away * region.cap),
            off: new Map(members.map((m, k) => [m.id, [(at[k][0] - mx) / reach * 0.95, (at[k][1] - my) / reach * 0.95]])),
            loose: new Set(members.filter(m => region.loose.has(m.id)).map(m => m.id)),
        };
    });
    // Topics the build could not load (in the bin, say) stay with the row they are stored under.
    made[0].size += region.size - region.members.length;
    return made;
}

/** Past the limit, the smallest region goes to the one it is most like, member by member. */
function joinSmallest(regions) {
    const live = regions.filter(r => r.centroid);
    if (live.length < 2) return false;
    let small = live[0];
    for (const r of live) if (r.members.length < small.members.length) small = r;
    regions.splice(regions.indexOf(small), 1);
    const { region: host } = nearestRegion(regions, small.centroid);
    // The larger region's name stands, unless only the smaller was named by the learner.
    const byLearner = (r) => !!r.key && nameModelFor(r.key) === USER_MODEL;
    if (byLearner(small) && !byLearner(host)) {
        host.key = small.key; host.labelId = small.labelId; host.labelSize = small.labelSize;
    }
    for (const m of small.members) seat(host, m, small.loose.has(m.id));
    host.centroid = centroidOf(host.members);
    return true;
}

/**
 * Push overlapping regions apart. Between an existing and a new one the new one gives
 * way; no region is pushed nearer a pole than its land may lie.
 */
async function separateRegions(regions) {
    const allowed = regions.map(r => Math.max(0, r.old ? shortOfPole(Math.asin(Math.max(-1, Math.min(1, r.u[2]))), r.cap) : 0));
    const keepOffPole = (r, i) => {
        const short = shortOfPole(Math.asin(Math.max(-1, Math.min(1, r.u[2]))), r.cap) - allowed[i];
        if (short <= 0) return;
        const away = tangentToward(r.u, [0, 0, r.u[2] > 0 ? 1 : -1]);
        if (away) r.u = moveAlong(r.u, away, -short);
    };
    for (let pass = 0; pass < SEPARATE_PASSES; pass++) {
        let moved = false;
        for (let i = 0; i < regions.length; i++) {
            for (let j = i + 1; j < regions.length; j++) {
                const A = regions[i], B = regions[j];
                const want = (A.cap + B.cap) * CAP_GAP;
                const have = angleBetween(A.u, B.u);
                if (have >= want) continue;
                const push = want - have;
                const share = A.old === B.old ? 0.5 : A.old ? OLD_SHARE : 1 - OLD_SHARE;
                const toB = tangentToward(A.u, B.u), toA = tangentToward(B.u, A.u);
                if (toA && toB) {
                    A.u = moveAlong(A.u, toB, -push * share);
                    B.u = moveAlong(B.u, toA, -push * (1 - share));
                } else {
                    // The same point has no direction away from itself; one is taken from the indices.
                    const t = spareTangent(A.u, i * GOLDEN_ANGLE + j);
                    A.u = moveAlong(A.u, t, push * share);
                    B.u = moveAlong(B.u, t, -push * (1 - share));
                }
                keepOffPole(A, i); keepOffPole(B, j);
                moved = true;
            }
        }
        if (!moved) return;
        if (pass % 4 === 3) await nextTick();
    }
}

/** Every region's cap for the number of topics it holds: one common scale, the largest at which none overlap. */
export function capsFor(dirs, counts) {
    const total = counts.reduce((a, c) => a + c, 0);
    const caps = counts.map(c => capRadius(c, total));
    const worst = worstOverlap(dirs, caps);
    if (worst <= 1 || !Number.isFinite(worst)) return caps;
    let fits = 1 / (worst * worst), over = 1;
    for (let i = 0; i < 12; i++) {
        const s = (fits + over) / 2;
        if (worstOverlap(dirs, scaleCaps(caps, s)) <= 1) fits = s; else over = s;
    }
    return scaleCaps(caps, fits);
}

/**
 * Seat new topics on an existing map. Returns the regions, in place of the ones given;
 * `regions` is not to be used afterwards.
 *
 * @param {object[]} regions `{ id, key, u, labelId, labelSize, size, members, off, loose }`
 * @param {{id:number, vec:Float32Array}[]} fresh topics with no place, in id order
 * @param {{threshold:number, limit:number, arrange:(region:object)=>Map<number, number[]>}} opts
 *   `arrange` lays out the inside of a region that has no places yet
 */
export async function growMap(regions, fresh, { threshold, limit, arrange }) {
    const newIds = new Set(fresh.map(t => t.id));
    let map = regions.map(r => ({ ...r, old: true, gained: false, centroid: r.members.length ? centroidOf(r.members) : null }));

    const strays = [];
    for (let i = 0; i < fresh.length; i++) {
        const { region, sim } = nearestRegion(map, fresh[i].vec);
        if (region && sim >= threshold) seat(region, fresh[i]);
        else strays.push({ topic: fresh[i], host: null });
        if (i % 64 === 63) await nextTick();
    }

    // Earlier guests are asked again: a course that arrives in small batches would otherwise
    // never found its own region, two topics at a time.
    const made = [];
    if (strays.length) {
        for (const r of map) for (const m of r.members) if (r.loose.has(m.id)) strays.push({ topic: m, host: r });
        const groups = [];
        for (const s of strays) {
            let best = null, sim = -Infinity;
            for (const g of groups) { const v = dot(g.centroid, s.topic.vec); if (v > sim) { sim = v; best = g; } }
            if (best && sim >= threshold) { best.list.push(s); best.centroid = centroidOf(best.list.map(x => x.topic)); }
            else groups.push({ list: [s], centroid: Float32Array.from(s.topic.vec) });
        }
        const guests = [];
        for (const g of groups) {
            // A first map can have no region to be a guest of.
            if (g.list.length < MIN_FOUND && (map.length || groups.length > 1)) { guests.push(...g.list); continue; }
            for (const s of g.list) if (s.host) unseat(s.host, s.topic);
            const members = g.list.map(s => s.topic);
            const region = {
                id: null, key: null, labelId: null, labelSize: 0, old: false, gained: true,
                members, size: members.length, centroid: centroidOf(members), loose: new Set(), off: new Map(), u: null, cap: 0,
            };
            region.off = arrange(region);
            made.push(region);
        }
        // Every group too small and nothing on the map: the largest one founds it.
        for (const s of guests) {
            if (s.host) continue;
            const { region } = nearestRegion([...map, ...made], s.topic.vec);
            if (region) seat(region, s.topic, true);
            else {
                const alone = {
                    id: null, key: null, labelId: null, labelSize: 0, old: false, gained: true,
                    members: [s.topic], size: 1, centroid: Float32Array.from(s.topic.vec), loose: new Set(),
                    off: new Map([[s.topic.id, [0, 0]]]), u: null, cap: 0,
                };
                made.push(alone);
            }
        }
        await nextTick();
    }

    // A region all of whose topics left has nothing to stand for.
    map = map.filter(r => r.size > 0);
    const total = [...map, ...made].reduce((a, r) => a + r.size, 0);
    const size = (r) => { r.cap = capRadius(r.size, total); };
    map.forEach(size);
    made.sort((a, b) => b.size - a.size);
    for (const r of made) {
        size(r);
        r.u = findSpot(map, r);
        map.push(r);
        await nextTick();
    }
    for (const r of map) if (r.gained || r.lost) r.centroid = r.members.length ? centroidOf(r.members) : null;

    while (map.length > limit && joinSmallest(map)) await nextTick();

    // Only what grew is cut. A region the whole layout left large stays as it was.
    const most = Math.max(CUT_MIN, Math.ceil(total * CUT_SHARE));
    const large = map.filter(r => r.gained && r.members.length > most);
    while (large.length && map.length < limit) {
        const r = large.pop();
        const parts = halves(r);
        if (!parts) continue;
        size(r);
        const two = cutRegion(r, parts, m => newIds.has(m.id));
        map.splice(map.indexOf(r), 1, ...two);
        large.push(...two.filter(p => p.members.length > most));
        await nextTick();
    }

    map.forEach(size);
    await separateRegions(map);
    return map;
}

// ---- the stored map ------------------------------------------------------------

const settingOf = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;

/** Which vectors the places were worked out from: the model that wrote them, and their length. */
const spaceOf = (topics) => ({ model: settingOf('embedding_space'), dim: topics[0]?.vec.length || 0 });

/** A library older than the stored space has none on record, which says nothing about the vectors. */
const sameSpace = (state, space) => state.dim === space.dim
    && (state.space === null || space.model === null || state.space === space.model);

/** The stored map over the topics at hand, or null when nothing is stored for any of them. */
function readMap(topics) {
    const state = db.prepare('SELECT space, dim, limit_regions, seed_capped FROM map_state WHERE id = 1').get();
    if (!state) return null;
    const regions = new Map(db.prepare('SELECT id, signature, ux, uy, uz, label_node_id, label_size FROM map_regions ORDER BY id').all()
        .map(r => [r.id, {
            id: r.id, key: r.signature, u: [r.ux, r.uy, r.uz], labelId: r.label_node_id, labelSize: r.label_size,
            size: 0, members: [], off: new Map(), loose: new Set(),
        }]));
    const byId = new Map(topics.map(t => [t.id, t]));
    const hashes = new Map();
    for (const p of db.prepare('SELECT node_id, region_id, x, y, loose, text_hash FROM map_places ORDER BY node_id').all()) {
        const region = regions.get(p.region_id);
        if (!region) continue;
        // A topic in the bin, or of an archived course, keeps its place and its share of the
        // ground for when it comes back.
        region.size++;
        const topic = byId.get(p.node_id);
        if (!topic) continue;
        region.members.push(topic);
        region.off.set(p.node_id, [p.x, p.y]);
        if (p.loose) region.loose.add(p.node_id);
        hashes.set(p.node_id, p.text_hash);
    }
    return hashes.size ? { state, regions: [...regions.values()].filter(r => r.size > 0), hashes } : null;
}

/** Keep the topic a plain label was read off until the region has outgrown it. */
function keepLabels(regions, labelOf) {
    for (const r of regions) {
        if (!r.members.length) continue;
        const size = r.members.length;
        if (r.members.some(m => m.id === r.labelId) && size < r.labelSize * RENAME_GROWTH) continue;
        r.labelId = labelOf(r);
        r.labelSize = size;
    }
}

/**
 * A key for every region without one: the hash of the topics it starts with. It holds for good,
 * and `region_names` keeps the region's name under it.
 */
export function regionKeys(regions) {
    const taken = new Set(regions.map(r => r.key).filter(Boolean));
    return regions.map(r => {
        if (r.key) return r.key;
        const ids = r.members.map(m => m.id);
        let key = regionSignature(ids);
        for (let salt = 1; taken.has(key); salt++) key = regionSignature([...ids, -salt]);
        taken.add(key);
        return key;
    });
}

const writeMap = db.transaction((regions, state, { whole }) => {
    const exists = db.prepare('SELECT 1 FROM nodes WHERE id = ?').pluck();
    if (whole) db.prepare('DELETE FROM map_regions').run();
    // Two regions may swap a key in one pass, so the old ones step aside first.
    else db.prepare(`UPDATE map_regions SET signature = 'was:' || id`).run();
    const putRegion = db.prepare(`
        INSERT INTO map_regions (id, signature, ux, uy, uz, label_node_id, label_size) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET signature = excluded.signature, ux = excluded.ux, uy = excluded.uy, uz = excluded.uz,
            label_node_id = excluded.label_node_id, label_size = excluded.label_size`);
    const putPlace = db.prepare(`
        INSERT INTO map_places (node_id, region_id, x, y, loose, text_hash) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(node_id) DO UPDATE SET region_id = excluded.region_id, x = excluded.x, y = excluded.y,
            loose = excluded.loose, text_hash = excluded.text_hash`);
    for (const r of regions) {
        putRegion.run(r.id, r.key, ...r.u, r.labelId, r.labelSize);
    }
    for (const r of regions) {
        for (const m of r.members) {
            // Deleted while the map was being worked out.
            if (!exists.get(m.id)) continue;
            putPlace.run(m.id, r.id, ...r.off.get(m.id), r.loose.has(m.id) ? 1 : 0, m.text_hash ?? null);
        }
    }
    const kept = new Set(regions.map(r => r.id));
    const drop = db.prepare('DELETE FROM map_regions WHERE id = ?');
    for (const id of db.prepare('SELECT id FROM map_regions').pluck().all()) if (!kept.has(id)) drop.run(id);
    db.prepare(`
        INSERT INTO map_state (id, space, dim, limit_regions, seed_capped) VALUES (1, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET space = excluded.space, dim = excluded.dim,
            limit_regions = excluded.limit_regions, seed_capped = excluded.seed_capped`)
        .run(state.space, state.dim, state.limit_regions, state.seed_capped);
});

/**
 * After a whole layout, a region made of mostly the same topics as an earlier one is that
 * region again: it takes over the key, and with it the name.
 */
function takeOverKeys(regions, earlier) {
    if (!earlier) return;
    const homeOf = new Map();
    for (const r of earlier.regions) for (const m of r.members) homeOf.set(m.id, r);
    const claims = [];
    for (const r of regions) {
        const shared = new Map();
        for (const m of r.members) { const was = homeOf.get(m.id); if (was) shared.set(was, (shared.get(was) || 0) + 1); }
        for (const [was, n] of shared) if (n * 2 > r.members.length && n * 2 > was.members.length) claims.push({ r, was, n });
    }
    for (const { r, was } of claims) r.key = was.key;
}

let chain = Promise.resolve();

/**
 * The regions to draw, each with its stored place; new topics are seated and saved first.
 * One at a time: two builds seating the same topics would each write their own answer.
 *
 * @param {object[]} topics every topic to draw that has a vector; `archived` marks one of an archived course
 * @param {object} opts
 * @param {boolean} opts.redraw lay the whole map out again
 * @param {number} opts.threshold the likeness that makes a region
 * @param {() => number} opts.waiting how many topics have no vector yet
 * @param {(topics:object[]) => Promise<object>} opts.layout a whole layout: `{ regions, seedCapped }`,
 *   each region with `members`, `centroid`, `u` and `off`
 * @param {(region:object) => Map<number, number[]>} opts.arrange
 * @param {(region:object) => number} opts.labelOf the topic a region's plain label is read off
 * @returns {Promise<{ regions: object[], seedCapped: boolean, limit: number }>}
 */
export function placeTopics(topics, opts) {
    const run = chain.then(() => placeNow(topics, opts));
    chain = run.catch(() => { });
    return run;
}

async function placeNow(topics, { redraw, threshold, waiting, layout, arrange, labelOf }) {
    const space = spaceOf(topics);
    const stored = readMap(topics);
    const moved = !!stored && !sameSpace(stored.state, space);
    // Most of the library still has no vector: a layout of the rest would be kept for good.
    const early = () => waiting() > MAX_WAITING * topics.length;

    let regions, state, whole = false;
    if (redraw || !stored || (moved && !early())) {
        // Archived topics never shape the map: they are seated on it, the first time they are shown.
        const active = topics.filter(t => !t.archived);
        const drawn = await layout(active.length ? active : topics);
        regions = drawn.regions.map((r, id) => ({
            id, key: null, u: r.u, labelId: null, labelSize: 0, size: r.members.length,
            members: r.members, off: r.off, loose: new Set(),
        }));
        takeOverKeys(regions, stored);
        state = {
            space: space.model, dim: space.dim, seed_capped: drawn.seedCapped ? 1 : 0,
            limit_regions: Math.max(MIN_REGION_LIMIT, regions.length),
        };
        whole = true;
    } else {
        regions = stored.regions;
        state = { ...stored.state, space: stored.state.space ?? space.model };
    }

    let changed = whole;
    // Vectors of another model cannot be compared with the regions, so nothing is seated meanwhile.
    if (whole || !moved) {
        const homes = new Set(regions.flatMap(r => r.members.map(m => m.id)));
        const fresh = topics.filter(t => !homes.has(t.id));
        if (!whole) {
            const { out, rewritten } = takeOutRewritten(regions, stored.hashes, threshold);
            fresh.push(...out);
            changed = rewritten;
        }
        if (fresh.length) {
            fresh.sort((a, b) => a.id - b.id);
            regions = await growMap(regions, fresh, { threshold, limit: state.limit_regions, arrange });
            changed = true;
        }
    }

    // One order whether the regions were just worked out or read back.
    for (const r of regions) {
        r.members.sort((x, y) => x.id - y.id);
        r.centroid = r.members.length ? centroidOf(r.members) : null;
    }
    if (changed) {
        let nextId = regions.reduce((most, r) => Math.max(most, r.id ?? -1), -1) + 1;
        for (const r of regions) r.id ??= nextId++;
        keepLabels(regions, labelOf);
        regionKeys(regions).forEach((key, i) => { regions[i].key = key; });
        // A first layout of a half-indexed library is drawn, and worked out again next time.
        if (!whole || redraw || !early()) {
            try {
                writeMap(regions, state, { whole });
            } catch (err) {
                // The picture is still right; it is worked out again on the next build.
                console.error(`[Atlas] the map's places could not be saved: ${err.message}`);
            }
        }
    }

    // A region whose topics are all hidden or in the bin keeps its ground and is not drawn.
    const view = regions.filter(r => r.members.length).sort((a, b) => a.id - b.id);
    const caps = capsFor(view.map(r => r.u), view.map(r => r.members.length));
    view.forEach((r, i) => { r.cap = caps[i]; });
    return { regions: view, seedCapped: !!state.seed_capped, limit: state.limit_regions };
}

/**
 * Topics whose text changed since they were seated and which now belong elsewhere ("New
 * topic", since given a real name). Taken out of their region, to be seated like a new one.
 * One that still fits stays where it is. A hash is missing while a topic is indexed again,
 * which says nothing about its text.
 */
function takeOutRewritten(regions, hashes, threshold) {
    const out = [];
    let rewritten = false;
    const known = regions.filter(r => r.members.length).map(r => ({ region: r, centroid: centroidOf(r.members) }));
    for (const { region, centroid } of known) {
        for (const m of [...region.members]) {
            const was = hashes.get(m.id);
            if (!m.text_hash) { m.text_hash = was; continue; }
            if (m.text_hash === was) continue;
            rewritten = true;
            if (!was) continue;
            // A region of one is that topic's own ground, whatever it is called now.
            if (region.members.length === 1) continue;
            const here = dot(centroid, m.vec);
            const elsewhere = Math.max(...known.map(k => (k.region === region ? -Infinity : dot(k.centroid, m.vec))));
            if (here >= threshold - FAR_OUTSIDE || elsewhere <= here) continue;
            unseat(region, m);
            out.push(m);
        }
    }
    return { out, rewritten };
}
