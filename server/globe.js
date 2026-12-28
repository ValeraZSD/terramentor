// server/globe.js — the library laid out on a sphere.
// Regions are projected from the embedding space onto the sphere directly (three
// components, refined against the REAL centroid distances as `refineLayout` does
// on the plane), so a region can have neighbours all the way round it.
// Within a region nothing changes: a cap is locally flat, so the layout is
// `layoutMembers`' and the client places those offsets on the cap's tangent
// plane. The wire carries three numbers per region.
// Deterministic end to end: PCA with `powerIteration`'s fixed seed vector,
// stably sorted neighbour lists, a fixed step schedule. The result is stored and
// grown from there (`server/mapPlaces.js`), not worked out again on every visit.

import {
    deflate, powerIteration, nearestNeighbours,
    INK_SHARE, LAYOUT_NEIGHBOURS as NEIGHBOURS, LAYOUT_ANCHOR as ANCHOR,
    LAYOUT_BUDGET as BUDGET, LAYOUT_MIN_ITERATIONS as MIN_ITERATIONS,
    LAYOUT_MAX_ITERATIONS as MAX_ITERATIONS,
} from './vectors.js';

// `INK_SHARE`, the neighbour count, the tether and the iteration budget are
// shared with the plane in `vectors.js`.
/** A cap smaller than this is a dot; smaller still and it is nothing at all. */
const MIN_CAP = 0.022;
/**
 * …and the biggest a region may be, in radians (about 24°, roughly two fifths
 * of the visible disc, like `MAX_RADIUS` on the flat map). A dominant region is
 * capped; the region list says how big it really is.
 */
const MAX_CAP = 0.42;


const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
/** Let the event loop run: this file's long stretches of arithmetic are split by it. */
const breathe = () => new Promise((resolve) => setImmediate(resolve));
/** Passes between breaths. Small enough to keep a block short, big enough that
 *  the awaits themselves are not the cost. */
const YIELD_EVERY = 4;
// How hard every region pushes on every FAR one, so the library uses the whole
// planet instead of one side (see the repulsion in `refineOnSphere`). 2 sits in
// the flat middle of the range where the empty sea stops shrinking and the
// neighbourhood score does not fall.
const SPREAD = 2;

// Three-vector helpers: plain arrays, since they cross a JSON boundary.

const norm3 = (v) => Math.hypot(v[0], v[1], v[2]);

function unit3(v) {
    const n = norm3(v);
    return n > 1e-12 ? [v[0] / n, v[1] / n, v[2] / n] : null;
}

