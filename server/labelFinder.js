// server/labelFinder.js — the labels of a diagram, found on this machine.
//
// A picture's bytes go in; where each label stands and what it says come out,
// so the cover editor can offer a cover for each and the learner corrects them.
// Two small models that ship with the app do the seeing and the reading
// (server/labelModels/README.md); nothing is downloaded and nothing leaves the
// machine. They run in a worker (labelFinderWorker.js), so the server answers
// meanwhile, one picture at a time: each run takes the cores it gets.
//
// The worker is started on the first picture and let go when none has come for
// a while: loaded, the models hold a few hundred megabytes.

import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { sniffMediaType } from './fileKinds.js';
import { imageSize } from './imageHeader.js';
import { statusError } from './clientError.js';
import { coverName, MAX_COVERS, MIN_COVER_SIDE } from './pictureCovers.js';

/** Where the models are and how long things may take (the gate changes them). */
export const LABEL_FINDER = {
    models: fileURLToPath(new URL('./labelModels/', import.meta.url)),
    /** One picture, the first one's loading included. A usual one takes two seconds. */
    limitMs: 60_000,
    idleMs: 2 * 60_000,
};

const PICTURE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
/** A larger picture is not opened: its pixels alone would take 200 MB. */
const MAX_PIXELS = 50_000_000;

/** A refusal in words for the learner, whatever its status; `reason` says which, for a program. */
const refusal = (status, reason, key) => Object.assign(statusError(status, key), { reason, expose: true });
const notAPicture = () => refusal(400, 'unreadable', 'That file is not a picture the app can show.');
const stopped = () => Object.assign(new Error('Stopped'), { name: 'AbortError' });

function checkPicture(buf) {
    const type = Buffer.isBuffer(buf) ? sniffMediaType(buf) : null;
    if (!type || !PICTURE_MIMES.has(type.mime)) throw notAPicture();
    const { width, height } = imageSize(buf);
    if (!(width > 0 && height > 0)) throw notAPicture();
    if (width * height > MAX_PIXELS) throw refusal(413, 'too_large', 'This photo is too large to open.');
}

// ── The worker ──────────────────────────────────────────────────────────────

/** @type {{ thread: Worker, stop: Int32Array, models: string, answer: ((m: any) => void) | null } | null} */
let worker = null;
let idleTimer;

/** Are the models in memory? */
export const labelFinderLoaded = () => worker !== null;

/** Ends the worker, and with it whatever it is doing. */
export async function stopLabelFinder() {
    clearTimeout(idleTimer);
    const w = worker;
    worker = null;
    await w?.thread.terminate();
}

function running() {
    if (worker?.models === LABEL_FINDER.models) return worker;
    void stopLabelFinder();
    // The worker sees this change in the middle of a picture; a message would wait for its end.
    const stop = new Int32Array(new SharedArrayBuffer(4));
    const thread = new Worker(new URL('./labelFinderWorker.js', import.meta.url), { workerData: { models: LABEL_FINDER.models, stop } });
    const w = { thread, stop, models: LABEL_FINDER.models, answer: null };
    const ended = (why) => {
        if (worker === w) worker = null;
        w.answer?.({ failed: 'load', error: String(why?.stack || why) });
    };
    thread.on('message', (m) => w.answer?.(m));
    thread.on('error', ended);
    thread.on('exit', () => ended('the label finder stopped'));
    // Last: a message listener holds the process open again.
    thread.unref();
    worker = w;
    return w;
}

/** One picture through the worker: its lines already joined into labels. */
async function look(buf, signal) {
    clearTimeout(idleTimer);
    const w = running();
    Atomics.store(w.stop, 0, 0);
    const giveUp = () => Atomics.store(w.stop, 0, 1);
    signal?.addEventListener('abort', giveUp, { once: true });
    let timer;
    try {
        const m = await new Promise((resolve) => {
            timer = setTimeout(() => resolve({ failed: 'time' }), LABEL_FINDER.limitMs);
            w.answer = resolve;
            w.thread.postMessage(new Uint8Array(buf));
        });
        if (!m.failed) return m;
        // It is still on this picture, given up on or not: its answer would come as the next one's.
        if (m.failed === 'time') await stopLabelFinder();
        if (m.failed === 'stopped' || signal?.aborted) throw stopped();
        if (m.failed === 'picture') throw notAPicture();
        if (m.failed === 'time') throw refusal(504, 'too_slow', 'Finding the labels took too long. Cover them by hand.');
        if (m.failed === 'load') {
            console.error('[label finder] could not start:', m.error);
            throw refusal(503, 'unavailable', 'This copy of the app cannot find labels by itself. Cover them by hand.');
        }
        throw new Error(`label finder: ${m.error}`);
    } catch (err) {
        // Without its models, or failed inside the engine: the next picture gets a new worker.
        if (err.name !== 'AbortError' && err.reason !== 'unreadable') await stopLabelFinder();
        throw err;
    } finally {
        clearTimeout(timer);
        w.answer = null;
        signal?.removeEventListener('abort', giveUp);
        idleTimer = setTimeout(() => { void stopLabelFinder(); }, LABEL_FINDER.idleMs);
        idleTimer.unref();
    }
}

