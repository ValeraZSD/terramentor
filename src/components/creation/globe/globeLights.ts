/**
 * The lights of a course being written, drawn over the learner's own globe, and how far each piece
 * of its land has its colour (`colouredAt`).
 *
 * The globe itself (`GlobeMap`) draws the land; this draws what is new on it, from
 * the page's memory of the run (`sceneState.ts`):
 *
 *  - a planned topic is a small ring at the place its meaning gave it;
 *  - the topic in work is a ring that breathes;
 *  - a written topic is lit: a spark flies to it over the ground from the topic
 *    written before, and its light comes on where the spark lands;
 *  - a section and a phase have a place on the land too: when the last of what is under it has
 *    landed, a small dot comes on there. It is no topic, and is not to be counted as one.
 *
 * They have the course's own colour, the one its land is painted in, at a tone that stands off any land
 * (`lightTones`): a bright point in its own soft glow.
 *
 * Pure drawing: no React, no clock of its own, no request. Everything is a function
 * of the moment it is given, so a frame drawn again is the same frame.
 */
import { type CourseHue, courseHues, fillAtLuminance, hueBeside } from '../../atlas/atlasColors';
import type { GlobeView } from '../../atlas/GlobeMap';
import { slerp } from '../../atlas/globeFlight';
import { angleBetween, type Vec3 } from '../../atlas/globeProjection';
import type { SceneMoment, ScenePhase, SceneTopic } from '../sceneState';

/** The colours on the planet: every course on the map as the Atlas has it, and the one being made beside them.
 *  The others keep theirs, whatever comes. Its own `color` goes before the map's: a look that comes late is newer.
 *  A course that was on the map when the page opened (`known`) is no new one: it has the Atlas's colour too. */
export function planetHues(regions: readonly { projects: { id: number; color: string | null }[] }[], own: number | null, color: string | null, known = false): Map<number, CourseHue> {
    const all = regions.flatMap(r => r.projects);
    if (known) return courseHues(all.map(p => (p.id === own && color ? { id: p.id, color } : p)));
    const hues = courseHues(all.filter(p => p.id !== own));
    if (own !== null) hues.set(own, hueBeside(hues, { id: own, color: color ?? all.find(p => p.id === own)?.color ?? null }));
    return hues;
}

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
/** After so many of them the next ones start over, or the last would wait too long. */
const CROWD = 24;
/** Dots a spark leaves behind it. */
const TAIL = 14;
/** How far a light reaches over the ground round it, in pixels at rest. */
const POOL = 52;
/** Below this a place is on the rim, and goes out before it is round the back. */
const LIMB = 0.34;
/** A light under a name loses this much of itself; one this many pixels beside the letters, nothing. */
const UNDER = 0.6;
const UNDER_PX = 2;
/** A section's or a phase's mark beside a topic's: the bright points on the land are as many as the page counts. */
const HEADING = 0.65;
/** An answer under way is waited for this long, in seconds: then the count goes on without a light, and the phases are named. */
export const UNANSWERED_S = 12;
/** The glow of a phase falls to this once another one lights up, in so many seconds: what glows is the phase that is named. */
const PAST = 0.4;
const PAST_S = 1.6;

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
    /** Motion is reduced: nothing flies or breathes, things fade in. */
    still: boolean;
    em: number;
    /** The course's, as its land has it. */
    hue: CourseHue;
    /** On a light page the points are white with a white glow from the start: a coloured one reads as a ring round them. */
    dark: boolean;
    /** What a planned topic's ring is filled with. */
    ring: string;
    /** Where the page's own words begin. */
    bottom: number;
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const ease = (t: number) => t * t * (3 - 2 * t);
const css = (c: number[], a: number) => `rgba(${c.map(v => Math.round(clamp(v, 0, 1) * 255)).join(',')},${a})`;

/** Where a place is drawn at this moment: it glides when the land under it was laid out again. */
export function placeAt(p: Place, now: number): Vec3 {
    const t = clamp((now - p.movedAt) / 0.7, 0, 1);
    return t >= 1 ? p.u : slerp(p.from, p.u, ease(t));
}

/** When a light begins: what it stands for needs to be written AND to have a place. */
export function litFrom(topic: Pick<SceneTopic, 'doneAt'>, place: Place): number {
    const doneAt = topic.doneAt ?? Infinity;
    // Known since the picture began: what was written before that is lit already, without a flight.
    return place.at > 0 ? Math.max(doneAt, place.at + 0.35) : doneAt;
}

