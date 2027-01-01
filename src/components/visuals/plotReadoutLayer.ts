/**
 * A function graph's key and readouts (PlotReadoutPanel.tsx), mounted under the
 * graph, and the marks its answers put on the graph: a line at each value asked
 * about, a dot where each answer is, the tangent at x and the area between two
 * x values shaded down to the x axis.
 *
 * Each line is also how its value is moved: a mouse drags the line anywhere
 * along it, a finger its knob at the plot's edge (the rest of the line stays
 * the page's to scroll, plotGestures.ts). The line stops at round numbers and
 * is caught by a named point beside it, whose exact coordinate it takes.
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
import PlotReadoutPanel, { NO_MARKS, PointKey, type ReadoutController, type ReadoutField, type ReadoutMarks } from './PlotReadoutPanel';
import { keyCurves, keyPoints } from './plotReadouts';
import { dragValue } from './plotReadoutSteps';
import { plotMoved, resetPlotView, type GestureChart } from './plotGestures';
import { SCREEN_ONLY_ATTR } from './svgFrames';

const SVG_NS = 'http://www.w3.org/2000/svg';
/** How long a pan or zoom must rest before the answers are looked for again (as plotKeyPointLayer). */
const SETTLE_MS = 120;
/** Half the tangent's length, as a share of the plot's width. */
const TANGENT_HALF = 0.22;
/** A coordinate far past the plot is drawn at this many pixels, which the clip hides. */
const FAR_PX = 1e4;
/** Which of the panel's controls had the focus, for a redraw to give it back: the same question draws the same ones. */
const FOCUS_KEEP = 'plot-readouts-focus';
/** Pixels between an area's hatch lines, and each area's angle in turn. */
const HATCH_GAP = 7;
const HATCH_ANGLES = [45, -45, 90, 15, -75, 0];
/** A curve this close to its tangent along the drawn length is straight there. */
const HUG_PX = 1.5;
/** The knob a line is dragged by, and how far round it a press still takes it: a mouse, a fingertip (44px across). */
const KNOB_PX = 6.5;
const GRAB_MOUSE_PX = 12;
const GRAB_TOUCH_PX = 22;
/** An area's word stands this far from its line, and a word turned inward by the plot's edge this far below the other. */
const WORD_GAP_PX = 6;
/** How far either side of a line a mouse takes hold of it. */
const LINE_GRAB_PX = 6;
/** A press that moved less than this was a click, which the key points may still pin. */
const DRAG_SLOP_PX = 3;
/** Answers of Find x past this many are not led down to the axis one by one. */
const DROP_LINES = 4;
/** Pattern ids are page-wide: each layer has its own. */
let layers = 0;

export interface ReadoutLayerOptions {
    /** The renderer's element: the key goes under the graph's stage, inside it. */
    el: HTMLElement;
    stage: HTMLElement;
    chart: KeyPointChart & GestureChart;
    data: unknown[];
    evaluate: PlotEvaluator;
    palette: VisualPalette;
    keep?: Map<string, unknown>;
    /** Told each time the dots change, so a hover, tap or arrow key can name them as it names the key points. */
    onDots?: (dots: ReadoutMarks['dots']) => void;
    /** The graph's named points now, which a dragged line is caught by. */
    namedPoints?: () => { x: number; y: number }[];
    /** Lets the points pinned on the graph go. */
    unpin?: () => void;
    /** Takes who is told where the empty graph was tapped or clicked, and says whether a line went there. */
    onEmptyTap?: (listener: ((clientX: number, clientY: number, on: { x: number; y: number } | null) => boolean) | null) => void;
}

