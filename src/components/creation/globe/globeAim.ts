/**
 * What the planet turns to while a course is written.
 *
 * Every topic written so far, for as long as they fit in one look with the topic in work among
 * them; after that the topic in work and as many of the others, the nearest first, as do fit.
 * A few that lie far from all the rest are left out: kept in view, they would push the course to
 * the edge. A look is kept for as long as it holds what has to be in it: a planet that turned at
 * every topic would never stand still.
 */
import { angleBetween, cross3, dot3, unit3, type Vec3 } from '../../atlas/globeProjection';
import type { SceneMemory } from '../sceneState';
import type { Place } from './globeLights';

/** The closest the planet comes, while the course is written and once it is over. */
const CLOSEST = 1.6, CLOSEST_END = 1.35;
/** The furthest it goes back for more of the course: about 70% of the closest. Beyond that a light is a speck. */
const FURTHEST = 1.14;
/** A look is framed with its places inside this much of the room there is… */
const FRAMED = 0.78;
/** …or this much, when that brings most of them nearer the middle… */
const SIDE = 0.92;
/** …and kept until one of them is outside this much of it, */
const HELD = 0.96;
/** …or, once they no longer all fit, the topic in work outside this much. */
const HELD_MAIN = 0.8;
/** Then it is brought this far in. */
const INNER = 0.65;
/** One of the first few topics can be a stray, and later one of so many: it lies this many times further from the middle of them than half do… */
const STRAY_FROM = 4, STRAY_OF = 10, STRAY = 2.5;
/** …and at least this far (radians). */
const STRAY_LEAST = 0.6;
/** A look that still holds is left for one that brings the course this much of the room nearer the middle. */
const BETTER = 0.35;
/** Nearer the rim than this (the cosine of the angle from the middle) a place is seen from the side. */
const RIM = 0.36;
/** The least room a side is taken to have: a window can be too low to leave any. */
const LEAST = 0.05;

export interface Aim {
    /** What the look was last thought over for: again only when this changes. */
    key: string;
    /** The topic in work first, then what is written, the nearest to it first. */
    places: Vec3[];
    /** The place that must be in view; none once the run is over. */
    main: Vec3 | null;
}

/** The room the lights have, in the planet's radius at zoom 1, from its middle. */
export interface Room { left: number; right: number; up: number; down: number }

export interface Look {
    middle: Vec3;
    k: number;
    /** Taken for a topic in work. One over the whole course, before the first or at the end, is not kept for one. */
    near: boolean;
}

export function aimAt(m: SceneMemory, places: Map<string, Place>): Aim | null {
    const of = (id: string) => places.get(id)?.u;
    const topics = m.tree.flatMap(p => p.sections.flatMap(s => s.topics));
    const all = () => [...m.tree.flatMap(p => [p.id, ...p.sections.map(s => s.id)]), ...topics.map(t => t.id)].map(of).filter((u): u is Vec3 => !!u);
    if (m.end !== null) {
        const every = all();
        return every.length ? { key: `${m.end}|${every.length}`, places: every, main: null } : null;
    }
    const written = topics.filter(t => t.doneAt !== null && of(t.id)).sort((a, b) => b.doneAt! - a.doneAt! || b.n - a.n);
    // The topic in work may have no place yet: the last one written stands for it.
    const lead = m.active && of(m.active.id) ? m.active : written[0];
    if (!lead) {
        const every = all();
        return every.length ? { key: `|${every.length}`, places: every, main: null } : null;
    }
    const main = of(lead.id)!;
    const rest = written.filter(t => t.id !== lead.id).map(t => of(t.id)!)
        .map(u => ({ u, far: angleBetween(main, u) })).sort((a, b) => a.far - b.far).map(x => x.u);
    return { key: `${lead.id}|${rest.length}`, places: [main, ...rest], main };
}

