// The running talk, drawn: one clock for every picture of it (the orb, the
// wave on the bar's edge), so they move together, and the drawing itself.
//
// The picture says who is speaking without colour alone: the tutor's voice goes
// outward from the orb, the learner's comes in toward it. In silence nothing
// moves, since motion at the edge of the eye is what distracts from a lesson.
// With motion switched off only the strength of the colour follows the voice.
import { micLevel, talkMode, tutorLevel, useTalk, type TalkMode } from './talk';
import { motionReduced } from '../../utils/accessibility';

type Look = 'listen' | 'speak' | 'think' | 'link' | 'off' | 'rest';
const LOOKS: readonly Look[] = ['listen', 'speak', 'think', 'link', 'off', 'rest'];
const LOOK_OF: Record<TalkMode, Look> = {
    listening: 'listen', speaking: 'speak', thinking: 'think', looking: 'think', starting: 'link', reconnecting: 'link', 'mic-off': 'off', paused: 'rest',
};

export interface TalkFrame {
    /** How loud each side is, smoothed: up quickly, down slowly. */
    learner: number;
    tutor: number;
    /** How much of each look is on screen: they add up to one, and cross over when the state changes. */
    mix: Record<Look, number>;
    /** How far the waves have run: out from the tutor, in from the learner, round while it thinks. */
    out: number;
    in: number;
    round: number;
    dt: number;
    /** Motion is switched off. */
    still: boolean;
    /** Nothing in the picture changes from here on. */
    settled: boolean;
}

export const newFrame = (mode: TalkMode): TalkFrame => ({
    learner: 0, tutor: 0, out: 0, in: 0.5, round: 0, dt: 0, still: false, settled: false,
    mix: Object.fromEntries(LOOKS.map(look => [look, look === LOOK_OF[mode] ? 1 : 0])) as Record<Look, number>,
});

/** A room is not a voice: the microphone's level under this draws nothing. */
const ROOM = 0.12;
const toward = (from: number, to: number, dt: number, seconds: number) => {
    const next = from + (to - from) * (1 - Math.exp(-dt / seconds));
    return Math.abs(next - to) < 0.004 ? to : next;
};

/** Moves the picture on by `dt` seconds. */
export function stepFrame(f: TalkFrame, dt: number, mode: TalkMode, mic: number, voice: number, still: boolean): void {
    const wasQuiet = f.learner === 0 && f.tutor === 0;
    const learner = Math.min(1, Math.max(0, mic - ROOM) / 0.5);
    f.learner = toward(f.learner, learner, dt, learner > f.learner ? 0.06 : 0.16);
    f.tutor = toward(f.tutor, voice, dt, voice > f.tutor ? 0.05 : 0.14);
    let crossing = false;
    for (const look of LOOKS) {
        const to = look === LOOK_OF[mode] ? 1 : 0;
        f.mix[look] = toward(f.mix[look], to, dt, 0.09);
        if (f.mix[look] !== to) crossing = true;
    }
    f.dt = dt;
    f.still = still;
    if (!still) {
        f.out += dt * (1.6 + 3.4 * f.tutor);
        f.in += dt * (1 + 1.2 * f.learner);
        f.round += dt;
    }
    const turning = !still && (f.mix.speak > 0 || f.mix.think > 0 || f.mix.link > 0);
    f.settled = !crossing && !turning && wasQuiet && f.learner === 0 && f.tutor === 0;
}

// ---- the clock --------------------------------------------------------------

type Drawer = (f: TalkFrame) => void;
const drawers = new Set<Drawer>();
let frame = newFrame('paused');
let last = 0;
let drawn = 0;
let asleep: ReturnType<typeof setTimeout> | null = null;
let running = false;

function tick(now: number): void {
    if (!drawers.size) { running = false; return; }
    const was = frame.settled;
    const mode = talkMode(useTalk.getState());
    stepFrame(frame, Math.min(0.05, Math.max(0, (now - last) / 1000)), mode, micLevel(), tutorLevel(), motionReduced());
    last = now;
    // What stands still is drawn again twice a second, for a theme or a course's colour that changed under it.
    if (!was || !frame.settled || now - drawn > 450) {
        drawn = now;
        for (const draw of drawers) draw(frame);
    }
    // An open microphone is listened to on every frame.
    if (frame.settled && mode !== 'listening') asleep = setTimeout(wake, 500);
    else requestAnimationFrame(tick);
}
function wake(): void {
    if (asleep) clearTimeout(asleep);
    asleep = null;
    last = performance.now();
    requestAnimationFrame(tick);
}
useTalk.subscribe(() => { if (asleep) wake(); });

