// server/pagePhotoLooks.js — what "Your photo" looks like behind the page.
//
// The learner's own photo can be the page background (Settings → General →
// Appearance → Background → Your photo, src/components/settings/PageBackground.tsx).
// A photo is louder than the line drawings beside it, so it is offered in a few
// LOOKS that make any photo sit in the app's quiet style, and this module turns
// the photo's pixels into each of them. Pure functions on plain arrays, so the
// gates run them without a canvas; server/pagePhoto.js reads and writes the files.
//
//   original  the photo itself.
//   soft      the photo out of focus: its colours and light, none of its detail,
//             the way a messenger blurs a wallpaper. Any photo looks calm in it.
//   tinted    the photo in two colours, the page's and the ink's, by how light
//             each part is (a duotone).
//   lines     the photo drawn as pen lines along its edges, in the ink, like
//             the line-icon patterns.
//
// TINTED AND LINES ARE INK ON THE PAGE. Each pixel is the page's colour with
// some share of the ink over it, so the drawing reads as the page's own
// texture; the client names both colours (they follow the theme and its tint)
// and the mode. The file is opaque: drawn as ink with an alpha channel, a
// 1280 tint of the test photos took twice as long and five to twelve times the
// bytes (370 to 650 kB against 30 to 140). Strength is not drawn into it at all: it
// is a veil of the page colour over the picture (index.css), so the slider
// changes a CSS variable, never the file.

/** The looks, in the order the picker shows them. */
export const PHOTO_LOOKS = Object.freeze(['original', 'soft', 'tinted', 'lines']);

/** The looks drawn in an ink (the colour switch applies to them). */
export const INK_LOOKS = Object.freeze(['tinted', 'lines']);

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
 * A Gaussian blur of one channel, by three box averages each way: the cost
 * is the same for any radius, which is what lets a whole photo be blurred in a
 * few tens of milliseconds.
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
 * Lines: an extended difference of Gaussians (Winnemöller, 2012), the
 * standard way to draw a photo as ink. Two blurs of the photo's lightness are
 * subtracted; where the finer one is darker than the coarser one, the photo
 * has an edge's dark side, and that becomes ink. A soft threshold (`phi`)
 * gives the lines a pen's tapering ends instead of a jagged cut.
 *
 * `sigma` is the line's scale in pixels of THIS picture, so a small preview
 * and the full page draw the same lines at their own size. A busy photo
 * (grass, gravel, foliage) makes a dense scribble at any threshold, so the
 * threshold is raised until at most `maxInk` of the picture is ink: sparse
 * lines read as a drawing, dense ones as noise. What is left of the noise is
 * specks, strokes too small to be a line of anything (a blade of grass, a
 * pebble), and they are wiped (`minSpeck`, a share of the picture's area).
 * @returns {Float32Array} the ink's opacity per pixel, 0 to 1
 */
export function linesAlpha(lum, w, h, { sigma = 1.4, k = 1.6, tau = 0.985, phi = 120, maxInk = 0.12, minSpeck = 3e-5 } = {}) {
    // A little smoothing first, so a photo's grain is not taken for edges.
    const base = blur(lum, w, h, sigma * 0.6);
    const fine = blur(base, w, h, sigma);
    const coarse = blur(base, w, h, sigma * k);
    const n = lum.length;
    const edge = new Float32Array(n);
    for (let i = 0; i < n; i++) edge[i] = fine[i] - tau * coarse[i];
    // The threshold the ink fraction allows: the `maxInk` quantile of the edge
    // response, never above the ordinary one (0, a plain difference).
    const cut = Math.min(0, quantile(edge, maxInk));
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const d = edge[i] - cut;
        out[i] = d >= 0 ? 0 : -Math.tanh(phi * d);
    }
    wipeSpecks(out, w, h, Math.max(4, Math.round(minSpeck * n)));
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
 * Wipe every stroke (8-connected run of ink) smaller than `minArea` pixels.
 * A stack-based flood fill over a label array: no recursion, one pass.
 */
function wipeSpecks(alpha, w, h, minArea) {
    const n = alpha.length;
    const seen = new Uint8Array(n);
    const stack = new Int32Array(n);
    const members = new Int32Array(n);
    for (let start = 0; start < n; start++) {
        if (seen[start] || alpha[start] <= 0.02) continue;
        let top = 0, count = 0;
        stack[top++] = start;
        seen[start] = 1;
        while (top > 0) {
            const i = stack[--top];
            members[count++] = i;
            const x = i % w, y = (i - x) / w;
            for (let dy = -1; dy <= 1; dy++) {
                const yy = y + dy;
                if (yy < 0 || yy >= h) continue;
                for (let dx = -1; dx <= 1; dx++) {
                    const xx = x + dx;
                    if (xx < 0 || xx >= w) continue;
                    const j = yy * w + xx;
                    if (!seen[j] && alpha[j] > 0.02) { seen[j] = 1; stack[top++] = j; }
                }
            }
        }
        if (count < minArea) for (let m = 0; m < count; m++) alpha[members[m]] = 0;
    }
}

/**
 * Tinted: how much ink each pixel takes. On a light page the photo's dark
 * parts take the ink and its light parts are the page; on a dark page the
 * light parts take the ink (a lighter shade there) and the dark ones are the
 * page, so the picture keeps its light and dark the right way round in both.
 * A gentle S-curve keeps the middle tones apart, and a slight blur keeps a
 * photo's grain from reading as a filter's speckle.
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
 * @param {Float32Array} alpha
 * @param {number} w
 * @param {number} h
 * @param {string[]} inks one hex, or four
 * @param {string} page the page's colour, hex
 * @param {Uint8ClampedArray} [into]
 * @returns {Uint8ClampedArray}
 */
export function paintInk(alpha, w, h, inks, page, into = new Uint8ClampedArray(w * h * 4)) {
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
            const a = alpha[i];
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
