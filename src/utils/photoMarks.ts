/**
 * Marks a model placed on a lesson photo (server/photoMarks.js): a box, a
 * circle or an arrow, each with a short label, in fractions of the photo.
 * A box or a circle is `[x0, y0, x1, y1]`; an arrow is `[tailX, tailY, tipX,
 * tipY]`, its tip on the part. The photo is never mirrored, so neither are
 * the marks: x runs from the photo's left whatever the page's direction.
 *
 * Here: where each mark's label goes, in px of the photo as it is drawn, so
 * that every label stays whole inside the photo, beside its mark rather than
 * over it, and off the other labels and marks where the photo leaves room.
 */

export type PhotoMarkKind = 'box' | 'circle' | 'arrow';

export interface PhotoMark {
    kind: PhotoMarkKind;
    at: [number, number, number, number];
    label: string;
}

export interface Size { w: number; h: number }
export interface Point { x: number; y: number }

/** Room between a mark and its label, and between a label and the photo's edge (px). */
export const LABEL_GAP_PX = 4;
const EDGE_PX = 2;

interface Rect { x: number; y: number; w: number; h: number }

const overlapArea = (a: Rect, b: Rect) =>
    Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
    * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** A mark's shape in px: a box or a circle as its bounds, an arrow as its line. */
type Shape = { kind: 'area'; r: Rect } | { kind: 'line'; x0: number; y0: number; x1: number; y1: number };

function shapeOf(m: PhotoMark, f: Size): Shape {
    const [a, b, c, d] = m.at;
    if (m.kind === 'arrow') return { kind: 'line', x0: a * f.w, y0: b * f.h, x1: c * f.w, y1: d * f.h };
    const x = Math.min(a, c) * f.w, y = Math.min(b, d) * f.h;
    return { kind: 'area', r: { x, y, w: Math.abs(c - a) * f.w, h: Math.abs(d - b) * f.h } };
}

/** How much of a shape a label would hide: the area it covers, or for a line how long a stretch. */
function covered(label: Rect, s: Shape): number {
    if (s.kind === 'area') return overlapArea(label, s.r);
    let hits = 0;
    const steps = 12;
    for (let i = 0; i <= steps; i++) {
        const x = s.x0 + ((s.x1 - s.x0) * i) / steps, y = s.y0 + ((s.y1 - s.y0) * i) / steps;
        if (x >= label.x && x <= label.x + label.w && y >= label.y && y <= label.y + label.h) hits++;
    }
    // A stretch of line is worth a strip of area as wide as the stroke and its halo.
    return (hits / (steps + 1)) * Math.hypot(s.x1 - s.x0, s.y1 - s.y0) * 8;
}

/** The places worth trying for one label, best first, before keeping it inside the photo. */
function candidates(s: Shape, size: Size, frame: Size): Point[] {
    const g = LABEL_GAP_PX;
    if (s.kind === 'line') {
        // Beyond the tail, on the side away from the tip, so the label reads as
        // where the arrow starts; then the other three sides of the tail.
        const { x0: tx, y0: ty, x1: px, y1: py } = s;
        const right: Point = { x: tx + g, y: ty - size.h / 2 };
        const left: Point = { x: tx - g - size.w, y: ty - size.h / 2 };
        const below: Point = { x: tx - size.w / 2, y: ty + g };
        const above: Point = { x: tx - size.w / 2, y: ty - g - size.h };
        const dx = tx - px, dy = ty - py;
        const across = dx >= 0 ? right : left;
        const along = dy >= 0 ? below : above;
        const first = Math.abs(dx) >= Math.abs(dy) ? [across, along] : [along, across];
        const rest = [right, left, below, above].filter(p => !first.includes(p));
        return [...first, ...rest];
    }
    const { x, y, w, h } = s.r;
    // The side facing away from the photo's middle first: what lies beyond a
    // part, toward the edge, is more often background than more of the subject
    // (a breast box's label above it would sit on the head), as an arrow's
    // tail is placed (server/photoMarkShapes.js arrowTail).
    const lower = y + h / 2 > frame.h / 2;
    const righter = x + w / 2 >= frame.w / 2;
    const rows = lower ? [y + h + g, y - g - size.h] : [y - g - size.h, y + h + g];
    // From the end nearer the middle, so a label wider than its box runs outwards.
    const ends = righter ? [x, x + w - size.w] : [x + w - size.w, x];
    const sides = righter ? [x + w + g, x - g - size.w] : [x - g - size.w, x + w + g];
    return [
        ...rows.flatMap(ry => ends.map(ex => ({ x: ex, y: ry }))), // above or below
        ...sides.map(sx => ({ x: sx, y })),                         // beside, at its top
        { x: x + g, y: y + g },                                     // inside, at its top
        { x: x + w - g - size.w, y: y + h - g - size.h },
    ];
}

