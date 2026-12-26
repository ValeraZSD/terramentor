/**
 * What the planet turns to while a course is written.
 *
 * The topic in work and the few written before it, not the whole phase: a phase has
 * topics on every side of the planet, and with all of them in view each is a speck.
 */
import { angleBetween, type Vec3 } from '../../atlas/globeProjection';
import type { SceneMemory } from '../sceneState';
import type { Place } from './globeLights';

/** So many written topics are kept in view beside the one in work. */
const KEPT = 4;
/** One further away than this (radians) is left out of view. */
const NEAR = 0.42;

export interface Aim {
    /** What the planet was turned for: asked again only when this changes. */
    key: string;
    places: Vec3[];
    /** The place that must be in view: with it in the middle already, nothing turns. */
    main: Vec3 | null;
}

export function aimAt(m: SceneMemory, places: Map<string, Place>): Aim | null {
    const of = (id: string) => places.get(id)?.u;
    const topics = m.tree.flatMap(p => p.sections.flatMap(s => s.topics));
    const all = () => [...m.tree.map(p => p.id), ...topics.map(t => t.id)].map(of).filter((u): u is Vec3 => !!u);
    if (m.end !== null) {
        const every = all();
        return every.length ? { key: `${m.end}|${every.length}`, places: every, main: null } : null;
    }
    const written = topics.filter(t => t.doneAt !== null && of(t.id)).sort((a, b) => b.doneAt! - a.doneAt! || b.n - a.n);
    // The topic in work may have no place yet: the last one written stands for it.
    const lead = m.active && of(m.active.id) ? m.active : written[0];
    if (!lead) {
        const every = all();
        return every.length ? { key: `|${every.length}`, places: every, main: null } : null;
    }
    const main = of(lead.id)!;
    const near = written.filter(t => t.id !== lead.id).slice(0, KEPT).map(t => of(t.id)!).filter(u => angleBetween(main, u) <= NEAR);
    return { key: lead.id, places: [main, ...near], main };
}
