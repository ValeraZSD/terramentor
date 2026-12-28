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
 * the points are found again for the new window once it rests.
 */
import i18n from '../../i18n';
import { k } from '../../i18n/key.ts';
import { inlineArrow } from '../../utils/direction';
import { num } from '../../utils/numberFormat';
import type { Domain, PlotEvaluator } from './plotDomain';
import type { VisualPalette } from './palette';
import { coordinateText, curvesOf, findKeyPoints, KIND_ORDER, type Curve, type KeyPoint, type KeyPointKind } from './plotKeyPoints';
import { SCREEN_ONLY_ATTR } from './svgFrames';

const SVG_NS = 'http://www.w3.org/2000/svg';
/** How near a mouse must come to a point to name it, and a finger (a fingertip covers more). */
const SNAP_MOUSE_PX = 16;
const SNAP_TOUCH_PX = 28;
/** A touch that moved further than this, or lasted longer, was a scroll or a press, not a tap. */
const TAP_SLOP_PX = 10;
const TAP_MS = 600;
/** A value's dots wear their coordinates only while there are few enough to read. */
const VALUE_TAGS = 4;
/** Dots closer than this are one smudge: only the most telling of them is drawn. */
const CROWD_PX = 12;
/** How long a pan or zoom must rest before the points of the new window are looked for. */
const SETTLE_MS = 120;
/** What the label is checked against along its box: samples per curve. */
const LABEL_SAMPLES = 12;

const KIND_NAMES: Record<KeyPointKind, string> = {
    intersection: k('Intersection'),
    // Local: a turn found in the window is the highest point NEAR it, not of
    // the whole curve (a cubic's top runs on to infinity past it).
    max: k('Local maximum'),
    min: k('Local minimum'),
    root: k('x-intercept'),
    yIntercept: k('y-intercept'),
};

type Scale = ((v: number) => number) & { domain(): number[]; invert(v: number): number };
export interface KeyPointChart {
    meta: { xScale: Scale; yScale: Scale };
    /** function-plot's own options: a `sticky` axis is drawn on the other axis's zero line. */
    options?: { xAxis?: { position?: unknown }; yAxis?: { position?: unknown } };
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
    /** The block's keep (VisualContext): pinned points survive a redraw. */
    keep?: Map<string, unknown>;
}

/** A dot the Values panel put on a curve (PlotReadoutPanel), named as its row is ("y at x = 5"). */
export interface ValuePoint { x: number; y: number; name: string; color: string; ask: string }
/** A key point, or a Values dot reached for as one. */
type Spot = KeyPoint & { value?: { name: string; color: string; ask: string } };

export interface KeyPointLayer {
    detach(): void;
    /** The Values panel's dots: a hover, a tap and the arrow keys reach them as they reach the key points. */
    setValuePoints(points: ValuePoint[]): void;
    /** The key points of the window now, which a dragged value is caught by. */
    named(): { x: number; y: number }[];
    /** Lets every pinned point go: a new question starts with a clear graph. */
    unpin(): void;
    /** Told where the empty graph was tapped or clicked; with the named point there, if any; says whether a line went there. */
    onEmptyTap: (listener: ((clientX: number, clientY: number, on: { x: number; y: number } | null) => boolean) | null) => void;
}

/** "(3.322, 10)" in the reader's number style, at the precision the current window reads to. */
export function coordinatesAt(chart: KeyPointChart, x: number, y: number, minDecimals = 0): string {
    const { xScale, yScale } = chart.meta;
    const xd = xScale.domain(), yd = yScale.domain();
    // d3's log scale is the one with a base.
    const isLog = (s: Scale) => typeof (s as { base?: unknown }).base === 'function';
    return coordinateText(x, y, Math.abs(xd[1] - xd[0]), Math.abs(yd[1] - yd[0]), (v, decimals) => num(v, { decimals }),
        { xLog: isLog(xScale), yLog: isLog(yScale), minDecimals });
}
/**
 * A named point is computed, not pointed at: it keeps two decimals however far
 * out the window is, so (−1.449, −1.899) zoomed out reads (−1.45, −1.9),
 * which still checks out in y = 2x + 1, where (−1.4, −1.9) did not.
 */
