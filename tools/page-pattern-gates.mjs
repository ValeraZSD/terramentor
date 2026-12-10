#!/usr/bin/env node
// page-pattern-gates.mjs — the drawings a learner can put on the page around a
// screen's content (Settings → General → Appearance → Background).
//
// A pattern is one square tile repeated, so everything that can go wrong with
// it goes wrong at the tile's edges or between its shapes, and none of it shows
// in a screenshot of one screen at one width. This suite reads the tiles the
// app makes and holds them to what a wallpaper needs:
//
//   1. THE TILE HAS NO SEAM. Every shape whose drawn outline reaches past an
//      edge is drawn again across the opposite edge, measured with the shape's
//      own extent (its 24-unit box turned any way, plus half a stroke), not
//      with the margin the layout keeps.
//   2. SHAPES NEVER TOUCH AND LEAVE NO HOLE. No two outlines meet, on the
//      wrapped square; and no spot of the tile is far from every shape, which
//      is what reads as a gap repeating down the page.
//   3. EVERY PATTERN SHOWS WHAT ITS NAME SAYS. Each shape a pattern lists is in
//      its tile, and every shape it asks for found room, at every spacing.
//   4. IT STAYS SMALL AND WELL-FORMED. A tile's data URL is a few kilobytes,
//      and it decodes back to the SVG it was made from.
//   5. TEXT STAYS READABLE. Muted text in the reading column, over the
//      strongest stroke the veil lets through, clears AA wherever the plain
//      page did, in every shipped tint in both modes.
//      Spacing and size: 1-4 hold at every spacing, measured with the stroke of
//      every size; size scales the whole tile and spacing only the room between
//      shapes, so a shape's drawn size never depends on the spacing, and the
//      drawn line stays near Medium's at every size.
//   6. THE PIECES AGREE. The setting's validator takes exactly the patterns,
//      sizes and spacings the app has; the stylesheet's tile size and veil match the module; every
//      scrolling canvas names the half width of the column it holds; the
//      pattern is gone under "more contrast", forced colours and print; the
//      boot script replays it before the first paint.
//   7. A CHANGE GLIDES. Between two stops the page is drawn at the value in
//      between (`patternFrame`): at a stop that frame is exactly the resting
//      picture, the tile and the ink move steadily with the value, the shapes
//      of one stop slide into the next with no jump, and the spring that drives
//      it (`utils/glide.ts`) never passes its target however the target moves.
//
//   node tools/page-pattern-gates.mjs
//   node tools/page-pattern-gates.mjs --json

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import { bundleTs } from './lib/bundleTs.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

const findings = [];
let checked = 0;
const ok = (name, cond, detail) => { checked++; if (!cond) findings.push({ name, detail }); };

