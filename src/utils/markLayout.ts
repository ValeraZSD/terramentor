/**
 * Where the marked parts of a picture and their names are drawn: boxes that
 * would cross meet at one shared wall, and every name gets a place of its own.
 * Arithmetic only, no page: `MarkedImage` draws what comes out.
 */

/** A box in fractions of the picture: `[x0, y0, x1, y1]`. */
export type ImageBox = [number, number, number, number];

/** A part of a picture, boxed, with the few words drawn beside the box. */
export interface ImageMark { box: ImageBox; label?: string | null }

/** What a picture is drawn at, in px; null until it is measured. */
export type Drawn = { w: number; h: number } | null;

/** A part drawn smaller than this (px, its short side) gets the thinner line: the full one weighs more than what it points at. */
const SMALL_PART_PX = 48;
/** The line's width in px, for a box on a picture drawn `w` by `h`. */
export function markLine([x0, y0, x1, y1]: ImageBox, drawn: Drawn): number {
    return drawn && Math.min((x1 - x0) * drawn.w, (y1 - y0) * drawn.h) < SMALL_PART_PX ? 2 : 3;
}
/** The air between a small part and its line (px): a line laid right against it crowds what it points at. */
export const markAir = (line: number) => (line < 3 ? 3 : 0);

/** Closer to the picture's edge than this share, the line has no room outside the part. */
const AT_EDGE = 0.01;
/** This share of a part inside another, and it is a part of that part: it stays inside, whole. */
const PART_OF = 0.85;
/** Outlines nearer than this (px) read as one smudged line, so they are joined too. */
const NEAR = 2;

/** A box as it is drawn: its part, and how far outside each side of it the line ends, in px (`[left, top, right, bottom]`). */
export interface Outline { box: ImageBox; out: ImageBox }

const area = (b: ImageBox) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
/** How much of `a` lies on `b`. */
const shared = (a: ImageBox, b: ImageBox) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));

/**
 * The boxes with none running into another, as soap bubbles meet: two that
 * would cross get one wall between them, on the side where they lose least,
 * and each gives up the same share of itself, so the larger one yields more
 * and neither loses over half to the other. A part that lies inside another stays
 * there whole; where their lines would run side by side they run as one.
 *
 * A wall is a line both boxes draw in the same place, half of it on each
 * side, so it is one line at every zoom.
 */