let queue = Promise.resolve();

/**
 * What was found in the last pictures, by their bytes, while the server runs:
 * cards from a picture are opened again and again to be edited, and reading a
 * photo takes seconds each time.
 */
const KEPT = 50;
/** @type {Map<string, { labels: any[], w: number, h: number }>} */
const kept = new Map();
/** Every picture is read anew (for the gate). */
export const forgetLabels = () => kept.clear();
const recall = (key) => {
    const found = kept.get(key);
    // Asked for again, it is the last to go.
    if (found) { kept.delete(key); kept.set(key, found); }
    return found;
};

/**
 * A name without the mark beside it: a map's star, dot or cross is read as a
 * sign, as a nought before the name, or as one Chinese character at the end of
 * a name in Latin letters. The sign of "°C" and "90°", and the star of a short
 * symbol ("A*"), are part of the name.
 */
export function withoutMarks(name) {
    if (/^°[CFK]$|^\p{L}{1,2}\*$/u.test(name.trim())) return name.trim();
    if (/\d\s?°$/.test(name.trim())) return name.trim().replace(/^(?:(?!°)[\p{So}•·*†\s])+/u, '');
    const signs = /^[\p{So}•·*†\s]+|[\p{So}•·*†\s]+$/gu;
    let out = name.replace(signs, '').replace(/^0 (?=\p{Lu})/u, '');
    if (/\p{Script=Latin}{2}/u.test(out)) out = out.replace(/^\p{Script=Han}\s*(?=\p{Script=Latin})|(?<=\p{Script=Latin})\s*\p{Script=Han}$/gu, '').replace(signs, '');
    return out || name;
}

/** A label's box as fractions of the picture, never thinner than a cover may be. */
function placeOf([x0, y0, x1, y1], w, h) {
    const side = (a, b, size) => {
        const middle = (a + b) / 2 / size;
        const half = Math.max((b - a) / 2 / size, MIN_COVER_SIDE);
        return [Math.max(0, middle - half), Math.min(1, middle + half)].map(v => Math.round(v * 10000) / 10000);
    };
    const [l, r] = side(x0, x1, w), [t, b] = side(y0, y1, h);
    return [l, t, r, b];
}

/**
 * The labels of a picture, in reading order. `name` is '' where the letters are
 * of a script the reader does not know; `sure: false` is a name to check.
 * Throws a sentence the learner can be told, with a `reason`: `unreadable`,
 * `too_large`, `too_slow`, or `unavailable` (this copy of the app has no
 * working models). Given up on through `signal`, it throws an AbortError.
 * @param {Buffer} buf a JPEG, PNG, WebP or GIF
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {Promise<{ labels: { at: [number, number, number, number], name: string, sure: boolean }[], w: number, h: number }>}
 */
export async function findLabels(buf, { signal } = {}) {
    checkPicture(buf);
    if (signal?.aborted) throw stopped();
    const key = `${LABEL_FINDER.models}\n${createHash('sha256').update(buf).digest('hex')}`;
    let found = recall(key);
    if (!found) {
        // The same picture may have been read while this one waited for its turn.
        const turn = queue.then(() => { if (signal?.aborted) throw stopped(); return recall(key) ?? look(buf, signal); });
        queue = turn.then(() => {}, () => {});
        found = await turn;
        kept.set(key, found);
        if (kept.size > KEPT) kept.delete(kept.keys().next().value);
    }
    const { labels, w, h } = found;
    return {
        labels: labels.slice(0, MAX_COVERS).map(({ box, name, sure }) => ({ at: placeOf(box, w, h), name: coverName(withoutMarks(name)), sure })),
        w, h,
    };
}
