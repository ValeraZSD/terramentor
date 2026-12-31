/**
 * What makes the planet a body in a space. On a dark page a few stars and a thin air in the app's colour
 * round it; on a light one the light of a day on it, and its shadow behind it.
 * Drawn by the planet itself, so every view of it has the same (`GlobeMap`).
 */
type Rgb = [number, number, number];

/** The same scatter on every screen: a star is not worth a random number. */
const STARS = Array.from({ length: 170 }, (_, i) => {
    const r = (k: number) => { const v = Math.sin((i + 1) * k) * 43758.5453; return v - Math.floor(v); };
    return { x: r(12.9898), y: r(78.233), s: 0.5 + r(37.719) ** 3 * 1.1, a: 0.16 + 0.5 * r(93.989) ** 2 };
});
/** How far out the air goes, in the planet's radius. */
const AIR = 1.17;

const mix = (a: Rgb, b: Rgb, t: number) => a.map((v, i) => Math.round(v + (b[i] - v) * t)).join();

/** Drawn before the planet's own body, which covers what is behind it. `accent` in 0 to 255. */
export function drawAir(g: CanvasRenderingContext2D, w: number, h: number, cx: number, cy: number, R: number, accent: Rgb): void {
    g.fillStyle = `rgb(${mix(accent, [255, 255, 255], 0.8)})`;
    for (const s of STARS) {
        const x = s.x * w, y = s.y * h, d = Math.hypot(x - cx, y - cy) / R;
        if (d < 1.03) continue;
        g.globalAlpha = s.a * Math.min(1, (d - 1.03) / 0.12);
        g.beginPath();
        g.arc(x, y, s.s, 0, 7);
        g.fill();
    }
    const c = mix(accent, [140, 191, 255], 0.45), air = g.createRadialGradient(cx, cy, R * 0.99, cx, cy, R * AIR);
    for (const [at, a] of [[0, 0.34], [0.25, 0.14], [1, 0]]) air.addColorStop(at, `rgba(${c},${a})`);
    g.globalAlpha = 1;
    g.fillStyle = air;
    g.beginPath();
    g.arc(cx, cy, R * AIR, 0, Math.PI * 2);
    g.fill();
}

/** How much of its colour a land keeps: all of it, but where a course is being made (`own`) every other
 *  course's stands back, so the new one stands out of itself. */
export const keepsColour = (course: number | undefined, own: number | null | undefined, dark: boolean): number =>
    own === undefined || course === own ? 1 : dark ? 0.68 : 0.55;

/** The light on a light page's planet comes from the upper left, this far from the middle in the planet's radius. */
const LIGHT = [-0.36, -0.42];
/** How much of the day is gone, from under the light to the far edge: none under it, so a white point stands off the land there. */
const DUSK: [number, number][] = [[0, 0], [0.36, 0], [0.52, 0.03], [0.68, 0.085], [0.84, 0.17], [1, 0.285]];

/** On a light page the planet lets a soft shadow fall behind it, away from its light: in the sea's hue, never a black one. */
export function drawFall(g: CanvasRenderingContext2D, cx: number, cy: number, R: number, tone: Rgb): void {
    const x = cx - LIGHT[0] * R * 0.16, y = cy - LIGHT[1] * R * 0.24, f = g.createRadialGradient(x, y, R * 0.9, x, y, R * 1.16);
    for (const [at, a] of [[0, 0.3], [0.3, 0.17], [0.6, 0.06], [1, 0]]) f.addColorStop(at, `rgba(${tone},${a})`);
    g.fillStyle = f;
    g.beginPath();
    g.arc(x, y, R * 1.16, 0, Math.PI * 2);
    g.fill();
}

/** The ball's own shade over its sea and land, on a light page: less light and no tone of its own, so what is in
 *  it keeps its hue. Not a `multiply`: a blend this large, on every frame, is dear for a graphics card. */
export function drawDusk(g: CanvasRenderingContext2D, cx: number, cy: number, R: number): void {
    const x = cx + LIGHT[0] * R, y = cy + LIGHT[1] * R, far = R * (1 + Math.hypot(LIGHT[0], LIGHT[1]));
    const side = g.createRadialGradient(x, y, 0, x, y, far), edge = g.createRadialGradient(cx, cy, R * 0.8, cx, cy, R);
    for (const [at, a] of DUSK) side.addColorStop(at, `rgba(0,0,0,${a})`);
    for (const [at, a] of [[0, 0], [0.6, 0.03], [1, 0.115]]) edge.addColorStop(at, `rgba(0,0,0,${a})`);
    for (const f of [side, edge]) {
        g.fillStyle = f;
        g.fillRect(cx - R, cy - R, R * 2, R * 2);
    }
}

/** The soft light round a topic that is proven: one picture for each colour. */
const glows = new Map<string, HTMLCanvasElement>();
export function glowPicture(rgb: string): HTMLCanvasElement {
    let c = glows.get(rgb);
    if (c) return c;
    c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d', { willReadFrequently: true }), f = g?.createRadialGradient(32, 32, 0, 32, 32, 32), at = (rgb.match(/\d+/g) ?? []).slice(0, 3).join();
    if (g && f) {
        for (const [t, a] of [[0, 0.7], [0.35, 0.36], [0.65, 0.1], [1, 0]]) f.addColorStop(t, `rgba(${at},${a})`);
        g.fillStyle = f;
        g.fillRect(0, 0, 64, 64);
    }
    if (glows.size > 60) glows.clear();
    glows.set(rgb, c);
    return c;
}
