/**
 * The names on the planet of a course being written: its phases, as on the islands, and more
 * quietly the learner's other courses, so that a light among them says what it is near to.
 */
import type { AtlasRegion } from '../../../types';
import type { StagePart } from '../../atlas/GlobeMap';
import type { Vec3 } from '../../atlas/globeProjection';
import type { ScenePhase } from '../sceneState';
import type { Place } from './globeLights';

/** So many topics of a phase on the map tell where it is, or all it has. */
const ENOUGH = 2;
/** A course is looked for by at most so many of its places. */
const MOST = 40;

type Land = { projects: { id: number; name: string }[]; topics: Pick<AtlasRegion['topics'][number], 'id'>[] };

export function namesOf(tree: ScenePhase[], places: Map<string, Place>, course: number | null, lands: Land[], placeOf: (id: number) => Vec3 | null): StagePart[] {
    const phases = tree.flatMap(p => {
        const topics = p.sections.flatMap(s => s.topics), at = topics.map(t => places.get(t.id)?.u).filter((u): u is Vec3 => !!u);
        return at.length && at.length >= Math.min(ENOUGH, topics.length) ? [{ name: p.title, at, course }] : [];
    });
    const others = new Map<number, { name: string; topics: number[] }>();
    for (const { projects: [most], topics } of lands) {
        if (!most || most.id === course) continue;
        if (!others.has(most.id)) others.set(most.id, { name: most.name, topics: [] });
        others.get(most.id)!.topics.push(...topics.map(t => t.id));
    }
    const called = new Set(phases.map(p => p.name));
    return [...phases, ...[...others].filter(([, o]) => !called.has(o.name)).sort((a, b) => b[1].topics.length - a[1].topics.length).map(([id, { name, topics }]) => {
        const step = Math.ceil(topics.length / MOST);
        return { name, course: id, quiet: true, at: topics.filter((_, i) => i % step === 0).map(placeOf).filter((u): u is Vec3 => !!u) };
    })];
}
