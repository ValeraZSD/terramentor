/**
 * How far the water has drifted, at any moment of a reload.
 *
 * The page that is left, the page that comes and the workers that draw for
 * them all work it out from the same few numbers, so the water runs on where it
 * was. It nearly holds its breath while one page takes the place of the other:
 * nothing can be drawn for a moment there, and water in full drift would jump.
 */
export interface Pace {
    /** The second of the film this was written in, and how far the water was. */
    t: number;
    flow: number;
    /** How fast it ran, how fast it is to run, and the seconds that takes. */
    from: number;
    to: number;
    over: number;
}
export const START: Pace = { t: 0, flow: 0, from: 1, to: 1, over: 1 };
/** While the pages change places. */
export const HELD = .3;

const part = (p: Pace, t: number) => Math.max(0, t - p.t) / p.over;
/** The way a smooth step from 0 to 1 has come after `u`, and then on at 1. */
const way = (u: number) => (u < 1 ? u * u * u - u * u * u * u / 2 : u - .5);

export const flowAt = (p: Pace, t: number): number => {
    const x = Math.max(0, t - p.t);
    return p.flow + p.from * x + (p.to - p.from) * p.over * way(part(p, t));
};
export const rateAt = (p: Pace, t: number): number => {
    const u = Math.min(1, part(p, t));
    return p.from + (p.to - p.from) * u * u * (3 - 2 * u);
};
/** From `t` on it runs `to` as fast, `over` seconds later; what it has come so far stays. */
export const turn = (p: Pace, t: number, to: number, over: number): Pace => ({ t, flow: flowAt(p, t), from: rateAt(p, t), to, over });
