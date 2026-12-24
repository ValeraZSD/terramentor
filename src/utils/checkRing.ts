/**
 * The picture a finished mastery check leaves: its own full progress bar bends
 * into a ring. The two ends meet at the top, the knock runs down both sides and
 * throws every piece a little outward, one piece per question, so the gaps open
 * by themselves. A missed question's piece is hollow by the time it stands
 * alone. A check that did not pass has no show: the same ring, still, in plain
 * ink.
 *
 * Pure: `draw(t)` paints the moment t (seconds) on the context it was given and
 * keeps nothing between frames, so any moment can be drawn in any order
 * (`tools/check-pass-close-gates.mjs` draws them all without a browser).
 * Lengths are in rem/16: `scale` carries the interface scale and the screen's
 * pixel ratio.
 */

export type Rgb = [number, number, number];
export interface Box { x: number; y: number; w: number; h: number }

export interface RingSpec {
    /** Every question that counted, in the order asked. */
    results: boolean[];
    passed: boolean;
    width: number;
    /** Where the ring stands: the middle of the words under it, which is not
     *  the bar's when a scrollbar has come beside them. */
    centre: number;
    phone: boolean;
    dark: boolean;
    scale: number;
    /** Where the question's progress bar stood, on this canvas. */
    bar: Box;
    /** The bar's own colour, which the ring starts in. */
    fill: Rgb;
    /** The accent in force on the page, and the card it is drawn on. */
    accent: Rgb;
    card: Rgb;
}

/** When the ends meet, how long the knock takes to reach the bottom, when the tick starts. */
const HIT = 0.52, RUN = 0.3, TICK = HIT + RUN + 0.06;
/** Nothing moves after this. */
export const RING_END = 1.55;
/** The ring's outer radius and its distance from the top. */
export const RING_TOP = 16;
export const ringRadius = (phone: boolean) => (phone ? 51 : 58);
export const ringHeight = (phone: boolean) => RING_TOP + 2 * ringRadius(phone) + 8;

const TAU = Math.PI * 2;
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
/** 0 → 1 between a and b, easing at both ends; `smoother` eases harder. */
const smooth = (a: number, b: number, x: number) => { const u = clamp((x - a) / (b - a), 0, 1); return u * u * (3 - 2 * u); };
const smoother = (a: number, b: number, x: number) => { const u = clamp((x - a) / (b - a), 0, 1); return u * u * u * (10 - 15 * u + 6 * u * u); };
/** A damped spring let go at 0, from 0 to 1. */
const spring = (t: number, w: number, z: number) => {
    if (t <= 0) return 0;
    const r = w * Math.sqrt(1 - z * z);
    return 1 - Math.exp(-z * w * t) * (Math.cos(r * t) + (z * w / r) * Math.sin(r * t));
};
/** Speeds up over the first part `a`, holds its speed, slows over the last part `b`. */
const run = (x: number, a: number, b: number) => {
    const I = (v: number) => { const u = clamp(v, 0, 1); return u * u * u - (u * u * u * u) / 2; };
    const u = clamp(x, 0, 1);
    return (a * I(u / a) + Math.max(0, u - a) - b * I((u - 1 + b) / b)) / (1 - (a + b) / 2);
};

const css = (c: number[]) => `rgb(${c.map(Math.round).join(',')})`;
const mix = (a: Rgb, b: Rgb, k: number) => a.map((v, i) => v + (b[i] - v) * k);
const luminance = (c: Rgb) => {
    const [r, g, b] = c.map(v => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const isDarkCard = (card: Rgb) => luminance(card) < 0.18;
const ratio = (a: Rgb, b: Rgb) => { const [x, y] = [luminance(a), luminance(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

type Hsl = [number, number, number];
const toHsl = ([r255, g255, b255]: Rgb): Hsl => {
    const r = r255 / 255, g = g255 / 255, b = b255 / 255;
    const max = Math.max(r, g, b), d = max - Math.min(r, g, b), l = max - d / 2;
    const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h, d ? d / (1 - Math.abs(2 * l - 1)) : 0, l];
};
const toRgb = ([h, s, l]: Hsl): Rgb => {
    const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h % 2) - 1)), o = l - c / 2;
    const [r, g, b] = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][Math.floor(h) % 6];
    return [(r + o) * 255, (g + o) * 255, (b + o) * 255];
};
const lift = (c: Rgb, by: number) => { const h = toHsl(c); h[2] = clamp(h[2] + by, 0, 1); return toRgb(h); };

