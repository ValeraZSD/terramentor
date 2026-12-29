// Where unsent answers are written to last: a database of their own, so that
// nothing else this app keeps on a device can ever touch an answer.
import type { WaitingAnswer } from './answerStore';
import { diskOf, withRoom } from './disk';

export { REST_MS } from './disk';

export interface AnswerDisk {
    all(): Promise<WaitingAnswer[]>;
    put(answer: WaitingAnswer): Promise<void>;
    remove(id: string): Promise<void>;
}

const STORE = 'answers';
const disk = diskOf('terramentor-answers', { [STORE]: 'id' }, 4_000);

/** Null where there is no IndexedDB. */
export const browserDisk: AnswerDisk | null = disk && {
    all: () => disk('readonly', [STORE], s => s(STORE).getAll() as IDBRequest<WaitingAnswer[]>),
    put: async (answer) => { await withRoom(() => disk('readwrite', [STORE], s => s(STORE).put(answer))); },
    remove: async (id) => { await disk('readwrite', [STORE], s => s(STORE).delete(id)); },
};
