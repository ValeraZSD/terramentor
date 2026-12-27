// The pictures and sounds of a card that is not added yet, in the browser's own
// database, so they are there again after a reload: a phone may drop the page
// while its camera is open. Every call may fail or hang (a private window, a
// connection iOS closed), so each has a time limit and the caller goes on without.

export interface DraftFile { side: 'front' | 'back'; kind: 'image' | 'audio'; name: string; file: Blob }

const STORE = 'cards';
const LIMIT_MS = 4_000;

function run<T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    let limit: ReturnType<typeof setTimeout>;
    return new Promise<T>((ok, bad) => {
        limit = setTimeout(() => bad(new Error('IndexedDB did not answer')), LIMIT_MS);
        // A connection per call: a kept one can be dead without saying so.
        const asked = indexedDB.open('terramentor-drafts', 1);
        asked.onupgradeneeded = () => { asked.result.createObjectStore(STORE); };
        asked.onerror = () => bad(asked.error);
        asked.onsuccess = () => {
            const tx = asked.result.transaction(STORE, mode);
            const done = act(tx.objectStore(STORE));
            tx.oncomplete = () => { asked.result.close(); ok(done.result); };
            tx.onabort = () => { asked.result.close(); bad(tx.error); };
        };
    }).finally(() => clearTimeout(limit));
}

// One after another, so that a file put away and then removed is not put back.
let last: Promise<unknown> = Promise.resolve();
const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = last.then(work);
    last = mine.catch(() => { });
    return mine;
};

/** Keep these files for this place, in the stead of what was there. */
export const keepFiles = (place: string, files: DraftFile[]): Promise<void> =>
    inTurn(() => run('readwrite', (s): IDBRequest<unknown> => (files.length ? s.put(files, place) as IDBRequest<unknown> : s.delete(place) as IDBRequest<unknown>))).then(() => { }, () => { });

/** What was kept for this place; null when it cannot be read now, which says nothing about what is there. */
export const keptFilesOf = (place: string): Promise<DraftFile[] | null> =>
    inTurn(() => run<DraftFile[] | undefined>('readonly', s => s.get(place))).then(f => f ?? [], () => null);
