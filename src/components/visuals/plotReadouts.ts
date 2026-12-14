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
import { decimalsFor, powerOfTenText, valueText, zerosIn } from './plotKeyPoints';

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

/** The curves the key names: function graphs of x, not points, text or parametric curves. */
export function keyCurves(data: unknown[]): ReadoutCurve[] {
    const out: ReadoutCurve[] = [];
    data.forEach((d, index) => {
        if (!d || typeof d !== 'object' || Array.isArray(d)) return;
        const datum = d as Datum;
        if (typeof datum.fn !== 'string') return;
        if (datum.fnType !== undefined && datum.fnType !== 'linear') return;
        if (datum.graphType === 'scatter' || datum.graphType === 'text') return;
        // A name the spec gave the curve, read as a chart key reads it.
        const named = [datum.legend, datum.label, datum.title, datum.name].find(v => typeof v === 'string' && v.trim());
        out.push({
            index,
            datum: { ...datum },
            color: typeof datum.color === 'string' ? datum.color : 'currentColor',
            name: typeof named === 'string' ? named.trim() : null,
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
    /** The curve IS the level (y = 10 asked for 10): every x. */
    every: boolean;
    /** Found past the window: the answer, but no dot on the graph shows it. */
    outside: boolean;
    /** More than LEVEL_CAP: the first ones are listed. */
    more: boolean;
}

/**
 * Every x where the curve reaches `level`. The window first, since what is on
 * screen is what the learner is reading; when it has none, the search widens
 * (4×, 16×, 64× the window about its middle), so 2ˣ = 100 is answered on a
 * graph drawn from 0 to 5 rather than called impossible.
 */
export function xsAt(datum: Datum, level: number, window: Domain, evaluate: PlotEvaluator, opts: { xLog?: boolean } = {}): LevelHits {
    const none: LevelHits = { xs: [], every: false, outside: false, more: false };
    if (!Number.isFinite(level) || !(window[0] < window[1])) return none;
    const f = (x: number) => {
        const y = valueAt(datum, x, evaluate);
        return y === null ? NaN : y - level;
    };
    const r = ownRange(datum);
    const clip = (w: Domain): Domain | null => {
        const lo = r ? Math.max(w[0], r[0]) : w[0];
        const hi = r ? Math.min(w[1], r[1]) : w[1];
        return lo < hi ? [lo, hi] : null;
    };
    const xLog = !!opts.xLog;
    for (let round = 0; round < 4; round++) {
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
        const { xs, everywhere } = zerosIn(f, part, xLog);
        if (everywhere) return { xs: [], every: true, outside: false, more: false };
        if (!xs.length) continue;
        const outside = round > 0;
        // Past the window, the nearest ones to it; inside it, left to right.
        const mid = (window[0] + window[1]) / 2;
        const kept = outside ? [...xs].sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid)).slice(0, LEVEL_CAP).sort((a, b) => a - b) : xs.slice(0, LEVEL_CAP);
        return { xs: kept, every: false, outside, more: xs.length > LEVEL_CAP };
    }
    return none;
}

/**
 * The slope of the curve at x (dy/dx), or null where it has none: a gap, a
 * pole, or a corner such as |x| at 0, whose two sides disagree.
 */
export function slopeAt(datum: Datum, x: number, evaluate: PlotEvaluator): number | null {
    const f = (t: number) => valueAt(datum, t, evaluate);
    const y = f(x);
    if (y === null) return null;
    const central = (h: number): number | null => {
        const a = f(x + h), b = f(x - h);
        return a === null || b === null ? null : (a - b) / (2 * h);
    };
    const h = 1e-4 * Math.max(1, Math.abs(x));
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
    if (Math.abs(g2) > 1e-6 * Math.max(1, Math.abs(d)) && Math.abs(g2) > 0.75 * Math.abs(g1)) return null;
    return Number.isFinite(d) ? d : null;
}

/** The evaluations an area may spend before it is called unbounded (a pole in the interval). */
const AREA_BUDGET = 40_000;

/**
 * The signed area between the curve and the x axis from a to b (∫ₐᵇ f dx):
 * the part under the axis counts as negative, and b < a turns the sign, as in
 * any calculus book. Adaptive Simpson, to about nine digits. Null when the
 * curve is not there over the whole interval, or it runs off to infinity in
 * it (1/x from −1 to 1); an endpoint where the curve itself is undefined
 * (log x at 0) is approached rather than refused.
 */
export function areaBetween(datum: Datum, a: number, b: number, evaluate: PlotEvaluator): number | null {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    if (a === b) return 0;
    const sign = a < b ? 1 : -1;
    let [lo, hi] = a < b ? [a, b] : [b, a];
    const r = ownRange(datum);
    if (r && (lo < r[0] - 1e-12 * Math.max(1, Math.abs(r[0])) || hi > r[1] + 1e-12 * Math.max(1, Math.abs(r[1])))) return null;
    let spent = 0;
    const f = (x: number): number => {
        spent++;
        if (spent > AREA_BUDGET) throw new Error('budget');
        const y = valueAt(datum, x, evaluate);
        if (y === null) throw new Error('gap');
        return y;
    };
    // An endpoint the curve is undefined at, moved in by a hair.
    const nudge = 1e-9 * (hi - lo);
    const endpoint = (x: number, inward: number): [number, number] | null => {
        for (let k = 0; k < 5; k++) {
            const t = k === 0 ? x : x + inward * nudge * 10 ** (k - 1);
            const y = valueAt(datum, t, evaluate);
            if (y !== null) return [t, y];
        }
        return null;
    };
    const L = endpoint(lo, 1), H = endpoint(hi, -1);
    if (!L || !H) return null;
    lo = L[0];
    hi = H[0];
    const simpson = (x0: number, x2: number, f0: number, f1: number, f2: number) => (x2 - x0) / 6 * (f0 + 4 * f1 + f2);
    const step = (x0: number, x2: number, f0: number, f1: number, f2: number, whole: number, tol: number, depth: number): number => {
        const x1 = (x0 + x2) / 2;
        const fa = f((x0 + x1) / 2), fb = f((x1 + x2) / 2);
        const left = simpson(x0, x1, f0, fa, f1), right = simpson(x1, x2, f1, fb, f2);
        const diff = left + right - whole;
        if (depth <= 0 || Math.abs(diff) <= 15 * tol) return left + right + diff / 15;
        return step(x0, x1, f0, fa, f1, left, tol / 2, depth - 1) + step(x1, x2, f1, fb, f2, right, tol / 2, depth - 1);
    };
    try {
        // A few equal panels first, so a narrow bump between the ends is seen.
        const PANELS = 16;
        let total = 0, scale = 0;
        const xs = Array.from({ length: PANELS + 1 }, (_, i) => lo + (hi - lo) * i / PANELS);
        const ys = xs.map((x, i) => (i === 0 ? L[1] : i === PANELS ? H[1] : f(x)));
        for (const y of ys) scale = Math.max(scale, Math.abs(y));
        const tol = 1e-10 * Math.max(1, scale) * (hi - lo);
        for (let i = 0; i < PANELS; i++) {
            const mid = (xs[i] + xs[i + 1]) / 2, fm = f(mid);
            total += step(xs[i], xs[i + 1], ys[i], fm, ys[i + 1], simpson(xs[i], xs[i + 1], ys[i], fm, ys[i + 1]), tol / PANELS, 40);
        }
        return Number.isFinite(total) ? sign * total : null;
    } catch {
        return null;
    }
}

/**
 * The area between the curve and the x axis from a to b, as geometry has it:
 * every part counts, above the axis or below, whichever way round a and b are
 * typed. `integral` is the signed ∫ₐᵇ f dx beside it, which differs only when
 * the curve dips under the axis (sin x over a period: area 4, integral 0).
 * The area is summed piece by piece between the curve's crossings, so no
 * kink in |f| is integrated across.
 */
export function areaUnder(datum: Datum, a: number, b: number, evaluate: PlotEvaluator): { area: number; integral: number } | null {
    const integral = areaBetween(datum, a, b, evaluate);
    if (integral === null) return null;
    const [lo, hi] = a < b ? [a, b] : [b, a];
    if (lo === hi) return { area: 0, integral: 0 };
    const g = (x: number) => valueAt(datum, x, evaluate) ?? NaN;
    const cuts = zerosIn(g, [lo, hi]).xs.filter(x => x > lo && x < hi);
    const ends = [lo, ...cuts, hi];
    let area = 0;
    for (let i = 0; i + 1 < ends.length; i++) {
        const piece = areaBetween(datum, ends[i], ends[i + 1], evaluate);
        if (piece === null) return null;
        area += Math.abs(piece);
    }
    return { area, integral };
}

/**
 * A number the learner typed, read the way they write it: a decimal comma in
 * their number style, the U+2212 minus the graph prints, π, and simple
 * arithmetic (pi/2, 1/3, sqrt(2)) through the graph's own evaluator. Null for
 * an empty field; NaN for text that is not a number.
 */
export function readTyped(text: string, evaluate: PlotEvaluator, decimalComma: boolean): number | null {
    let t = text.trim();
    if (!t) return null;
    t = t.replace(/[−–]/g, '-').replace(/×/g, '*').replace(/÷/g, '/').replace(/π/g, 'pi');
    // The digits an Arabic or Persian number style writes (١٫٥, ۱٫۵) are typed
    // back the same way: their own decimal mark, and a thousands mark dropped.
    t = t.replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x6f0))
        .replace(/٫/g, '.').replace(/٬/g, '');
    // 3,5 in a decimal-comma style (a dot there groups thousands, unless it is
    // the only mark: 3.5 typed out of habit is still three and a half); in a
    // decimal-point style 1,000 is a thousand and a lone 3,5 still 3.5.
    if (decimalComma && t.includes(',')) t = t.replace(/\./g, '').replace(/,/g, '.');
    else if (!decimalComma) t = t.replace(/,(?=\d{3}(\D|$))/g, '').replace(/,/g, '.');
    // A plain number, the common case, is read without the evaluator.
    if (/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) return Number(t);
    // Only numbers, π, e and the graph's functions: never a variable.
    if (/(^|[^a-z])[xy]($|[^a-z])/i.test(t) || !/^[\d\s.+\-*/^()a-z]+$/i.test(t)) return NaN;
    t = t.replace(/\bpi\b/gi, `(${Math.PI})`).replace(/\be\b/g, `(${Math.E})`);
    try {
        const v = evaluate({ fn: t }, 'fn', { x: 0 });
        return isNum(v) ? v : NaN;
    } catch {
        return NaN;
    }
}

/** A coordinate at the precision its axis reads to, never under two decimals, as a named point keeps. */
export function coordinateValue(v: number, span: number, format: (v: number, decimals: number) => string, log = false): string {
    // A log axis down to 10⁻¹⁴ reads as a point's label does, never as 0.
    if (log && v !== 0 && Math.abs(v) < 1e-6) return powerOfTenText(v, format);
    const own = v === 0 ? 0 : Math.max(0, Math.min(8, 2 - Math.floor(Math.log10(Math.abs(v)))));
    return valueText(v, Math.max(log ? own : decimalsFor(span), 2), format);
}

/** A slope or an area: four significant digits, whatever the axes span (5.545, 10.1, 0.0001234). */
export function measureValue(v: number, format: (v: number, decimals: number) => string): string {
    const decimals = v === 0 ? 0 : Math.max(0, Math.min(10, 3 - Math.floor(Math.log10(Math.abs(v)))));
    return valueText(v, decimals, format);
}
