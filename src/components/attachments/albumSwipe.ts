/**
 * The arithmetic of swiping through an album in the picture viewer
 * (`ImageViewer.tsx`), apart from the DOM so a gate suite can run it as it is.
 *
 * `along` is a sideways move in the READING direction: positive towards the
 * end of the line (to the right in English, to the left in Arabic). A finger
 * moving towards the end of the line pulls the album that way and brings in
 * the picture before; towards the start, the picture after.
 */

/** Past the first or the last picture the album follows the finger only this much: it gives, then springs back. */
export const PAST_END_GIVE = 1 / 3;

/** A swipe released past this share of the width turns to the next picture. */
export const SWIPE_FAR_SHARE = 0.2;

/** A quick flick turns it too: at least this far (CSS px)… */
export const FLICK_MIN_PX = 24;
/** …at this speed or faster (CSS px per ms). */
export const FLICK_SPEED = 0.4;

/**
 * How far the album moves on screen for a finger moved `dx` (screen pixels)
 * while picture `at` of `count` is shown: as far as the finger, except past
 * either end, where there is no picture to bring in.
 */
export function albumOffset(dx: number, along: number, at: number, count: number): number {
    const pastEnd = (along < 0 && at >= count - 1) || (along > 0 && at <= 0);
    return pastEnd ? dx * PAST_END_GIVE : dx;
}

/**
 * Where a released swipe goes: 1 the next picture, -1 the one before, 0 stay.
 * `along` is the whole move in the reading direction, `ms` how long it took,
 * `width` the stage's width. The caller keeps the result inside the album, so
 * a swipe past the last picture stays on it: the album never goes round.
 */
export function swipeStep(along: number, ms: number, width: number): -1 | 0 | 1 {
    const far = Math.abs(along) > width * SWIPE_FAR_SHARE;
    const flick = Math.abs(along) >= FLICK_MIN_PX && Math.abs(along) / Math.max(1, ms) >= FLICK_SPEED;
    if (!far && !flick) return 0;
    return along < 0 ? 1 : -1;
}

/**
 * Which thumbnail of the strip sits under its middle line `mid`, from each
 * thumbnail's centre on screen (any order, any direction): the one closest to
 * it; -1 for an empty strip. Scrolling the strip by hand shows that picture.
 */
export function nearestToCentre(centres: readonly number[], mid: number): number {
    let best = -1;
    for (let i = 0; i < centres.length; i++) {
        if (best < 0 || Math.abs(centres[i] - mid) < Math.abs(centres[best] - mid)) best = i;
    }
    return best;
}

/** Wheel travel (CSS px) that turns one picture on the strip; a mouse notch is about 100. */
export const WHEEL_STEP_PX = 50;

/** The picture a move to `next` lands on: inside the album, never round it. */
export function albumIndex(next: number, count: number): number {
    return Math.max(0, Math.min(count - 1, next));
}
