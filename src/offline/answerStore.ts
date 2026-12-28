// Every answer the learner gives, from the press until the server says it has it.
//
// An answer is written here first and sent second (`answerSender.ts`), with a
// connection too: the moment the server is lost is only known afterwards. It
// leaves on the server's word `recorded` and on nothing else.
//
// Written twice, for two different losses. localStorage first, because it is
// done before the press returns: a phone locked the next instant still has the
// answer. Then the disk (`answerDisk.ts`), because Chromium writes
// localStorage up to a minute late, or when its last page is closed, and a
// browser killed before that has lost it; once it is there, the first copy
// goes. A device where the disk fails keeps the first copy, and the disk is
// asked again every minute: a phone short of memory answers late, and what an
// earlier page wrote there is not known until it does.
//
// Each answer has a localStorage key of its own, so two tabs writing at once
// never write over each other's list.
import { useSyncExternalStore } from 'react';
import { holdReload } from '../utils/freshness';
import { browserDisk, REST_MS } from './answerDisk';

export type AnswerKind = 'feed' | 'drill' | 'check' | 'pre-questions' | 'rating' | 'undo' | 'study-time';
/** A row's number and its identity: an older copy of the library put back hands numbers out again. */
export type Named = [number, string];

export interface WaitingAnswer {
    /** The answer's own name. Every send carries it; the server counts it once. */
    id: string;
    /** The order the answers were given in. Never a clock: a phone's clock can be put back. */
    seq: number;
    kind: AnswerKind;
    /** The request it is, under `/api` (server/answerTime.js lists which can come late). */
    method: 'POST' | 'PUT';
    path: string;
    body: Record<string, unknown>;
    /** This device's clock when it was given; none on one kept by an earlier build. */
    at?: number;
    /** The server's clock as last read before that, and how far it was ahead of this one (`serverClock.ts`). */
    contact?: number;
    offset?: number;
    zone?: string;
    node?: Named;
    card?: Named;
    /** What it is about: an answer that did not go holds back later ones about the same. */
    subject: string;
    /** What the screen shows for it until it is sent. */
    shown?: unknown;
    /** The server will not take it, in its own words, the key it knows them by, and since when by this device's clock. */
    refused?: string;
    refusedKey?: string;
    refusedAt?: number;
}

const PREFIX = 'terramentor.answer.';
/** Written so that other tabs read the store again (a `storage` event). */
const PING = 'terramentor.answers';
/** The last `seq` given on this device: a disk that cannot be read now may hold higher ones than this page knows. */
const LAST_SEQ = 'terramentor.lastAnswer';
/** When a page last saw that the site's data had been cleared: the other pages see it here (`mendCleared`). */
const CLEARED = 'terramentor.answersCleared';
/** Where builds before this one kept feed answers and drill rounds. */
const OLD_LIST = 'terramentor.keptAnswers';

const listeners = new Set<() => void>();
const held = new Map<string, WaitingAnswer>();
/** Forgotten by this page: a read begun before the removal must not bring one back. */
const forgotten = new Set<string>();
/** On their first send: not said to be waiting until that has failed or taken long. */
const fresh = new Set<string>();
/** Written nowhere, or not yet: a read of the storages does not find them, and they last as long as this page. */
const loose = new Set<string>();
/** Of those, the ones this device has turned away: the learner is asked to keep the page open. */
const onlyHere = new Set<string>();
/** Still in the list of an earlier build, for want of room to copy them. */
const inOldList = new Set<string>();
let every: readonly WaitingAnswer[] = [];
let unsent: readonly WaitingAnswer[] = [];

/** One the server took only after the screen had said that it waits. `latest`: no card has been rated here since, nor a rating taken back. */
export type SavedAnswer = WaitingAnswer & { latest: boolean };
/** By subject, until another answer about the same is given. */
const savedLate = new Map<string, SavedAnswer>();
let late: readonly SavedAnswer[] = [];
/** A new answer, before it is written: what is said of an earlier one would be read as said of this. */
export function noteGiven({ kind, subject }: WaitingAnswer): void {
    savedLate.delete(subject);
    if (kind === 'rating' || kind === 'undo') for (const [of, a] of savedLate) savedLate.set(of, { ...a, latest: false });
    late = [...savedLate.values()];
}
/** Kinds whose screen says that they were saved. */
const SAID = new Set<AnswerKind>(['feed', 'check', 'rating']);
/**
 * The server has it, and a screen may have said that it waits. To be said
 * before it is forgotten: that is when the screens look. Not of one taken back
 * while it was on its way: that was never saved, as far as the learner knows.
 */
