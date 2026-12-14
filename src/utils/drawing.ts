/**
 * The drawing board's model: what was drawn, in what order, and how it is
 * turned into lines on a canvas and into a picture to send. Everything here is
 * plain data and arithmetic, so it is the same in the browser and in
 * `tools/drawing-board-gates.mjs`; the canvas itself is
 * `components/drawing/DrawingBoard.tsx`.
 *
 * A drawing is a list of OPERATIONS, never pixels: a stroke (pen or eraser)
 * or a clear. Undo moves the last one to the redo list, a new one empties the
 * redo list, and the board is redrawn from the list, so a clear is undone like
 * anything else and needs no "are you sure?". Points are in CSS pixels from
 * the board's top-left corner, three numbers each (x, y, pressure).
 */

export type Tool = 'pen' | 'eraser';
/** The pen colours. `ink` is the page's dark writing colour; the others are blue, red and green pens. */
export type Ink = 'ink' | 'blue' | 'red' | 'green';
export type Paper = 'blank' | 'lined' | 'grid';

export const INKS: readonly Ink[] = ['ink', 'blue', 'red', 'green'];
export const PAPERS: readonly Paper[] = ['blank', 'lined', 'grid'];

export interface Stroke {
    tool: Tool;
    ink: Ink;
    /** Drawn with a stylus that reports pressure: the line's width follows it. */
    pressure: boolean;
    /** x, y, pressure (0..1), three numbers per point. */
    points: number[];
}

export type BoardOp = { kind: 'stroke'; stroke: Stroke } | { kind: 'clear' };

export interface BoardHistory {
    done: BoardOp[];
    undone: BoardOp[];
}

export const EMPTY_HISTORY: BoardHistory = { done: [], undone: [] };

/** A pen line's width in CSS pixels at medium pressure (and always, without a stylus). */
export const PEN_WIDTH = 3;
/** The eraser's width: wide enough to rub out a written digit in one pass. */
export const ERASER_WIDTH = 24;
/** Ruled lines, and grid squares, apart (CSS pixels). */
export const LINE_STEP = 32;
export const GRID_STEP = 24;

/** The strokes on the board now: everything after the last clear. */
export function shownStrokes(done: readonly BoardOp[]): Stroke[] {
    const out: Stroke[] = [];
    for (const op of done) {
        if (op.kind === 'clear') out.length = 0;
        else out.push(op.stroke);
    }
    return out;
}

/** Nothing to send: no pen line on the board (an eraser alone draws nothing). */
export function isBlank(done: readonly BoardOp[]): boolean {
    return !shownStrokes(done).some(s => s.tool === 'pen');
}

/** Whether pixels (RGBA) still hold ink once an eraser has been over them: an
 *  alpha above `floor` anywhere. A line rubbed out leaves at most a faint
 *  anti-aliased fringe, which is not ink. */
export function anyInk(rgba: ArrayLike<number>, floor = 24): boolean {
    for (let i = 3; i < rgba.length; i += 4) if (rgba[i] > floor) return true;
    return false;
}

export interface Box { x0: number; y0: number; x1: number; y1: number }

/** The box a stroke covers, its line's half-width included. */
export function strokeBox(stroke: Stroke): Box | null {
    const p = stroke.points;
    if (p.length < 3) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, w = 0;
    for (let i = 0; i + 2 < p.length; i += 3) {
        x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]);
        y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1]);
        w = Math.max(w, widthAt(stroke, p[i + 2]));
    }
    const h = w / 2;
    return { x0: x0 - h, y0: y0 - h, x1: x1 + h, y1: y1 + h };
}

const overlaps = (a: Box, b: Box) => a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;

/**
 * Add an operation. Returns the history unchanged when it would add nothing
 * the learner could see or undo: a clear of a blank board, or an eraser
 * stroke that never came near a line (an Undo that visibly does nothing reads
 * as a broken button).
 */
export function commit(h: BoardHistory, op: BoardOp): BoardHistory {
    const shown = shownStrokes(h.done);
    if (op.kind === 'clear' && !shown.length) return h;
    if (op.kind === 'stroke') {
        const box = strokeBox(op.stroke);
        if (!box) return h;
        if (op.stroke.tool === 'eraser') {
            const near = shown.some(s => s.tool === 'pen' && (() => { const b = strokeBox(s); return !!b && overlaps(b, box); })());
            if (!near) return h;
        }
    }
    return { done: [...h.done, op], undone: [] };
}

