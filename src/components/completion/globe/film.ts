/**
 * What is on the screen at any second of the walk: the globe, the ring round it,
 * the tick it grows out of, and how far the summary has come up. Numbers only,
 * so the screen paints them and nothing here needs one.
 */
import { globeRadius, project, TICK_RADIUS, type Director, type Home, type Stage } from './camera';
import type { Look } from './paint';
import { filling, travelled, type Plan } from './plan';
import { badgeAt } from './ring';
import { pointAt } from './route';
import { clamp, ease, mix, settle, turn } from './sphere';
import type { Caption } from './words';

export interface Moment {
    look: Look;
    /** The globe on the screen. */
    x: number;
    y: number;
    r: number;
    /** The tick whose ring becomes the globe's rim: how strong, and how many times its size. */
    tick: number;
    tickScale: number;
    /** How far the ring of days has grown. */
    ring: number;
    /** How far the summary has come up. */
    words: number;
    /** The course's icon and the two dates under the globe, and how far they are from their place. */
    badge: number;
    dates: number;
    shift: { x: number; y: number };
    /** How much of the words in the sky a skip has left. */
    sky: number;
}

/** The summary's place, so that it never comes up under the globe. */
export interface TextBox { left: number; top: number; right: number }

export interface Film {
    /** The moment at second `t`; `skipped` is the seconds since the reader skipped, or -1. */
    at: (t: number, skipped?: number) => Moment;
    /** The finished picture, as it stays. */
    still: Moment;
    /** The last second at which anything changes. */
    over: number;
}

/** Seconds a skip takes to settle. */
export const SKIPPING = 0.75;
/**
 * How far a frame takes a skip: as far as the film, which slows down where a frame is
 * dropped. A frame of over a tenth of a second counts whole, as the buttons wait for the end.
 */
export const skipStep = (filmStep: number, frameMs: number): number => (frameMs > 100 ? frameMs / 1000 : filmStep);

/** Nothing moves any more. A skip still running has the last word: its end gives the buttons back. */
export const atRest = (film: Pick<Film, 'over'>, t: number, skip: number): boolean => skip < 0 && t >= film.over;
/** One slow turn, when part of the course lies on the far side. */
const TURN = 16;
const FAR_SIDE = 0.12;

export function filmOf(plan: Plan, director: Director, stage: Stage, home: Home, text: TextBox): Film {
    const { start, end, pull, secs, lineWidth, route } = plan;
    const total = route.stops[route.stops.length - 1];
    const badge = badgeAt(home.r);

    // The summary waits until the globe is out of its way.
    const clear = (t: number) => {
        const F = director.frame(director.pose(t));
        const { x, y } = project(F, [0, 0, 0]);
        const r = globeRadius(F) * 1.05;
        if (!stage.wide) return y + r < text.top + 2;
        return home.x < text.left ? x + r < text.left + 8 : x - r > text.right - 8;
    };
    let textAt = secs - 0.6;
    for (let t = pull; t < secs - 0.6; t += 1 / 60) if (clear(t)) { textAt = t - 0.06; break; }
    textAt = Math.max(textAt, secs - 1.1);

    const turnFrom = secs + 0.5;
    const turns = director.hidden > FAR_SIDE;

    const at = (t: number, skipped = -1): Moment => {
        const e = skipped < 0 ? 0 : settle(skipped / 0.27);
        const late = skipped < 0 ? 0 : ease(0.15, 0.38, skipped);
        let pose = director.pose(t);
        if (e) pose = director.blend(pose, director.end, e);
        else if (turns && t > turnFrom) {
            pose = { ...pose, at: turn(pose.at, director.up, 2 * Math.PI * ease(turnFrom, turnFrom + TURN, t)) };
        }
        const F = director.frame(pose);
        const { x, y } = project(F, [0, 0, 0]);
        const r = globeRadius(F);
        const s = travelled(plan, t);
        const home2 = mix(ease(pull, pull + 1.8, t), 1, e);
        const live = (1 - e) * ease(start - 0.3, start + 0.1, t) * (1 - ease(end + 0.02, end + 0.4, t));
        const wave = clamp((t - end - 0.3) / 1.05, 0, 1);
        const words = mix(ease(textAt, secs, t), 1, late);
        const drop = badge.y * (r / home.r - 1);
        const near = 1 - ease(4, 12, Math.abs(y - home.y + drop));
        return {
            look: {
                ...F,
                all: mix(ease(0, 0.07, t), 1, e),
                cover: mix(ease(0.06, 0.42, t), 1, e),
                rest: home2, now: t, done: e,
                head: mix(s, total, e) + (s >= total - 1e-5 ? 0.01 + Math.max(0, t - end) : e * 0.02),
                // Once the line is home the light it left goes on fading.
                fill: filling(plan, t) + Math.max(0, t - end),
                headAt: pointAt(route, s),
                glow: live,
                lamp: live * (1 - ease(end, end + 0.14, t)),
                lampSize: mix(stage.wide ? 26 : 24, 14, home2),
                least: mix(1.6, clamp(r * lineWidth, 0.7, 1.4), home2),
                wave: mix(wave ** 1.2 * 2.6 - 0.01, 3, e),
                waveOn: ease(0, 0.12, wave) * (1 - ease(0.55, 1, wave)) * (1 - e),
            },
            x, y, r,
            tick: (1 - e) * (1 - ease(0.05, 0.5, t)),
            tickScale: r / TICK_RADIUS,
            ring: mix(ease(textAt - 0.34, secs - 0.1, t), 1, e),
            words,
            badge: ease(0.1, 0.6, words) * near,
            dates: ease(0.4, 0.9, words) * near,
            shift: { x: x - home.x, y: y - home.y + drop },
            sky: clamp(1 - 3 * e, 0, 1),
        };
    };
    return { at, still: at(secs, SKIPPING), over: turns ? turnFrom + TURN : secs };
}

/** How strongly a line in the sky shows at second `t`, and how far it has slid, 1 up to -1. */
export function captionAt({ from, to, cutIn, cutOut }: Caption, t: number): { shown: number; slide: number } {
    const up = cutIn ? Number(t >= from) : ease(from, from + 0.12, t);
    const gone = cutOut ? Number(t >= to) : ease(to - 0.11, to - 0.01, t);
    return { shown: up * (1 - gone), slide: 1 - up - gone };
}

/** The count, and the line that explains the picture while the walk has only begun. */
export const countShown = ({ start, end, linger }: Plan, t: number) =>
    ease(start - 0.1, start + 0.15, t) * (1 - ease(end + linger - 0.11, end + linger - 0.01, t));
/** A short film, or one with nothing to walk, does not stop to explain itself. */
export const explains = ({ brief, steps }: Plan): boolean => !brief && steps.length > 1;
export function hintShown(plan: Plan, t: number): number {
    if (!explains(plan)) return 0;
    const { start, end, others } = plan;
    // Six seconds to read it in, or until the last topics have lit.
    const until = Math.max(start + (others ? 3.9 : 2.9), Math.min(start + 6, end + 0.6));
    return ease(start - 0.05, start + 0.2, t) * (1 - ease(until, until + 0.3, t));
}
