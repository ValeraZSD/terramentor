/**
 * The values the Values panel asks about before the learner has typed one, and
 * how − / +, the arrow keys and a drag on the graph move them.
 *
 * The panel never opens empty: Desmos, NumWorks and the MIT mathlets all show
 * a value at once and let it be moved, so what a box is for is seen in its
 * answer. A start value is one a teacher would pick: a round number from the
 * axis, inside the window, where the curves have an answer.
 *
 * Pure, no DOM (`tools/plot-scaling-gates.mjs`).
 */
import type { Domain, PlotEvaluator } from './plotDomain';
import { areaUnder, valueAt, xsAt, type ReadoutCurve } from './plotReadouts';

export interface PlotWindow { x: Domain; y: Domain; xLog: boolean; yLog: boolean }

/** The 1-2-5 step nearest `raw` from below. */
export function niceStep(raw: number): number {
    if (!(raw > 0) || !Number.isFinite(raw)) return 1;
    const p = Math.floor(Math.log10(raw) + 1e-9);
    const m = raw / 10 ** p;
    return tidy((m >= 5 ? 5 : m >= 2 ? 2 : 1) * 10 ** p);
}

/** A multiple of a decimal step without its binary tail (0.1 + 0.2 is 0.3). */
const tidy = (v: number) => (v === 0 ? 0 : Number(v.toPrecision(12)));
/** On a log axis a value moves in its own leading digit: 2, 3 ... 9, 10, 20. */
const logStep = (v: number, dir: number) => {
    const p = Math.floor(Math.log10(v) + 1e-9);
    return 10 ** (dir < 0 && v <= 10 ** p * (1 + 1e-9) ? p - 1 : p);
};

/**
 * The next value on the grid above (`dir` 1) or below (−1): 3.322 goes to 3.5
 * or 3. A dozen presses or a few more cross the window; a drag or typing is for
 * finer. From 2 up never by twos: 6, 8, 10 walks past the 7 a learner is after.
 */
export function stepFrom(v: number, dir: 1 | -1, window: Domain, log = false): number {
    if (log && !(v > 0)) return window[0];
    const nice = niceStep(Math.abs(window[1] - window[0]) / 12);
    const step = log ? logStep(v, dir) : nice >= 2 && String(nice).startsWith('2') ? nice / 2 : nice;
    const at = v / step, near = Math.round(at);
    const on = Math.abs(at - near) < 1e-6;
    return tidy((on ? near + dir : dir > 0 ? Math.ceil(at) : Math.floor(at)) * step);
}

/**
 * The value a drag stops at: a named point's own coordinate when it comes
 * within `reach` of one (so the crossing of 2^x and 10 is caught exactly),
 * then a number of the axis's own kind (1, 1.5) within a few pixels, since a
 * finger cannot rest on one pixel; else a round number no coarser than the
 * pointer can tell apart. All in pixels along the axis, so it feels the same
 * at any zoom.
 */
export function dragValue(px: number, scale: { (v: number): number; invert(px: number): number }, window: Domain, named: number[], log = false, reach = 6): { value: number; named: boolean } {
    let best: number | null = null, bestD = reach;
    for (const n of named) {
        if (n < window[0] || n > window[1]) continue;
        const d = Math.abs(scale(n) - px);
        if (d <= bestD) { best = n; bestD = d; }
    }
    if (best !== null) return { value: best, named: true };
    const raw = Math.min(window[1], Math.max(window[0], scale.invert(px)));
    const caught = roundBeside(raw, px, scale, window, log);
    if (caught !== null && caught >= window[0] && caught <= window[1]) return { value: caught, named: false };
    const pixel = Math.abs(scale.invert(px + 1) - scale.invert(px));
    // The step whose dots stand one to two or so pixels apart.
    const step = niceStep((log ? pixel : Math.abs(window[1] - window[0]) / Math.max(1, Math.abs(scale(window[1]) - scale(window[0])))) * 2);
    const value = tidy(Math.round(raw / step) * step);
    return { value: value < window[0] || value > window[1] ? raw : value, named: false };
}

/**
 * The number of a 1-2-5 grid 15px wide or wider that `raw` is beside: within a
 * tenth of a step, so 0.9 and 1.1 can still be dragged to, and 5px at most.
 */
function roundBeside(raw: number, px: number, scale: (v: number) => number, window: Domain, log: boolean): number | null {
    const length = Math.abs(scale(window[1]) - scale(window[0]));
    if (!(length > 0)) return null;
    let near: number, apart: number;
    if (log) {
        const p = 10 ** Math.floor(Math.log10(raw));
        near = [1, 2, 5, 10].map(m => tidy(m * p)).reduce((a, b) => (Math.abs(scale(b) - px) < Math.abs(scale(a) - px) ? b : a));
        apart = Math.abs(scale(2 * near) - scale(near));
    } else {
        const step = niceStep((window[1] - window[0]) / length * 40);
        near = tidy(Math.round(raw / step) * step);
        apart = Math.abs(scale(near + step) - scale(near));
    }
    return apart >= 15 && Math.abs(scale(near) - px) <= Math.min(5, apart / 10) ? near : null;
}

