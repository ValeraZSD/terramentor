// The app's mark, as a function of the three things the learner can choose.
//
// ONE copy of the geometry, drawn by `tools/brand.mjs`, `server/appIcon.js` and
// `src/utils/appIcon.ts` (the Settings preview and the favicon). The small UI
// cut `src/components/BrandMark.tsx` is the `currentColor` copy; its hollow
// pages cull the globe through the same `CULL_BOX`/`pageHoles` the real mark
// clips with.
//
// It lives under `server/` because the Docker image ships only `server`, `dist`
// and `public`. It has no dependencies and touches no DOM or filesystem, so the
// client imports it too.
//
// The artwork is an open book inside a wireframe globe: vector, in its own
// coordinates, placed into a 64-unit viewBox.
//
// THE BOOK OCCLUDES THE GLOBE by geometry, not paint: the globe and its grid are
// clipped to everything outside the two pages (`markArt`). A page fill would
// occlude only where there is a tile, and `paper: 'none'` has none.

/** The default tile: black, the palette's own "Ink" chip. */
export const DEFAULT_BACKGROUND = '#000000';
/** Ink on a dark tile — white, so the default is black and white. */
export const INK_LIGHT = '#ffffff';
/** Ink on a light tile — near-black. */
export const INK_DARK = '#0b1220';

/**
 * Which cut of the mark.
 *
 *   full     the globe's grid kept
 *   simple no grid, heavier line: what the full cut has to become at 16px anyway
 *   (see `gridFloor` below)
 *
 * Anything stored that names another cut falls back to the default.
 */
export const ICON_STYLES = ['full', 'simple'];
export const DEFAULT_STYLE = 'full';

/**
 * How round the tile is, as a percentage of its width: 0 is a square, 50 a
 * circle.
 */
export const MIN_RADIUS = 0;
export const MAX_RADIUS = 50;
export const DEFAULT_RADIUS = 23;

/** Settings keys, named once so the three readers cannot disagree. */
export const ICON_SETTING_KEYS = {
    style: 'app_icon_style',
    background: 'app_icon_bg',
    radius: 'app_icon_radius',
};

// The source drawing, in its own units. Its UNSTROKED bounds are x 5..368.02 and
// y 8.09..371.11, exactly 363.02 square; everything below scales from that.
export const ART = {
    x0: 5, y0: 8.09, span: 363.02,
    globe: '<circle cx="186.51" cy="189.6" r="181.51"/>',
    grid: '<ellipse cx="186.51" cy="189.6" rx="90.76" ry="181.51"/>'
        + '<line x1="334.58" y1="86.59" x2="38.44" y2="86.59"/>'
        + '<line x1="335.38" y1="292.61" x2="38.72" y2="294.33"/>'
        + '<line x1="368.02" y1="189.6" x2="5" y2="189.6"/>',
    pages: '<polygon points="368.02 8.09 186.51 98.85 186.51 280.36 368.02 189.6 368.02 8.09"/>'
        + '<polygon points="5 8.09 186.51 98.85 186.51 280.36 5 189.6 5 8.09"/>',
    spine: '<line x1="186.51" y1="8.09" x2="186.51" y2="371.11"/>',
};

/** @param {number} n */
const f = (n) => (Math.round(n * 1000) / 1000).toString();

/**
 * The clip's id is derived from the parameters, not random: two marks on one
 * page must not share an id, and identical marks must produce byte-identical
 * output (a gate compares a shipped PNG against a fresh render).
 *
 * `<clipPath>`, NOT `<mask>`: in `@napi-rs/canvas` a masked group renders as
 * NOTHING AT ALL, while `clip-rule="evenodd"` holes are honoured.
 * @param {unknown[]} parts
 */
