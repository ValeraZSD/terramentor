/**
 * Vectors on a unit sphere, and the easing curves, for the walk drawn when a
 * course is finished. Plain arithmetic: runs in the page, in a worker and in Node.
 */
import { cross3, dot3, unit3, type Vec3 } from '../../atlas/globeProjection';
import { clamp } from '../../../utils/clamp';

export type { Vec3 };
export { clamp };
export const dot = dot3;
export const cross = cross3;
export const unit = unit3;

export const DEG = Math.PI / 180;
export const mix = (a: number, b: number, k: number) => a + (b - a) * k;
export const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
/**
 * The angle between two places. Not an arc cosine: that one makes a hundredth of a
 * radian out of a rounding error, and the line would take a step for a stride.
 */
export const angle = (a: Vec3, b: Vec3) => Math.atan2(length(cross(a, b)), dot(a, b));

/** 0 before `from`, 1 after `to`, with no corner at either end. */
export function ease(from: number, to: number, x: number): number {
    const u = clamp((x - from) / (to - from), 0, 1);
    return u * u * u * (u * (6 * u - 15) + 10);
}
/** Fast at first, then settling. */
export const settle = (x: number) => 1 - (1 - clamp(x, 0, 1)) ** 3;

/** The point a share `k` of the way along the great circle from `a` to `b`. */
export function slerp(a: Vec3, b: Vec3, k: number): Vec3 {
    const w = angle(a, b);
    const s = Math.sin(w);
    if (s < 1e-5) return unit(add(scale(a, 1 - k), b, k));
    return add(scale(a, Math.sin((1 - k) * w) / s), b, Math.sin(k * w) / s);
}

/** `v` turned by `by` radians about the unit vector `axis`. */
export const turn = (v: Vec3, axis: Vec3, by: number): Vec3 =>
    add(add(scale(v, Math.cos(by)), cross(axis, v), Math.sin(by)), axis, dot(axis, v) * (1 - Math.cos(by)));

/** `v` carried along by the rotation that takes `from` to `to`. */
export function carry(from: Vec3, to: Vec3, v: Vec3): Vec3 {
    const axis = cross(from, to);
    const s = length(axis);
    return s < 1e-6 ? v : turn(v, scale(axis, 1 / s), Math.atan2(s, dot(from, to)));
}

/** The direction in the ground at `at` that leads toward `to`. */
export const toward = (at: Vec3, to: Vec3): Vec3 => unit(add(to, at, -dot(to, at)));

/** The middle of some places, on the sphere. */
export const middle = (points: Iterable<Vec3>): Vec3 => {
    let sum: Vec3 = [0, 0, 1e-6];
    for (const p of points) sum = add(sum, p);
    return unit(sum);
};

export const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
