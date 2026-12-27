/**
 * The names on the planet of a course being written: the phase in work with its number, and once nothing more is
 * coming all of them, for only then is it known where the most of each lies. More quietly the
 * learner's other courses, so that a light among them says what it is near to.
 */
import type { AtlasRegion } from '../../../types';
import type { StagePart } from '../../atlas/GlobeMap';
import type { Vec3 } from '../../atlas/globeProjection';
import type { ScenePhase } from '../sceneState';
import type { Place } from './globeLights';

/** While more may come, so many topics of a phase on the map tell where it is, or all it has. */
const ENOUGH = 2;
/** A course is looked for by at most so many of its places. */
const MOST = 40;

type Land = { projects: { id: number; name: string }[]; topics: Pick<AtlasRegion['topics'][number], 'id'>[] };

/** `front` is the place of the phase in work, null when the run is over. */
export function namesOf(tree: ScenePhase[], front: number | null, places: Map<string, Place>, course: number | null, lands: Land[], placeOf: (id: number) => Vec3 | null): StagePart[] {
    const there = tree.flatMap(p => {
        const topics = p.sections.flatMap(s => s.topics), at = topics.map(t => places.get(t.id)?.u).filter((u): u is Vec3 => !!u);
        return at.length && at.length >= (front === null ? 1 : Math.min(ENOUGH, topics.length)) ? [{ i: p.i, name: p.plain ? p.title : `${p.i + 1}\u00a0${p.title}`, at, course }] : [];
    });
    // The one before it is named until the next has its places. The rest keep their land from it, or it would move at the end.
    const now = front === null ? null : there.filter(p => p.i <= front).at(-1);
    const phases = there.map(({ i, ...part }) => (front === null || i === now?.i ? part : { ...part, unsaid: true }));
    const others = new Map<number, { name: string; topics: number[] }>();
    for (const { projects: [most], topics } of lands) {
        if (!most || most.id === course) continue;
        if (!others.has(most.id)) others.set(most.id, { name: most.name, topics: [] });
        others.get(most.id)!.topics.push(...topics.map(t => t.id));
    }
    const called = new Set(phases.flatMap(p => ('unsaid' in p ? [] : p.name)));
    return [...phases, ...[...others].filter(([, o]) => !called.has(o.name)).sort((a, b) => b[1].topics.length - a[1].topics.length).map(([id, { name, topics }]) => {
        const step = Math.ceil(topics.length / MOST);
        return { name, course: id, quiet: true, at: topics.filter((_, i) => i % step === 0).map(placeOf).filter((u): u is Vec3 => !!u) };
    })];
}
