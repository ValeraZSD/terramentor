/**
 * What a learner asks a function graph when they type a number: y at an x on
 * every curve, every x where a curve reaches a y, the slope at an x, and the
 * area under a curve between two x values. A graphing calculator's CALC menu
 * (value, dy/dx, ∫f(x)dx) and GeoGebra's Function Inspector answer the same
 * questions; here the answers come from the expressions, never the pixels.
 *
 * Pure: an evaluator with function-plot's signature, no DOM
 * (`tools/plot-scaling-gates.mjs`).
 */
import type { Domain, PlotEvaluator } from './plotDomain';
import { decimalsFor, powerOfTenText, turn, valueText, zerosIn } from './plotKeyPoints';
import { parseNumber } from '../answer/formats';

type Datum = Record<string, unknown>;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The x range a curve is drawn over, if the spec limits it (`range`). */
function ownRange(datum: Datum): Domain | null {
    const r = datum.range;
    return Array.isArray(r) && isNum(r[0]) && isNum(r[1]) && r[0] < r[1] ? [r[0], r[1]] : null;
}

/** A curve the key names, with what it shows beside the curve's colour. */
export interface ReadoutCurve {
    /** The curve's place in the spec's `data`. */
    index: number;
    datum: Datum;
    color: string;
    /** A name the spec gave it (`legend`, `label`, `title`, `name`), shown before the formula. */
    name: string | null;
    fn: string;
}

/** The name a spec gave an entry of its `data`, read as a chart key reads it. */
function specName(datum: Datum): string | null {
    const named = [datum.legend, datum.label, datum.title, datum.name].find(v => typeof v === 'string' && v.trim());
    return typeof named === 'string' ? named.trim() : null;
}

/** Points the key names: the spec marked them and said what they are ("Settles: 4 cups at 6"). */
export interface KeyPoints { index: number; color: string; name: string }

export function keyPoints(data: unknown[]): KeyPoints[] {
    return data.flatMap((d, index) => {
        if (!d || typeof d !== 'object' || Array.isArray(d)) return [];
        const datum = d as Datum, name = specName(datum);
        if (!name || datum.fnType !== 'points' || !Array.isArray(datum.points) || !datum.points.length) return [];
        return [{ index, color: typeof datum.color === 'string' ? datum.color : 'currentColor', name }];
    });
}

/** The curves the key names: function graphs of x, not points, text or parametric curves. */
export function keyCurves(data: unknown[]): ReadoutCurve[] {
    const out: ReadoutCurve[] = [];
    data.forEach((d, index) => {
        if (!d || typeof d !== 'object' || Array.isArray(d)) return;
        const datum = d as Datum;
        if (typeof datum.fn !== 'string') return;
        if (datum.fnType !== undefined && datum.fnType !== 'linear') return;
        if (datum.graphType === 'scatter' || datum.graphType === 'text') return;
        out.push({
            index,
            datum: { ...datum },
            color: typeof datum.color === 'string' ? datum.color : 'currentColor',
            name: specName(datum),
            fn: datum.fn,
        });
    });
    return out;
}

/** f(x) as the graph draws it: null where the curve is not drawn or has no value. */
export function valueAt(datum: Datum, x: number, evaluate: PlotEvaluator): number | null {
    if (!Number.isFinite(x)) return null;
    const r = ownRange(datum);
    if (r && (x < r[0] || x > r[1])) return null;
    try {
        const y = evaluate(datum, 'fn', { x });
        return isNum(y) ? y : null;
    } catch {
        return null;
    }
}

/** How many x values a level lists before it says there are more. */
export const LEVEL_CAP = 8;

export interface LevelHits {
    /** Where the curve reaches the level, sorted. */
    xs: number[];
    /** Where it stays on the level, from x to x (max(0, x) at 0 is every x up to 0). */
    stretches: Domain[];
    /** The curve IS the level (y = 10 asked for 10): every x. */
    every: boolean;
    /** Found past the window: the answer, but no dot on the graph shows it. */
    outside: boolean;
    /** More than LEVEL_CAP: the first ones are listed. */
    more: boolean;
    /** Nothing found: the widest stretch of x searched, which is all it can say; null where none can be. */
    searched: Domain | null;
}

/**
 * Every x where the curve reaches `level`. The window first, since what is on
 * screen is what the learner is reading; when it has none, the search widens
 * (4×, 16×, 64× the window about its middle), so 2ˣ = 100 is answered on a
 * graph drawn from 0 to 5 rather than called impossible.
 */
