// tools/atlas-world-gates.mjs — the atlas as one world: a flat map and a globe
// drawn by one renderer, countries that open into cities, and what to study next.
//
// Run:  node tools/atlas-world-gates.mjs [--root <checkout>]
//
// Why this exists: each of these draws a picture rather than throwing when it
// is wrong. A flat projection that squeezes the top of the sheet still draws a
// map — with every country near a pole smeared into a strip. Cities that are
// not equal still fill their country — with one topic owning half of it. A
// pick that inverts the projection badly still selects something — the
// neighbour. A planet held with land on its poles still turns. So the geometry
// is asserted directly on the real modules (bundled with esbuild, no DOM, no
// model, no network) and on the server's own layout.
//
// `--root` points every read at another checkout, so the same file can be run
// against the code from before this change and fail there.

import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const here = fileURLToPath(new URL('..', import.meta.url));
const rootArg = process.argv.indexOf('--root');
const ROOT = rootArg > 0 ? resolve(process.argv[rootArg + 1]) : here;
const at = (rel) => join(ROOT, rel);
const read = (rel) => (existsSync(at(rel)) ? readFileSync(at(rel), 'utf8') : null);

let failed = 0, passed = 0;
const check = (label, cond, extra = '') => {
    if (cond) { passed++; console.log(`  ok    ${label}`); }
    else { failed++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

const cache = join(here, 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const out = mkdtempSync(join(cache, 'atlas-world-gates-'));
/** Bundle one of the app's TS modules and import it; null (and a FAIL) when it
 *  is missing or does not build, so the rest of the suite still reports. */
async function load(rel, needs = []) {
    const file = at(rel);
    if (!existsSync(file)) { check(`${rel} exists`, false, 'not in this checkout'); return null; }
    const outfile = join(out, rel.replace(/[\\/]/g, '_').replace(/\.tsx?$/, '.mjs'));
    try {
        await esbuild.build({ entryPoints: [file], bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent' });
    } catch (err) {
        check(`${rel} builds`, false, String(err.message).split('\n')[0]);
        return null;
    }
    const mod = await import(pathToFileURL(outfile).href);
    const missing = needs.filter(n => !(n in mod));
    check(`${rel} exports ${needs.join(', ') || 'what the suite calls'}`, missing.length === 0, `missing ${missing.join(', ')}`);
    return missing.length ? null : mod;
}
async function serverModule(rel, needs = []) {
    if (!existsSync(at(rel))) { check(`${rel} exists`, false, 'not in this checkout'); return null; }
    const mod = await import(pathToFileURL(at(rel)).href);
    const missing = needs.filter(n => !(n in mod));
    check(`${rel} exports ${needs.join(', ')}`, missing.length === 0, `missing ${missing.join(', ')}`);
    return missing.length ? null : mod;
}

function rng(seed) {
    let s = (Math.imul(seed + 1, 2654435761) >>> 0) || 1;
    return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(a, b))));

const P = await load('src/components/atlas/globeProjection.ts',
    ['flatXY', 'flatLonLat', 'viewOfLonLat', 'rotate', 'unrotate', 'FLAT_HALF_W', 'FLAT_HALF_H', 'FLAT_DX_DLON', 'flatScale', 'flatScaleMax', 'flatCosLat', 'sameGround']);

// ---- the flat map keeps its shape --------------------------------------------
console.log('\n--- the flat map');
if (P) {
    // Shape: h/k, the north-south scale over the east-west scale, on the
    // central meridian. 1 is a true shape, below 1 squashed flat. Equal Earth,
    // the first try, was 0.59 at 60° — a country there drawn at little more
    // than half its height, which is what "squished at the top and bottom"
    // was — and 1.35 at the middle.
    const d = 1e-6;
    const hk = (lon, lat) => {
        const [x0, y0] = P.flatXY(lon, lat);
        const [xa, ya] = P.flatXY(lon, lat + d);
        const [xb, yb] = P.flatXY(lon + d, lat);
        const h = Math.hypot(xa - x0, ya - y0) / d;
        const k = Math.hypot(xb - x0, yb - y0) / (d * Math.cos(lat));
        return h / k;
    };
    // The rectangle is as wide as a desktop map's frame (π : 2), which is what
    // lets it fill the frame; the price is 0.67 at 60°, still above Equal
    // Earth's 0.59, and the middle, where the camera puts what is read, is true.
    const s60 = Math.min(hk(0, Math.PI / 3), hk(0, -Math.PI / 3));
    check('a country at 60° is not squashed as flat as Equal Earth drew it (h/k ≥ 0.65)', s60 >= 0.65, `h/k ${s60.toFixed(3)}`);
    check('…and one in the middle keeps its true shape (h/k within 1%)', Math.abs(hk(0, 0) - 1) <= 0.01, `h/k ${hk(0, 0).toFixed(3)}`);
    check('the sheet is shaped like a desktop map\'s frame (π : 2)', Math.abs(P.FLAT_HALF_W / P.FLAT_HALF_H - Math.PI / 2) < 1e-9,
        `${(P.FLAT_HALF_W / P.FLAT_HALF_H).toFixed(4)}`);
    const [xe] = P.flatXY(Math.PI, 0), [, yn] = P.flatXY(0, Math.PI / 2);
    check('the sheet is as wide and as tall as its constants say',
        Math.abs(xe - P.FLAT_HALF_W) < 1e-9 && Math.abs(yn - P.FLAT_HALF_H) < 1e-9, `${xe}, ${yn}`);
    // At zoom 1 every frame is covered edge to edge; a frame narrower than the
    // sheet (a phone, a 9:16 video) may zoom out until the world's whole width
    // is in it, so a course spread round the world can still be framed, and a
    // desktop window, which already shows it, stops at 1.
    if (P.flatUnit && P.flatMinK) {
        const covers = ([w, h]) => { const u = P.flatUnit(w, h); return 2 * P.FLAT_HALF_W * u >= w - 1e-9 && 2 * P.FLAT_HALF_H * u >= h - 1e-9; };
        const frames = [[1920, 1000], [1280, 800], [1400, 1000], [2560, 1080], [390, 600], [1080, 1920], [768, 1024]];
        check('at zoom 1 every frame is covered with no empty bands', frames.every(covers),
            frames.filter(f => !covers(f)).map(f => f.join('x')).join(', ') || 'all covered');
        const widthAtFloor = ([w, h]) => 2 * P.FLAT_HALF_W * P.flatUnit(w, h) * P.flatMinK(w, h) / w;
        const tall = [[390, 600], [1080, 1920], [768, 1024], [730, 1864]];
        // Exactly the whole width: not past it (bands beside the sheet), not
        // short of it (still cut).
        const off = Math.max(...tall.map(f => Math.abs(widthAtFloor(f) - 1)));
        check('…a frame much narrower than the sheet zooms out to exactly the world\'s whole width',
            off < 1e-9 && tall.every(f => P.flatMinK(...f) < 1), `off by ${off.toExponential(1)} frames`);
        // Either side of the cut-off: zoom 1 showing 79% of the width zooms
        // out, showing 81% does not (a = share · π/2 where the height binds).
        const near = (share) => [Math.round(1000 * share * Math.PI / 2), 1000];
        check('…the cut-off falls where it says (79% shown zooms out, 81% stops)',
            P.flatMinK(...near(0.79)) < 1 && P.flatMinK(...near(0.81)) === 1,
            `${P.flatMinK(...near(0.79)).toFixed(3)}, ${P.flatMinK(...near(0.81)).toFixed(3)}`);
        // 1570 × 1024 is the Map's area in a 1920 × 1080 window: 2% squarer
        // than the sheet, which is no reason to let bars back in.
        const wide = [[1920, 1000], [1280, 800], [2560, 1080], [1570, 1024], [1400, 1000]];
        check('…and a desktop-shaped one stops at zoom 1', wide.every(f => P.flatMinK(...f) === 1),
            wide.map(f => P.flatMinK(...f).toFixed(3)).join(', '));
    } else check('globeProjection exports flatUnit and flatMinK', false, 'missing');
    // The sheet is a rectangle: the seam is a straight vertical edge and each
    // pole a straight horizontal one, so the map fills a window's corners.
    let bent = 0;
    for (let i = 0; i <= 60; i++) {
        const lat = -Math.PI / 2 + (Math.PI * i) / 60, lon = -Math.PI + (2 * Math.PI * i) / 60;
        bent = Math.max(bent,
            Math.abs(P.flatXY(Math.PI, lat)[0] - P.FLAT_HALF_W), Math.abs(P.flatXY(-Math.PI, lat)[0] + P.FLAT_HALF_W),
            Math.abs(P.flatXY(lon, Math.PI / 2)[1] - P.FLAT_HALF_H), Math.abs(P.flatXY(lon, -Math.PI / 2)[1] + P.FLAT_HALF_H));
    }
    check('the flat map is a rectangle (its edges are the seam and the two poles, straight)', bent < 1e-9, `off by ${bent.toExponential(2)}`);
    const [xs] = P.flatXY(1e-4, 0);
    check('the drag gain is the sheet\'s own east-west scale at the centre',
        Math.abs(xs / 1e-4 - P.FLAT_DX_DLON) < 1e-6, `${(xs / 1e-4).toFixed(6)} vs ${P.FLAT_DX_DLON}`);

    // Picking inverts the projection: every point of the sheet comes back to
    // the place that drew it.
    let worst = 0, missed = 0, n = 0;
    for (let i = 0; i <= 40; i++) for (let j = 0; j <= 20; j++) {
        const lon = -Math.PI + 0.005 + (i / 40) * (2 * Math.PI - 0.01);
        const lat = -Math.PI / 2 + 0.005 + (j / 20) * (Math.PI - 0.01);
        const [x, y] = P.flatXY(lon, lat);
        const back = P.flatLonLat(x, y);
        n++;
        if (!back) { missed++; continue; }
        // Compared as places, so a pole's undefined longitude is not an error.
        worst = Math.max(worst, angle(P.viewOfLonLat(lon, lat), P.viewOfLonLat(back[0], back[1])));
    }
    check('every point of the flat map picks the place drawn there (within 1e-6 rad)',
        missed === 0 && worst < 1e-6, `${missed} of ${n} not found, worst ${worst.toExponential(2)}`);
    const off = [[P.FLAT_HALF_W * 1.05, 0], [0, P.FLAT_HALF_H * 1.05], [-P.FLAT_HALF_W * 1.02, -P.FLAT_HALF_H * 0.5], [P.FLAT_HALF_W * 0.5, -P.FLAT_HALF_H * 1.02]];
    check('a pick off the sheet picks nothing', off.every(([x, y]) => P.flatLonLat(x, y) === null),
        JSON.stringify(off.map(([x, y]) => P.flatLonLat(x, y))));

    // The whole pick: world → camera → sheet → back, at a camera turned and tipped.
    let worstPick = 0;
    const r = rng(7);
    for (let i = 0; i < 300; i++) {
        const z = 2 * r() - 1, a = 2 * Math.PI * r(), s = Math.sqrt(1 - z * z);
        const v = [s * Math.cos(a), s * Math.sin(a), z];
        const yaw = 2 * Math.PI * r() - Math.PI, pitch = (r() - 0.5) * 2;
        const [x, y] = P.rotate(v, yaw, pitch, true);
        const ll = P.flatLonLat(x, y);
        if (!ll) { worstPick = Infinity; break; }
        worstPick = Math.max(worstPick, angle(v, P.unrotate(P.viewOfLonLat(ll[0], ll[1]), yaw, pitch)));
    }
    check('a click on the flat map finds the place under it, at any camera', worstPick < 1e-6,
        `worst ${Number.isFinite(worstPick) ? worstPick.toExponential(2) : 'off the sheet'}`);

    // A course let go on the Map: the player gives its room back and a phone's list grows, so the
    // sheet's middle moves on screen. The ground the reader was looking at must not.
    {
        const spots = [], turned = [];
        for (const c of [{ w: 390, h: 564, lift: 61, to: 431, R: 161 }, { w: 928, h: 745, lift: 48, to: 745, R: 420 }, { w: 928, h: 745, lift: 48, to: 745, R: 900 }]) {
            const was = { cx: c.w / 2, cy: c.h / 2 - c.lift }, now = { cx: c.w / 2, cy: c.to / 2 };
            for (const yaw of [-2.9, 0.4, 9.1]) {
                const cam = { yaw, pitch: 0.15 }, to = P.sameGround(cam, c.R, was, now);
                if (!to) { spots.push(Infinity); continue; }
                turned.push(Math.abs(to.yaw - yaw));
                for (const [dx, dy] of [[0, 0], [90, 0], [-90, 40], [0, -90]]) {
                    const x = now.cx + dx, y = now.cy + dy;
                    const ll = P.flatLonLat((x - was.cx) / c.R, (was.cy - y) / c.R);
                    const v = P.rotate(P.unrotate(P.viewOfLonLat(...ll), cam.yaw, cam.pitch), to.yaw, to.pitch, true);
                    spots.push(Math.hypot(now.cx + v[0] * c.R - x, now.cy - v[1] * c.R - y));
                }
            }
        }
        check('letting a course go leaves the ground where it was on screen (within 6 px)', Math.max(...spots) < 6, `worst ${Math.max(...spots).toFixed(1)} px`);
        check('...and does not spin the sheet round to do it', Math.max(...turned) < 0.1, `turned ${Math.max(...turned).toFixed(3)}`);
        check('ground that is off the sheet is not held', P.sameGround({ yaw: 0, pitch: 0 }, 100, { cx: 0, cy: 0 }, { cx: 0, cy: 900 }) === null);
    }

    // One renderer, two projections, and nothing global between them: the
    // video stage mounts a second map beside the one on screen.
    const v = [0.3, 0.5, Math.sqrt(1 - 0.34)];
    const flat = P.rotate(v, 0.4, 0.2, true);
    const globe = P.rotate(v, 0.4, 0.2);
    const again = P.rotate(v, 0.4, 0.2);
    check('the flat projection is a parameter, not a switch the other map can see',
        flat[2] === 1 && Math.abs(Math.hypot(...globe) - 1) < 1e-9 && globe.every((c, i) => c === again[i])
        && !('projection' in P), `flat ${flat.map(c => c.toFixed(3))}, globe ${globe.map(c => c.toFixed(3))}`);
}

// ---- the planet is held with its poles on sea ---------------------------------
console.log('\n--- poles on sea, land toward the reader');
const G = await serverModule('server/globe.js', ['globeLayout', 'poleLoad', 'fibonacciSphere']);
const T = await load('src/components/atlas/globeTerritories.ts', ['buildTerrain', 'OCEAN', 'lineOf']);
const H = await load('src/components/atlas/homeView.ts', ['landView', 'flatHomeYaw', 'lastHome', 'keepHome', 'newOnTheMap']);
const libraries = [];
if (G) {
    const lib = (n, seed, dim = 6) => {
        const r = rng(seed);
        const centres = Array.from({ length: 4 }, () => Array.from({ length: dim }, () => r() * 2 - 1));
        return Array.from({ length: n }, (_, i) => ({
            centroid: centres[i % 4].map(x => x + (r() - 0.5) * 0.8),
            members: Array.from({ length: 2 + ((i * 7) % 23) }, () => ({})),
        }));
    };
    for (const [name, regions] of [['a 9-region library', lib(9, 1)], ['a 40-region library', lib(40, 2)], ['a 120-region library', lib(120, 3)]]) {
        const lay = await G.globeLayout(regions);
        libraries.push({ name, regions, lay });
        const poles = [[0, 0, 1], [0, 0, -1]];
        const onPole = lay.dirs.filter((d, i) => poles.some(p => angle(d, p) <= lay.caps[i])).length;
        check(`${name}: no region's ground covers a pole`, onPole === 0, `${onPole} do`);
        const least = Math.min(...G.fibonacciSphere(500).map(p => G.poleLoad(lay.dirs, lay.caps, p)));
        const load = G.poleLoad(lay.dirs, lay.caps, [0, 0, 1]);
        check(`${name}: the pole is where the land is thinnest`, load <= least * 1.1 + 1e-9,
            `load ${load.toFixed(5)}, least elsewhere ${least.toFixed(5)}`);
        const m = [0, 0, 0];
        lay.dirs.forEach((d, i) => { const w = 1 - Math.cos(lay.caps[i]); m[0] += d[0] * w; m[1] += d[1] * w; });
        check(`${name}: the land's weight faces the opening view's direction`, Math.abs(m[0]) < 1e-6 * (1 + Math.abs(m[1])) && m[1] > 0,
            `mean (${m[0].toFixed(4)}, ${m[1].toFixed(4)})`);
        if (T) {
            const terrain = T.buildTerrain(lay.dirs.map((u, i) => ({ id: i, u, cap: lay.caps[i] })));
            const sea = poles.filter(p => terrain.ownerAt(p) === T.OCEAN).length;
            check(`${name}: both poles are sea on the drawn planet`, sea === 2, `${sea} of 2`);
            // The globe's first picture is land: the middle of the opening
            // view (40° round its centre) holds more land than the planet
            // does on average. Round 3's Terra opened on open sea.
            const home = H && P ? lay.dirs.map((u, i) => ({ u, cap: lay.caps[i] })) : null;
            if (home) {
                const view = H.landView(home);
                const centre = P.unrotate([0, 0, 1], view.yaw, view.pitch);
                let near = 0, landNear = 0;
                for (const q of G.fibonacciSphere(6000)) {
                    if (angle(q, centre) > 40 * Math.PI / 180) continue;
                    near++;
                    if (terrain.ownerAt(q) !== T.OCEAN) landNear++;
                }
                check(`${name}: the globe opens on land, not sea`, landNear / near >= terrain.landShare,
                    `${(100 * landNear / near).toFixed(1)}% land in view, ${(100 * terrain.landShare).toFixed(1)}% on the planet`);
                // The flat map's seam (its left and right edges) cuts as little
                // land as any meridian does: a country there is drawn in halves.
                const seamLand = (yaw) => {
                    let land = 0;
                    for (let j = 1; j < 180; j++) {
                        const lat = -Math.PI / 2 + (j * Math.PI) / 180;
                        const lon = yaw + Math.PI;
                        if (terrain.ownerAt([Math.cos(lat) * Math.sin(lon), Math.cos(lat) * Math.cos(lon), Math.sin(lat)]) !== T.OCEAN) land++;
                    }
                    return land / 179;
                };
                const seam = seamLand(H.flatHomeYaw(home));
                let typical = 0;
                for (let k = 0; k < 36; k++) typical += seamLand((k * Math.PI) / 18) / 36;
                check(`${name}: the flat map's seam runs through sea`, seam <= typical * 0.6,
                    `${(100 * seam).toFixed(1)}% of the seam on land, ${(100 * typical).toFixed(1)}% for a meridian on average`);
            }
        }
    }
}

// ---- the map opens where it did, while that is still a good view ---------------
console.log('\n--- the opening view keeps still');
if (H && P) {
    const deg = Math.PI / 180;
    const at = (lon, lat, cap) => ({ u: [Math.cos(lat * deg) * Math.sin(lon * deg), Math.cos(lat * deg) * Math.cos(lon * deg), Math.sin(lat * deg)], cap: cap * deg });
    const turn = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) / deg;
    // Two continents, sea at 180° and at 60°..100°; the seam is the far side of the view.
    const land = [at(0, 10, 12), at(-30, -15, 10), at(30, 20, 10), at(140, 0, 12), at(150, 30, 8), at(-90, 5, 9), at(-120, -20, 9)];
    const share = (rs, yaw) => {
        const seam = at(yaw / deg + 180, 0, 0).u, all = rs.reduce((s, r) => s + 1 - Math.cos(r.cap), 0);
        let cut = 0;
        for (const r of rs) {
            let near = Infinity; // the seam's own half meridian, walked in steps of a degree
            for (let lat = -90; lat <= 90; lat++) near = Math.min(near, angle(r.u, [seam[0] * Math.cos(lat * deg), seam[1] * Math.cos(lat * deg), Math.sin(lat * deg)]));
            if (near < r.cap) cut += 1 - Math.cos(r.cap);
        }
        return cut / all;
    };
    const was = H.flatHomeYaw(land);
    const grown = [...land, at(was / deg + 192, 0, 9)];
    const kept = H.flatHomeYaw(grown, was);
    check('the flat map stays where it opened when a course joins beside its seam', turn(kept, was) < 1e-6 && turn(H.flatHomeYaw(grown), was) > 1,
        `${turn(kept, was).toFixed(1)}° turned, ${turn(H.flatHomeYaw(grown), was).toFixed(1)}° without the old view`);
    const over = [...land, at(was / deg + 180, 0, 11)];
    const moved = H.flatHomeYaw(over, was);
    check('...and moves when a region lies over the seam', share(over, was) > 0.06 && share(over, moved) <= 0.06, `${(100 * share(over, was)).toFixed(1)}% cut, then ${(100 * share(over, moved)).toFixed(1)}%`);
    let nearest = 180;
    for (let k = 0; k <= 180; k++) if ([k, -k].some(d => share(over, was + d * deg) <= 0.059)) { nearest = k; break; }
    check('...no further than it must', turn(moved, was) <= nearest + 2, `${turn(moved, was).toFixed(0)}°, the nearest good meridian is ${nearest}° away`);

    const small = [at(0, 5, 14), at(12, -10, 8)];
    check('...and an old view of other land is not kept', turn(H.flatHomeYaw(small, 140 * deg), H.flatHomeYaw(small)) < 1e-6, `${(H.flatHomeYaw(small, 140 * deg) / deg).toFixed(0)}°`);
    // Opened again with nothing changed: the view it chose is the one it keeps.
    const r = rng(41);
    const turned = Array.from({ length: 1500 }, () => {
        const rs = Array.from({ length: 5 + Math.floor(r() * 40) }, () => at(r() * 360 - 180, (r() - 0.5) * 150, r() < 0.2 ? 10 + r() * 14 : 2 + r() * 6));
        const first = H.flatHomeYaw(rs), globe = H.landView(rs);
        return Math.max(turn(H.flatHomeYaw(rs, first), first), turn(H.landView(rs, globe).yaw, globe.yaw));
    });
    const again = Array.from({ length: 1500 }, () => {
        const rs = Array.from({ length: 3 + Math.floor(r() * 12) }, () => at(r() * 360 - 180, (r() - 0.5) * 120, 8 + r() * 20));
        const opened = H.flatHomeYaw(rs, H.flatHomeYaw(rs.slice(0, -2)));
        return turn(H.flatHomeYaw(rs, opened), opened);
    });
    check('...also when it had to move for a new course', Math.max(...again) < 1e-6, `${again.filter(t => t > 1e-6).length} turned, the most ${Math.max(...again).toFixed(0)}°`);
    check('the same library opens the same way again, 1500 of them', Math.max(...turned) < 1e-6, `${turned.filter(t => t > 1e-6).length} turned, the most ${Math.max(...turned).toFixed(0)}°`);

    const view = H.landView(land);
    const more = [...land, at(50, 0, 6)];
    check('the globe keeps its view when a small course joins', JSON.stringify(H.landView(more, view)) === JSON.stringify(view), JSON.stringify(H.landView(more, view)));
    const elsewhere = [...land, ...[-1, 0, 1].flatMap(i => [at(150 + i * 28, 20, 14), at(150 + i * 28, -18, 14)])];
    const faced = H.landView(elsewhere, view);
    check('...and turns when most of the land is elsewhere', turn(faced.yaw, view.yaw) > 45 && turn(faced.yaw, H.landView(elsewhere).yaw) < 1e-6, `${turn(faced.yaw, view.yaw).toFixed(0)}°`);
    globalThis.localStorage = (() => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; })();
    H.keepHome('flat', { yaw: 1.5, pitch: 0 }); H.keepHome('globe', { yaw: -0.5, pitch: 0.2 });
    check('each surface remembers its own', JSON.stringify([H.lastHome('flat'), H.lastHome('globe')]) === '[{"yaw":1.5,"pitch":0},{"yaw":-0.5,"pitch":0.2}]', JSON.stringify([H.lastHome('flat'), H.lastHome('globe')]));
    localStorage.setItem('terramentor-map-home', '{"flat":{"yaw":"x"},"globe":');
    check('a broken memory is no memory', H.lastHome('flat') === null, String(H.lastHome('flat')));
    H.keepHome('flat', { yaw: 1, pitch: 0 });
    check('...and does not stay broken', H.lastHome('flat')?.yaw === 1, String(localStorage.getItem('terramentor-map-home')));

    // A course that was not on the map the last time.
    const seen = [[], [3, 5], [3, 5], [3, 5, 8, 7], [3, 5, 8, 7], [3, 5], [3, 5, 8], [3, 5, 8, 9]].map(ids => H.newOnTheMap(ids));
    check('the first map has nothing new on it, and a course that joins is new once, the newest of two', seen.slice(0, 5).join() === ',,,8,', seen.join());
    check('...one that was away and is back is not new', seen[6] === null && seen[7] === 9, seen.slice(6).join());
    localStorage.setItem('terramentor-map-seen', '{"a":');
    check('...and with a broken memory none is, until the next joins', H.newOnTheMap([1, 2]) === null && H.newOnTheMap([1, 2, 4]) === 4);
    globalThis.localStorage = { getItem: () => null, setItem: () => { throw new Error('full'); } };
    check('...nor where nothing can be kept', H.newOnTheMap([1, 2]) === null);
    delete globalThis.localStorage;
}

// ---- countries open into cities of one size ------------------------------------
console.log('\n--- cities');
const C = await load('src/components/atlas/globeCities.ts', ['buildCountryCities', 'buildCities', 'equalAreaPatch']);
if (C && T && P && libraries.length) {
    const { regions, lay } = libraries[1];
    const seeds = lay.dirs.map((u, i) => ({ id: i, u, cap: lay.caps[i] }));
    const terrain = T.buildTerrain(seeds);
    const land = new Map(terrain.territories.map(t => [t.id, t]));
    // Topics spread over each cap's disc the way the map places them: a
    // sunflower, so a region holds every spacing from crowded to sparse.
    const golden = Math.PI * (3 - Math.sqrt(5));
    const countries = seeds.map((s, i) => {
        const n = regions[i].members.length;
        const [e1, e2] = P.tangentBasis(s.u);
        const topics = Array.from({ length: n }, (_, k) => {
            const rr = Math.sqrt((k + 0.5) / n) * 0.9, a = k * golden;
            return { id: i * 1000 + k, u: P.capPoint(s.u, e1, e2, rr * Math.cos(a), rr * Math.sin(a), s.cap) };
        });
        return { id: i, u: s.u, cap: s.cap, topics };
    });
    // A point inside a set of loops, counted even-odd on the country's own
    // flat patch — the rule the canvas fills and clips by.
    const inLoops = (patch, loops, q) => {
        const [x, y] = patch.to(q[0], q[1], q[2]);
        let inside = false;
        for (const l of loops) {
            const pts = l.pts, n = pts.length / 3;
            let [xj, yj] = patch.to(pts[(n - 1) * 3], pts[(n - 1) * 3 + 1], pts[(n - 1) * 3 + 2]);
            for (let i = 0; i < n; i++) {
                const [xi, yi] = patch.to(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]);
                if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
                xj = xi; yj = yi;
            }
        }
        return inside;
    };
    let worstSpread = 0, worstName = '', gaps = 0, overlaps = 0, inside = 0, asked = 0, wrongCity = 0;
    let countWrong = 0, centreAstray = 0, centreOff = 0, built = 0, ms = 0;
    const r = rng(11);
    for (const c of countries) {
        const territory = land.get(c.id);
        if (!territory) continue;
        const t0 = performance.now();
        const cut = C.buildCountryCities(territory, c.u, c.topics, c.id);
        ms += performance.now() - t0;
        if (!cut) { countWrong++; continue; }
        built++;
        if (cut.cities.length !== c.topics.length) countWrong++;
        const patch = C.equalAreaPatch(c.u);
        const byId = new Map(cut.cities.map(x => [x.id, x]));
        for (const t of c.topics) {
            const ctr = cut.centres.get(t.id);
            const city = byId.get(t.id);
            if (!ctr || !city || !inLoops(patch, city.loops, ctr)) centreAstray++;
            if (!ctr || terrain.ownerAt(ctr) !== c.id) centreOff++;
        }
        if (c.topics.length < 2) continue;
        // Monte Carlo over the country: uniform points in a cap that holds it.
        let reach = 0;
        for (const l of territory.loops) for (let i = 0; i < l.pts.length; i += 3) reach = Math.max(reach, angle(c.u, [l.pts[i], l.pts[i + 1], l.pts[i + 2]]));
        const [e1, e2] = P.tangentBasis(c.u);
        const counts = new Map(c.topics.map(t => [t.id, 0]));
        for (let s = 0; s < 12000; s++) {
            const z = 1 - r() * (1 - Math.cos(reach)), a = 2 * Math.PI * r(), sn = Math.sqrt(1 - z * z);
            const q = [0, 1, 2].map(k => c.u[k] * z + (e1[k] * Math.cos(a) + e2[k] * Math.sin(a)) * sn);
            if (!inLoops(patch, territory.loops, q)) continue;
            inside++;
            let hits = 0, owner = -1;
            for (const city of cut.cities) if (inLoops(patch, city.loops, q)) { hits++; owner = city.id; }
            if (hits === 0) gaps++;
            else if (hits > 1) overlaps++;
            else {
                counts.set(owner, counts.get(owner) + 1);
                // The pointer's answer, against this suite's own reading of the outlines.
                if (s % 40 === 0) { asked++; if (C.cityAt?.(cut, q) !== owner) wrongCity++; }
            }
        }
        const vals = [...counts.values()];
        const spread = Math.max(...vals) / Math.max(1, Math.min(...vals));
        if (spread > worstSpread) { worstSpread = spread; worstName = `${c.topics.length} topics`; }
    }
    check('every country is cut, one city per topic', countWrong === 0 && built === countries.length,
        `${countWrong} wrong, ${built} of ${countries.length} built`);
    check('cities are one size: largest over smallest ≤ 1.7 in every country', worstSpread <= 1.7,
        `worst ${worstSpread.toFixed(2)} (${worstName})`);
    check('the cities fill their country: under 1% of it in no city', gaps / inside < 0.01,
        `${(100 * gaps / inside).toFixed(2)}% of ${inside} samples`);
    check('no ground is in two cities: under 1%', overlaps / inside < 0.01, `${(100 * overlaps / inside).toFixed(2)}%`);
    check('a pointer anywhere in a city finds that city, not only near its middle',
        asked > 200 && wrongCity / asked < 0.002, `${wrongCity} of ${asked} places wrong`);
    check('every topic\'s dot stands inside its own city', centreAstray === 0, `${centreAstray} do not`);
    check('every topic\'s dot stands on its own country', centreOff === 0, `${centreOff} do not`);
    console.log(`        (${built} countries cut in ${ms.toFixed(0)} ms)`);
    // The same country is cut the same way on every visit: the borders are
    // a function of the country, never of the frame or the order of visits.
    const c = countries.find(x => x.topics.length >= 8);
    const a1 = C.buildCountryCities(land.get(c.id), c.u, c.topics, c.id);
    const a2 = C.buildCountryCities(land.get(c.id), c.u, c.topics, c.id);
    const same = a1.borders.length === a2.borders.length
        && a1.borders.every((b, i) => b.pts.length === a2.borders[i].pts.length && b.pts.every((x, k) => x === a2.borders[i].pts[k]));
    check('a country is cut the same way every time', same);

    // City borders are cut at the coast when the cities are built, so the map
    // strokes them with no clip (a screen-sized clip per country was most of
    // what a drag cost up close). Cut wrong, it draws a picture: borders out
    // over the sea, or a gap in the middle of the land. Both are measured, on
    // each country's own patch: no border runs outside its country, and the
    // borders inside add up to half of every city's outline inside it (each
    // inland border is the edge of two cities; the rest of a city's outline is
    // past the coast).
    let outside = 0, segs = 0, borderLen = 0, cityLen = 0;
    const plen = (patch, a, b) => {
        const [x1, y1] = patch.to(a[0], a[1], a[2]), [x2, y2] = patch.to(b[0], b[1], b[2]);
        return Math.hypot(x2 - x1, y2 - y1);
    };
    const at3 = (pts, i) => [pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]];
    const mid = (a, b) => { const m = [a[0] + b[0], a[1] + b[1], a[2] + b[2]], l = Math.hypot(...m); return m.map(v => v / l); };
    for (const c of countries) {
        if (c.topics.length < 2) continue;
        const territory = land.get(c.id);
        const cut = territory && C.buildCountryCities(territory, c.u, c.topics, c.id);
        if (!cut) continue;
        const patch = C.equalAreaPatch(c.u);
        for (const b of cut.borders) {
            // A closed border (a city wholly inland) does not repeat its first
            // point: its last edge runs back to it.
            const n = b.pts.length / 3, edges = b.closed ? n : n - 1;
            for (let i = 0; i < edges; i++) {
                const p = at3(b.pts, i), q = at3(b.pts, (i + 1) % n);
                segs++;
                if (!inLoops(patch, territory.loops, mid(p, q))) outside++;
                borderLen += plen(patch, p, q);
            }
        }
        for (const city of cut.cities) for (const l of city.loops) {
            const n = l.pts.length / 3;
            for (let i = 0; i < n; i++) {
                const p = at3(l.pts, i), q = at3(l.pts, (i + 1) % n);
                // Finely, so a segment across the coast counts only its inland
                // part, and along the straight segment on the patch, which is
                // what the borders' own length is measured along.
                const [px, py] = patch.to(p[0], p[1], p[2]), [qx, qy] = patch.to(q[0], q[1], q[2]);
                for (let k = 0; k < 8; k++) {
                    const ax = px + (qx - px) * k / 8, ay = py + (qy - py) * k / 8;
                    const zx = px + (qx - px) * (k + 1) / 8, zy = py + (qy - py) * (k + 1) / 8;
                    if (inLoops(patch, territory.loops, patch.from((ax + zx) / 2, (ay + zy) / 2))) cityLen += Math.hypot(zx - ax, zy - ay);
                }
            }
        }
    }
    check('no city border runs out past its coast', segs > 0 && outside === 0, `${outside} of ${segs} segments outside`);
    const ratio = cityLen > 0 ? (2 * borderLen) / cityLen : 0;
    check('no inland city border is lost: borders = half the cities\' inland outline, within 2%',
        Math.abs(ratio - 1) < 0.02, `ratio ${ratio.toFixed(4)}`);
    console.log(`        (${segs} border segments, inland ratio ${ratio.toFixed(4)})`);
    // The cutter itself, on shapes whose answer is known: a square with a
    // square lake, crossed by a line and ringed by loops.
    if (typeof C.clipToOutline === 'function' && typeof C.outlineOf === 'function') {
        const sq = (x0, y0, s, cw) => {
            const p = [[x0, y0], [x0 + s, y0], [x0 + s, y0 + s], [x0, y0 + s]];
            return Float64Array.from((cw ? p.reverse() : p).flat());
        };
        const o = C.outlineOf([sq(0, 0, 10, false), sq(4, 4, 2, true)]);
        const len = pieces => pieces.reduce((s, pc) => s + pc.line.slice(1).reduce((t, q, i) => t + Math.hypot(q[0] - pc.line[i][0], q[1] - pc.line[i][1]), 0), 0);
        const across = C.clipToOutline([[-5, 5], [15, 5]], false, o);
        check('a line across land and a lake keeps the two stretches of land', across.length === 2 && Math.abs(len(across) - 8) < 1e-9,
            `${across.length} pieces, length ${len(across)}`);
        // A line that only touches a lake's tip has not entered the lake: the
        // touch must not be read as a crossing (and so cost the real ones).
        const diamond = C.outlineOf([sq(0, 0, 10, false), Float64Array.from([5, 5, 6, 6, 5, 7, 4, 6])]);
        const touch = C.clipToOutline([[-1, 5], [11, 5]], false, diamond);
        check('a line touching a lake\'s tip stays one stretch of land', touch.length === 1 && Math.abs(len(touch) - 10) < 1e-9,
            `${touch.length} pieces, length ${len(touch)}`);
        // …and corners are where it does cross: this diagonal enters at one
        // corner of the coast, crosses the lake corner to corner, and leaves at
        // the other.
        const corner = C.clipToOutline([[-2, 12], [12, -2]], false, o);
        check('a line through corners of the coast and the lake keeps both stretches of land',
            corner.length === 2 && Math.abs(len(corner) - 8 * Math.SQRT2) < 1e-9, `${corner.length} pieces, length ${len(corner)}`);
        const ring = C.clipToOutline([[1, 1], [9, 1], [9, 9], [1, 9]], true, o);
        check('a loop that never leaves the land comes back whole and closed', ring.length === 1 && ring[0].closed && ring[0].line.length === 4);
        const half = C.clipToOutline([[5, -5], [5, 1], [8, 1], [8, -5]], true, o);
        check('a loop half out at sea comes back as one open stretch',
            half.length === 1 && !half[0].closed && Math.abs(len(half) - 5) < 1e-9, `${half.length} pieces, length ${len(half)}`);
        // The same loop started on land: its inland stretch is cut in two by the
        // loop's own start, and has to come back joined across it.
        const joined = C.clipToOutline([[5, 1], [8, 1], [8, -5], [5, -5]], true, o);
        const ends = joined[0]?.line ?? [];
        check('a loop that starts on land and leaves comes back as one stretch joined across its start',
            joined.length === 1 && !joined[0].closed && Math.abs(len(joined) - 5) < 1e-9
                && ends.length === 4 && ends[0][1] === 0 && ends[3][1] === 0,
            `${joined.length} pieces, length ${len(joined)}`);
        const sea = C.clipToOutline([[20, 20], [30, 20]], false, o);
        check('a line all at sea comes back as nothing', sea.length === 0);
    } else check('globeCities.ts exports clipToOutline and outlineOf', false);
}

