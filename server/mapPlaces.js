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
//           their own, on free ground beside the regions they are most like and
//           the lands of their own course, where those are about as like them.
//   home    a topic that came before its course had land goes to that land once it has,
//           if that is more like it; one that waited as a guest waits there instead.
//           Only what came while the course was being written, or in this build.
//   cut     a region grown past the size limit becomes two where it lies.
//   join    past the limit on regions, a small one goes to the neighbour it is most like;
//           where no two such lie side by side, the new topics stay guests instead.
//
// Caps are never stored: they come from how many topics each region shows. A region
// may still be nudged when a neighbour grows or a new one needs the room; the new
// one takes nearly all of that push.
//
// The whole layout is drawn again in two cases only: the learner asks for it
// (`redraw`), or the embedding model changed and the old places mean nothing. A course's
// lands are kept together there too (`gatherCourses`).
//
// The functions down to `growMap` are arithmetic without a database. `atlas.js`
// hands its own layout functions in, so this module does not import it back.

import db from './database.js';
import { TOPIC_NODE } from './nodeRole.js';
import { regionSignature, nameModelFor, RENAME_GROWTH, USER_MODEL } from './regionNaming.js';
import { dot, normalizeInto } from './vectors.js';
import { k, learnerError } from './clientError.js';
import {
    CAP_GAP, angleBetween, capRadius, faceTheReader, fibonacciSphere, moveAlong, scaleCaps, shortOfPole,
    spareTangent, tangentToward, worstOverlap,
} from './globe.js';

const nextTick = () => new Promise((resolve) => setImmediate(resolve));
/** Lets the server answer others once the arithmetic has held it this long. */
const HOLD_MS = 12;
let heldSince = 0;
async function breathe() {
    if (performance.now() - heldSince < HOLD_MS) return;
    await nextTick();
    heldSince = performance.now();
}

/** The share of a push an existing region takes when a new one needs the room. */
const OLD_SHARE = 0.08;
/** What new land at a pole costs, as radians further from the regions it is most like. */
const HIGH_LAND = 2;
/** Fewer alike topics than this are no region: they stay guests of the nearest one. */
export const MIN_FOUND = 3;
/** No region above this share of the topics, and none cut below this many (as `atlas.js` splits). */
const CUT_SHARE = 0.035;
const CUT_MIN = 24;
/** Two topics are less alike than a topic and the middle of its subject, so a pair is asked a little less. */
const PAIR_SLACK = 0.04;
/** The share of a region's topics, those least like it, that may not say where it is cut. */
const CUT_TRIM = 0.1;
/** A rewritten topic leaves its region when it is this far below the likeness that makes a region. */
const FAR_OUTSIDE = 0.1;
/** A land of the topic's own course may be this much less like it than the likeliest one and still count. */
const OWN_SLACK = 0.12;
/** What a gap to the course's own land costs, against the way to the regions it is most like. */
const APART = 8;
/** Two regions lie side by side when their middles are at most this many times as far apart as they would be touching. */
const BESIDE = 1.5;
/** Two lands of a course are one place when the sea between them is at most this wide, in radians. */
const NEXT_TO = 0.1;
/** How often a whole layout is asked for lands that lie away from their course. */
const GATHER_ROUNDS = 3;
/** The share of the library that may still wait for a vector when a whole layout is stored. */
const MAX_WAITING = 0.1;
const SEPARATE_PASSES = 400;
/** Seats tried inside a region, and directions tried on the globe. */
const GOLDEN_ANGLE = 2.39996323;
const SEATS = Array.from({ length: 240 }, (_, i) => {
    const r = Math.sqrt((i + 0.5) / 240) * 0.95, a = i * GOLDEN_ANGLE;
    return [Math.cos(a) * r, Math.sin(a) * r];
});
/** The seats by where they lie, `SEAT_ROW` squares a side over -1..1: a topic is asked about the seats near it only. */
const SEAT_ROW = 16;
const SEATS_AT = Array.from({ length: SEAT_ROW * SEAT_ROW }, () => []);
const seatSquare = (v) => Math.max(0, Math.min(SEAT_ROW - 1, Math.floor((v + 1) / 2 * SEAT_ROW)));
SEATS.forEach(([x, y], i) => SEATS_AT[seatSquare(y) * SEAT_ROW + seatSquare(x)].push(i));
const SPOTS = fibonacciSphere(6000);

function centroidOf(members) {
    const dim = members[0].vec.length;
    const c = new Float32Array(dim);
    for (const m of members) for (let d = 0; d < dim; d++) c[d] += m.vec[d];
    return normalizeInto(c) ? c : Float32Array.from(members[0].vec);
}

