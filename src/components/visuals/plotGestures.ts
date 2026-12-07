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
 * - mouse drag: pans the graph, as before (d3-zoom's own default).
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
    return !(e as MouseEvent).ctrlKey && !(e as MouseEvent).button;
}

/**
 * `touch-action` for the surface d3-zoom listens on: the browser scrolls the
 * page from one finger itself (either axis, so a stage that scrolls sideways
 * still does), and a two-finger gesture is left to the graph instead of
 * zooming the whole page.
 */
export const PLOT_TOUCH_ACTION = 'pan-x pan-y';

type ZoomBehavior = { filter?: (f: (e: Event) => boolean) => unknown };

/** Apply both halves to a drawn chart: the filter, and the surface's touch-action. */
export function settlePlotGestures(stage: HTMLElement, zoomBehavior: ZoomBehavior | undefined): void {
    zoomBehavior?.filter?.(plotZoomFilter);
    stage.querySelectorAll<SVGElement>('rect.zoom-and-drag').forEach(r => { r.style.touchAction = PLOT_TOUCH_ACTION; });
}