// ---- the cities' build always settles -----------------------------------------
// A stub Worker the suite answers by hand: the build's every ending, in order.
console.log('\n--- building the cities');
const CB = await load('src/components/atlas/cityBuild.ts', ['citiesFor', 'citiesReady']);
if (CB) {
    // Cities are cached by the places they were cut from: a coast redrawn
    // with the same number of points and the same two ends is another coast.
    // A missing export fails here rather than skipping the check.
    const coast = (mid) => [{ id: 1, loops: [{ pts: new Float64Array([1, 0, 0, 0, mid, 0.6, 0, 0, 1]) }] }];
    const regionsAt = [{ id: 1, u: [0, 0, 1], topics: [{ id: 7, u: [0, 0, 1] }] }];
    const keyed = typeof CB.cityKey === 'function';
    check('cities are cached by every point of the coast, not its length and ends',
        keyed && CB.cityKey(coast(0.8), regionsAt) !== CB.cityKey(coast(0.7), regionsAt),
        keyed ? '' : 'cityBuild.ts does not export cityKey');
}
if (CB) {
    const hadWorker = globalThis.Worker;
    const workers = [];
    class StubWorker {
        constructor() { workers.push(this); this.onmessage = null; this.onerror = null; }
        postMessage(data) { this.sent = data; }
        terminate() { this.ended = true; }
        reply(data) { this.onmessage?.({ data: { key: this.sent.key, ...data } }); }
        fail() { this.onerror?.({ type: 'error' }); }
    }
    const settle = (p, ms = 500) => Promise.race([
        p.then(v => ({ ok: true, v }), e => ({ ok: false, e: String(e?.message ?? e) })),
        new Promise(r => setTimeout(() => r({ ok: null }), ms)),
    ]);
    globalThis.Worker = StubWorker;
    // A build that failed in the worker would fail the same way on the page,
    // after freezing it for seconds: that failure is the answer.
    const failedJob = CB.citiesFor([], [], 'gate-error');
    workers.at(-1).reply({ type: 'error', message: 'stub' });
    const errored = await settle(failedJob);
    check('a build that failed in the worker fails, not run again on the page', errored.ok === false, JSON.stringify(errored));
    const made = workers.length;
    const again = CB.citiesFor([], [], 'gate-error');
    check('…and the next map of that atlas asks again', workers.length === made + 1);
    workers.at(-1).reply({ type: 'done', cities: new Map() });
    await settle(again);
    const noStart = CB.citiesFor([], [], 'gate-nostart');
    workers.at(-1).fail();
    const started = await settle(noStart);
    check('a worker that cannot start hands the build to the page', started.ok === true && started.v instanceof Map, JSON.stringify(started));
    // Two atlases in quick succession (a region renamed mid-build): the older,
    // slower build lands last and must not take the newer one's place.
    const slow = CB.citiesFor([], [], 'gate-old'); const wOld = workers.at(-1);
    const fresh = CB.citiesFor([], [], 'gate-new'); const wNew = workers.at(-1);
    wNew.reply({ type: 'done', cities: new Map([[1, 'new']]) });
    await settle(fresh);
    wOld.reply({ type: 'done', cities: new Map([[1, 'old']]) });
    await settle(slow);
    check('a slower build for a replaced atlas does not displace the current one', CB.citiesReady('gate-new')?.get(1) === 'new');
    // No worker at all, and the build throws inside its timer: still settles.
    globalThis.Worker = undefined;
    let uncaught = null;
    const keep = (err) => { uncaught = err; };
    process.on('uncaughtException', keep);
    const thrown = await settle(CB.citiesFor(null, [], 'gate-throw'));
    process.off('uncaughtException', keep);
    check('a build that throws on the page rejects rather than hanging', thrown.ok === false,
        uncaught ? `uncaught: ${uncaught.message}` : JSON.stringify(thrown));
    globalThis.Worker = hadWorker;
}

