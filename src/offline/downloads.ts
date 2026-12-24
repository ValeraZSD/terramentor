// The downloads started on this page: how far each is, or what stood in its
// way. The course itself is `courses.ts`'s; this is what a card shows meanwhile.
//
// A course is on the list of those kept here a moment before its download has
// ended (it is asked about once more), so a card looks here first.
import { useCallback, useSyncExternalStore } from 'react';
import { holdReload } from '../utils/freshness';
import { isThisComputer } from '../utils/thisComputer';
import { canKeep, coursesOpen, downloadCourse, heldCourses, NotKeptError, onCoursesChange, TakenOff, type HeldCourse, type NotKept } from './courses';

export type Download =
    /** Behind another one of this page. `quiet`: nobody asked for it. */
    | { is: 'waiting'; quiet?: true }
    | { is: 'running'; quiet?: true; percent: number }
    /** `lost`: the computer gave no copy, or it did not arrive. */
    | { is: 'failed'; why: NotKept | 'lost' };

const now = new Map<number, Download>();
const running = new Map<number, AbortController>();
const watchers = new Map<number, Set<() => void>>();
/** Those who list whichever there are, and what they read of it: a text, the same while nothing changed. */
const listing = new Set<() => void>();
const onListing = (fn: () => void) => { listing.add(fn); return () => { listing.delete(fn); }; };
let ids = '';
const readIds = () => ids;
/** The percent of a copy that has arrived and is being written down. The hundredth is said by the word that it is here. */
const ARRIVED = 99;
/** With those that were stopped and have not noticed yet: they still have their turn. */
let atWork = 0;

function say(id: number, download: Download | undefined): void {
    if (download) now.set(id, download); else now.delete(id);
    for (const w of watchers.get(id) ?? []) w();
    const all = [...now.keys()].join();
    if (all === ids) return;
    ids = all;
    for (const w of listing) w();
}

/** Can a course be taken along from here? The computer the app runs on has them all. */
export const canDownload = (): boolean => canKeep() && !isThisComputer(window.location.hostname);

export const downloadOf = (id: number): Download | undefined => now.get(id);

/** Follow a course's download. A failure is forgotten once nobody does. */
export function watchDownload(id: number, fn: () => void): () => void {
    const mine = watchers.get(id) ?? new Set();
    watchers.set(id, mine.add(fn));
    return () => {
        mine.delete(fn);
        // A card drawn again lets go and takes hold in one breath.
        setTimeout(() => { if (!mine.size && now.get(id)?.is === 'failed') say(id, undefined); });
    };
}
/** Does a screen show how this download goes? */
export const isWatched = (id: number): boolean => !!watchers.get(id)?.size;

/**
 * Its course, or what stood in the way. Null: it was stopped, was taken off in another tab meanwhile, or runs already.
 * `quiet`: nobody asked for it, so no card says that it did not arrive.
 */
export async function startDownload(id: number, { quiet = false } = {}): Promise<{ course: HeldCourse } | { why: NotKept | 'lost' } | null> {
    if (running.has(id)) return null;
    const by = new AbortController();
    running.set(id, by);
    const mine = () => running.get(id) === by;
    const whose = quiet ? { quiet } : {};
    say(id, atWork ? { is: 'waiting', ...whose } : { is: 'running', ...whose, percent: 0 });
    atWork++;
    // It is this page's: the app does not reload itself meanwhile. One that nobody waits for begins again on the new page.
    const release = quiet ? null : holdReload('a course on its way to this device');
    try {
        const course = await downloadCourse(id, {
            signal: by.signal,
            onShare: (share) => {
                const percent = Math.min(ARRIVED, Math.floor(share * 100)), last = now.get(id);
                if (mine() && !(last?.is === 'running' && last.percent === percent)) say(id, { is: 'running', ...whose, percent });
            },
        });
        if (!mine()) return null;
        running.delete(id);
        return { course };
    } catch (e) {
        if (!mine()) return null;
        running.delete(id);
        if (e instanceof TakenOff) return null;
        const why = e instanceof NotKeptError ? e.reason : 'lost';
        if (why === 'lost') console.error('[courses] a download failed:', e);
        if (isWatched(id) && !quiet) say(id, { is: 'failed', why });
        return { why };
    } finally {
        // Over, unless it was stopped and is asked for again already.
        if (!running.has(id) && now.get(id)?.is !== 'failed') say(id, undefined);
        atWork--;
        release?.();
    }
}

/** At once for whoever looks, whatever it is still busy with. Once all of it has arrived it is on its way for the moment it takes to go again: nobody is to read that it is here. */
export function stopDownload(id: number): void {
    const by = running.get(id);
    if (!by) return;
    running.delete(id);
    by.abort();
    const last = now.get(id);
    const arrived = heldCourses().some(c => c.id === id) || (last?.is === 'running' && last.percent === ARRIVED);
    if (!arrived) say(id, undefined);
}

export function useDownload(id: number): Download | undefined {
    const read = () => downloadOf(id);
    return useSyncExternalStore(useCallback(fn => watchDownload(id, fn), [id]), read, read);
}
/** The courses with something to say of their download, live: whoever lists them watches each (`useDownload`). */
export function useUnderway(): number[] {
    const all = useSyncExternalStore(onListing, readIds, readIds);
    return all ? all.split(',').map(Number) : [];
}
/** The courses on this device, live. */
export const useHeld = (): readonly HeldCourse[] => useSyncExternalStore(onCoursesChange, heldCourses, heldCourses);
/** Can those be opened here now? Live. */
export const useCoursesOpen = (): boolean => useSyncExternalStore(onCoursesChange, coursesOpen, coursesOpen);