export function xsAt(datum: Datum, level: number, window: Domain, evaluate: PlotEvaluator, opts: { xLog?: boolean } = {}): LevelHits {
    const none: LevelHits = { xs: [], stretches: [], every: false, outside: false, more: false, searched: null };
    if (!Number.isFinite(level) || !(window[0] < window[1])) return none;
    const f = (x: number) => {
        const y = valueAt(datum, x, evaluate);
        return y === null ? NaN : y - level;
    };
    // A level line (y = 10) at another height never reaches this one: there is no search to report.
    if (typeof datum.fn === 'string' && !/x/i.test(datum.fn) && Math.abs(f(window[0])) > 1e-12 * Math.max(1, Math.abs(level))) return none;
    const r = ownRange(datum);
    const clip = (w: Domain): Domain | null => {
        const lo = r ? Math.max(w[0], r[0]) : w[0];
        const hi = r ? Math.min(w[1], r[1]) : w[1];
        return lo < hi ? [lo, hi] : null;
    };
    const xLog = !!opts.xLog;
    const ROUNDS = 4;
    // The curve's own height beside the level's, for the rounding between them.
    const size = (_x: number, y: number) => Math.max(Math.abs(level), Math.abs(y + level));
    let searched: Domain | null = null;
    for (let round = 0; round < ROUNDS; round++) {
        let w: Domain;
        if (round === 0) w = window;
        else if (xLog) {
            const [a, b] = [Math.log10(window[0]), Math.log10(window[1])];
            const mid = (a + b) / 2, half = (b - a) / 2 * 4 ** round;
            w = [10 ** (mid - half), 10 ** (mid + half)];
        } else {
            const mid = (window[0] + window[1]) / 2, half = (window[1] - window[0]) / 2 * 4 ** round;
            w = [mid - half, mid + half];
        }
        const part = clip(w);
        if (!part) continue;
        searched = part;
        let { xs, stretches, everywhere } = zerosIn(f, part, xLog, size);
        if (everywhere) {
            // On the level all over this window, which says nothing past it:
            // a curve drawn only over its own range lies on it across that
            // range at most (y = 2 from −2 to 2), so the range itself is asked;
            // any other must hold it over the widest window too, at every
            // sample (√x panned to [−1, 0] is undefined but at 0), before it
            // is "every x"; else the wider window finds where it leaves.
            if (r) ({ xs, stretches, everywhere } = zerosIn(f, r, xLog, size));
            if (r && everywhere) stretches = [r];
            else if (r) { /* the range's own answer */ } else {
                const n = 64, at = Array.from({ length: n + 1 }, (_, i) => part[0] + (part[1] - part[0]) * i / n);
                const defined = at.filter(x => Number.isFinite(f(x)));
                if (defined.length === at.length) {
                    if (round === ROUNDS - 1) return { ...none, every: true };
                    continue;
                }
                // Defined at one x only (√x through [−1, 0] at 0): that x.
                if (defined.length === 1 && round === 0) xs = defined;
                else continue;
            }
        }
        // A point is a stretch from x to the same x, so both are listed in order.
        const found = [...xs.map(x => [x, x] as Domain), ...stretches].sort((a, b) => a[0] - b[0]);
        if (!found.length) continue;
        // Past the window when none of it is in view.
        const outside = !found.some(s => s[1] >= window[0] && s[0] <= window[1]);
        // Past the window, the nearest ones to it; inside it, left to right.
        const mid = (window[0] + window[1]) / 2;
        const off = (s: Domain) => (s[0] > mid ? s[0] - mid : s[1] < mid ? mid - s[1] : 0);
        const kept = outside ? [...found].sort((a, b) => off(a) - off(b)).slice(0, LEVEL_CAP).sort((a, b) => a[0] - b[0]) : found.slice(0, LEVEL_CAP);
        return {
            xs: kept.filter(s => s[0] === s[1]).map(s => s[0]),
            stretches: kept.filter(s => s[0] !== s[1]),
            every: false,
            outside,
            more: found.length > LEVEL_CAP,
            searched: null,
        };
    }
    const past = xLog || !searched ? null : onStraight(datum, level, searched, evaluate);
    if (past !== null) return { ...none, xs: [past], outside: true };
    return { ...none, searched };
}

/**
 * Where a straight line meets the level past the stretch searched: 2x + 1 is
 * 515 at 257, one step of algebra however far off. Null for any other curve,
 * or where the line is not drawn that far.
 */
function onStraight(datum: Datum, level: number, [lo, hi]: Domain, evaluate: PlotEvaluator): number | null {
    // Places no round step shares: a staircase is on its line at every whole x,
    // and so is x + sin(2πx).
    const pts = [0, Math.SQRT2 / 6, Math.SQRT2 - 1, Math.LN2, 1].map(s => { const x = lo + s * (hi - lo); return [x, valueAt(datum, x, evaluate) ?? NaN]; });
    const [[x0, y0], [x1, y1]] = [pts[0], pts[4]];
    const slope = (y1 - y0) / (x1 - x0), size = Math.max(Math.abs(y0), Math.abs(y1));
    // Flat but for its rounding is a level line, which meets no other level.
    if (!(Math.abs(y1 - y0) > 1e-9 * size) || !pts.every(([x, y]) => Math.abs(y0 + slope * (x - x0) - y) <= 1e-12 * size)) return null;
    let x = x0 + (level - y0) / slope;
    for (let k = 0; k < 2; k++) {
        const y = valueAt(datum, x, evaluate);
        if (y === null) return null;
        x += (level - y) / slope;
    }
    const y = valueAt(datum, x, evaluate);
    return y !== null && Math.abs(y - level) <= 1e-9 * Math.max(size, Math.abs(level)) ? x : null;
}

/**
 * For a level the curve was not found to reach: the lowest or highest y it has
 * where it was looked for, when the level lies past it (x² − 4 asked for −5
 * goes no lower than −4). Null where the search shows no such turn: the curve
 * is on both sides of the level (1/x at 0), or still on its way at the edge of
 * the search (2ˣ at −1 nears 0 and never turns).
 */
