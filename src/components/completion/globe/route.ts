/**
 * The line through a course: where it stops, and how it runs from stop to stop.
 *
 * A short course is walked topic by topic. A long one, or one whose line would
 * cross itself all the time, is walked in ten to twenty-five stops, each with the
 * topics of one stretch of the course and one part of the map.
 */
import { add, angle, clamp, cross, dot, length, middle, mix, scale, slerp, sum, toward, unit, type Vec3 } from './sphere';

export interface RoutePoint {
    g: Vec3;
    /** Arc length from the start. */
    s: number;
    /** 1 on a crossing between far lands, drawn as a fine line. */
    quiet: number;
    /** 1 in the middle of a jump that fades once the walk is over. */
    jump: number;
}
export interface Route {
    points: RoutePoint[];
    /** Arc length at each stop. */
    stops: number[];
}

/** An arrowhead on the finished line: where it is and which way it points, at right angles to `at`. */
export interface Arrow { at: Vec3; along: Vec3 }

/** One on every long jump, where it stands clearest of the stops and of the other lines. */
export function arrowsOn({ points, stops: lengths }: Route, stops: Vec3[]): Arrow[] {
    const found: Arrow[] = [];
    for (let k = 0; k < lengths.length - 1; k++) {
        const [from, to] = [lengths[k], lengths[k + 1]];
        const others = points.filter((p, i) => i % 3 === 0 && (p.s < from || p.s > to));
        let best = -1;
        let clearest = -Infinity;
        for (let i = 1; i < points.length - 1; i += 3) {
            const { g, s, jump } = points[i];
            const u = (s - from) / (to - from);
            if (jump < 0.9 || u < 0.28 || u > 0.72) continue;
            let near = -1;
            for (const p of others) near = Math.max(near, dot(p.g, g));
            for (const p of stops) near = Math.max(near, dot(p, g));
            for (const p of found) near = Math.max(near, dot(p.at, g));
            const clear = Math.min(Math.acos(clamp(near, -1, 1)), 0.09) - 0.03 * Math.abs(u - 0.5);
            if (clear > clearest) { clearest = clear; best = i; }
        }
        if (best > 0) found.push({ at: points[best].g, along: toward(points[best].g, points[best + 1].g) });
    }
    return found;
}

/** One stop: where it stands and which topics (by their place in the finishing order) it stands for. */
export interface Stop { p: Vec3; of: number[]; first: boolean; last: boolean; part: number }

export function pointAt({ points }: Route, s: number): Vec3 {
    let a = 0;
    let b = points.length - 1;
    while (b - a > 1) {
        const m = (a + b) >> 1;
        if (points[m].s <= s) a = m; else b = m;
    }
    const p = points[a];
    const q = points[b];
    return slerp(p.g, q.g, q.s > p.s ? clamp((s - p.s) / (q.s - p.s), 0, 1) : 0);
}