export function noteSaved(answer: WaitingAnswer): void {
    if (!SAID.has(answer.kind)) return;
    savedLate.set(answer.subject, { ...answer, latest: true });
    late = [...savedLate.values()];
}

/** What goes with this page when it closes. A refused one is not sent from here again, so staying does not save it. */
const lostWithPage = (): WaitingAnswer[] => [...loose].flatMap(id => held.get(id) ?? []).filter(a => a.refused === undefined);

let releaseReload: (() => void) | null = null;
/** The app does not reload itself onto a new build while that would lose an answer. */
function holdForLoose(): void {
    if (lostWithPage().length > 0) releaseReload ??= holdReload('an answer that only this page has');
    else { releaseReload?.(); releaseReload = null; }
}

function publish(): void {
    holdForLoose();
    every = [...held.values()].sort((a, b) => a.seq - b.seq || (a.id < b.id ? -1 : 1));
    unsent = every.filter(a => !fresh.has(a.id) && a.refused === undefined);
    for (const l of listeners) l();
}

const KINDS = new Set<unknown>(['feed', 'drill', 'check', 'pre-questions', 'rating', 'undo', 'study-time'] satisfies AnswerKind[]);

/** One this page can send. Any other, such as one a tab of a newer version wrote, stays where it is, untouched. */
function isAnswer(v: unknown): v is WaitingAnswer {
    if (!v || typeof v !== 'object') return false;
    const a = v as Record<string, unknown>;
    return typeof a.id === 'string' && !!a.id && typeof a.path === 'string' && (a.method === 'POST' || a.method === 'PUT')
        && !!a.body && typeof a.body === 'object' && KINDS.has(a.kind) && typeof a.subject === 'string' && Number.isFinite(a.seq);
}

// ---- localStorage ---------------------------------------------------------------

function spill(answer: WaitingAnswer): string | null {
    const text = JSON.stringify(answer);
    try { window.localStorage.setItem(PREFIX + answer.id, text); return text; } catch { return null; }
}

/** Take the first copy away; with `text`, only if it is still that one (a newer write waits for its own turn). */
function unspill(id: string, text?: string): void {
    try {
        if (text === undefined || window.localStorage.getItem(PREFIX + id) === text) window.localStorage.removeItem(PREFIX + id);
    } catch { /* no storage: nothing was written */ }
}

/** The disk has it, so the first copy goes. Not just after a clearing, which may come to the disk a moment later. */
function letGo(id: string, text: string): void {
    if (performance.now() - clearedAt > CLEARING_MS) unspill(id, text);
}

function firstCopy(id: string): string | null {
    try { return window.localStorage.getItem(PREFIX + id); } catch { return null; }
}
export const hasFirstCopy = (id: string): boolean => firstCopy(id) !== null;

function spilled(): WaitingAnswer[] {
    const found: WaitingAnswer[] = [];
    try {
        for (let i = 0; i < window.localStorage.length; i++) {
            const key = window.localStorage.key(i);
            if (!key?.startsWith(PREFIX)) continue;
            try {
                const a: unknown = JSON.parse(window.localStorage.getItem(key) ?? '');
                if (isAnswer(a)) found.push(a);
            } catch { /* one damaged entry says nothing about the others */ }
        }
    } catch { /* no storage */ }
    return found;
}

/** With `saved`: the server took that answer, which the tab it was given in may be showing as one that waits. */
export function ping(saved = ''): void {
    try { window.localStorage.setItem(PING, `${Date.now()}.${Math.random()} ${saved}`); } catch { /* the other tabs read it on their next pass */ }
}

// ---- the disk -------------------------------------------------------------------

let queue: Promise<unknown> = Promise.resolve();
let askAgain: ReturnType<typeof setTimeout> | null = null;
/** One at a time, in the order asked: an answer's removal never overtakes its write. False when it failed. */
function onDisk<T>(work: () => Promise<T>): Promise<{ value: T } | null> {
    if (!browserDisk) return Promise.resolve(null);
    const mine = queue.then(work).then(value => ({ value }), () => {
        // Just after its rest, so that it is asked and not turned away.
        askAgain ??= setTimeout(() => { askAgain = null; void readAnswers(); }, REST_MS + 500);
        return null;
    });
    queue = mine;
    return mine;
}

