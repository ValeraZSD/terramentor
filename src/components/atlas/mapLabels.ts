/**
 * Label placement for the atlas canvas.
 *
 * Split out of the map component because this is the part of the map that can be
 * *wrong on purpose*: a name that lands on the wrong place, or gets cut to
 * "Ne…", is a rendering decision with no exception to catch it, and the browser
 * tools are not always available to look at one. Nothing here touches React or
 * the camera — it takes a 2D context and screen coordinates — so a script can
 * draw the real placement to a file and a person can check it.
 *
 * The rules, in one place:
 *  • Text is measured, never counted. A fixed "34 characters then …" is a guess
 *    about how wide a character is: it throws away room on a wide screen and
 *    still overflows a narrow bubble.
 *  • A label that would collide with one already painted is dropped, not moved.
 *    The caller controls priority by painting in order — biggest region first,
 *    and region names after the topic names, so they win the ground they need.
 *  • A region's name is ALWAYS centred on its bubble, and may overflow it. It
 *    is a name FOR the circle, the way a place name sits across a country on a
 *    paper map — the middle is the widest path available and the one position
 *    that cannot be read as belonging to the circle next door. Placing it
 *    beside the bubble instead put names on their neighbours; only placing it
 *    inside when it fitted meant the small bubbles — most of the map — never
 *    got a name at all.
 *  • Which means a name may be wrapped and, if it still does not fit the lines
 *    it is given, cut. That is the trade centring buys, and it is the right way
 *    round: a cut name still says which region this is, a missing one says
 *    nothing.
 *  • That last rule applies to COLLISIONS too. A name that hits something
 *    already painted is not simply dropped: a region gets a ladder of
 *    attempts (smaller size, narrower wrap), each one asking for less room
 *    than the last, and only gives up when even the smallest legible version
 *    has nowhere to go. Dropping at the first collision leaves large regions
 *    unnamed.
 *  • An INVISIBLE label reserves nothing. Alpha is a caller's fade, and a fade
 *    that has reached zero is not a label; painting its box into the collision
 *    list would let faded-out region names blank the topic names underneath
 *    them.
 */
import type { NameLayout } from './topicNames';

export interface LabelStyle {
    size: number;
    weight: number;
    alpha: number;
}

export interface Labeller {
    /** One line, ellipsized to `maxWidth`. Returns false if it was dropped. */
    label: (
        text: string, cx: number, cy: number, style: LabelStyle, maxWidth: number,
        align?: 'baseline' | 'middle',
    ) => boolean;
    /** Wrapped into up to `maxLines`, centred on the point, or with
     *  `anchor: 'bottom'` standing on it ('top': hanging from it). Returns false if it was dropped.
     *  `mark` is the spot the name points at: it must be free as well, and
     *  is kept clear with the name, so no name hides another's dot. */
    wrapLabel: (
        text: string, cx: number, cy: number, style: LabelStyle, maxWidth: number,
        maxLines?: number, anchor?: 'middle' | 'bottom' | 'top', mark?: Box,
        /** Refuse a place the name may not cover. */
        clear?: (box: Box) => boolean,
    ) => boolean;
    /** The name whole in one line, in two and in three, each as narrow as it
     *  goes; fewer when it has fewer words. */
    layouts: (text: string, style: Pick<LabelStyle, 'size' | 'weight'>) => readonly NameLayout[];
    /** One of those, its middle on the point, if that ground is free. `mark` and `clear` as in `wrapLabel`. */
    placeLayout: (layout: NameLayout, cx: number, cy: number, style: LabelStyle, mark?: Box, clear?: (box: Box) => boolean) => boolean;
    /** A region name, centred on its bubble — overflowing it if it must. */
    placeRegion: (
        text: string, cx: number, cy: number, radius: number, style: LabelStyle,
        opts?: { maxLines?: number; minSize?: number; /** Refuse a place the name may not stand in. */ fits?: (box: Box) => boolean },
    ) => Box | null;
    /** Where that name would stand at its full size, taking no ground. */
    regionBox: (text: string, radius: number, style: LabelStyle, maxLines?: number) => (cx: number, cy: number) => Box | null;
    /** Whether a name could still be placed in this box. */
    free: (box: Box) => boolean;
    /** Keep a box clear of every name placed after it, painting nothing: the
     *  replay's head, which is drawn over everything and must not be printed
     *  across. */
    reserve: (x0: number, y0: number, x1: number, y1: number) => void;
    /**
     * Paint everything placed so far, in the order it was placed.
     *
     * Only meaningful with `defer`, where placing a label reserves its ground
     * and returns immediately, and NOTHING is painted until this is called —
     * which is how text ends up over the map rather than inside it. A caller
     * that does not defer has already painted and this does nothing.
     *
     * A name that touches `under` is left out and every other one stays where
     * it is: that is the card following the pointer, and pointing at a map must
     * not rearrange it.
     */
    flush: (under?: Box | null) => void;
}