/** Round values across the window, the nearest to `share` of the way along it first. */
function ticksFrom(window: Domain, log: boolean, share: number): number[] {
    const out: number[] = [];
    if (log) {
        const a = Math.log10(window[0]), b = Math.log10(window[1]);
        for (let p = Math.floor(a); p <= Math.ceil(b); p++) for (const m of [1, 2, 5]) out.push(tidy(m * 10 ** p));
        const target = a + (b - a) * share;
        return out.filter(v => v >= window[0] && v <= window[1]).sort((p, q) => Math.abs(Math.log10(p) - target) - Math.abs(Math.log10(q) - target));
    }
    const span = window[1] - window[0];
    // About eight to a window: whole numbers on the windows lessons use.
    const raw = span / 10, down = niceStep(raw);
    const step = down === raw ? down : tidy(down * (String(down).replace(/[^1-9]/g, '').startsWith('2') ? 2.5 : 2));
    const target = window[0] + span * share;
    const first = Math.ceil(window[0] / step - 1e-9), last = Math.floor(window[1] / step + 1e-9);
    // A window 10⁻⁶ wide at 10⁹: past 2⁵³ a count no longer goes up by one, and
    // this one never ended. No round value then: the window's own edge is asked.
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return [];
    for (let i = first; i <= last; i++) out.push(tidy(i * step));
    return out.sort((p, q) => Math.abs(p - target) - Math.abs(q - target) || q - p);
}

/** The first candidate with the most curves answering. */
function mostAnswered<T>(candidates: T[], curves: ReadoutCurve[], answers: (c: ReadoutCurve, v: T) => boolean): T | null {
    let best: T | null = null, most = -1;
    for (const v of candidates) {
        const n = curves.filter(c => answers(c, v)).length;
        if (n > most) { best = v; most = n; }
        if (n === curves.length) break;
    }
    return best;
}

/** A little right of the middle: on a window about zero the middle is x = 0, where slopes and values are often 0. */
const START_SHARE = 0.625;

export function startX(curves: ReadoutCurve[], view: PlotWindow, evaluate: PlotEvaluator): number {
    const inView = (y: number | null) => y !== null && y >= view.y[0] && y <= view.y[1];
    return mostAnswered(ticksFrom(view.x, view.xLog, START_SHARE), curves, (c, x) => inView(valueAt(c.datum, x, evaluate))) ?? view.x[0];
}

/**
 * The level first asked for: a horizontal line of the graph that another curve
 * reaches (y = 10 beside 2^x asks what the graph was drawn to ask), else a
 * round one that the most curves reach in view.
 */
export function startY(curves: ReadoutCurve[], view: PlotWindow, evaluate: PlotEvaluator): number {
    const asked = levelAsked(curves, view, evaluate);
    if (asked !== null) return asked;
    const levels = curves.map(c => levelOf(c, view, evaluate));
    const sloped = curves.filter((_, i) => levels[i] === null);
    const round = mostAnswered(ticksFrom(view.y, view.yLog, START_SHARE), sloped, (c, y) => reaches(c, y, view, evaluate));
    if (round !== null && sloped.some(c => reaches(c, round, view, evaluate))) return round;
    // No round level has an answer (only horizontal lines, or the rest out of
    // view): the height of a horizontal line in view has one.
    return levels.find(l => l !== null && l >= view.y[0] && l <= view.y[1]) ?? round ?? view.y[0];
}

function reaches(c: ReadoutCurve, y: number, view: PlotWindow, evaluate: PlotEvaluator): boolean {
    const h = xsAt(c.datum, y, view.x, evaluate, { xLog: view.xLog });
    return !h.outside && (h.xs.length > 0 || h.stretches.length > 0);
}

/** The height of the first horizontal line in view that a sloped curve reaches, else null. */
function levelAsked(curves: ReadoutCurve[], view: PlotWindow, evaluate: PlotEvaluator): number | null {
    const levels = curves.map(c => levelOf(c, view, evaluate));
    for (const level of levels) {
        if (level === null || level < view.y[0] || level > view.y[1]) continue;
        if (curves.some((c, i) => levels[i] === null && reaches(c, level, view, evaluate))) return level;
    }
    return null;
}

/** Whether the graph itself asks where a curve reaches a level: a horizontal line drawn across another curve. */
export function asksLevel(curves: ReadoutCurve[], view: PlotWindow, evaluate: PlotEvaluator): boolean {
    return levelAsked(curves, view, evaluate) !== null;
}

/** The height of a curve that is one horizontal line across the window, else null. */
function levelOf(c: ReadoutCurve, view: PlotWindow, evaluate: PlotEvaluator): number | null {
    const at = (i: number) => valueAt(c.datum, view.x[0] + (view.x[1] - view.x[0]) * (i + 0.37) / 9, evaluate);
    const first = at(0);
    if (first === null) return null;
    for (let i = 1; i < 9; i++) if (at(i) !== first) return null;
    return first;
}

/** The interval an area is first asked over: about the middle third, or one the curves have an area on. */
export function startSpan(curves: ReadoutCurve[], view: PlotWindow, evaluate: PlotEvaluator): Domain {
    const spans = [[1 / 3, 2 / 3], [0.55, 0.85], [0.15, 0.45], [0.7, 0.95]].map(([p, q]): Domain => {
        const a = ticksFrom(view.x, view.xLog, p)[0] ?? view.x[0], b = ticksFrom(view.x, view.xLog, q)[0] ?? view.x[1];
        return a < b ? [a, b] : [view.x[0], view.x[1]];
    });
    return mostAnswered(spans, curves, (c, [a, b]) => areaUnder(c.datum, a, b, evaluate) !== null) ?? view.x;
}

/** Whether a curve goes under the x axis anywhere in view: only then do an area and an integral part ways. */
export function dipsBelow(c: ReadoutCurve, view: PlotWindow, evaluate: PlotEvaluator): boolean {
    const n = 60;
    for (let i = 0; i <= n; i++) {
        const y = valueAt(c.datum, view.x[0] + (view.x[1] - view.x[0]) * i / n, evaluate);
        if (y !== null && y < -1e-9 * Math.abs(view.y[1] - view.y[0])) return true;
    }
    return false;
}
