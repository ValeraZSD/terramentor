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
//   8. YOUR DESIGN READS BACK AS PLACED. Its row holds every mark held to the
//      ranges and the server takes exactly that; the picture draws each mark
//      where and as large as it was put, in its colour; the Settings card grows
//      the marks to read; and the veils read past every colour it uses.
//
//   node tools/page-pattern-gates.mjs
//   node tools/page-pattern-gates.mjs --json

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
        needs: ['PAGE_PATTERN_IDS', 'PAGE_PATTERNS', 'TILE', 'LANE_VEIL', 'CANVAS_MUTED', 'layoutPattern', 'computeLayout', 'patternSvg', 'patternInk', 'svgDataUrl', 'pagePatternImage',
            'MIN_PATTERN_STRENGTH', 'MAX_PATTERN_STRENGTH', 'DEFAULT_PATTERN_STRENGTH', 'clampPatternStrength', 'narrowVeil', 'NARROW_VEIL_FLOOR',
            'MIN_PATTERN_SIZE', 'MAX_PATTERN_SIZE', 'PATTERN_SIZE_STEP', 'DEFAULT_PATTERN_SIZE',
            'MIN_PATTERN_SPACING', 'MAX_PATTERN_SPACING', 'PATTERN_SPACING_STEP', 'DEFAULT_PATTERN_SPACING',
            'patternSide', 'patternTileRem', 'patternStroke', 'clampSizeLevel', 'clampSpacingLevel', 'patternSizeLevel', 'patternSpacingLevel',
            'storedPatternSize', 'storedPatternSpacing', 'storedPatternStrength', 'patternStrengthLevel', 'PATTERN_SIZE_PERCENT_RANGE', 'PATTERN_SPACING_PERCENT_RANGE',
            'EMPTY_CUSTOM_DESIGN', 'MAX_CUSTOM_MARKS', 'CUSTOM_SIZE_MIN', 'CUSTOM_SIZE_MAX', 'CUSTOM_BLEED', 'CUSTOM_SHAPE_GROUPS', 'CUSTOM_SHAPE_NAMES',
            'isCustomShape', 'clampCustomDesign', 'storedCustomDesign', 'customDesignSvg', 'customCardImage',
            'DEFAULT_PATTERN_COLOUR', 'clampPatternColour', 'laneVeil', 'patternFrame', 'PATTERN_STRENGTH_STEP', 'patternTileCss',
            'sizePercent', 'PATTERN_GLIDE_SETTLE', 'frameLevels'],
        plugins: [stubPlugin],
    });
} finally {
    try { rmSync(scratch, { recursive: true, force: true }); } catch { }
}
if (!mod) process.exit(0);
const { PAGE_PATTERN_IDS, PAGE_PATTERNS, TILE, LANE_VEIL, CANVAS_MUTED, layoutPattern, computeLayout, patternSvg, patternInk, svgDataUrl, pagePatternImage,
    MIN_PATTERN_STRENGTH, MAX_PATTERN_STRENGTH, DEFAULT_PATTERN_STRENGTH, clampPatternStrength, narrowVeil, NARROW_VEIL_FLOOR,
    MIN_PATTERN_SIZE, MAX_PATTERN_SIZE, PATTERN_SIZE_STEP, DEFAULT_PATTERN_SIZE,
    MIN_PATTERN_SPACING, MAX_PATTERN_SPACING, PATTERN_SPACING_STEP, DEFAULT_PATTERN_SPACING,
    patternSide, patternTileRem, patternStroke, clampSizeLevel, clampSpacingLevel, patternSizeLevel, patternSpacingLevel,
    storedPatternSize, storedPatternSpacing, storedPatternStrength, patternStrengthLevel, PATTERN_SIZE_PERCENT_RANGE, PATTERN_SPACING_PERCENT_RANGE,
    EMPTY_CUSTOM_DESIGN, MAX_CUSTOM_MARKS, CUSTOM_SIZE_MIN, CUSTOM_SIZE_MAX, CUSTOM_BLEED, CUSTOM_SHAPE_GROUPS, CUSTOM_SHAPE_NAMES,
    isCustomShape, clampCustomDesign, storedCustomDesign, customDesignSvg, customCardImage,
    DEFAULT_PATTERN_COLOUR, clampPatternColour, laneVeil, patternFrame, PATTERN_STRENGTH_STEP, patternTileCss,
    sizePercent, PATTERN_GLIDE_SETTLE, frameLevels } = mod;