/** Done once everything asked of the disk so far is on it, or has failed. */
export const diskDone = async (): Promise<void> => { await queue; };

/**
 * Write an answer down, or write it again as it is now. True once it is on
 * this device; false when the device would not take it, and then it lasts as
 * long as the page. The first copy is written before this returns.
 */
export async function writeAnswer(answer: WaitingAnswer): Promise<boolean> {
    // Given again after a refusal, under the same name.
    forgotten.delete(answer.id);
    held.set(answer.id, answer);
    const text = spill(answer);
    if (text === null) loose.add(answer.id);
    // Only now: a screen that hears of it asks at once whether it is stored.
    publish();
    const stored = await onDisk(() => browserDisk!.put(answer));
    if (stored) onStorage(answer.id);
    // Unless there was room by the time a read tried again.
    else if (loose.has(answer.id)) { onlyHere.add(answer.id); publish(); }
    if (stored) letGo(answer.id, text ?? JSON.stringify(answer));
    ping();
    return !!stored || !loose.has(answer.id);
}

/** It does not depend on this page any more, nor on the list of an earlier build. */
function onStorage(id: string): void {
    leaveOldList(id);
    const news = loose.delete(id);
    if (onlyHere.delete(id) || news) publish();
}

/** Off this page. */
function drop(id: string): void {
    forgotten.add(id);
    loose.delete(id);
    onlyHere.delete(id);
    fresh.delete(id);
    savedMeanwhile.delete(id);
    if (held.delete(id)) publish();
}

/** What is behind a forgotten answer on the disk waits for its `after`, and not longer than this. */
const AFTER_MS = 1_000;
/**
 * The server has it, or it is not wanted any more. This page knows it no longer
 * from now on. The storages let go of it once `after` is done, and not at all
 * when that fails: the next page then sends it again, which the server counts once.
 */
export async function forgetAnswer(id: string, after: Promise<unknown> | null = null): Promise<void> {
    drop(id);
    if (!after) {
        // At once, so that `diskDone` waits for it.
        unspill(id);
        leaveOldList(id);
        await onDisk(() => browserDisk!.remove(id));
        return ping();
    }
    const text = firstCopy(id);
    const done = after.then(() => {
        if (text !== null) unspill(id, text);
        leaveOldList(id);
        return true;
    }, () => false);
    const went = await onDisk(async () => {
        const may = await Promise.race([done, new Promise<null>(ok => setTimeout(() => ok(null), AFTER_MS))]);
        if (may) await browserDisk!.remove(id);
        return may;
    });
    if (went?.value === null && await done) await onDisk(() => browserDisk!.remove(id));
    ping();
}

/** Put these on the disk, as they are by then. The first it refuses ends it: `onDisk` asks again later. */
async function putLeft(ids: string[]): Promise<void> {
    for (const id of ids) {
        const answer = held.get(id);
        if (!answer) continue;
        const text = JSON.stringify(answer);
        if (!await onDisk(() => browserDisk!.put(answer))) return;
        letGo(id, text);
        onStorage(id);
    }
}

/** Saved by another tab while on their first send from here, which may bring a word of its own. */
const savedMeanwhile = new Map<string, WaitingAnswer>();
/** Such a one, once its first send is over; not one taken back since. */
export const heardSaved = (id: string): WaitingAnswer | undefined => savedMeanwhile.get(id);

const saves = new Set<(answer: WaitingAnswer) => void>();
/** Told of an answer that waited on this page too and that another tab has brought to the server. */
export function onSavedElsewhere(fn: (answer: WaitingAnswer) => void): () => void {
    saves.add(fn);
    return () => { saves.delete(fn); };
}

const refusals = new Set<(answer: WaitingAnswer) => void>();
/** Told of an answer that waited on this page too and that another tab has heard refused. */
export function onRefusedElsewhere(fn: (answer: WaitingAnswer) => void): () => void {
    refusals.add(fn);
    return () => { refusals.delete(fn); };
}

