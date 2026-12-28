/**
 * The globe's colours: everything comes from the course's own colour and the
 * theme, worked out in linear light because that is what the shaders add up in.
 */
import { parseColour } from '../../atlas/globeSea';
import { contrastRatio, ensureContrast } from '../../visuals/palette';
import { clamp, mix } from './sphere';

export type Light = [number, number, number];
/** The shape the app's colours come in: 0 to 255. */
type Rgb = [number, number, number];

export interface ScenePalette {
    dark: boolean;
    /** The course's land, its brightest, the sea and its shallows, land nobody lit. */
    land: Light; hi: Light; sea: Light; shallow: Light; plain: Light;
    /** The line and its edge. */
    line: Light; casing: Light;
    air: Light; sky: Light; page: Light;
    key: Light; fill: Light;
    /** For the 2D canvas. */
    bar: string; hairline: string; rest: string; canvas: string;
    /** A section's name in the sky. */
    name: string;
    /** The colour of another country's ground, kept away from the course's own hue. */
    ground: (css: string | undefined) => Light;
}

const WHITE: Light = [1, 1, 1];
const BLACK: Light = [0, 0, 0];

const lin = (rgb: Rgb): Light => rgb.map(v => (v / 255) ** 2.2) as Light;
const blend = (a: Light, b: Light, k: number): Light => a.map((v, i) => mix(v, b[i], k)) as Light;
const times = (a: Light, k: number): Light => a.map(v => v * k) as Light;
const lum = (c: Light) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
export const cssOf = (c: Light) => `rgb(${c.map(v => Math.round(clamp(v, 0, 1) ** (1 / 2.2) * 255)).join()})`;

/** A colour's hue alone, as a direction; nothing for a grey. */
function hueOf(c: Light): Light {
    const m = (c[0] + c[1] + c[2]) / 3;
    const d = c.map(v => v - m) as Light;
    const l = Math.hypot(...d);
    return l < 0.004 ? BLACK : times(d, 1 / l);
}

/** The course's name colour, readable on the sky behind it. */
function readableOnSky(accent: Rgb, dark: boolean): string {
    const unitRgb = ([r, g, b]: Rgb) => ({ r: r / 255, g: g / 255, b: b / 255 });
    const sky = unitRgb(dark ? [20, 26, 32] : [228, 234, 238]);
    let c = ensureContrast(unitRgb(accent), sky, 5);
    if (contrastRatio(c, sky) < 5) c = dark ? { r: 1, g: 1, b: 1 } : { r: 0, g: 0, b: 0 };
    return `rgb(${[c.r, c.g, c.b].map(v => Math.round(v * 255)).join()})`;
}

/**
 * `accent` is the solid accent (`accentSolidTriplet`), `canvas` the page. A course
 * without a hue of its own is told from the rest by lightness alone.
 */
export function scenePalette({ dark, accent, canvas }: { dark: boolean; accent: Rgb; canvas: Rgb }): ScenePalette {
    let a = lin(accent);
    const most = Math.max(...a);
    const grey = 1 - clamp((most - Math.min(...a)) / (most + 0.01) * 3, 0, 1);
    const least = dark ? mix(0.17, 0.36, grey) : mix(0.12, 0.055, grey);
    for (let i = 0; i < 40 && lum(a) < least; i++) a = blend(a, WHITE, 0.04);
    if (!dark) for (let i = 0; i < 20 && lum(a) > 0.3; i++) a = times(a, 0.95);

    const page = lin(canvas);
    const ink = (alpha: number) => (dark ? `rgba(255,255,255,${alpha})` : `rgba(0,0,0,${alpha})`);
    const mine = hueOf(lin(accent));
    const colours = dark ? {
        land: a, hi: blend(times(a, 1.4), WHITE, 0.14),
        sea: blend(lin([12, 19, 25]), a, 0.012), shallow: blend(lin([28, 40, 50]), a, 0.03),
        plain: blend(lin([75, 80, 87]), a, 0.02),
        line: blend(WHITE, a, 0.08), casing: blend(BLACK, a, 0.06),
        air: blend(a, lin([207, 216, 224]), 0.25), sky: blend(times(page, 0.62), a, 0.012),
        key: [1.12, 1.07, 1] as Light, fill: [0.12, 0.15, 0.19] as Light,
    } : {
        land: blend(a, WHITE, 0.03), hi: blend(times(a, 1.35), WHITE, 0.16),
        sea: blend(lin([191, 208, 220]), a, 0.04), shallow: blend(lin([223, 233, 239]), a, 0.03),
        plain: lin([235, 233, 228]),
        line: blend(BLACK, a, 0.1), casing: WHITE,
        air: blend(a, WHITE, 0.78), sky: blend(lin([230, 237, 242]), a, 0.03),
        key: [0.69, 0.65, 0.58] as Light, fill: [0.58, 0.64, 0.71] as Light,
    };
    return {
        dark, page, ...colours,
        bar: cssOf(dark ? colours.hi : colours.land),
        hairline: ink(0.16),
        rest: ink(dark ? 0.4 : 0.34),
        canvas: `rgb(${canvas.join()})`,
        name: readableOnSky(accent, dark),
        // Ground close to the course's own colour is greyed, so what is lit is
        // never mistaken for a neighbour.
        ground: css => {
            const rgb = css ? parseColour(css) : null;
            if (!rgb) return colours.plain;
            const c = lin(rgb);
            const near = hueOf(c).reduce((s, v, i) => s + v * mine[i], 0);
            return blend(c, WHITE.map(() => lum(c) * (dark ? 0.9 : 1.02)) as Light, Math.min(0.82, Math.max(0, near - 0.45) * 1.9));
        },
    };
}
