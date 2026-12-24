/**
 * How the water comes to the New course button, once it is let go: it closes
 * on it from all four sides at once. All four edges start together and go to
 * the edges of the button, each by the same share of its own way. The scene
 * asks when things happen here and lets `shape` set the frame.
 */
import { ease } from './ease';

const { max, min, pow } = Math;
const mix = (a: number, b: number, k: number) => a + (b - a) * k;

type Four = [number, number, number, number];
/** A box in page heights, y up, x from the middle. */
export interface Vessel { x: number; y: number; w: number; h: number; r: number }

/** What a frame tells the shader; the names are shader.ts's, the values here are the sea at rest over the page. */
export const still = () => ({
    B: [0, 0], E: [1, 1, 1, 1] as Four, D: [0, 0], S: [0, 0], V: 0,
    size: -1, neck: .06, film: 0, stand: 0, squeeze: 1, deep: 0, dim: 0, pu: 0, re: 0, gs: 1,
    K: [0, 0, 1, 1] as Four, J: [0, 1, 2].map(() => [0, 0, 0, 0] as Four), wo: .2, fa: 0, ff: 0, fw: .056, li: .34, dp: 0, dw: 1, sink: 0, far: 1, sd: 1, shade: 1,
});
export type Frame = ReturnType<typeof still>;

/** Where an edge of the water stands: `share` 1 is off the page, 0 the button's own edge. `out` says which way is off: a button under the fold lies past the page's edge itself. */
const edge = (button: number, page: number, out: 1 | -1, share: number) => mix(button, (out < 0 ? min : max)(page, button) + out * max(.32 * Math.abs(page - button), .14), share);

/** Parts of the gathering: when the button's water is on its own and begins to rock, and when its label may come. */
export const OWN = .8, LABEL = .77;

/** How high the water in the button rocks, `y` seconds after the rest of it arrived. The button has its size then: it begins to rock from level, or it would puff up. */
export const rock = (y: number): number => .7 * ease(0, .25, y);

/** `j`: how far through the gathering, past 1 at the end. */
export function shape(f: Frame, b: Vessel, j: number, asp: number): void {
    // slow, then faster, and softly in; the sides run a little ahead, or it would end as a long bar
    const k = min(1, j / OWN), p = pow(k * k * (3 - 2 * k), 1.12), up = 1 - p, across = pow(up, 1.22);
    const left = edge(b.x - b.w, -asp / 2, -1, across), right = edge(b.x + b.w, asp / 2, 1, across), foot = edge(b.y - b.h, 0, -1, up), top = edge(b.y + b.h, 1, 1, up);
    const small = 1 - .5 * ease(OWN, OWN + .1, j), w = (right - left) / 2 * small, h = (top - foot) / 2 * small, lean = -.11 * ease(0, .3, p) * (1 - ease(.55, .97, p));
    f.B = [(left + right) / 2, (top + foot) / 2]; f.E = [w, w, h, h]; f.size = (w + h) / 2; f.wo = .22;
    // the page's corners go early, the button's come last
    f.K = [mix(5, 2.05, ease(0, .42, p)) + 4 * ease(.93, 1, p), Math.sin(lean), Math.cos(lean), pow(max(f.size, .02), -.24)];
    f.pu = .95 * ease(.55, .97, p); f.re = ease(OWN - .1, OWN + .05, j);
    f.stand = -.07 * (1 - ease(OWN - .15, OWN, j));
    // the two are of one size when they meet: a neck between them would swell the button
    f.neck *= 1 - .95 * ease(OWN - .2, OWN - .06, j);
    f.film = .09 * ease(.12, .4, min(1, j)) * (1 - ease(OWN - .12, OWN, j));
    f.ff = f.fa * (1 - ease(OWN - .13, OWN - .01, j));
    f.squeeze = 1 + 1.5 * ease(.05, OWN, j); f.gs = f.squeeze / 2.5;
}
