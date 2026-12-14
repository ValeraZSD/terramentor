/**
 * The points of interest on a drawn function graph (plotKeyPoints.ts), made
 * readable: where the curves meet, cross an axis or turn.
 *
 * The picture stays as the lesson drew it until the learner reaches for it,
 * as in Desmos and GeoGebra: a mouse over the graph shows every point as a
 * small dot and names the one it comes near, a tap shows them and names the
 * one tapped, and with the graph focused the arrow keys step through them,
 * read out by a live region. The name and coordinates are computed from the
 * expressions, so the crossing of 2^x and 10 reads (3.322, 10), never the
 * (3.322, 9.998) of a cursor that happened to stop near it.
 *
 * Dots follow a pan or zoom (function-plot redraws through `after:draw`), and
 * the points are found again for the new window.
 */
import i18n from '../../i18n';
import { k } from '../../i18n/key.ts';
import { inlineArrow } from '../../utils/direction';
import { num } from '../../utils/numberFormat';
import type { Domain, PlotEvaluator } from './plotDomain';
import type { VisualPalette } from './palette';
import { coordinateText, findKeyPoints, type KeyPoint, type KeyPointKind } from './plotKeyPoints';

const SVG_NS = 'http://www.w3.org/2000/svg';
/** How near a mouse must come to a point to name it, and a finger (a fingertip covers more). */
const SNAP_MOUSE_PX = 16;
const SNAP_TOUCH_PX = 28;
/** A touch that moved further than this, or lasted longer, was a scroll or a press, not a tap. */
const TAP_SLOP_PX = 10;
const TAP_MS = 600;

const KIND_NAMES: Record<KeyPointKind, string> = {
    intersection: k('Intersection'),
    max: k('Maximum point'),
    min: k('Minimum point'),
    root: k('x-intercept'),
    yIntercept: k('y-intercept'),
};

type Scale = ((v: number) => number) & { domain(): number[] };
export interface KeyPointChart {
    meta: { xScale: Scale; yScale: Scale };
    on(event: string, listener: () => void): unknown;
    removeListener?(event: string, listener: () => void): unknown;
}

export interface KeyPointLayerOptions {
    /** The renderer's own stage: function-plot's svg is inside it. */
    stage: HTMLElement;
    chart: KeyPointChart;
    data: unknown[];
    evaluate: PlotEvaluator;
    xLog: boolean;
    palette: VisualPalette;
}

/** "(3.322, 10)" in the reader's number style, at the precision the current window reads to. */
export function coordinatesAt(chart: KeyPointChart, x: number, y: number): string {
    const xd = chart.meta.xScale.domain(), yd = chart.meta.yScale.domain();
    return coordinateText(x, y, Math.abs(xd[1] - xd[0]), Math.abs(yd[1] - yd[0]), (v, decimals) => num(v, { decimals }));
}

