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
//      its tile, and nearly all the shapes it asked for found room.
//   4. IT STAYS SMALL AND WELL-FORMED. A tile's data URL is a few kilobytes,
//      and it decodes back to the SVG it was made from.
//   5. TEXT STAYS READABLE. Muted text in the reading column, over the
//      strongest stroke the veil lets through, clears AA wherever the plain
//      page did, in every shipped tint in both modes.
//   6. THE PIECES AGREE. The setting's validator takes exactly the patterns the
//      app has; the stylesheet's tile size and veil match the module; every
//      scrolling canvas names the half width of the column it holds; the
//      pattern is gone under "more contrast", forced colours and print; the
//      boot script replays it before the first paint.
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
            'MIN_PATTERN_STRENGTH', 'MAX_PATTERN_STRENGTH', 'DEFAULT_PATTERN_STRENGTH', 'clampPatternStrength', 'narrowVeil', 'NARROW_VEIL_FLOOR'],
        plugins: [stubPlugin],
    });
} finally {
    try { rmSync(scratch, { recursive: true, force: true }); } catch { }
}
if (!mod) process.exit(0);
const { PAGE_PATTERN_IDS, PAGE_PATTERNS, TILE, LANE_VEIL, layoutPattern, computeLayout, patternSvg, patternInk, svgDataUrl, pagePatternImage,
    MIN_PATTERN_STRENGTH, MAX_PATTERN_STRENGTH, DEFAULT_PATTERN_STRENGTH, clampPatternStrength, narrowVeil, NARROW_VEIL_FLOOR } = mod;
const { themeRamp } = await import(pathToFileURL(join(root, 'src/utils/themeRamp.ts')).href);

const PATTERNS = PAGE_PATTERN_IDS.filter((id) => id !== 'none');
const ICON_PATTERNS = PATTERNS.filter((id) => PAGE_PATTERNS[id].kind === 'icons');

// ---------------------------------------------------------------------------
// Geometry, defined here from what is drawn, not from the layout's margins.
// ---------------------------------------------------------------------------
/** How far a placed shape's ink reaches from its centre: a dot's radius, or
 *  half the diagonal of a 24-unit icon box at its drawn size (any rotation fits
 *  inside it) plus half the 1.6-unit stroke, scaled. */
const extent = (p) => (p.shape === 'dot' ? p.size / 2 : (p.size / 24) * (12 * Math.SQRT2 + 0.8));
const wrapped = (a, b) => {
    const dx = Math.abs(a.x - b.x), dy = Math.abs(a.y - b.y);
    return Math.hypot(Math.min(dx, TILE - dx), Math.min(dy, TILE - dy));
};
/** Distance from a point to the tile square, 0 inside it. */
const toSquare = (x, y) => Math.hypot(Math.max(0 - x, 0, x - TILE), Math.max(0 - y, 0, y - TILE));

