// Where unsent answers are written to last: IndexedDB in a browser.
//
// Its own database, version 1 for good. Anything else this app may keep on a
// device goes into another one, so no upgrade there can ever touch an answer.
//
// A page loses its connection to IndexedDB in ordinary use (iOS closes it
// behind a page left in the background; a cleared site takes it), and an open
// can hang without a word. So every call has a time limit, and one that fails
// opens the database again and is made once more. Both calls that write may be
// made twice: they name the answer by its id. A database that stayed silent
// twice is left alone for a while, or every answer would wait for it.
import type { WaitingAnswer } from './answerStore';

export interface AnswerDisk {
    all(): Promise<WaitingAnswer[]>;
    put(answer: WaitingAnswer): Promise<void>;
    remove(id: string): Promise<void>;
}

const DATABASE = 'terramentor-answers';
const STORE = 'answers';
const LIMIT_MS = 4_000;
/** How long a silent database is left alone. */
export const REST_MS = 60_000;

let opened: Promise<IDBDatabase> | null = null;
let resting = false;
class Silent extends Error { }

function open(): Promise<IDBDatabase> {
    if (opened) return opened;
    const mine: Promise<IDBDatabase> = new Promise<IDBDatabase>((ok, bad) => {
        const asked = indexedDB.open(DATABASE, 1);
        asked.onupgradeneeded = () => { asked.result.createObjectStore(STORE, { keyPath: 'id' }); };
        asked.onsuccess = () => {
            const db = asked.result;
            const lost = () => { if (opened === mine) opened = null; };
            db.onclose = lost;
            db.onversionchange = () => { db.close(); lost(); };
            ok(db);
        };
        asked.onerror = () => bad(asked.error);
        asked.onblocked = () => bad(new Error('IndexedDB is blocked'));
    });
    opened = mine;
    return mine;
}

async function once<T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await open();
    return new Promise<T>((ok, bad) => {
        // Strict: `complete` comes when the answer is on the disk, not when the
        // system has promised to write it.
        const tx = db.transaction(STORE, mode, { durability: 'strict' });
        const asked = act(tx.objectStore(STORE));
        tx.oncomplete = () => ok(asked.result);
        tx.onabort = tx.onerror = () => bad(tx.error ?? asked.error ?? new Error('IndexedDB gave the write up'));
    });
}

function withinLimit<T>(work: Promise<T>): Promise<T> {
    return new Promise<T>((ok, bad) => {
        const timer = setTimeout(() => bad(new Silent('IndexedDB did not answer')), LIMIT_MS);
        work.then(ok, bad).finally(() => clearTimeout(timer));
    });
}

async function run<T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    if (resting) throw new Silent('IndexedDB did not answer');
    try {
        return await withinLimit(once(mode, act));
    } catch {
        // The connection may be dead without having said so.
        const dead = opened;
        opened = null;
        void dead?.then(db => db.close(), () => { });
        try {
            return await withinLimit(once(mode, act));
        } catch (e) {
            if (e instanceof Silent && !resting) { resting = true; setTimeout(() => { resting = false; }, REST_MS); }
            throw e;
        }
    }
}

/** Null where there is no IndexedDB. */
export const browserDisk: AnswerDisk | null = typeof indexedDB === 'undefined' ? null : {
    all: () => run('readonly', s => s.getAll() as IDBRequest<WaitingAnswer[]>),
    put: async (answer) => { await run('readwrite', s => s.put(answer)); },
    remove: async (id) => { await run('readwrite', s => s.delete(id)); },
};
