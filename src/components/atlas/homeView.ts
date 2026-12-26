/**
 * Where each surface opens: the camera before the reader has touched it.
 *
 * The server holds the planet with its poles on sea and spins the weight of
 * its land to yaw 0 (`faceTheReader` in server/globe.js). That settles the
 * axis; it does not settle the first picture. Facing the weight of the land
 * works for one continent and fails for two: their mean is the sea between
 * them. So each surface asks its own question of the regions here.
 *
 * Both answers depend only on the regions' places and sizes, and on how the
 * map opened here before: never on the screen, the frame or the time. The land
 * keeps its places when a library grows, so the map opens where it did as long
 * as that is still a good view: a new course must not turn the known land to
 * another part of the screen.
 */
import { Vec3, faceOn, unit3, unrotate } from './globeProjection';
import { reachOf } from './globeTerritories';

export interface HomeRegion { u: Vec3; cap: number }
export interface HomeView { yaw: number; pitch: number }

const HOME_STORE = 'terramentor-map-home';
type Surface = 'globe' | 'flat';

/** How this surface opened last on this device, if it did. */
export function lastHome(surface: Surface): HomeView | null {
    try {
        const v = JSON.parse(localStorage.getItem(HOME_STORE) ?? '{}')?.[surface];
        return Number.isFinite(v?.yaw) && Number.isFinite(v?.pitch) ? { yaw: v.yaw, pitch: v.pitch } : null;
    } catch { return null; }
}

export function keepHome(surface: Surface, { yaw, pitch }: HomeView) {
    try {
        let all = {};
        try { all = JSON.parse(localStorage.getItem(HOME_STORE) ?? '{}'); } catch { /* unreadable: written anew */ }
        localStorage.setItem(HOME_STORE, JSON.stringify({ ...all, [surface]: { yaw, pitch } }));
    } catch { /* private mode: it opens by the land alone */ }
}

const SEEN_STORE = 'terramentor-map-seen';

/**
 * A course this device's map has not shown before, the newest of them; null when it has shown
 * all of `courses`, and on the very first map, where every course is new. All of them count as
 * shown from now on, one that is archived and comes back as well.
 */
export function newOnTheMap(courses: number[]): number | null {
    if (!courses.length) return null;
    try {
        let seen: unknown = null;
        try { seen = JSON.parse(localStorage.getItem(SEEN_STORE) ?? 'null'); } catch { /* unreadable: as on the first map */ }
        const known = new Set<number>(Array.isArray(seen) ? seen : courses);
        const added = courses.filter(id => !known.has(id));
        if (added.length || !Array.isArray(seen)) localStorage.setItem(SEEN_STORE, JSON.stringify([...known, ...added]));
        return added.length ? Math.max(...added) : null;
    } catch { return null; /* private mode: no course is told from another */ }
}

/** Candidate directions the globe could open facing. */
const VIEW_CANDIDATES = 600;
/** How sharply a view prefers land at its middle over land near its rim. At 1
 *  the score is the land's area on screen (a disc foreshortens by cos), which
 *  can open between two continents; at 8 it opened on the densest one with
 *  half the land out of sight. cos^3 halves at about 37° from the middle and
 *  passes both (`atlas-world-gates.mjs`, `globe-gates.mjs`). */
const VIEW_FOCUS = 3;
/** The globe keeps the view it had while that shows this much of what the best
 *  one would. */
const VIEW_KEPT = 0.85;
/** The flat map keeps its seam while it runs through regions that hold at most
 *  this share of the land. */
const SEAM_KEPT = 0.06;
/** A region this near the seam counts as on it. */
const SEAM_ROOM = Math.PI / 180;

function spread(n: number): Vec3[] {
    const golden = Math.PI * (3 - Math.sqrt(5));
    return Array.from({ length: n }, (_, i) => {
        const z = 1 - (2 * i + 1) / n, r = Math.sqrt(Math.max(0, 1 - z * z)), a = i * golden;
        return [Math.cos(a) * r, Math.sin(a) * r, z] as Vec3;
    });
}

/**
 * The globe's opening view: facing the most land, weighted toward the middle
 * of the picture. Each region counts by its cap's area, so it is the ground a
 * reader sees and not a crowd of small regions. Null for a planet with no land.
 * `was` is kept while it is nearly as good.
 */
