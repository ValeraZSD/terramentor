// A database of this device: IndexedDB, with what a page needs around it.
//
// A page loses its connection to IndexedDB in ordinary use (iOS closes it
// behind a page left in the background; a cleared site takes it), and an open
// can hang without a word. So every call has a time limit, and one that fails
// opens the database again and is made once more. Whatever a caller asks may
// therefore run twice: it names its rows by their key. A database that stayed
// silent twice is left alone for a while, or every answer would wait for it.

/** How long a silent database is left alone. */
export const REST_MS = 60_000;
class Silent extends Error { }

export const isFull = (e: unknown) => (e as { name?: string } | null)?.name === 'QuotaExceededError';
let makeRoom: (() => Promise<void>) | null = null;
/** What gives way on a full device: something kept only to be quicker. */
export const setMakeRoom = (clear: () => Promise<void>): void => { makeRoom = clear; };
/** What goes in the same write makes no room for it, so where there is none that goes first, and the write is made once more. */
export const withRoom = <T>(write: () => Promise<T>): Promise<T> => write().catch(async (e) => { if (!makeRoom || !isFull(e)) throw e; await makeRoom(); return write(); });

/** Runs `act` in one transaction over `stores` and resolves with what it returned once that is on the disk. */
export type Disk = <T>(mode: IDBTransactionMode, stores: string[], act: (store: (name: string) => IDBObjectStore) => IDBRequest<T>) => Promise<T>;

/**
 * The database `name` with these stores (`{ store: its key }`), at version 1
 * for good: something else to keep goes into another database, so no upgrade
 * can ever touch what is in this one. Null where there is no IndexedDB.
 */
export function diskOf(name: string, stores: Record<string, string>, limitMs: number): Disk | null {
    if (typeof indexedDB === 'undefined') return null;
    let opened: Promise<IDBDatabase> | null = null;
    let resting = false;

    function open(): Promise<IDBDatabase> {
        if (opened) return opened;
        const mine: Promise<IDBDatabase> = new Promise<IDBDatabase>((ok, bad) => {
            const asked = indexedDB.open(name, 1);
            asked.onupgradeneeded = () => { for (const [store, keyPath] of Object.entries(stores)) asked.result.createObjectStore(store, { keyPath }); };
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

    const once: Disk = async (mode, names, act) => {
        const db = await open();
        return new Promise((ok, bad) => {
            // Strict: `complete` comes when it is on the disk, not when the
            // system has promised to write it.
            const tx = db.transaction(names, mode, { durability: 'strict' });
            const asked = act((store) => tx.objectStore(store));
            tx.oncomplete = () => ok(asked.result);
            tx.onabort = tx.onerror = () => bad(tx.error ?? asked.error ?? new Error('IndexedDB gave the write up'));
        });
    };

    const withinLimit = <T>(work: Promise<T>): Promise<T> => new Promise<T>((ok, bad) => {
        const timer = setTimeout(() => bad(new Silent('IndexedDB did not answer')), limitMs);
        work.then(ok, bad).finally(() => clearTimeout(timer));
    });

    return async (mode, names, act) => {
        if (resting) throw new Silent('IndexedDB did not answer');
        try {
            return await withinLimit(once(mode, names, act));
        } catch {
            // The connection may be dead without having said so.
            const dead = opened;
            opened = null;
            void dead?.then(db => db.close(), () => { });
            try {
                return await withinLimit(once(mode, names, act));
            } catch (e) {
                if (e instanceof Silent && !resting) { resting = true; setTimeout(() => { resting = false; }, REST_MS); }
                throw e;
            }
        }
    };
}
