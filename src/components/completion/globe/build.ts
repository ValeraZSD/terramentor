/**
 * Everything slow about the walk, in one call: the planet, the line through the
 * course and when each field lights. Plain data in and out, so it runs in a
 * worker (`globeWorker.ts`) and in Node.
 */
import { planned, type Plan } from './plan';
import type { Region, Walk, World } from './types';
import { mapScene, ownScene, type Outline } from './world';

export interface Job {
    walk: Walk;
    outline: Outline;
    /** The library's map; null when there is none or it took too long. */
    regions: Region[] | null;
    brief: boolean;
}
export interface Built { world: World; walk: Walk; plan: Plan }

export function buildGlobe({ walk, outline, regions, brief }: Job): Built {
    const { world, walk: placed } = (regions && mapScene(walk, regions)) ?? ownScene(walk, outline);
    return { world, walk: placed, plan: planned({ world, walk: placed }, brief) };
}
