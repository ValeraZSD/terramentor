// Gives an answer to the server, now or when it can be reached.
//
// `giveAnswer` is what a screen calls: the answer is written down and sent in
// the same moment. It resolves with the server's reply, or, when that does not
// come soon, with the word that the answer waits; the screen goes on either
// way. `sendWaiting` sends what waits, one answer per request, in the order
// they were given.
//
// What a reply means is said by one header (server/answerTime.js):
//
//   recorded   the answer is forgotten here
//   refused    the learner is told, once. Its card or topic may come back out of
//              the bin, so each start of the page asks once more, for a month
//   anything else, no reply, a password asked for, a hotel's sign-in page: it
//   waits. There is no last try and no age at which one is given up.
//
// One tab sends at a time where the browser can arrange that. Where it cannot
// an answer may go twice, which the server counts once.
import { api, newAttemptId } from '../api';
import { isUnreached, onServerReachChange, serverDown } from '../utils/serverReach';
import {
    allAnswers, answersRead, diskDone, forgetAnswer, hasFirstCopy, heardSaved, isFirstSend, isHeld, isOnlyHere, nextSeq, noteGiven, noteSaved, onFirstSend, onFoundMore, onGivenElsewhere, onRefusedElsewhere, onSavedElsewhere, ping, QUIET, readAnswers, waitingAnswers, writeAnswer,
    type WaitingAnswer,
} from './answerStore';
import { lastClockReading } from './serverClock';

/** An answer as a screen gives it. The rest of a `WaitingAnswer` is filled in here. */
export type NewAnswer = Pick<WaitingAnswer, 'kind' | 'method' | 'path' | 'body' | 'subject'>
    & Partial<Pick<WaitingAnswer, 'id' | 'at' | 'node' | 'card' | 'shown'>>;

/** The server's reply (without one when it came apart on the way), or: it waits. `stored` false: only as long as this page is open. */
export type Given<T> = { saved: true; reply?: T } | { saved: false; stored: boolean };

/** What became of an answer. `watched`: the screen that gave it was still waiting for the reply. */
export interface Settled { answer: WaitingAnswer; outcome: 'recorded' | 'refused'; watched: boolean; reply?: unknown; error?: unknown }

/** How long a screen waits for a server that is silent. */
const PATIENCE_MS = 2_500;
/** Longest pause between two tries, for one answer or for all. */
const LONGEST_PAUSE_MS = 10 * 60_000;
/** After so many tries the learner is told that a server which is there does not write: half a minute of pauses, less where a sign of a better connection cuts them short. */
const STUCK_AFTER = 4;
/** How long a refused answer is asked about again. */
const REFUSED_FOR_MS = 30 * 24 * 60 * 60_000;
const pause = (failures: number) => Math.min(LONGEST_PAUSE_MS, 5_000 * 2 ** Math.max(0, failures - 1));
/** From this version of its list on, a server knows an answer of this kind that comes late (`answerTimes` of /api/build). */
const KNOWN_FROM: Partial<Record<WaitingAnswer['kind'], number>> = { rating: 2, undo: 2 };
const NEWEST = 2;

const listeners = new Set<(s: Settled) => void>();
/** Told once for every answer that is settled, whichever screen or pass sent it. */
export function onAnswerSettled(fn: (s: Settled) => void): () => void {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
}

let journal: ((answer: WaitingAnswer) => Promise<unknown> | null) | null = null;
/**
 * Writes down an answer the server has taken, for the copies here that were
 * made before it (`courses.ts`), or null: nothing to write. The answer leaves
 * this device's store only then: a page closed in between, or a write that
 * failed, would show it as not given.
 */
export function setJournal(fn: typeof journal): void {
    journal = fn;
}

const unkept = new Set<(answer: WaitingAnswer) => void>();
/** Told of an answer that waits and that this device has refused to store: it lasts as long as the page. */
export function onAnswerUnkept(fn: (answer: WaitingAnswer) => void): () => void {
    unkept.add(fn);
    return () => { unkept.delete(fn); };
}

const stuck = new Set<() => void>();
let toldStuck = false;
/** Told once by a page: the server is there, and has failed on the same answer again and again. */
export function onAnswersStuck(fn: () => void): () => void {
    stuck.add(fn);
    return () => { stuck.delete(fn); };
}

const over = new Set<() => void>();
/** Something was sent, or everything was to be tried at once, and nobody was told that it is over. */
let owed = false;
/**
 * Told when what waited has had its turn: some of it is with the computer now,
 * or the computer is back and was asked. Whoever counts answers reads again
 * then: a number the computer gave before does not have them.
 */
