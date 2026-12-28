// server/pagePhotoLooks.js — what "Your photo" looks like behind the page (chosen in
// src/components/settings/PageBackground.tsx).
//
// A photo is louder than the line drawings beside it, so it is offered in a few LOOKS
// that make any photo sit in the app's quiet style. Pure functions on plain arrays,
// so the gates run them without a canvas; server/pagePhoto.js reads and writes the
// files.
//
//   original  the photo itself.
//   soft      the photo out of focus: its colours and light, none of its detail.
//   tinted    the photo in two colours, the page's and the ink's, by how light
//             each part is (a duotone).
//   lines     an engraving: slanted lines as wide as the photo is light there.
//   waves     level lines that bend with the light, as on a banknote.
//   dots      a halftone: dots as large as the photo is light there.
//
// ALL BUT ORIGINAL AND SOFT ARE INK ON THE PAGE. Each pixel is the page's colour with
// some share of the ink over it; the client names both colours and the mode. The file
// is opaque: drawn as ink with an alpha channel it is slower and many times larger.
// Strength is not drawn into the file: it is a veil of the page colour over the
// picture (index.css), so the slider changes a CSS variable, never the file.

/** The looks, in the order the picker shows them. */
export const PHOTO_LOOKS = Object.freeze(['original', 'soft', 'tinted', 'lines', 'waves', 'dots']);

/** The looks drawn in an ink (the colour switch applies to them). */
export const INK_LOOKS = Object.freeze(['tinted', 'lines', 'waves', 'dots']);

/**
 * How light each pixel is, 0 to 1, from gamma-encoded sRGB (the Rec. 709
 * weights on the stored values: what the eye reads as light or dark in a
 * picture, which is what a duotone or an edge follows).
 * @param {Uint8ClampedArray | Uint8Array} rgba
 * @returns {Float32Array}
 */
export function lightness(rgba) {
    const n = rgba.length >> 2;
    const out = new Float32Array(n);
    for (let i = 0, p = 0; i < n; i++, p += 4) {
        out[i] = (0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2]) / 255;
    }
    return out;
}

/** The three box widths whose repeated average is a Gaussian of `sigma` (Kovesi). */
function boxesFor(sigma) {
    const n = 3;
    const ideal = Math.sqrt((12 * sigma * sigma / n) + 1);
    let lower = Math.floor(ideal);
    if (lower % 2 === 0) lower--;
    const upper = lower + 2;
    const m = Math.round((12 * sigma * sigma - n * lower * lower - 4 * n * lower - 3 * n) / (-4 * lower - 4));
    return Array.from({ length: n }, (_, i) => (i < m ? lower : upper));
}

/** One box average along rows (or along columns, `vertical`), edges held. */
function boxPass(src, dst, w, h, r, vertical) {
    const lines = vertical ? w : h;
    const len = vertical ? h : w;
    const step = vertical ? w : 1;
    const jump = vertical ? 1 : w;
    const scale = 1 / (r + r + 1);
    for (let line = 0; line < lines; line++) {
        const start = line * jump;
        const first = src[start];
        const last = src[start + (len - 1) * step];
        // The window before pixel 0 adds its right end: r copies of the edge
        // (the part off the picture) and the r pixels after it.
        let acc = r * first;
        for (let j = 0; j < r; j++) acc += src[start + Math.min(j, len - 1) * step];
        for (let i = 0; i < len; i++) {
            const add = i + r < len ? src[start + (i + r) * step] : last;
            acc += add;
            dst[start + i * step] = acc * scale;
            const drop = i - r >= 0 ? src[start + (i - r) * step] : first;
            acc -= drop;
        }
    }
}

/**
 * A Gaussian blur of one channel, by three box averages each way: the cost is
 * the same for any radius.
 * @param {Float32Array} values
 * @param {number} w
 * @param {number} h
 * @param {number} sigma in pixels
 * @returns {Float32Array}
 */
export function blur(values, w, h, sigma) {
    if (!(sigma > 0.2)) return Float32Array.from(values);
    let a = Float32Array.from(values);
    let b = new Float32Array(values.length);
    for (const size of boxesFor(sigma)) {
        const r = (size - 1) >> 1;
        boxPass(a, b, w, h, r, false);
        boxPass(b, a, w, h, r, true);
    }
    return a;
}