export function shortOf(datum: Datum, level: number, window: Domain, searched: Domain, evaluate: PlotEvaluator, xLog = false): { end: 'lowest' | 'highest'; y: number } | null {
    const f = (x: number) => valueAt(datum, x, evaluate) ?? NaN;
    const r = ownRange(datum);
    const grid = ([lo, hi]: Domain, n: number) => Array.from({ length: n + 1 }, (_, i) => (
        i === 0 ? lo : i === n ? hi : xLog && lo > 0 ? lo * (hi / lo) ** (i / n) : lo + (hi - lo) * i / n));
    // The window finely, since a narrow turn there is one the learner sees; the rest of the search coarsely.
    const near: Domain = [Math.max(window[0], searched[0]), Math.min(window[1], searched[1])];
    const xs = [...grid(searched, 1200), ...(near[0] < near[1] ? grid(near, 400) : [])].sort((a, b) => a - b).filter((x, i, all) => x !== all[i - 1]);
    const ys = xs.map(f);
    const seen = ys.filter(Number.isFinite);
    if (!seen.length) return null;
    const end = seen.every(y => y > level) ? 'lowest' as const : seen.every(y => y < level) ? 'highest' as const : null;
    if (!end) return null;
    const sign = end === 'highest' ? 1 : -1;
    let best = -1;
    ys.forEach((y, i) => { if (Number.isFinite(y) && (best < 0 || sign * y > sign * ys[best])) best = i; });
    // The curve's own end (it is drawn over a range) is a place it has; the search's edge is only where looking stopped.
    if (r && (xs[best] === r[0] || xs[best] === r[1])) return { end, y: ys[best] };
    if (best === 0 || best === xs.length - 1) return null;
    // Beside a place where it has no value it did not turn, it stopped (ln x
    // near 0 only runs out of samples), unless that is one missing point beside
    // which the curve settles on a height, on each side: sin(x)/x at 0.
    const upTo = (side: 1 | -1) => (Number.isFinite(ys[best + side]) ? xs[best + side]
        : Number.isFinite(ys[best + 2 * side]) ? besideHole(f, xs[best + side], xs[best]) : null);
    const left = upTo(-1), right = upTo(1);
    if (left === null || right === null) return null;
    const at = turn(f, left, right, sign);
    if (!at) return null;
    const y = sign * at.y > sign * ys[best] ? at.y : ys[best];
    return sign * (level - y) > 0 ? { end, y } : null;
}

/**
 * The x just beside a single missing point, on the side of `from`; null where
 * the curve does not settle on a height there (ln|x| at 0 runs off without end).
 */
function besideHole(f: (x: number) => number, hole: number, from: number): number | null {
    const gap = from - hole;
    const settles = (s: number) => {
        const near = f(hole + 1e-3 * s), nearer = f(hole + 1e-5 * s);
        return Math.abs(near - nearer) <= 0.01 * Math.abs(f(hole + s) - f(hole + 2 * s)) + 1e-9 * Math.max(1, Math.abs(near));
    };
    return settles(gap) && settles(-gap) ? hole + 1e-5 * gap : null;
}

/** Why a curve has no y at x: nothing is there, or the number is past what a computer writes (2ˣ at 5000). */
export function tooLarge(datum: Datum, x: number, evaluate: PlotEvaluator): boolean {
    // Past the curve's own end there is nothing drawn, however large the number would be.
    const r = ownRange(datum);
    if (r && (x < r[0] || x > r[1])) return false;
    const past = (at: number) => { try { return Math.abs(Number(evaluate(datum, 'fn', { x: at }))) === Infinity; } catch { return false; } };
    // At a pole (1/x at 0) only the one point is infinite, never the x beside it.
    const by = 1e-6 * Math.max(1, Math.abs(x));
    return past(x) && (past(x + by) || past(x - by));
}

/**
 * The slope of the curve at x (dy/dx), or null where it has none: a gap, a
 * pole, or a corner such as |x| at 0, whose two sides disagree.
 */
export function slopeAt(datum: Datum, x: number, evaluate: PlotEvaluator, span = Infinity): number | null {
    const f = (t: number) => valueAt(datum, t, evaluate);
    const y = f(x);
    if (y === null) return null;
    // Never a step wider than the window's own detail: sin(880πx) over 5 ms.
    const widest = 1e-4 * Math.min(Math.max(1, Math.abs(x)), span);
    // A curve that bends or ends within that step (ln x at 0.00005) has a slope
    // all the same, seen from closer; a corner or a pole has none from anywhere.
    // Last, a step in proportion to x itself: −log₁₀x at 10⁻⁹, on a log axis.
    const steps = [1, 30, 900, 27000].map(closer => widest / closer), own = 1e-4 * Math.abs(x);
    if (own > 0 && own < steps[3]) steps.push(own);
    for (const h of steps) {
        const d = slopeOver(f, x, y, h);
        if (d === null) continue;
        // From this close, rounding alone would make a slope up.
        return h < widest && 16 * Number.EPSILON * Math.abs(y) / h > 1e-5 * Math.max(1, Math.abs(d)) ? null : d;
    }
    return null;
}

