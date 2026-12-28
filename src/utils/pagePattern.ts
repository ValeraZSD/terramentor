import { k } from '../i18n';
import { PATTERN_SHAPES, type PatternShape } from './pagePatternShapes';
import { themeRamp, type Rung, type ThemeMode } from './themeRamp';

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

export const PAGE_PATTERN_IDS = ['none', 'leaves', 'forest', 'flowers', 'sea', 'night', 'school', 'animals', 'shapes', 'dots', 'custom', 'photo'] as const;
export type PagePatternId = typeof PAGE_PATTERN_IDS[number];
/** The drawings this file lays out as a repeating tile: every pattern but
 *  none, the learner's own design (`custom`, laid out by hand) and their own
 *  photo (`photo`, drawn by the server: "Your photo" below). */
export type TilePatternId = Exclude<PagePatternId, 'none' | 'custom' | 'photo'>;

export const DEFAULT_PAGE_PATTERN: PagePatternId = 'none';

/** Strength, Size and Spacing are three sliders of levels from 1 to 10, so
 *  they read alike and each step is a change you can see; what each level
 *  draws is worked out below. Strength 1 is the faintest drawing that still
 *  shows, never none (that is No pattern). The strength row holds ten times
 *  the level (10 to 100), what it always held, so a row saved before the
 *  levels draws as it did. */
export const MIN_PATTERN_STRENGTH = 1;
export const MAX_PATTERN_STRENGTH = 10;
export const PATTERN_STRENGTH_STEP = 1;
export const DEFAULT_PATTERN_STRENGTH = 5;

/** The tile's side in its own units at Normal spacing. It is drawn at that many
 *  CSS pixels at 100% interface size and Medium size, and scales with the
 *  interface (the stylesheet sizes it in rem, `patternTileRem`), so a larger
 *  interface gets larger leaves, not more of them. */
export const TILE = 320;

/** How large the drawing is, as a level from 1 to 10: the whole tile, shapes
 *  and the gaps between them, drawn larger. Each level draws it a quarter
 *  larger than the one before (`sizePercent`), so a step looks the same size
 *  anywhere on the track: level 3 is the default drawing (100%, what it always
 *  was), 1 is 64% of it and 10 is 477%, over three times the 140% the slider
 *  used to stop at. A tile that large is no cost: measured in Edge, an
 *  8,000 px tile at three times pixel density drew sharp in 9 ms, as an SVG is
 *  drawn from its shapes, not from a bitmap. */
export type PatternSize = number;
export const MIN_PATTERN_SIZE = 1;
export const MAX_PATTERN_SIZE = 10;
export const PATTERN_SIZE_STEP = 1;
export const DEFAULT_PATTERN_SIZE: PatternSize = 3;
/** How much larger each size level draws than the one below. */
const SIZE_STEP_RATIO = 1.25;

/** How close the shapes sit, as a level from 1 to 10: the side of the square
 *  the same shapes are spread over, at the same drawn size. They are placed once
 *  on the closest square and moved apart for the others (`computeLayout`), so
 *  every spacing draws the same shapes in the same arrangement and only the room
 *  between them changes. In percent of the default square: level 1 is 90% (288
 *  units), the closest every pattern still places all its shapes on; level 2 is
 *  the default, 100%, what it always was; each level after adds about 18%, to
 *  375% at 10, three times the 125% the slider used to stop at. Each is a whole
 *  5%, because the layout grows in steps of 5% (`SPACING_GROWTH`) and a level is
 *  a step on that way: the default is reached through 95% exactly as it always
 *  was, so it draws the same scatter it always drew. */
export type PatternSpacing = number;
export const MIN_PATTERN_SPACING = 1;
export const MAX_PATTERN_SPACING = 10;
export const PATTERN_SPACING_STEP = 1;
export const DEFAULT_PATTERN_SPACING: PatternSpacing = 2;
const SPACING_STOPS = [90, 100, 120, 140, 165, 195, 230, 270, 320, 375] as const;
/** The layout's way from the closest square to the widest, in percent. */
const SPACING_GROWTH = 5;

/** A size level as a share of the default drawing, in percent. Any level in
 *  the range, between stops too (a glide). */
export function sizePercent(level: number): number {
    // Clamped by hand: this runs while the module loads (the ranges below),
    // before `inRange` further down exists.
    const v = Math.min(MAX_PATTERN_SIZE, Math.max(MIN_PATTERN_SIZE, level));
    return 100 * SIZE_STEP_RATIO ** (v - DEFAULT_PATTERN_SIZE);
}

/** How near its stop, in levels, a slider's glide is before it takes the stop
 *  itself. At the largest size a level is a quarter more drawing, so this step
 *  moves a shape at the far edge of a 1920 px window by under half a pixel,
 *  and with the frame's rounded tile still under one; the glide's own
 *  default, meant for percents, moves it by about four. */
export const PATTERN_GLIDE_SETTLE = 0.001;

/** A spacing level as a share of the default square's side, in percent. A
 *  level between two stops is drawn by `sideAt`, never asked of this. */
export function spacingPercent(level: number): number {
    // Clamped by hand, like `sizePercent`: the ranges below call it at load.
    const v = Number.isFinite(level) ? Math.round(Math.min(MAX_PATTERN_SPACING, Math.max(MIN_PATTERN_SPACING, level))) : DEFAULT_PATTERN_SPACING;
    return SPACING_STOPS[v - MIN_PATTERN_SPACING];
}

/** What the setting row holds for a level: the percent it draws, whole. Rows
 *  written before the levels hold a percent too (75 to 140, 90 to 125), so an
 *  old row still means what it drew, at the nearest level. */
export const storedPatternSize = (level: number) => String(Math.round(sizePercent(clampSizeLevel(level))));
export const storedPatternSpacing = (level: number) => String(spacingPercent(level));
/** The strength row: ten times the level, as it always was. */
export const storedPatternStrength = (level: number) => String(clampPatternStrength(level) * 10);
/** The whole percents a size and a spacing row may hold (the server's range). */
export const PATTERN_SIZE_PERCENT_RANGE = [Math.round(sizePercent(MIN_PATTERN_SIZE)), Math.round(sizePercent(MAX_PATTERN_SIZE))] as const;
export const PATTERN_SPACING_PERCENT_RANGE = [Math.round(spacingPercent(MIN_PATTERN_SPACING)), Math.round(spacingPercent(MAX_PATTERN_SPACING))] as const;
/** The named steps the sliders replaced, as the percents they drew. */
const NAMED_SIZE: Record<string, number> = { small: 75, medium: 100, large: 140 };
const NAMED_SPACING: Record<string, number> = { close: 90, normal: 100, wide: 125 };

/** The tile's side in its own units for a spacing level. */
export function patternSide(spacing: PatternSpacing): number {
    return Math.round(TILE * spacingPercent(clampSpacingLevel(spacing)) / 100);
}

/** The tile's drawn side in rem, for a spacing and a size level. */
export function patternTileRem(spacing: PatternSpacing, size: PatternSize): number {
    return Math.round(tileRemOf(patternSide(spacing), clampSizeLevel(size)) * 100) / 100;
}

/** A tile `side` units wide at a size level, in rem: one formula for the
 *  page at rest and every frame of a glide between stops. */
function tileRemOf(side: number, size: number): number {
    return side / 16 * sizePercent(size) / 100;
}

/** The stroke in an icon's own 24 units. The whole tile scales with Size, so a
 *  fixed stroke would thin to a blur when small and thicken to a marker when
 *  large; this keeps the drawn line near the default's, inside the 1 to 2 the
 *  icon set is drawn for. */
export function patternStroke(size: PatternSize): number {
    return strokeAt(clampSizeLevel(size));
}

