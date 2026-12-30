// The page's side of the study engine (src/offline/engine): starts its Worker
// over the courses this device keeps, gives it every answer the copies do not
// have, then asks it. Null, whatever went wrong, means "only the computer can",
// and the page is where it would be without a course.
//
// One at a time, in the order asked: a request sees every answer given before
// it. The worker is thrown away, never mended, when what it was started with
// is no longer so: another copy, or an answer that was not to count after all.
//
// Filling its database is most of a start. So it is filled while the computer is
// there, once the copies have come to rest, and kept (courses.ts): a start
// without the computer opens it, however many courses there are.
import { onServerReachChange, serverDown } from '../utils/serverReach';
import { allAnswers, answersKnown, type WaitingAnswer } from './answerStore';
import { engineFiles } from '../sw-register';
import { coursesOpen, dropFilled, engineStart, FILES, heldCourses, isUnfilled, journalAnswers, keepFilled, onCoursesChange, type Filled } from './courses';
import { lookForFiles } from './media';

export interface DeviceRequest {
    method: string; url: string; headers?: Record<string, string>; body?: unknown;
    /** An answer the computer has taken: it counts here as far as this device can count it. */
    recorded?: boolean;
}
export interface DeviceReply { status: number; headers: Record<string, string>; text: string }

/** Far past the slowest seen: then it hangs. */
const START_MS = 60_000;
const REPLY_MS = 30_000;
/** Its files are on this device. One the browser has cleared may still come from the computer, unless that is silent. */
const FILE_MS = 10_000;
/** How long it stays unasked while the computer is there, which may be for a moment. */
const LINGER_MS = 2 * 60_000;
/** How long the copies are left to change before a database is filled from them. */
const AT_REST_MS = 20_000;

interface Engine {
    /** What it was started with. */
    key: string;
    worker: Worker;
    ask(request: DeviceRequest): Promise<DeviceReply | null>;
    /** The answers it has been given, and what it said to those the computer had not taken: null, only that can say. */
    given: Map<string, DeviceReply | null | undefined>;
}

let engine: Engine | null = null;
/** Started twice with this, it failed twice. Until the computer comes or goes: what was missing may have come from it. */
let hopeless = '';
let failures = 0;
/** Did the last one start, and take every answer? What fails after that is one request's. */
let up = false;
/** Was the last one given a database that was filled before? */
let filledBefore = false;
/** What the last one filled is on its way to the disk. */
let keeping: Promise<void> = Promise.resolve();

function stop(): void {
    engine?.worker.terminate();
    engine = null;
}

const within = <T>(work: Promise<T>, ms: number, what: string): Promise<T> => new Promise((ok, bad) => {
    const timer = setTimeout(() => bad(new Error(`The study engine did not ${what}`)), ms);
    work.then(ok, bad).finally(() => clearTimeout(timer));
});

/** From this device, which may be long about it. The computer is asked only for one that is not here. */
async function fileOf(url: string): Promise<ArrayBuffer | null> {
    const kept = await within(caches.match(url, { cacheName: FILES, ignoreVary: true }), START_MS, 'find its file');
    const res = kept ?? await fetch(url, { signal: AbortSignal.timeout(FILE_MS) }).catch(() => null);
    return res?.ok ? res.arrayBuffer() : null;
}

/** The engine by name: another with every change of it. In development its files keep their names, so there it is another on every page. */
const nameOf = (files: readonly string[]) => (files[0].startsWith('/@') ? `${performance.timeOrigin}` : files.join());

async function start(key: string): Promise<Engine | null> {
    const files = engineFiles();
    if (!files) return null;
    const [from, wasm, here] = await Promise.all([
        // Of a setting two copies bring, the first counts: the one the computer was asked about last.
        // Read twice already (disk.ts): the disk's failure, not the engine's.
        engineStart([...heldCourses()].sort((a, b) => b.at - a.at), nameOf(files)).catch((e) => { console.error('[study engine] the courses could not be read:', e); return null; }),
        fileOf(files[1]),
        // Without the list, every card that asks with a picture or a sound waits.
        lookForFiles().catch(() => new Set<string>()),
    ]);
    if (!wasm) hopeless = key;
    if (!from || !wasm) return null;
    const { filled, copies, of } = from;
    filledBefore = !!filled;
    const worker = new Worker(files[0]);
    const waiting = new Map<number, { ok: (reply: DeviceReply | null) => void; bad: (e: Error) => void }>();
    let last = 0;
    const broken = new Promise<never>((_, bad) => {
        worker.onerror = (e) => { e.preventDefault(); bad(new Error(e.message || 'The study engine could not be loaded')); };
    });
    broken.catch((e) => { for (const w of waiting.values()) w.bad(e); });
    const ready = new Promise<Filled | undefined>((ok, bad) => {
        worker.onmessage = ({ data }) => {
            if (data.ready) return ok(data.filled);
            if (data.failed) return bad(new Error(data.failed));
            const asked = waiting.get(data.id);
            waiting.delete(data.id);
            if (data.error) asked?.bad(new Error(data.error));
            else asked?.ok(data.reply);
        };
    });
    worker.postMessage({ wasm, filled, copies, files: [...here] }, [wasm, ...(filled ? [filled.bytes.buffer] : [])]);
    try {
        const made = await within(Promise.race([ready, broken]), START_MS, 'start');
        if (of) keeping = keepFilled(made, of);
    } catch (e) {
        worker.terminate();
        throw e;
    }
    return {
        key, worker, given: new Map(),
        ask: (request) => within(new Promise((ok, bad) => { waiting.set(++last, { ok, bad }); worker.postMessage({ id: last, ...request }); }), REPLY_MS, 'answer'),
    };
}

