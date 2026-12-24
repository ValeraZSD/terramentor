/**
 * The ring round the finished globe: every day of the course is one bar, or the
 * hours or minutes of a course done in one day.
 */
import type { CompletionScene } from '../../../types';
import { clamp, mix, settle, sum } from './sphere';
import type { ScenePalette } from './palette';

export interface Ring {
    unit: 'day' | 'hour' | 'minute';
    /** Days or minutes in one bar. */
    per: number;
    /** 0 to 1; 0 is a bar of nothing. */
    bars: number[];
    /** Up to a dozen bars are arcs, thicker for more; past that they are spokes, longer for more. */
    arcs: boolean;
    /** The bars are time by the study clock, not things done. */
    timed: boolean;
    /** The two ends: days (`2026-03-01`) or wall-clock times (`19:12`, `24:00`). */
    from: string;
    to: string;
}

const MOST_BARS = 180;
const MOST_ARCS = 12;

/** The least a bar with anything in it shows: it reads as a bar beside the grey dots and the empty arcs. */
const LEAST = { spoke: 0.2, arc: 0.32 };

const share = (values: number[]) => { const top = Math.max(1, ...values); return values.map(v => v / top); };

export function ringOf({ days, clock, measure }: Pick<CompletionScene, 'days' | 'clock' | 'measure'>): Ring {
    const timed = measure === 'time';
    if (clock) {
        const bars = share(clock.values);
        return { unit: clock.unit, per: clock.per, bars, arcs: bars.length <= MOST_ARCS, timed, from: clock.start, to: clock.end };
    }
    const per = Math.max(1, Math.ceil(days.length / MOST_BARS));
    const bars = share(Array.from({ length: Math.ceil(days.length / per) },
        (_, i) => sum(days.slice(i * per, (i + 1) * per).map(d => d.value))));
    return { unit: 'day', per, bars, arcs: bars.length <= MOST_ARCS, timed, from: days[0]?.day ?? '', to: days[days.length - 1]?.day ?? '' };
}

/** The gap at the bottom, where the badge and the two dates stand. */
const GAP = 37 * Math.PI / 180;
const FROM = Math.PI / 2 + GAP;
const SPAN = 2 * Math.PI - 2 * GAP;

/** Where the course's icon and the two dates go, from the globe's middle. */
export const badgeAt = (r: number) => ({ y: r * 1.07, r: r * 0.14, textX: r * 0.4, textY: r * 1.07 });

/** `grown` runs 0 to 1 as the bars come up, clockwise like a watch. `px` is one screen pixel in canvas units. */
export function drawRing(
    x: CanvasRenderingContext2D, { bars }: Ring, colours: ScenePalette,
    cx: number, cy: number, r: number, grown: number, px = 1,
): void {
    if (grown <= 0 || !bars.length) return;
    const n = bars.length;
    const base = r * 1.085;
    const long = r * 0.115;
    const hue = colours.bar;
    if (n < 2) {
        x.lineCap = 'round';
        x.lineWidth = Math.max(2 * px, r * 0.026);
        x.strokeStyle = hue;
        x.beginPath();
        x.arc(cx, cy, base + r * 0.02, Math.PI / 2, Math.PI / 2 + 2 * Math.PI * grown);
        x.stroke();
        return;
    }
    const alpha = x.globalAlpha;
    x.lineCap = 'butt';
    x.lineWidth = px;
    x.strokeStyle = colours.hairline;
    x.globalAlpha = alpha * clamp(grown / 0.1, 0, 1);
    x.beginPath();
    x.arc(cx, cy, base, FROM, FROM + SPAN);
    x.stroke();
    x.globalAlpha = alpha;

    const arcs = n <= MOST_ARCS;
    const half = Math.min(0.42, SPAN / n * 0.43);
    const inner = base + r * 0.022;
    const band = (a: number, from: number, to: number, g: number) => {
        x.moveTo(cx + Math.cos(a - half * g) * from, cy + Math.sin(a - half * g) * from);
        x.arc(cx, cy, from, a - half * g, a + half * g);
        x.arc(cx, cy, to, a + half * g, a - half * g, true);
        x.closePath();
    };
    const at = bars.map((value, i) => {
        const q = (i + 0.5) / n;
        return { value, angle: FROM + SPAN * q, g: settle((grown * 1.2 - 0.12 - q) / 0.08) };
    }).filter(b => b.g > 0);

    x.beginPath();
    for (const { value, angle, g } of at) {
        if (!value) continue;
        const outer = inner + long * mix(arcs ? LEAST.arc : LEAST.spoke, 1, value) * g;
        if (arcs) { band(angle, inner, mix(inner, outer, 0.7), g); continue; }
        x.moveTo(cx + Math.cos(angle) * inner, cy + Math.sin(angle) * inner);
        x.lineTo(cx + Math.cos(angle) * outer, cy + Math.sin(angle) * outer);
    }
    if (arcs) { x.fillStyle = hue; x.fill(); }
    else {
        x.lineCap = 'round';
        x.lineWidth = Math.min(r * 0.1 * (Math.max(n, 7) / 7) ** -0.61, SPAN * base / n * 0.56);
        x.strokeStyle = hue;
        x.stroke();
    }

    // Nothing done: an empty outline among arcs, a small grey dot among spokes.
    x.beginPath();
    for (const { value, angle, g } of at) {
        if (value) continue;
        if (arcs) { band(angle, inner, inner + long * 0.22, g); continue; }
        const d = inner + r * 0.006;
        const size = Math.max(px, r * 0.0078) * g;
        const [dx, dy] = [cx + Math.cos(angle) * d, cy + Math.sin(angle) * d];
        x.moveTo(dx + size, dy);
        x.arc(dx, dy, size, 0, 7);
    }
    if (arcs) { x.lineCap = 'butt'; x.lineWidth = Math.max(px, r * 0.006); x.strokeStyle = colours.rest; x.stroke(); }
    else { x.fillStyle = colours.rest; x.fill(); }
}