// ---- Between two stops -----------------------------------------------------------
//
// A setting rests on a level, but the page glides from one level to the next
// (store.ts `glidePattern`) and follows a drag between them, so the drawing is
// also made for any value in between. At a stop each of these gives exactly
// what the stop's own function gives, so a glide ends on the resting picture.

/** A value inside a slider's range, unstepped. */
const inRange = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The stops on either side of a value, and how far it is from the lower one (0 to 1). */
function stopsAround(value: number, min: number, max: number, step: number): { lo: number; hi: number; t: number } {
    const v = inRange(value, min, max);
    const lo = Math.min(max, min + Math.floor((v - min) / step + 1e-9) * step);
    const hi = Math.min(max, lo + step);
    return { lo, hi, t: hi > lo ? (v - lo) / (hi - lo) : 0 };
}

/** The tile's side in its own units for any spacing: a stop's side, or the
 *  straight line between the two stops around it. */
function sideAt(spacing: number): number {
    const { lo, hi, t } = stopsAround(spacing, MIN_PATTERN_SPACING, MAX_PATTERN_SPACING, PATTERN_SPACING_STEP);
    return t === 0 ? patternSide(lo) : patternSide(lo) + (patternSide(hi) - patternSide(lo)) * t;
}

/** `patternStroke` for any size level in the range. */
function strokeAt(size: number): number {
    return Math.round(Math.min(2, Math.max(1, 1.6 / (sizePercent(size) / 100))) * 100) / 100;
}

/** A shape as drawn between two spacings: `fade` is how far in a dot that the
 *  wider spacing adds has faded (1 = all there). */
type ShapeAt = PlacedShape & { fade: number };

/** The shapes for any spacing. Each stop holds the stop below it moved apart
 *  plus a few dots (`computeLayout`), so between two stops the upper stop's
 *  shapes are drawn moved together to the side in between, and the dots it
 *  adds fade in on the way: the scatter spreads, nothing jumps. */