export function joinMarks(given: ImageBox[], drawn: Drawn, line: number): Outline[] {
    const air = markAir(line);
    const edge = (b: ImageBox): ImageBox => [b[0] < AT_EDGE, b[1] < AT_EDGE, b[2] > 1 - AT_EDGE, b[3] > 1 - AT_EDGE].map(at => (at ? 0 : line + air)) as ImageBox;
    if (!drawn || drawn.w <= 0 || drawn.h <= 0) return given.map(box => ({ box, out: edge(box) }));
    const size = [drawn.w, drawn.h, drawn.w, drawn.h];
    const parts = given.map(box => ({ px: box.map((v, k) => v * size[k]) as ImageBox, out: edge(box) }));
    type Part = typeof parts[number];
    /** Parts of parts: their pairs are never cut apart. */
    const inside = parts.map((a, i) => parts.map((b, j) => i !== j && shared(a.px, b.px) >= PART_OF * area(a.px) && (area(a.px) < area(b.px) || (area(a.px) === area(b.px) && i > j))));
    for (const [i, a] of parts.entries()) for (const [j, b] of parts.entries()) {
        if (!inside[i][j]) continue;
        for (const k of [0, 1, 2, 3]) {
            const within = k < 2 ? a.px[k] - b.px[k] : b.px[k] - a.px[k];
            if (within < a.out[k] + NEAR) { a.px[k] = b.px[k]; a.out[k] = b.out[k]; }
        }
    }
    /** How far `a`'s outline runs past the start of `b`'s, along x (0) or y (1). Two sides that are walls touch, and no more. */
    const past = (a: Part, b: Part, k: number) => (a.px[k + 2] - b.px[k] < 0.01 && a.out[k + 2] === line / 2 && b.out[k] === line / 2 ? -Infinity : a.px[k + 2] + a.out[k + 2] - b.px[k] + b.out[k] + NEAR);
    // A wall can move a box onto a third one's line: looked at again until nothing moves.
    for (let pass = 0, moved = true; moved && pass < 6; pass++) {
        moved = false;
        for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
            if (inside[i][j] || inside[j][i]) continue;
            const a = parts[i], b = parts[j];
            if ([0, 1].some(k => past(a, b, k) <= 0 || past(b, a, k) <= 0)) continue;
            // The four ways to part them, by the share each would lose.
            const [cut] = [0, 1].flatMap(k => [[a, b], [b, a]].map(([p, q]) => {
                const wide = p.px[k + 2] - p.px[k], other = q.px[k + 2] - q.px[k];
                return { p, q, k, wide, share: (p.px[k + 2] - q.px[k]) / Math.max(1e-6, wide + other) };
            })).sort((x, y) => x.share - y.share);
            // Apart already, only their lines met: the wall stands midway. Later
            // no box grows again, or a third one's wall would move for ever.
            if (cut.share > 0) cut.p.px[cut.k + 2] = cut.q.px[cut.k] = cut.p.px[cut.k + 2] - cut.share * cut.wide;
            else if (pass === 0) cut.p.px[cut.k + 2] = cut.q.px[cut.k] = (cut.p.px[cut.k + 2] + cut.q.px[cut.k]) / 2;
            cut.p.out[cut.k + 2] = cut.q.out[cut.k] = line / 2;
            moved = true;
        }
    }
    // A wall cut into the box a part lies in: the part ends there too, or
    // begins there where most of it is on the far side.
    for (const [i, a] of parts.entries()) for (const [j, b] of parts.entries()) {
        if (!inside[i][j]) continue;
        const stays = shared(a.px, b.px) >= area(a.px) / 2;
        for (const k of [0, 1, 2, 3]) {
            const past = k < 2 ? b.px[k] - a.px[k] : a.px[k] - b.px[k];
            const side = stays ? k : (k + 2) % 4;
            if (b.out[k] !== line / 2 || past <= (stays ? -NEAR : 0)) continue;
            // Wholly on the far side already: nothing to end.
            if (!stays && (k < 2 ? a.px[side] <= b.px[k] : a.px[side] >= b.px[k])) continue;
            a.px[side] = b.px[k];
            a.out[side] = line / 2;
        }
    }
    return parts.map(({ px, out }) => ({ box: px.map((v, k) => v / size[k]) as ImageBox, out }));
}

/**
 * Where a box's name stands. `v`: over the box, under it, or level with its
 * top or bottom. `h`: from its left or right end, or wholly before or after
 * it. Level and from an end is inside the box. `slid`: how far back past that
 * end of the line it is moved to stay on the picture; `max`: how wide it may be.
 */
export interface LabelSpot { v: 'above' | 'below' | 'top' | 'bottom'; h: 'left' | 'right' | 'before' | 'after'; slid: string; max: string }

/** A label's height in px at the usual text size, its padding included. */
export const LABEL_PX = 20;
/** Between a label and the line it belongs to, and the least between two labels. */
const LABEL_GAP = 1;
const LABELS_APART = 3;
/** A label moved along its box still stands over this much of it. */
const HOLDS = 8;
/** What hiding a whole part costs a label's place, in px of picture covered. */
const PART_HIDDEN = 1500;
/** Touching another part's box, or another name, at all: worse than any place that does not. */
const ON_BOX = 6000;
const ON_WHOLE = 100;
/** Standing on what the picture shows at its own average detail; a plain wall or a blurred background costs near nothing. */
const ON_DETAIL = 400;
/** Looked at this share of the picture around the name too: the plain middle of a subject has its edges near. */
const AROUND = 0.05;
const ON_LABEL = 60000;

/** How much a picture shows in a box of it, against its own average (1); at most 3. */
export type Detail = (box: ImageBox) => number;
/**
 * The detail of a picture, from its pixels (`rgba`, `w` by `h`; a small copy
 * is enough): how much neighbouring ones differ. The subject and its edges
 * count high, a sky, a wall or a blurred background low.
 */
