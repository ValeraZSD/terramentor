/**
 * How a field fills: by the line's own way through it. It begins as the line
 * comes in and is full as the line goes out, so the light never lags behind and
 * never runs ahead. `GLOBE_F` does the same sum for every pixel.
 */
import { pointAt, type Route } from './route';
import { add, clamp, cross, dot, length, mix, unit, type Vec3 } from './sphere';
import type { Country, Field, Line } from './types';

/** Points of the line that a field is filled along; `GLOBE_F` reads as many. */
export const FILL_POINTS = 8;
/** How far the light trails at the sides of the line, against its way along it. */
const TRAIL = 0.45;
/** How soft the front is, against the whole way. */
export const FRONT = 0.3;

export interface Lighting {
    /** Arc length at which the line comes into the field, and at which it has left. */
    from: number;
    to: number;
    /** The line runs through the field itself, not only past it. */
    crossed: boolean;
    /** The line through the field. */
    path: Vec3[];
    /** Squared, how near two points of `path` count as the same distance away. */
    blur: number;
    /** One over the field's reach, times how much the sides trail. */
    trail: number;
    /** The earliest and the latest land in it: how early, and how much later. */
    first: number;
    spread: number;
}

/** Where a place lies along the line through its field, before `first` and `spread` make it 0 to 1. */
function along(l: Pick<Lighting, 'path' | 'blur' | 'trail'>, p: Vec3): number {
    let whole = 0;
    let way = 0;
    let near = 9;
    l.path.forEach((q, i) => {
        const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
        const w = (l.blur / (d + l.blur)) ** 3;
        whole += w;
        way += w * i;
        near = Math.min(near, d);
    });
    return way / whole / (l.path.length - 1) + Math.sqrt(near) * l.trail;
}

/** How full the land at `p` is, 0 to 1, when the line has come to `head`. */
export function filledAt(l: Lighting, p: Vec3, head: number): number {
    const x = clamp((head - l.from) / (l.to - l.from), 0, 1);
    if (x === 0 || x === 1) return x;
    const late = clamp((along(l, p) - l.first) / l.spread, 0, 1);
    const u = clamp((x * (1 + FRONT) - late) / FRONT, 0, 1);
    return u * u * (3 - 2 * u);
}

/** Is `p` inside these outlines? Counted round `p`, so any outline on the sphere will do. */
function within(loops: Line[], p: Vec3): boolean {
    const e = unit(cross(p, Math.abs(p[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
    const f = cross(p, e);
    let odd = false;
    for (const l of loops) {
        for (let i = 0; i < l.length; i += 3) {
            // An outline need not come back to its first point: its last edge does.
            const j = (i + 3) % l.length;
            const a: Vec3 = [l[i], l[i + 1], l[i + 2]];
            const b: Vec3 = [l[j], l[j + 1], l[j + 2]];
            const [ay, by] = [dot(a, f), dot(b, f)];
            if (ay > 0 === by > 0) continue;
            const k = ay / (ay - by);
            const at = add(a, add(b, a, -1), k);
            if (dot(at, e) > 0 && dot(at, p) > 0) odd = !odd;
        }
    }
    return odd;
}

/** One field as the line meets it. */
export interface Ground { loops: Line[]; inside: (p: Vec3) => boolean; reach: number; at: Vec3 }

export function groundOf(country: Country, field: Field): Ground {
    // A field that is the whole country has the country's own outline.
    const loops = country.fields.length < 2 ? country.loops : field.loops;
    let reach = 0.02;
    for (const l of loops) {
        for (let i = 0; i < l.length; i += 3) reach = Math.max(reach, Math.hypot(l[i] - field.at[0], l[i + 1] - field.at[1], l[i + 2] - field.at[2]));
    }
    const near = 1 - (reach * 1.05) ** 2 / 2;
    return { loops, reach, at: field.at, inside: p => dot(p, field.at) > near && within(loops, p) };
}

/** The stretch of the line round `at` that lies in the field, or null when `at` does not. */
export function crossing(route: Route, ground: Ground, at: number): [number, number] | null {
    const whole = route.stops[route.stops.length - 1];
    const step = 0.004;
    if (!ground.inside(pointAt(route, at))) return null;
    const walk = (way: 1 | -1) => {
        let s = at;
        for (;;) {
            const next = clamp(s + way * step, 0, whole);
            if (next === s) return s;
            if (!ground.inside(pointAt(route, next))) {
                let [a, b] = [s, next];
                for (let k = 0; k < 6; k++) { const m = (a + b) / 2; if (ground.inside(pointAt(route, m))) a = m; else b = m; }
                return a;
            }
            s = next;
        }
    };
    return [walk(-1), walk(1)];
}

/** The filling of one field while the line goes from `from` to `to`; it spreads from the stretch `way` that lies in it. */
export function lightingOf(route: Route, ground: Ground, { from, to, way, crossed }: { from: number; to: number; way: [number, number]; crossed: boolean }): Lighting {
    const path = Array.from({ length: FILL_POINTS }, (_, i) => pointAt(route, mix(way[0], way[1], i / (FILL_POINTS - 1))));
    const apart = Math.max(ground.reach * 0.12, (way[1] - way[0]) / (FILL_POINTS - 1));
    const l = { path, blur: (0.8 * apart) ** 2, trail: TRAIL / ground.reach };
    let first = 9;
    let last = -9;
    const see = (p: Vec3) => { const v = along(l, p); first = Math.min(first, v); last = Math.max(last, v); };
    for (const loop of ground.loops) {
        for (let i = 0; i < loop.length; i += 3) {
            const edge: Vec3 = [loop[i], loop[i + 1], loop[i + 2]];
            for (const k of [0.25, 0.5, 0.75, 1]) see(unit(add(ground.at, add(edge, ground.at, -1), k)));
        }
    }
    path.forEach(p => { if (length(add(p, ground.at, -1)) <= ground.reach) see(p); });
    return { ...l, from, to, crossed, first, spread: Math.max(1e-3, last - first) };
}