/** The slope at x measured over a step of h; null where it does not settle there. */
function slopeOver(f: (t: number) => number | null, x: number, y: number, h: number): number | null {
    const central = (h: number): number | null => {
        const a = f(x + h), b = f(x - h);
        return a === null || b === null ? null : (a - b) / (2 * h);
    };
    // What rounding alone may leave in a slope over that step: 1000 − x² over
    // a window of 10⁻³ has more of it than of curve.
    const noise = 16 * Number.EPSILON * Math.abs(y) / h;
    const d1 = central(h), d2 = central(h / 2);
    if (d1 === null || d2 === null) return null;
    // Richardson: the h² error of the central difference cancels.
    const d = (4 * d2 - d1) / 3;
    // A corner: the gap between the two one-sided slopes. On a smooth curve it
    // is about h·f″ and halves with h; at a corner it stays the size it is.
    const gap = (s: number): number | null => {
        const right = f(x + s), left = f(x - s);
        return right === null || left === null ? null : (right - y) / s - (y - left) / s;
    };
    const g1 = gap(h), g2 = gap(h / 2);
    if (g1 === null || g2 === null) return null;
    if (Math.abs(g2) > 1e-6 * Math.max(1, Math.abs(d)) + 4 * noise && Math.abs(g2) > 0.75 * Math.abs(g1)) return null;
    // A vertical tangent with both sides alike (∛x at 0): no corner, but the
    // centred estimates keep growing as the step shrinks. On a smooth curve
    // they agree to about h²·f‴.
    if (Math.abs(d2 - d1) > 1e-3 * Math.max(1, Math.abs(d)) + noise) return null;
    // At a turn the estimate is only what rounding left (x² − 2x at 1 gave
    // 1.85 × 10⁻¹³). Noise changes with the step it is measured by; a real
    // slope, however small, does not.
    if (d !== 0 && Math.abs(d) <= Math.max(1e-6 * Math.max(1, Math.abs(y)), noise)) {
        const again = [[0.83, 0.37], [0.61, 0.29]].map(([p, q]) => {
            const a = central(h * p), b = central(h * q);
            return a === null || b === null ? NaN : (p * p * b - q * q * a) / (p * p - q * q);
        });
        if (again.some(v => !(Math.abs(v - d) <= 0.02 * Math.abs(d)))) return 0;
    }
    return Number.isFinite(d) ? d : null;
}

/**
 * A line dragged onto a named turn stands within about 10⁻⁸ of it, and there
 * the slope is 10⁻⁸ and not the 0 the learner brought it there to see. The
 * turn itself, when a curve has one that close; `x` as it is when not.
 */
export function onTurn(data: Datum[], x: number, span: number, evaluate: PlotEvaluator): number {
    for (const datum of data) {
        const at = slopeAt(datum, x, evaluate, span);
        if (!at) continue;
        const e = 1e-4 * Math.min(Math.max(1, Math.abs(x)), span);
        const a = slopeAt(datum, x + e, evaluate, span), b = slopeAt(datum, x - e, evaluate, span);
        if (a === null || b === null || a === b) continue;
        const step = at * 2 * e / (a - b);
        if (Math.abs(step) > 1e-6 * span) continue;
        const next = slopeAt(datum, x - step, evaluate, span);
        if (next !== null && Math.abs(next) < Math.abs(at)) return x - step;
    }
    return x;
}

/** The evaluations an area may spend before it is called unbounded (a pole in the interval). */
const AREA_BUDGET = 100_000;

/**
 * The signed area between the curve and the x axis from a to b (∫ₐᵇ f dx):
 * the part under the axis counts as negative, and b < a turns the sign, as in
 * any calculus book. Adaptive Simpson, to about nine digits. Null when the
 * curve is not there over the whole interval, or it runs off to infinity in
 * it (1/x from −1 to 1); an endpoint where the curve itself is undefined
 * (log x at 0) is approached rather than refused.
 */
export function areaBetween(datum: Datum, a: number, b: number, evaluate: PlotEvaluator): number | null {
    return integrate(datum, a, b, evaluate)?.value ?? null;
}

interface Sum { value: number; /** How far off it may be: what the last halving still changed. */ noise: number; /** Samples well inside it lie on both sides of the axis. */ mixed: boolean }

/** Where a stretch is asked once more before its five even samples are believed: off every even grid (1 − 1/φ), and the quartic through the five there. */
const OFF_GRID = 0.3819660112501051;
const OFF_GRID_WEIGHTS = [0, 1, 2, 3, 4].map(i => [0, 1, 2, 3, 4].reduce((w, j) => (j === i ? w : w * (OFF_GRID * 4 - j) / (i - j)), 1));
/** No fewer samples than this over the whole of an area. */
const AREA_SAMPLES = 512;

/**
 * `areaBetween`, with what its sum is worth. `open`: the ends the curve jumps
 * at, approached from inside whatever value stands on them. `budget`: what
 * the pieces of one area may still spend together. `apart`: the widest gap
 * between two samples.
 */