export type Box = { x0: number; y0: number; x1: number; y1: number };

/**
 * How far past its bubble a name may run, as a share of the diameter. A name
 * is allowed to overflow — a small region is still a region and still needs
 * naming — but not so far that it reads as a caption for the whole area.
 */
const OVERFLOW = 1.9;
/** Nothing narrower than this is worth wrapping into; below it, one line. */
const MIN_WRAP_WIDTH = 96;
/**
 * Below this the label is not faint, it is absent — so it must not reserve the
 * ground a visible label could have used. The caller's fade ramps are the ones
 * that reach zero here, and a box pushed at alpha 0 is a hole in the map with
 * nothing to show for it.
 */
export const VISIBLE_ALPHA = 0.04;
/** A country's name in more lines than this is a column of words. */
const MOST_LINES = 3;
/**
 * The ladder a region name climbs down when the centre it wants is taken:
 * `size` scales the type, `room` the width it wraps into (a narrower wrap is a
 * taller, thinner box, which often fits between two neighbours where a wide one
 * cannot), `lines` allows that extra height. Each rung asks for less than the
 * one above. The last rung is a genuinely small name — still readable, still
 * saying which region this is, which is the whole argument for having one.
 */
const ATTEMPTS: { size: number; room: number; lines: number }[] = [
    { size: 1, room: 1, lines: 0 },
    { size: 1, room: 0.68, lines: 1 },
    { size: 0.84, room: 0.8, lines: 1 },
    { size: 0.7, room: 0.62, lines: 2 },
];
/**
 * The map's type metrics, in ONE place because there are two surfaces drawing
 * them — the plane and the sphere — and a floor that disagrees between the two
 * is a map that is legible depending on which way you look at the library.
 *
 * `MIN_LABEL_PX` is the same floor the rest of the app defends (a floor is a
 * SIZE in px, never a scale): below it a name is not faint, it is unreadable, so
 * a name that cannot be drawn at least this big is DROPPED rather than shrunk.
 * It was 9 here, which reached the reader at 9 px on both surfaces.
 */
export const MIN_LABEL_PX = 12;
/** A region name never grows past this, however big its bubble. */
export const MAX_NAME_PX = 17;
/** A topic's own name is drawn at the floor: it is the densest text on the map. */
export const TOPIC_NAME_PX = 12;
/** A bubble smaller than this radius (screen px) gets no name at all. */
export const MIN_NAMED_RADIUS = 7;
/** How fast a topic name's own fade eases, per frame. */
export const NAME_EASE = 0.16;

/**
 * `ui_scale` (80–160%) scales the app's root font size, and a canvas is not laid
 * out by the document — so unless the map ASKS, it is the one surface that
 * ignores the setting entirely (the widget sandbox is handed the same number for
 * the same reason). Read once where the device pixel ratio is read, since both
 * change for the same reasons, and cached because `getComputedStyle` in a draw
 * loop is a style recalculation per frame.
 */
let rootScale = 1;
export function refreshRootFontScale(): number {
    try {
        const px = parseFloat(getComputedStyle(document.documentElement).fontSize);
        if (px > 0) rootScale = Math.min(2.5, Math.max(0.5, px / 16));
    } catch { /* no document (a render script): 1 is right */ }
    return rootScale;
}
/** The reader's own px for a size expressed at 100%. */
export const labelPx = (px: number) => Math.round(px * rootScale);

