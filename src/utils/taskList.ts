import type { AITaskSummary } from '../types';

/**
 * The next task list, keeping every object the last one already held.
 *
 * The server sends the whole list up to four times a second while a model
 * writes, and each snapshot parses into new objects even where nothing moved. A
 * task that says the same as before stays the same object, and a list where
 * nothing changed, arrived, left or moved is the same array: the store then has
 * nothing to write and no subscriber redraws.
 */
export function mergeTaskList(prev: AITaskSummary[], next: AITaskSummary[]): AITaskSummary[] {
    const held = new Map(prev.map(t => [t.id, t]));
    const merged = next.map(t => {
        const was = held.get(t.id);
        // Both came from one serializer, so equal tasks are equal text.
        return was && JSON.stringify(was) === JSON.stringify(t) ? was : t;
    });
    return merged.length === prev.length && merged.every((t, i) => t === prev[i]) ? prev : merged;
}

/**
 * The state of the tasks of one kind as text: it moves when such a task
 * arrives, leaves, changes status or is given its conversation, and not when
 * its progress counts up. A selector for a component that acts on those steps
 * and reads the tasks themselves from the store when one happens.
 */
export function taskStateKey(tasks: AITaskSummary[], kind: AITaskSummary['kind']): string {
    return tasks.filter(t => t.kind === kind)
        .map(t => `${t.id}:${t.status}:${t.meta?.conversationId ?? ''}`).join(',');
}
