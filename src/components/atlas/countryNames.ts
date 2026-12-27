/**
 * Where a country's name stands: one place on its land.
 *
 * The place and the line breaks are worked out from the country alone: its own
 * ground, its neighbours', the water and its circles. They are worked out again
 * when one of those changes (the cities arrive, the library or the text size is
 * another), and a new place is taken only while the name is out of sight; one
 * whose old place is another country's land by then goes at once. The camera has
 * no say, so the name rides the land under it like paint, through a turn, a drag
 * and a zoom. A name that looked for a better place as the view changed was
 * never still. What the camera decides is the name's size, smaller as its land
 * turns away, and whether it is there: with no room, over the edge or near the
 * horizon it fades, where it stands.
 *
 * One kind asks for more: a country the open course only visits, whose free
 * ground is another at every zoom. Its places are found as the map is now
 * (`nameSpots`), and one is taken only while its name is out of sight.
 */
import type { NameLayout } from './topicNames';
import type { Vec3 } from './globeProjection';

export interface NameSpot { u: Vec3; layout: NameLayout }

export interface Land {
    id: number;
    u: Vec3;
    /** The country's angular radius. */
    cap: number;
    /** Its circles, how much room each takes, as an angle, and the px in one
     *  radian once they are drawn: the name is smaller on its land by then. */
    circles: readonly Vec3[];
    circle: number;
    close: number;
    /** Screen px in one radian where the name is fitted: a small screen's whole world,
     *  as a place with room there has room at every closer zoom. For `nameSpots`, the
     *  map as it is. */
    scale: number;
    /** The name in one line, two and three, at its size there. */
    layouts: readonly NameLayout[];
    ownerAt: (v: Vec3) => number;
    ocean: number;
    /** What a circle under the name costs, where that is more than usual. */
    covered?: number;
    /** Land the name may not lie on, for one that may hang out over its own coast. */
    keepOff?: (owner: number) => boolean;
}

/** Ground is read on a grid this many steps from the middle to each side… */
const STEPS = 11;
const SIDE = STEPS * 2 + 1;
/** A name wholly over a neighbour; over water it costs a fifth of that. */
const NEXT_DOOR = 22;
const WATER = 0.2;
/** A circle under the name, in the short stretch of the zoom that shows both: a
 *  reason to step aside, none to leave the middle of the country for its coast. */
const COVERED = 0.4;
/** Ground a name wants to itself on every side, px: one that only just fits its
 *  country touches the neighbour's name, and one of the two is left out. */
const AIR = 6;
/** The middle of the country is where its name is looked for. */
const ASTRAY = 2;
const LINES_COST = [0, 0.4, 1.4];
/** Each further half-width of the country a name runs out to: a long name on a
 *  small island goes to two lines before it lies across three countries. */
const SPRAWL = 0.5;
/** A name that hangs over the coast keeps this much of itself on its own land,
 *  and lies on no single stranger's land with more than this many times that. */
const FOOTHOLD = 0.1;
export const STRANGER = 1.5;
/** How many places such a name has to choose from, and how far apart, in steps. */
const PLACES = 24;
const APART = 2;

/** The place on its own land where the name covers least of what is not its own. */
export function nameSpot(land: Land): NameSpot | null {
    let best: NameSpot | null = null, least = Infinity;
    forEachPlace(land, () => least, (cost, u, layout) => { least = cost; best = { u, layout }; });
    // A country thinner than the grid still has a middle.
    return best ?? (land.layouts.length ? { u: land.u, layout: land.layouts[0] } : null);
}

/** Every place worth trying for a name that is wanted wherever it can stand, best first: on its own
 *  land, and hanging from its coast over the water. Which of them is free the map knows. */
export function nameSpots(land: Land): NameSpot[] {
    const all: { cost: number; u: Vec3; layout: NameLayout; i: number; j: number }[] = [];
    forEachPlace(land, () => Infinity, (cost, u, layout, i, j) => { all.push({ cost, u, layout, i, j }); });
    all.sort((a, b) => a.cost - b.cost);
    const kept: typeof all = [];
    for (const p of all) {
        if (kept.length >= PLACES) break;
        if (!kept.some(k => k.layout === p.layout && Math.abs(k.i - p.i) < APART && Math.abs(k.j - p.j) < APART)) kept.push(p);
    }
    return kept.map(({ u, layout }) => ({ u, layout }));
}