/**
 * How much ink each pixel's TONE asks for, 0 to 1: the lines, waves and dots
 * looks are a print of the photo's light and dark, drawn in marks (an
 * engraving, a halftone), never its outlines alone, which drop everything
 * that reads in a photo. Lightness is stretched between the photo's own 1st
 * and 99th percentiles, so a dull photo still spans the marks (`lum` 0 to 1,
 * from `lightness`); turned over on
 * a light page, where dark ink prints the dark parts; and given a little local
 * contrast (`sharpen`, an unsharp mask), so an eye or a window frame keeps its
 * edge when printed in coarse marks.
 * @returns {Float32Array}
 */
export function toneInk(lum, w, h, dark, { sigma = 0.6, sharpen = 0.8, gamma = 1.1 } = {}) {
    const soft = blur(lum, w, h, sigma);
    let lo = quantile(soft, 0.01), hi = quantile(soft, 0.99);
    // Stretched at most four times, about the middle: a plain grey photo
    // prints as a grey, not as all ink or none.
    if (hi - lo < 0.25) { const mid = (lo + hi) / 2; lo = mid - 0.125; hi = mid + 0.125; }
    const span = hi - lo;
    const out = new Float32Array(soft.length);
    for (let i = 0; i < soft.length; i++) {
        const t = clamp01((soft[i] - lo) / span);
        out[i] = (dark ? t : 1 - t) ** gamma;
    }
    if (sharpen > 0) {
        const wide = blur(out, w, h, 4);
        for (let i = 0; i < out.length; i++) out[i] = clamp01(out[i] + sharpen * (out[i] - wide[i]));
    }
    return out;
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Lines: an engraving, parallel lines on a slant, each as wide as the tone
 * under it asks, so a light part is broad lines meeting and a dark one fine
 * hairlines. `period` is the line spacing in pixels of THIS picture. On a
 * slant, so the lines never run along the text on top of them. `tone` is
 * `toneInk`'s answer where the caller has it (the waves' is the same).
 * @returns {Float32Array} the ink's opacity per pixel, 0 to 1
 */
export function linesAlpha(lum, w, h, dark, { period = 5, angle = -35, tone = toneInk(lum, w, h, dark) } = {}) {
    return engraved(tone, w, h, period, angle, null, 0);
}

/**
 * Waves: level lines that bend with the light, each pushed up by the tone
 * around it, as on a banknote; the bend makes the shapes stand out of the
 * page. `period` as in lines.
 * @returns {Float32Array}
 */
export function wavesAlpha(lum, w, h, dark, { period = 5, bend = 2.2, tone = toneInk(lum, w, h, dark) } = {}) {
    return engraved(tone, w, h, period, 0, blur(tone, w, h, 1.2 * period), bend);
}

/** Parallel lines across `angle` degrees, `period` apart, `tone` of the
 *  spacing wide; each line shifted by `bend` spacings times `push` where
 *  given. Edges are anti-aliased over a pixel, which leaves the texture at
 *  both ends on purpose: no tone still draws a faint hairline and a full tone
 *  a soft seam between the lines, so a sky reads as engraved, not as a flat
 *  fill. */
function engraved(tone, w, h, period, angle, push, bend) {
    const cos = Math.cos(angle * Math.PI / 180), sin = Math.sin(angle * Math.PI / 180);
    const out = new Float32Array(w * h);
    for (let y = 0, i = 0; y < h; y++) {
        for (let x = 0; x < w; x++, i++) {
            let u = (x * sin + y * cos) / period;
            if (push) u += bend * push[i];
            const across = Math.abs(u - Math.floor(u) - 0.5) * period;
            out[i] = clamp01(0.5 * period * tone[i] - across + 0.5);
        }
    }
    return out;
}

/**
 * Dots: a halftone, round dots on a 45-degree grid `cell` pixels apart, each
 * dot's area the tone under it, as in print.
 * @returns {Float32Array}
 */
export function dotsAlpha(lum, w, h, dark, { cell = 7 } = {}) {
    const tone = toneInk(lum, w, h, dark, { sigma: cell / 3, sharpen: 0, gamma: 1 });
    const c = Math.SQRT1_2;
    const out = new Float32Array(w * h);
    for (let y = 0, i = 0; y < h; y++) {
        for (let x = 0; x < w; x++, i++) {
            const u = (x * c + y * c) / cell, v = (y * c - x * c) / cell;
            const du = (u - Math.round(u)) * cell, dv = (v - Math.round(v)) * cell;
            // 1.1 over the area's radius: a full tone's dots overlap, leaving
            // pinholes at the cell corners, so a bright part keeps its grain.
            const r = 1.1 * cell * Math.sqrt(tone[i] / Math.PI);
            out[i] = clamp01(r - Math.hypot(du, dv) + 0.5);
        }
    }
    return out;
}

