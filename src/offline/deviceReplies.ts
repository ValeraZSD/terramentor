// Answers a page's reads from a course this device keeps, when the computer
// does not. `apiFetch` (src/api.ts) asks here before it sends one.
//
// The computer comes first: as long as it answers, its answer is the one shown.
// Only its silence is cut short. A request that fails at once is checked by the
// probe; one that is silent gets what a screen waits (2.5 s), and the probe the
// same. Then the line under the header goes up and this device answers, unless
// the computer is back before it can: the engine takes a while to start. A page
// that is itself the kept copy was opened after such a silence, and starts there.
import { setDeviceReplies } from '../api';
import { answeredByServer, confirmUnreachable, noteSilence, onServerReachChange, serverDown } from '../utils/serverReach';
import { coursesOpen, fromCopy, listKnown } from './courses';
import { isRead, NUMBERED_FROM, paramsOf } from './engine/reads.js';
import { askDevice } from './askEngine';
import type { DeviceRequest } from './engineClient';
import { asResponse, ONLY_HERE } from './fromDevice';

const SILENCE_MS = 2_500;
/** What was asked before may still be answered this long after the computer is back. */
const LATE_MS = 1_000;
/** A phone that has just woken may be this long about its disk. */
const LIST_LATE_MS = 30_000;
const after = <T>(ms: number, value: T): Promise<T> => new Promise(ok => setTimeout(() => ok(value), ms));

/** What this device comes to, or null as soon as the computer is back. */
const unlessBack = <T>(work: Promise<T>) => new Promise<T | null>((ok) => {
    const done = (it: T | null) => { stop(); ok(it); };
    const stop = onServerReachChange(() => { if (!serverDown()) done(null); });
    void work.then(done);
});

/** What ends a request: its caller, or this page. */
function endedWith(caller: AbortSignal | null | undefined): AbortController {
    const ends = new AbortController();
    if (caller?.aborted) ends.abort();
    caller?.addEventListener('abort', () => ends.abort(), { once: true });
    return ends;
}

function readOf(url: string, headers: Headers): DeviceRequest {
    const zone = headers.get('X-Time-Zone');
    return { method: 'GET', url, headers: zone ? { 'X-Time-Zone': zone } : {} };
}

/**
 * A check handed in here, opened from the day's list by the number it has here.
 * The computer has it under another, so it is never asked: the list is read
 * again when the learner goes back to it.
 */
const isMadeHere = (path: string) => Number(paramsOf('/api/today/sittings/:evidenceId', path)?.evidenceId) > NUMBERED_FROM;
const madeHere = async (url: string, headers: Headers) =>
    asResponse(await askDevice(readOf(url, headers)) ?? { status: 404, headers: { 'Content-Type': 'application/json' }, text: '{"error":"Not found"}' }, ONLY_HERE);

async function reply(url: string, init: RequestInit & { headers: Headers }, network: (signal: AbortSignal) => Promise<Response>): Promise<Response> {
    const request = readOf(url, init.headers);
    const caller = init.signal;
    const asked = endedWith(caller);

    let sent: Promise<Response> | null = null;
    /** True once the computer has answered `sent`, false once it has not. */
    let answered: Promise<boolean> = Promise.resolve(false);
    if (!serverDown()) {
        sent = network(asked.signal);
        answered = sent.then(answeredByServer, () => false);
        const soon = await Promise.race([answered, after(SILENCE_MS, null)]);
        if (soon || caller?.aborted) return sent;
        const gone = await Promise.race([confirmUnreachable(), answered.then(yes => (yes ? false : new Promise<never>(() => { }))), after(SILENCE_MS, true)]);
        if (!gone || caller?.aborted) return sent;
        noteSilence();
    }
    const here = await unlessBack(askDevice(request));
    if (here) {
        // A request nobody waits for would hold one of the few connections a browser opens.
        asked.abort();
        return asResponse(here);
    }
    if (!sent) return network(asked.signal);
    if (serverDown() || caller?.aborted) return sent;
    // The computer is back. If it was only slow, its answer to this comes with
    // the one that said so. If it was gone, none will, or a proxy has answered
    // for it. Asked again only once the first is ended: a browser holds back a
    // second request for the same thing.
    if (await Promise.race([answered, after(LATE_MS, false)]) || caller?.aborted) return sent;
    asked.abort();
    return network(endedWith(caller).signal);
}

// A kept page asks at once, and what it can open is known for sure a moment
// later. On a slow phone it is more than a moment: its screens load until then,
// for nothing would ask again on a page that had said it has no course.
let known: Promise<void> | null = fromCopy ? (async () => {
    const sure = await listKnown();
    if (coursesOpen() || !sure) {
        noteSilence();
        void confirmUnreachable();
    }
    if (!coursesOpen() && !sure) await unlessBack(listKnown(LIST_LATE_MS));
    known = null;
})() : null;

setDeviceReplies((url, init, network) => {
    const path = new URL(url, window.location.origin).pathname;
    if (!/^GET$/i.test(init.method ?? 'GET') || !isRead(path)) return null;
    if (isMadeHere(path)) return madeHere(url, init.headers);
    if (known) return known.then(() => (coursesOpen() ? reply(url, init, network) : network()));
    return coursesOpen() ? reply(url, init, network) : null;
});
