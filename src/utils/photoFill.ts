/**
 * What fills the bare part of a photo tile, the bars a photo leaves when its
 * shape is not the tile's: the photo's own mean colour. Pure: the tile hands
 * in the photo's pixels.
 */
export type Rgb = [number, number, number];

/**
 * How far a photo's shape may be from its tile's and still fill it: the tile
 * then crops at most 3% off each side instead of leaving two hairline bars.
 */
export const FILL_SLACK = 0.06;

/**
 * Which sides a photo of ratio `photo` leaves bare in a tile of ratio `tile`:
 * 'x' left and right, 'y' top and bottom, null when the photo fills the tile.
 */
export function barSides(photo: number, tile: number): 'x' | 'y' | null {
    if (!(photo > 0) || !(tile > 0)) return null;
    const d = photo / tile;
    if (d < 1 - FILL_SLACK) return 'x';
    if (d > 1 / (1 - FILL_SLACK)) return 'y';
    return null;
}

const toLinear = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const toSrgb = (v: number) => {
    const c = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, c)) * 255);
};

/**
 * The mean colour of a box of an RGBA buffer (`width` pixels a row), mixed in
 * linear light and weighted by alpha; null when the box is all transparent.
 */
export function meanColour(data: ArrayLike<number>, width: number, x0: number, y0: number, x1: number, y1: number): Rgb | null {
    let r = 0, g = 0, b = 0, w = 0;
    for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
            const i = (y * width + x) * 4;
            const a = data[i + 3] / 255;
            if (!a) continue;
            r += toLinear(data[i]) * a;
            g += toLinear(data[i + 1]) * a;
            b += toLinear(data[i + 2]) * a;
            w += a;
        }
    }
    return w ? [toSrgb(r / w), toSrgb(g / w), toSrgb(b / w)] : null;
}

export const rgbCss = ([r, g, b]: Rgb) => `rgb(${r} ${g} ${b})`;
