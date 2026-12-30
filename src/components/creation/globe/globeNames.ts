/**
 * The names on the planet of a course being written: its own, and once nothing more is coming those of its phases
 * instead, for only then is it known where the most of each lies. More quietly the
 * learner's other courses, so that a light among them says what it is near to.
 */
import { placedNames } from '../../../../server/curriculumLabel.js';
import type { AtlasRegion } from '../../../types';
import type { StagePart } from '../../atlas/GlobeMap';
import type { Vec3 } from '../../atlas/globeProjection';
import type { ScenePhase } from '../sceneState';
import type { Place } from './globeLights';

/** A course is looked for by at most so many of its places. */
const MOST = 40;

type Land = { projects: { id: number; name: string }[]; topics: Pick<AtlasRegion['topics'][number], 'id'>[] };

/** `over`: nothing more is coming. A short course has no phases, and keeps its own name. */
export function namesOf(tree: ScenePhase[], over: boolean, places: Map<string, Place>, course: number | null, lands: Land[], placeOf: (id: number) => Vec3 | null): StagePart[] {
    const titles = placedNames(tree.map(p => p.title));
    const phases = tree.map((p, i) => ({ name: titles[i], at: p.sections.flatMap(s => s.topics).map(t => places.get(t.id)?.u).filter((u): u is Vec3 => !!u), course })).filter(p => p.at.length);
    const own = lands.flatMap(l => l.projects).find(p => p.id === course)?.name;
    const named = over && !tree[0]?.plain ? phases : own && phases.length ? [{ name: own, at: phases.flatMap(p => p.at), course }] : [];
    const others = new Map<number, { name: string; topics: number[] }>();
    for (const { projects: [most], topics } of lands) {
        if (!most || most.id === course) continue;
        if (!others.has(most.id)) others.set(most.id, { name: most.name, topics: [] });
        others.get(most.id)!.topics.push(...topics.map(t => t.id));
    }
    // Another course of the same name would take the place of this one's at the end.
    const called = new Set([own, ...named.map(p => p.name)]);
    return [...named, ...[...others].filter(([, o]) => !called.has(o.name)).sort((a, b) => b[1].topics.length - a[1].topics.length).map(([id, { name, topics }]) => {
        const step = Math.ceil(topics.length / MOST);
        return { name, course: id, quiet: true, at: topics.filter((_, i) => i % step === 0).map(placeOf).filter((u): u is Vec3 => !!u) };
    })];
}