function placedAt(id: TilePatternId, spacing: number): ShapeAt[] {
    const { lo, hi, t } = stopsAround(spacing, MIN_PATTERN_SPACING, MAX_PATTERN_SPACING, PATTERN_SPACING_STEP);
    if (t === 0) return layoutPattern(id, lo).map(p => ({ ...p, fade: 1 }));
    const kept = layoutPattern(id, lo).length;
    const k = sideAt(spacing) / patternSide(hi);
    return layoutPattern(id, hi).map((p, i) => ({ ...p, x: p.x * k, y: p.y * k, fade: i < kept ? 1 : t }));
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

export const PAGE_PATTERNS: Record<TilePatternId, PatternSpec> = {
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

/** A whole level inside a slider's range; anything that is not a number is the default. */
const toLevel = (level: number, min: number, max: number, fallback: number) =>
    Number.isFinite(level) ? Math.min(max, Math.max(min, Math.round(level))) : fallback;

/** A strength level from the slider: the nearest level, else the default. */
export function clampPatternStrength(level: number): number {
    return toLevel(level, MIN_PATTERN_STRENGTH, MAX_PATTERN_STRENGTH, DEFAULT_PATTERN_STRENGTH);
}

/** A size level from the slider: the nearest level, else the default. */
export function clampSizeLevel(level: number): PatternSize {
    return toLevel(level, MIN_PATTERN_SIZE, MAX_PATTERN_SIZE, DEFAULT_PATTERN_SIZE);
}

/** A spacing level from the slider: the nearest level, else the default. */
export function clampSpacingLevel(level: number): PatternSpacing {
    return toLevel(level, MIN_PATTERN_SPACING, MAX_PATTERN_SPACING, DEFAULT_PATTERN_SPACING);
}

/** A number from a setting row: a number, a numeric string or one of the old
 *  step names; null for anything else. */
function storedNumber(value: unknown, named: Record<string, number> = {}): number | null {
    if (typeof value === 'string' && Object.prototype.hasOwnProperty.call(named, value)) return named[value];
    const n = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
    return Number.isFinite(n) && n > 0 ? n : null;
}

/** The level whose percent is nearest a stored percent, by ratio: 110 is
 *  nearer 120 than 100, as a step reads the same at any size. */
function nearestLevel(percent: number, min: number, max: number, percentOf: (level: number) => number): number {
    let best = min;
    for (let level = min + 1; level <= max; level++) {
        if (Math.abs(Math.log(percent / percentOf(level))) < Math.abs(Math.log(percent / percentOf(best)))) best = level;
    }
    return best;
}

/** The strength level a setting row holds (`storedPatternStrength`, 10 to
 *  100, steps of 5 before the levels), at the nearest level; else the default. */
export function patternStrengthLevel(value: unknown): number {
    const n = storedNumber(value);
    return n === null ? DEFAULT_PATTERN_STRENGTH : clampPatternStrength(n / 10);
}

/** The size level a setting row holds (`storedPatternSize`), at the nearest level; else the default. */
export function patternSizeLevel(value: unknown): PatternSize {
    const p = storedNumber(value, NAMED_SIZE);
    return p === null ? DEFAULT_PATTERN_SIZE : nearestLevel(p, MIN_PATTERN_SIZE, MAX_PATTERN_SIZE, sizePercent);
}

/** The spacing level a setting row holds (`storedPatternSpacing`), at the nearest level; else the default. */
export function patternSpacingLevel(value: unknown): PatternSpacing {
    const p = storedNumber(value, NAMED_SPACING);
    return p === null ? DEFAULT_PATTERN_SPACING : nearestLevel(p, MIN_PATTERN_SPACING, MAX_PATTERN_SPACING, spacingPercent);
}

// ---- The colour choice ---------------------------------------------------------

/**
 * What colour the drawing is: the page's own deeper shade (tone on tone, the
 * default), one colour, or a gradient between four corner colours that runs
 * across the whole page, seen only through the drawing's lines. The colours of
 * the modes not in use are kept, so switching back finds them as they were.
 * Stored as one JSON row (`page_pattern_colour`).
 */
export type PatternColourMode = 'page' | 'solid' | 'gradient';
export interface PatternColour {
    mode: PatternColourMode;
    solid: string;
    /** Top left, top right, bottom right, bottom left. */
    corners: [string, string, string, string];
}
export const DEFAULT_PATTERN_COLOUR: PatternColour = {
    mode: 'page',
    solid: '#3B82F6',
    corners: ['#6e98cf', '#9f89d2', '#d47da8', '#5dac7a'],
};

const HEX = /^#[0-9a-fA-F]{6}$/;

/** A colour choice the setting may hold, field by field; anything unreadable is the default's. */
export function clampPatternColour(value: unknown): PatternColour {
    let v: unknown = value;
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch { v = null; } }
    const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
    const mode = o.mode === 'solid' || o.mode === 'gradient' ? o.mode : 'page';
    const solid = typeof o.solid === 'string' && HEX.test(o.solid) ? o.solid : DEFAULT_PATTERN_COLOUR.solid;
    const given = Array.isArray(o.corners) ? o.corners : [];
    const corners = DEFAULT_PATTERN_COLOUR.corners.map((d, i) =>
        typeof given[i] === 'string' && HEX.test(given[i] as string) ? given[i] as string : d) as PatternColour['corners'];
    return { mode, solid, corners };
}

// ---- Your design ----------------------------------------------------------------

/**
 * YOUR DESIGN: shapes the learner places by hand, each where they put it, at
 * the size and turn they gave it, in the page's shade or a colour of its own
 * (the editor is `settings/BackgroundEditor.tsx`).
 *
 * Not a tile: one picture the size of the canvas, as the gradient is. A shape's
 * centre is a share of the canvas's width and of its height, and its size a
 * share of the shorter side, so the design keeps its arrangement on any window:
 * a shape in the left margin of a wide window stays in the left margin, and a
 * round shape stays round. Kept in its own row (`page_pattern_custom`), so
 * choosing another pattern and coming back finds it as it was left.
 */
export type CustomShape = PatternShape | 'dot';

export interface CustomMark {
    shape: CustomShape;
    /** The centre, as a share of the canvas's width and of its height. */
    x: number;
    y: number;
    /** The drawn size, as a share of the canvas's shorter side. */
    size: number;
    /** Degrees clockwise, -180 to 180. */
    turn: number;
    /** A colour of its own (`#rrggbb`), or null for the page's shade. */
    colour: string | null;
    /** Mirrored left to right, and upside down, in the shape's own frame:
     *  before its turn, so a flip never changes the turn. */
    flipX?: boolean;
    flipY?: boolean;
}

export interface CustomDesign { marks: CustomMark[] }

export const EMPTY_CUSTOM_DESIGN: CustomDesign = { marks: [] };
/** The most shapes a design holds: enough to fill both margins of a wide
 *  window, few enough that its row stays a few KB. */
export const MAX_CUSTOM_MARKS = 60;
/** The smallest and largest a shape is drawn, as a share of the shorter side. */
export const CUSTOM_SIZE_MIN = 0.02;
export const CUSTOM_SIZE_MAX = 0.8;
/** How far past an edge a centre may sit, so a shape can run off the page. */
export const CUSTOM_BLEED = 0.1;
/** The shorter side a stroke is worked out for (`customStroke`): a desktop
 *  window's page, about 900 px tall. */
const CUSTOM_REFERENCE_PX = 900;

/** The shapes the editor offers, in the groups it shows them under. */
export const CUSTOM_SHAPE_GROUPS: readonly { label: string; shapes: readonly CustomShape[] }[] = [
    { label: k("Leaves"), shapes: ['leaf', 'sprout', 'leafy-green', 'shrub', 'clover'] },
    { label: k("Forest"), shapes: ['tree-pine', 'tree-deciduous', 'tree-palm', 'mountain', 'tent'] },
    { label: k("Flowers"), shapes: ['flower', 'flower-2', 'rose', 'cherry', 'apple'] },
    { label: k("Sea"), shapes: ['fish', 'shell', 'waves', 'anchor', 'sailboat', 'turtle'] },
    { label: k("Night sky"), shapes: ['moon', 'star', 'rocket', 'telescope', 'satellite', 'orbit'] },
    { label: k("Weather"), shapes: ['sun', 'cloud', 'snowflake', 'droplet', 'rainbow', 'umbrella'] },
    { label: k("School"), shapes: ['book-open', 'pencil', 'lightbulb', 'graduation-cap', 'atom', 'globe', 'calculator', 'flask-conical', 'music', 'palette', 'puzzle', 'compass'] },
    { label: k("Animals"), shapes: ['cat', 'dog', 'rabbit', 'paw-print', 'bird', 'squirrel', 'snail', 'bug', 'feather'] },
    { label: k("Everyday"), shapes: ['heart', 'smile', 'coffee', 'cake', 'gift', 'pizza', 'headphones', 'gamepad-2', 'camera', 'plane', 'bike', 'crown', 'gem', 'zap', 'flame', 'ghost'] },
    { label: k("Shapes"), shapes: ['dot', 'circle', 'triangle', 'square', 'hexagon', 'diamond', 'pentagon', 'plus', 'x', 'asterisk'] },
];

/** What each offered shape is called (its button's name and tooltip). "Rose
 *  flower", not "Rose": that key is the colour in ColorField, and most
 *  languages name the colour and the flower differently. */
export const CUSTOM_SHAPE_NAMES: Partial<Record<CustomShape, string>> = {
    leaf: k("Leaf"), sprout: k("Sprout"), 'leafy-green': k("Leafy greens"), shrub: k("Shrub"), clover: k("Clover"),
    'tree-pine': k("Pine"), 'tree-deciduous': k("Tree"), 'tree-palm': k("Palm tree"), mountain: k("Mountain"), tent: k("Tent"),
    flower: k("Blossom"), 'flower-2': k("Flower"), rose: k("Rose flower"), cherry: k("Cherries"), apple: k("Apple"),
    fish: k("Fish"), shell: k("Shell"), waves: k("Waves"), anchor: k("Anchor"), sailboat: k("Sailboat"), turtle: k("Turtle"),
    moon: k("Moon"), star: k("Star"), rocket: k("Rocket"), telescope: k("Telescope"), satellite: k("Satellite"), orbit: k("Orbit"),
    sun: k("Sun"), cloud: k("Cloud"), snowflake: k("Snowflake"), droplet: k("Water drop"), rainbow: k("Rainbow"), umbrella: k("Umbrella"),
    'book-open': k("Book"), pencil: k("Pencil"), lightbulb: k("Light bulb"), 'graduation-cap': k("Graduation cap"), atom: k("Atom"),
    globe: k("Globe"), calculator: k("Calculator"), 'flask-conical': k("Flask"), music: k("Music"), palette: k("Palette"),
    puzzle: k("Puzzle piece"), compass: k("Compass"),
    cat: k("Cat"), dog: k("Dog"), rabbit: k("Rabbit"), 'paw-print': k("Paw print"), bird: k("Bird"), squirrel: k("Squirrel"),
    snail: k("Snail"), bug: k("Bug"), feather: k("Feather"),
    heart: k("Heart"), smile: k("Smile"), coffee: k("Coffee"), cake: k("Cake"), gift: k("Gift"), pizza: k("Pizza"),
    headphones: k("Headphones"), 'gamepad-2': k("Game controller"), camera: k("Camera"), plane: k("Plane"), bike: k("Bicycle"),
    crown: k("Crown"), gem: k("Gem"), zap: k("Lightning"), flame: k("Flame"), ghost: k("Ghost"),
    dot: k("Dot"), circle: k("Circle"), triangle: k("Triangle"), square: k("Square"), hexagon: k("Hexagon"),
    diamond: k("Diamond"), pentagon: k("Pentagon"), plus: k("Plus"), x: k("Cross"), asterisk: k("Asterisk"),
};

export function isCustomShape(value: unknown): value is CustomShape {
    return value === 'dot' || (typeof value === 'string' && Object.prototype.hasOwnProperty.call(PATTERN_SHAPES, value));
}

const within = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const r4 = (n: number) => Math.round(n * 10000) / 10000;

/** One mark held to what a design may say: on the page or just past it, inside
 *  the sizes, a turn from -180 to 180, a colour or the page's shade. */
export function clampCustomMark(m: CustomMark): CustomMark {
    const turn = ((Math.round(m.turn) % 360) + 540) % 360 - 180;
    return {
        shape: m.shape,
        x: r4(within(m.x, -CUSTOM_BLEED, 1 + CUSTOM_BLEED)),
        y: r4(within(m.y, -CUSTOM_BLEED, 1 + CUSTOM_BLEED)),
        size: r4(within(m.size, CUSTOM_SIZE_MIN, CUSTOM_SIZE_MAX)),
        turn: turn === -180 ? 180 : turn,
        colour: m.colour && HEX.test(m.colour) ? m.colour.toLowerCase() : null,
        ...(m.flipX === true ? { flipX: true } : {}),
        ...(m.flipY === true ? { flipY: true } : {}),
    };
}

/** A mark's flips as its row keeps them: 1 mirrored left to right, 2 upside
 *  down, 3 both; 0 for neither, which the row leaves out. */
const flipBits = (m: CustomMark) => (m.flipX ? 1 : 0) + (m.flipY ? 2 : 0);

/** How a mark's 24-unit drawing is turned, and first flipped, about its own
 *  middle: the page, its card and the editor's hit test draw it the same. */
export function customMarkTransform(m: CustomMark): string {
    const flips = m.flipX || m.flipY ? ` matrix(${m.flipX ? -1 : 1} 0 0 ${m.flipY ? -1 : 1} ${m.flipX ? 24 : 0} ${m.flipY ? 24 : 0})` : '';
    return `rotate(${m.turn} 12 12)${flips}`;
}

/** A design from its setting row (`storedCustomDesign`); a mark it cannot read
 *  is left out, and anything else is an empty design. */
export function clampCustomDesign(value: unknown): CustomDesign {
    let v: unknown = value;
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch { v = null; } }
    // A row of another version is read as no design, not as this one's shape.
    const rows = v && typeof v === 'object' && (v as { v?: unknown }).v === 1 && Array.isArray((v as { m?: unknown }).m) ? (v as { m: unknown[] }).m : [];
    const marks: CustomMark[] = [];
    for (const row of rows) {
        if (marks.length >= MAX_CUSTOM_MARKS) break;
        if (!Array.isArray(row)) continue;
        // After the five numbers: the colour when it has one, then its flips
        // when it has any (`storedCustomDesign`).
        const [shape, x, y, size, turn, ...tail] = row as unknown[];
        if (!isCustomShape(shape)) continue;
        if (![x, y, size, turn].every(n => typeof n === 'number' && Number.isFinite(n))) continue;
        const flips = tail.find((v): v is number => typeof v === 'number');
        const bits = flips === 1 || flips === 2 || flips === 3 ? flips : 0;
        marks.push(clampCustomMark({
            shape, x: x as number, y: y as number, size: size as number, turn: turn as number,
            colour: typeof tail[0] === 'string' ? tail[0] : null,
            flipX: (bits & 1) === 1, flipY: (bits & 2) === 2,
        }));
    }
    return { marks };
}