/**
 * The value below which `share` of the values lie, from a 4096-bin histogram
 * (exact to a 4096th of the range, which a threshold needs; a sort of a
 * whole photo's pixels took most of a render's time).
 */
export function quantile(values, share) {
    let lo = Infinity, hi = -Infinity;
    for (const v of values) { if (v < lo) lo = v; if (v > hi) hi = v; }
    if (!(hi > lo)) return lo;
    const bins = 4096;
    const counts = new Uint32Array(bins);
    const scale = (bins - 1) / (hi - lo);
    for (const v of values) counts[Math.floor((v - lo) * scale)]++;
    const want = share * values.length;
    let seen = 0;
    for (let b = 0; b < bins; b++) {
        seen += counts[b];
        if (seen >= want) return lo + (b + 1) / scale;
    }
    return hi;
}

/**
 * Tinted: how much ink each pixel takes. On a light page the photo's dark parts
 * take the ink; on a dark page the light parts do, so the picture keeps its
 * light and dark the right way round in both. A gentle S-curve keeps the middle
 * tones apart, and a slight blur keeps grain from reading as speckle.
 * @returns {Float32Array}
 */
export function tintAlpha(lum, w, h, dark, sigma = 0.8) {
    const soft = blur(lum, w, h, sigma);
    const out = new Float32Array(soft.length);
    for (let i = 0; i < soft.length; i++) {
        const v = Math.min(1, Math.max(0, soft[i]));
        const s = v * v * (3 - 2 * v);
        const curved = 0.5 * v + 0.5 * s;
        out[i] = dark ? curved : 1 - curved;
    }
    return out;
}

/** `#rrggbb` (or `rrggbb`) → [r, g, b]. */
export function rgbOfHex(hex) {
    const h = String(hex).replace(/^#/, '');
    return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
}

/**
 * The page painted with ink, each pixel as much ink as `alpha` says, opaque.
 * One ink, or four for a gradient held clockwise from the top left (the
 * pattern's corners), blended across in sRGB and then down, as the patterns'
 * gradient picture blends them.
 * @param {ArrayLike<number>} alpha
 * @param {number} w
 * @param {number} h
 * @param {string[]} inks one hex, or four
 * @param {string} page the page's colour, hex
 * @param {Uint8ClampedArray} [into]
 * @param {number} [full] the value of `alpha` that is all ink
 * @returns {Uint8ClampedArray}
 */
export function paintInk(alpha, w, h, inks, page, into = new Uint8ClampedArray(w * h * 4), full = 1) {
    const corners = inks.map(rgbOfHex);
    const [pr, pg, pb] = rgbOfHex(page);
    const ink = [0, 0, 0];
    const [tl, tr, br, bl] = corners.length === 4 ? corners : [corners[0], corners[0], corners[0], corners[0]];
    const one = corners.length !== 4;
    if (one) ink.splice(0, 3, ...corners[0]);
    for (let y = 0; y < h; y++) {
        const v = h > 1 ? y / (h - 1) : 0;
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            if (!one) {
                const u = w > 1 ? x / (w - 1) : 0;
                for (let c = 0; c < 3; c++) {
                    const top = tl[c] + (tr[c] - tl[c]) * u;
                    ink[c] = top + (bl[c] + (br[c] - bl[c]) * u - top) * v;
                }
            }
            const a = alpha[i] / full;
            const p = i * 4;
            into[p] = pr + (ink[0] - pr) * a;
            into[p + 1] = pg + (ink[1] - pg) * a;
            into[p + 2] = pb + (ink[2] - pb) * a;
            into[p + 3] = 255;
        }
    }
    return into;
}

/**
 * Soft: the photo's colours with none of its detail. Blurred at a small size
 * (the blur's cost does not grow with the photo), a fifth less saturated so a
 * vivid photo does not shout, and returned at that small size: the caller
 * draws it up to the page with smoothing, which is itself a blur.
 * @param {Uint8ClampedArray} rgba a small copy of the photo
 * @returns {Uint8ClampedArray}
 */
export function softPixels(rgba, w, h, sigma, saturation = 0.8) {
    const n = w * h;
    const channels = [0, 1, 2].map(c => {
        const ch = new Float32Array(n);
        for (let i = 0; i < n; i++) ch[i] = rgba[i * 4 + c];
        return blur(ch, w, h, sigma);
    });
    const out = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) {
        const r = channels[0][i], g = channels[1][i], b = channels[2][i];
        const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        out[i * 4] = y + (r - y) * saturation;
        out[i * 4 + 1] = y + (g - y) * saturation;
        out[i * 4 + 2] = y + (b - y) * saturation;
        out[i * 4 + 3] = 255;
    }
    return out;
}
