/**
 * What the islands show of one creation run, worked out from the run alone.
 *
 * The run store says what exists (liveTree.ts); the scene also has to know WHEN
 * each thing came, so that it rises once and is simply there afterwards. That
 * memory is kept here, in seconds since the screen opened:
 *
 *  - `foldScene` folds the run into the memory each time the run changes;
 *  - `sceneAt` reads it at one moment, for one drawn frame.
 *
 * Every number on the screen (the line under the course name, the count under
 * each island) comes from this one tree. The run's own counter (`track`) and
 * its tree arrive at different moments after a reload, so the two said
 * different numbers when each fed its own place.
 *
 * Pure: no React, no clock, no store.
 */
import type { CreationRun } from './creationRuns';
import type { LiveNode } from './liveTree';

/** The stamp of what was there before the screen opened: it never arrives. */
export const LONG_AGO = -1000;
/** An outline read from the database this soon after opening was already there. */
const READ_S = 3;
/** How long one arrival takes, in seconds; a crowd of them goes faster. */
const CALM_S = 2.2;
const CROWD_S = 0.5;
/** How long the last topics need before the page may say the course is ready. */
const LAND_ONE_S = 0.3;
const LAND_MANY_S = 1.5;

export interface SceneTopic {
    id: string;
    /** Its place in its section, and in the whole course. */
    i: number;
    n: number;
    title: string;
    at: number;
    atDur: number;
    /** When it was written; null while it is not. */
    doneAt: number | null;
    doneDur: number;
}

export interface SceneSection {
    id: string;
    i: number;
    title: string;
    at: number;
    atDur: number;
    topics: SceneTopic[];
}

export interface ScenePhase {
    id: string;
    i: number;
    title: string;
    at: number;
    atDur: number;
    /** A short course: the one island has no name of its own. */
    plain: boolean;
    sections: SceneSection[];
}

export type SceneEnd = 'complete' | 'cancelled' | 'error';
export type Opening = 'create' | 'return';

export interface SceneMemory {
    /** `create`: grows out of the button that started it; `return`: met later. */
    open: Opening;
    tree: ScenePhase[];
    /** One island without a name of its own, or phases; null until the course has its size. */
    short: boolean | null;
    /** From when that is known. */
    sizedAt: number;
    /** Begun as a short course and carried on with phases: from when to when it was one. */
    wasShort: { from: number; to: number } | null;
    /** The topic in work, or the one a stopped run stopped in. */
    active: SceneTopic | null;
    /** Topics written: the ones the islands show as written. */
    done: number;
    /** How many it will be: exact once every phase has its topics. */
    total: { n: number; exact: boolean } | null;
    end: SceneEnd | null;
    endedAt: number;
    /** From when the page may say the course is ready. */
    readyAt: number;
}

export interface SceneMoment extends SceneMemory {
    now: number;
    /** Seconds since the end, or -1 while there is none. */
    endAge: number;
    said: boolean;
}

/** The parts of a run the scene reads. */
export type SceneRun = Pick<CreationRun, 'name' | 'status' | 'shape' | 'attempt' | 'startedAt' | 'tree' | 'track'>;

/** Does the scene open out of the button that started this run, or on what is already there? */
export function openingOf(run: SceneRun, nowMs: number): Opening {
    const live = run.status === 'starting' || run.status === 'live';
    return live && run.attempt === 0 && run.tree.length === 0 && nowMs - run.startedAt < 4000 ? 'create' : 'return';
}

const endOf = (status: CreationRun['status']): SceneEnd | null =>
    status === 'complete' || status === 'cancelled' || status === 'error' ? status : null;