export function detailOf(rgba: ArrayLike<number>, w: number, h: number): Detail | null {
    if (w < 2 || h < 2 || rgba.length < w * h * 4) return null;
    const grey = (x: number, y: number) => { const i = (y * w + x) * 4; return 0.3 * rgba[i] + 0.59 * rgba[i + 1] + 0.11 * rgba[i + 2]; };
    // Summed from the top left corner, so any box is four reads.
    const sums = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) for (let x = 0, row = 0; x < w; x++) {
        const here = grey(x, y);
        row += Math.abs(here - grey(Math.min(w - 1, x + 1), y)) + Math.abs(here - grey(x, Math.min(h - 1, y + 1)));
        sums[(y + 1) * (w + 1) + x + 1] = sums[y * (w + 1) + x + 1] + row;
    }
    const mean = sums[sums.length - 1] / (w * h);
    if (!(mean > 0)) return null;
    const at = (v: number, most: number) => Math.max(0, Math.min(most, v));
    return ([l, t, r, b]) => {
        const x0 = at(Math.floor(l * w), w - 1), y0 = at(Math.floor(t * h), h - 1), x1 = at(Math.ceil(r * w), w), y1 = at(Math.ceil(b * h), h);
        if (x1 <= x0 || y1 <= y0) return 0;
        const sum = sums[y1 * (w + 1) + x1] - sums[y0 * (w + 1) + x1] - sums[y1 * (w + 1) + x0] + sums[y0 * (w + 1) + x0];
        return Math.min(3, sum / ((x1 - x0) * (y1 - y0)) / mean);
    };
}

/** A label's width in px at the usual text size, guessed from its letters: about 6 each, a CJK one the full 12. */
export const guessedWidth = (label: string) => [...label].reduce((sum, c) => sum + (c > '\u2e7f' ? 12 : 6), 0);

/**
 * A place for each box's name, on a picture drawn `w` by `h` px: around the
 * box or, where nothing else is left, inside it. The places are weighed
 * together, so the first name does not take the only spot the next one has.
 * First, no name on another name; then none on another part's box; then the
 * one covering the least of its own part and of what lies between the parts
 * (the thing they belong to: a name on a bird's face hides the bird), and
 * standing where the picture shows the least (`detail`, see `detailOf`).
 * `rem` is the page's text size (16 px, times the interface scale): labels grow with it.
 */
