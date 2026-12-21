/**
 * A function graph's key and readouts (PlotReadoutPanel.tsx), mounted under the
 * graph, and the marks its answers put on the graph: a dashed guide at the
 * typed x and y, a dot where each answer is, the tangent at x and the area
 * between two x values shaded down to the x axis.
 *
 * The marks are the screen's, never the lesson's: a saved picture leaves them
 * out (SCREEN_ONLY_ATTR), as it leaves out the key points. They follow a pan
 * or zoom in the same frame; the panel hears of the new window once it rests,
 * since where a curve reaches a level is looked for in the window first.
 */
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { VisualPalette } from './palette';
import type { PlotEvaluator } from './plotDomain';
import type { KeyPointChart } from './plotKeyPointLayer';
import PlotReadoutPanel, { type ReadoutController, type ReadoutMarks } from './PlotReadoutPanel';
import { keyCurves } from './plotReadouts';
import { SCREEN_ONLY_ATTR } from './svgFrames';

const SVG_NS = 'http://www.w3.org/2000/svg';
/** How long a pan or zoom must rest before the answers are looked for again (as plotKeyPointLayer). */
const SETTLE_MS = 120;
/** Half the tangent's length, as a share of the plot's width. */
const TANGENT_HALF = 0.22;
/** A coordinate far past the plot is drawn at this many pixels, which the clip hides. */
const FAR_PX = 1e4;
/** The fields a redraw puts the typing back into (PlotReadoutPanel's names). */
const FOCUS_KEEP = 'plot-readouts-focus';
/** Pixels between an area's hatch lines, and each area's angle in turn. */
const HATCH_GAP = 7;
const HATCH_ANGLES = [45, -45, 90, 15, -75, 0];
/** A curve this close to its tangent along the drawn length is straight there. */
const HUG_PX = 1.5;
/** Pattern ids are page-wide: each layer has its own. */
let layers = 0;

export interface ReadoutLayerOptions {
    /** The renderer's element: the key goes under the graph's stage, inside it. */
    el: HTMLElement;
    stage: HTMLElement;
    chart: KeyPointChart;
    data: unknown[];
    evaluate: PlotEvaluator;
    palette: VisualPalette;
    keep?: Map<string, unknown>;
    /** Told each time the dots change, so a hover, tap or arrow key can name them as it names the key points. */
    onDots?: (dots: ReadoutMarks['dots']) => void;
}