function integrate(datum: Datum, a: number, b: number, evaluate: PlotEvaluator, open: [boolean, boolean] = [false, false], budget = { left: AREA_BUDGET }, apart = Math.abs(b - a) / AREA_SAMPLES): Sum | null {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    if (a === b) return { value: 0, noise: 0, mixed: false };
    const sign = a < b ? 1 : -1;
    let [lo, hi] = a < b ? [a, b] : [b, a];
    const r = ownRange(datum);
    if (r && (lo < r[0] - 1e-12 * Math.max(1, Math.abs(r[0])) || hi > r[1] + 1e-12 * Math.max(1, Math.abs(r[1])))) return null;
    let spent = 0;
    const f = (x: number): number => {
        spent++;
        if (spent > AREA_BUDGET || --budget.left < 0) throw new Error('budget');
        const y = valueAt(datum, x, evaluate);
        if (y === null) throw new Error('gap');
        return y;
    };
    // An endpoint the curve is undefined at, moved in by a hair.
    const nudge = 1e-9 * (hi - lo);
    const endpoint = (x: number, inward: number, from: number): [number, number] | null => {
        for (let k = from; k < 5; k++) {
            const t = k === 0 ? x : x + inward * nudge * 10 ** (k - 1);
            const y = valueAt(datum, t, evaluate);
            if (y !== null) return [t, y];
        }
        return null;
    };
    const L = endpoint(lo, 1, open[0] ? 1 : 0), H = endpoint(hi, -1, open[1] ? 1 : 0);
    if (!L || !H) return null;
    // What the hair left out, by the power the curve climbs with there: like
    // 1/√x it is a finite sliver to add, like 1/x or steeper it has no end,
    // and neither has the area.
    let slivers = 0;
    for (const [end, [t, y], inward] of [[lo, L, 1], [hi, H, -1]] as const) {
        const d = Math.abs(t - end);
        if (!d) {
            // tan x at π/2 is 1.6e16, not undefined: the number nearest the
            // pole falls just beside it. An end that close to a pole of 1/x or
            // steeper is on it; 1/x from 10⁻¹² is not, and has its area.
            const y1 = valueAt(datum, end + inward * nudge, evaluate), y2 = valueAt(datum, end + inward * nudge * 100, evaluate);
            if (!y1 || !y2 || !(Math.abs(y) > Math.abs(y1))) continue;
            const power = Math.log10(Math.abs(y1 / y2)) / 2;
            if (power > 0.99 && nudge * Math.abs(y1 / y) ** (1 / power) <= 4 * Number.EPSILON * Math.max(1, Math.abs(end))) return null;
            continue;
        }
        if (y === 0) continue;
        const near = valueAt(datum, end + inward * d * 100, evaluate), far = valueAt(datum, end + inward * d * 1e4, evaluate);
        const climb = (a: number, b: number | null) => (b ? Math.log10(Math.abs(a / b)) / 2 : 0);
        const power = climb(y, near);
        // A power that still changes is no power: 1/(x ln x) climbs by 0.97
        // here and has no area all the same. No number, then, over a wrong one.
        if (power > 0.99 || (power > 0.8 && near && Math.abs(power - climb(near, far)) > 0.005)) return null;
        slivers += y * d / (1 - Math.max(0, power));
    }
    lo = L[0];
    hi = H[0];
    const simpson = (x0: number, x2: number, f0: number, f1: number, f2: number) => (x2 - x0) / 6 * (f0 + 4 * f1 + f2);
    let noise = 0, scale = 0;
    const step = (x0: number, x2: number, f0: number, f1: number, f2: number, whole: number, tol: number, depth: number): number => {
        const x1 = (x0 + x2) / 2;
        const fa = f((x0 + x1) / 2), fb = f((x1 + x2) / 2);
        const left = simpson(x0, x1, f0, fa, f1), right = simpson(x1, x2, f1, fb, f2);
        const diff = left + right - whole;
        // Samples in step with a wave see a constant, and with a staircase a
        // line: sin 31x + 2 from 0 to 10 was 3% off. The curve must also be
        // where they say it is between them.
        const settled = () => {
            if (Math.abs(diff) > 15 * tol || (x2 - x0) / 4 > apart) return false;
            const w = OFF_GRID_WEIGHTS, miss = Math.abs(f(x0 + OFF_GRID * (x2 - x0)) - (w[0] * f0 + w[1] * fa + w[2] * f1 + w[3] * fb + w[4] * f2));
            return miss <= 1e-6 * scale || miss * (x2 - x0) <= 1e3 * tol;
        };
        if (depth <= 0 || settled()) {
            noise += Math.abs(diff);
            return left + right + diff / 15;
        }
        return step(x0, x1, f0, fa, f1, left, tol / 2, depth - 1) + step(x1, x2, f1, fb, f2, right, tol / 2, depth - 1);
    };
    try {
        // A few panels first, so a narrow bump between the ends is seen. Their
        // inner edges are set off the even grid, each by its own fraction, so
        // a wave whose period divides the grid (cos 128πx from 0 to 1) is not
        // sampled at the same phase everywhere and taken for a constant.
        let above = 0, below = 0;
        const even = 16, inner = Array.from({ length: even - 1 }, (_, i) => lo + (hi - lo) * (i + 1 + 0.3 * Math.sin(2.39996 * (i + 1))) / even);
        // Zoomed far out, what a curve does it does near small numbers: the
        // bell e^(−x²) lies between two samples of a window 60 000 wide.
        // Never at a round number or its mirror: a hole or a pole sits there
        // (x/x at 0), and one sample on it leaves the whole area without a value.
        if (hi - lo > 100) for (let p = 1; p < Math.max(-lo, hi); p *= 10) inner.push(0.7312 * p, -0.5871 * p);
        const xs = [lo, ...[...new Set(inner)].filter(x => x > lo && x < hi).sort((p, q) => p - q), hi], PANELS = xs.length - 1;
        const ys = xs.map((x, i) => (i === 0 ? L[1] : i === PANELS ? H[1] : f(x)));
        for (const y of ys) scale = Math.max(scale, Math.abs(y));
        const mids = xs.slice(1).map((x, i) => f((xs[i] + x) / 2));
        for (const y of [...ys.slice(1, -1), ...mids]) { above = Math.max(above, y); below = Math.max(below, -y); }
        const mixed = Math.min(above, below) > 1e-9 * scale;
        // Each panel may be off by its share of the width: an equal share let the
        // short ones by a steep end be far off (1/x from 10⁻⁶ to 10⁶ by 1%).
        const sum = (tol: number) => {
            noise = 0;
            return mids.reduce((all, fm, i) => all + step(xs[i], xs[i + 1], ys[i], fm, ys[i + 1], simpson(xs[i], xs[i + 1], ys[i], fm, ys[i + 1]), tol * (xs[i + 1] - xs[i]) / (hi - lo), 40), 0);
        };
        const box = Math.max(1, scale) * (hi - lo);
        let total = sum(1e-10 * box);
        // Under a peak far higher than the rest, what is small beside peak times
        // width is not small beside the area: summed again to that.
        const fine = Math.max(1e-7 * Math.abs(total), 1e-15 * box);
        if (!mixed && fine < 1e-10 * box) total = sum(fine);
        total += slivers;
        return Number.isFinite(total) ? { value: sign * total, noise, mixed } : null;
    } catch {
        return null;
    }
}

