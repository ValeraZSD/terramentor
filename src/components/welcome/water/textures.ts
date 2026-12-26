/** What the water is made from (shader.ts): its colours and four pictures, worked out here once. */

import { clamp } from './ease';

const { PI, atan2, cbrt, cos, exp, floor, hypot, max, min, pow, round, sin, sqrt } = Math;
export type Rgb = [number, number, number];

const hash = (n: number) => { const v = sin((n & 4095) * 127.1 + 11.7) * 43758.5453; return v - floor(v); };

/** An OKLCH colour in linear light, its chroma lowered until a screen has it. */
function oklch(L: number, chroma: number, hue: number): Rgb {
    let c: number[] = [0, 0, 0];
    for (let i = 0, C = chroma; i < 12; i++, C *= .9) {
        const a = C * cos(hue * PI / 180), b = C * sin(hue * PI / 180);
        const l = pow(L + .3963 * a + .2158 * b, 3), m = pow(L - .1056 * a - .0639 * b, 3), s = pow(L - .0895 * a - 1.2915 * b, 3);
        c = [4.0767 * l - 3.3077 * m + .231 * s, -1.2685 * l + 2.6098 * m - .3413 * s, -.0042 * l - .7034 * m + 1.7076 * s];
        if (min(...c) > -.002 && max(...c) < 1.02) break;
    }
    return c.map((v) => clamp(v, 0, 1)) as Rgb;
}

export const toLinear = (rgb: Rgb): Rgb => rgb.map((v) => pow(v, 2.2)) as Rgb;

/** The sea stays a sea, between teal and blue, as near to the accent as water
 *  goes; the accent itself is in its light and in the mark. In the order
 *  Deep, Mid, Dark, Sky, Sun, Glow, Mark. */
export function palette(accent: Rgb, dark: boolean): Rgb[] {
    const [r, g, b] = toLinear(accent);
    const l = cbrt(.4122 * r + .5363 * g + .0515 * b), m = cbrt(.2119 * r + .6807 * g + .1074 * b), s = cbrt(.0883 * r + .2817 * g + .63 * b);
    const x = 1.978 * l - 2.4286 * m + .4506 * s, y = .0259 * l + .7828 * m - .8087 * s;
    const C = min(.17, hypot(x, y)), h = atan2(y, x) / PI * 180;
    const sea = 222 + clamp((h - 222 + 900) % 360 - 180, -30, 24), light = sea - (sea - 180) * .4;
    return dark
        ? [oklch(.17, .065, sea + 6), oklch(.4, .1, sea), oklch(.22, .075, sea + 6), oklch(.74, .11, light), oklch(.93, C * .07, h), oklch(.72, .12, light), oklch(.95, C * .25, h)]
        : [oklch(.34, .1, sea + 4), oklch(.58, .13, sea), oklch(.4, .11, sea + 4), oklch(.86, .08, light), oklch(.98, C * .06, h), oklch(.79, .12, light), oklch(.98, C * .1, h)];
}

/** The side of the two tiles; they repeat without a seam. */
export const TILE = 256;

/** `water`: its slopes in red and green, its height in blue, in alpha the
 *  light its surface throws. `lace`: the walls between the bubbles of foam. */
export function tiles(): { water: Uint8Array; lace: Uint8Array } {
    const N = TILE, all = N * N;
    const height = new Float32Array(all), slopeX = new Float32Array(all), slopeY = new Float32Array(all);
    let light = new Float32Array(all);
    const wave = Array.from({ length: N }, (_, i) => sin(i / N * 6.28318));
    for (let i = 0; i < 18; i++) {
        const angle = i * 2.39996 + .5, k = 1.6 + 8.5 * pow(i / 17, 1.3), kx = round(cos(angle) * k), ky = round(sin(angle) * k);
        const phase = hash(i + 50) * N | 0, strength = pow(hypot(kx, ky) || 1, -1.75);
        for (let j = 0; j < all; j++) {
            const a = kx * (j & 255) + ky * (j >> 8) + phase, c = wave[(a + 64) & 255] * strength;
            height[j] += wave[a & 255] * strength; slopeX[j] += c * kx; slopeY[j] += c * ky;
        }
    }
    // each point of the surface bends its light a little aside; where it lands together it is bright
    for (let j = 0; j < all; j++) {
        const x = (j & 255) + slopeX[j] * 4.6 + 512, y = (j >> 8) + slopeY[j] * 4.6 + 512, u = x | 0, v = y | 0, p = x - u, q = y - v;
        const row = (v & 255) * N, next = (v + 1 & 255) * N, u0 = u & 255, u1 = u + 1 & 255;
        light[row + u0] += (1 - p) * (1 - q); light[row + u1] += p * (1 - q); light[next + u0] += (1 - p) * q; light[next + u1] += p * q;
    }
    for (let i = 0; i < 2; i++) {
        light = light.map((v, j) => {
            const x = j & 255, y = j - x;
            return (v * 2 + light[(j + N) % all] + light[(j - N + all) % all] + light[y + (x + 1 & 255)] + light[y + (x + 255 & 255)]) / 6;
        });
    }
    const spot = Float32Array.from({ length: 2000 }, (_, i) => hash(i));
    /** How near this point is to the wall between two bubbles, `n` of them along a side. */
    const wall = (px: number, py: number, n: number, seed: number) => {
        const cx = floor(px), cy = floor(py);
        let a = 9, b = 9;
        for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) {
            const k = (cx + i + n) % n + (cy + j + n) % n * n + seed, dx = cx + i + spot[k] - px, dy = cy + j + spot[k + 777] - py, d = dx * dx + dy * dy;
            if (d < a) { b = a; a = d; } else if (d < b) b = d;
        }
        return clamp(1 - (sqrt(b) - sqrt(a)) * 2.2, 0, 1);
    };
    const water = new Uint8ClampedArray(all * 4), lace = new Uint8ClampedArray(all);
    for (let j = 0; j < all; j++) {
        water.set([128 + slopeX[j] * 52, 128 + slopeY[j] * 52, 128 + height[j] * 62, 255 - 255 * exp(-max(0, light[j] - 1) * .5)], j * 4);
        let p = (j & 255) / N + slopeX[j] * .012 + 1, q = (j >> 8) / N + slopeY[j] * .012 + 1;
        p -= p | 0; q -= q | 0;
        lace[j] = 255 * (wall(p * 11, q * 11, 11, 5) * .62 + wall(p * 27, q * 27, 27, 300) * .3 + height[j] * .12);
    }
    return { water: new Uint8Array(water.buffer), lace: new Uint8Array(lace.buffer) };
}

