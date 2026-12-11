/**
 * The design editor's turn and pinch arithmetic (`BackgroundEditor`), kept
 * apart from the component so the gates can run it.
 */

/** How close, in degrees, a turn comes to a multiple of 45° before it clicks onto it. */
export const TURN_MAGNET = 5;

/** A turn on its magnets: every 45°, or 15° steps with Shift. */
export function snapTurn(deg: number, fine: boolean): number {
    if (fine) return Math.round(deg / 15) * 15;
    const near = Math.round(deg / 45) * 45;
    return Math.abs(deg - near) <= TURN_MAGNET ? near : Math.round(deg);
}

/** A point's angle around a centre, in degrees, 0 pointing right and 90 down. */
export function angleAround(centre: { x: number; y: number }, p: { x: number; y: number }): number {
    return Math.atan2(p.y - centre.y, p.x - centre.x) * 180 / Math.PI;
}

/** The turn a drag of the turn handle gives: the shape's turn when it was
 *  grabbed plus how far the pointer has gone round its centre since. The
 *  first small move is a small turn wherever the handle stood: above the
 *  shape, below it near the board's top edge, or grabbed by its side. */
export function turnFromGrab(startTurn: number, startAngle: number, angle: number, fine: boolean): number {
    // The short way round from the grab, so crossing the angle's seam on the
    // left is a step on, not a spin.
    const delta = (((angle - startAngle) % 360) + 540) % 360 - 180;
    return snapTurn(startTurn + delta, fine);
}

/** Whether a pointer that lifts ends a pinch: only one of the two fingers
 *  that hold it. A third finger on the board is not part of it. */
export function endsPinch(ids: readonly [number, number], pointerId: number): boolean {
    return ids[0] === pointerId || ids[1] === pointerId;
}