export interface Light {
    id: string;
    place: Place;
    /** Its place among those that come up with it, and in the whole course. */
    i: number;
    n: number;
    phase: number;
    heading: boolean;
    /** When it could be lit, and when its spark sets off: those that arrive together follow each other. */
    from: number;
    lit: number;
}

/** Every light of the course: one for each part of it that has a place, topic, section or phase. */
export function lightsOf(tree: ScenePhase[], places: Map<string, Place>, still: boolean): Light[] {
    const all: Light[] = [], air = still ? 0 : FLIGHT_S, stagger = still ? 0 : STAGGER_S;
    let crowd = 0, n = 0;
    const put = (it: Pick<Light, 'id' | 'i' | 'n' | 'phase' | 'heading'>, doneAt: number | null, wait = 0) => {
        const place = places.get(it.id);
        if (!place) return;
        // `wait`, for a heading: how long after its place is known the last of what is under it can land, when all their places come at once.
        const from = litFrom({ doneAt }, place);
        all.push({ ...it, place, from, lit: it.heading && place.at > 0 ? Math.max(from, place.at + 0.35 + wait) : from + (it.heading ? 0 : wait) });
    };
    // A heading goes by when what is under it was written, not by its places: one that comes late, on
    // land of another course's, would put out a heading that is lit. With nothing under it, it is not written.
    const last = (done: (number | null)[]) => (done.length ? Math.max(...done.map(t => t ?? Infinity)) + air : null);
    for (const p of tree) {
        let longest = 0;
        const sections = p.sections.map(s => {
            let late = 0;
            const done = last(s.topics.map(t => {
                // Its turn counts every topic, with a place or without: a place that comes late moves no other light.
                const wait = (crowd++ % CROWD) * (t.doneDur < 1 ? stagger : 0);
                late = Math.max(late, wait + air);
                put({ id: t.id, i: t.i, n: n = t.n, phase: p.i, heading: false }, t.doneAt, wait);
                return t.doneAt === null ? null : t.doneAt + wait;
            }));
            if (!p.plain) put({ id: s.id, i: s.i, n, phase: p.i, heading: true }, done, late);
            longest = Math.max(longest, late + air);
            return done;
        });
        if (!p.plain) put({ id: p.id, i: 0, n, phase: p.i, heading: true }, last(sections), longest);
    }
    // A section left without topics is out of a finished tree, but still on the land: it keeps its ring.
    const drawn = new Set(all.map(l => l.id));
    if (tree.length && !tree[0].plain) for (const id of places.keys()) if (/^p\d+s\d+$/.test(id) && !drawn.has(id)) put({ id, i: 0, n: 0, phase: parseInt(id.slice(1)), heading: true }, null);
    return all;
}

/** How much each phase glows, 0 to 1, from its lights in the order they `land`: the phase of the last one comes up, the others go down. */
export function glowOf(landed: { phase: number; land: number }[], now: number, takes: number): Map<number, number> {
    const levels = new Map<number, number>();
    let lead = -1, since = 0;
    const until = (at: number) => { for (const [p, l] of levels) levels.set(p, clamp(l + (p === lead ? 1 : -1) * (at - since) / takes, 0, 1)); since = at; };
    for (const { phase, land } of landed) {
        if (land > now) break;
        if (phase === lead) continue;
        until(land);
        lead = phase;
        if (!levels.has(lead)) levels.set(lead, 1);
    }
    until(now);
    return levels;
}

/** How many topics the picture shows as written: those whose light has landed. One without a place counts too, the
 *  page's number is the run's: at once when an answer left it `unplaced`, and not later than the wait for an answer. */
export function landedAt(moment: SceneMoment, places: Map<string, Place>, unplaced: Set<string>, still: boolean): number {
    const lit = new Map(lightsOf(moment.tree, places, still).map(l => [l.id, l.lit]));
    let n = 0;
    for (const p of moment.tree) for (const s of p.sections) for (const t of s.topics) {
        if (t.doneAt !== null && moment.now >= Math.min(lit.get(t.id) ?? Infinity, t.doneAt + (unplaced.has(t.id) ? 0 : UNANSWERED_S)) + (still ? 0 : LANDED_S)) n++;
    }
    return n;
}

/** How far each part's piece of land has its colour, 0 to 1: bare ground while it is planned, some of it while it is in work, all
 *  once it is written. In steps, so that the planet is drawn again only for a change that is seen. */
