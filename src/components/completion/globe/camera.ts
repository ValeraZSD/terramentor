/**
 * Where the reader stands: the flight along the line, and the pose the finished
 * picture is taken from. Everything is worked out before the first frame, so a
 * frame only reads it.
 */
import { add, angle, carry, clamp, cross, dot, ease, mix, scale, settle, slerp, toward, turn, unit, type Vec3 } from './sphere';
import { pointAt } from './route';
import { travelled, type Plan } from './plan';

/** The ground of the finished picture is seen through a long lens: less of the rim is lost. */
const LENS = 10;
const LIGHT: Vec3 = [-0.52, 0.64, 0.56];
const STEP = 1 / 60;
/** The tick's ring that the globe grows out of, in pixels. */
export const TICK_RADIUS = 21;

export interface Stage { w: number; h: number; /** Words and globe side by side. */ wide: boolean }
/** Where the finished globe rests, in pixels. */
export interface Home { x: number; y: number; r: number }

/** A camera, ready for the shaders: its place, its axes, its focal length and where its middle falls. */
export interface Frame { C: Vec3; X: Vec3; Y: Vec3; Z: Vec3; f: number; shift: [number, number]; light: Vec3 }

/** A camera, ready to be mixed with another: what it looks at, how it leans, how high, where on the screen. */
export interface Pose { at: Vec3; lean: number; height: number; x: number; y: number; focal: number; up: Vec3 }

export interface Director {
    pose: (t: number) => Pose;
    blend: (a: Pose, b: Pose, k: number) => Pose;
    end: Pose;
    frame: (p: Pose) => Frame;
    /** The way the globe turns when part of the course lies on its far side. */
    up: Vec3;
    /** The share of the course that the finished picture does not show. */
    hidden: number;
}

const blendPose = (a: Pose, b: Pose, k: number): Pose => ({
    at: slerp(a.at, b.at, k),
    lean: mix(a.lean, b.lean, k),
    height: mix(a.height, b.height, k),
    x: mix(a.x, b.x, k),
    y: mix(a.y, b.y, k),
    focal: mix(a.focal, b.focal, k),
    up: slerp(a.up, b.up, k),
});

export function frameOf({ at, lean, height, x, y, focal, up }: Pose): Frame {
    const u = unit(add(up, at, -dot(up, at)));
    const X = cross(u, at);
    const c = Math.cos(lean);
    const s = Math.sin(lean);
    const Z = add(scale(at, c), u, -s);
    return {
        X, Z,
        Y: add(scale(u, c), at, s),
        C: add(at, Z, Math.exp(height)),
        f: Math.exp(focal),
        shift: [x, y],
        light: unit(add(add(scale(at, LIGHT[2]), X, LIGHT[0]), u, LIGHT[1])),
    };
}

export function project(F: Frame, p: Vec3): { x: number; y: number } {
    const q = add(p, F.C, -1);
    const z = -dot(q, F.Z);
    return { x: F.shift[0] + dot(q, F.X) * F.f / z, y: F.shift[1] - dot(q, F.Y) * F.f / z };
}
/** The globe's radius on the screen. */
export const globeRadius = (F: Frame) => F.f / Math.sqrt(dot(F.C, F.C) - 1);

function weights(sd: number): number[] {
    const reach = Math.ceil(sd * 2.6);
    return Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-(((i - reach) / sd) ** 2) / 2));
}
function blur(values: number[], sd: number): number[] {
    const g = weights(sd);
    const reach = (g.length - 1) / 2;
    const whole = g.reduce((a, b) => a + b);
    return values.map((_, i) => {
        let v = 0;
        for (let k = -reach; k <= reach; k++) v += values[clamp(i + k, 0, values.length - 1)] * g[k + reach];
        return v / whole;
    });
}
function blurPath(points: Vec3[], sd: number, lead = 0): Vec3[] {
    const g = weights(sd);
    const reach = (g.length - 1) / 2;
    return points.map((_, i) => {
        let [x, y, z] = [0, 0, 0];
        for (let k = -reach; k <= reach; k++) {
            const p = points[clamp(i + k + lead, 0, points.length - 1)];
            const w = g[k + reach];
            x += p[0] * w; y += p[1] * w; z += p[2] * w;
        }
        return unit([x, y, z]);
    });
}

/** The side the finished picture is taken from: every field well inside the disc. */
function bestSide(places: Vec3[]): Vec3 {
    let best = places[0];
    let most = -1e9;
    for (let i = 0; i < 700; i++) {
        const y = 1 - (i + 0.5) / 350;
        const r = Math.sqrt(1 - y * y);
        const a = i * 2.39996;
        const d: Vec3 = [Math.cos(a) * r, y, Math.sin(a) * r];
        const facing = places.map(p => dot(p, d));
        const low = places.length > 60
            ? [...facing].sort((x, z) => x - z)[Math.floor(places.length * 0.03)]
            : Math.min(...facing);
        const score = facing.reduce((q, c) => q + Math.min(c, 0.75) - Math.max(0, 0.3 - c) * 2.5, 0) / places.length
            - Math.max(0, 0.5 - low) * 0.8;
        if (score > most) { most = score; best = d; }
    }
    return best;
}