export function attachReadouts({ el, stage, chart, data, evaluate, palette, keep, onDots }: ReadoutLayerOptions): () => void {
    const curves = keyCurves(data);
    const svg = stage.querySelector<SVGSVGElement>('svg.function-plot') ?? stage.querySelector('svg');
    const canvas = svg?.querySelector<SVGGElement>('g.canvas');
    const content = canvas?.querySelector<SVGGElement>(':scope > g.content');
    if (!curves.length || !svg || !canvas || !content) return () => {};

    // Under the curves and inside function-plot's own clip: guides, the
    // tangent and the shaded area. The dots go over everything, as the key
    // points do.
    const under = document.createElementNS(SVG_NS, 'g');
    under.setAttribute('class', 'vb-readouts');
    under.setAttribute('aria-hidden', 'true');
    under.setAttribute(SCREEN_ONLY_ATTR, '');
    content.insertBefore(under, content.firstChild);
    const over = document.createElementNS(SVG_NS, 'g');
    over.setAttribute('class', 'vb-readouts');
    over.setAttribute('aria-hidden', 'true');
    over.setAttribute(SCREEN_ONLY_ATTR, '');
    // Under the key points' own layer: the dot a hover or a tap names is
    // drawn larger there, over this one.
    canvas.insertBefore(over, canvas.querySelector(':scope > g.vb-keypoints'));

    const isLog = (s: unknown) => typeof (s as { base?: unknown }).base === 'function';
    const hatchId = `vb-readout-hatch-${++layers}`;
    let marks: ReadoutMarks = { x: null, y: null, dots: [], tangents: [], areas: [] };

    const node = (name: string, attrs: Record<string, string | number>) => {
        const n = document.createElementNS(SVG_NS, name);
        for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
        return n;
    };
    const clampPx = (v: number) => Math.max(-FAR_PX, Math.min(FAR_PX, v));
    /** The curve stays within HUG_PX of a line (`off`: its distance in pixels)
     *  at both ends of the drawn tangent and halfway to each. */
    const hugsCurve = (datum: Record<string, unknown>, x: number, half: number, off: (x: number, y: number) => number) => {
        for (const s of [-1, -0.5, 0.5, 1]) {
            const at = x + s * half;
            let y: number;
            try { y = Number(evaluate(datum, 'fn', { x: at })); } catch { return false; }
            if (!Number.isFinite(y) || !(off(at, y) <= HUG_PX)) return false;
        }
        return true;
    };

    const drawMarks = () => {
        under.replaceChildren();
        over.replaceChildren();
        const xs = chart.meta.xScale, ys = chart.meta.yScale;
        const xd = xs.domain(), yd = ys.domain();
        const [x0, x1] = [Math.min(xd[0], xd[1]), Math.max(xd[0], xd[1])];
        const [y0, y1] = [Math.min(yd[0], yd[1]), Math.max(yd[0], yd[1])];
        const left = xs(x0), right = xs(x1), bottom = ys(y0), top = ys(y1);
        const width = Math.abs(right - left);

        // The area first, so the guides and the tangent draw over it. Each
        // curve's area is hatched in its colour at its own angle, as a
        // textbook shades a region: where two areas overlap the lines cross
        // and both stay readable, where two tints would mix into a third.
        marks.areas.forEach((a, k) => {
            const id = `${hatchId}-${k}`;
            const pattern = node('pattern', {
                id, patternUnits: 'userSpaceOnUse', width: HATCH_GAP, height: HATCH_GAP,
                patternTransform: `rotate(${HATCH_ANGLES[k % HATCH_ANGLES.length]})`,
            });
            pattern.appendChild(node('line', { class: 'vb-readout-hatch', x1: 0, y1: 0, x2: 0, y2: HATCH_GAP, stroke: a.color }));
            under.appendChild(pattern);
        });
        marks.areas.forEach((a, k) => {
            const lo = Math.max(Math.min(a.a, a.b), x0), hi = Math.min(Math.max(a.a, a.b), x1);
            if (!(lo < hi)) return;
            // About one sample per two pixels: smooth at any zoom, cheap at all.
            const n = Math.max(32, Math.min(400, Math.round(Math.abs(xs(hi) - xs(lo)) / 2)));
            const base = clampPx(ys(isLog(ys) ? y0 : 0));
            const pts: string[] = [];
            for (let i = 0; i <= n; i++) {
                const x = lo + (hi - lo) * i / n;
                let y: number;
                try { y = Number(evaluate(a.datum, 'fn', { x })); } catch { y = NaN; }
                if (!Number.isFinite(y)) continue;
                pts.push(`${xs(x).toFixed(2)},${clampPx(ys(y)).toFixed(2)}`);
            }
            if (pts.length < 2) return;
            const [first, firstY] = pts[0].split(','), [last, lastY] = pts[pts.length - 1].split(',');
            under.appendChild(node('path', {
                class: 'vb-readout-area',
                d: `M${first},${base}L${pts.join('L')}L${last},${base}Z`,
                fill: `url(#${hatchId}-${k})`,
            }));
            // Its two sides, from the axis up to the curve, say where it
            // starts and ends (no guide across the whole plot there); an
            // outline would also run along the axis, over the other areas.
            // A side cut off by the window's edge is not one of them.
            if (Math.min(a.a, a.b) >= x0) under.appendChild(node('line', { class: 'vb-readout-edge', x1: first, x2: first, y1: base, y2: firstY, stroke: a.color }));
            if (Math.max(a.a, a.b) <= x1) under.appendChild(node('line', { class: 'vb-readout-edge', x1: last, x2: last, y1: base, y2: lastY, stroke: a.color }));
        });
        if (marks.x !== null && marks.x >= x0 && marks.x <= x1) {
            under.appendChild(node('line', { class: 'vb-keypoint-guide', x1: xs(marks.x), x2: xs(marks.x), y1: top, y2: bottom }));
        }
        if (marks.y !== null && marks.y >= y0 && marks.y <= y1) {
            under.appendChild(node('line', { class: 'vb-keypoint-guide', x1: left, x2: right, y1: ys(marks.y), y2: ys(marks.y) }));
        }
        for (const t of marks.tangents) {
            // The direction the curve takes on screen at the point, drawn a
            // fixed length either side: a steep slope stays a readable line.
            const X = xs(t.x), Y = ys(t.y);
            const h = 1e-4 * Math.max(1e-9, x1 - x0);
            const dX = xs(t.x + h) - X, dY = ys(t.y + t.slope * h) - Y;
            const len = Math.hypot(dX, dY);
            if (!Number.isFinite(X) || !Number.isFinite(Y) || !(len > 0)) continue;
            const reach = TANGENT_HALF * width / len;
            // A curve that is itself straight here (a line) IS its tangent:
            // drawn dashed over it, the tangent only looked like a glitch.
            if (hugsCurve(t.datum, t.x, h * reach, (x, y) => Math.abs(ys(y) - (Y + (xs(x) - X) * dY / dX)))) continue;
            under.appendChild(node('line', {
                class: 'vb-readout-tangent',
                x1: clampPx(X - dX * reach), y1: clampPx(Y - dY * reach),
                x2: clampPx(X + dX * reach), y2: clampPx(Y + dY * reach),
                stroke: t.color,
            }));
        }
        for (const d of marks.dots) {
            if (d.x < x0 || d.x > x1 || d.y < y0 || d.y > y1) continue;
            over.appendChild(node('circle', {
                class: 'vb-keypoint-dot', cx: xs(d.x), cy: ys(d.y), r: 4.5, fill: d.color, stroke: palette.bg,
            }));
        }
    };

    // The panel is told whenever a pan or zoom has rested, back where it last
    // rested too: the panel may have answered for a window passed on the way
    // (a box typed in mid-pan), and it keys its answers on the window itself.
    const listeners = new Set<() => void>();
    let version = 0;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const onDraw = () => {
        drawMarks();
        clearTimeout(settle);
        settle = setTimeout(() => {
            version++;
            for (const l of listeners) l();
        }, SETTLE_MS);
    };
    chart.on('after:draw', onDraw);

    const controller: ReadoutController = {
        view: () => {
            const xd = chart.meta.xScale.domain(), yd = chart.meta.yScale.domain();
            return {
                x: [Math.min(xd[0], xd[1]), Math.max(xd[0], xd[1])],
                y: [Math.min(yd[0], yd[1]), Math.max(yd[0], yd[1])],
                xLog: isLog(chart.meta.xScale),
                yLog: isLog(chart.meta.yScale),
            };
        },
        subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
        version: () => version,
        draw: (next) => { marks = next; drawMarks(); onDots?.(next.dots); },
        keep,
    };

    // `relative` is the panel's own (page-scroll gate); the footer is a block
    // under the stage, as wide as the graph and centred with it.
    const footer = document.createElement('div');
    footer.className = 'vb-plot-readouts';
    footer.style.width = stage.style.width;
    footer.style.maxWidth = '100%';
    footer.style.margin = '0 auto';
    el.appendChild(footer);
    const root = createRoot(footer);
    flushSync(() => root.render(createElement(PlotReadoutPanel, { curves, evaluate, controller })));

    // A redraw (a new width, the theme) builds this anew while the learner
    // may be typing in the old one: the same field takes the typing back once
    // the new picture is on the page.
    const restore = keep?.get(FOCUS_KEEP);
    keep?.delete(FOCUS_KEEP);
    // Still owed if this picture is redrawn again before its first frame.
    let owed = typeof restore === 'string' ? restore : undefined;
    const focusFrame = typeof restore === 'string' ? requestAnimationFrame(() => {
        owed = undefined;
        const field = footer.querySelector<HTMLElement>(`[data-readout="${restore}"]`);
        if (!field || !footer.isConnected) return;
        field.focus({ preventScroll: true });
        if (field instanceof HTMLInputElement) field.setSelectionRange(field.value.length, field.value.length);
    }) : 0;

    return () => {
        clearTimeout(settle);
        cancelAnimationFrame(focusFrame);
        chart.removeListener?.('after:draw', onDraw);
        listeners.clear();
        const focused = document.activeElement instanceof HTMLElement && footer.contains(document.activeElement)
            ? document.activeElement.dataset.readout : owed;
        if (focused) keep?.set(FOCUS_KEEP, focused);
        under.remove();
        over.remove();
        // The old picture stays on the page until its redraw replaces it
        // (VisualBlock): a still copy of the key holds its place meanwhile,
        // so the row under the graph does not blink out and back.
        if (footer.isConnected) {
            const still = footer.cloneNode(true) as HTMLElement;
            still.inert = true;
            footer.replaceWith(still);
        }
        // Unmounted after the cleanup returns: React will not unmount a root
        // from inside another root's commit.
        queueMicrotask(() => root.unmount());
    };
}
