/**
 * The library's map, made to serve one course: section headings give their land
 * to the topic beside them, and a lens turns the course's side to the reader.
 */
import { angle, clamp, dot, scale, add, sum, turn, unit, type Vec3 } from './sphere';
import type { Country, Field, Line, Scene, World } from './types';

const pointKey = (line: Line, i: number) => `${line[i]},${line[i + 1]},${line[i + 2]}`;
const edgeKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
type Edge = [string, string];

function edgesOf(field: Field): Edge[] {
    const out: Edge[] = [];
    for (const loop of field.loops) {
        for (let i = 0; i < loop.length; i += 3) {
            const a = pointKey(loop, i);
            const b = pointKey(loop, (i + 3) % loop.length);
            if (a !== b) out.push([a, b]);
        }
    }
    return out;
}

/** Loose edges back into closed outlines. */
function chain(edges: Edge[]): Line[] {
    const next = new Map<string, string[]>();
    for (const [a, b] of edges) {
        const from = next.get(a);
        if (from) from.push(b); else next.set(a, [b]);
    }
    const out: Line[] = [];
    for (const [start, onward] of next) {
        while (onward.length) {
            const keys = [start];
            let at = onward.pop()!;
            while (at !== start) {
                keys.push(at);
                const more = next.get(at);
                if (!more?.length) break;
                at = more.pop()!;
            }
            keys.push(start);
            out.push(keys.flatMap(k => k.split(',').map(Number)));
        }
    }
    return out;
}

/** The parts of a line that are not in `gone`. */
function without(line: Line, gone: Set<string>): Line[] {
    const out: Line[] = [];
    let run = line.slice(0, 3);
    for (let i = 0; i + 5 < line.length; i += 3) {
        const next = line.slice(i + 3, i + 6);
        if (!gone.has(edgeKey(pointKey(line, i), pointKey(line, i + 3)))) { run.push(...next); continue; }
        if (run.length > 3) out.push(run);
        run = next;
    }
    if (run.length > 3) out.push(run);
    return out;
}

function joinIn(country: Country, headings: Set<number>, sectionOf: Map<number, number | null>): Country {
    if (!country.fields.some(f => headings.has(f.topic))) return country;
    let fields = country.fields.map(f => ({ ...f }));
    const gone = new Set<string>();
    // Twice: a heading beside nothing but another heading finds a topic the second time.
    for (let round = 0; round < 2; round++) {
        for (const heading of fields.filter(f => headings.has(f.topic))) {
            const edges = edgesOf(heading);
            const mine = new Set(edges.map(e => edgeKey(...e)));
            let best: Field | null = null;
            let most = 0;
            for (const field of fields) {
                if (!sectionOf.has(field.topic)) continue;
                const shared = edgesOf(field).filter(e => mine.has(edgeKey(...e))).length;
                const score = shared && shared + (sectionOf.get(field.topic) === heading.topic ? 1000 : 0);
                if (score > most) { most = score; best = field; }
            }
            if (!best) continue;
            const theirs = edgesOf(best);
            const both = new Set(theirs.map(e => edgeKey(...e)).filter(key => mine.has(key)));
            both.forEach(key => gone.add(key));
            best.ats = [...(best.ats ?? [best.at]), ...(heading.ats ?? [heading.at])];
            best.loops = chain([...theirs, ...edges].filter(e => !both.has(edgeKey(...e))));
            fields = fields.filter(f => f !== heading);
        }
    }
    return { ...country, fields, fieldBorders: country.fieldBorders.flatMap(line => without(line, gone)) };
}

/**
 * A section heading has a field on the map, but it is not a topic. Its field joins
 * the topic next to it (one of its own section when there is one), so the lit
 * fields are exactly the topics. One with no topic of the course beside it stays.
 */
export function joinHeadings({ world, walk }: Scene): World {
    if (!walk.headings.length) return world;
    const headings = new Set(walk.headings);
    const sectionOf = new Map(walk.steps.map(s => [s.id, s.sectionId]));
    return { ...world, countries: world.countries.map(c => joinIn(c, headings, sectionOf)) };
}

/** What a lens over a course does to the map, and how well the course is seen through it. */
export interface Lens {
    /** How much the course's side grows; 1 leaves the map as it is. */
    power: number;
    move: (p: Vec3) => Vec3;
    /** How much longer a short line at `p` becomes. */
    growth: (p: Vec3) => number;
    still: boolean;
}

