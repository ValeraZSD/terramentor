/**
 * Where a country's name stands.
 *
 * On its own land: a name on a neighbour's ground names the neighbour. A country
 * smaller than its own name carries it across its middle instead, the way a
 * paper map names a small state; without that it had no name from far away.
 * It starts from the country's middle, or the middle of the part of it that is
 * in view, and steps aside for the circles once they are drawn, since a circle
 * under a name is a topic whose progress cannot be seen. Nowhere to stand means
 * no name; coming closer, or turning the planet, makes the room.
 *
 * The place is kept as a share of the country's own size and looked for again
 * only when the view has really changed, so a name holds still through a zoom
 * and slides, never hops, when it does move.
 */
import type { Box } from './mapLabels';

interface Spot { key: string; circled: boolean; /** Kept on a glance, every other place still to be compared. */ glanced: boolean; cost: number; about: readonly unknown[]; found: boolean; blocked: boolean; across: boolean; dead: boolean; ox: number; oy: number; atX: number; atY: number; box: Box | null }
export type NameSpots = Map<number, Spot>;
export const newNameSpots = (): NameSpots => new Map();

export interface NameAsk {
    id: number;
    /** The country's middle on screen, and its radius there. */
    x: number; y: number; on: number;
    /** 1 facing the reader, 0 at the horizon. */
    facing: number;
    w: number; h: number;
    /** Changes when the planet has turned enough to look again. */
    turn: number;
    /** What else decides the place: the name itself, its text size, the search,
     *  the atlas drawn. Another one of any of them, and it is looked for again. */
    about: readonly unknown[];
    /** A circle's radius, or 0 while the country's circles are not drawn. */
    circle: number;
    places: () => { x: number; y: number; z: number }[];
    /** Every circle drawn on this frame, any country's: none is covered. */
    circles: () => { x: number; y: number }[];
    ownerAt: (x: number, y: number) => number;
    boxAt: (x: number, y: number) => Box | null;
    /** Whether no name already on this frame stands there. */
    free: (box: Box) => boolean;
    instant: boolean;
    /** Counts the frames drawn: names take turns by it. */
    frame: number;
    /** The view has held still for a moment: whoever put a look off looks now. */
    settled?: boolean;
}

/** How fast a name slides to its new place, per frame. */
const SLIDE = 0.18;
/** While the view keeps changing, a name checks its place every so many frames,
 *  each country on its own one,
 *  and keeps it while it is as good as it was; once the view holds still it
 *  compares every place, once. Every country comparing every place on nearly
 *  every frame was most of what turning the planet cost. */
const LOOK_EVERY = 6;
/** …as good as it was, give or take this much: a sample or two of coast going by
 *  under a name is no reason to send it wandering while the map is moving. */
const GOOD_ENOUGH = 1;
/** What standing under another name costs: more than any ground or circle. */
const HIDDEN = 20;
const ramp = (v: number, a: number, b: number) => Math.max(0, Math.min(1, (v - a) / (b - a)));

/** Places to try, as shares of the country's radius, nearest first: a name is a
 *  wide flat thing, so up and down finds a gap between circles sooner. */
const TRIES: [number, number][] = [0, 0.18, -0.18, 0.36, -0.36, 0.54, -0.54, 0.72, -0.72]
    .flatMap(y => [0, 0.2, -0.2, 0.4, -0.4].map(x => [x, y] as [number, number]))
    .sort((a, b) => Math.hypot(a[0] * 1.4, a[1]) - Math.hypot(b[0] * 1.4, b[1]));

/** How badly a name in this box stands: a point for each twelfth of it over a
 *  neighbour, a fifth of one for each over water, and Infinity
 *  when it does not stand on its own country: some of it must, and no more than
 *  a sixth of it may be next door. Water is nobody's. Infinity as well once it
 *  is no better than `beat`, without asking about the rest of it. */