/** Great-circle legs with short handles, so the line bends at a stop instead of breaking. */
export function layRoute(stops: Vec3[], away: (a: Vec3, b: Vec3) => number, grouped: boolean): Route {
    stops = stops.map(unit);
    const n = stops.length;
    const heading: Vec3[] = [];
    const handle: number[] = [];
    for (let i = 0; i < n; i++) {
        const back = i ? scale(toward(stops[i], stops[i - 1]), -1) : null;
        const on = i < n - 1 ? toward(stops[i], stops[i + 1]) : null;
        const before = i ? angle(stops[i], stops[i - 1]) : 0;
        const after = on ? angle(stops[i], stops[i + 1]) : 0;
        const both = back && on;
        const bend = both ? clamp(-dot(back, on) / 0.7, 0, 1) : 0;
        const room = both ? clamp((Math.min(before, after) - 0.14) / 0.16, 0, 1) : 0;
        handle.push(1 + bend * mix(grouped ? -0.1 : 0.3, 0.75, room));
        let v: Vec3 = back ?? on ?? [1, 0, 0];
        if (both) {
            const pullBack = mix(1 / (0.05 + before), 9, bend);
            const pullOn = mix(1 / (0.05 + after), 9, bend);
            v = add(scale(back, pullBack), on, pullOn);
            if (length(v) < 0.04 * (pullBack + pullOn)) v = cross(stops[i], back);
        }
        heading.push(unit(add(v, stops[i], -dot(v, stops[i]))));
    }

    const points: RoutePoint[] = [];
    const at = [0];
    let s = 0;
    for (let i = 0; i < n - 1; i++) {
        const from = stops[i];
        const to = stops[i + 1];
        const w = angle(from, to);
        const reach = grouped ? Math.min(w * 0.36, 0.105) : Math.min(w * 0.36, 0.14);
        const h1 = reach * handle[i];
        const h2 = reach * handle[i + 1];
        const c1 = add(scale(from, Math.cos(h1)), heading[i], Math.sin(h1));
        const c2 = add(scale(to, Math.cos(h2)), heading[i + 1], -Math.sin(h2));
        const far = grouped ? clamp((w - 0.2) / 0.14, 0, 1) : clamp((w - 0.56) / 0.2, 0, 1);
        const quiet = away(from, to) * far * clamp((n - 9) / 9, 0, 1);
        const parts = clamp(Math.ceil(w / (n > 60 ? 0.02 : 0.008)), 14, 170);
        for (let k = i ? 1 : 0; k <= parts; k++) {
            const e = k / parts;
            const u = e - 0.1 * Math.sin(2 * Math.PI * e);
            const a = slerp(from, c1, u);
            const b = slerp(c1, c2, u);
            const c = slerp(c2, to, u);
            const g = unit(slerp(slerp(a, b, u), slerp(b, c, u), u));
            if (points.length) s += angle(points[points.length - 1].g, g);
            points.push({ g, s, quiet, jump: 0 });
        }
        at.push(s);
    }
    if (n < 2) points.push({ g: stops[0], s: 0, quiet: 0, jump: 0 });
    return { points, stops: at };
}

/** Stops, and radians of travel, that seven seconds hold without a rush. */
const MOST_STOPS = 28;
const FARTHEST = 10;
/** What one crossing costs when lines are compared. */
const KNOT = 0.09;

const travel = (line: { p: Vec3 }[]) => sum(line.map((s, i) => (i ? angle(line[i - 1].p, s.p) : 0)));

/** How often the line runs over itself: a route that does it all the time is a scribble, however short. */
function knots(line: { p: Vec3 }[]): number {
    const normal = line.map((s, i) => (i ? cross(line[i - 1].p, s.p) : [0, 0, 0] as Vec3));
    let count = 0;
    for (let i = 1; i < line.length; i++) {
        for (let j = i + 2; j < line.length; j++) {
            const [a, b, c, d] = [line[i - 1].p, line[i].p, line[j - 1].p, line[j].p];
            if (dot(normal[i], c) * dot(normal[i], d) < 0 && dot(normal[j], a) * dot(normal[j], b) < 0
                && dot(add(a, b), add(c, d)) > 0) count++;
        }
    }
    return count;
}

const nearest = (ids: number[], places: Vec3[], to: Vec3) =>
    ids.reduce((best, i) => (dot(places[i], to) > dot(places[best], to) ? i : best), ids[0]);

/** Where a stop stands: on the topic nearest its middle, but on the first and the last topic of the course. */
function standing(ids: number[], places: Vec3[], centre: Vec3): Vec3 {
    if (ids.includes(places.length - 1)) return places[places.length - 1];
    if (ids[0] === 0) return places[0];
    return places[nearest(ids, places, centre)];
}

const stopOf = (ids: number[], places: Vec3[], centre: Vec3, part: number): Stop => ({
    p: standing(ids, places, centre), of: ids, first: ids[0] === 0, last: ids.includes(places.length - 1), part,
});

/** The course cut into `k` stretches, at the ends of sections when they were finished one after another. */
function stretches(n: number, k: number, ends: number[] | null): number[] {
    if (ends && ends.length + 1 === k) return [0, ...ends, n];
    const cuts = [0];
    for (let j = 1; j < k; j++) {
        const at = j * n / k;
        let cut = Math.round(at);
        for (const e of ends ?? []) {
            if (Math.abs(e - at) < n / k * 0.4 && (!ends!.includes(cut) || Math.abs(e - at) < Math.abs(cut - at))) cut = e;
        }
        if (cut > cuts[cuts.length - 1]) cuts.push(cut);
    }
    cuts.push(n);
    return cuts;
}