export function onWaitingSent(fn: () => void): () => void {
    over.add(fn);
    return () => { over.delete(fn); };
}
/** Does something still wait that such a number has in it? */
export const answersToSend = (): boolean => waitingAnswers().some(a => !QUIET.has(a.kind));
function sayOver(): void {
    if (!owed || running || serverDown()) return;
    owed = false;
    for (const l of over) try { l(); } catch (e) { console.error('[answers] a listener failed:', e); }
}
/** One that waited is settled. Those of a round are told together, as it ends. */
function wentLate({ kind }: WaitingAnswer): void {
    if (QUIET.has(kind)) return;
    owed = true;
    if (!answersToSend()) queueMicrotask(sayOver);
}

// ---- one send -------------------------------------------------------------------

function headerOf(a: WaitingAnswer): string {
    return JSON.stringify({ id: a.id, at: a.at, sent: Date.now(), contact: a.contact, offset: a.offset, node: a.node, card: a.card });
}

let known = 0;
/**
 * The version of the server's list, or null when it did not say. One that
 * knows less than this page is asked again each time: it may have been updated
 * since. A reply that is not about a build is not from the server.
 */
async function answerTimes(): Promise<number | null> {
    if (known >= NEWEST) return known;
    try {
        const build = await api.getBuild();
        return 'buildId' in build ? known = build.answerTimes ?? 0 : null;
    } catch {
        return null;
    }
}

/** `wait`: this one, not yet. `stop`: none of them now. */
type Sent = { outcome: 'recorded'; reply?: unknown } | { outcome: 'refused'; error: unknown } | { outcome: 'wait' } | { outcome: 'stop' };

async function send(a: WaitingAnswer, keepalive = false): Promise<Sent> {
    let word: string | null = null;
    let reply: unknown;
    let error: unknown = null;
    try {
        reply = await api.sendAnswer(a, headerOf(a), (said) => { word = said; }, keepalive);
    } catch (e) {
        error = e ?? new Error('');
    }
    // The word is in the head of the reply: with it, a body that did not arrive changes nothing.
    if (word === 'recorded') return { outcome: 'recorded', reply };
    if (word === 'refused') return { outcome: 'refused', error: error ?? new Error('') };
    if (error === null) {
        // Taken, by a server from before it said so. One that does say it and
        // did not has something else between it and this page.
        const version = await answerTimes();
        return version !== null && version < (KNOWN_FROM[a.kind] ?? 1) ? { outcome: 'recorded', reply } : { outcome: 'wait' };
    }
    const status = (error as { status?: number }).status ?? 0;
    const silent = isUnreached(error) || (error as { timedOut?: boolean }).timedOut === true;
    // Silence, a password to be typed first, or a request to slow down: the same would meet every other answer.
    return { outcome: silent || status === 401 || status === 403 || status === 429 ? 'stop' : 'wait' };
}

/** Out of the store before anyone is told: whoever is told may read it. The disk follows (`diskDone`). */
function settle(answer: WaitingAnswer, sent: Sent, watched: boolean): void {
    if (sent.outcome !== 'recorded' && sent.outcome !== 'refused') return;
    refusedMeanwhile.delete(answer.id);
    // Taken back while it was on its way, or another tab has heard and said the
    // same. What another tab says of one on its first send is left to this word.
    if (!isHeld(answer.id) && !isFirstSend(answer.id)) return;
    if (sent.outcome === 'refused') askedAgain.add(answer.id);
    // Before it is off the disk: a tab that no longer finds it there has to know why.
    else if (!watched) { noteSaved(answer); ping(answer.id); }
    if (sent.outcome === 'recorded') void forgetAnswer(answer.id, journal?.(answer));
    else if (watched || QUIET.has(answer.kind)) void forgetAnswer(answer.id);
    else void writeAnswer({ ...answer, refused: messageOf(sent.error), refusedKey: keyOf(sent.error), refusedAt: Date.now() });
    tell({ answer, watched, ...sent });
}

function tell(settled: Settled): void {
    if (!settled.watched) wentLate(settled.answer);
    for (const l of listeners) try { l(settled); } catch (e) { console.error('[answers] a listener failed:', e); }
}

/** Refused in another tab while this one was sending them too. */
const refusedMeanwhile = new Map<string, WaitingAnswer>();
/** This tab's own send of it has ended without a word: then the other tab's is the only one. True when there was one. */
function hearMeanwhile(id: string): boolean {
    const answer = refusedMeanwhile.get(id);
    if (!answer || sending.has(id)) return false;
    refusedMeanwhile.delete(id);
    // Taken back since.
    if (!isHeld(id)) return false;
    askedAgain.add(id);
    tell({ answer, outcome: 'refused', watched: false, error: Object.assign(new Error(answer.refused), { data: { messageKey: answer.refusedKey } }) });
    return true;
}