/** Calls `draw` for as long as something in the talk's picture moves. Returns the way to stop. */
export function onTalkFrame(draw: Drawer): () => void {
    if (!drawers.size) frame = newFrame(talkMode(useTalk.getState()));
    drawers.add(draw);
    frame.settled = false;
    if (!running) { running = true; wake(); } else if (asleep) wake();
    return () => { drawers.delete(draw); };
}

// ---- the drawing ------------------------------------------------------------

/** Colours as `r g b`, read from the page now and then: a theme, or a course's own accent, can change under a talk. */
export function readColours(el: HTMLElement): (inBar?: HTMLElement | null) => { accent: string; mark: string; idle: string; rim: string; bar: string; line: string } {
    let at = -1e9;
    let got = { accent: '0 0 0', mark: '0 0 0', idle: '0 0 0', rim: '0 0 0', bar: 'transparent', line: 'transparent' };
    return (inBar = el.parentElement) => {
        const now = performance.now();
        if (now - at > 400) {
            at = now;
            const css = getComputedStyle(el);
            const of = (name: string) => css.getPropertyValue(name).trim() || '0 0 0';
            const bar = inBar ? getComputedStyle(inBar) : null;
            got = {
                accent: of('--accent-rgb'), mark: of('--color-bg-on-accent'), idle: of('--color-bg-fill'), rim: of('--color-text-secondary'),
                bar: bar?.backgroundColor ?? 'transparent', line: (el.dataset.side === 'bottom' ? bar?.borderBottomColor : bar?.borderTopColor) ?? 'transparent',
            };
        }
        return got;
    };
}

/** The canvas at the screen's own resolution, cleared, in CSS pixels. Null where nothing can be drawn. */
export function openCanvas(el: HTMLCanvasElement): { c: CanvasRenderingContext2D; w: number; h: number } | null {
    const w = el.clientWidth, h = el.clientHeight;
    const c = w && h ? el.getContext('2d') : null;
    if (!c) return null;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) { el.width = Math.round(w * dpr); el.height = Math.round(h * dpr); }
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    return { c, w, h };
}