/** How much of the room the place furthest out takes, seen from over `middle` at zoom 1. Far too much round the back. */
function taken(places: Vec3[], middle: Vec3, room: Room): { most: number; at: Vec3 } {
    // The planet keeps north up, as `rotate` draws it.
    const across = cross3(middle, [0, 0, 1]);
    const east = Math.hypot(...across) > 1e-6 ? unit3(across) : [1, 0, 0] as Vec3;
    const north = cross3(east, middle);
    const share = (v: number, more: number, less: number) => Math.abs(v) / Math.max(LEAST, v > 0 ? more : less);
    let most = 0, at = places[0];
    for (const u of places) {
        const x = dot3(u, east), y = dot3(u, north);
        const t = dot3(u, middle) < RIM ? 10 + angleBetween(u, middle)
            : Math.max(share(x, room.right, room.left), share(y, room.up, room.down));
        if (t > most) { most = t; at = u; }
    }
    return { most, at };
}

const mean = (places: Vec3[]) => unit3(places.reduce<Vec3>((a, u) => [a[0] + u[0], a[1] + u[1], a[2] + u[2]], [0, 0, 1e-9]));
const between = (a: Vec3, b: Vec3, s: number) => unit3([a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s]);

/** The look that holds them all with the least room taken: it steps towards the one furthest out, ever less. */
function around(places: Vec3[], room: Room): { middle: Vec3; most: number } {
    let middle = mean(places);
    let best = { middle, most: Infinity };
    for (let i = 0; i < 40; i++) {
        const { most, at } = taken(places, middle, room);
        if (most < best.most) best = { middle, most };
        middle = between(middle, at, 1 / (i + 2));
    }
    return best;
}

/** The places without the few that lie far from all the others. The topic in work is never one of those. */
function course(places: Vec3[], main: Vec3 | null): Vec3[] {
    if (places.length < STRAY_FROM) return places;
    const most = Math.max(1, Math.floor(places.length / STRAY_OF));
    const heart = mean(places), far = places.map(u => ({ u, d: angleBetween(u, heart) })).sort((a, b) => b.d - a.d);
    const least = Math.max(STRAY_LEAST, STRAY * far[far.length >> 1].d);
    const strays = new Set(far.slice(0, most).filter(p => p.d > least && p.u !== main).map(p => p.u));
    return strays.size ? places.filter(u => !strays.has(u)) : places;
}

/** Where to look from, or null when `now` still holds what has to be in view. */
export function lookFor({ places: every, main }: Aim, room: Room, now: Look | null): Look | null {
    if (!every.length) return null;
    const places = course(every, main);
    const closest = main ? CLOSEST : CLOSEST_END, furthest = main ? FURTHEST : 1;
    const fits = (most: number) => most * furthest <= HELD;
    let view = around(places, room);
    const whole = !main || fits(view.most);
    const holds = main && now?.near && taken(whole ? places : [main], now.middle, room).most * now.k <= (whole ? HELD : HELD_MAIN);
    if (holds && !whole) return null;
    // Framed with room to spare, so the next topics find their place in the same look.
    if (whole) {
        const k = Math.min(closest, Math.max(furthest, view.most > 0 ? FRAMED / view.most : closest));
        // One topic can lie far from all the others: they come to the middle, and it stays in view at the side.
        const heart = mean(places);
        let s = 1;
        while (s > 0 && taken(places, between(view.middle, heart, s), room).most * k > SIDE) s = s > 0.05 ? s - 0.05 : 0;
        const next = { middle: between(view.middle, heart, s), near: !!main, k };
        const off = (look: Look) => taken([heart], look.middle, room).most * look.k;
        return holds && off(now) - off(next) < BETTER ? null : next;
    }
    // They no longer fit: as many of the nearest as do.
    let n = 1, over = places.length;
    view = { middle: main, most: 0 };
    while (over - n > 1) {
        const half = (n + over) >> 1, tried = around(places.slice(0, half), room);
        if (fits(tried.most)) { n = half; view = tried; } else over = half;
    }
    // The topic in work well inside, not on the edge of them: the next one would turn the planet again.
    let middle = view.middle;
    for (let i = 0; i < 24 && taken([main], middle, room).most * furthest > INNER; i++) {
        middle = between(middle, main, 0.1);
    }
    return { middle, k: furthest, near: true };
}