/** The places of one stretch: as few as keep every topic near one. */
function lands(places: Vec3[], from: number, to: number, near: number, lone: number, part: number): Stop[] {
    const ids = Array.from({ length: to - from }, (_, i) => from + i);
    const centres = [middle(ids.map(i => places[i]))];
    let of: number[][] = [];
    const share = () => {
        of = centres.map(() => []);
        for (const i of ids) {
            let m = 0;
            let d = -2;
            centres.forEach((c, j) => { const q = dot(c, places[i]); if (q > d) { d = q; m = j; } });
            of[m].push(i);
        }
    };
    for (;;) {
        for (let round = 0; round < 4; round++) {
            share();
            of.forEach((group, j) => { if (group.length) centres[j] = middle(group.map(i => places[i])); });
        }
        share();
        let worst = near;
        let farthest = -1;
        of.forEach((group, j) => group.forEach(i => {
            const d = angle(centres[j], places[i]);
            if (d > worst) { worst = d; farthest = i; }
        }));
        if (farthest < 0 || centres.length > 11) break;
        centres.push(places[farthest]);
    }

    const few = Math.max(2, ids.length * 0.07);
    const groups = of.map((g, j) => ({ centre: centres[j], of: g })).filter(g => g.of.length);
    const alone = (centre: Vec3) => !of.some((g, j) => g.length >= few && centres[j] !== centre && angle(centres[j], centre) < 0.75);
    const worth = groups.filter(g => g.of.length >= few || (g.of.length >= lone && alone(g.centre))
        || g.of.includes(0) || g.of.includes(places.length - 1));
    const kept = worth.length ? worth : [groups[0]];
    for (const g of groups) {
        if (kept.includes(g)) continue;
        for (const i of g.of) {
            kept.reduce((m, h) => (dot(h.centre, places[i]) > dot(m.centre, places[i]) ? h : m), kept[0]).of.push(i);
        }
    }
    return kept.map(g => stopOf(g.of.sort((a, b) => a - b), places, g.centre, part));
}

/** The shortest way through some stops; the course's first and last topic stay first and last. */
function shortest(stops: Stop[], from: Vec3 | null): Stop[] {
    let best: Stop[] | null = null;
    let least = 1e9;
    const go = (done: Stop[], rest: Stop[], d: number) => {
        if (d >= least) return;
        if (!rest.length) { best = done; least = d; return; }
        const at = done.length ? done[done.length - 1].p : from;
        rest.map(s => [s, at ? angle(at, s.p) : s.first ? 0 : 9] as const)
            .sort((a, b) => a[1] - b[1])
            .slice(0, rest.length > 6 ? 2 : 6)
            .forEach(([s, k]) => {
                if ((s.last && rest.length > 1) || (!done.length && !from && !s.first)) return;
                go([...done, s], rest.filter(x => x !== s), d + k);
            });
    };
    go([], stops, 0);
    return best ?? stops;
}

/** What is left of the time goes into the lands themselves: the biggest stops are walked in two, then in four. */
function split(line: Stop[], places: Vec3[], most: number, lone: number): Stop[] {
    const n = places.length;
    const shut = new Set<string>();
    const key = (s: Stop) => `${s.of[0]}:${s.of.length}`;
    let best = line;
    for (let round = 0; round < 60 && best.length < most; round++) {
        let j = -1;
        let weight = 1;
        best.forEach((s, i) => {
            const w = s.of.length * (0.05 + Math.max(...s.of.map(q => angle(places[q], s.p))));
            if (s.of.length > 1 && !shut.has(key(s)) && (j < 0 || w > weight)) { weight = w; j = i; }
        });
        if (j < 0) break;
        const stop = best[j];
        let a = stop.p;
        let b = places[stop.of.reduce((m, q) => (dot(places[q], stop.p) < dot(places[m], stop.p) ? q : m), stop.of[0])];
        let halves: [number[], number[]] = [[], []];
        for (let k = 0; k < 4; k++) {
            halves = [[], []];
            for (const q of stop.of) halves[dot(places[q], a) >= dot(places[q], b) ? 0 : 1].push(q);
            if (!halves[0].length || !halves[1].length) break;
            [a, b] = halves.map(half => middle(half.map(q => places[q]))) as [Vec3, Vec3];
        }
        const smaller = Math.min(halves[0].length, halves[1].length);
        if (!smaller || (smaller < lone && angle(a, b) > (n < 200 ? 0.5 : 0.2))) { shut.add(key(stop)); continue; }
        const two = halves.map((half, k) => stopOf(half, places, k ? b : a, stop.part));
        const head = best.slice(0, j);
        const tail = best.slice(j + 1);
        let next = [...head, ...shortest(two, j ? best[j - 1].p : null), ...tail];
        if (j < best.length - 1 && !two.some(s => s.first)) {
            const other = [...head, next[j + 1], next[j], ...tail];
            if (travel(other) < travel(next)) next = other;
        }
        if (travel(next) > Math.max(FARTHEST * 1.2, travel(best)) || knots(next) > Math.max(3, knots(best))) shut.add(key(stop));
        else best = next;
    }
    return best;
}