export function undo(h: BoardHistory): BoardHistory {
    if (!h.done.length) return h;
    return { done: h.done.slice(0, -1), undone: [...h.undone, h.done[h.done.length - 1]] };
}

export function redo(h: BoardHistory): BoardHistory {
    if (!h.undone.length) return h;
    return { done: [...h.done, h.undone[h.undone.length - 1]], undone: h.undone.slice(0, -1) };
}

/**
 * A line's width at a pressure. A stylus's pressure moves a pen line between
 * about half and one and a half times its width; a mouse or a finger reports
 * no real pressure (a mouse says 0.5 while pressed, most screens 0 or 1), so
 * their lines keep one width. The eraser keeps one width either way.
 */
export function widthAt(stroke: Pick<Stroke, 'tool' | 'pressure'>, pressure: number): number {
    if (stroke.tool === 'eraser') return ERASER_WIDTH;
    if (!stroke.pressure) return PEN_WIDTH;
    const p = Math.min(1, Math.max(0, Number.isFinite(pressure) ? pressure : 0.5));
    return PEN_WIDTH * (0.45 + 1.1 * p);
}

/**
 * A stylus's next pressure reading, smoothed: the raw value jumps between
 * samples, which drew a line that beaded. A pen that reports 0 while touching
 * (some do on their first samples) is taken as medium.
 */
export function smoothPressure(previous: number | null, raw: number): number {
    const p = raw > 0 ? Math.min(1, raw) : 0.5;
    return previous == null ? p : previous + (p - previous) * 0.35;
}

/** One piece of a stroke: a straight line, or a curve through `c`. */
export interface Segment {
    x0: number; y0: number;
    x1: number; y1: number;
    /** The curve's control point; absent for a straight piece. */
    c?: [number, number];
    width: number;
}

/**
 * The pieces a stroke is drawn as. Each piece is a curve from the midpoint
 * between two samples to the next midpoint, bent toward the sample between
 * them, so a line through samples a few pixels apart reads as one smooth
 * stroke rather than a polyline. With round caps the pieces join seamlessly,
 * which is what lets each piece take its own width.
 *
 * `final`: the stroke has ended, so the last half-piece (the last midpoint to
 * the last sample) is drawn too. While it is being drawn, each new sample adds
 * exactly the pieces past what was drawn before, so a canvas can draw them as
 * they come (`from` = how many it already has).
 */
export function strokeSegments(stroke: Stroke, final: boolean, from = 0): Segment[] {
    const p = stroke.points;
    const n = Math.floor(p.length / 3);
    const out: Segment[] = [];
    if (n === 0) return out;
    const x = (i: number) => p[i * 3], y = (i: number) => p[i * 3 + 1];
    const w = (i: number) => widthAt(stroke, p[i * 3 + 2]);
    const mid = (i: number): [number, number] => [(x(i) + x(i + 1)) / 2, (y(i) + y(i + 1)) / 2];
    // A tap: one dot.
    if (n === 1) {
        if (final) out.push({ x0: x(0), y0: y(0), x1: x(0), y1: y(0), width: w(0) });
        return out.slice(from);
    }
    // From the first sample to the first midpoint, straight.
    const [mx, my] = mid(0);
    out.push({ x0: x(0), y0: y(0), x1: mx, y1: my, width: (w(0) + w(1)) / 2 });
    for (let i = 1; i + 1 < n; i++) {
        const [ax, ay] = mid(i - 1);
        const [bx, by] = mid(i);
        out.push({ x0: ax, y0: ay, x1: bx, y1: by, c: [x(i), y(i)], width: w(i) });
    }
    if (final) {
        const [ax, ay] = mid(n - 2);
        out.push({ x0: ax, y0: ay, x1: x(n - 1), y1: y(n - 1), width: (w(n - 2) + w(n - 1)) / 2 });
    }
    return out.slice(from);
}

/** The box around every pen line on the board, or null for a blank board. */
export function inkBounds(done: readonly BoardOp[]): Box | null {
    let box: Box | null = null;
    for (const s of shownStrokes(done)) {
        if (s.tool !== 'pen') continue;
        const b = strokeBox(s);
        if (!b) continue;
        box = box ? { x0: Math.min(box.x0, b.x0), y0: Math.min(box.y0, b.y0), x1: Math.max(box.x1, b.x1), y1: Math.max(box.y1, b.y1) } : b;
    }
    return box;
}

