/**
 * When everything happens. The film is as long for six topics as for six hundred.
 *
 * Plain data, so a worker can work it out and hand it over: choosing the calmest
 * line through a long course is a second or two of arithmetic.
 */
import { angle, clamp, dot, mix, slerp, sum, type Vec3 } from './sphere';
import { calmest, layRoute, pointAt, type Route, type Stop } from './route';
import type { Field, Scene, Step } from './types';

/** When and from where one field lights. */
export interface Lighting {
    t: number;
    from: Vec3;
    /** The line passes by rather than coming in: the whole field fades up together. */
    soft: boolean;
}

export interface Plan {
    /** A short film: another course finished beside it, or finished before. */
    brief: boolean;
    /** The line visits every topic by itself. */
    each: boolean;
    /** Few enough topics for each to be named. */
    few: boolean;
    /** A topic-by-topic line whose long jumps fade at the end. */
    jumpy: boolean;
    own: boolean;
    others: boolean;
    /** The steps that have a place, in finishing order, and those places. */
    steps: Step[];
    places: Vec3[];
    stops: Stop[];
    route: Route;
    /** When the line reaches each stop, and its speed there. */
    arrive: number[];
    speed: number[];
    /** When each step's field counts as lit. */
    beat: number[];
    lighting: Map<number, Lighting>;
    skipped: Set<number>;
    /** The count as it grows: at this second, this many more. */
    tally: [number, number][];
    whole: number;
    /** Half the line's width, in globe radii. */
    lineWidth: number;
    /** Seconds: the line starts, the line is home, the camera pulls back and for how long, the end. */
    start: number;
    end: number;
    pull: number;
    move: number;
    secs: number;
    /** How long after `end` the words in the sky stay. */
    linger: number;
}

/** From the last stop to the finished picture. */
const TALE = 2.93;
const TALE_BRIEF = 2.2;
/** How long the line is under way, by its number of stops. */
const JOURNEY = [0, 1.1, 2, 2.7, 3.5, 4.3, 5, 5.6, 6.1, 6.5, 6.9];
const LONGEST = 7.3;
const JOURNEY_BRIEF = 2.6;

/** How far along the line is after `t` seconds: a monotone cubic, so its speed has no corners. */
export function travelled(plan: Pick<Plan, 'route' | 'arrive' | 'speed' | 'start' | 'end'>, t: number): number {
    const { route: { stops }, arrive, speed, start, end } = plan;
    const n = stops.length;
    if (n < 2 || t <= start) return 0;
    if (t >= end) return stops[n - 1];
    let i = 0;
    while (i < n - 2 && arrive[i + 1] < t) i++;
    const h = arrive[i + 1] - arrive[i];
    const u = (t - arrive[i]) / h;
    const a = u * u;
    const b = a * u;
    return (2 * b - 3 * a + 1) * stops[i] + (b - 2 * a + u) * h * speed[i]
        + (3 * a - 2 * b) * stops[i + 1] + (b - a) * h * speed[i + 1];
}

/** Seconds for each leg, by its length; the last one slower. */
function legTimes(stops: Vec3[], journey: number, few: boolean, brief: boolean): number[] {
    const n = stops.length;
    const raw = stops.slice(1).map((p, i) => {
        const w = angle(stops[i], p);
        const last = i === n - 2 && n > 2 ? (few ? 1.2 : 1.5) : 1;
        return (few ? 0.7 + 0.22 * Math.sqrt(w) : 0.045 + 0.42 * w) * last;
    });
    const scaleTo = journey / (sum(raw) || 1);
    const legs = raw.map(v => v * scaleTo);
    const LAST = 0.6;
    if (n > 3 && !few && !brief && legs[n - 2] < LAST) {
        const rest = (journey - LAST) / (journey - legs[n - 2]);
        return legs.map((v, i) => (i === n - 2 ? LAST : v * rest));
    }
    return legs;
}

