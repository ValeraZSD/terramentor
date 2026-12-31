// The courses this device keeps, so that they open when the computer cannot be
// reached: the server's copy of each as it came (server/offlineCopy.js), and
// what has been answered here since. The engine (engineClient.ts) opens them.
//
// Which courses is a short list beside their texts, in IndexedDB and written
// with them. A course is on it only once it can be opened: the app, the engine's
// files and its text are on the device. Its pictures and sounds follow
// (media.ts). A page asks for the list before it can wait for
// anything, so localStorage mirrors it. Chromium writes that up to a minute
// late, and a browser killed before then starts with an older mirror, or none:
// each page holds it against the disk once (`listKnown`).
//
// THE JOURNAL. The computer forgets nothing it was told, but the copy here was
// made before. So an answer the computer has taken stays in the journal until
// a copy asked for afterwards has arrived, for every course held at the time:
// opened in between, a course shows it as answered. Kept too long it does no
// harm, for the engine counts an answer once by its id, as the server does.
import { api, setSignedOutHandler } from '../api';
import { phoneApp } from '../phoneApp';
import { engineFiles, keepApp } from '../sw-register';
import { onServerReachChange, serverDown } from '../utils/serverReach';
import { sendWaiting, setJournal } from './answerSender';
import { answersRead, type WaitingAnswer } from './answerStore';
import { diskOf, isFull, setMakeRoom, withRoom } from './disk';
import { countFiles, dropFiles, fetchFiles, lookForFiles, MEDIA, metered, within, type FileList, type FilesHere } from './media';

export interface HeldCourse {
    uuid: string;
    /** Its number on the computer, which the app's addresses use. */
    id: number;
    name: string;
    /** The server's name for this state of the course (`ETag`). */
    tag: string;
    /** When the computer was last asked, and said that this is still it, by this device's clock. */
    at: number;
    /** Its text, in bytes. */
    size: number;
    /** What the learner has with it (`holds` in server/offlineCopy.js). */
    holds?: { topics: number; lessons: number; files: boolean };
    /** Its pictures and sounds, as far as they are here. None said: it has not been asked about since there were any to say. */
    files?: FilesHere;
}

/** A course of the library as the list of courses shows one that is not here. */
export interface KnownCourse { id: number; name: string; color: string; icon: string; status?: string }

/** Why a course could not be kept: no way to on this browser, no room, or a copy only a newer build can read. */
export type NotKept = 'unsupported' | 'room' | 'newer';
export class NotKeptError extends Error {
    constructor(readonly reason: NotKept) { super(`The course was not kept on this device: ${reason}`); }
}
/** Are some of its pictures or sounds not on this device? */
export const lacksFiles = (c: HeldCourse): boolean => (c.files ? c.files.left > 0 : !!c.holds?.files);
/** While the computer was asked about it, this course was taken off the device. */
export class TakenOff extends Error { }

const LIST = 'terramentor.courses';
/** Every course there is by name (`KnownCourse`), for as long as one is kept here. */
const NAMES = 'terramentor.courseNames';
const SHUT = 'terramentor.coursesClosed';
/** Changed with every write to the journal, so that another tab knows to read it again. */
const STAMP = 'terramentor.courseJournal';
/** A filled database has been kept here (`FILLED_ROW`). */
const FILLED = 'terramentor.courseEngine';
/** The service worker knows it by this name (src/sw-template.js), as do the two places that clear caches. */
export const FILES = 'terramentor-offline';
/** The newest kind of copy this build opens (server/offlineCopy.js). */
const COPY_VERSION = 1;
const LOOK_AGAIN_MS = 10 * 60_000;
const LIST_MS = 2_000;

interface Entry { id: string; answer: WaitingAnswer; /** Courses (uuid) whose copy here is from before it. */ lacking: string[] }
interface Copy { uuid: string; text: string }
type Stores = (name: string) => IDBObjectStore;

const disk = diskOf('terramentor-courses', { copies: 'uuid', courses: 'uuid', state: 'name', journal: 'id' }, 20_000);
const SHUT_ROW = 'shut', NAMES_ROW = 'names';
/** Beside them, the files each course shows (`files` of its copy). */
const FILES_ROW = 'files:';
interface Listed { name: string; list: FileList }
/**
 * The engine's database as the copies have filled it, for the next start to open
 * (src/offline/engine/engine.js). It goes in the same write as any copy that
 * changes or goes. Beside it stands `of` which engine and copies it is
 * (`madeOf`), also where there was no room for it.
 */
const FILLED_ROW = 'filled', FILLED_FROM = 'filledFrom';
export interface Filled { bytes: Uint8Array; about: string }
interface FilledFrom { name: string; of: string; /** In bytes. */ size?: number }
/** By the copies' own names: a window with an older build of the app changes them and knows nothing of this. */
const madeOf = (engine: string, courses: readonly HeldCourse[]) => [engine, ...courses.map(c => `${c.uuid} ${c.tag}`).sort()].join('\n');

