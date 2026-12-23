/**
 * Where a topic's name stands: inside its own city.
 *
 * A city is the topic, so a name across its border reads as two topics' or the
 * neighbour's. The name tries every place round its circle, in one line, two
 * or three, and takes the plainest one that lies wholly inside the city's
 * border. A city too small for its name in any of them has it cross the border
 * by as little as it can. A name mostly on other ground is left out until the
 * reader comes closer: there it reads as that ground's.
 */

/** A name broken into lines, each line's width, and the block they make. */
export interface NameLayout { lines: readonly string[]; widths: number[]; w: number; h: number; lineH: number }
/** A place round a circle. The block's middle is so many of its own widths and
 *  heights from the circle's (`ax`, `ay`) and so many of the circle's reach
 *  (`bx`, `by`), so it stays clear of a circle that grows. `cost`: how plain it is, 0 best. */
export interface NamePlace { layout: NameLayout; ax: number; ay: number; bx: number; by: number; cost: number }

/** What a second and a third line cost: a name in one line reads quickest. */
const LINES_COST = [0, 0.8, 2];
/** Under the circle, and beside it: above is where a map's names stand. */
const BELOW_COST = 0.6;
const BESIDE_COST = 1.2;
const CORNER_COST = 1.6;
/** A whole block's width to the side of the circle. */
const ASIDE_COST = 1.6;
/** A name wholly over the border; one that only touches it costs next to none of this. */
const OVER_COST = 12;
/** The most a name may cost to cross its border: half of it is over. */
export const MOST_OVER = OVER_COST / 2;
/** How much plainer another place must be before a name leaves the one it has. */
export const STAY = 1.5;

/** Every place round a circle, plainest first. */
export function placesRound(layouts: readonly NameLayout[]): NamePlace[] {
    const out: NamePlace[] = [];
    for (const layout of layouts) {
        const base = LINES_COST[layout.lines.length - 1] ?? 3;
        for (const ax of [0, 0.1, -0.1, 0.2, -0.2, 0.3, -0.3, 0.4, -0.4, 0.5, -0.5]) {
            const cost = base + Math.abs(ax) * ASIDE_COST;
            out.push({ layout, ax, ay: -0.5, bx: 0, by: -1, cost }, { layout, ax, ay: 0.5, bx: 0, by: 1, cost: cost + BELOW_COST });
        }
        for (const side of [1, -1]) {
            for (const ay of [0, 0.2, -0.2, 0.4, -0.4]) {
                out.push({ layout, ax: side / 2, ay, bx: side, by: 0, cost: base + BESIDE_COST + Math.abs(ay) });
            }
            for (const up of [-1, 1]) {
                out.push({ layout, ax: side / 2, ay: up / 2, bx: side * 0.75, by: up * 0.75, cost: base + CORNER_COST + (up > 0 ? BELOW_COST : 0) });
            }
        }
    }
    return out.sort((a, b) => a.cost - b.cost);
}

/** The middle of the block, from the middle of a circle a name may come within `reach` of. */
export const placeOffset = ({ layout, ax, ay, bx, by }: NamePlace, reach: number) =>
    ({ dx: ax * layout.w + bx * reach, dy: ay * layout.h + by * reach });
export const samePlace = (a: NamePlace, b: NamePlace) =>
    a.layout === b.layout && a.ax === b.ax && a.ay === b.ay && a.bx === b.bx && a.by === b.by;

/** An outline on screen: its loops, each x, y, x, y… and closed. */
export type ScreenOutline = readonly (readonly number[])[];

/** Whether the rectangle lies wholly inside the outline: no edge enters it, and its middle is in. */
export function rectInside(outline: ScreenOutline, x0: number, y0: number, x1: number, y1: number): boolean {
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    let inside = false;
    for (const loop of outline) {
        const n = loop.length;
        let ax = loop[n - 2], ay = loop[n - 1];
        for (let i = 0; i < n; i += 2) {
            const bx = loop[i], by = loop[i + 1];
            if ((ay > my) !== (by > my) && mx < ax + (bx - ax) * (my - ay) / (by - ay)) inside = !inside;
            // The part of the edge between the rectangle's sides, then its height there.
            if (Math.max(ax, bx) > x0 && Math.min(ax, bx) < x1 && Math.max(ay, by) > y0 && Math.min(ay, by) < y1) {
                const dx = bx - ax, dy = by - ay;
                let from = 0, to = 1;
                if (dx) {
                    const p = (x0 - ax) / dx, q = (x1 - ax) / dx;
                    from = Math.max(from, Math.min(p, q)); to = Math.min(to, Math.max(p, q));
                }
                if (dy) {
                    const p = (y0 - ay) / dy, q = (y1 - ay) / dy;
                    from = Math.max(from, Math.min(p, q)); to = Math.min(to, Math.max(p, q));
                }
                if (from < to) return false;
            }
            ax = bx; ay = by;
        }
    }
    return inside;
}

/** Whether every line of the name lies inside the outline, and on ground `lands` says is its country's. */
export function nameInside(
    outline: ScreenOutline, { layout }: NamePlace, x: number, y: number, lands: (x: number, y: number) => boolean,
): boolean {
    const top = y - layout.h / 2;
    return layout.widths.every((w, i) => {
        const x0 = x - w / 2 - 1, x1 = x + w / 2 + 1, y0 = top + i * layout.lineH, y1 = y0 + layout.lineH;
        return rectInside(outline, x0, y0, x1, y1)
            // A city runs on past the coast, and the sea is not its ground.
            && lands(x0, y0) && lands(x1, y0) && lands(x0, y1) && lands(x1, y1) && lands(x, (y0 + y1) / 2);
    });
}

function pointInside(outline: ScreenOutline, x: number, y: number): boolean {
    let inside = false;
    for (const loop of outline) {
        for (let i = 0, j = loop.length - 2; i < loop.length; j = i, i += 2) {
            if ((loop[j + 1] > y) !== (loop[i + 1] > y)
                && x < loop[j] + (loop[i] - loop[j]) * (y - loop[j + 1]) / (loop[i + 1] - loop[j + 1])) inside = !inside;
        }
    }
    return inside;
}

/** What crossing the border costs a name that fits nowhere inside, by how much of its lines is over it. */
export function overCost(
    outline: ScreenOutline, { layout }: NamePlace, x: number, y: number, lands: (x: number, y: number) => boolean,
): number {
    const STEPS = 6, top = y - layout.h / 2;
    let over = 0, all = 0;
    layout.widths.forEach((w, i) => {
        for (let s = 0; s <= STEPS; s++) {
            const px = x + w * (s / STEPS - 0.5), py = top + (i + 0.5) * layout.lineH;
            all += w;
            if (!pointInside(outline, px, py) || !lands(px, py)) over += w;
        }
    });
    return OVER_COST * over / all;
}
