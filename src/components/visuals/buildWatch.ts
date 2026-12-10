import type { AITaskSummary } from '../../types';

/**
 * Where the task list stands on ONE visual build: every task carrying its key,
 * as `id:status`, in a fixed order. A block that is not following that build
 * (it looked before the build started, or saw it fail) re-checks when this
 * changes, so a build another device runs reaches it. '' when no task carries
 * the key. A string, so a store selector returning it re-renders only on a
 * real change.
 */
export function buildSignal(tasks: readonly AITaskSummary[], buildKey: string | null): string {
    if (!buildKey) return '';
    const parts: string[] = [];
    for (const t of tasks) if (t.buildKey === buildKey) parts.push(`${t.id}:${t.status}`);
    return parts.sort().join(',');
}

/** The last signal that named a task for this key (`buildWatchChange`). */
export type BuildWatched = { key: string | null; named: string };

/**
 * The change a block re-checks on, from `buildSignal` now and what it last
 * saw named for the same key. A key can leave the list while its task goes
 * on: the feed's task carries a drawing's key only while that step runs, and
 * drops it when the drawing is done (or not) to go on with its next step. For
 * a block that lost that drawing's stream on the way, the key leaving is the
 * only word that the drawing ended, so it counts as a change too, named after
 * what was there. '' when there is nothing to look at.
 */
export function buildWatchChange(watched: BuildWatched, key: string | null, now: string): { change: string; watched: BuildWatched } {
    if (now) return { change: now, watched: { key, named: now } };
    if (key && watched.key === key && watched.named) return { change: `${watched.named}>left`, watched };
    return { change: '', watched: { key, named: '' } };
}