const POINT_MIN_DECIMALS = 2;

const PINS_KEEP = 'plot-pins';

export function attachKeyPoints({ stage, chart, data, evaluate, xLog, palette, keep }: KeyPointLayerOptions): KeyPointLayer {
    const svg = stage.querySelector<SVGSVGElement>('svg.function-plot') ?? stage.querySelector('svg');
    const canvas = svg?.querySelector<SVGGElement>('g.canvas');
    if (!svg || !canvas) return { detach: () => {}, setValuePoints: () => {}, named: () => [], unpin: () => {}, onEmptyTap: () => {} };

    const layer = document.createElementNS(SVG_NS, 'g');
    layer.setAttribute('class', 'vb-keypoints');
    layer.setAttribute('aria-hidden', 'true');
    // Hidden until reached for by CSS alone, which a saved picture loses.
    layer.setAttribute(SCREEN_ONLY_ATTR, '');
    canvas.appendChild(layer);
    // Pinned points stay on the graph at rest, until pressed again.
    const pinLayer = document.createElementNS(SVG_NS, 'g');
    pinLayer.setAttribute('class', 'vb-keypoints-pinned');
    pinLayer.setAttribute('aria-hidden', 'true');
    pinLayer.setAttribute(SCREEN_ONLY_ATTR, '');
    canvas.appendChild(pinLayer);

    stage.style.position = 'relative';
    const makeLabel = () => {
        const box = document.createElement('div');
        box.className = 'vb-keypoint-label';
        box.hidden = true;
        // Seen, not read out: the live region below says each point once.
        box.setAttribute('aria-hidden', 'true');
        const kind = document.createElement('span');
        kind.className = 'vb-keypoint-kind';
        const xy = document.createElement('span');
        xy.className = 'vb-keypoint-xy';
        // Coordinates are mathematics: left to right in every language.
        xy.dir = 'ltr';
        box.append(kind, xy);
        return { box, kind, xy };
    };
    const { box: label, kind: kindLine, xy: xyLine } = makeLabel();
    const live = document.createElement('div');
    live.className = 'sr-only';
    live.setAttribute('aria-live', 'polite');
    stage.append(label, live);

    let points: KeyPoint[] = [];
    // The Values panel's dots: the panel draws them, this layer names them.
    let values: Spot[] = [];
    let curves: Curve[] = [];
    let windowKey = '';
    let shown: { p: Spot; X: number; Y: number }[] = [];
    // What a hover or a tap can reach: the points drawn, and every Values dot,
    // which the panel draws however crowded the key points around it are.
    let hittable: typeof shown = [];
    // Every point in the window, crowded or not: what the keys step through.
    // The one stepped to is always drawn, so none is out of a keyboard's reach.
    let reachable: typeof shown = [];
    /** The pinned points drawn in the window now. */
    let pinSpots: typeof shown = [];
    let visible = false;
    let active: Spot | null = null;
    let settle: ReturnType<typeof setTimeout> | undefined;
    // Kept as found: a pinned point outside the window comes back with it.
    let pinned: Spot[] = Array.isArray(keep?.get(PINS_KEEP)) ? [...keep!.get(PINS_KEEP) as Spot[]] : [];
    const pinLabels = new Map<Spot, ReturnType<typeof makeLabel>>();
    /** The Values dots in the window, and the coordinates written beside them. */
    let onGraph: typeof shown = [];
    const tags: ReturnType<typeof makeLabel>[] = [];
    // Each axis by its own measure: two minima two apart on 10⁹ + (x² − 1)²
    // are two points, however high they stand.
    const samePoint = (a: Spot, b: Spot) => {
        const xd = chart.meta.xScale.domain(), yd = chart.meta.yScale.domain();
        const near = (d: number[], p: number) => 1e-6 * (Math.abs(d[1] - d[0]) + Math.abs(p));
        return Math.abs(a.x - b.x) <= near(xd, a.x) && Math.abs(a.y - b.y) <= near(yd, a.y);
    };
    const isPinned = (p: Spot) => pinned.some(q => samePoint(p, q));

    const colourOf = (p: Spot): string => {
        if (p.value) return p.value.color;
        if (p.curves.length > 1) return palette.fg;
        const d = data[p.curves[0]] as Record<string, unknown> | undefined;
        return typeof d?.color === 'string' ? d.color : palette.accent;
    };
    // A vertex that sits on an axis is named for the vertex: its coordinates
    // already say it is on the axis. Only two intercepts at the origin share a name.
    const nameOf = (p: Spot): string => {
        if (p.value) return p.value.name;
        const strong = p.kinds.filter(kind => kind !== 'root' && kind !== 'yIntercept');
        return (strong.length ? strong : p.kinds).map(kind => i18n.t(KIND_NAMES[kind])).join(' · ');
    };
    // A Values dot gives way to a key point on the same spot: "Intersection"
    // says more than "x at y = 10" there.
    const rank = (p: Spot) => (p.value ? KIND_ORDER.length : KIND_ORDER.indexOf(p.kinds[0]));

    const find = () => {
        const xd = chart.meta.xScale.domain();
        const key = xd.join(',');
        if (key === windowKey) return;
        windowKey = key;
        const window = [Math.min(xd[0], xd[1]), Math.max(xd[0], xd[1])] as Domain;
        points = findKeyPoints(data, window, evaluate, { xLog });
        curves = curvesOf(data, window);
        if (active && !active.value) {
            // The same point, found again at the new window's precision: a new
            // object either way, so it is looked up even when it is bit-identical.
            const a = active;
            active = points.find(p => samePoint(p, a)) ?? null;
        }
        // A pin follows its point to the new precision; one the window has
        // left is kept as it was, for when the window comes back to it.
        const next = pinned.map(q => (q.value ? q : points.find(p => samePoint(p, q)) ?? q));
        for (const [p, l] of pinLabels) if (!next.includes(p)) { l.box.remove(); pinLabels.delete(p); }
        pinned = next;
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
        const onScreen = (list: Spot[]) => list.filter(p => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1)
            .map(p => ({ p, X: xs(p.x), Y: ys(p.y) }))
            .filter(s => Number.isFinite(s.X) && Number.isFinite(s.Y));
        // A Values dot on a key point, or on another Values dot ("y at x = 1"
        // and "x at y = 3" on 2x + 1), is that point already: one stop for
        // the keys, under the key point's name.
        const keyed = onScreen(points), valued: typeof keyed = [];
        onGraph = onScreen(values);
        for (const s of onGraph) {
            if (![...keyed, ...valued].some(o => Math.hypot(o.X - s.X, o.Y - s.Y) < 1)) valued.push(s);
        }
        // Left to right, as the keys step through them.
        const inWindow = [...keyed, ...valued].sort((a, b) => a.p.x - b.p.x || a.p.y - b.p.y);
        // Zoomed out, a crossing, a vertex and two intercepts can land within a
        // few pixels of each other. Draw the most telling one of each cluster
        // (the one reached for first, then KIND_ORDER); zooming in parts them.
        const ctm = canvas.getScreenCTM();
        const sx = ctm ? Math.hypot(ctm.a, ctm.b) : 1, sy = ctm ? Math.hypot(ctm.c, ctm.d) : 1;
        const kept: typeof inWindow = [];
        for (const s of [...inWindow].sort((a, b) => Number(b.p === active) - Number(a.p === active) || rank(a.p) - rank(b.p))) {
            if (kept.every(o => Math.hypot((o.X - s.X) * sx, (o.Y - s.Y) * sy) >= CROWD_PX)) kept.push(s);
        }
        reachable = inWindow;
        shown = inWindow.filter(s => kept.includes(s));
        hittable = inWindow.filter(s => kept.includes(s) || s.p.value);
        if (active && !shown.some(s => s.p === active)) active = null;

        layer.replaceChildren();
        layer.classList.toggle('is-visible', visible);
        const at = active ? shown.find(s => s.p === active) : undefined;
        if (at) {
            // Guides down to the x axis and across to the y axis, where the
            // coordinates in the label are read off the scale. A sticky axis
            // sits on the other's zero line, held inside the window, as
            // function-plot draws it; on a log scale that is the lower edge.
            const onZero = (lo: number, hi: number) => Math.min(hi, Math.max(lo, 0));
            const sticky = (a: 'xAxis' | 'yAxis') => chart.options?.[a]?.position === 'sticky';
            const axisY = sticky('xAxis') ? onZero(y0, y1) : y0;
            const axisX = sticky('yAxis') ? onZero(x0, x1) : x0;
            for (const [x2, y2] of [[at.X, ys(axisY)], [xs(axisX), at.Y]]) {
                const line = document.createElementNS(SVG_NS, 'line');
                line.setAttribute('class', 'vb-keypoint-guide');
                line.setAttribute('x1', String(at.X));
                line.setAttribute('y1', String(at.Y));
                line.setAttribute('x2', String(x2));
                line.setAttribute('y2', String(y2));
                layer.appendChild(line);
            }
        }
        for (const { p, X, Y } of shown) {
            // A Values dot is on the graph already (plotReadoutLayer): only
            // the one reached for is drawn again here, larger, over it.
            if (p.value && p !== active) continue;
            const colour = colourOf(p);
            if (p === active) layer.appendChild(circle(X, Y, 10, { class: 'vb-keypoint-halo', fill: colour }));
            layer.appendChild(circle(X, Y, p === active ? 5.5 : 4, { class: 'vb-keypoint-dot', fill: colour, stroke: palette.bg }));
        }
        pinLayer.replaceChildren();
        pinSpots = pinned.filter(p => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1)
            .map(p => ({ p, X: xs(p.x), Y: ys(p.y) }))
            .filter(s => Number.isFinite(s.X) && Number.isFinite(s.Y));
        for (const { p, X, Y } of pinSpots) {
            pinLayer.appendChild(circle(X, Y, 5.5, { class: 'vb-keypoint-dot', fill: colourOf(p), stroke: palette.bg }));
        }
        stage.classList.toggle('vb-kp-snapped', visible && active !== null);
        placeLabels(pinSpots);
    };

    type Box = { left: number; top: number; w: number; h: number };
    const placeLabels = (pinsShown: { p: Spot; X: number; Y: number }[]) => {
        const taken: Box[] = [];
        for (const [p, l] of pinLabels) if (!pinsShown.some(s => s.p === p)) l.box.hidden = true;
        // Pinned labels first, in the order pinned; the one reached for now
        // finds a place around them.
        for (const s of pinsShown) {
            let l = pinLabels.get(s.p);
            if (!l) { l = makeLabel(); l.box.classList.add('is-pinned'); stage.append(l.box); pinLabels.set(s.p, l); }
            const placed = placeLabel(l, s, taken);
            if (placed) taken.push(placed);
        }
        const at = visible && active && !isPinned(active) ? shown.find(s => s.p === active) : undefined;
        if (!at) label.hidden = true;
        else {
            const placed = placeLabel({ box: label, kind: kindLine, xy: xyLine }, at, taken);
            if (placed) taken.push(placed);
        }
        // What the Values panel asked, answered on the graph too, where the
        // eye is while the line is dragged: each dot's coordinates beside it,
        // unless the point's own label already says them.
        const asked: typeof shown = [];
        for (const s of onGraph) {
            const said = [...pinsShown, ...(at ? [at] : []), ...asked];
            if (!said.some(o => Math.hypot(o.X - s.X, o.Y - s.Y) < 1)) asked.push(s);
        }
        const tagged = asked.length <= VALUE_TAGS ? asked : [];
        while (tags.length < tagged.length) { const l = makeLabel(); l.box.classList.add('is-value'); stage.append(l.box); tags.push(l); }
        tags.forEach((l, i) => {
            if (!tagged[i]) { l.box.hidden = true; return; }
            const placed = placeLabel(l, tagged[i], taken, tagged);
            if (placed) taken.push(placed);
        });
    };

    const placeLabel = (l: ReturnType<typeof makeLabel>, at: { p: Spot; X: number; Y: number }, taken: Box[], beside: { p: Spot; X: number; Y: number }[] = []): Box | null => {
        const label = l.box;
        l.kind.textContent = nameOf(at.p);
        l.xy.textContent = coordinatesAt(chart, at.p.x, at.p.y, POINT_MIN_DECIMALS);
        label.hidden = false;
        const ctm = canvas.getScreenCTM();
        if (!ctm) return null;
        const box = stage.getBoundingClientRect();
        const cx = ctm.a * at.X + ctm.c * at.Y + ctm.e - box.left;
        const cy = ctm.b * at.X + ctm.d * at.Y + ctm.f - box.top;
        const w = label.offsetWidth, h = label.offsetHeight;
        const gap = 12;
        // Above the point, else below, else beside it: the first place that
        // stays inside the stage and covers none of the other dots, so naming
        // one point never hides the next one the learner is looking for.
        const onStage = (spots: { p: Spot; X: number; Y: number }[]) => spots
            .filter(s => s.p !== at.p && Number.isFinite(s.X) && Number.isFinite(s.Y)).map(s => ({
                x: ctm.a * s.X + ctm.c * s.Y + ctm.e - box.left,
                y: ctm.b * s.X + ctm.d * s.Y + ctm.f - box.top,
            }));
        const labelled = onStage([...beside, ...pinned.map(p => ({ p, X: chart.meta.xScale(p.x), Y: chart.meta.yScale(p.y) }))]);
        const others = [...onStage(shown), ...labelled];
        // A value's coordinates stay off the axes' own numbers.
        const ground = beside.length ? ctm.d * Math.max(...chart.meta.yScale.domain().map(v => chart.meta.yScale(v))) + ctm.f - box.top : Infinity;
        // The plot's left edge, whichever end of the axis is there (`invert`).
        const from = beside.length ? ctm.a * Math.min(...chart.meta.xScale.domain().map(v => chart.meta.xScale(v))) + ctm.e - box.left + 2 : 0;
        const fit = (left: number, top: number) => ({ left: Math.max(from, Math.min(box.width - w, left)), top });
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
            o.x < c.left - 6 || o.x > c.left + w + 6 || o.y < c.top - 6 || o.y > c.top + h + 6)
            // Nor over a label already placed: two pinned names never stack.
            && taken.every(t => t.left + t.w + 4 <= c.left || c.left + w + 4 <= t.left || t.top + t.h + 4 <= c.top || c.top + h + 4 <= t.top);
        // Nor nearer another labelled point than its own, or it reads as that one's name.
        const away = (c: { left: number; top: number }, x: number, y: number) =>
            Math.hypot(Math.max(c.left - x, 0, x - c.left - w), Math.max(c.top - y, 0, y - c.top - h));
        // As near to both is a lesser fault than nearer to the other. A dot on
        // the very same spot (a root, asked for as y = 0) shares the name.
        const astray = (c: { left: number; top: number }) => {
            const lead = Math.min(...labelled.filter(o => Math.hypot(o.x - cx, o.y - cy) > 1).map(o => away(c, o.x, o.y))) - away(c, cx, cy);
            return lead < -1 ? 500 : lead < 6 ? 5 : 0;
        };
        // Nor over the handle a value is dragged by, with its arrows.
        const handles = beside.length ? [...canvas.querySelectorAll('.vb-readout-knob')].map(k => k.parentElement!.getBoundingClientRect()) : [];
        const onHandle = (c: { left: number; top: number }) => handles.some(r =>
            c.left < r.right - box.left && c.left + w > r.left - box.left && c.top < r.bottom - box.top && c.top + h > r.top - box.top);
        // How much of the curves the box would hide: samples across its width
        // that land in it, or a steep stretch that passes through between two.
        const xs = chart.meta.xScale, ys = chart.meta.yScale;
        const covered = (c: { left: number; top: number }) => {
            const bottom = c.top + h + 4, top = c.top - 4;
            let hits = 0;
            for (const curve of curves) {
                let prev: number | null = null;
                for (let i = 0; i <= LABEL_SAMPLES; i++) {
                    const px = c.left - 4 + (w + 8) * i / LABEL_SAMPLES;
                    const X = (px + box.left - ctm.e) / ctm.a;
                    const x = xs.invert(X);
                    let py: number | null = null;
                    if (x >= curve.lo && x <= curve.hi) {
                        try {
                            const y = Number(evaluate(curve.datum, 'fn', { x }));
                            if (Number.isFinite(y)) py = ctm.d * ys(y) + ctm.f - box.top;
                        } catch { /* a point the expression is undefined at hides nothing */ }
                    }
                    if (py !== null && ((py >= top && py <= bottom)
                        || (prev !== null && (prev < top) !== (py < top) && (prev > bottom) !== (py > bottom)))) hits++;
                    prev = py;
                }
            }
            return hits;
        };
        // The first place, in the order above, that stays inside the stage,
        // covers no other dot and hides the least of the curves.
        let place = candidates[0], best = Infinity;
        for (const c of candidates) {
            if (!inside(c)) continue;
            const score = (clear(c) ? 0 : 1000) + astray(c) + (c.top + h > ground ? 100 : 0) + (onHandle(c) ? 100 : 0) + covered(c);
            if (score < best) { best = score; place = c; }
            if (score === 0) break;
        }
        label.style.left = `${place.left}px`;
        label.style.top = `${place.top}px`;
        return { left: place.left, top: place.top, w, h };
    };

    // Pressing a point keeps its name on the graph; pressing it again lets it go.
    const togglePin = (p: Spot) => {
        const was = isPinned(p);
        pinned = was ? pinned.filter(q => !samePoint(p, q)) : [...pinned, p];
        if (was) for (const [q, l] of pinLabels) if (samePoint(p, q)) { l.box.remove(); pinLabels.delete(q); }
        keep?.set(PINS_KEEP, pinned);
        const point = `${nameOf(p)} ${coordinatesAt(chart, p.x, p.y, POINT_MIN_DECIMALS)}`;
        announce(was ? i18n.t('Unpinned: {{point}}', { point }) : i18n.t('Pinned: {{point}}', { point }));
        return !was;
    };

    const unpin = () => {
        if (!pinned.length) return;
        for (const l of pinLabels.values()) l.box.remove();
        pinLabels.clear();
        pinned = [];
        keep?.set(PINS_KEEP, pinned);
        active = null;
        draw();
    };

    const nearest = (clientX: number, clientY: number, radius: number, pins = false): Spot | null => {
        const ctm = canvas.getScreenCTM();
        if (!ctm) return null;
        let best: Spot | null = null, bestD = radius;
        // A pinned dot stays drawn where a crowd thins the others out, so a
        // press there must reach it to let it go (`pins`). A hover names only
        // the points drawn.
        for (const { p, X, Y } of pins ? [...hittable, ...pinSpots] : hittable) {
            const d = Math.hypot(ctm.a * X + ctm.c * Y + ctm.e - clientX, ctm.b * X + ctm.d * Y + ctm.f - clientY);
            if (d <= bestD) { best = p; bestD = d; }
        }
        return best;
    };

    const refresh = () => { find(); draw(); };
    const onDraw = () => {
        // Dots follow the pan in the same frame; finding the points for the
        // new window waits until the pan or zoom pauses, so a drag stays smooth.
        draw();
        clearTimeout(settle);
        settle = setTimeout(refresh, SETTLE_MS);
    };
    chart.on('after:draw', onDraw);

    const onMove = (e: PointerEvent) => {
        if (e.pointerType !== 'mouse') return;
        // A pull pans the graph, so it is no click on it, back where it began or
        // not; a hand's shake on the button is.
        if (press && e.buttons && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 3) press.dragged = true;
        // A drag is a pan: the dots stay, nothing is named under a moving grid.
        const next = e.buttons ? null : nearest(e.clientX, e.clientY, SNAP_MOUSE_PX);
        // Most moves change nothing: no rebuild, no layout read.
        if (visible && next === active) return;
        visible = true;
        active = next;
        draw();
    };
    const onLeave = (e: PointerEvent) => {
        if (e.pointerType !== 'mouse' || keyboardFocused()) return;
        visible = false;
        active = null;
        draw();
    };
    // A tap is one finger, down and up again. A second finger makes it a pinch,
    // and a touch the browser took for a scroll is cancelled: neither is a tap.
    let press: { id: number; x: number; y: number; t: number; dragged?: boolean } | null = null;
    const onDown = (e: PointerEvent) => {
        // The main button only: a right click opens the browser's menu, and
        // pins nothing on its way.
        press = e.isPrimary && e.button === 0 ? { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp } : null;
    };
    const onCancel = () => { press = null; };
    let emptyTap: ((clientX: number, clientY: number, on: { x: number; y: number } | null) => boolean) | null = null;
    const onHandle = (e: PointerEvent) => !!(e.target as Element).closest('.vb-readout-grips');
    const onUp = (e: PointerEvent) => {
        const p = press;
        press = null;
        if (!p || p.id !== e.pointerId || Math.hypot(e.clientX - p.x, e.clientY - p.y) > TAP_SLOP_PX) return;
        if (e.pointerType === 'mouse') {
            // A click on the point the mouse names pins it; a drag was a pan.
            const at = nearest(e.clientX, e.clientY, SNAP_MOUSE_PX, true);
            if (at) { togglePin(at); draw(); } else if (!onHandle(e) && !p.dragged) emptyTap?.(e.clientX, e.clientY, null);
            return;
        }
        if (e.timeStamp - p.t > TAP_MS) return;
        // A tap shows the points and pins the one tapped, or lets it go; on
        // the empty graph it lets them all go. A value's handle is not empty graph.
        visible = true;
        // While a value is asked about, a tap is its line's, on a named point too:
        // a name opening there would cover the answer. A pinned one is let go.
        const asking = !!canvas.querySelector('.vb-readout-line');
        const near = nearest(e.clientX, e.clientY, SNAP_TOUCH_PX, true);
        const at = asking && near && !isPinned(near) ? null : near;
        const empty = !at && !onHandle(e);
        if (empty) unpin();
        active = at && togglePin(at) ? at : null;
        // The answer's own dots show where the line went: no others beside them.
        const on = empty ? nearest(e.clientX, e.clientY, SNAP_MOUSE_PX) : null;
        if (empty && emptyTap?.(e.clientX, e.clientY, on?.value ? null : on)) visible = false;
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
    // Focus that came from the keyboard. A click focuses the stage too, and
    // that must not pin the dots on screen after the mouse has gone.
    const keyboardFocused = () => focused() && host()!.matches(':focus-visible');
    const announce = (text: string) => { live.textContent = text; };
    let keyHost: HTMLElement | null = null;
    // The keys are bound on the stage itself, so the graph's arrows stop
    // there before a page's own shortcut sees them. The live region sits
    // beside the stage: inside its role="img" the words would not be read.
    const bind = (): HTMLElement | null => {
        const h = host();
        if (!h || keyHost === h) return h;
        keyHost?.removeEventListener('keydown', onKey);
        keyHost = h;
        h.addEventListener('keydown', onKey);
        (h.parentElement ?? stage).appendChild(live);
        return h;
    };
    const onFocusIn = (e: FocusEvent) => {
        const h = bind();
        if (!h || e.target !== h || !keyboardFocused()) return;
        visible = true;
        draw();
        if (reachable.length) announce(i18n.t('Arrow keys step through the marked points. Enter pins the point.'));
    };
    // A re-render (a resize, a theme change) swaps this layer in under a
    // stage that keeps its focus, so no focusin comes: bind once it is placed.
    const bindFrame = requestAnimationFrame(() => {
        if (!bind() || !keyboardFocused()) return;
        visible = true;
        draw();
    });
    const onFocusOut = (e: FocusEvent) => {
        if (e.target !== host()) return;
        visible = false;
        active = null;
        draw();
    };
    const onKey = (e: KeyboardEvent) => {
        if (!focused() || !reachable.length || e.altKey || e.ctrlKey || e.metaKey) return;
        const i = active ? reachable.findIndex(s => s.p === active) : -1;
        let next: number;
        // The stage is a left-to-right island (renderPlot), so this keeps the
        // keys on the x axis in a right-to-left interface too.
        switch (inlineArrow(e.key, svg)) {
            case 'ArrowRight': case 'ArrowDown': next = i < 0 ? 0 : (i + 1) % reachable.length; break;
            case 'ArrowLeft': case 'ArrowUp': next = i < 0 ? reachable.length - 1 : (i - 1 + reachable.length) % reachable.length; break;
            case 'Home': next = 0; break;
            case 'End': next = reachable.length - 1; break;
            case 'Enter':
                if (!active) return;
                e.preventDefault();
                e.stopPropagation();
                // A held key pins once: its repeats would flip the pin to and fro.
                if (e.repeat) return;
                togglePin(active);
                draw();
                return;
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
        active = reachable[next].p;
        draw();
        announce(`${nameOf(active)} ${coordinatesAt(chart, active.x, active.y, POINT_MIN_DECIMALS)}`);
    };

    svg.addEventListener('pointermove', onMove);
    svg.addEventListener('pointerleave', onLeave);
    svg.addEventListener('pointerdown', onDown);
    svg.addEventListener('pointerup', onUp);
    svg.addEventListener('pointercancel', onCancel);
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);

    refresh();

    let detached = false;
    const setValuePoints = (next: ValuePoint[]) => {
        // The panel clears its dots as it unmounts, after this layer has
        // gone: its pins stay kept for the redraw that replaces it.
        if (detached) return;
        values = next.map(v => ({ x: v.x, y: v.y, kinds: [], curves: [], value: { name: v.name, color: v.color, ask: v.ask } }));
        // A Values dot reached for or pinned stays so while its answer stands
        // (renamed if the window reads it to other decimals); one the panel
        // no longer asks for lets go, even where another question's dot now
        // stands on its spot ("x at y = 3" on 2x + 1 once x moves off 1).
        const match = (q: Spot) => values.find(v => v.value!.ask === q.value!.ask && samePoint(v, q)) ?? null;
        if (active?.value) active = match(active);
        // A pin whose answer reads the same keeps its object, and so its
        // label: the panel draws again on every pan, and nothing changed.
        const same = (a: Spot, b: Spot) => a.value?.name === b.value?.name && a.value?.color === b.value?.color;
        const kept = pinned.map(q => {
            if (!q.value) return q;
            const v = match(q);
            return v && same(v, q) ? q : v;
        });
        for (const [p, l] of pinLabels) if (!kept.includes(p)) { l.box.remove(); pinLabels.delete(p); }
        pinned = kept.filter((q): q is Spot => q !== null);
        keep?.set(PINS_KEEP, pinned);
        draw();
    };

    const detach = () => {
        detached = true;
        clearTimeout(settle);
        cancelAnimationFrame(bindFrame);
        // A re-render may draw into the same stage: leave nothing of this layer on it.
        live.remove();
        label.remove();
        for (const l of [...pinLabels.values(), ...tags]) l.box.remove();
        stage.classList.remove('vb-kp-snapped');
        chart.removeListener?.('after:draw', onDraw);
        svg.removeEventListener('pointermove', onMove);
        svg.removeEventListener('pointerleave', onLeave);
        svg.removeEventListener('pointerdown', onDown);
        svg.removeEventListener('pointerup', onUp);
        svg.removeEventListener('pointercancel', onCancel);
        document.removeEventListener('pointerdown', onOutside, true);
        document.removeEventListener('focusin', onFocusIn);
        document.removeEventListener('focusout', onFocusOut);
        keyHost?.removeEventListener('keydown', onKey);
    };
    return { detach, setValuePoints, named: () => points, unpin, onEmptyTap: listener => { emptyTap = listener; } };
}
