// The courses this device keeps, so that they open when the computer cannot be
// reached: the server's copy of each as it came (server/offlineCopy.js), and
// what has been answered here since. The engine (engineClient.ts) opens them.
//
// Which courses is a short list beside their texts, in IndexedDB and written
// with them. A course is on it only once all it needs is on the device: the app,
// the engine's files, its text. A page asks for the list before it can wait for
// anything, so localStorage mirrors it. Chromium writes that up to a minute
// late, and a browser killed before then starts with an older mirror, or none:
// each page holds it against the disk once (`listKnown`).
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
const SHUT = 'terramentor.coursesClosed';
/** Changed with every write to the journal, so that another tab knows to read it again. */
const STAMP = 'terramentor.courseJournal';
/** The service worker knows it by this name (src/sw-template.js), as do the two places that clear caches. */
const FILES = 'terramentor-offline';
/** The newest kind of copy this build opens (server/offlineCopy.js). */
const COPY_VERSION = 1;
const LOOK_AGAIN_MS = 10 * 60_000;
const LIST_MS = 2_000;

interface Entry { id: string; answer: WaitingAnswer; /** Courses (uuid) whose copy here is from before it. */ lacking: string[] }
interface Copy { uuid: string; text: string }
type Stores = (name: string) => IDBObjectStore;

const disk = diskOf('terramentor-courses', { copies: 'uuid', courses: 'uuid', state: 'name', journal: 'id' }, 20_000);
const SHUT_ROW = 'shut';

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

/** The list as the disk has it, for every tab to see. A page with no room to write it down still knows it. */
function mirror(next: readonly HeldCourse[]): void {
    try {
        if (next.length) window.localStorage.setItem(LIST, JSON.stringify(next));
        else window.localStorage.removeItem(LIST);
    } catch { /* the next page asks the disk */ }
    try { listText = window.localStorage.getItem(LIST); } catch { /* nor can it be read */ }
    list = next;
}

/** Shut or open: kept in both places too, under a number that grows, so that the later word counts. */
interface Word { n: number; shut: boolean }
function word(): Word {
    try {
        const [n, what] = (window.localStorage.getItem(SHUT) ?? '').split(' ');
        return { n: Number(n) || 0, shut: what === 'shut' };
    } catch { return { n: 0, shut: true }; }
}
function say({ n, shut }: Word): void {
    try { window.localStorage.setItem(SHUT, `${n} ${shut ? 'shut' : 'open'}`); } catch { /* the disk has it */ }
}
const writeWord = (s: Stores) => s('state').put({ name: SHUT_ROW, ...word() });

/** Change what is kept: texts and list in one write, all of it or nothing. */
async function change(act: (s: Stores) => void): Promise<void> {
    if (!disk) return;
    mirror(await disk('readwrite', ['copies', 'courses', 'state'], (s) => {
        act(s);
        writeWord(s);
        return s('courses').getAll() as IDBRequest<HeldCourse[]>;
    }));
}

let mended = false;
/** Put an older mirror right, once a page. Rejects when the disk cannot be read. */
async function mend(): Promise<void> {
    if (mended) return;
    // A device that keeps no course opens no database.
    if (disk && (heldCourses().length || ('caches' in window && await caches.has(FILES)))) {
        let row: IDBRequest<unknown> | undefined;
        const found = await disk('readonly', ['courses', 'state'], (s) => {
            row = s('state').get(SHUT_ROW);
            return s('courses').getAll() as IDBRequest<HeldCourse[]>;
        });
        const kept = row?.result as Word | undefined;
        if (kept && kept.n > word().n) say(kept);
        // The computer has said since who is signed in.
        if (told !== undefined && told !== word().shut) say({ n: word().n + 1, shut: told });
        mirror(found);
    }
    mended = true;
}

/** One tab at a time changes what is kept, where the browser can arrange that. */
function alone<T>(work: () => Promise<T>): Promise<T> {
    const mine = async () => { await mend(); return work(); };
    return navigator.locks ? navigator.locks.request('terramentor-courses', mine) as Promise<T> : mine();
}