/** What a region is about: its topics, less the guests that only stay with it for want of a better place. */
function middleOf(region) {
    const own = region.members.filter(m => !region.loose.has(m.id));
    if (own.length) return centroidOf(own);
    return region.members.length ? centroidOf(region.members) : null;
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

/** The course more than half of `members` belong to; null when there is none. */
function courseOf(members) {
    const counts = new Map();
    for (const { project_id: course } of members) if (course != null) counts.set(course, (counts.get(course) || 0) + 1);
    for (const [course, n] of counts) if (n * 2 > members.length) return course;
    return null;
}

/** Whose land each region is: the course of more than half its topics. Guests have no say, however many wait there. */
const ownersOf = (regions) => new Map(regions.map(r => [r, courseOf(r.members.filter(m => !r.loose.has(m.id)))]));

/**
 * The lands a course already has, of those about as like `vec` as the likeliest region.
 * A course is written section by section, and each section is most like another region:
 * without this its lands lie all over the globe.
 */
function ownLands(owners, course, vec) {
    if (course == null) return [];
    const regions = [...owners.keys()];
    const { sim } = nearestRegion(regions, vec);
    return regions.filter(r => r.centroid && owners.get(r) === course && dot(r.centroid, vec) >= sim - OWN_SLACK);
}

/** Keeps `near` the three most alike it was shown, the closest first. */
export function offer(near, item, s) {
    if (near.length === 3 && s <= near[2].s) return;
    // It left the region and came back with the one that joined it.
    if (near.some(n => n.item === item)) return;
    let at = near.length;
    while (at > 0 && s > near[at - 1].s) at--;
    near.splice(at, 0, { item, s });
    if (near.length > 3) near.pop();
}
/** Weighed so that the closest one decides. */
const weigh = (near) => near.map(n => ({ item: n.item, w: Math.max(0.02, n.s) ** 6 }));
/** Three most alike of `items`, weighed. */
function pullOf(items, simOf) {
    const near = [];
    for (const item of items) offer(near, item, simOf(item));
    return weigh(near);
}

/** The seat nearest to `x`, `y` in a region where `taken` have theirs: one that crowds a topic there costs more. */
function freeSeat(x, y, taken, gap) {
    const cost = SEATS.map(([sx, sy]) => Math.hypot(sx - x, sy - y));
    for (const [ox, oy] of taken) {
        const right = seatSquare(ox + gap), low = seatSquare(oy + gap);
        for (let row = seatSquare(oy - gap); row <= low; row++) for (let col = seatSquare(ox - gap); col <= right; col++) {
            for (const i of SEATS_AT[row * SEAT_ROW + col]) {
                const dx = ox - SEATS[i][0], dy = oy - SEATS[i][1], d2 = dx * dx + dy * dy;
                if (d2 < gap * gap) cost[i] += (gap - Math.sqrt(d2)) * 4;
            }
        }
    }
    let best = 0;
    for (let i = 1; i < cost.length; i++) if (cost[i] < cost[best]) best = i;
    return [...SEATS[best]];
}

/** The seats of a region that are taken, those kept for topics in the bin among them. */
const seatsTaken = (region, seated) => [...seated.map(m => region.off.get(m.id)), ...region.away.map(p => [p.x, p.y])];

/**
 * Put a topic inside a region, beside the members it is most like. Every seat of an
 * even net is tried; one that crowds a topic already there costs more. Offsets are in
 * radii of the region, so they hold whatever size it is drawn at. `pull`: its nearest, where
 * they are known; else the topics seated earlier hear of this one too (`region.near`), so that
 * no pair is compared again when they are settled.
 */
function seat(region, topic, loose = false, pull = null) {
    const seated = region.members.filter(m => region.off.has(m.id));
    region.members.push(topic);
    region.size++;
    region.gained = true;
    if (loose) region.loose.add(topic.id); else region.loose.delete(topic.id);
    if (!pull) {
        const own = [];
        region.near ??= new Map();
        for (const m of seated) {
            const s = dot(m.vec, topic.vec), theirs = region.near.get(m.id);
            offer(own, m, s);
            if (theirs) offer(theirs, topic, s);
        }
        region.near.set(topic.id, own);
        pull = weigh(own);
    }
    if (seated.length === 0) { region.off.set(topic.id, [0, 0]); return; }
    let x = 0, y = 0, sum = 0;
    for (const { item, w } of pull) {
        const o = region.off.get(item.id);
        x += o[0] * w; y += o[1] * w; sum += w;
    }
    x /= sum; y /= sum;
    region.off.set(topic.id, freeSeat(x, y, seatsTaken(region, seated), 1 / Math.sqrt(region.size)));
}

function unseat(region, topic) {
    region.stale = true;
    region.members = region.members.filter(m => m !== topic);
    region.size--;
    region.off.delete(topic.id);
    region.loose.delete(topic.id);
}

/**
 * Seat the new topics of a region again, now that they can see each other: the first of a
 * course was seated before the topics it is most like had come.
 */
async function settle(region, isNew) {
    const fresh = region.members.filter(isNew);
    if (fresh.length < 2 || fresh.length === region.members.length) return;
    // Who is near whom does not change, only where they sit.
    const pulls = new Map();
    for (const m of fresh) {
        const near = region.near?.get(m.id);
        // One of its nearest has left since: who comes in its place was not kept.
        const known = near && near.length === Math.min(3, region.members.length - 1) && near.every(n => region.off.has(n.item.id));
        pulls.set(m, known ? weigh(near) : pullOf(region.members.filter(o => o !== m), o => dot(o.vec, m.vec)));
        await breathe();
    }
    for (let pass = 0; pass < 2; pass++) for (const m of fresh) {
        const loose = region.loose.has(m.id);
        unseat(region, m);
        seat(region, m, loose, pulls.get(m));
        await breathe();
    }
}

/**
 * Free ground for a new region: beside the three it is most like and the lands of its own
 * course (`own`), off its neighbours, in the middle latitudes.
 */
function findSpot(regions, made, own = null) {
    if (regions.length === 0) return [0, 1, 0];
    const known = regions.filter(r => r.centroid && r.u);
    const pull = pullOf(known, r => dot(r.centroid, made.centroid));
    own ??= ownLands(ownersOf(known), ownersOf([made]).get(made), made.centroid);
    let best = null, least = Infinity;
    for (const p of SPOTS) {
        let cost = 0;
        for (const { item, w } of pull) cost += (w / pull[0].w) * angleBetween(p, item.u);
        // First, as it rules out most of the globe.
        if (own.length) {
            let gap = Infinity;
            for (const r of own) gap = Math.min(gap, angleBetween(p, r.u) - r.cap - made.cap);
            cost += APART * Math.max(0, gap);
        }
        cost += Math.max(0, shortOfPole(Math.asin(p[2]), made.cap)) * 12;
        // Far north and south the flat map stretches land and the globe turns it away from the
        // reader. The fourth power, as the whole layout weighs it (`poleLoad`): nothing at the middle.
        cost += HIGH_LAND * Math.sin(Math.min(Math.PI / 2, Math.asin(Math.min(1, Math.abs(p[2]))) + made.cap)) ** 4;
        for (const r of regions) {
            if (cost >= least) break;
            const over = (r.cap + made.cap) * CAP_GAP + 0.02 - angleBetween(p, r.u);
            if (over > 0) cost += over * 12;
        }
        if (cost < least) { least = cost; best = p; }
    }
    return best;
}

/**
 * A library of one course is one stretch of land. A whole layout spreads its regions over the
 * globe, which tells several subjects apart; the first two sections of a first course would lie
 * on opposite sides of an empty sea. The largest is set down first, the others beside it.
 */
async function besideEachOther(regions) {
    const total = regions.reduce((a, r) => a + r.members.length, 0), set = [];
    for (const r of [...regions].sort((a, b) => b.members.length - a.members.length)) {
        r.centroid = centroidOf(r.members);
        r.cap = capRadius(r.members.length, total);
        r.u = findSpot(set, r);
        set.push(r);
        await nextTick();
    }
    await separateRegions(regions);
}

/** Two tangents at `u`, the pair the client draws a region's offsets on. */
function tangents(u) {
    const e1 = spareTangent(u, 0);
    const e2 = spareTangent(u, Math.PI / 2);
    return [e1, e2];
}

/**
 * Two groups of a region's members, each around one of its extremes; null when they will not
 * part. One or two topics unlike all the others are no extreme: cut off by themselves they
 * would be too few, and the region could never be cut.
 */
function halves(region) {
    const own = region.members.filter(m => !region.loose.has(m.id))
        .map(m => ({ m, s: dot(m.vec, region.centroid) })).sort((a, b) => a.s - b.s);
    const asked = own.slice(Math.ceil(own.length * CUT_TRIM)).map(o => o.m);
    if (asked.length < 2) return null;
    const farthest = (vec) => {
        let pick = asked[0], least = Infinity;
        for (const m of asked) { const s = dot(m.vec, vec); if (s < least) { least = s; pick = m; } }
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
    const middles = parts.map(members => [0, 1].map(k => members.reduce((s, m) => s + region.off.get(m.id)[k], 0) / members.length));
    // One in the bin has no vector at hand: it goes with the half it lies nearer to.
    const sideOf = (p) => (Math.hypot(p.x - middles[1][0], p.y - middles[1][1]) < Math.hypot(p.x - middles[0][0], p.y - middles[0][1]) ? 1 : 0);
    const made = parts.map((members, i) => {
        const at = members.map(m => region.off.get(m.id));
        const [mx, my] = middles[i];
        const reach = Math.max(0.2, ...at.map(o => Math.hypot(o[0] - mx, o[1] - my)));
        const off = Math.hypot(mx, my);
        const t = off > 1e-9
            ? [0, 1, 2].map(k => (e1[k] * mx + e2[k] * my) / off)
            : spareTangent(region.u, i * Math.PI);
        const inBin = region.away.filter(p => sideOf(p) === i)
            .map(p => ({ ...p, x: (p.x - mx) / reach * 0.95, y: (p.y - my) / reach * 0.95 }));
        const reached = (p) => Math.hypot(p.x, p.y) <= 0.95;
        const half = {
            ...(i === 0 ? region : { id: null, key: null, labelId: null, labelSize: 0 }),
            members,
            away: inBin.filter(reached),
            size: members.length + inBin.length,
            // The half that is new gives way, to its other half as to everyone else.
            old: region.old && i === 0,
            gained: true,
            u: moveAlong(region.u, t, off * region.cap),
            off: new Map(members.map((m, k) => [m.id, [(at[k][0] - mx) / reach * 0.95, (at[k][1] - my) / reach * 0.95]])),
            loose: new Set(members.filter(m => region.loose.has(m.id)).map(m => m.id)),
        };
        // Past the edge of the new half: the free seat nearest to where it lay.
        for (const p of inBin) if (!reached(p)) {
            const [x, y] = freeSeat(p.x, p.y, seatsTaken(half, members), 1 / Math.sqrt(half.size));
            half.away.push({ ...p, x, y });
        }
        return half;
    });
    for (const half of made) half.centroid = middleOf(half);
    return made;
}

/**
 * Past the limit two regions become one: the smallest whose most alike region lies beside it
 * goes there, topic by topic. Only a neighbour will do, however few topics it is about: the
 * reader knows where they are, and the most alike region may lie on the other side of the globe.
 * Returns the two, or null when no two alike lie side by side.
 */
function joinNeighbours(regions) {
    const live = regions.filter(r => r.centroid);
    let small = null, host = null;
    for (const r of live) {
        if (small && r.size >= small.size) continue;
        const { region } = nearestRegion(live.filter(o => o !== r), r.centroid);
        if (region && angleBetween(r.u, region.u) <= (r.cap + region.cap) * CAP_GAP * BESIDE) { small = r; host = region; }
    }
    if (!small) return null;
    // Side by side, the ground of the larger is the one to keep.
    if (host.size < small.size) [small, host] = [host, small];
    regions.splice(regions.indexOf(small), 1);
    host.took = [...(host.took ?? []), small, ...(small.took ?? [])];
    for (const m of small.members) seat(host, m, small.loose.has(m.id));
    // One in the bin has no vector at hand: it follows the topic it lay nearest to.
    for (const p of small.away) {
        const from = (m) => { const o = small.off.get(m.id); return Math.hypot(o[0] - p.x, o[1] - p.y); };
        const next = host.off.get(small.members.reduce((a, m) => (from(m) < from(a) ? m : a)).id);
        host.size++;
        const [x, y] = freeSeat(...next, seatsTaken(host, host.members), 1 / Math.sqrt(host.size));
        host.away.push({ ...p, x, y });
    }
    return { small, host };
}

/**
 * The larger region's name stands after a join, unless only one that joined it was named by the
 * learner. Asked as the map is saved: a name can come while it is being worked out.
 */
function keepLearnersName(region) {
    const byLearner = (r) => !!r.key && nameModelFor(r.key) === USER_MODEL;
    const named = !byLearner(region) && region.took?.find(byLearner);
    if (named) { region.key = named.key; region.labelId = named.labelId; region.labelSize = named.labelSize; }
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
        const away = tangentToward(r.u, [0, 0, r.u[2] > 0 ? 1 : -1]) ?? spareTangent(r.u, 0);
        r.u = moveAlong(r.u, away, -short);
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

const nextTo = (a, b) => angleBetween(a.u, b.u) - a.cap - b.cap <= NEXT_TO;

/** The largest place among a course's `lands`: those that lie next to each other. */
function largestPlace(lands) {
    const left = new Set(lands);
    let home = [], most = 0;
    for (const first of lands) {
        if (!left.delete(first)) continue;
        const place = [first];
        for (const r of place) for (const o of left) {
            if (nextTo(r, o)) { left.delete(o); place.push(o); }
        }
        const topics = place.reduce((n, r) => n + r.members.length, 0);
        if (topics > most) { most = topics; home = place; }
    }
    return new Set(home);
}

/**
 * Bring each land that lies away from its course's largest place there, to the ground a new
 * one would get (`findSpot`), where the course is about as like it as any other land
 * (`ownLands`). A land nobody owns stays. Returns whether any moved.
 */
async function bringHome(regions, owners) {
    const lands = new Map();
    for (const [r, course] of owners) if (course != null) lands.set(course, [...(lands.get(course) ?? []), r]);
    let away = [];
    const homes = new Map();
    for (const [course, own] of lands) {
        const home = largestPlace(own);
        homes.set(course, home);
        away.push(...own.filter(r => !home.has(r)));
    }
    away.sort((a, b) => b.members.length - a.members.length);
    let any = false;
    // One that has come home may be the land another is like: those left are asked again.
    for (let before = -1; before !== away.length;) {
        before = away.length;
        const still = [];
        for (const r of away) {
            await breathe();
            const others = regions.filter(o => o !== r), course = owners.get(r), home = homes.get(course);
            // Another of its lands that is away as well is no reason to stay away.
            const asked = others.filter(o => owners.get(o) !== course || home.has(o));
            const own = ownLands(new Map(asked.map(o => [o, owners.get(o)])), course, r.centroid);
            if (!own.length) { still.push(r); continue; }
            r.u = findSpot(others, r, own);
            // Where there was no room beside them, the next is not to come to it.
            if (own.some(o => nextTo(r, o))) home.add(r);
            any = true;
        }
        away = still;
    }
    return any;
}

/**
 * The course rule on a map just laid out whole, so that drawing it again keeps together what a
 * course's arrival put together. Moves lands (`u`) only: which topics a land holds is by meaning.
 */
export async function gatherCourses(regions) {
    const total = regions.reduce((n, r) => n + r.members.length, 0);
    for (const r of regions) { r.cap = capRadius(r.members.length, total); r.loose = new Set(); }
    const owners = ownersOf(regions);
    let any = false;
    // Making room pushes some of them off again.
    for (let round = 0; round < GATHER_ROUNDS && await bringHome(regions, owners); round++) {
        await separateRegions(regions);
        any = true;
    }
    if (any) faceTheReader(regions.map(r => r.u), regions.map(r => r.cap)).forEach((u, i) => { regions[i].u = u; });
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
 * Bring topics home that came before their course had land. The first part of a course often
 * settles on another subject's land, or waits there as a guest, and the land of its own that
 * comes later is more like it. Only those `mayMove` names go; every other topic stays.
 *
 * @param {object[]} map the regions that were there; one founded in this build keeps its founders
 * @param {object[]} made the regions founded in this build
 * @param {(topic:object) => boolean} mayMove
 */
async function callHome(map, made, mayMove) {
    const regions = [...map, ...made], owners = ownersOf(regions);
    const landsOf = new Map(), changed = new Set();
    for (const [r, course] of owners) if (course != null && r.centroid) landsOf.set(course, [...(landsOf.get(course) ?? []), r]);
    for (const r of map) {
        let sum = null, n = 0;
        for (const m of r.members.filter(t => landsOf.has(t.project_id) && owners.get(r) !== t.project_id && mayMove(t))) {
            await breathe();
            const loose = r.loose.has(m.id);
            const { region, sim } = nearestRegion(loose ? ownLands(owners, m.project_id, m.vec) : landsOf.get(m.project_id), m.vec);
            if (!region) continue;
            if (!loose) {
                if (!sum) {
                    sum = new Float64Array(m.vec.length);
                    for (const o of r.members) if (!r.loose.has(o.id)) { n++; for (let d = 0; d < sum.length; d++) sum[d] += o.vec[d]; }
                }
                // Without the topic itself: on a small land it would speak for staying.
                const rest = sum.map((x, d) => x - m.vec[d]);
                if (n < 2 || !normalizeInto(rest) || sim <= dot(rest, m.vec)) continue;
                for (let d = 0; d < sum.length; d++) sum[d] -= m.vec[d];
                n--;
            }
            unseat(r, m);
            seat(region, m, loose);
            if (!loose) changed.add(r).add(region);
        }
    }
    for (const r of changed) r.centroid = middleOf(r);
}

/**
 * Seat new topics on an existing map. Returns the regions, in place of the ones given;
 * `regions` is not to be used afterwards.
 *
 * @param {object[]} regions `{ id, key, u, labelId, labelSize, size, members, away, off, loose }`
 * @param {{id:number, vec:Float32Array}[]} fresh topics with no place, in id order
 * @param {{threshold:number, limit:number, arrange:(region:object)=>Map<number, number[]>, early?:Set<number>}} opts
 *   `arrange` lays out the inside of a region that has no places yet; `early`: earlier topics of
 *   a course being written, which may still go to land of its own
 */
export async function growMap(regions, fresh, { threshold, limit, arrange, early = new Set() }) {
    const newIds = new Set(fresh.map(t => t.id));
    let map = regions.map(r => ({ ...r, old: true, gained: false, stale: false, centroid: middleOf(r) }));

    // Earlier guests are asked again with the new topics: a course that arrives in small batches
    // would otherwise never found its own region, two topics at a time, nor call in the first
    // ones once it has.
    const asked = fresh.map(topic => ({ topic, host: null }));
    for (const r of map) for (const m of r.members) if (r.loose.has(m.id)) asked.push({ topic: m, host: r });
    const strays = [];
    for (let i = 0; i < asked.length; i++) {
        const { topic, host } = asked[i];
        const { region, sim } = nearestRegion(map, topic.vec);
        if (!region || sim < threshold) strays.push(asked[i]);
        else if (region === host) { host.loose.delete(topic.id); host.stale = true; }
        else { if (host) unseat(host, topic); seat(region, topic); }
        await breathe();
    }

    // Ground kept for topics in the bin is not drawn, and does not count.
    const drawn = () => map.reduce((n, r) => n + (r.members.length ? 1 : 0), 0);
    const made = [];
    const remeasure = () => {
        const total = [...map, ...made].reduce((a, r) => a + r.size, 0);
        for (const r of map) { if (r.gained || r.stale) r.centroid = middleOf(r); r.cap = capRadius(r.size, total); }
    };
    const joinTwo = () => {
        remeasure();
        const joined = joinNeighbours(map);
        // A guest of the one that went is a guest of the other now.
        if (joined) for (const s of strays) if (s.host === joined.small) s.host = joined.host;
        return !!joined;
    };

    if (strays.length) {
        const groups = [];
        for (const s of strays) {
            let best = null, sim = -Infinity;
            for (const g of groups) { const v = dot(g.centroid, s.topic.vec); if (v > sim) { sim = v; best = g; } }
            if (best && sim >= threshold - (best.list.length < MIN_FOUND ? PAIR_SLACK : 0)) {
                best.list.push(s);
                for (let d = 0; d < best.sum.length; d++) best.sum[d] += s.topic.vec[d];
                const middle = Float32Array.from(best.sum);
                if (normalizeInto(middle)) best.centroid = middle;
            } else groups.push({ list: [s], sum: Float64Array.from(s.topic.vec), centroid: Float32Array.from(s.topic.vec) });
            await breathe();
        }
        const founding = groups.filter(g => g.list.length >= MIN_FOUND);
        // Nothing on the map to be a guest of: the largest group founds it, however small.
        if (!founding.length && !map.some(r => r.centroid)) founding.push(groups.reduce((a, g) => (g.list.length > a.list.length ? g : a)));
        // Where there is room for some of them only, the largest are founded.
        founding.sort((a, b) => b.list.length - a.list.length);
        const founds = new Set();
        for (const g of founding) {
            while (drawn() + made.length >= limit && joinTwo()) await nextTick();
            if (drawn() + made.length >= limit) break;
            founds.add(g);
            for (const s of g.list) if (s.host) unseat(s.host, s.topic);
            const members = g.list.map(s => s.topic);
            const region = {
                id: null, key: null, labelId: null, labelSize: 0, old: false, gained: true,
                members, away: [], size: members.length, centroid: centroidOf(members), loose: new Set(), off: new Map(), u: null, cap: 0,
            };
            region.off = arrange(region);
            made.push(region);
        }
        // One whose last guests have gone to a new region is about nothing any more, and hosts nobody.
        remeasure();
        const hosts = [...map, ...made];
        // Read once, before the guests sit down: a guest does not make a land its course's.
        const owners = ownersOf(hosts);
        for (const g of groups) if (!founds.has(g)) for (const s of g.list) {
            if (!s.host) {
                // With its own course, unless another land is much more like it.
                const own = ownLands(owners, s.topic.project_id, s.topic.vec);
                seat(nearestRegion(own.length ? own : hosts, s.topic.vec).region, s.topic, true);
            }
            await breathe();
        }
    }
    remeasure();
    await callHome(map, made, t => newIds.has(t.id) || early.has(t.id));
    while (drawn() + made.length > limit && joinTwo()) await nextTick();
    for (const r of map) await settle(r, m => newIds.has(m.id));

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
    for (const r of map) if (r.gained || r.stale) r.centroid = middleOf(r);

    // Only what grew is cut. A region the whole layout left large stays as it was.
    const most = Math.max(CUT_MIN, Math.ceil(total * CUT_SHARE));
    const large = map.filter(r => r.gained && r.members.length > most);
    while (large.length && drawn() < limit) {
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

const topicsIn = (course) => db.prepare('SELECT COUNT(*) FROM live_nodes WHERE project_id = ? AND is_note = 0').pluck().get(course);
const settingOf = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;

/** The model that wrote the vectors now in the library, or null on one that does not say. */
export const vectorSpace = () => settingOf('embedding_space');

/** A library older than the stored space has none on record, which says nothing about the vectors. */
const sameSpace = (state, space) => state.dim === space.dim
    && (state.space === null || space.model === null || state.space === space.model);

/** The stored map with the topics at hand on it, or null when nothing is stored. */
function readMap(topics) {
    const state = db.prepare('SELECT space, dim, threshold, measured, seed_capped FROM map_state WHERE id = 1').get();
    if (!state) return null;
    const regions = new Map(db.prepare('SELECT id, signature, ux, uy, uz, label_node_id, label_size FROM map_regions ORDER BY id').all()
        .map(r => [r.id, {
            id: r.id, key: r.signature, u: [r.ux, r.uy, r.uz], labelId: r.label_node_id, labelSize: r.label_size,
            size: 0, members: [], away: [], off: new Map(), loose: new Set(),
        }]));
    const byId = new Map(topics.map(t => [t.id, t]));
    const places = new Map();
    // One made a note since has no ground on the map, though its row may still be there.
    for (const p of db.prepare(`
        SELECT p.node_id, p.region_id, p.x, p.y, p.loose, p.text_hash FROM map_places p JOIN nodes n /* with deleted */ ON n.id = p.node_id
        WHERE n.is_note = 0 AND ${TOPIC_NODE} ORDER BY p.node_id`).all()) {
        const region = regions.get(p.region_id);
        if (!region) continue;
        places.set(p.node_id, p);
        region.size++;
        const topic = byId.get(p.node_id);
        // In the bin: it keeps its place and its share of the ground for when it comes back.
        if (!topic) { region.away.push(p); continue; }
        region.members.push(topic);
        region.off.set(p.node_id, [p.x, p.y]);
        if (p.loose) region.loose.add(p.node_id);
    }
    return places.size ? { state, regions: [...regions.values()].filter(r => r.size > 0), places } : null;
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

/** Saves what is not already stored: `places` are the rows the map was read from, null for a whole new map. */
const writeMap = db.transaction((regions, state, places) => {
    const exists = db.prepare('SELECT 1 FROM nodes WHERE id = ? /* with deleted */').pluck();
    if (!places) db.prepare('DELETE FROM map_regions').run();
    // Those that are gone go first: a region may have taken over the key of one it was joined with.
    const kept = new Set(regions.map(r => r.id));
    const drop = db.prepare('DELETE FROM map_regions WHERE id = ?');
    for (const id of db.prepare('SELECT id FROM map_regions').pluck().all()) if (!kept.has(id)) drop.run(id);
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
        const put = (id, x, y, loose, hash) => {
            const was = places?.get(id);
            if (was && was.region_id === r.id && was.x === x && was.y === y && was.loose === loose && was.text_hash === hash) return;
            // Deleted while the map was being worked out.
            if (exists.get(id)) putPlace.run(id, r.id, x, y, loose, hash);
        };
        for (const m of r.members) put(m.id, ...r.off.get(m.id), r.loose.has(m.id) ? 1 : 0, m.text_hash ?? null);
        for (const p of r.away) put(p.node_id, p.x, p.y, p.loose, p.text_hash);
    }
    db.prepare(`
        INSERT INTO map_state (id, space, dim, threshold, measured, seed_capped) VALUES (1, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET space = excluded.space, dim = excluded.dim,
            threshold = excluded.threshold, measured = excluded.measured, seed_capped = excluded.seed_capped`)
        .run(state.space, state.dim, state.threshold, state.measured, state.seed_capped);
});

/**
 * After a whole layout, a region made of mostly the same topics as an earlier one is that
 * region again: it takes over the key, and with it the name.
 */
function takeOverKeys(regions, earlier) {
    if (!earlier) return;
    const homeOf = new Map();
    for (const r of earlier.regions) for (const m of r.members) homeOf.set(m.id, r);
    const taken = new Set(regions.map(r => r.key).filter(Boolean));
    const claims = [];
    for (const r of regions) {
        if (r.key) continue;
        const shared = new Map();
        for (const m of r.members) { const was = homeOf.get(m.id); if (was) shared.set(was, (shared.get(was) || 0) + 1); }
        for (const [was, n] of shared) if (!taken.has(was.key) && n * 2 > r.members.length && n * 2 > was.members.length) claims.push({ r, was });
    }
    for (const { r, was } of claims) r.key = was.key;
}

let chain = Promise.resolve();

/** The topics seated while their course was being written, by course (`callHome`). Those that lay there before are not in it. */
const came = new Map();

/**
 * The regions to draw, each with its stored place; new topics are seated and saved first.
 * One at a time: two builds seating the same topics would each write their own answer.
 *
 * @param {object[]} topics every topic that has a vector; `archived` marks one of an archived course
 * @param {object} opts
 * @param {string|null} opts.space the model that wrote their vectors, as `vectorSpace` said when they
 *   were read: by the time they are placed the library may hold another's, and then nothing is saved
 * @param {boolean} opts.archived whether to draw the archived courses too; they have their places either way
 * @param {boolean} opts.redraw lay the whole map out again
 * @param {number} opts.limit the most regions there may be
 * @param {() => number} opts.waiting how many topics have no vector yet
 * @param {(topics:object[]) => Promise<object>} opts.layout a whole layout: `{ regions, threshold,
 *   seedCapped }`, each region with `members`, `centroid`, `u` and `off`. `threshold` is the likeness
 *   that makes a region; it is kept with the map, so a later course is measured as the first was
 * @param {(topics:object[]) => Promise<number>} opts.likeness that likeness measured again, for a
 *   library twice as large as the one it was measured on
 * @param {(region:object) => Map<number, number[]>} opts.arrange
 * @param {(region:object) => number} opts.labelOf the topic a region's plain label is read off
 * @returns {Promise<{ regions: object[], threshold: number, seedCapped: boolean }>}
 */
export function placeTopics(topics, opts) {
    const run = chain.then(() => placeNow(topics, opts));
    chain = run.catch(() => { });
    return run;
}

async function placeNow(topics, { space: model, archived, redraw, limit, waiting, layout, likeness, arrange, labelOf }) {
    const space = { model, dim: topics[0]?.vec.length || 0 };
    // On a library that did not say, the first pass of the indexer notes the model and keeps the vectors.
    const outdated = () => model !== null && vectorSpace() !== model;
    const stored = readMap(topics);
    const moved = !!stored && !sameSpace(stored.state, space);
    // Too much of the library still has no vector: a layout of the rest would be kept for good.
    const early = () => { const n = waiting(); return n > MAX_WAITING * (topics.length + n); };
    // None of the topics on the map has its new vector yet: there is no other picture to draw.
    const bare = moved && stored.regions.every(r => !r.members.length);
    // Drawn without them, a map would lose the places of every topic still to come.
    const refuse = () => { throw Object.assign(learnerError(k('Some topics are not mapped yet. Redraw the map once they are.')), { status: 409 }); };
    if (redraw && early()) refuse();
    // Archived topics never shape the map: they are seated on it, and a land they make larger
    // pushes its neighbours a little.
    const active = topics.filter(t => !t.archived);
    const shaping = active.length ? active : topics;

    let regions, state, whole = false;
    if (redraw || !stored || bare || (moved && !early())) {
        const drawn = await layout(shaping);
        regions = drawn.regions.map((r, id) => ({
            id, key: null, u: r.u, labelId: null, labelSize: 0, size: r.members.length,
            members: r.members, away: [], off: r.off, loose: new Set(),
        }));
        const course = shaping[0]?.project_id;
        if (course != null && shaping.every(t => t.project_id === course)) await besideEachOther(regions);
        takeOverKeys(regions, stored);
        // On a map never stored a region's name is kept under the topics it has now, before
        // the archived ones join it.
        if (!stored) regionKeys(regions).forEach((key, i) => { regions[i].key = key; });
        state = {
            space: space.model, dim: space.dim, threshold: drawn.threshold, measured: shaping.length, seed_capped: drawn.seedCapped ? 1 : 0,
        };
        whole = true;
    } else {
        regions = stored.regions;
        state = { ...stored.state, space: stored.state.space ?? space.model };
    }

    let changed = whole, saved = true;
    // Vectors of another model cannot be compared with the regions, so nothing is seated meanwhile.
    if (whole || !moved) {
        const homes = new Set(regions.flatMap(r => r.members.map(m => m.id)));
        const fresh = topics.filter(t => !homes.has(t.id));
        // Measured on one short course, it would hold for a whole library. No place changes with it.
        if (shaping.length >= 2 * state.measured) {
            state.threshold = await likeness(shaping);
            state.measured = shaping.length;
            changed = true;
        }
        if (!whole) {
            const { out, rewritten } = await takeOutRewritten(regions, stored.places, state.threshold);
            fresh.push(...out);
            changed ||= rewritten;
        }
        if (fresh.length) {
            fresh.sort((a, b) => a.id - b.id);
            for (const t of fresh) if (t.writing) came.set(t.project_id, (came.get(t.project_id) ?? new Set()).add(t.id));
            const early = new Set([...new Set(fresh.map(t => t.project_id))].flatMap(course => [...(came.get(course) ?? [])]));
            regions = await growMap(regions, fresh, { threshold: state.threshold, limit, arrange, early });
            if (whole) takeOverKeys(regions, stored);
            changed = true;
        }
    }

    // One order whether the regions were just worked out or read back.
    for (const r of regions) {
        r.members.sort((x, y) => x.id - y.id);
        r.centroid = r.members.length ? centroidOf(r.members) : null;
    }
    if (redraw && outdated()) refuse();
    if (changed) {
        // Never the number of one that is stored: a row left there by a topic made a note would be on it.
        const stands = whole ? -1 : db.prepare('SELECT COALESCE(MAX(id), -1) FROM map_regions').pluck().get();
        let nextId = regions.reduce((most, r) => Math.max(most, r.id ?? -1), stands) + 1;
        for (const r of regions) { r.id ??= nextId++; keepLearnersName(r); }
        keepLabels(regions, labelOf);
        regionKeys(regions).forEach((key, i) => { regions[i].key = key; });
        // A first layout of a half-indexed library is drawn, and worked out again next time; so is
        // one of vectors that are no longer there.
        if (!outdated() && (!whole || redraw || !early())) {
            try {
                writeMap(regions, state, whole ? null : stored.places);
            } catch (err) {
                if (redraw) throw err;
                saved = false;
                // The picture is still right; it is worked out again on the next build.
                console.error(`[Atlas] the map's places could not be saved: ${err.message}`);
            }
        }
    }

    // A course is marked finished before the vectors of its last part are here: its early topics
    // are forgotten once every topic it has is on the map.
    if (saved) for (const course of came.keys()) {
        const here = topics.filter(t => t.project_id === course);
        if (!here.some(t => t.writing) && here.length >= topicsIn(course)) came.delete(course);
    }

    // A region whose topics are all archived or in the bin keeps its ground and is not drawn.
    const view = regions.map(r => {
        const members = archived ? r.members : r.members.filter(m => !m.archived);
        return members.length === r.members.length ? r : { ...r, members, centroid: members.length ? centroidOf(members) : null };
    }).filter(r => r.members.length).sort((a, b) => a.id - b.id);
    const caps = capsFor(view.map(r => r.u), view.map(r => r.members.length));
    view.forEach((r, i) => { r.cap = caps[i]; });
    return { regions: view, threshold: state.threshold, seedCapped: !!state.seed_capped };
}

/**
 * Topics whose text changed since they were seated and which now belong elsewhere ("New
 * topic", since given a real name). Taken out of their region, to be seated like a new one.
 * One that still fits stays where it is. A hash is missing while a topic is indexed again,
 * which says nothing about its text.
 */
async function takeOutRewritten(regions, places, threshold) {
    const out = [];
    let rewritten = false;
    const known = regions.filter(r => r.members.length).map(r => ({ region: r, centroid: middleOf(r) }));
    for (const { region, centroid } of known) {
        await nextTick();
        for (const m of [...region.members]) {
            const was = places.get(m.id)?.text_hash;
            if (!m.text_hash) { m.text_hash = was; continue; }
            if (m.text_hash === was) continue;
            rewritten = true;
            if (!was) continue;
            // A region of one is that topic's own ground, whatever it is called now.
            if (region.members.length === 1) continue;
            const here = dot(centroid, m.vec);
            const elsewhere = Math.max(...known.map(k => (k.region === region ? -Infinity : dot(k.centroid, m.vec))));
            if (here >= threshold) region.loose.delete(m.id);
            if (here >= threshold - FAR_OUTSIDE) continue;
            // Nowhere better: it stays as a guest, and does not say what the region is about.
            if (elsewhere <= here) { region.loose.add(m.id); continue; }
            unseat(region, m);
            out.push(m);
        }
    }
    return { out, rewritten };
}
