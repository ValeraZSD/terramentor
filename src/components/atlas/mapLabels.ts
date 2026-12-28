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
 *  • A country's name has one place on its land (`countryNames.ts`) and is there
 *    or not there: with no room it fades where it stands.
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
    /** The box a country's name fills with its middle on the point, at any size. */
    nameBox: (layout: NameLayout, cx: number, cy: number, size: number) => Box;
    /** The same, line by line: beside a short line there is room for another name, a gap clear of the long one. */
    nameRows: (layout: NameLayout, cx: number, cy: number, size: number) => Box[];
    /** A country's name, exactly there: it rides the land, so it is painted
     *  between pixels too. `take` keeps the ground from every name after it. */
    placeName: (layout: NameLayout, cx: number, cy: number, style: LabelStyle, take: boolean) => void;
    /** Whether a name could still be placed in this box. `corner`: how far, px,
     *  a side of it may reach past ground taken above or below it without the
     *  two standing over each other, so without the gap stacked names keep. */
    free: (box: Box, corner?: number) => boolean;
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
 * Below this the label is not faint, it is absent — so it must not reserve the
 * ground a visible label could have used. The caller's fade ramps are the ones
 * that reach zero here, and a box pushed at alpha 0 is a hole in the map with
 * nothing to show for it.
 */
export const VISIBLE_ALPHA = 0.04;
/** A country's name in more lines than this is a column of words. */
const MOST_LINES = 3;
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
/** The reader's own scale, for a size that is not whole px. */
export const labelScale = () => rootScale;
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
 * every frame of one window size, so these hit; a country's name has its
 * line breaks from `layouts`.
 */
const wraps = new Map<string, readonly string[]>();
/** Past this many the cache starts over rather than grow without end. */
const WRAPS_MAX = 8_000;
/** A topic's name in one, two and three lines, by font and text: asked for every
 *  name on screen each time the map comes to rest. */
const layoutsOf = new Map<string, readonly NameLayout[]>();

/**
 * Countries' names as pictures, by their look. A canvas sets text on whole
 * pixels, so a name on land that drifts slowly ticked along behind it; a
 * picture goes exactly where it is put.
 */
