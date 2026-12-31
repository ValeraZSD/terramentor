// The app on the Home Screen keeps every course being studied by itself: a
// phone that loses the connection has them all, with nothing pressed for it. A
// browser tab does not: on an iPhone its downloads are cleared after a week,
// and are not the app's.
//
// What was said about it on this device stays on it, not in the library: a
// phone and a tablet differ in room. It is read anew each time, for another
// window may have changed it.
import { useSyncExternalStore } from 'react';
import type { Project } from '../types';
import { isHomeScreenApp } from '../utils/homeScreen';
import { onServerReachChange, serverDown } from '../utils/serverReach';
import { isWrittenInPhases } from '../utils/tree';
import { filledSize, heldCourses, listKnown, onCoursesChange, signedIn, type NotKept } from './courses';
import { canDownload, downloadOf, isQuiet, startDownload, stopDownload } from './downloads';

const RECORD = 'terramentor.keepAll';
interface Said {
    off?: true;
    /** Courses (uuid) removed or stopped by hand. */
    not?: string[];
    /** When one found no room, by this device's clock. */
    full?: number;
}
/** The page that was just opened has the connection to itself for this long. */
const AFTER_OPENING_MS = 5_000;
/** One that did not come is asked for again after this, or once the computer is back. */
const AGAIN_MS = 10 * 60_000;
/** A full device is left alone for this long: each try costs what the course weighs. */
const FULL_MS = 24 * 3_600_000;
/** What stays free for the answers given here. A course is about 1 MB, and its size is known only once it has come: with this much left, one of any usual size leaves room for them. */
const HEADROOM = 50 * 1024 * 1024;

/** What this page said last and had no room to write down. */
let unwritten: Said | null = null;
function said(): Said {
    try {
        const read: unknown = unwritten ?? JSON.parse(window.localStorage.getItem(RECORD) ?? '{}');
        return read && typeof read === 'object' ? read : {};
    } catch { return {}; }
}
function say(next: Said): void {
    try {
        window.localStorage.setItem(RECORD, JSON.stringify(next));
        unwritten = null;
    } catch { unwritten = next; }
    changed();
}

const connection = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { connection?: EventTarget & { saveData?: boolean } }).connection;

/** On, and none comes: no room, a build that cannot keep or read them, or its owner saves data (`data`). */
export type Automatic = 'on' | 'off' | NotKept | 'data';
/** What this build cannot do. The next one may. */
let cannot: Exclude<NotKept, 'room'> | null = null;
/** Null: this page keeps only what it is asked to. */
export function automatic(): Automatic | null {
    if (!canDownload() || !isHomeScreenApp()) return null;
    const { off, full = 0 } = said();
    return off ? 'off' : cannot ?? (Math.abs(Date.now() - full) < FULL_MS ? 'room' : connection?.saveData ? 'data' : 'on');
}
const watchers = new Set<() => void>();
const watch = (fn: () => void) => { watchers.add(fn); return () => { watchers.delete(fn); }; };
/** The same, live. */
export const useAutomatic = (): Automatic | null => useSyncExternalStore(watch, automatic, automatic);

// ---- what was said by hand ----------------------------------------------------------

/** On: every course being studied, those that were left out as well. Off: what is here stays, and is kept up to date. */
export function setAutomatic(on: boolean): void {
    missed.clear();
    cannot = null;
    say(on ? {} : { ...said(), off: true });
}
/** Removed or stopped by hand: it does not come back by itself. */
export function leaveOut(id: number): void {
    const { full: _, not = [], ...rest } = said(), uuid = uuidOf(id);
    say({ ...rest, not: uuid && !not.includes(uuid) ? [...not, uuid] : not });
}
/** Asked for by hand, or that was taken back. */
export function letIn(id: number): void {
    const { full: _, not = [], ...rest } = said(), uuid = uuidOf(id);
    say({ ...rest, not: not.filter(u => u !== uuid) });
}
/** Somebody has made room. */
export function tryAgain(): void {
    missed.clear();
    const { full: _, ...rest } = said();
    say(rest);
}

// ---- keeping them -------------------------------------------------------------------

type Listed = Pick<Project, 'id' | 'uuid' | 'status' | 'ai_generating' | 'creation_state' | 'creation_finished' | 'topic_count' | 'last_done_at'>;
const NOT_SAID: readonly Listed[] = [];
let listed = NOT_SAID;
/** Has the computer said on this page which courses there are? Until then the page knows those that are here, and the others by name. */
export const coursesKnown = (): boolean => listed !== NOT_SAID;
const uuidOf = (id: number) => heldCourses().find(c => c.id === id)?.uuid ?? listed.find(p => p.id === id)?.uuid;

