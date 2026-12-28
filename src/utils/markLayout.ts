/**
 * Where the marked parts of a picture and their names are drawn: boxes that
 * would cross meet in one shared line, and every name gets a place of its own.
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

/** This share of a part inside another, and it is a part of that part: it stays inside, whole. */
const PART_OF = 0.85;
/** Outlines nearer than this (px) read as one smudged line, so they are joined too. */
const NEAR = 2;
/** Between two ways to part boxes that lose about the same, the one along the line their corners make. */
const CORNER_FIRST = 0.1;
/** Two parts that do not overlap: a line between them may shave this much (px) off a corner of one, and no more. */
const SHAVED = 1.5;

export type Point = [number, number];
/** The middle of the line drawn around a part: its corners in turn, in fractions of the picture. */
export type Outline = Point[];
/** The side `x * n[0] + y * n[1] <= at` of a straight line. */
interface Side { n: Point; at: number }

const area = (b: ImageBox) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
/** How much of `a` lies on `b`. */
const shared = (a: ImageBox, b: ImageBox) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));

const cornersOf = ([l, t, r, b]: ImageBox): Point[] => [[l, t], [r, t], [r, b], [l, b]];
/** The smallest box around a shape. */
export const boundsOf = (shape: Point[]): ImageBox => [Math.min(...shape.map(p => p[0])), Math.min(...shape.map(p => p[1])), Math.max(...shape.map(p => p[0])), Math.max(...shape.map(p => p[1]))];
const areaOf = (shape: Point[]) => Math.abs(shape.reduce((sum, [x, y], i) => { const [u, v] = shape[(i + 1) % shape.length]; return sum + x * v - u * y; }, 0)) / 2;
const past = (p: Point, { n, at }: Side) => p[0] * n[0] + p[1] * n[1] - at;
const across = ({ n, at }: Side): Side => ({ n: [-n[0], -n[1]], at: -at });
/** The piece of a shape on one side of a line. */
function clip(shape: Point[], side: Side): Point[] {
    return shape.flatMap((p, i) => {
        const q = shape[(i + 1) % shape.length], a = past(p, side), b = past(q, side);
        const kept: Point[] = a <= 1e-6 ? [p] : [];
        if ((a < -1e-6 && b > 1e-6) || (a > 1e-6 && b < -1e-6)) kept.push([p[0] + (q[0] - p[0]) * a / (a - b), p[1] + (q[1] - p[1]) * a / (a - b)]);
        return kept;
    });
}
/** What is left of a box within a shape. */
const within = (shape: Point[], [l, t, r, b]: ImageBox) => [{ n: [-1, 0], at: -l }, { n: [0, -1], at: -t }, { n: [1, 0], at: r }, { n: [0, 1], at: b }].reduce((left, side) => clip(left, side as Side), shape);
/** The sides of a shape, each as the line it lies on; the shape is on the near side of all of them. */
const sidesOf = (shape: Point[]): Side[] => shape.flatMap((p, i) => {
    const q = shape[(i + 1) % shape.length], long = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (long < 1e-6) return [];
    const n: Point = [(q[1] - p[1]) / long, (p[0] - q[0]) / long];
    return [{ n, at: p[0] * n[0] + p[1] * n[1] }];
});

/** What a picture is taken to be drawn at until it is measured. */
export const sizeOf = (drawn: Drawn, shape = 1) => (drawn && drawn.w > 0 && drawn.h > 0 ? { w: drawn.w, h: drawn.h } : { w: 360, h: 360 * shape });

/**
 * The line around each part, with none running into another, as soap bubbles
 * meet. Two boxes that cross at a corner are parted along the straight line
 * between the two points where they cross, so each gives up a corner of
 * itself and keeps the rest. Where that would take much more of one than a
 * wall straight across takes of both, they get the wall. A part that lies
 * inside another stays there; where their lines would run side by side they
 * run as one.
 *
 * Each box keeps its own side of the line that parts it from another, so what
 * is drawn there is one line, at every zoom, and a third box cannot undo it.
 */
