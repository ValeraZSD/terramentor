/**
 * What a country looks like closed, open, and everything between.
 *
 * Far out a country is ONE pale colour, the average of the topics it holds.
 * Coming closer it OPENS: first the lines between its cities, then a circle in
 * every city, then the names. Opening never repaints the country. A city's
 * ground is its country's own colour leaning a little toward its own (`LEAN`),
 * and the leans of one country cancel out, so what the reader saw from far away
 * is still what the open country adds up to.
 *
 * Two jobs, two strengths. The ground says WHERE you are and stays quiet; the
 * circle says HOW FAR this topic is and has the whole ladder to say it with.
 */
import type { AtlasRegion, AtlasTopic } from '../../types';
import { topicDotStatus } from './topicStatus';
import { AtlasColorMode, CourseHue, accentHue, courseFill, fillAtLuminance, mixCourseHue } from './atlasColors';

type Rgb = [number, number, number];
type Lab = [number, number, number];

/** How far up the ladder ground may climb: the last stretch belongs to circles
 *  alone, so a finished topic still stands on a finished country. */
export const GROUND_TOP = 2.4;
/** How bright a proven circle is: nearly white on either theme, so it stands 3:1
 *  off the strongest ground there is (`GROUND_TOP`), a course of the purest pink
 *  beside any other included. */
export const PROOF_LUMINANCE = { light: 0.96, dark: 0.91 };
/**
 * The most colour each rung of ground may carry. Equal brightness is not equal
 * loudness: an untouched indigo carried two and a half times the colour of an
 * untouched teal, and outshouted countries half proven.
 */
const MOST_CHROMA = { light: [0.12, 0.145, 0.18, 0.2, 1], dark: [0.07, 0.095, 0.13, 0.17, 1] };
/**
 * How much of the planet's deep tone goes over a pointed-at or picked city: the
 * ground moves AWAY from the circle, which is what is being pointed at. Lit
 * instead it came toward it, and a proven circle fell to 2.6:1.
 */
export const PICKED_WASH = 0.2;
/** How far a city's ground leans from its country's colour toward its own. */
export const LEAN = 0.34;

const smooth = (v: number, a: number, b: number) => {
    const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
    return t * t * (3 - 2 * t);
};

export interface Opening {
    /** The lines between the cities, and the country's border turning bold. */
    borders: number;
    /** The cities' own grounds. */
    ground: number;
    /** The circles. */
    circles: number;
    /** The topics' names. */
    names: number;
}
export const CLOSED: Opening = { borders: 0, ground: 0, circles: 0, names: 0 };

/**
 * How far a country is open.
 *
 * `near` is how far the reader has come in (0 the whole world, 1 close), and
 * `px` a city's half-width on screen. Both must agree: a small library's cities
 * are large enough to draw from far away, and the world is still the world; a
 * big library's are specks when the reader is already half way in.
 */
export function openingOf(near: number, px: number): Opening {
    return {
        borders: Math.min(smooth(near, 0.02, 0.34), smooth(px, 5, 9)),
        ground: Math.min(smooth(near, 0.06, 0.45), smooth(px, 5, 10)),
        circles: Math.min(smooth(near, 0.2, 0.6), smooth(px, 8, 13)),
        names: Math.min(smooth(near, 0.5, 0.85), smooth(px, 17, 25)),
    };
}

/** How long a country's circles or names take to come or go, in seconds. */
const ARRIVE = 0.09;
/**
 * Circles and names are there or not there: how far the reader has come decides
 * WHICH, and time does the fade. Tied to the zoom itself they stopped wherever
 * the reader stopped, and a map at rest carried ghost circles under half-gone
 * names. The gap between the two marks keeps a small zoom from flickering them.
 */
export function arrive(was: number | undefined, on: boolean, raw: number, dt: number): { at: number; on: boolean } {
    const next = raw >= (on ? 0.35 : 0.5), to = next ? 1 : 0;
    if (was === undefined || dt <= 0) return { at: to, on: next };
    const at = was + (to - was) * (1 - Math.exp(-dt / ARRIVE));
    return { at: Math.abs(to - at) < 0.02 ? to : at, on: next };
}

/**
 * Every circle's radius on this frame, from the usual city's size on screen:
 * one size for the whole map, small, and growing slower than the cities do.
 * With a course picked its circles are what is being looked at, so they start
 * at a size where half can be told from full.
 */
export const circleRadius = (px: number, picked = false): number => Math.max(picked ? 4.6 : 3, Math.min(7.5, 1.9 + px * 0.125));

// ---- colour, mixed where mixing looks even ----------------------------------

const toLin = (c: number) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const toByte = (c: number) => {
    const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.max(0, c) ** (1 / 2.4) - 0.055;
    return Math.round(Math.max(0, Math.min(1, v)) * 255);
};
function toLab([r8, g8, b8]: Rgb): Lab {
    const r = toLin(r8), g = toLin(g8), b = toLin(b8);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
        0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
}
function toCss([L, a, b]: Lab): string {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return `rgb(${toByte(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)}, ${
        toByte(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)}, ${
        toByte(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)})`;
}
const parse = (css: string): Rgb => (css.match(/\d+/g) ?? ['0', '0', '0']).slice(0, 3).map(Number) as Rgb;
const mix = (p: Lab, q: Lab, t: number): Lab => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t];