export function nextDoor(box: Box, id: number, ownerAt: (x: number, y: number) => number, beat = Infinity, ocean = -1): number {
    const w = box.x1 - box.x0, h = box.y1 - box.y0;
    let own = 0, other = 0, left = 12;
    for (const fy of [0.3, 0.7]) for (const fx of [0.06, 0.24, 0.42, 0.58, 0.76, 0.94]) {
        const at = ownerAt(box.x0 + w * fx, box.y0 + h * fy);
        left--;
        if (at === id) { own++; continue; }
        if (at !== ocean && ++other > 2) return Infinity;
        if (own + left < 3 || other + (12 - left - own - other) * 0.2 >= beat) return Infinity;
    }
    return own >= 3 ? other + (12 - own - other) * 0.2 : Infinity;
}

/** Whether the middle of this box stands on the country: enough for a name that
 *  is wider than the country it names. */
export function acrossIt(box: Box, id: number, ownerAt: (x: number, y: number) => number): boolean {
    const w = box.x1 - box.x0, y = (box.y0 + box.y1) / 2;
    return [0.4, 0.5, 0.6].every(f => ownerAt(box.x0 + w * f, y) === id);
}

export function spotFor(spots: NameSpots, ask: NameAsk): {
    x: number; y: number;
    /** On its way to a new place: the next frame shows it further along. */
    moving: boolean;
    /** Has put off looking for a better place: wants one more frame, `settled`. */
    waiting: boolean;
    /** Nowhere to stand when last looked: nothing to draw. */
    nowhere: boolean;
    fits: (box: Box) => boolean;
    /** Told whether the name found a place, so a hopeless one is not asked every frame. */
    tried: (placed: boolean) => void;
} | null {
    const { id, on, w, h, circle } = ask;
    const whole = ask.x - on > 0 && ask.x + on < w && ask.y - on > 0 && ask.y + on < h && ask.facing > 0.55;
    let { x, y } = ask;
    let places: ReturnType<NameAsk['places']> | null = null;
    if (!whole) {
        // Part of it is off the frame or round the back: the middle of what shows.
        places = ask.places();
        let sx = 0, sy = 0, sum = 0, mx = 0, my = 0;
        for (const p of places) {
            const near = Math.min(p.x, w - p.x, p.y, h - p.y);
            const share = ramp(near, -4, 36) * ramp(p.z, 0.05, 0.4);
            sx += p.x * share; sy += p.y * share; sum += share;
            mx += p.x; my += p.y;
        }
        if (sum < 0.05) return null;
        x += sx / sum - mx / places.length;
        y += sy / sum - my / places.length;
    }
    const near = whole ? '' : `${Math.round(x / 10)},${Math.round(y / 10)},${Math.round(ask.x / 10)}`;
    const key = `${Math.round(Math.log(on) * 16)}|${ask.turn}|${circle > 0 ? 1 : 0}|${near}|${w}|${h}`;
    let spot = spots.get(id);
    const other = !spot || spot.circled !== circle > 0 || spot.about.some((x, i) => x !== ask.about[i]);
    /** The view changed and it is not this one's turn: it stays as it is, and looks soon. */
    const later = !other && !ask.instant && !ask.settled && (ask.frame + Math.abs(id)) % LOOK_EVERY !== 0
        && (spot!.key !== key || spot!.glanced || spot!.blocked);
    // One with room of its own, only under another name or a panel, asks again
    // though the view is the same: what stands there can leave without the map moving.
    if (!spot || other || (!later && (spot.key !== key || spot.blocked || spot.glanced))) {
        const was = spot;
        spot = { key, circled: circle > 0, glanced: false, cost: Infinity, about: ask.about, blocked: false, found: false, across: false, dead: false, ox: was?.ox ?? 0, oy: was?.oy ?? 0, atX: was?.atX ?? 0, atY: was?.atY ?? 0, box: null };
        const clear = circle + 1.5, reach = on * 1.2 + 120;
        const marks = circle > 0 ? ask.circles().filter(m => Math.abs(m.x - x) < reach && Math.abs(m.y - y) < reach) : [];
        let best = Infinity;
        const covered = (box: Box) => marks.filter(m => m.x > box.x0 - clear && m.x < box.x1 + clear
            && m.y > box.y0 - clear && m.y < box.y1 + clear).length;
        // Under another name it would not be drawn at all: the last choice.
        const costOf = (box: Box, circles: number, beat = Infinity) => {
            const so = circles * 3 + (ask.free(box) ? 0 : HIDDEN);
            return so >= beat ? Infinity : so + nextDoor(box, id, ask.ownerAt, beat - so);
        };
        // Still turning: the place it has will do while it is no worse than it was,
        // unless it was under another name all along.
        if (was?.found && (was.across || was.cost < HIDDEN) && !other && !ask.instant && !ask.settled && was.key !== key) {
            const box = ask.boxAt(x + was.ox * on, y + was.oy * on);
            if (box && (was.across ? acrossIt(box, id, ask.ownerAt) && ask.free(box) : costOf(box, covered(box)) <= was.cost + GOOD_ENOUGH)) {
                Object.assign(spot, { found: true, glanced: true, across: was.across, cost: was.cost, box });
            }
        }
        const tries = spot.glanced ? [] : [...TRIES];
        // In a small country the shares are too short a step to clear its one
        // circle: just below it and just above it are places too.
        const middle = marks.length && !spot.glanced ? ask.boxAt(x, y) : null;
        if (middle) {
            const step = ((middle.y1 - middle.y0) / 2 + clear + 1) / on;
            if (step > 0.72) tries.push([0, step], [0, -step]);
        }
        // Where it stands now first, so it only moves for a better place.
        if (was?.found && !spot.glanced) tries.unshift([was.ox, was.oy]);
        for (const [ox, oy] of tries) {
            const box = ask.boxAt(x + ox * on, y + oy * on);
            if (!box) return null;
            // A covered circle costs more than leaning on a neighbour does.
            const circles = covered(box);
            if (circles * 3 >= best) continue;
            const cost = costOf(box, circles, best);
            if (cost >= best) continue;
            best = cost;
            spot.found = true; spot.cost = cost; spot.ox = ox; spot.oy = oy; spot.box = box;
            if (!cost) break;
        }
        // Smaller than its name, or thin at the planet's edge: across its middle.
        if (!spot.found) {
            for (const [ox, oy] of TRIES) {
                if (Math.hypot(ox, oy) > 0.45) continue;
                const box = ask.boxAt(x + ox * on, y + oy * on);
                if (!box || !acrossIt(box, id, ask.ownerAt)) continue;
                if (!ask.free(box)) { spot.blocked = true; continue; }
                spot.blocked = false;
                spot.found = true; spot.across = true; spot.ox = ox; spot.oy = oy; spot.box = box;
                break;
            }
        }
        if (!was?.found || ask.instant) { spot.atX = spot.ox; spot.atY = spot.oy; }
        spots.set(id, spot);
    }
    if (spot.dead) return later ? { x, y, moving: false, waiting: true, nowhere: true, fits: () => false, tried: () => { } } : null;
    const now = spot;
    if (ask.instant) { now.atX = now.ox; now.atY = now.oy; }
    now.atX += (now.ox - now.atX) * SLIDE; now.atY += (now.oy - now.atY) * SLIDE;
    const moving = Math.hypot(now.ox - now.atX, now.oy - now.atY) * on > 0.5;
    if (!moving) { now.atX = now.ox; now.atY = now.oy; }
    let fitted = false;
    return {
        x: x + now.atX * on, y: y + now.atY * on, moving, waiting: later || now.glanced, nowhere: false,
        fits: box => {
            // The place just looked at, or one on the way to it, is known good. On
            // the way it may cross a corner of the neighbour for a few frames: a
            // name that glides there reads better than one that blinks out and back.
            const same = now.found && now.box && Math.abs((box.x1 - box.x0) - (now.box.x1 - now.box.x0)) < 24
                && Math.abs((box.y1 - box.y0) - (now.box.y1 - now.box.y0)) < 4
                && Math.abs((box.y0 + box.y1) / 2 - (y + now.atY * on)) < 4;
            const ok = !!same || (now.across ? acrossIt(box, id, ask.ownerAt) : nextDoor(box, id, ask.ownerAt) < Infinity);
            fitted ||= ok;
            return ok;
        },
        tried: placed => { if (!placed && !fitted && !now.found && !now.blocked) now.dead = true; },
    };
}
