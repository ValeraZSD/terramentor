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

/**
 * The last signal that named a task for this key (`buildWatchChange`), the
 * round it was named in, and whether the key has left the list since.
 */
export type BuildWatched = { key: string | null; named: string; round: number; left: boolean };

/** What a block has watched before it watches anything. */
export const NOTHING_WATCHED: BuildWatched = { key: null, named: '', round: 0, left: false };

/**
 * The change a block re-checks on, from `buildSignal` now and what it last
 * saw named for the same key. A key can leave the list while its task goes
 * on: the feed's task carries a drawing's key only while that step runs, and
 * drops it when the drawing is done (or not) to go on with its next step. For
 * a block that lost that drawing's stream on the way, the key leaving is the
 * only word that the drawing ended, so it counts as a change too, named after
 * what was there. '' when there is nothing to look at.
 *
 * Each stretch the key is on the list is a round of its own, and its changes
 * carry the round: the same feed task can draw the same brief again later
 * (after a wait, the same task id, running again), and a block that answered
 * the first round's start and end must look at the second's too. Within a
 * round the same snapshot is the same change, so it is looked at once.
 */
export function buildWatchChange(watched: BuildWatched, key: string | null, now: string): { change: string; watched: BuildWatched } {
    if (now) {
        const round = watched.key === key && watched.named && !watched.left ? watched.round : watched.round + 1;
        return { change: `${round}|${now}`, watched: { key, named: now, round, left: false } };
    }
    if (key && watched.key === key && watched.named) return { change: `${watched.round}|${watched.named}>left`, watched: { ...watched, left: true } };
    return { change: '', watched: { key, named: '', round: watched.round, left: false } };
}