// pagePattern.ts names its labels with `k()` for the extractor; that module
// sets up i18next, which this suite has no use for.
const stubPlugin = {
    name: 'stubs',
    setup(b) {
        b.onResolve({ filter: /^(\.\.\/)+i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const k = (s) => s;', loader: 'js', resolveDir: root }));
    },
};

const scratch = mkdtempSync(join(tmpdir(), 'page-pattern-gates-'));
let mod;
try {
    mod = await bundleTs('src/utils/pagePattern.ts', scratch, {
        what: 'page patterns',
        needs: ['PAGE_PATTERN_IDS', 'PAGE_PATTERNS', 'TILE', 'LANE_VEIL', 'layoutPattern', 'computeLayout', 'patternSvg', 'patternInk', 'svgDataUrl', 'pagePatternImage',
            'MIN_PATTERN_STRENGTH', 'MAX_PATTERN_STRENGTH', 'DEFAULT_PATTERN_STRENGTH', 'clampPatternStrength', 'narrowVeil', 'NARROW_VEIL_FLOOR',
            'MIN_PATTERN_SIZE', 'MAX_PATTERN_SIZE', 'PATTERN_SIZE_STEP', 'DEFAULT_PATTERN_SIZE',
            'MIN_PATTERN_SPACING', 'MAX_PATTERN_SPACING', 'PATTERN_SPACING_STEP', 'DEFAULT_PATTERN_SPACING',
            'patternSide', 'patternTileRem', 'patternStroke', 'clampPatternSize', 'clampPatternSpacing',
            'DEFAULT_PATTERN_COLOUR', 'clampPatternColour', 'laneVeil', 'patternFrame', 'PATTERN_STRENGTH_STEP', 'patternTileCss'],
        plugins: [stubPlugin],
    });
} finally {
    try { rmSync(scratch, { recursive: true, force: true }); } catch { }
}
if (!mod) process.exit(0);
const { PAGE_PATTERN_IDS, PAGE_PATTERNS, TILE, LANE_VEIL, layoutPattern, computeLayout, patternSvg, patternInk, svgDataUrl, pagePatternImage,
    MIN_PATTERN_STRENGTH, MAX_PATTERN_STRENGTH, DEFAULT_PATTERN_STRENGTH, clampPatternStrength, narrowVeil, NARROW_VEIL_FLOOR,
    MIN_PATTERN_SIZE, MAX_PATTERN_SIZE, PATTERN_SIZE_STEP, DEFAULT_PATTERN_SIZE,
    MIN_PATTERN_SPACING, MAX_PATTERN_SPACING, PATTERN_SPACING_STEP, DEFAULT_PATTERN_SPACING,
    patternSide, patternTileRem, patternStroke, clampPatternSize, clampPatternSpacing,
    DEFAULT_PATTERN_COLOUR, clampPatternColour, laneVeil, patternFrame, PATTERN_STRENGTH_STEP, patternTileCss } = mod;
// Size and Spacing are sliders in percent of the default: every stop each can
// rest on, listed from the slider's own ends and step.
const stops = (min, max, step) => Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => min + i * step);
const PATTERN_SIZES = stops(MIN_PATTERN_SIZE, MAX_PATTERN_SIZE, PATTERN_SIZE_STEP);
const PATTERN_SPACINGS = stops(MIN_PATTERN_SPACING, MAX_PATTERN_SPACING, PATTERN_SPACING_STEP);
// Defined here, not read from the module: a size draws the tile at its share
// of the default scale, a spacing spreads the shapes over its share of TILE.
const SCALE = (size) => size / 100;
const SIDE = (spacing) => Math.round(TILE * spacing / 100);
const NORMAL = 100;
const { themeRamp } = await import(pathToFileURL(join(root, 'src/utils/themeRamp.ts')).href);
// The icon outlines, read from their own file: each outline as it reads inside
// the page's data URL (double quotes become single), back to its shape's name.
const { PATTERN_SHAPES } = await import(pathToFileURL(join(root, 'src/utils/pagePatternShapes.ts')).href);
const OUTLINE_SHAPE = new Map(Object.entries(PATTERN_SHAPES).map(([shape, outline]) => [outline.replace(/"/g, "'").replace(/\s+/g, ' '), shape]));

const PATTERNS = PAGE_PATTERN_IDS.filter((id) => id !== 'none');
const ICON_PATTERNS = PATTERNS.filter((id) => PAGE_PATTERNS[id].kind === 'icons');

// ---------------------------------------------------------------------------
// Geometry, defined here from what is drawn, not from the layout's margins.
// ---------------------------------------------------------------------------
/** How far a placed shape's ink reaches from its centre: a dot's radius, or
 *  half the diagonal of a 24-unit icon box at its drawn size (any rotation fits
 *  inside it) plus half the stroke, scaled. Measured with the thickest stroke
 *  any size draws, read from the SVG the module writes. */
const STROKES = PATTERN_SIZES.map((z) => Number(/stroke-width="([\d.]+)"/.exec(patternSvg('leaves', '#123456', 0.3, DEFAULT_PATTERN_SPACING, z))?.[1]));
const STROKE = Math.max(...STROKES);
const extent = (p) => (p.shape === 'dot' ? p.size / 2 : (p.size / 24) * (12 * Math.SQRT2 + STROKE / 2));
const wrapped = (a, b, side = TILE) => {
    const dx = Math.abs(a.x - b.x), dy = Math.abs(a.y - b.y);
    return Math.hypot(Math.min(dx, side - dx), Math.min(dy, side - dy));
};
/** Distance from a point to the tile square, 0 inside it. */
const toSquare = (x, y, side = TILE) => Math.hypot(Math.max(0 - x, 0, x - side), Math.max(0 - y, 0, y - side));

/** Every mark the SVG draws, as its centre. */
function marksOf(svg) {
    const out = [];
    for (const m of svg.matchAll(/<use [^>]*transform="translate\(([-\d.]+) ([-\d.]+)\)/g)) out.push([+m[1], +m[2]]);
    for (const m of svg.matchAll(/<circle cx="([-\d.]+)" cy="([-\d.]+)"/g)) out.push([+m[1], +m[2]]);
    return out;
}

/** The copies a seamless tile must draw and this one does not: every copy of a
 *  shape, one tile over in any direction, whose ink reaches into the square. */
function missingCopies(placed, marks, side = TILE) {
    const missing = [];
    for (const p of placed) {
        for (const dx of [-side, 0, side]) {
            for (const dy of [-side, 0, side]) {
                const x = p.x + dx, y = p.y + dy;
                if (toSquare(x, y, side) >= extent(p)) continue;
                if (!marks.some(([mx, my]) => Math.abs(mx - x) < 0.02 && Math.abs(my - y) < 0.02)) missing.push({ shape: p.shape, x, y });
            }
        }
    }
    return missing;
}

/** The radius of the largest empty circle on the wrapped tile, sampled. */
function largestHole(placed, side = TILE) {
    const N = 96;
    let worst = 0;
    for (let i = 0; i < N; i++) {
        for (let j = 0; j < N; j++) {
            const pt = { x: (i + 0.5) * side / N, y: (j + 0.5) * side / N };
            let near = Infinity;
            for (const p of placed) near = Math.min(near, wrapped(pt, p, side) - extent(p));
            worst = Math.max(worst, near);
        }
    }
    return worst;
}

// ---------------------------------------------------------------------------
// 1–3. Seams, spacing, and what each tile holds.
// ---------------------------------------------------------------------------
const INK = '#123456';
// A hole wider than this (tile units at Normal spacing, px at 100% interface
// size) shows as a gap repeating down the page. Wider spacing is room on
// purpose, so the bound grows with the tile's side; closer spacing keeps
// Normal's.
const MAX_HOLE = 30;

for (const id of ICON_PATTERNS) {
    const spec = PAGE_PATTERNS[id];
    const placedAt = {}, dotsAt = {};
    for (const spacing of PATTERN_SPACINGS) {
        const side = SIDE(spacing);
        const at = `${id} · ${spacing}`;
        const placed = placedAt[spacing] = layoutPattern(id, spacing);
        const svg = patternSvg(id, INK, 0.3, spacing);
        const missing = missingCopies(placed, marksOf(svg), side);
        ok(`${at} · the tile has no seam`, missing.length === 0,
            `${missing.length} copies across an edge not drawn, first: ${JSON.stringify(missing[0])}`);
        ok(`${at} · the SVG is the spacing's square`, svg.includes(`viewBox="0 0 ${side} ${side}"`), 'viewBox is not the side');

        let touching = null;
        for (let a = 0; a < placed.length && !touching; a++) {
            for (let b = a + 1; b < placed.length; b++) {
                const gap = wrapped(placed[a], placed[b], side) - extent(placed[a]) - extent(placed[b]);
                if (gap < 2) { touching = `${placed[a].shape} and ${placed[b].shape}, ${gap.toFixed(1)} units apart`; break; }
            }
        }
        ok(`${at} · no two shapes touch`, !touching, touching);

        const hole = largestHole(placed, side), maxHole = MAX_HOLE * Math.max(1, side / TILE);
        ok(`${at} · no hole wider than ${maxHole} units`, hole <= maxHole, `a spot ${hole.toFixed(1)} units from every shape`);

        const icons = placed.filter((p) => p.shape !== 'dot');
        ok(`${at} · every shape the pattern names found room`, icons.length === spec.count,
            `${icons.length} of ${spec.count}`);
        // The dots are texture: the pattern's number to its Normal square, as
        // many to the same area at every spacing.
        dotsAt[spacing] = placed.length - icons.length;
        const absent = [...new Set(spec.shapes)].filter((s) => !icons.some((p) => p.shape === s));
        ok(`${at} · every shape it lists is in the tile`, absent.length === 0, `missing: ${absent.join(', ')}`);
        ok(`${at} · every shape lies on the square`, placed.every((p) => p.x >= 0 && p.x < side && p.y >= 0 && p.y < side),
            'a shape centred outside [0, side)');
        // Worked out twice from scratch, not read twice from the module's memo.
        ok(`${at} · the layout is the same every time`, JSON.stringify(computeLayout(id, spacing)) === JSON.stringify(computeLayout(id, spacing))
            && JSON.stringify(placed) === JSON.stringify(computeLayout(id, spacing)),
            'two runs gave two layouts');
    }
    // Spacing moves the shapes apart and changes nothing else: every spacing
    // draws the same shapes, in the same order, at the same size and turn, each
    // where Closer has it moved out in proportion to the square.
    const shapesAt = (s) => placedAt[s].filter((p) => p.shape !== 'dot');
    const base = shapesAt(MIN_PATTERN_SPACING), moved = [];
    for (const spacing of PATTERN_SPACINGS) {
        const grow = SIDE(spacing) / SIDE(MIN_PATTERN_SPACING), here = shapesAt(spacing);
        if (here.length !== base.length) { moved.push(`${spacing}: ${here.length} shapes vs Closer's ${base.length}`); continue; }
        for (let i = 0; i < base.length; i++) {
            const p = here[i], q = base[i];
            const off = Math.hypot(p.x - q.x * grow, p.y - q.y * grow);
            const field = p.shape !== q.shape ? `shape ${p.shape} vs ${q.shape}` : p.size !== q.size ? `size ${p.size} vs ${q.size}`
                : p.rotate !== q.rotate ? `turn ${p.rotate} vs ${q.rotate}` : off >= 1e-6 ? `${off.toFixed(3)} units from Closer's spot moved apart` : null;
            if (field) { moved.push(`${spacing}: shape ${i}, ${field}`); break; }
        }
    }
    ok(`${id} · every spacing draws Closer's shapes, only moved apart`, moved.length === 0, moved.join('; '));
    // The dots are texture: the pattern's own number on the Normal square, and
    // as many to the same area as that Normal tile at every other spacing.
    ok(`${id} · Normal draws every dot the pattern asks for`, dotsAt[NORMAL] === spec.dots, `${dotsAt[NORMAL]} of ${spec.dots}`);
    const thin = PATTERN_SPACINGS.filter((s) => Math.abs(dotsAt[s] - dotsAt[NORMAL] * (SIDE(s) / TILE) ** 2) > 0.5);
    ok(`${id} · every spacing has Normal's dots to the area`, thin.length === 0,
        thin.map((s) => `${s}: ${dotsAt[s]} dots on ${SIDE(s)}, Normal's density gives ${(dotsAt[NORMAL] * (SIDE(s) / TILE) ** 2).toFixed(1)}`).join('; '));
    // Spacing is a slider: one stop wider must draw every mark of the stop
    // before it, moved apart in proportion, and only add dots. Otherwise a drag
    // throws the dots somewhere new at every stop.
    const jumped = [];
    for (let i = 1; i < PATTERN_SPACINGS.length; i++) {
        const was = placedAt[PATTERN_SPACINGS[i - 1]], now = placedAt[PATTERN_SPACINGS[i]];
        const grow = SIDE(PATTERN_SPACINGS[i]) / SIDE(PATTERN_SPACINGS[i - 1]);
        const lost = was.find((q) => !now.some((p) => p.shape === q.shape && p.size === q.size && p.rotate === q.rotate
            && Math.hypot(p.x - q.x * grow, p.y - q.y * grow) < 1e-6));
        if (lost) jumped.push(`${PATTERN_SPACINGS[i]}: the ${lost.shape} at (${lost.x.toFixed(1)}, ${lost.y.toFixed(1)}) on ${PATTERN_SPACINGS[i - 1]} is not there moved apart`);
        else if (now.filter((p) => p.shape !== 'dot').length !== was.filter((p) => p.shape !== 'dot').length) jumped.push(`${PATTERN_SPACINGS[i]}: a shape was added`);
    }
    ok(`${id} · each spacing stop keeps the one before it, moved apart`, jumped.length === 0, jumped.slice(0, 2).join('; '));
}

// Size and spacing are separate: a shape's drawn size is the size's scale
// whatever the spacing, and Medium with Normal is the tile the page had before.
{
    const bad = [];
    for (const size of PATTERN_SIZES) {
        for (const spacing of PATTERN_SPACINGS) {
            const pxPerUnit = patternTileRem(spacing, size) * 16 / SIDE(spacing);
            if (Math.abs(pxPerUnit - SCALE(size)) > 0.005) bad.push(`${size}/${spacing}: ${pxPerUnit.toFixed(4)} px a unit`);
        }
    }
    ok('size · a shape draws at the size\'s scale at every spacing', bad.length === 0, bad.join('; '));
    ok('size · the defaults draw the tile at TILE / 16 rem',
        DEFAULT_PATTERN_SIZE === NORMAL && DEFAULT_PATTERN_SPACING === NORMAL && patternTileRem(NORMAL, NORMAL) === TILE / 16,
        `${patternTileRem(NORMAL, NORMAL)}rem`);
    ok('size · both sliders reach below and above the default, and the default is a stop',
        MIN_PATTERN_SIZE < NORMAL && MAX_PATTERN_SIZE > NORMAL && MIN_PATTERN_SPACING < NORMAL && MAX_PATTERN_SPACING > NORMAL
        && PATTERN_SIZES.includes(NORMAL) && PATTERN_SPACINGS.includes(NORMAL),
        `size ${MIN_PATTERN_SIZE}-${MAX_PATTERN_SIZE}, spacing ${MIN_PATTERN_SPACING}-${MAX_PATTERN_SPACING}`);
    const sides = PATTERN_SPACINGS.filter((s) => patternSide(s) !== SIDE(s));
    ok('size · a spacing spreads the shapes over its share of TILE', sides.length === 0,
        sides.map((s) => `${s}: ${patternSide(s)} vs ${SIDE(s)}`).join('; '));
    // A shape's drawn line is the stroke in icon units, times that shape's own
    // scale (its size / 24, the same at every Size) and the Size's scale. So for
    // every shape of every pattern, its line at a Size against its line at
    // Medium is the stroke times the Size's scale against Medium's stroke.
    const lines = PATTERN_SIZES.map((z, i) => ({ z, svg: STROKES[i], vsMedium: (STROKES[i] * SCALE(z)) / STROKES[PATTERN_SIZES.indexOf(NORMAL)] }));
    ok('size · the SVG writes each size\'s stroke', lines.every((l) => l.svg === patternStroke(l.z)),
        lines.map((l) => `${l.z} ${l.svg} vs ${patternStroke(l.z)}`).join(', '));
    ok('size · every shape\'s line stays within an eighth of its Medium width, the stroke inside the icon set\'s 1 to 2',
        lines.every((l) => l.svg >= 1 && l.svg <= 2 && Math.abs(l.vsMedium - 1) <= 0.125),
        lines.map((l) => `${l.z}: stroke ${l.svg}, line ${(l.vsMedium * 100).toFixed(0)}% of Medium's`).join(', '));
    ok('size · junk sizes and spacings fall back to the defaults, out-of-range ones to the ends',
        clampPatternSize('huge') === NORMAL && clampPatternSize(null) === NORMAL && clampPatternSize(2) === MIN_PATTERN_SIZE
        && clampPatternSize(999) === MAX_PATTERN_SIZE && clampPatternSize('112') === 110 && clampPatternSpacing(null) === NORMAL
        && clampPatternSpacing('far') === NORMAL && clampPatternSpacing(200) === MAX_PATTERN_SPACING && clampPatternSpacing('107') === 105
        // Names every object answers to are not old step names.
        && ['constructor', 'toString', 'valueOf', '__proto__', 'hasOwnProperty'].every((name) => clampPatternSize(name) === NORMAL && clampPatternSpacing(name) === NORMAL),
        'clampPatternSize() / clampPatternSpacing()');
    // A size or spacing saved before they were sliders keeps its look.
    ok('size · the three names each slider replaced read as their old look',
        clampPatternSize('small') === 75 && clampPatternSize('medium') === 100 && clampPatternSize('large') === 140
        && clampPatternSpacing('close') === 90 && clampPatternSpacing('normal') === 100 && clampPatternSpacing('wide') === 125,
        `small ${clampPatternSize('small')}, large ${clampPatternSize('large')}, close ${clampPatternSpacing('close')}, wide ${clampPatternSpacing('wide')}`);
}

// What the page is given: the CSS image itself, decoded, for every size and
// spacing. Its square is the spacing's, its line the size's, and it draws every
// placed shape where the layout puts it, at the layout's turn and size.
{
    const bad = [];
    const num = (s, re) => Number(re.exec(s)?.[1]);
    for (const id of PATTERNS) {
        for (const spacing of PATTERN_SPACINGS) {
            const side = SIDE(spacing);
            for (const size of PATTERN_SIZES) {
                const at = `${id} ${size}/${spacing}`;
                const body = /^url\("data:image\/svg\+xml,(.*)"\)$/.exec(pagePatternImage(id, 'light', '#bbf7d0', DEFAULT_PATTERN_STRENGTH, spacing, size) ?? '')?.[1];
                let svg = '';
                try { svg = decodeURIComponent(body ?? ''); } catch { }
                if (!svg.includes(`viewBox='0 0 ${side} ${side}'`) || !svg.includes(`width='${side}' height='${side}'`)) { bad.push(`${at}: not the ${side}-unit square`); continue; }
                if (PAGE_PATTERNS[id].kind !== 'icons') continue;
                if (num(svg, /stroke-width='([\d.]+)'/) !== STROKES[PATTERN_SIZES.indexOf(size)]) { bad.push(`${at}: stroke is not the size's`); continue; }
                // Each reference is resolved to the outline its symbol holds, and
                // that outline to the shape whose icon it is.
                const shapeOf = new Map([...svg.matchAll(/<g id='(s\d+)'>(.*?)<\/g>/g)].map((m) => [m[1], OUTLINE_SHAPE.get(m[2])]));
                const uses = [...svg.matchAll(/<use href='#(s\d+)' transform='translate\(([-\d.]+) ([-\d.]+)\) rotate\(([-\d.]+)\) scale\(([-\d.]+)\)/g)]
                    .map((m) => [shapeOf.get(m[1]), ...m.slice(2).map(Number)]);
                const circles = [...svg.matchAll(/<circle cx='([-\d.]+)' cy='([-\d.]+)' r='([-\d.]+)'/g)].map((m) => m.slice(1).map(Number));
                const near = (a, b, tol = 0.006) => Math.abs(a - b) <= tol;
                const lost = layoutPattern(id, spacing).find((p) => (p.shape === 'dot'
                    ? !circles.some(([x, y, r]) => near(x, p.x) && near(y, p.y) && near(r, p.size / 2))
                    : !uses.some(([shape, x, y, turn, scale]) => shape === p.shape && near(x, p.x) && near(y, p.y) && near(turn, p.rotate) && near(scale, p.size / 24))));
                if (lost) bad.push(`${at}: no ${lost.shape} drawn at (${lost.x.toFixed(1)}, ${lost.y.toFixed(1)}) turned ${lost.rotate.toFixed(1)} at ${(lost.size / 24).toFixed(2)}`);
            }
        }
    }
    ok('image · the page\'s image is each spacing\'s square, each size\'s line, every shape where the layout puts it', bad.length === 0, bad.slice(0, 4).join('; '));
}

// Controls: the seam check must see a dropped copy, the spacing check must see
// two shapes laid on each other, or neither measures anything.
{
    const placed = layoutPattern('leaves');
    const crossing = placed.find((p) => toSquare(p.x - TILE, p.y) < extent(p) || toSquare(p.x + TILE, p.y) < extent(p));
    const svg = patternSvg('leaves', INK, 0.3);
    const marks = marksOf(svg);
    const dropped = marks.filter(([x, y]) => !(crossing && Math.abs(Math.abs(x - crossing.x) - TILE) < 0.02 && Math.abs(y - crossing.y) < 0.02));
    ok('control · a tile with one edge copy removed is caught', !!crossing && missingCopies(placed, dropped).length > 0,
        crossing ? 'missingCopies() did not notice' : 'no leaf crosses a side edge to test with');
    const stacked = [placed[0], { ...placed[0], x: placed[0].x + 1 }];
    ok('control · two shapes on one spot touch', wrapped(stacked[0], stacked[1]) - extent(stacked[0]) - extent(stacked[1]) < 2,
        'extent() or wrapped() measures nothing');
}

// The dot paper: a regular half-drop grid, which meets itself by construction.
for (const spacing of PATTERN_SPACINGS) {
    const side = SIDE(spacing);
    const marks = marksOf(patternSvg('dots', INK, 0.3, spacing));
    const step = side / 10;
    ok(`dots · ${spacing} · 100 dots on a half-drop grid inside the tile`, marks.length === 100
        && marks.every(([x, y]) => x > 0 && x < side && y > 0 && y < side)
        && marks.every(([, y]) => { const row = y / step - 0.5; return Math.abs(row - Math.round(row)) < 1e-6; }),
        `${marks.length} dots`);
    // The grid repeats with the tile: the row below the last one, moved half a
    // step, is the first row.
    // Ten rows of ten, each row's dots a step apart, every other row moved half
    // a step: the positions are listed here from that definition and must be
    // the ones drawn, so ten dots on one spot or an unshifted row both fail.
    const key = ([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`;
    const want = new Set();
    for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) want.add(key([(c + (r % 2 ? 0.75 : 0.25)) * step, (r + 0.5) * step]));
    const drawn = new Set(marks.map(key));
    const stray = [...drawn].filter((k) => !want.has(k));
    ok(`dots · ${spacing} · ten distinct dots a row, every other row half a step over`,
        drawn.size === 100 && stray.length === 0, `${drawn.size} distinct spots, off the grid: ${stray.slice(0, 3).join('; ')}`);
    const rows = [...new Set(marks.map(([, y]) => y))].length;
    ok(`dots · ${spacing} · an even number of rows, so the half drop meets itself`, rows % 2 === 0, `${rows} rows`);
}

// ---------------------------------------------------------------------------
// 4. Small and well-formed.
// ---------------------------------------------------------------------------
const MAX_URL = 12_000;
for (const id of PATTERNS) {
    for (const mode of ['light', 'dark']) {
        let largest = 0, at = '';
        for (const spacing of PATTERN_SPACINGS) {
            for (const size of PATTERN_SIZES) {
                const n = pagePatternImage(id, mode, '#bbf7d0', MAX_PATTERN_STRENGTH, spacing, size).length;
                if (n > largest) { largest = n; at = `${size}/${spacing}`; }
            }
        }
        ok(`${id} · ${mode} · the tile is under ${MAX_URL / 1000} KB at every size and spacing`, largest <= MAX_URL, `${largest} characters at ${at}`);
        const image = pagePatternImage(id, mode, '#bbf7d0', MAX_PATTERN_STRENGTH);
        const body = /^url\("data:image\/svg\+xml,(.*)"\)$/.exec(image)?.[1];
        const { ink, opacity } = patternInk(mode, '#bbf7d0', MAX_PATTERN_STRENGTH);
        const svg = patternSvg(id, ink, opacity).replace(/"/g, "'").replace(/\s+/g, ' ');
        let decoded = null;
        try { decoded = body == null ? null : decodeURIComponent(body); } catch { }
        ok(`${id} · ${mode} · the data URL decodes back to its SVG`, decoded === svg,
            body == null ? 'not a url("data:image/svg+xml,…") value' : 'an escape is missing or wrong');
        ok(`${id} · ${mode} · nothing in the URL ends the CSS string`, body != null && !/["\\\n]/.test(body), 'a quote, backslash or newline inside');
    }
}
ok('none · no image at all', pagePatternImage('none', 'light', '#bbf7d0', 50) === null, 'none drew something');
ok('control · a # survives the trip through the data URL', (() => {
    const body = /^url\("data:image\/svg\+xml,(.*)"\)$/.exec(svgDataUrl('<svg fill="#123"/>'))?.[1] ?? '';
    return !body.includes('#') && decodeURIComponent(body) === "<svg fill='#123'/>";
})(),
    'svgDataUrl() no longer escapes # (a # starts a fragment and cuts the image off)');

// A gradient is one picture the canvas's size, the tile used as a stencil over
// four corner colours. Its cell is the CSS tile's own side in pixels and
// starts where the tile does (the canvas's middle, moved half a tile), so
// switching from one colour to a gradient moves no shape; the corners sit
// where they were set, top left to top right along the top and bottom left to
// bottom right along the bottom.
{
    const corners = ['#111111', '#222222', '#333333', '#444444'];
    const bad = [];
    let largest = 0;
    for (const id of PATTERNS) {
        for (const [spacing, size, rootPx] of [[NORMAL, NORMAL, 16], [MIN_PATTERN_SPACING, MAX_PATTERN_SIZE, 25.6], [MAX_PATTERN_SPACING, MIN_PATTERN_SIZE, 16]]) {
            const at = `${id} ${size}/${spacing} at ${rootPx}px`;
            const image = pagePatternImage(id, 'dark', '#bbf7d0', MAX_PATTERN_STRENGTH, spacing, size, { mode: 'gradient', solid: '#000000', corners }, rootPx) ?? '';
            largest = Math.max(largest, image.length);
            const body = /^url\("data:image\/svg\+xml,(.*)"\)$/.exec(image)?.[1];
            let svg = '';
            try { svg = decodeURIComponent(body ?? ''); } catch { }
            const head = svg.slice(0, svg.indexOf('>') + 1);
            if (!head.startsWith('<svg ') || /viewBox|width=|height=/.test(head)) { bad.push(`${at}: the picture sets its own size (${head}), so it does not stretch to the canvas`); continue; }
            const cell = /<pattern id='pt' patternUnits='userSpaceOnUse' x='50%' y='0' width='([\d.]+)' height='([\d.]+)'>/.exec(svg);
            const want = SIDE(spacing) * SCALE(size) / 16 * rootPx;
            if (!cell || cell[1] !== cell[2] || Math.abs(Number(cell[1]) - want) > 0.5) { bad.push(`${at}: the cell is ${cell?.[1]} px, the CSS tile ${want.toFixed(2)}`); continue; }
            const shift = [...svg.matchAll(/<use href='#tile' x='([-\d.]+)'\/>/g)].map((m) => Number(m[1]));
            if (shift.length !== 2 || Math.abs(shift[0] + SIDE(spacing) / 2) > 0.01 || Math.abs(shift[1] - SIDE(spacing) / 2) > 0.01) {
                bad.push(`${at}: the tile is not moved half a tile each way (${shift.join(', ')})`);
            }
            const stopsOf = (gid) => [...(new RegExp(`<linearGradient id='${gid}'>(.*?)</linearGradient>`).exec(svg)?.[1] ?? '').matchAll(/stop-color='(#[0-9a-f]{6})'/g)].map((m) => m[1]);
            if (stopsOf('gt').join() !== `${corners[0]},${corners[1]}` || stopsOf('gb').join() !== `${corners[3]},${corners[2]}`) {
                bad.push(`${at}: the corners are not where they were set (top ${stopsOf('gt')}, bottom ${stopsOf('gb')})`);
            }
            // The bottom pair is the base; the top pair lies over it, whole at
            // the top edge and gone at the bottom one.
            if (!/<g mask='url\(#mp\)'[^>]*><rect width='100%' height='100%' fill='url\(#gb\)'\/><rect width='100%' height='100%' fill='url\(#gt\)' mask='url\(#mv\)'\/>/.test(svg)
                || !/<linearGradient id='gv' x2='0' y2='1'><stop offset='0' stop-color='#fff'\/><stop offset='1' stop-color='#fff' stop-opacity='0'\/><\/linearGradient>/.test(svg)
                || !/<mask id='mv'[^>]*><rect width='1' height='1' fill='url\(#gv\)'\/><\/mask>/.test(svg)) {
                bad.push(`${at}: the top pair does not fade down over the bottom pair`);
            }
            const key = ([x, y]) => `${x},${y}`;
            const tile = marksOf(patternSvg(id, INK, 0.3, spacing, size)).map(key).sort().join(';');
            const stencil = marksOf(svg.replace(/'/g, '"')).map(key).sort().join(';');
            if (tile !== stencil) bad.push(`${at}: the stencil does not draw the tile's marks`);
            const opacity = Number(/<g mask='url\(#mp\)' opacity='([\d.]+)'>/.exec(svg)?.[1]);
            if (opacity !== patternInk('dark', '#bbf7d0', MAX_PATTERN_STRENGTH).opacity) bad.push(`${at}: drawn at ${opacity}, not the strength's opacity`);
        }
    }
    ok('gradient · one picture the canvas\'s size, the tile where the CSS tile is, the corners where they were set', bad.length === 0, bad.slice(0, 3).join('; '));
    // One colour of the learner's own is the colour drawn, in both modes, and
    // the page's shade is not.
    const solidBad = [];
    for (const id of PATTERNS) {
        for (const mode of ['light', 'dark']) {
            const image = pagePatternImage(id, mode, '#bbf7d0', MAX_PATTERN_STRENGTH, NORMAL, NORMAL, { mode: 'solid', solid: '#de7373', corners }) ?? '';
            let svg = '';
            try { svg = decodeURIComponent(/^url\("data:image\/svg\+xml,(.*)"\)$/.exec(image)?.[1] ?? ''); } catch { }
            const pageInk = patternInk(mode, '#bbf7d0', MAX_PATTERN_STRENGTH).ink.toLowerCase();
            if (!svg.toLowerCase().includes('#de7373') || svg.toLowerCase().includes(pageInk)) solidBad.push(`${id} ${mode}`);
        }
    }
    ok('colour · one chosen colour is the colour the pattern is drawn in', solidBad.length === 0, solidBad.slice(0, 4).join(', '));
    ok(`gradient · the picture is under ${MAX_URL / 1000} KB`, largest <= MAX_URL, `${largest} characters`);
}

// Strength is a whole step inside the range, whatever is stored.
ok('strength · out-of-range and junk values land inside the range',
    clampPatternStrength(0) === MIN_PATTERN_STRENGTH && clampPatternStrength(999) === MAX_PATTERN_STRENGTH
    && clampPatternStrength('abc') === DEFAULT_PATTERN_STRENGTH && clampPatternStrength(52) === 50 && clampPatternStrength('70') === 70,
    'clampPatternStrength()');
// The veils are worked out for the opacity the SVG draws, not a nearby one:
// the ink's opacity is already what the SVG writes, at every strength.
{
    const bad = [];
    for (const mode of ['light', 'dark']) {
        for (let s = MIN_PATTERN_STRENGTH; s <= MAX_PATTERN_STRENGTH; s += 5) {
            const { ink, opacity } = patternInk(mode, '#fde68a', s);
            const written = Number(/<g fill="none"[^>]* opacity="([\d.]+)"/.exec(patternSvg('leaves', ink, opacity))?.[1]);
            if (written !== opacity) bad.push(`${mode} ${s}%: ink ${opacity}, SVG ${written}`);
        }
    }
    ok('strength · the opacity the veils are worked out for is the one the SVG draws', bad.length === 0, bad.slice(0, 3).join('; '));
}

// ---------------------------------------------------------------------------
// 5. Text in the reading column stays readable.
// ---------------------------------------------------------------------------
const hexToRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lum = (rgb) => {
    const [r, g, b] = rgb.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

const FIELD_SRC = read('src/components/ui/ColorField.tsx');
const TINTS = [...(/export const THEME_TINTS = \[([\s\S]*?)\n\];/.exec(FIELD_SRC)?.[1] ?? '').matchAll(/'(#[0-9a-f]{6})'/g)].map((m) => m[1]);
ok('the tint shortlist is readable from the source', TINTS.length >= 8, `found ${TINTS.length}`);
const ROLE = { light: { canvas: '100', muted: '500' }, dark: { canvas: '900', muted: '400' } };

for (const tint of TINTS) {
    for (const mode of ['light', 'dark']) {
        const ramp = themeRamp(mode, tint);
        const page = hexToRgb(ramp[ROLE[mode].canvas]);
        const muted = hexToRgb(ramp[ROLE[mode].muted]);
        const { ink, opacity } = patternInk(mode, tint, MAX_PATTERN_STRENGTH);
        // A stroke pixel at full strength, then the veil of page colour over it.
        const stroke = mix(page, hexToRgb(ink), opacity);
        const lane = mix(stroke, page, LANE_VEIL[mode]);
        const plain = ratio(muted, page), over = ratio(muted, lane);
        ok(`${mode} · ${tint} · muted text in the column stays readable over the pattern`,
            plain < 4.5 ? over >= plain * 0.97 : over >= 4.5,
            `${over.toFixed(2)}:1 over the strongest stroke, ${plain.toFixed(2)}:1 on the plain page`);
        // A canvas with no room beside its column (a phone) lays one even veil
        // over everything, as light as the text allows at that strength.
        const bad = [];
        for (let s = MIN_PATTERN_STRENGTH; s <= MAX_PATTERN_STRENGTH; s += 5) {
            const v = narrowVeil(mode, tint, s);
            const p = patternInk(mode, tint, s);
            const under = ratio(muted, mix(mix(page, hexToRgb(p.ink), p.opacity), page, v));
            const fine = plain < 4.5 ? under >= plain * 0.97 : under >= 4.5;
            if (!fine || v < NARROW_VEIL_FLOOR || v > LANE_VEIL[mode]) bad.push(`${s}%: veil ${v}, ${under.toFixed(2)}:1`);
        }
        ok(`${mode} · ${tint} · muted text under the narrow-screen veil stays readable at every strength`, bad.length === 0, bad.join('; '));
        // And the drawing is there to see at the weakest strength: not a
        // setting that does nothing.
        const faint = patternInk(mode, tint, MIN_PATTERN_STRENGTH);
        const seen = ratio(mix(page, hexToRgb(faint.ink), faint.opacity), page);
        ok(`${mode} · ${tint} · the faintest strength still draws something`, seen >= 1.02, `${seen.toFixed(3)}:1 against the page`);
    }
}

// A colour of the learner's own can be far lighter or darker than the page's
// shade, so both veils are worked out for it: muted text over any point of a
// solid colour or of a four-corner blend (sampled finely here, the blend the
// page draws: along the top and the bottom, then between them) still reads, at
// every strength. Red beside cyan is in it: their blend is darker than both.
{
    const bad = [];
    const solids = ['#ffffff', '#000000', '#ffff00', '#ff0000', '#00ffff', '#0000ff'];
    const gradients = [['#ff0000', '#00ffff', '#ffffff', '#000000'], ['#ff0000', '#00ffff', '#ff0000', '#00ffff'], ['#ffff00', '#0000ff', '#ff00ff', '#00ff00'], [...DEFAULT_PATTERN_COLOUR.corners],
        // Red beside green passes olive, darker than both ends.
        ['#ff0000', '#00ff00', '#ff0000', '#00ff00']];
    // And corners nobody picked by hand: a fixed seed, so a failure repeats.
    let seed = 12345;
    const hex = () => `#${Array.from({ length: 3 }, () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 16 & 255).toString(16).padStart(2, '0'); }).join('')}`;
    for (let i = 0; i < 16; i++) gradients.push([hex(), hex(), hex(), hex()]);
    const choices = [...solids.map((solid) => ({ mode: 'solid', solid, corners: DEFAULT_PATTERN_COLOUR.corners })),
        ...gradients.map((corners) => ({ mode: 'gradient', solid: '#000000', corners }))];
    const N = 24;
    for (const tint of TINTS) {
        for (const mode of ['light', 'dark']) {
            const ramp = themeRamp(mode, tint);
            const page = hexToRgb(ramp[ROLE[mode].canvas]);
            const muted = hexToRgb(ramp[ROLE[mode].muted]);
            const plain = ratio(muted, page);
            for (const colour of choices) {
                const inks = [];
                if (colour.mode === 'solid') inks.push(hexToRgb(colour.solid));
                else {
                    const [tl, tr, br, bl] = colour.corners.map(hexToRgb);
                    for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) inks.push(mix(mix(tl, tr, i / N), mix(bl, br, i / N), j / N));
                }
                for (let s = MIN_PATTERN_STRENGTH; s <= MAX_PATTERN_STRENGTH; s += 10) {
                    const { opacity } = patternInk(mode, tint, s);
                    for (const [where, v] of [['column', laneVeil(mode, tint, s, colour)], ['narrow', narrowVeil(mode, tint, s, colour)]]) {
                        const worst = Math.min(...inks.map((ink) => ratio(muted, mix(mix(page, ink, opacity), page, v))));
                        if (plain < 4.5 ? worst < plain * 0.97 : worst < 4.5) bad.push(`${mode} ${tint} ${colour.mode} ${colour.mode === 'gradient' ? colour.corners.join('/') : colour.solid} ${s}% ${where} veil ${v}: ${worst.toFixed(2)}:1`);
                    }
                }
            }
        }
    }
    ok('colour · muted text over a colour of the learner\'s own stays readable under both veils, at every strength', bad.length === 0,
        `${bad.length} cases, first: ${bad.slice(0, 3).join('; ')}`);
    // A blend draws every colour between its corners, so it is veiled at least
    // as much as any one of them would be: halfway along the top, red to green
    // draws #808000 and red to blue #800080, each darker than both its ends.
    const under = [];
    const pairs = [['#ff0000', '#00ff00', '#808000'], ['#ff0000', '#0000ff', '#800080'], ['#ffffff', '#ffff00', '#ffff80'], ['#00ff00', '#0000ff', '#008080']];
    for (const [a, b, middle] of pairs) {
        const blend = { mode: 'gradient', solid: '#000000', corners: [a, b, a, b] };
        const one = { mode: 'solid', solid: middle, corners: DEFAULT_PATTERN_COLOUR.corners };
        for (const tint of TINTS) {
            for (const mode of ['light', 'dark']) {
                for (let s = MIN_PATTERN_STRENGTH; s <= MAX_PATTERN_STRENGTH; s += 10) {
                    if (narrowVeil(mode, tint, s, blend) < narrowVeil(mode, tint, s, one)) under.push(`${a}-${b} ${mode} ${tint} ${s}% narrow`);
                    if (laneVeil(mode, tint, s, blend) < laneVeil(mode, tint, s, one)) under.push(`${a}-${b} ${mode} ${tint} ${s}% column`);
                }
            }
        }
    }
    ok('colour · a gradient is veiled at least as much as a colour its blend draws', under.length === 0, under.slice(0, 4).join(', '));
    // The page's own shade is unchanged: the column keeps LANE_VEIL.
    ok('colour · the page\'s own shade keeps the column veil it had',
        laneVeil('light', '#bbf7d0', 80, DEFAULT_PATTERN_COLOUR) === LANE_VEIL.light && laneVeil('dark', '#bbf7d0', 80, DEFAULT_PATTERN_COLOUR) === LANE_VEIL.dark,
        `light ${laneVeil('light', '#bbf7d0', 80, DEFAULT_PATTERN_COLOUR)}, dark ${laneVeil('dark', '#bbf7d0', 80, DEFAULT_PATTERN_COLOUR)}`);
}

// ---------------------------------------------------------------------------
// 6. The pieces agree.
// ---------------------------------------------------------------------------
const { SETTINGS, settingScope } = await import(pathToFileURL(join(root, 'server/settingsSchema.js')).href);
const accepts = (key, v) => { try { SETTINGS[key].validate(v); return true; } catch { return false; } };
ok('schema · page_pattern takes exactly the patterns the app has',
    PAGE_PATTERN_IDS.every((id) => accepts('page_pattern', id)) && !accepts('page_pattern', 'bogus') && !accepts('page_pattern', ''),
    `validator and PAGE_PATTERN_IDS disagree`);
ok('schema · page_pattern_strength takes the slider\'s range and nothing past it',
    accepts('page_pattern_strength', String(MIN_PATTERN_STRENGTH)) && accepts('page_pattern_strength', String(MAX_PATTERN_STRENGTH))
    && !accepts('page_pattern_strength', String(MIN_PATTERN_STRENGTH - 1)) && !accepts('page_pattern_strength', String(MAX_PATTERN_STRENGTH + 1)),
    'validator range and MIN/MAX_PATTERN_STRENGTH disagree');
ok('schema · both rows are client-writable and kept per device like the interface size',
    SETTINGS.page_pattern?.writable === 'client' && SETTINGS.page_pattern_strength?.writable === 'client'
    && settingScope('page_pattern') === settingScope('ui_scale') && settingScope('page_pattern_strength') === settingScope('ui_scale'),
    `scopes: ${settingScope('page_pattern')}, ${settingScope('page_pattern_strength')} (ui_scale: ${settingScope('ui_scale')})`);
ok('schema · page_pattern_size and page_pattern_spacing take the sliders\' range and nothing past it',
    PATTERN_SIZES.every((z) => accepts('page_pattern_size', String(z))) && !accepts('page_pattern_size', 'huge') && !accepts('page_pattern_size', '')
    && !accepts('page_pattern_size', String(MIN_PATTERN_SIZE - 1)) && !accepts('page_pattern_size', String(MAX_PATTERN_SIZE + 1))
    && PATTERN_SPACINGS.every((s) => accepts('page_pattern_spacing', String(s))) && !accepts('page_pattern_spacing', 'far') && !accepts('page_pattern_spacing', '')
    && !accepts('page_pattern_spacing', String(MIN_PATTERN_SPACING - 1)) && !accepts('page_pattern_spacing', String(MAX_PATTERN_SPACING + 1)),
    'validators and the sliders\' ends disagree');
{
    const colour = (o) => JSON.stringify({ ...DEFAULT_PATTERN_COLOUR, ...o });
    ok('schema · page_pattern_colour takes the three choices with their colours, and nothing else',
        ['page', 'solid', 'gradient'].every((mode) => accepts('page_pattern_colour', colour({ mode })))
        && !accepts('page_pattern_colour', colour({ mode: 'rainbow' })) && !accepts('page_pattern_colour', colour({ solid: 'red' }))
        && !accepts('page_pattern_colour', colour({ corners: ['#000000', '#000000', '#000000'] }))
        && !accepts('page_pattern_colour', colour({ corners: ['#000000', '#000000', '#000000', 'url(x)'] }))
        && !accepts('page_pattern_colour', colour({ extra: 1 })) && !accepts('page_pattern_colour', '[]') && !accepts('page_pattern_colour', '{'),
        'the validator lets through a shape pagePattern.ts does not write');
}
ok('schema · size, spacing and colour are client-writable and kept per device',
    ['page_pattern_size', 'page_pattern_spacing', 'page_pattern_colour'].every((key) => SETTINGS[key]?.writable === 'client' && settingScope(key) === settingScope('ui_scale')),
    `scopes: ${settingScope('page_pattern_size')}, ${settingScope('page_pattern_spacing')}, ${settingScope('page_pattern_colour')}`);
{
    // What the store reads back: a saved choice whole, junk as the default.
    const solid = clampPatternColour(JSON.stringify({ mode: 'solid', solid: '#de7373', corners: DEFAULT_PATTERN_COLOUR.corners }));
    const halfBad = clampPatternColour({ mode: 'gradient', solid: 'x', corners: ['#111111', 'nope', '#333333', '#444444'] });
    ok('colour · a saved choice reads back whole, a broken field as its default',
        solid.mode === 'solid' && solid.solid === '#de7373'
        && clampPatternColour('{').mode === 'page' && clampPatternColour(null).mode === 'page' && clampPatternColour({ mode: 'x' }).mode === 'page'
        && halfBad.mode === 'gradient' && halfBad.solid === DEFAULT_PATTERN_COLOUR.solid
        && halfBad.corners.join() === ['#111111', DEFAULT_PATTERN_COLOUR.corners[1], '#333333', '#444444'].join(),
        JSON.stringify({ solid, halfBad }));
}

const CSS = read('src/index.css');
const rem = TILE / 16;
ok('css · the tile is drawn at --page-pattern-size, TILE / 16 rem without one, or whole for a gradient',
    new RegExp(`background-size:[^;]*,\\s*var\\(--page-pattern-box, var\\(--page-pattern-size, ${rem}rem\\) var\\(--page-pattern-size, ${rem}rem\\)\\);`).test(CSS),
    `no "background-size: ..., var(--page-pattern-box, var(--page-pattern-size, ${rem}rem) var(--page-pattern-size, ${rem}rem))" in .page-canvas`);
// A gradient is one picture the canvas's size: the pattern layer is repeated
// and placed by the variables the store sets for it, a tile without them.
ok('css · the pattern layer repeats and sits where the store says, a centred tile without it',
    /background-repeat:\s*no-repeat,\s*no-repeat,\s*var\(--page-pattern-repeat, repeat\);/.test(CSS)
    && /background-position:\s*0 0,\s*0 0,\s*var\(--page-pattern-at, center top\);/.test(CSS),
    'background-repeat / background-position of .page-canvas no longer end in the pattern\'s variables');
const veils = [...CSS.matchAll(/--page-veil:\s*rgb\(var\(--c-slate-(\d+)\)\s*\/\s*var\(--page-veil-lane,\s*([\d.]+)\)\)/g)];
const veilOf = (rung) => Number(veils.find((m) => m[1] === rung)?.[2]);
ok('css · the veil is the page colour at --page-veil-lane, falling back to LANE_VEIL per mode',
    veils.length === 2 && veilOf('100') === LANE_VEIL.light && veilOf('900') === LANE_VEIL.dark,
    `${veils.map((m) => `slate-${m[1]} / ${m[2]}`).join(', ') || 'no --page-veil'} against light ${LANE_VEIL.light}, dark ${LANE_VEIL.dark}`);
// Each place the pattern must be gone has its own rule whose OWN body clears
// the image: the body is read up to its closing brace, never on into the next.
const clears = (body) => /(?:^|[;{\s])background-image:\s*none\s*(?:!important\s*)?(?:;|$)/.test((body ?? '').trim());
const contrastBody = /html\[data-page-pattern\]\[data-contrast="more"\] \.page-canvas\s*\{([^}]*)\}/.exec(CSS)?.[1];
ok('css · no pattern under "more contrast"', clears(contrastBody), 'the rule that clears it is missing');
for (const media of ['(forced-colors: active)', 'print']) {
    // The first rule inside each such block; one of them must be the canvas's.
    const blocks = [...CSS.matchAll(new RegExp(`@media ${media.replace(/[()]/g, '\\$&')}\\s*\\{\\s*([^{]*)\\{([^}]*)\\}`, 'g'))];
    ok(`css · no pattern under @media ${media}`, blocks.some((m) => /\.page-canvas/.test(m[1]) && clears(m[2])),
        'the rule that clears it is missing');
}
// The veil lies OVER the pattern (the first background layer is the top one)
// and follows the canvas's own lane.
const canvasBody = /html\[data-page-pattern\] \.page-canvas\s*\{([^}]*)\}/.exec(CSS)?.[1] ?? '';
const veilAt = canvasBody.indexOf('var(--page-veil)'), patternAt = canvasBody.indexOf('var(--page-pattern)');
ok('css · the veil is the top layer, over the pattern', veilAt >= 0 && patternAt > veilAt,
    'var(--page-veil) does not come before var(--page-pattern) in background-image');
const laneGradient = /linear-gradient\(90deg,([^;]*?)\),\s*linear-gradient/.exec(canvasBody)?.[1] ?? '';
const laneStops = (laneGradient.match(/var\(--lane,/g) ?? []).length;
ok('css · the veil\'s four stops all follow --lane', laneStops === 4, `${laneStops} of the gradient's stops read var(--lane)`);
// The column's veil where the canvas has room beside it, the even one where it
// has none. Each switch passes through a part-width layer within a few pixels
// of its turn, so the even veil must turn off a little after the column's
// turns on: at every width one of the two covers the whole canvas.
const sizeValue = (/background-size:([^;]*);/.exec(canvasBody)?.[1] ?? '').replace(/\s+/g, ' ').trim();
const [, wideLane, wideOff, narrowLane, narrowOff] =
    /^clamp\(0px, \(100% - (2 \* var\(--lane, [\d.]+rem\)) - ([\d.]+)rem\) \* 1000, 100%\) 100%, clamp\(0px, \((2 \* var\(--lane, [\d.]+rem\)) \+ ([\d.]+)rem - 100%\) \* 1000, 100%\) 100%, /
        .exec(sizeValue) ?? [];
ok('css · both veils switch on the canvas\'s own lane', wideLane != null && wideLane === narrowLane,
    `background-size: ${sizeValue.slice(0, 160)}`);
{
    // The two layers' widths as the browser works them out, across the turn,
    // for narrow and wide lanes at 100% and 160% interface size.
    const clampPx = (v, max) => Math.min(max, Math.max(0, v));
    const bare = [];
    for (const lane of [14, 21, 28, 36]) {
        for (const remPx of [16, 25.6]) {
            const turn = (2 * lane + Number(wideOff)) * remPx;
            for (let w = turn - 40; w <= turn + 40; w += 0.01) {
                const column = clampPx((w - 2 * lane * remPx - Number(wideOff) * remPx) * 1000, w);
                const even = clampPx((2 * lane * remPx + Number(narrowOff) * remPx - w) * 1000, w);
                if (column < w && even < w) { bare.push(`lane ${lane}rem at ${remPx}px: ${w.toFixed(2)} px wide`); break; }
            }
        }
    }
    ok('css · at every canvas width one veil covers the whole canvas', wideOff != null && bare.length === 0,
        bare.slice(0, 2).join('; ') || 'the background-size switch was not found');
    ok('css · the overlap is a sliver, not a second veil over the margins',
        wideOff != null && Number(narrowOff) - Number(wideOff) > 0 && Number(narrowOff) - Number(wideOff) <= 1,
        `column veil from ${wideOff}rem beside, even veil to ${narrowOff}rem`);
}
const evenVeil = [...CSS.matchAll(/--page-veil-all:\s*rgb\(var\(--c-slate-(\d+)\)\s*\/\s*var\(--page-veil-narrow,\s*([\d.]+)\)\)/g)];
ok('css · the even veil is the page colour at --page-veil-narrow, falling back to LANE_VEIL per mode',
    evenVeil.length === 2 && Number(evenVeil.find((m) => m[1] === '100')?.[2]) === LANE_VEIL.light
    && Number(evenVeil.find((m) => m[1] === '900')?.[2]) === LANE_VEIL.dark,
    evenVeil.map((m) => `slate-${m[1]} / ${m[2]}`).join(', ') || 'no --page-veil-all');
const evenAt = canvasBody.indexOf('var(--page-veil-all)');
ok('css · the even veil lies over the pattern too', evenAt > 0 && evenAt < patternAt,
    'var(--page-veil-all) does not come before var(--page-pattern)');
ok('css · the pattern never repaints on scroll (no fixed attachment)', !/page-canvas[^}]*background-attachment:\s*fixed/.test(CSS),
    'background-attachment: fixed on .page-canvas');
const defaultLane = Number(/var\(--lane,\s*([\d.]+)rem\)/.exec(CSS)?.[1]);

// Each scrolling canvas veils the column it holds: its lane is half the
// column's max width, so text never sits on the bare pattern.
const MAX_W = { sm: 24, md: 28, lg: 32, xl: 36, '2xl': 42, '3xl': 48, '4xl': 56, '5xl': 64, '6xl': 72, '7xl': 80 };
const CANVAS_FILES = ['src/components/feed/FeedView.tsx', 'src/components/ProjectsGrid.tsx', 'src/components/Settings.tsx',
    'src/components/StudyDashboard.tsx', 'src/components/deck/DeckDashboard.tsx', 'src/components/deck/DeckStudy.tsx'];
let scrollers = 0;
for (const file of CANVAS_FILES) {
    const src = read(file);
    for (const m of src.matchAll(/className="([^"]*\bpage-canvas\b[^"]*)"/g)) {
        if (!/\boverflow-(y-)?auto\b/.test(m[1])) continue;
        scrollers++;
        const lane = Number(/\[--lane:([\d.]+)rem\]/.exec(m[1])?.[1] ?? defaultLane);
        const col = /\bmax-w-(\w+)\b/.exec(src.slice(m.index, m.index + 1500))?.[1];
        ok(`lane · ${file.split('/').pop()} · the veil covers the column`, col != null && MAX_W[col] === lane * 2,
            `lane ${lane}rem, column max-w-${col} (${MAX_W[col]}rem)`);
    }
}
ok('lane · the scrolling canvases were found', scrollers >= 6, `${scrollers} found`);

// The boot script replays what the store cached, under the same three names
// on both sides: the pattern, its id, and the other mode's pattern for a theme
// that follows the system.
const BOOT = read('public/theme-boot.js');
// The store's checks below read its source: they pin the names and calls the
// boot run depends on, not what the store does at run time.
const STORE = read('src/store.ts');
// Run the boot script itself against a fake page: what it paints is what it does.
const bootRun = (cache, systemDark = false) => {
    const props = new Map(), attrs = new Map();
    const style = { setProperty: (k, v) => props.set(k, v), fontSize: '' };
    const root = { style, classList: { toggle() { } }, setAttribute: (k, v) => attrs.set(k, v), removeAttribute: (k) => attrs.delete(k) };
    const store = { 'terramentor-theme': cache == null ? null : JSON.stringify(cache) };
    vm.runInNewContext(BOOT, {
        document: { documentElement: root, querySelector: () => null },
        localStorage: { getItem: (k) => store[k] ?? null },
        window: { matchMedia: (q) => ({ matches: systemDark && q === '(prefers-color-scheme: dark)' }) },
        JSON,
    });
    return { image: props.get('--page-pattern'), id: attrs.get('data-page-pattern'), veil: props.get('--page-veil-narrow'),
        tile: props.get('--page-pattern-size'), lane: props.get('--page-veil-lane'),
        whole: [props.get('--page-pattern-box'), props.get('--page-pattern-repeat'), props.get('--page-pattern-at')] };
};
{
    const light = pagePatternImage('leaves', 'light', '#bbf7d0', 50), dark = pagePatternImage('leaves', 'dark', '#bbf7d0', 50);
    const base = { theme: 'light', themeChoice: 'system', themeVars: {}, otherVars: {}, pagePatternId: 'leaves', pagePattern: light, otherPagePattern: dark,
        pageVeilNarrow: 0.6, otherPageVeilNarrow: 0.4 };
    const same = bootRun(base, false);
    ok('boot · the cached pattern is painted before the first frame', same.image === light && same.id === 'leaves',
        `painted ${same.id ?? 'nothing'}`);
    ok('boot · the narrow veil for that mode lands with it', same.veil === '0.6', `--page-veil-narrow ${same.veil}`);
    const swapped = bootRun(base, true);
    ok('boot · a system theme now dark paints the dark pattern', swapped.image === dark && swapped.id === 'leaves',
        'theme-boot.js did not swap in otherPagePattern');
    ok('boot · ...with the dark mode\'s narrow veil', swapped.veil === '0.4', `--page-veil-narrow ${swapped.veil}`);
    ok('boot · a cached veil that is not a share is not replayed',
        bootRun({ ...base, pageVeilNarrow: '1); background: red' }, false).veil === undefined
        && bootRun({ ...base, pageVeilNarrow: 7 }, false).veil === undefined, 'a bad veil was set');
    // Size and Spacing land before the first frame too, or a Large pattern
    // paints Medium and then jumps.
    const extremes = [patternTileRem(MIN_PATTERN_SPACING, MIN_PATTERN_SIZE), patternTileRem(MAX_PATTERN_SPACING, MAX_PATTERN_SIZE)];
    const sized = extremes.map((r) => bootRun({ ...base, pagePatternTileRem: r }, false).tile);
    ok('boot · the cached tile size lands with the pattern, at every size and spacing',
        sized[0] === `${extremes[0]}rem` && sized[1] === `${extremes[1]}rem`, `--page-pattern-size ${sized.join(', ')}`);
    ok('boot · a cache without a tile size leaves the stylesheet\'s default', same.tile === undefined, `--page-pattern-size ${same.tile}`);
    ok('boot · a cached tile size that is not a plausible rem is not replayed',
        bootRun({ ...base, pagePatternTileRem: '20rem; background: red' }, false).tile === undefined
        && bootRun({ ...base, pagePatternTileRem: 500 }, false).tile === undefined, 'a bad tile size was set');
    // A colour of the learner's own: the column's veil per mode, and a
    // gradient laid over the whole canvas, both before the first frame.
    const coloured = { ...base, pageVeilLane: 0.9, otherPageVeilLane: 0.85 };
    ok('boot · the column\'s veil for that mode lands with it, and swaps with a system theme',
        bootRun(coloured, false).lane === '0.9' && bootRun(coloured, true).lane === '0.85' && same.lane === undefined,
        `--page-veil-lane ${bootRun(coloured, false).lane} / ${bootRun(coloured, true).lane}`);
    ok('boot · a cached column veil that is not a share is not replayed',
        bootRun({ ...base, pageVeilLane: '1); background: red' }, false).lane === undefined
        && bootRun({ ...base, pageVeilLane: 3 }, false).lane === undefined, 'a bad column veil was set');
    const gradient = bootRun({ ...base, pagePatternColour: { mode: 'gradient' } }, false).whole;
    ok('boot · a gradient is laid over the whole canvas, a tile is not',
        gradient.join('|') === '100% 100%|no-repeat|0 0' && same.whole.every((v) => v === undefined)
        && bootRun({ ...base, pagePatternColour: { mode: 'solid' } }, false).whole.every((v) => v === undefined),
        `gradient ${gradient.join(', ')}; tile ${same.whole.join(', ')}`);
    const fixed = bootRun({ ...base, themeChoice: 'light' }, true);
    ok('boot · a fixed light theme keeps the light pattern on a dark system', fixed.image === light, 'swapped when it should not');
    const none = bootRun({ ...base, pagePattern: null, otherPagePattern: null }, false);
    ok('boot · no cached image paints nothing (Plain, Higher contrast)', none.image === undefined && none.id === undefined,
        `painted ${none.id}`);
    ok('boot · an empty cache paints nothing', bootRun(null).image === undefined, 'painted with no cache');
    const foreign = bootRun({ ...base, pagePattern: 'url("https://example.com/x.svg")' }, false);
    ok('boot · only an inline SVG is replayed from the cache', foreign.image === undefined, 'a remote URL was set as the page pattern');
}
ok('store · Higher contrast paints and caches no pattern',
    /contrastMore \? null : pagePatternImage\(/.test(STORE) && /otherPagePattern: choice === 'system' \? imageFor\(other\)/.test(STORE),
    'applyPagePatternToDom no longer drops the image under more contrast (the boot script would paint it)');
{
    // The cache the store writes in applyPagePatternToDom, field by field.
    const cacheBody = /const applyPagePatternToDom[\s\S]*?patchThemeCache\(\{([\s\S]*?)\}\);/.exec(STORE)?.[1] ?? '';
    const writes = {
        pagePattern: /\bpagePattern: image,/, otherPagePattern: /\botherPagePattern: choice === 'system' \? imageFor\(other\)/,
        pageVeilNarrow: /\bpageVeilNarrow: veil,/, otherPageVeilNarrow: /\botherPageVeilNarrow: [^\n]*narrowVeil\(other, /,
        pagePatternTileRem: /\bpagePatternTileRem: tileRem,/, pagePatternId: /\bpagePatternId: id,/,
        pagePatternSize: /\bpagePatternSize: size,/, pagePatternSpacing: /\bpagePatternSpacing: spacing,/,
        pageVeilLane: /\bpageVeilLane: lane,/, otherPageVeilLane: /\botherPageVeilLane: [^\n]*laneVeil\(other, /,
        pagePatternColour: /\bpagePatternColour: colour,/,
    };
    const missing = Object.keys(writes).filter((k) => !writes[k].test(cacheBody));
    ok('boot · the store caches the pattern under the names the boot script reads', missing.length === 0,
        `store.ts applyPagePatternToDom no longer writes ${missing.join(' / ')}`);
    const reads = ['t.pagePattern', 't.otherPagePattern', 't.pageVeilNarrow', 't.otherPageVeilNarrow', 't.pagePatternTileRem', 't.pagePatternId',
        't.pageVeilLane', 't.otherPageVeilLane', 't.pagePatternColour'];
    const unread = reads.filter((r) => !BOOT.includes(r));
    ok('boot · the boot script reads every name the store caches for it', unread.length === 0, `not read: ${unread.join(', ')}`);
    ok('store · the size and spacing the cache holds are read back on start',
        /size: clampPatternSize\(cache\.pagePatternSize\)/.test(STORE) && /spacing: clampPatternSpacing\(cache\.pagePatternSpacing\)/.test(STORE),
        'pagePatternPref no longer starts from the cached size / spacing');
    ok('store · the drawn tile and the cached tile size come from one size and spacing',
        /pagePatternImage\(id, mode, tint, strength, spacing, size, colour, rootPx\)/.test(STORE) && /const tileRem = patternTileRem\(spacing, size\);/.test(STORE)
        && /setProperty\('--page-pattern-size', patternTileCss\(tileRem, rootPx, window\.devicePixelRatio\)\)/.test(STORE),
        'applyPagePatternToDom draws the tile at one size and sizes it at another');
}

// ---------------------------------------------------------------------------
// 7. A change glides: frames between stops, and the spring that walks them.
// ---------------------------------------------------------------------------
{
    const COLOURS = [
        DEFAULT_PATTERN_COLOUR,
        { ...DEFAULT_PATTERN_COLOUR, mode: 'solid', solid: '#d946ef' },
        { ...DEFAULT_PATTERN_COLOUR, mode: 'gradient', corners: ['#3b82f6', '#f59e0b', '#ef4444', '#10b981'] },
    ];
    const STRENGTHS = stops(MIN_PATTERN_STRENGTH, MAX_PATTERN_STRENGTH, PATTERN_STRENGTH_STEP);
    // At a stop a frame is the resting picture: the glide ends where a plain paint would be.
    const off = [];
    for (const id of ['leaves', 'dots']) {
        for (const colour of COLOURS) {
            for (const mode of ['light', 'dark']) {
                for (const [strength, spacing, size] of [[MIN_PATTERN_STRENGTH, MIN_PATTERN_SPACING, MIN_PATTERN_SIZE], [55, 105, 115], [MAX_PATTERN_STRENGTH, MAX_PATTERN_SPACING, MAX_PATTERN_SIZE]]) {
                    const f = patternFrame(id, mode, '#bbf7d0', strength, spacing, size, colour, 16);
                    const at = `${id} ${colour.mode} ${mode} ${strength}/${spacing}/${size}`;
                    if (f.image !== pagePatternImage(id, mode, '#bbf7d0', strength, spacing, size, colour, 16)) off.push(`${at}: picture`);
                    if (Math.abs(f.tileRem - patternTileRem(spacing, size)) > 0.006) off.push(`${at}: tile ${f.tileRem} vs ${patternTileRem(spacing, size)}`);
                    if (f.narrow !== narrowVeil(mode, '#bbf7d0', strength, colour)) off.push(`${at}: narrow veil`);
                    if (f.lane !== laneVeil(mode, '#bbf7d0', strength, colour)) off.push(`${at}: lane veil`);
                }
            }
        }
    }
    ok('glide · at a stop the frame is the resting picture, tile and veils', off.length === 0, off.slice(0, 6).join('; '));

    // The tile grows steadily with spacing and with size, the ink with strength.
    const sweep = (min, max, n = 140) => Array.from({ length: n + 1 }, (_, i) => min + (max - min) * i / n);
    const tile = (spacing, size) => patternFrame('leaves', 'dark', '#bbf7d0', 50, spacing, size, DEFAULT_PATTERN_COLOUR, 16).tileRem;
    const rising = (xs) => xs.every((x, i) => i === 0 || x >= xs[i - 1]);
    const bySpacing = sweep(MIN_PATTERN_SPACING, MAX_PATTERN_SPACING).map((v) => tile(v, 100));
    const bySize = sweep(MIN_PATTERN_SIZE, MAX_PATTERN_SIZE).map((v) => tile(100, v));
    ok('glide · the tile only grows as spacing or size rises, with no step bigger than a stop',
        rising(bySpacing) && rising(bySize)
        && Math.max(...bySpacing.slice(1).map((x, i) => x - bySpacing[i])) < (patternTileRem(MIN_PATTERN_SPACING + PATTERN_SPACING_STEP, 100) - patternTileRem(MIN_PATTERN_SPACING, 100)) / 2
        && Math.max(...bySize.slice(1).map((x, i) => x - bySize[i])) < (patternTileRem(100, MIN_PATTERN_SIZE + PATTERN_SIZE_STEP) - patternTileRem(100, MIN_PATTERN_SIZE)) / 2,
        `spacing ${bySpacing.slice(0, 4).join(', ')}…; size ${bySize.slice(0, 4).join(', ')}…`);
    const frameSvg = (...args) => decodeURIComponent(patternFrame(...args).image.slice('url("data:image/svg+xml,'.length, -2)).replace(/'/g, '"');
    const opacityOf = (strength) => Number(/<g fill="none"[^>]* opacity="([\d.]+)"/.exec(frameSvg('leaves', 'dark', '#bbf7d0', strength, 100, 100, DEFAULT_PATTERN_COLOUR, 16))?.[1]);
    const inks = sweep(MIN_PATTERN_STRENGTH, MAX_PATTERN_STRENGTH, 180).map(opacityOf);
    ok('glide · the ink deepens steadily with strength, between stops too',
        rising(inks) && new Set(inks).size > STRENGTHS.length && Math.max(...inks.slice(1).map((x, i) => x - inks[i])) <= 0.011,
        `${inks.length} frames, ${new Set(inks).size} opacities, from ${inks[0]} to ${inks.at(-1)}`);

    // Between two spacings the shapes slide: just past a stop every mark sits
    // where the stop drew it, just before the next one where that one does, and
    // only dots come or go (fading), never an icon.
    const near = (a, b) => a.length === b.length && a.every(([x, y], i) => Math.hypot(x - b[i][0], y - b[i][1]) < 0.6);
    const jumps = [];
    for (const id of ICON_PATTERNS) {
        for (let lo = MIN_PATTERN_SPACING; lo < MAX_PATTERN_SPACING; lo += PATTERN_SPACING_STEP) {
            const hi = lo + PATTERN_SPACING_STEP;
            const svgAt = (v) => frameSvg(id, 'dark', '#bbf7d0', 50, v, 100, DEFAULT_PATTERN_COLOUR, 16);
            const full = (svg) => marksOf(svg.replace(/<[^>]* opacity="0?\.\d+"\/>/g, ''));
            const startMarks = full(svgAt(lo + 0.01)), endMarks = marksOf(svgAt(hi - 0.01));
            if (!near(startMarks, marksOf(patternSvg(id, INK, 0.3, lo)))) jumps.push(`${id} ${lo}→: leaves ${lo} with a jump`);
            if (!near(endMarks, marksOf(patternSvg(id, INK, 0.3, hi)))) jumps.push(`${id} →${hi}: arrives at ${hi} with a jump`);
            const fading = [...svgAt(lo + PATTERN_SPACING_STEP / 2).matchAll(/<(\w+)[^>]* opacity="0?\.\d+"\/>/g)].map((m) => m[1]);
            if (fading.some((tag) => tag !== 'circle')) jumps.push(`${id} ${lo}-${hi}: an icon fades instead of a dot`);
        }
    }
    ok('glide · between two spacings every shape slides from one stop\'s place to the next\'s, only dots fade in', jumps.length === 0, jumps.slice(0, 6).join('; '));

    // The spring: never past its target, at rest soon after the target stops,
    // whatever the frame times and however the target is wiggled.
    const { glideStep, glideSettled } = await import(pathToFileURL(join(root, 'src/utils/glide.ts')).href);
    let seed = 7;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const spring = [];
    for (let run = 0; run < 200; run++) {
        let g = { value: 10 + rand() * 90, velocity: 0 };
        let lo = g.value, hi = g.value, target = g.value, t = 0;
        for (let frame = 0; frame < 120; frame++) {
            if (frame < 60 && rand() < 0.3) target = 10 + rand() * 90;
            lo = Math.min(lo, target); hi = Math.max(hi, target);
            const dt = 0.004 + rand() * 0.046;
            g = glideStep(g, target, dt);
            t += dt;
            if (!Number.isFinite(g.value) || g.value < lo - 1e-9 || g.value > hi + 1e-9) { spring.push(`run ${run}: ${g.value} outside ${lo}..${hi}`); break; }
        }
        let rest = 0;
        while (!glideSettled(g, target) && rest < 600) { g = glideStep(g, target, 1 / 60); rest++; }
        if (rest * (1 / 60) > 0.6) spring.push(`run ${run}: ${Math.round(rest / 60 * 1000)} ms to settle`);
    }
    let one = { value: 10, velocity: 0 }, steps = 0;
    while (one.value < 100 && steps < 1000) { const next = glideStep(one, 100, 1 / 60); if (next.value < one.value) spring.push('a glide went backwards'); one = next; steps++; }
    ok('glide · the spring never passes the target and settles within 0.6 s, at any frame rate and under any wiggle', spring.length === 0, spring.slice(0, 4).join('; '));

    // Wired in: the three sliders glide, the setters glide and save only a new stop.
    const PB = read('src/components/settings/PageBackground.tsx');
    const sliderLine = /function SliderLine[\s\S]*?<Slider([\s\S]*?)\/>/.exec(PB)?.[1] ?? '';
    ok('glide · the Strength, Size and Spacing sliders glide', /\bglide\b/.test(sliderLine) && (PB.match(/<SliderLine\b/g) ?? []).length === 3,
        'SliderLine no longer passes glide to its Slider');
    const setters = ['Strength', 'Size', 'Spacing'].map((k) => [k, new RegExp(`setPattern${k}: async[\\s\\S]*?\\n    \\},`).exec(STORE)?.[0] ?? '']);
    const unwired = setters.filter(([, body]) => !/glidePattern\(/.test(body) || !/if \(value === before\) return;/.test(body) || /applyPagePatternToDom\(/.test(body)).map(([k]) => k);
    ok('glide · each setter glides the page and saves only a new stop', unwired.length === 0, `not wired: ${unwired.join(', ')}`);

    // The glide's last frame and the page at rest size the tile the same way,
    // in whole device pixels: a tile 0.4 px apart moved the 7th copy by ~3 px
    // in the one frame the glide ended on.
    const tileCss = [[16.15, 16, 1, '258px'], [16.15, 16, 2, '258.5px'], [20, 16, 1.25, '320px'], [12.5, 18, 0, '225px']]
        .filter(([rem, px, dpr, want]) => patternTileCss(rem, px, dpr) !== want)
        .map(([rem, px, dpr, want]) => `${rem}rem at ${px}px x${dpr}: ${patternTileCss(rem, px, dpr)}, want ${want}`);
    ok('glide · the tile size is whole device pixels', tileCss.length === 0, tileCss.join('; '));
    ok('glide · the frames and the page at rest write the tile through one helper',
        (STORE.match(/setProperty\('--page-pattern-size', patternTileCss\(/g) ?? []).length === 2,
        'a --page-pattern-size write in store.ts does not go through patternTileCss');
    const restPaint = /const applyPagePatternToDom = [\s\S]*?\n\};/.exec(STORE)?.[0] ?? '';
    ok('glide · at rest the glide\'s target is the setting again', /aim = \{ strength, size, spacing \};/.test(restPaint),
        'applyPagePatternToDom leaves the glide aiming at an old value (a loaded setting, a drag that never ended)');
    ok('glide · a frame that throws does not leave the glide marked as running',
        /catch \(err\) \{[\s\S]{0,200}?glideFrame = 0;[\s\S]{0,40}?throw err;/.test(STORE), 'no reset of glideFrame when a frame throws');

    // The slider side: a slider that goes away mid-drag still sends a stop, and
    // a change that is not a drag or a key moves at least one stop its way.
    const SLIDER = read('src/components/ui/Slider.tsx');
    ok('glide · a slider closed mid-drag still sends the stop', /useEffect\(\(\) => \(\) => \{ ending\.current\?\.\(\); \}, \[\]\);/.test(SLIDER),
        'unmounting mid-drag no longer runs the release (which sends the stop)');
    ok('glide · the release is listened for from the press, not from a later render',
        /thumb\.hold\(thumb\.at\); listenForRelease\(\);/.test(SLIDER) && !/\}, \[dragging\]\);/.test(SLIDER),
        'a press and release quicker than a render would leave the thumb held');
    ok('glide · Alt, Ctrl and Meta with a key stay the browser\'s', /if \(e\.altKey \|\| e\.ctrlKey \|\| e\.metaKey\) return null;/.test(SLIDER),
        'a gliding slider swallows Alt+arrow (Back) and other shortcuts');
    ok('glide · a screen reader\'s small step moves a gliding slider a whole stop',
        /value \+ Math\.sign\(n - value\) \* step/.test(SLIDER) && /if \(next !== value\) onChange\(next\);/.test(SLIDER),
        'a change that rounds back to the same stop is dropped, or one that cannot move is still sent');
}

const shapes = spawnSync(process.execPath, [join(root, 'tools/pattern-shapes.mjs'), '--check'], { encoding: 'utf8' });
ok('shapes · the copied icon outlines match the installed icon set', !shapes.error && shapes.status === 0,
    shapes.error ? `could not run pattern-shapes.mjs: ${shapes.error.message}` : `${shapes.stdout ?? ''}${shapes.stderr ?? ''}`.trim());

// ---------------------------------------------------------------------------
const json = process.argv.includes('--json');
if (json) {
    console.log(JSON.stringify({ checked, findings }, null, 2));
} else {
    const C = { r: '\x1b[31m', g: '\x1b[32m', d: '\x1b[2m', b: '\x1b[1m', x: '\x1b[0m' };
    console.log(`\n${C.b}Page patterns${C.x} ${C.d}(seamless tiles, readable text, one setting)${C.x}\n`);
    if (!findings.length) {
        console.log(`  ${C.g}${checked} passed, 0 failed${C.x}\n`);
    } else {
        console.log(`  ${checked - findings.length} passed, ${C.r}${findings.length} failed${C.x}\n`);
        for (const f of findings) console.log(`  ${C.r}fail${C.x} ${f.name}\n        ${C.d}${f.detail}${C.x}`);
        console.log('');
    }
}
process.exit(findings.length ? 1 : 0);
