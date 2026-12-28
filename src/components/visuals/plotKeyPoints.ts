/**
 * The points a learner reads a function graph FOR: where two curves meet, where
 * a curve crosses an axis, where it turns. Found from the expressions, never
 * from the drawn pixels, so the coordinates are the real ones: the crossing of
 * y = 2^x and y = 10 is (3.322, 10), where a cursor tip that follows the mouse
 * says (3.322, 9.998).
 *
 * Pure: no DOM and no function-plot, only an evaluator with function-plot's
 * signature (plotDomain.ts `PlotEvaluator`), so the maths is tested on its own
 * (`tools/plot-scaling-gates.mjs`).
 */
import type { Domain, PlotEvaluator } from './plotDomain';

export type KeyPointKind = 'intersection' | 'max' | 'min' | 'root' | 'yIntercept';

export interface KeyPoint {
    x: number;
    y: number;
    /** Everything this point is, in KIND_ORDER: a parabola's vertex on the axis is a minimum AND an x-intercept. */
    kinds: KeyPointKind[];
    /** The `data` indices of the curves it lies on. */
    curves: number[];
}

/** The order a point's names are read in: what the lesson is most likely about first. */
export const KIND_ORDER: KeyPointKind[] = ['intersection', 'max', 'min', 'root', 'yIntercept'];

const SAMPLES = 600;
/**
 * More than this many points of one kind on one curve (or one pair) is a
 * pattern, not a point: a sine over twenty periods would be forty dots. That
 * curve's points of that kind are left out rather than a few kept at random.
 */
const PER_CURVE_CAP = 8;
const TOTAL_CAP = 24;

export interface Curve { index: number; datum: Record<string, unknown>; lo: number; hi: number }

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * The curves that are functions of x: a `fn` drawn as a line (function-plot's
 * default `linear` type). Points, parametric and polar curves, implicit
 * shapes, text and vectors are left alone.
 */
export function curvesOf(data: unknown[], window: Domain): Curve[] {
    const out: Curve[] = [];
    data.forEach((d, index) => {
        if (!d || typeof d !== 'object' || Array.isArray(d)) return;
        const datum = d as Record<string, unknown>;
        if (typeof datum.fn !== 'string') return;
        if (datum.fnType !== undefined && datum.fnType !== 'linear') return;
        if (datum.graphType === 'scatter' || datum.graphType === 'text') return;
        const r = Array.isArray(datum.range) && isNum(datum.range[0]) && isNum(datum.range[1]) ? datum.range as Domain : null;
        const lo = r ? Math.max(window[0], r[0]) : window[0];
        const hi = r ? Math.min(window[1], r[1]) : window[1];
        if (lo < hi) out.push({ index, datum: { ...datum }, lo, hi });
    });
    return out;
}

function grid(window: Domain, log: boolean): number[] {
    const [a, b] = log ? [Math.log10(window[0]), Math.log10(window[1])] : window;
    return Array.from({ length: SAMPLES }, (_, i) => {
        // The ends exactly: 10 ** log10(lo) can land a hair outside a curve's range.
        if (i === 0) return window[0];
        if (i === SAMPLES - 1) return window[1];
        const t = a + (b - a) * i / (SAMPLES - 1);
        return Math.min(window[1], Math.max(window[0], log ? 10 ** t : t));
    });
}

/** A sign change between a and b, narrowed to the bit; NaN when the change is a jump (1/x at 0, tan at π/2). */
function bisect(g: (x: number) => number, a: number, b: number, ga: number, gb: number): number {
    // The size of the change across the sampled step, before narrowing.
    const across = Math.abs(ga) + Math.abs(gb);
    for (let i = 0; i < 80 && b - a > 0; i++) {
        const m = (a + b) / 2;
        if (m <= a || m >= b) break;
        const gm = g(m);
        if (!Number.isFinite(gm)) return NaN;
        if (gm === 0) return m;
        if ((gm < 0) === (ga < 0)) { a = m; ga = gm; } else { b = m; gb = gm; }
    }
    const x = Math.abs(ga) <= Math.abs(gb) ? a : b;
    const gx = Math.min(Math.abs(ga), Math.abs(gb));
    // A continuous crossing narrows to next to nothing beside the change it
    // started from; a jump keeps that size however far it is narrowed. Measured
    // against the start, so a curve in the hundred-thousands keeps its roots
    // and one a millionth tall does not gain a pole as a root.
    return gx <= 1e-6 * across ? x : NaN;
}

