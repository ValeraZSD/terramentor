/**
 * The planet under the walk: the library's own map where it shows the course
 * well, else a small planet made of the course. Runs in a worker and in Node:
 * no page, no store.
 */
import { buildCities } from '../../atlas/globeCities';
import { buildTerrain, type SphereLine } from '../../atlas/globeTerritories';
import { faceShare, joinHeadings, lensOver, needsOwnPlanet, through } from './lens';
import { groupsOf, ownPlanet } from './ownPlanet';
import type { Vec3 } from './sphere';
import { LEAST_ON_MAP, type Line, type Region, type Scene, type Walk, type World } from './types';

/** Four decimals: neighbouring outlines share their points, and are compared by them. */
const round4 = (n: number) => Math.round(n * 1e4) / 1e4;
/** A closed line comes back to its first point: whoever draws it goes from point to point. */
const flat = ({ pts, closed }: SphereLine): Line => {
    const line = Array.from(pts, round4);
    return closed ? [...line, ...line.slice(0, 3)] : line;
};
const place = (v: Vec3): Vec3 => [round4(v[0]), round4(v[1]), round4(v[2])];

/** Land for every region; fields only where `cut` says they will be seen. */
function planet(regions: Region[], own: boolean, cut: (r: Region) => boolean): World {
    const terrain = buildTerrain(regions.map(r => ({ id: r.id, u: r.u, cap: r.cap })));
    const land = new Map(terrain.territories.map(t => [t.id, t]));
    const cities = buildCities(terrain.territories, regions.filter(cut).map(r => ({ id: r.id, u: r.u, topics: r.topics })));
    return {
        own,
        others: regions.some(r => r.others),
        countries: regions.flatMap(r => {
            const territory = land.get(r.id);
            if (!territory) return [];
            const built = cities.get(r.id);
            return [{
                id: r.id,
                u: place(r.u),
                cap: round4(r.cap),
                loops: territory.loops.map(flat),
                ground: r.ground,
                fields: built
                    ? built.cities.map(c => ({ topic: c.id, at: place(built.centres.get(c.id)!), loops: c.loops.map(flat) }))
                    : [],
                fieldBorders: built ? built.borders.map(flat) : [],
            }];
        }),
        borders: terrain.borders.map(b => flat(b.line)),
        coasts: terrain.coasts.map(b => flat(b.line)),
    };
}

/** The walk with every step standing in the middle of its own field. */
function placed(world: World, walk: Walk): Walk {
    const at = new Map(world.countries.flatMap(c => c.fields.map(f => [f.topic, f.at] as const)));
    return { ...walk, steps: walk.steps.map(s => ({ ...s, at: at.get(s.id) ?? null })) };
}

/** What a course looks like to `ownPlanet`: every topic in outline order, the skipped ones among them. */
export type Outline = { id: number; section: string | number | null }[];

export function ownScene(walk: Walk, outline: Outline): Scene {
    const world = planet(ownPlanet(groupsOf(outline)), true, () => true);
    return { world, walk: placed(world, { ...walk, headings: [] }) };
}

/** The share of a course the map must know to stand for it. */
const MOSTLY = 0.9;

/** The course on the library's map, or null when a planet of its own shows it better. */
export function mapScene(walk: Walk, regions: Region[]): Scene | null {
    const mine = new Set(walk.steps.map(s => s.id));
    const spots = regions.flatMap(r => r.topics.filter(t => mine.has(t.id)).map(t => t.u));
    // Asked before any land is made: a library's fields are a second of work. A map
    // that is still being filled would show a piece of the course as the whole of it.
    if (spots.length < LEAST_ON_MAP || spots.length < walk.steps.length * MOSTLY) return null;
    const guess = lensOver(spots);
    const share = faceShare(guess, regions.map(r => ({
        cap: r.cap, fields: Math.max(1, r.topics.length), mine: r.topics.filter(t => mine.has(t.id)).map(t => t.u),
    })));
    if (needsOwnPlanet(spots.map(guess.move), share, guess.power)) return null;

    const world = planet(regions, false, r => r.topics.some(t => mine.has(t.id)));
    const joined = joinHeadings({ world, walk });
    const scene = { world: joined, walk: placed(joined, walk) };
    return through(lensOver(scene.walk.steps.flatMap(s => (s.at ? [s.at] : []))), scene);
}