export function colouredAt(moment: SceneMoment, places: Map<string, Place>, still: boolean): Map<string, number> {
    const work = moment.end === null ? moment.active?.id : undefined;
    return new Map(lightsOf(moment.tree, places, still).map(l => [l.id,
        Math.round(24 * Math.max(l.id === work ? 0.3 : 0, ease(clamp((moment.now - l.lit - (still ? 0 : FLIGHT_S / 2)) / 0.35, 0, 1)))) / 24]));
}

/**
 * The tones of the lights, by how bright they come out and not by how light their colour is: a yellow
 * and an indigo stand off their land by the same step. `body` is the glow and the trail, `line` a ring,
 * `core` the point itself.
 */
export function lightTones({ h, s }: CourseHue): Record<'body' | 'line' | 'core', number[]> {
    const tone = (lum: number, sat = s) => (fillAtLuminance(h, sat, lum).match(/\d+/g) ?? []).map(v => Number(v) / 255);
    return { body: tone(0.36), line: tone(0.6), core: tone(0.86) };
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

/** A name on the land: its lines, in the picture's pixels, and how far it is there. */
export interface Named { rows: { x0: number; y0: number; x1: number; y1: number }[]; a: number }

export interface Lights {
    draw: (g: CanvasRenderingContext2D, view: GlobeView, moment: SceneMoment, places: Map<string, Place>, names: Named[]) => void;
}

export function createLights(look: LightsLook): Lights {
    const { w, still, em, dark } = look;
    const { body, line: edge, core: point } = lightTones(look.hue), white = [1, 1, 1];
    const halo = glow(128, !dark ? [[0, css(white, 0.95)], [0.18, css(white, 0.55)], [0.48, css(white, 0.16)], [1, css(white, 0)]] : [[0, css(edge, 0.95)], [0.18, css(body, 0.62)], [0.48, css(body, 0.2)], [1, css(body, 0)]]);
    const spark = glow(48, [[0, css(white, 1)], [0.3, dark ? css(edge, 0.8) : css(white, 0.95)], [1, css(dark ? body : white, 0)]]);
    const core = css(dark ? point : white, 1), line = css(dark ? edge : white, 0.9);
    const unit = clamp(Math.min(w, look.bottom) / 620, 0.72, 1.15) * Math.sqrt(em);

    const stamp = (g: CanvasRenderingContext2D, img: HTMLCanvasElement, x: number, y: number, r: number, a: number) => {
        if (a <= 0.004 || r <= 0) return;
        g.globalAlpha = Math.min(1, a);
        g.drawImage(img, x - r, y - r, r * 2, r * 2);
    };

    const draw: Lights['draw'] = (g, v, m, places, names) => {
        const now = m.now;
        // A light that a name lies over is dimmed under it: the name is read, and the light still seen.
        const under = (x: number, y: number) => {
            let on = 1;
            for (const n of names) for (const r of n.rows) {
                const away = Math.max(r.x0 - x, x - r.x1, r.y0 - y, y - r.y1);
                on = Math.min(on, 1 - n.a * UNDER * clamp(1 - away / UNDER_PX, 0, 1));
            }
            return on;
        };
        const at = (p: Place) => {
            const u = placeAt(p, now), s = v.spot(u, 0.004);
            return { u, x: s.x, y: s.y, on: ease(clamp(s.front / LIMB, 0, 1)) * under(s.x, s.y) };
        };
        const zoom = unit * clamp(0.82 + 0.3 * (v.k - 1), 0.82, 1.35);
        const over = m.end === 'complete' && m.said ? now - m.readyAt : -1;

        // ---- rings and lights, the ones already lit first
        g.globalCompositeOperation = 'source-over';
        const lights = lightsOf(m.tree, places, still).map(t => ({ t, q: at(t.place), lit: t.lit, glow: 1 }));
        const order = lights.filter(x => Number.isFinite(x.lit)).sort((a, b) => a.lit - b.lit || a.t.n - b.t.n);
        // By when they were written: lights that come on together do so in no order that says which phase is in work.
        const takes = still ? 0.4 : PAST_S, levels = glowOf(order.map(x => x.t).filter(t => !t.heading).sort((a, b) => a.from - b.from || a.n - b.n).map(t => ({ phase: t.phase, land: t.from + (still ? 0 : FLIGHT_S) })), now, takes);
        // The whole course glows when it is done, until it goes on.
        const whole = m.end === null ? 1 - clamp((now - m.resumedAt) / takes, 0, 1) : clamp((now - m.endedAt) / takes, 0, 1);
        for (const x of lights) x.glow = PAST + (1 - PAST) * ease(Math.max(whole, levels.get(x.t.phase) ?? 0));
        // A spark comes from the topic written before it, a heading's too.
        const before = new Map<string, typeof order[number] | null>();
        let prior: typeof order[number] | null = null;
        for (const x of order) { before.set(x.t.id, prior); if (!x.t.heading) prior = x; }
        const begin = m.tree.length ? places.get(m.tree[0].id) : null, start = begin ? at(begin) : null;

        // The ground round what is written is lit first, under every light: one lit land, not dots with edges.
        g.globalCompositeOperation = 'lighter';
        for (const { q, lit, glow } of lights) {
            const on = clamp((now - lit - (still ? 0 : FLIGHT_S)) / (still ? 0.4 : 1.4), 0, 1);
            if (dark && on > 0) stamp(g, halo, q.x, q.y, POOL * zoom, q.on * ease(on) * glow * 0.3);
        }
        g.globalCompositeOperation = 'source-over';

        for (const { t, q, lit, glow } of lights) {
            const up = ease(clamp((now - t.place.at - t.i * STAGGER_S) / RISE_S, 0, 1));
            const flown = still ? now - lit : now - lit - FLIGHT_S;
            const glowed = clamp(flown / (still ? 0.4 : 0.22), 0, 1);
            const active = m.active?.id === t.id && m.end === null, size = t.heading ? HEADING : 1;
            if (glowed < 1 && q.on > 0.01) {
                // Not written yet: a ring, a small white point on a light page, and the one in work breathes.
                const breath = active && !still ? 0.5 + 0.5 * Math.sin(now * 3.4) : active ? 1 : 0;
                const r = (active ? 6.6 + 1.6 * breath : (dark ? 4.2 : 3) * size) * zoom * up;
                g.globalAlpha = q.on * up * (1 - glowed) * (active ? 1 : 0.9);
                g.beginPath();
                g.arc(q.x, q.y, Math.max(0.1, r), 0, 7);
                g.fillStyle = dark ? look.ring : line;
                g.fill();
                g.lineWidth = (active ? 2.8 : 2) * unit;
                g.strokeStyle = line;
                if (dark) g.stroke();
                if (active) stamp(g, halo, q.x, q.y, (26 + 12 * breath) * zoom, q.on * (0.45 + 0.3 * breath));
            }
            if (glowed > 0 && q.on > 0.01) {
                const age = still ? 9 : flown / BLOOM_S;
                const bloom = age < 1 ? (1 - ease(clamp(age, 0, 1))) : 0;
                // The end: one wave runs through the whole course, in its own order.
                const wave = over >= 0 && !still ? Math.exp(-(((over - 0.15 - (t.n / Math.max(1, m.done)) * 1.1) / 0.16) ** 2)) : 0;
                const a = q.on * glowed;
                g.globalCompositeOperation = 'lighter';
                stamp(g, halo, q.x, q.y, (24 + 30 * bloom + 18 * wave) * size * zoom, a * Math.max(glow, bloom, wave) * (0.78 + 0.22 * Math.max(bloom, wave)));
                g.globalCompositeOperation = 'source-over';
                g.globalAlpha = a;
                g.beginPath();
                g.arc(q.x, q.y, (4.4 + 2.4 * bloom + 1.6 * wave) * size * zoom, 0, 7);
                g.fillStyle = t.heading ? line : core;
                g.fill();
                if (bloom > 0.02) {
                    // One ring runs out over the ground where the spark came down.
                    g.globalAlpha = a * bloom * 0.7;
                    g.lineWidth = 1.6 * unit * bloom + 0.3;
                    g.strokeStyle = line;
                    g.beginPath();
                    g.arc(q.x, q.y, (7 + 34 * (1 - bloom)) * size * zoom, 0, 7);
                    g.stroke();
                }
            }
        }

        // ---- sparks in the air
        if (!still) {
            if (dark) g.globalCompositeOperation = 'lighter';
            for (const { t, q, lit } of lights) {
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
                    const on = clamp((s.front + 0.12) / 0.16, 0, 1);
                    const head = i === 0;
                    const gone = f > 1 ? 1 - (f - 1) / 0.35 : 1;
                    stamp(g, spark, s.x, s.y, (head ? 12 : 7 * (1 - i / (TAIL + 2))) * (t.heading ? HEADING : 1) * zoom, on * gone * (head ? 1 : 0.55 * (1 - i / TAIL)));
                }
            }
            g.globalCompositeOperation = 'source-over';
        }

        g.globalAlpha = 1;
    };

    return { draw };
}
