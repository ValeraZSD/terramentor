/**
 * The lights of a course being written, drawn over the learner's own globe.
 *
 * The globe itself (`GlobeMap`) draws the land; this draws what is new on it, from
 * the same memory the islands are drawn from (`sceneState.ts`):
 *
 *  - a planned topic is a small ring at the place its meaning gave it;
 *  - the topic in work is a ring that breathes, with its title;
 *  - a written topic is lit: a spark flies to it over the ground from the topic
 *    written before, and its light comes on where the spark lands.
 *
 * Pure drawing: no React, no clock of its own, no request. Everything is a function
 * of the moment it is given, so a frame drawn again is the same frame.
 */
import type { GlobeView } from '../../atlas/GlobeMap';
import { slerp } from '../../atlas/globeFlight';
import { angleBetween, type Vec3 } from '../../atlas/globeProjection';
import { contentDirection, isRtl } from '../../../utils/direction';
import { characters } from '../../answer/charDiff';
import type { SceneMoment, SceneTopic } from '../sceneState';

/** How long a spark is in the air, in seconds. */
export const FLIGHT_S = 0.85;
/** A topic is counted as written once its spark is about to land. */
export const LANDED_S = 0.7;
/** A ring comes up in this long. */
const RISE_S = 0.7;
/** The light that comes on is this much larger at first, and calms down. */
const BLOOM_S = 1.1;
/** Those that arrive together follow each other by this much, in seconds. */
const STAGGER_S = 0.035;
/** Dots a spark leaves behind it. */
const TAIL = 14;
/** How far a light reaches over the ground round it, in pixels at rest. */
const POOL = 52;
/** Below this a place is on the rim, and goes out before it is round the back. */
const LIMB = 0.34;

export interface Place {
    u: Vec3;
    /** Where it was before the land changed, and since when it is on its way. */
    from: Vec3;
    movedAt: number;
    /** When the place was first known, in the scene's seconds. */
    at: number;
}

export interface LightsLook {
    w: number;
    h: number;
    dark: boolean;
    /** Motion is reduced: nothing flies or breathes, things fade in. */
    still: boolean;
    em: number;
    font: string;
    accent: [number, number, number];
    ink: string;
    /** The colour a light stands off the land with. */
    ring: string;
    /** No title is written above this line: the corner buttons are there. */
    top: number;
    /** …nor below this one, where the page's own words begin. */
    bottom: number;
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const ease = (t: number) => t * t * (3 - 2 * t);
const css = (c: number[], a: number) => `rgba(${c.map(v => Math.round(clamp(v, 0, 1) * 255)).join(',')},${a})`;
const mix = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * t);

/** Where a place is drawn at this moment: it glides when the land under it was laid out again. */
export function placeAt(p: Place, now: number): Vec3 {
    const t = clamp((now - p.movedAt) / 0.7, 0, 1);
    return t >= 1 ? p.u : slerp(p.from, p.u, ease(t));
}

/** When a topic's light begins: it needs to be written AND to have a place. */
export function litFrom(topic: SceneTopic, place: Place): number {
    const doneAt = topic.doneAt ?? Infinity;
    // Known since the picture began: what was written before that is lit already, without a flight.
    return place.at > 0 ? Math.max(doneAt, place.at + 0.35) : doneAt;
}

/** How many topics the picture shows as written. One without a place counts too: the page's number is the run's. */
export function landedAt(moment: SceneMoment): number {
    if (moment.said) return moment.done;
    let n = 0;
    for (const p of moment.tree) for (const s of p.sections) for (const t of s.topics) {
        if (t.doneAt !== null && moment.now >= t.doneAt + LANDED_S) n++;
    }
    return n;
}

function glow(size: number, stops: [number, string][]): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return c;
    const f = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    for (const [at, colour] of stops) f.addColorStop(at, colour);
    g.fillStyle = f;
    g.fillRect(0, 0, size, size);
    return c;
}

/** The same scatter on every screen: a star is not worth a random number. */
const STARS = Array.from({ length: 170 }, (_, i) => {
    const r = (k: number) => { const v = Math.sin((i + 1) * k) * 43758.5453; return v - Math.floor(v); };
    return { x: r(12.9898), y: r(78.233), s: 0.5 + r(37.719) ** 3 * 1.1, a: 0.16 + 0.5 * r(93.989) ** 2 };
});

