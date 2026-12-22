// Which topic a number stood for when the learner answered.
//
// Every request names a topic by its row number. When an older copy of the
// library is put back, that number can be handed to another topic, so an answer
// that waited says which one it meant (`node` in server/answerTime.js). A
// screen knows the number alone; the identities are noted here as they arrive.
import type { Named } from './answerStore';

const names = new Map<number, string>();

export function noteTopic(id: unknown, uuid: unknown): void {
    if (typeof id === 'number' && typeof uuid === 'string' && uuid) names.set(id, uuid);
}

/** Null when no reply has said it: the server then takes the number as it is. */
export function topicName(id: number | null | undefined): Named | null {
    const uuid = id == null ? undefined : names.get(id);
    return uuid === undefined ? null : [id as number, uuid];
}