/** A point moved the least it takes to keep `size` whole inside `frame`. */
function keepInside(p: Point, size: Size, frame: Size): Point {
    const fit = (v: number, room: number, own: number) => {
        const edge = Math.min(EDGE_PX, Math.max(0, (room - own) / 2));
        return Math.min(Math.max(v, edge), Math.max(edge, room - own - edge));
    };
    return { x: fit(p.x, frame.w, size.w), y: fit(p.y, frame.h, size.h) };
}

/**
 * Where each label goes (its top-left corner, px from the photo's top left),
 * one per mark in order. Every place keeps its label whole inside `frame`;
 * among the places that do, it takes the one that moves the label least from
 * beside its mark and hides least of the labels already placed, the other
 * marks and its own. `sizes` are the labels as drawn, each at most the
 * frame's width (the layer caps it and lets the text wrap).
 */
export function layoutMarkLabels(marks: PhotoMark[], frame: Size, sizes: Size[]): Point[] {
    const shapes = marks.map(m => shapeOf(m, frame));
    const placed: Rect[] = [];
    const out: Point[] = [];
    marks.forEach((_, i) => {
        const size = sizes[i] ?? { w: 0, h: 0 };
        let p = keepInside({ x: 0, y: 0 }, size, frame);
        let least = Infinity;
        const tries = candidates(shapes[i], size, frame);
        for (let rank = 0; rank < tries.length; rank++) {
            const want = tries[rank];
            const at = keepInside(want, size, frame);
            const r = { x: at.x, y: at.y, w: size.w, h: size.h };
            let cost = rank * 2 + Math.hypot(at.x - want.x, at.y - want.y) * 3;
            for (const q of placed) cost += overlapArea(r, q) * 12;
            shapes.forEach((s, j) => { cost += covered(r, s) * (j === i ? 1.5 : 2); });
            if (cost < least) { least = cost; p = at; }
        }
        placed.push({ x: p.x, y: p.y, w: size.w, h: size.h });
        out.push(p);
    });
    return out;
}

/**
 * The point of a mark its label belongs to, from the label's own top-left
 * corner: an arrow's tail, or the point of a box or a circle's bounds nearest
 * the label's middle. A zoomed photo draws the label smaller about it, so the
 * two stay as close on the screen as they were.
 */
export function labelAnchor(mark: PhotoMark, frame: Size, at: Point, size: Size): Point {
    const s = shapeOf(mark, frame);
    if (s.kind === 'line') return { x: s.x0 - at.x, y: s.y0 - at.y };
    const near = (v: number, from: number, room: number) => Math.min(Math.max(v, from), from + room);
    return { x: near(at.x + size.w / 2, s.r.x, s.r.w) - at.x, y: near(at.y + size.h / 2, s.r.y, s.r.h) - at.y };
}

/** Where an arrow's tip is drawn: `gap` px before the point it is for, and never more than a quarter of the way back. */
export function stopShort(x0: number, y0: number, x1: number, y1: number, gap: number): Point {
    const len = Math.hypot(x1 - x0, y1 - y0) || 1;
    const back = Math.min(gap / len, 0.25);
    return { x: x1 - (x1 - x0) * back, y: y1 - (y1 - y0) * back };
}

/** The arrow's head: the tip and the two back corners, `length` px long. */
export function arrowHead(x0: number, y0: number, x1: number, y1: number, length: number): [Point, Point, Point] {
    const len = Math.hypot(x1 - x0, y1 - y0) || 1;
    const ux = (x1 - x0) / len, uy = (y1 - y0) / len;
    const bx = x1 - ux * length, by = y1 - uy * length;
    const half = length * 0.55;
    return [{ x: x1, y: y1 }, { x: bx - uy * half, y: by + ux * half }, { x: bx + uy * half, y: by - ux * half }];
}
