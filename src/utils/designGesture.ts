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
    // A pointer that has not gone round (a handle pulled straight out, a pinch
    // that only spreads) leaves the turn as it was: the magnets pull a turn,
    // never a shape that was not turned.
    if (Math.abs(delta) < 1e-9) return startTurn;
    return snapTurn(startTurn + delta, fine);
}

/** The frame's four corners, each as the angle it points out from the shape's
 *  middle before the shape turns (0 right, 90 down, as `angleAround`). */
export const CORNER_ANGLES = { topStart: -135, topEnd: -45, bottomStart: 135, bottomEnd: 45 } as const;

/** The resize cursor for a corner handle that points out from the middle at
 *  `deg` on screen: its arrows lie along the line the handle is pulled on, so
 *  they turn with the shape (an upright shape's top-right corner is ↗↙, the
 *  same corner a quarter-turn on is ↘↖). Pulled along a line, either way. */
export function resizeCursor(deg: number): 'ew-resize' | 'nwse-resize' | 'ns-resize' | 'nesw-resize' {
    const along = ((deg % 180) + 180) % 180;
    return (['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'] as const)[Math.round(along / 45) % 4];
}

/** Whether a pointer is one of the two fingers that hold a pinch: only they
 *  move it or end it. A third finger on the board is not part of it. */
export function inPinch(ids: readonly [number, number], pointerId: number): boolean {
    return ids[0] === pointerId || ids[1] === pointerId;
}
