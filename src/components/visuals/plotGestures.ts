/**
 * Which gestures a function graph takes for itself, and which it leaves to the
 * page it sits in.
 *
 * A graph sits in a page that scrolls (the feed, a lesson, a chat reply), and
 * function-plot pans and zooms through d3-zoom, which by default takes every
 * wheel turn and every finger that lands on the drawing area. So a thumb
 * scrolling the feed that happened to start on a graph dragged the graph
 * instead of the page, and left it at whatever window the drag reached, a
 * range the lesson never meant. The page owns the ordinary gesture; the graph
 * owns the deliberate one:
 *
 * - wheel: scrolls the page; with Ctrl/⌘ held (a trackpad pinch arrives as
 *   one) it zooms the graph;
 * - one finger: scrolls the page;
 * - two fingers: pan and pinch the graph (d3-zoom reads every finger down, so
 *   the second finger's `touchstart` starts a real pinch from both);
 * - mouse drag: pans the graph, as before (d3-zoom's own default);
 * - double click or tap: zooms, but not while a value is asked about, when each
 *   tap brings the value's line to it.
 */
export function plotZoomFilter(e: Event): boolean {
    if (e.type === 'wheel') return (e as WheelEvent).ctrlKey || (e as WheelEvent).metaKey;
    if (e.type.startsWith('touch')) {
        // A second finger that lands while the page is already scrolling comes
        // with a touchstart the browser will not let anyone cancel: the scroll
        // goes on regardless, so the graph stays out of it rather than move too.
        // Only fingers ON the graph count: a thumb resting elsewhere on the
        // glass plus one finger here is still one finger to the graph.
        return ((e as TouchEvent).targetTouches?.length ?? 0) >= 2 && e.cancelable !== false;
    }
    if (e.type === 'dblclick' && (e.target as Element | null)?.closest?.('g.canvas')?.querySelector('.vb-readout-line')) return false;
    return !(e as MouseEvent).ctrlKey && !(e as MouseEvent).button;
}

/**
 * `touch-action` for the surface d3-zoom listens on: the browser scrolls the
 * page from one finger itself (either axis, so a stage that scrolls sideways
 * still does), and a two-finger gesture is left to the graph instead of
 * zooming the whole page.
 */
export const PLOT_TOUCH_ACTION = 'pan-x pan-y';

/**
 * How far one wheel event zooms, as a power of two. d3-zoom multiplies a wheel
 * with Ctrl held by ten, which suits a trackpad pinch (many small steps) and
 * makes one notch of a mouse wheel zoom 4 times. The pinch keeps its pace; no
 * single event goes past about 1.4 times.
 */
export function plotWheelDelta(e: Pick<WheelEvent, 'deltaY' | 'deltaMode' | 'ctrlKey'>): number {
    const by = -e.deltaY * (e.deltaMode === 1 ? 0.05 : e.deltaMode ? 1 : 0.002) * (e.ctrlKey ? 10 : 1);
    return Math.max(-0.5, Math.min(0.5, by));
}

/** d3-zoom's own state of the surface: how far the graph stands from where it was drawn. */
interface ZoomState { k: number; x: number; y: number }
type Listener = (event: unknown) => void;
/** What this file uses of a function-plot chart. */
export interface GestureChart {
    meta?: { zoomBehavior?: { filter?: (f: (e: Event) => boolean) => unknown; wheelDelta?: (f: (e: WheelEvent) => number) => unknown; transform?: unknown } };
    /** The d3 selection of the surface. */
    draggable?: { node(): (Element & { __zoom?: ZoomState }) | null; call(f: unknown, ...args: unknown[]): unknown };
    on(event: string, listener: Listener): unknown;
    listeners?(event: string): Listener[];
    removeAllListeners?(event: string): unknown;
}

/** Whether an event, or the browser event a zoom came from, says where the pointer is. */
const hasPlace = (e: unknown): boolean => {
    let at = e as { sourceEvent?: unknown; clientX?: unknown } | null | undefined;
    while (at?.sourceEvent) at = at.sourceEvent as typeof at;
    return Number.isFinite(at?.clientX);
};

/**
 * After every zoom function-plot moves its cursor readout to the event's place.
 * A pinch is a TouchEvent and a reset no event at all: neither has one, and the
 * readout threw on each frame of a pinch. It hears only of events with a place.
 */
function onlyPlacedMoves(chart: GestureChart): void {
    const own = chart.listeners?.('all:mousemove');
    if (!own?.length || !chart.removeAllListeners) return;
    chart.removeAllListeners('all:mousemove');
    chart.on('all:mousemove', e => { if (hasPlace(e)) for (const listener of own) listener.call(chart, e); });
}

/** Whether a pan or zoom has taken the graph from where it was drawn. */
export function plotMoved(chart: GestureChart): boolean {
    const z = chart.draggable?.node()?.__zoom;
    return !!z && (Math.abs(z.k - 1) > 1e-6 || Math.abs(z.x) > 0.5 || Math.abs(z.y) > 0.5);
}

/** The graph back as it was drawn, through d3-zoom itself, so the next pan starts from there. */
export function resetPlotView(chart: GestureChart): void {
    const z = chart.draggable?.node()?.__zoom, transform = chart.meta?.zoomBehavior?.transform;
    if (!z || typeof transform !== 'function') return;
    const Transform = z.constructor as new (k: number, x: number, y: number) => ZoomState;
    chart.draggable?.call(transform, new Transform(1, 0, 0));
}

/** Apply all of it to a drawn chart: the filter, the surface's touch-action, and the cursor readout's own events. */
export function settlePlotGestures(stage: HTMLElement, chart: GestureChart): void {
    chart.meta?.zoomBehavior?.filter?.(plotZoomFilter);
    chart.meta?.zoomBehavior?.wheelDelta?.(plotWheelDelta);
    onlyPlacedMoves(chart);
    stage.querySelectorAll<SVGElement>('rect.zoom-and-drag').forEach(r => { r.style.touchAction = PLOT_TOUCH_ACTION; });
}
