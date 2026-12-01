import { k } from '../i18n';
import { PATTERN_SHAPES, type PatternShape } from './pagePatternShapes';
import { themeRamp, type ThemeMode } from './themeRamp';

/**
 * PAGE PATTERNS: a drawing in the page colour, behind a screen's content.
 *
 * A wide window leaves the page colour bare on both sides of the reading
 * column. A pattern fills that space the way a messenger's chat wallpaper
 * does: one small square tile, repeated, drawn tone on tone in a deeper rung
 * of the page's own colour so a green page gets green leaves and a dark page
 * pale ones. It is off until the learner picks one (Settings → General →
 * Appearance → Background).
 *
 * WHAT A TILE IS. Outline icons from the set the whole interface uses
 * (`pagePatternShapes.ts`, copied from lucide), scattered over a square with
 * a seeded random layout, each turned and sized a little differently so the
 * repeat is hard to see. A shape that crosses an edge of the square is drawn
 * again across the opposite edge, so the tile meets its neighbours without a
 * seam; the layout measures distance on the wrapped square for the same
 * reason. The same id always gives the same tile.
 *
 * WHERE IT SHOWS. Only on an element with the `page-canvas` class
 * (`index.css`), as that element's own background. The background stays put
 * while the content scrolls over it (a scroller's background does not scroll
 * with its content), which costs no paint per frame; `background-attachment:
 * fixed` would repaint on every scroll and is ignored by iOS Safari. Each
 * canvas names its reading column's half width (`--lane`), and a veil in the
 * page colour lies over the pattern inside it, so lines of text sit on a page
 * that is almost plain while the margins carry the drawing. A canvas too
 * narrow for margins (a phone) gets one even veil over the whole page instead,
 * as light as keeps muted text readable over the drawing's darkest line
 * (`narrowVeil`), so the pattern still shows behind the cards and text.
 *
 * WHAT IT COSTS. One SVG of 4 to 8 KB per pattern, made in the page as
 * a data: URL (no file to fetch, nothing to cache wrongly); the browser draws
 * the tile once and repeats the bitmap. No animation, no blur.
 */

export const PAGE_PATTERN_IDS = ['none', 'leaves', 'forest', 'flowers', 'sea', 'night', 'school', 'animals', 'shapes', 'dots'] as const;
export type PagePatternId = typeof PAGE_PATTERN_IDS[number];

export const DEFAULT_PAGE_PATTERN: PagePatternId = 'none';
export const MIN_PATTERN_STRENGTH = 10;
export const MAX_PATTERN_STRENGTH = 100;
export const PATTERN_STRENGTH_STEP = 5;
export const DEFAULT_PATTERN_STRENGTH = 50;

/** The tile's side in its own units at Normal spacing. It is drawn at that many
 *  CSS pixels at 100% interface size and Medium size, and scales with the
 *  interface (the stylesheet sizes it in rem, `patternTileRem`), so a larger
 *  interface gets larger leaves, not more of them. */
export const TILE = 320;

/** How large the drawing is: the whole tile, shapes and the gaps between them,
 *  drawn at this share of Medium. Large stops at 1.4: Large and Wide on a
 *  three-times-density phone at 160% interface size is already a bitmap about
 *  2,700 px a side. */
export const PATTERN_SIZES = ['small', 'medium', 'large'] as const;
export type PatternSize = typeof PATTERN_SIZES[number];
export const DEFAULT_PATTERN_SIZE: PatternSize = 'medium';
export const PATTERN_SIZE_SCALE: Record<PatternSize, number> = { small: 0.75, medium: 1, large: 1.4 };

/** How close the shapes sit: the side of the square the same shapes are spread
 *  over, at the same drawn size. They are placed once on the Closer square and
 *  moved apart for the others (`computeLayout`), so every spacing draws the
 *  same shapes in the same arrangement and only the room between them changes.
 *  Closer stops at 288 units, where every pattern still places all its shapes. */
export const PATTERN_SPACINGS = ['close', 'normal', 'wide'] as const;
export type PatternSpacing = typeof PATTERN_SPACINGS[number];
export const DEFAULT_PATTERN_SPACING: PatternSpacing = 'normal';
export const PATTERN_SPACING_SIDE: Record<PatternSpacing, number> = { close: 288, normal: TILE, wide: 400 };

