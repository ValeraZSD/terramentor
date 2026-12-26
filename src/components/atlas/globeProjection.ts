/**
 * The arithmetic behind Terra — the atlas drawn on a sphere.
 *
 * Out here rather than inside the renderer for the reason `mapLabels.ts` is:
 * every way this can be wrong produces a PICTURE, not an exception. A cap drawn
 * with its axes swapped is a perfectly smooth ellipse pointing the wrong way; a
 * topic placed with the tangent basis taken from the camera instead of the
 * point drifts as you turn the planet, which reads as a rendering bug and is a
 * geometry one. None of this touches React, the canvas or the camera — it takes
 * numbers and returns numbers — so it can be asserted directly
 * (`tools/globe-gates.mjs`).
 *
 * Conventions, once:
 *  • A direction is a UNIT 3-vector in the library's own frame, the one the
 *    server computed. Turning the planet rotates the camera, never the data.
 *  • View space is right-handed with +z toward the reader, so a point is on the
 *    near side exactly when `z > 0`.
 *  • Screen space has y DOWN, which is the one sign this file has to keep
 *    straight: `screenY = cy − v.y · R`.
 */

import { clamp } from '../../utils/clamp';

export type Vec3 = [number, number, number];

export const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function unit3(v: Vec3): Vec3 {
    const n = Math.hypot(v[0], v[1], v[2]);
    return n > 1e-12 ? [v[0] / n, v[1] / n, v[2] / n] : [0, 0, 1];
}

export const cross3 = (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];

/** The great-circle angle between two unit vectors, in radians. */
export const angleBetween = (a: Vec3, b: Vec3) => Math.acos(clamp(dot3(a, b), -1, 1));

/**
 * Two perpendicular directions in the tangent plane at `u`.
 *
 * Derived from `u` and a fixed world axis, so a region's basis is a property of
 * WHERE IT IS and nothing else. Taking it from anything that moves — the camera
 * being the obvious temptation — would slide every topic around inside its own
 * region as the planet turns, which is the failure this exists to make
 * impossible rather than to catch later.
 *
 * The world axis is swapped near the poles: `cross(up, u)` degenerates to zero
 * when `u` IS up, and a basis of length zero puts every topic in a region on
 * top of its centre.
 */