export function attachReadouts({ el, stage, chart, data, evaluate, palette, keep, onDots, namedPoints, unpin, onEmptyTap }: ReadoutLayerOptions): () => void {
    const curves = keyCurves(data), points = keyPoints(data);
    if (!curves.length && points.length) {
        const footer = el.appendChild(document.createElement('div'));
        Object.assign(footer.style, { width: stage.style.width, maxWidth: '100%', margin: '0 auto' });
        const root = createRoot(footer);
        flushSync(() => root.render(createElement(PointKey, { points })));
        return () => {
            // As below: a still copy holds the place until the redraw.
            if (footer.isConnected) footer.replaceWith(footer.cloneNode(true));
            queueMicrotask(() => root.unmount());
        };
    }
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
    let marks: ReadoutMarks = NO_MARKS;
    // The handles stay the same elements while their lines are redrawn, or a
    // drag would lose the element that holds the pointer.
    const grips = document.createElementNS(SVG_NS, 'g');
    grips.setAttribute('class', 'vb-readout-grips');
    grips.setAttribute('aria-hidden', 'true');
    grips.setAttribute(SCREEN_ONLY_ATTR, '');
    canvas.appendChild(grips);
    // The line is held by a mouse alone; under a finger it is not there, so a
    // pinch or a swipe that starts on it is the graph's or the page's.
    const byMouse = (e: PointerEvent) => grips.classList.toggle('by-mouse', e.pointerType === 'mouse');
    svg.addEventListener('pointermove', byMouse, true);
    svg.addEventListener('pointerdown', byMouse, true);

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

    /** The curve is flat at this level right across the window: looked at off any round step, where a wave has its zeros. */
    const liesAt = (datum: Record<string, unknown>, level: number, x0: number, x1: number) => {
        const ys = chart.meta.yScale;
        for (let i = 0; i < 40; i++) {
            let y: number;
            try { y = Number(evaluate(datum, 'fn', { x: x0 + (x1 - x0) * (i + 0.37) / 40 })); } catch { return false; }
            if (!(Math.abs(ys(y) - ys(level)) <= 1)) return false;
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
        for (const g of marks.guides) {
            const [lo, hi] = g.axis === 'x' ? [x0, x1] : [y0, y1];
            if (g.at < lo || g.at > hi) continue;
            // A level asked about that is itself a curve (y = 10) stays that curve to see.
            const drawn = g.axis === 'y' && curves.some(c => liesAt(c.datum, g.at, x0, x1));
            under.appendChild(node('line', g.axis === 'x'
                ? { class: 'vb-readout-guide', x1: xs(g.at), x2: xs(g.at), y1: top, y2: bottom }
                : { class: `vb-readout-guide${drawn ? ' is-on-curve' : ''}`, x1: left, x2: right, y1: ys(g.at), y2: ys(g.at) }));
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
        const dots = marks.dots.filter(d => d.x >= x0 && d.x <= x1 && d.y >= y0 && d.y <= y1);
        // Where a level is reached is read on the x axis: a dashed line down
        // to it from each dot, while they are few enough to follow.
        if (dots.length <= DROP_LINES && marks.guides.some(g => g.axis === 'y')) {
            const axisY = ys(chart.options?.xAxis?.position === 'sticky' ? Math.min(y1, Math.max(y0, 0)) : y0);
            for (const d of dots) under.appendChild(node('line', { class: 'vb-keypoint-guide', x1: xs(d.x), x2: xs(d.x), y1: ys(d.y), y2: axisY }));
        }
        for (const d of dots) {
            over.appendChild(node('circle', {
                class: 'vb-keypoint-dot', cx: xs(d.x), cy: ys(d.y), r: 4.5, fill: d.color, stroke: palette.bg,
            }));
        }
        placeGrips(x0, x1, y0, y1, left, right, top, bottom);
    };

    interface Grip { g: SVGElement; line: SVGElement; grab: SVGElement; knob: SVGElement; word: SVGTextElement; axis: 'x' | 'y' }
    const gripOf = new Map<ReadoutField, Grip>();
    let onDragged: Parameters<ReadoutController['onDrag']>[0] = null;
    let held: { field: ReadoutField; pointer: number; from: number; moved: boolean; at: number } | null = null;
    let onDragStart: ((field: ReadoutField) => void) | null = null;
    let frame = 0;

    const placeGrips = (x0: number, x1: number, y0: number, y1: number, left: number, right: number, top: number, bottom: number) => {
        for (const [field, grip] of gripOf) if (!marks.guides.some(g => g.field === field)) {
            // Another question chosen mid-drag: the drag ends with its line.
            if (held?.field === field) letGo();
            grip.g.remove();
            gripOf.delete(field);
        }
        for (const { field, axis, at } of marks.guides) {
            const grip = gripOf.get(field) ?? makeGrip(field, axis);
            const [lo, hi] = axis === 'x' ? [x0, x1] : [y0, y1];
            // A value past the window keeps its knob, at the edge it is past:
            // there is always something to drag it back by.
            const off = at < lo || at > hi;
            grip.g.classList.toggle('is-past', off);
            grip.line.setAttribute('display', off ? 'none' : 'inline');
            const shown = Math.min(hi, Math.max(lo, at));
            // The knob on the edge away from the scale, so neither it nor the
            // finger on it hides the number the line points at.
            const [cx, cy] = axis === 'x' ? [chart.meta.xScale(shown), top] : [right, chart.meta.yScale(shown)];
            const ends = axis === 'x' ? [cx, cx, top, bottom] : [left, right, cy, cy];
            ['x1', 'x2', 'y1', 'y2'].forEach((a, k) => grip.line.setAttribute(a, String(ends[k])));
            grip.grab.setAttribute('cx', String(cx));
            grip.grab.setAttribute('cy', String(cy));
            grip.knob.setAttribute('transform', `translate(${cx},${cy})`);
        }
        placeWords(left, right);
    };

    /** The area's two words, each on the outer side of its line under the knob;
     *  by the plot's edge it turns inward, on a line of its own below. */
    const placeWords = (left: number, right: number) => {
        const placed = marks.guides.flatMap(({ field, word }) => {
            const grip = gripOf.get(field);
            if (!grip) return [];
            grip.word.textContent = word ?? '';
            return word ? [{ grip, x: Number(grip.grab.getAttribute('cx')) }] : [];
        }).sort((a, b) => a.x - b.x);
        placed.forEach(({ grip, x }, i) => {
            const wide = (grip.word.getComputedTextLength?.() ?? 0) + WORD_GAP_PX, outer = i === 0 ? -1 : 1;
            const turned = outer < 0 ? x - wide < left : x + wide > right;
            const side = turned ? -outer : outer;
            grip.word.setAttribute('text-anchor', side < 0 ? 'end' : 'start');
            grip.word.setAttribute('x', String(side * WORD_GAP_PX));
            grip.word.setAttribute('dy', turned ? '2.2em' : '1em');
        });
    };

    const makeGrip = (field: ReadoutField, axis: 'x' | 'y'): Grip => {
        const cursor = axis === 'x' ? 'ew-resize' : 'ns-resize';
        const g = node('g', { 'data-grip': field });
        g.setAttribute('style', `cursor:${cursor}`);
        // A press beside the line is the line's: transparent strokes and discs
        // take it. The page keeps a finger's scroll along the line itself.
        const line = node('line', { stroke: 'transparent', 'stroke-width': LINE_GRAB_PX * 2, class: 'vb-readout-line' });
        const grab = node('circle', { r: GRAB_MOUSE_PX, fill: 'transparent', style: 'pointer-events:all;touch-action:none' });
        if (window.matchMedia?.('(any-pointer: coarse)').matches) grab.setAttribute('r', String(GRAB_TOUCH_PX));
        // The knob with an arrowhead each way it goes.
        const knob = node('g', { style: 'pointer-events:none' });
        const arrow = `M${KNOB_PX + 4},-3.5L${KNOB_PX + 8},0L${KNOB_PX + 4},3.5Z`;
        for (const turn of axis === 'x' ? [0, 180] : [90, 270]) knob.appendChild(node('path', { class: 'vb-readout-arrow', d: arrow, transform: `rotate(${turn})`, fill: palette.fg }));
        // A slider's thumb, filled: a ring at the end of a line is maths for an
        // endpoint left out, and a hollow pill between two arrows reads as a 0.
        const [w, h] = axis === 'x' ? [KNOB_PX * 1.6, KNOB_PX * 3.2] : [KNOB_PX * 3.2, KNOB_PX * 1.6];
        knob.appendChild(node('rect', { class: 'vb-readout-knob', x: -w / 2, y: -h / 2, width: w, height: h, rx: Math.min(w, h) / 2, fill: palette.fg, stroke: palette.bg }));
        const word = node('text', { class: 'vb-readout-word', y: KNOB_PX * 1.6 + 2 }) as SVGTextElement;
        knob.appendChild(word);
        g.append(line, grab, knob);
        grips.appendChild(g);
        // `touch-action` alone does not hold a finger here: the browser still took
        // the drag for a scroll after a few pixels and cancelled the pointer.
        grab.addEventListener('touchstart', (e: TouchEvent) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
        g.addEventListener('pointerdown', e => take(e, field, axis, e.target === line));
        g.addEventListener('pointermove', move);
        g.addEventListener('pointerup', release);
        g.addEventListener('pointercancel', cancel);
        g.addEventListener('lostpointercapture', e => { if ((e as PointerEvent).pointerId === held?.pointer) letGo(); });
        // A zoom that starts over the line is still the graph's, not the page's.
        g.addEventListener('wheel', (e: WheelEvent) => {
            if (!e.ctrlKey && !e.metaKey) return;
            const surface = canvas.querySelector('rect.zoom-and-drag');
            if (!surface) return;
            e.preventDefault();
            surface.dispatchEvent(new WheelEvent('wheel', e));
        }, { passive: false });
        const grip = { g, line, grab, knob, word, axis };
        gripOf.set(field, grip);
        return grip;
    };

    /** The pointer's place along the axis, in the plot's own pixels. */
    const along = (e: PointerEvent, axis: 'x' | 'y') => {
        const m = canvas.getScreenCTM();
        if (!m) return 0;
        const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
        return axis === 'x' ? p.x : p.y;
    };
    const scaleOf = (axis: 'x' | 'y') => (axis === 'x' ? chart.meta.xScale : chart.meta.yScale);
    const take = (e: PointerEvent, field: ReadoutField, axis: 'x' | 'y', onLine: boolean) => {
        if (!e.isPrimary || e.button !== 0 || held || (onLine && e.pointerType !== 'mouse')) return;
        const guide = marks.guides.find(g => g.field === field);
        if (!guide) return;
        // No text selected and no focus moved by the drag.
        e.preventDefault();
        const at = along(e, axis);
        // The line keeps its distance from the pointer: a press beside it does not make it jump.
        const d = scaleOf(axis).domain();
        const shown = Math.min(Math.max(d[0], d[1]), Math.max(Math.min(d[0], d[1]), guide.at));
        held = { field, pointer: e.pointerId, from: at - scaleOf(axis)(shown), moved: false, at };
        (e.currentTarget as SVGElement).setPointerCapture?.(e.pointerId);
    };
    const report = (field: ReadoutField, value: number | null) => {
        // In this frame: the line under the finger and its numbers move as one.
        flushSync(() => onDragged?.(field, value));
    };
    const move = (e: PointerEvent) => {
        if (!held || e.pointerId !== held.pointer) return;
        const axis = gripOf.get(held.field)?.axis ?? 'x';
        const at = along(e, axis);
        if (!held.moved && Math.abs(at - held.at) < DRAG_SLOP_PX) return;
        if (!held.moved) {
            gripOf.get(held.field)?.g.classList.add('is-held');
            onDragStart?.(held.field);
        }
        held.moved = true;
        held.at = at;
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            settleDrag();
        });
    };
    /** Only a point the learner can see catches the line. */
    const inView = (p: { x: number; y: number }) => {
        const within = (v: number, d: number[]) => v >= Math.min(d[0], d[1]) && v <= Math.max(d[0], d[1]);
        return within(p.x, chart.meta.xScale.domain()) && within(p.y, chart.meta.yScale.domain());
    };
    /** The value a line takes at this place along its axis: round, or a named point's own. */
    const valueAt = (px: number, axis: 'x' | 'y') => {
        const scale = scaleOf(axis), d = scale.domain();
        return dragValue(px, scale, [Math.min(d[0], d[1]), Math.max(d[0], d[1])], (namedPoints?.() ?? []).filter(inView).map(p => p[axis]), isLog(scale)).value;
    };
    // A tap or a click on the graph brings the line there, of an area's two the
    // nearer one: a finger cannot take the line itself, only its knob.
    onEmptyTap?.((clientX, clientY, on) => {
        const m = canvas.getScreenCTM();
        // An empty box has no line: a tap would move the other end of the area.
        const whole = marks.guides.some(g => g.field === 'from' || g.field === 'to') ? 2 : 1;
        if (!m || held || marks.guides.length < whole) return false;
        const p = new DOMPoint(clientX, clientY).matrixTransform(m.inverse());
        const span = (axis: 'x' | 'y') => scaleOf(axis).domain().map(v => scaleOf(axis)(v)).sort((a, b) => a - b);
        const within = (axis: 'x' | 'y') => { const [a, b] = span(axis); return p[axis] >= a && p[axis] <= b; };
        // The numbers beside the axes are not the graph.
        if (!within('x') || !within('y')) return false;
        const away = (g: ReadoutMarks['guides'][number]) => {
            const [a, b] = span(g.axis), at = scaleOf(g.axis)(g.at);
            // A log axis has no place for a value below zero: it waits at the edge.
            return Math.abs(Math.min(b, Math.max(a, Number.isFinite(at) ? at : a)) - p[g.axis]);
        };
        const guide = marks.guides.reduce((a, b) => (away(b) < away(a) ? b : a));
        const value = on ? on[guide.axis] : valueAt(p[guide.axis], guide.axis);
        if (value !== guide.at) {
            onDragStart?.(guide.field);
            report(guide.field, value);
        }
        return true;
    });
    const settleDrag = () => {
        if (!held?.moved) return;
        const { field, at, from } = held;
        const next = valueAt(at - from, gripOf.get(field)?.axis ?? 'x');
        if (marks.guides.find(g => g.field === field)?.at !== next) report(field, next);
    };
    const letGo = () => {
        cancelAnimationFrame(frame);
        frame = 0;
        if (held) gripOf.get(held.field)?.g.classList.remove('is-held');
        held = null;
    };
    const release = (e: PointerEvent) => {
        if (!held || e.pointerId !== held.pointer) return;
        // A drag is no click: the point under it is not pinned.
        if (held.moved) { e.stopPropagation(); settleDrag(); }
        letGo();
    };
    // The browser took the touch for a scroll: the line goes back to where it was.
    const cancel = (e: PointerEvent) => {
        if (!held || e.pointerId !== held.pointer) return;
        const { field, moved } = held;
        letGo();
        if (moved) report(field, null);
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

    // The Values button: the block puts it at the end of its strip, before the menu.
    const strip = document.createElement('div');
    strip.dataset.visualControls = '';
    strip.className = 'flex items-center';
    // The way back after a pan or zoom stands on the graph itself, as a map's
    // does, so the rows under it never move for it.
    const corner = document.createElement('div');
    corner.className = 'vb-plot-reset';
    stage.appendChild(corner);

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
        moved: () => plotMoved(chart),
        unpin: () => unpin?.(),
        strip,
        // The button goes with the press: the graph takes the keyboard on.
        reset: () => { resetPlotView(chart); stage.closest<HTMLElement>('.visual-block-stage')?.focus({ preventScroll: true }); },
        corner,
        draw: (next) => { marks = next; drawMarks(); onDots?.(next.dots); },
        onDrag: (listener, onStart = null) => { onDragged = listener; onDragStart = onStart; },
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
    const root = createRoot(footer.appendChild(document.createElement('div')));
    footer.appendChild(strip);
    flushSync(() => root.render(createElement(PlotReadoutPanel, { curves, points, evaluate, controller })));

    // A redraw is made off the page, where a word has no width to place it by.
    const wordsFrame = requestAnimationFrame(() => { if (grips.isConnected) drawMarks(); });

    // A redraw (a new width, the theme) builds this anew while the learner
    // may be typing in the old one: the same field takes the typing back once
    // the new picture is on the page.
    const restore = keep?.get(FOCUS_KEEP);
    keep?.delete(FOCUS_KEEP);
    // Still owed if this picture is redrawn again before its first frame.
    let owed = typeof restore === 'string' ? restore : undefined;
    const controls = () => [strip, footer.firstElementChild].flatMap(part => [...(part?.querySelectorAll<HTMLElement>('button, input') ?? [])]);
    const focusFrame = typeof restore === 'string' ? requestAnimationFrame(() => {
        owed = undefined;
        const field = controls()[Number(restore)];
        // Not from a button pressed meanwhile.
        if (!field || !footer.isConnected || (document.activeElement && document.activeElement !== document.body)) return;
        field.focus({ preventScroll: true });
        if (field instanceof HTMLInputElement) field.setSelectionRange(field.value.length, field.value.length);
    }) : 0;

    return () => {
        clearTimeout(settle);
        cancelAnimationFrame(focusFrame);
        cancelAnimationFrame(wordsFrame);
        letGo();
        chart.removeListener?.('after:draw', onDraw);
        listeners.clear();
        const at = controls().indexOf(document.activeElement as HTMLElement);
        const focused = at >= 0 ? String(at) : owed;
        if (focused) keep?.set(FOCUS_KEEP, focused);
        under.remove();
        over.remove();
        grips.remove();
        corner.remove();
        svg.removeEventListener('pointermove', byMouse, true);
        svg.removeEventListener('pointerdown', byMouse, true);
        // The old picture stays on the page until its redraw replaces it
        // (VisualBlock): a still copy of the key holds its place meanwhile,
        // so the row under the graph does not blink out and back.
        for (const part of [strip, footer]) {
            if (!part.isConnected) continue;
            const still = part.cloneNode(true) as HTMLElement;
            still.inert = true;
            part.replaceWith(still);
        }
        // Unmounted after the cleanup returns: React will not unmount a root
        // from inside another root's commit.
        queueMicrotask(() => root.unmount());
    };
}