/** Topics the line never comes near get a stop of their own. */
function catchFar(line: Stop[], places: Vec3[], lone: number): Stop[] {
    const n = places.length;
    const NEAR = 0.27;
    let best = line;
    for (let round = 0; round < 8; round++) {
        const gap = (i: number) => Math.min(...best.map((s, j) => {
            const d = angle(places[i], s.p);
            const next = best[j + 1];
            if (!next) return d;
            const m = unit(add(s.p, next.p));
            return Math.min(d, angle(places[i], m), angle(places[i], unit(add(s.p, m))), angle(places[i], unit(add(next.p, m))));
        }));
        const part: number[] = [];
        for (const s of best) for (const i of s.of) part[i] = s.part;
        let farthest = -1;
        let widest = NEAR;
        for (let i = 0; i < n; i++) {
            const g = gap(i);
            if (g > widest && n >= 200
                && places.filter((p, j) => part[j] === part[i] && angle(p, places[i]) < NEAR).length < lone) continue;
            if (g > widest) { widest = g; farthest = i; }
        }
        if (farthest < 0) break;
        const at = places[farthest];
        const own = best.findIndex(s => s.of.includes(farthest));
        const { part: home } = best[own];
        const taken: number[] = [];
        for (const s of best) {
            if (s.of.length < 2 || s.part !== home) continue;
            s.of = s.of.filter(i => {
                const d = angle(places[i], at);
                if (i === n - 1 || i === 0 || d >= angle(places[i], s.p) || d >= NEAR) return true;
                taken.push(i);
                return false;
            });
        }
        if (!taken.length) break;
        let to = 1;
        let least = 1e9;
        for (let q = 1; q < best.length; q++) {
            const d = angle(best[q - 1].p, at) + angle(at, best[q].p) - angle(best[q - 1].p, best[q].p)
                + 0.8 * Math.abs(q - own - 0.5) / best.length;
            if (d < least) { least = d; to = q; }
        }
        best = [
            ...best.slice(0, to),
            { p: at, of: taken.sort((a, b) => a - b), first: false, last: false, part: home },
            ...best.slice(to),
        ].filter(s => s.of.length);
    }
    return best;
}

/** How much a line turns back on itself, sharp corners between long legs most. */
function turnsBack(line: Stop[]): number {
    let total = 0;
    for (let i = 1; i + 1 < line.length; i++) {
        const { p } = line[i];
        const along = (a: Vec3) => unit(add(a, p, -dot(a, p)));
        const c = -dot(along(line[i - 1].p), along(line[i + 1].p));
        total += Math.max(0, Math.acos(clamp(c, -1, 1)) - 1.5)
            * Math.min(1, angle(line[i - 1].p, p) * 4, angle(p, line[i + 1].p) * 4);
    }
    return total;
}

const meanOf = (s: Stop) => sum(s.of) / s.of.length;

/** A stop moves up to four places along the line when that makes it calmer and stays true to the order. */
function settleOrder(line: Stop[], n: number): Stop[] {
    const cost = (l: Stop[]) => travel(l) + turnsBack(l) * 0.3 + knots(l) * 0.25;
    let best = line;
    let now = cost(best);
    for (let round = 0; round < 12; round++) {
        let to: Stop[] | null = null;
        let least = now - 0.06;
        best.forEach((stop, i) => {
            if (!i || i === best.length - 1) return;
            for (let j = Math.max(1, i - 4); j <= Math.min(best.length - 2, i + 4); j++) {
                if (j === i) continue;
                const moved = best.filter(s => s !== stop);
                const part = Math.min(moved[j].part, Math.max(moved[j - 1].part, stop.part));
                if (part !== stop.part && (Math.abs(part - stop.part) > 1
                    || Math.abs(meanOf(stop) - meanOf(moved[part < stop.part ? j - 1 : j])) > n * 0.06)) continue;
                moved.splice(j, 0, { ...stop, part });
                const c = cost(moved);
                if (c < least) { least = c; to = moved; }
            }
        });
        if (!to) break;
        best = to;
        now = least;
    }
    return best;
}

