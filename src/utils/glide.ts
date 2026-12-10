/**
 * A value that glides to where it is sent instead of jumping there: a
 * critically damped spring, stepped once per animation frame.
 *
 * Why a spring and not a CSS transition or a fixed-length ease: the target
 * moves while the value is still on its way (a slider dragged back and forth,
 * an arrow key held down). A spring keeps its speed when the target changes, so
 * a wiggle bends the motion instead of restarting it, and it never overshoots
 * (critically damped), so a setting never shows a value past the one chosen.
 * Each step takes the real time since the last frame, so a slow or dropped
 * frame moves the value further instead of making it stutter.
 *
 * The step is the usual closed-form approximation of that spring, the one game
 * engines use to make a camera follow (Unity's `SmoothDamp`).
 */

/** How long a glide takes to cover most of the way, in seconds. Short enough
 *  that a drag feels held, long enough that a 5% stop reads as motion. */
export const GLIDE_TIME = 0.09;

export interface Glide { value: number; velocity: number }

/** One frame of the spring: where `g` is after `dt` seconds on its way to `target`. */
export function glideStep(g: Glide, target: number, dt: number, smoothTime = GLIDE_TIME): Glide {
    // A frame's time can read a hair negative (a frame stamped before the glide
    // began) or long (a tab in the background): kept to 0 to 100 ms.
    dt = Math.max(0, Math.min(dt, 0.1));
    const omega = 2 / smoothTime;
    const x = omega * dt;
    const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const change = g.value - target;
    const temp = (g.velocity + omega * change) * dt;
    let value = target + (change + temp) * decay;
    let velocity = (g.velocity - omega * temp) * decay;
    // Never past the target: the step's approximation can overshoot by a hair
    // on a long frame, and a value past the chosen one would show.
    if ((target - g.value > 0) === (value > target)) { value = target; velocity = 0; }
    return { value, velocity };
}

/** Close enough to rest that one more frame would not show: within `eps` of
 *  the target and barely moving. */
export function glideSettled(g: Glide, target: number, eps = 0.02): boolean {
    return Math.abs(g.value - target) < eps && Math.abs(g.velocity) < eps * 10;
}