/** The disk could not be read: what it holds is not known here. */
let unread = false;
const readers = new Set<() => void>();
/** Told of answers a read has found that no page is sending: a disk that could not be read has been, or a tab of an earlier build kept some. */
export function onFoundMore(fn: () => void): () => void {
    readers.add(fn);
    return () => { readers.delete(fn); };
}

const newcomers = new Set<() => void>();
/** Told when this page has read an answer it did not hold: another tab was given it. */
export function onGivenElsewhere(fn: () => void): () => void {
    newcomers.add(fn);
    return () => { newcomers.delete(fn); };
}

/** Read what every tab has written. Answers held by a disk that would not be read now stay as they were. */
export async function readAnswers(): Promise<void> {
    mendCleared();
    const taken = takeOldList();
    const stored = await onDisk(() => browserDisk!.all());
    // It may have come while the disk was being read.
    mendCleared();
    // Written nowhere when it was given: there may be room now.
    for (const id of loose) {
        const a = held.get(id);
        if (a && spill(a) !== null) { loose.delete(id); onlyHere.delete(id); }
    }
    const found = new Map<string, WaitingAnswer>();
    for (const a of stored ? stored.value.filter(isAnswer) : browserDisk ? every : []) found.set(a.id, a);
    for (const a of spilled()) found.set(a.id, a);
    for (const id of [...loose, ...inOldList]) { const a = held.get(id); if (a) found.set(id, a); }
    for (const id of forgotten) found.delete(id);
    const refused = [...found.values()].filter(a => a.refused !== undefined && held.has(a.id) && held.get(a.id)!.refused === undefined);
    const news = [...found.values()].some(a => a.refused === undefined && !held.has(a.id));
    held.clear();
    for (const [id, a] of found) held.set(id, a);
    publish();
    if (news) for (const l of newcomers) l();
    for (const a of refused) for (const l of refusals) l(a);
    // Left in localStorage by a page that was closed, or by a disk that failed,
    // which may not have had the room there either.
    if (stored) void putLeft([...new Set([...spilled().map(a => a.id), ...loose, ...inOldList])]);
    const atLast = unread && !!stored;
    unread = !stored && !!browserDisk;
    if (atLast || taken) for (const l of readers) l();
}

// ---- the list of earlier builds ---------------------------------------------------

// Oldest first, with no time on any of them: their order is all there is to say
// which came last. A tab of such a build may still be open and add to it.
interface OldAnswer { kind?: unknown; id?: unknown; payload?: Record<string, unknown>; shown?: unknown; nodeId?: unknown; [k: string]: unknown }

/** An answer an earlier build kept, as the request it was going to be. Its place in the order is the caller's to give. */
function fromOldList(a: OldAnswer): Omit<WaitingAnswer, 'seq'> | null {
    if (typeof a?.id !== 'string' || !a.id) return null;
    const base = { id: a.id, method: 'POST' as const };
    if (a.kind === 'feed' && a.payload && typeof a.payload === 'object' && typeof a.payload.key === 'string') {
        return { ...base, kind: 'feed', path: '/feed/consume', body: { ...a.payload, attemptId: a.id }, subject: `feed:${a.payload.key}`, ...(a.shown === undefined ? {} : { shown: a.shown }) };
    }
    if (a.kind === 'drill' && Number.isInteger(a.nodeId)) {
        const { kind: _kind, id, nodeId, tries: _tries, ...round } = a;
        return { ...base, kind: 'drill', path: `/nodes/${nodeId}/mastery/drill`, body: { ...round, attemptId: id }, subject: `drill:${id}` };
    }
    return null;
}

function oldList(): OldAnswer[] {
    const list: unknown = JSON.parse(window.localStorage.getItem(OLD_LIST) ?? '[]');
    return Array.isArray(list) ? list : [];
}

function writeOldList(list: OldAnswer[]): void {
    if (list.length) window.localStorage.setItem(OLD_LIST, JSON.stringify(list));
    else window.localStorage.removeItem(OLD_LIST);
}

/** The disk has it, or the server does. */
function leaveOldList(id: string): void {
    if (!inOldList.delete(id)) return;
    try { writeOldList(oldList().filter(old => old?.id !== id)); } catch { /* found there again, it is sent again and counted once */ }
}