export function joinMarks(given: ImageBox[], drawn: Drawn, line: number): Outline[] {
    // One part marked twice has one line.
    const first = given.map(b => given.findIndex(c => c.every((v, k) => v === b[k])));
    if (first.some((at, i) => at !== i)) {
        const once = first.filter((at, i) => at === i), joined = joinMarks(once.map(i => given[i]), drawn, line);
        return first.map(at => joined[once.indexOf(at)]);
    }
    const { w, h } = sizeOf(drawn);
    const parts = given.map(b => [b[0] * w, b[1] * h, b[2] * w, b[3] * h] as ImageBox);
    // Around the part, never over it; at the picture's edge, on the picture.
    const off = line / 2 + markAir(line);
    const on = (v: number, most: number) => Math.max(line / 2, Math.min(most - line / 2, v));
    const boxes = parts.map(b => [on(b[0] - off, w), on(b[1] - off, h), on(b[2] + off, w), on(b[3] + off, h)] as ImageBox);
    /** Parts of parts: their pairs are never cut apart. */
    const inside = parts.map((a, i) => parts.map((b, j) => i !== j && shared(a, b) >= PART_OF * area(a) && (area(a) < area(b) || (area(a) === area(b) && i > j))));
    const each = (what: (i: number, j: number) => void) => { for (let i = 0; i < parts.length; i++) for (let j = 0; j < parts.length; j++) if (i !== j) what(i, j); };
    each((i, j) => {
        if (!inside[i][j]) return;
        for (const k of [0, 1, 2, 3]) if ((k < 2 ? boxes[i][k] - boxes[j][k] : boxes[j][k] - boxes[i][k]) < line + NEAR) boxes[i][k] = boxes[j][k];
    });
    // Apart, but with their lines touching: one line midway.
    each((i, j) => {
        if (inside[i][j] || inside[j][i]) return;
        const a = boxes[i], b = boxes[j];
        for (const k of [0, 1]) {
            const gap = b[k] - a[k + 2], o = 1 - k;
            if (gap > 0 && gap < line + NEAR && a[o] < b[o + 2] && b[o] < a[o + 2]) a[k + 2] = b[k] = a[k + 2] + gap / 2;
        }
    });
    const shapes = boxes.map(cornersOf);
    /** What of each part itself is still within its line. */
    const held = parts.map(cornersOf);
    const cuts: Side[][] = boxes.map(() => []);
    for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) {
        if (inside[i][j] || inside[j][i]) continue;
        const p = shapes[i], q = shapes[j];
        const both = sidesOf(q).reduce(clip, p);
        if (both.length < 3 || areaOf(both) < 0.5) continue;
        const ways: { side: Side; less: number }[] = [];
        // Parts that lie apart, only their lines meeting: midway between them.
        const between = [0, 1].flatMap(k => [[i, j], [j, i]].map(([l, r]) => ({ k, l, gap: parts[r][k] - parts[l][k + 2] }))).sort((x, y) => y.gap - x.gap)[0];
        const clear = between.gap >= 0;
        if (clear) {
            const cut: Side = { n: between.k ? [0, 1] : [1, 0], at: parts[between.l][between.k + 2] + between.gap / 2 };
            ways.push({ side: between.l === i ? cut : across(cut), less: 0 });
        }
        // Where the two lines meet: on the edge of both.
        const onEdge = (c: Point, sides: Side[]) => sides.some(s => Math.abs(past(c, s)) < 0.01);
        const meet = both.filter((c, k) => onEdge(c, sidesOf(p)) && onEdge(c, sidesOf(q)) && both.findIndex(d => Math.hypot(c[0] - d[0], c[1] - d[1]) < 0.1) === k);
        if (meet.length < 4) for (const [k, c] of meet.entries()) for (const d of meet.slice(k + 1)) {
            for (const side of sidesOf([c, d])) ways.push({ side, less: CORNER_FIRST });
        }
        // Straight across, each losing the same share of its width or height.
        const a = boundsOf(p), b = boundsOf(q);
        for (const k of [0, 1]) for (const [l, r, turn] of [[a, b, false], [b, a, true]] as const) {
            const wide = l[k + 2] - l[k], cut: Side = { n: k ? [0, 1] : [1, 0], at: l[k + 2] - wide * (l[k + 2] - r[k]) / (wide + r[k + 2] - r[k]) };
            ways.push({ side: turn ? across(cut) : cut, less: 0 });
        }
        // The part counts, then the air around it.
        const lost = (side: Side, k: number) => 1 - areaOf(clip(held[k], side)) / Math.max(1e-6, area(parts[k])) + (1 - areaOf(clip(shapes[k], side)) / Math.max(1e-6, area(boxes[k]))) / 10;
        /** A part of one of the two ends at this line as well, and keeps its larger piece. */
        const halved = (side: Side) => Math.max(0, ...parts.map((b, k) => (k !== i && k !== j && (inside[k][i] || inside[k][j]) ? 1 - Math.max(areaOf(clip(held[k], side)), areaOf(clip(held[k], across(side)))) / Math.max(1e-6, areaOf(held[k])) : 0)));
        const shaves = (side: Side, k: number) => Math.max(...held[k].map(c => past(c, side)));
        const [{ side }] = ways.filter(({ side }, at) => !clear || at === 0 || Math.max(shaves(side, i), shaves(across(side), j)) <= SHAVED)
            .map(({ side, less }) => ({ side, cost: Math.max(lost(side, i), lost(across(side), j), halved(side)) - less })).sort((x, y) => x.cost - y.cost);
        for (const [k, own] of [[i, side], [j, across(side)]] as const) {
            shapes[k] = clip(shapes[k], own);
            held[k] = clip(held[k], own);
        }
        cuts[i].push(side);
        cuts[j].push(across(side));
    }
    // The box a part lies in was cut: the part ends there too, or begins there
    // where most of it is on the far side.
    each((i, j) => {
        if (!inside[i][j]) return;
        for (const cut of cuts[j]) {
            const side = areaOf(clip(shapes[i], cut)) >= areaOf(shapes[i]) / 2 ? cut : across(cut);
            shapes[i] = clip(shapes[i], side);
        }
    });
    // A cut can leave a line close beside a third box's: they draw back until
    // they read as two. A line that two boxes share stays, and the other moves.
    const shares = (i: number, not: number, k: number, far: boolean) => shapes.some((other, m) => {
        if (m === i || m === not || !other.length) return false;
        const a = boundsOf(shapes[i]), b = boundsOf(other), o = 1 - k, at = far ? a[k + 2] : a[k];
        const facing = Math.abs((far ? b[k] : b[k + 2]) - at) < 0.05, along = (inside[i][m] || inside[m][i]) && Math.abs((far ? b[k + 2] : b[k]) - at) < 0.05;
        return (facing || along) && a[o] < b[o + 2] && b[o] < a[o + 2];
    });
    each((i, j) => {
        if (inside[i][j] || inside[j][i] || !shapes[i].length || !shapes[j].length) return;
        for (const k of [0, 1]) {
            const a = boundsOf(shapes[i]), b = boundsOf(shapes[j]);
            const gap = b[k] - a[k + 2], o = 1 - k, back = line + NEAR - gap;
            if (gap < 0.05 || back <= 0 || a[o] >= b[o + 2] || b[o] >= a[o + 2]) continue;
            const stay = [shares(i, j, k, true), shares(j, i, k, false)];
            if (stay[0] && stay[1]) continue;
            const n: Point = k ? [0, 1] : [1, 0], [mine, its] = stay[0] ? [0, back] : stay[1] ? [back, 0] : [back / 2, back / 2];
            const drawnBack = [clip(shapes[i], { n, at: a[k + 2] - mine }), clip(shapes[j], across({ n, at: b[k] + its }))];
            // Not at the price of a small part.
            if (areaOf(drawnBack[0]) < areaOf(shapes[i]) / 2 || areaOf(drawnBack[1]) < areaOf(shapes[j]) / 2) continue;
            [shapes[i], shapes[j]] = drawnBack;
        }
    });
    return shapes.map(shape => shape.map(([x, y]): Point => [x / w, y / h]));
}

