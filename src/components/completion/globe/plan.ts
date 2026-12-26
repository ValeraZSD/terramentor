/**
 * When everything happens. The film is as long for six topics as for six hundred.
 *
 * Plain data, so a worker can work it out and hand it over: choosing the calmest
 * line through a long course is a second or two of arithmetic.
 */
import { angle, clamp, dot, mix, slerp, sum, type Vec3 } from './sphere';
import { crossing, groundOf, lightingOf, type Ground, type Lighting } from './fill';
import { PACE_RATE, paced, type Pace } from './pace';
import { arrowsOn, calmest, layRoute, pointAt, type Arrow, type Route, type Stop } from './route';
import type { Scene, Step } from './types';

export type { Lighting };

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
    /** Which way the long jumps go, shown once the walk is over. */
    arrows: Arrow[];
    /** When the line reaches each stop. */
    arrive: number[];
    /** The arc length the line has reached, at every 1/120 s from `start`. */
    pace: number[];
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
const FEW: Pace = { field: 0.5, leg: 0.6, radian: 0.36, calm: 0.26, most: 8.5 };
const MANY: Pace = { field: 0.24, leg: 0.24, radian: 0.4, calm: 0.24, most: 9.6 };
/** Seconds, at the least, to fill a field the line runs through, and one it goes by. */
const LEAST = 0.13;
const LEAST_BY = 0.34;
/** The shortest a number of the count is up, in seconds. */
const COUNT_LEAST = 0.14;
const JOURNEY_BRIEF = 2.6;
const JOURNEY_ONE = 1.1;

/** How far along the line is after `t` seconds. */
export function travelled({ pace, start }: Pick<Plan, 'pace' | 'start'>, t: number): number {
    const x = clamp((t - start) * PACE_RATE, 0, pace.length - 1);
    const i = Math.min(Math.floor(x), pace.length - 2);
    return i < 0 ? 0 : mix(pace[i], pace[i + 1], x - i);
}

/** How far the filling is: the line's own way, or, where there is only one place to be, the time. */
export function filling({ start, end, pace }: Pick<Plan, 'pace' | 'start' | 'end'>, t: number): number {
    return pace.length < 2 ? clamp((t - start) / (end - start), 0, 1) : travelled({ pace, start }, t);
}

const meanOf = (s: Stop) => sum(s.of) / s.of.length;