// ---- names and lines ----------------------------------------------------------
console.log('\n--- names and lines');
const L = await load('src/components/atlas/mapLabels.ts', ['labelOrder']);
if (L) {
    const claims = [
        { name: 'big', selected: false, focus: false, undimmed: false, size: 90 },
        { name: 'searched', selected: false, focus: false, undimmed: true, size: 5 },
        { name: 'hovered', selected: false, focus: true, undimmed: false, size: 3 },
        { name: 'picked', selected: true, focus: false, undimmed: false, size: 1 },
        { name: 'searched big', selected: false, focus: false, undimmed: true, size: 40 },
    ];
    const order = [...claims].sort(L.labelOrder).map(c => c.name).join(' > ');
    check('names claim their ground: picked > hovered > left standing by a search > size',
        order === 'picked > hovered > searched big > searched > big', order);
}
// Loaded on its own so it also runs (and fails) on a checkout without
// `labelOrder`: two names one above the other must not touch, or they read as
// one name. Text is measured by a stub (7px a character), one line at 12px.
const LB = await load('src/components/atlas/mapLabels.ts', ['createLabeller']);
if (LB) {
    const stub = () => ({
        drawn: [], font: '', globalAlpha: 1, textAlign: '', lineJoin: '', lineWidth: 0, strokeStyle: '', fillStyle: '',
        measureText: (t) => ({ width: t.length * 7 }),
        strokeText() { }, fillText(t) { this.drawn.push(t); },
    });
    const style = { size: 12, weight: 600, alpha: 1 };
    const lh = 12 * 1.16;
    const below = (dy) => {
        const ctx = stub();
        const lab = LB.createLabeller(ctx, { width: 400, height: 300, ink: '#000', halo: '#fff' });
        lab.wrapLabel('Matrix Methods', 200, 150, style, 300);
        return lab.wrapLabel('Logic and Proofs', 200, 150 + lh + dy, style, 300);
    };
    check('a name 1px under another is dropped: stacked edge to edge they read as one name', !below(1));
    check('…and one a clear gap under it is kept', below(8));
}
const J = await load('src/components/atlas/journeyStyle.ts', ['JOURNEY_MAX_WIDTH', 'JOURNEY_HALO_WIDTH']);
if (J) {
    check('the route is a thin line over the cities (≤ 2.4 px at its widest, halo ≤ 2.4)',
        J.JOURNEY_MAX_WIDTH <= 2.4 && J.JOURNEY_HALO_WIDTH <= 2.4, `${J.JOURNEY_MAX_WIDTH} + halo ${J.JOURNEY_HALO_WIDTH}`);
}
const LL = await load('src/components/atlas/cityLines.ts', ['cityLines', 'waterlines']);
if (LL) {
    check('zoomed out the sea keeps its waterlines, up close none crosses a strait',
        LL.waterlines(0) === 1 && LL.waterlines(1) === 0 && LL.waterlines(0.5) > 0 && LL.waterlines(0.5) < 1);
    const far = LL.cityLines(0, 1), close = LL.cityLines(1, 40), mid = LL.cityLines(0.5, 40);
    check('a country drawn whole has a grey border 1 px wide, and no city borders',
        far.bold === 0 && far.borderWidth === 1 && far.cityBorderAlpha === 0);
    const small = LL.cityLines(1, 6);
    check('small cities get thinner borders, still thinner than their country\'s',
        small.cityBorderWidth < close.cityBorderWidth && small.borderWidth > small.cityBorderWidth,
        `${small.cityBorderWidth} in ${small.borderWidth}, up close ${close.cityBorderWidth} in ${close.borderWidth}`);
    check('…and an open country\'s border is wider than any city border',
        close.bold === 1 && close.borderWidth > close.cityBorderWidth, `${close.borderWidth} vs ${close.cityBorderWidth}`);
    check('…getting there smoothly', mid.bold > 0 && mid.bold < 1);
}