/** This page is the kept copy of the app, opened because the computer did not answer (src/sw-template.js). */
export const fromCopy = typeof document !== 'undefined' && !!document.querySelector('meta[name="from-copy"]');

// ---- the list -------------------------------------------------------------------

let listText: string | null = null;
let list: readonly HeldCourse[] = [];

/** The courses on this device. The same array for as long as nothing changed. */
export function heldCourses(): readonly HeldCourse[] {
    try {
        const now = window.localStorage.getItem(LIST);
        if (now !== listText) {
            listText = now;
            const read: unknown = JSON.parse(now ?? '[]');
            list = Array.isArray(read) ? read.filter((c): c is HeldCourse => typeof c?.uuid === 'string' && Number.isInteger(c.id) && typeof c.tag === 'string') : [];
        }
    } catch { /* what this page was told last */ }
    return list;
}

const watchers = new Set<() => void>();
/** Told when the courses on this device may have changed, or whether it is signed in, in this tab or in another. */
export function onCoursesChange(fn: () => void): () => void {
    watchers.add(fn);
    return () => { watchers.delete(fn); };
}

const written = () => { try { return window.localStorage.getItem(LIST); } catch { return null; } };
/** It holds until localStorage says another. */
function take(next: readonly HeldCourse[]): void {
    listText = written();
    list = next;
    mirrorNames();
    for (const w of watchers) w();
}
/** Read the list, to the other tabs: localStorage has no room for it, and so no word of it for them. */
const tabs = typeof window !== 'undefined' && 'BroadcastChannel' in window ? new BroadcastChannel('terramentor-courses') : null;

/** The list as the disk has it, for every tab to see. A page with no room to write it down still knows it. */
function mirror(next: readonly HeldCourse[]): void {
    const before = written();
    try {
        if (next.length) window.localStorage.setItem(LIST, JSON.stringify(next));
        else window.localStorage.removeItem(LIST);
    } catch { /* the next page asks the disk */ }
    take(next);
    if (listText === before) tabs?.postMessage('');
}

/** The library as the computer last told this page, and when: another tab may have heard of it since. */
interface Library { at: number; all: readonly KnownCourse[] }
let library: Library | null = null;
let namesText: string | null = null;
let names: readonly KnownCourse[] = [];
function mirrorNames(): void {
    try {
        if (!list.length) window.localStorage.removeItem(NAMES);
        else if (library && !(JSON.parse(window.localStorage.getItem(NAMES) ?? '{}').at >= library.at)) window.localStorage.setItem(NAMES, JSON.stringify(library));
    } catch { /* the disk has them */ }
}

/** The list of courses came from the computer: without it, those that are not here are still named. */
export function noteLibrary(all: readonly KnownCourse[]): void {
    library = { at: Date.now(), all: all.map(({ id, name, color, icon, status }) => ({ id, name, color, icon, status })) };
    if (!heldCourses().length || JSON.stringify(library.all) === JSON.stringify(libraryNames())) return;
    mirrorNames();
    void disk?.('readwrite', ['courses', 'state'], coursesNamed).catch((e) => { console.error('[courses] the names of the others could not be written down:', e); });
}

/** Every course there is by name, while one is kept here. The same array for as long as nothing changed. */
export function libraryNames(): readonly KnownCourse[] {
    try {
        const now = window.localStorage.getItem(NAMES);
        if (now !== namesText) {
            namesText = now;
            const read: unknown = JSON.parse(now ?? '{}').all;
            names = Array.isArray(read) ? read.filter((c): c is KnownCourse => Number.isInteger(c?.id) && typeof c.name === 'string') : [];
        }
    } catch { /* what this page was told last */ }
    return names;
}

/**
 * Open, or shut, for this device is signed out. `gone`: it was signed out here,
 * and the courses are to leave it, which a page closed too soon leaves to the
 * next one. Kept in both places too, under a number that grows, so that the
 * later word counts.
 */
interface Word { n: number; is: 'open' | 'shut' | 'gone' }
function word(): Word {
    try {
        const [n, is] = (window.localStorage.getItem(SHUT) ?? '').split(' ');
        return { n: Number(n) || 0, is: is === 'shut' || is === 'gone' ? is : 'open' };
    } catch { return { n: 0, is: 'shut' }; }
}
function say(is: Word['is'], n = word().n + 1): void {
    try { window.localStorage.setItem(SHUT, `${n} ${is}`); } catch { /* the disk has it */ }
    for (const w of watchers) w();
}
const writeWord = (s: Stores) => s('state').put({ name: SHUT_ROW, ...word() });
/** The courses that are kept, and in the same write the names of all: they stay for as long as a course does. */
function coursesNamed(s: Stores): IDBRequest<HeldCourse[]> {
    const there: IDBRequest<Library | undefined> = s('state').get(NAMES_ROW);
    const held: IDBRequest<HeldCourse[]> = s('courses').getAll();
    held.onsuccess = () => {
        if (!held.result.length) s('state').delete(NAMES_ROW);
        else if (library && !(there.result && there.result.at >= library.at)) s('state').put({ name: NAMES_ROW, ...library });
    };
    return held;
}