export function attachKeyPoints({ stage, chart, data, evaluate, xLog, palette }: KeyPointLayerOptions): () => void {
    const svg = stage.querySelector<SVGSVGElement>('svg.function-plot') ?? stage.querySelector('svg');
    const canvas = svg?.querySelector<SVGGElement>('g.canvas');
    if (!svg || !canvas) return () => {};

    const layer = document.createElementNS(SVG_NS, 'g');
    layer.setAttribute('class', 'vb-keypoints');
    layer.setAttribute('aria-hidden', 'true');
    canvas.appendChild(layer);

    stage.style.position = 'relative';
    const label = document.createElement('div');
    label.className = 'vb-keypoint-label';
    label.hidden = true;
    const kindLine = document.createElement('span');
    kindLine.className = 'vb-keypoint-kind';
    const xyLine = document.createElement('span');
    xyLine.className = 'vb-keypoint-xy';
    // Coordinates are mathematics: left to right in every language.
    xyLine.dir = 'ltr';
    label.append(kindLine, xyLine);
    const live = document.createElement('div');
    live.className = 'sr-only';
    live.setAttribute('aria-live', 'polite');
    stage.append(label, live);

    let points: KeyPoint[] = [];
    let windowKey = '';
    let shown: { p: KeyPoint; X: number; Y: number }[] = [];
    let visible = false;
    let active: KeyPoint | null = null;
    let frame = 0;

    const colourOf = (p: KeyPoint): string => {
        if (p.curves.length > 1) return palette.fg;
        const d = data[p.curves[0]] as Record<string, unknown> | undefined;
        return typeof d?.color === 'string' ? d.color : palette.accent;
    };
    const nameOf = (p: KeyPoint): string => p.kinds.map(kind => i18n.t(KIND_NAMES[kind])).join(' · ');

    const find = () => {
        const xd = chart.meta.xScale.domain();
        const key = xd.join(',');
        if (key === windowKey) return;
        windowKey = key;
        points = findKeyPoints(data, [Math.min(xd[0], xd[1]), Math.max(xd[0], xd[1])] as Domain, evaluate, { xLog });
        if (active && !points.some(p => p.x === active!.x && p.y === active!.y)) {
            // The same point, found again at the new window's precision.
            const a = active;
            active = points.find(p => Math.abs(p.x - a.x) + Math.abs(p.y - a.y) < 1e-6 * (1 + Math.abs(a.x) + Math.abs(a.y))) ?? null;
        }
    };

    const circle = (cx: number, cy: number, r: number, attrs: Record<string, string>) => {
        const c = document.createElementNS(SVG_NS, 'circle');
        c.setAttribute('cx', String(cx));
        c.setAttribute('cy', String(cy));
        c.setAttribute('r', String(r));
        for (const [name, value] of Object.entries(attrs)) c.setAttribute(name, value);
        return c;
    };

    const draw = () => {
        const xs = chart.meta.xScale, ys = chart.meta.yScale;
        const xd = xs.domain(), yd = ys.domain();
        const [x0, x1] = [Math.min(xd[0], xd[1]), Math.max(xd[0], xd[1])];
        const [y0, y1] = [Math.min(yd[0], yd[1]), Math.max(yd[0], yd[1])];
        shown = points.filter(p => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1)
            .map(p => ({ p, X: xs(p.x), Y: ys(p.y) }))
            .filter(s => Number.isFinite(s.X) && Number.isFinite(s.Y));
        if (active && !shown.some(s => s.p === active)) active = null;

        layer.replaceChildren();
        layer.classList.toggle('is-visible', visible);
        for (const { p, X, Y } of shown) {
            const colour = colourOf(p);
            if (p === active) layer.appendChild(circle(X, Y, 10, { class: 'vb-keypoint-halo', fill: colour }));
            layer.appendChild(circle(X, Y, p === active ? 5.5 : 4, { class: 'vb-keypoint-dot', fill: colour, stroke: palette.bg }));
        }
        stage.classList.toggle('vb-kp-snapped', visible && active !== null);
        placeLabel();
    };

    const placeLabel = () => {
        const at = visible && active ? shown.find(s => s.p === active) : undefined;
        if (!at) { label.hidden = true; return; }
        kindLine.textContent = nameOf(at.p);
        xyLine.textContent = coordinatesAt(chart, at.p.x, at.p.y);
        label.hidden = false;
        const ctm = canvas.getScreenCTM();
        if (!ctm) return;
        const box = stage.getBoundingClientRect();
        const cx = ctm.a * at.X + ctm.c * at.Y + ctm.e - box.left;
        const cy = ctm.b * at.X + ctm.d * at.Y + ctm.f - box.top;
        const w = label.offsetWidth, h = label.offsetHeight;
        const gap = 12;
        // Above the point, else below, else beside it: the first place that
        // stays inside the stage and covers none of the other dots, so naming
        // one point never hides the next one the learner is looking for.
        const others = shown.filter(s => s !== at).map(s => ({
            x: ctm.a * s.X + ctm.c * s.Y + ctm.e - box.left,
            y: ctm.b * s.X + ctm.d * s.Y + ctm.f - box.top,
        }));
        const fit = (left: number, top: number) => ({ left: Math.max(0, Math.min(box.width - w, left)), top });
        const candidates = [
            fit(cx - w / 2, cy - h - gap),
            fit(cx - w / 2, cy + gap),
            fit(cx + gap, cy - h - gap),
            fit(cx - gap - w, cy - h - gap),
            fit(cx + gap, cy + gap),
            fit(cx - gap - w, cy + gap),
            fit(cx + gap, cy - h / 2),
            fit(cx - gap - w, cy - h / 2),
        ];
        const inside = (c: { left: number; top: number }) => c.top >= 0 && c.top + h <= box.height;
        const clear = (c: { left: number; top: number }) => others.every(o =>
            o.x < c.left - 6 || o.x > c.left + w + 6 || o.y < c.top - 6 || o.y > c.top + h + 6);
        const place = candidates.find(c => inside(c) && clear(c)) ?? candidates.find(inside) ?? candidates[0];
        label.style.left = `${place.left}px`;
        label.style.top = `${place.top}px`;
    };

    const nearest = (clientX: number, clientY: number, radius: number): KeyPoint | null => {
        const ctm = canvas.getScreenCTM();
        if (!ctm) return null;
        let best: KeyPoint | null = null, bestD = radius;
        for (const { p, X, Y } of shown) {
            const d = Math.hypot(ctm.a * X + ctm.c * Y + ctm.e - clientX, ctm.b * X + ctm.d * Y + ctm.f - clientY);
            if (d <= bestD) { best = p; bestD = d; }
        }
        return best;
    };

    const refresh = () => { find(); draw(); };
    const onDraw = () => {
        // Dots follow the pan in the same frame; finding the points for the
        // new window waits for the next one, so a drag stays smooth.
        draw();
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(refresh);
    };
    chart.on('after:draw', onDraw);

    const onMove = (e: PointerEvent) => {
        if (e.pointerType !== 'mouse') return;
        // A drag is a pan: the dots stay, nothing is named under a moving grid.
        visible = true;
        active = e.buttons ? null : nearest(e.clientX, e.clientY, SNAP_MOUSE_PX);
        draw();
    };
    const onLeave = (e: PointerEvent) => {
        if (e.pointerType !== 'mouse' || focused()) return;
        visible = false;
        active = null;
        draw();
    };
    let press: { x: number; y: number; t: number } | null = null;
    const onDown = (e: PointerEvent) => { press = { x: e.clientX, y: e.clientY, t: e.timeStamp }; };
    const onUp = (e: PointerEvent) => {
        const p = press;
        press = null;
        if (e.pointerType === 'mouse' || !p) return;
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > TAP_SLOP_PX || e.timeStamp - p.t > TAP_MS) return;
        visible = true;
        active = nearest(e.clientX, e.clientY, SNAP_TOUCH_PX);
        draw();
    };
    // A tap anywhere else puts the graph back as the lesson drew it.
    const onOutside = (e: PointerEvent) => {
        if (!visible || stage.contains(e.target as Node)) return;
        visible = false;
        active = null;
        draw();
    };

    // The keyboard reaches a graph through its block's stage, which is the
    // tab stop (VisualBlock): no second stop inside the picture.
    const host = () => stage.closest<HTMLElement>('.visual-block-stage');
    const focused = () => { const h = host(); return !!h && document.activeElement === h; };
    const announce = (text: string) => { live.textContent = text; };
    let keyHost: HTMLElement | null = null;
    const onFocusIn = (e: FocusEvent) => {
        const h = host();
        if (!h || e.target !== h || !points.length) return;
        if (keyHost !== h) {
            keyHost?.removeEventListener('keydown', onKey);
            keyHost = h;
            h.addEventListener('keydown', onKey);
        }
        visible = true;
        draw();
        announce(i18n.t('Arrow keys step through the marked points'));
    };
    const onFocusOut = (e: FocusEvent) => {
        if (e.target !== host()) return;
        visible = false;
        active = null;
        draw();
    };
    const onKey = (e: KeyboardEvent) => {
        if (!focused() || !shown.length || e.altKey || e.ctrlKey || e.metaKey) return;
        const i = active ? shown.findIndex(s => s.p === active) : -1;
        let next: number;
        // The stage is a left-to-right island (renderPlot), so this keeps the
        // keys on the x axis in a right-to-left interface too.
        switch (inlineArrow(e.key, svg)) {
            case 'ArrowRight': case 'ArrowDown': next = i < 0 ? 0 : (i + 1) % shown.length; break;
            case 'ArrowLeft': case 'ArrowUp': next = i < 0 ? shown.length - 1 : (i - 1 + shown.length) % shown.length; break;
            case 'Home': next = 0; break;
            case 'End': next = shown.length - 1; break;
            case 'Escape':
                if (!active) return;
                active = null;
                e.preventDefault();
                e.stopPropagation();
                draw();
                return;
            default: return;
        }
        e.preventDefault();
        // The graph's keys, not the page's: a feed's own arrow-key shortcut
        // does not also fire.
        e.stopPropagation();
        visible = true;
        active = shown[next].p;
        draw();
        announce(`${nameOf(active)} ${coordinatesAt(chart, active.x, active.y)}`);
    };

    svg.addEventListener('pointermove', onMove);
    svg.addEventListener('pointerleave', onLeave);
    svg.addEventListener('pointerdown', onDown);
    svg.addEventListener('pointerup', onUp);
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);

    refresh();

    return () => {
        cancelAnimationFrame(frame);
        chart.removeListener?.('after:draw', onDraw);
        svg.removeEventListener('pointermove', onMove);
        svg.removeEventListener('pointerleave', onLeave);
        svg.removeEventListener('pointerdown', onDown);
        svg.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointerdown', onOutside, true);
        document.removeEventListener('focusin', onFocusIn);
        document.removeEventListener('focusout', onFocusOut);
        keyHost?.removeEventListener('keydown', onKey);
    };
}
