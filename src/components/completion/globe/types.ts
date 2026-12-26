import type { Vec3 } from './sphere';

/** Points on the sphere, flat: x, y, z, x, y, z… A closed outline ends where it starts. */
export type Line = number[];

/** A course of fewer topics is shown on a planet of its own, whatever the library's map says. */
export const LEAST_ON_MAP = 4;

/** One topic's land, or for a deck the land of a handful of cards. */
export interface Field {
    topic: number;
    at: Vec3;
    /** The middles of every field joined into this one (`joinHeadings`). */
    ats?: Vec3[];
    loops: Line[];
}

export interface Country {
    id: number;
    u: Vec3;
    /** Angular radius in radians. */
    cap: number;
    loops: Line[];
    fields: Field[];
    fieldBorders: Line[];
    /** The colour of land that is not this course's, on the shared map. */
    ground?: { light: string; dark: string };
}

export interface World {
    /** The course's own small planet, not the library's map. */
    own: boolean;
    /** Some of the land belongs to other courses. */
    others: boolean;
    countries: Country[];
    borders: Line[];
    coasts: Line[];
}

/** One lit field's worth of the course: a topic, or a handful of a deck's cards. */
export interface Step {
    id: number;
    title: string;
    section: string | null;
    sectionId: number | null;
    day: string | null;
    ms: number | null;
    /** How many topics or cards lighting it adds to the count. */
    counts: number;
    /** Its place on the globe; null when the map has none for it yet. */
    at: Vec3 | null;
}

export interface Walk {
    deck: boolean;
    /** In the order they were finished. */
    steps: Step[];
    /** Topics closed without being proven: their land stays dim. */
    skipped: number[];
    /** Section headings: they have land on the map but are not topics. */
    headings: number[];
    /** Cards in one field of a deck. */
    cardsPerField: number;
}

export interface Scene { world: World; walk: Walk }

/** A topic's place in the library's map, as the worker needs it. */
export interface Region {
    id: number;
    u: Vec3;
    cap: number;
    topics: { id: number; u: Vec3 }[];
    ground?: { light: string; dark: string };
    /** Land of another course lies in it. */
    others?: boolean;
}