/**
 * One tab at a time writes what is kept, and its mirror with it. Held for the
 * write alone: a course can be taken off while another is on its way, which may
 * be long about its turn (`alone`). Nothing in here asks for that turn.
 */
const writing = <T>(work: () => Promise<T>): Promise<T> =>
    (navigator.locks ? navigator.locks.request('terramentor-courses-write', work) as Promise<T> : work());

const unfill = (s: Stores) => { s('state').delete(FILLED_ROW); return s('state').delete(FILLED_FROM); };
/** The copies, to change one of them. */
const copiesOf = (s: Stores) => { unfill(s); return s('copies'); };
/** The next start fills its database anew. */
export const dropFilled = async (): Promise<void> => { await disk?.('readwrite', ['state'], unfill); };
// A course, an answer and the engine's own files come before a quick start.
setMakeRoom(dropFilled);
/** The room it would make. */
export const filledSize = async (): Promise<number> => (await disk?.('readonly', ['state'], s => s('state').get(FILLED_FROM) as IDBRequest<FilledFrom | undefined>))?.size ?? 0;
/** A window with an older build of the app takes the courses off, and leaves it. */
export async function dropLeftFilled(): Promise<void> {
    try { if (heldCourses().length || !window.localStorage.getItem(FILLED)) return; } catch { return; }
    await dropFilled();
    window.localStorage.removeItem(FILLED);
}

/** Change what is kept: texts and list in one write, all of it or nothing. With `kept`, only while that course still is: false when it is not. */
const change = (act: (s: Stores) => void, kept?: string): Promise<boolean> => writing(async () => {
    if (!disk) return false;
    if (kept !== undefined && await disk('readonly', ['courses'], s => s('courses').getKey(kept)) === undefined) return false;
    mirror(await withRoom(() => disk('readwrite', ['copies', 'courses', 'state'], (s) => {
        act(s);
        writeWord(s);
        return coursesNamed(s);
    })));
    return true;
});

/** A device that keeps no course opens no database. */
const anyHere = async () => heldCourses().length > 0 || ('caches' in window && (await caches.has(FILES) || await caches.has(MEDIA)));

let mended = false;
/** Put an older mirror right, once a page, and finish a signing out. Rejects when the disk cannot be read. */
async function mend(): Promise<void> {
    if (mended) return;
    if (disk && await anyHere()) {
        await writing(async () => {
            let row: IDBRequest<unknown> | undefined, all: IDBRequest<unknown> | undefined;
            const found = await disk('readonly', ['courses', 'state'], (s) => {
                row = s('state').get(SHUT_ROW);
                all = s('state').get(NAMES_ROW);
                return s('courses').getAll() as IDBRequest<HeldCourse[]>;
            });
            const kept = row?.result as Word | undefined;
            if (kept && kept.n > word().n) say(kept.is, kept.n);
            const { is } = word();
            // The computer has said since who is signed in.
            const now = leaving ? 'gone' : is === 'gone' ? is : told ?? is;
            if (now !== is) say(now);
            library ??= (all?.result as Library | undefined) ?? null;
            mirror(found);
        });
        // A first download that was cut short: what is there of its files says that a course is here (src/sw-template.js).
        await clearFiles();
    }
    mended = true;
    if (word().is === 'gone') await empty();
}

/** One tab at a time asks the computer for courses, where the browser can arrange that, and only then do their files go. `signal`: no longer wait for the turn. */
function alone<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const mine = async () => { await mend(); return work(); };
    return navigator.locks ? navigator.locks.request('terramentor-courses', signal ? { signal } : {}, mine) as Promise<T> : mine();
}

let asking: Promise<void> | null = null;
/**
 * Is the list as the disk has it? Never rejects, and a page may wait for it: a
 * disk that takes longer than `ms` leaves the mirror to go by, for now.
 */
export async function listKnown(ms = LIST_MS): Promise<boolean> {
    if (!mended) {
        asking ??= alone(async () => { }).catch((e) => { console.error('[courses] their list could not be read:', e); }).finally(() => { asking = null; });
        await Promise.race([asking, new Promise(ok => setTimeout(ok, ms))]);
    }
    return mended;
}