/** Golden-section search for the turn of g inside [a, b]; `sign` 1 finds a maximum, -1 a minimum. */
export function turn(g: (x: number) => number, a: number, b: number, sign: 1 | -1): { x: number; y: number } | null {
    const r = (Math.sqrt(5) - 1) / 2;
    let c = b - r * (b - a), d = a + r * (b - a);
    let gc = sign * g(c), gd = sign * g(d);
    for (let i = 0; i < 90 && Math.abs(b - a) > 1e-15 * Math.max(1, Math.abs(a)); i++) {
        if (!Number.isFinite(gc) || !Number.isFinite(gd)) return null;
        if (gc > gd) { b = d; d = c; gd = gc; c = b - r * (b - a); gc = sign * g(c); }
        else { a = c; c = d; gc = gd; d = a + r * (b - a); gd = sign * g(d); }
    }
    const x = (a + b) / 2;
    const y = g(x);
    return Number.isFinite(y) ? { x, y } : null;
}

interface Found { x: number; y: number }
/** A refined turn; `beside` is how far from zero g is at the samples on either side of it. */
interface Turn extends Found { kind: 'max' | 'min'; beside: number }

/** How far g's values spread over the few floats around x: the rounding its arithmetic leaves there. */
function wobble(g: (x: number) => number, x: number): number {
    const u = Number.EPSILON * Math.max(1, Math.abs(x));
    let lo = Infinity, hi = -Infinity;
    for (let k = -4; k <= 4; k++) {
        const v = g(x + k * u);
        if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    }
    return hi > lo ? hi - lo : 0;
}

/**
 * Where sampled g sits on zero: the points where it crosses or touches zero (a
 * double root), and the stretches where it stays there (max(0, x) for x ≤ 0,
 * floor(x) on [1, 2) against 1). `size` as below.
 */
interface LevelSet {
    points: number[];
    /** Each end says whether the curve runs onto zero there (max(0, x) at 0) or jumps (floor). */
    stretches: { lo: number; hi: number; joins: [boolean, boolean] }[];
    /** Zero at every sample: a level line asked for its own level, a curve drawn twice. */
    all: boolean;
}
/**
 * How large the values g is the difference of are at x (two curves' heights),
 * for the rounding they leave; given g there, and i when x is the i-th sample.
 */
