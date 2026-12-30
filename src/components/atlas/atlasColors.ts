/**
 * The colours the atlas is painted from: a hue per course, and the ladder that
 * hue climbs as topics are proven.
 *
 * Colour carries TWO things. The hue is the app's own colour for the whole map,
 * or each course's (the switch above the colour key), and how strong it is says
 * how much is proven, in both. How a country and its circles use the ladder is
 * `cityLook.ts`.
 *
 * Dark mode is not an inversion of light: each theme has its own steps, because
 * a fill has to be visible against what it is drawn on at BOTH ends of the
 * ladder, and the two pages are at opposite ends of the range.
 *
 * Two things keep course colours honest rather than merely colourful:
 *
 * **Hues are SEPARATED, not taken as stored.** Courses often share a colour
 * exactly or sit on neighbouring blues, so the authored hue is a STARTING
 * POSITION that is pushed apart until neighbours are far enough to read as
 * different, keeping each course as close to its own colour as the wheel allows
 * and keeping the ORDER of the hues, so relationships the learner chose survive.
 *
 * **A shared country belongs to its main course.** It takes that course's hue, a
 * little softer the more the others pull against it. The mean of a green course
 * and a purple one is a colour no course has, and on a coloured sea those greys
 * read as dirty land.
 */
import { hexToRgb, rgbToHsl, hslToRgb, relLum } from '../../utils/color';
import type { AtlasColorMode } from '../../types';

export type { AtlasColorMode };

/**
 * The five rungs, as RELATIVE LUMINANCE, how bright the colour comes out, not
 * as HSL lightness: at one lightness a saturated yellow-green is ten times
 * brighter than a saturated indigo, and an untouched green course would outshine
 * another course's proven one. Solving for the lightness each hue needs makes
 * "stronger = more proven" true BETWEEN courses, which is the only place it is
 * read: deeper on a light page, brighter on a dark one, away from the sea on
 * both. The light ladder starts where a white circle stands 3:1 off it
 * (`PROOF_LUMINANCE`): on paler land the points of light are lost.
 */
const RUNGS = {
    dark: [0.075, 0.11, 0.19, 0.34, 0.62],
    light: [0.27, 0.228, 0.185, 0.155, 0.1],
};
/**
 * How much of its own hue a rung shows. Strength climbs with proof beside
 * brightness, so the most vivid thing on the map is never the part nobody has
 * touched. A light page keeps more of it: a weak colour there is a dirty one.
 */
const CHROMA = {
    dark: [0.55, 0.62, 0.75, 0.9, 1],
    light: [0.7, 0.8, 0.92, 1, 1],
};

/** The luminance of land with nothing proven, in either colour mode. */
export const GLOBE_PALEST = { light: RUNGS.light[0], dark: RUNGS.dark[0] };

/** The app's own colour as a hue, so both colour modes climb one ladder. */
export function accentHue(accentHex: string): CourseHue {
    const rgb = hexToRgb(accentHex) || [3, 105, 161];
    const [h, s] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
    return { h, s: Math.max(s, 0.5) };
}

/**
 * The colour of hue `h` at saturation `s` whose relative luminance is
 * `target` — found by bisecting HSL lightness, which luminance is monotone in
 * (L = 0 is black and L = 1 is white for every hue, so every target in between
 * is reachable).
 *
 * Memoised: a replay asks again for every country it fills, and the answers
 * repeat, one course's hue at one rung being one colour.
 */
const solved = new Map<string, string>();
export function fillAtLuminance(h: number, s: number, target: number): string {
    const key = `${h.toFixed(4)}|${s.toFixed(3)}|${target}`;
    const hit = solved.get(key);
    if (hit) return hit;
    let lo = 0, hi = 1;
    for (let i = 0; i < 16; i++) {
        const mid = (lo + hi) / 2;
        if (relLum(hslToRgb(h, s, mid)) < target) lo = mid; else hi = mid;
    }
    const css = `rgb(${hslToRgb(h, s, (lo + hi) / 2).join(', ')})`;
    solved.set(key, css);
    return css;
}

/**
 * How far apart two courses' hues must sit before they read as two courses.
 * ~26°, which is about where adjacent categorical hues stop being confusable.
 * Above roughly fourteen courses this cannot be honoured and the gap shrinks to
 * whatever the wheel has left — which is the point at which the legend, not the
 * colour, is doing the identifying.
 */
const MIN_HUE_GAP = 1 / 14;
/** A course whose colour is a grey still needs a hue to be told apart by. */
const MIN_COURSE_SAT = 0.55;

export interface CourseHue {
    /** 0..1 around the wheel. */
    h: number;
    s: number;
}

/**
 * A hue per project, far enough apart to tell apart.
 *
 * Deterministic in the input, and the input is ordered by project id by the
 * caller, so the same library always draws the same colours — the atlas's
 * determinism claim covers this the way it covers the layout.
 */