/** What the computer last told this page. */
let told: 'open' | 'shut' | undefined;
/** This page was asked to take the courses away and has not finished. */
let leaving = false;
/** A password is set and this device is signed out: what it keeps stays shut until it has signed in again. */
export function closeCourses(shut: boolean): void {
    told = shut ? 'shut' : 'open';
    const { is } = word();
    // They go first; `empty` says the rest.
    if (is === 'gone') return;
    if (is !== told) say(told);
    else if (mended) return;
    void listKnown().then(() => (heldCourses().length ? disk?.('readwrite', ['state'], writeWord) : undefined))
        .catch((e) => { console.error('[courses] shut or open could not be written down:', e); });
}

/** Does this device get to the courses, as far as the computer last said? */
export const signedIn = (): boolean => word().is === 'open';
/** Can a course be opened here now? */
export const coursesOpen = (): boolean => heldCourses().length > 0 && signedIn();
/** Can this course be studied without the computer? */
export const keptHere = (id: number): boolean => coursesOpen() && heldCourses().some(c => c.id === id);

// ---- the app and the engine's files -----------------------------------------------

/** The files are for the courses that are here. In one's turn, or they would go from under a download. */
async function clearFiles(): Promise<void> {
    if (heldCourses().length) return;
    await caches.delete(FILES);
    await dropFiles();
}

const listOf = async (uuid: string): Promise<FileList> =>
    (await disk?.('readonly', ['state'], s => s('state').get(FILES_ROW + uuid) as IDBRequest<Listed | undefined>))?.list ?? [];

/**
 * Let go of the files that no course here shows. In the courses' turn, or one that
 * a new download counts as here would go from under it. Which are here is looked
 * up first: a course's list is written before any of its files.
 */
async function sweepFiles(): Promise<void> {
    try {
        if (!heldCourses().length) return await dropFiles();
        const there = await lookForFiles();
        if (!there.size) return;
        let held: IDBRequest<IDBValidKey[]> | undefined;
        const rows = await disk?.('readonly', ['courses', 'state'], (s) => {
            held = s('courses').getAllKeys();
            return s('state').getAll(IDBKeyRange.bound(FILES_ROW, `${FILES_ROW}\uffff`)) as IDBRequest<Listed[]>;
        });
        if (!rows) return;
        const names = new Set(held!.result.map(uuid => FILES_ROW + String(uuid)));
        await dropFiles(new Set(rows.filter(r => names.has(r.name)).flatMap(r => r.list.map(([hash]) => hash))), there);
    } catch (e) { console.error('[courses] pictures no course shows are still here:', e); }
}

/** How a screen follows a download: called once it is this one's turn, and then with how much is here, 0 to 1. */
/** `quiet`: has nobody asked for it, as it stands when it is asked. */
export interface Following { signal?: AbortSignal; onShare?: (share: number) => void; quiet?: () => boolean }

/** What a first download shows for the app and the engine, which are more than most courses. */
const FILES_SHARE = 0.5;

/** Can this browser keep a course at all? Over plain http it has no service worker, so the app itself would not open.
 *  The phone app is given none either (`registerSW`). */
export const canKeep = (): boolean => !phoneApp() && !!disk && !!engineFiles() && 'caches' in window && 'serviceWorker' in navigator && window.isSecureContext;

/** How long the computer may be silent about one of them, which would hold up every tab. */
const FILE_MS = 120_000;
/** What `work` comes to, or `signal`: for work that cannot be told to end, and ends unheard. */
function heardUntil<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return work;
    return new Promise((ok, bad) => {
        const stop = () => bad(signal.reason);
        if (signal.aborted) stop();
        signal.addEventListener('abort', stop, { once: true });
        void work.then(ok, bad).finally(() => signal.removeEventListener('abort', stop));
    });
}

/** Returns the share of the download that this was: none when they were here. */
async function keepFiles({ signal, onShare }: Following = {}): Promise<number> {
    const files = engineFiles();
    if (!files || !disk || !('caches' in window)) throw new NotKeptError('unsupported');
    const cache = await caches.open(FILES);
    const missing: string[] = [];
    for (const url of files) if (!await cache.match(url, { ignoreVary: true })) missing.push(url);
    let here = 0;
    for (const url of missing) {
        const res = await fetch(url, { signal: within(FILE_MS, signal) });
        if (!res.ok || res.redirected || /^text\/html/i.test(res.headers.get('content-type') ?? '')) throw new Error(`${url} is not there`);
        await withRoom(() => cache.put(url, res.clone()));
        onShare?.(FILES_SHARE * ++here / (missing.length + 1));
    }
    const kept = await heardUntil(keepApp(), signal);
    if (kept === null) throw new NotKeptError('unsupported');
    if (!kept) throw new Error('not all of the app could be kept on this device');
    return missing.length ? FILES_SHARE : 0;
}

// ---- the journal ------------------------------------------------------------------

const journal = new Map<string, Entry>();
/** Entries of this page that are not on the disk, or not yet. */
const unwritten = new Map<string, Entry>();
let stampRead: string | null | undefined;