export function labelSpots(marks: ImageMark[], size: Drawn, { rem = 16, widthOf = guessedWidth, high = LABEL_PX, outs, detail }: { rem?: number; widthOf?: (label: string) => number; high?: number; outs?: ImageBox[]; detail?: Detail | null } = {}): LabelSpot[] {
    // Measured in the label's own terms, so its numbers hold at every text size.
    const k = 16 / rem;
    const drawn = size && { w: size.w * k, h: size.h * k };
    if (!drawn || drawn.w <= 0 || drawn.h <= 0) return marks.map(({ box }) => ({ v: box[1] < 0.08 ? 'top' : 'above', h: box[0] > 0.5 ? 'right' : 'left', slid: '0rem', max: '16rem' }));
    const boxes = marks.map(({ box }): ImageBox => [box[0] * drawn.w, box[1] * drawn.h, box[2] * drawn.w, box[3] * drawn.h]);
    const lines = boxes.map((b, i): ImageBox => { const o = outs?.[i] ?? [3, 3, 3, 3]; return [b[0] - o[0] * k, b[1] - o[1] * k, b[2] + o[2] * k, b[3] + o[3] * k]; });
    const room = high + 6;
    const between: ImageBox = [Math.min(...boxes.map(b => b[0])), Math.min(...boxes.map(b => b[1])) - room, Math.max(...boxes.map(b => b[2])), Math.max(...boxes.map(b => b[3])) + room];
    // Every place each label could take, with what it covers whatever the others do.
    const placesOf = (wider: boolean) => marks.map(({ label }, i) => {
        const [x0, , x1] = boxes[i];
        const o = lines[i];
        // Its words and its padding, a pixel to spare on each side.
        const wants = Math.min(256, widthOf(label ?? '') + 14);
        const w = Math.min(wants, Math.max(0, drawn.w - 8));
        const all: { cost: number; spot: LabelSpot; place: ImageBox }[] = [];
        const add = (v: LabelSpot['v'], h: LabelSpot['h'], x: number, slid: number, most: number, less: number) => {
            const y = v === 'above' ? o[1] - LABEL_GAP - high : v === 'below' ? o[3] + LABEL_GAP : v === 'top' ? o[1] : o[3] - high;
            const within = (h === 'left' || h === 'right') && (v === 'top' || v === 'bottom');
            const off = y < 0 || y + high > drawn.h;
            if (off && !within) return;
            const place: ImageBox = [x, y, x + w, y + high];
            // By the share of a part it hides: a corner of a large one matters less than all of a small one.
            const cost = boxes.reduce((sum, b, j) => sum + PART_HIDDEN * shared(place, b) / Math.max(1, area(b))
                // On the box its part lies inside, a name may stand: better there than on the part itself.
                + (j !== i && shared(place, lines[j]) > 0 ? (shared(boxes[i], b) >= 0.99 * area(boxes[i]) ? ON_WHOLE : ON_BOX) : 0), 0)
                + shared(place, between) / 4
                + (detail ? ON_DETAIL * detail([place[0] / drawn.w - AROUND, place[1] / drawn.h - AROUND, place[2] / drawn.w + AROUND, place[3] / drawn.h + AROUND]) : 0)
                // Words cut short cost as much as what they would have covered.
                + (wants - w) * room * 2 + less
                // Inside is always a choice, so there is one on the smallest picture; off its edge only as the last.
                + (off ? ON_LABEL : 0);
            all.push({ cost, spot: { v, h, slid: `${slid / 16}rem`, max: `min(16rem, ${most / 16}rem)` }, place });
        };
        // The end with more room first: at an equal cost it stays.
        for (const right of x1 > drawn.w - x0 ? [true, false] : [false, true]) {
            // Flush with the line's outside, or as near to it as the picture lets the whole name stand.
            const x = right ? Math.max(4, Math.min(o[2], drawn.w) - w) : Math.min(drawn.w - 4 - w, Math.max(o[0], 0));
            const slid = right ? x + w - o[2] : o[0] - x;
            const most = Math.floor(right ? x + w : drawn.w - 4 - x);
            for (const v of ['above', 'below', 'top', 'bottom'] as const) add(v, right ? 'right' : 'left', x, slid, most, v === 'bottom' ? 20 : 0);
        }
        // Beside it, or off its corner: names that need the space over and under each other.
        for (const h of ['before', 'after'] as const) {
            const x = h === 'before' ? o[0] - LABEL_GAP - w : o[2] + LABEL_GAP;
            if (x < 2 || x + w > drawn.w - 2) continue;
            const most = Math.floor(h === 'before' ? o[0] : drawn.w - o[2]) - 2;
            for (const v of ['top', 'bottom'] as const) add(v, h, x, 0, most, 60);
            for (const v of ['above', 'below'] as const) add(v, h, x, 0, most, 500);
        }
        // Still over the box, but moved along to end where another part's line begins.
        if (wider) for (const [j, l] of lines.entries()) for (const x of j === i ? [(o[0] + o[2] - w) / 2] : [l[0] - LABEL_GAP - w, l[2] + LABEL_GAP]) {
            if (x < 2 || x + w > drawn.w - 2 || x > o[2] - HOLDS || x + w < o[0] + HOLDS) continue;
            for (const v of ['above', 'below'] as const) add(v, 'left', x, o[0] - x, Math.floor(drawn.w - x) - 2, 30);
        }
        if (!label) return all.slice(0, 1);
        return wider ? all.sort((a, b) => a.cost - b.cost) : all;
    });
    let best = Infinity;
    let spots: LabelSpot[] = [];
    let choices = placesOf(false);
    /** What the names from the `i`th on cost at the very least. */
    const least = (i: number) => choices.slice(i).reduce((sum, all, j) => sum + (marks[i + j].label ? Math.min(...all.map(c => c.cost)) : 0), 0);
    // Three parts at most, sixteen places each. A pixel's worth is a tie.
    const settle = (taken: typeof choices[number], cost: number) => {
        const i = taken.length;
        if (cost + least(i) > best - 1) return;
        const next = choices[i];
        if (!next) { best = cost; spots = taken.map(c => c.spot); return; }
        for (const c of next) {
            const p = c.place;
            const wide: ImageBox = [p[0] - LABELS_APART, p[1] - LABELS_APART, p[2] + LABELS_APART, p[3] + LABELS_APART];
            const over = marks[i].label ? taken.reduce((sum, o, j) => { const on = marks[j].label ? shared(wide, o.place) : 0; return sum + (on > 0 ? ON_LABEL + 4 * on : 0); }, 0) : 0;
            settle([...taken, c], cost + (marks[i].label ? c.cost + over : 0));
        }
    };
    settle([], 0);
    // A name on a box or on a name: looked for again among more places.
    if (best >= ON_BOX) { choices = placesOf(true); settle([], 0); }
    return spots;
}
