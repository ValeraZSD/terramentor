// The pictures and sounds of the courses on this device, which follow their text
// (courses.ts). Each is kept under the address the app asks it by, in a cache of
// its own, so one that two courses share is here once; the service worker answers
// from it (src/sw-template.js). Its name is its content, so what is here is never
// fetched again: a download that was cut off goes on from where it was.
import { useSyncExternalStore } from 'react';
import { isFull, withRoom } from './disk';

/** The worker and the boot guard know it by this name. */
export const MEDIA = 'terramentor-media';
/** A course's files as its copy lists them (server/offlineCopy.js). */
export type FileList = readonly (readonly [hash: string, bytes: number])[];
/** What of them is here: `left` to come, `bytes` of those that are. `full`: there was no room for more. */
export interface FilesHere { left: number; bytes: number; full?: true }

const AT_ONCE = 4;
/** How long one file may take: this, and its size on a 20 KB a second link that all of them share, or a large one over a slow link never arrives. */
const FILE_MS = 60_000;
/** So many files it has refused, and it is not the files. */
const REFUSED = 10;
/** Room that stays for the answers given here. */
const HEADROOM = 50 * 1024 * 1024;
const addressOf = (hash: string) => `/api/media/${hash}`;

/** Ends with `signal`, or after `ms`. (`AbortSignal.any` is younger than some phones.) */
export function within(ms: number, signal?: AbortSignal): AbortSignal {
    const ends = new AbortController();
    for (const s of [AbortSignal.timeout(ms), signal]) {
        if (s?.aborted) ends.abort(s.reason);
        s?.addEventListener('abort', () => ends.abort(s.reason), { once: true });
    }
    return ends.signal;
}

/** A connection that the learner pays for by what comes over it. A browser that does not say has none. */
export function metered(): boolean {
    const { saveData, type } = (navigator as Navigator & { connection?: { saveData?: boolean; type?: string } }).connection ?? {};
    return !!saveData || type === 'cellular';
}

/** What the files may still take here. */
async function spare(): Promise<number> {
    try {
        const { quota, usage } = await navigator.storage.estimate();
        return quota === undefined || usage === undefined ? Infinity : quota - usage - HEADROOM;
    } catch { return Infinity; }
}

// ---- those that are here ----------------------------------------------------------

let here: ReadonlySet<string> = new Set();
const watchers = new Set<() => void>();
function take(next: ReadonlySet<string>): ReadonlySet<string> {
    if (next.size !== here.size || [...next].some(hash => !here.has(hash))) {
        here = next;
        for (const w of watchers) w();
    }
    return here;
}
const watch = (fn: () => void) => { watchers.add(fn); return () => { watchers.delete(fn); }; };

/** Those this page last saw here, by name. Another set whenever it changed. */
export const filesHere = (): ReadonlySet<string> => here;
export const useFilesHere = (): ReadonlySet<string> => useSyncExternalStore(watch, filesHere, filesHere);

/** See which are here now: another tab may have brought some. */
export async function lookForFiles(): Promise<ReadonlySet<string>> {
    if (typeof caches === 'undefined') return here;
    try {
        const kept = await caches.has(MEDIA) ? await (await caches.open(MEDIA)).keys() : [];
        return take(new Set(kept.map(req => req.url.slice(req.url.lastIndexOf('/') + 1))));
    } catch { return here; } // A browser whose cache fails: as last seen.
}

/** Let go of those not in `keep`, among those in `of`; with none to keep, of all. */
export async function dropFiles(keep?: ReadonlySet<string>, of: ReadonlySet<string> = here): Promise<void> {
    if (typeof caches === 'undefined') return;
    if (!keep?.size) {
        await caches.delete(MEDIA);
        take(new Set());
        return;
    }
    const gone = [...of].filter(hash => !keep.has(hash));
    if (!gone.length) return;
    const cache = await caches.open(MEDIA);
    for (const hash of gone) await cache.delete(addressOf(hash), { ignoreVary: true });
    await lookForFiles();
}

/** How much of `list` is here. */
export function countFiles(list: FileList, has: ReadonlySet<string> = here): FilesHere {
    let left = 0, bytes = 0;
    for (const [hash, size] of list) if (has.has(hash)) bytes += size; else left++;
    return { left, bytes };
}

/**
 * Fetch those of `list` that are not here, a few at a time, until all of them are,
 * the computer stops answering, there is no room, or nothing is `wanted` any
 * more. Rejects only when `signal` ends it. What came stays. One the computer
 * fails to send does not hold up the rest; `gone` names those it does not have
 * either, which are not waited for.
 */
export async function fetchFiles(list: FileList, { signal, wanted, onBytes }: { signal?: AbortSignal; wanted: () => boolean; onBytes?: (bytes: number) => void }): Promise<{ full: boolean; gone: ReadonlySet<string> }> {
    const cache = await caches.open(MEDIA);
    const got = new Set(await lookForFiles());
    let { bytes } = countFiles(list, got);
    const missing = list.filter(([hash]) => !got.has(hash));
    const gone = new Set<string>();
    /** Those there was no room for. */
    const short: (readonly [string, number])[] = [];
    let next = 0, full = false, returned = false, refused = 0, room = await spare();
    const ended = new AbortController();
    const stop = () => ended.abort(signal?.reason);
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    onBytes?.(bytes);
    const giveBack = (size: number) => { room += size; returned = true; };
    async function worker() {
        while (next < missing.length && !ended.signal.aborted && wanted()) {
            const [hash, size] = missing[next++];
            if (size > room) { short.push([hash, size]); continue; }
            room -= size;
            try {
                // Not into the browser's own cache too: a course taken off would stay there.
                const res = await fetch(addressOf(hash), { cache: 'no-store', signal: within(FILE_MS + size * AT_ONCE / 20, ended.signal) });
                if (res.status === 404) { gone.add(hash); giveBack(size); continue; }
                if (!res.ok && res.status !== 401 && res.status !== 403 && ++refused < REFUSED) { giveBack(size); continue; }
                if (!res.ok || res.redirected || /^text\/html/i.test(res.headers.get('content-type') ?? '')) throw new Error(`${hash} did not come`);
                await withRoom(() => cache.put(addressOf(hash), res.clone()));
                got.add(hash);
                bytes += size;
                onBytes?.(bytes);
            } catch (e) {
                if (isFull(e)) full = true;
                else if (!ended.signal.aborted) console.error('[courses] not all their pictures and sounds came:', e);
                ended.abort();
            }
        }
    }
    try {
        // One there was no room for may have it once another did not come after all.
        do {
            missing.push(...short.splice(0));
            returned = false;
            await Promise.all(Array.from({ length: AT_ONCE }, worker));
        } while (short.length && returned && !ended.signal.aborted);
    } finally {
        signal?.removeEventListener('abort', stop);
        take(got);
    }
    signal?.throwIfAborted();
    return { full: full || short.length > 0, gone };
}