function stamp(): void {
    try { window.localStorage.setItem(STAMP, `${Date.now()}.${Math.random()}`); } catch {
        // No room to say so. Without a mark each tab reads it every time.
        try { window.localStorage.removeItem(STAMP); } catch { /* nor is there one to read */ }
    }
    // Another tab may have written just before, and its mark is the one that is gone now.
    stampRead = undefined;
}

async function readJournal(): Promise<void> {
    if (!disk) return;
    let now: string | null | undefined;
    try { now = window.localStorage.getItem(STAMP); } catch { /* read it each time */ }
    if (now && now === stampRead) return;
    const found = await disk('readonly', ['journal'], s => s('journal').getAll() as IDBRequest<Entry[]>);
    journal.clear();
    for (const e of [...found, ...unwritten.values()]) journal.set(e.id, e);
    stampRead = now;
}

/** What the computer has taken and a copy here does not know yet. */
export async function journalAnswers(): Promise<WaitingAnswer[]> {
    try { await readJournal(); } catch { /* what this page knows */ }
    return [...journal.values()].map(e => e.answer);
}

async function remember(answer: WaitingAnswer): Promise<void> {
    const entry: Entry = { id: answer.id, answer, lacking: [] };
    journal.set(entry.id, entry);
    unwritten.set(entry.id, entry);
    await listKnown();
    entry.lacking = heldCourses().map(c => c.uuid);
    if (!entry.lacking.length) { journal.delete(entry.id); unwritten.delete(entry.id); return; }
    // With those whose own write failed. One that does not know its courses yet is still on its way here.
    const left = [...unwritten.values()].filter(e => e.lacking.length);
    await withRoom(async () => disk?.('readwrite', ['journal'], (s) => {
        let last: IDBRequest = s('journal').count();
        for (const e of left) last = s('journal').put(e);
        return last;
    }));
    for (const e of left) if (unwritten.get(e.id) === e) unwritten.delete(e.id);
    stamp();
}

/** The copy of this course has these answers in it. Without `ids`: there is no copy of it any more. */
const hasThem = (uuid: string, ids?: readonly string[]): Promise<void> => writing(async () => {
    // As another course's copy, or another tab, has left them.
    await readJournal();
    const changed = (ids ?? [...journal.keys()]).flatMap(id => journal.get(id) ?? []).filter(e => e.lacking.includes(uuid)).map(e => ({ ...e, lacking: e.lacking.filter(u => u !== uuid) }));
    if (!changed.length || !disk) return;
    await disk('readwrite', ['journal'], (s) => {
        let last: IDBRequest = s('journal').count();
        for (const e of changed) last = e.lacking.length ? s('journal').put(e) : s('journal').delete(e.id);
        return last;
    });
    for (const e of changed) if (e.lacking.length) journal.set(e.id, e); else journal.delete(e.id);
    stamp();
});

// ---- fetching ---------------------------------------------------------------------


/** Ask the computer for a course; with `had`, only if it is no longer as it is here. */
async function fetchCourse(id: number, had?: HeldCourse, following: Following = {}): Promise<HeldCourse> {
    // Before the request leaves: what is in the journal now is in the copy that comes.
    await readJournal();
    const known = [...journal.keys()];
    const at = Date.now();
    // Kept by an older build's page, which took a copy and passed over the files it names: the whole of it again.
    const tag = had?.holds?.files && !had.files ? undefined : had?.tag;
    const got = await api.getCourseCopy(id, tag, following);
    let course: HeldCourse, text: string | null = null, list: FileList = [];
    if (got === null) {
        // As it is now: its files may have come meanwhile.
        course = { ...(heldCourses().find(c => c.uuid === had!.uuid) ?? had!), at };
    } else {
        const copy = JSON.parse(got.text) as { version: number; course: { id: number; uuid: string; name: string }; holds: HeldCourse['holds']; files?: FileList };
        if (!(copy.version <= COPY_VERSION)) throw new NotKeptError('newer');
        course = { uuid: copy.course.uuid, id: copy.course.id, name: copy.course.name, tag: got.tag, at, size: got.size, holds: copy.holds };
        // Another library was put in its place, and the number is another course's now.
        if (had && had.uuid !== course.uuid) throw new Gone();
        text = got.text;
        list = copy.files ?? [];
        // None said by a computer that has yet to be updated.
        if (copy.files) course.files = countFiles(list, await lookForFiles());
    }
    if (!await change((s) => {
        for (const { uuid } of heldCourses().filter(c => c.id === course.id && c.uuid !== course.uuid)) forget(s, uuid);
        if (text !== null) {
            copiesOf(s).put({ uuid: course.uuid, text } satisfies Copy);
            s('state').put({ name: FILES_ROW + course.uuid, list } satisfies Listed);
        }
        s('courses').put(course);
    }, had?.uuid)) throw new TakenOff();
    await hasThem(course.uuid, known).catch(() => { /* kept too long they do no harm */ });
    // A card or a picture it no longer has: its file goes.
    if (had && text !== null) await sweepFiles();
    return course;
}
class Gone extends Error { }
let lasting: Promise<boolean> | undefined;
/** Ask the browser not to clear this site when the device runs short: once a page, and again after a no. */
const askToLast = () => {
    lasting ??= navigator.storage?.persist?.().catch(() => false).then(yes => { if (!yes) lasting = undefined; return yes; });
};
/** Firefox puts the question below to the learner; the other browsers settle it themselves. */
const asksTheLearner = () => /\bFirefox\//.test(navigator.userAgent);
/** The server's own word that there is no such course, which no gateway or older server says. */
const isGone = (e: unknown) => e instanceof Gone || ((e as { status?: number }).status === 404 && (e as { data?: { messageKey?: string } }).data?.messageKey === 'Course not found');