let asking: Promise<void> | null = null;
/**
 * The list is as the disk has it. Never rejects, and a page may wait for it: a
 * disk that takes longer than LIST_MS leaves the mirror to go by.
 */
export function listKnown(): Promise<void> {
    if (mended) return Promise.resolve();
    return asking ??= Promise.race([
        alone(async () => { }).catch((e) => { console.error('[courses] their list could not be read:', e); }),
        new Promise<void>(ok => setTimeout(ok, LIST_MS)),
    ]).finally(() => { asking = null; });
}

/** What the computer last told this page. */
let told: boolean | undefined;
/** A password is set and this device is signed out: what it keeps stays shut until it has signed in again. */
export function closeCourses(shut: boolean): void {
    told = shut;
    const now = word();
    if (now.shut !== shut) say({ n: now.n + 1, shut });
    else if (mended) return;
    void listKnown().then(() => (heldCourses().length ? disk?.('readwrite', ['state'], writeWord) : undefined))
        .catch((e) => { console.error('[courses] shut or open could not be written down:', e); });
}

/** Can a course be opened here now? */
export const coursesOpen = (): boolean => heldCourses().length > 0 && !word().shut;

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
    const entry: Entry = { id: answer.id, answer, lacking: [] };
    journal.set(entry.id, entry);
    unwritten.set(entry.id, entry);
    await listKnown();
    entry.lacking = heldCourses().map(c => c.uuid);
    if (!entry.lacking.length) { journal.delete(entry.id); unwritten.delete(entry.id); return; }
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

const full = (e: unknown) => (e as { name?: string } | null)?.name === 'QuotaExceededError';

/** Ask the computer for a course; with `had`, only if it is no longer as it is here. */
async function fetchCourse(id: number, had?: HeldCourse): Promise<HeldCourse> {
    // Before the request leaves: what is in the journal now is in the copy that comes.
    await readJournal();
    const known = [...journal.keys()];
    const got = await api.getCourseCopy(id, had?.tag);
    let course: HeldCourse, text: string | null = null;
    if (got === null) {
        course = { ...had!, at: Date.now() };
    } else {
        const copy = JSON.parse(got.text) as { version: number; course: { id: number; uuid: string; name: string } };
        if (!(copy.version <= COPY_VERSION)) throw new NotKeptError('newer');
        course = { uuid: copy.course.uuid, id: copy.course.id, name: copy.course.name, tag: got.tag, at: Date.now(), size: got.text.length };
        // Another library was put in its place, and the number is another course's now.
        if (had && had.uuid !== course.uuid) throw new Gone();
        text = got.text;
    }
    await change((s) => {
        for (const { uuid } of heldCourses().filter(c => c.id === course.id && c.uuid !== course.uuid)) { s('copies').delete(uuid); s('courses').delete(uuid); }
        if (text !== null) s('copies').put({ uuid: course.uuid, text } satisfies Copy);
        s('courses').put(course);
    });
    await hasThem(course.uuid, known).catch(() => { /* kept too long they do no harm */ });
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
    await change((s) => { for (const uuid of uuids) { s('copies').delete(uuid); s('courses').delete(uuid); } });
    await readJournal();
    for (const uuid of uuids) await hasThem(uuid, [...journal.keys()]);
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
        if (outcome === 'recorded' && (heldCourses().length || !mended)) void remember(answer).catch(() => { /* this page still knows it */ });
    });
    const lookSoon = () => { if (heldCourses().length && !serverDown()) void sendWaiting().then(refreshCourses); };
    /** Asked a while ago, or by a clock that has since been changed. */
    const old = () => heldCourses().some(c => Math.abs(Date.now() - c.at) >= LOOK_AGAIN_MS);
    const lookIfOld = () => { if (document.visibilityState === 'visible' && old()) lookSoon(); };
    onServerReachChange(lookSoon);
    document.addEventListener('visibilitychange', lookIfOld);
    setInterval(lookIfOld, 60_000);
    // After the first screen has had the connection to itself.
    void Promise.all([answersRead, listKnown()]).then(() => setTimeout(lookSoon, 5_000));
}