export function courseHues(
    projects: { id: number; color: string | null }[],
): Map<number, CourseHue> {
    const seen = new Map<number, { id: number; h: number; s: number }>();
    for (const p of [...projects].sort((a, b) => a.id - b.id)) {
        if (seen.has(p.id)) continue;
        const rgb = hexToRgb(p.color || '') || null;
        const [h, s] = rgb ? rgbToHsl(rgb[0], rgb[1], rgb[2]) : [0, 0, 0.5];
        seen.set(p.id, {
            id: p.id,
            // No colour, or a grey one: spread by id rather than piling every
            // such course onto hue 0. The golden angle keeps successive ids far
            // apart instead of adjacent.
            h: rgb && s > 0.05 ? h : (p.id * 0.381966) % 1,
            s: Math.max(s, MIN_COURSE_SAT),
        });
    }

    const list = [...seen.values()].sort((a, b) => a.h - b.h || a.id - b.id);
    const n = list.length;
    const out = new Map<number, CourseHue>();
    if (n === 0) return out;

    // The largest gap that fits, capped at the one worth having.
    const gap = Math.min(MIN_HUE_GAP, 1 / n);
    const placed = list.map(c => c.h);
    for (let i = 1; i < n; i++) placed[i] = Math.max(placed[i], placed[i - 1] + gap);
    // Pushing forward can run the last one into the first one the long way
    // round. Nothing local fixes that, so the whole ring is spaced evenly —
    // the hues keep their ORDER, which is the part of the author's choice that
    // can still be honoured.
    if (placed[n - 1] + gap > placed[0] + 1) {
        for (let i = 0; i < n; i++) placed[i] = placed[0] + i / n;
    }
    list.forEach((c, i) => out.set(c.id, { h: ((placed[i] % 1) + 1) % 1, s: c.s }));
    return out;
}

/** One more course among those that have their hue already: none of them moves, and the new one
 *  gets the free place nearest its own colour. On a full wheel that is the middle of the widest gap. */
export function hueBeside(taken: Map<number, CourseHue>, course: { id: number; color: string | null }): CourseHue {
    const { h, s } = courseHues([course]).get(course.id)!;
    const theirs = [...taken.values()].map(t => t.h).sort((a, b) => a - b);
    if (!theirs.length) return { h, s };
    const wrap = (x: number) => ((x % 1) + 1) % 1;
    const apart = (a: number, b: number) => { const d = wrap(a - b); return Math.min(d, 1 - d); };
    const free = (x: number) => theirs.every(t => apart(x, t) > MIN_HUE_GAP - 1e-9);
    const spots = [h, ...theirs.flatMap(t => [wrap(t - MIN_HUE_GAP), wrap(t + MIN_HUE_GAP)])].filter(free);
    if (spots.length) return { h: spots.reduce((a, b) => (apart(b, h) < apart(a, h) ? b : a)), s };
    const gaps = theirs.map((t, i) => ({ t, wide: i + 1 < theirs.length ? theirs[i + 1] - t : theirs[0] + 1 - t }));
    const widest = gaps.reduce((a, b) => (b.wide > a.wide ? b : a));
    return { h: wrap(widest.t + widest.wide / 2), s };
}

/** One hue at one of the five rungs. */
export function courseFill(hue: CourseHue | undefined, step: number, dark: boolean): string {
    const rung = Math.max(0, Math.min(4, step));
    // No hue at all is a grey at the same rung, so an unattributed country sits
    // on the ladder beside the courses rather than beside nothing.
    return fillAtLuminance(hue?.h ?? 0, (hue?.s ?? 0) * (dark ? CHROMA.dark : CHROMA.light)[rung], (dark ? RUNGS.dark : RUNGS.light)[rung]);
}

/**
 * The hue of a country drawn from several courses: its main course's, softer
 * the more the others disagree (the length of their circular mean).
 */
export function mixCourseHue(
    members: { id: number; count: number }[],
    hues: Map<number, CourseHue>,
): CourseHue | undefined {
    let x = 0, y = 0, weight = 0;
    let main: { hue: CourseHue; count: number; id: number } | null = null;
    for (const m of members) {
        const hue = hues.get(m.id);
        if (!hue || m.count <= 0) continue;
        const a = hue.h * Math.PI * 2;
        x += Math.cos(a) * m.count;
        y += Math.sin(a) * m.count;
        weight += m.count;
        // A tie goes to the lower id, so the server's member order cannot recolour it.
        if (!main || m.count > main.count || (m.count === main.count && m.id < main.id)) {
            main = { hue, count: m.count, id: m.id };
        }
    }
    if (!main) return undefined;
    return { h: main.hue.h, s: main.hue.s * (0.6 + 0.4 * Math.hypot(x, y) / weight) };
}
