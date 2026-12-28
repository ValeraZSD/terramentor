/**
 * The arithmetic of holding one picture in the viewer (`ImageViewer.tsx`):
 * zooming about a point, how far a zoomed picture may be moved, when a drag up
 * or down closes the view, and how a picture flies between its place on the
 * page and the viewer. Apart from the DOM, so a gate suite can run it as it is.
 */

/** The picture's zoom: `s` times its fitted size, its centre moved by `x`, `y` (CSS px). */
export interface Zoom { s: number; x: number; y: number }
export const FITTED: Zoom = { s: 1, x: 0, y: 0 };

/** Where the fitted picture stands on the screen. */
export interface Place { left: number; top: number; width: number; height: number }
interface Size { width: number; height: number }

/** From here it counts as zoomed: a pinch let go at 1.02 is back at the fitted size. */
export const ZOOMED_FROM = 1.05;
/** A second tap this soon after the first, this near it, is a double tap: the wait phones themselves use. */
export const DOUBLE_TAP_MS = 300;
export const DOUBLE_TAP_PX = 25;

/** The most a picture zooms: twice its own pixels, never less than four times the fitted size. */
export function maxZoom(fittedWidth: number, naturalWidth: number): number {
    return fittedWidth > 0 && naturalWidth > 0 ? Math.min(12, Math.max(4, naturalWidth * 2 / fittedWidth)) : 4;
}

/** A double tap goes this far past a picture's own pixels to fill the screen. */
const FILL_PAST = 1.5;
/**
 * What a double tap or the button zooms to: the picture's own pixels, or as
 * far as fills the screen where its pixels nearly reach (no black bands above
 * and below a wide photo on a phone); between twice and four times the fitted
 * size.
 */
export function tapZoom(fit: Size, naturalWidth: number, screen: Size): number {
    if (!(fit.width > 0 && fit.height > 0 && naturalWidth > 0)) return 2;
    const own = naturalWidth / fit.width;
    const fills = Math.max(screen.width / fit.width, screen.height / fit.height);
    return Math.min(4, Math.max(2, own, Math.min(fills, own * FILL_PAST)));
}

/** `z` zoomed to `s`, the part of the picture under the screen point (`px`, `py`) staying under it. */
export function zoomAt(z: Zoom, s: number, px: number, py: number, fit: Place): Zoom {
    const cx = fit.left + fit.width / 2, cy = fit.top + fit.height / 2;
    const k = s / z.s;
    return { s, x: px - cx - (px - cx - z.x) * k, y: py - cy - (py - cy - z.y) * k };
}

/** One axis: a picture larger than the screen never leaves a gap at an edge; a smaller one sits in the middle. */
const settleAxis = (move: number, start: number, size: number, s: number, screen: number) => {
    const centre = start + size / 2, half = size * s / 2;
    if (half * 2 <= screen) return screen / 2 - centre;
    return Math.min(half - centre, Math.max(screen - centre - half, move));
};

/** Where a zoomed picture comes to rest: moved over the whole screen, never past its own edges. */
export function settleZoom(z: Zoom, fit: Place, screen: Size): Zoom {
    if (z.s < ZOOMED_FROM) return FITTED;
    return {
        s: z.s,
        x: settleAxis(z.x, fit.left, fit.width, z.s, screen.width),
        y: settleAxis(z.y, fit.top, fit.height, z.s, screen.height),
    };
}

/** A zoomed picture let go while moving glides on: its speed (px per ms) for this long. */
export const GLIDE_MS = 160;

/** A drag up or down past this share of the screen's height closes the view… */
export const CLOSE_FAR_SHARE = 0.15;
/** …and so does a flick: at least this far, still moving away at this speed (px per ms). */
export const CLOSE_FLICK_PX = 24;
export const CLOSE_FLICK_SPEED = 0.4;

/** Does letting go here close the view? `speed`: how fast it moved as it was let go; moving back means no. */
export function closesOn(dy: number, speed: number, height: number): boolean {
    const away = speed * Math.sign(dy);
    if (away <= -CLOSE_FLICK_SPEED) return false;
    return Math.abs(dy) > height * CLOSE_FAR_SHARE || (Math.abs(dy) >= CLOSE_FLICK_PX && away >= CLOSE_FLICK_SPEED);
}

/** How much of the black is left while the picture is dragged `dy`: the page shows through as it goes. */
export function blackAt(dy: number, height: number): number {
    return height > 0 ? Math.max(0, 1 - Math.abs(dy) / (height / 2)) : 1;
}

/**
 * The fitted picture drawn exactly over its thumbnail `on`: moved, scaled and,
 * where the thumbnail is cut to its tile (`cut`), clipped to what the tile
 * shows, with the tile's corner radius (`round`).
 */
export function overThumb(fit: Place, on: Place, { cut = false, round = 0 } = {}): { transform: string; clipPath: string } {
    const sx = on.width / fit.width, sy = on.height / fit.height;
    const k = cut ? Math.max(sx, sy) : Math.min(sx, sy);
    const dx = on.left + on.width / 2 - (fit.left + fit.width / 2);
    const dy = on.top + on.height / 2 - (fit.top + fit.height / 2);
    const inX = cut ? Math.max(0, (fit.width - on.width / k) / 2) : 0;
    const inY = cut ? Math.max(0, (fit.height - on.height / k) / 2) : 0;
    return {
        transform: `translate(${dx}px, ${dy}px) scale(${k})`,
        clipPath: `inset(${inY}px ${inX}px round ${round / k}px)`,
    };
}
