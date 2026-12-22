// The courses this device keeps, so that they open when the computer cannot be
// reached: the server's copy of each as it came (server/offlineCopy.js), and
// what has been answered here since. The engine (engineClient.ts) opens them.
//
// Which courses is a short list in localStorage, because a page asks it before
// it can wait for anything; their texts are in IndexedDB. A course is on the
// list only once all it needs is on the device: the app, the engine's files,
// its text.
//
// THE JOURNAL. The computer forgets nothing it was told, but the copy here was
// made before. So an answer the computer has taken stays in the journal until
// a copy asked for afterwards has arrived, for every course held at the time:
// opened in between, a course shows it as answered. Kept too long it does no
// harm, for the engine counts an answer once by its id, as the server does.
import { api } from '../api';
import { keepApp } from '../sw-register';
import { onServerReachChange, serverDown } from '../utils/serverReach';
import { onAnswerSettled, sendWaiting } from './answerSender';
import { answersRead, type WaitingAnswer } from './answerStore';
import { diskOf } from './disk';

export interface HeldCourse {
    uuid: string;
    /** Its number on the computer, which the app's addresses use. */
    id: number;
    name: string;
    /** The server's name for this state of the course (`ETag`). */
    tag: string;
    /** When the computer last said that this is still it, by this device's clock. */
    at: number;
    /** Length of its text. */
    size: number;
}

/** Why a course could not be kept: no way to on this browser, no room, or a copy only a newer build can read. */
export type NotKept = 'unsupported' | 'room' | 'newer';
export class NotKeptError extends Error {
    constructor(readonly reason: NotKept) { super(`The course was not kept on this device: ${reason}`); }
}

const LIST = 'terramentor.courses';
const CLOSED = 'terramentor.coursesClosed';
/** Changed with every write to the journal, so that another tab knows to read it again. */
const STAMP = 'terramentor.courseJournal';
/** The service worker knows it by this name (src/sw-template.js), as do the two places that clear caches. */
const FILES = 'terramentor-offline';
/** The newest kind of copy this build opens (server/offlineCopy.js). */
const COPY_VERSION = 1;
const LOOK_AGAIN_MS = 10 * 60_000;

interface Entry { id: string; answer: WaitingAnswer; /** Courses (uuid) whose copy here is from before it. */ lacking: string[] }
interface Copy { uuid: string; text: string }

const disk = diskOf('terramentor-courses', { copies: 'uuid', journal: 'id' }, 20_000);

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
    } catch { list = []; }
    return list;
}

function writeList(next: readonly HeldCourse[]): void {
    if (next.length) window.localStorage.setItem(LIST, JSON.stringify(next));
    else window.localStorage.removeItem(LIST);
}

/** A password is set and this device is signed out: what it keeps stays shut until it has signed in again. */
export function closeCourses(closed: boolean): void {
    try {
        if (closed) window.localStorage.setItem(CLOSED, '1');
        else window.localStorage.removeItem(CLOSED);
    } catch { /* then no course is held either */ }
}

/** Can a course be opened here now? */
export function coursesOpen(): boolean {
    try { return heldCourses().length > 0 && window.localStorage.getItem(CLOSED) === null; } catch { return false; }
}

// ---- the app and the engine's files -----------------------------------------------

/** The worker and SQLite, where this page's build put them (tools/vite-plugin-engine.mjs). */
export function engineFiles(): [code: string, wasm: string] | null {
    const [code, wasm] = document.querySelector<HTMLMetaElement>('meta[name="study-engine"]')?.content.split(' ') ?? [];
    return code && wasm ? [code, wasm] : null;
}

async function keepFiles(): Promise<void> {
    const files = engineFiles();
    if (!files || !disk || !('caches' in window)) throw new NotKeptError('unsupported');
    const cache = await caches.open(FILES);
    for (const url of files) {
        if (await cache.match(url, { ignoreVary: true })) continue;
        const res = await fetch(url);
        if (!res.ok || res.redirected || /^text\/html/i.test(res.headers.get('content-type') ?? '')) throw new Error(`${url} is not there`);
        await cache.put(url, res);
    }
    if (!(await keepApp())) throw new Error('not all of the app could be kept on this device');
}

// ---- the journal ------------------------------------------------------------------

const journal = new Map<string, Entry>();
/** Entries of this page that are not on the disk, or not yet. */
const unwritten = new Map<string, Entry>();
let stampRead: string | null | undefined;

function stamp(): void {
    try { window.localStorage.setItem(STAMP, stampRead = `${Date.now()}.${Math.random()}`); } catch { stampRead = undefined; }
}

async function readJournal(): Promise<void> {
    if (!disk) return;
    let now: string | null | undefined;
    try { now = window.localStorage.getItem(STAMP); } catch { /* read it each time */ }
    if (now !== undefined && now === stampRead) return;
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
    const entry = { id: answer.id, answer, lacking: heldCourses().map(c => c.uuid) };
    journal.set(entry.id, entry);
    unwritten.set(entry.id, entry);
    await disk?.('readwrite', ['journal'], s => s('journal').put(entry));
    unwritten.delete(entry.id);
    stamp();
}

/** The copy of this course has these answers in it. */
async function hasThem(uuid: string, ids: readonly string[]): Promise<void> {
    const changed = ids.flatMap(id => journal.get(id) ?? []).filter(e => e.lacking.includes(uuid)).map(e => ({ ...e, lacking: e.lacking.filter(u => u !== uuid) }));
    if (!changed.length || !disk) return;
    await disk('readwrite', ['journal'], (s) => {
        let last: IDBRequest = s('journal').count();
        for (const e of changed) last = e.lacking.length ? s('journal').put(e) : s('journal').delete(e.id);
        return last;
    });
    for (const e of changed) if (e.lacking.length) journal.set(e.id, e); else journal.delete(e.id);
    stamp();
}