/** The list of courses came from the computer. */
export function coursesListed(all: readonly Listed[]): void {
    // The one a topic was finished in last is the one most likely to be opened next.
    listed = [...all].sort((a, b) => (b.last_done_at ?? '').localeCompare(a.last_done_at ?? ''));
    look();
}

/** Courses (uuid) that were asked for on this page, and until when that will do. */
const missed = new Map<string, number>();
/** The course this page is bringing by itself, unless somebody has asked for it meanwhile (`isQuiet`). */
let bringing: Listed | null = null;

/** One to have on every device: being studied, and made. */
export const isStudied = (c: { status?: string } & Partial<Pick<Project, 'creation_state' | 'creation_finished' | 'topic_count' | 'ai_generating'>>): boolean =>
    (c.status ?? 'active') === 'active' && !c.creation_state && !stoppedEmpty(c);
/** Written in phases, and stopped before its first topic: a course that could not be made (its card says so, ProjectCard). */
const stoppedEmpty = (c: Parameters<typeof isStudied>[0]): boolean => isWrittenInPhases(c) && !c.topic_count && !c.ai_generating;
/** One that would be on this device if there were room: not taken off it by hand, and written. */
export const isWanted = (c: Pick<Project, 'uuid' | 'status' | 'ai_generating' | 'creation_state' | 'creation_finished' | 'topic_count'>): boolean => isStudied(c) && !c.ai_generating && !said().not?.includes(c.uuid ?? '');
/** Those that come by themselves as things are, in their turn. */
function toCome(): Listed[] {
    if (automatic() !== 'on' || !signedIn() || serverDown()) return [];
    // Read at every change, and there may be a hundred of them.
    const { not = [] } = said(), here = new Set(heldCourses().map(c => c.uuid));
    return listed.filter(c => c.uuid && isStudied(c) && !c.ai_generating && !here.has(c.uuid) && !not.includes(c.uuid!) && !downloadOf(c.id) && !((missed.get(c.uuid!) ?? 0) > Date.now()));
}
const next = (): Listed | undefined => toCome()[0];
const idsToCome = () => toCome().map(c => c.id).join();
/** The same, live. For a screen that follows the downloads too (`useHeld`, `useUnderway`, `useServerDown`): it is read anew with those. */
export function useToCome(): number[] {
    const all = useSyncExternalStore(watch, idsToCome, idsToCome);
    return all ? all.split(',').map(Number) : [];
}

/** Is there room for one that nobody asked for? A browser that does not say finds out by writing. */
async function roomLeft(): Promise<boolean> {
    try {
        const { quota, usage } = await navigator.storage.estimate();
        return quota === undefined || usage === undefined || quota - usage >= HEADROOM
            // It goes as soon as an answer or a course has no room.
            || quota - usage + await filledSize() >= HEADROOM;
    } catch { return true; }
}

async function keep(): Promise<void> {
    await new Promise<void>(ok => setTimeout(ok, AFTER_OPENING_MS - performance.now()));
    await listKnown();
    while (next()) {
        const room = await roomLeft();
        const course = next(); // As it is after that wait.
        if (!course) return;
        missed.set(course.uuid!, Date.now() + AGAIN_MS);
        bringing = course;
        const end = room ? await startDownload(course.id, { quiet: true }) : { why: 'room' as const };
        bringing = null;
        if (!end || 'course' in end || end.why === 'lost') continue;
        if (end.why === 'room') {
            // It waits for room, and not for ten minutes as well.
            missed.delete(course.uuid!);
            say({ ...said(), full: Date.now() });
        } else {
            cannot = end.why;
            changed();
        }
    }
}

let keeping = false;
/** Is there one to bring? One window at a time does it. */
function look(): void {
    if (keeping || !next()) return;
    keeping = true;
    void (navigator.locks ? navigator.locks.request('terramentor-keeping', { ifAvailable: true }, mine => (mine ? keep() : undefined)) : keep())
        .catch((e) => { console.error('[courses] they could not be kept by themselves:', e); })
        .finally(() => { keeping = false; });
}

/** Something was said, here or in another window, that may be about the course on its way. Signed out, none comes. */
function changed(): void {
    if (bringing && isQuiet(bringing.id) && (!signedIn() || automatic() !== 'on' || said().not?.includes(bringing.uuid!))) {
        missed.delete(bringing.uuid!);
        stopDownload(bringing.id);
    }
    for (const w of watchers) w();
    look();
}

if (typeof window !== 'undefined') {
    onCoursesChange(changed);
    onServerReachChange(() => { missed.clear(); look(); });
    window.addEventListener('storage', (e) => { if (e.key === RECORD || e.key === null) { unwritten = null; missed.clear(); changed(); } });
    connection?.addEventListener('change', changed);
    setInterval(look, 60_000);
}