export type HeightAt = (x: number, y: number, i?: number) => number;
function levelSet(g: (x: number) => number, xs: number[], ys: number[], turns?: Turn[], size: HeightAt = () => 0): LevelSet {
    // Zero, or as near it as rounding the heights g is the difference of
    // leaves: sin²x + cos²x against 1 is 1e-16 off at some x and exact at
    // others.
    const isZero = (x: number, y: number, i?: number) => y === 0 || Math.abs(y) <= 4 * Number.EPSILON * size(x, y, i);
    const zeroAt = ys.map((y, i) => Number.isFinite(y) && isZero(xs[i], y, i));
    if (zeroAt.some(Boolean) && ys.every((y, i) => zeroAt[i] || !Number.isFinite(y))) return { points: [], stretches: [], all: true };
    const zero = 1e-9 * Math.max(spanOf(ys), 1e-12);
    // Only the turns that could sit on zero are refined: a pair of sines turns
    // dozens of times across a window, and this runs again on every pan frame.
    turns ??= turnsOf(g, xs, ys, zero);
    const out: number[] = [];
    const stretches: LevelSet['stretches'] = [];
    // Where a stretch begins or ends, narrowed between its last sample off
    // zero and its first on it. The curve runs onto it when what is left off
    // zero narrows to nothing, and jumps onto it when it does not.
    const end = (off: number, on: number): { x: number; joins: boolean } => {
        if (off < 0 || off >= xs.length || !Number.isFinite(ys[off])) return { x: xs[on], joins: false };
        let a = xs[off], b = xs[on], ga = ys[off];
        const across = Math.abs(ga);
        for (let k = 0; k < 80; k++) {
            const m = (a + b) / 2;
            if (m === a || m === b) break;
            const gm = g(m);
            if (Number.isFinite(gm) && isZero(m, gm)) b = m;
            else { a = m; ga = gm; }
        }
        return { x: b, joins: Number.isFinite(ga) && Math.abs(ga) <= 1e-6 * across };
    };
    // A curve that only flattens onto zero, so that the arithmetic rounds it
    // to zero over a stretch (x⁹ + 1 against 1 is 1 for |x| under 0.02), is
    // still within a hair of zero a stretch's width past either end; a curve
    // that lies on zero and leaves it (max(1, |x|) against 1) or jumps off it
    // (floor) is well clear by then.
    const flattens = (lo: number, hi: number) => [lo - (hi - lo), hi + (hi - lo)].every(x => {
        const y = g(x), v = Math.abs(y);
        return v > 0 && v <= 1e6 * 4 * Number.EPSILON * size(x, y);
    });
    for (let i = 0; i < xs.length; i++) {
        if (zeroAt[i]) {
            let j = i;
            while (j + 1 < xs.length && zeroAt[j + 1]) j++;
            if (j === i) out.push(xs[i]);
            else {
                const lo = end(i - 1, i), hi = end(j + 1, j);
                // A curve that only flattens onto zero touches it at one
                // point, wherever the window has both ends of it. How few
                // samples lie on it says nothing: zoomed out, max(0, |x − ½| − ½)
                // lies on 0 from 0 to 1 over two samples.
                if (i > 0 && j < xs.length - 1 && flattens(lo.x, hi.x)) out.push((lo.x + hi.x) / 2);
                else stretches.push({ lo: lo.x, hi: hi.x, joins: [lo.joins, hi.joins] });
            }
            i = j;
            continue;
        }
        if (i === 0) continue;
        const p = ys[i - 1], y = ys[i];
        if (!Number.isFinite(p) || !Number.isFinite(y) || zeroAt[i - 1]) continue;
        if ((p < 0) !== (y < 0)) {
            const x = bisect(g, xs[i - 1], xs[i], p, y);
            if (Number.isFinite(x)) out.push(x);
        }
    }
    // Touching without crossing: a turn of g that sits on zero. A touch leaves
    // only the rounding of g's own arithmetic, whatever the window: what is
    // left must be no more than g wobbles between the floats right beside the
    // turn (x² − 2000x + 1000000 at 1000), or than the rounding of the two
    // heights g is the difference of. A gap of 1 under x² + 11 against 10
    // stays a gap at any zoom. `beside` covers a g with no rounding at all,
    // where the search stops a hair from the touch.
    for (const t of turns) {
        const a = Math.abs(t.y);
        if (a > zero || stretches.some(s => t.x >= s.lo && t.x <= s.hi)) continue;
        if (a <= 1e-20 * t.beside || a <= 1e-12 * size(t.x, t.y) || a <= 4 * wobble(g, t.x)) out.push(t.x);
    }
    const tol = 1e-9 * Math.max(1, Math.abs(xs[xs.length - 1] - xs[0]));
    return { points: out.sort((a, b) => a - b).filter((x, i, all) => i === 0 || x - all[i - 1] > tol), stretches, all: false };
}

/**
 * Where sampled g crosses or touches zero, as points; [] for a g that is zero
 * throughout. A stretch on zero is named where the curve runs onto or off it
 * (max(0, x) at 0), never sample by sample, and not where it jumps (floor) or
 * the window cuts it.
 */
function zerosOf(g: (x: number) => number, xs: number[], ys: number[], turns?: Turn[], size?: HeightAt): number[] {
    const { points, stretches } = levelSet(g, xs, ys, turns, size);
    if (!stretches.length) return points;
    const ends = stretches.flatMap(s => [...(s.joins[0] ? [s.lo] : []), ...(s.joins[1] ? [s.hi] : [])]);
    return [...points, ...ends].sort((a, b) => a - b);
}

/**
 * Every interior turn of sampled g, refined; a spike (1/x² at 0) is not a turn.
 * With `nearZero`, only the turns that can land within it of zero.
 */
function turnsOf(g: (x: number) => number, xs: number[], ys: number[], nearZero?: number): Turn[] {
    const out: Turn[] = [];
    for (let i = 1; i < xs.length - 1; i++) {
        const y0 = ys[i - 1], y1 = ys[i];
        if (!Number.isFinite(y0) || !Number.isFinite(y1)) continue;
        const d1 = y1 - y0;
        if (d1 === 0) continue;
        // The step after, past a short flat run (a peak that falls between two
        // samples of equal height reads as up, level, down).
        let j = i;
        while (j < xs.length - 1 && j - i < 3 && ys[j + 1] === ys[j]) j++;
        if (j + 1 >= xs.length) break;
        const y2 = ys[j + 1];
        if (!Number.isFinite(y2)) continue;
        const d2 = y2 - ys[j];
        if (d2 === 0 || (d1 > 0) === (d2 > 0)) continue;
        const kind = d1 > 0 ? 'max' : 'min';
        // A smooth turn overshoots the sampled peak by a fraction of a step;
        // an asymptote between two samples runs off to infinity.
        const step = Math.abs(d1) + Math.abs(d2);
        const slack = 2 * step + 1e-12 * Math.max(1, Math.abs(y1));
        // Kept turns lie within `slack` of y1, so one this far from zero cannot reach it.
        if (nearZero !== undefined && Math.abs(y1) > slack + nearZero) continue;
        const t = turn(g, xs[i - 1], xs[j + 1], kind === 'max' ? 1 : -1);
        if (!t) continue;
        if (Math.abs(t.y - y1) > slack) continue;
        out.push({ ...t, kind, beside: Math.max(Math.abs(y0), Math.abs(y2)) });
        i = j;
    }
    return out;
}

