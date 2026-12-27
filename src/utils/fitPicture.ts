/**
 * The height a card's picture is shown at when its card is short by
 * `overflow` px: it gives up that height, keeping its shape, but never goes
 * below half of `full` (its height when nothing is short); past that the card
 * scrolls, so the picture is still big enough to read.
 */
export function fitPictureHeight(full: number, overflow: number): number {
    return Math.max(full / 2, full - Math.max(0, overflow));
}

/**
 * How far a card scrolls so that the answer, `top` to `bottom` px down its
 * content, is seen in the `height` px it has: no further than the answer's own
 * start, and not at all when it is in view already.
 */
export function scrollToAnswer(top: number, bottom: number, height: number): number {
    return Math.max(0, Math.min(top, bottom - height));
}