/** How many downloads somebody has pressed are bringing files, or waiting to. */
let pressing = 0;

/**
 * Bring what is not here yet of a course's pictures and sounds, one course at a
 * time. `quiet`: nobody asked for them, so not on a connection paid for by what
 * comes over it, and they make way for those somebody did ask for. Rejects only
 * when `signal` ends it.
 */
function bringFiles(uuid: string, { signal, onShare, quiet }: Following = {}): Promise<void> {
    // Nothing to come: no turn to wait for.
    if (!heldCourses().find(c => c.uuid === uuid)?.files?.left) return Promise.resolve();
    const mine = () => coursesOpen() && heldCourses().some(c => c.uuid === uuid);
    const wanted = () => mine() && !(quiet?.() && (pressing || metered()));
    const work = async () => {
        const list = await listOf(uuid);
        const course = heldCourses().find(c => c.uuid === uuid);
        if (!course || !wanted()) return;
        const all = list.reduce((sum, [, bytes]) => sum + bytes, 0);
        // Its text and then its files: one share of the whole.
        const found = await fetchFiles(list, { signal, wanted, onBytes: bytes => onShare?.((course.size + bytes) / (course.size + all)) })
            // Stopped on the way: what came is here all the same.
            .catch(async (e) => { await noteFiles(uuid); throw e; });
        await noteFiles(uuid, found);
        // Taken off meanwhile, or changed, with a file or two still on their way that it no longer has.
        if (!mine() || heldCourses().find(c => c.uuid === uuid)?.tag !== course.tag) await alone(sweepFiles);
    };
    const pressed = !quiet?.();
    if (pressed) pressing++;
    const turn = navigator.locks ? navigator.locks.request('terramentor-files', signal ? { signal } : {}, work) as Promise<void> : work();
    return turn.finally(() => {
        if (!pressed) return;
        pressing--;
        void bringLeft();
    });
}
/** Write down how much of its files a course has here. In the courses' turn: a newer copy may have brought another list meanwhile. */
const noteFiles = (uuid: string, { full, gone }: { full?: boolean; gone?: ReadonlySet<string> } = {}): Promise<void> => alone(async () => {
    const list = await listOf(uuid), has = await lookForFiles();
    const course = heldCourses().find(c => c.uuid === uuid);
    if (!course) return;
    const files: FilesHere = { ...countFiles(list.filter(([hash]) => !gone?.has(hash)), has), ...(full && { full }) };
    if (course.files?.left === files.left && course.files.bytes === files.bytes && course.files.full === files.full) return;
    await change(s => s('courses').put({ ...course, files }), uuid);
});

/**
 * Keep a course on this device, or keep it as it is now. Rejects with what stood in the way; then nothing was changed.
 * One at a time: `onShare` is first called when the turn is this one's. The course opens once its text is here;
 * its pictures and sounds follow, and one that cannot come leaves the course as it is.
 */
export async function downloadCourse(id: number, { signal, onShare, quiet }: Following = {}): Promise<HeldCourse> {
    const { course, wasHere, before } = await alone(async () => {
        const wasHere = heldCourses().some(c => c.id === id);
        try {
            onShare?.(0);
            const before = await keepFiles({ signal, onShare });
            onShare?.(before);
            let course = await fetchCourse(id, undefined, { signal, onShare: share => onShare?.(before + (1 - before) * share) });
            // An answer that the computer took while the copy was on its way is not in it,
            // and was not kept for a course that was not here yet. So: is this still it?
            try {
                course = await fetchCourse(id, course, { signal });
            } catch {
                if (!signal?.aborted && !await change(s => s('courses').put({ ...course, at: 0 }), course.uuid)) throw new TakenOff();
            }
            // Stopped with all of its text here.
            if (signal?.aborted && !wasHere) await drop([course.uuid]);
            signal?.throwIfAborted();
            // It may say no, or ask the learner: never over a course that came by itself.
            if (!(quiet?.() && asksTheLearner())) askToLast();
            return { course, wasHere, before };
        } catch (e) {
            await clearFiles().catch(() => { /* the next page does it */ });
            throw isFull(e) ? new NotKeptError('room') : e;
        }
    }, signal);
    // Nobody waits for one that came by itself, and the next one's text is not to wait for its files.
    if (quiet?.()) void bringLeft();
    else try {
        await bringFiles(course.uuid, { signal, onShare: share => onShare?.(before + (1 - before) * share) });
    } catch (e) {
        if (!signal?.aborted) console.error('[courses] its pictures and sounds were not all kept:', e);
        // Stopped by hand: as with the text, it does not stay.
        else if (!wasHere) await removeCourse(course.uuid);
    }
    signal?.throwIfAborted();
    const now = heldCourses().find(c => c.uuid === course.uuid);
    if (!now) throw new TakenOff();
    return now;
}