/**
 * Where the curve jumps (a square wave, floor(x), x/|x|): the two x values each
 * jump lies between, as near as numbers go. Looked for where it changes side
 * without a zero, and where one step of the samples climbs far more than the
 * steps beside it; a curve that is only steep there climbs less and less as
 * the step is halved, and is left alone.
 */
function jumpsIn(g: (x: number) => number, lo: number, hi: number, zeros: number[]): Domain[] {
    const STEPS = 512, out: Domain[] = [];
    // A sample on a missing point (x/|x| at 0) is passed over, not a gap in the search.
    const at: Domain[] = [];
    for (let i = 0; i <= STEPS; i++) {
        const x = i === STEPS ? hi : lo + (hi - lo) * i / STEPS, y = g(x);
        if (Number.isFinite(y)) at.push([x, y]);
    }
    const climb = (i: number) => (i > 0 && i < at.length ? Math.abs(at[i][1] - at[i - 1][1]) : 0);
    for (let i = 1; i < at.length; i++) {
        const [p, gp] = at[i - 1], [q, gq] = at[i];
        const turns = gp * gq < 0 && !zeros.some(z => z >= p && z <= q);
        if (!turns && !(climb(i) > 8 * Math.max(climb(i - 1), climb(i + 1)) && climb(i) > 1e-9 * Math.max(Math.abs(gp), Math.abs(gq)))) continue;
        let l = p, r = q, gl = gp, gr = gq;
        for (let k = 0; k < 80; k++) {
            const mid = (l + r) / 2;
            if (mid <= l || mid >= r) break;
            const gm = g(mid);
            // The half that keeps the change of side, or else the most of the climb.
            const left = !Number.isFinite(gm) || (turns ? gm * gp <= 0 : Math.abs(gm - gl) >= Math.abs(gr - gm));
            if (left) { r = mid; if (Number.isFinite(gm)) gr = gm; } else { l = mid; gl = gm; }
        }
        if (turns || Math.abs(gr - gl) > 0.5 * climb(i)) out.push([l, r]);
    }
    return out;
}

/** The evaluations all the pieces of one area may spend: it is worked out again at every step of a drag. */
const AREA_TOTAL = 200_000;

/**
 * The area between the curve and the x axis from a to b, as geometry has it:
 * every part counts, above the axis or below, whichever way round a and b are
 * typed. `integral` is the signed ∫ₐᵇ f dx beside it, which differs only when
 * the curve dips under the axis (sin x over a period: area 4, integral 0).
 * The area is summed piece by piece between the curve's crossings, so no
 * kink in |f| is integrated across.
 */
