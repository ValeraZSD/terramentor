/**
 * What the lands of a course being written are called.
 *
 * The map's own name for a new country is one of its topics, until the writer's model is free to
 * name it. Here a land is called by a phase of the course, as the islands are: each phase once,
 * on the land that holds most of it, and only once enough of it is on the map to tell which that
 * is. A land that no phase is left for has no name. A land keeps the name it has: one that changed
 * under the reader would be another place.
 */
import type { AtlasRegion } from '../../../types';
import type { Vec3 } from '../../atlas/globeProjection';
import type { ScenePhase } from '../sceneState';
import type { Place } from './globeLights';

type Land = Pick<AtlasRegion, 'signature' | 'label'> & { projects: { id: number }[]; topics: { id: number }[] };

/** So many topics of a phase make a land that phase's, or all it has. */
const ENOUGH = 2;

/** The names by the land's own key. A land that is mostly another course's has none. */
export function nameLands(lands: Land[], projectId: number | null, nodes: { id: number; path: string }[], tree: ScenePhase[], was: Map<string, string>): Map<string, string> {
    const sectionOf = new Map(nodes.map(n => [n.id, /^p(\d+)s\d+/.exec(n.path)]));
    const phaseOf = (id: number) => tree[+(sectionOf.get(id)?.[1] ?? -1)];
    const there = new Map<ScenePhase, Set<string>>();
    for (const { id } of lands.flatMap(l => l.topics)) {
        const phase = phaseOf(id);
        if (phase) there.set(phase, (there.get(phase) ?? new Set()).add(sectionOf.get(id)![0]));
    }
    const own = lands.filter(l => l.projects[0]?.id === projectId);
    const names = new Map(own.flatMap(l => { const name = was.get(l.signature); return name ? [[l.signature, name] as const] : []; }));
    const used = new Set(names.values());
    // A short course has no phases to be called by: the map's own name stands.
    const pairs = own.flatMap(l => {
        if (tree[0]?.plain) return [{ l, name: l.label, n: l.topics.length }];
        const count = new Map<string, number>();
        for (const { id } of l.topics) {
            const phase = phaseOf(id), name = phase?.title;
            if (name && there.get(phase)!.size * 2 >= phase.sections.length) count.set(name, (count.get(name) ?? 0) + 1);
        }
        return [...count].filter(([, n]) => n >= Math.min(ENOUGH, l.topics.length)).map(([name, n]) => ({ l, name, n }));
    }).sort((a, b) => b.n - a.n);
    for (const { l, name } of pairs) {
        if (names.has(l.signature) || used.has(name)) continue;
        used.add(name);
        names.set(l.signature, name);
    }
    return names;
}

/** The phases with the places of their topics. A short course has none, and one with a single topic on the map is not told by it. */
export function partsOf(tree: ScenePhase[], places: Map<string, Place>): { name: string; at: Vec3[] }[] {
    return tree.flatMap(p => {
        const topics = p.plain ? [] : p.sections.flatMap(s => s.topics), at = topics.map(t => places.get(t.id)?.u).filter((u): u is Vec3 => !!u);
        return at.length && at.length >= Math.min(ENOUGH, topics.length) ? [{ name: p.title, at }] : [];
    });
}