export interface Lights {
    draw: (g: CanvasRenderingContext2D, view: GlobeView, moment: SceneMoment, places: Map<string, Place>, seen: number) => void;
    /** Where the title of the topic in work was last written, or null. */
    title: () => { x0: number; y0: number; x1: number; y1: number } | null;
}

export function createLights(look: LightsLook): Lights {
    const { w, h, dark, still, em, accent } = look;
    const bright = dark ? mix(accent, [1, 1, 1], 0.45) : accent;
    const halo = glow(128, dark
        ? [[0, css(bright, 0.95)], [0.18, css(accent, 0.62)], [0.48, css(accent, 0.2)], [1, css(accent, 0)]]
        : [[0, css(accent, 0.62)], [0.3, css(accent, 0.36)], [0.62, css(accent, 0.12)], [1, css(accent, 0)]]);
    const spark = glow(48, dark
        ? [[0, css([1, 1, 1], 1)], [0.3, css(bright, 0.8)], [1, css(accent, 0)]]
        : [[0, css(accent, 1)], [0.4, css(accent, 0.55)], [1, css(accent, 0)]]);
    const core = dark ? css(mix(accent, [1, 1, 1], 0.86), 1) : css(accent, 1);
    const line = dark ? css(bright, 0.9) : css(accent, 0.9);
    const unit = clamp(Math.min(w, look.bottom) / 620, 0.72, 1.15) * Math.sqrt(em);

    const stamp = (g: CanvasRenderingContext2D, img: HTMLCanvasElement, x: number, y: number, r: number, a: number) => {
        if (a <= 0.004 || r <= 0) return;
        g.globalAlpha = Math.min(1, a);
        g.drawImage(img, x - r, y - r, r * 2, r * 2);
    };

    /** The air round the planet, and on a dark page the sky behind it. */
    const sky = (g: CanvasRenderingContext2D, v: GlobeView, seen: number) => {
        if (dark) {
            g.fillStyle = css(mix(accent, [1, 1, 1], 0.8), 1);
            for (const s of STARS) {
                const x = s.x * w, y = s.y * h;
                const d = Math.hypot(x - v.cx, y - v.cy) / v.R;
                if (d < 1.03) continue;
                g.globalAlpha = s.a * seen * clamp((d - 1.03) / 0.12, 0, 1);
                g.beginPath();
                g.arc(x, y, s.s, 0, 7);
                g.fill();
            }
        }
        const air = g.createRadialGradient(v.cx, v.cy, v.R * 0.93, v.cx, v.cy, v.R * 1.17);
        const c = dark ? mix(accent, [0.55, 0.75, 1], 0.45) : mix(accent, [0.45, 0.62, 0.85], 0.5);
        const a = (dark ? 0.34 : 0.2) * seen;
        air.addColorStop(0, css(c, 0));
        air.addColorStop(0.27, css(c, a * 0.55));
        air.addColorStop(0.3, css(c, a));
        air.addColorStop(0.5, css(c, a * 0.34));
        air.addColorStop(1, css(c, 0));
        g.globalAlpha = 1;
        g.fillStyle = air;
        g.beginPath();
        g.arc(v.cx, v.cy, v.R * 1.17, 0, Math.PI * 2);
        g.arc(v.cx, v.cy, v.R * 0.93, 0, Math.PI * 2, true);
        g.fill('evenodd');
        // One light from the upper left: the ball is round, and the far side of it lies in the evening.
        const ball = (x: number, y: number, r0: number, r1: number, stops: [number, string][]) => {
            const f = g.createRadialGradient(v.cx + x * v.R, v.cy + y * v.R, r0 * v.R, v.cx + x * v.R, v.cy + y * v.R, r1 * v.R);
            for (const [t, colour] of stops) f.addColorStop(t, colour);
            g.fillStyle = f;
            g.beginPath();
            g.arc(v.cx, v.cy, v.R, 0, Math.PI * 2);
            g.fill();
        };
        g.globalAlpha = seen;
        const deep = dark ? [0.01, 0.02, 0.05] : [0.1, 0.2, 0.34];
        ball(-0.34, -0.42, 0.55, 1.62, [[0, css(deep, 0)], [0.45, css(deep, dark ? 0.2 : 0.06)], [1, css(deep, dark ? 0.72 : 0.3)]]);
        ball(-0.42, -0.5, 0, 0.95, [[0, css([1, 1, 1], dark ? 0.13 : 0.34)], [0.5, css([1, 1, 1], dark ? 0.045 : 0.12)], [1, css([1, 1, 1], 0)]]);
    };

    let written: ReturnType<Lights['title']> = null;
    /** The title of the topic in work, on a slip of its own: the land under it has names too. */
    const slip = (g: CanvasRenderingContext2D, text: string, x: number, y: number, off: number, a: number) => {
        if (a <= 0.02) return;
        const px = 13.5 * em;
        g.font = `600 ${px}px ${look.font}`;
        // A title is written in its own direction, whatever the page's is.
        g.direction = contentDirection(text) ?? (isRtl() ? 'rtl' : 'ltr');
        const most = Math.min(w * 0.7, 270 * em);
        let shown = text;
        if (g.measureText(shown).width > most) {
            const signs = characters(text);
            while (signs.length > 4 && g.measureText(`${signs.join('')}…`).width > most) signs.pop();
            shown = `${signs.join('').trimEnd()}…`;
        }
        const wide = g.measureText(shown).width + 18 * em, high = 25 * em;
        const left = clamp(x - wide / 2, 8, w - wide - 8);
        const above = y - off - high >= look.top;
        const top = above ? y - off - high : y + off;
        if (top + high > look.bottom) return;
        written = { x0: left - 3, y0: top - 3, x1: left + wide + 3, y1: top + high + 3 };
        g.globalAlpha = a * 0.94;
        g.beginPath();
        g.roundRect(left, top, wide, high, high / 2);
        const foot = clamp(x, left + high / 2 + 5, left + wide - high / 2 - 5), tip = above ? top + high : top, dir = above ? 5 : -5;
        g.moveTo(foot - 5, tip - Math.sign(dir) * 0.5);
        g.lineTo(foot, tip + dir);
        g.lineTo(foot + 5, tip - Math.sign(dir) * 0.5);
        g.fillStyle = dark ? css(mix(accent, [0.03, 0.05, 0.09], 0.8), 1) : css([1, 1, 1], 1);
        g.shadowColor = `rgba(0,0,0,${dark ? 0.5 : 0.22})`;
        g.shadowBlur = 8;
        g.fill();
        g.shadowBlur = 0;
        g.globalAlpha = a;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillStyle = dark ? css([1, 1, 1], 1) : look.ink;
        g.fillText(shown, left + wide / 2, top + high / 2 + 0.5);
    };

    const draw: Lights['draw'] = (g, v, m, places, seen) => {
        const now = m.now;
        written = null;
        sky(g, v, seen);
        const at = (id: string) => {
            const p = places.get(id);
            if (!p) return null;
            const u = placeAt(p, now), s = v.spot(u, 0.004);
            return { p, u, x: s.x, y: s.y, on: ease(clamp(s.front / LIMB, 0, 1)) * seen };
        };
        const zoom = unit * clamp(0.82 + 0.3 * (v.k - 1), 0.82, 1.35);
        const over = m.end === 'complete' && m.said ? now - m.readyAt : -1;

        // ---- rings and lights, the ones already lit first
        g.globalCompositeOperation = 'source-over';
        const topics: { t: SceneTopic; q: NonNullable<ReturnType<typeof at>>; lit: number }[] = [];
        let k = 0;
        for (const p of m.tree) for (const s of p.sections) for (const t of s.topics) {
            const q = at(t.id);
            if (q) topics.push({ t, q, lit: litFrom(t, q.p) + (still ? 0 : (k++ % 24) * (t.doneDur < 1 ? STAGGER_S : 0)) });
        }
        const order = topics.filter(x => Number.isFinite(x.lit)).sort((a, b) => a.lit - b.lit || a.t.n - b.t.n);
        const before = new Map(order.map((x, i) => [x.t.id, i ? order[i - 1] : null]));
        const start = m.tree.length ? at(m.tree[0].id) : null;

        // The ground round what is written is lit first, under every light: one lit land, not dots with edges.
        g.globalCompositeOperation = dark ? 'lighter' : 'source-over';
        for (const { q, lit } of topics) {
            const on = clamp((now - lit - (still ? 0 : FLIGHT_S)) / (still ? 0.4 : 1.4), 0, 1);
            if (on > 0) stamp(g, halo, q.x, q.y, POOL * zoom, q.on * ease(on) * (dark ? 0.3 : 0.34));
        }
        g.globalCompositeOperation = 'source-over';

        for (const { t, q, lit } of topics) {
            const up = ease(clamp((now - q.p.at - t.i * STAGGER_S) / RISE_S, 0, 1));
            const flown = still ? now - lit : now - lit - FLIGHT_S;
            const glowed = clamp(flown / (still ? 0.4 : 0.22), 0, 1);
            const active = m.active?.id === t.id && m.end === null;
            if (glowed < 1 && q.on > 0.01) {
                // Not written yet: a ring, and the one in work breathes.
                const breath = active && !still ? 0.5 + 0.5 * Math.sin(now * 3.4) : active ? 1 : 0;
                const r = (active ? 6.6 + 1.6 * breath : 3.6) * zoom * up;
                g.globalAlpha = q.on * up * (1 - glowed) * (active ? 1 : dark ? 0.75 : 0.7);
                g.beginPath();
                g.arc(q.x, q.y, Math.max(0.1, r), 0, 7);
                g.fillStyle = look.ring;
                g.fill();
                g.lineWidth = (active ? 2.8 : 1.6) * unit;
                g.strokeStyle = line;
                g.stroke();
                if (active) stamp(g, halo, q.x, q.y, (26 + 12 * breath) * zoom, q.on * (0.45 + 0.3 * breath));
            }
            if (glowed > 0 && q.on > 0.01) {
                const age = still ? 9 : flown / BLOOM_S;
                const bloom = age < 1 ? (1 - ease(clamp(age, 0, 1))) : 0;
                // The end: one wave runs through the whole course, in its own order.
                const wave = over >= 0 && !still ? Math.exp(-(((over - 0.15 - (t.n / Math.max(1, m.done)) * 1.1) / 0.16) ** 2)) : 0;
                const a = q.on * glowed;
                g.globalCompositeOperation = dark ? 'lighter' : 'source-over';
                stamp(g, halo, q.x, q.y, (24 + 30 * bloom + 18 * wave) * zoom, a * (0.78 + 0.22 * Math.max(bloom, wave)));
                g.globalCompositeOperation = 'source-over';
                g.globalAlpha = a;
                g.beginPath();
                g.arc(q.x, q.y, (4.4 + 2.4 * bloom + 1.6 * wave) * zoom, 0, 7);
                g.fillStyle = core;
                g.fill();
                if (!dark) {
                    g.lineWidth = 2 * unit;
                    g.strokeStyle = look.ring;
                    g.stroke();
                }
                if (bloom > 0.02) {
                    // One ring runs out over the ground where the spark came down.
                    g.globalAlpha = a * bloom * 0.7;
                    g.lineWidth = 1.6 * unit * bloom + 0.3;
                    g.strokeStyle = line;
                    g.beginPath();
                    g.arc(q.x, q.y, (7 + 34 * (1 - bloom)) * zoom, 0, 7);
                    g.stroke();
                }
            }
        }

        // ---- sparks in the air
        if (!still) {
            g.globalCompositeOperation = dark ? 'lighter' : 'source-over';
            for (const { t, q, lit } of topics) {
                const f = (now - lit) / FLIGHT_S;
                if (f <= 0 || f >= 1.35) continue;
                const from = before.get(t.id)?.q ?? start;
                const a0 = from ? from.u : q.u;
                const span = angleBetween(a0, q.u);
                // A place it already is at is reached from right above it.
                const height = clamp(span * 0.32, 0.09, 0.3);
                for (let i = TAIL; i >= 0; i--) {
                    const x = clamp(f - i * 0.022, 0, 1);
                    if (f - i * 0.022 < 0 || (i > 0 && f - i * 0.022 > 1)) continue;
                    const e = ease(x);
                    const s = v.spot(span < 0.004 ? q.u : slerp(a0, q.u, e), height * 4 * e * (1 - e));
                    // In the air it is seen a little past the rim of the ground.
                    const on = clamp((s.front + 0.12) / 0.16, 0, 1) * seen;
                    const head = i === 0;
                    const gone = f > 1 ? 1 - (f - 1) / 0.35 : 1;
                    stamp(g, spark, s.x, s.y, (head ? 12 : 7 * (1 - i / (TAIL + 2))) * zoom, on * gone * (head ? 1 : 0.55 * (1 - i / TAIL)));
                }
            }
            g.globalCompositeOperation = 'source-over';
        }

        // ---- the topic in work
        const active = m.end === null ? topics.find(x => x.t.id === m.active?.id) : undefined;
        if (active && active.q.on > 0.5) {
            const up = clamp((now - active.q.p.at) / RISE_S, 0, 1);
            slip(g, active.t.title, active.q.x, active.q.y, 18 * zoom, (active.q.on - 0.5) * 2 * up);
        }
        g.globalAlpha = 1;
    };

    return { draw, title: () => written };
}