export function foldScene(prev: SceneMemory | null, run: SceneRun, t: number, open: Opening = prev?.open ?? 'return'): SceneMemory {
    const end = endOf(run.status);
    const endedAt = end === null ? -1 : prev === null ? LONG_AGO : prev.end === end ? prev.endedAt : t;
    // An outline that was there all along, and only now got here: the first
    // read after opening, one a continued run starts from, or a late read of a
    // run that ended before.
    const met = prev === null || (prev.tree.length === 0
        && ((prev.open === 'return' && t < READ_S) || run.attempt > 0 || (prev.end !== null && end !== null && t - endedAt > READ_S)));
    const stamp = met ? LONG_AGO : t;

    const known = new Map<string, { at: number; atDur: number; doneAt?: number | null; doneDur?: number }>();
    for (const p of prev?.tree ?? []) {
        known.set(p.id, p);
        for (const s of p.sections) {
            known.set(s.id, s);
            for (const x of s.topics) known.set(x.id, x);
        }
    }

    // The outline in the scene's own three levels. A short course has only its
    // topics; they stand on one island.
    const plain = run.shape === 'short' || run.tree.some(n => n.depth === 1);
    const short = run.shape === null ? prev?.short ?? null : run.shape === 'short';
    const wasShort = prev?.short && short === false ? { from: prev.sizedAt, to: t } : prev?.wasShort ?? null;
    const outline: { title: string; sections: { si: number; title: string; topics: LiveNode[] }[] }[] = !run.tree.length ? []
        : plain ? [{ title: run.name, sections: [{ si: 0, title: run.name, topics: run.tree }] }]
            : run.tree.map(p => ({
                title: p.title,
                sections: p.children
                    .map((s, si) => ({ si, title: s.title, topics: s.children }))
                    // A finished course has no place still waiting for topics.
                    .filter(s => end !== 'complete' || s.topics.length > 0),
            }));

    // What comes together comes faster, or a crowd would still be landing when
    // the next one arrives.
    const written = (n: LiveNode) => n.status === 'created';
    let landing = 0;
    let lastDone = LONG_AGO;
    outline.forEach((p, pi) => p.sections.forEach(({ si, ...s }) => s.topics.forEach((x, ti) => {
        const was = known.get(`p${pi}s${si}t${ti}`)?.doneAt ?? null;
        if (was !== null) lastDone = Math.max(lastDone, was);
        else if (written(x)) landing++;
    })));
    const doneDur = landing > 1 ? CROWD_S : Math.min(CALM_S, Math.max(CROWD_S, t - lastDone));

    let n = 0;
    const arrive = (id: string) => {
        const was = known.get(id);
        return { id, at: was?.at ?? stamp, atDur: was?.atDur ?? CALM_S };
    };
    const tree: ScenePhase[] = outline.map((p, pi) => ({
        ...arrive(`p${pi}`), i: pi, title: p.title, plain,
        sections: p.sections.map(({ si, ...s }, i) => ({
            ...arrive(`p${pi}s${si}`), i, title: s.title,
            topics: s.topics.map((x, ti) => {
                const id = `p${pi}s${si}t${ti}`;
                const was = known.get(id);
                const before = was?.doneAt ?? null;
                return {
                    ...arrive(id), i: ti, n: n++, title: x.title,
                    doneAt: !written(x) ? null : before ?? stamp,
                    doneDur: before === null ? doneDur : was?.doneDur ?? doneDur,
                };
            }),
        })),
    }));

    const topics = tree.flatMap(p => p.sections.flatMap(s => s.topics));
    const done = topics.filter(x => x.doneAt !== null);
    const about = run.track?.topicsAbout ?? null;
    const total = end !== null || plain ? (topics.length ? { n: topics.length, exact: true } : null)
        : about ? { n: Math.max(about.n, topics.length), exact: about.exact } : null;

    // The word "ready" waits for the topics that came with the end.
    const last = done.reduce((a, x) => Math.max(a, x.doneAt ?? a), LONG_AGO);
    const together = done.filter(x => (x.doneAt ?? LONG_AGO) > endedAt - 1.5).length;
    const readyAt = end !== 'complete' ? Infinity
        : endedAt === LONG_AGO && last === LONG_AGO ? LONG_AGO
            : Math.max(endedAt, last) + (together > 3 || (plain && together > 0) ? LAND_MANY_S : LAND_ONE_S);

    return {
        open, tree, short, sizedAt: prev && prev.short === short ? prev.sizedAt : t, wasShort, done: done.length, total, end, endedAt, readyAt,
        active: topics.find(x => x.doneAt === null) ?? null,
    };
}

/** The scene at one moment, for one frame. */
export function sceneAt(memory: SceneMemory, t: number): SceneMoment {
    return { ...memory, now: t, endAge: memory.end === null ? -1 : t - memory.endedAt, said: memory.end === 'complete' && t >= memory.readyAt };
}

/** What one phase says about itself, under its island and in the plain list. */
export interface PhaseStand {
    id: string;
    title: string;
    plain: boolean;
    state: 'none' | 'planning' | 'writing' | 'some' | 'stopped' | 'done';
    /** Written, and out of how many (0 while its sections have no topics yet). */
    n: number;
    of: number;
    current: boolean;
}

/**
 * The same course as rows of words: what a screen reader is given beside the
 * picture, and what everyone sees where no picture can be drawn.
 */
export function phaseStands(memory: SceneMemory): PhaseStand[] {
    const rows = memory.tree.map(p => {
        const topics = p.sections.flatMap(s => s.topics);
        const planned = p.sections.length > 0 && p.sections.every(s => s.topics.length > 0);
        const n = topics.filter(x => x.doneAt !== null).length;
        return { p, n, of: planned ? topics.length : 0, some: topics.length > 0, done: planned && n === topics.length };
    });
    const now = memory.end === 'complete' ? -1 : rows.findIndex(r => !r.done);
    const stopped = memory.end !== null && memory.end !== 'complete';
    return rows.map(({ p, n, of, some, done }, i) => ({
        id: p.id, title: p.title, plain: p.plain, n, of, current: i === now,
        state: done ? 'done' : i === now && stopped ? 'stopped' : n > 0 ? 'some' : i !== now ? 'none' : some ? 'writing' : 'planning',
    }));
}