/** Two stops almost on one spot are one, when the line would turn back for the second. */
function mergeClose(line: Stop[]): Stop[] {
    let best = line;
    for (let i = 1; best.length > 12 && i < best.length - 1; i++) {
        const stop = best[i];
        const j = [i - 1, i + 1].find(q => q && q < best.length - 1
            && Math.abs(best[q].part - stop.part) < 2 && angle(best[q].p, stop.p) < 0.15);
        if (j === undefined) continue;
        const merged = best
            .map((s, q) => (q === j ? { ...s, of: [...s.of, ...stop.of].sort((a, b) => a - b) } : s))
            .filter(s => s !== stop);
        if (turnsBack(merged) < turnsBack(best) - 0.3) { best = merged; i = 0; }
    }
    return best;
}

/** The line does not run over the circle it started from: stops near it stand on another of their topics. */
function clearStart(line: Stop[], places: Vec3[]): Stop[] {
    if (line.length <= 4) return line;
    const best = [...line];
    const start = best[0].p;
    const passes = (a: Vec3, b: Vec3) => {
        let m = 9;
        for (let k = 0; k <= 16; k++) m = Math.min(m, angle(start, slerp(a, b, k / 16)));
        return m;
    };
    const look = (i: number, p: Vec3): [number, number] => {
        const a = best[i - 1].p;
        const b = best[i + 1].p;
        return [Math.min(i > 1 ? passes(a, p) : 9, passes(p, b)), angle(a, p) + angle(p, b)];
    };
    for (let round = 0; round < 3; round++) {
        for (let i = 2; i < best.length - 1; i++) {
            const [clear, way] = look(i, best[i].p);
            if (clear > 0.13) continue;
            let most = clear;
            let to: Vec3 | null = null;
            for (const q of best[i].of) {
                const [c, w] = look(i, places[q]);
                const score = Math.min(c, 0.17) - Math.max(0, w - way) * 0.25;
                if (score > most + 0.01) { most = score; to = places[q]; }
            }
            if (to) best[i] = { ...best[i], p: to };
        }
    }
    return best;
}

type SectionKey = string | number | null;

/** A line worth weighing, with all that is asked of it. */
interface Draft { line: Stop[]; stretches: number; far: number; leftOut: number; knots: number }

const loneOf = (n: number) => Math.floor(n * (n < 200 ? 0.01 : 0.025));

/** The course cut into one to twelve stretches, each walked land by land; or the one line that stops at every topic. */
function drafts(places: Vec3[], sections: SectionKey[]): Draft[] | Stop[] {
    const n = places.length;
    const lone = loneOf(n);
    const each = places.map((p, i): Stop => ({ p, of: [i], first: i === 0, last: i === n - 1, part: i }));
    if (n <= MOST_STOPS * 1.45 && travel(each) <= FARTHEST * 1.4 && (n < 12 || knots(each) <= n * 1.6)) return each;

    const changes: number[] = [];
    for (let i = 1; i < n; i++) if (sections[i] !== sections[i - 1]) changes.push(i);
    const ends = changes.length && changes.length + 1 === new Set(sections).size ? changes : null;

    const all: Draft[] = [];
    for (const k of [12, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]) {
        if (k * 3 > n) continue;
        const cuts = stretches(n, k, ends);
        for (const near of [0.07, 0.12, 0.2, 0.3, 0.42, 0.56]) {
            const line: Stop[] = [];
            for (let j = 0; j + 1 < cuts.length; j++) {
                line.push(...shortest(lands(places, cuts[j], cuts[j + 1], near, lone, j), line.length ? line[line.length - 1].p : null));
            }
            all.push({
                line, stretches: k, far: travel(line), knots: knots(line),
                leftOut: sum(line.map(s => s.of.filter(i => dot(places[i], s.p) < 0.9).length)) / n,
            });
        }
    }
    return all;
}

