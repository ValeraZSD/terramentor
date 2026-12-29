// server/instruments/palette.js — the colours an instrument's picture may name,
// and what each name is in a theme.
//
// A picture names its colours (`fill="accent"`, `stroke="muted"`) so the same
// picture follows the learner's theme; a literal `#rgb` or `#rrggbb` is kept
// for a picture whose colour IS the content. The renderer substitutes the
// names; the checks judge contrast in both reference themes below.
//
// The names map onto the app's own visual palette (VisualPalette in
// src/components/visuals/palette.ts), with one choice: `accent` is the accent
// the theme uses for marks that must read against the page (`--accent-fg-rgb`),
// because a picture's marks sit on the page, never under white button text.
// A device that knows its own palette passes it in the same shape.

import { parseColor, rgbToHex, contrastRatio, ensureContrast, SERIES_SEED } from '../../src/components/visuals/palette.ts';

export const PALETTE_NAMES = Object.freeze([
    'bg', 'fg', 'muted', 'border', 'accent', 'accent2',
    'series-1', 'series-2', 'series-3', 'series-4', 'series-5', 'series-6',
]);

function themePalette(mode, { bg, fg, muted, border, accentFg, accent2 }) {
    const bgRgb = parseColor(bg);
    return Object.freeze({
        bg, fg, muted, border, accent2,
        accent: rgbToHex(ensureContrast(parseColor(accentFg), bgRgb)),
        series: Object.freeze(SERIES_SEED[mode].map((c) => rgbToHex(ensureContrast(parseColor(c), bgRgb)))),
    });
}

// The default theme's tokens (src/index.css; tools/instrument-gates.mjs fails
// when they drift apart): light on `--c-white`, dark on `--c-slate-900`, the
// same steps VisualPalette reads.
export const REFERENCE_PALETTES = Object.freeze({
    light: themePalette('light', { bg: '#ffffff', fg: '#292929', muted: '#6e6e6e', border: '#e7e7e7', accentFg: '#0369a1', accent2: '#b45309' }),
    dark: themePalette('dark', { bg: '#171717', fg: '#f4f4f4', muted: '#a2a2a2', border: '#404040', accentFg: '#38bdf8', accent2: '#fbbf24' }),
});

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Whether a paint value is one the allowlist accepts. */
export function isPaint(value) {
    return value === 'none' || PALETTE_NAMES.includes(value) || HEX.test(value);
}

/** A paint value as `#rrggbb` in this palette; null for `none`. */
export function resolveColour(value, palette) {
    if (value === 'none') return null;
    if (value.startsWith('series-')) return palette.series[Number(value.slice(7)) - 1];
    if (PALETTE_NAMES.includes(value)) return palette[value];
    return rgbToHex(parseColor(value));
}

/** Contrast of two `#rrggbb` colours, WCAG. */
export function contrastOf(a, b) {
    return contrastRatio(parseColor(a), parseColor(b));
}

/** `#rrggbb` drawn at `alpha` over `under`. */
export function blend(colour, alpha, under) {
    const a = parseColor(colour);
    const b = parseColor(under);
    const mix = (x, y) => x * alpha + y * (1 - alpha);
    return rgbToHex({ r: mix(a.r, b.r), g: mix(a.g, b.g), b: mix(a.b, b.b) });
}

/** [r, g, b] in 0-255. */
export function channels(colour) {
    const c = parseColor(colour);
    return [Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)];
}