/** The tile's drawn side in rem, for a spacing and a size. */
export function patternTileRem(spacing: PatternSpacing, size: PatternSize): number {
    return Math.round(PATTERN_SPACING_SIDE[spacing] / 16 * PATTERN_SIZE_SCALE[size] * 100) / 100;
}

/** The stroke in an icon's own 24 units. The whole tile scales with Size, so a
 *  fixed stroke would thin to a blur at Small and thicken to a marker at Large;
 *  this keeps the drawn line near Medium's, inside the 1 to 2 the icon set is
 *  drawn for. */
export function patternStroke(size: PatternSize): number {
    return Math.round(Math.min(2, Math.max(1, 1.6 / PATTERN_SIZE_SCALE[size])) * 100) / 100;
}

interface IconPattern {
    kind: 'icons';
    /** The shapes it is drawn from, used in turn. */
    shapes: readonly PatternShape[];
    /** How many shapes one tile holds. */
    count: number;
    /** Drawn size of a shape in tile units: smallest and largest. */
    size: readonly [number, number];
    /** How far a shape may turn either way, in degrees. */
    turn: number;
    /** Small dots between the shapes, as a doodled wallpaper has. */
    dots: number;
}

interface DotPattern {
    kind: 'dots';
}

type PatternSpec = (IconPattern | DotPattern) & { label: string };

export const PAGE_PATTERNS: Record<Exclude<PagePatternId, 'none'>, PatternSpec> = {
    leaves: { kind: 'icons', label: k("Leaves"), shapes: ['leaf', 'sprout', 'leaf', 'leafy-green', 'leaf', 'sprout', 'shrub'], count: 24, size: [20, 34], turn: 70, dots: 18 },
    forest: { kind: 'icons', label: k("Forest"), shapes: ['tree-pine', 'tree-deciduous', 'bird', 'tree-pine', 'mountain', 'tree-deciduous', 'bird'], count: 24, size: [20, 34], turn: 10, dots: 16 },
    flowers: { kind: 'icons', label: k("Flowers"), shapes: ['flower', 'flower-2', 'rose', 'flower', 'sprout', 'flower-2', 'rose'], count: 21, size: [20, 32], turn: 30, dots: 18 },
    sea: { kind: 'icons', label: k("Sea"), shapes: ['fish', 'shell', 'waves', 'anchor', 'fish', 'sailboat', 'shell'], count: 21, size: [20, 32], turn: 15, dots: 20 },
    night: { kind: 'icons', label: k("Night sky"), shapes: ['moon', 'star', 'cloud', 'star', 'rocket', 'cloud', 'star', 'telescope', 'satellite'], count: 26, size: [16, 30], turn: 25, dots: 28 },
    school: { kind: 'icons', label: k("School"), shapes: ['book-open', 'pencil', 'lightbulb', 'graduation-cap', 'atom', 'globe', 'calculator', 'ruler', 'flask-conical', 'music', 'palette', 'puzzle', 'sigma', 'microscope', 'compass'], count: 26, size: [20, 30], turn: 22, dots: 12 },
    animals: { kind: 'icons', label: k("Animals"), shapes: ['cat', 'paw-print', 'dog', 'rabbit', 'bird', 'paw-print', 'cat'], count: 24, size: [20, 32], turn: 18, dots: 22 },
    shapes: { kind: 'icons', label: k("Shapes"), shapes: ['circle', 'triangle', 'square', 'hexagon', 'diamond', 'pentagon'], count: 30, size: [12, 24], turn: 45, dots: 26 },
    dots: { kind: 'dots', label: k("Dots") },
};

export function isPagePatternId(value: unknown): value is PagePatternId {
    return typeof value === 'string' && (PAGE_PATTERN_IDS as readonly string[]).includes(value);
}

/** A strength the setting may hold: a whole step inside the range, else the default. */
export function clampPatternStrength(value: unknown): number {
    const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
    if (!Number.isFinite(n)) return DEFAULT_PATTERN_STRENGTH;
    const stepped = Math.round(n / PATTERN_STRENGTH_STEP) * PATTERN_STRENGTH_STEP;
    return Math.min(MAX_PATTERN_STRENGTH, Math.max(MIN_PATTERN_STRENGTH, stepped));
}

/** A size the setting may hold, else the default. */
export function clampPatternSize(value: unknown): PatternSize {
    return (PATTERN_SIZES as readonly unknown[]).includes(value) ? value as PatternSize : DEFAULT_PATTERN_SIZE;
}