/** The draft that suits a line of at most `most` stops, worked out to the end. */
function finished(all: Draft[], places: Vec3[], most: number, knot: number): Stop[] {
    const n = places.length;
    const lone = loneOf(n);
    let best: Stop[] = [];
    let least = 1e9;
    for (const { line, stretches: k, far, leftOut, knots: tied } of all) {
        const over = Math.max(0, line.length / most - 1) * 4 + Math.max(0, far / FARTHEST - 1) * 4;
        const score = over * 3 + leftOut * 1.5 - Math.min(1, line.length / most) - k * 0.04
            + Math.max(0, 4 - k) * 0.3 + tied * knot;
        if (score < least) { least = score; best = line; }
    }
    best = best.map(s => ({ ...s }));
    best = split(best, places, most, lone);
    best = catchFar(best, places, lone);
    best = settleOrder(best, n);
    best = mergeClose(best);
    return clearStart(best, places);
}

/** How restless a line looks: its turns, its crossings, the topics it leaves far away or lights out of order. */
function unrest(stops: Stop[], places: Vec3[]): number {
    const n = places.length;
    const SAMPLES = 180;
    const route = layRoute(stops.map(s => s.p), () => 0, true);
    const whole = route.stops[route.stops.length - 1];
    const at = Array.from({ length: SAMPLES + 1 }, (_, i) => pointAt(route, whole * i / SAMPLES));
    const normal = at.map((p, i) => (i ? cross(at[i - 1], p) : [0, 0, 0] as Vec3));

    let turned = 0;
    for (let i = 1; i < SAMPLES; i++) {
        const a = add(at[i], at[i - 1], -1);
        const b = add(at[i + 1], at[i], -1);
        turned += Math.acos(clamp(dot(a, b) / (length(a) * length(b) + 1e-9), -1, 1));
    }
    let crossed = 0;
    for (let i = 1; i <= SAMPLES; i++) {
        for (let j = i + 2; j <= SAMPLES; j++) {
            if (dot(at[i], at[j]) > 0.9 && dot(normal[i], at[j - 1]) * dot(normal[i], at[j]) < 0
                && dot(normal[j], at[i - 1]) * dot(normal[j], at[i]) < 0) crossed++;
        }
    }

    // How far through the course the line is at each sample.
    const mean = stops.map(s => meanOf(s) / n);
    let j = 0;
    const progress = at.map((_, i) => {
        const s = whole * i / SAMPLES;
        while (j < stops.length - 2 && route.stops[j + 1] < s) j++;
        return mix(mean[j], mean[j + 1], clamp((s - route.stops[j]) / (route.stops[j + 1] - route.stops[j] || 1), 0, 1));
    });
    const met = places.map((p, i) => {
        let near = 9;
        let when = 0;
        let least = 9;
        at.forEach((g, q) => {
            const d = angle(g, p);
            const c = d + 0.16 * Math.abs(progress[q] - i / n);
            near = Math.min(near, d);
            if (c < least) { least = c; when = q; }
        });
        return { i, when, near };
    });
    const far = met.map(m => m.near).sort((a, b) => a - b)[Math.floor(n * 0.9)];
    // Topics that light in another third of the film than of the course.
    const outOfTurn = met.sort((a, b) => a.when - b.when || a.i - b.i)
        .filter((m, k) => Math.floor(k * 3 / n) !== Math.floor(m.i * 3 / n)).length / n;
    return turned / 6.283 + crossed + Math.max(0, far - 0.16) * 40 + outOfTurn * 12;
}

const isDrafts = (v: Draft[] | Stop[]): v is Draft[] => 'line' in v[0];

/** The calmest of several possible lines. */
export function calmest(places: Vec3[], sections: SectionKey[]): Stop[] {
    const n = places.length;
    const all = drafts(places, sections);
    if (!isDrafts(all)) return all;
    let best = finished(all, places, MOST_STOPS, KNOT);
    if (best.length === n) return best;
    const tries: [number, number][] = n < 200
        ? [0.03, 0.09, 0.4].flatMap(knot => [8, 10, 12, 14, 17, 20, 24].map((most): [number, number] => [most, knot]))
        : [[12, 0.03], [20, 0.03], [24, 0.09], [8, 0.4]];
    let least = 1e9;
    for (const [most, knot] of tries) {
        const stops = finished(all, places, most, knot);
        if (stops.length < 3) continue;
        const u = unrest(stops, places);
        if (u < least - 0.05) { least = u; best = stops; }
    }
    return best;
}