/** The row a design is kept in: each mark a short list, `[shape, x, y, size,
 *  turn]`, its colour when it has one and its flips when it has any (1 left to
 *  right, 2 upside down, 3 both), so sixty marks stay under 4 KB. A row
 *  written before flips existed reads the same. */
export function storedCustomDesign(design: CustomDesign): string {
    return JSON.stringify({
        v: 1,
        m: design.marks.slice(0, MAX_CUSTOM_MARKS).map(clampCustomMark)
            .map(m => [m.shape, m.x, m.y, m.size, m.turn, ...(m.colour ? [m.colour] : []), ...(flipBits(m) ? [flipBits(m)] : [])]),
    });
}

/** A shape's stroke in its own 24 units, for a canvas whose shorter side is
 *  `shortPx`. The line thickens a little as the shape grows, never in step with
 *  it (a large shape would draw a marker line), and is never thicker than the
 *  icon set's own 2. */
export function customStroke(size: number, shortPx = CUSTOM_REFERENCE_PX): number {
    const px = Math.max(8, size * shortPx);
    return round(Math.min(2, 1.6 * (px / 28) ** 0.35 * 24 / px));
}

/** The design's marks as SVG markup without the `<svg>` around it, for a box of
 *  any size: each shape is a nested `<svg>` whose box is its size in percent of
 *  BOTH sides, and its 24-unit drawing is fitted inside that box (the default
 *  `meet`), so it is drawn at its share of the shorter side and centred where
 *  it was put. `ink` names the colour of a page-shade mark; `idPrefix` keeps
 *  two drawings in one document apart; `shortPx` is the shorter side the
 *  lines are worked out for (`customStroke`). */
export function customDesignMarkup(design: CustomDesign, ink: string, opacity: number, idPrefix = 'c', shortPx = CUSTOM_REFERENCE_PX): string {
    const used = [...new Set(design.marks.map(m => m.shape).filter((s): s is PatternShape => s !== 'dot'))];
    const defs = used.map((s, i) => `<g id="${idPrefix}${i}">${PATTERN_SHAPES[s]}</g>`).join('');
    const marks = design.marks.map(m => {
        const colour = m.colour ?? ink;
        const box = `x="${round((m.x - m.size / 2) * 100)}%" y="${round((m.y - m.size / 2) * 100)}%" width="${round(m.size * 100)}%" height="${round(m.size * 100)}%"`;
        const body = m.shape === 'dot'
            ? `<circle cx="12" cy="12" r="12" fill="${colour}" stroke="none"/>`
            : `<g transform="${customMarkTransform(m)}" stroke="${colour}" color="${colour}" stroke-width="${customStroke(m.size, shortPx)}"><use href="#${idPrefix}${used.indexOf(m.shape)}"/></g>`;
        return `<svg ${box} viewBox="0 0 24 24" overflow="visible">${body}</svg>`;
    });
    // One group opacity, as the tile has: two shapes that cross do not draw
    // the crossing darker.
    return `<defs>${defs}</defs><g fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="${round(opacity)}">${marks.join('')}</g>`;
}

/** The design as one canvas-sized SVG picture (`background-size: 100% 100%`). */
export function customDesignSvg(design: CustomDesign, ink: string, opacity: number, shortPx = CUSTOM_REFERENCE_PX): string {
    return `<svg xmlns="http://www.w3.org/2000/svg">${customDesignMarkup(design, ink, opacity, 'c', shortPx)}</svg>`;
}

/** How much larger a shape is drawn on the design's card than on the page, and
 *  the least share of the card's shorter side it takes: the card is the page at
 *  about a twelfth, where a margin's shapes would be specks. */
const CARD_GROWTH = 2.5;
const CARD_LEAST = 0.15;
const CARD_MOST = 0.6;
/** The card draws the page inside this much of an edge, so a shape at the
 *  page's edge is seen whole and not cut by the card's own. */
const CARD_INSET = 0.1;

/** Your design as its Settings card draws it: every shape where it is on the
 *  page (pulled in from the card's edges), grown so it reads in a box a few
 *  rem across (`CARD_GROWTH`), its line worked out for the card's own shorter
 *  side. Null for an empty design. */
export function customCardImage(mode: ThemeMode, tint: string, strength: number, design: CustomDesign, shortPx: number): string | null {
    if (design.marks.length === 0) return null;
    const { ink, opacity } = inkAt(mode, tint, strength);
    const inset = (v: number) => CARD_INSET + v * (1 - 2 * CARD_INSET);
    const marks = design.marks.map(m => {
        const size = Math.min(CARD_MOST, Math.max(CARD_LEAST, m.size * CARD_GROWTH));
        // A grown shape is moved in further where the inset is not enough:
        // its box, turned with it, stays inside the card (at most 0.42 of
        // it either side of the centre, so there is always room).
        const r = m.turn * Math.PI / 180;
        const reach = m.shape === 'dot' ? size / 2 : size / 2 * (Math.abs(Math.cos(r)) + Math.abs(Math.sin(r)));
        const fit = (v: number) => Math.min(1 - reach, Math.max(reach, inset(v)));
        return { ...m, x: fit(m.x), y: fit(m.y), size };
    });
    return svgDataUrl(customDesignSvg({ marks }, ink, opacity, Math.max(24, shortPx)));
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
 * pattern to its full count). The shapes are placed on the closest square and
 * then moved apart in proportion for a wider spacing, which only adds room,
 * so a spacing opens up the same scatter. Worked out once per pattern and
 * spacing: the layout does not depend on colour, strength or size.
 */
export function layoutPattern(id: TilePatternId, spacing: PatternSpacing = DEFAULT_PATTERN_SPACING): PlacedShape[] {
    const key = `${id}|${spacing}`;
    let placed = layouts.get(key);
    // Each spacing is reached through every one below it, so the run that
    // works one out keeps those on its way: a drag along the whole track works
    // the widest out once, not once per stop.
    if (!placed) {
        placed = computeLayout(id, spacing, (stop, at) => { if (!layouts.has(`${id}|${stop}`)) layouts.set(`${id}|${stop}`, at); });
        layouts.set(key, placed);
    }
    return placed;
}