/**
 * Move the old list over: an answer is written here before it is taken from
 * there. One there is no room for a second time stays in it until the disk has
 * it, and so do those after it: what is in there next time is given its place
 * then, behind all that has moved. True when it held any this page did not know.
 */
function takeOldList(): boolean {
    let news = false;
    inOldList.clear();
    try {
        let left = oldList();
        const wanted = new Map<string, WaitingAnswer>();
        for (const old of left) {
            const made = fromOldList(old);
            if (!made || forgotten.has(made.id)) continue;
            const known = held.get(made.id);
            const answer = known ?? { ...made, seq: nextSeq() };
            if (!known) { held.set(answer.id, answer); news = true; }
            wanted.set(answer.id, answer);
            inOldList.add(answer.id);
        }
        // What has moved makes room for the next.
        while (left.length) {
            const before = left.length;
            let full = false;
            left = left.filter((old) => {
                const id = old?.id as string;
                if (forgotten.has(id)) return false;
                if (wanted.has(id) && !full) full = spill(wanted.get(id)!) === null;
                return !wanted.has(id) || full;
            });
            if (left.length === before) break;
            writeOldList(left);
            const still = new Set(left.map(old => old?.id));
            for (const id of wanted.keys()) if (!still.has(id)) inOldList.delete(id);
        }
    } catch { /* unreadable: it stays where it is */ }
    return news;
}

// ---- reading ----------------------------------------------------------------------

/** Every answer the server does not have, in the order given: being sent, waiting, refused. */
export const allAnswers = (): readonly WaitingAnswer[] => every;
/** The answers that wait: not the one being sent for the first time, nor one refused. */
export const waitingAnswers = (): readonly WaitingAnswer[] => unsent;
/** The answers saved after they had waited, as far as a screen may still say so (`noteGiven`). */
export const savedAnswers = (): readonly SavedAnswer[] => late;
/** This device would not store it: it lasts as long as the page. */
export const isOnlyHere = (id: string): boolean => onlyHere.has(id);
/** A copy of it is known to be in one of this device's storages. One that is slow to say so is not counted yet. */
export const isStored = (id: string): boolean => !loose.has(id);
/** Is it still to be sent? One can be taken back while a pass is on its way to it. */
export const isHeld = (id: string): boolean => held.has(id);
/** The number after the last one given. */
export function nextSeq(): number {
    // Before the number is written, for it would hide the clearing.
    if (mendCleared()) readSoon();
    // Without a storage those held say it.
    let last = seen;
    for (const a of held.values()) last = Math.max(last, a.seq);
    try { window.localStorage.setItem(LAST_SEQ, String(last + 1)); seen = last + 1; } catch { /* the same */ }
    return last + 1;
}

// ---- the site's data is cleared under an open page ----------------------------------

/** `LAST_SEQ` as this page last found it in localStorage, or put it there. Nothing in the app lowers it. */
let seen = 0;
/** `CLEARED` as this page last found it, or put it there. */
let mark: string | null = null;
let clearedAt = -Infinity;
/** The disk may be cleared a moment after localStorage: for so long the first copies stay. */
const CLEARING_MS = 10_000;
let whenOver: ReturnType<typeof setTimeout> | null = null;
/** What went to the disk in that time may be gone with the rest, so it is looked at once more. */
function clearing(): void {
    clearedAt = performance.now();
    if (whenOver) clearTimeout(whenOver);
    whenOver = setTimeout(() => { whenOver = null; void readAnswers(); }, CLEARING_MS + 500);
}

/**
 * What this page holds may be in no storage now: into localStorage with it. A
 * copy that is there may be another tab's, and newer. One another tab has sent
 * meanwhile is sent again and counted once.
 */
function writeAllDown(): void {
    clearing();
    for (const a of held.values()) if (!hasFirstCopy(a.id) && spill(a) === null) loose.add(a.id);
}

/**
 * Has the site's data been cleared, and nobody seen to it? A browser need not
 * say so, but the number is lower than it was, or gone. It is put back before
 * anything else is written: a second tab must not find it too low as well, or
 * the two would wake each other without end. That tab may hold answers this one
 * has not read, and the disk may still be cleared under both: the mark tells it.
 */
