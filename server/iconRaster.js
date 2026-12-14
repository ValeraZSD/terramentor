// Turning one of `iconArt.js`'s SVGs into pixels, in ONE place.
//
// `loadImage` renders an SVG at the size its ROOT TAG declares (64 for everything
// the art module writes), and `drawImage` to a larger size merely stretches that
// bitmap: a soft, upscaled icon that no check on ink or coverage can see.
//
// `atSize` rewrites the root's width/height before loading, which re-renders the
// vectors; the viewBox makes that a scale rather than a crop.

import { createCanvas, loadImage } from '@napi-rs/canvas';

/** Re-declare the root's size so the vectors are rendered, not stretched. */
export function atSize(source, size) {
    return source.replace(/^(<svg\b[^>]*?)\swidth="[^"]*"\sheight="[^"]*"/, `$1 width="${size}" height="${size}"`);
}

export async function rasterizeSvg(source, size) {
    const img = await loadImage(Buffer.from(atSize(source, size)));
    const canvas = createCanvas(size, size);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, size, size);
    return { canvas, ctx };
}

export async function pngFromSvg(source, size) {
    const { canvas } = await rasterizeSvg(source, size);
    return canvas.toBuffer('image/png');
}