/** In a write of `change`: all that is kept of this course. */
function forget(s: Stores, uuid: string): void {
    copiesOf(s).delete(uuid);
    s('courses').delete(uuid);
    s('state').delete(FILES_ROW + uuid);
}
async function takeOff(uuids: readonly string[]): Promise<void> {
    await change((s) => { for (const uuid of uuids) forget(s, uuid); });
    for (const uuid of uuids) await hasThem(uuid);
}
async function drop(uuids: readonly string[]): Promise<void> {
    await takeOff(uuids);
    await clearFiles();
    if (heldCourses().length) await sweepFiles();
}

/** Take a course off this device, at once: whoever has the turn may be long about it. The answers that wait to be sent are not part of it. */
export async function removeCourse(uuid: string): Promise<void> {
    await listKnown();
    await takeOff([uuid]);
    if (!heldCourses().length) void alone(clearFiles).catch((e) => { console.error('[courses] the files of the last one are still here:', e); });
    else void alone(sweepFiles).catch((e) => { console.error('[courses] pictures no course shows are still here:', e); });
}

/** The courses go, and the word is again what the computer says. */
async function empty(): Promise<void> {
    if (await anyHere()) await drop(heldCourses().map(c => c.uuid));
    leaving = false;
    say(told ?? 'shut');
}

/** Take every course off this device: it was signed out. From this moment none opens. */
export async function forgetCourses(): Promise<void> {
    leaving = true;
    say('gone');
    // At once: another tab may be long about its work on them.
    if (await anyHere()) await disk?.('readwrite', ['state'], writeWord);
    await alone(async () => { if (word().is === 'gone') await empty(); });
}

let looking: Promise<void> | null = null;
/** Ask the computer about every course kept here. Signed out, it would not say. */
export function refreshCourses(): Promise<void> {
    return looking ??= alone(async () => {
        // The browser may have cleared some, and an update may still be on its way in.
        if (coursesOpen() && !serverDown()) await keepFiles().catch((e) => { console.error('[courses] not all their files are here:', e); });
        for (const course of heldCourses()) {
            if (serverDown() || !coursesOpen()) return;
            if (!heldCourses().some(c => c.uuid === course.uuid)) continue;
            try {
                await fetchCourse(course.id, course);
            } catch (e) {
                // Any other failure leaves the course as it is, to be asked about again.
                if (isGone(e)) await drop([course.uuid]);
            }
        }
    }).catch((e) => { console.error('[courses] looking for changes failed:', e); }).finally(() => { looking = null; void bringLeft(); });
}

let catchingUp = false, again = false;
/** What did not come of the pictures and sounds, one course after another. Nobody waits for it. */
async function bringLeft(): Promise<void> {
    again = true;
    if (catchingUp) return;
    catchingUp = true;
    try {
        while (again) {
            again = false;
            for (const { uuid } of heldCourses().filter(c => c.files?.left)) {
                if (serverDown() || !coursesOpen()) return;
                await bringFiles(uuid, { quiet: () => true });
            }
        }
    } catch (e) { console.error('[courses] bringing their pictures and sounds failed:', e); } finally { catchingUp = false; }
}

/** What of this is there, and which copies: both as they are at this moment. */
function lookFilled(s: Stores, then: (from: string | undefined, courses: HeldCourse[]) => void): IDBRequest<HeldCourse[]> {
    const from = s('state').get(FILLED_FROM) as IDBRequest<FilledFrom | undefined>;
    const courses = s('courses').getAll() as IDBRequest<HeldCourse[]>;
    courses.onsuccess = () => then(from.result?.of, courses.result);
    return courses;
}

