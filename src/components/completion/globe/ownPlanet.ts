/**
 * A small planet for a course the shared map cannot show: its sections are the
 * countries and its topics the fields.
 *
 * All of it lies on the side that faces the reader, in course order, so the walk
 * is one calm line and the finished picture hides nothing.
 */
import { sum, unit, type Vec3 } from './sphere';

export interface Group { id: number; items: number[] }
export interface PlanetRegion { id: number; u: Vec3; cap: number; topics: { id: number; u: Vec3 }[] }

/** A fixed scatter: the same course is the same planet every time. */
function scatter(n: number): number {
    let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** A point of the plane that touches the front of the planet, laid onto it with its distance from the middle kept. */
function onto(x: number, y: number): Vec3 {
    const r = Math.hypot(x, y);
    if (r < 1e-9) return [0, 0, 1];
    const s = Math.sin(r) / r;
    return [x * s, y * s, Math.cos(r)];
}

/** How far land runs past its cap (`globeTerritories.ts` lets a coast wander about this much). */
const reach = (cap: number) => cap * 1.26 + 0.03;
/** How much of the planet's face is used, in radians from its middle. */
const FACE = 1.2;
/** Up to this many countries stand round the middle; more of them wind inward. */
const ROUND = 4;

/** How wide each country is: its share of the land, within what its neighbours leave. */
function widths(groups: Group[]): number[] {
    const topics = sum(groups.map(g => g.items.length));
    const alone = groups.length < 2;
    const widest = alone ? (topics < 2 ? 0.8 : 0.72) : groups.length < 4 ? 0.46 : 0.4;
    const perTopic = Math.min(topics < 2 ? 0.8 : !alone && topics === groups.length ? 0.3 : 0.27, Math.sqrt(1.75 / (Math.PI * topics)));
    return groups.map(g => Math.min(widest, Math.max(0.1, perTopic * Math.sqrt(g.items.length))));
}

/** Where each country starts. Clockwise from the lower left, as the ring of days runs, and inward like a watch spring when there are many. */
function starts(cap: number[]): [number, number][] {
    const k = cap.length;
    const spots: [number, number][] = [];
    let at = k < 3 ? Math.PI : Math.PI * 1.25;
    cap.forEach((c, i) => {
        const r = k < 2 ? 0 : k <= ROUND ? c * 1.5 : (FACE - reach(c) * 0.72) * Math.sqrt(Math.max(0, 1 - i / (k - 1)));
        spots.push([Math.cos(at) * r + (scatter(i * 7 + 1) - 0.5) * 0.05, Math.sin(at) * r + (scatter(i * 7 + 2) - 0.5) * 0.05]);
        if (i < k - 1) at -= k <= ROUND ? 2 * Math.PI / k : Math.min(1.7, (reach(c) + reach(cap[i + 1])) / Math.max(0.3, r));
    });
    return spots;
}

/** Countries push each other apart, the next in the course stays near, and the whole stays round. */
function spread(spots: [number, number][], cap: number[]): void {
    const k = cap.length;
    for (let step = 0; step < 500; step++) {
        const force = spots.map(([x, y], i) => {
            const r = Math.hypot(x, y);
            const over = Math.max(0, r + reach(cap[i]) * 0.8 - FACE);
            const pull = 0.035 + (r ? over * 0.3 / r : 0);
            return [-x * pull, -y * pull];
        });
        for (let i = 0; i < k; i++) {
            for (let j = i + 1; j < k; j++) {
                const dx = spots[j][0] - spots[i][0];
                const dy = spots[j][1] - spots[i][1];
                const d = Math.hypot(dx, dy) || 1e-3;
                // Some neighbours touch, the others leave a strait.
                const want = reach(cap[i]) + reach(cap[j]) + (scatter(i * 31 + j) < 0.4 ? -0.03 : 0.07);
                const f = d < want ? (d - want) * 0.32 : j === i + 1 ? Math.min(0.05, (d - want) * 0.1) : 0;
                force[i][0] += dx / d * f; force[i][1] += dy / d * f;
                force[j][0] -= dx / d * f; force[j][1] -= dy / d * f;
            }
        }
        spots.forEach((p, i) => { p[0] += force[i][0]; p[1] += force[i][1]; });
    }
}

/** Places for `n` fields in a unit disc, in rows walked there and back. */
function rows(n: number, seed: number): [number, number][] {
    const count = n < 3 ? n : Math.max(2, Math.round(Math.sqrt(n * 0.95)));
    const width = Array.from({ length: count }, (_, r) => Math.sqrt(1 - (count < 2 ? 0 : -1 + (2 * r + 1) / count) ** 2));
    const whole = sum(width);
    const jitter = 0.32 / Math.max(1, count);
    const spots: [number, number][] = [];
    let used = 0;
    let filled = 0;
    width.forEach((w, r) => {
        filled += w;
        const upTo = Math.round(filled / whole * n);
        const inRow = upTo - used;
        used = upTo;
        const y = count < 2 ? 0 : (-1 + (2 * r + 1) / count) * 0.92;
        for (let c = 0; c < inRow; c++) {
            const t = inRow < 2 ? 0 : -1 + (2 * c + 1) / inRow;
            spots.push([
                (r % 2 ? -t : t) * w * 0.95 + (scatter(seed * 97 + spots.length) - 0.5) * jitter,
                y + (scatter(seed * 89 + spots.length + 5) - 0.5) * jitter,
            ]);
        }
    });
    return spots;
}

export function ownPlanet(all: Group[]): PlanetRegion[] {
    const groups = all.filter(g => g.items.length);
    const k = groups.length;
    const cap = widths(groups);
    const spots = starts(cap);
    spread(spots, cap);
    return groups.map((g, i) => {
        // Walked from the side one comes in at to the side one leaves by.
        const from = spots[Math.max(0, i - 1)];
        const to = spots[Math.min(k - 1, i + 1)];
        const way = k < 2 ? [0, -1] : [to[0] - from[0], to[1] - from[1]];
        const long = Math.hypot(way[0], way[1]) || 1;
        const ahead = [way[0] / long, way[1] / long];
        const side = [-ahead[1], ahead[0]];
        const inside = rows(g.items.length, g.id);
        const wide = cap[i] * 0.86;
        return {
            id: g.id, u: onto(spots[i][0], spots[i][1]), cap: cap[i],
            topics: g.items.map((id, q) => {
                const [s, t] = inside[q];
                return { id, u: unit(onto(spots[i][0] + (ahead[0] * t + side[0] * s) * wide, spots[i][1] + (ahead[1] * t + side[1] * s) * wide)) };
            }),
        };
    });
}

/** How a course is cut into countries: by section, else each topic its own, else even stretches. */
export function groupsOf(items: { id: number; section: string | number | null }[]): Group[] {
    const n = items.length;
    const sections = new Map<string | number | null, number[]>();
    for (const t of items) {
        const mine = sections.get(t.section);
        if (mine) mine.push(t.id); else sections.set(t.section, [t.id]);
    }
    if (sections.size > 1) return [...sections.values()].map((ids, i) => ({ id: i + 1, items: ids }));
    if (n <= 8) return items.map((t, i) => ({ id: i + 1, items: [t.id] }));
    const k = Math.max(3, Math.round(Math.sqrt(n) * 0.8));
    return Array.from({ length: k }, (_, i) => ({
        id: i + 1,
        items: items.slice(Math.round(i * n / k), Math.round((i + 1) * n / k)).map(t => t.id),
    }));
}
