/**
 * Where a framed course may go: the part of the map ABOVE the bottom strip.
 *
 * While a course is traced, its player (and on a narrow map the row of map
 * controls above it) sits in a strip along the bottom of the map
 * (`MapOverlay`). A course framed on the whole box puts its lower part under
 * that strip, and a replay's arrow flies under it. So every course fit (the
 * pick, the refit after the phone's sheet folds, the replay's following
 * camera, its ending) is worked out for the box above the strip: the map
 * lifts its middle, on the planet and on the unrolled sheet alike.
 *
 * `inset` is the strip's measured height in CSS pixels, from the bottom of the
 * map to the top of the strip plus a gap; zero when no course is traced.
 */

/** The strip never takes more than this share of the map's height: on a map
 *  that short (a phone on its side at a large interface scale) a course framed
 *  into what is left would be a sliver, and some of it under the strip is the
 *  lesser fault. */
export const MAX_INSET_SHARE = 0.5;

/** The box a course is framed in, and how far its middle sits above the
 *  middle of the whole map. */
export function viewAbove(w: number, h: number, inset: number): { w: number; h: number; lift: number } {
    const b = Math.min(Math.max(0, inset || 0), h * MAX_INSET_SHARE);
    return { w, h: h - b, lift: b / 2 };
}

/** The Map | Terra switch, in CSS pixels of the map: its two sides and its lower edge. */
export interface SwitchBox { x0: number; x1: number; y1: number }
/** Clear space kept between a framed course and the switch, and the map's own edges. */
const SEAT_GAP = 12;

/**
 * How far a framed course has to move to stand in the free part of the sheet: `dx` to the middle
 * of the width, `dy` (never up) down from under the switch and the map's top edge, and the `room`
 * that is then left under it.
 *
 * The camera cannot do it alone. Far out the sheet does not tip (`sheetPitch`), so a course in the
 * north stands as high on the frame as it does on the world, which on a phone is behind the
 * switch. `main` is the land that is mostly the course's own and `rest` what else it reaches, as
 * points on the frame; `bottom` is where the player's strip begins. All of it comes down while
 * there is room under it; the main land is clear of the switch either way, unless it is taller
 * than the map and moving it would clear nothing.
 */
export function seatOf(main: { x: number; y: number }[], rest: { x: number; y: number }[], w: number, bottom: number, sw: SwitchBox | null): { dx: number; dy: number; room: number } {
    const all = [...main, ...rest];
    if (!all.length) return { dx: 0, dy: 0, room: 0 };
    let x0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const wide = (of: { x: number }[]) => { x0 = Infinity; x1 = -Infinity; for (const p of of) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); } };
    wide(all);
    if (main.length && x1 - x0 > w - 2 * SEAT_GAP) wide(main);
    const dx = w / 2 - (x0 + x1) / 2;
    for (const p of all) y1 = Math.max(y1, p.y);
    const down = (of: { x: number; y: number }[]) => {
        let need = 0;
        for (const p of of) {
            const x = p.x + dx;
            if (x < 0 || x > w) continue;
            const top = sw && x > sw.x0 - SEAT_GAP && x < sw.x1 + SEAT_GAP ? sw.y1 + SEAT_GAP : SEAT_GAP;
            need = Math.max(need, top - p.y);
        }
        return need;
    };
    // Never by more than the switch's own row: a course as tall as the world has no place to go.
    const most = (sw?.y1 ?? 0) + SEAT_GAP, first = down(main), under = Math.max(0, bottom - SEAT_GAP - y1);
    const dy = Math.min(most, Math.max(first <= most ? first : 0, Math.min(down(all), under)));
    return { dx, dy, room: Math.max(0, under - dy) };
}

/** The planet's disc (or, on the Map, the sheet's middle): its centre and the
 *  side its radius is a share of, for a given lift (eased toward
 *  `viewAbove(…).lift` while a course is traced). */
export function discView(w: number, h: number, lift: number): { cx: number; cy: number; side: number } {
    return { cx: w / 2, cy: h / 2 - lift, side: Math.max(1, Math.min(w, h - 2 * lift)) };
}

/** The lift that keeps the sheet's middle at `cy` in a frame `h` high: what a course let go leaves
 *  behind, so the land stands still when the player goes and the phone's list grows. Below zero
 *  in a frame that got shorter. The box a scale is worked out for, `h - 2 * lift`, is then the
 *  same one, so the scale is too. */
export function liftAt(h: number, cy: number): number {
    return h / 2 - cy;
}

/** How much of such a lift is left, of `had`, once the reader has zoomed from scale `was` to `R`:
 *  none at `floor` (where the sheet fills the frame only around the frame's own middle) and
 *  none twice as close as the `held` scale the course left. It never comes back, and one step of
 *  the wheel never takes more than its share: started from just above the floor, the first notch
 *  would be a jump. */
export function liftLeft(had: number, was: number, R: number, held: number, floor: number): number {
    const due = R < held ? (R - floor) / Math.max(1e-9, held - floor) : 1 - Math.log2(R / held);
    const step = Math.abs(Math.log(R / was)) / Math.log(LIFT_OVER);
    return Math.min(had, Math.max(0, due, had - step));
}
/** The least zoom the whole of a lift is given back over. */
const LIFT_OVER = 1.15;