/** Every mark the SVG draws, as its centre. */
function marksOf(svg) {
    const out = [];
    for (const m of svg.matchAll(/<use [^>]*transform="translate\(([-\d.]+) ([-\d.]+)\)/g)) out.push([+m[1], +m[2]]);
    for (const m of svg.matchAll(/<circle cx="([-\d.]+)" cy="([-\d.]+)"/g)) out.push([+m[1], +m[2]]);
    return out;
}

/** The copies a seamless tile must draw and this one does not: every copy of a
 *  shape, one tile over in any direction, whose ink reaches into the square. */
function missingCopies(placed, marks) {
    const missing = [];
    for (const p of placed) {
        for (const dx of [-TILE, 0, TILE]) {
            for (const dy of [-TILE, 0, TILE]) {
                const x = p.x + dx, y = p.y + dy;
                if (toSquare(x, y) >= extent(p)) continue;
                if (!marks.some(([mx, my]) => Math.abs(mx - x) < 0.02 && Math.abs(my - y) < 0.02)) missing.push({ shape: p.shape, x, y });
            }
        }
    }
    return missing;
}

/** The radius of the largest empty circle on the wrapped tile, sampled. */
function largestHole(placed) {
    const N = 96;
    let worst = 0;
    for (let i = 0; i < N; i++) {
        for (let j = 0; j < N; j++) {
            const pt = { x: (i + 0.5) * TILE / N, y: (j + 0.5) * TILE / N };
            let near = Infinity;
            for (const p of placed) near = Math.min(near, wrapped(pt, p) - extent(p));
            worst = Math.max(worst, near);
        }
    }
    return worst;
}

// ---------------------------------------------------------------------------
// 1–3. Seams, spacing, and what each tile holds.
// ---------------------------------------------------------------------------
const INK = '#123456';
// A hole wider than this (tile units, px at 100% interface size) shows as a
// gap repeating down the page.
const MAX_HOLE = 30;

for (const id of ICON_PATTERNS) {
    const spec = PAGE_PATTERNS[id];
    const placed = layoutPattern(id);
    const svg = patternSvg(id, INK, 0.3);
    const missing = missingCopies(placed, marksOf(svg));
    ok(`${id} · the tile has no seam`, missing.length === 0,
        `${missing.length} copies across an edge not drawn, first: ${JSON.stringify(missing[0])}`);

    let touching = null;
    for (let a = 0; a < placed.length && !touching; a++) {
        for (let b = a + 1; b < placed.length; b++) {
            const gap = wrapped(placed[a], placed[b]) - extent(placed[a]) - extent(placed[b]);
            if (gap < 2) { touching = `${placed[a].shape} and ${placed[b].shape}, ${gap.toFixed(1)} units apart`; break; }
        }
    }
    ok(`${id} · no two shapes touch`, !touching, touching);

    const hole = largestHole(placed);
    ok(`${id} · no hole wider than ${MAX_HOLE} units`, hole <= MAX_HOLE, `a spot ${hole.toFixed(1)} units from every shape`);

    const icons = placed.filter((p) => p.shape !== 'dot');
    ok(`${id} · nearly every shape asked for found room`, icons.length >= Math.ceil(spec.count * 0.85),
        `${icons.length} of ${spec.count}`);
    const absent = [...new Set(spec.shapes)].filter((s) => !icons.some((p) => p.shape === s));
    ok(`${id} · every shape it lists is in the tile`, absent.length === 0, `missing: ${absent.join(', ')}`);
    ok(`${id} · every shape lies on the square`, placed.every((p) => p.x >= 0 && p.x < TILE && p.y >= 0 && p.y < TILE),
        'a shape centred outside [0, TILE)');
    // Worked out twice from scratch, not read twice from the module's memo.
    ok(`${id} · the layout is the same every time`, JSON.stringify(computeLayout(id)) === JSON.stringify(computeLayout(id))
        && JSON.stringify(placed) === JSON.stringify(computeLayout(id)),
        'two runs gave two layouts');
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
{
    const marks = marksOf(patternSvg('dots', INK, 0.3));
    const step = TILE / 10;
    ok('dots · 100 dots on a half-drop grid inside the tile', marks.length === 100
        && marks.every(([x, y]) => x > 0 && x < TILE && y > 0 && y < TILE)
        && marks.every(([x, y]) => Math.abs(((y / step - 0.5) % 1)) < 1e-6),
        `${marks.length} dots`);
    // The grid repeats with the tile: the row below the last one, moved half a
    // step, is the first row.
    const rows = [...new Set(marks.map(([, y]) => y))].length;
    ok('dots · an even number of rows, so the half drop meets itself', rows % 2 === 0, `${rows} rows`);
}

// ---------------------------------------------------------------------------
// 4. Small and well-formed.
// ---------------------------------------------------------------------------
const MAX_URL = 12_000;
for (const id of PATTERNS) {
    for (const mode of ['light', 'dark']) {
        const image = pagePatternImage(id, mode, '#bbf7d0', MAX_PATTERN_STRENGTH);
        ok(`${id} · ${mode} · the tile is under ${MAX_URL / 1000} KB`, image.length <= MAX_URL, `${image.length} characters`);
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

// Strength is a whole step inside the range, whatever is stored.
ok('strength · out-of-range and junk values land inside the range',
    clampPatternStrength(0) === MIN_PATTERN_STRENGTH && clampPatternStrength(999) === MAX_PATTERN_STRENGTH
    && clampPatternStrength('abc') === DEFAULT_PATTERN_STRENGTH && clampPatternStrength(52) === 50 && clampPatternStrength('70') === 70,
    'clampPatternStrength()');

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
        for (let s = MIN_PATTERN_STRENGTH; s <= MAX_PATTERN_STRENGTH; s += 10) {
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

const CSS = read('src/index.css');
const rem = TILE / 16;
ok('css · the tile is drawn at TILE / 16 rem', new RegExp(`background-size:[^;]*,\\s*${rem}rem ${rem}rem;`).test(CSS),
    `no "background-size: ..., ${rem}rem ${rem}rem" in .page-canvas`);
const veils = [...CSS.matchAll(/--page-veil:\s*rgb\(var\(--c-slate-(\d+)\)\s*\/\s*([\d.]+)\)/g)];
const veilOf = (rung) => Number(veils.find((m) => m[1] === rung)?.[2]);
ok('css · the veil is the page colour at LANE_VEIL, per mode',
    veils.length === 2 && veilOf('100') === LANE_VEIL.light && veilOf('900') === LANE_VEIL.dark,
    `${veils.map((m) => `slate-${m[1]} / ${m[2]}`).join(', ') || 'no --page-veil'} against light ${LANE_VEIL.light}, dark ${LANE_VEIL.dark}`);
// Each place the pattern must be gone has its own rule whose OWN body clears
// the image: the body is read up to its closing brace, never on into the next.
const clears = (body) => /background-image:\s*none/.test(body ?? '');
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
// Exactly one veil per canvas: the column's where the canvas has room beside
// it, the even one where it has none, switched on the same width both ways.
const sizeValue = (/background-size:([^;]*);/.exec(canvasBody)?.[1] ?? '').replace(/\s+/g, ' ').trim();
const [, wideAt, narrowAt] = /^clamp\(0px, \(100% - (.+?)\) \* 1000, 100%\) 100%, clamp\(0px, \((.+?) - 100%\) \* 1000, 100%\) 100%, /
    .exec(sizeValue) ?? [];
ok('css · the column veil and the even veil switch at the same width, one or the other',
    wideAt != null && narrowAt != null && /var\(--lane, /.test(wideAt) && wideAt.replace(/ - /g, ' + ') === narrowAt,
    `column veil above ${wideAt ?? '?'}, even veil below ${narrowAt ?? '?'}`);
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
    return { image: props.get('--page-pattern'), id: attrs.get('data-page-pattern'), veil: props.get('--page-veil-narrow') };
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
ok('boot · the store caches the pattern under the names the boot script reads',
    /patchThemeCache\(\{\s*pagePattern: image,\s*otherPagePattern: [^\n]+\s*pageVeilNarrow: veil,\s*otherPageVeilNarrow: [^\n]*narrowVeil\(other, [^\n]+\s*pagePatternId: id,/.test(STORE),
    'store.ts applyPagePatternToDom no longer writes pagePattern / otherPagePattern / pageVeilNarrow / otherPageVeilNarrow / pagePatternId');

const shapes = spawnSync(process.execPath, [join(root, 'tools/pattern-shapes.mjs'), '--check'], { encoding: 'utf8' });
ok('shapes · the copied icon outlines match the installed icon set', shapes.status === 0, (shapes.stdout + shapes.stderr).trim());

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