/** The middle of the course: where most of it is near. Far places are trusted less at every step. */
function heart(places: Vec3[]): Vec3 {
    let m = unit(places.reduce<Vec3>((a, p) => add(a, p), [1e-6, 0, 0]));
    for (let step = 0; step < 12; step++) {
        m = unit(places.reduce<Vec3>((a, p) => add(a, p, 1 / (0.15 + angle(p, m))), [0, 0, 0]));
    }
    return m;
}

/** The course's far edge is brought to between these many radians from its middle. */
const NARROW = 0.85;
const WIDE = 1.2;
/** The strongest and the weakest lens. */
const MOST = 4.5;
const LEAST = 0.35;

/**
 * A Moebius map of the sphere onto itself: every country keeps its shape and its
 * neighbours, only its size changes. A course that is a small patch of a big
 * library grows until it faces the reader; one that runs round the back is drawn
 * to the front.
 */
export function lensOver(places: Vec3[]): Lens {
    const m = heart(places);
    const far = places.map(p => angle(p, m)).sort((a, b) => a - b);
    const at = (q: number) => Math.max(0.06, far[Math.min(far.length - 1, Math.floor(far.length * q))]);
    const near = at(0.93);
    const wide = at(0.92);
    const edge = near < WIDE ? near : wide > WIDE ? wide : WIDE;
    const to = edge < NARROW ? NARROW : edge > WIDE ? 1 : edge;
    const k = clamp(Math.tan(to / 2) / Math.tan(Math.min(3, edge) / 2), LEAST, MOST);

    // A course near a pole would make an upright camera whirl round it: the whole
    // map tilts until the course lies near the equator.
    const latitude = Math.asin(clamp(m[1], -1, 1));
    const tilt = Math.abs(latitude) > 0.6 ? latitude - Math.sign(latitude) * 0.3 : 0;
    const flat = Math.hypot(m[0], m[2]) || 1;
    const axis: Vec3 = [m[2] / flat, 0, -m[0] / flat];

    const growth = (p: Vec3) => { const c = dot(p, m); return 2 * k / ((1 + c) + k * k * (1 - c)); };
    const move = (p: Vec3): Vec3 => {
        const c = dot(p, m);
        const d = (1 + c) + k * k * (1 - c);
        const along = ((1 + c) - k * k * (1 - c)) / d;
        const grown = add(scale(add(p, m, -c), 2 * k / d), m, along);
        return tilt ? turn(grown, axis, tilt) : grown;
    };
    return { power: k, move, growth, still: Math.abs(k - 1) < 0.02 && !tilt };
}

/** The share of the globe's face this course's land covers, seen through the lens. */
export function faceShare(lens: Lens, land: { cap: number; fields: number; mine: Vec3[] }[]): number {
    const near1 = Math.abs(lens.power - 1) < 1e-9;
    const area = sum(land.map(c => sum(c.mine.map(p =>
        (c.cap * 1.12) ** 2 * Math.PI / c.fields * (near1 ? 1 : lens.growth(p) ** 2)))));
    return area / (2 * Math.PI);
}

/**
 * Whether the map cannot show a course well, so that it gets a planet of its own:
 * too few topics with a place, too little land for its topics, or land all round.
 */
export function needsOwnPlanet(places: Vec3[], share: number, power: number): boolean {
    if (places.length < 4 || share < 0.015 || (places.length > 40 && share < 0.06) || power <= 0.36) return true;
    const facing = unit(places.reduce<Vec3>((a, p) => add(a, p), [0, 0, 0]));
    return places.filter(p => dot(p, facing) > 0.15).length / places.length < 0.85;
}

/** The scene seen through the lens. */
export function through(lens: Lens, { world, walk }: Scene): Scene {
    if (lens.still) return { world, walk };
    const { move } = lens;
    const line = (l: Line): Line => {
        const out: Line = new Array(l.length);
        for (let i = 0; i < l.length; i += 3) [out[i], out[i + 1], out[i + 2]] = move([l[i], l[i + 1], l[i + 2]]);
        return out;
    };
    return {
        walk: { ...walk, steps: walk.steps.map(s => (s.at ? { ...s, at: move(s.at) } : s)) },
        world: {
            ...world,
            borders: world.borders.map(line),
            coasts: world.coasts.map(line),
            countries: world.countries.map(c => ({
                ...c,
                u: move(c.u),
                cap: Math.min(1.3, c.cap * lens.growth(c.u)),
                loops: c.loops.map(line),
                fieldBorders: c.fieldBorders.map(line),
                fields: c.fields.map(f => ({ ...f, at: move(f.at), ats: f.ats?.map(move), loops: f.loops.map(line) })),
            })),
        },
    };
}