// Size and Spacing are levels from 1 to 10: every level each can rest on,
// listed from the slider's own ends and step.
const stops = (min, max, step) => Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => min + i * step);
const PATTERN_SIZES = stops(MIN_PATTERN_SIZE, MAX_PATTERN_SIZE, PATTERN_SIZE_STEP);
const PATTERN_SPACINGS = stops(MIN_PATTERN_SPACING, MAX_PATTERN_SPACING, PATTERN_SPACING_STEP);
// What a level draws, defined here from what the sliders promise, not read
// from the module. A size level draws the whole tile at 1.25^(level - 3) of the
// default drawing: 3 is the default (100%, as before the levels), every level
// is the same quarter larger, and 10 is 477%, over three times the 140% the
// slider used to stop at. A spacing level spreads the shapes over a share of
// TILE: 1 is 90%, the closest every pattern still fits (the old Closer), 2 is
// the default, 100%, and the rest about 18% apart to 375%, three times the old
// 125% end, each a whole 5% (the layout grows in steps of 5%).
const SCALE = (size) => 1.25 ** (size - 3);
const SPREADS = [0.9, 1, 1.2, 1.4, 1.65, 1.95, 2.3, 2.7, 3.2, 3.75];
const SPREAD = (spacing) => SPREADS[spacing - 1];
const SIDE = (spacing) => Math.round(TILE * SPREAD(spacing));
const { themeRamp } = await import(pathToFileURL(join(root, 'src/utils/themeRamp.ts')).href);
// The icon outlines, read from their own file: each outline as it reads inside
// the page's data URL (double quotes become single), back to its shape's name.
const { PATTERN_SHAPES } = await import(pathToFileURL(join(root, 'src/utils/pagePatternShapes.ts')).href);
const OUTLINE_SHAPE = new Map(Object.entries(PATTERN_SHAPES).map(([shape, outline]) => [outline.replace(/"/g, "'").replace(/\s+/g, ' '), shape]));

// The tiled patterns; your design is one picture with no tile (section 8), and
// your photo a picture the server draws (tools/page-photo-gates.mjs).
const UNTILED = new Set(['none', 'custom', 'photo']);
const PATTERNS = PAGE_PATTERN_IDS.filter((id) => !UNTILED.has(id));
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

// The page asks for one spacing first, often a wide one, and the run that
// works it out keeps every stop on its way. Asked for the widest first here,
// each pattern's narrower stops below are those kept copies, and the check
// that they equal a fresh run covers them.
for (const id of ICON_PATTERNS) layoutPattern(id, MAX_PATTERN_SPACING);
// The layouts the full count gives: `room` skips shapes and stops early only
// where the answer cannot change. Pinned after a run that counted every
// shape against every spot (11 Dec 2026: 8 patterns at 10 levels, none
// different; levels 1 and 2 also equal to the 90% and 100% layouts drawn
// before the levels); a change to the layouts on purpose sets a new digest.
{
    const hash = createHash('sha256');
    for (const id of [...ICON_PATTERNS].sort()) {
        for (let l = MIN_PATTERN_SPACING; l <= MAX_PATTERN_SPACING; l += PATTERN_SPACING_STEP) hash.update(`${id}|${l}|${JSON.stringify(computeLayout(id, l))}\n`);
    }
    const digest = hash.digest('hex');
    ok('every pattern\'s layout at every spacing is the one the full count gives',
        digest === '13e3b6642832aaa5fa2b04758e4864bd8e74894915f54dd5f475be35d944ad36', `digest ${digest}`);
}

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
    // The dots are texture: the pattern's own number to TILE's area, and as
    // many to the same area at every spacing.
    const thin = PATTERN_SPACINGS.filter((s) => Math.abs(dotsAt[s] - spec.dots * (SIDE(s) / TILE) ** 2) > 0.5);
    ok(`${id} · every spacing draws the pattern's dots to the area`, thin.length === 0,
        thin.map((s) => `${s}: ${dotsAt[s]} dots on ${SIDE(s)}, the pattern's density gives ${(spec.dots * (SIDE(s) / TILE) ** 2).toFixed(1)}`).join('; '));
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
// whatever the spacing.
{
    const bad = [];
    for (const size of PATTERN_SIZES) {
        for (const spacing of PATTERN_SPACINGS) {
            const pxPerUnit = patternTileRem(spacing, size) * 16 / SIDE(spacing);
            if (Math.abs(pxPerUnit / SCALE(size) - 1) > 0.001) bad.push(`${size}/${spacing}: ${pxPerUnit.toFixed(4)} px a unit, want ${SCALE(size).toFixed(4)}`);
        }
    }
    ok('size · a shape draws at the size\'s scale at every spacing', bad.length === 0, bad.slice(0, 4).join('; '));
    const sides = PATTERN_SPACINGS.filter((s) => patternSide(s) !== SIDE(s));
    ok('size · a spacing spreads the shapes over its share of TILE', sides.length === 0,
        sides.map((s) => `${s}: ${patternSide(s)} vs ${SIDE(s)}`).join('; '));
    ok('size · all three sliders run from 1 to 10 in whole levels, each default on a level',
        [[MIN_PATTERN_SIZE, MAX_PATTERN_SIZE, PATTERN_SIZE_STEP], [MIN_PATTERN_SPACING, MAX_PATTERN_SPACING, PATTERN_SPACING_STEP],
            [MIN_PATTERN_STRENGTH, MAX_PATTERN_STRENGTH, PATTERN_STRENGTH_STEP]].every(([lo, hi, step]) => lo === 1 && hi === 10 && step === 1)
        && PATTERN_SIZES.includes(DEFAULT_PATTERN_SIZE) && PATTERN_SPACINGS.includes(DEFAULT_PATTERN_SPACING)
        && Number.isInteger(DEFAULT_PATTERN_STRENGTH) && DEFAULT_PATTERN_STRENGTH >= 1 && DEFAULT_PATTERN_STRENGTH <= 10,
        `size ${MIN_PATTERN_SIZE}-${MAX_PATTERN_SIZE} by ${PATTERN_SIZE_STEP}, spacing ${MIN_PATTERN_SPACING}-${MAX_PATTERN_SPACING} by ${PATTERN_SPACING_STEP}, strength ${MIN_PATTERN_STRENGTH}-${MAX_PATTERN_STRENGTH} by ${PATTERN_STRENGTH_STEP}`);
    // The defaults draw exactly what the page drew before the levels: a unit
    // to a pixel, on TILE itself, so a page nobody has tuned does not change.
    const restSide = patternSide(DEFAULT_PATTERN_SPACING);
    const restTile = patternTileRem(DEFAULT_PATTERN_SPACING, DEFAULT_PATTERN_SIZE) * 16;
    ok('size · the defaults draw what they always drew: a unit to a pixel, on TILE',
        Math.abs(restTile - restSide) < 0.1 && restSide === TILE,
        `${restTile.toFixed(1)} px for a ${restSide}-unit square`);
    // The largest size and spacing are at least three times the ends the
    // sliders had before (140% and 125%); the smallest are no larger than the
    // old ones (75% and 90%).
    const rest = patternTileRem(DEFAULT_PATTERN_SPACING, DEFAULT_PATTERN_SIZE);
    const grow = patternTileRem(DEFAULT_PATTERN_SPACING, MAX_PATTERN_SIZE) / rest;
    const shrink = patternTileRem(DEFAULT_PATTERN_SPACING, MIN_PATTERN_SIZE) / rest;
    const widest = patternSide(MAX_PATTERN_SPACING) / TILE, closest = patternSide(MIN_PATTERN_SPACING) / TILE;
    ok('size · the largest size and spacing are at least three times the old ends, the smallest no larger than the old ones',
        grow >= 3 * 1.4 && widest >= 3 * 1.25 && shrink <= 0.75 && closest <= 0.9,
        `size ${(shrink * 100).toFixed(0)}%-${(grow * 100).toFixed(0)}%, spacing ${(closest * 100).toFixed(0)}%-${(widest * 100).toFixed(0)}%`);
    // A shape's drawn line is the stroke in icon units times the shape's own
    // scale (the same at every size) and the size's scale. The stroke stays in
    // the icon set's 1 to 2. Where it can follow the size, the line stays
    // within an eighth of the default's; where it rests on a bound, the line
    // grows with the drawing and never thins as the drawing gets larger.
    const at = PATTERN_SIZES.indexOf(DEFAULT_PATTERN_SIZE);
    const lines = PATTERN_SIZES.map((z, i) => ({ z, svg: STROKES[i], line: (STROKES[i] * SCALE(z)) / (STROKES[at] * SCALE(DEFAULT_PATTERN_SIZE)) }));
    ok('size · the SVG writes each size\'s stroke', lines.every((l) => l.svg === patternStroke(l.z)),
        lines.map((l) => `${l.z} ${l.svg} vs ${patternStroke(l.z)}`).join(', '));
    ok('size · the stroke stays inside the icon set\'s 1 to 2', lines.every((l) => l.svg >= 1 && l.svg <= 2),
        lines.map((l) => `${l.z}: ${l.svg}`).join(', '));
    const drift = lines.filter((l) => l.svg > 1 && l.svg < 2 && Math.abs(l.line - 1) > 0.125);
    ok('size · where the stroke can follow the size, the line stays within an eighth of the default\'s', drift.length === 0,
        drift.map((l) => `${l.z}: line ${(l.line * 100).toFixed(0)}%`).join(', '));
    ok('size · a larger drawing never draws a thinner line, and the smallest keeps two thirds of the default\'s',
        lines.every((l, i) => i === 0 || l.line >= lines[i - 1].line * 0.99) && lines[0].line >= 2 / 3,
        lines.map((l) => `${l.z}: ${(l.line * 100).toFixed(0)}%`).join(', '));
    ok('size · a level off the track lands on the nearest level, one that is no number on the default',
        clampSizeLevel(-5) === 1 && clampSizeLevel(999) === 10 && clampSizeLevel(3.4) === 3 && clampSizeLevel(3.6) === 4
        && clampSizeLevel(NaN) === DEFAULT_PATTERN_SIZE && clampSpacingLevel(Infinity) === DEFAULT_PATTERN_SPACING && clampSpacingLevel(2.4) === 2,
        'clampSizeLevel() / clampSpacingLevel()');
    // The row keeps the percent a level draws, so a row means one drawing to
    // every version: each stop is saved as its whole percent and read back as
    // itself.
    const roundTrip = [
        ...PATTERN_SIZES.filter((z) => Number(storedPatternSize(z)) !== Math.round(SCALE(z) * 100) || patternSizeLevel(storedPatternSize(z)) !== z)
            .map((z) => `size ${z}: row ${storedPatternSize(z)}, read as ${patternSizeLevel(storedPatternSize(z))}`),
        ...PATTERN_SPACINGS.filter((sp) => Number(storedPatternSpacing(sp)) !== Math.round(SPREAD(sp) * 100) || patternSpacingLevel(storedPatternSpacing(sp)) !== sp)
            .map((sp) => `spacing ${sp}: row ${storedPatternSpacing(sp)}, read as ${patternSpacingLevel(storedPatternSpacing(sp))}`),
    ];
    ok('size · every stop is saved as the percent it draws and read back as itself', roundTrip.length === 0, roundTrip.slice(0, 4).join('; '));
    // A row saved before the levels holds a percent (75 to 140, 90 to 125) or
    // a step name, and reads as the level whose drawing is nearest; the old
    // default (100, "medium", "normal") is the default, which saves it still.
    ok('size · a row saved at the old default reads as the default, and the default saves that row',
        ['100', 100, 'medium'].every((v) => patternSizeLevel(v) === DEFAULT_PATTERN_SIZE)
        && ['100', 100, 'normal'].every((v) => patternSpacingLevel(v) === DEFAULT_PATTERN_SPACING)
        && storedPatternSize(DEFAULT_PATTERN_SIZE) === '100' && storedPatternSpacing(DEFAULT_PATTERN_SPACING) === '100',
        `spacing 100 reads as ${patternSpacingLevel('100')}, the default is ${DEFAULT_PATTERN_SPACING} and saves ${storedPatternSpacing(DEFAULT_PATTERN_SPACING)}`);
    const nearest = (want, levels, pct) => levels.reduce((best, l) => (Math.abs(Math.log(pct(l) / want)) < Math.abs(Math.log(pct(best) / want)) ? l : best));
    const older = [
        ...stops(75, 140, 5).map((pc) => [String(pc), pc, 'size']), ['small', 75, 'size'], ['medium', 100, 'size'], ['large', 140, 'size'],
        ...stops(90, 125, 5).filter((pc) => pc !== 100).map((pc) => [String(pc), pc, 'spacing']), ['close', 90, 'spacing'], ['wide', 125, 'spacing'],
    ].filter(([row, pc, axis]) => (axis === 'size'
        ? patternSizeLevel(row) !== nearest(pc, PATTERN_SIZES, (z) => SCALE(z) * 100)
        : patternSpacingLevel(row) !== nearest(pc, PATTERN_SPACINGS, (sp) => SPREAD(sp) * 100)));
    ok('size · a row from before the levels reads as the stop nearest what it drew', older.length === 0,
        older.map(([row, , axis]) => `${axis} ${row}`).join(', '));
    ok('size · a row that holds no size or spacing reads as the default',
        [null, undefined, '', 'huge', '0', '-20', {}, 'constructor', 'toString', 'valueOf', '__proto__', 'hasOwnProperty']
            .every((v) => patternSizeLevel(v) === DEFAULT_PATTERN_SIZE && patternSpacingLevel(v) === DEFAULT_PATTERN_SPACING),
        'patternSizeLevel() / patternSpacingLevel()');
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
    // The SVG writes hundredths, so a spot is the one wanted within half of one
    // (a quarter step can end in a 5 that rounds either way).
    const key = ([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`;
    const want = [];
    for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) want.push([(c + (r % 2 ? 0.75 : 0.25)) * step, (r + 0.5) * step]);
    const drawn = new Set(marks.map(key));
    const stray = marks.filter(([x, y]) => !want.some(([wx, wy]) => Math.abs(wx - x) <= 0.0051 && Math.abs(wy - y) <= 0.0051)).map(key);
    ok(`dots · ${spacing} · ten distinct dots a row, every other row half a step over`,
        drawn.size === 100 && stray.length === 0, `${drawn.size} distinct spots, off the grid: ${stray.slice(0, 3).join('; ')}`);
    const rows = [...new Set(marks.map(([, y]) => y))].length;
    ok(`dots · ${spacing} · an even number of rows, so the half drop meets itself`, rows % 2 === 0, `${rows} rows`);
}

// ---------------------------------------------------------------------------
// 4. Small and well-formed.
// ---------------------------------------------------------------------------
// The widest spacing's tile holds a few hundred dots (as many to the area as
// the default's), so a tile runs to tens of KB there: Night sky's 36.5 KB is
// the largest. Dragging Spacing across that end drew frames as fast as across
// the closest end (median 6.1 ms, 95th percentile 6.2 ms both, headless Edge at
// 1440x900); the bound is that size with a little room, so a change that
// doubles the markup still fails here.
const MAX_URL = 40_000;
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
ok('none · no image at all', pagePatternImage('none', 'light', '#bbf7d0', DEFAULT_PATTERN_STRENGTH) === null, 'none drew something');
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
        for (const [spacing, size, rootPx] of [[DEFAULT_PATTERN_SPACING, DEFAULT_PATTERN_SIZE, 16], [MIN_PATTERN_SPACING, MAX_PATTERN_SIZE, 25.6], [MAX_PATTERN_SPACING, MIN_PATTERN_SIZE, 16]]) {
            const at = `${id} ${size}/${spacing} at ${rootPx}px`;
            const image = pagePatternImage(id, 'dark', '#bbf7d0', MAX_PATTERN_STRENGTH, spacing, size, { mode: 'gradient', solid: '#000000', corners }, rootPx) ?? '';
            largest = Math.max(largest, image.length);
            const body = /^url\("data:image\/svg\+xml,(.*)"\)$/.exec(image)?.[1];
            let svg = '';
            try { svg = decodeURIComponent(body ?? ''); } catch { }
            const head = svg.slice(0, svg.indexOf('>') + 1);
            if (!head.startsWith('<svg ') || /viewBox|width=|height=/.test(head)) { bad.push(`${at}: the picture sets its own size (${head}), so it does not stretch to the canvas`); continue; }
            const cell = /<pattern id='pt' patternUnits='userSpaceOnUse' x='50%' y='0' width='([\d.]+)' height='([\d.]+)'>/.exec(svg);
            // The cell is whole pixels of a tile kept in hundredths of a rem.
            const want = SIDE(spacing) * SCALE(size) / 16 * rootPx;
            if (!cell || cell[1] !== cell[2] || Math.abs(Number(cell[1]) - want) > 0.5 + 0.005 * rootPx) { bad.push(`${at}: the cell is ${cell?.[1]} px, the CSS tile ${want.toFixed(2)}`); continue; }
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
            const image = pagePatternImage(id, mode, '#bbf7d0', MAX_PATTERN_STRENGTH, DEFAULT_PATTERN_SPACING, DEFAULT_PATTERN_SIZE, { mode: 'solid', solid: '#de7373', corners }) ?? '';
            let svg = '';
            try { svg = decodeURIComponent(/^url\("data:image\/svg\+xml,(.*)"\)$/.exec(image)?.[1] ?? ''); } catch { }
            const pageInk = patternInk(mode, '#bbf7d0', MAX_PATTERN_STRENGTH).ink.toLowerCase();
            if (!svg.toLowerCase().includes('#de7373') || svg.toLowerCase().includes(pageInk)) solidBad.push(`${id} ${mode}`);
        }
    }
    ok('colour · one chosen colour is the colour the pattern is drawn in', solidBad.length === 0, solidBad.slice(0, 4).join(', '));
    ok(`gradient · the picture is under ${MAX_URL / 1000} KB`, largest <= MAX_URL, `${largest} characters`);
}

// Strength is a whole level inside the range, whatever is asked or stored.
// The row holds ten times the level (10 to 100), what it held before the
// levels, when it moved in steps of 5: an old row reads as the level nearest,
// and every level draws the opacity its row drew then (10 x level).
ok('strength · out-of-range and junk values land inside the range',
    clampPatternStrength(0) === MIN_PATTERN_STRENGTH && clampPatternStrength(999) === MAX_PATTERN_STRENGTH
    && clampPatternStrength(NaN) === DEFAULT_PATTERN_STRENGTH && clampPatternStrength(5.2) === 5 && clampPatternStrength(6.6) === 7,
    'clampPatternStrength()');
ok('strength · each level is saved as ten times itself and read back as itself; older rows read as the nearest level',
    stops(MIN_PATTERN_STRENGTH, MAX_PATTERN_STRENGTH, PATTERN_STRENGTH_STEP).every((l) => storedPatternStrength(l) === String(l * 10) && patternStrengthLevel(storedPatternStrength(l)) === l)
    && patternStrengthLevel('50') === 5 && patternStrengthLevel('55') === 6 && patternStrengthLevel(45) === 5 && patternStrengthLevel('10') === 1
    && [null, undefined, '', 'abc', '0', '-20', {}].every((v) => patternStrengthLevel(v) === DEFAULT_PATTERN_STRENGTH),
    'storedPatternStrength() / patternStrengthLevel()');
{
    // The opacities before the levels: 10 to 100 over [0.1, 0.42] light and [0.08, 0.3] dark.
    const before = (mode, row) => { const [lo, hi] = mode === 'dark' ? [0.08, 0.3] : [0.1, 0.42]; return Math.round((lo + (row - 10) / 90 * (hi - lo)) * 100) / 100; };
    const bad = stops(MIN_PATTERN_STRENGTH, MAX_PATTERN_STRENGTH, PATTERN_STRENGTH_STEP).flatMap((l) => ['light', 'dark']
        .filter((mode) => patternInk(mode, '#bbf7d0', l).opacity !== before(mode, l * 10)).map((mode) => `${mode} ${l}: ${patternInk(mode, '#bbf7d0', l).opacity} vs ${before(mode, l * 10)}`));
    ok('strength · every level draws the opacity its row drew before the levels', bad.length === 0, bad.join('; '));
}
// The veils are worked out for the opacity the SVG draws, not a nearby one:
// the ink's opacity is already what the SVG writes, at every strength.
{
    const bad = [];
    for (const mode of ['light', 'dark']) {
        for (let s = MIN_PATTERN_STRENGTH; s <= MAX_PATTERN_STRENGTH; s += PATTERN_STRENGTH_STEP) {
            const { ink, opacity } = patternInk(mode, '#fde68a', s);
            const written = Number(/<g fill="none"[^>]* opacity="([\d.]+)"/.exec(patternSvg('leaves', ink, opacity))?.[1]);
            if (written !== opacity) bad.push(`${mode} ${s}: ink ${opacity}, SVG ${written}`);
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
// Muted text on a pattern canvas: dark mode's own shade, light mode's one
// darker (index.css puts it on the canvas), which has the room dark's has.
const ROLE = { light: { canvas: '100', muted: '600' }, dark: { canvas: '900', muted: '400' } };
ok('the veils are worked out for the muted shade the canvas shows', CANVAS_MUTED.light === ROLE.light.muted && CANVAS_MUTED.dark === ROLE.dark.muted,
    `CANVAS_MUTED ${JSON.stringify(CANVAS_MUTED)}`);
{
    const remap = /html:not\(\.dark\)\[data-page-pattern\] \.page-canvas\s*\{\s*--c-slate-500:\s*var\(--c-slate-(\d+)\);\s*\}/.exec(read('src/index.css'))?.[1];
    ok('css · light mode\'s muted text takes that shade on every pattern canvas, not only the photo\'s', remap === ROLE.light.muted, `remap to ${remap ?? 'nothing'}`);
}
// A card that sits straight on the canvas is solid, so a pattern or photo
// shows around and between the cards, never behind their text: its outer box
// takes a solid fill and no see-through `bg-…/NN` of its own, in any mode or
// state. A feed card's shell is its `rounded-2xl` bordered box (every card the
// feed puts on the canvas, a new one included); the tinted ones take a
// `canvas-card-*` fill (index.css: the tint over a solid coat of the canvas).
{
    const feedDir = join(root, 'src/components/feed');
    const css = read('src/index.css').replace(/\r/g, '');
    const seeThrough = (cls) => cls.split(/\s+/).filter(c => /^([\w-]+:)*bg-\S*\/[\d.[\]]+$/.test(c));
    const bad = [], fillsUsed = new Set();
    let shells = 0;
    for (const file of readdirSync(feedDir).filter(f => f.endsWith('.tsx'))) {
        const src = read(`src/components/feed/${file}`);
        for (const [, cls] of src.matchAll(/className="([^"]*)"/g)) {
            const fill = /\bcanvas-card-[a-z]+\b/.exec(cls)?.[0];
            if (fill) fillsUsed.add(fill);
            if (!fill && !(/\brounded-2xl\b/.test(cls) && /\bborder\b/.test(cls))) continue;
            shells++;
            const loose = seeThrough(cls);
            if (loose.length) bad.push(`${file}: ${loose.join(' ')}`);
        }
    }
    ok('a card straight on the canvas is solid: the pattern shows around it, never behind its text', shells >= 6 && bad.length === 0,
        `${shells} card shells; ${bad.join('; ')}`);
    const coat = /\n([^{}\n]*\.canvas-card-[^{}\n]*)\{\s*background-color:\s*rgb\(var\(--canvas-rgb\)\);\s*background-image:\s*linear-gradient\(var\(--canvas-tint\), var\(--canvas-tint\)\);\s*\}/.exec(css)?.[1] ?? '';
    const missing = [...fillsUsed].filter(f => !new RegExp(`\\.${f}\\b`).test(coat)
        || !new RegExp(`\\n\\.${f} \\{\\s*--canvas-tint:`).test(css) || !new RegExp(`\\n\\.dark \\.${f} \\{\\s*--canvas-tint:`).test(css));
    ok('css · every canvas card fill lies on a solid coat of the canvas, with a light and a dark tint', fillsUsed.size >= 4 && missing.length === 0,
        `${fillsUsed.size} fills; missing: ${missing.join(', ')}`);
}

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
        for (let s = MIN_PATTERN_STRENGTH; s <= MAX_PATTERN_STRENGTH; s += PATTERN_STRENGTH_STEP) {
            const v = narrowVeil(mode, tint, s);
            const p = patternInk(mode, tint, s);
            const under = ratio(muted, mix(mix(page, hexToRgb(p.ink), p.opacity), page, v));
            const fine = plain < 4.5 ? under >= plain * 0.97 : under >= 4.5;
            if (!fine || v < NARROW_VEIL_FLOOR || v > LANE_VEIL[mode]) bad.push(`${s}: veil ${v}, ${under.toFixed(2)}:1`);
        }
        ok(`${mode} · ${tint} · muted text under the narrow-screen veil stays readable at every strength`, bad.length === 0, bad.join('; '));
        // And the drawing is there to see at the weakest strength: not a
        // setting that does nothing.
        const faint = patternInk(mode, tint, MIN_PATTERN_STRENGTH);
        const seen = ratio(mix(page, hexToRgb(faint.ink), faint.opacity), page);
        ok(`${mode} · ${tint} · the faintest strength still draws something`, seen >= 1.02, `${seen.toFixed(3)}:1 against the page`);
    }
}

// The same Strength shows about alike in light and dark: how far a stroke
// stands off the page under each veil (its contrast past 1:1), per tint,
// strength and width. Light mode once showed 2-3% of the drawing on a phone
// at EVERY strength (white tint, 1.03:1 at 1 and at 10) while dark showed up
// to 1.40:1: up to 16 times apart. A Strength step also shows more in both.
{
    const shows = (mode, tint, s, veil) => {
        const page = hexToRgb(themeRamp(mode, tint)[ROLE[mode].canvas]);
        const p = patternInk(mode, tint, s);
        return ratio(mix(mix(page, hexToRgb(p.ink), p.opacity), page, veil(mode, tint, s)), page) - 1;
    };
    const apart = [], flat = [];
    let worst = 1;
    for (const tint of TINTS) {
        for (const [where, veil] of [['narrow', narrowVeil], ['column', laneVeil]]) {
            for (let s = MIN_PATTERN_STRENGTH; s <= MAX_PATTERN_STRENGTH; s += PATTERN_STRENGTH_STEP) {
                const light = shows('light', tint, s, veil), dark = shows('dark', tint, s, veil);
                const gap = Math.max(light, dark) / Math.min(light, dark);
                worst = Math.max(worst, gap);
                // White is the untinted page: there the two match closely.
                if (gap > (tint === '#ffffff' ? 1.25 : 2.5)) apart.push(`${tint} ${where} ${s}: light ${light.toFixed(3)}, dark ${dark.toFixed(3)}`);
            }
            for (const mode of ['light', 'dark']) {
                const low = shows(mode, tint, MIN_PATTERN_STRENGTH, veil), high = shows(mode, tint, MAX_PATTERN_STRENGTH, veil);
                if (high < low * 3) flat.push(`${mode} ${tint} ${where}: ${low.toFixed(3)} at the weakest, ${high.toFixed(3)} at the strongest`);
            }
        }
    }
    ok('a Strength shows about alike in light and dark (within 1.25x on the plain white page, 2.5x in any tint)', apart.length === 0,
        `${apart.length} apart, first: ${apart.slice(0, 3).join('; ')} (worst ${worst.toFixed(2)}x)`);
    ok('the strongest Strength shows at least 3 times what the weakest does, in both modes and widths', flat.length === 0, flat.slice(0, 3).join('; '));
    // Alike is not enough: both modes hiding the drawing would pass the two
    // above. On the plain white page the strongest stroke stands well off the
    // page in both modes: in the column (1.025:1 in light before) and on a
    // phone (1.025:1 before, against 1.40:1 in dark).
    const faint = [];
    for (const mode of ['light', 'dark']) {
        for (const [where, veil, least] of [['narrow', narrowVeil, 0.3], ['column', laneVeil, 0.08]]) {
            const high = shows(mode, '#ffffff', MAX_PATTERN_STRENGTH, veil);
            if (high < least) faint.push(`${mode} ${where}: ${(1 + high).toFixed(3)}:1, under ${1 + least}:1`);
        }
    }
    ok('at the strongest Strength the drawing shows plainly on the white page, in both modes and widths', faint.length === 0, faint.join('; '));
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
                for (let s = MIN_PATTERN_STRENGTH; s <= MAX_PATTERN_STRENGTH; s += PATTERN_STRENGTH_STEP) {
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
                for (let s = MIN_PATTERN_STRENGTH; s <= MAX_PATTERN_STRENGTH; s += PATTERN_STRENGTH_STEP) {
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
ok('schema · page_pattern_strength takes every level\'s row and older rows, and nothing past them',
    stops(MIN_PATTERN_STRENGTH, MAX_PATTERN_STRENGTH, PATTERN_STRENGTH_STEP).every((l) => accepts('page_pattern_strength', storedPatternStrength(l)))
    && stops(10, 100, 5).every((row) => accepts('page_pattern_strength', String(row)))
    && !accepts('page_pattern_strength', '9') && !accepts('page_pattern_strength', '101') && !accepts('page_pattern_strength', 'strong'),
    'validator range and storedPatternStrength disagree');
ok('schema · both rows are client-writable and kept per device like the interface size',
    SETTINGS.page_pattern?.writable === 'client' && SETTINGS.page_pattern_strength?.writable === 'client'
    && settingScope('page_pattern') === settingScope('ui_scale') && settingScope('page_pattern_strength') === settingScope('ui_scale'),
    `scopes: ${settingScope('page_pattern')}, ${settingScope('page_pattern_strength')} (ui_scale: ${settingScope('ui_scale')})`);
// The rows hold the percent a level draws: the server takes the whole range
// the levels reach, which holds every row saved before them (75 to 140 and 90
// to 125), and nothing past it.
{
    const takes = (key, range, levels, stored, older, word) =>
        levels.every((l) => accepts(key, stored(l))) && older.every((pc) => accepts(key, String(pc)))
        && accepts(key, String(range[0])) && accepts(key, String(range[1]))
        && !accepts(key, String(range[0] - 1)) && !accepts(key, String(range[1] + 1)) && !accepts(key, word) && !accepts(key, '');
    ok('schema · page_pattern_size and page_pattern_spacing take every stop\'s percent and older rows, and nothing past the ends',
        takes('page_pattern_size', PATTERN_SIZE_PERCENT_RANGE, PATTERN_SIZES, storedPatternSize, stops(75, 140, 5), 'huge')
        && takes('page_pattern_spacing', PATTERN_SPACING_PERCENT_RANGE, PATTERN_SPACINGS, storedPatternSpacing, stops(90, 125, 5), 'far'),
        `size ${PATTERN_SIZE_PERCENT_RANGE.join('-')}, spacing ${PATTERN_SPACING_PERCENT_RANGE.join('-')}`);
}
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
ok('schema · size, spacing, colour and your design are client-writable and kept per device',
    ['page_pattern_size', 'page_pattern_spacing', 'page_pattern_colour', 'page_pattern_custom'].every((key) => SETTINGS[key]?.writable === 'client' && settingScope(key) === settingScope('ui_scale')),
    `scopes: ${settingScope('page_pattern_size')}, ${settingScope('page_pattern_spacing')}, ${settingScope('page_pattern_colour')}, ${settingScope('page_pattern_custom')}`);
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

// ---------------------------------------------------------------------------
// 8. Your design: shapes placed on the page by hand, kept in their own row.
// ---------------------------------------------------------------------------
{
    const placed = { marks: [
        { shape: 'leaf', x: 0.1, y: 0.2, size: 0.1, turn: 30, colour: null },
        { shape: 'dot', x: 0.9, y: 0.5, size: 0.03, turn: 0, colour: '#DE7373' },
        { shape: 'tree-palm', x: 0.5, y: 1.05, size: 0.3, turn: -45, colour: null },
    ] };
    const row = storedCustomDesign(placed);
    const back = clampCustomDesign(row);
    ok('design · a design reads back from its row as it was placed, a colour in lower case',
        back.marks.length === 3 && back.marks.every((m, i) => ['shape', 'x', 'y', 'size', 'turn'].every((f) => m[f] === placed.marks[i][f]))
        && back.marks[0].colour === null && back.marks[1].colour === '#de7373' && storedCustomDesign(back) === row,
        row);
    {
        // Flips: kept after the colour as 1, 2 or 3, read back as they were;
        // a row written before flips existed reads unflipped and is written
        // back byte for byte; an unflipped mark draws as it did before flips.
        const flipped = { marks: [
            { shape: 'leaf', x: 0.1, y: 0.2, size: 0.1, turn: 30, colour: null, flipX: true },
            { shape: 'bird', x: 0.3, y: 0.4, size: 0.1, turn: -60, colour: '#123abc', flipY: true },
            { shape: 'cat', x: 0.5, y: 0.6, size: 0.1, turn: 0, colour: null, flipX: true, flipY: true },
        ] };
        const flipRow = storedCustomDesign(flipped);
        const flipBack = clampCustomDesign(flipRow);
        const old = JSON.stringify({ v: 1, m: [['leaf', 0.1, 0.2, 0.1, 30], ['dot', 0.9, 0.5, 0.03, 0, '#de7373']] });
        const oldBack = clampCustomDesign(old);
        const plainSvg = customDesignSvg({ marks: [{ shape: 'leaf', x: 0.1, y: 0.2, size: 0.1, turn: 30, colour: null }] }, '#123456', 0.3);
        const flipSvg = customDesignSvg({ marks: [flipped.marks[2]] }, '#123456', 0.3);
        ok('design · a flip is kept in the row, read back, drawn mirrored in the shape\'s own frame, and an older row reads and writes as before',
            JSON.parse(flipRow).m.map((m) => m.slice(5).join(',')).join('|') === '1|#123abc,2|3'
            && flipBack.marks.every((m, i) => !!m.flipX === !!flipped.marks[i].flipX && !!m.flipY === !!flipped.marks[i].flipY && m.turn === flipped.marks[i].turn)
            && storedCustomDesign(flipBack) === flipRow
            && oldBack.marks.every((m) => !m.flipX && !m.flipY) && storedCustomDesign(oldBack) === old
            && plainSvg.includes('transform="rotate(30 12 12)"') && !plainSvg.includes('matrix(')
            && flipSvg.includes('transform="rotate(0 12 12) matrix(-1 0 0 -1 24 24)"')
            && accepts('page_pattern_custom', flipRow) && accepts('page_pattern_custom', old),
            `${flipRow} / ${flipSvg.slice(0, 200)}`);
    }
    const wild = clampCustomDesign(JSON.stringify({ v: 1, m: [
        ['leaf', -3, 9, 5, 190], ['leaf', 0.5, 0.5, 0, -900], ['no-such-shape', 0.5, 0.5, 0.1, 0], ['leaf', 'x', 0.5, 0.1, 0], 'junk',
        ['leaf', 0.5, 0.5, 0.1, 0, 'red'],
    ] }));
    const [far, tiny, named] = wild.marks;
    ok('design · a mark off the page, too large, too small or turned past half a turn is held to the ranges; one it cannot read is left out',
        wild.marks.length === 3 && far.x === -CUSTOM_BLEED && far.y === 1 + CUSTOM_BLEED && far.size === CUSTOM_SIZE_MAX && far.turn === -170
        && tiny.size === CUSTOM_SIZE_MIN && tiny.turn === 180 && named.colour === null,
        JSON.stringify(wild.marks));
    ok('design · junk is an empty design, and no design holds more than the most',
        clampCustomDesign('{').marks.length === 0 && clampCustomDesign(null).marks.length === 0 && clampCustomDesign({ m: 'x' }).marks.length === 0
        // Another version's row is not read as this one's.
        && clampCustomDesign(JSON.stringify({ v: 2, m: [['leaf', 0.5, 0.5, 0.1, 0]] })).marks.length === 0
        && clampCustomDesign({ m: [['leaf', 0.5, 0.5, 0.1, 0]] }).marks.length === 0
        && clampCustomDesign(JSON.stringify({ v: 1, m: Array.from({ length: MAX_CUSTOM_MARKS + 9 }, () => ['dot', 0.5, 0.5, 0.05, 0]) })).marks.length === MAX_CUSTOM_MARKS,
        'clampCustomDesign()');

    // The shapes the editor offers: each drawable, named, offered once, and no
    // two with one name (two buttons a screen reader cannot tell apart).
    const offered = CUSTOM_SHAPE_GROUPS.flatMap((g) => g.shapes);
    const unnamed = offered.filter((sh) => !isCustomShape(sh) || !CUSTOM_SHAPE_NAMES[sh]);
    ok('design · every shape the editor offers can be drawn and has a name, and none is offered twice',
        unnamed.length === 0 && new Set(offered).size === offered.length && Object.keys(CUSTOM_SHAPE_NAMES).every((sh) => offered.includes(sh)),
        unnamed.length ? `not drawable or unnamed: ${unnamed.join(', ')}` : `${offered.length} offered, ${new Set(offered).size} different`);
    const names = Object.values(CUSTOM_SHAPE_NAMES);
    ok('design · no two shapes share a name', new Set(names).size === names.length,
        names.filter((n, i) => names.indexOf(n) !== i).join(', '));

    // The picture: one SVG with no size of its own, so it stretches to the
    // canvas; each mark a box its size in percent of both sides, centred where
    // it was put, its 24-unit drawing turned about its middle, in its own
    // colour or the page's shade.
    const svg = customDesignSvg(back, '#123456', 0.3);
    const head = svg.slice(0, svg.indexOf('>') + 1);
    const boxes = [...svg.matchAll(/<svg x="([-\d.]+)%" y="([-\d.]+)%" width="([\d.]+)%" height="([\d.]+)%" viewBox="0 0 24 24" overflow="visible">(.*?)<\/svg>/g)];
    const wrong = back.marks.map((m, i) => {
        const b = boxes[i];
        if (!b) return `mark ${i}: no box`;
        const [x, y, w, h] = b.slice(1, 5).map(Number);
        if (Math.abs(x + w / 2 - m.x * 100) > 0.02 || Math.abs(y + h / 2 - m.y * 100) > 0.02 || Math.abs(w - m.size * 100) > 0.01 || w !== h) {
            return `mark ${i}: box ${b.slice(1, 5).join(' ')}`;
        }
        const ink = m.colour ?? '#123456';
        const drawn = m.shape === 'dot' ? b[5].includes(`fill="${ink}"`) : b[5].includes(`rotate(${m.turn} 12 12)`) && b[5].includes(`stroke="${ink}"`);
        return drawn ? null : `mark ${i}: not in ${ink} or not turned ${m.turn}`;
    }).filter(Boolean);
    ok('design · one canvas-sized picture, each mark centred where it was put, at its size, turned, in its colour',
        head === '<svg xmlns="http://www.w3.org/2000/svg">' && boxes.length === back.marks.length && wrong.length === 0,
        wrong.join('; ') || head);
    const pageImage = pagePatternImage('custom', 'light', '#bbf7d0', DEFAULT_PATTERN_STRENGTH, DEFAULT_PATTERN_SPACING, DEFAULT_PATTERN_SIZE, DEFAULT_PATTERN_COLOUR, 16, back);
    let decoded = '';
    try { decoded = decodeURIComponent(/^url\("data:image\/svg\+xml,(.*)"\)$/.exec(pageImage ?? '')?.[1] ?? ''); } catch { }
    const { ink, opacity } = patternInk('light', '#bbf7d0', DEFAULT_PATTERN_STRENGTH);
    ok('design · the page draws it in the page\'s shade at the strength\'s opacity, and an empty design draws nothing',
        decoded === customDesignSvg(back, ink, opacity).replace(/"/g, "'").replace(/\s+/g, ' ')
        && pagePatternImage('custom', 'light', '#bbf7d0', DEFAULT_PATTERN_STRENGTH, DEFAULT_PATTERN_SPACING, DEFAULT_PATTERN_SIZE, DEFAULT_PATTERN_COLOUR, 16, EMPTY_CUSTOM_DESIGN) === null,
        decoded.slice(0, 120) || 'not a url("data:image/svg+xml,...") value');

    // The fullest design: as many marks as it may hold, as many different
    // shapes as there are, each its own colour, at the largest size.
    const shapesOnly = offered.filter((sh) => sh !== 'dot');
    const fullest = clampCustomDesign(storedCustomDesign({ marks: Array.from({ length: MAX_CUSTOM_MARKS }, (_, i) => ({
        shape: shapesOnly[i % shapesOnly.length], x: (i % 10) / 9, y: Math.floor(i / 10) / 5, size: CUSTOM_SIZE_MAX, turn: -179 + i * 6,
        colour: `#${(0x100000 + i * 40503).toString(16).slice(-6)}`, flipX: true, flipY: true,
    })) }));
    const fullestRow = storedCustomDesign(fullest);
    const picture = pagePatternImage('custom', 'dark', '#bbf7d0', MAX_PATTERN_STRENGTH, DEFAULT_PATTERN_SPACING, DEFAULT_PATTERN_SIZE, DEFAULT_PATTERN_COLOUR, 16, fullest) ?? '';
    ok('design · the fullest design is a row the server takes and a picture under 64 KB',
        accepts('page_pattern_custom', fullestRow) && picture.length > 0 && picture.length <= 64_000,
        `row ${fullestRow.length} characters, picture ${picture.length}`);
    {
        const r = (m, extra = {}) => JSON.stringify({ v: 1, m, ...extra });
        ok('schema · page_pattern_custom takes the designs the client writes, and nothing else',
            accepts('page_pattern_custom', row) && accepts('page_pattern_custom', storedCustomDesign(EMPTY_CUSTOM_DESIGN))
            && !accepts('page_pattern_custom', JSON.stringify({ v: 2, m: [] })) && !accepts('page_pattern_custom', r([], { x: 1 }))
            && !accepts('page_pattern_custom', r([['leaf', 0.5, 0.5, 0.1, 0, 'red']])) && !accepts('page_pattern_custom', r([['<b>', 0.5, 0.5, 0.1, 0]]))
            // Flips: 1 to 3, after the colour, once.
            && accepts('page_pattern_custom', r([['leaf', 0.5, 0.5, 0.1, 0, 2]])) && accepts('page_pattern_custom', r([['leaf', 0.5, 0.5, 0.1, 0, '#aabbcc', 3]]))
            && !accepts('page_pattern_custom', r([['leaf', 0.5, 0.5, 0.1, 0, 4]])) && !accepts('page_pattern_custom', r([['leaf', 0.5, 0.5, 0.1, 0, 0]]))
            && !accepts('page_pattern_custom', r([['leaf', 0.5, 0.5, 0.1, 0, 1, '#aabbcc']])) && !accepts('page_pattern_custom', r([['leaf', 0.5, 0.5, 0.1, 0, '#aabbcc', 1, 1]]))
            && !accepts('page_pattern_custom', r([['leaf', 0.5, 0.5, 0.9, 0]])) && !accepts('page_pattern_custom', r([['leaf', 2, 0.5, 0.1, 0]]))
            && !accepts('page_pattern_custom', r(Array.from({ length: MAX_CUSTOM_MARKS + 1 }, () => ['leaf', 0.5, 0.5, 0.1, 0])))
            && !accepts('page_pattern_custom', '{') && !accepts('page_pattern_custom', '[]'),
            'the validator and storedCustomDesign() disagree');
    }

    // The Settings card is the page at a few rem: each mark grown to read
    // there and pulled in from the card's edges, so one on the page's edge is
    // drawn whole.
    const edges = { marks: [0, 1].flatMap((x) => [0, 1].map((y) => ({ shape: 'leaf', x, y, size: 0.03, turn: 0, colour: null }))) };
    let card = '';
    try { card = decodeURIComponent(/^url\("data:image\/svg\+xml,(.*)"\)$/.exec(customCardImage('light', '#bbf7d0', DEFAULT_PATTERN_STRENGTH, edges, 88) ?? '')?.[1] ?? ''); } catch { }
    const cardBoxes = [...card.matchAll(/<svg x='([-\d.]+)%' y='([-\d.]+)%' width='([\d.]+)%' height='([\d.]+)%'/g)].map((m) => m.slice(1).map(Number));
    ok('design · the card grows each mark and draws one on the page\'s edge whole, and draws nothing for an empty design',
        cardBoxes.length === 4 && cardBoxes.every(([x, y, w]) => w >= 10 && x >= 0 && y >= 0 && x + w <= 100 && y + w <= 100)
        && customCardImage('light', '#bbf7d0', DEFAULT_PATTERN_STRENGTH, EMPTY_CUSTOM_DESIGN, 88) === null,
        JSON.stringify(cardBoxes));
    // A large shape on the page's edge, and one turned, are drawn whole on the
    // card too: the shape's box, turned with it, stays inside the card.
    const large = { marks: [
        { shape: 'dot', x: 0, y: 0.5, size: 0.8, turn: 0, colour: null },
        { shape: 'leaf', x: 1, y: 0, size: 0.3, turn: 45, colour: null },
        { shape: 'star', x: 0.5, y: 1, size: 0.12, turn: -30, colour: null },
    ] };
    let bigCard = '';
    try { bigCard = decodeURIComponent(/^url\("data:image\/svg\+xml,(.*)"\)$/.exec(customCardImage('light', '#bbf7d0', DEFAULT_PATTERN_STRENGTH, large, 88) ?? '')?.[1] ?? ''); } catch { }
    const bigBoxes = [...bigCard.matchAll(/<svg x='([-\d.]+)%' y='([-\d.]+)%' width='([\d.]+)%' height='([\d.]+)%'[^>]*>(?:<g transform='rotate\(([-\d.]+) 12 12\)')?/g)]
        .map((m) => ({ x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), turn: Number(m[5] ?? 0) }));
    const cutOff = bigBoxes.filter(({ x, y, w, turn }) => {
        const r = turn * Math.PI / 180, reach = w / 2 * (Math.abs(Math.cos(r)) + Math.abs(Math.sin(r)));
        const cx = x + w / 2, cy = y + w / 2;
        return cx - reach < -0.01 || cy - reach < -0.01 || cx + reach > 100.01 || cy + reach > 100.01;
    });
    ok('design · the card draws a large or turned shape on the page\'s edge whole, and leaves the design as it was',
        bigBoxes.length === 3 && cutOff.length === 0 && large.marks[0].x === 0 && large.marks[1].size === 0.3,
        `${bigBoxes.length} shapes, cut: ${JSON.stringify(cutOff)}`);

    // The veils read past every colour a design draws in: in the page's shade
    // it keeps the column's veil; all in one colour, that colour's veils; a mix
    // needs at least what each of its colours needs.
    const shade = { marks: [{ shape: 'leaf', x: 0.1, y: 0.1, size: 0.1, turn: 0, colour: null }] };
    const red = { marks: [{ ...shade.marks[0], colour: '#ef4444' }] };
    const mixed = { marks: [...shade.marks, ...red.marks] };
    const solidRed = { ...DEFAULT_PATTERN_COLOUR, mode: 'solid', solid: '#ef4444' };
    const veilBad = [];
    for (const mode of ['light', 'dark']) {
        for (const strength of [MIN_PATTERN_STRENGTH, DEFAULT_PATTERN_STRENGTH, MAX_PATTERN_STRENGTH]) {
            const v = (fn, colour, design) => fn(mode, '#bbf7d0', strength, colour, design);
            if (v(laneVeil, DEFAULT_PATTERN_COLOUR, shade) !== LANE_VEIL[mode] || v(narrowVeil, DEFAULT_PATTERN_COLOUR, shade) !== v(narrowVeil, DEFAULT_PATTERN_COLOUR)) veilBad.push(`${mode} ${strength}: page shade`);
            if (v(laneVeil, DEFAULT_PATTERN_COLOUR, red) !== v(laneVeil, solidRed) || v(narrowVeil, DEFAULT_PATTERN_COLOUR, red) !== v(narrowVeil, solidRed)) veilBad.push(`${mode} ${strength}: one colour`);
            if (v(laneVeil, DEFAULT_PATTERN_COLOUR, mixed) < v(laneVeil, solidRed)
                || v(narrowVeil, DEFAULT_PATTERN_COLOUR, mixed) < Math.max(v(narrowVeil, solidRed), v(narrowVeil, DEFAULT_PATTERN_COLOUR))) veilBad.push(`${mode} ${strength}: a mix`);
        }
    }
    ok('design · the veils read past every colour the design draws in', veilBad.length === 0, veilBad.join('; '));
    const frame = patternFrame('custom', 'dark', '#bbf7d0', DEFAULT_PATTERN_STRENGTH, DEFAULT_PATTERN_SPACING, DEFAULT_PATTERN_SIZE, DEFAULT_PATTERN_COLOUR, 16, back);
    ok('design · a glide frame at a stop is the resting picture and veils',
        frame.image === pagePatternImage('custom', 'dark', '#bbf7d0', DEFAULT_PATTERN_STRENGTH, DEFAULT_PATTERN_SPACING, DEFAULT_PATTERN_SIZE, DEFAULT_PATTERN_COLOUR, 16, back)
        && frame.narrow === narrowVeil('dark', '#bbf7d0', DEFAULT_PATTERN_STRENGTH, DEFAULT_PATTERN_COLOUR, back) && frame.lane === laneVeil('dark', '#bbf7d0', DEFAULT_PATTERN_STRENGTH, DEFAULT_PATTERN_COLOUR, back),
        'patternFrame(custom) and the page at rest disagree');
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
// The veils' sizes are named once (`--page-veil-sizes`) for this rule and the
// photo's, and read here in place.
const flat = (text) => (text ?? '').replace(/\s+/g, ' ').trim();
const veilSizes = flat(/--page-veil-sizes:([^;]*);/.exec(canvasBody)?.[1]);
const sizeValue = flat(/background-size:([^;]*);/.exec(canvasBody)?.[1]).replace('var(--page-veil-sizes)', veilSizes);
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
    const light = pagePatternImage('leaves', 'light', '#bbf7d0', DEFAULT_PATTERN_STRENGTH), dark = pagePatternImage('leaves', 'dark', '#bbf7d0', DEFAULT_PATTERN_STRENGTH);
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
    const design = bootRun({ ...base, pagePatternId: 'custom', pagePatternWhole: true }, false).whole;
    ok('boot · your design is laid over the whole canvas too', design.join('|') === '100% 100%|no-repeat|0 0', `design ${design.join(', ')}`);
    const fixed = bootRun({ ...base, themeChoice: 'light' }, true);
    ok('boot · a fixed light theme keeps the light pattern on a dark system', fixed.image === light, 'swapped when it should not');
    const none = bootRun({ ...base, pagePattern: null, otherPagePattern: null }, false);
    ok('boot · no cached image paints nothing (Plain, Higher contrast)', none.image === undefined && none.id === undefined,
        `painted ${none.id}`);
    ok('boot · an empty cache paints nothing', bootRun(null).image === undefined, 'painted with no cache');
    const foreign = bootRun({ ...base, pagePattern: 'url("https://example.com/x.svg")' }, false);
    // Your photo's own address is replayed too (page-photo-gates.mjs section 4 holds it).
    ok('boot · no other address is replayed from the cache', foreign.image === undefined, 'a remote URL was set as the page pattern');
}
ok('store · Higher contrast paints and caches no pattern',
    /const pagePicture = \([^)]*\): string \| null => \{\s*if \(contrastMore\) return null;/.test(STORE) && /otherPagePattern: choice === 'system' \? pagePicture\(other, tint, colour\)/.test(STORE),
    'applyPagePatternToDom no longer drops the image under more contrast (the boot script would paint it)');
{
    // The cache the store writes in applyPagePatternToDom, field by field.
    const cacheBody = /const applyPagePatternToDom[\s\S]*?patchThemeCache\(\{([\s\S]*?)\}\);/.exec(STORE)?.[1] ?? '';
    const writes = {
        pagePattern: /\bpagePattern: photoInk\.draft \? pagePicture\(theme, tint, colour\) : image,/, otherPagePattern: /\botherPagePattern: choice === 'system' \? pagePicture\(other, tint, colour\)/,
        pageVeilNarrow: /\bpageVeilNarrow: veil,/, otherPageVeilNarrow: /\botherPageVeilNarrow: otherVeils\?\.narrow,/,
        pagePatternTileRem: /\bpagePatternTileRem: tileRem,/, pagePatternId: /\bpagePatternId: id,/,
        pagePatternSize: /\bpagePatternSize: storedPatternSize\(size\),/, pagePatternSpacing: /\bpagePatternSpacing: storedPatternSpacing\(spacing\),/,
        pagePatternCustom: /\bpagePatternCustom: storedCustomDesign\(custom\),/, pagePatternWhole: /\bpagePatternWhole: whole,/,
        pageVeilLane: /\bpageVeilLane: lane,/, otherPageVeilLane: /\botherPageVeilLane: otherVeils\?\.lane,/,
        pagePatternColour: /\bpagePatternColour: colour,/,
    };
    const missing = Object.keys(writes).filter((k) => !writes[k].test(cacheBody));
    ok('boot · the store caches the pattern under the names the boot script reads', missing.length === 0,
        `store.ts applyPagePatternToDom no longer writes ${missing.join(' / ')}`);
    ok('boot · the other theme\'s veils are worked out for the other theme',
        /const otherVeils = choice === 'system' \? veilsFor\(other\)/.test(STORE)
        && /const veilsFor = \(mode: Theme\) => [\s\S]{0,200}?narrowVeil\(mode, [\s\S]{0,120}?laneVeil\(mode, /.test(STORE),
        'otherPageVeilNarrow / otherPageVeilLane are no longer the other theme\'s');
    const reads = ['t.pagePattern', 't.otherPagePattern', 't.pageVeilNarrow', 't.otherPageVeilNarrow', 't.pagePatternTileRem', 't.pagePatternId',
        't.pageVeilLane', 't.otherPageVeilLane', 't.pagePatternColour', 't.pagePatternWhole'];
    const unread = reads.filter((r) => !BOOT.includes(r));
    ok('boot · the boot script reads every name the store caches for it', unread.length === 0, `not read: ${unread.join(', ')}`);
    ok('store · the size, spacing and design the cache holds are read back on start',
        /size: patternSizeLevel\(cache\.pagePatternSize\)/.test(STORE) && /spacing: patternSpacingLevel\(cache\.pagePatternSpacing\)/.test(STORE)
        && /custom: clampCustomDesign\(cache\.pagePatternCustom\)/.test(STORE),
        'pagePatternPref no longer starts from the cached size / spacing / design');
    ok('store · your design is its own row, read on load, and kept while another pattern is chosen',
        /clampCustomDesign\(settings\.page_pattern_custom\)/.test(STORE)
        && /saveSetting\(get, 'page_pattern_custom', storedCustomDesign\(value\)/.test(STORE)
        && !(/setPagePattern: async[\s\S]*?\n    \},/.exec(STORE)?.[0] ?? 'patternCustom').includes('patternCustom'),
        'the design is not read on load, not saved to its row, or touched by choosing a pattern');
    ok('store · a gradient and your design are one canvas-sized picture, cached as such for the boot script',
        /const whole = id === 'custom' \|\| colour\.mode === 'gradient';/.test(STORE),
        'applyPagePatternToDom no longer lays your design over the whole canvas');
    ok('store · the drawn tile and the cached tile size come from one size and spacing',
        /pagePatternImage\(id, mode, tint, strength, spacing, size, colour, rootPx, custom\)/.test(STORE) && /const tileRem = patternTileRem\(spacing, size\);/.test(STORE)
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
                for (const [strength, spacing, size] of [[MIN_PATTERN_STRENGTH, MIN_PATTERN_SPACING, MIN_PATTERN_SIZE], [6, 5, 7], [MAX_PATTERN_STRENGTH, MAX_PATTERN_SPACING, MAX_PATTERN_SIZE]]) {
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
    const tile = (spacing, size) => patternFrame('leaves', 'dark', '#bbf7d0', DEFAULT_PATTERN_STRENGTH, spacing, size, DEFAULT_PATTERN_COLOUR, 16).tileRem;
    const rising = (xs) => xs.every((x, i) => i === 0 || x >= xs[i - 1]);
    const bySpacing = sweep(MIN_PATTERN_SPACING, MAX_PATTERN_SPACING).map((v) => tile(v, DEFAULT_PATTERN_SIZE));
    const bySize = sweep(MIN_PATTERN_SIZE, MAX_PATTERN_SIZE).map((v) => tile(DEFAULT_PATTERN_SPACING, v));
    // A step is a ratio: a size stop draws the tile the same share larger
    // anywhere on the track, so a frame's step is held to half the smallest
    // stop's share.
    const maxRatio = (xs) => Math.max(...xs.slice(1).map((x, i) => x / xs[i]));
    const stopRatio = (xs) => Math.min(...xs.slice(1).map((x, i) => x / xs[i]));
    const spacingStops = PATTERN_SPACINGS.map((sp) => patternTileRem(sp, DEFAULT_PATTERN_SIZE));
    const sizeStops = PATTERN_SIZES.map((z) => patternTileRem(DEFAULT_PATTERN_SPACING, z));
    ok('glide · the tile only grows as spacing or size rises, with no step bigger than half a stop',
        rising(bySpacing) && rising(bySize)
        && maxRatio(bySpacing) < Math.sqrt(stopRatio(spacingStops)) && maxRatio(bySize) < Math.sqrt(stopRatio(sizeStops)),
        `largest frame step x${maxRatio(bySpacing).toFixed(4)} (spacing), x${maxRatio(bySize).toFixed(4)} (size); a stop x${stopRatio(spacingStops).toFixed(4)}, x${stopRatio(sizeStops).toFixed(4)}`);
    const frameSvg = (...args) => decodeURIComponent(patternFrame(...args).image.slice('url("data:image/svg+xml,'.length, -2)).replace(/'/g, '"');
    const opacityOf = (strength) => Number(/<g fill="none"[^>]* opacity="([\d.]+)"/.exec(frameSvg('leaves', 'dark', '#bbf7d0', strength, DEFAULT_PATTERN_SPACING, DEFAULT_PATTERN_SIZE, DEFAULT_PATTERN_COLOUR, 16))?.[1]);
    const inks = sweep(MIN_PATTERN_STRENGTH, MAX_PATTERN_STRENGTH, 180).map(opacityOf);
    ok('glide · the ink deepens steadily with strength, between stops too',
        rising(inks) && new Set(inks).size > STRENGTHS.length && Math.max(...inks.slice(1).map((x, i) => x - inks[i])) <= 0.011,
        `${inks.length} frames, ${new Set(inks).size} opacities, from ${inks[0]} to ${inks.at(-1)}`);

    // Between two spacings the shapes slide: one glide step past a level every
    // mark is where the level drew it, moved apart in proportion to the side
    // that step draws, one step before the next level likewise from where that
    // one draws it, and only dots come or go (fading), never an icon. A glide
    // step is a fiftieth of a level (FRAMES_PER_SPACING_LEVEL). The shapes
    // themselves are compared, not the copies one tile over: a shape near an
    // edge takes a copy across it once the square has grown enough for its ink
    // to cross, which is the seam kept whole, not a shape moving.
    const STEP = 1 / 50;
    const own = (marks, side) => marks.filter(([x, y]) => x >= 0 && x < side && y >= 0 && y < side);
    const near = (a, b, k, side) => {
        const drawn = own(a, side * k), was = own(b, side);
        return drawn.length === was.length && drawn.every(([x, y], i) => Math.hypot(x - was[i][0] * k, y - was[i][1] * k) < 0.6);
    };
    const jumps = [];
    for (const id of ICON_PATTERNS) {
        for (let lo = MIN_PATTERN_SPACING; lo < MAX_PATTERN_SPACING; lo += PATTERN_SPACING_STEP) {
            const hi = lo + PATTERN_SPACING_STEP;
            const svgAt = (v) => frameSvg(id, 'dark', '#bbf7d0', DEFAULT_PATTERN_STRENGTH, v, DEFAULT_PATTERN_SIZE, DEFAULT_PATTERN_COLOUR, 16);
            const full = (svg) => marksOf(svg.replace(/<[^>]* opacity="0?\.\d+"\/>/g, ''));
            const startMarks = full(svgAt(lo + STEP)), endMarks = marksOf(svgAt(hi - STEP));
            const sideAt = (v) => SIDE(lo) + (v - lo) * (SIDE(hi) - SIDE(lo));
            if (!near(startMarks, marksOf(patternSvg(id, INK, 0.3, lo)), sideAt(lo + STEP) / SIDE(lo), SIDE(lo))) jumps.push(`${id} ${lo}→: leaves ${lo} with a jump`);
            if (!near(endMarks, marksOf(patternSvg(id, INK, 0.3, hi)), sideAt(hi - STEP) / SIDE(hi), SIDE(hi))) jumps.push(`${id} →${hi}: arrives at ${hi} with a jump`);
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

    // The sliders glide in levels, and at the largest size one level is a
    // quarter more drawing: the step onto the stop when the glide settles
    // moves a shape at the far edge of a wide window by under a pixel.
    const settleJump = 1920 * (sizePercent(MAX_PATTERN_SIZE) / sizePercent(MAX_PATTERN_SIZE - PATTERN_GLIDE_SETTLE) - 1);
    ok('glide · the last step onto a stop moves nothing by a pixel, and the page glides with that settle distance',
        typeof PATTERN_GLIDE_SETTLE === 'number' && PATTERN_GLIDE_SETTLE > 0 && settleJump < 1
        && /glideSettled\(next, aim\[k\], PATTERN_GLIDE_SETTLE\)/.test(STORE),
        `settle ${PATTERN_GLIDE_SETTLE} level moves the far edge ${settleJump.toFixed(2)} px; store wired: ${/glideSettled\(next, aim\[k\], PATTERN_GLIDE_SETTLE\)/.test(STORE)}`);
    // And as the page paints it: the frame one settle distance short of each
    // stop is the stop's picture, its tile under a pixel off across a 1920 px
    // window, so a coarser rounding of a frame's tile cannot hide in that step.
    const settleOff = [];
    for (const id of PATTERNS) {
        for (let stop = MIN_PATTERN_SIZE + 1; stop <= MAX_PATTERN_SIZE; stop++) {
            const before = patternFrame(id, 'dark', '#bbf7d0', DEFAULT_PATTERN_STRENGTH, DEFAULT_PATTERN_SPACING, stop - PATTERN_GLIDE_SETTLE, DEFAULT_PATTERN_COLOUR, 16);
            const at = patternFrame(id, 'dark', '#bbf7d0', DEFAULT_PATTERN_STRENGTH, DEFAULT_PATTERN_SPACING, stop, DEFAULT_PATTERN_COLOUR, 16);
            const px = 1920 * Math.abs(at.tileRem / before.tileRem - 1);
            if (before.image !== at.image || !(px < 1)) settleOff.push(`${id} size ${stop}: ${before.image !== at.image ? 'another picture, ' : ''}${px.toFixed(2)} px`);
        }
        for (let stop = MIN_PATTERN_SPACING + 1; stop <= MAX_PATTERN_SPACING; stop++) {
            const before = patternFrame(id, 'dark', '#bbf7d0', DEFAULT_PATTERN_STRENGTH, stop - PATTERN_GLIDE_SETTLE, DEFAULT_PATTERN_SIZE, DEFAULT_PATTERN_COLOUR, 16);
            const at = patternFrame(id, 'dark', '#bbf7d0', DEFAULT_PATTERN_STRENGTH, stop, DEFAULT_PATTERN_SIZE, DEFAULT_PATTERN_COLOUR, 16);
            const px = 1920 * Math.abs(at.tileRem / before.tileRem - 1);
            if (before.image !== at.image || !(px < 1)) settleOff.push(`${id} spacing ${stop}: ${before.image !== at.image ? 'another picture, ' : ''}${px.toFixed(2)} px`);
        }
    }
    ok('glide · the painted frame one settle distance short of a stop is the stop\'s picture, its tile under a pixel off', settleOff.length === 0, settleOff.slice(0, 6).join('; '));
    // As the page paints it, in whole device pixels: every one-level glide, up
    // and down, at three refresh rates and four pixel ratios, is already on the
    // stop's tile and picture when it settles, so resting changes nothing.
    // Before `frameLevels`, Size 7 to 8 at 1x held 976 px for 117 ms, then 977.
    const landing = [];
    const glideId = PATTERNS[0];
    for (const hz of [60, 120, 144]) for (const dpr of [1, 1.25, 1.5, 2]) for (const axis of ['size', 'spacing']) {
        const [lo, hi] = axis === 'size' ? [MIN_PATTERN_SIZE, MAX_PATTERN_SIZE] : [MIN_PATTERN_SPACING, MAX_PATTERN_SPACING];
        const levels = (v) => (axis === 'size' ? [DEFAULT_PATTERN_SPACING, v] : [v, DEFAULT_PATTERN_SIZE]);
        for (let stop = lo; stop <= hi; stop++) for (const from of [stop - 1, stop + 1]) {
            if (from < lo || from > hi) continue;
            const [aimSpacing, aimSize] = levels(stop);
            const painted = (v) => {
                const [spacing, size] = levels(v);
                const lv = frameLevels(spacing, size, aimSpacing, aimSize, 16, dpr);
                const f = patternFrame(glideId, 'dark', '#bbf7d0', DEFAULT_PATTERN_STRENGTH, lv.spacing, lv.size, DEFAULT_PATTERN_COLOUR, 16);
                return { tile: patternTileCss(f.tileRem, 16, dpr), image: f.image };
            };
            const rest = { tile: patternTileCss(patternTileRem(aimSpacing, aimSize), 16, dpr), image: pagePatternImage(glideId, 'dark', '#bbf7d0', DEFAULT_PATTERN_STRENGTH, aimSpacing, aimSize, DEFAULT_PATTERN_COLOUR, 16) };
            let gl = { value: from, velocity: 0 }, last = null;
            for (let i = 0; i < 400; i++) {
                const next = glideStep(gl, stop, 1 / hz);
                if (glideSettled(next, stop, PATTERN_GLIDE_SETTLE)) break;
                gl = next;
                last = painted(gl.value);
            }
            if (!last || last.tile !== rest.tile || last.image !== rest.image) {
                landing.push(`${axis} ${from}→${stop} ${hz} Hz ${dpr}x: ${last ? `${last.tile} → ${rest.tile}${last.image !== rest.image ? ', another picture' : ''}` : 'no frame'}`);
            }
        }
    }
    // Only a value that is itself near its target takes it: a drag aims between
    // stops (spacing 2 heading to 2.4 is not there, though both round to 2), and
    // a Size and a Spacing moving opposite ways can sit 0.75 px apart in the tile
    // while their drawings differ (each keeps its own value).
    const between = frameLevels(2, 3, 2.4, 3, 16, 1);
    const opposite = frameLevels(1.16995, 1.40976, 2, 1, 16, 1);
    if (between.spacing !== 2 || between.size !== 3) landing.push(`a drag between stops: spacing 2 → 2.4 drawn as ${JSON.stringify(between)}`);
    if (opposite.spacing !== 1.16995 || opposite.size !== 1.40976) landing.push(`Size and Spacing moving opposite ways: drawn as ${JSON.stringify(opposite)}`);
    ok('glide · as painted in device pixels, every glide is on the stop\'s tile and picture before it settles, up and down',
        landing.length === 0 && /frameLevels\(shown\.spacing\.value, shown\.size\.value, aim\.spacing, aim\.size, rootPx, window\.devicePixelRatio\)/.test(STORE)
        && /patternFrame\(id, lastPaint\.theme, lastPaint\.tint, shown\.strength\.value, lv\.spacing, lv\.size,/.test(STORE),
        landing.length ? landing.slice(0, 6).join('; ') : 'paintPatternFrame does not draw through frameLevels');

    // The design editor's turn and pinch, worked out apart from the component.
    const gestureMod = await import(pathToFileURL(join(root, 'src/utils/designGesture.ts')).href).catch((e) => ({ failed: String(e) }));
    const { turnFromGrab, angleAround, inPinch, resizeCursor, CORNER_ANGLES } = gestureMod;
    const gestureBad = [];
    if (typeof turnFromGrab !== 'function' || typeof angleAround !== 'function' || typeof inPinch !== 'function' || typeof resizeCursor !== 'function' || !CORNER_ANGLES) gestureBad.push(`module: ${gestureMod.failed ?? 'missing exports'}`);
    else {
        // Each corner's resize arrows lie along the line it is pulled on: an
        // upright shape's top-left and bottom-right are ↖↘, its top-right and
        // bottom-left ↗↙ (all four once read ↖↘), and they turn with it.
        const at = (turn) => ['topStart', 'topEnd', 'bottomEnd', 'bottomStart'].map((c) => resizeCursor(CORNER_ANGLES[c] + turn)).join(' ');
        const corners = { 0: at(0), 45: at(45), 90: at(90), 30: at(30), '-170': at(-170) };
        if (corners[0] !== 'nwse-resize nesw-resize nwse-resize nesw-resize') gestureBad.push(`upright corners: ${corners[0]}`);
        if (corners[45] !== 'ns-resize ew-resize ns-resize ew-resize') gestureBad.push(`an eighth-turn: ${corners[45]}`);
        if (corners[90] !== 'nesw-resize nwse-resize nesw-resize nwse-resize') gestureBad.push(`a quarter-turn: ${corners[90]}`);
        // 30° on, the top-left corner points nearly straight up.
        if (corners[30] !== 'ns-resize ew-resize ns-resize ew-resize') gestureBad.push(`30°: ${corners[30]}`);
        if (corners['-170'] !== 'nwse-resize nesw-resize nwse-resize nesw-resize') gestureBad.push(`-170°: ${corners['-170']}`);
        // The handle below an upright shape (near the board's top edge): the
        // pointer starts straight below the centre, and a 10° move turns it 10°.
        if (turnFromGrab(0, angleAround({ x: 50, y: 50 }, { x: 50, y: 90 }), 100, false) !== 10) gestureBad.push('handle below: a small move does not give a small turn');
        // Grabbed by its side: no jump before the pointer moves.
        if (turnFromGrab(30, -80, -80, false) !== 30) gestureBad.push('grabbed off its axis: the shape jumps');
        // Across the angle's seam on the left: 20° on, not a spin.
        if (turnFromGrab(0, 170, -170, false) !== 20) gestureBad.push(`across the seam: ${turnFromGrab(0, 170, -170, false)}`);
        // Its magnets: 45° within 5°, Shift in 15° steps.
        if (turnFromGrab(40, 0, 3, false) !== 45 || turnFromGrab(0, -90, -68, true) !== 15) gestureBad.push('magnets');
        // A pointer that has not gone round (the handle pulled straight out, a
        // pinch that only spreads) leaves a 43° shape at 43°, Shift or not.
        if (turnFromGrab(43, -90, -90, false) !== 43 || turnFromGrab(43, -90, -90, true) !== 43 || turnFromGrab(43, 179, -181, false) !== 43) gestureBad.push(`an unturned pointer turns the shape: ${turnFromGrab(43, -90, -90, false)}`);
        // A third finger on the board is not one of the pinch's two.
        if (inPinch([1, 2], 3) || !inPinch([1, 2], 2) || !inPinch([1, 2], 1)) gestureBad.push('a third finger is taken for one of the pinch\'s');
    }
    ok('editor · a turn starts from where the handle was grabbed, keeps its magnets for a turn only, and only the pinch\'s own two fingers move or end it', gestureBad.length === 0, gestureBad.join('; '));

    // Wired in: the editor turns and pinches with them; deleting a shape,
    // undo, redo and a design put back by the store end the gesture in hand,
    // so it never goes on to move the shape that took that place in the list;
    // a write the store put back stays one Redo away; the design's write
    // outlives a page that closes before it lands.
    const EDITOR = read('src/components/settings/BackgroundEditor.tsx');
    const API = read('src/api.ts');
    const body = (src, start) => { const i = src.indexOf(start); return i < 0 ? '' : src.slice(i, src.indexOf('\n    };', i) + 7); };
    const effectBody = /useEffect\(\(\) => \{\s*const row = storedCustomDesign\(saved\);[\s\S]*?\}, \[saved\]\);/.exec(EDITOR)?.[0] ?? '';
    const wiring = {
        turn: /turnFromGrab\(g\.start\.turn, g\.a0, angleAround\(/.test(EDITOR) && /kind: 'turn', pointer: e\.pointerId, i: selected, start: mark, a0: angleAround\(/.test(EDITOR),
        // Both on a move (a third finger moves nothing) and on a lift.
        pinch: (EDITOR.match(/inPinch\(g\.ids, e\.pointerId\)/g) ?? []).length === 2 && /pointers\.current\.get\(g\.ids\[0\]\)/.test(EDITOR)
            && /if \(g\.kind === 'pinch'\) \{\s*if \(!inPinch\(g\.ids, e\.pointerId\)\) return;/.test(EDITOR)
            && /turnFromGrab\(g\.start\.turn, g\.a0, Math\.atan2\(/.test(EDITOR),
        // A write put back ends the undo run it cut short.
        putBackStep: /last\.current = \{ key: '', at: 0 \};/.test(effectBody),
        // Done waits for every write still out (a refusal is put back only when
        // the last one answers) and stays open on one that was put back.
        // A change made while Done waits is written and waited for too.
        doneWaits: /const close = async \(\) => \{[\s\S]*?for \(;;\) \{\s*flush\(\);\s*const mine = sent\.current, count = started\.current;\s*await writes\.current;\s*if \(pending\.current \|\| started\.current !== count\) continue;\s*if \(storedCustomDesign\(useStore\.getState\(\)\.patternCustom\) !== mine\) return;\s*break;\s*\}[\s\S]*?onClose\(\);/.test(EDITOR)
            && /started\.current\+\+;\s*writes\.current = Promise\.allSettled\(\[writes\.current, setPatternCustom\(pending\.current\)\]\);/.test(EDITOR)
            && !/= setPatternCustom\(/.test(EDITOR.replace(/Promise\.allSettled\(\[writes\.current, setPatternCustom\(/g, '')),
        // A dot's Reset goes back to a dot's own starting size.
        dotReset: /fallback=\{sizeLevel\(mark\.shape === 'dot' \? NEW_DOT_SIZE : NEW_SIZE\)\}/.test(EDITOR)
            && /size: shape === 'dot' \? NEW_DOT_SIZE : nextStyle\.current\.size/.test(EDITOR),
        // The stage clips what the board draws and takes its presses, so a
        // large shape's frame or square never lies over the panel and takes
        // the shape list's presses (it once did); shapes are picked by their
        // drawn line first, the squares only Tab's; each corner's cursor is
        // its own, turned with the shape, and a drag holds its cursor.
        clip: /ref=\{stageRef\}\s*className=\{cx\('[^']*\boverflow-hidden\b[^']*'/.test(EDITOR) && /onPointerDown=\{onPointerDown\}/.test(EDITOR.slice(EDITOR.indexOf('ref={stageRef}')))
            && !/data-board=""[\s\S]{0,600}onPointerDown=/.test(EDITOR),
        pick: /document\.elementsFromPoint\(/.test(body(EDITOR, 'const pick = ')) && /const i = pick\(p, e, /.test(EDITOR)
            && /className="pointer-events-none absolute rounded-md outline-none/.test(EDITOR),
        cursors: /style=\{\{ cursor: cornerCursor\(corner\) \}\}/.test(EDITOR) && !/cursor-nwse-resize/.test(EDITOR) && /\[&_\*\]:!\[cursor:inherit\]/.test(EDITOR),
        // A copy whose centre would leave the page on any side (a shape may sit
        // past the near edge too) goes where a new shape goes, the free spot
        // farthest from every shape: never piled up off
        // the page where no press picks it, nor on an earlier paste (a wrap
        // round the page cycled onto earlier spots); an Alt-drag at the
        // cap moves and says so; the focus goes with the copy just chosen,
        // so a window coming back does not choose the first shape again; a
        // paste or Duplicate mid-drag ends the drag, which would move the
        // first shape while the copy is the one chosen.
        copies: /if \(x < 0 \|\| x > 1 \|\| y < 0 \|\| y > 1\) \(\{ x, y \} = freeSpot\(designRef\.current\.marks, page, marginPage\)\)/.test(body(EDITOR, 'const addCopy = ')) && !/Math\.floor\(/.test(body(EDITOR, 'const addCopy = '))
            && /dropGesture\(\)/.test(body(EDITOR, 'const addCopy = '))
            && /const copies = e\.altKey && e\.pointerType !== 'touch' && designRef\.current\.marks\.length < MAX_CUSTOM_MARKS;/.test(EDITOR)
            && /copy: copies,/.test(EDITOR) && /setHeld\(copies \? 'copy' : 'grabbing'\)/.test(EDITOR)
            && /\[data-mark="\$\{selected\}"\][^\n]*\.focus\(/.test(EDITOR),
        remove: /dropGesture\(\)/.test(body(EDITOR, 'const remove = ')),
        travel: /dropGesture\(\)/.test(body(EDITOR, 'const travel = ')),
        putBack: /dropGesture\(\)/.test(effectBody) && /future\.current\.push\(designRef\.current\)/.test(effectBody),
        keepalive: /setSetting: \(key: ClientSettingKey, value: string, keepalive = false\) =>[^\n]*keepalive \}\)/.test(API)
            && /await api\.setSetting\(key, stored, keepalive\)/.test(STORE)
            && /setPatternCustom: async[\s\S]{0,1200}?saveSetting\([^;]*?, true\);/.test(STORE),
    };
    ok('editor · gestures, a put-back write, Done, a dot\'s Reset and a closing page are wired as the gates above expect', Object.values(wiring).every(Boolean), JSON.stringify(wiring));

    // The three reset labels lost their percent sign; in a language that puts
    // spaces between words, the value still stands apart (Turkish once read
    // "Desen boyutunu5 değerine sıfırla"). Japanese, Chinese and Thai write
    // without spaces between words.
    const resetKeys = ['Reset pattern size to {{value}}', 'Reset pattern spacing to {{value}}', 'Reset pattern strength to {{value}}'];
    const glued = [];
    for (const file of readdirSync(join(root, 'src/locales')).filter((f) => f.endsWith('.json') && !['ja.json', 'zh.json', 'th.json'].includes(f))) {
        const strings = JSON.parse(read(`src/locales/${file}`));
        for (const key of resetKeys) {
            const text = strings[key];
            if (typeof text !== 'string' || !text.includes('{{value}}')) glued.push(`${file}: "${key}" missing or without its value`);
            else if (/[\p{L}\p{N}]\{\{value\}\}/u.test(text)) glued.push(`${file}: "${text}"`);
        }
    }
    ok('locales · the pattern reset labels name their value with a space before it, where the language spaces words', glued.length === 0, glued.slice(0, 6).join('; '));

    // Wired in: the three sliders glide, the setters glide and save only a new stop.
    const PB = read('src/components/settings/PageBackground.tsx');
    const CONTROLS = read('src/components/settings/patternControls.tsx');
    const sliderLine = /function SliderLine[\s\S]*?<Slider([\s\S]*?)\/>/.exec(CONTROLS)?.[1] ?? '';
    // The three on the Settings row glide (SliderLine's default); the editor's
    // own Size and Turn move one shape, not the page, and turn it off there.
    const rowSliders = [...PB.matchAll(/<SliderLine\b([\s\S]*?)\/>/g)].map((m) => m[1]);
    ok('glide · the Strength, Size and Spacing sliders glide',
        /glide = true\b/.test(CONTROLS) && /glide=\{glide\}/.test(sliderLine) && rowSliders.length === 3 && rowSliders.every((p) => !/glide=\{false\}/.test(p)),
        'SliderLine no longer passes glide to its Slider, or a Settings slider turned it off');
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
