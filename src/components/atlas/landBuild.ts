/**
 * The land of an atlas, traced off the page's thread before a map shows it.
 *
 * `buildTerrain` is some 0.2 s of work on a computer and a second on a slow phone,
 * whatever the library: the mesh is the cost. A map that opens pays it once. A map
 * whose land changes while it is looked at (a course being written) would stand still
 * each time, so its page asks here first and hands the map its regions after.
 *
 * Only the last land asked for is kept, for the map that is about to ask for it.
 * Where no worker can run nothing is kept, and the map traces the land itself.
 */
import type { AtlasRegion } from '../../types';
import { unit3, type Vec3 } from './globeProjection';
import type { Terrain, TerritorySeed } from './globeTerritories';

/** What a worker can hand over: a terrain without its two questions. */
export type TracedLand = Omit<Terrain, 'ownerAt' | 'ownerNear'>;

let last: { key: string; land: TracedLand } | null = null;
let wanted = '';

const keyOf = (seeds: TerritorySeed[]) => seeds.map(s => [s.id, ...s.u, s.cap].join()).join('|');

/** The land for these places, where it was traced ahead. */
export function tracedLand(seeds: TerritorySeed[]): TracedLand | undefined {
    return last?.key === keyOf(seeds) ? last.land : undefined;
}

/** Traces it. Over when the land is there, or will not be: it never fails. One that is `late` is stopped. */
export function prepareLand(regions: AtlasRegion[], late?: Promise<void>): Promise<void> {
    if (typeof Worker === 'undefined') return Promise.resolve();
    const seeds = regions.map(r => ({ id: r.id, u: unit3(r.u as Vec3), cap: r.cap }));
    const key = wanted = keyOf(seeds);
    if (last?.key === key) return Promise.resolve();
    return new Promise(resolve => {
        let worker: Worker;
        try {
            worker = new Worker(new URL('./landWorker.ts', import.meta.url), { type: 'module' });
        } catch { resolve(); return; }
        let ended = false;
        const over = () => { if (ended) return; ended = true; worker.terminate(); resolve(); };
        worker.onerror = over;
        void late?.then(over);
        worker.onmessage = (e: MessageEvent) => {
            // A slower one must not take the place of what was asked for since.
            if (e.data?.land && wanted === key) last = { key, land: e.data.land };
            over();
        };
        worker.postMessage(seeds);
    });
}