export function landView(regions: HomeRegion[], was: HomeView | null = null): HomeView | null {
    if (!regions.length) return null;
    // Start from the weight of the land — the right answer for one continent,
    // and the tie-break toward the axis the server chose.
    let x = 0, y = 0, z = 0;
    for (const r of regions) {
        const w = 1 - Math.cos(r.cap);
        x += r.u[0] * w; y += r.u[1] * w; z += r.u[2] * w;
    }
    const score = (v: Vec3) => {
        let s = 0;
        for (const r of regions) {
            const c = r.u[0] * v[0] + r.u[1] * v[1] + r.u[2] * v[2];
            if (c > 0) s += (1 - Math.cos(r.cap)) * c ** VIEW_FOCUS;
        }
        return s;
    };
    let best: Vec3 | null = Math.hypot(x, y, z) > 1e-9 ? unit3([x, y, z]) : null;
    let top = best ? score(best) : -Infinity;
    for (const v of spread(VIEW_CANDIDATES)) {
        const s = score(v);
        if (s > top + 1e-12) { top = s; best = v; }
    }
    if (was && score(unrotate([0, 0, 1], was.yaw, was.pitch)) >= top * VIEW_KEPT) return was;
    return best ? faceOn(best) : null;
}

/**
 * The flat map's opening yaw: where its seam — the back of the planet, cut
 * open to unroll it, drawn as the sheet's left and right edges — crosses the
 * least land. A country on the seam is drawn twice, half at each edge. The
 * seam runs pole to pole, and the poles are sea, so the only question is which
 * meridian; of the equally good ones, the one nearest the weight of the land.
 *
 * With `was`, the seam stays there while it cuts little; when a region has
 * grown over it, it moves to the nearest meridian that does. Not when most of
 * the land would then lie behind the reader: that is another library.
 */
export function flatHomeYaw(regions: HomeRegion[], was: number | null = null): number {
    if (!regions.length) return 0;
    const at = regions.map(r => ({
        lat: Math.asin(Math.max(-1, Math.min(1, r.u[2]))),
        lon: Math.atan2(r.u[0], r.u[1]),
        cap: r.cap,
        reach: r.cap + reachOf(r.cap),
        w: 1 - Math.cos(r.cap),
    }));
    /** How far the region is from the seam's half of the meridian. */
    const away = (r: typeof at[number], seam: number) => {
        const d = Math.abs(((((r.lon - seam + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI);
        return d <= Math.PI / 2
            ? Math.asin(Math.min(1, Math.cos(r.lat) * Math.sin(d)))
            : Math.PI / 2 - Math.abs(r.lat);
    };
    let best = 0, least = Infinity;
    for (let step = 0; step < 360; step++) {
        // Nearest to yaw 0 first: 0, +1°, −1°, +2°… so a tie keeps the
        // server's choice.
        const k = Math.ceil(step / 2) * (step % 2 ? 1 : -1);
        const yaw = (k * Math.PI) / 180;
        const seam = yaw + Math.PI;
        let cut = 0;
        for (const r of at) {
            const d = away(r, seam);
            if (d < r.reach) cut += r.w * (r.reach - d);
        }
        if (cut < least - 1e-12) { least = cut; best = yaw; }
    }
    if (was == null) return best;
    // The land the seam runs through, and how much more of it lies before the
    // reader than behind. Both the meridian found above and the one returned
    // pass their own test, or the map would not open there again.
    const through = (yaw: number) => at.reduce((sum, r) => sum + (away(r, yaw + Math.PI) < r.cap + SEAM_ROOM ? r.w : 0), 0);
    const before = (yaw: number) => at.reduce((sum, r) => sum + r.w * Math.cos(r.lat) * Math.cos(r.lon - yaw), 0);
    const facing = Math.min(0, before(best)) - 1e-12;
    if (before(was) < facing) return best;
    const most = Math.max(at.reduce((sum, r) => sum + r.w, 0) * SEAM_KEPT, through(best)) + 1e-12;
    for (let step = 0; step < 360; step++) {
        const yaw = was + (Math.ceil(step / 2) * (step % 2 ? 1 : -1) * Math.PI) / 180;
        if (through(yaw) <= most && before(yaw) >= facing) return step ? Math.atan2(Math.sin(yaw), Math.cos(yaw)) : was;
    }
    return best;
}