/** The clear space kept between two names one above the other, at 100%. */
export const LABEL_GAP_Y = 5;

/** How close a point's name may come to the side of the map, in px. */
const EDGE_PX = 2;
/** How far inside its slid name a point must still stand, in px: the name has
 *  to be over its own dot, or it reads as the neighbour's. */
const SLIDE_KEEP_PX = 8;

/** What a name has going for it when two names want the same ground. */
export interface LabelClaim {
    /** The place the reader picked. */
    selected: boolean;
    /** The place under the pointer, or the replay's head. */
    focus: boolean;
    /** Left at full strength by a search or a traced course (everything is,
     *  when neither is on). */
    undimmed: boolean;
    /** How big the place is; the last word. */
    size: number;
}

/**
 * The order names are offered to the labeller, which keeps the FIRST box
 * placed — so this order is the collision rule: the place the reader picked,
 * then the one under the pointer, then what a search or a traced course left
 * standing, and only then the bigger place. Size alone let a big region's name
 * push the one the reader had just searched for off the map.
 */
export function labelOrder(a: LabelClaim, b: LabelClaim): number {
    const rank = (c: LabelClaim) => (c.selected ? 4 : 0) + (c.focus ? 2 : 0) + (c.undimmed ? 1 : 0);
    return rank(b) - rank(a) || b.size - a.size;
}

/**
 * Text widths, by font and text. Every frame of a drag measures every name it
 * tries to place, often several times over while wrapping and shortening it,
 * and the same names come round at the same sizes on the next frame. Kept per
 * font, so a change of size or weight is measured afresh. The font is the
 * string the caller SET, passed in: reading `ctx.font` back has the browser
 * serialise it on every read, which cost more than the measuring it saved.
 */
const widths = new Map<string, Map<string, number>>();
let widthCount = 0;
/** Past this many the cache starts over rather than grow without end. */
const WIDTHS_MAX = 20_000;

/** The width of `text` in `font`, which must be the font `ctx` is set to. */
export function textWidth(ctx: CanvasRenderingContext2D, font: string, text: string): number {
    let inFont = widths.get(font);
    if (!inFont) {
        inFont = new Map();
        widths.set(font, inFont);
    }
    let w = inFont.get(text);
    if (w === undefined) {
        if (widthCount >= WIDTHS_MAX) {
            widths.clear();
            widthCount = 0;
            inFont = new Map();
            widths.set(font, inFont);
        }
        w = ctx.measureText(text).width;
        inFont.set(text, w);
        widthCount++;
    }
    return w;
}

/**
 * Wrapped names, by font, room, line budget and text. Wrapping a name is a
 * measure per word and a string per try, and a frame of a pinch tries every
 * topic name on screen: on a phone that was a third of the frame, for the
 * answer it gave the frame before. The room a topic name gets is the same on
 * every frame of one window size, so these hit; a region's room follows its
 * size on screen, so those are worked out again while a zoom changes it.
 */
const wraps = new Map<string, readonly string[]>();
/** Past this many the cache starts over rather than grow without end. */
const WRAPS_MAX = 8_000;
/** Whole wraps of region names, by font and room: a country's room changes by a
 *  hair on every frame of a turn, so it is rounded up to a step of `ROOM_STEP`. */
const wholes = new Map<string, readonly string[]>();
const ROOM_STEP = 4;
/** A topic's name in one, two and three lines, by font and text: asked for every
 *  name on screen each time the map comes to rest. */
const layoutsOf = new Map<string, readonly NameLayout[]>();

