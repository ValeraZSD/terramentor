/**
 * The water a reload is done behind (src/reloadWater): it breaks out of the
 * pressed button, runs down the page until that is covered, and runs off over
 * the lower edge once the new page is there.
 *
 * The same sea as the first entry's (scene.ts), with an edge of its own. The
 * button stands high on the page, so it is poured: it falls out of the button in
 * one sheet with an uneven foot, lands, and spreads and rises from there. It
 * foams from its first moment and never stands there as a smooth ball.
 */
import { ease } from './ease';
import { still, type Frame, type Vessel } from './landing';

const { max, min, pow, sin } = Math;
const mix = (a: number, b: number, k: number) => a + (b - a) * k;

/** Seconds: over the page; off it. */
export const POUR = { enter: .82, leave: .85 };

/** What falls out of the button ahead of the rest. Each goes its own way at its own speed, faster and faster: the one that leads at first is overtaken. */
function tongues(i: number, b: Vessel, wide: boolean): Frame['J'] {
    // when it starts, how long it takes to the lower edge, how it gathers speed, how far it goes aside, how thick it grows
    const all = wide ? [[0, .54, 1.5, -.09, .055], [.03, .46, 1.6, .17, .06], [.06, .49, 1.45, -.28, .065]] : [[0, .54, 1.5, -.07, .036], [.03, .47, 1.6, .1, .036], [.06, .52, 1.45, -.24, .044]];
    return all.map(([from, takes, bend, aside, thick]) => {
        const s = max(0, i - from) / takes, r = .012 + thick * min(s, 1.4);
        return [b.x + aside * ease(0, .7, s), b.y - b.y * 1.05 * pow(s, bend), r * ease(0, .12, s) + .001, r * mix(.5, .9, ease(.1, .5, s)) * ease(0, .12, s) * (1 + 1.6 * ease(.3, .56, i)) + .001];
    });
}

/** `t` seconds after the press on `b`, on a page `asp` as wide as it is high. */
export function pourIn(t: number, b: Vessel, asp: number): Frame {
    const f = still(), i = t / POUR.enter, wide = asp > .8;
    // It falls, lands, and only then spreads and piles up: its heart goes down the page, and each of its four
    // sides has its own time. One size for all four would be one shape that gets larger, and that is a balloon.
    const since = (from: number, to: number, bend: number) => pow(max(0, i - from) / (to - from), bend), far = 1.6;
    const [left, right, floor] = [b.x + asp / 2, asp / 2 - b.x, b.y * (wide ? .12 : .2)];
    const heart = mix(b.y, floor, pow(min(1, i / .46), 1.6)), head = (wide ? .04 + .15 * i : .035 + .09 * i) * ease(0, .12, i);
    const aside = since(.16, .92, 1.7), under = since(.26, .92, 1.3), rise = since(.38, .95, 1.4);
    f.B = [b.x, heart]; f.stand = -1;
    f.E = [head + left * far * aside, head + right * far * aside, head * 1.15 + heart * far * under,
        // its top stays at the button until it has landed
        .02 * ease(0, .1, i) + (b.y - heart) * mix(.4, .6, ease(.34, .58, i)) + (1 - heart) * far * rise];
    f.size = (f.E[0] + f.E[1] + f.E[2] + f.E[3]) / 4;
    // once the page is covered there is nothing left of them to draw
    if (i < 1.2) f.J = tongues(i, b, wide);
    f.squeeze = 1 + 2.4 * pow(max(0, 1 - i), 2);
    // as dark as it gets by the time a page can change
    f.deep = 1.6 * ease(.25, 1.2, i); f.li = .34 * ease(.55, 1.2, i);
    // waves as small as it is at first, and its lower edge in more than one tongue
    f.wo = mix(.46, wide ? .3 : .32, ease(.1, .7, i)) * (1 - (wide ? .5 : .2) * ease(.5, .8, i));
    // they run down faster than it grows, or it would be one shape that gets larger
    // its shoulders are bare while it falls, and foam when they rise
    f.K = [0, .7 * ease(.2, .4, i) * (1 - ease(.45, .6, i)), 1 + .8 * i, max(1, pow((wide ? .6 : .85) / (f.size + .04), .55))];
    f.fa = ease(0, .05, t) * (1 - ease(1, 1.5, i)); f.ff = f.fa * (1 + 1.4 * (1 - ease(.1, .6, i)));
    f.far = max(.75, ease(.05, .9, f.size / (asp + 1) / .4));
    // the mark comes up from under the page's middle
    f.dp = 1 - ease(.36, 1.1, i); f.sink = -.45 * f.dp * f.dp;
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