/**
 * Every x in the window where g crosses or touches zero, sorted; the stretches
 * it stays on zero, from x to x (max(0, x) for x ≤ 0); and whether g is zero
 * all through (a level line asked for its own level: every x is one). `size`
 * as levelSet's.
 */
export function zerosIn(g: (x: number) => number, window: Domain, xLog = false, size?: HeightAt): { xs: number[]; stretches: Domain[]; everywhere: boolean } {
    if (!(window[0] < window[1]) || (xLog && !(window[0] > 0))) return { xs: [], stretches: [], everywhere: false };
    const xs = grid(window, xLog);
    const set = levelSet(g, xs, xs.map(g), undefined, size);
    return { xs: set.points, stretches: set.stretches.map(s => [s.lo, s.hi] as Domain), everywhere: set.all };
}

function spanOf(values: number[]): number {
    let lo = Infinity, hi = -Infinity;
    for (const v of values) if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    return hi > lo ? hi - lo : Math.max(Math.abs(hi), 1);
}

/**
 * Every point of interest on the function curves inside the x window, sorted
 * by x. Never throws: an expression that will not evaluate contributes nothing.
 */
export function findKeyPoints(data: unknown[], window: Domain, evaluate: PlotEvaluator, opts: { xLog?: boolean } = {}): KeyPoint[] {
    const xLog = !!opts.xLog;
    if (!(window[0] < window[1]) || (xLog && !(window[0] > 0))) return [];
    const curves = curvesOf(Array.isArray(data) ? data : [], window);
    if (!curves.length) return [];
    // Each curve is sampled over the part of the window it is drawn on (a
    // range of [1, 1.002] holds no point of a window-wide grid), and a pair
    // over the part they share. One grid per stretch, so curves drawn across
    // the whole window share their samples.
    const grids = new Map<string, number[]>();
    const gridOver = (lo: number, hi: number) => {
        const key = `${lo} ${hi}`;
        let xs = grids.get(key);
        if (!xs) grids.set(key, xs = grid([lo, hi], xLog));
        return xs;
    };
    const fns = curves.map(c => (x: number): number => {
        if (x < c.lo || x > c.hi) return NaN;
        try {
            const y = evaluate(c.datum, 'fn', { x });
            return typeof y === 'number' ? y : NaN;
        } catch { return NaN; }
    });
    const grids1 = curves.map(c => gridOver(c.lo, c.hi));
    const samples = fns.map((f, ci) => grids1[ci].map(f));
    // How steep each curve is at x: how far a point found on it can sit in y
    // from the same point found another way, by a few floats' error in x.
    const fnOf = new Map(curves.map((c, ci) => [c.index, fns[ci]]));
    const steepness = (curvesOn: number[], x: number) => {
        const d = 1e-6 * Math.max(1, Math.abs(x));
        let s = 0;
        for (const c of curvesOn) {
            const f = fnOf.get(c)!;
            const v = Math.abs(f(x + d) - f(x - d)) / (2 * d);
            if (Number.isFinite(v)) s = Math.max(s, v);
        }
        return s;
    };
    const found: KeyPoint[] = [];
    const add = (kind: KeyPointKind, curvesOn: number[], list: Found[]) => {
        if (list.length > PER_CURVE_CAP) return;
        for (const p of list) if (Number.isFinite(p.x) && Number.isFinite(p.y)) found.push({ x: p.x, y: p.y, kinds: [kind], curves: curvesOn });
    };

    curves.forEach((c, ci) => {
        const f = fns[ci], xs = grids1[ci], ys = samples[ci];
        // A level line (y = 10) has no turn, and where it meets the y axis is
        // the line itself: the only point it has is where it crosses another.
        const finite = ys.filter(Number.isFinite);
        if (finite.length && finite.every(v => v === finite[0])) return;
        const turns = turnsOf(f, xs, ys);
        add('max', [c.index], turns.filter(t => t.kind === 'max'));
        add('min', [c.index], turns.filter(t => t.kind === 'min'));
        add('root', [c.index], zerosOf(f, xs, ys, turns).map(x => ({ x, y: 0 })));
        if (!xLog && c.lo <= 0 && c.hi >= 0) {
            const y = f(0);
            if (Number.isFinite(y)) add('yIntercept', [c.index], [{ x: 0, y }]);
        }
    });

    // A curve that is 0 everywhere is the x axis drawn over: where another
    // curve meets it is that curve's x-intercept, already named.
    const xAxisLine = samples.map(ys => {
        const finite = ys.filter(Number.isFinite);
        return finite.length > 0 && finite.every(v => v === 0);
    });
    for (let a = 0; a < curves.length; a++) {
        for (let b = a + 1; b < curves.length; b++) {
            if (xAxisLine[a] || xAxisLine[b]) continue;
            const lo = Math.max(curves[a].lo, curves[b].lo), hi = Math.min(curves[a].hi, curves[b].hi);
            if (!(lo < hi)) continue;
            const fa = fns[a], fb = fns[b];
            const xs = gridOver(lo, hi);
            const sa = xs === grids1[a] ? samples[a] : xs.map(fa);
            const sb = xs === grids1[b] ? samples[b] : xs.map(fb);
            const g = (x: number) => fa(x) - fb(x);
            const gs = sa.map((v, i) => v - sb[i]);
            const size: HeightAt = (x, y, i) => { const h = i === undefined ? fa(x) : sa[i]; return Math.max(Math.abs(h), Math.abs(h - y)); };
            add('intersection', [curves[a].index, curves[b].index],
                zerosOf(g, xs, gs, undefined, size).map(x => ({ x, y: fa(x) })));
        }
    }

    // Past the cap, the most telling points stay (crossings first, then
    // turns, then intercepts), wherever along the window they are. Within one
    // kind the sort is stable, so the left-most of that kind are the ones kept.
    const merged = merge(found, window[1] - window[0], steepness, xLog);
    if (merged.length <= TOTAL_CAP) return merged;
    const rank = (p: KeyPoint) => KIND_ORDER.indexOf(p.kinds[0]);
    return [...merged].sort((a, b) => rank(a) - rank(b)).slice(0, TOTAL_CAP).sort((a, b) => a.x - b.x);
}