// ---- fetching ---------------------------------------------------------------------

/** One tab at a time changes what is kept, where the browser can arrange that. */
const alone = <T>(work: () => Promise<T>): Promise<T> => (navigator.locks ? navigator.locks.request('terramentor-courses', work) as Promise<T> : work());

const full = (e: unknown) => (e as { name?: string } | null)?.name === 'QuotaExceededError';

/** Ask the computer for a course; with `had`, only if it is no longer as it is here. */
async function fetchCourse(id: number, had?: HeldCourse): Promise<HeldCourse> {
    // Before the request leaves: what is in the journal now is in the copy that comes.
    await readJournal();
    const known = [...journal.keys()];
    const got = await api.getCourseCopy(id, had?.tag);
    let course: HeldCourse;
    if (got === null) {
        course = { ...had!, at: Date.now() };
    } else {
        const copy = JSON.parse(got.text) as { version: number; course: { id: number; uuid: string; name: string } };
        if (!(copy.version <= COPY_VERSION)) throw new NotKeptError('newer');
        course = { uuid: copy.course.uuid, id: copy.course.id, name: copy.course.name, tag: got.tag, at: Date.now(), size: got.text.length };
        // Another library was put in its place, and the number is another course's now.
        if (had && had.uuid !== course.uuid) throw new Gone();
        await disk!('readwrite', ['copies'], s => s('copies').put({ uuid: course.uuid, text: got.text } satisfies Copy));
    }
    writeList([...heldCourses().filter(c => c.uuid !== course.uuid && c.id !== course.id), course]);
    await hasThem(course.uuid, known);
    return course;
}
class Gone extends Error { }
/** The server's own word that there is no such course, which no gateway or older server says. */
const isGone = (e: unknown) => e instanceof Gone || ((e as { status?: number }).status === 404 && (e as { data?: { messageKey?: string } }).data?.messageKey === 'Course not found');

/** Keep a course on this device, or keep it as it is now. Rejects with what stood in the way; then nothing was changed. */
export function downloadCourse(id: number): Promise<HeldCourse> {
    return alone(async () => {
        try {
            await keepFiles();
            const course = await fetchCourse(id);
            // Asks the browser not to clear this site when the device runs short. It may say no.
            void navigator.storage?.persist?.().catch(() => false);
            return course;
        } catch (e) {
            if (!heldCourses().length) await caches.delete(FILES).catch(() => false);
            throw full(e) ? new NotKeptError('room') : e;
        }
    });
}

async function drop(uuids: readonly string[]): Promise<void> {
    writeList(heldCourses().filter(c => !uuids.includes(c.uuid)));
    await readJournal();
    for (const uuid of uuids) {
        await disk?.('readwrite', ['copies'], s => s('copies').delete(uuid));
        await hasThem(uuid, [...journal.keys()]);
    }
    if (!heldCourses().length) await caches.delete(FILES);
}

/** Take a course off this device. The answers that wait to be sent are not part of it. */
export const removeCourse = (uuid: string): Promise<void> => alone(() => drop([uuid]));

/** Take every course off this device: it was signed out. */
export const forgetCourses = (): Promise<void> => alone(async () => {
    const held = heldCourses().map(c => c.uuid);
    if (held.length) await drop(held);
});

let looking: Promise<void> | null = null;
/** Ask the computer about every course kept here. */
export function refreshCourses(): Promise<void> {
    return looking ??= alone(async () => {
        // The browser may have cleared some, and an update may still be on its way in.
        if (heldCourses().length && !serverDown()) await keepFiles().catch((e) => { console.error('[courses] not all their files are here:', e); });
        for (const course of heldCourses()) {
            if (serverDown()) return;
            try {
                await fetchCourse(course.id, course);
            } catch (e) {
                // Any other failure leaves the course as it is, to be asked about again.
                if (isGone(e)) await drop([course.uuid]);
            }
        }
    }).catch((e) => { console.error('[courses] looking for changes failed:', e); }).finally(() => { looking = null; });
}

/** The texts of these courses, in their order. One the browser has cleared leaves the list; then null. */
export async function courseTexts(courses: readonly HeldCourse[]): Promise<string[] | null> {
    if (!disk) return null;
    const found = await disk('readonly', ['copies'], s => s('copies').getAll() as IDBRequest<Copy[]>);
    const lost = courses.filter(c => !found.some(f => f.uuid === c.uuid)).map(c => c.uuid);
    if (!lost.length) return courses.map(c => found.find(f => f.uuid === c.uuid)!.text);
    await alone(() => drop(lost));
    return null;
}

if (typeof window !== 'undefined') {
    onAnswerSettled(({ answer, outcome }) => {
        if (outcome === 'recorded' && heldCourses().length) void remember(answer).catch(() => { /* this page still knows it */ });
    });
    const lookSoon = () => { if (heldCourses().length && !serverDown()) void sendWaiting().then(refreshCourses); };
    /** Asked a while ago, or by a clock that has since been changed. */
    const old = () => heldCourses().some(c => Math.abs(Date.now() - c.at) >= LOOK_AGAIN_MS);
    const lookIfOld = () => { if (document.visibilityState === 'visible' && old()) lookSoon(); };
    onServerReachChange(lookSoon);
    document.addEventListener('visibilitychange', lookIfOld);
    setInterval(lookIfOld, 60_000);
    // After the first screen has had the connection to itself.
    void answersRead.then(() => setTimeout(lookSoon, 5_000));
}
