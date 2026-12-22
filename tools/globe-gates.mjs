// tools/globe-gates.mjs — Terra: the atlas drawn on a sphere.
//
// Run:  node tools/globe-gates.mjs
//
// Why this exists: every way a globe can be wrong draws a picture rather than
// throwing. A cap whose ellipse has its axes the wrong way round is a smooth
// shape pointing the wrong direction. A tangent basis taken from the camera
// instead of from the point slides every topic inside its own region as the
// planet turns — which reads as a rendering glitch and is a geometry fault. A
// projection that keeps two components and normalises the third away puts the
// whole library on one great circle, and that looks deliberate.
//
// So the two halves are asserted directly: the SERVER's spherical layout (pure
// arithmetic on centroids — `server/globe.js`) and the CLIENT's projection
// (pure arithmetic on directions — `src/components/atlas/globeProjection.ts`,
// bundled with esbuild, no DOM needed).
//
// And the one claim the view is FOR is measured, not asserted by eye: on
// centroids with genuine three-dimensional structure, the sphere must preserve
// neighbourhoods better than the plane does. If it does not, the extra
// dimension is decoration.

import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

// `atlas.js` reaches the database on import (the flat layout is compared here),
// so both roots go to scratch first — never the learner's real library.
const scratch = mkdtempSync(join(tmpdir(), 'globe-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');

const cache = fileURLToPath(new URL('../node_modules/.cache', import.meta.url));
mkdirSync(cache, { recursive: true });
const bundle = join(mkdtempSync(join(cache, 'globe-gates-')), 'projection.mjs');
await esbuild.build({
    entryPoints: [fileURLToPath(new URL('../src/components/atlas/globeProjection.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', outfile: bundle, logLevel: 'silent',
});

const flightBundle = join(mkdtempSync(join(cache, 'globe-gates-')), 'flight.mjs');
await esbuild.build({
    entryPoints: [fileURLToPath(new URL('../src/components/atlas/globeFlight.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', outfile: flightBundle, logLevel: 'silent',
});

const terrainBundle = join(mkdtempSync(join(cache, 'globe-gates-')), 'territories.mjs');
await esbuild.build({
    entryPoints: [fileURLToPath(new URL('../src/components/atlas/globeTerritories.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', outfile: terrainBundle, logLevel: 'silent',
});

const homeBundle = join(mkdtempSync(join(cache, 'globe-gates-')), 'home.mjs');
await esbuild.build({
    entryPoints: [fileURLToPath(new URL('../src/components/atlas/homeView.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', outfile: homeBundle, logLevel: 'silent',
});

const P = await import(`file:///${bundle.replace(/\\/g, '/')}`);
const T = await import(`file:///${terrainBundle.replace(/\\/g, '/')}`);
const H = await import(`file:///${homeBundle.replace(/\\/g, '/')}`);
const F = await import(`file:///${flightBundle.replace(/\\/g, '/')}`);
const { globeLayout, capRadius, fibonacciSphere, angleBetween, neighbourhoodScore, farPush, seedDirections } =
    await import(new URL('../server/globe.js', import.meta.url).href);
const { layoutRegions } = await import(new URL('../server/atlas.js', import.meta.url).href);

let failed = 0, passed = 0;
const check = (label, cond, extra = '') => {
    if (cond) { passed++; console.log(`  ok    ${label}`); }
    else { failed++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const len = (v) => Math.hypot(v[0], v[1], v[2]);

// A deterministic spread of directions to test against — every quadrant, both
// poles, and the two places a tangent basis can degenerate.
const DIRS = [
    [0, 0, 1], [0, 0, -1], [1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0],
    ...fibonacciSphere(37),
];

// ---- turning the planet -----------------------------------------------------
console.log('\n--- the camera');

check('a rotation keeps every direction on the sphere',
    DIRS.every(d => near(len(P.rotate(d, 0.7, -0.4)), 1, 1e-9)));

check('un-rotating undoes it exactly',
    DIRS.every(d => {
        const back = P.unrotate(P.rotate(d, 1.9, 0.6), 1.9, 0.6);
        return d.every((v, i) => near(v, back[i], 1e-9));
    }));

// At rest the world's north is straight up the screen. This is the whole reason
// the camera is two angles rather than a trackball: a planet whose north
// wanders is one a reader cannot navigate back across.
{
    const north = P.rotate([0, 0, 1], 0, 0);
    const p = P.project(north, 200, 200, 100);
    check('at rest, north is at the top of the screen', near(p.x, 200) && near(p.y, 100), JSON.stringify(p));
    check('…and yaw alone never moves it', (() => {
        const q = P.project(P.rotate([0, 0, 1], 2.4, 0), 200, 200, 100);
        return near(q.x, 200) && near(q.y, 100);
    })());
}

check('“face this region” actually faces it',
    DIRS.every(d => {
        const { yaw, pitch } = P.faceOn(d);
        const v = P.rotate(d, yaw, pitch);
        return near(v[2], 1, 1e-9);
    }));

check('the near side is the positive half and nothing else', (() => {
    const yaw = 0.9, pitch = 0.3;
    return DIRS.every(d => {
        const v = P.rotate(d, yaw, pitch);
        const faced = P.rotate(d, ...Object.values(P.faceOn(d)));
        // A point is drawn iff it is on the near side; `z` is that test, and it
        // must agree with the angle from the view axis.
        return (v[2] > 0) === (angleBetween(v, [0, 0, 1]) < Math.PI / 2) && near(faced[2], 1, 1e-9);
    });
})());

// ---- placing a topic on its cap ---------------------------------------------
console.log('\n--- topics on a cap');

check('a tangent basis is orthonormal at every direction, poles included',
    DIRS.every(d => {
        const [e1, e2] = P.tangentBasis(d);
        return near(len(e1), 1, 1e-9) && near(len(e2), 1, 1e-9)
            && near(P.dot3(e1, e2), 0, 1e-9)
            && near(P.dot3(e1, d), 0, 1e-9) && near(P.dot3(e2, d), 0, 1e-9);
    }));

// The basis is a property of WHERE the region is. If it ever depended on
// anything that moves, topics would slide inside their region as the planet
// turned — the fault this check exists to make impossible.
check('…and depends on the region alone, not on the camera',
    DIRS.every(d => {
        const a = P.tangentBasis(d), b = P.tangentBasis(d);
        return a[0].every((v, i) => v === b[0][i]) && a[1].every((v, i) => v === b[1][i]);
    }));

{
    const cap = 0.3;
    const offsets = [[0, 0], [1, 0], [0, 1], [-0.7, 0.7], [0.3, -0.2], [0.99, 0.01]];
    let inside = true, unit = true;
    for (const d of DIRS) {
        const [e1, e2] = P.tangentBasis(d);
        for (const [ox, oy] of offsets) {
            const p = P.capPoint(d, e1, e2, ox, oy, cap);
            if (!near(len(p), 1, 1e-9)) unit = false;
            if (angleBetween(d, p) > cap * P.CAP_FILL + 1e-9) inside = false;
        }
    }
    check('a placed topic is still on the sphere', unit);
    check('and never outside its own region', inside);
    check('the centre of a bubble is the centre of its cap', (() => {
        const [e1, e2] = P.tangentBasis([0.3, 0.5, 0.8]);
        const u = P.unit3([0.3, 0.5, 0.8]);
        const p = P.capPoint(u, e1, e2, 0, 0, cap);
        return p.every((v, i) => near(v, u[i], 1e-9));
    })());
    check('a topic further out in the bubble is further out on the cap', (() => {
        const u = P.unit3([0.2, -0.9, 0.3]);
        const [e1, e2] = P.tangentBasis(u);
        const a = angleBetween(u, P.capPoint(u, e1, e2, 0.25, 0, cap));
        const b = angleBetween(u, P.capPoint(u, e1, e2, 0.75, 0, cap));
        return b > a && near(b / a, 3, 1e-6);
    })());
    check('two topics keep their bearing from each other', (() => {
        // The arrangement INSIDE a region is the flat map's, and it has to
        // survive the trip onto the sphere: a pair side by side must stay side
        // by side, not rotate as the region moves.
        const u = P.unit3([0.6, 0.2, -0.5]);
        const [e1, e2] = P.tangentBasis(u);
        const a = P.capPoint(u, e1, e2, 0.5, 0, cap);
        const b = P.capPoint(u, e1, e2, 0, 0.5, cap);
        // Equal offsets, so equal distances from the centre and from each other
        // in the same ratio the flat disc has (√2, to a curvature correction).
        const r = angleBetween(a, b) / angleBetween(u, a);
        return r > 1.38 && r < 1.42;
    })());
}

check('the flat offsets are read straight out of the payload', (() => {
    const region = { x: 0.2, y: -0.4, radius: 0.1 };
    const o = P.topicOffset(region, { x: 0.25, y: -0.35 });
    const none = P.topicOffset({ x: 0, y: 0, radius: 0 }, { x: 5, y: 5 });
    return near(o[0], 0.5) && near(o[1], 0.5) && none[0] === 0 && none[1] === 0;
})());

// ---- the drawn cap ----------------------------------------------------------
console.log('\n--- a cap, projected');

// The point of the ellipse: a circle on a sphere is NOT a circle on screen. If
// these axes are ever equal away from the centre of the disc, caps near the
// limb bulge off the planet — the tell that a "3D" view is a flat picture.
{
    const R = 160, cx = 200, cy = 180, cap = 0.25;
    let onEllipse = true, worst = 0;
    for (const d of DIRS) {
        const v = P.rotate(d, 0.4, 0.2);
        if (v[2] <= 0.2) continue;                       // limb cases below
        const e = P.capEllipse(v, cap, cx, cy, R);
        const [e1, e2] = P.tangentBasis(v);
        for (let k = 0; k < 16; k++) {
            const a = (k / 16) * Math.PI * 2;
            // A point on the cap's rim, in view space, projected the ordinary way.
            const rim = P.capPoint(v, e1, e2, Math.cos(a), Math.sin(a), cap / P.CAP_FILL);
            const p = P.project(rim, cx, cy, R);
            // …and the same point in the ellipse's own frame: it must satisfy
            // (x/rx)² + (y/ry)² = 1.
            const dx = p.x - e.x, dy = p.y - e.y;
            const co = Math.cos(e.rotation), si = Math.sin(e.rotation);
            const u = (dx * co + dy * si) / e.rx, w = (-dx * si + dy * co) / e.ry;
            worst = Math.max(worst, Math.abs(Math.hypot(u, w) - 1));
            if (Math.abs(Math.hypot(u, w) - 1) > 1e-6) onEllipse = false;
        }
    }
    check('every point of a cap\'s rim lands on the drawn ellipse', onEllipse, `worst ${worst.toExponential(2)}`);

    check('a cap facing the reader is drawn round', (() => {
        const e = P.capEllipse([0, 0, 1], cap, cx, cy, R);
        return near(e.rx, e.ry, 1e-9) && near(e.x, cx) && near(e.y, cy);
    })());
    check('a cap at the limb is drawn as a sliver, not a circle', (() => {
        const e = P.capEllipse(P.unit3([0.02, 0, 1]).map((v, i) => [0.9998, 0, 0.02][i]), cap, cx, cy, R);
        return e.rx < e.ry * 0.05 && e.ry > R * 0.2;
    })());
    check('and a cap round the back reports itself as such',
        P.capEllipse([0, 0.3, -0.95], cap, cx, cy, R).facing < 0);
}

// ---- the spherical layout ---------------------------------------------------
console.log('\n--- the layout');

/**
 * A synthetic library with real three-dimensional structure: clusters at the
 * corners of a cube, embedded in a much higher-dimensional space the way real
 * topic vectors are. Two dimensions genuinely cannot hold this — the eight
 * corners have no planar arrangement that keeps every neighbour adjacent — so
 * it is the fixture that can tell a third component from a decoration.
 */
function cubeRegions(perCorner = 4, dim = 48) {
    const corners = [];
    for (let i = 0; i < 8; i++) corners.push([(i & 1) ? 1 : -1, (i & 2) ? 1 : -1, (i & 4) ? 1 : -1]);
    const regions = [];
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5; };
    for (const c of corners) {
        for (let k = 0; k < perCorner; k++) {
            const v = new Float64Array(dim);
            for (let d = 0; d < 3; d++) v[d] = c[d] + rnd() * 0.25;
            for (let d = 3; d < dim; d++) v[d] = rnd() * 0.05;
            let n = 0; for (let d = 0; d < dim; d++) n += v[d] * v[d];
            n = Math.sqrt(n); for (let d = 0; d < dim; d++) v[d] /= n;
            regions.push({ centroid: v, members: Array.from({ length: 3 + k }, () => ({})) });
        }
    }
    return regions;
}

const regions = cubeRegions();
const globe = await globeLayout(regions);

check('every region gets a direction on the unit sphere',
    globe.dirs.length === regions.length && globe.dirs.every(d => near(len(d), 1, 1e-9)));
check('…and a finite angular radius inside its bounds',
    globe.caps.every(c => Number.isFinite(c) && c > 0 && c < Math.PI / 2));
check('no coordinate is NaN', globe.dirs.every(d => d.every(Number.isFinite)));

// The map's determinism claim, which the globe has to carry too: the same
// library draws the same planet every visit, or the reader cannot recognise it.
{
    const again = await globeLayout(cubeRegions());
    check('the same library draws the same planet',
        JSON.stringify(again) === JSON.stringify(globe));
}

check('the caps do not collapse onto one point', (() => {
    let min = Math.PI;
    for (let i = 0; i < globe.dirs.length; i++)
        for (let j = i + 1; j < globe.dirs.length; j++)
            min = Math.min(min, angleBetween(globe.dirs[i], globe.dirs[j]));
    return min > 0.02;
})());

// ---- and no two of them lie on top of each other ----------------------------
//
// The layout arranges CENTRES by meaning, and the spacing it pulls them to is
// derived from how many regions there are — it knows nothing about how big any
// of them is. So without a separation pass the two biggest regions in a library
// (which are usually also similar ones, so they are pulled together) are drawn
// several times as wide as the gap they were given, overlapping.
// What that draws is a hard rim through the middle of a disc, which says "one
// object in front of another" about two things that are neither.

/** The worst `(cap_i + cap_j) / angle_ij` in a layout. Over 1 is an overlap. */
function overlap({ dirs, caps }) {
    let worst = 0, pairs = 0;
    for (let i = 0; i < dirs.length; i++) {
        for (let j = i + 1; j < dirs.length; j++) {
            const have = angleBetween(dirs[i], dirs[j]);
            const ratio = have > 1e-9 ? (caps[i] + caps[j]) / have : Infinity;
            if (ratio > 1) pairs++;
            worst = Math.max(worst, ratio);
        }
    }
    return { worst, pairs };
}

for (const [label, rs] of [
    ['the cube', regions],
    ['a crowded library (96 regions in 8 clusters)', cubeRegions(12)],
    ['one region ten times the rest', [
        { centroid: cubeRegions(1, 16)[0].centroid, members: Array.from({ length: 400 }, () => ({})) },
        ...cubeRegions(2, 16),
    ]],
]) {
    const out = label === 'the cube' ? globe : await globeLayout(rs);
    const { worst, pairs } = overlap(out);
    check(`${label}: no two caps overlap`, worst <= 1,
        `${pairs} overlapping pair(s), worst ${worst.toFixed(3)}`);
    check(`${label}: …and every centre is still on the sphere`,
        out.dirs.every(d => near(len(d), 1, 1e-9)));
}

// The last resort, asserted on its own arithmetic: shrinking is done in AREA, so
// two regions whose drawn areas were 4:1 before are still 4:1 after. Scaling the
// RADIUS instead — the obvious way — would quietly change every comparison the
// map is read by.
{
    const { caps } = await globeLayout(cubeRegions(12));
    const area = (c) => 1 - Math.cos(c);
    const sizes = cubeRegions(12).map(r => r.members.length);
    const ratio = area(caps[sizes.indexOf(Math.max(...sizes))]) / area(caps[sizes.indexOf(Math.min(...sizes))]);
    check('a cap that has to be shrunk keeps its share of the area',
        near(ratio, Math.max(...sizes) / Math.min(...sizes), 1e-6));
}

check('the regions use the whole sphere, not one band', (() => {
    // A projection that keeps two components and normalises would leave every
    // direction within a few degrees of a great circle. Measured as the spread
    // along the layout's own weakest axis: the smallest standard deviation of
    // any coordinate has to be a real fraction of the largest.
    const sd = [0, 1, 2].map(a => {
        const vals = globe.dirs.map(d => d[a]);
        const m = vals.reduce((x, y) => x + y, 0) / vals.length;
        return Math.sqrt(vals.reduce((x, y) => x + (y - m) ** 2, 0) / vals.length);
    });
    return Math.min(...sd) > Math.max(...sd) * 0.35;
})());

// A real library is lopsided: one course far from everything else and the
// rest bunched together, so every principal component has a long tail on one
// side. Scaled min-to-max, the bunch read as one direction and half the planet
// was empty sea. The fixture: 40 regions along a gentle gradient, plus a
// three-region course far out on two of the axes.
function lopsidedRegions(dim = 32) {
    let seed = 11;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5; };
    const out = [];
    const push = (base) => {
        const v = Float64Array.from({ length: dim }, (_, d) => (base[d] ?? 0) + rnd() * 0.08);
        const n = Math.hypot(...v);
        out.push({ centroid: v.map(x => x / n), members: Array.from({ length: 4 + (out.length % 7) }, () => ({})) });
    };
    for (let i = 0; i < 40; i++) push([1, (i % 8) * 0.06, Math.floor(i / 8) * 0.07, ((i * 3) % 5) * 0.05]);
    for (let i = 0; i < 3; i++) push([0.3, 1.6, 1.4, 0]);
    return out;
}
{
    const rs = lopsidedRegions();
    // The SEED, before any force: half the regions on each side of every
    // axis. The forces hide a bad seed on a fixture (they fill the water
    // either way), but not on the real library: a mid-range seed left it 33.5°
    // of open sea and a neighbourhood score of 0.29, against 26.3° and 0.35.
    const seeded = seedDirections(rs);
    const balance = [0, 1, 2].map(a => seeded.filter(d => d[a] > 0).length / seeded.length);
    check('the seed puts half the lopsided library on each side of every axis',
        balance.every(b => b > 0.4 && b < 0.6), balance.map(b => b.toFixed(2)).join(' / '));
    const { dirs, caps } = await globeLayout(rs);
    // The widest stretch of sea: over a dense sample of the sphere, the largest
    // angle from any point to the nearest cap's EDGE.
    let empty = 0;
    for (const s of fibonacciSphere(4000)) {
        let gap = Infinity;
        for (let i = 0; i < dirs.length; i++) gap = Math.min(gap, angleBetween(s, dirs[i]) - caps[i]);
        empty = Math.max(empty, gap);
    }
    const deg = empty * 180 / Math.PI;
    // Measured 2026-10-22: 63° with min-to-max seeding and near-only
    // repulsion, 33° with the median seed and the far push.
    check('a lopsided library leaves no ocean wider than 50° (radius) on the planet', deg < 50, `${deg.toFixed(1)}°`);
    // And the side the reader opens on is the land's side. The server spins
    // the weight of the land (by cap area) to the camera's opening yaw, 0;
    // which way the globe then faces is the client's `landView` (homeView.ts),
    // which GlobeMap opens at — the most land, weighted toward the middle.
    const viewOf = (ds, cs) => H.landView(ds.map((u, i) => ({ u, cap: cs[i] })));
    const azimuth = (ds, cs) => {
        let x = 0, y = 0;
        ds.forEach((d, i) => { const w = 1 - Math.cos(cs[i]); x += d[0] * w; y += d[1] * w; });
        return Math.atan2(x, y);
    };
    check('the server turns the weight of the land to the opening yaw', Math.abs(azimuth(dirs, caps)) < 1e-6,
        `azimuth ${azimuth(dirs, caps)}`);
    // The middle of the opening view is ground: inside a region's cap.
    const onLand = (ds, cs) => {
        const v = viewOf(ds, cs);
        if (!v) return false;
        const centre = P.unrotate([0, 0, 1], v.yaw, v.pitch);
        return ds.some((d, i) => angleBetween(d, centre) < cs[i]);
    };
    check('the opening view faces land', onLand(dirs, caps));
    const one = await globeLayout([{ centroid: [0.4, 0.3, 0.2, 0.1], members: [{}, {}] }]);
    check('…a one-region library too', onLand(one.dirs, one.caps) && Math.abs(azimuth(one.dirs, one.caps)) < 1e-6,
        JSON.stringify(one.dirs[0]));
    const globeSrc = readFileSync(new URL('../src/components/atlas/GlobeMap.tsx', import.meta.url), 'utf8');
    check('the globe opens at that view', /landView\(/.test(globeSrc));
    // What the reader SEES, not the mean it was turned by: once the land is
    // spread over the whole planet the mean is short, so measure the share of
    // land area on the near side at the opening camera, on this library and
    // on the same library one region short (a small change must not turn the
    // planet away).
    const nearShare = (ds, cs) => {
        let near = 0, all = 0;
        const v = viewOf(ds, cs);
        ds.forEach((d, i) => {
            const w = 1 - Math.cos(cs[i]);
            all += w;
            if (P.rotate(d, v.yaw, v.pitch)[2] > 0) near += w;
        });
        return near / all;
    };
    const short = await globeLayout(rs.slice(0, -1));
    check('the opening view shows more than half the land, and still does one region short',
        nearShare(dirs, caps) > 0.5 && nearShare(short.dirs, short.caps) > 0.5,
        `${nearShare(dirs, caps).toFixed(3)}, ${nearShare(short.dirs, short.caps).toFixed(3)}`);
}
{
    // The far push is AWAY along the pushed region's own tangent, at every
    // distance. Its first form took the tangent at the other region: seen
    // from the pushed one that is cos d of the way out, so past 90° the
    // "repulsion" pulled — and every layout gate above still passed.
    const p = [0, 0, 1];
    let wrong = 0, grows = 0;
    let last = Infinity;
    for (const d of [0.4, 0.9, 1.4, 1.8, 2.3, 2.8, 3.1]) {
        const q = [Math.sin(d), 0, Math.cos(d)];
        const f = farPush(p, q, 10);
        const moved = P.unit3([p[0] + f[0] * 0.05, p[1] + f[1] * 0.05, p[2] + f[2] * 0.05]);
        if (!(angleBetween(moved, q) > d)) wrong++;
        if (len(f) > last) grows++;
        last = len(f);
    }
    check('a far region pushes away at every distance, past 90° too, fading toward the antipode',
        wrong === 0 && grows === 0, `${wrong} distances pulled, ${grows} grew`);
    check('…and has no direction to push in from the exact antipode', farPush(p, [0, 0, -1], 10) === null);
}
{
    // One big course and three small ones, each tight: the near forces pull
    // every clump into itself and, with nothing pushing on the far side,
    // leave open water between them. Share of the sphere more than 20° from
    // any land: 8.3% with min-to-max seeding and near-only repulsion, 4.0%
    // with the median seed alone (2026-10-21), 0.7% with the far push as
    // well (2026-10-22).
    let seed = 5;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5; };
    const rs = [];
    [60, 20, 20, 20].forEach((size, c) => {
        for (let k = 0; k < size; k++) {
            const v = Float64Array.from({ length: 32 }, (_, d) =>
                (d === 0 ? 1 : d === c ? (c < 3 ? 0.4 : 1.5) : 0) + rnd() * 0.05 * (d < 10 ? 2 : 0.3));
            const n = Math.hypot(...v);
            rs.push({ centroid: v.map(x => x / n), members: Array.from({ length: 3 + ((k * 7) % 30) }, () => ({})) });
        }
    });
    const { dirs, caps } = await globeLayout(rs);
    const samples = fibonacciSphere(4000);
    const far = samples.filter(s => dirs.every((d, i) => angleBetween(s, d) - caps[i] > 20 * Math.PI / 180)).length;
    check('four clumps of courses leave no open water: <1.5% of the sphere is 20° from land',
        far / samples.length < 0.015, `${(100 * far / samples.length).toFixed(1)}%`);
}

check('cap area tracks topic count, not topic width', (() => {
    // Two regions, one four times the other: on a sphere the AREA must be four
    // times, which is 1 − cos ρ, never the radius.
    const small = capRadius(10, 1000), big = capRadius(40, 1000);
    return near((1 - Math.cos(big)) / (1 - Math.cos(small)), 4, 1e-6);
})());

check('a region with every topic in it is capped, not allowed to swallow the planet',
    capRadius(500, 500) < 0.45);

// ---- the claim the view is for ----------------------------------------------
console.log('\n--- does the third dimension earn its place?');

/** Share of each item's `k` true nearest neighbours that are also among its `k`
 *  nearest in the DRAWN layout. One scorer, two distance functions, so the two
 *  numbers below are comparable by construction. */
function preserved(items, k, distance) {
    const n = items.length;
    const truth = items.map((_, i) => items
        .map((_, j) => ({ j, sim: dotN(items[i].centroid, items[j].centroid) }))
        .filter(e => e.j !== i)
        .sort((a, b) => b.sim - a.sim || a.j - b.j)
        .slice(0, k));
    let hit = 0, seen = 0;
    for (let i = 0; i < n; i++) {
        const drawn = new Set(items
            .map((_, j) => ({ j, d: j === i ? Infinity : distance(i, j) }))
            .sort((a, b) => a.d - b.d || a.j - b.j)
            .slice(0, k)
            .map(e => e.j));
        for (const { j } of truth[i]) { seen++; if (drawn.has(j)) hit++; }
    }
    return hit / seen;
}
function dotN(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }

const flat = layoutRegions(regions);
const K = 4;
const planeScore = preserved(regions, K, (i, j) => Math.hypot(flat[i].x - flat[j].x, flat[i].y - flat[j].y));
const globeScore = preserved(regions, K, (i, j) => angleBetween(globe.dirs[i], globe.dirs[j]));
console.log(`        plane ${planeScore.toFixed(3)}   sphere ${globeScore.toFixed(3)}   (k=${K}, ${regions.length} regions)`);
check('the sphere keeps neighbourhoods the plane cannot', globeScore > planeScore,
    `plane ${planeScore.toFixed(3)} vs sphere ${globeScore.toFixed(3)}`);
check('…and the exported score agrees with this measurement',
    near(neighbourhoodScore(globe.dirs, regions, K), globeScore, 1e-9));

// ---- the route a replay flies -----------------------------------------------
console.log('\n--- the flight, on a sphere');

// The journey is the one thing on this surface that MOVES, and every way its
// arithmetic can be wrong is a picture: a curve that leaves the sphere is drawn
// hovering over it, a curve traversed by its own parameter is an arrow that
// crawls out of a topic and then bolts, and a handle that outruns its chord is
// a loop through a place nobody went.

/** A route with the shapes a real course makes: a tight cluster, a long hop out
 *  of it, a corner, and the coincident pair a zoomed-out map hands it
 *  constantly (every topic in a bubble collapses onto that bubble's centre). */
const ROUTE = [
    P.unit3([0, 0.2, 1]), P.unit3([0.02, 0.21, 1]), P.unit3([0.7, 0.3, 0.6]),
    P.unit3([0.72, 0.33, 0.6]), P.unit3([-0.5, 0.8, 0.1]), P.unit3([-0.5, 0.8, 0.1]),
    P.unit3([0.3, -0.9, -0.2]),
];
const route = F.spherePath(ROUTE);

/**
 * How far apart two directions are, as a DISTANCE rather than an angle.
 *
 * `acos` is the wrong instrument for "is this the same point": near zero its
 * slope is infinite, so a dot product one bit off unity — which is what
 * comparing a vector with itself gives — comes back as 1.5e-8 radians and an
 * exactness check written in angles fails against its own arithmetic. The
 * chord between them has no such amplification.
 */
const apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

check('a single place is a place, not a route', F.spherePath([ROUTE[0]]).length === 0);
check('an empty journey draws nothing', F.spherePath([]).length === 0);
check('one leg per gap', route.length === ROUTE.length - 1);

check('every control point is ON the sphere', route.every(l =>
    [l.p0, l.c1, l.c2, l.p3].every(v => near(len(v), 1, 1e-9))));

check('and so is every point of every curve', route.every(l => {
    for (let i = 0; i <= 32; i++) if (!near(len(F.sphereLegAt(l, i / 32)), 1, 1e-9)) return false;
    return true;
}));

check('the curve passes exactly through every topic', route.every((l, i) =>
    apart(F.sphereLegAt(l, 0), ROUTE[i]) < 1e-12
    && apart(F.sphereLegAt(l, 1), ROUTE[i + 1]) < 1e-12));

// A handle longer than its own chord loops, and a loop in a journey is an arrow
// flying backwards through a knot it invented. The sphere reaches for one
// constantly: zoomed out, a leg between two topics in one bubble is nearly zero
// long while its neighbours are a quarter of the planet away.
check('no leg wanders further than its own chord allows', route.every(l => {
    const chord = angleBetween(l.p0, l.p3);
    // A hop of no length is measured in the noise either way, so the floor is
    // what "no length" means rather than a ratio against nothing.
    return F.sphereLegSpan(l) < Math.max(chord * 1.6, 1e-6);
}));

check('a hop between two coincident places is a point, not a knot', (() => {
    const l = F.spherePath([ROUTE[4], ROUTE[5]])[0];
    return F.sphereLegSpan(l) < 1e-6 && apart(F.sphereLegAt(l, 0.5), ROUTE[4]) < 1e-9;
})());

// Two topics with nothing pulling the curve off the line between them must be
// joined by the great circle itself — the sphere's straight line. Anything else
// is a bend the data did not ask for.
check('a leg with no corner in it is the great circle', (() => {
    const a = P.unit3([1, 0, 0]), b = P.unit3([0.6, 0.8, 0]), c = P.unit3([0, 1, 0]);
    const l = F.spherePath([a, b, c])[0];
    let worst = 0;
    for (let i = 0; i <= 16; i++) {
        // Everything on the great circle through a and b is perpendicular to
        // their common normal.
        const pt = F.sphereLegAt(l, i / 16);
        worst = Math.max(worst, Math.abs(P.dot3(pt, P.unit3(P.cross3(a, b)))));
    }
    return worst < 1e-6;
})());

// ---- flown by DISTANCE, not by the curve's own parameter --------------------
// The plane's lesson, in radians: a cubic is not traversed evenly by its `t`,
// so at a fixed `t` per millisecond the middle of a leg runs several times
// faster than its ends. What that looks like is an arrow that sits still for
// the first part of its beat and then bolts, and it is not a timing fault — it
// is distance and time not being the same axis.
{
    const evenness = (leg, param) => {
        const N = 48;
        const steps = [];
        for (let i = 0; i < N; i++) {
            steps.push(angleBetween(F.sphereLegAt(leg, param(i / N)), F.sphereLegAt(leg, param((i + 1) / N))));
        }
        const sorted = steps.slice().sort((a, b) => a - b);
        return sorted[N - 1] / (sorted[0] || 1e-12);
    };
    const shapes = route.filter(l => angleBetween(l.p0, l.p3) > 1e-6);
    const rawWorst = Math.max(...shapes.map(l => evenness(l, t => t)));
    const flownWorst = Math.max(...shapes.map(l => evenness(l, u => F.sphereLegParam(l, u))));
    check('the curve itself is nothing like even — which is why this exists',
        rawWorst > 2, `worst ${rawWorst.toFixed(1)}x by parameter`);
    check('flown by distance, every millisecond buys the same degree',
        flownWorst < 1.35, `worst ${flownWorst.toFixed(2)}x by length`);
    check('…and it still starts at the start and ends at the end', (() => {
        const l = shapes[1];
        return apart(F.sphereLegAt(l, F.sphereLegParam(l, 0)), l.p0) < 1e-12
            && apart(F.sphereLegAt(l, F.sphereLegParam(l, 1)), l.p3) < 1e-12;
    })());
    check('a leg with no length at all is not a division by zero', (() => {
        const l = F.spherePath([ROUTE[4], ROUTE[5]])[0];
        const u = F.sphereLegParam(l, 0.4);
        return Number.isFinite(u) && u >= 0 && u <= 1;
    })());
}

// The drawn tail has to sit under the arrow's nose, and on a sphere the obvious
// way to get that does not work: de Casteljau's subdivision is exact on a plane
// (the first `t` of a cubic IS a cubic, which is what the flat map strokes) and
// is NOT on a sphere, where it hands back a different curve through the same
// two ends — measured at up to 2.0e-3 radians on this map's own shapes. So the
// renderer walks the whole leg up to the arrow's own parameter instead, and the
// two cannot disagree because there is only one curve.
{
    const globeSrc = readFileSync(new URL('../src/components/atlas/GlobeMap.tsx', import.meta.url), 'utf8');
    check('the tail is the curve the arrow is on, not a second one fitted to it',
        /const strokeLeg = \(leg: SphereLeg, upTo = 1\)/.test(globeSrc)
        && /sphereLegAt\(leg, \(i \/ LEG_SAMPLES\) \* upTo\)/.test(globeSrc)
        && !/sphereLegUpTo/.test(globeSrc));
    check('…and both of them are placed by DISTANCE along it',
        /const upTo = i === lastLeg && inAir \? sphereLegParam\(whole, frac\) : 1/.test(globeSrc)
        && /const t = leg \? sphereLegParam\(leg, frac\) : 0/.test(globeSrc));
}

// ---- how a topic is DRAWN, and where the camera looks -----------------------
//
// At its own place, at every zoom. Sliding a traced topic from its region's
// centre out to itself along the zoom's own ramp would make the route a
// function of the camera: a different shape at every distance, legs inside one
// region growing out of a point. There is no ramp, so what is pinned is its
// absence: no `journeyPlace`, a step's direction taken straight off the topic,
// and nothing in the trace's arithmetic reading the zoom.
{
    const globeSrc = readFileSync(new URL('../src/components/atlas/GlobeMap.tsx', import.meta.url), 'utf8');
    const flightSrc = readFileSync(new URL('../src/components/atlas/globeFlight.ts', import.meta.url), 'utf8');
    check('a traced topic is drawn where it is, not somewhere between it and its region',
        F.journeyPlace === undefined
        && !/journeyPlace/.test(flightSrc)
        && !/journeyPlace/.test(globeSrc)
        && /const dirOf = \(id: number\): Vec3 \| null => traceAt\.get\(id\)\?\.u \?\? null;/.test(globeSrc));
    // The other half of the same bargain: in a country too small for cities the
    // route's own topics are marked at every distance, or the line ends at places
    // with nothing on them. (With the cities in, the route's beads mark them:
    // the harness counts those on a drawn frame.)
    check('…and the route’s own dots are drawn however far out the reader is',
        /if \(detail > 0\.01 \|\| traceAt\) \{/.test(globeSrc)
        && /const solid = traceAt && onCourse \? Math\.max\(detail, TRACE_DOT_MIN\) : detail;/.test(globeSrc));
}

check('slerp crosses at a constant angular speed', (() => {
    const a = P.unit3([1, 0, 0]), b = P.unit3([0, 1, 1]);
    const total = angleBetween(a, b);
    for (let i = 0; i <= 10; i++) {
        const t = i / 10;
        if (!near(angleBetween(a, F.slerp(a, b, t)), total * t, 1e-9)) return false;
    }
    return true;
})());

check('the middle of a set of places is among them', (() => {
    const cluster = [[0, 0.1, 1], [0.1, 0, 1], [0.05, 0.05, 1]].map(v => ({ u: P.unit3(v), w: 1 }));
    const mid = F.meanDirection(cluster);
    return mid && cluster.every(p => angleBetween(mid, p.u) < 0.2);
})());
check('…and a set with no middle says so rather than inventing one',
    F.meanDirection([{ u: [0, 0, 1], w: 1 }, { u: [0, 0, -1], w: 1 }]) === null);
check('a weighted middle leans toward the weight', (() => {
    const a = P.unit3([1, 0, 0]), b = P.unit3([0, 1, 0]);
    const mid = F.meanDirection([{ u: a, w: 3 }, { u: b, w: 1 }]);
    return mid && angleBetween(mid, a) < angleBetween(mid, b);
})());

// ---- the land: territories, borders and a coastline -------------------------
//
// `globeTerritories.ts` shares the planet out: each region owns the ground
// nearest it (in units of its own size), and where nothing is near there is
// sea. Every way it can be wrong is a picture — a topic dot standing in the
// sea or on a neighbour's ground, a loop that does not close and fills a wedge
// of planet, a coast wound the wrong way so the waterlines ripple over the
// land. So each is asserted on real layouts rather than looked at.
console.log('\n--- the land');
{
    /** A bigger, denser library than the cube: the one that makes borders. */
    function manyRegions(n = 90, dim = 24) {
        let seed = 11;
        const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5; };
        const centres = Array.from({ length: 6 }, () => Array.from({ length: dim }, rnd));
        return Array.from({ length: n }, (_, i) => {
            const c = centres[i % centres.length];
            const v = c.map(x => x + rnd() * 0.6);
            return { centroid: v, members: Array.from({ length: 2 + (i * 7) % 40 }, () => ({})) };
        });
    }
    const layouts = [
        ['the cube library', globe],
        ['a 90-region library', await globeLayout(manyRegions())],
    ];
    for (const [name, lay] of layouts) {
        const seeds = lay.dirs.map((u, i) => ({ id: 100 + i, u, cap: lay.caps[i] }));
        const terrain = T.buildTerrain(seeds, 6);

        // THE invariant: every topic stands on its own territory. Topics are
        // placed anywhere in the unit disc of their cap (`capPoint`), rim
        // included, so the whole disc is sampled — centre, rings, the rim.
        let topics = 0, astray = 0;
        for (const s of seeds) {
            const [e1, e2] = P.tangentBasis(s.u);
            for (const r of [0, 0.35, 0.7, 1]) {
                for (let k = 0; k < 16; k++) {
                    const a = (k / 16) * Math.PI * 2;
                    const p = P.capPoint(s.u, e1, e2, r * Math.cos(a), r * Math.sin(a), s.cap);
                    topics++;
                    if (terrain.ownerAt(p) !== s.id) astray++;
                }
            }
        }
        check(`${name}: every topic stands on its own territory`, astray === 0,
            `${astray} of ${topics} sample positions on someone else's ground or at sea`);

        check(`${name}: every region has land`, terrain.territories.every(t => t.loops.length > 0),
            `${terrain.territories.filter(t => !t.loops.length).length} without a single loop`);
        check(`${name}: every outline is a closed loop of points on the sphere`,
            terrain.territories.every(t => t.loops.every(l => l.closed && l.pts.length >= 9
                && [...Array(l.pts.length / 3).keys()].every(i => near(Math.hypot(l.pts[i * 3], l.pts[i * 3 + 1], l.pts[i * 3 + 2]), 1, 1e-9)))));

        // Not vacuous: there IS sea, and there is more land than the caps alone.
        const capShare = lay.caps.reduce((a, c) => a + (1 - Math.cos(c)) / 2, 0);
        check(`${name}: land and sea both exist`,
            terrain.landShare > capShare && terrain.landShare < 0.8 && terrain.coasts.length > 0,
            `land ${(terrain.landShare * 100).toFixed(1)}%, caps ${(capShare * 100).toFixed(1)}%`);

        // Sides. A coast is traced with the SEA on its left and the land on its
        // right; a border with its lower id on the left. Stepping a hair off
        // each segment's midpoint, to either side, has to land on those owners.
        // Tallied rather than required everywhere: a swept speck (`SPECK`) is
        // cleaned in the drawing and not in the score, by design.
        const sidesOf = (land, list, leftOf, rightOf) => {
            let ok = 0, all = 0;
            for (const item of list) {
                const q = item.line.pts;
                for (let i = 0; i + 5 < q.length; i += 3) {
                    const a = [q[i], q[i + 1], q[i + 2]], b = [q[i + 3], q[i + 4], q[i + 5]];
                    const m = P.unit3([a[0] + b[0], a[1] + b[1], a[2] + b[2]]);
                    const t = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
                    const left = P.unit3(P.cross3(m, t));
                    const off = (s) => P.unit3([m[0] + left[0] * s, m[1] + left[1] * s, m[2] + left[2] * s]);
                    all++;
                    if (land.ownerAt(off(0.006)) === leftOf(item) && land.ownerAt(off(-0.006)) === rightOf(item)) ok++;
                }
            }
            return { ok, all };
        };
        const coast = sidesOf(terrain, terrain.coasts, () => T.OCEAN, c => c.b);
        check(`${name}: a coast has the sea on its left and its own land on its right`,
            coast.all > 0 && coast.ok / coast.all > 0.9, `${coast.ok}/${coast.all}`);
        // Pooled over rigid turns of the same layout: the mesh is fixed in
        // space, so turning a layout moves where its borders cross the
        // triangles, and one orientation alone scored the 90-region library
        // anywhere from 0.889 to 0.939 (temp/terra-polish/border-probe.mjs).
        // The pool is the layout's score, not one orientation's luck; a border
        // wound the wrong way scores near 0 at every turn.
        const rotZ = (v, t) => [v[0] * Math.cos(t) - v[1] * Math.sin(t), v[0] * Math.sin(t) + v[1] * Math.cos(t), v[2]];
        const rotX = (v, t) => [v[0], v[1] * Math.cos(t) - v[2] * Math.sin(t), v[1] * Math.sin(t) + v[2] * Math.cos(t)];
        const border = { ok: 0, all: 0 };
        for (const [a, b] of [[0, 0], [1, 0.5], [3, 2], [5, 1.3]]) {
            const turned = a === 0 && b === 0 ? terrain
                : T.buildTerrain(seeds.map(s => ({ ...s, u: rotX(rotZ(s.u, a), b) })), 6);
            const one = sidesOf(turned, turned.borders, x => x.a, x => x.b);
            border.ok += one.ok; border.all += one.all;
        }
        check(`${name}: a border has its two owners on its two sides (four turns pooled)`,
            border.all > 0 && border.ok / border.all > 0.9, `${border.ok}/${border.all}`);
        check(`${name}: every waterline lies in the sea`, (() => {
            let wet = 0, all = 0;
            for (const w of terrain.waterlines) {
                for (let i = 0; i < w.line.pts.length; i += 3) {
                    all++;
                    if (terrain.ownerAt([w.line.pts[i], w.line.pts[i + 1], w.line.pts[i + 2]]) === T.OCEAN) wet++;
                }
            }
            // Where two shores are closer than a ripple the ripple crosses the
            // strait — the land is painted over it, so that is allowed, rarely.
            return all > 0 && wet / all > 0.85;
        })());

        const again = T.buildTerrain(seeds.map(s => ({ ...s })), 6);
        check(`${name}: the same library draws the same coastline`,
            again.territories.length === terrain.territories.length
            && again.territories.every((t, i) => t.loops.length === terrain.territories[i].loops.length
                && t.loops.every((l, j) => l.pts.every((x, k) => x === terrain.territories[i].loops[j].pts[k]))));
    }

    const none = T.buildTerrain([], 3);
    check('an empty library is all sea', none.territories.length === 0 && none.landShare === 0
        && none.ownerAt([0, 0, 1]) === T.OCEAN);
    const one = T.buildTerrain([{ id: 7, u: [0, 0, 1], cap: 0.3 }], 4);
    check('a one-region library is one island with a coast',
        one.territories.length === 1 && one.territories[0].loops.length === 1 && one.coasts.length >= 1
        && one.ownerAt([0, 0, 1]) === 7 && one.ownerAt([0, 0, -1]) === T.OCEAN);
}

// ---- the sea, and the lines across the land --------------------------------
//
// A green page tint with a green accent can draw a planet of one colour: sea and unproven land 1.04:1 apart, and the borders —
// drawn in the body's own pale tone — invisible on land of that same pale tone.
// Every learner-choosable pair is checked here, with the pre-fix shapes run
// through the same measurement so the matrix cannot pass by measuring nothing.
console.log('\n--- the sea and the land\'s lines');
{
    const seaBundle = join(mkdtempSync(join(cache, 'globe-gates-')), 'sea.mjs');
    await esbuild.build({
        stdin: {
            contents: `export * from './src/components/atlas/globeSea.ts';
export { ramp, globeRamp, courseFill, mixCourseHue, regionColor, GLOBE_PALEST } from './src/components/atlas/atlasColors.ts';
export { regionNamesShown } from './src/components/atlas/atlasSettings.ts';
export { relLum, hexToRgb, hslToRgb, rgbToHsl } from './src/utils/color.ts';`,
            resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts',
        },
        bundle: true, format: 'esm', platform: 'node', outfile: seaBundle, logLevel: 'silent',
    });
    const S = await import(`file:///${seaBundle.replace(/\\/g, '/')}`);
    const colourSrc = readFileSync(new URL('../src/components/ui/ColorField.tsx', import.meta.url), 'utf8');
    const list = (name) => [...colourSrc.split(`export const ${name} = [`)[1].split('];')[0]
        .matchAll(/'(#[0-9a-fA-F]{6})'/g)].map(m => m[1]);
    const TINTS = list('THEME_TINTS'), ACCENTS = list('ACCENT_COLORS');
    const lum = (css) => S.relLum(S.parseColour(css));
    const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const sat = (css) => S.rgbToHsl(...S.parseColour(css))[1];
    /** `rgba(r,g,b,a)` laid over an opaque colour. */
    const over =(rgba, under) => {
        const [r, g, b, a] = rgba.match(/[\d.]+/g).map(Number);
        const u = S.parseColour(under);
        return `rgb(${[r, g, b].map((c, i) => Math.round(c * a + u[i] * (1 - a))).join(', ')})`;
    };
    // The theme's own surfaces, as `atlasSurfaces` reads them untinted.
    const SURF = {
        light: { ink: '#0f172a', lit: '#f5f8fb', untinted: '#f1f5f9' },
        dark: { ink: '#e2e8f0', lit: '#0f172a', untinted: '#253247' },
    };
    /** The pre-fix sea: the tint's lightness clamped into the band, nothing else. */
    const oldSea = (dark, tint, untinted) => {
        if (!tint) return untinted;
        const [h, s, l] = S.rgbToHsl(...S.hexToRgb(tint));
        const li = Math.min(dark ? 0.55 : 0.88, Math.max(dark ? 0.3 : 0.62, l));
        return `rgb(${S.hslToRgb(h, s, li).join(', ')})`;
    };

    let seaWorst = Infinity, seaAt = '', oldBelow = 0, borderWorst = Infinity, borderAt = '', oldBorderWorst = Infinity;
    let hueKept = true, wrongSide = 0, loudest = 0, oldLoud = 0, backdropWorst = Infinity;
    let drawnWorst = Infinity, drawnAt = '', drawnWrong = 0, oldDrawnWorst = Infinity;
    // How present a region is when drawn (GlobeMap): 1, a traced course's
    // others (0.28), a search's non-match (0.16), both, and gone.
    const PRESENCE = [1, 0.7, 0.5, 0.28, 0.16, 0.045, 0];
    const blend = (top, under, a) => over(`rgba(${S.parseColour(top).join(',')},${a})`, under);
    // Every course on Terra, not only the grey that stands in for them: a
    // saturated hue can miss its target luminance by clipping.
    const HUES = Array.from({ length: 24 }, (_, i) => ({ h: i / 24, s: 1 }));
    const STEPS = [0, 1, 2, 3, 4];
    for (const dark of [false, true]) {
        const surf = SURF[dark ? 'dark' : 'light'];
        // Behind the planet on a dark page: the page darkened 65% (GlobeMap).
        const backdrop = `rgb(${S.parseColour(surf.lit).map(c => Math.round(c * 0.35)).join(', ')})`;
        for (const tint of [...TINTS, null]) {
            // ONE sea per theme: `terraSea` takes no colour mode and no accent.
            const sea = S.terraSea({ dark, tint, untinted: surf.untinted });
            loudest = Math.max(loudest, sat(sea) - (dark ? S.SEA_MAX_SATURATION.dark : S.SEA_MAX_SATURATION.light));
            if (tint && sat(oldSea(dark, tint, surf.untinted)) > (dark ? S.SEA_MAX_SATURATION.dark : S.SEA_MAX_SATURATION.light) + 0.05) oldLoud++;
            if (dark) backdropWorst = Math.min(backdropWorst, ratio(lum(sea), lum(backdrop)));
            for (const accent of ACCENTS) {
                for (const mode of ['mastery', 'course']) {
                    // EVERY rung, not only the palest: a sea inside the ladder
                    // parts from the untouched land and meets a started one.
                    const lands = mode === 'course'
                        ? [undefined, ...HUES].flatMap(h => STEPS.map(st => S.courseFill(h, st, dark, 'globe')))
                        : S.globeRamp(accent, dark);
                    for (const l of lands) if (dark ? lum(sea) >= lum(l) : lum(sea) <= lum(l)) wrongSide++;
                    // …and AS DRAWN: the colour laid over bare ground at every
                    // presence, so a faded country never turns into water.
                    const ground = S.terraGround(sea, dark ? S.GLOBE_PALEST.dark : S.GLOBE_PALEST.light);
                    for (const l of lands) for (const a of PRESENCE) {
                        const c = blend(l, ground, a);
                        if (dark ? lum(c) <= lum(sea) : lum(c) >= lum(sea)) drawnWrong++;
                        const r = ratio(lum(c), lum(sea));
                        if (r < drawnWorst) { drawnWorst = r; drawnAt = `${dark ? 'dark' : 'light'} ${tint} ${accent} ${mode} ${l} at ${a}`; }
                        // The control: the pre-fix ground (white, or the page's
                        // own dark) under the pre-fix zoom fade (0.7 at full).
                        oldDrawnWorst = Math.min(oldDrawnWorst, ratio(lum(blend(l, dark ? surf.lit : '#ffffff', a * 0.7)), lum(sea)));
                    }
                    const land = lands.reduce((a, b) => (ratio(lum(sea), lum(b)) < ratio(lum(sea), lum(a)) ? b : a));
                    const r = ratio(lum(sea), lum(land));
                    if (r < seaWorst) { seaWorst = r; seaAt = `${dark ? 'dark' : 'light'} ${tint} ${accent} ${mode}`; }
                    if (ratio(lum(oldSea(dark, tint, surf.untinted)), lum(land)) < S.SEA_LAND_CONTRAST) oldBelow++;
                    if (tint && tint !== '#000000' && tint !== '#ffffff') {
                        const a = S.rgbToHsl(...S.hexToRgb(tint)), b = S.rgbToHsl(...S.parseColour(sea));
                        const dh = Math.min(Math.abs(a[0] - b[0]), 1 - Math.abs(a[0] - b[0]));
                        if (dh > 0.02) hueKept = false;
                    }
                    // A border is measured on the PALEST land: on a new library
                    // that is every country there is, and where the old pale
                    // border vanished.
                    const palest = mode === 'course'
                        ? [undefined, ...HUES].map(h => S.courseFill(h, 0, dark, 'globe'))
                        : [S.globeRamp(accent, dark)[0]];
                    const { border } = S.landLines(dark, surf.ink, surf.lit);
                    const oldBorder = `rgba(${S.parseColour(surf.lit).join(',')},${dark ? 0.9 : 0.85})`;
                    for (const p of palest) {
                        const b = ratio(lum(over(border, p)), lum(p));
                        if (b < borderWorst) { borderWorst = b; borderAt = `${dark ? 'dark' : 'light'} ${accent} ${mode} ${p}`; }
                    }
                    // The control is the pre-fix PAIR: the old border on the
                    // land Terra painted then, the flat map's ladder.
                    const oldPalest = mode === 'course'
                        ? [undefined, ...HUES].map(h => S.courseFill(h, 0, dark))
                        : [S.ramp(accent, dark)[0]];
                    for (const p of oldPalest) oldBorderWorst = Math.min(oldBorderWorst, ratio(lum(over(oldBorder, p)), lum(p)));
                }
            }
        }
    }
    check(`the sea stands ≥${S.SEA_LAND_CONTRAST}:1 off every rung of land for every tint × accent × mode × colour mode`,
        seaWorst >= S.SEA_LAND_CONTRAST - 1e-3, `worst ${seaWorst.toFixed(3)} at ${seaAt}`);
    check('…and the pre-fix sea did not (the control)', oldBelow > 0, `${oldBelow} pairs under`);
    check('the sea sits at the page\'s end of the ladder: paler than any land on a light page, darker on a dark one',
        wrongSide === 0, `${wrongSide} rungs on the wrong side`);
    // 0.04 of slack: a dark sea is a few 8-bit levels per channel, and rounding
    // to whole levels moves HSL saturation by that much on its own.
    check('the sea is quiet: its saturation is capped', loudest <= 0.04, `over by ${loudest.toFixed(3)}`);
    check('…and the pre-fix sea was louder for some tints (the control)', oldLoud > 0, `${oldLoud} tints`);
    check('a dark sea still stands off the near-black canvas behind the planet', backdropWorst >= 1.3,
        backdropWorst.toFixed(3));
    check(`land AS DRAWN, faded or not, stays ≥${S.SEA_LAND_CONTRAST}:1 off the sea and on the land's side of it`,
        drawnWorst >= S.SEA_LAND_CONTRAST - 1e-3 && drawnWrong === 0,
        `worst ${drawnWorst.toFixed(3)} at ${drawnAt}; ${drawnWrong} past the sea`);
    check('…and the pre-fix ground and zoom fade did not (the control)', oldDrawnWorst < S.SEA_LAND_CONTRAST,
        oldDrawnWorst.toFixed(3));
    {
        // The arithmetic above is only the picture if GlobeMap draws it that way.
        const globeSrc = readFileSync(new URL('../src/components/atlas/GlobeMap.tsx', import.meta.url), 'utf8');
        check('GlobeMap paints bare ground with terraGround at the palest rung',
            /ground:\s*terraGround\(\s*seaLit,\s*dark \? GLOBE_PALEST\.dark : GLOBE_PALEST\.light\s*\)/.test(globeSrc));
        check('…and lays a region\'s colour over it at its presence alone, no zoom fade',
            /ctx\.globalAlpha = dim;\s*\r?\n\s*ctx\.fillStyle = landPaint\(/.test(globeSrc)
            // landPaint keeps regionColor's answer per region for as long as
            // the colours it reads stay the same; it is that call, once.
            && /known = regionColor\(region, paint, courseHue, accent, dark, 'globe'\);/.test(globeSrc));
        // Terra's colours are the GLOBE's ladder at every call site; one left
        // on the flat map's would paint land the sea was never measured against.
        const calls = [
            ['GlobeMap.tsx', globeSrc, /\b(regionColor|courseFill)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g],
        ];
        for (const [file, src, re] of calls) {
            const sites = [...src.matchAll(re)];
            check(`${file}: every regionColor/courseFill call names the 'globe' surface (${sites.length} sites)`,
                sites.length >= 2 && sites.every(m => /'globe'\s*$/.test(m[2])),
                sites.filter(m => !/'globe'\s*$/.test(m[2])).map(m => m[0]).join(' | '));
        }
        const listSrc = readFileSync(new URL('../src/components/atlas/RegionList.tsx', import.meta.url), 'utf8');
        const viewSrc = readFileSync(new URL('../src/components/AtlasView.tsx', import.meta.url), 'utf8');
        check('the region list\'s swatch follows the surface it sits beside',
            /regionColor\([^)]*,\s*surface\s*\)/.test(listSrc));
        check('the legend\'s swatches follow the surface on screen',
            /courseSwatches\([\s\S]{0,200}?(surface|colourSurface)/.test(viewSrc));
    }

    // Course colour on Terra: untouched land is a pale TINT of the course,
    // never the near-grey the flat map's bottom rung is (held down by the
    // page there), and a shared region keeps its main course's hue.
    const course = { h: 0.75, s: 0.7 };
    let ladderOk = true;
    for (const dark of [false, true]) {
        const lums = [0, 1, 2, 3, 4].map(st => lum(S.courseFill(course, st, dark, 'globe')));
        for (let i = 1; i < 5; i++) if (dark ? lums[i] <= lums[i - 1] : lums[i] >= lums[i - 1]) ladderOk = false;
    }
    check('Terra\'s course ladder still steps one way with mastery, both modes', ladderOk);
    check('…its untouched rung is a PALE tint, lighter than the flat map\'s (light mode)',
        lum(S.courseFill(course, 0, false, 'globe')) >= lum(S.courseFill(course, 0, false)) + 0.08,
        `${lum(S.courseFill(course, 0, false, 'globe')).toFixed(3)} vs ${lum(S.courseFill(course, 0, false)).toFixed(3)}`);
    check('…and it carries the course\'s colour (≥2× the flat map\'s)',
        sat(S.courseFill(course, 0, false, 'globe')) >= 2 * sat(S.courseFill(course, 0, false)),
        `${sat(S.courseFill(course, 0, false, 'globe')).toFixed(2)} vs ${sat(S.courseFill(course, 0, false)).toFixed(2)}`);
    const shared = [{ id: 1, count: 6 }, { id: 2, count: 5 }];
    const hues = new Map([[1, { h: 0.33, s: 0.8 }], [2, { h: 0.83, s: 0.8 }]]);
    const onGlobe = S.mixCourseHue(shared, hues, 'globe'), onMap = S.mixCourseHue(shared, hues);
    check('a region two opposite courses share keeps the main one\'s hue on Terra, not grey',
        Math.abs(onGlobe.h - 0.33) < 1e-9 && onGlobe.s >= 0.6 * 0.8 - 1e-9, JSON.stringify(onGlobe));
    check('…while the flat map\'s mean of them is the near-grey Terra no longer draws (the control)',
        onMap.s < 0.2, JSON.stringify(onMap));

    // The names switch is about a traced course; with none, names always show.
    check('region names show with no course traced, whatever the switch says',
        S.regionNamesShown(false, false) && S.regionNamesShown(true, false));
    check('…and the switch still hides them over a traced course',
        !S.regionNamesShown(false, true) && S.regionNamesShown(true, true));
    check('the sea keeps the tint\'s HUE — its volume and lightness are what move', hueKept);
    check('a green page + a green accent is parted',
        ratio(lum(S.terraSea({ dark: false, tint: '#caf2d9', untinted: SURF.light.untinted })),
            lum(S.globeRamp('#047857', false)[0])) >= S.SEA_LAND_CONTRAST - 1e-3);
    // App colour climbs the globe's ladder, which is what the sea was measured
    // against above.
    const region = { mastery: { proven: 0 }, size: 10, projects: [] };
    check('App colour paints the globe ladder',
        S.regionColor(region, 'mastery', new Map(), '#047857', false, 'globe') === S.globeRamp('#047857', false)[0]);
    // The names rule is only a rule if the map asks it, with its trace.
    check('GlobeMap.tsx decides its names through regionNamesShown(…, !!tracing)',
        /regionNamesShown\(\s*\w+,\s*!!tracing\s*\)/.test(readFileSync(new URL('../src/components/atlas/GlobeMap.tsx', import.meta.url), 'utf8')));
    check('a border shows ≥1.3:1 on the palest land, every accent, both modes',
        borderWorst >= 1.3, `worst ${borderWorst.toFixed(3)} at ${borderAt}`);
    check('…and the pre-fix border did not (the control)', oldBorderWorst < 1.3, oldBorderWorst.toFixed(3));
    const { border, coast } = S.landLines(false, SURF.light.ink, SURF.light.lit);
    const alpha = (c) => Number(c.match(/[\d.]+/g)[3]);
    check('a border is fainter than a coast, so it never reads as a shore', alpha(border) < alpha(coast));
}

// ---- degenerate libraries ---------------------------------------------------
console.log('\n--- libraries with nothing to project');

for (const [label, rs] of [
    ['one region', [{ centroid: new Float64Array(8).fill(0.35), members: [{}] }]],
    ['three regions', cubeRegions(1, 8).slice(0, 3)],
    ['every centroid identical', Array.from({ length: 9 }, () => ({
        centroid: Float64Array.from({ length: 8 }, () => 0.35355339), members: [{}, {}],
    }))],
    ['no vectors at all', Array.from({ length: 5 }, () => ({ centroid: [], members: [{}] }))],
]) {
    const out = await globeLayout(rs);
    check(`${label}: still lands on the sphere`,
        out.dirs.length === rs.length && out.dirs.every(d => near(len(d), 1, 1e-9)),
        JSON.stringify(out.dirs[0]));
}
const emptyOut = await globeLayout([]);
check('an empty library is an empty layout, not a throw',
    emptyOut.dirs.length === 0 && emptyOut.caps.length === 0);

// Regions whose centroids are IDENTICAL. The separation pass invents a direction
// between two coincident centres, so it should never reach the last-resort
// shrink — and the last resort is the one path that could hand `scaleCaps` a
// scale of zero and draw an invisible planet. Assert what the reader gets: caps
// that exist, and no overlap.
for (const n of [2, 3, 6, 12]) {
    const same = Array.from({ length: n }, () => ({
        centroid: [0.4, 0.3, 0.2, 0.1],
        members: Array.from({ length: 20 }, (_, i) => i),
    }));
    const { dirs, caps } = await globeLayout(same);
    const smallest = Math.min(...caps);
    let worst = 0;
    for (let i = 0; i < dirs.length; i++) {
        for (let j = i + 1; j < dirs.length; j++) {
            worst = Math.max(worst, (caps[i] + caps[j]) / Math.max(1e-9, angleBetween(dirs[i], dirs[j])));
        }
    }
    check(`${n} identical centroids still get caps`, smallest > 0.01, `smallest ${smallest.toFixed(4)} rad`);
    check(`${n} identical centroids do not overlap`, worst <= 1.0001, `worst ${worst.toFixed(3)}`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
