/**
 * How the water comes to the New course button, once it is let go.
 *
 * Two ways, by the shape of the page. On a tall one the button is almost as
 * wide as the page, so the whole sea draws together into it. On a wide one the
 * button is a tenth of the page, and a sea that shrank to it would come loose
 * from both sides and end as a blue bar: there it drains off below, and the
 * button keeps what stood in it. The scene knows neither: it asks `marks` when
 * things happen and lets `shape` set the frame.
 */
import { ease } from './ease';

const { max, min, pow } = Math;
const mix = (a: number, b: number, k: number) => a + (b - a) * k;

type Four = [number, number, number, number];
/** A box in page heights, y up, x from the middle. */
export interface Vessel { x: number; y: number; w: number; h: number; r: number }

/** What a frame tells the shader; the names are shader.ts's, the values here are the sea at rest over the page. */
export const still = () => ({
    B: [0, 0], E: [1, 1, 1, 1] as Four, D: [0, 0], S: [0, 0, 0], P: [0, 1, 0], R: [0, 0], Z: [0, 0, 0, 0] as Four, V: 0,
    size: -1, neck: .06, film: 0, stand: 0, squeeze: 1, deep: 0, dim: 0, kept: 0, pu: 0, re: 0, gs: 1,
    fa: 0, ff: 0, fw: .056, li: .34, dp: 0, dw: 1, sink: 0, far: 1,
});
export type Frame = ReturnType<typeof still>;

export interface Landing {
    /** Parts of the gathering: when the button's water begins to show, when it is on its own, when its label may come. */
    marks(b: Vessel): { first: number; own: number; label: number };
    /** The button's water begins to rock this part before it is on its own. */
    early: number;
    /** `j`: how far through the gathering, past 1 at the end; `y`: seconds since the rocking began. */
    shape(f: Frame, b: Vessel, j: number, y: number, asp: number): void;
}

/** How high the falling sea stands, `i` of the way through the gathering, and when it has come down to a height. */
const FALL = 1.74, BEND = 1.55, FROM = 1.24;
const level = (i: number) => FROM - FALL * pow(i, BEND);
const downAt = (y: number) => pow(max(0, FROM - y) / FALL, 1 / BEND);

/** A tall page: the sea draws together, from above and from below, into the button. */
export const PULL: Landing = {
    early: 0,
    marks({ y, h }) {
        const foot = y - h, first = downAt(foot - .6 * h), own = first + .15 + .21 * max(0, foot);
        return { first, own, label: own };
    },
    shape(f, b, j, y, asp) {
        const i = min(1, j), top = b.y + b.h, foot = b.y - b.h, side = b.x > .2 ? -1 : 1, { first, own } = this.marks(b);
        const start = first - .14, span = own - start, k = max(0, (j - start) / span), k1 = min(1, k), past = min(.4, k - k1), smooth = k1 * k1 * (3 - 2 * k1);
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

/** A wide page: the sea drains off below, and the button keeps what stood in it. */
export const DRAIN: Landing = {
    early: .05,
    marks({ y, h }) {
        const own = downAt(y - h) + .06;
        // its label comes while the piece is still coming free: never an empty shape
        return { first: downAt(y + h), own, label: own - .06 };
    },
    shape(f, b, j) {
        const i = min(1, j), { first, own } = this.marks(b);
        f.P = [level(j), 1, 1]; f.kept = 1 - ease(own - .06, own + .08, j); f.re = ease(first - .1, first, j);
        f.stand = .004 * ease(0, .5, i) * (1 - ease(own, own + .25, j));
        f.film = .11 * ease(.12, .4, i) * (1 - ease(.8, .95, j));
        f.squeeze = 1 + 1.1 * ease(first - .1, .92, j); f.gs = 1 - .35 * f.kept;
        f.D[1] += .82 * (f.squeeze - 1);
    },
};