/** One colour on its way to another, as even in the middle as at the ends. */
export const mixCss = (from: string, to: string, t: number): string => toCss(mix(toLab(parse(from)), toLab(parse(to)), t));

export interface GroundTopic { id: number; projectId: number; /** 0 untouched, 0.5 under way, 1 done. */ share: number }
export interface Ground { country: string; cities: Map<number, string> }

/** One course's (or the app colour's) ladder, read between its rungs. */
function ladder(hue: CourseHue | undefined, mode: AtlasColorMode, accent: string, dark: boolean) {
    const of = mode === 'course' ? hue : accentHue(accent);
    const rungs = [0, 1, 2, 3, 4].map(step => toLab(parse(courseFill(of, step, dark))))
        .map(([l, a, b], i): Lab => {
            const loud = Math.hypot(a, b) / (dark ? MOST_CHROMA.dark : MOST_CHROMA.light)[i];
            return loud > 1 ? [l, a / loud, b / loud] : [l, a, b];
        });
    return (at: number): Lab => {
        const i = Math.max(0, Math.min(3, Math.floor(at)));
        return mix(rungs[i], rungs[i + 1], at - i);
    };
}

/** The colour of proof: what fills a circle, in the topic's own course's hue. */
export const proofColor = (hue: CourseHue | undefined, mode: AtlasColorMode, accent: string, dark: boolean): string => {
    const of = mode === 'course' ? hue : accentHue(accent);
    return fillAtLuminance(of?.h ?? 0, of?.s ?? 0, dark ? PROOF_LUMINANCE.dark : PROOF_LUMINANCE.light);
};

/** How far one topic is: 0 untouched, 0.5 under way, 1 proven. */
export const topicShare = (topic: AtlasTopic): number => {
    const status = topicDotStatus(topic);
    return status === 'completed' ? 1 : status === 'in_progress' ? 0.5 : 0;
};
const meanOf = (shares: number[]) => (shares.length ? shares.reduce((a, b) => a + b, 0) / shares.length : 0);
const countryLab = (mean: number, projects: { id: number; count: number }[], mode: AtlasColorMode,
    hues: Map<number, CourseHue>, accent: string, dark: boolean): Lab =>
    ladder(mixCourseHue(projects, hues), mode, accent, dark)(mean * GROUND_TOP);

/** The colour the map gives a whole country, for the index's swatch beside its name. */
export const countryColor = (region: AtlasRegion, mode: AtlasColorMode, hues: Map<number, CourseHue>, accent: string, dark: boolean): string =>
    toCss(countryLab(meanOf(region.topics.map(topicShare)), region.projects, mode, hues, accent, dark));

/**
 * The key's five colours: a country of one course with nothing proven, a
 * quarter, half, three quarters and all of it. In the app's own colour the
 * course does not matter.
 */
export const keySteps = (hue: CourseHue | undefined, mode: AtlasColorMode, accent: string, dark: boolean): string[] => {
    const of = ladder(hue, mode, accent, dark);
    return [0, 0.25, 0.5, 0.75, 1].map(share => toCss(of(share * GROUND_TOP)));
};

export interface CourseSwatch {
    id: number;
    name: string;
    /** The colour that names the course: its hue, strong enough to tell from the next. */
    color: string;
    /** …and its countries', none proven to all proven. */
    steps: string[];
}

/** Every course beside the colours the map gives it. */
export const courseSwatches = (
    projects: { id: number; name: string }[], hues: Map<number, CourseHue>, accent: string, dark: boolean,
): CourseSwatch[] => projects.map(p => ({
    id: p.id,
    name: p.name,
    color: courseFill(hues.get(p.id), dark ? 4 : 2, dark),
    steps: keySteps(hues.get(p.id), 'course', accent, dark),
}));

/** A country's colour, the average of its topics, and each city's ground. */
export function groundOf(
    topics: GroundTopic[], projects: { id: number; count: number }[], mode: AtlasColorMode,
    hues: Map<number, CourseHue>, accent: string, dark: boolean, lean = LEAN,
): Ground {
    const country = countryLab(meanOf(topics.map(t => t.share)), projects, mode, hues, accent, dark);
    const own = new Map<number, (at: number) => Lab>();
    const each = topics.map(t => {
        let of = own.get(t.projectId);
        if (!of) own.set(t.projectId, of = ladder(hues.get(t.projectId), mode, accent, dark));
        return of(t.share * GROUND_TOP);
    });
    const middle: Lab = [0, 0, 0];
    for (const c of each) for (let i = 0; i < 3; i++) middle[i] += c[i] / each.length;
    const cities = new Map<number, string>();
    topics.forEach((t, i) => cities.set(t.id, toCss([
        country[0] + (each[i][0] - middle[0]) * lean,
        country[1] + (each[i][1] - middle[1]) * lean,
        country[2] + (each[i][2] - middle[2]) * lean,
    ])));
    return { country: toCss(country), cities };
}