/** What `engine` starts with: the database it has filled from these courses before, or their texts. `of`: which copies those are, where there may be room for what it makes of them. */
export interface StartsWith { filled?: Filled; copies?: string[]; of?: string }
/** One the browser has cleared leaves the list. Null: none is here. */
export async function engineStart(courses: readonly HeldCourse[], engine: string): Promise<StartsWith | null> {
    if (!disk) return null;
    let filled: IDBRequest<Filled | undefined> | undefined, copies: IDBRequest<Copy[]> | undefined, noRoom = false;
    const read = async () => disk?.('readonly', ['copies', 'courses', 'state'], (s) => {
        filled = copies = undefined;
        noRoom = false;
        const readCopies = () => { copies = s('copies').getAll(); };
        return lookFilled(s, (from, all) => {
            if (from !== madeOf(engine, all)) return readCopies();
            const there: typeof filled = filled = s('state').get(FILLED_ROW);
            there.onsuccess = () => { if (!there.result) { noRoom = true; readCopies(); } };
        });
    });
    // It may be the filled database alone that the browser can no longer read.
    await read().catch(async (e) => { if (!filled) throw e; await dropFilled(); return read(); });
    if (filled?.result) return { filled: filled.result };
    const found = new Map(copies?.result.map(c => [c.uuid, c.text]));
    const here = courses.filter(c => found.has(c.uuid));
    // Not waited for: a tab asking a silent computer about a course may be long about it.
    if (here.length < courses.length) void alone(dropLost).catch((e) => { console.error('[courses] one the browser cleared is still listed:', e); });
    return here.length ? { copies: here.map(c => found.get(c.uuid)!), of: noRoom ? undefined : madeOf(engine, here) } : null;
}
/** Would `engine` have to fill its database? */
export async function isUnfilled(engine: string): Promise<boolean> {
    let is = false;
    await disk?.('readonly', ['courses', 'state'], s => lookFilled(s, (from, all) => { is = all.length > 0 && from !== madeOf(engine, all); }));
    return is;
}
/** For the next start, while the copies are still those it is `of`. Without room for it, or with none made for want of memory, that alone is written down, or it would be filled ahead again and again. */
export async function keepFilled(filled: Filled | undefined, of: string): Promise<void> {
    const engine = of.split('\n')[0];
    try { window.localStorage.setItem(FILLED, '1'); } catch { /* an older build may leave it, then */ }
    const write = async (row?: Filled) => disk?.('readwrite', ['courses', 'state'], s => lookFilled(s, (_, all) => {
        if (of !== madeOf(engine, all)) return;
        // Without room for this one, one of another engine may still be there.
        if (row) s('state').put({ name: FILLED_ROW, ...row }); else s('state').delete(FILLED_ROW);
        s('state').put({ name: FILLED_FROM, of, size: row?.bytes.length } satisfies FilledFrom);
    }));
    await write(filled).catch((e) => { if (!isFull(e)) throw e; return write(); })
        .catch((e) => { console.error('[courses] the filled database was not kept:', e); });
}
async function dropLost(): Promise<void> {
    const texts = await disk!('readonly', ['copies'], s => s('copies').getAllKeys());
    const lost = heldCourses().filter(c => !texts.includes(c.uuid)).map(c => c.uuid);
    if (lost.length) await drop(lost);
}

if (typeof window !== 'undefined') {
    window.addEventListener('storage', (e) => { if (e.key === LIST || e.key === SHUT || e.key === null) for (const w of watchers) w(); });
    // In `writing`: what another tab writes meanwhile comes after this, or is in it.
    if (tabs) tabs.onmessage = () => void writing(async () => { if (disk) take(await disk('readonly', ['courses'], s => s('courses').getAll() as IDBRequest<HeldCourse[]>)); })
        .catch((e) => { console.error('[courses] the list of another tab could not be read:', e); });
    setJournal(answer => (heldCourses().length || !mended ? remember(answer) : null));
    setSignedOutHandler(() => closeCourses(true));
    const lookSoon = () => { if (heldCourses().length && !serverDown()) void sendWaiting().then(refreshCourses); };
    /** Asked a while ago, or by a clock that has since been changed. */
    const old = () => heldCourses().some(c => Math.abs(Date.now() - c.at) >= LOOK_AGAIN_MS);
    const lookIfOld = () => { if (document.visibilityState === 'visible' && old()) lookSoon(); };
    onServerReachChange(() => { lookSoon(); void lookForFiles(); });
    // Back on a connection that costs nothing: what waited for it can come.
    (navigator as Navigator & { connection?: EventTarget }).connection?.addEventListener('change', lookSoon);
    document.addEventListener('visibilitychange', lookIfOld);
    setInterval(lookIfOld, 60_000);
    // After the first screen has had the connection to itself.
    void Promise.all([answersRead, listKnown()]).then(() => {
        if (heldCourses().length) {
            void alone(sweepFiles);
            // A browser that said no may say yes now, once the app is on the Home Screen.
            if (!asksTheLearner()) askToLast();
        }
        setTimeout(lookSoon, 5_000);
    });
}
