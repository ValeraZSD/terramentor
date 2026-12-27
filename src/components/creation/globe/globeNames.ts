/**
 * What the lands of a course being written are called.
 *
 * The map's own name for a new country is one of its topics, until the writer's model is free to
 * name it. Here a land is called by the phase most of its topics belong to, as the islands are;
 * where a phase has a second land, that one by its section. No two have the same name, and a land
 * keeps the one it has: a name that changed under the reader would be another place.
 */
import type { AtlasRegion } from '../../../types';
import type { ScenePhase } from '../sceneState';

type Land = Pick<AtlasRegion, 'signature' | 'label'> & { projects: { id: number }[]; topics: { id: number }[] };

/** The names by the land's own key. A land that is mostly another course's has none. */
export function nameLands(lands: Land[], projectId: number | null, nodes: { id: number; path: string }[], tree: ScenePhase[], was: Map<string, string>): Map<string, string> {
    const paths = new Map(nodes.map(n => [n.id, /^p(\d+)s(\d+)t\d+$/.exec(n.path)]));
    const own = lands.filter(l => l.projects[0]?.id === projectId);
    const names = new Map(own.flatMap(l => { const name = was.get(l.signature); return name ? [[l.signature, name] as const] : []; }));
    const used = new Set(names.values());
    const waiting = own.filter(l => !names.has(l.signature)).map(l => {
        const phases = new Map<string, number>(), sections = new Map<string, number>();
        for (const { id } of l.topics) {
            const at = paths.get(id), phase = at && tree[+at[1]], section = at && phase?.sections[+at[2]];
            if (phase?.title) phases.set(phase.title, (phases.get(phase.title) ?? 0) + 1);
            if (section?.title) sections.set(section.title, (sections.get(section.title) ?? 0) + 1);
        }
        const most = (of: Map<string, number>) => [...of].sort((a, b) => b[1] - a[1]);
        return { l, n: l.topics.length, titles: [...most(phases).slice(0, 1), ...most(sections)].map(x => x[0]) };
    }).sort((a, b) => b.n - a.n);
    for (const { l, titles } of waiting) {
        // A short course has no phases to be called by: the map's own name stands.
        const name = (tree[0]?.plain ? [l.label] : titles).find(t => !used.has(t));
        if (!name) continue;
        used.add(name);
        names.set(l.signature, name);
    }
    return names;
}