const stamps = new Map<string, { canvas: OffscreenCanvas; w: number; h: number }>();
/** With the map gone its pictures are only memory. */
export const clearStamps = () => stamps.clear();
const STAMPS_MAX = 256;
/** Room round the letters for their halo, px. */
const STAMP_EDGE = 4;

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
    const queued: { lines: readonly string[]; cx: number; box: Box; style: LabelStyle; exact?: NameLayout }[] = [];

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

    /** Where these lines would land. Assumes the font is already set. */
    const boxOf = (lines: readonly string[], cx: number, cy: number, size: number, align: 'baseline' | 'middle') => {
        const lh = size * 1.16;
        const w = Math.max(...lines.map(l => measure(l)));
        const top = align === 'middle' ? cy - (lh * lines.length) / 2 : cy - size * 0.85;
        return { x0: cx - w / 2 - 3, y0: top, x1: cx + w / 2 + 3, y1: top + lh * lines.length };
    };

    const free = (box: Box, corner = 0) => {
        if (box.x1 < 0 || box.x0 > width || box.y1 < 0 || box.y0 > height) return false;
        // Two names stacked edge to edge read as ONE name ("Matrix Methods"
        // straight over "Logic, Proofs, and"), so a box also keeps a gap
        // above and below it; sideways the 3px each box carries already does.
        const gap = labelPx(LABEL_GAP_Y);
        for (const b of boxes) {
            const over = Math.min(box.x1 - b.x0, b.x1 - box.x0), near = over > corner ? gap : 0;
            if (over > 0 && box.y0 < b.y1 + near && box.y1 + near > b.y0) return false;
        }
        return true;
    };

    /** Whether a name covers this mark. Asked without the gap names keep from
     *  each other: a dot only has to stay uncovered, and its name stands right
     *  beside it. */
    const covered = (m: Box) => boxes.some(b => m.x0 < b.x1 && m.x1 > b.x0 && m.y0 < b.y1 && m.y1 > b.y0);

    const write = (on: Pick<CanvasRenderingContext2D, 'textAlign' | 'lineJoin' | 'lineWidth' | 'strokeStyle' | 'fillStyle' | 'strokeText' | 'fillText'>,
        lines: readonly string[], cx: number, top: number, size: number) => {
        on.textAlign = 'center';
        on.lineJoin = 'round';
        on.lineWidth = 3.5;
        on.strokeStyle = halo;
        on.fillStyle = ink;
        for (let i = 0; i < lines.length; i++) {
            const baseline = top + i * size * 1.16 + size * 0.85;
            on.strokeText(lines[i], cx, baseline);
            on.fillText(lines[i], cx, baseline);
        }
    };

    /** A name's picture, put down between pixels. False where the browser
     *  cannot make one: the text is then painted as text. */
    const stamp = (layout: NameLayout, cx: number, box: Box, style: LabelStyle) => {
        if (typeof OffscreenCanvas === 'undefined') return false;
        const dpr = ctx.getTransform().a, density = dpr < 2 ? dpr * 2 : dpr, size = Math.ceil(style.size);
        const key = `${style.weight}|${size}|${density}|${ink}|${halo}|${ctx.direction}|${layout.lines.join('\n')}`;
        let art = stamps.get(key);
        if (!art) {
            const k = size * 1.16 / layout.lineH, w = layout.w * k * 1.08 + STAMP_EDGE * 2, h = layout.h * k + STAMP_EDGE * 2;
            const canvas = new OffscreenCanvas(Math.ceil(w * density), Math.ceil(h * density)), on = canvas.getContext('2d');
            if (!on) return false;
            on.scale(density, density);
            setFont(size, style.weight);
            on.font = font;
            on.direction = ctx.direction;
            write(on, layout.lines, canvas.width / density / 2, STAMP_EDGE, size);
            art = { canvas, w: canvas.width / density, h: canvas.height / density };
        }
        // The one used longest ago goes first.
        stamps.delete(key);
        stamps.set(key, art);
        if (stamps.size > STAMPS_MAX) stamps.delete(stamps.keys().next().value!);
        const k = style.size / size;
        ctx.globalAlpha = style.alpha;
        ctx.drawImage(art.canvas, cx - art.w * k / 2, box.y0 - STAMP_EDGE * k, art.w * k, art.h * k);
        ctx.globalAlpha = 1;
        return true;
    };

    /** Put the ink down. The font is set here, not assumed, because a deferred
     *  label is painted long after the call that measured it. */
    const render = (lines: readonly string[], cx: number, box: Box, style: LabelStyle) => {
        setFont(style.size, style.weight);
        useFont();
        ctx.globalAlpha = style.alpha;
        write(ctx, lines, cx, box.y0, style.size);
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
        const name = text.replace(/[^\S\u00a0]+/g, ' ').trim(), key = `${font}|${name}`;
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

    const nameBox: Labeller['nameBox'] = (layout, cx, cy, size) => {
        const k = size * 1.16 / layout.lineH, hw = layout.w * k / 2, hh = layout.h * k / 2;
        return { x0: cx - hw, y0: cy - hh, x1: cx + hw, y1: cy + hh };
    };
    const nameRows: Labeller['nameRows'] = (layout, cx, cy, size) => {
        const k = size * 1.16 / layout.lineH, high = layout.lineH * k, top = cy - layout.h * k / 2;
        // As much to each side of its letters as the whole box keeps.
        const side = layout.w - Math.max(...layout.widths);
        return layout.widths.map((line, i) => {
            const hw = (line + side) * k / 2;
            return { x0: cx - hw, y0: top + i * high, x1: cx + hw, y1: top + (i + 1) * high };
        });
    };
    const placeName: Labeller['placeName'] = (layout, cx, cy, style, take) => {
        if (style.alpha < VISIBLE_ALPHA) return;
        const box = nameBox(layout, cx, cy, style.size);
        if (take) boxes.push(...nameRows(layout, cx, cy, style.size));
        queued.push({ lines: layout.lines, cx, box, style: { ...style }, exact: layout });
    };

    const flush: Labeller['flush'] = (under) => {
        // The caller has drawn, and usually `restore()`d, since the last call.
        applied = '';
        for (const item of queued) {
            const b = item.box;
            if (under && b.x0 < under.x1 && b.x1 > under.x0 && b.y0 < under.y1 && b.y1 > under.y0) continue;
            if (!item.exact || !stamp(item.exact, item.cx, b, item.style)) render(item.lines, item.cx, b, item.style);
        }
        queued.length = 0;
    };

    const reserve = (x0: number, y0: number, x1: number, y1: number) => {
        boxes.push({ x0, y0, x1, y1 });
    };

    return { label, wrapLabel, layouts, placeLayout, nameBox, nameRows, placeName, free, reserve, flush };
}
