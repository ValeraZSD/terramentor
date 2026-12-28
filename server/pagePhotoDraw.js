// server/pagePhotoDraw.js — one look of the learner's photo, drawn: a photo in,
// image bytes out (pagePhotoLooks.js holds the maths of each look). No files
// and no settings, so it runs on the server's thread or in its worker alike.

import { createCanvas } from '@napi-rs/canvas';
import { dotsAlpha, lightness, linesAlpha, paintInk, softPixels, tintAlpha, toneInk, wavesAlpha } from './pagePhotoLooks.js';

/** The look's long side for a requested width (a photo narrower than that is drawn at its own). */
const fitTo = (img, width) => {
    const scale = Math.min(1, width / Math.max(img.width, img.height));
    return { w: Math.max(1, Math.round(img.width * scale)), h: Math.max(1, Math.round(img.height * scale)) };
};

/** A canvas holding the photo drawn at w×h. */
function drawn(img, w, h) {
    const c = createCanvas(w, h);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    return c;
}

/** Long side of the small copy the soft look is blurred at. */
const SOFT_EDGE = 96;
/** The soft look's blur, in pixels of that small copy. */
const SOFT_SIGMA = 2.5;
/** The tint's blur, in pixels of a drawing INK_EDGE long. */
const TINT_SIGMA = 0.8;
/** How much larger the lines and dots are drawn for a width under INK_EDGE:
 *  a card's drawing is made at the page's size and shrunk, and marks spaced
 *  for the page would shrink under two pixels apart and print a flat grey. */
const markScale = (width) => (width < INK_EDGE ? INK_EDGE / width : 1);
/** The long side the ink looks are found at, whatever the width asked. */
const INK_EDGE = 1280;
/** The lines' and the waves' spacing, and the dots' grid, in pixels of a
 *  drawing INK_EDGE long (shown about 1.5x on a 1920-wide screen). */
const LINE_PERIOD = 5;
const DOT_CELL = 7;

/**
 * One look of a photo as image bytes: WebP for its own looks, JPEG for the ink ones.
 * @param {import('@napi-rs/canvas').Image} img
 * @param {{ look: string, width: number, dark: boolean, inks: string[], page: string }} r
 * @param {InkMask} [mask] where the ink goes, when it is already worked out
 */
export async function drawLook(img, { look, width, dark, inks, page }, mask) {
    if (look === 'original') {
        const { w, h } = fitTo(img, width);
        return drawn(img, w, h).encode('webp', 85);
    }
    if (look === 'soft') {
        const { w, h } = fitTo(img, width);
        const small = fitTo(img, SOFT_EDGE);
        const sc = drawn(img, small.w, small.h);
        const sctx = sc.getContext('2d');
        const px = softPixels(sctx.getImageData(0, 0, small.w, small.h).data, small.w, small.h, SOFT_SIGMA);
        const data = sctx.createImageData(small.w, small.h);
        data.data.set(px);
        sctx.putImageData(data, 0, 0);
        // Drawn up with smoothing, which is itself the last of the blur.
        return drawn(sc, w, h).encode('webp', 80);
    }
    const { alpha, w, h } = mask ?? inkMask(img, { look, width, dark });
    const c = createCanvas(w, h);
    const ctx = c.getContext('2d');
    const out = ctx.createImageData(w, h);
    paintInk(alpha, w, h, inks, page, out.data, 255);
    ctx.putImageData(out, 0, 0);
    return c.encode('jpeg', INK_QUALITY);
}

/** Drawn in a few flat colours, so the marks' edges show JPEG's ringing below this. */
const INK_QUALITY = 90;

/**
 * Where an ink look puts its ink and how much, 0 to 255 a pixel. This is
 * nearly all of a drawing's work and none of it depends on the colours, so
 * pagePhotoWorker.js keeps it and a new colour is only painted.
 * @typedef {{ alpha: Uint8Array, w: number, h: number }} InkMask
 * @param {import('@napi-rs/canvas').Image} img
 * @param {{ look: string, width: number, dark: boolean }} r
 * @param {{ lum?: Float32Array, tones?: Record<string, Float32Array> }} [seen] what several looks of
 *   one photo share, kept between calls by whoever draws them all
 * @returns {InkMask}
 */
export function inkMask(img, { look, width, dark }, seen = {}) {
    // Found at the page's size and drawn down for a card, so a card's tone is
    // read from the same detail as the page's (its marks are drawn larger,
    // `markScale`). A smaller photo is drawn up to that size first.
    const up = INK_EDGE / Math.max(img.width, img.height);
    const w = Math.max(1, Math.round(img.width * up)), h = Math.max(1, Math.round(img.height * up));
    const c = drawn(img, w, h);
    const ctx = c.getContext('2d');
    const lum = seen.lum ??= lightness(ctx.getImageData(0, 0, w, h).data);
    const tone = () => (seen.tones ??= {})[String(dark)] ??= toneInk(lum, w, h, dark);
    const scale = markScale(width);
    const found = look === 'lines' ? linesAlpha(lum, w, h, dark, { period: LINE_PERIOD * scale, tone: tone() })
        : look === 'waves' ? wavesAlpha(lum, w, h, dark, { period: LINE_PERIOD * scale, tone: tone() })
        : look === 'dots' ? dotsAlpha(lum, w, h, dark, { cell: DOT_CELL * scale })
        : tintAlpha(lum, w, h, dark, TINT_SIGMA);
    const down = Math.min(1, width / INK_EDGE);
    if (down === 1) {
        const alpha = new Uint8Array(found.length);
        for (let i = 0; i < alpha.length; i++) alpha[i] = found[i] * 255 + 0.5;
        return { alpha, w, h };
    }
    // Shrunk as a picture of the ink, white on black, and read back.
    const out = ctx.createImageData(w, h);
    paintInk(found, w, h, ['#ffffff'], '#000000', out.data);
    ctx.putImageData(out, 0, 0);
    const small = { w: Math.max(1, Math.round(w * down)), h: Math.max(1, Math.round(h * down)) };
    const px = drawn(c, small.w, small.h).getContext('2d').getImageData(0, 0, small.w, small.h).data;
    const alpha = new Uint8Array(small.w * small.h);
    for (let i = 0; i < alpha.length; i++) alpha[i] = px[i * 4];
    return { alpha, ...small };
}