export function createLabeller(
    ctx: CanvasRenderingContext2D,
    { width, height, ink, halo, defer = false }: {
        width: number; height: number; ink: string; halo: string;
        /**
         * Reserve the ground now, paint on `flush()`.
         *
         * A map paints its bubbles, then its dots, then its text — but the text
         * has to be PLACED while the dots are being worked out, because that is
         * when the caller knows which names matter. Without this, the labels
         * placed early (a region's name, the topic a replay is arriving at) were
         * painted early too, and every dot drawn afterwards went over the top of
         * them.
         */
        defer?: boolean;
    },
): Labeller {
    const boxes: Box[] = [];
    const queued: { lines: readonly string[]; cx: number; box: Box; style: LabelStyle }[] = [];

    /** The font the next measure or paint is in. Every measure below runs
     *  after a `setFont` in the same call. */
    let font = '';
    /** The font last handed to the context. Setting `ctx.font` makes the
     *  browser parse the string, and with the widths cached most labels never
     *  measure at all, so the context is told only when it is about to be
     *  used. Forgotten at the start of every call and of `flush`, because the
     *  caller may have set its own font, or `restore()`d one, in between. */
    let applied = '';
    const setFont = (size: number, weight: number) => {
        font = `${weight} ${size}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
    };
    const useFont = () => {
        if (applied !== font) { ctx.font = font; applied = font; }
    };
    const measure = (text: string) => {
        if (!font) return ctx.measureText(text).width;
        const inFont = widths.get(font);
        const known = inFont?.get(text);
        if (known !== undefined) return known;
        useFont();
        return textWidth(ctx, font, text);
    };

    const ellipsize = (text: string, maxWidth: number) => {
        if (measure(text) <= maxWidth) return text;
        let lo = 0, hi = text.length;
        while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            if (measure(`${text.slice(0, mid)}…`) <= maxWidth) lo = mid;
            else hi = mid - 1;
        }
        return lo > 0 ? `${text.slice(0, lo).trimEnd()}…` : '';
    };

    /** Greedy wrap into at most `maxLines`; whatever is left over is ellipsized. */
    const wrap = (text: string, maxWidth: number, maxLines: number): readonly string[] => {
        const key = font ? `${font}\u0001${maxWidth}\u0001${maxLines}\u0001${text}` : '';
        const known = key ? wraps.get(key) : undefined;
        if (known) return known;
        const lines = wrapNow(text, maxWidth, maxLines);
        if (key) {
            if (wraps.size >= WRAPS_MAX) wraps.clear();
            wraps.set(key, lines);
        }
        return lines;
    };
    const wrapNow = (text: string, maxWidth: number, maxLines: number) => {
        const words = text.split(' ').filter(Boolean);
        const lines: string[] = [];
        let line = '';
        for (let i = 0; i < words.length; i++) {
            const next = line ? `${line} ${words[i]}` : words[i];
            if (!line || measure(next) <= maxWidth) { line = next; continue; }
            if (lines.length + 1 === maxLines) {
                line = ellipsize(`${line} ${words.slice(i).join(' ')}`, maxWidth);
                break;
            }
            lines.push(line);
            line = words[i];
        }
        if (line) lines.push(ellipsize(line, maxWidth));
        return lines.filter(Boolean);
    };

    /**
     * The name whole in at most `maxLines`, in the least room from `room` up
     * that holds it: a name is whole or absent, never "Debugging with
     * Breakpo…". Its longest word always gets the room it needs, and a name of
     * many words gets a wider block instead of a fourth line.
     */
    const wrapWhole = (name: string, room: number, maxLines: number): readonly string[] => {
        const steps = Math.ceil(room / ROOM_STEP), key = `${font}|${steps}|${maxLines}|${name}`;
        const known = wholes.get(key);
        if (known) return known;
        const lines = wrapWholeNow(name, steps * ROOM_STEP, maxLines);
        if (wholes.size >= WRAPS_MAX) wholes.clear();
        wholes.set(key, lines);
        return lines;
    };
    const wrapWholeNow = (name: string, room: number, maxLines: number): string[] => {
        const all = measure(name);
        // One line is better than two when the whole name fits on one: a
        // wrapped name is harder to read and takes more of the map.
        if (all <= room) return [name];
        for (let r = Math.max(room, ...name.split(' ').map(measure)); r < all; r *= 1.15) {
            const lines = wrapNow(name, r, maxLines);
            if (name.endsWith('…') || !lines.some(l => l.endsWith('…'))) return lines;
        }
        return [name];
    };

    /** Where these lines would land. Assumes the font is already set. */
    const boxOf = (lines: readonly string[], cx: number, cy: number, size: number, align: 'baseline' | 'middle') => {
        const lh = size * 1.16;
        const w = Math.max(...lines.map(l => measure(l)));
        const top = align === 'middle' ? cy - (lh * lines.length) / 2 : cy - size * 0.85;
        return { x0: cx - w / 2 - 3, y0: top, x1: cx + w / 2 + 3, y1: top + lh * lines.length };
    };

    const free = (box: Box) => {
        if (box.x1 < 0 || box.x0 > width || box.y1 < 0 || box.y0 > height) return false;
        // Two names stacked edge to edge read as ONE name ("Matrix Methods"
        // straight over "Logic, Proofs, and"), so a box also keeps a gap
        // above and below it; sideways the 3px each box carries already does.
        const gap = labelPx(LABEL_GAP_Y);
        for (const b of boxes) {
            if (box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 + gap && box.y1 + gap > b.y0) return false;
        }
        return true;
    };

    /** Whether a name covers this mark. Asked without the gap names keep from
     *  each other: a dot only has to stay uncovered, and its name stands right
     *  beside it. */
    const covered = (m: Box) => boxes.some(b => m.x0 < b.x1 && m.x1 > b.x0 && m.y0 < b.y1 && m.y1 > b.y0);

    /** Put the ink down. The font is set here, not assumed, because a deferred
     *  label is painted long after the call that measured it. */
    const render = (lines: readonly string[], cx: number, box: Box, style: LabelStyle) => {
        setFont(style.size, style.weight);
        useFont();
        const lh = style.size * 1.16;
        ctx.globalAlpha = style.alpha;
        ctx.textAlign = 'center';
        ctx.lineJoin = 'round';
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = halo;
        ctx.fillStyle = ink;
        for (let i = 0; i < lines.length; i++) {
            const baseline = box.y0 + i * lh + style.size * 0.85;
            ctx.strokeText(lines[i], cx, baseline);
            ctx.fillText(lines[i], cx, baseline);
        }
        ctx.globalAlpha = 1;
    };

    /**
     * Take the ground and, unless the caller is deferring, paint it now.
     *
     * The ground is taken either way and at the moment of the call, because
     * that is what decides which of two labels wanting the same place gets it —
     * deferring changes WHEN a label is drawn, never WHETHER.
     */
    const draw = (lines: readonly string[], cx: number, box: Box, style: LabelStyle) => {
        boxes.push(box);
        if (defer) queued.push({ lines, cx, box, style: { ...style } });
        else render(lines, cx, box, style);
        return true;
    };

    const paint = (
        lines: readonly string[], cx: number, cy: number, style: LabelStyle,
        align: 'baseline' | 'middle',
    ) => {
        if (!lines.length || style.alpha < VISIBLE_ALPHA) return false;
        const box = boxOf(lines, cx, cy, style.size, align);
        return free(box) && draw(lines, cx, box, style);
    };

    const label: Labeller['label'] = (text, cx, cy, style, maxWidth, align = 'baseline') => {
        applied = '';
        setFont(style.size, style.weight);
        return paint([ellipsize(text, maxWidth)], cx, cy, style, align);
    };

    const wrapLabel: Labeller['wrapLabel'] = (text, cx, cy, style, maxWidth, maxLines = 2, anchor = 'middle', mark, clear) => {
        if (style.alpha < VISIBLE_ALPHA) return false;
        applied = '';
        setFont(style.size, style.weight);
        // A name whose every possible box is off the map cannot be placed, so
        // it is not wrapped to find that out. No line is wider than the room
        // or the whole name (a first word wider than the room keeps its line).
        const reachY = style.size * 1.16 * maxLines;
        if (cy + reachY < 0 || cy - reachY > height) return false;
        if (cx + maxWidth / 2 + 3 < 0 || cx - maxWidth / 2 - 3 > width) {
            const reachX = Math.max(maxWidth, measure(text)) / 2 + 3;
            if (cx + reachX < 0 || cx - reachX > width) return false;
        }
        const lines = wrap(text, maxWidth, maxLines);
        if (!lines.length) return false;
        // Held by its bottom edge, a second line grows the name upward, away
        // from what it is above, instead of half a line down onto it.
        const tall = (style.size * 1.16 * lines.length) / 2;
        const mid = anchor === 'bottom' ? cy - tall : anchor === 'top' ? cy + tall : cy;
        // Whole or not at all: a name cut by the edge of the map is half a
        // name. One that runs off the side slides back in as long as it still
        // stands over its own point; past that it is dropped.
        const box = boxOf(lines, cx, mid, style.size, 'middle');
        const dx = box.x0 < EDGE_PX ? EDGE_PX - box.x0 : box.x1 > width - EDGE_PX ? width - EDGE_PX - box.x1 : 0;
        const shifted = { ...box, x0: box.x0 + dx, x1: box.x1 + dx };
        // A name narrower than twice the margin keeps only its own middle.
        const keep = Math.min(SLIDE_KEEP_PX, (shifted.x1 - shifted.x0) / 2);
        if (cx < shifted.x0 + keep || cx > shifted.x1 - keep) return false;
        if (shifted.y0 < 0 || shifted.y1 > height) return false;
        if (!free(shifted)) return false;
        if (mark && covered(mark)) return false;
        if (clear && !clear(shifted)) return false;
        draw(lines, cx + dx, shifted, style);
        if (mark) boxes.push(mark);
        return true;
    };

    const layouts: Labeller['layouts'] = (text, style) => {
        applied = '';
        setFont(style.size, style.weight);
        const name = text.replace(/\s+/g, ' ').trim(), key = `${font}|${name}`;
        const known = layoutsOf.get(key);
        if (known) return known;
        const out: NameLayout[] = [], all = name ? measure(name) : 0;
        const words = name ? name.split(' ') : [], longest = Math.max(0, ...words.map(measure));
        for (let n = 1; n <= Math.min(MOST_LINES, words.length); n++) {
            let lines: string[] = [name];
            if (n > 1) for (let room = Math.max(longest, all / n); ; room *= 1.06) {
                lines = wrapNow(name, room, n);
                // Whole: the words are all there, none cut to make the room.
                if (room >= all || lines.join(' ') === name) break;
            }
            if (lines.length !== n) continue;
            const widths = lines.map(measure), lineH = style.size * 1.16;
            out.push({ lines, widths, w: Math.max(...widths) + 6, h: lineH * n, lineH });
        }
        if (layoutsOf.size >= WRAPS_MAX) layoutsOf.clear();
        layoutsOf.set(key, out);
        return out;
    };

    const placeLayout: Labeller['placeLayout'] = (layout, cx, cy, style, mark, clear) => {
        if (style.alpha < VISIBLE_ALPHA) return false;
        applied = '';
        const box = { x0: cx - layout.w / 2, y0: cy - layout.h / 2, x1: cx + layout.w / 2, y1: cy + layout.h / 2 };
        if (box.x0 < EDGE_PX || box.x1 > width - EDGE_PX || box.y0 < 0 || box.y1 > height) return false;
        if (!free(box) || (mark && covered(mark)) || (clear && !clear(box))) return false;
        draw(layout.lines, cx, box, style);
        if (mark) boxes.push(mark);
        return true;
    };

    /** Slide a name that would run off the edge of the map back into view. This
     *  is the one thing allowed to move it off its centre horizontally, and only
     *  at the screen edge: half a name is not a name, and on a phone the map is
     *  narrower than several of these. The same at the top and bottom edge: a
     *  name cut through its letters by the edge of the map is no more a name
     *  than half of one. Only for a region whose middle is in view; one further
     *  out would have its name pinned to the edge over its neighbour, so its
     *  name waits until the reader brings it in. */
    const slideIn = (box: Box, cy: number) => {
        const dx = box.x0 < 2 ? 2 - box.x0 : box.x1 > width - 2 ? width - 2 - box.x1 : 0;
        const inView = cy >= 0 && cy <= height;
        const sy = !inView ? 0 : box.y0 < 2 ? 2 - box.y0 : box.y1 > height - 2 ? height - 2 - box.y1 : 0;
        return { dx, x0: box.x0 + dx, y0: box.y0 + sy, x1: box.x1 + dx, y1: box.y1 + sy };
    };

    const regionBox: Labeller['regionBox'] = (text, radius, style, maxLines = 3) => {
        const name = text.replace(/\s+/g, ' ').trim();
        if (!name) return () => null;
        applied = '';
        setFont(style.size, style.weight);
        const lines = wrapWhole(name, Math.max(radius * OVERFLOW, MIN_WRAP_WIDTH), maxLines);
        const { x0, y0, x1, y1 } = boxOf(lines, 0, 0, style.size, 'middle');
        return (cx, cy) => {
            const { dx: _dx, ...box } = slideIn({ x0: cx + x0, y0: cy + y0, x1: cx + x1, y1: cy + y1 }, cy);
            return box;
        };
    };

    const placeRegion: Labeller['placeRegion'] = (
        text, cx, cy, radius, style, { maxLines = 3, minSize = labelPx(MIN_LABEL_PX), fits } = {},
    ) => {
        const name = text.replace(/\s+/g, ' ').trim();
        if (!name || style.alpha < VISIBLE_ALPHA) return null;
        applied = '';

        // Wrap to the bubble's own width where there is one to wrap to, and let
        // the result overflow. `radius * OVERFLOW` is wider than the circle on
        // purpose: the alternative — only naming a bubble whose name fits
        // inside it — leaves most of the map unnamed, because most regions are
        // small. A name that spills a little past its circle still points at
        // the circle it is centred on.
        const baseRoom = Math.max(radius * OVERFLOW, MIN_WRAP_WIDTH);
        const floor = Math.min(style.size, Math.max(minSize, 1));
        let lastSize = 0;

        for (const step of ATTEMPTS) {
            const size = Math.max(floor, Math.round(style.size * step.size));
            const room = Math.max(baseRoom * step.room, MIN_WRAP_WIDTH * step.room);
            // Once the ladder has hit the floor size there is nothing left to
            // give on type; a rung that only repeats the previous one is a
            // wasted measure pass over every region, every frame.
            if (size === lastSize && step.room >= 1) continue;
            lastSize = size;
            setFont(size, style.weight);

            // Not kept: the room follows the region's size on screen, which
            // changes every frame of a zoom, and each frame's answers would
            // push the topic names out of the cache.
            const lines = wrapWhole(name, room, Math.max(maxLines, Math.min(MOST_LINES, maxLines + step.lines)));

            const attempt = { ...style, size };
            const lh = size * 1.16;
            // Where the name may sit vertically. The centre is always tried
            // first and is nearly always where it lands. The alternatives are
            // offered only when the whole block fits INSIDE the circle, so a
            // nudged name is still unambiguously written across its own bubble
            // and can never be read as a caption for the neighbour it moved
            // towards — which is the trap that killed placing names beside
            // bubbles in the first place.
            const slack = radius - (lh * lines.length) / 2 - 2;
            const offsets = slack > 4 ? [0, -slack * 0.72, slack * 0.72] : [0];

            for (const dy of offsets) {
                const box = boxOf(lines, cx, cy + dy, size, 'middle');
                const { dx, ...shifted } = slideIn(box, cy);
                if (shifted.y0 < 0 || shifted.y1 > height) continue;
                // One long word can be wider than the map itself: smaller, or not at all.
                if (shifted.x0 < 0 || shifted.x1 > width) continue;
                if (free(shifted) && (!fits || fits(shifted))) { draw(lines, cx + dx, shifted, attempt); return shifted; }
            }
        }
        return null;
    };

    const flush: Labeller['flush'] = (under) => {
        // The caller has drawn, and usually `restore()`d, since the last call.
        applied = '';
        for (const item of queued) {
            const b = item.box;
            if (under && b.x0 < under.x1 && b.x1 > under.x0 && b.y0 < under.y1 && b.y1 > under.y0) continue;
            render(item.lines, item.cx, b, item.style);
        }
        queued.length = 0;
    };

    const reserve = (x0: number, y0: number, x1: number, y1: number) => {
        boxes.push({ x0, y0, x1, y1 });
    };

    return { label, wrapLabel, layouts, placeLayout, placeRegion, regionBox, free, reserve, flush };
}