/** How far a topic's place is from the nearest edge of its field. */
function inner(field: Field | undefined, at: Vec3): number {
    let least = 0.3;
    for (const l of field?.loops ?? []) {
        for (let i = 0; i < l.length; i += 3) least = Math.min(least, Math.hypot(l[i] - at[0], l[i + 1] - at[1], l[i + 2] - at[2]));
    }
    return least;
}

interface Lit { k: number; t: number; from: Vec3; d: number; t0: number; c0: number; c: number }

const meanOf = (s: Stop) => sum(s.of) / s.of.length;

export function planned({ world, walk }: Scene, brief: boolean): Plan {
    const steps = walk.steps.filter(s => s.at);
    const places = steps.map(s => s.at!);
    const count = places.length;
    if (!count) throw new Error('nothing of this course has a place');

    const stops = calmest(places, steps.map(s => s.sectionId ?? s.section));
    const at = stops.map(s => s.p);
    const n = stops.length;
    const each = n === count;
    const few = each && n < 11 && !brief;

    // A crossing is quiet where it runs over ground the course has nothing on.
    const spacing = each ? 0 : places
        .map((p, i) => places.reduce((m, q, j) => (j === i ? m : Math.min(m, angle(p, q))), 9))
        .sort((a, b) => a - b)[count >> 1] * 1.3;
    const away = (a: Vec3, b: Vec3) => {
        if (world.own) return 0;
        if (each) return 1;
        let bare = 0;
        for (let i = 1; i < 12; i++) {
            const g = slerp(a, b, i / 12);
            if (!places.some(p => angle(p, g) < spacing)) bare++;
        }
        return clamp((bare / 11 - 0.3) / 0.2, 0, 1);
    };
    const route = layRoute(at, away, !each);

    const start = n < 2 ? 1.75 : 0.9;
    const journey = brief ? JOURNEY_BRIEF : JOURNEY[n] ?? LONGEST;
    const legs = legTimes(at, journey, few, brief);
    const arrive = [start];
    legs.forEach((v, i) => arrive.push(arrive[i] + v));
    const end = n < 2 ? start + journey : arrive[n - 1];
    const pace = legs.map((v, i) => (route.stops[i + 1] - route.stops[i]) / v);
    const speed = arrive.map((_, i) => (i === 0 || i === n - 1 ? 0
        : (few ? 0.7 : 2) * pace[i - 1] * pace[i] / (pace[i - 1] + pace[i] + 1e-9)));
    const clock = { route, arrive, speed, start, end };

    // Every field lights from the line: from the point where the line comes in, or,
    // where it passes by, from the point nearest to it. Never before the line is there.
    const fieldOf = new Map(world.countries.flatMap(c => c.fields.map(f => [f.topic, f] as const)));
    const room = steps.map((s, k) => inner(fieldOf.get(s.id), places[k]));
    const when = (s: number) => {
        let i = 0;
        while (i < n - 2 && route.stops[i + 1] < s) i++;
        let a = arrive[i];
        let b = arrive[i + 1] ?? a;
        for (let k = 0; k < 18; k++) { const m = (a + b) / 2; if (travelled(clock, m) < s) a = m; else b = m; }
        return (a + b) / 2;
    };
    const main = new Map<number, number>();
    stops.forEach((s, i) => main.set(s.of.reduce((a, q) => (dot(places[q], s.p) > dot(places[a], s.p) ? q : a), s.of[0]), i));

    const lit: Lit[] = [];
    const light = (k: number, t: number, from: Vec3, d: number) => lit.push({ k, t, from, d, t0: t, c0: 0, c: 0 });
    if (n < 2) places.forEach((p, k) => light(k, start, at[0], angle(p, at[0])));
    else {
        const samples: { t: number; g: Vec3; through: number }[] = [];
        for (let t = start; t <= end + 1e-6; t += 1 / 30) {
            const u = Math.min(t, end);
            let i = 0;
            while (i < n - 2 && arrive[i + 1] < u) i++;
            samples.push({
                t: u,
                g: pointAt(route, travelled(clock, u)),
                through: mix(meanOf(stops[i]) / count, meanOf(stops[i + 1]) / count, clamp((u - arrive[i]) / (arrive[i + 1] - arrive[i]), 0, 1)),
            });
        }
        places.forEach((p, k) => {
            const i = main.get(k);
            if (i !== undefined) {
                if (!i) { light(k, start, at[0], 0); return; }
                const s = Math.max(route.stops[i] - Math.min(room[k] * 0.92, (route.stops[i] - route.stops[i - 1]) * 0.5), 0);
                light(k, when(s), pointAt(route, s), room[k] * 0.5);
                return;
            }
            let best = samples[0];
            let least = 1e9;
            for (const q of samples) {
                const c = angle(q.g, p) + 0.16 * Math.abs(q.through - k / count);
                if (c < least) { least = c; best = q; }
            }
            light(k, best.t, best.g, angle(best.g, p));
        });
    }

    // The count never jumps: when the line passes many fields at once they follow each other.
    const gap = journey / count / 2.4;
    const spreading = brief ? 1.4 : 0.62;
    for (const v of lit) v.c0 = v.c = v.t + v.d / spreading;
    lit.sort((a, b) => a.c - b.c);
    let last = -1;
    for (const v of lit) {
        const c = each ? v.c : Math.max(v.c, last + gap);
        v.t += c - v.c;
        v.c = last = c;
    }
    const late = lit[lit.length - 1].c - (end + 0.1);
    if (late > 0 && !each) {
        for (const v of lit) {
            const q = late * ((v.c - start) / (end + 0.1 - start + late)) ** 2;
            v.t = Math.max(v.t0, v.t - q);
            v.c = Math.max(Math.min(v.c0, end + 0.1), v.c - q, v.t0);
        }
    }
    const lighting = new Map<number, Lighting>();
    const beat: number[] = Array(count);
    for (const v of lit) {
        const soft = n > 1 && !main.has(v.k) && v.d > room[v.k];
        lighting.set(steps[v.k].id, { t: soft ? Math.max(start, v.c - 0.16) : v.t, from: v.from, soft });
        beat[v.k] = few && n > 1 ? v.t + 0.09 + Math.min(0.55, room[v.k] * 0.8) : v.c;
    }

    const jumpy = each && !few && !world.own && n > 11;
    if (jumpy) {
        const countryOf = new Map(world.countries.flatMap((c, i) => c.fields.map(f => [f.topic, i] as const)));
        let i = 0;
        for (const p of route.points) {
            while (i < n - 2 && p.s > route.stops[i + 1] + 1e-9) i++;
            const w = angle(at[i], at[i + 1]);
            const home = countryOf.get(steps[i].id) === countryOf.get(steps[i + 1].id);
            const nearStop = Math.min(p.s - route.stops[i], route.stops[i + 1] - p.s);
            p.jump = (home ? clamp((w - 0.34) / 0.06, 0, 1) : clamp((w - 0.19) / 0.05, 0, 1)) * clamp(nearStop / 0.07, 0, 1);
        }
    }

    // A topic the map has no place for is counted with the one finished before it.
    const tally = beat.map((t): [number, number] => [t, 0]);
    let k = 0;
    for (const s of walk.steps) { if (s.at && s !== steps[0]) k++; tally[k][1] += s.counts; }
    tally.sort((a, b) => a[0] - b[0]);
    return {
        brief, each, few, jumpy, own: world.own, others: world.others,
        steps, places, stops, route, arrive, speed, beat, lighting,
        skipped: new Set(walk.skipped),
        tally, whole: sum(tally.map(v => v[1])),
        lineWidth: 0.0062 * clamp((60 / n) ** 0.4, 0.5, 1),
        start, end,
        pull: end + (brief ? 0.1 : 0.62),
        move: brief ? 1.52 : 2,
        secs: end + (brief ? TALE_BRIEF : TALE),
        linger: brief ? 0.85 : 1.2,
    };
}