// ---- a drag redraws only what shows ------------------------------------------
// The sheet re-projects the land on every frame of a drag, through a projection
// with five trig calls a point. Zoomed out, a dozen traced points fall in one
// pixel; drawing them all made a drag on the Map twice the work of the old
// bubble map's. Asserted on the real outlines of a 120-region planet, at the
// home zoom of a 1280×800 window.
console.log('\n--- a drag redraws only what shows');
const LD = await load('src/components/atlas/lineDetail.ts', ['lineImportance', 'importanceOf', 'sheetTolerance', 'keptOnSheet', 'DETAIL_PX']);
if (LD && P && T && libraries.length) {
    // The scale a point's importance is multiplied by is the sheet's largest
    // on that point's row, measured here from the projection itself, to 89°.
    let under = 0, over = 0;
    const d = 1e-6;
    for (let j = 0; j <= 178; j++) {
        const lat = (-89 + j) * Math.PI / 180;
        let most = 0;
        for (let i = 0; i <= 40; i++) {
            const lon = -Math.PI + 0.001 + (i / 40) * (2 * Math.PI - 0.002);
            const [x0, y0] = P.flatXY(lon, lat), [xa, ya] = P.flatXY(lon, lat + d), [xb, yb] = P.flatXY(lon + d / Math.cos(lat), lat);
            const a = [(xa - x0) / d, (ya - y0) / d], b = [(xb - x0) / d, (yb - y0) / d];
            const E = a[0] ** 2 + a[1] ** 2, F = a[0] * b[0] + a[1] * b[1], Gs = b[0] ** 2 + b[1] ** 2;
            most = Math.max(most, Math.sqrt((E + Gs + Math.sqrt((E - Gs) ** 2 + 4 * F * F)) / 2));
        }
        const said = P.flatScaleMax(Math.cos(lat));
        under = Math.max(under, most / said - 1);
        over = Math.max(over, said / most - 1);
    }
    check('the tolerance uses the sheet\'s largest stretch on each row, to 89° (within 0.1%)', under < 1e-3 && over < 1e-3,
        `under by ${(100 * under).toFixed(3)}%, over by ${(100 * over).toFixed(3)}%`);
    const across = P.flatScale(P.flatCosLat(P.flatXY(0, Math.PI / 3)[1]));
    check('a cap at 60° is drawn twice as wide as one in the middle (the rectangle\'s cost, said out loud)',
        Math.abs(across[0] / P.flatScale(1)[0] - 2) < 1e-6, `${(across[0] / P.flatScale(1)[0]).toFixed(4)}×`);

    const { lay } = libraries[2];
    const terrain = T.buildTerrain(lay.dirs.map((u, i) => ({ id: i, u, cap: lay.caps[i] })));
    const lines = [...terrain.coasts.map(c => c.line), ...terrain.waterlines.map(w => w.line), ...terrain.territories.flatMap(t => t.loops)];
    const homeR = Math.max(1280 / (2 * P.FLAT_HALF_W), 800 / (2 * P.FLAT_HALF_H));
    const share = (R) => {
        const tol = LD.sheetTolerance(R);
        let kept = 0, all = 0;
        for (const l of lines) {
            const imp = LD.importanceOf(l.pts); all += imp.length;
            for (let j = 0; j < imp.length; j++) {
                const z = l.pts[j * 3 + 2];
                if (LD.keptOnSheet(imp[j], tol, Math.sqrt(Math.max(0, 1 - z * z)))) kept++;
            }
        }
        return kept / all;
    };
    const home = share(homeR), close = share(homeR * 16);
    check('zoomed out, a frame projects at most 60% of the land\'s points', home <= 0.6, `${(100 * home).toFixed(1)}% at home zoom`);
    check('…and zoomed all the way in nearly all of them (≥ 90%)', close >= 0.9, `${(100 * close).toFixed(1)}% at 16×`);

    // What is left out stays within a pixel of the line drawn in its place:
    // every traced point, projected, against the simplified polyline, for a
    // few cameras and zooms (away from the seam and the camera's poles, where
    // the sheet breaks the line anyway).
    const segDist = (px, py, ax, ay, bx, by) => {
        const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
        const t = L2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2)) : 0;
        return Math.hypot(px - ax - t * dx, py - ay - t * dy);
    };
    let worst = 0, measured = 0;
    for (const R of [homeR, homeR * 4]) {
        const tol = LD.sheetTolerance(R);
        for (const [yaw, pitch] of [[0, 0], [1.3, 0], [-2.2, 0], [0.7, 0.4]]) {
            const cY = Math.cos(yaw), sY = Math.sin(yaw), cP = Math.cos(pitch), sP = Math.sin(pitch);
            for (const l of lines) {
                const pts = l.pts, imp = LD.importanceOf(pts), n = imp.length;
                const sheet = [];
                for (let j = 0; j < n; j++) {
                    const x1 = pts[j * 3] * cY - pts[j * 3 + 1] * sY, y1 = pts[j * 3] * sY + pts[j * 3 + 1] * cY;
                    const vy = pts[j * 3 + 2] * cP - y1 * sP, vz = pts[j * 3 + 2] * sP + y1 * cP;
                    const lon = Math.atan2(x1, vz), lat = Math.asin(Math.max(-1, Math.min(1, vy)));
                    const [x, y] = P.flatXY(lon, lat);
                    sheet.push([x * R, y * R, lon, lat]);
                }
                let prev = 0;
                for (let j = 1; j < n; j++) {
                    if (!LD.keptOnSheet(imp[j], tol, Math.cos(sheet[j][3]))) continue;
                    if (Math.abs(sheet[prev][2] - sheet[j][2]) < Math.PI) {
                        for (let m = prev + 1; m < j; m++) {
                            if (Math.PI - Math.abs(sheet[m][2]) < 0.15 || Math.abs(sheet[m][3]) > 72 * Math.PI / 180) continue;
                            measured++;
                            worst = Math.max(worst, segDist(sheet[m][0], sheet[m][1], sheet[prev][0], sheet[prev][1], sheet[j][0], sheet[j][1]));
                        }
                    }
                    prev = j;
                }
            }
        }
    }
    check('…and a point left out is never more than a pixel from the line drawn (≤ 1 px)', measured > 0 && worst <= 1,
        `worst ${worst.toFixed(3)} px over ${measured} points left out`);

    // Past 72° from the camera's equator the sheet stretches without bound.
    // Land gets there on screen only when the sheet is tipped, which a zoom
    // allows only once it is close (`sheetPitch` in GlobeMap.tsx): every
    // camera the map permits, then, with what a 1280×800 frame shows of that
    // band, the seam's stroke break excepted.
    const sheetPitch = (k) => 1.5 * Math.max(0, Math.min(1, (k - 1) / 3));
    let poleWorst = 0, poleMeasured = 0;
    for (const k of [1, 1.15, 1.3, 1.6, 2, 3, 4, 8]) {
        const R = homeR * k, tol = LD.sheetTolerance(R);
        for (const yaw of [0, 1.3, -2.2]) for (const sign of [1, -1]) {
            const pitch = sign * sheetPitch(k);
            const cY = Math.cos(yaw), sY = Math.sin(yaw), cP = Math.cos(pitch), sP = Math.sin(pitch);
            for (const l of lines) {
                const pts = l.pts, imp = LD.importanceOf(pts), n = imp.length;
                const sheet = [];
                for (let j = 0; j < n; j++) {
                    const x1 = pts[j * 3] * cY - pts[j * 3 + 1] * sY, y1 = pts[j * 3] * sY + pts[j * 3 + 1] * cY;
                    const vy = pts[j * 3 + 2] * cP - y1 * sP, vz = pts[j * 3 + 2] * sP + y1 * cP;
                    const lon = Math.atan2(x1, vz), lat = Math.asin(Math.max(-1, Math.min(1, vy)));
                    const [x, y] = P.flatXY(lon, lat);
                    sheet.push([x * R, y * R, lon, lat]);
                }
                let prev = 0;
                for (let j = 1; j < n; j++) {
                    if (!LD.keptOnSheet(imp[j], tol, Math.cos(sheet[j][3]))) continue;
                    if (Math.abs(sheet[prev][2] - sheet[j][2]) < Math.PI) {
                        for (let m = prev + 1; m < j; m++) {
                            const [x, y, lon, lat] = sheet[m];
                            if (Math.abs(lat) <= 72 * Math.PI / 180 || Math.PI - Math.abs(lon) < 0.15) continue;
                            if (Math.abs(x) > 640 || Math.abs(y) > 400) continue;
                            poleMeasured++;
                            poleWorst = Math.max(poleWorst, segDist(x, y, sheet[prev][0], sheet[prev][1], sheet[j][0], sheet[j][1]));
                        }
                    }
                    prev = j;
                }
            }
        }
    }
    check('…and past 72°, where a tipped sheet can show land, within a pixel and a half (1.15 px measured)',
        poleMeasured > 0 && poleWorst <= 1.5, `worst ${poleWorst.toFixed(3)} px over ${poleMeasured} points left out`);
}
const globeDraws = read('src/components/atlas/GlobeMap.tsx') || '';
check('the sheet draws each outline at its zoom\'s detail (GlobeMap reads importanceOf + sheetTolerance)',
    /importanceOf\(/.test(globeDraws) && /sheetTolerance\(/.test(globeDraws));
if (LB) {
    // A name is measured once, not on every frame it is placed again.
    let measures = 0;
    const ctx = {
        font: '', globalAlpha: 1, textAlign: '', lineJoin: '', lineWidth: 0, strokeStyle: '', fillStyle: '',
        measureText: (t) => { measures++; return { width: t.length * 7 }; },
        strokeText() { }, fillText() { },
    };
    const frame = () => {
        const lab = LB.createLabeller(ctx, { width: 400, height: 300, ink: '#000', halo: '#fff' });
        lab.wrapLabel('Fourier series and their convergence', 200, 150, { size: 12, weight: 600, alpha: 1 }, 120);
    };
    frame();
    const first = measures;
    frame();
    check('the next frame places the same name without measuring it again', first > 0 && measures === first,
        `${first} measures on the first frame, ${measures - first} on the second`);
    // The place a replay has reached: the head stands on its dot and claims
    // 12px round it; the name stands on a line 22.5px above. A two-line name
    // grows upward from there and still gets its place.
    const landed = LB.createLabeller(ctx, { width: 400, height: 300, ink: '#000', halo: '#fff' });
    landed.reserve(200 - 12, 150 - 12, 200 + 12, 150 + 12);
    check('a two-line name over the replay\'s head grows up and clear of it',
        landed.wrapLabel('Fourier series and their convergence', 200, 150 - 22.5, { size: 13, weight: 700, alpha: 1 }, 160, 2, 'bottom') === true);
    const globeLabels = read('src/components/atlas/GlobeMap.tsx') || '';
    check('…and the map names the place reached that way',
        /wrapLabel\(label\.topic\.title,[^;]*'bottom'\)/.test(globeLabels));

    // A topic's name is whole or absent: one that runs off the side of the map
    // slides back in while it still stands over its point, and is dropped once
    // it cannot; nothing is placed under a panel floating over the map.
    // 'Reading Practice' is 16 characters, 112px + 6px of box.
    const stub = () => ({
        drawn: [], font: '', globalAlpha: 1, textAlign: '', lineJoin: '', lineWidth: 0, strokeStyle: '', fillStyle: '',
        measureText: (t) => ({ width: t.length * 7 }),
        strokeText() { }, fillText(t) { this.drawn.push(t); },
    });
    const style = { size: 12, weight: 600, alpha: 1 };
    const one = (fn) => {
        const c = stub();
        const lab = LB.createLabeller(c, { width: 400, height: 300, ink: '#000', halo: '#fff' });
        const ok = fn(lab);
        lab.flush();
        return { ok, c };
    };
    const slid = (() => {
        const c = stub();
        let x = null;
        c.fillText = function (t, cx) { this.drawn.push(t); x = cx; };
        const lab = LB.createLabeller(c, { width: 400, height: 300, ink: '#000', halo: '#fff', defer: false });
        const ok = lab.wrapLabel('Reading Practice', 380, 150, style, 300);
        return { ok, x };
    })();
    check('a name running off the right edge slides back in, whole',
        slid.ok && slid.x != null && slid.x + 56 <= 400 - 2 + 1e-9 && slid.x - 56 >= 0, JSON.stringify(slid));
    check('…and is dropped when sliding it in would leave its point outside it',
        !one(lab => lab.wrapLabel('Reading Practice', 398, 150, style, 300)).ok);
    // A one-letter name (7px) is narrower than the margin a slid name keeps
    // round its point; in the open it must still be placed.
    check('a name narrower than that margin is still placed in the open',
        one(lab => lab.wrapLabel('C', 200, 150, style, 300)).ok);
    check('a name cut by the top of the map is dropped, not printed in half',
        !one(lab => lab.wrapLabel('Reading Practice', 200, 3, style, 300)).ok);
    check('a name under a panel over the map is not placed there',
        !one(lab => { lab.reserve(150, 130, 260, 170); return lab.wrapLabel('Reading Practice', 200, 150, style, 300); }).ok);
    // A name points at its dot, so the dot must show: a name whose dot is
    // already covered by an earlier name is not placed, and a placed name's dot
    // is kept clear of every later one.
    const dot = (x, y) => ({ x0: x - 4, y0: y - 4, x1: x + 4, y1: y + 4 });
    check('a name whose dot an earlier name already covers is not placed',
        !one(lab => { lab.wrapLabel('Reading Practice', 200, 150, style, 300); return lab.wrapLabel('Grammar', 200, 120, style, 300, 2, 'bottom', dot(200, 150)); }).ok);
    check('…and a placed name\'s dot is not printed across by the next name',
        !one(lab => { lab.wrapLabel('Grammar', 200, 100, style, 300, 2, 'bottom', dot(200, 150)); return lab.wrapLabel('Reading Practice', 200, 150, style, 300); }).ok);
    check('…while a dot clear of every name lets its name stand on it',
        one(lab => lab.wrapLabel('Grammar', 200, 144, style, 300, 2, 'bottom', dot(200, 150))).ok);
    check('…and the map reserves every panel floating over it before placing names',
        /querySelectorAll\('\[data-map-chrome\] \.pointer-events-auto'\)[\s\S]{0,400}labeller\.reserve\(/.test(globeLabels));

    check('a dot whose name is on the map is ringed in the name\'s ink',
        /if \(placedName && ring\) named\.push/.test(globeLabels) && /ctx\.strokeStyle = palette\.ink;\s*ctx\.lineWidth = 1\.5;/.test(globeLabels));
}

// ---- what to study next -------------------------------------------------------
console.log('\n--- study this next');
const S = await serverModule('server/studyNext.js', ['studyNext']);
if (S) {
    const m = (id, project_id, status, vec, extra = {}) => ({ id, project_id, status, vec, title: `Topic ${id}`, is_leaf: 1, completed_iso: null, ...extra });
    const done = (id, p, vec, when, title) => m(id, p, 'completed', vec, { completed_iso: when, ...(title ? { title } : {}) });
    const regions = [
        { members: [
            done(1, 10, [1, 0, 0], '2026-10-01T10:00:00Z', 'Module 9.5: Limits'),
            m(2, 10, 'not_started', [0.9, 0.1, 0]),
            m(3, 10, 'not_started', [0, 1, 0]),
            m(4, 10, 'not_started', [1, 0, 0], { is_leaf: 0 }),          // a heading
            m(5, 10, 'in_progress', [1, 0, 0]),                        // already begun
            m(14, 10, 'not_started', [1, 0, 0], { attempts: 3 }),        // answered, status not moved
            m(15, 10, 'not_started', [1, 0, 0], { sub: { seen: 2 } }),  // cards met
            m(16, 10, 'not_started', [NaN, 0, 0]),                     // a broken vector
            m(17, 10, 'not_started', null),                            // no vector at all
        ] },
        { members: [
            done(6, 20, [0, 0, 1], '2026-08-01T10:00:00Z'),            // a paused course
            m(7, 20, 'not_started', [0, 0, 1]),
        ] },
        { members: [
            done(8, 10, [0, 1, 0], '2026-10-02T10:00:00Z'),
            m(9, 10, 'not_started', [0, 0.6, 0.8]),
        ] },
        { members: [m(10, 10, 'not_started', [1, 0, 0])] },             // nothing finished here
        { members: [
            done(11, 30, [1, 0, 0], '2026-09-20T10:00:00Z'),
            m(12, 30, 'not_started', [0.8, 0.6, 0]),
            m(13, 30, 'not_started', [0.7, 0.71, 0]),
        ] },
    ];
    let got = [];
    try { got = await S.studyNext(regions); } catch (err) { check('a broken or missing vector does not stop the build', false, err.message); }
    check('the not-started topic nearest a finished one, one per region, best first',
        JSON.stringify(got.map(g => g.topicId)) === '[2,12,9]', JSON.stringify(got));
    check('…saying which finished topic it is near, by its clean name',
        got[0]?.nearId === 1 && got[0]?.nearTitle === 'Limits', JSON.stringify(got[0]));
    check('…and which region it is in', got.map(g => g.regionId).join() === '0,4,2', got.map(g => g.regionId).join());
    check('a paused course, a heading, or begun work is never suggested',
        !got.some(g => [4, 5, 7].includes(g.topicId)));
    // Region 0 alone: with topics 2 and 3 started too, what is left there is
    // the answered topic, the one with cards met and the two without a vector.
    const rest = [{ members: regions[0].members.map(x => [2, 3].includes(x.id) ? { ...x, status: 'in_progress' } : x) }];
    let restGot = null;
    try { restGot = await S.studyNext(rest); } catch (err) { restGot = err.message; }
    check('…nor a topic answered or with cards met while its status still says not started, nor one with no usable vector',
        Array.isArray(restGot) && restGot.length === 0, JSON.stringify(restGot));
    check('at most the limit', (await S.studyNext(regions, { limit: 1 })).length === 1);
    check('a limit of none suggests none', (await S.studyNext(regions, { limit: 0 })).length === 0);
    // A fourth region with its own suggestion: the default is three, not all.
    const four = [...regions, { members: [done(20, 30, [0, 1, 0], '2026-09-21T10:00:00Z'), m(21, 30, 'not_started', [0, 0.5, 0.866])] }];
    check('three by default, however many regions have one', (await S.studyNext(four)).length === 3);
    check('a library with nothing finished suggests nothing', (await S.studyNext([{ members: [m(1, 1, 'not_started', [1])] }])).length === 0);
    // Two topics in one region whose scores round alike: the nearer one is
    // the suggestion, not the lower id.
    const close = await S.studyNext([{ members: [
        done(30, 40, [1, 0], '2026-10-01T10:00:00Z'),
        m(31, 40, 'not_started', [0.99990, 0.01414]),
        m(32, 40, 'not_started', [0.99994, 0.01095]),
    ] }]);
    check('ranked on the full score, rounded only on the way out', close[0]?.topicId === 32, JSON.stringify(close));
    // The newest finish has no vector yet: it is not on the map, but it still
    // says the learner moved on, and the older course is no longer current.
    const moved = [{ members: [done(40, 50, [1, 0], '2026-06-01T10:00:00Z'), m(41, 50, 'not_started', [0.9, 0.1])] }];
    const finishes = [{ project_id: 50, completed_iso: '2026-06-01T10:00:00Z' }, { project_id: 60, completed_iso: '2026-10-01T10:00:00Z' }];
    check('which course is under way counts finishes not on the map yet',
        (await S.studyNext(moved)).length === 1 && (await S.studyNext(moved, { finishes })).length === 0);
    // A large region is compared in slices, with the event loop let in
    // between: another request is not held up for the whole build.
    const wide = (seed) => { const r = rng(seed); return Array.from({ length: 768 }, () => r() - 0.5); };
    const big = [{ members: [
        ...Array.from({ length: 60 }, (_, i) => done(1000 + i, 70, wide(i), '2026-10-01T10:00:00Z')),
        ...Array.from({ length: 60 }, (_, i) => m(2000 + i, 70, 'not_started', wide(100 + i))),
    ] }];
    const order = [];
    setImmediate(() => order.push('tick'));
    await Promise.resolve(S.studyNext(big)).then(() => order.push('done'));
    check('a large region lets other work in while it is compared', order[0] === 'tick', order.join());
    const src = read('server/studyNext.js') || '';
    check('it reads no clock: "now" is the library\'s own latest finish', !/Date\.now|new Date\(\s*\)/.test(src));
    const atlasSrc = read('server/atlas.js') || '';
    check('the atlas build sends it', /studyNext\(/.test(atlasSrc) && /\bnext\b[^;]*builtAt/.test(atlasSrc));
    // …and the page shows it: at the top of the region list, out of the way of
    // a search, each row the same row a region's topic list draws, starting
    // the lesson of the topic it names (study-doors-gates: with its own mark).
    const pageSrc = read('src/components/AtlasView.tsx') || '';
    const hintSrc = read('src/components/atlas/StudyNext.tsx') || '';
    check('the region list opens with it, except while searching',
        /\{!query\.trim\(\) && <StudyNext next=\{data\.next\} regions=\{data\.regions\} \/>\}\s*<RegionList/.test(pageSrc));
    // The reason leads the line: after a long course name it was cut off.
    check('…each row a topic row that starts its lesson and says first what it is near',
        /<TopicRow[\s\S]{0,400}?tr\("Near \{\{topic\}\} · \{\{course\}\}"[\s\S]{0,200}?studyNode\(topic\.projectId, topic\.id\)/.test(hintSrc)
        && /<TopicRow\b/.test(read('src/components/atlas/RegionList.tsx') || ''));
}

// ---- one renderer ----------------------------------------------------------------
console.log('\n--- one renderer');
check('the bubble map is gone (src/components/atlas/AtlasMap.tsx)', !existsSync(at('src/components/atlas/AtlasMap.tsx')));
const view = read('src/components/AtlasView.tsx') || '';
check('the Map surface is the globe renderer, unrolled', /<GlobeMap\b[^>]*\bflat=\{/.test(view.replace(/\s+/g, ' ')) && !/AtlasMap\b/.test(view));
const globeSrc = read('src/components/atlas/GlobeMap.tsx') || '';
// The one deliberate module-level `let` is `driftSpent` (the first planet of a
// session drifts, no later one); a zoom range or a fade is per map.
const moduleLets = [...globeSrc.matchAll(/^(?:let|var)\s+(\w+)/gm)].map(x => x[1]).filter(n => n !== 'driftSpent');
check('no state is shared between two mounted maps (no module-level let but driftSpent)',
    globeSrc.length > 0 && moduleLets.length === 0, moduleLets.join(', '));
const leftovers = ['src/components/AtlasView.tsx', 'src/components/atlas/GlobeMap.tsx', 'src/components/atlas/globeCities.ts',
    'src/components/atlas/globeProjection.ts', 'server/atlas.js']
    .filter(f => /MOCKUP|atlas_mock|__globe\b|WORLD_MOCK/.test(read(f) || ''));
check('no prototype switch or dev hook is left in', leftovers.length === 0, leftovers.join(', '));
const stage = read('src/components/atlas/AtlasRenderStage.tsx') || '';
check('the video stage draws with the same renderer', /GlobeMap/.test(stage) && !/AtlasMap\b/.test(stage));

// ---- a recording that fails -------------------------------------------------------
// The GIF encoder runs in a worker and can throw on its closing message (out of
// memory on a long film). The page must hear that and stop waiting, and the
// learner must be told in their own language, not in the thrown text.
console.log('\n--- a recording that fails');
{
    const rec = await load('src/components/atlas/videoRecorder.ts', ['recordCanvasGif']);
    if (rec) {
        const workers = [];
        class FakeWorker {
            constructor() { this.terminated = false; workers.push(this); }
            postMessage() {}
            terminate() { this.terminated = true; }
        }
        const ctx2d = { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }) };
        const names = ['Worker', 'document', 'requestAnimationFrame', 'cancelAnimationFrame'];
        const had = names.map(n => [n, n in globalThis, globalThis[n]]);
        globalThis.Worker = FakeWorker;
        globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx2d }) };
        globalThis.requestAnimationFrame = () => 1;
        globalThis.cancelAnimationFrame = () => {};
        try {
            const recorder = rec.recordCanvasGif({ width: 2, height: 2 }, 10);
            const worker = workers[0];
            const outcome = recorder.stop().then(() => 'resolved', e => `rejected: ${e.message}`);
            // The encoder throws while writing the file, after `finish` was sent.
            worker.onmessage({ data: { type: 'error', message: 'out of memory' } });
            const result = await Promise.race([outcome, new Promise(r => setTimeout(() => r('still waiting'), 300))]);
            check('a GIF encoder that throws on the closing message ends the stop with that error, not a wait for ever',
                result === 'rejected: out of memory', result);
            check('…and its worker is let go', worker.terminated === true);
        } finally {
            for (const [n, was, value] of had) { if (was) globalThis[n] = value; else delete globalThis[n]; }
        }
    }
    const stageSrc = read('src/components/atlas/AtlasRenderStage.tsx') || '';
    // Every call is the bare translated sentence: `onFailed(tr("…") + e.message)`
    // and `onFailed(String(e))` would both pass a looser "no .message" scan.
    const failedCalls = [...stageSrc.matchAll(/\bonFailed\(([^;]*)\);/g)].map(m => m[1].trim());
    check('a failed recording is toasted in the learner’s language, never as the thrown message',
        failedCalls.length === 3 && failedCalls.every(a => /^tr\("[^"]+"\)$/.test(a)), JSON.stringify(failedCalls));
    check('…and the thrown error is still written to the console for whoever has to find out why',
        (stageSrc.match(/console\.warn\(/g) || []).length >= 2);
    const modalSrc = read('src/components/atlas/AtlasSettingsModal.tsx') || '';
    check('the pause slider’s unit is a translated key, not a Latin "s" after the number',
        /tr\("\{\{seconds\}\}s", \{ seconds: num\(settings\.holdMs/.test(modalSrc) && !/\)\}s\s*$/m.test(modalSrc));
}

// ---- what to study next, drawn -----------------------------------------------
// Last, because it puts a DOM on the globals: the real StudyNext and TopicRow in
// jsdom, with only the store and the translation stubbed.
console.log('\n--- study next, drawn');
if (existsSync(at('src/components/atlas/StudyNext.tsx'))) {
    const { JSDOM } = require('jsdom');
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
    for (const name of ['HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent']) globalThis[name] = dom.window[name];
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const stubs = {
        'react-i18next': `export const useTranslation = () => ({ i18n: { language: 'en' },
            t: (key, o) => o ? Object.keys(o).reduce((s, n) => s.split('{{' + n + '}}').join(String(o[n])), key) : key });`,
        i18n: `export default { t: (s) => s, language: 'en' }; export const k = (s) => s; export const currentLocale = () => 'en';`,
        store: `export const useStore = (sel) => sel({ studyNode: (p, n) => globalThis.__opened.push([p, n]) });`,
    };
    const stubPlugin = {
        name: 'stubs',
        setup(b) {
            b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
            b.onResolve({ filter: /^(\.\.\/)+store$/ }, () => ({ path: 'store', namespace: 'stub' }));
            b.onResolve({ filter: /^(\.\.\/)+i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
            b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js', resolveDir: ROOT }));
        },
    };
    const outfile = join(out, 'study-next.cjs');
    await esbuild.build({
        stdin: {
            contents: [
                `export { default as StudyNext } from './src/components/atlas/StudyNext.tsx';`,
                `export { default as TopicRow } from './src/components/atlas/TopicRow.tsx';`,
                `export { default as BridgeList } from './src/components/atlas/BridgeList.tsx';`,
                `export { default as TracePanel } from './src/components/atlas/TracePanel.tsx';`,
                `export { setNumberPreference } from './src/utils/numberFormat.ts';`,
            ].join('\n'),
            resolveDir: ROOT, loader: 'tsx',
        },
        bundle: true, format: 'cjs', platform: 'node', outfile, jsx: 'automatic', packages: 'external',
        plugins: [stubPlugin], logLevel: 'silent',
    });
    const React = require('react');
    const { createRoot } = require('react-dom/client');
    const { StudyNext, TopicRow, BridgeList, TracePanel, setNumberPreference } = require(outfile);
    globalThis.__opened = [];
    const el = document.createElement('div');
    document.body.appendChild(el);
    const root = createRoot(el);
    const topic = (id, title, extra = {}) => ({ id, title, status: 'not_started', projectId: 10, projectName: 'Calculus',
        projectColor: null, mastery: 0, attempts: 0, transferred: false, parentId: null, ...extra });
    const regions = [{ id: 0, topics: [topic(5, 'Derivatives'), topic(6, 'Limits', { status: 'completed' })] }];
    // The second suggestion names a topic the page's regions do not hold (a
    // build newer than the list): it is left out, not drawn as a blank row.
    const next = [
        { topicId: 5, regionId: 0, nearId: 6, nearTitle: 'Limits', similarity: 0.9 },
        { topicId: 99, regionId: 3, nearId: 1, nearTitle: 'Gone', similarity: 0.5 },
    ];
    await React.act(async () => root.render(React.createElement(StudyNext, { next, regions })));
    const rows = [...el.querySelectorAll('button[data-row]')];
    // Each name is wrapped in a first-strong isolate (U+2068 .. U+2069) so it
    // keeps its own direction inside an Arabic sentence; the reading drops them.
    const [fsi, pdi] = [String.fromCharCode(0x2068), String.fromCharCode(0x2069)];
    const plainText = (s) => s.split(fsi).join('').split(pdi).join('');
    check('a suggestion is drawn as a row: the topic, then what it is near and its course',
        rows.length === 1 && rows[0].textContent.includes('Derivatives') && plainText(rows[0].textContent).includes('Near Limits · Calculus'),
        rows.map(r => plainText(r.textContent)).join(' | '));
    check('…each name in that line keeps its own direction (isolated)',
        rows.length === 1 && rows[0].textContent.includes(`${fsi}Limits${pdi}`) && rows[0].textContent.includes(`${fsi}Calculus${pdi}`));
    await React.act(async () => { rows[0]?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
    check('…and pressing it starts that topic\'s lesson in its course', JSON.stringify(globalThis.__opened) === '[[10,5]]',
        JSON.stringify(globalThis.__opened));
    await React.act(async () => root.render(React.createElement(StudyNext, { next: [], regions })));
    check('with nothing to suggest it draws nothing', el.innerHTML === '', el.innerHTML.slice(0, 120));
    await React.act(async () => root.unmount());

    // The dot's colour is the only sighted cue for where a topic stands, so the
    // row must say it in words too.
    console.log('\n--- a topic row says its status in words');
    {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const r = createRoot(host);
        const words = async (status, extra = {}) => {
            await React.act(async () => r.render(React.createElement(TopicRow, {
                topic: topic(7, 'Integrals', { status, ...extra }), detail: 'Calculus', onOpen: () => {},
            })));
            return [...host.querySelectorAll('.sr-only')].map(n => n.textContent).join('|');
        };
        check('a proven topic reads "Proven"', (await words('completed')).includes('Proven'));
        check('a topic with answers of its own reads "In progress"', (await words('not_started', { attempts: 3 })).includes('In progress'));
        check('a skipped topic reads "Skipped"', (await words('skipped')).includes('Skipped'));
        check('an untouched topic reads "Not started"', (await words('not_started')).includes('Not started'));
        await React.act(async () => r.unmount());
    }

    // The pairs are laid side by side by the list's own measured width. A list
    // that first mounts with no pairs must still be measured when they arrive.
    console.log('\n--- the pair list is measured when its pairs arrive late');
    {
        const observed = [];
        globalThis.ResizeObserver = class {
            constructor(cb) { this.cb = cb; }
            observe(el) { observed.push({ el, cb: this.cb }); }
            disconnect() {}
        };
        const host = document.createElement('div');
        document.body.appendChild(host);
        const r = createRoot(host);
        const side = (id, title) => ({ id, projectId: id, title, projectName: `Course ${id}` });
        const bridge = { a: side(1, 'Derivatives'), b: side(2, 'Differentiation'), similarity: 0.9, proven: false };
        await React.act(async () => r.render(React.createElement(BridgeList, { bridges: [] })));
        await React.act(async () => r.render(React.createElement(BridgeList, { bridges: [bridge] })));
        await React.act(async () => {
            for (const { cb } of observed) cb([{ contentRect: { width: 700 } }]);
        });
        const pair = host.querySelector('li > div');
        check('pairs that arrive after the first render are laid across in a wide list',
            !!pair && /\bflex-row\b/.test(pair.className), pair ? pair.className : 'no pair drawn');
        await React.act(async () => r.unmount());
        delete globalThis.ResizeObserver;
    }

    // A count is written the way the reader chose to read numbers (Settings,
    // Numbers), the same on every surface that shows it.
    console.log('\n--- the course player writes its counts in the chosen number style');
    {
        setNumberPreference('1.234,5');
        const host = document.createElement('div');
        document.body.appendChild(host);
        const r = createRoot(host);
        const trace = {
            projectId: 1, name: 'Calculus', points: new Map(), undated: 2345, startedAt: null,
            journey: Array.from({ length: 1234 }, (_, i) => i + 1),
        };
        const props = (step) => ({
            course: { name: 'Calculus' }, onClose() {}, trace, step, playing: false, onPlay() {}, onPause() {},
            onRestart() {}, onOpenSettings() {}, progressAt: () => null,
        });
        await React.act(async () => r.render(React.createElement(TracePanel, props(null))));
        check('the proven count follows the number style', host.textContent.includes('1.234 proven'), host.textContent);
        check('the undated count follows it too', host.textContent.includes('2.345 proven with no date'), host.textContent);
        await React.act(async () => r.render(React.createElement(TracePanel, props(5))));
        check('the step counter follows it, both as drawn and as spoken',
            host.textContent.includes('5/1.234') && host.textContent.includes('Step 5 of 1.234'), host.textContent);
        await React.act(async () => r.unmount());
        setNumberPreference('auto');
    }
}

// ---- the hand on the map: wheel, keys, buttons, the open card ---------------
console.log('\n--- the hand on the map');
{
    const I = await load('src/components/atlas/globeInput.ts', ['wheelPixels', 'globeKeyAction', 'pressesMap', 'resolveHeld']);
    if (I) {
        // A line-mode wheel (Firefox, some mice) reports 3 for a notch; read as
        // pixels it zoomed about thirty times slower than a pixel-mode one.
        const line = I.wheelPixels({ deltaMode: 1, deltaY: 3 });
        check('a line-mode wheel notch zooms about as far as a pixel-mode one (3 lines ~ 100 px)',
            line >= 80 && line <= 120, `${line} px`);
        check('a pixel-mode wheel is read as it is', I.wheelPixels({ deltaMode: 0, deltaY: 100 }) === 100);
        const page = I.wheelPixels({ deltaMode: 2, deltaY: 1 });
        check('a page-mode wheel step is a big step, not a screenful of zoom', page >= 200 && page <= 800, `${page} px`);

        check('Ctrl + minus is the browser\'s page zoom, not the map\'s',
            I.globeKeyAction({ key: '-', ctrlKey: true }) === null);
        check('…and Cmd + plus, Alt + 0 too',
            I.globeKeyAction({ key: '+', metaKey: true }) === null && I.globeKeyAction({ key: '0', altKey: true }) === null);
        check('AltGr (Ctrl and Alt together on Windows) is not a chord: a layout typing minus with it still zooms',
            I.globeKeyAction({ key: '-', ctrlKey: true, altKey: true, getModifierState: k => k === 'AltGraph' }) === 'zoomOut');
        check('plain minus still zooms the map out, an arrow still turns it',
            I.globeKeyAction({ key: '-' }) === 'zoomOut' && I.globeKeyAction({ key: 'ArrowLeft' }) === 'left');

        check('a right or middle mouse button neither drags nor picks',
            !I.pressesMap({ pointerType: 'mouse', button: 2 }) && !I.pressesMap({ pointerType: 'mouse', button: 1 }));
        check('the main button, a finger and a pen do',
            I.pressesMap({ pointerType: 'mouse', button: 0 }) && I.pressesMap({ pointerType: 'touch', button: 0 })
            && I.pressesMap({ pointerType: 'pen', button: 0 }));
        check('a pen\'s barrel button and eraser do not',
            !I.pressesMap({ pointerType: 'pen', button: 2 }) && !I.pressesMap({ pointerType: 'pen', button: 5 }));

        const region = (id, label, topics) => ({ region: { id, label }, topics: topics.map(t => ({ topic: t })) });
        const before = [region(1, 'Mechanics', [{ id: 10, title: 'Momentum' }]), region(2, 'Optics', [{ id: 20, title: 'Lenses' }])];
        const pinned = { kind: 'region', region: before[0].region, topic: null };
        const renamed = [region(1, 'Classical mechanics', [{ id: 10, title: 'Momentum' }]), before[1]];
        check('an open region card shows the region\'s new name after a rename',
            I.resolveHeld(pinned, renamed)?.region.label === 'Classical mechanics', JSON.stringify(I.resolveHeld(pinned, renamed)));
        check('…and closes once the region is gone', I.resolveHeld(pinned, [before[1]]) === null);
        const topicCard = { kind: 'topic', region: before[0].region, topic: before[0].topics[0].topic };
        const moved = [region(1, 'Mechanics', []), region(2, 'Optics', [{ id: 20, title: 'Lenses' }, { id: 10, title: 'Momentum' }])];
        check('an open topic card follows its topic into another region',
            I.resolveHeld(topicCard, moved)?.region.id === 2 && I.resolveHeld(topicCard, moved)?.topic.id === 10);
        check('…and closes once the topic is gone', I.resolveHeld(topicCard, [region(1, 'Mechanics', [])]) === null);
        // A rebuild numbers the regions afresh: id 1 now names another region.
        const signed = (id, signature, label, topics) => ({ region: { id, signature, label }, topics: topics.map(t => ({ topic: t })) });
        const held = { kind: 'region', region: { id: 1, signature: 'mech', label: 'Mechanics' }, topic: null };
        const renumbered = [signed(1, 'optics', 'Optics', [{ id: 20, title: 'Lenses' }]), signed(2, 'mech', 'Mechanics', [{ id: 10, title: 'Momentum' }])];
        check('an open region card stays on its region when a rebuild renumbers the regions',
            I.resolveHeld(held, renumbered)?.region.label === 'Mechanics' && I.resolveHeld(held, renumbered)?.region.id === 2,
            JSON.stringify(I.resolveHeld(held, renumbered)));
        check('…and closes when only a region with its old id is left',
            I.resolveHeld(held, [renumbered[0]]) === null);
    }

    // The renderer wires them in, at the place each one decides.
    const globe = read('src/components/atlas/GlobeMap.tsx') ?? '';
    const body = (head) => {
        const at = globe.indexOf(head);
        if (at < 0) return '';
        let depth = 0;
        for (let i = globe.indexOf('{', at + head.length - 1); i < globe.length; i++) {
            if (globe[i] === '{') depth++;
            else if (globe[i] === '}' && --depth === 0) return globe.slice(at, i + 1);
        }
        return '';
    };
    check('the wheel zooms by the pixels the wheel means, whatever its unit',
        /Math\.exp\(-wheelPixels\(e\) \* /.test(body('const onWheel = (e: WheelEvent) => {')));
    const down = body('const onDown = (e: PointerEvent) => {');
    check('a press that is not the main button returns before it captures the pointer or starts a drag',
        /^const onDown = \(e: PointerEvent\) => \{\s*(\/\/[^\n]*\n\s*)*if \(!pressesMap\(e\)\) return;/.test(down), down.slice(0, 200));
    const keys = body('const onKeyDown = (e: ReactKeyboardEvent) => {');
    const asks = keys.indexOf('globeKeyAction(e)'), stops = keys.indexOf('e.preventDefault()');
    check('a key press asks globeKeyAction before it takes the key from the browser',
        asks > 0 && stops > asks && /if \(!action\) return;/.test(keys.slice(asks, stops)));

    // A canvas given a new size is empty until it is drawn again, and the
    // browser shows it right after the observer ran: a draw left to the next
    // frame shows the reader one blank map (a finished task's bar going away).
    {
        const resized = body('new ResizeObserver(() => {').replace('new ResizeObserver(', '');
        let blank = false, later = 0;
        const canvas = { set width(v) { blank = true; }, set height(v) { blank = true; } };
        try {
            new Function('wrap', 'canvas', 'capture', 'captureRatio', 'refreshRootFontScale', 'dprRef', 'sizeRef', 'drawRef', 'requestDraw',
                `(${resized})()`)({ getBoundingClientRect: () => ({ width: 390, height: 600 }) }, canvas, undefined, () => 2, () => {},
                { current: 1 }, { current: null }, { current: () => { blank = false; } }, () => { later++; });
        } catch (e) { blank = String(e); }
        check('a map that changes size is drawn again before the browser shows it', blank === false, `blank: ${blank}, left for a later frame: ${later}`);
    }

    // Every field the frame reads from `live` must redraw a still planet when
    // it changes: the draw loop stops once nothing moves.
    const draw = body('drawRef.current = () => {');
    const readByDraw = new Set();
    for (const m of draw.matchAll(/const \{([^}]*)\} = live\.current/g)) {
        for (const part of m[1].split(',')) {
            const key = part.split(':')[0].trim();
            if (key) readByDraw.add(key);
        }
    }
    const deps = /useEffect\(\(\) => \{ requestDraw\(\); \},\s*\[([^\]]*)\]\)/.exec(globe)?.[1] ?? '';
    const depSet = new Set(deps.split(',').map(s => s.trim()).filter(Boolean));
    const missing = [...readByDraw].filter(k => !depSet.has(k));
    check('the redraw effect lists every field the frame reads from live (region names and pace included)',
        readByDraw.size >= 10 && readByDraw.has('regionNames') && missing.length === 0,
        `read ${readByDraw.size}, missing ${missing.join(', ') || '(none)'}`);
    check('an open card is looked up again whenever the layout is rebuilt',
        /useLayoutEffect\(\(\) => \{[\s\S]{0,400}?resolveHeld\(pinnedRef\.current, placed\)[\s\S]{0,1200}?\}, \[placed\]\)/.test(globe));
    // The page owns the selection and carries it across a rebuild by signature,
    // so the map must not drop it by an id that may now name another region.
    const view = read('src/components/AtlasView.tsx') ?? '';
    check('the page carries its selection across a rebuild by region signature (or the topic a link opened it on), and drops it once the region is gone',
        /useLayoutEffect\(\(\) => \{[\s\S]{0,400}?setSelectedId\(id => \{[\s\S]{0,300}?const old = was\.find\(r => r\.id === id\);[\s\S]{0,200}?now\.find\(r => r\.signature === old\?\.signature\) \?\? \(holds\(old\) \? now\.find\(holds\) : undefined\)\)\?\.id \?\? null;[\s\S]{0,40}?\}\);[\s\S]{0,20}?\}, \[data\?\.regions\]\)/.test(view));
    check('…and the map no longer drops the selection by region id',
        !/placed\.some\(p => p\.region\.id === sel\)/.test(globe));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
