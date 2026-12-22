// server/storageRoom.js — every file the learner adds passes here on its way
// into a store, so a deployment that gives each library a share of a disk can
// refuse one that does not fit (extension.js `fileRefusal`). With no such hook
// nothing is asked and every file is kept.
//
// It is asked before a byte is written. A file the store already holds is not
// asked about: keeping it again takes no room. What is never asked about: an
// answer photographed on paper (paper.js) and everything the database holds
// (notes, cards, answers, progress), so a full library can still be studied.
// tools/storage-room-gates.mjs holds every store write to this file.
import vaultStorage, { mediaStorage, sha256 } from './vaultStorage.js';
import { extension } from './extension.js';
import { KeyedError, errorBody } from './clientError.js';

const STORES = { vault: vaultStorage, media: mediaStorage };

/** A file refused for room. The words are the deployment's own (`fileRefusal`). */
export class NoRoomError extends KeyedError {
    /** @param {{ error?: string, messageKey?: string, params?: Record<string, unknown> }} refusal */
    constructor({ error, messageKey, params }) {
        super(messageKey ?? String(error), params);
        this.name = 'NoRoomError';
        this.status = 413;
        this.expose = true;
        this.reason = 'no_room';
    }
}

/** A hook that answered with nothing usable, or threw: no file goes in, and none is at fault. */
export class RoomHookError extends Error {
    constructor(message, options) {
        super(message, options);
        this.name = 'RoomHookError';
    }
}

/** The answer to a request whose file did not fit: 413, with `reason: 'no_room'`. */
export const noRoomBody = (err) => ({ ...errorBody(err, 413), reason: 'no_room' });

/**
 * Throw a NoRoomError when a file of `size` bytes may not be written, a
 * RoomHookError when the hook gives no usable answer.
 * @param {{ store: string, hash: string, size: number }} file
 */
export function askForRoom(file) {
    const ask = extension().fileRefusal;
    if (!ask) return;
    let refusal;
    try { refusal = ask(file); } catch (cause) { throw new RoomHookError('fileRefusal threw', { cause }); }
    if (refusal == null) return;
    // A promise, `true` or a bare string would otherwise let the file in, or
    // refuse it with no words for the learner.
    if (typeof refusal !== 'object' || typeof refusal.error !== 'string' || !refusal.error) {
        throw new RoomHookError('fileRefusal must return a keyed refusal or null');
    }
    throw new NoRoomError(refusal);
}

/**
 * Keep a file in a store. `text` is what was read out of it when that is kept
 * beside it: its bytes count too. `fresh`: this call wrote the file, so a
 * caller that fails later takes back only what it added.
 * @param {'vault' | 'media'} store
 * @param {Buffer} buffer
 * @param {{ text?: string }} [opts]
 * @returns {{ hash: string, size: number, fresh: boolean }}
 */
export function keepFile(store, buffer, { text = '' } = {}) {
    const files = STORES[store];
    const hash = sha256(buffer);
    if (files.exists(hash)) return { hash, size: buffer.length, fresh: false };
    askForRoom({ store, hash, size: buffer.length + Buffer.byteLength(text) });
    return { ...files.put(buffer), fresh: true };
}

let importing = Promise.resolve();
/**
 * One import at a time: a course file, an update from one, a deck's media. An
 * import writes its files before its rows, and one that fails takes back the
 * files it wrote; a second one under way at that moment may have found the
 * same file there and be about to name it.
 * @template T
 * @param {() => Promise<T>} work
 * @returns {Promise<T>}
 */
export function importsInTurn(work) {
    const run = importing.then(work, work);
    importing = run.catch(() => { });
    return run;
}