/** The same for one that another tab has brought to the server. */
function hearSaved(id: string): void {
    const answer = heardSaved(id);
    if (!answer) return;
    noteSaved(answer);
    void forgetAnswer(id, journal?.(answer));
    tell({ answer, outcome: 'recorded', watched: false });
}

/** The server has this one: it said so to another request, while the send of it is still without a word. */
export function takenMeanwhile(id: string): void {
    const answer = allAnswers().find(a => a.id === id && a.refused === undefined);
    if (answer) settle(answer, { outcome: 'recorded' }, false);
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : '') || 'refused';
/** What a screen tells one refusal from another by (`isCardGone`). */
const keyOf = (e: unknown) => (e as { data?: { messageKey?: string } } | null)?.data?.messageKey;

/** Answers this page is sending now, so that a pass leaves them alone. */
const sending = new Set<string>();

/** First sends under way (`giveAnswer`): a pass skips those. */
const firstSends = new Set<Promise<unknown>>();
/** Ends when none is. */
export async function firstSendsOver(): Promise<void> {
    while (firstSends.size) await Promise.allSettled([...firstSends]);
}

/** What `work` comes to, or `late` when that takes longer than a screen waits. */
const inTime = <T, L>(work: Promise<T>, late: () => L): Promise<T | L> =>
    Promise.race([work, new Promise<L>(ok => setTimeout(() => ok(late()), PATIENCE_MS))]);

/**
 * Give an answer. It is in localStorage and on its way before this returns to
 * the event loop, so a page that closes the next moment has done both. (Where
 * localStorage takes nothing, the disk has it moments later.) Throws only what
 * the server said when it refuses the answer while the screen is waiting; the
 * answer is then not kept, for the learner is there to give another.
 */
export async function giveAnswer<T>(given: NewAnswer, { keepalive = false } = {}): Promise<Given<T>> {
    const answer: WaitingAnswer = {
        ...given,
        id: given.id ?? newAttemptId(),
        seq: nextSeq(),
        at: given.at ?? Date.now(),
        ...lastClockReading(),
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
    noteGiven(answer);
    const down = serverDown();
    if (!down) onFirstSend(answer.id, true);
    const written = writeAnswer(answer);
    // A disk that is slow to say so does not keep the learner: the first copy is there.
    const stored = inTime(written, () => hasFirstCopy(answer.id));
    const waits = async (): Promise<Given<T>> => {
        // Said once the device has refused it. One that is slow may store it yet.
        if (!QUIET.has(answer.kind)) void written.then(() => { if (isOnlyHere(answer.id)) for (const l of unkept) l(answer); });
        return { saved: false, stored: await stored };
    };
    if (down) return waits();
    sending.add(answer.id);
    let watched = true;
    const whole = send(answer, keepalive).then((sent) => {
        sending.delete(answer.id);
        settle(answer, sent, watched);
        onFirstSend(answer.id, false);
        // This one was lost on its way, or it went, and so may those that wait.
        if (waitingAnswers().length) void sendWaiting();
        return sent;
    }).finally(() => { firstSends.delete(whole); });
    firstSends.add(whole);
    const sent = await inTime(whole, () => null);
    watched = false;
    if (sent?.outcome === 'recorded') return { saved: true, reply: sent.reply as T };
    if (sent?.outcome === 'refused') throw sent.error;
    onFirstSend(answer.id, false);
    const waiting = await waits();
    // Once the screen has this, or it would hear what became of the answer before it knows that it waits.
    setTimeout(() => hearSaved(answer.id));
    void whole.then(() => setTimeout(() => hearMeanwhile(answer.id)));
    return waiting;
}

// ---- what waits -----------------------------------------------------------------

const failures = new Map<string, number>();
const notBefore = new Map<string, number>();
/** Answers this page has heard refused: it asks no more about them. The next start does, for a topic may have come back out of the bin. */
const askedAgain = new Set<string>();
let stops = 0;
/** How often everything was to be tried at once (`sendNow`). */
let nows = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

function again(inMs: number): void {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void sendWaiting(); }, inMs);
}