export function areaUnder(datum: Datum, a: number, b: number, evaluate: PlotEvaluator): { area: number; integral: number } | null {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    const [lo, hi] = a < b ? [a, b] : [b, a];
    if (lo === hi) return { area: 0, integral: 0 };
    const g = (x: number) => valueAt(datum, x, evaluate) ?? NaN;
    const budget = { left: AREA_TOTAL };
    // The integral is the same pieces with their signs: summed over the whole
    // width at once, sin 31x from −5 to 5 came out as −0.7 (samples in step with
    // the wave) and a longer wave as no number at all.
    let area = 0, integral = 0, noise = 0;
    const add = (from: number, to: number, open: [boolean, boolean], finer: number): boolean => {
        // Cut where it crosses zero, where it lies along it and where it jumps, so no piece holds both signs.
        const zeros = zerosIn(g, [from, to]);
        const crossed = [...zeros.xs, ...zeros.stretches.flat()];
        const jumps = jumpsIn(g, from, to, crossed);
        // floor(x) from 0 to 1 is 0 all the way: the 1 it has at 1 is past the jump.
        const atFrom = jumps.find(([l]) => l <= from), atTo = jumps.find(([, r]) => r >= to);
        const last = atTo ? atTo[0] : to;
        const cuts: { l: number; r: number; jump: boolean }[] = [
            ...crossed.map(x => ({ l: x, r: x, jump: false })),
            ...jumps.map(([l, r]) => ({ l, r, jump: true })),
        ].filter(c => c.l > from && c.r < to).sort((p, q) => p.l - q.l);
        let start = atFrom ? atFrom[1] : from, jumped = open[0] || !!atFrom;
        for (const c of [...cuts, { l: last, r: last, jump: open[1] || !!atTo }]) {
            if (c.l > start) {
                const piece = integrate(datum, start, c.l, evaluate, [jumped, c.jump], budget, (hi - lo) / AREA_SAMPLES);
                if (piece === null) return false;
                // Crossings closer together than the search looks, or before its
                // first sample (ln x from 0 to 1000): the piece is searched again
                // in two, or there is no number, never a wrong one.
                if (piece.mixed) {
                    const part = start + OFF_GRID * (c.l - start);
                    if (!finer || !add(start, part, [jumped, false], finer - 1) || !add(part, c.l, [false, c.jump], finer - 1)) return false;
                } else {
                    area += Math.abs(piece.value);
                    integral += piece.value;
                    noise += piece.noise;
                }
            }
            start = Math.max(start, c.r);
            jumped = c.jump;
        }
        return true;
    };
    if (!add(lo, hi, [false, false], 2)) return null;
    if (a > b) integral = -integral;
    // The two halves of sin x from −π to π leave 10⁻¹⁷ of rounding, not an
    // integral. What the sum may itself be off by is the measure, never a share
    // of the area alone: 10¹²x + 1 from −1 to 1 has an integral of 2.
    const off = Math.min(1e-10 * area, noise + 256 * Number.EPSILON * area);
    return { area, integral: Math.abs(integral) <= off ? 0 : integral };
}

/**
 * A number the learner typed, read the way they write it: either decimal
 * mark, as an answer box reads it (parseNumber), the U+2212 minus and the
 * powers the graph prints, π, and simple arithmetic (3pi/2, 1/3, sqrt(2))
 * through the graph's own evaluator. Null for an empty field; NaN for text
 * that is not a number. `groupMark`: what the reader's number style parts
 * thousands with. Where that is a comma, 1,000 from them is a thousand; where
 * it is a point, 1.000 is.
 */
