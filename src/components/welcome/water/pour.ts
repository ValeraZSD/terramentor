/**
 * The water a reload is done behind (src/reloadWater): it breaks out of the
 * pressed button, runs down the page until that is covered, and runs off over
 * the lower edge once the new page is there.
 *
 * The same sea as the first entry's (scene.ts), with an edge of its own. The
 * button stands high on the page and the page is in a hurry, so it runs more
 * down than up and foams from its first moment; it never stands there as a
 * smooth ball.
 */
import { ease } from './ease';
import { still, type Frame, type Vessel } from './landing';

const { max, min, pow, sin } = Math;
const mix = (a: number, b: number, k: number) => a + (b - a) * k;

/** Seconds: over the page; off it. */
export const POUR = { enter: .82, leave: .85 };

/** `t` seconds after the press on `b`, on a page `asp` as wide as it is high. */
export function pourIn(t: number, b: Vessel, asp: number): Frame {
    const f = still(), i = t / POUR.enter, run = i * i * 1.22 / (i + .22);
    // how far it has to go from here; it runs on past an edge that is near
    const [left, right, down, up] = [b.x + asp / 2, asp / 2 - b.x, b.y, 1 - b.y], big = max(left, right, down, up);
    f.E = [max(left, big * .6), max(right, big * .6), max(down, big * .55), max(up, big * .4)];
    // it falls before it spreads
    const thin = mix(.62, 1, ease(.1, .75, i));
    const mean = (f.E[0] + f.E[1] + f.E[2] + f.E[3]) / 4;
    f.E[0] *= thin; f.E[1] *= thin; f.E[3] *= thin;
    f.B = [b.x, b.y]; f.stand = -1; f.size = mean * 1.55 * min(run, 1.4) + .03 * ease(0, .1, t);
    f.squeeze = 1 + 2.4 * pow(max(0, 1 - i), 2);
    // as dark as it gets by the time a page can change
    f.deep = 1.6 * ease(.25, 1.2, i); f.li = .34 * ease(.55, 1.2, i);
    // waves as small as it is at first, and its lower edge in more than one tongue
    const wide = asp > .8;
    f.wo = mix(.46, wide ? .3 : .32, ease(.1, .7, i)) * (1 - (wide ? .5 : .2) * ease(.5, .8, i));
    // they run down faster than it grows, or it would be one shape that gets larger
    f.K = [0, .7, 1 + .8 * i, max(1, pow((wide ? .6 : .85) / (f.size + .04), .55))];
    f.fa = ease(0, .05, t) * (1 - ease(1, 1.5, i)); f.ff = f.fa * (1 + 1.4 * (1 - ease(.1, .6, i)));
    f.far = max(.75, ease(.05, .9, f.size / mean));
    // the mark comes up from under the page's middle
    f.dp = 1 - ease(.36, 1.1, i); f.sink = -.45 * f.dp * f.dp;
    f.sd = mix(.35, 1, ease(.9, 1.3, i));
    return f;
}

/** `x` seconds after it was let go. The mark goes down with the water and under it. */
export function pourOut(x: number, light: boolean): Frame {
    const f = still(), i = min(1, x / POUR.leave), rock = ease(0, .3, i) * (1 - .75 * ease(.45, 1, i)), fall = pow(i, 1.7);
    f.B = [0, -.17]; f.E = [1, 1, 9, 9]; f.neck = .01;
    f.stand = 1.16 - 1.24 * fall; f.V = .095 * ease(0, .25, i);
    f.S = [.16 * rock * sin(1.2 + x * 2.6), .08 * rock * sin(x * 5.2)];
    f.D = [0, .4 * fall];
    // the mark stays under the edge, whole: it is taken along as soon as that comes near
    const deepest = .82 - 1.24 * fall, own = .56 - .4 * fall, near = max(0, .16 - Math.abs(own - deepest)) / .16;
    f.sink = min(own, deepest) - near * near * .04 - own;
    f.fa = ease(0, .12, i); f.ff = f.fa * 1.25; f.film = .1 * ease(.1, .4, i);
    f.deep = 1.6 * (1 - ease(.2, 1, i)); f.li = mix(.7, .12, ease(0, .4, i));
    // white foam before a white page is seen by the shade it throws
    f.shade = light ? 2 : 1; f.sd = 1;
    return f;
}