function mendCleared(): boolean {
    let last: number, left: string | null;
    // No storage: nothing was cleared.
    try { last = Number(window.localStorage.getItem(LAST_SEQ)) || 0; left = window.localStorage.getItem(CLEARED); } catch { return false; }
    if (last < seen) {
        left = String(Date.now());
        // Without room for them this is not asked again.
        try { window.localStorage.setItem(CLEARED, left); window.localStorage.setItem(LAST_SEQ, String(seen)); } catch { seen = last; }
    } else {
        seen = last;
        if (left === mark) return false;
    }
    mark = left;
    writeAllDown();
    return true;
}

let soon: ReturnType<typeof setTimeout> | null = null;
function readSoon(): void {
    soon ??= setTimeout(() => { soon = null; void readAnswers(); }, 50);
}

/** `id` is on its first send, or no longer. */
export function onFirstSend(id: string, now: boolean): void {
    if (now) { fresh.add(id); return; }
    if (fresh.delete(id)) publish();
}

export const isFirstSend = (id: string): boolean => fresh.has(id);

export function onAnswersChange(fn: () => void): () => void {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
}

/**
 * What `read` makes of the waiting answers, live, and of those saved since that
 * had waited (`noteSaved`). It must return the same value for the same answers.
 */
export function useWaiting<T>(read: (answers: readonly WaitingAnswer[], saved: readonly SavedAnswer[]) => T): T {
    const now = () => read(unsent, late);
    return useSyncExternalStore(onAnswersChange, now, now);
}

/** Kinds the learner is told nothing of, stored or refused: a round of guesses, or minutes, that count nowhere. */
export const QUIET: ReadonlySet<WaitingAnswer['kind']> = new Set<WaitingAnswer['kind']>(['pre-questions', 'study-time']);

/**
 * How many answers a learner would count in it. None in a lesson read to its
 * end or a rating taken back; in a mastery check or a drill, which wait as one,
 * each of its questions: "1 answer" after a check of eight read as seven lost.
 */
export function answersIn({ kind, body }: WaitingAnswer): number {
    if (QUIET.has(kind) || kind === 'undo' || (kind === 'feed' && body.kind === 'lesson')) return 0;
    const { review, unscored, total } = body as { review?: unknown[]; unscored?: unknown[]; total?: number };
    const questions = kind === 'check' ? (review?.length ?? 0) + (unscored?.length ?? 0) : kind === 'drill' ? total : 1;
    return questions || 1;
}
/** How many answers wait, live. */
export const useAnswersWaiting = (): number => useWaiting(countAnswers);
export const countAnswers = (waiting: readonly WaitingAnswer[]): number => waiting.reduce((all, a) => all + answersIn(a), 0);

/** Is there an answer that closing this page would lose, one on its first send included? */
export function useMustStay(): boolean {
    const now = () => lostWithPage().some(a => !QUIET.has(a.kind));
    return useSyncExternalStore(onAnswersChange, now, now);
}

/** Done once this device's answers have been read at the start of the page. */
export let answersRead: Promise<void> = Promise.resolve();
/** The same for a screen, which a database that is slow to answer does not keep waiting. */
export const answersKnown = (): Promise<void> => Promise.race([answersRead, new Promise<void>(ok => setTimeout(ok, 1_000))]);

if (typeof window !== 'undefined') {
    // What localStorage holds is known at once, so a card mounted in the first
    // render already shows its answer.
    takeOldList();
    try { mark = window.localStorage.getItem(CLEARED); } catch { /* no storage */ }
    if (Date.now() - Number(mark) < CLEARING_MS) clearing();
    for (const a of spilled()) held.set(a.id, a);
    publish();
    answersRead = readAnswers();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && mendCleared()) readSoon(); });
    window.addEventListener('storage', (e) => {
        // Cleared, whatever the number says: a full storage may never have held it.
        if (e.key === null) { mendCleared(); writeAllDown(); }
        else if (e.key !== PING && e.key !== OLD_LIST && e.key !== CLEARED && !e.key.startsWith(PREFIX)) return;
        const saved = held.get(e.key === PING ? e.newValue?.split(' ')[1] ?? '' : '');
        if (saved && fresh.has(saved.id)) savedMeanwhile.set(saved.id, saved);
        else if (saved) {
            noteSaved(saved);
            // That tab takes it out of the storages.
            drop(saved.id);
            for (const l of saves) l(saved);
        }
        readSoon();
    });
}
