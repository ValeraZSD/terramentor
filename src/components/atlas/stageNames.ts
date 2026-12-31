/**
 * Where a name of a stage stands: beside or over the places it is the
 * name of, in the picture as it is now. The heart of them is the one with the most of them round it and
 * the fewest of others; the best place is close to that, covers the fewest circles, lies on the least `strange` ground (0 to 1)
 * and is `free`.
 */
import type { NameLayout } from './topicNames';

interface Point { x: number; y: number }

/** A circle under a name costs so much: it is dimmed there, and looks like one that is missing. */
const COVERED = 2;
/** A name stands this far from the circle it is set beside, px. */
const BESIDE = 9;
/** So many pixels from the heart weigh as much as one circle covered. */
const ASTRAY_PX = 36;
const LINES_COST = [0, 0.3, 0.9];
/** Another's place counts so much against a heart, and one this far off, px, a third of one next to it. */
const OTHERS = 0.6;
const ROUND_PX = 60;
/** A name wholly on ground that is not its own costs as much as so many circles. */
const STRANGE = 28;
/** So much of a name may lie on another course's land: a name all at sea, which counts 0.4, does not come. */
const ABROAD = 0.39;
/** While the course is written the land goes on changing: a name that stands there stays up to this. */
const ASTRAY = 0.5;

/** Whether a name on ground this strange is left out. In a finished course one that stands there has no more leave than one that comes. */
export function strays(strange: number, stands: boolean, settled: boolean): boolean {
    return strange > (stands && !settled ? ASTRAY : ABROAD);
}

export function stageSpot(own: readonly Point[], circles: readonly Point[], layouts: readonly NameLayout[], free: (layout: NameLayout, x: number, y: number) => boolean, strange: (layout: NameLayout, x: number, y: number) => number): { layout: NameLayout; x: number; y: number } | null {
    const round = (p: Point, of: readonly Point[]) => of.reduce((sum, q) => sum + Math.exp(-((p.x - q.x) ** 2 + (p.y - q.y) ** 2) / ROUND_PX ** 2), 0);
    let heart: Point | null = null, most = -Infinity;
    for (const p of own) {
        // The circles are its own and the others': its own count for it.
        const worth = round(p, own) * (1 + OTHERS) - round(p, circles) * OTHERS;
        if (worth > most) { most = worth; heart = p; }
    }
    if (!heart) return null;
    const tried: { layout: NameLayout; x: number; y: number; cost: number }[] = [];
    for (const layout of layouts) for (const p of own) for (const i of [-1, 0, 1]) for (const j of [-1, 0, 1]) {
        const x = p.x + i * (layout.w / 2 + BESIDE), y = p.y + j * (layout.h / 2 + BESIDE);
        const under = circles.filter(c => Math.abs(c.x - x) < layout.w / 2 + BESIDE / 2 && Math.abs(c.y - y) < layout.h / 2 + BESIDE / 2).length;
        tried.push({ layout, x, y, cost: under * COVERED + Math.hypot(x - heart.x, y - heart.y) / ASTRAY_PX + (LINES_COST[layout.lines.length - 1] ?? 2) });
    }
    // The ground is the dear question: it is asked only of a place that could still be the best.
    let best: (typeof tried)[number] | null = null, least = Infinity;
    for (const t of tried.sort((a, b) => a.cost - b.cost)) {
        if (t.cost >= least) break;
        if (!free(t.layout, t.x, t.y)) continue;
        const cost = t.cost + strange(t.layout, t.x, t.y) * STRANGE;
        if (cost < least) { least = cost; best = t; }
    }
    return best;
}