/**
 * One point per place: a vertex on the x axis is one dot that is two things,
 * not two dots. "The same place" in y is measured at the point itself: a
 * ten-millionth of its height, plus what a few floats' error in x moves it on
 * the steepest curve it lies on. So two steep lines crossing on the axis are
 * one dot, while (0, 0) and (0, 1) stay two however steep or far-off the
 * other curves are.
 */
function merge(points: KeyPoint[], xSpan: number, steepness: (curves: number[], x: number) => number, xLog: boolean): KeyPoint[] {
    const out: KeyPoint[] = [];
    const ey = (p: KeyPoint, q: KeyPoint) => 1e-7 * Math.max(1, Math.abs(p.y), Math.abs(q.y))
        + steepness([...new Set([...p.curves, ...q.curves])], p.x) * 8 * Number.EPSILON * Math.max(1, Math.abs(p.x));
    // On a log axis "the same place" is relative: 1.00 and 1.05 are far apart on 1…10⁶.
    const ex = (x: number) => 1e-7 * (xLog ? Math.abs(x) : xSpan);
    for (const p of points.sort((a, b) => a.x - b.x)) {
        const same = out.find(q => Math.abs(q.x - p.x) <= ex(p.x) && Math.abs(q.y - p.y) <= ey(p, q));
        if (!same) { out.push({ ...p, kinds: [...p.kinds], curves: [...p.curves] }); continue; }
        for (const k of p.kinds) if (!same.kinds.includes(k)) same.kinds.push(k);
        for (const c of p.curves) if (!same.curves.includes(c)) same.curves.push(c);
        same.kinds.sort((a, b) => KIND_ORDER.indexOf(a) - KIND_ORDER.indexOf(b));
    }
    return out;
}

/**
 * How many decimals a coordinate is written with: enough to tell neighbouring
 * points apart at this zoom, about three significant digits of the span.
 */