/** An answer as the request it is. Only this device's clock is in it: here that is also the one that says when now is. */
const asRequest = (a: WaitingAnswer): DeviceRequest => ({
    method: a.method, url: `/api${a.path}`, body: a.body,
    headers: { 'X-Answer': JSON.stringify({ id: a.id, at: a.at, sent: Date.now(), node: a.node, card: a.card }), ...(a.zone ? { 'X-Time-Zone': a.zone } : {}) },
});

// Another engine also once pictures or sounds have come: it asks with them.
const keyOf = () => heldCourses().map(c => `${c.uuid} ${c.tag} ${c.files?.left ?? ''}`).join();

/** An engine that knows all this device knows. */
async function upToDate(): Promise<Engine | null> {
    up = false;
    await answersKnown();
    if (!coursesOpen()) { stop(); return null; }
    const key = keyOf();
    const journal = await journalAnswers();
    const waiting = allAnswers().filter(a => a.refused === undefined);
    const waits = new Set(waiting.map(a => a.id));
    const all = [...new Map([...journal, ...waiting].map(a => [a.id, a])).values()].sort((a, b) => a.seq - b.seq);
    const known = new Set(all.map(a => a.id));
    if (engine && (engine.key !== key || [...engine.given.keys()].some(id => !known.has(id)))) stop();
    if (!engine) {
        if (key === hopeless) return null;
        engine = await start(key);
    }
    for (const a of all) {
        if (!engine) return null;
        const recorded = !waits.has(a.id);
        // One that was left to the computer counts here too once that has it.
        if (engine.given.has(a.id) && !(recorded && engine.given.get(a.id) === null)) continue;
        const reply = await engine.ask({ ...asRequest(a), recorded });
        engine.given.set(a.id, recorded ? undefined : reply);
    }
    failures = 0;
    up = true;
    return engine;
}

let turn: Promise<unknown> = Promise.resolve();
/** What fails is tried once more before the next has its turn: nothing would ask again for a part of a screen that did not come. */
function inTurn<T>(work: () => Promise<T | null>): Promise<T | null> {
    const failed = async (e: unknown) => {
        console.error('[study engine]', e);
        stop();
        if (!up && ++failures >= 2) hopeless = keyOf();
        // It may be what is wrong: the next one fills its own.
        if (filledBefore && !up) await dropFilled().catch(() => { /* nor can it be read again */ });
        return null;
    };
    const mine = turn.then(work).catch(async (e) => { await failed(e); return work(); }).catch(failed);
    turn = mine;
    return mine;
}

let leaves: ReturnType<typeof setTimeout> | undefined;
function leaveSoon(): void {
    clearTimeout(leaves);
    if (!serverDown()) leaves = setTimeout(() => { void inTurn(async () => { if (!serverDown()) stop(); return null; }); }, LINGER_MS);
}

const ofEngine = (ask: (engine: Engine) => Promise<DeviceReply | null> | DeviceReply | null | undefined): Promise<DeviceReply | null> => inTurn(async () => {
    // Also asked while the computer is there, about an answer that did not take.
    leaveSoon();
    const e = await upToDate();
    return (e && await ask(e)) ?? null;
});

/** What this device can say to a request, or null. */
export const askDevice = (request: DeviceRequest): Promise<DeviceReply | null> => ofEngine(e => e.ask(request));

/** What this device makes of an answer that waits to be sent, or null: the reply its request would get. */
export const deviceTake = (id: string): Promise<DeviceReply | null> => ofEngine(e => e.given.get(id));

/** Fill a database for the next start, where that would have to. One tab does it for all. */
async function fillAhead(): Promise<void> {
    const files = engineFiles();
    if (!files || serverDown() || !coursesOpen()) return;
    await navigator.locks?.request('terramentor-engine-fill', { ifAvailable: true }, async (lock) => {
        if (!lock || !await isUnfilled(nameOf(files))) return;
        await inTurn(async () => {
            if (serverDown()) return null;
            // The one that is here has other copies.
            stop();
            engine = await start(keyOf()).catch((e) => { console.error('[study engine] no database could be filled ahead:', e); return null; });
            // The computer went meanwhile: then it is the one that is asked now.
            if (!serverDown()) stop();
            return null;
        });
        await keeping;
    });
}
let soon: ReturnType<typeof setTimeout> | undefined;
function fillSoon(): void {
    clearTimeout(soon);
    if (heldCourses().length) soon = setTimeout(() => { void fillAhead().catch((e) => { console.error('[study engine]', e); }); }, AT_REST_MS);
}

if (typeof window !== 'undefined') {
    onCoursesChange(fillSoon);
    fillSoon();
    // Started now, it is there when the first screen asks.
    const startAhead = () => { if (serverDown() && coursesOpen()) void inTurn(upToDate); };
    startAhead();
    onServerReachChange(() => {
        // What was missing may have come since: it is tried again when the computer goes, too.
        failures = 0;
        hopeless = '';
        leaveSoon();
        startAhead();
    });
}