const cullId = (parts) => {
    let h = 0x811c9dc5;
    for (const ch of parts.join('|')) {
        h ^= ch.charCodeAt(0);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return `tm-cull-${h.toString(36)}`;
};

/**
 * HOW THE BOOK SITS ON THE PLANET.
 *
 * THE MARK IS ONE DRAWING. At the export's own placement the book spans the
 * globe's full width: the crown rises in the V between the page tops, the
 * gridded hemisphere hangs below, and the pages cut the middle band out of the
 * globe. A smaller book loses the crown and reads as a badge.
 *
 * The parameters remain because the culling holes and the spine are derived from
 * the placed pages.
 */
export const BOOK = { scale: 1, cy: 144.225 };

const PAGE_POINTS = {
    right: [[368.02, 8.09], [186.51, 98.85], [186.51, 280.36], [368.02, 189.6]],
    left: [[5, 8.09], [186.51, 98.85], [186.51, 280.36], [5, 189.6]],
};
const BOOK_CX = 186.51;
const BOOK_CY = (8.09 + 280.36) / 2;

/**
 * One point of the exported book, placed where the mark actually wants it.
 * @param {number[]} point
 */
const place = ([x, y]) => [
    BOOK_CX + (x - BOOK_CX) * BOOK.scale,
    BOOK.cy + (y - BOOK_CY) * BOOK.scale,
];

/** @param {keyof typeof PAGE_POINTS} key */
const placedPage = (key) => PAGE_POINTS[key].map(place);
/** @param {number[][]} pts */
const pointsAttr = (pts) => pts.map(([x, y]) => `${f(x)} ${f(y)}`).join(' ');
/** @param {number[][]} pts */
const pathOf = (pts) => `M${pts.map(([x, y]) => `${f(x)} ${f(y)}`).join(' L')} Z`;

/** The pages as drawn, and the same two shapes as holes punched in a clip. */
const bookPages = () => `<polygon points="${pointsAttr(placedPage('right'))}"/>`
    + `<polygon points="${pointsAttr(placedPage('left'))}"/>`;
/** The two page polygons as holes punched in a clip — shared with BrandMark,
 * whose UI cut strokes the mark hollow and must cull the globe behind the
 * pages exactly where the real mark does. */
export const pageHoles = () => `${pathOf(placedPage('right'))} ${pathOf(placedPage('left'))}`;

/** The clip's outer box, drawn well outside the artwork's own bounds so that
 * the clip never touches the globe's edge — only the holes may cut anything. */
export const CULL_BOX = 'M-400 -400 H800 V800 H-400 Z';

/** The spine is the mark's full-height axis: crown top to globe bottom, as in
 * the real logo — through the pages it is the book's spine, above and below it
 * it is the planet's axis, and the two readings are one line. */
const bookSpine = () => {
    const [, top] = place([BOOK_CX, 8.09]);
    const [, bottom] = place([BOOK_CX, 371.11]);
    return `<line fill="none" x1="${f(BOOK_CX)}" y1="${f(top)}" x2="${f(BOOK_CX)}" y2="${f(bottom)}"/>`;
};

export function markArt({ d = 46, stroke = 2.2, paper = '#ffffff', ink = '#000000', grid = true } = {}) {
    const s = d / ART.span;
    const tx = 32 - (ART.x0 + ART.span / 2) * s;
    const ty = 32 - (ART.y0 + ART.span / 2) * s;
    const w = stroke / s;
    const id = cullId([d, stroke, paper, ink, grid]);
    const clip = `<clipPath id="${id}">`
        + `<path clip-rule="evenodd" d="${CULL_BOX} ${pageHoles()}"/>`
        + '</clipPath>';
    return `<g transform="translate(${f(tx)} ${f(ty)}) scale(${f(s)})"`
        + ` fill="${paper}" stroke="${ink}" stroke-width="${f(w)}"`
        + ` stroke-linejoin="round" stroke-linecap="round">`
        + clip
        + `<g clip-path="url(#${id})">`
        + ART.globe
        + (grid ? `<g fill="none">${ART.grid}</g>` : '')
        + '</g>'
        + bookPages()
        + bookSpine()
        + '</g>';
}

/** @param {string} body */
export const svgDoc = (body, size = 64, title = 'Terramentor') =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${size}" height="${size}"`
    + ` role="img" aria-label="${title}">${body}</svg>`;

/**
 * `#abc` and `#AABBCC` are one colour; anything else is not a colour at all.
 * @param {unknown} input
 */
export function normalizeHex(input) {
    if (typeof input !== 'string') return null;
    const s = input.trim().toLowerCase();
    let m = /^#([0-9a-f]{3})$/.exec(s);
    if (m) return `#${m[1][0]}${m[1][0]}${m[1][1]}${m[1][1]}${m[1][2]}${m[1][2]}`;
    m = /^#([0-9a-f]{6})$/.exec(s);
    return m ? `#${m[1]}` : null;
}

/** @param {unknown} value */
export function clampRadius(value) {
    // `Number(null)` and `Number('')` are 0, not NaN, so an ABSENT row would read
    // as a square tile. An unset setting is the default; only something that reads
    // as a number is a number.
    if (value === null || value === undefined || value === '') return DEFAULT_RADIUS;
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return DEFAULT_RADIUS;
    return Math.max(MIN_RADIUS, Math.min(MAX_RADIUS, n));
}

/**
 * What a caller hands over as an icon: anything, each field read on its own.
 * @typedef {{ style?: unknown, background?: unknown, radius?: unknown } | null | undefined} RawIcon
 */

/**
 * Whatever is in the settings table, turned into something drawable.
 *
 * Every field falls back rather than throwing. The colour lands inside
 * `fill="…"`, so a hex pattern is the whole validation.
 * @param {RawIcon} raw
 */
export function normalizeAppIcon(raw) {
    const r = raw || {};
    return {
        style: ICON_STYLES.find((style) => style === r.style) ?? DEFAULT_STYLE,
        background: normalizeHex(r.background) || DEFAULT_BACKGROUND,
        radius: clampRadius(r.radius),
    };
}

/**
 * Read the three settings rows into one icon. `settings` is the kv dump.
 * @param {Record<string, unknown> | null | undefined} settings
 */
export function appIconFromSettings(settings) {
    const s = settings || {};
    return normalizeAppIcon({
        style: s[ICON_SETTING_KEYS.style],
        background: s[ICON_SETTING_KEYS.background],
        radius: s[ICON_SETTING_KEYS.radius],
    });
}

/**
 * WCAG relative luminance of a `#rrggbb`.
 * @param {unknown} hex
 */
export function luminance(hex) {
    const h = normalizeHex(hex) || '#000000';
    const ch = [1, 3, 5].map((i) => {
        const v = parseInt(h.slice(i, i + 2), 16) / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

/** @param {unknown} a @param {unknown} b */
export function contrastRatio(a, b) {
    const la = luminance(a), lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * The ink for a chosen background.
 *
 * Not a setting: its only correct answers are the two this function picks
 * between. Two near-extreme inks, so the worst case is a mid-grey tile;
 * `iconContrast` is what the UI warns on for a typed-in one.
 * @param {unknown} background
 */
export function inkFor(background) {
    const bg = normalizeHex(background) || DEFAULT_BACKGROUND;
    return contrastRatio(bg, INK_LIGHT) >= contrastRatio(bg, INK_DARK) ? INK_LIGHT : INK_DARK;
}

/**
 * How legible the mark is on that tile, so a caller can say so out loud.
 * @param {unknown} background
 */
export function iconContrast(background) {
    return contrastRatio(normalizeHex(background) || DEFAULT_BACKGROUND, inkFor(background));
}

/**
 * A short stable name for one icon, so a URL can be cached forever and still
 * change when any of the three choices does.
 *
 * FNV-1a over the normalised triple: a cache key, not a cryptographic hash. The
 * drawing is part of it: the URL is cached for a year, so a redraw under the same
 * choices must change the URL too. `markArt()` stands for the art data, the
 * book's placement and the rounding; the variants' geometry, the two inks and the
 * no-grid line weight are the other inputs.
 * @param {RawIcon} icon
 */
export function appIconHash(icon) {
    const { style, background, radius } = normalizeAppIcon(icon);
    const drawing = JSON.stringify([VARIANT_GEOMETRY, INK_LIGHT, INK_DARK, NO_GRID_STROKE]);
    const s = `${style}|${background}|${radius}|${markArt()}|${drawing}`;
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(36).padStart(7, '0');
}

/**
 * What each output actually is.
 *
 *   favicon full bleed, rounded, heavier line. A tab draws it at 16–32px, where a
 *   transparent margin costs a pixel off each side and ink blots. The chosen cut
 *   is kept from 20px up and dropped below it (`gridFloor`).
 *   tile       the `any` icon: a margin, because Windows and macOS want one.
 *   maskable full bleed and NEVER rounded: Android's mask does the corner, and
 *   iOS composites `apple-touch-icon` on an opaque background itself. Rounding
 *   here would round twice, unevenly.
 */
export const ICON_VARIANTS = ['favicon', 'tile', 'maskable'];

/** The line gets this much heavier when the grid is dropped. */
const NO_GRID_STROKE = 1.2;

/** @type {Record<string, { inset: number, d: number, stroke: number, gridFloor: number, rounded: boolean }>} */
const VARIANT_GEOMETRY = {
    favicon: { inset: 0, d: 44, stroke: 3.4, gridFloor: 20, rounded: true },
    tile: { inset: 3.5, d: 35, stroke: 2, gridFloor: 0, rounded: true },
    maskable: { inset: 0, d: 30, stroke: 1.8, gridFloor: 0, rounded: false },
};

/**
 * One icon, as an SVG document.
 *
 * `gridFloor` is the size BELOW which the grid is dropped whatever was chosen.
 * As a flag on the variant, the favicon would ignore the chosen cut and
 * "Detailed / Simple" would change nothing in the tab. The floor is a SIZE, so
 * only the 16px raster (`favicon-16.png`) gives the choice up; the tab's own SVG
 * is rasterised by the browser and follows it.
 * @param {RawIcon} icon
 */
export function appIconSvg(icon, variant = 'tile', size = 64) {
    const { style, background, radius } = normalizeAppIcon(icon);
    const geo = VARIANT_GEOMETRY[variant] || VARIANT_GEOMETRY.tile;
    const ink = inkFor(background);
    const width = 64 - 2 * geo.inset;
    const rx = geo.rounded ? (Math.min(MAX_RADIUS, radius) / 100) * width : 0;
    const grid = style === 'full' && size >= (geo.gridFloor || 0);
    // The cut that drops the grid carries the heavier line the grid's absence
    // asks for — thin lines with nothing between them read as a sketch.
    const stroke = geo.stroke * (grid ? 1 : NO_GRID_STROKE);
    const art = markArt({ d: geo.d, stroke, grid, paper: background, ink });
    const tile = `<rect x="${f(geo.inset)}" y="${f(geo.inset)}" width="${f(width)}" height="${f(width)}"`
        + ` rx="${f(rx)}" fill="${background}"/>`;
    return svgDoc(tile + art, size);
}

/**
 * The mark with no tile at all, stroked in one colour — for print, a patch, or
 * anywhere the surface behind it is not ours to paint. Not a choice the icon
 * settings expose; `brand.mjs` ships it as a file.
 */
export function markOnlySvg({ ink = '#000000', paper = 'none', grid = false, stroke = 3.4, size = 64 } = {}) {
    return svgDoc(markArt({ stroke, grid, paper, ink }), size);
}