async function pass(): Promise<void> {
    await readAnswers();
    if (!allAnswers().length) return;
    const version = await answerTimes();
    const heldBack = new Set<string>();
    let next = Infinity;
    for (const { id } of allAnswers()) {
        if (serverDown()) return;
        // As it is by now: one may have been sent, refused or dropped while those before it were on their way.
        const a = allAnswers().find(held => held.id === id);
        if (!a || (a.refused !== undefined && askedAgain.has(id))) continue;
        const wait = (notBefore.get(a.id) ?? 0) - Date.now();
        if (wait > 0) next = Math.min(next, wait);
        // One the learner has already been told of holds nobody back.
        const holds = a.refused === undefined;
        if (wait > 0 || sending.has(a.id) || heldBack.has(a.subject) || version === null || version < (KNOWN_FROM[a.kind] ?? 1)) {
            if (holds) heldBack.add(a.subject);
            continue;
        }
        sending.add(a.id);
        const asOf = nows;
        const sent = await send(a).finally(() => sending.delete(a.id));
        if (sent.outcome === 'stop') { hearMeanwhile(a.id); again(pause(++stops)); return; }
        stops = 0;
        if (sent.outcome === 'wait') {
            if (hearMeanwhile(a.id)) continue;
            const n = (failures.get(a.id) ?? 0) + 1;
            failures.set(a.id, n);
            // The computer came back while this try was failing: the round after this one tries again, without a pause.
            if (asOf === nows) {
                notBefore.set(a.id, Date.now() + pause(n));
                next = Math.min(next, pause(n));
            }
            if (holds) heldBack.add(a.subject);
            // One this device could not store has said so already.
            if (n >= STUCK_AFTER && holds && !toldStuck && !QUIET.has(a.kind) && !isOnlyHere(a.id)) {
                toldStuck = true;
                for (const l of stuck) l();
            }
            continue;
        }
        // Refused before and refused again: nothing new to say, and after so long nothing to wait for.
        if (sent.outcome === 'refused' && a.refused !== undefined) {
            askedAgain.add(a.id);
            if (Date.now() - (a.refusedAt ?? Infinity) > REFUSED_FOR_MS) void forgetAnswer(a.id);
            continue;
        }
        settle(a, sent, false);
    }
    if (version === null || version < NEWEST) again(pause(++stops));
    else if (next < Infinity) again(next);
}

/** Run `work` while no other tab does the same. One that keeps the others waiting this long is asleep, or has much to send: then both send, and the server counts once. */
async function alone(work: () => Promise<void>): Promise<void> {
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
    if (!locks) return work();
    const patience = new AbortController();
    const waited = setTimeout(() => patience.abort(), 20_000);
    try {
        await locks.request('terramentor-answers', { signal: patience.signal }, () => { clearTimeout(waited); return work(); });
    } catch (e) {
        if (!patience.signal.aborted) throw e;
        await work();
    } finally {
        clearTimeout(waited);
    }
}

let running: Promise<void> | null = null;
let more = false;

/** Send every answer that waits. Asked while it runs, it runs once more: an answer may have come after it had looked. */
export function sendWaiting(): Promise<void> {
    if (running) { more = true; return running; }
    const run = async () => {
        do {
            more = false;
            if (serverDown()) return;
            // The next tab reads the disk: what was sent has to be off it by then.
            await alone(async () => { await pass(); await diskDone(); });
        } while (more);
    };
    running = run().catch((e) => { console.error('[answers] sending failed:', e); again(pause(++stops)); }).finally(() => { running = null; sayOver(); });
    return running;
}

/** Something changed for the better: what waits is tried now, whatever pause it was in. Ends when each had its try. */
export async function sendNow(): Promise<void> {
    nows++;
    notBefore.clear();
    if (answersToSend()) owed = true;
    if (allAnswers().some(a => a.refused === undefined || !askedAgain.has(a.id))) await sendWaiting();
    // Another tab may have sent it all before this one saw that the computer is back.
    queueMicrotask(sayOver);
}

if (typeof window !== 'undefined') {
    onServerReachChange(() => { if (!serverDown()) void sendNow(); });
    window.addEventListener('online', () => void sendNow());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void sendNow(); });
    const sendRead = () => { if (allAnswers().length) void sendWaiting(); };
    void answersRead.then(sendRead);
    onFoundMore(sendRead);
    // The tab it was given in sends it. That one may be closed by now, and this
    // one may never see a sign that the computer is back, or be in a long pause.
    let looks: ReturnType<typeof setTimeout> | null = null;
    onGivenElsewhere(() => { looks ??= setTimeout(() => { looks = null; void sendWaiting(); }, pause(2)); });
    // Heard by the tab that sent it, but given here perhaps, and the learner may
    // be looking at this tab: what follows a save follows here, and the card of
    // a refused one must not look saved. A refused one that is on its way from
    // here may get its own word.
    onSavedElsewhere((answer) => {
        // It is off this page already, and that tab may still be writing it down, or fail to.
        journal?.(answer)?.catch(() => { /* this page knows it all the same */ });
        tell({ answer, outcome: 'recorded', watched: false });
    });
    onRefusedElsewhere((answer) => { refusedMeanwhile.set(answer.id, answer); hearMeanwhile(answer.id); });
}
