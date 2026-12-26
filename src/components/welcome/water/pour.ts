/**
 * The water a reload is done behind (src/reloadWater): it breaks out of the
 * pressed button, runs down the page until that is covered, and runs off over
 * the lower edge once the new page is there.
 *
 * The same sea as the first entry's (scene.ts), with an edge of its own. The
 * button stands high on the page, so it is poured: it opens to the width of the
 * page near the button, and from there one uneven front runs down, foaming. The
 * last of the page it covers is the lower edge, where it also leaves again.
 */
import { ease } from './ease';
import { still, type Frame, type Vessel } from './landing';

const { max, min, pow, sin } = Math;
const mix = (a: number, b: number, k: number) => a + (b - a) * k;

/** Seconds: over the page; off it. */
export const POUR = { enter: .82, leave: .85 };

/** What runs down ahead of the rest. One leads, the others start later and show once they are ahead of the front: side by side they would be legs. */
function tongues(i: number, b: Vessel, wide: boolean): Frame['J'] {
    // when it starts, how long it takes to the lower edge, how it gathers speed, how far it goes aside, how thick it grows
    const all = wide ? [[0, .58, 1.5, -.2, .07], [.08, .62, 1.6, .42, .045], [.14, .62, 1.5, -.55, .045]] : [[0, .58, 1.5, .03, .05], [.1, .52, 1.6, -.2, .045], [.18, .52, 1.45, .13, .03]];
    return all.map(([from, takes, bend, aside, thick]) => {
        const s = max(0, i - from) / takes, r = .012 + thick * min(s, 1.4);
        const out = ease(0, .12, s);
        // broad at its root, thin where it ends: a tube of one width with a round end is no running water
        return [b.x + aside * ease(0, .7, s), b.y - b.y * 1.05 * pow(s, bend), r * mix(1, .45, ease(.1, .6, s)) * out + .001, r * mix(.7, 2, ease(.1, .5, s)) * out + .001];
    });
}

/** `t` seconds after the press on `b`, on a page `asp` as wide as it is high. */
export function pourIn(t: number, b: Vessel, asp: number): Frame {
    // at the press itself it would have no size at all, and the shader divides by that
    const f = still(), i = max(t, .004) / POUR.enter, wide = asp > .8;
    // It leaves the button, opens to the width of the page at once, and from then on it is one front that runs down,
    // as the water runs down when it leaves. All four sides at one speed would be one shape that gets larger: a balloon.
    const since = (from: number, to: number, bend: number) => pow(max(0, i - from) / (to - from), bend);
    const [left, right] = [b.x + asp / 2, asp / 2 - b.x], head = (wide ? .04 + .1 * i : .03 + .06 * i) * ease(0, .12, i);
    // far past the sides, so that the front is nearly flat when it comes to the lower corners
    const aside = 3.2 * since(.08, .86, 1.45), under = 1.62 * since(.1, .98, 1.5), above = 1.3 * since(.08, .5, 1.3);
    f.B = [b.x, b.y]; f.stand = -1;
    f.E = [head + left * aside, head + right * aside, head * 1.15 + b.y * under, .02 * ease(0, .1, i) + (1 - b.y) * above];
    f.size = (f.E[0] + f.E[1] + f.E[2] + f.E[3]) / 4;
    // once the page is covered there is nothing left of them to draw
    if (i < 1.2) f.J = tongues(i, b, wide);
    f.squeeze = 1 + 2.4 * pow(max(0, 1 - i), 2);
    // as dark as it gets by the time a page can change
    f.deep = 1.6 * ease(.25, 1.2, i); f.li = .34 * ease(.55, 1.2, i);
    // a front as wide as the page has room for larger waves
    f.wo = mix(.46, wide ? .5 : .42, ease(.1, .7, i));
    // waves as small as it is at first, that run down faster than it does; foam on the lower edge only
    f.K = [0, ease(.1, .25, i), 1 + .8 * i, max(1, pow((wide ? .6 : .85) / (f.size + .04), .55))];
    f.fa = ease(0, .05, t) * (1 - ease(1, 1.5, i)); f.ff = f.fa * (1 + 1.4 * (1 - ease(.1, .6, i)));
    f.far = max(.75, ease(.05, .9, f.size / (asp + 1) / .4));
    // the mark comes up from under the page's middle
    f.dp = 1 - ease(.5, 1.1, i); f.sink = -.45 * f.dp * f.dp;
    // the water inside runs down too, and comes to rest; the mark is not taken along
    f.D = [0, -.3 * pow(max(0, 1 - i / 1.1), 2)]; f.sink += f.D[1];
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