export function planned({ world, walk }: Scene, brief: boolean): Plan {
    const steps = walk.steps.filter(s => s.at);
    const places = steps.map(s => s.at!);
    const count = places.length;
    if (!count) throw new Error('nothing of this course has a place');

    const stops = calmest(places, steps.map(s => s.sectionId ?? s.section));
    const at = stops.map(s => s.p);
    const n = stops.length;
    // A line may stop once at every topic and still not take them in the order they were finished.
    const each = n === count && stops.every((s, i) => s.of[0] === i);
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

    const whole = route.stops[n - 1];
    // One topic, or all of them in one spot: there is no way to go.
    const still = whole < 1e-3;
    const start = still ? 1.75 : 0.9;
    const groundFor = new Map(world.countries.flatMap(c => c.fields.map(f => [f.topic, groundOf(c, f)] as const)));
    const grounds = steps.map((s, k): Ground => groundFor.get(s.id) ?? { loops: [], inside: () => false, reach: 0.1, at: places[k] });

    // Every field fills while the line is in it. One the line only passes fills while it goes by.
    const main = new Map<number, number>();
    stops.forEach((s, i) => main.set(s.of.reduce((a, q) => (dot(places[q], s.p) > dot(places[a], s.p) ? q : a), s.of[0]), i));
    const windows: { from: number; to: number; way: [number, number]; crossed: boolean }[] = [];
    if (still) places.forEach(() => windows.push({ from: 0, to: 1, way: [0, 0], crossed: false }));
    else {
        const SAMPLES = 900;
        const samples = Array.from({ length: SAMPLES + 1 }, (_, i) => ({ s: whole * i / SAMPLES, g: pointAt(route, whole * i / SAMPLES), through: 0 }));
        let i = 0;
        for (const q of samples) {
            while (i < n - 2 && route.stops[i + 1] < q.s) i++;
            q.through = mix(meanOf(stops[i]), meanOf(stops[i + 1]), clamp((q.s - route.stops[i]) / (route.stops[i + 1] - route.stops[i] || 1), 0, 1)) / count;
        }
        places.forEach((p, k) => {
            const ground = grounds[k];
            const stop = main.get(k);
            let at = stop === undefined ? -1 : route.stops[stop];
            if (stop === undefined) {
                // Of the times the line comes by, the one nearest its turn; through the field rather than past it.
                const best = (of: typeof samples) => of.reduce((a, q) => {
                    const c = angle(q.g, p) + 0.16 * Math.abs(q.through - k / count);
                    return c < a.c ? { c, s: q.s } : a;
                }, { c: 9, s: 0 }).s;
                const inside = samples.filter(q => ground.inside(q.g));
                at = best(inside.length ? inside : samples);
            }
            const way = crossing(route, ground, at);
            if (way && way[1] - way[0] > 0.012) windows.push({ from: way[0], to: way[1], way, crossed: true });
            else {
                const half = Math.min(whole / 2, Math.max(0.05, ground.reach * 0.7));
                const past: [number, number] = [clamp(at - half, 0, whole - half), clamp(at + half, half, whole)];
                windows.push({ from: past[0], to: past[1], way: past, crossed: false });
            }
        });
    }
    const pace = still ? [0] : paced(route, each ? windows.filter(w => w.crossed).map(w => [w.from, w.to]) : [],
        { ...(few ? FEW : MANY), ...(brief && { exact: JOURNEY_BRIEF }) });
    const journey = still ? JOURNEY_ONE : (pace.length - 1) / PACE_RATE;
    const end = start + journey;
    const when = (s: number) => {
        if (still) return start + s * journey;
        let a = 0;
        let b = pace.length - 1;
        while (b - a > 1) { const m = (a + b) >> 1; if (pace[m] < s) a = m; else b = m; }
        return start + (a + clamp((s - pace[a]) / (pace[b] - pace[a] || 1), 0, 1)) / PACE_RATE;
    };
    // Full as the line goes out, so a field it only clips begins a moment before.
    if (!still) for (const w of windows) {
        w.from = Math.min(w.from, travelled({ pace, start }, when(w.to) - (w.crossed ? LEAST : LEAST_BY / 2)));
        if (!w.crossed) w.to = Math.max(w.to, travelled({ pace, start }, when(w.from) + LEAST_BY));
    }
    const arrive = route.stops.map((s, i) => (i ? (i === n - 1 ? end : when(s)) : start));
    const lighting = new Map(steps.map((s, k) => [s.id, lightingOf(route, grounds[k], windows[k])]));

    // A topic is counted, and named, as the line comes to its stop, or once most of it is full.
    // The count never jumps: when the line passes many fields at once they follow each other.
    const beat = windows.map((w, k) => Math.min(when(mix(w.from, w.to, 0.75)), each && !still ? arrive[k] : end));
    if (!each && n > 1) {
        const gap = journey / count / 2.4;
        const order = beat.map((_, k) => k).sort((a, b) => beat[a] - beat[b]);
        order.forEach((k, i) => { if (i) beat[k] = Math.max(beat[k], beat[order[i - 1]] + gap); });
        [...order].reverse().forEach((k, i) => { beat[k] = Math.min(beat[k], end - i * gap * 0.5); });
    } else if (!still) {
        // Every number is up long enough to be read: of two stops close together the first is counted a moment early.
        const gap = Math.min(COUNT_LEAST, journey / count / 1.6);
        for (let k = n - 2; k > 0; k--) beat[k] = Math.max(start, Math.min(beat[k], beat[k + 1] - gap));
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
        steps, places, stops, route, arrows: jumpy ? arrowsOn(route, at) : [], arrive, pace, beat, lighting,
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