/** A spacing the setting may hold, else the default. */
export function clampPatternSpacing(value: unknown): PatternSpacing {
    return (PATTERN_SPACINGS as readonly unknown[]).includes(value) ? value as PatternSpacing : DEFAULT_PATTERN_SPACING;
}

// ---- The layout ---------------------------------------------------------------

/** A small seeded generator (mulberry32): the same pattern id lays out the same tile everywhere. */
function seeded(text: string): () => number {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    let a = h >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Distance on the square whose edges wrap, which is the square a tile repeats on. */
function wrappedDistance(ax: number, ay: number, bx: number, by: number, side: number): number {
    const dx = Math.abs(ax - bx), dy = Math.abs(ay - by);
    return Math.hypot(Math.min(dx, side - dx), Math.min(dy, side - dy));
}

export interface PlacedShape {
    shape: PatternShape | 'dot';
    x: number;
    y: number;
    /** Drawn size in tile units (a dot's diameter). */
    size: number;
    rotate: number;
}

/** The radius a placed shape keeps clear around its centre: half its rotated
 *  box, plus breathing room so two shapes never touch. */
const clearance = (p: PlacedShape) => (p.shape === 'dot' ? p.size / 2 + 6 : p.size * 0.62 + 5);

/**
 * Where each shape of a pattern sits: Mitchell's best candidate on the wrapped
 * square. Each new shape tries several spots and takes the one farthest from
 * every shape already placed (edge to edge, so a large shape keeps more room),
 * which spreads them evenly without the grid a repeat would show. Largest
 * first, so the small ones fill the gaps; the shapes are handed out in turn
 * so each appears about equally often. A shape that still overlaps one
 * already placed is dropped rather than drawn into it (the gate holds every
 * pattern to its full count). The shapes are placed on the Closer square and
 * then moved apart in proportion for a wider spacing, which only adds room,
 * so a spacing opens up the same scatter. Worked out once per pattern and
 * spacing: the layout does not depend on colour, strength or size.
 */
export function layoutPattern(id: Exclude<PagePatternId, 'none'>, spacing: PatternSpacing = DEFAULT_PATTERN_SPACING): PlacedShape[] {
    const key = `${id}|${spacing}`;
    let placed = layouts.get(key);
    if (!placed) layouts.set(key, placed = computeLayout(id, spacing));
    return placed;
}

const layouts = new Map<string, PlacedShape[]>();

/** The layout worked out afresh; exported so the gate can show two runs agree. */
export function computeLayout(id: Exclude<PagePatternId, 'none'>, spacing: PatternSpacing = DEFAULT_PATTERN_SPACING): PlacedShape[] {
    const spec = PAGE_PATTERNS[id];
    if (spec.kind !== 'icons') return [];
    const side = PATTERN_SPACING_SIDE[spacing];
    const rand = seeded(id);
    const placed: PlacedShape[] = [];
    let square = PATTERN_SPACING_SIDE.close;
    const room = (p: PlacedShape) => placed.reduce(
        (least, q) => Math.min(least, wrappedDistance(p.x, p.y, q.x, q.y, square) - clearance(p) - clearance(q)),
        Infinity,
    );
    const place = (make: () => PlacedShape, tries: number) => {
        let best: PlacedShape | null = null, bestRoom = -Infinity;
        for (let i = 0; i < tries; i++) {
            const p = make();
            const r = room(p);
            if (r > bestRoom) { best = p; bestRoom = r; }
        }
        if (best && bestRoom >= 0) placed.push(best);
        return best && bestRoom >= 0;
    };
    const sizes = Array.from({ length: spec.count }, () => spec.size[0] + rand() * (spec.size[1] - spec.size[0]))
        .sort((a, b) => b - a);
    let turn = 0;
    for (const size of sizes) {
        const shape = spec.shapes[turn % spec.shapes.length];
        const rotate = (rand() * 2 - 1) * spec.turn;
        // 120 spots each: at 40 the leaves keep only 22 of 24 on the Closer square.
        if (place(() => ({ shape, x: rand() * square, y: rand() * square, size, rotate }), 120)) turn++;
    }
    const grow = side / square;
    for (const p of placed) { p.x *= grow; p.y *= grow; }
    square = side;
    // The dots are texture, not shapes: as many to the same area at every
    // spacing, so a wider one opens room between the shapes, not bare patches.
    // They are what fills the holes, so each looks harder for the emptiest spot.
    const dots = Math.round(spec.dots * (side / TILE) ** 2);
    for (let i = 0; i < dots; i++) {
        const size = 2.5 + rand() * 1.5;
        place(() => ({ shape: 'dot', x: rand() * square, y: rand() * square, size, rotate: 0 }), 80);
    }
    return placed;
}

/** Every copy a placed shape needs: itself, and itself one tile over across
 *  each edge (and corner) its clear circle crosses. */
export function wrappedCopies(p: PlacedShape, side: number = TILE): [number, number][] {
    const r = clearance(p);
    const xs = [0, ...(p.x - r < 0 ? [side] : []), ...(p.x + r > side ? [-side] : [])];
    const ys = [0, ...(p.y - r < 0 ? [side] : []), ...(p.y + r > side ? [-side] : [])];
    return xs.flatMap(dx => ys.map(dy => [p.x + dx, p.y + dy] as [number, number]));
}

const round = (n: number) => Math.round(n * 100) / 100;

/** The tile as SVG markup, in one ink at one opacity, for a spacing and a size. */
export function patternSvg(
    id: Exclude<PagePatternId, 'none'>, ink: string, opacity: number,
    spacing: PatternSpacing = DEFAULT_PATTERN_SPACING, size: PatternSize = DEFAULT_PATTERN_SIZE,
): string {
    const spec = PAGE_PATTERNS[id];
    const side = PATTERN_SPACING_SIDE[spacing];
    const head = `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" viewBox="0 0 ${side} ${side}">`;
    if (spec.kind === 'dots') {
        // A half-drop grid: every other row moved half a step, the dots of a notebook's dot paper.
        const step = side / 10;
        const dots: string[] = [];
        for (let row = 0; row < 10; row++) {
            for (let col = 0; col < 10; col++) {
                const x = (col + (row % 2 ? 0.75 : 0.25)) * step, y = (row + 0.5) * step;
                dots.push(`<circle cx="${round(x)}" cy="${round(y)}" r="1.6"/>`);
            }
        }
        return `${head}<g fill="${ink}" opacity="${round(opacity)}">${dots.join('')}</g></svg>`;
    }
    const placed = layoutPattern(id, spacing);
    const used = [...new Set(placed.map(p => p.shape).filter((s): s is PatternShape => s !== 'dot'))];
    const defs = used.map((s, i) => `<g id="s${i}">${PATTERN_SHAPES[s]}</g>`).join('');
    const marks: string[] = [];
    for (const p of placed) {
        for (const [x, y] of wrappedCopies(p, side)) {
            if (p.shape === 'dot') {
                marks.push(`<circle cx="${round(x)}" cy="${round(y)}" r="${round(p.size / 2)}" fill="${ink}" stroke="none"/>`);
            } else {
                const scale = p.size / 24;
                marks.push(`<use href="#s${used.indexOf(p.shape)}" transform="translate(${round(x)} ${round(y)}) rotate(${round(p.rotate)}) scale(${round(scale)}) translate(-12 -12)"/>`);
            }
        }
    }
    // One group opacity, not a stroke opacity: where two strokes of one icon
    // cross, a stroke opacity would draw the crossing darker.
    return `${head}<defs>${defs}</defs><g fill="none" stroke="${ink}" color="${ink}" stroke-width="${patternStroke(size)}" stroke-linecap="round" stroke-linejoin="round" opacity="${round(opacity)}">${marks.join('')}</g></svg>`;
}

/** SVG markup as a CSS `url()`: only the characters a data URL cannot carry are escaped. */
export function svgDataUrl(svg: string): string {
    const body = svg
        .replace(/"/g, "'")
        .replace(/%/g, '%25')
        .replace(/#/g, '%23')
        .replace(/</g, '%3C')
        .replace(/>/g, '%3E')
        .replace(/\s+/g, ' ');
    return `url("data:image/svg+xml,${body}")`;
}

// ---- The colour ------------------------------------------------------------------

/**
 * The pattern's ink and how opaque it is drawn, for a mode, a tint and a
 * strength. Tone on tone: the ink is the page's own `500` rung in light mode
 * (darker than the page, same hue) and its `400` in dark mode (lighter than
 * the page), so the drawing reads as the page's texture rather than a second
 * colour laid on it.
 *
 * Opacity rises with strength from barely there to clearly drawn. Dark mode
 * runs lower: light lines on a dark page glare at the opacity that reads as
 * quiet on a light one (the reason a messenger dims its wallpaper in dark mode).
 */
export function patternInk(mode: ThemeMode, tint: string, strength: number): { ink: string; opacity: number } {
    const ramp = themeRamp(mode, tint);
    const s = (clampPatternStrength(strength) - MIN_PATTERN_STRENGTH) / (MAX_PATTERN_STRENGTH - MIN_PATTERN_STRENGTH);
    const [low, high] = mode === 'dark' ? [0.08, 0.3] : [0.1, 0.42];
    // Rounded as the SVG writes it, so the veils are worked out for the opacity drawn.
    return { ink: ramp[mode === 'dark' ? '400' : '500'], opacity: round(low + s * (high - low)) };
}

/** Share of the pattern the veil over a reading column hides, per mode
 *  (`index.css` `.page-canvas`, kept in step by `page-pattern-gates`). Set by
 *  the text it lies under: muted text on the page keeps AA over the strongest
 *  stroke in every shipped tint. Light mode has almost no room (the white tint's
 *  muted text is 4.64:1 on the plain page), so its column is nearly plain; dark
 *  mode's muted text has room to spare and lets more of the drawing through. */
export const LANE_VEIL = { light: 0.95, dark: 0.8 } as const;

/** The least share of the pattern hidden on a NARROW canvas: one with no room
 *  beside its column, as on a phone, where the drawing shows behind the cards
 *  and the text instead, and quieter than in a wide window's margins. */
export const NARROW_VEIL_FLOOR = 0.35;

const rgbOf = (hex: string): [number, number, number] =>
    [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const luminance = (rgb: number[]) => {
    const [r, g, b] = rgb.map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrastOf = (a: number[], b: number[]) => {
    const x = luminance(a), y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
const mixRgb = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * t);

/** The veil over a narrow canvas, for a mode, a tint and a strength: the least,
 *  from NARROW_VEIL_FLOOR up to the column's LANE_VEIL, that keeps muted text
 *  readable over the strongest stroke (AA, or within 3% of what it has on the
 *  plain page when that is under AA). A dark page needs little, a pale tinted
 *  one about half, white nearly all of it. */
export function narrowVeil(mode: ThemeMode, tint: string, strength: number): number {
    const ramp = themeRamp(mode, tint);
    const page = rgbOf(ramp[mode === 'dark' ? '900' : '100']);
    const muted = rgbOf(ramp[mode === 'dark' ? '400' : '500']);
    const { ink, opacity } = patternInk(mode, tint, strength);
    const stroke = mixRgb(page, rgbOf(ink), opacity);
    const plain = contrastOf(muted, page);
    const lane = Math.round(LANE_VEIL[mode] * 100);
    for (let step = Math.round(NARROW_VEIL_FLOOR * 100); step < lane; step++) {
        const over = contrastOf(muted, mixRgb(stroke, page, step / 100));
        if (plain < 4.5 ? over >= plain * 0.97 : over >= 4.5) return step / 100;
    }
    return lane / 100;
}

/** The CSS background for a pattern, or null for none. Every theme repaint
 *  asks for it (and a slider drag asks once per step), so the last few are
 *  kept: the same pattern, mode, tint, strength, spacing and size is the same
 *  string. */
export function pagePatternImage(
    id: PagePatternId, mode: ThemeMode, tint: string, strength: number,
    spacing: PatternSpacing = DEFAULT_PATTERN_SPACING, size: PatternSize = DEFAULT_PATTERN_SIZE,
): string | null {
    if (id === 'none') return null;
    const key = `${id}|${mode}|${tint}|${strength}|${spacing}|${size}`;
    let image = images.get(key);
    if (image === undefined) {
        const { ink, opacity } = patternInk(mode, tint, strength);
        image = svgDataUrl(patternSvg(id, ink, opacity, spacing, size));
        if (images.size >= MAX_KEPT_IMAGES) images.delete(images.keys().next().value as string);
        images.set(key, image);
    }
    return image;
}

const images = new Map<string, string>();
const MAX_KEPT_IMAGES = 40;