export function readTyped(text: string, evaluate: PlotEvaluator, groupMark = ''): number | null {
    // Powers as the graph writes them (10⁻⁷) before NFKC would flatten ² into 2;
    // then NFKC makes the full-width digits an East Asian keyboard types (１．５)
    // the plain ones.
    let t = text.replace(/[⁻⁺]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, p => `^(${[...p].map(c => {
        const d = SUPERSCRIPT.indexOf(c);
        return d >= 0 ? String(d) : c === '⁻' ? '-' : '+';
    }).join('')})`).normalize('NFKC').trim();
    if (!t) return null;
    // Longer than any number or sum a learner types: a paste, said to be no
    // number (the message quotes its start) before any pattern reads it.
    if (t.length > TYPED_MAX) return NaN;
    t = t.replace(/[−–]/g, '-').replace(/×/g, '*').replace(/÷/g, '/').replace(/π/g, 'pi');
    // The digits an Arabic or Persian number style writes (١٫٥, ۱٫۵) are typed
    // back the same way: their own decimal mark, and a thousands mark dropped.
    t = t.replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x6f0))
        .replace(/٫/g, '.').replace(/٬/g, '');
    // A plain number, the common case, is read as an answer box reads it,
    // whatever the number style shows: 0,5 and 0.5, 1.234,5 and 1 234,5.
    // Two marks in a row (1..5, 1 .5) or one before the power (5 e3) is a slip,
    // never read as a number its marks were dropped from.
    if (/^[-+]?(?=[^\d]*\d)[\d.,\s'’_]+(e[-+]?\d+)?$/i.test(t)) return /[.,\s'’_]{2}|[,\s'’_]e/i.test(t) ? NaN : writtenNumber(t, groupMark) ?? NaN;
    // Only numbers, π, e and the graph's functions: never a variable.
    if (/(^|[^a-z])[xy]($|[^a-z])/i.test(t) || !/^[\d\s.,+\-*/^()a-z]+$/i.test(t)) return NaN;
    // π and e beside a number too (3pi/2 is 3 × π / 2), never inside a word
    // (exp) and never the e of 2e5.
    t = t.replace(/(^|[^a-z])pi(?![a-z])/gi, `$1(${Math.PI})`)
        .replace(/(\d\.?e[-+]?\d)|(^|[^a-z])e(?![a-z])/gi, (all, power: string | undefined, before: string | undefined) => (power ? all : `${before}(${Math.E})`));
    const read = numbersRead(t, groupMark);
    if (read === null) return NaN;
    t = read;
    try {
        const v = evaluate({ fn: t }, 'fn', { x: 0 });
        return isNum(v) ? v : NaN;
    } catch {
        return NaN;
    }
}

const SUPERSCRIPT = '⁰¹²³⁴⁵⁶⁷⁸⁹';
/** The longest text a box reads. */
export const TYPED_MAX = 100;
/** The graph's functions of several numbers: inside their brackets a comma parts them. */
const MANY_ARGS = /(max|min|atan2|nthRoot|hypot)\s*$/i;

/** Whole thousands: 1,234,567, or 12,34,567 as India writes it with commas; 1.234.567 with points. */
const GROUPED = { ',': /^[1-9]\d{0,2}(,\d{3})+$|^[1-9]\d?(,\d{2})+,\d{3}$/, '.': /^[1-9]\d{0,2}(\.\d{3})+$/ };

/**
 * One number, read as an answer box reads it (parseNumber), but for marks no
 * number has: 2.5.5 is a slip, not 255. A mark written twice, or before
 * another kind of mark, must part whole thousands.
 */
function writtenNumber(text: string, groupMark: string): number | null {
    const [body] = text.replace(/^[-+]/, '').replace(/[\s'’_]/g, '').split(/e/i);
    const marks = body.replace(/[^.,]/g, '');
    if (marks.length > 1) {
        const last = marks[marks.length - 1] as ',' | '.', first = marks[0] as ',' | '.';
        const whole = first === last ? body : body.slice(0, body.lastIndexOf(last));
        if (!GROUPED[first].test(whole)) return null;
    } else if ((marks === ',' || marks === '.') && marks === groupMark && GROUPED[marks].test(body)) return parseNumber(text.replace(marks, ''));
    return parseNumber(text);
}

/**
 * Each number in a sum (3,5/2, 1 234,5 + 1) written out as the plain number an
 * answer box would read, null for one it cannot read. Inside max(…) and its
 * kin a comma parts the numbers instead (max(1,2) is 2), so a decimal there is
 * typed with a point, in brackets of its own there too: max((1.234),2) is 2.
 */
function numbersRead(text: string, groupMark: string): string | null {
    let t = text, prev: string;
    do { prev = t; t = t.replace(/(\d)\s+(\d)/g, '$1$2'); } while (t !== prev);
    const calls: boolean[] = [];
    let out = '';
    for (let i = 0; i < t.length;) {
        const c = t[i];
        if (c === '(') calls.push(MANY_ARGS.test(out));
        else if (c === ')') calls.pop();
        const parted = calls[calls.length - 1] === true;
        // A digit inside a name (atan2) belongs to the name.
        const m = /[a-z]$/i.test(out) ? null : (parted ? /^(\d+\.?\d*|\.\d+)(e[-+]?\d+)?/i : /^(\d+([.,]\d+)*[.,]?|[.,]\d+)(e[-+]?\d+)?/i).exec(t.slice(i));
        if (!m) { out += c; i++; continue; }
        // There a point is always the decimal mark: max(1.234,2) is 2 in every number style.
        const n = writtenNumber(m[0], groupMark === '.' && calls.includes(true) ? '' : groupMark);
        if (n === null) return null;
        out += String(n);
        i += m[0].length;
    }
    return out;
}

/**
 * Whether the text written for a value is all of it (= before it) or a
 * rounding (≈): e⁻²⁰ is not 0. `noise` is how far the value itself may be
 * off, `share` the same as a share of it.
 */
export function wholeValue(v: number, written: string, noise = 0, share = 3e-10): boolean {
    const [m, power] = written.replace('−', '-').split(' × 10');
    const e = power ? Number([...power].map(c => '⁻⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(c)).map(i => (i === 0 ? '-' : i - 1)).join('')) : 0;
    return Math.abs(Number(`${m}e${e}`) - v) <= share * Math.abs(v) + noise;
}

/** From here a number written in full runs past a phone's card: a power of ten. A slope or an area keeps four digits anyway, so sooner. */
const LONG_COORDINATE = 1e12, LONG_MEASURE = 1e9;

/** A coordinate at the precision its axis reads to, never under two decimals, as a named point keeps. */
export function coordinateValue(v: number, span: number, format: (v: number, decimals: number) => string, log = false): string {
    // A log axis down to 10⁻¹⁴ reads as a point's label does, never as 0.
    if ((log && v !== 0 && Math.abs(v) < 1e-6) || Math.abs(v) >= LONG_COORDINATE) return powerOfTenText(v, format);
    const own = v === 0 ? 0 : Math.max(0, Math.min(8, 2 - Math.floor(Math.log10(Math.abs(v)))));
    return valueText(v, Math.max(log ? own : decimalsFor(span), 2), format);
}

/**
 * How far a curve goes that never reaches `level`, in as many decimals as tell
 * the two apart: "lowest y found is 0" to someone who asked for 0 says nothing
 * of the 0.0004 between them.
 */
export function shortValue(v: number, level: number, span: number, format: (v: number, decimals: number) => string, log = false): string {
    const text = coordinateValue(v, span, format, log);
    if (text !== coordinateValue(level, span, format, log)) return text;
    for (let d = Math.max(decimalsFor(span), 2) + 1; d <= 10; d++) {
        const finer = valueText(v, d, format);
        if (finer !== valueText(level, d, format)) return finer;
    }
    return measureValue(v, format);
}

/** A slope or an area: four significant digits, whatever the axes span (5.545, 10.1, 0.0001234). */
export function measureValue(v: number, format: (v: number, decimals: number) => string): string {
    // Past ten decimals, a power of ten, as a log axis's labels: never a 0 for a slope of 10⁻¹².
    if ((v !== 0 && Math.abs(v) < 1e-7) || Math.abs(v) >= LONG_MEASURE) return powerOfTenText(v, format);
    const decimals = v === 0 ? 0 : Math.max(0, Math.min(10, 3 - Math.floor(Math.log10(Math.abs(v)))));
    return valueText(v, decimals, format);
}