const TAU = Math.PI * 2;
const rgb = (triplet: string, alpha: number) => `rgb(${triplet} / ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;

/** The canvas is this many times as wide as the orb it holds: the room its waves need. */
export const ORB_ROOM = 2.2;

interface Mote { x: number; y: number; vx: number; vy: number; age: number; r: number }
/** What one orb remembers from frame to frame. */
export interface OrbMemory { motes: Mote[]; loud: boolean }

export function drawOrb(c: CanvasRenderingContext2D, box: number, f: TalkFrame, colour: { accent: string; mark: string; idle: string; rim: string }, memory: OrbMemory, { over, beside }: {
    /** A word stands right under the orb: what is around it fades out before it gets there. */
    over: boolean;
    /** Words stand right beside it: its waves stay close. */
    beside: boolean;
}): void {
    const { mix, learner, tutor, still } = f;
    const m = box / 2, r = box / ORB_ROOM / 2;
    const spread = beside ? 0.5 : 1;
    const live = mix.listen + mix.speak + mix.think;
    const around = (triplet: string, alpha: number): string | CanvasGradient => {
        if (!over) return rgb(triplet, alpha);
        const fade = c.createLinearGradient(0, m + r * 0.35, 0, m + r * 1.12);
        fade.addColorStop(0, rgb(triplet, alpha));
        fade.addColorStop(1, rgb(triplet, 0));
        return fade;
    };
    const circle = (radius: number) => { c.beginPath(); c.arc(m, m, radius, 0, TAU); };

    // The tutor's voice: soft layers that swell outward, each with a waving edge.
    const swell = mix.speak * (still ? 0.6 : 0.22 + 0.95 * tutor);
    if (swell > 0.01) {
        for (let i = 2; i >= 0; i--) {
            const base = r * (1 + (0.09 + 0.13 * i) * swell * spread);
            const wave = still ? 0 : r * 0.045 * (i + 1) * swell * spread;
            c.beginPath();
            for (let a = 0; a <= 72; a++) {
                const at = a / 72 * TAU;
                const d = base + wave * (Math.sin((3 + i) * at + f.out * (i % 2 ? -1.7 : 1.4) + i * 2) + 0.5 * Math.sin((5 + i) * at - f.out * 2.1));
                c.lineTo(m + d * Math.cos(at), m + d * Math.sin(at));
            }
            c.closePath();
            c.fillStyle = around(colour.accent, [0.34, 0.22, 0.14][i] * Math.min(1, mix.speak * (0.35 + tutor)));
            c.fill();
        }
    }
    // The learner's voice: rings that close in on the orb.
    if (learner > 0) {
        for (let i = 0; i < 2; i++) {
            const p = (f.in * 0.9 + i / 2) % 1;
            circle(r * (1.06 + 0.56 * spread * (1 - p)));
            c.lineWidth = 1.2 + 1.2 * p;
            c.strokeStyle = around(colour.accent, Math.min(1, learner * 1.4) * Math.sin(Math.PI * p) * 0.8);
            c.stroke();
        }
    }
    // Live and quiet: a thin still rim.
    const rim = mix.listen * (1 - Math.min(1, learner * 2));
    if (rim > 0) { circle(r + 2.5); c.lineWidth = 1; c.strokeStyle = around(colour.accent, 0.45 * rim); c.stroke(); }
    // On its way: an open ring.
    if (mix.link > 0) {
        const dash = TAU * (r + 2.5) / 8;
        c.save();
        c.translate(m, m); c.rotate(f.round * 0.8); c.translate(-m, -m);
        circle(r + 2.5);
        c.setLineDash([dash * 0.55, dash * 0.45]);
        c.lineWidth = 1.75; c.lineCap = 'round'; c.strokeStyle = rgb(colour.rim, 0.8 * mix.link);
        c.stroke();
        c.restore();
    }
    // Thinking: a light that goes round.
    if (mix.think > 0) {
        const head = f.round * TAU / 1.4 - Math.PI / 2;
        const tail = c.createConicGradient(head, m, m);
        tail.addColorStop(0, rgb(colour.accent, 0)); tail.addColorStop(0.3, rgb(colour.accent, 0)); tail.addColorStop(1, rgb(colour.accent, mix.think));
        circle(r + 3); c.lineWidth = 2.25; c.strokeStyle = tail; c.stroke();
        if (!still) {
            c.beginPath(); c.arc(m + (r + 3) * Math.cos(head), m + (r + 3) * Math.sin(head), 2.2, 0, TAU);
            c.fillStyle = rgb(colour.accent, mix.think); c.fill();
        }
    }

    // The orb: filled while the talk is live, a flat neutral disc while it is not.
    circle(r); c.fillStyle = rgb(colour.idle, 1); c.fill();
    const grey = 1 - live - mix.off;
    if (grey > 0) { circle(r - 0.5); c.lineWidth = 1; c.strokeStyle = rgb(colour.rim, 0.45 * grey); c.stroke(); }
    // The microphone is off and the talk still runs, and costs: its colour stays, as a ring. Only a paused one is grey.
    if (mix.off > 0) {
        circle(r); c.fillStyle = rgb(colour.accent, 0.25 * mix.off); c.fill();
        circle(r - 1); c.lineWidth = 2; c.strokeStyle = rgb(colour.accent, mix.off); c.stroke();
    }
    circle(r); c.fillStyle = rgb(colour.accent, live); c.fill();
    // Water in it, higher with the voice.
    const voice = Math.max(mix.speak * (0.3 + 0.7 * tutor), learner);
    if (live > 0 && voice > 0.01) {
        c.save(); circle(r); c.clip();
        const way = learner > tutor ? -f.in * 2 : f.out;
        for (let i = 0; i < 2; i++) {
            const top = m + r * (0.95 - 0.85 * voice + 0.16 * i);
            c.beginPath(); c.moveTo(m - r, m + r);
            for (let x = -r; x <= r + 1; x += 1.5) c.lineTo(m + x, top + (still ? 0 : r * (0.04 + 0.15 * voice) * Math.sin(x / r * (2.6 + i) - way * (1.5 + i * 0.7) + i * 2)));
            c.lineTo(m + r, m + r); c.closePath();
            c.fillStyle = rgb(colour.mark, 0.13 * live); c.fill();
        }
        c.restore();
    }
    // Light from above, so it reads as a ball and not as a button.
    if (live > 0) {
        const light = c.createRadialGradient(m - r * 0.3, m - r * 0.75, 0, m - r * 0.3, m - r * 0.75, r * 1.1);
        light.addColorStop(0, rgb(colour.mark, 0.24 * live)); light.addColorStop(1, rgb(colour.mark, 0));
        circle(r); c.fillStyle = light; c.fill();
    }
    c.lineCap = 'round';
    if (mix.speak > 0) {
        c.lineWidth = r * 0.15; c.strokeStyle = rgb(colour.mark, mix.speak);
        for (let i = 0; i < 4; i++) {
            const tall = still ? [0.18, 0.36, 0.28, 0.14][i] : 0.05 + (0.1 + 0.42 * tutor) * (0.55 + 0.45 * Math.sin(f.out * (3.1 + i * 0.9) + i * 1.9));
            const x = m + (i - 1.5) * r * 0.3;
            c.beginPath(); c.moveTo(x, m - r * tall); c.lineTo(x, m + r * tall); c.stroke();
        }
    }
    if (mix.think > 0) {
        for (let i = 0; i < 3; i++) {
            c.beginPath(); c.arc(m + (i - 1) * r * 0.42, m, r * 0.11, 0, TAU);
            c.fillStyle = rgb(colour.mark, mix.think * (still ? 1 : 0.7 + 0.3 * Math.sin(f.round * 5 - i * 0.9))); c.fill();
        }
    }

    // A few sparks where the tutor's voice rises.
    if (still) { memory.motes.length = 0; return; }
    const loud = tutor > 0.45 && mix.speak > 0.5;
    if (loud && !memory.loud && memory.motes.length < 6) {
        for (let i = 0; i < 2; i++) {
            const at = -Math.PI / 2 + (Math.random() - 0.5) * 1.9;
            memory.motes.push({ x: m + r * 1.1 * Math.cos(at), y: m + r * 1.1 * Math.sin(at), vx: Math.cos(at) * r * 0.5, vy: Math.sin(at) * r * 0.75, age: 0, r: 0.9 + Math.random() * 0.9 });
        }
    }
    memory.loud = tutor > 0.3 && (memory.loud || loud);
    memory.motes = memory.motes.filter(o => (o.age += f.dt) < 1);
    for (const o of memory.motes) {
        o.x += o.vx * f.dt; o.y += o.vy * f.dt;
        c.beginPath(); c.arc(o.x, o.y, o.r, 0, TAU);
        c.fillStyle = rgb(colour.accent, Math.sin(Math.PI * Math.min(1, o.age * 1.05)) * 0.85); c.fill();
    }
}

/** How far the wave reaches along the bar, each way. */
const REACH = 190;

/** The bar's edge around the orb: it rises to hold it, and carries the voice away along the bar or back toward it. */
export function drawEdge(c: CanvasRenderingContext2D, w: number, h: number, f: TalkFrame, colour: { accent: string; bar: string; line: string }, { x, rise, down }: {
    /** Where the orb stands. */
    x: number;
    /** How far the edge rises around it at rest. */
    rise: number;
    /** The bar is above the page: its lower edge moves. */
    down: boolean;
}): void {
    const voice = Math.max(f.tutor * f.mix.speak, f.learner);
    const room = h - 2 - rise;
    const way = f.learner > f.tutor ? f.in * 5.5 : -f.out * 2.4;
    const tall = (at: number) => {
        // Rounded at the orb itself, or two waves that meet there make a point.
        const d = Math.hypot(at - x, 16) - 16;
        const hold = rise * Math.exp(-((d / 27) ** 4));
        if (f.still || voice < 0.004) return hold;
        const near = Math.exp(-((d / 78) ** 2));
        return hold + voice * room * near * (0.52 + 0.33 * Math.sin(d * 0.115 + way) + 0.15 * Math.sin(d * 0.061 + way * 0.7 + 1));
    };
    // Only where it leaves the bar's own border: a line over a line would show as a thicker piece.
    let from = Math.max(0, x - REACH), to = Math.min(w, x + REACH);
    while (from < to && tall(from) < 0.1) from += 2;
    while (to > from && tall(to) < 0.1) to -= 2;
    if (to <= from) return;
    // As thick as the browser draws the bar's own border, which it lies on: whole pixels of the screen.
    const px = c.getTransform().a || 1, thick = Math.max(1, Math.floor(px)) / px;
    const y = (up: number) => (down ? thick / 2 + up : h - thick / 2 - up);
    c.beginPath(); c.moveTo(from, y(0));
    for (let at = from; at < to; at += 2) c.lineTo(at, y(tall(at)));
    c.lineTo(to, y(tall(to)));
    c.save();
    c.lineTo(to, down ? 0 : h); c.lineTo(from, down ? 0 : h); c.closePath();
    c.fillStyle = colour.bar; c.fill();
    c.restore();
    const edge = () => { c.beginPath(); for (let at = from; at < to; at += 2) c.lineTo(at, y(tall(at))); c.lineTo(to, y(tall(to))); };
    edge(); c.lineWidth = thick; c.strokeStyle = colour.line; c.stroke();
    if (voice > 0.004) {
        const lit = c.createLinearGradient(x - REACH, 0, x + REACH, 0);
        lit.addColorStop(0.1, rgb(colour.accent, 0)); lit.addColorStop(0.5, rgb(colour.accent, Math.min(1, voice * 1.6))); lit.addColorStop(0.9, rgb(colour.accent, 0));
        edge(); c.lineWidth = 1.5; c.strokeStyle = lit; c.stroke();
    }
}