/**
 * The part of the page that becomes the picture: the drawing with `margin`
 * round it, at least `min` wide, never more than twice as wide as it is tall,
 * and always centred on the drawing, so a single digit still has its paper
 * round it.
 *
 * Never wider than twice its height because the chat shows a picture at a
 * fixed height, up to twice as wide: a longer line of working lost its ends
 * there. Only that much: a frame at least `min` tall as well left a short sum
 * in a band of white several times its own height.
 *
 * Cut to the drawing because a model reads a picture at a fixed number of
 * pixels: working drawn in one corner of a wide board, sent whole, was read at
 * a fraction of the size the same picture cut to the working had.
 *
 * The frame may reach past the board's edge: the paper is drawn, not cut out
 * of the board, so it simply carries on there. Kept inside the board, a
 * formula written along the top of a phone's board came out with no margin
 * above it or at its sides and all the spare paper below it. Ink past the
 * board's edge (a phone turned sideways, a window made smaller) is in the
 * frame the same way.
 */
export function exportRect(bounds: Box, margin = 24, min = 240): Box {
    const grow = (a: number, b: number, least: number): [number, number] => {
        let lo = a - margin, hi = b + margin;
        if (hi - lo < least) { const c = (lo + hi) / 2; lo = c - least / 2; hi = c + least / 2; }
        return [Math.floor(lo), Math.ceil(hi)];
    };
    const [x0, x1] = grow(bounds.x0, bounds.x1, min);
    const [y0, y1] = grow(bounds.y0, bounds.y1, Math.ceil((x1 - x0) / 2));
    return { x0, y0, x1, y1 };
}

/** The picture's long edge stays at or under this: the size the composer sends a picture untouched at (`utils/attachImage.ts` MAX_EDGE). */
export const EXPORT_MAX_EDGE = 2048;

/** Pixels per CSS pixel in the picture: twice the board's, or less when that would pass `EXPORT_MAX_EDGE`. */
export function exportScale(rect: Box, max = EXPORT_MAX_EDGE): number {
    const long = Math.max(rect.x1 - rect.x0, rect.y1 - rect.y0, 1);
    return Math.min(2, max / long);
}

/**
 * Where the paper's lines fall inside `area`, in CSS pixels: ruled paper has
 * rows, grid paper rows and columns. Every line sits on a whole step from the
 * board's top-left corner, so a picture framed round the drawing keeps them
 * where they were drawn, and where the frame reaches past the board's edge
 * they carry on at the same step. A line on the area's own edge is left out.
 */
export function paperLines(paper: Paper, area: Box): { rows: number[]; columns: number[] } {
    const at = (step: number, lo: number, hi: number) => {
        const out: number[] = [];
        for (let v = (Math.floor(lo / step) + 1) * step; v < hi; v += step) out.push(v);
        return out;
    };
    if (paper === 'lined') return { rows: at(LINE_STEP, area.y0, area.y1), columns: [] };
    if (paper === 'grid') return { rows: at(GRID_STEP, area.y0, area.y1), columns: at(GRID_STEP, area.x0, area.x1) };
    return { rows: [], columns: [] };
}

/**
 * Whether a pointer pressed on the board may draw. One line at a time (a
 * second finger is ignored, not a second line), only the main mouse button,
 * and once a stylus has touched the board a finger or a palm does not draw:
 * the hand resting on a tablet while its pen writes drew stray marks.
 */
export function mayDraw(e: { pointerType: string; button: number; isPrimary?: boolean }, state: { drawing: boolean; penSeen: boolean }): boolean {
    if (state.drawing) return false;
    if (e.pointerType === 'touch' && state.penSeen) return false;
    if (e.pointerType === 'mouse' && e.button !== 0) return false;
    // A stylus's own eraser end presses as button 5; its barrel button as 2.
    if (e.pointerType === 'pen' && e.button !== 0 && e.button !== 5) return false;
    return true;
}

/** A stylus turned round to its eraser end (Pointer Events: button 5, or bit 32 while held). */
export function isEraserEnd(e: { pointerType: string; button: number; buttons: number }): boolean {
    return e.pointerType === 'pen' && (e.button === 5 || (e.buttons & 32) !== 0);
}

/** The picture's file name: what it is, and when it was drawn (no colons, for Windows). */
export function drawingFileName(word: string, at: Date): string {
    const two = (n: number) => String(n).padStart(2, '0');
    const clean = word.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Drawing';
    return `${clean} ${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}.${two(at.getMinutes())}.${two(at.getSeconds())}.png`;
}