/** How far from a corner its curve begins, in px: a corner of the box, and a softer one where it was cut. */
const ROUND = 7;
const SOFT = 16;
/** An outline as an SVG path on a picture `w` by `h`, its corners rounded. */
export function outlinePath(outline: Outline, { w, h }: { w: number; h: number }): string {
    // Corners a hair apart are one.
    const at = outline.map(([x, y]): Point => [x * w, y * h]).filter((p, i, all) => { const q = all[(i + 1) % all.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.5; });
    const show = ([x, y]: Point) => `${+x.toFixed(2)} ${+y.toFixed(2)}`;
    return at.map((p, i) => {
        const before = at[(i + at.length - 1) % at.length], after = at[(i + 1) % at.length];
        const long = [before, after].map(q => Math.hypot(q[0] - p[0], q[1] - p[1]));
        const square = Math.abs((before[0] - p[0]) * (after[0] - p[0]) + (before[1] - p[1]) * (after[1] - p[1])) < 0.01 * long[0] * long[1];
        const [from, to] = [before, after].map((q, k): Point => { const share = Math.min(square ? ROUND : SOFT, long[k] / 2) / long[k]; return [p[0] + (q[0] - p[0]) * share, p[1] + (q[1] - p[1]) * share]; });
        return `${i ? 'L' : 'M'}${show(from)}Q${show(p)} ${show(to)}`;
    }).join('') + 'Z';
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
/** A name this near the line (px) is seen to belong to it; one that hangs where a corner was cut off does not. */
const LEAN = 5;
const OFF_LINE = 3000;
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
export function labelSpots(marks: ImageMark[], size: Drawn, { rem = 16, widthOf = guessedWidth, high = LABEL_PX, line = 3, outlines, detail }: { rem?: number; widthOf?: (label: string) => number; high?: number; line?: number; outlines?: Outline[]; detail?: Detail | null } = {}): LabelSpot[] {
    // Measured in the label's own terms, so its numbers hold at every text size.
    const k = 16 / rem;
    const drawn = size && { w: size.w * k, h: size.h * k };
    if (!drawn || drawn.w <= 0 || drawn.h <= 0) return marks.map(({ box }) => ({ v: box[1] < 0.08 ? 'top' : 'above', h: box[0] > 0.5 ? 'right' : 'left', slid: '0rem', max: '16rem' }));
    const shapes = (outlines ?? joinMarks(marks.map(m => m.box), size, line)).map(o => o.map(([x, y]): Point => [x * drawn.w, y * drawn.h]));
    const boxes = shapes.map(boundsOf);
    const half = line / 2 * k;
    const lines = boxes.map((b): ImageBox => [b[0] - half, b[1] - half, b[2] + half, b[3] + half]);
    /** How much of a place lies on a part, its line included. */
    const covers = ([l, t, r, b]: ImageBox, j: number) => areaOf(within(shapes[j], [l - half, t - half, r + half, b + half]));
    /** How much of the line a name leans on: where a corner was cut off there is none. */
    const holds = (place: ImageBox, j: number) => {
        const near = within(shapes[j], [place[0] - LEAN, place[1] - LEAN, place[2] + LEAN, place[3] + LEAN]);
        if (near.length < 3) return 0;
        const n = boundsOf(near);
        return Math.max(Math.min(n[2], place[2]) - Math.max(n[0], place[0]), Math.min(n[3], place[3]) - Math.max(n[1], place[1]));
    };
    const cut = shapes.map((s, i) => areaOf(s) < area(boxes[i]) - 1);
    const inHost = shapes.map(a => shapes.map(b => areaOf(sidesOf(b).reduce(clip, a)) >= 0.99 * areaOf(a)));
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
            const cost = boxes.reduce((sum, _, j) => sum + PART_HIDDEN * covers(place, j) / Math.max(1, areaOf(shapes[j]))
                // On the box its part lies inside, a name may stand: better there than on the part itself.
                + (j !== i && covers(place, j) > 0 ? (inHost[i][j] ? ON_WHOLE : ON_BOX) : 0), 0)
                + (cut[i] && holds(place, i) < HOLDS ? OFF_LINE : 0)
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