export function decimalsFor(span: number): number {
    if (!(span > 0) || !Number.isFinite(span)) return 3;
    return Math.max(0, Math.min(8, 3 - Math.floor(Math.log10(span))));
}

/**
 * One coordinate rounded for reading, with float noise taken off first
 * (9.999999999999998 is 10) and trailing zeros left off (10, not 10.000).
 * Returns the value and how many decimals it needs.
 */
export function roundForReading(v: number, decimals: number): { value: number; decimals: number } {
    const near = Math.round(v);
    // Not for 0: 1e-10 on a log axis is a value, and noise around 0 rounds to 0 below anyway.
    if (near !== 0 && Math.abs(v - near) <= 1e-9 * Math.abs(v)) return { value: near, decimals: 0 };
    const f = 10 ** decimals;
    let value = Math.round(v * f) / f;
    if (Object.is(value, -0)) value = 0;
    let d = decimals;
    while (d > 0 && Math.abs(Math.round(value * 10 ** (d - 1)) / 10 ** (d - 1) - value) < 1e-12) d--;
    return { value, decimals: d };
}

const SUPERSCRIPT = '⁰¹²³⁴⁵⁶⁷⁸⁹';
/** −10 as "⁻¹⁰". */
export const superscript = (n: number) => (n < 0 ? '⁻' : '') + String(Math.abs(n)).replace(/\d/g, d => SUPERSCRIPT[Number(d)]);

/**
 * One value rounded for reading (roundForReading), written by `format` with
 * the minus sign the axis ticks print (d3 writes U+2212), not a hyphen.
 */
export function valueText(v: number, decimals: number, format: (v: number, decimals: number) => string): string {
    const r = roundForReading(v, decimals);
    return (r.value < 0 ? '−' : '') + format(Math.abs(r.value), r.decimals);
}

/**
 * A value written as a power of ten: one too small for eight decimals to hold
 * three digits (a log axis down to 10⁻¹⁴), never as 0: "3.16 × 10⁻⁸"; or one
 * too long to read out in full (2¹⁰⁰): "1.27 × 10³⁰".
 */
export function powerOfTenText(v: number, format: (v: number, decimals: number) => string): string {
    let e = Math.floor(Math.log10(Math.abs(v)));
    let m = roundForReading(Math.abs(v) / 10 ** e, 2);
    if (m.value >= 10) m = roundForReading(Math.abs(v) / 10 ** ++e, 2);
    return `${v < 0 ? '−' : ''}${format(m.value, m.decimals)} × 10${superscript(e)}`;
}

/**
 * "(3.322, 10)". `format` writes one number with exactly `decimals` decimals
 * in the reader's style; where that style writes a decimal comma, the pair is
 * split with a semicolon, as those languages write a coordinate: (3,322; 10).
 * Everywhere else the comma is the pair's own, so a number inside it drops its
 * grouping commas: (20, 2653.3), as a textbook prints a point.
 */
export function coordinateText(
    x: number, y: number, xSpan: number, ySpan: number,
    format: (v: number, decimals: number) => string,
    axes: { xLog?: boolean; yLog?: boolean; minDecimals?: number } = {},
): string {
    // A log axis has no one span to read to: 3.7 and 370000 share it. There
    // each value keeps three significant digits of its own.
    const own = (v: number) => (v === 0 ? 0 : Math.max(0, Math.min(8, 2 - Math.floor(Math.log10(Math.abs(v))))));
    // Below a millionth, eight decimals cannot hold three digits (a log axis
    // down to 10⁻¹⁴): such a value is written as a power of ten, never as 0.
    const tiny = (v: number, log?: boolean) => !!log && v !== 0 && Math.abs(v) < 1e-6;
    // One precision for the pair: (−1.449, −1.9) reads as a mistake beside a
    // calculator's −1.899, even though −1.90 is the right rounding of its axis.
    const decimals = Math.max(
        axes.xLog ? (tiny(x, true) ? 0 : own(x)) : decimalsFor(xSpan),
        axes.yLog ? (tiny(y, true) ? 0 : own(y)) : decimalsFor(ySpan),
        axes.minDecimals ?? 0,
    );
    const one = (v: number, log?: boolean) => (tiny(v, log) ? powerOfTenText(v, format) : valueText(v, decimals, format));
    const [a, b] = [one(x, axes.xLog), one(y, axes.yLog)];
    if (format(1.5, 1).includes(',')) return `(${a}; ${b})`;
    return `(${a.replace(/,/g, '')}, ${b.replace(/,/g, '')})`;
}