const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function median(values) {
    const s = [...values].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** The angle between two unit vectors, guarded against a dot product that
 *  rounding has pushed a hair past ±1 (which makes `acos` return NaN). */
export const angleBetween = (a, b) => Math.acos(clamp(dot3(a, b), -1, 1));

/**
 * The unit tangent at `a` pointing along the great circle toward `b`, or null
 * when the two are the same point or exactly antipodal — in both of which there
 * is no such direction, and the caller must not invent one.
 */
export function tangentToward(a, b) {
    const d = dot3(a, b);
    return unit3([b[0] - a[0] * d, b[1] - a[1] * d, b[2] - a[2] * d]);
}

/**
 * The faint push a FAR region `q` gives `p` (`SPREAD`): along p's OWN tangent,
 * away from q, fading to nothing at the antipode, divided by `n` so its total
 * stays the same size whatever the library's size. The tangent at q toward p
 * is not the same direction: seen from p it is cos d of the way out, and past
 * 90° it is a pull. Null where there is no direction (the same point, or the
 * exact antipode).
 */
export function farPush(p, q, n) {
    const t = tangentToward(p, q);
    if (!t) return null;
    const k = -SPREAD * (Math.PI - angleBetween(p, q)) / (n * Math.PI);
    return [t[0] * k, t[1] * k, t[2] * k];
}

/**
 * Walk `angle` radians from `p` along the great circle in direction `t`.
 *
 * The exact exponential map, not `p + t·angle` renormalised: at a cap's width
 * the linear step lands short and the relaxation never quite converges.
 */
export function moveAlong(p, t, angle) {
    const c = Math.cos(angle), s = Math.sin(angle);
    return unit3([p[0] * c + t[0] * s, p[1] * c + t[1] * s, p[2] * c + t[2] * s]) || p;
}

/**
 * Points spread evenly over the sphere, in a fixed order.
 *
 * The fallback when there is nothing to project (one region, or no variance
 * between centroids): an even packing claims no structure.
 */
export function fibonacciSphere(n) {
    const golden = Math.PI * (3 - Math.sqrt(5));
    return Array.from({ length: n }, (_, i) => {
        const z = n === 1 ? 1 : 1 - (2 * i + 1) / n;
        const r = Math.sqrt(Math.max(0, 1 - z * z));
        const a = i * golden;
        return [Math.cos(a) * r, Math.sin(a) * r, z];
    });
}

/**
 * How wide a region's cap is, in radians.
 *
 * Derived from AREA: a cap of angular radius ρ covers 2π(1 − cos ρ) of the
 * sphere, and a region's share of the inked area is its share of the topics. So
 * `1 − cos ρ = 2 · INK_SHARE · count / total`.
 */
export function capRadius(count, total) {
    const cos = 1 - 2 * INK_SHARE * (count / Math.max(1, total));
    return clamp(Math.acos(clamp(cos, -1, 1)), MIN_CAP, MAX_CAP);
}

/**
 * Project the region centroids onto the sphere: three principal components, each
 * scaled to its own span, then read as a direction.
 *
 * The axes are scaled independently because the third component is nearly always
 * weakest, and a uniform scale would leave every region near one great circle.
 */
export function seedDirections(regions) {
    const n = regions.length;
    const dim = regions[0]?.centroid?.length || 0;
    if (n < 4 || dim === 0) return fibonacciSphere(n);

    const mean = new Float64Array(dim);
    for (const r of regions) for (let d = 0; d < dim; d++) mean[d] += r.centroid[d] / n;
    const rows = regions.map(r => {
        const row = new Float64Array(dim);
        for (let d = 0; d < dim; d++) row[d] = r.centroid[d] - mean[d];
        return row;
    });

    const axes = [];
    for (let a = 0; a < 3; a++) {
        const v = powerIteration(rows, dim);
        if (!v) break;
        axes.push(v);
        deflate(rows, v, dim);
    }
    if (axes.length === 0) return fibonacciSphere(n);

    const raw = regions.map(r => axes.map(v => {
        let s = 0;
        for (let d = 0; d < dim; d++) s += (r.centroid[d] - mean[d]) * v[d];
        return s;
    }));

    // Each axis into [-1, 1] with its MEDIAN at 0 and each half stretched to
    // its own end. Min-to-max alone puts the middle of the range at 0, and a
    // skewed component then bunches most regions into one direction. An axis
    // with no spread contributes nothing, rather than a division by zero.
    const scaled = raw.map(() => [0, 0, 0]);
    for (let a = 0; a < 3; a++) {
        const vals = raw.map(p => p[a] ?? 0);
        const lo = Math.min(...vals), hi = Math.max(...vals);
        if (!(hi - lo > 1e-9)) continue;
        const mid = median(vals);
        for (let i = 0; i < n; i++) {
            const v = vals[i] - mid;
            const side = v >= 0 ? hi - mid : mid - lo;
            scaled[i][a] = side > 1e-12 ? v / side : 0;
        }
    }

    // A point on the origin of the cube has no direction; it takes the even
    // packing's point for its index, deterministically.
    const spare = fibonacciSphere(n);
    return scaled.map((p, i) => unit3(p) || spare[i]);
}

/**
 * Refine the projection so regions that are ACTUALLY each other's nearest
 * neighbours end up next to each other on the globe.
 *
 * `refineLayout`'s forces on the surface: distance is the great-circle angle,
 * every force is a tangent vector, and the point is re-normalised after the
 * step. Only NEAR pairs are optimised (far distances sit in a narrow band and
 * draw a ring). The anchor tether keeps the projection's global frame; without
 * it the local forces pull the library into two clumps.
 */
async function refineOnSphere(seed, regions) {
    const n = seed.length;
    if (n < 4) return seed;
    const near = nearestNeighbours(regions, Math.min(NEIGHBOURS, n - 1));
    // What "next to" should measure, in radians: each region owns 4π/n of the
    // sphere, so neighbours sit about two cap radii apart. Derived from the
    // count so a big library does not pack tighter.
    const spacing = Math.max(0.1, 2 * Math.acos(clamp(1 - 2 / n, -1, 1)));
    const pts = seed.map(p => [...p]);
    const iterations = clamp(Math.round(BUDGET / (n * n)), MIN_ITERATIONS, MAX_ITERATIONS);

    for (let it = 0; it < iterations; it++) {
        // Cool down, so early passes rearrange and late ones settle.
        const step = 0.6 * (1 - it / iterations) + 0.05;
        const force = pts.map(() => [0, 0, 0]);

        for (let i = 0; i < n; i++) {
            const add = (t, k) => {
                if (!t) return;
                force[i][0] += t[0] * k; force[i][1] += t[1] * k; force[i][2] += t[2] * k;
            };

            // Attraction: toward each true neighbour, to `spacing`. Closer in
            // meaning → shorter target, so the ORDER among a region's own
            // neighbours survives too, not merely the set.
            for (const { j, sim } of near[i]) {
                const d = angleBetween(pts[i], pts[j]);
                const target = spacing * (1.4 - clamp(sim, 0, 1));
                add(tangentToward(pts[i], pts[j]), (d - target) * 0.5);
            }

            // The tether back to where the projection put this region.
            add(tangentToward(pts[i], seed[i]), angleBetween(pts[i], seed[i]) * ANCHOR);

            // Repulsion: firm from whatever is too close, so the arrangement
            // cannot collapse onto a pole; faint from everything else, fading
            // to nothing at the antipode, so the library does not settle on one
            // side. Divided by n so its total is independent of library size.
            for (let j = 0; j < n; j++) {
                if (i === j) continue;
                const d = angleBetween(pts[i], pts[j]);
                if (d > spacing * 1.6) {
                    add(farPush(pts[i], pts[j], n), 1);
                    continue;
                }
                add(tangentToward(pts[j], pts[i]), (spacing * 1.6 - d) * 0.35);
            }
        }

        for (let i = 0; i < n; i++) {
            const moved = unit3([
                pts[i][0] + force[i][0] * step,
                pts[i][1] + force[i][1] * step,
                pts[i][2] + force[i][2] * step,
            ]);
            if (moved) pts[i] = moved;
        }
        // Breathe: this loop is O(n² · iterations) and runs in the process that
        // serves every SSE stream. The PCA seed (`powerIteration`) is shared with
        // the flat map and stays in one piece.
        if (it % YIELD_EVERY === YIELD_EVERY - 1) await breathe();
    }
    return pts;
}

// ---- caps must not lie on top of one another ----
//
// The refinement arranges CENTRES by meaning at a `spacing` that knows nothing
// of region size, so large similar regions end up overlapping. This is `relax`
// from `atlas.js` with angles for distances, with one difference: a plane can
// scale the arrangement afterwards, but a sphere has a fixed area. If the caps
// do not fit, the only honest move is to draw them all smaller.

/** A hair of clear sphere between two caps, so a rim reads as a rim. */
export const CAP_GAP = 1.02;

/** Some tangent direction at `p`, picked by an angle — for the one case that
 *  has no direction of its own: two centres in exactly the same place. */
export function spareTangent(p, angle) {
    const up = Math.abs(p[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1];
    const e1 = unit3([
        up[1] * p[2] - up[2] * p[1], up[2] * p[0] - up[0] * p[2], up[0] * p[1] - up[1] * p[0],
    ]) || [1, 0, 0];
    const e2 = unit3([
        p[1] * e1[2] - p[2] * e1[1], p[2] * e1[0] - p[0] * e1[2], p[0] * e1[1] - p[1] * e1[0],
    ]) || [0, 1, 0];
    const c = Math.cos(angle), s = Math.sin(angle);
    return unit3([e1[0] * c + e2[0] * s, e1[1] * c + e2[1] * s, e1[2] * c + e2[2] * s]) || e1;
}

/**
 * The worst overlap in a layout: the largest `(cap_i + cap_j) / angle_ij`.
 * At or below 1 nothing overlaps, which is the invariant this file ships.
 */
export function worstOverlap(dirs, caps) {
    let worst = 0;
    for (let i = 0; i < dirs.length; i++) {
        for (let j = i + 1; j < dirs.length; j++) {
            const need = (caps[i] + caps[j]) * CAP_GAP;
            const have = angleBetween(dirs[i], dirs[j]);
            if (have > 1e-9) worst = Math.max(worst, need / have);
            else if (need > 0) worst = Infinity;
        }
    }
    return worst;
}

/**
 * Push overlapping caps apart along great circles.
 *
 * Deliberately gentle: pairwise relaxation moving each of a colliding pair half
 * the deficit, so it nudges the refinement's arrangement and never rearranges
 * it. `globe-gates.mjs` takes the neighbourhood score after this pass.
 */
async function separate(dirs, caps, passes) {
    const pts = dirs.map(p => [...p]);
    for (let pass = 0; pass < passes; pass++) {
        let moved = false;
        for (let i = 0; i < pts.length; i++) {
            for (let j = i + 1; j < pts.length; j++) {
                const want = (caps[i] + caps[j]) * CAP_GAP;
                const have = angleBetween(pts[i], pts[j]);
                if (have >= want) continue;
                const push = (want - have) / 2;
                const toJ = tangentToward(pts[i], pts[j]);
                const toI = tangentToward(pts[j], pts[i]);
                if (toJ && toI) {
                    pts[i] = moveAlong(pts[i], toJ, -push);
                    pts[j] = moveAlong(pts[j], toI, -push);
                } else {
                    // Two centres in exactly the same place have no direction
                    // between them; one is invented from their indices,
                    // deterministically, as the plane does.
                    const t = spareTangent(pts[i], i * 2.399963 + j);
                    pts[i] = moveAlong(pts[i], t, push);
                    pts[j] = moveAlong(pts[j], t, -push);
                }
                moved = true;
            }
        }
        if (!moved) break;
        // The other long stretch, for the same reason as the refinement above.
        if (pass % YIELD_EVERY === YIELD_EVERY - 1) await breathe();
    }
    return pts;
}

/**
 * The same caps covering `s` times the area.
 *
 * Scales the AREA rather than the angle, because area is what a cap means
 * (`capRadius`). For any ρ in (0, π/2), shrinking the area by `s` shrinks the
 * radius by at most √s, so `1/worst²` brings every cap to at most `ρ/worst`:
 * enough to seat a layout with `worst` overlap.
 */
export const scaleCaps = (caps, s) => caps.map(c => Math.acos(clamp(1 - s * (1 - Math.cos(c)), -1, 1)));

/**
 * Where every region sits on the globe, and how wide it is.
 *
 * @param {{centroid: number[], members: unknown[]}[]} regions
 * @returns {{ dirs: number[][], caps: number[] }} one unit 3-vector and one
 *   angular radius per region, in the order they were given. No two caps
 *   overlap.
 */
export async function globeLayout(regions) {
    const n = regions.length;
    if (n === 0) return { dirs: [], caps: [] };
    const total = regions.reduce((a, r) => a + r.members.length, 0) || 1;
    let dirs = await refineOnSphere(seedDirections(regions), regions);
    let caps = regions.map(r => capRadius(r.members.length, total));
    if (n < 2) return { dirs: faceTheReader(dirs, caps), caps };

    // Seat them; if they will not seat, draw the whole library smaller and try
    // again. Three rounds, because each shrinks by exactly the missing amount,
    // so a round that does not finish is still untangling.
    const passes = clamp(Math.round(BUDGET / (n * n)), MIN_ITERATIONS, MAX_ITERATIONS);
    for (let round = 0; round < 3; round++) {
        dirs = await separate(dirs, caps, passes);
        const worst = worstOverlap(dirs, caps);
        if (worst <= 1) return { dirs: faceTheReader(dirs, caps), caps };
        caps = scaleCaps(caps, 1 / (worst * worst));
        // One round of seating is the longest arithmetic on the request path, and
        // this process serves every SSE stream, so the rounds are separated by a
        // turn of the loop.
        await breathe();
    }
    // A safety net, expected to be idle: the invariant that no two caps overlap
    // should not depend on the shrink argument being right. `globe-gates.mjs`
    // drives pathological cases (identical centroids) through it.
    const worst = worstOverlap(dirs, caps);
    if (Number.isFinite(worst) && worst > 1) caps = scaleCaps(caps, 1 / (worst * worst));
    return { dirs: faceTheReader(dirs, caps), caps };
}

/** Candidate poles tried by `faceTheReader`. */
const POLE_CANDIDATES = 2000;

/** The rotation taking unit `a` onto unit `t` (Rodrigues, about a × t). */
function turnOnto(dirs, a, t) {
    const axis = [a[1] * t[2] - a[2] * t[1], a[2] * t[0] - a[0] * t[2], a[0] * t[1] - a[1] * t[0]];
    const s = Math.hypot(axis[0], axis[1], axis[2]);
    const c = dot3(a, t);
    if (s < 1e-9) {
        if (c > 0) return dirs;
        // Exactly away: a half turn about any axis square to `t`.
        const q = unit3(Math.abs(t[0]) < 0.9 ? [0, -t[2], t[1]] : [-t[1], t[0], 0]);
        return dirs.map(v => { const d = 2 * dot3(q, v); return unit3([d * q[0] - v[0], d * q[1] - v[1], d * q[2] - v[2]]) || v; });
    }
    const k = [axis[0] / s, axis[1] / s, axis[2] / s];
    return dirs.map(v => {
        const kv = dot3(k, v);
        const kxv = [k[1] * v[2] - k[2] * v[1], k[2] * v[0] - k[0] * v[2], k[0] * v[1] - k[1] * v[0]];
        return unit3([
            v[0] * c + kxv[0] * s + k[0] * kv * (1 - c),
            v[1] * c + kxv[1] * s + k[1] * kv * (1 - c),
            v[2] * c + kxv[2] * s + k[2] * kv * (1 - c),
        ]) || v;
    });
}

/**
 * How much land a pole at `p` would sit under: each cap counted at its point
 * nearest the pole, by the fourth power of how high that point climbs, and by
 * its area. The fourth power is what makes the poles themselves count and the
 * middle latitudes hardly at all — the flat map squeezes the top and bottom of
 * the sheet, not its middle.
 */
export function poleLoad(dirs, caps, p) {
    let load = 0;
    for (let i = 0; i < dirs.length; i++) {
        const lat = Math.asin(clamp(Math.abs(dot3(dirs[i], p)), 0, 1));
        const s = Math.sin(Math.min(Math.PI / 2, lat + caps[i]));
        load += (1 - Math.cos(caps[i])) * s ** 4;
        // Ground ON a pole costs far more than any amount of ground near one.
        // The land reaches past its cap (`reachOf` in globeTerritories.ts:
        // 0.26 of the cap and 0.03 more), so the clearance asked for is that
        // reach and a little over.
        const short = shortOfPole(lat, caps[i]);
        if (short > 0) load += 10 * short;
    }
    return load;
}
/** How far past a cap's rim a pole must stay: a share of the cap, plus a constant. */
const POLE_MARGIN_SHARE = 0.3;
const POLE_MARGIN = 0.06;
/** How much too near a pole a cap at latitude `lat` lies, in radians; above 0 it is too near. */
export const shortOfPole = (lat, cap) => POLE_MARGIN_SHARE * cap + POLE_MARGIN - (Math.PI / 2 - Math.abs(lat) - cap);

/**
 * Turn the whole planet, rigidly, so its poles fall on sea and its land faces
 * the opening view.
 *
 * The layout fixes no orientation (the principal axes have no sign), and the
 * flat map, which unrolls the planet north-up, smears land near a pole along
 * the sheet's top and bottom edges. So the pole goes where the land is thinnest
 * (least `poleLoad` over `POLE_CANDIDATES` directions), and the planet is spun
 * about it until the weight of its land faces the camera's opening yaw. Pitch
 * is the client's (`landView` in homeView.ts). A rotation changes no distance.
 * The weights are cap AREA.
 */
export function faceTheReader(dirs, caps) {
    if (!dirs.length) return dirs;
    let best = [0, 0, 1], least = poleLoad(dirs, caps, best);
    for (const p of fibonacciSphere(POLE_CANDIDATES)) {
        // A pole and its antipode carry the same load; one hemisphere is enough.
        if (p[2] < 0) continue;
        const load = poleLoad(dirs, caps, p);
        if (load < least - 1e-12) { least = load; best = p; }
    }
    const polar = turnOnto(dirs, best, [0, 0, 1]);
    // Then spin about the pole: the camera opens at yaw 0 (`rotate` in
    // globeProjection.ts), looking along +y.
    const m = [0, 0, 0];
    polar.forEach((d, i) => {
        const w = 1 - Math.cos(caps[i]);
        m[0] += d[0] * w; m[1] += d[1] * w;
    });
    if (Math.hypot(m[0], m[1]) < 1e-9) return polar;
    const spin = Math.atan2(m[0], m[1]);
    const c = Math.cos(spin), s = Math.sin(spin);
    return polar.map(([x, y, z]) => [x * c - y * s, x * s + y * c, z]);
}

/**
 * How well a spherical layout preserves neighbourhoods: the share of each
 * region's `k` true nearest neighbours also among its `k` nearest ON THE GLOBE.
 *
 * Kept here because a tuning change has to be re-run against it.
 */
export function neighbourhoodScore(dirs, regions, k = 5) {
    const n = regions.length;
    if (n <= k + 1) return 1;
    const truth = nearestNeighbours(regions, k);
    let hit = 0, seen = 0;
    for (let i = 0; i < n; i++) {
        const drawn = new Set(
            dirs.map((d, j) => ({ j, a: j === i ? Infinity : angleBetween(dirs[i], d) }))
                .sort((a, b) => a.a - b.a || a.j - b.j)
                .slice(0, k)
                .map(e => e.j));
        for (const { j } of truth[i]) { seen++; if (drawn.has(j)) hit++; }
    }
    return seen ? hit / seen : 1;
}