/** Calls `take` with every place that costs less than `least` says. */
function forEachPlace({ id, u, cap, circles, circle, close, scale, layouts, ownerAt, ocean, covered = COVERED, keepOff }: Land,
    least: () => number, take: (cost: number, u: Vec3, layout: NameLayout, i: number, j: number) => void): void {
    if (!layouts.length) return;
    // East and north as the screen has them.
    const flat = Math.hypot(u[0], u[1]);
    const east: Vec3 = flat > 1e-6 ? [u[1] / flat, -u[0] / flat, 0] : [1, 0, 0];
    const north: Vec3 = [east[1] * u[2] - east[2] * u[1], east[2] * u[0] - east[0] * u[2], east[0] * u[1] - east[1] * u[0]];
    // A name may run past its country's coast, and a long one past a small country altogether.
    const step = Math.max(cap * 1.5, cap * 0.5 + Math.min(...layouts.map(l => l.w)) / 2 / scale) / STEPS;
    const at = (x: number, y: number): Vec3 => {
        const v = [0, 1, 2].map(i => u[i] + east[i] * x + north[i] * y), n = Math.hypot(v[0], v[1], v[2]);
        return [v[0] / n, v[1] / n, v[2] / n];
    };
    // What the ground costs, summed from one corner: any box is then four reads.
    const own: boolean[] = [], owners: number[] = [], sum = new Float64Array((SIDE + 1) * (SIDE + 1));
    for (let j = 0; j < SIDE; j++) {
        let row = 0;
        for (let i = 0; i < SIDE; i++) {
            const owner = ownerAt(at((i - STEPS) * step, (j - STEPS) * step));
            own.push(owner === id);
            owners.push(owner);
            row += owner === id ? 0 : owner === ocean ? WATER : 1;
            sum[(j + 1) * (SIDE + 1) + i + 1] = sum[j * (SIDE + 1) + i + 1] + row;
        }
    }
    const cell = (v: number) => Math.max(0, Math.min(SIDE, Math.round(v / step + STEPS + 0.5)));
    const marks = circles.map(c => {
        const z = Math.max(0.1, c[0] * u[0] + c[1] * u[1] + c[2] * u[2]);
        return [(c[0] * east[0] + c[1] * east[1]) / z, (c[0] * north[0] + c[1] * north[1] + c[2] * north[2]) / z];
    });
    /** Whether a name over these cells hangs from its own land and is not taken for another's. */
    const hangs = (x0: number, x1: number, y0: number, y1: number): boolean => {
        const on = new Map<number, number>(), least = (x1 - x0) * (y1 - y0) * FOOTHOLD;
        for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) {
            const owner = owners[j * SIDE + i];
            if (keepOff!(owner)) return false;
            if (owner !== ocean) on.set(owner, (on.get(owner) ?? 0) + 1);
        }
        const mine = on.get(id) ?? 0;
        return mine >= least && [...on.values()].every(n => n <= mine * STRANGER);
    };
    for (const layout of layouts) {
        const hw = (layout.w / 2 + AIR) / scale, hh = (layout.h / 2 + AIR / 2) / scale;
        const shape = (LINES_COST[layout.lines.length - 1] ?? 3) + Math.max(0, layout.w / 2 / scale / cap - 1) * SPRAWL;
        const nearW = layout.w / 2 / close + circle, nearH = layout.h / 2 / close + circle;
        for (let j = 0; j < SIDE; j++) for (let i = 0; i < SIDE; i++) {
            if (!keepOff && !own[j * SIDE + i]) continue;
            const x = (i - STEPS) * step, y = (j - STEPS) * step;
            let cost = shape + (Math.hypot(x, y) / cap) * ASTRAY;
            if (cost >= least()) continue;
            const x0 = cell(x - hw), x1 = Math.max(x0 + 1, cell(x + hw)), y0 = cell(y - hh), y1 = Math.max(y0 + 1, cell(y + hh));
            const ground = sum[y1 * (SIDE + 1) + x1] - sum[y0 * (SIDE + 1) + x1] - sum[y1 * (SIDE + 1) + x0] + sum[y0 * (SIDE + 1) + x0];
            cost += (ground / ((x1 - x0) * (y1 - y0))) * NEXT_DOOR;
            if (cost >= least() || (keepOff && !hangs(x0, x1, y0, y1))) continue;
            for (const [mx, my] of marks) if (Math.abs(mx - x) < nearW && Math.abs(my - y) < nearH) cost += covered;
            if (cost < least()) take(cost, at(x, y), layout, i, j);
        }
    }
}
