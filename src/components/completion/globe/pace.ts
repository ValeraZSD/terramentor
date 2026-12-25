/**
 * How fast the line goes: slower over the fields it fills, faster over what lies
 * between them, and never at a corner. One smooth speed for the whole way, worked
 * out before the first frame.
 */
import type { Route } from './route';
import { add, clamp, dot, length, mix, sum } from './sphere';

/** Samples of the way per second. */
export const PACE_RATE = 120;

export interface Pace {
    /** Seconds to fill one field, at the least. */
    field: number;
    /** Seconds for one leg whatever its length, and for each radian of it. */
    leg: number;
    radian: number;
    /** Over how many seconds a change of speed is spread. */
    calm: number;
    /** The longest it may take, and the exact time when it is given. */
    most: number;
    exact?: number;
}

/** Seconds the line takes to come to speed, and to come to rest. */
const SET_OUT = 0.5;
const COME_HOME = 0.9;

/**
 * The arc length at every 1/120 s, from standing still to standing still. Radians
 * per second follow the leg's length and the fields on it; then the whole is
 * smoothed over time, so a short leg after a long one is a change of pace, not a stop.
 */
export function paced(route: Route, fields: [number, number][], pace: Pace): number[] {
    const { stops, points } = route;
    const whole = stops[stops.length - 1];
    // Pieces of the way to work in: a short one needs fewer of them.
    const secs = (stops.length - 1) * pace.leg + whole * pace.radian + fields.length * pace.field;
    const cells = clamp(Math.ceil(secs * 200), 300, 1600);
    const ds = whole / cells;
    const slow: number[] = Array(cells);
    let leg = 0;
    for (let i = 0; i < cells; i++) {
        const s = (i + 0.5) * ds;
        while (leg < stops.length - 2 && stops[leg + 1] < s) leg++;
        slow[i] = pace.leg / Math.max(0.02, stops[leg + 1] - stops[leg]) + pace.radian;
    }
    for (const [from, to] of fields) {
        const q = pace.field / Math.max(0.01, to - from);
        for (let i = Math.max(0, Math.floor(from / ds)); i < Math.min(cells, to / ds); i++) slow[i] = Math.max(slow[i], q);
    }
    // Round a bend it may turn so many radians a second.
    const TURN = 9;
    for (let i = 1; i + 1 < points.length; i++) {
        const a = add(points[i].g, points[i - 1].g, -1);
        const b = add(points[i + 1].g, points[i].g, -1);
        const [la, lb] = [length(a), length(b)];
        if (la < 1e-6 || lb < 1e-6) continue;
        const bend = Math.acos(clamp(dot(a, b) / (la * lb), -1, 1)) / ((la + lb) / 2);
        const cell = Math.min(cells - 1, Math.floor(points[i].s / ds));
        slow[cell] = Math.max(slow[cell], Math.min(bend / TURN, slow[cell] * 1.7));
    }

    // Smoothed over time: every cell weighs as long as the line is in it.
    let q = slow;
    for (let round = 0; round < 3; round++) {
        const at = [0];
        for (const v of q) at.push(at[at.length - 1] + v * ds);
        const sd = pace.calm;
        const logs = q.map(Math.log);
        q = q.map((_, i) => {
            const mid = (at[i] + at[i + 1]) / 2;
            let w = 0;
            let v = 0;
            for (const way of [-1, 1]) {
                for (let j = way < 0 ? i : i + 1; j >= 0 && j < cells; j += way) {
                    const d = (at[j] + at[j + 1]) / 2 - mid;
                    if (Math.abs(d) > 3 * sd) break;
                    const k = Math.exp(-((d / sd) ** 2) / 2) * (at[j + 1] - at[j]);
                    w += k;
                    v += k * logs[j];
                }
            }
            return Math.exp(v / w);
        });
    }

    const under = sum(q) * ds;
    const edges = (SET_OUT + COME_HOME) / 2;
    const journey = pace.exact ?? Math.min(pace.most, under + edges);
    const scale = Math.max(0.2, journey - edges) / under;
    const reach = [0];
    for (const v of q) reach.push(reach[reach.length - 1] + v * ds * scale);

    // From rest and to rest: time itself starts and ends slowly.
    const frames = Math.round(journey * PACE_RATE);
    const out: number[] = [];
    let time = 0;
    let cell = 0;
    const speed = (t: number) => {
        const a = clamp(t / SET_OUT, 0, 1);
        const b = clamp((journey - t) / COME_HOME, 0, 1);
        return a * a * (3 - 2 * a) * b * b * (3 - 2 * b);
    };
    const steps = Array.from({ length: frames }, (_, i) => speed((i + 0.5) / frames * journey));
    const fit = reach[cells] / sum(steps);
    for (let i = 0; i <= frames; i++) {
        while (cell < cells - 1 && reach[cell + 1] < time) cell++;
        const k = clamp((time - reach[cell]) / (reach[cell + 1] - reach[cell]), 0, 1);
        out.push(i === frames ? whole : mix(cell, cell + 1, k) * ds);
        time += (steps[i] ?? 0) * fit;
    }
    return out;
}