/** The accent in its own hue and full in colour, as light as the card asks for.
 *  A dark yellow is lifted: darkened until it reads, it would be a brown. */
export function ringInk(accent: Rgb, card: Rgb, dark: boolean): Rgb {
    const h = toHsl(accent);
    const yellow = Math.max(0, 1 - Math.abs(h[0] - 0.7) / 0.5);
    const want = dark ? 5.2 : 4.6 - 0.9 * yellow;
    if (h[1] > 0.15) h[1] = Math.max(h[1], 0.82);
    if (!dark && yellow > 0) h[2] = Math.min(0.6, h[2] + 0.2 * yellow);
    for (let i = 0; i < 120 && ratio(toRgb(h), card) < want; i++) h[2] = clamp(h[2] + (dark ? 0.008 : -0.004), 0, 1);
    return toRgb(h);
}

export function createRing(x: CanvasRenderingContext2D, spec: RingSpec): { draw: (t: number) => void } {
    const { results, passed, width, centre: cx, phone, dark, scale, bar, fill, accent, card } = spec;
    const n = results.length;
    const out = ringRadius(phone), cy = RING_TOP + out;
    // Full thickness, and the thickness the bar bends at: the knock swells each piece to its full one.
    const thickness = passed ? (phone ? 14 : 16) : (phone ? 10 : 11);
    const bent = passed ? (phone ? 10.5 : 11.5) : thickness;
    // The pieces touch on radius r0 and stand apart on r0 + open.
    const gap = n < 2 ? 0 : n > 14 ? 2.6 : 3.4;
    const open = n < 2 ? 0 : gap / 2 / Math.sin(Math.PI / n);
    const r0 = out - thickness / 2 - open;
    const corner = passed ? 2.8 : 2.4, line = 2.2, half = Math.PI / n;
    // Not passed is told in plain ink; the accent comes with the pass.
    const ink: Rgb = passed ? ringInk(accent, card, dark) : dark ? [190, 190, 190] : [88, 88, 88];
    // One light from above over the whole ring, not one per piece.
    const light = [lift(ink, dark ? 0.05 : 0.04), ink, lift(ink, dark ? -0.05 : -0.02)];
    const ts = 0.88 * (out / 51), tickWidth = 4.6 * (out / 51);
    const [A, B, C] = [[-13, 0.5], [13, -9.5], [-4.5, 9]].map(p => p.map(v => v * ts));
    const la = Math.hypot(C[0] - A[0], C[1] - A[1]), lb = Math.hypot(B[0] - C[0], B[1] - C[1]);

    const circle = (r: number) => { x.moveTo(cx + r, cy); x.arc(cx, cy, r, 0, TAU); };

    /** A piece from angle a to b (0 = twelve o'clock) on radius r, h thick; g is
     *  taken off each side in length, so gaps are parallel; corners rounded by c;
     *  drawn d inside its own edge. */
    const band = (from: number, to: number, r: number, h: number, g: number, c: number, d: number) => {
        const ro = r + h / 2 - d, ri = r - h / 2 + d;
        const eo = Math.asin((g + d) / ro), ei = Math.asin((g + d) / ri), m = c * 1.15;
        // A narrow piece (26 questions on) has less room on its inner edge than two full corners take.
        const ci = Math.min(c, 0.78 * ri * ((to - from) / 2 - ei)), mi = ci * 1.15;
        const a = from - Math.PI / 2, b = to - Math.PI / 2;
        const at = (rad: number, t: number): [number, number] => [cx + rad * Math.cos(t), cy + rad * Math.sin(t)];
        if (c < 0.05) {
            x.moveTo(...at(ro, a + eo));
            x.arc(cx, cy, ro, a + eo, b - eo);
            x.arc(cx, cy, ri, b - ei, a + ei, true);
        } else {
            const e = at(ri, b - ei - mi / ri), f = at(ro, a + eo + m / ro);
            x.moveTo(...f);
            x.arc(cx, cy, ro, a + eo + m / ro, b - eo - m / ro);
            x.arcTo(...at(ro, b - eo), ...at((ro + ri) / 2, b - (eo + ei) / 2), c);
            x.arcTo(...at(ri, b - ei), ...e, ci);
            x.arc(cx, cy, ri, b - ei - mi / ri, a + ei + mi / ri, true);
            x.arcTo(...at(ri, a + ei), ...at((ro + ri) / 2, a + (eo + ei) / 2), ci);
            x.arcTo(...at(ro, a + eo), ...f, c);
        }
        x.closePath();
    };

    /** The bar as a strap: its middle hangs, its ends come up. Walked from the middle both ways. */
    const strap = (t: number) => {
        const M = 100, E = 12;
        const bend = run(t / HIT, 0.42, 0.1);
        const early = (phone ? 0.5 : 0.1) * (1 - smooth(0.08, 0.5, t)) * (1 - bend);
        const l = (bar.w + (TAU * r0 - bar.w) * smooth(0, phone ? 0.42 : 0.36, t)) / 2;
        const h = (bar.h + (bent - bar.h) * smooth(0.1, HIT, t)) / 2;
        const go = smooth(0, 0.36, t), from = bar.y + bar.h / 2, mid = from + (cy - from) * go;
        const middle = bar.x + bar.w / 2 + (cx - bar.x - bar.w / 2) * go;
        const e = Math.min(bar.h / 2 * (1 - smooth(HIT - 0.1, HIT, t)) + 0.01, h);
        const angle = (d: number) => { const u = (d / l) * Math.PI; return bend * (u + early * Math.sin(u)); };
        // Even steps, then fine ones round the end's corner.
        const S = [0], X = [0], Y = [0], turn = [0];
        let top = 0;
        for (let j = 1; j <= M; j++) {
            S.push(j <= M - E ? ((l - e) * j) / (M - E) : l - e + e * Math.sin(((j - M + E) / E) * Math.PI / 2));
            const d = S[j] - S[j - 1], a = angle((S[j] + S[j - 1]) / 2);
            X.push(X[j - 1] + Math.cos(a) * d);
            Y.push(Y[j - 1] - Math.sin(a) * d);
            turn.push(angle(S[j]));
            top = Math.min(top, Y[j]);
        }
        const outer: [number, number][] = [], inner: [number, number][] = [];
        for (let i = -M; i <= M; i++) {
            const j = Math.abs(i), s = i < 0 ? -1 : 1;
            const px = middle + s * X[j], py = mid - top / 2 + Y[j], nx = s * Math.sin(turn[j]), ny = Math.cos(turn[j]);
            const v = j > M - E ? h - e + e * Math.cos(((j - M + E) / E) * Math.PI / 2) : h;
            outer.push([px + nx * v, py + ny * v]);
            inner.push([px - nx * v, py - ny * v]);
        }
        x.beginPath();
        outer.forEach((q, i) => (i ? x.lineTo(...q) : x.moveTo(...q)));
        inner.reverse().forEach(q => x.lineTo(...q));
        x.closePath();
        x.fill();
    };

    /** When the knock reaches piece i. */
    const reached = (i: number) => HIT - 0.015 + RUN * (1 - Math.abs(((i + 0.5) / n) * 2 - 1) - 1 / n);
    /** How far out piece i stands: a spring, its last trace brought to rest. */
    const away = (i: number, t: number) => {
        const since = t - reached(i), u = spring(since, 27, 0.34 + 0.16 * (reached(i) - HIT) / RUN);
        return Math.max(0, u + (1 - u) * smooth(0.45, 0.7, since));
    };
    /** A missed question's window: nothing, or one line inside the piece's edge. */
    const hollow = (i: number, r: number, h: number, g: number) => {
        const mid = ((i + 0.5) / n) * TAU, len = 2 * half * (r - h / 2 + line) - 2 * (g + line);
        if (len > 0.2) band(mid - half, mid + half, r, h, g, Math.max(0.05, Math.min(1.5, len / 2.6, (h - 2 * line) / 2.6)), line);
    };
    /** It empties in the moment the knock throws it. */
    const emptied = (i: number, t: number) => smooth(-0.05, 0.035, t - reached(i));
    /** Half way there, the window is rubbed out of the solid piece, so no seam shows. */
    const rub = (i: number, t: number, r: number, h: number, g: number) => {
        const k = emptied(i, t);
        if (results[i] || n < 2 || k <= 0 || k >= 1) return;
        x.save();
        x.globalCompositeOperation = 'destination-out';
        x.globalAlpha = k;
        x.beginPath();
        hollow(i, r, h, g);
        x.fill();
        x.restore();
    };
    const piece = (i: number, t: number) => {
        const u = away(i, t), mid = ((i + 0.5) / n) * TAU, r = r0 + open * u, g = (gap / 2) * u;
        const h = bent + (thickness - bent) * smooth(0, 0.2, t - reached(i));
        x.beginPath();
        if (n > 1) {
            band(mid - half, mid + half, r, h, g, Math.max(1e-3, corner * Math.min(1, u)), 0);
            if (!results[i] && emptied(i, t) >= 1) hollow(i, r, h, g);
        } else {
            for (const d of [h / 2, -h / 2, ...(results[0] ? [] : [h / 2 - line, line - h / 2])]) circle(r + d);
        }
        x.fill('evenodd');
        rub(i, t, r, h, g);
    };

    const draw = (moment: number) => {
        const t = passed ? moment : RING_END;
        x.setTransform(scale, 0, 0, scale, 0, 0);
        x.clearRect(0, 0, width, ringHeight(phone));
        if (!n) return;
        const own = smooth(0.05, 0.5, t), paint = x.createLinearGradient(0, cy - out, 0, cy + out);
        light.forEach((c, i) => paint.addColorStop(i / 2, css(mix(fill, c, own))));
        x.fillStyle = paint;
        if (t < HIT) { strap(t); return; }
        // What the knock has not reached yet is still one band.
        let a = 0;
        while (a < n / 2 && t > reached(a)) a++;
        if (a < n / 2) {
            x.beginPath();
            if (a) band((a / n) * TAU, TAU - (a / n) * TAU, r0, bent, 0, 0, 0);
            else { circle(r0 + bent / 2); circle(r0 - bent / 2); }
            x.fill('evenodd');
            for (let i = a; i < n - a; i++) rub(i, t, r0, bent, 0);
        }
        for (let i = 0; i < n; i++) if (t > reached(i)) piece(i, t);
        if (passed && t > TICK) {
            const d = smoother(-0.11, 0.25, t - TICK) * (la + lb), f = Math.min(1, d / la), g = clamp((d - la) / lb, 0, 1);
            x.beginPath();
            x.moveTo(cx + A[0], cy + A[1]);
            x.lineTo(cx + A[0] + (C[0] - A[0]) * f, cy + A[1] + (C[1] - A[1]) * f);
            if (g > 0) x.lineTo(cx + C[0] + (B[0] - C[0]) * g, cy + C[1] + (B[1] - C[1]) * g);
            x.lineWidth = tickWidth;
            x.lineCap = x.lineJoin = 'round';
            x.strokeStyle = css(ink);
            x.stroke();
        }
    };
    return { draw };
}
