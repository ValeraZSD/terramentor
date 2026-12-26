// The page's side of the study engine (src/offline/engine): starts its Worker
// over the courses this device keeps, gives it every answer the copies do not
// have, then asks it. Null, whatever went wrong, means "only the computer can",
// and the page is where it would be without a course.
//
// One at a time, in the order asked: a request sees every answer given before
// it. The worker is thrown away, never mended, when what it was started with
// is no longer so: another copy, or an answer that was not to count after all.
import { onServerReachChange, serverDown } from '../utils/serverReach';
import { allAnswers, answersKnown, type WaitingAnswer } from './answerStore';
import { engineFiles } from '../sw-register';
import { courseTexts, coursesOpen, FILES, heldCourses, journalAnswers } from './courses';
import { MARK } from './fromDevice';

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
/** How long it stays after the computer is back, which may be for a moment. */
const LINGER_MS = 2 * 60_000;

interface Engine {
    /** What it was started with. */
    key: string;
    worker: Worker;
    ask(request: DeviceRequest): Promise<DeviceReply | null>;
    /** The answers it has been given, and what it said to those the computer had not taken: null, only that can say. */
    given: Map<string, DeviceReply | null | undefined>;
}

let engine: Engine | null = null;
/** Started twice with this, it failed twice. Until the computer has been back: what was missing may have come from it. */
let hopeless = '';
let failures = 0;
/** Did the last one start, and take every answer? What fails after that is one request's. */
let up = false;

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

async function start(key: string): Promise<Engine | null> {
    const files = engineFiles();
    if (!files) return null;
    const [texts, wasm] = await Promise.all([
        // Of a setting two copies bring, the first counts: the one the computer was asked about last.
        // Read twice already (disk.ts): the disk's failure, not the engine's.
        courseTexts([...heldCourses()].sort((a, b) => b.at - a.at)).catch((e) => { console.error('[study engine] the courses could not be read:', e); return null; }),
        fileOf(files[1]),
    ]);
    if (!wasm) hopeless = key;
    if (!texts || !wasm) return null;
    const worker = new Worker(files[0]);
    const waiting = new Map<number, { ok: (reply: DeviceReply | null) => void; bad: (e: Error) => void }>();
    let last = 0;
    const broken = new Promise<never>((_, bad) => {
        worker.onerror = (e) => { e.preventDefault(); bad(new Error(e.message || 'The study engine could not be loaded')); };
    });
    broken.catch((e) => { for (const w of waiting.values()) w.bad(e); });
    const ready = new Promise<void>((ok, bad) => {
        worker.onmessage = ({ data }) => {
            if (data.ready) return ok();
            if (data.failed) return bad(new Error(data.failed));
            const asked = waiting.get(data.id);
            waiting.delete(data.id);
            if (data.error) asked?.bad(new Error(data.error));
            else asked?.ok(data.reply);
        };
    });
    worker.postMessage({ wasm, copies: texts }, [wasm]);
    try {
        await within(Promise.race([ready, broken]), START_MS, 'start');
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

const keyOf = () => heldCourses().map(c => `${c.uuid} ${c.tag}`).join();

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
    const failed = (e: unknown) => {
        console.error('[study engine]', e);
        stop();
        if (!up && ++failures >= 2) hopeless = keyOf();
        return null;
    };
    const mine = turn.then(work).catch((e) => { failed(e); return work(); }).catch(failed);
    turn = mine;
    return mine;
}

const ofEngine = (ask: (engine: Engine) => Promise<DeviceReply | null> | DeviceReply | null | undefined): Promise<DeviceReply | null> => inTurn(async () => {
    const e = await upToDate();
    return (e && await ask(e)) ?? null;
});

/** What this device can say to a request, or null. */
export const askDevice = (request: DeviceRequest): Promise<DeviceReply | null> => ofEngine(e => e.ask(request));

/** What this device makes of an answer that waits to be sent, or null: the reply its request would get. */
export const deviceTake = (id: string): Promise<DeviceReply | null> => ofEngine(e => e.given.get(id));

/** The reply as the page reads one. It says where it is from: the computer it is not. */
export const asResponse = ({ status, headers, text }: DeviceReply, mark = '1'): Response => new Response(text, { status, headers: { ...headers, [MARK]: mark } });

if (typeof window !== 'undefined') {
    let leaves: ReturnType<typeof setTimeout> | null = null;
    onServerReachChange(() => {
        if (leaves) clearTimeout(leaves);
        // Started now, it is there when the first screen asks.
        if (serverDown()) { if (coursesOpen()) void inTurn(upToDate); return; }
        failures = 0;
        hopeless = '';
        leaves = setTimeout(() => { void inTurn(async () => { if (!serverDown()) stop(); return null; }); }, LINGER_MS);
    });
}