/** Which way is up in it: the course's lands turned into the light. */
function bestUp(places: Vec3[], side: Vec3): Vec3 {
    const start = toward(side, Math.abs(side[1]) > 0.985 ? [0, 0, -1] : [0, 1, 0]);
    let best = start;
    let most = -1e9;
    for (let i = 0; i < 48; i++) {
        const u = turn(start, side, i * Math.PI / 24);
        const light = add(add(scale(cross(u, side), LIGHT[0]), u, LIGHT[1]), side, LIGHT[2]);
        const score = places.reduce((q, p) => q + Math.min(0.55, dot(p, light)), 0);
        if (score > most) { most = score; best = u; }
    }
    return best;
}

export function direct(plan: Plan, { w, h, wide }: Stage, home: Home, origin: { x: number; y: number }): Director {
    const { places, stops, arrive, own, each, few, brief } = plan;
    const n = stops.length;
    const f = w > h ? h * 0.84 : h * 0.6;
    const side: Vec3 = own ? [0, 0, 1] : bestSide(places);
    let up = own ? toward(side, [0, 1, 0]) : bestUp(places, side);
    // A long walk over an own planet is laid so that its last bend and the tick do not draw a question mark.
    if (own && !each) up = turn(up, side, Math.PI / 2);

    const frames = Math.ceil(plan.secs / STEP) + 1;
    const half = Math.min(w * 0.5, h * 0.4);
    const tight = (few || n < 2) && !own;
    const one = n < 2 && own;
    const lo = tight ? (wide ? 0.5 : 0.56) : one ? (wide ? 1.5 : 1.9) : wide ? 1.36 : 1.62;
    const hi = tight ? (wide ? 1.3 : 1.82) : one ? (wide ? 1.8 : 2.2) : wide ? 1.56 : 1.96;
    const sx = w * 0.5;
    const sy = h * (wide ? 0.57 : 0.55);
    const high = (a: number) => Math.log(clamp((Math.sin(Math.min(a, 1.3)) + 0.075) * f / half / 0.8, lo, hi));

    const head = Array.from({ length: frames }, (_, i) => pointAt(plan.route, travelled(plan, i * STEP)));
    let at: Vec3[] = brief ? head.map(() => side) : blurPath(head, few ? 42 : 54, 5);
    if (!brief && n > 2) {
        // It leans to where the picture will be taken, so it swings less; the more, the faster it would have to turn.
        const leaned = (v: Vec3[], q: number) => v.map((p, i) => {
            const d = angle(p, side);
            if (d >= 2.6) return p;
            const early = each ? 1 : mix(0.6, 1, ease(plan.start, plan.start + 2.2, i * STEP));
            return slerp(p, side, q * early * (1 - ease(1.1 + q, 1.7 + q, d)));
        });
        const fastest = (v: Vec3[]) => {
            let m = 0;
            for (let i = 6; i < v.length; i += 3) if (i * STEP < plan.pull) m = Math.max(m, angle(v[i], v[i - 6]) * 10);
            return m;
        };
        let q = few && n < 6 ? 0.7 : 0.3;
        let v = leaned(at, q);
        const calm = each ? 0.72 : 0.4;
        while (q < (each ? 0.78 : 0.88) && fastest(v) > calm) v = leaned(at, q += 0.09);
        at = v;
    }

    // How far the line strays from the middle within the second around now decides how
    // high the camera is; a stop with land around it is seen whole.
    const landAround = head.map((_, i) => {
        let k = 0;
        while (k < n - 1 && arrive[k + 1] < i * STEP) k++;
        const stop = stops[k];
        return stop.of.length > 1 ? Math.max(...stop.of.map(q => angle(places[q], stop.p))) * 0.55 : 0;
    });
    let height = brief ? head.map(() => Math.log(hi)) : blur(head.map((_, i) => {
        if (few && n > 1 && n < 6) return Math.log(tight ? hi * 0.92 : hi);
        if (n < 2) return Math.log(mix(hi, tight ? lo * 1.15 : lo, ease(0.3, plan.end, i * STEP)));
        let a = 0;
        for (let k = -66; k <= 66; k += 3) {
            a = Math.max(a, angle(at[i], head[clamp(i + k, 0, frames - 1)]) * (1 - (k / 66) ** 2 * 0.45));
        }
        return high(Math.max(a * 0.95, landAround[i]));
    }), 40);

    // The horizon is held on one line of the screen, so there is always sky for the
    // words: the camera leans just enough for that.
    const horizon = h * (wide ? (tight ? 0.25 : 0.212) : 0.215);
    const lean = (heightLog: number) => {
        const d = Math.exp(heightLog);
        const top = (th: number) => sy - f * Math.tan(
            Math.asin(1 / Math.hypot(Math.sin(th), d + Math.cos(th))) - Math.atan2(Math.sin(th), d + Math.cos(th)));
        if (top(0) > horizon) return 0.08;
        let a = 0;
        let b = 1.15;
        for (let i = 0; i < 16; i++) { const m = (a + b) / 2; if (top(m) < horizon) a = m; else b = m; }
        return Math.max(0.08, a);
    };

    // Nothing that matters may leave the middle of the frame: where the head would,
    // the camera turns to it and rises.
    const acrossMost = w * 0.5 - w * (wide ? 0.3 : few ? 0.33 : 0.13);
    const topMost = h * (wide ? 0.36 : 0.31);
    const bottomMost = h * 0.8;
    for (let pass = 0; !brief && pass < (each ? 24 : 40); pass++) {
        let bad = false;
        const rise: number[] = Array(frames).fill(0);
        const swing: number[] = Array(frames).fill(0);
        for (let i = 40; i < Math.min(frames, plan.pull / STEP); i++) {
            const F = frameOf({ at: at[i], lean: lean(height[i]), height: height[i], x: sx, y: sy, focal: Math.log(f), up: carry(side, at[i], up) });
            for (const [g, k] of [[head[i], 1], [head[Math.max(0, i - 13)], 0.82]] as const) {
                const q = project(F, g);
                const out = Math.max(Math.abs(q.x - sx) / acrossMost,
                    q.y > sy ? (q.y - sy) / (bottomMost - sy) : (sy - q.y) / (sy - topMost)) * k - 1;
                const far = Math.hypot(...F.C);
                const rim = angle(g, unit(F.C)) / Math.acos(1 / far) / (each ? 0.42 : 0.44) * k - 1;
                if (rim > 0) { bad = true; swing[i] = Math.max(swing[i], Math.min(0.4, rim * 0.8)); }
                if (out > 0) {
                    bad = true;
                    rise[i] = Math.max(rise[i], Math.min(0.3, out * 0.5));
                    swing[i] = Math.max(swing[i], Math.min(0.3, height[i] > Math.log(hi) - 0.06 ? out * 0.6 : out * 0.2));
                }
            }
        }
        if (!bad) break;
        const up2 = blur(rise, 16);
        const swing2 = blur(swing, 16);
        at = blurPath(at.map((p, i) => slerp(p, head[i], swing2[i])), 12);
        height = blur(height.map((v, i) => Math.min(Math.log(hi), v + up2[i] * 1.6)), 10);
    }
    if (n > 1 && !brief) {
        const from = Math.max(0, Math.floor((plan.end - 2.4) / STEP));
        height = blur(height.map((v, i) => (i < from ? v : Math.max(v, height[from] - 0.04))), 14);
    }
    const ups: Vec3[] = Array(frames);
    ups[frames - 1] = carry(side, at[frames - 1], up);
    for (let i = frames - 2; i >= 0; i--) ups[i] = carry(at[i + 1], at[i], ups[i + 1]);

    const end: Pose = {
        at: side, lean: 0, height: Math.log(Math.hypot(1, LENS) - 1), x: home.x, y: home.y, focal: Math.log(home.r * LENS), up,
    };
    // The first frame is a globe as big as the tick's ring.
    const small = Math.log(Math.hypot(1, f / TICK_RADIUS) - 1);
    const begun = ease(-0.3, 1.2, 0);
    const pose = (t: number): Pose => {
        const x = clamp(t / STEP, 0, frames - 1.001);
        const i = Math.floor(x);
        const k = x - i;
        const upNow = slerp(ups[i], ups[i + 1], k);
        const heightNow = mix(height[i], height[i + 1], k);
        const now: Pose = {
            at: turn(slerp(at[i], at[i + 1], k), upNow, -1.5 * (1 - settle(t / 1.5))),
            lean: lean(heightNow) * ease(0.35, 1.5, t),
            height: mix(small, heightNow, (ease(-0.3, 1.2, t) - begun) / (1 - begun)),
            x: mix(origin.x, sx, ease(0.2, 1.15, t)),
            y: mix(origin.y, sy, ease(0.2, 1.15, t)),
            focal: Math.log(f),
            up: upNow,
        };
        const home2 = ease(plan.pull, plan.pull + plan.move, t);
        return home2 > 0 ? blendPose(now, end, home2) : now;
    };
    return {
        pose, blend: blendPose, end, frame: frameOf, up,
        hidden: places.filter(p => dot(p, side) < 0.12).length / places.length,
    };
}