export function tangentBasis(u: Vec3): [Vec3, Vec3] {
    const up: Vec3 = Math.abs(u[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1];
    const e1 = unit3(cross3(up, u));
    const e2 = unit3(cross3(u, e1));
    return [e1, e2];
}

/**
 * How much of a cap its topics are allowed to fill.
 *
 * The flat map fences its dots at `radius − dotRadius` so a dot is never drawn
 * half outside its own bubble; this is the same fence one level up, and it also
 * leaves the cap's rim visible as a rim rather than as a ring of topics.
 */
export const CAP_FILL = 0.86;

/**
 * Put a topic on its region's cap.
 *
 * `ox`/`oy` are the topic's offsets inside its bubble on the FLAT map, in units
 * of the bubble's radius — so the arrangement inside a region is the same
 * arrangement in both views, and the globe costs nothing per topic on the wire.
 * The offsets are read onto the tangent plane at `u` and walked out along a
 * great circle (the exponential map), which is what makes a cap look the same
 * from every side instead of shearing as it approaches the limb.
 */
export function capPoint(u: Vec3, e1: Vec3, e2: Vec3, ox: number, oy: number, cap: number): Vec3 {
    const r = Math.hypot(ox, oy);
    if (r < 1e-9) return u;
    const theta = Math.min(r, 1) * cap * CAP_FILL;
    const c = Math.cos(theta), s = Math.sin(theta) / r;
    return unit3([
        u[0] * c + (e1[0] * ox + e2[0] * oy) * s,
        u[1] * c + (e1[1] * ox + e2[1] * oy) * s,
        u[2] * c + (e1[2] * ox + e2[2] * oy) * s,
    ]);
}

/**
 * A topic's offsets inside its bubble, read back out of the flat layout.
 *
 * The server sends topic coordinates in the map's own units; dividing by the
 * bubble's radius gives the unit-disc offsets `packInside` actually produced.
 * A region with a zero radius (one topic, clamped to the floor) has no inside,
 * so its topic sits on the centre.
 */
export function topicOffset(
    region: { x: number; y: number; radius: number },
    topic: { x: number; y: number },
): [number, number] {
    if (!(region.radius > 1e-9)) return [0, 0];
    return [(topic.x - region.x) / region.radius, (topic.y - region.y) / region.radius];
}

// ---- the Map: the same planet, unrolled flat ---------------------------------
//
// The Map surface is this planet drawn on a sheet rather than as a ball: one
// library, one set of places, two projections. The sheet is unrolled AROUND THE
// CAMERA — what the reader faces is the sheet's middle, (0, 0), where nothing is
// squashed — so a country zoomed into keeps its true shape wherever it lies on
// the planet, and only the far edges of a zoomed-out sheet are bent.

/**
 * The sheet's scales: `x = ACROSS · lon`, `y = UP · tan(lat / 2)`. The poles
 * are its top and bottom edges, at ±UP.
 */
const ACROSS = 1;
const UP = 2;
/** Half the flat sheet's width in `flatXY` units. */
export const FLAT_HALF_W = Math.PI * ACROSS;
/** Half its height: the poles are its top and bottom edges. */
export const FLAT_HALF_H = UP;
/**
 * How many sheet units one radian of longitude is across the sheet (`∂x/∂λ`,
 * the same on every row of a cylinder). A drag of so many pixels turns the
 * planet by pixels / (R · this), so the ground under the hand moves with it.
 */
export const FLAT_DX_DLON = ACROSS;

/**
 * Braun stereographic: a cylinder, so the sheet is a rectangle, and one as
 * wide as a desktop window's map (π : 2, 1.57), so it fills the frame where
 * the old oval left the corners and the sides empty. Shapes are true in the
 * middle (h/k 1, where the oval Winkel tripel drew them 1.22 tall) and 0.67
 * at 60°. What a rectangle costs is width toward the top and bottom: every
 * row is as long as the equator, so land there is drawn `1/cos(lat)` times
 * wider (2× at 60°, ~6× at 80°). The planet is turned so the poles fall on
 * sea, and the sheet is unrolled around the camera, so what the reader looks
 * at sits in the true middle. Longitude in [-π, π], latitude in [-π/2, π/2].
 */
export function flatXY(lon: number, lat: number): [number, number] {
    return [lon * ACROSS, UP * Math.tan(lat / 2)];
}

/**
 * `flatXY`'s y for a latitude given by its sine and cosine, which is what a
 * rotated point already holds: tan(lat/2) = sin/(1 + cos), so the outline
 * loops that project tens of thousands of points a frame need no inverse trig
 * and no array per point. The cosine is never negative on the sheet.
 */
export function flatRow(sin: number, cos: number): number {
    return (UP * sin) / (1 + cos);
}

/**
 * The inverse: which longitude and latitude a point on the sheet shows, or
 * null when it is off the sheet.
 */
export function flatLonLat(x: number, y: number): [number, number] | null {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (Math.abs(x) > FLAT_HALF_W + 1e-9 || Math.abs(y) > FLAT_HALF_H + 1e-9) return null;
    return [clamp(x / ACROSS, -Math.PI, Math.PI), 2 * Math.atan(clamp(y / UP, -1, 1))];
}

/**
 * The sheet's scale at a point whose latitude around the camera has cosine
 * `c`, in sheet units per radian of arc: east-west `ACROSS / c`, north-south
 * `UP / (1 + c)`. `flatScale` gives both (a cap drawn there); `flatScaleMax`
 * the larger, which is what a pixel tolerance divides by (`lineDetail.ts`).
 * At a pole the east-west scale has no bound: `c` is floored so it stays finite.
 */
export function flatScale(c: number): [number, number] {
    const cc = Math.max(1e-6, Math.min(1, c));
    return [ACROSS / cc, UP / (1 + cc)];
}
export function flatScaleMax(c: number): number {
    // `flatScale`'s two numbers without its array: this runs per point.
    const cc = Math.max(1e-6, Math.min(1, c));
    const k = ACROSS / cc, h = UP / (1 + cc);
    return k > h ? k : h;
}
/**
 * Screen pixels per sheet unit at zoom 1 for a frame `w` × `h`: the sheet
 * covers the frame, with no empty bands, and where the frame is shaped unlike
 * it the sheet's ends are cut (a drag sideways wraps round to them).
 */
export function flatUnit(w: number, h: number): number {
    return Math.max(w / (2 * FLAT_HALF_W), h / (2 * FLAT_HALF_H));
}
/**
 * How far out the sheet may zoom in a frame `w` × `h`: 1 where zoom 1 already
 * shows the world's whole width (a desktop window), and on a frame narrower
 * than the sheet (a phone held upright, a 9:16 video) the zoom at which it
 * does, so a course spread round the world still fits, with bands above and
 * below only for as long as the reader or the course asks for that view. A
 * frame that zoom 1 shows at least `FLAT_CUT_KEPT` of the width of (a desktop
 * window a little squarer than the sheet) keeps 1: a few per cent more world
 * is not worth bars coming back.
 */
export const FLAT_CUT_KEPT = 0.8;
export function flatMinK(w: number, h: number): number {
    const whole = w / (2 * FLAT_HALF_W * flatUnit(w, h));
    return whole < FLAT_CUT_KEPT ? whole : 1;
}
/** The cosine of the latitude a height on the sheet stands for. */
export function flatCosLat(y: number): number {
    const t = clamp(y / UP, -1, 1);
    return (1 - t * t) / (1 + t * t);
}

/** The view-space direction a longitude and latitude on the sheet stand for —
 *  `rotate`'s flat branch, undone (lon = atan2(x, z), lat = asin(y)). */
export function viewOfLonLat(lon: number, lat: number): Vec3 {
    const c = Math.cos(lat);
    return [c * Math.sin(lon), Math.sin(lat), c * Math.cos(lon)];
}

/**
 * Turn the planet: yaw about the world's z axis, then pitch toward the reader.
 *
 * Two angles rather than a free trackball, on purpose. A trackball accumulates
 * roll, and a planet whose north wanders is one you cannot navigate back across
 * — you lose the "up" that lets a reader remember they came from above the blue
 * region. Yaw and a clamped pitch keep the axis upright, which is how every
 * globe anyone has ever used behaves.
 *
 * `flat` asks for the Map's answer instead: the same turn, then unrolled onto
 * the sheet (`flatXY`). The result is then a point on the sheet, `[x, y, 1]` —
 * a sheet has no far side, so its third component is always "facing".
 * A parameter rather than a mode anywhere: both surfaces can be mounted at once
 * (the page's map and a video frame being recorded), and a switch shared
 * between them draws one with the other's projection.
 */
export function rotate(v: Vec3, yaw: number, pitch: number, flat = false): Vec3 {
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    // Yaw spins the planet under a fixed axis…
    const x1 = v[0] * cy - v[1] * sy;
    const y1 = v[0] * sy + v[1] * cy;
    // …and pitch tips that axis toward the reader. At pitch 0 the world's z is
    // straight up the screen, which is what makes north stay north.
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const vy = v[2] * cp - y1 * sp, vz = v[2] * sp + y1 * cp;
    if (flat) {
        const [x, y] = flatXY(Math.atan2(x1, vz), Math.asin(clamp(vy, -1, 1)));
        return [x, y, 1];
    }
    return [x1, vy, vz];
}

/** The inverse of `rotate` — view space back to the library's own frame. */
export function unrotate(v: Vec3, yaw: number, pitch: number): Vec3 {
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const z = v[1] * cp + v[2] * sp;
    const y1 = v[2] * cp - v[1] * sp;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    return [v[0] * cy + y1 * sy, -v[0] * sy + y1 * cy, z];
}

export interface Projected { x: number; y: number; z: number }

/** A view-space direction to a point on the drawn globe. `z > 0` is the near side. */
export function project(v: Vec3, cx: number, cy: number, R: number): Projected {
    return { x: cx + v[0] * R, y: cy - v[1] * R, z: v[2] };
}

/**
 * Where the yaw and pitch have to be for `u` to face the reader.
 *
 * What "fly to this region" means on a sphere: not a pan, a turn. Solved rather
 * than iterated, so it is one number the camera can ease toward.
 */
export function faceOn(u: Vec3): { yaw: number; pitch: number } {
    // Facing the reader is view-space +z. The yaw that swings `u` onto the
    // world's +y axis is `atan2(x, y)`, which leaves it at (0, h, z); the pitch
    // that lifts that onto +z is then `atan2(z, h)`.
    const h = Math.hypot(u[0], u[1]);
    return { yaw: Math.atan2(u[0], u[1]), pitch: Math.atan2(u[2], h) };
}

/**
 * Where the sheet's camera has to point for the ground to stay under the reader's eye when the
 * sheet's middle moves on screen, at an unchanged scale `R`: what stood at the new middle is
 * turned to face it. Null where that is off the sheet.
 */
export function sameGround(
    cam: { yaw: number; pitch: number }, R: number, was: { cx: number; cy: number }, now: { cx: number; cy: number },
): { yaw: number; pitch: number } | null {
    const at = flatLonLat((now.cx - was.cx) / R, (was.cy - now.cy) / R);
    if (!at) return null;
    const { yaw, pitch } = faceOn(unrotate(viewOfLonLat(at[0], at[1]), cam.yaw, cam.pitch));
    return { yaw: yaw + Math.round((cam.yaw - yaw) / (Math.PI * 2)) * Math.PI * 2, pitch };
}

export interface CapEllipse {
    /** Centre of the projected circle — NOT the projection of the cap's centre:
     *  the circle's own plane sits `cos ρ` of the way out. */
    x: number;
    y: number;
    /** Radial semi-axis — the foreshortened one, pointing away from the globe's
     *  centre on screen. */
    rx: number;
    /** Tangential semi-axis, always the full `R · sin ρ`. */
    ry: number;
    /** Rotation of `rx` from the screen's +x, for `ctx.ellipse`. */
    rotation: number;
    /** How much of the cap faces the reader: `cos` of the angle from the view
     *  axis at its centre. Below zero the whole cap is round the back. */
    facing: number;
}

/**
 * The outline of a spherical cap, under the orthographic projection a globe is
 * drawn in.
 *
 * A circle on a sphere projects to an ELLIPSE, and both of its axes are exact:
 * the tangential one is always `R · sin ρ` (that direction lies in the screen
 * plane and is never foreshortened), and the radial one is `R · sin ρ · |z|`,
 * which is what squashes a cap into a sliver as it reaches the limb. Drawing
 * caps as plain circles — the obvious shortcut — makes every region near the
 * edge of the disc bulge off the planet, which is precisely the tell that a
 * "3D" view is a flat picture with a shadow on it.
 */
export function capEllipse(v: Vec3, cap: number, cx: number, cy: number, R: number): CapEllipse {
    const sin = Math.sin(cap), cos = Math.cos(cap);
    // The radial screen direction: straight out from the centre of the disc.
    // At the exact centre there is no such direction and none is needed — the
    // ellipse is then a circle and the rotation is arbitrary.
    const rotation = Math.atan2(-v[1], v[0]);
    return {
        x: cx + v[0] * cos * R,
        y: cy - v[1] * cos * R,
        rx: sin * R * Math.abs(v[2]),
        ry: sin * R,
        rotation,
        facing: v[2],
    };
}
