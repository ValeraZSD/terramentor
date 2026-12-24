/**
 * How the water comes to the New course button, once it is let go.
 *
 * Two ways, by the shape of the page. On a tall one the button is almost as
 * wide as the page, so the sea draws together from above and from below. On a
 * wide one the button is a tenth of the page: there the water closes on it from
 * all four sides at once. The scene knows neither: it asks `marks` when things
 * happen and lets `shape` set the frame.
 */
import { ease } from './ease';

const { exp, max, min, pow } = Math;
const mix = (a: number, b: number, k: number) => a + (b - a) * k;

type Four = [number, number, number, number];
/** A box in page heights, y up, x from the middle. */
export interface Vessel { x: number; y: number; w: number; h: number; r: number }

/** What a frame tells the shader; the names are shader.ts's, the values here are the sea at rest over the page. */
export const still = () => ({
    B: [0, 0], E: [1, 1, 1, 1] as Four, D: [0, 0], S: [0, 0, 0], P: [0, 1, 0], R: [0, 0], Z: [0, 0, 0, 0] as Four, V: 0,
    size: -1, neck: .06, film: 0, stand: 0, squeeze: 1, deep: 0, dim: 0, pu: 0, re: 0, gs: 1,
    K: [0, 0, 1, 1] as Four, wo: .2, fa: 0, ff: 0, fw: .056, li: .34, dp: 0, dw: 1, sink: 0, far: 1,
});
export type Frame = ReturnType<typeof still>;

export interface Landing {
    /** The water in the button, `y` seconds after the rest of it arrived: how high it rocks, and how high it stands. */
    rock(y: number): [number, number];
    /** Parts of the gathering: when the button's water is on its own and begins to rock, and when its label may come. */
    marks(b: Vessel): { own: number; label: number };
    /** `j`: how far through the gathering, past 1 at the end; `y`: seconds since the rocking began. */
    shape(f: Frame, b: Vessel, j: number, y: number, asp: number): void;
}

/** On a tall page: how high the falling sea stands, `i` of the way through the gathering, and when it has come down to a height. */
const FALL = 1.74, BEND = 1.55, FROM = 1.24;
const level = (i: number) => FROM - FALL * pow(i, BEND);
const downAt = (y: number) => pow(max(0, FROM - y) / FALL, 1 / BEND);

/** The falling sea has just passed the button. */
const passes = ({ y, h }: { y: number; h: number }) => downAt(y - 1.6 * h);

/** A tall page: the sea draws together, from above and from below, into the button. */
export const PULL: Landing = {
    rock: (y) => [ease(-.2, .06, y), .3 * ease(-.22, 0, y) * exp(-max(0, y) * 7)],
    marks({ y, h }) {
        const own = passes({ y, h }) + .15 + .21 * max(0, y - h);
        return { own, label: own };
    },
    shape(f, b, j, y, asp) {
        const i = min(1, j), top = b.y + b.h, foot = b.y - b.h, side = b.x > .2 ? -1 : 1, { own } = this.marks(b);
        const start = passes(b) - .14, span = own - start, k = max(0, (j - start) / span), k1 = min(1, k), past = min(.4, k - k1), smooth = k1 * k1 * (3 - 2 * k1);
        const high = level(start), speed = -FALL * BEND * pow(start, BEND - 1) * span;
        const upper = k > 0 ? mix(high, top + .006, smooth) + speed * k1 * (1 - k1) * (1 - k1) - past : level(j), lower = mix(-.14, foot - .006, pow(k1, 1.25)) + past;
        f.P = [upper, 3, 1]; f.R = [f.R[0] * (1 - .94 * ease(.5, 1, k1)), f.R[1] * (1 - ease(.5, .95, k1))];
        f.Z = [lower, .16 * side * ease(0, .5, k1) * (1 - ease(.6, 1, k1)), .22 * ease(0, .3, k1) * (1 - .95 * ease(.55, 1, k1)),
            b.w * 1.02 + (asp * .5 + .5) * (1 - pow(max(0, (k1 - .35) / .65), 1.7))];
        f.pu = .95 * ease(.15, .75, k1); f.re = ease(own - .085, own + .005, j);
        f.stand = -.07 * (1 - ease(own - .07, own, j)) + .008 * ease(own - .03, own, j) * (1 - ease(own, own + .25, j));
        f.film = .11 * ease(.12, .4, i) * (1 - ease(own - .1, own + .1, j)) * (1 - ease(0, .04, y));
        f.squeeze = 1 + 1.1 * ease(.02, .95, i); f.gs = f.squeeze / 2.1;
    },
};

/** Where an edge of the water stands: `share` 1 is off the page, 0 the button's own edge. */
const edge = (button: number, page: number, share: number) => mix(button, page + Math.sign(page - button) * max(.32 * Math.abs(page - button), .14), share);

/** A wide page: all four edges start together and go to the edges of the button, each by the same share of its own way. */
export const CLOSE: Landing = {
    // the button has its size when the water is in: it begins to rock from level, or it would puff up
    rock: (y) => [.7 * ease(0, .25, y), 0],
    marks: () => ({ own: .8, label: .77 }),
    shape(f, b, j, y, asp) {
        // slow, then faster, and softly in; the sides run a little ahead, or it would end as a long bar
        const { own } = this.marks(b), k = min(1, j / own), p = pow(k * k * (3 - 2 * k), 1.12), up = 1 - p, across = pow(up, 1.22);
        const left = edge(b.x - b.w, -asp / 2, across), right = edge(b.x + b.w, asp / 2, across), foot = edge(b.y - b.h, 0, up), top = edge(b.y + b.h, 1, up);
        const small = 1 - .5 * ease(own, own + .1, j), w = (right - left) / 2 * small, h = (top - foot) / 2 * small, lean = -.11 * ease(0, .3, p) * (1 - ease(.55, .97, p));
        f.B = [(left + right) / 2, (top + foot) / 2]; f.E = [w, w, h, h]; f.size = (w + h) / 2; f.wo = .22;
        // the page's corners go early, the button's come last
        f.K = [mix(5, 2.05, ease(0, .42, p)) + 4 * ease(.93, 1, p), Math.sin(lean), Math.cos(lean), pow(max(f.size, .02), -.24)];
        f.pu = .95 * ease(.55, .97, p); f.re = ease(own - .1, own + .05, j);
        f.stand = -.07 * (1 - ease(own - .15, own, j));
        // the two are of one size when they meet: a neck between them would swell the button
        f.neck *= 1 - .95 * ease(own - .2, own - .06, j);
        f.film = .09 * ease(.12, .4, min(1, j)) * (1 - ease(own - .12, own, j));
        f.ff = f.fa * (1 - ease(own - .13, own - .01, j));
        f.squeeze = 1 + 1.5 * ease(.05, own, j); f.gs = f.squeeze / 2.5;
    },
};