/** In a worker there is no document, and it paints on a canvas of its own. */
function surface(w: number, h: number): CanvasRenderingContext2D {
    const canvas = typeof document === 'undefined' ? new OffscreenCanvas(w, h) : document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const x = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
    x.fillRect(0, 0, w, h);
    return x;
}
const pixels = (x: CanvasRenderingContext2D) => new Uint8Array(x.getImageData(0, 0, x.canvas.width, x.canvas.height).data.buffer);

/** The app's mark, foot first: its line in red, the pages of its book in blue.
 *  `detailed` is the cut with the globe's grid, as the app icon setting has it. */
export function mark(n: number, detailed: boolean): Uint8Array {
    const x = surface(n, n), k = n / 420, book = 'M368 8L186.5 99L5 8V190L186.5 280L368 190Z';
    x.setTransform(k, 0, 0, -k, n / 2 - 186.5 * k, n / 2 + 189.6 * k);
    x.globalCompositeOperation = 'lighter'; x.fillStyle = '#00f'; x.fill(new Path2D(book));
    x.strokeStyle = '#f00'; x.lineJoin = x.lineCap = 'round'; x.lineWidth = 15; x.stroke(new Path2D(book + 'M186.5 8V371'));
    x.clip(new Path2D(book + 'M-60-60H440V440H-60Z'), 'evenodd');
    x.stroke(new Path2D('M5 189.6a181.5 181.5 0 1 0 363 0a181.5 181.5 0 1 0-363 0' + (detailed
        ? 'M95.7 189.6a90.8 181.5 0 1 0 181.6 0a90.8 181.5 0 1 0-181.6 0M38.4 86.6H334.6M5 189.6H368M38.4 293.5H334.6' : '')));
    return pixels(x);
}

export const WORDS_W = 1024, WORDS_H = 256;

/** `Intl.Segmenter`, which the compiler's library does not name yet. */
type Segmenter = new (lang: string, options: { granularity: 'word' }) => { segment(text: string): Iterable<{ segment: string; isWordLike?: boolean }> };

/** Where a line may break: between words, also in a language that writes none apart. */
function pieces(text: string, lang: string): string[] {
    const Segments = (Intl as { Segmenter?: Segmenter }).Segmenter;
    if (/\s/.test(text.trim()) || !Segments) return text.split(/(?<=\s)/);
    return [...new Segments(lang, { granularity: 'word' }).segment(text)].reduce<string[]>((out, { segment, isWordLike }) => {
        // a mark stays with the word before it
        if (isWordLike || !out.length) out.push(segment); else out[out.length - 1] += segment;
        return out;
    }, []);
}

/** The words, foot first, in one line, or in two of about one length where one
 *  has no room; smaller only where two have none. `room`: the picture's width
 *  in css px; `below`: how far the last line reaches under the middle. */
export function words(text: string, { page, size, font, lang, rtl }: { page: number; size: number; font: string; lang: string; rtl: boolean }): { picture: Uint8Array; room: number; below: number } {
    const x = surface(WORDS_W, WORDS_H), room = min(page * .86, 620), k = WORDS_W / room, spare = room - 12;
    x.setTransform(k, 0, 0, -k, WORDS_W / 2, WORDS_H / 2);
    x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = '#fff'; x.direction = rtl ? 'rtl' : 'ltr';
    const width = (s: string) => x.measureText(s.trim()).width;
    x.font = `600 ${size}px ${font}`;
    const parts = pieces(text, lang);
    let lines = [text];
    if (width(text) > spare && parts.length > 1) {
        let best = Infinity;
        for (let n = 1; n < parts.length; n++) {
            const two = [parts.slice(0, n).join(''), parts.slice(n).join('')], widest = max(...two.map(width));
            if (widest < best) { best = widest; lines = two; }
        }
    }
    const shrunk = size * min(1, spare / max(...lines.map(width)));
    x.font = `600 ${shrunk}px ${font}`;
    lines.forEach((line, i) => x.fillText(line.trim(), 0, (i - (lines.length - 1) / 2) * shrunk * 1.25));
    return { picture: pixels(x), room, below: (lines.length - 1) * shrunk * .625 };
}