const layouts = new Map<string, PlacedShape[]>();

/** The layout worked out afresh; exported so the gate can show two runs agree.
 *  `passing` is told each stop on the way and a copy of its layout. */
export function computeLayout(
    id: TilePatternId, spacing: PatternSpacing = DEFAULT_PATTERN_SPACING,
    passing?: (stop: number, placed: PlacedShape[]) => void,
): PlacedShape[] {
    const spec = PAGE_PATTERNS[id];
    if (spec.kind !== 'icons') return [];
    const side = patternSide(spacing);
    const rand = seeded(id);
    const placed: PlacedShape[] = [];
    let square = patternSide(MIN_PATTERN_SPACING);
    // The room a spot has: the least gap to any shape placed, worked out only
    // as far as it can matter. A shape whose nearest box edge is already as far
    // as the least gap found cannot lower it, so its exact distance is skipped;
    // and once the gap is no more than `beat` (the best spot's so far) the
    // spot cannot win and the count stops. Every spot that can win gets the
    // full count's answer, so the layouts are the ones the full count gives,
    // in a fifth of the time: the widest spacing places a few hundred dots,
    // and Night sky's 426 marks took 194 ms counted in full, 38 ms so (Node,
    // Ryzen 9 5900X), which every start with that spacing pays once.
    const room = (p: PlacedShape, beat: number) => {
        const own = clearance(p);
        let least = Infinity;
        for (const q of placed) {
            const dx = Math.abs(p.x - q.x), dy = Math.abs(p.y - q.y);
            if (Math.max(Math.min(dx, square - dx), Math.min(dy, square - dy)) - own - clearance(q) >= least) continue;
            const gap = wrappedDistance(p.x, p.y, q.x, q.y, square) - own - clearance(q);
            if (gap < least) {
                least = gap;
                if (least <= beat) return least;
            }
        }
        return least;
    };
    const place = (make: () => PlacedShape, tries: number) => {
        let best: PlacedShape | null = null, bestRoom = -Infinity;
        for (let i = 0; i < tries; i++) {
            const p = make();
            const r = room(p, bestRoom);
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
    // The dots are texture, not shapes: as many to the same area at every
    // spacing, so a wider one opens room between the shapes, not bare patches.
    // They are what fills the holes, so each looks harder for the emptiest spot.
    // A spacing is reached a step of 5% at a time from the closest: each step
    // moves what is there apart and adds the dots its extra area needs. So
    // every spacing holds the one before it, moved apart, and dragging the
    // slider spreads the same scatter instead of throwing the dots somewhere
    // new. The steps are 5% whatever the slider's levels are, so a level draws
    // what the same percent drew before the levels (the default, 100%, is
    // reached through 95% as it always was).
    let dots = 0;
    const addDots = () => {
        const want = Math.round(spec.dots * (square / TILE) ** 2);
        for (; dots < want; dots++) {
            const size = 2.5 + rand() * 1.5;
            place(() => ({ shape: 'dot', x: rand() * square, y: rand() * square, size, rotate: 0 }), 80);
        }
    };
    addDots();
    passing?.(MIN_PATTERN_SPACING, placed.map(p => ({ ...p })));
    for (let percent = spacingPercent(MIN_PATTERN_SPACING) + SPACING_GROWTH; square < side; percent += SPACING_GROWTH) {
        const next = Math.min(side, Math.round(TILE * percent / 100));
        const grow = next / square;
        for (const p of placed) { p.x *= grow; p.y *= grow; }
        square = next;
        addDots();
        // A slider level on the way is kept for the run that asks for it.
        const level = (SPACING_STOPS as readonly number[]).indexOf(percent) + MIN_PATTERN_SPACING;
        if (square < side && level >= MIN_PATTERN_SPACING) passing?.(level, placed.map(p => ({ ...p })));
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
    id: TilePatternId, ink: string, opacity: number,
    spacing: PatternSpacing = DEFAULT_PATTERN_SPACING, size: PatternSize = DEFAULT_PATTERN_SIZE,
): string {
    const side = round(sideAt(spacing));
    const head = `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" viewBox="0 0 ${side} ${side}">`;
    return `${head}${patternMarks(id, ink, opacity, spacing, size)}</svg>`;
}

/** The tile's drawing without its `<svg>`: defs and one group, in one ink at
 *  one opacity. Any spacing and size in the range, not only a stop (`placedAt`). */
function patternMarks(
    id: TilePatternId, ink: string, opacity: number,
    spacing: PatternSpacing, size: PatternSize, idPrefix = 's',
): string {
    const spec = PAGE_PATTERNS[id];
    const side = sideAt(spacing);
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
        return `<g fill="${ink}" opacity="${round(opacity)}">${dots.join('')}</g>`;
    }
    const placed = placedAt(id, spacing);
    const used = [...new Set(placed.map(p => p.shape).filter((s): s is PatternShape => s !== 'dot'))];
    const defs = used.map((s, i) => `<g id="${idPrefix}${i}">${PATTERN_SHAPES[s]}</g>`).join('');
    const marks: string[] = [];
    for (const p of placed) {
        // A dot on its way in between two spacings is drawn at its share.
        if (round(p.fade) === 0) continue;
        const fade = p.fade < 1 ? ` opacity="${round(p.fade)}"` : '';
        for (const [x, y] of wrappedCopies(p, side)) {
            if (p.shape === 'dot') {
                marks.push(`<circle cx="${round(x)}" cy="${round(y)}" r="${round(p.size / 2)}" fill="${ink}" stroke="none"${fade}/>`);
            } else {
                const scale = p.size / 24;
                marks.push(`<use href="#${idPrefix}${used.indexOf(p.shape)}" transform="translate(${round(x)} ${round(y)}) rotate(${round(p.rotate)}) scale(${round(scale)}) translate(-12 -12)"${fade}/>`);
            }
        }
    }
    // One group opacity, not a stroke opacity: where two strokes of one icon
    // cross, a stroke opacity would draw the crossing darker.
    return `<defs>${defs}</defs><g fill="none" stroke="${ink}" color="${ink}" stroke-width="${strokeAt(size)}" stroke-linecap="round" stroke-linejoin="round" opacity="${round(opacity)}">${marks.join('')}</g>`;
}

/**
 * The drawing seen through a gradient: ONE picture the size of the whole
 * canvas (CSS `background-size: 100% 100%`), not a repeated tile, because the
 * gradient runs corner to corner across the page while the drawing repeats.
 *
 * The tile becomes an SVG `<pattern>` drawn in white and used as an alpha mask;
 * under the mask lie two horizontal gradients, the bottom edge's colours and,
 * over it, the top edge's fading out downwards, which is the four-corner
 * (bilinear) blend. Alpha masks, not luminance ones: a luminance mask is read in
 * linear light and would bend both the fade and the strokes' soft edges.
 *
 * `tilePx` is the tile's drawn side in CSS pixels (its rem side times the root
 * font size), since an SVG without a viewBox draws one unit to a pixel. The tile
 * is shifted by half its side so it sits exactly where the repeated tile of the
 * other colour modes sits (`background-position: center top`): switching modes
 * changes the colour, never where the shapes are.
 */
export function patternGradientSvg(
    id: TilePatternId, corners: PatternColour['corners'], opacity: number,
    spacing: PatternSpacing, size: PatternSize, tilePx: number,
): string {
    const side = sideAt(spacing);
    const k = round(tilePx / side * 1000) / 1000;
    const half = round(side / 2);
    const [tl, tr, br, bl] = corners;
    const tileId = 'pt', shapePrefix = 'q';
    return '<svg xmlns="http://www.w3.org/2000/svg">'
        + '<defs>'
        + `<g id="tile">${patternMarks(id, '#fff', 1, spacing, size, shapePrefix)}</g>`
        // The tile box is in pixels and starts at the middle of the canvas
        // (a patternTransform would scale that 50% too); only its content is
        // scaled from tile units.
        + `<pattern id="${tileId}" patternUnits="userSpaceOnUse" x="50%" y="0" width="${round(side * k)}" height="${round(side * k)}">`
        + `<g transform="scale(${k})"><use href="#tile" x="${-half}"/><use href="#tile" x="${half}"/></g>`
        + '</pattern>'
        + `<linearGradient id="gt"><stop offset="0" stop-color="${tl}"/><stop offset="1" stop-color="${tr}"/></linearGradient>`
        + `<linearGradient id="gb"><stop offset="0" stop-color="${bl}"/><stop offset="1" stop-color="${br}"/></linearGradient>`
        + '<linearGradient id="gv" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>'
        + '<mask id="mv" maskContentUnits="objectBoundingBox" style="mask-type:alpha"><rect width="1" height="1" fill="url(#gv)"/></mask>'
        + `<mask id="mp" style="mask-type:alpha"><rect width="100%" height="100%" fill="url(#${tileId})"/></mask>`
        + '</defs>'
        + `<g mask="url(#mp)" opacity="${round(opacity)}">`
        + '<rect width="100%" height="100%" fill="url(#gb)"/>'
        + '<rect width="100%" height="100%" fill="url(#gt)" mask="url(#mv)"/>'
        + '</g></svg>';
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
export function patternInk(mode: ThemeMode, tint: string, strength: number, solid?: string): { ink: string; opacity: number } {
    return inkAt(mode, tint, clampPatternStrength(strength), solid);
}

/** `patternInk` for any strength in the range, not only a stop: a glide between two. */
function inkAt(mode: ThemeMode, tint: string, strength: number, solid?: string): { ink: string; opacity: number } {
    const ramp = themeRamp(mode, tint);
    const s = (inRange(strength, MIN_PATTERN_STRENGTH, MAX_PATTERN_STRENGTH) - MIN_PATTERN_STRENGTH) / (MAX_PATTERN_STRENGTH - MIN_PATTERN_STRENGTH);
    const [low, high] = mode === 'dark' ? [0.08, 0.3] : [0.1, 0.42];
    // Rounded as the SVG writes it, so the veils are worked out for the opacity drawn.
    return { ink: solid ?? ramp[mode === 'dark' ? '400' : '500'], opacity: round(low + s * (high - low)) };
}

/** What the veils must read past: every ink drawn, and whether all of it is
 *  the page's own shade (tone on tone, which keeps the column's LANE_VEIL). */
interface InkSet { rgb: number[][]; tone: boolean }

/** Every ink a colour choice draws with, for the veils: the page's shade, the
 *  one colour, or the gradient read on a 5 by 5 grid over the page. A blend
 *  between two corners can be darker than both (red to green passes olive), so
 *  the corners alone are not enough; the blend is the one the picture draws,
 *  across in sRGB and then down (`patternGradientSvg`). Your design draws in
 *  each of its marks' colours, the page's shade for a mark without one. */
function inksOf(mode: ThemeMode, tint: string, colour: PatternColour, custom?: CustomDesign): InkSet {
    const page = rgbOf(patternInk(mode, tint, MIN_PATTERN_STRENGTH).ink);
    if (custom) {
        const own = [...new Set(custom.marks.map(m => m.colour).filter((c): c is string => !!c))];
        const shade = own.length === 0 || custom.marks.some(m => !m.colour);
        return { rgb: [...(shade ? [page] : []), ...own.map(rgbOf)], tone: own.length === 0 };
    }
    if (colour.mode === 'solid') return { rgb: [rgbOf(colour.solid)], tone: false };
    if (colour.mode === 'gradient') {
        const [tl, tr, br, bl] = colour.corners.map(rgbOf);
        const out: number[][] = [];
        for (let y = 0; y <= 4; y++) {
            for (let x = 0; x <= 4; x++) out.push(mixRgb(mixRgb(tl, tr, x / 4), mixRgb(bl, br, x / 4), y / 4));
        }
        return { rgb: out, tone: false };
    }
    return { rgb: [page], tone: true };
}

/** The muted text's shade on a canvas with a pattern or a photo behind it, per
 *  mode (index.css puts light mode's on the canvas). Light mode's own muted
 *  shade (500) has almost no room: 4.64:1 on the white tint's page, so a veil
 *  that keeps it at AA over the drawing hides nearly all of it, and Strength
 *  barely changes what shows. One shade darker (600, 6.89:1 there) has the
 *  room dark mode's 400 has (7.02:1 on its page), so the same Strength shows
 *  alike in both modes. */
export const CANVAS_MUTED = { light: '600', dark: '400' } as const satisfies Record<ThemeMode, Rung>;

/** Share of the pattern the veil over a reading column hides, per mode
 *  (`index.css` `.page-canvas`, kept in step by `page-pattern-gates`). Set by
 *  the text it lies under: muted text (`CANVAS_MUTED`) keeps AA over the
 *  strongest stroke in every shipped tint, with room to spare in both modes,
 *  so both columns let the same share of the drawing through. */
export const LANE_VEIL = { light: 0.8, dark: 0.8 } as const;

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
 *  from NARROW_VEIL_FLOOR up to the column's LANE_VEIL (up to all of it for a
 *  chosen colour), that keeps muted text
 *  readable over the strongest stroke (AA, or within 3% of what it has on the
 *  plain page when that is under AA). Muted text has the room for it on most
 *  pages, so the veil stays at or near the floor; a pale coloured tint at a
 *  high Strength needs a little more. */
export function narrowVeil(
    mode: ThemeMode, tint: string, strength: number, colour: PatternColour = DEFAULT_PATTERN_COLOUR, custom?: CustomDesign,
): number {
    return veilFrom(mode, tint, inkAt(mode, tint, strength).opacity, inksOf(mode, tint, colour, custom), NARROW_VEIL_FLOOR);
}

/** The veil over a wide canvas's reading column: LANE_VEIL, or more when a
 *  chosen colour is harsher on muted text than the page's own shade. */
export function laneVeil(
    mode: ThemeMode, tint: string, strength: number, colour: PatternColour = DEFAULT_PATTERN_COLOUR, custom?: CustomDesign,
): number {
    const inks = inksOf(mode, tint, colour, custom);
    return inks.tone ? LANE_VEIL[mode] : veilFrom(mode, tint, inkAt(mode, tint, strength).opacity, inks, LANE_VEIL[mode]);
}

/** The least veil from `floor` that keeps muted text readable over the
 *  strongest stroke of every ink the choice draws with, at `opacity` (AA, or
 *  within 3% of what it has on the plain page when that is under AA). Tone on
 *  tone stops at the column's LANE_VEIL, as it always has; a chosen colour may
 *  need more. The muted text is the shade the canvas shows (`CANVAS_MUTED`). */
function veilFrom(mode: ThemeMode, tint: string, opacity: number, inks: InkSet, floor: number): number {
    const ramp = themeRamp(mode, tint);
    const page = rgbOf(ramp[mode === 'dark' ? '900' : '100']);
    const muted = rgbOf(ramp[CANVAS_MUTED[mode]]);
    const strokes = inks.rgb.map(ink => mixRgb(page, ink, opacity));
    const plain = contrastOf(muted, page);
    const top = Math.round((inks.tone ? LANE_VEIL[mode] : 1) * 100);
    for (let step = Math.round(floor * 100); step < top; step++) {
        const fine = strokes.every(stroke => {
            const over = contrastOf(muted, mixRgb(stroke, page, step / 100));
            return plain < 4.5 ? over >= plain * 0.97 : over >= 4.5;
        });
        if (fine) return step / 100;
    }
    return top / 100;
}

/** The CSS background for a pattern, or null for none. Every theme repaint
 *  asks for it (and a slider drag asks once per step), so the last few are
 *  kept: the same pattern, mode, tint, strength, spacing, size and colour is
 *  the same string. A gradient is one picture the size of the canvas
 *  (`patternGradientSvg`), so it also needs the tile's side in pixels. Your
 *  photo is a picture the server draws (`pagePhotoUrl`), not made here. */
export function pagePatternImage(
    id: PagePatternId, mode: ThemeMode, tint: string, strength: number,
    spacing: PatternSpacing = DEFAULT_PATTERN_SPACING, size: PatternSize = DEFAULT_PATTERN_SIZE,
    colour: PatternColour = DEFAULT_PATTERN_COLOUR, rootPx = 16, custom: CustomDesign = EMPTY_CUSTOM_DESIGN,
): string | null {
    if (id === 'none' || id === 'photo') return null;
    if (id === 'custom') return customImage(mode, tint, strength, custom, images, MAX_KEPT_IMAGES);
    const tilePx = colour.mode === 'gradient' ? Math.round(patternTileRem(spacing, size) * rootPx) : 0;
    const key = `${id}|${mode}|${tint}|${strength}|${spacing}|${size}|${colour.mode}|${colour.mode === 'solid' ? colour.solid : ''}|${colour.mode === 'gradient' ? `${colour.corners.join()}|${tilePx}` : ''}`;
    let image = images.get(key);
    if (image === undefined) {
        const { ink, opacity } = patternInk(mode, tint, strength, colour.mode === 'solid' ? colour.solid : undefined);
        image = svgDataUrl(colour.mode === 'gradient'
            ? patternGradientSvg(id, colour.corners, opacity, spacing, size, tilePx)
            : patternSvg(id, ink, opacity, spacing, size));
        if (images.size >= MAX_KEPT_IMAGES) images.delete(images.keys().next().value as string);
        images.set(key, image);
    }
    return image;
}

const images = new Map<string, string>();
const MAX_KEPT_IMAGES = 40;

/** Your design's picture at any strength (a glide too), kept in `cache`; null
 *  while it holds no shapes, so an empty design draws a plain page. */
function customImage(
    mode: ThemeMode, tint: string, strength: number, custom: CustomDesign,
    cache: Map<string, string>, most: number,
): string | null {
    if (custom.marks.length === 0) return null;
    const { ink, opacity } = inkAt(mode, tint, strength);
    const key = `custom|${ink}|${opacity}|${storedCustomDesign(custom)}`;
    let image = cache.get(key);
    if (image === undefined) {
        image = svgDataUrl(customDesignSvg(custom, ink, opacity));
        if (cache.size >= most) cache.delete(cache.keys().next().value as string);
        cache.set(key, image);
    }
    return image;
}

/** The spacing a glide draws between two levels goes in fiftieths of a level:
 *  at the default size and 100% interface a fiftieth moves a shape at the
 *  tile's far edge by 1.3 px between the default and the level above, and by
 *  3.5 px between the two widest, less than a frame of the glide moves it; and
 *  a glide that comes back over the same ground (a wiggle) reuses pictures the
 *  browser has already decoded. Measured in Edge, a new picture every frame
 *  took 12 ms a frame; reused pictures 6 ms, as fast as a page standing still.
 *  A division, not a multiple of 0.02, so a level comes out whole. */
const FRAMES_PER_SPACING_LEVEL = 50;

/** The frame pictures made lately, by what they draw. Kept apart from the
 *  resting pictures (`images`), which a glide would otherwise push out. */
const frames = new Map<string, string>();
const MAX_KEPT_FRAMES = 160;

/** Where a frame stands between the stops, and its tile's side in rem: at a
 *  stop the resting tile, between stops the side drawn there. */
function frameTile(spacing: number, size: number): { at: number; z: number; tileRem: number } {
    const at = Math.round(inRange(spacing, MIN_PATTERN_SPACING, MAX_PATTERN_SPACING) * FRAMES_PER_SPACING_LEVEL) / FRAMES_PER_SPACING_LEVEL;
    const z = inRange(size, MIN_PATTERN_SIZE, MAX_PATTERN_SIZE);
    const stop = at % PATTERN_SPACING_STEP === 0 && z % PATTERN_SIZE_STEP === 0;
    return { at, z, tileRem: stop ? patternTileRem(at, z) : Math.round(tileRemOf(sideAt(at), z) * 1000) / 1000 };
}

/** The spacing and size a frame of a glide draws: each takes the value it
 *  glides to once that value alone moves the tile by under one device pixel.
 *  Painted in whole device pixels, the last stretch of a glide otherwise held
 *  one tile for about a tenth of a second and then stepped a pixel onto the
 *  resting one (18 of 432 one-level glides; Size 7 to 8 at 1x: 976 px for
 *  117 ms, then 977). Landing on it while the glide still moves leaves nothing
 *  to step at rest. The target is measured as it is drawn (a drag aims between
 *  stops), and each value on its own, since a Size and a Spacing moving
 *  opposite ways can nearly cancel in the tile while their drawings differ. */
export function frameLevels(
    spacing: number, size: number, aimSpacing: number, aimSize: number, rootPx: number, dpr: number,
): { spacing: number; size: number } {
    const px = rootPx * (dpr > 0 ? dpr : 1);
    const target = frameTile(aimSpacing, aimSize).tileRem;
    const near = (tileRem: number) => Math.abs(tileRem - target) * px < 1;
    return {
        spacing: near(frameTile(spacing, aimSize).tileRem) ? aimSpacing : spacing,
        size: near(frameTile(aimSpacing, size).tileRem) ? aimSize : size,
    };
}

/** One frame of the page gliding from one setting to the next: the picture,
 *  the tile's side in rem and both veils, for any strength, spacing and size in
 *  their ranges (store.ts `glidePattern`). At a stop it draws what
 *  `pagePatternImage`, `patternTileRem` and the veils give. */
export function patternFrame(
    id: TilePatternId | 'custom', mode: ThemeMode, tint: string,
    strength: number, spacing: number, size: number, colour: PatternColour, rootPx: number,
    custom: CustomDesign = EMPTY_CUSTOM_DESIGN,
): { image: string; tileRem: number; narrow: number; lane: number } {
    if (id === 'custom') {
        // Only the strength glides: the design is one picture with no tile.
        return {
            image: customImage(mode, tint, strength, custom, frames, MAX_KEPT_FRAMES) ?? 'none',
            tileRem: 0,
            narrow: narrowVeil(mode, tint, strength, colour, custom),
            lane: laneVeil(mode, tint, strength, colour, custom),
        };
    }
    const { at, z, tileRem } = frameTile(spacing, size);
    const { ink, opacity } = inkAt(mode, tint, strength, colour.mode === 'solid' ? colour.solid : undefined);
    // A gradient draws the tile in whole pixels inside one canvas-sized
    // picture, as the resting picture does, so a size glide makes one picture
    // per pixel and not one per frame.
    const tilePx = colour.mode !== 'gradient' ? 0 : Math.round(tileRem * rootPx);
    // The line is drawn with the nearest quarter level's stroke: it differs
    // from the exact one by at most 3% of its width, and so a size glide,
    // which the stylesheet scales, keeps one picture for a quarter of a level
    // instead of asking for a new one nearly every frame.
    const lineSize = inRange(Math.round(z * 4) / 4, MIN_PATTERN_SIZE, MAX_PATTERN_SIZE);
    const colourKey = `${colour.mode}|${colour.mode === 'solid' ? colour.solid : ''}|${colour.mode === 'gradient' ? colour.corners.join() : ''}`;
    const key = `${id}|${ink}|${opacity}|${at}|${lineSize}|${colourKey}|${tilePx}`;
    let image = frames.get(key);
    if (image === undefined) {
        image = svgDataUrl(colour.mode === 'gradient'
            ? patternGradientSvg(id, colour.corners, opacity, at, lineSize, tilePx)
            : patternSvg(id, ink, opacity, at, lineSize));
        if (frames.size >= MAX_KEPT_FRAMES) frames.delete(frames.keys().next().value as string);
        frames.set(key, image);
    }
    // The veils follow the drawn opacity, which moves in hundredths.
    const veilKey = `${mode}|${tint}|${opacity}|${colourKey}`;
    let veils = frameVeils.get(veilKey);
    if (!veils) {
        veils = { narrow: narrowVeil(mode, tint, strength, colour), lane: laneVeil(mode, tint, strength, colour) };
        if (frameVeils.size >= MAX_KEPT_FRAMES) frameVeils.delete(frameVeils.keys().next().value as string);
        frameVeils.set(veilKey, veils);
    }
    return { image, tileRem, ...veils };
}

const frameVeils = new Map<string, { narrow: number; lane: number }>();

/** The tile's side as `--page-pattern-size` takes it, in whole device pixels,
 *  for the frames of a glide and the page at rest alike, so the glide's last
 *  frame and the resting page draw the same tile. A tile a fraction of a pixel
 *  wide is also repeated on a slower path: measured in Edge, that cost a 36 ms
 *  frame every few seconds of a drag, and whole pixels drew as fast as a page
 *  standing still. */
export function patternTileCss(tileRem: number, rootPx: number, dpr: number): string {
    const d = dpr > 0 ? dpr : 1;
    return `${Math.round(tileRem * rootPx * d) / d}px`;
}

// ---- Your photo ------------------------------------------------------------------
//
// The learner's own photo behind the page (Settings → General → Appearance →
// Background → Your photo). The server keeps it and draws it in the look
// picked (server/pagePhoto.js, server/pagePhotoLooks.js); this side names the
// picture by its URL and works out the veils. Strength is the page colour laid
// over the whole photo (`--page-photo-hide`, index.css), so moving the slider
// never asks the server for anything.

export const PHOTO_LOOKS = ['original', 'soft', 'tinted', 'lines', 'waves', 'dots'] as const;
export type PhotoLook = typeof PHOTO_LOOKS[number];
/** The looks drawn in an ink, which the Colour switch picks. */
export const INK_LOOKS: readonly PhotoLook[] = ['tinted', 'lines', 'waves', 'dots'];
export const PHOTO_LOOK_NAMES: Record<PhotoLook, string> = {
    // Not the Original key: in Japanese and Chinese it reads as the original text.
    original: k('Unchanged'), soft: k('Soft'), tinted: k('Tinted'), lines: k('Lines'),
    waves: k('Waves'), dots: k('Dots'),
};

/** The photo the setting names (`page_pattern_photo`): the id the upload
 *  returned, '' for none, and its look. */
export interface PagePhoto { id: string; look: PhotoLook }
export const NO_PAGE_PHOTO: PagePhoto = { id: '', look: 'original' };
const PHOTO_ID = /^[a-f0-9]{64}$/;

export function clampPagePhoto(value: unknown): PagePhoto {
    let v = value;
    if (typeof v === 'string') {
        try { v = JSON.parse(v); } catch { return NO_PAGE_PHOTO; }
    }
    if (!v || typeof v !== 'object') return NO_PAGE_PHOTO;
    const o = v as Record<string, unknown>;
    return {
        id: typeof o.id === 'string' && PHOTO_ID.test(o.id) ? o.id : '',
        look: (PHOTO_LOOKS as readonly unknown[]).includes(o.look) ? o.look as PhotoLook : NO_PAGE_PHOTO.look,
    };
}

export const storedPagePhoto = (photo: PagePhoto) => JSON.stringify({ id: photo.id, look: photo.look });

/** How much of the photo shows, 0 to 1, at a strength level (or between two,
 *  in a glide): a trace at 1, nearly the photo itself at 10, in finer steps at
 *  the faint end, where a little more of a picture shows a lot. */
export function photoShown(strength: number): number {
    const s = (inRange(strength, MIN_PATTERN_STRENGTH, MAX_PATTERN_STRENGTH) - MIN_PATTERN_STRENGTH) / (MAX_PATTERN_STRENGTH - MIN_PATTERN_STRENGTH);
    return Math.round((0.05 + 0.85 * s ** 1.4) * 1000) / 1000;
}

/** The share of the photo the page colour hides, for `--page-photo-hide`. */
export const photoHide = (strength: number) => Math.round((1 - photoShown(strength)) * 1000) / 1000;

/** The width the page asks the photo for: 2560 only where a screen would show
 *  those pixels (the server draws each look at most as wide as it gains from). */
export function photoWidthFor(screenLongSide: number, dpr: number): number {
    return screenLongSide * (dpr > 0 ? dpr : 1) > 1600 ? 2560 : 1280;
}

const bareHex = (hex: string) => hex.replace('#', '').toLowerCase();

/** The inks an ink look draws with: the page's own shade, one colour, or the
 *  gradient's four corners. */
function photoInks(mode: ThemeMode, tint: string, colour: PatternColour): string[] {
    if (colour.mode === 'solid') return [colour.solid];
    if (colour.mode === 'gradient') return [...colour.corners];
    return [patternInk(mode, tint, MIN_PATTERN_STRENGTH).ink];
}

/** The server's LOOKS_VERSION (server/pagePhoto.js): a look drawn anew gets
 *  a new address, which no browser has kept. */
export const PHOTO_LOOKS_VERSION = 2;

/** The address of the photo drawn in its look, for a mode, a tint, a colour
 *  and a width; null with no photo. The address names everything drawn into
 *  the picture, so the browser keeps each one for good. `draft` asks for one
 *  the server draws and does not keep: a colour still being dragged. */
export function pagePhotoUrl(photo: PagePhoto, mode: ThemeMode, tint: string, colour: PatternColour, width: number, draft = false): string | null {
    if (!photo.id) return null;
    const query = new URLSearchParams({ w: String(width), v: String(PHOTO_LOOKS_VERSION) });
    if (INK_LOOKS.includes(photo.look)) {
        query.set('dark', mode === 'dark' ? '1' : '0');
        query.set('page', bareHex(themeRamp(mode, tint)[mode === 'dark' ? '900' : '100']));
        query.set('ink', photoInks(mode, tint, colour).map(bareHex).join('-'));
        if (draft) query.set('draft', '1');
    }
    return `/api/page-photo/${photo.id}/${photo.look}?${query}`;
}

/** Greys from black to white, for the veils over a photo, which can put any
 *  colour under the text: contrast follows lightness, and a grey of each
 *  lightness stands near enough for every colour of it. */
const PHOTO_GREYS: number[][] = Array.from({ length: 18 }, (_, i) => [i * 15, i * 15, i * 15]);

/** The least share of the photo hidden behind a wide canvas's reading column:
 *  the pattern's, the same in both modes. */
export const PHOTO_LANE_VEIL = LANE_VEIL.dark;

/** The narrow canvas's veil and the reading column's over a photo, by the
 *  same rule as over a pattern: the least that keeps muted text readable over
 *  the darkest (in dark mode the lightest) the photo can be where it shows. */
export function photoVeils(
    mode: ThemeMode, tint: string, strength: number, photo: PagePhoto, colour: PatternColour,
): { narrow: number; lane: number } {
    const shown = photoShown(strength);
    const inks: InkSet = INK_LOOKS.includes(photo.look)
        ? { rgb: inksOf(mode, tint, colour).rgb, tone: false }
        : { rgb: PHOTO_GREYS, tone: false };
    return {
        narrow: veilFrom(mode, tint, shown, inks, NARROW_VEIL_FLOOR),
        lane: veilFrom(mode, tint, shown, inks, PHOTO_LANE_VEIL),
    };
}
