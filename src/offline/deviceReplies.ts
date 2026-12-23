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
import { isRead } from './engine/reads.js';
import { asResponse, askDevice, type DeviceReply, type DeviceRequest } from './engineClient';

const SILENCE_MS = 2_500;
const after = <T>(ms: number, value: T): Promise<T> => new Promise(ok => setTimeout(() => ok(value), ms));

/** What this device says, or null as soon as the computer is back. */
const unlessBack = (request: DeviceRequest) => new Promise<DeviceReply | null>((ok) => {
    const done = (reply: DeviceReply | null) => { stop(); ok(reply); };
    const stop = onServerReachChange(() => { if (!serverDown()) done(null); });
    void askDevice(request).then(done);
});

async function reply(url: string, init: RequestInit & { headers: Headers }, network: (signal: AbortSignal) => Promise<Response>): Promise<Response> {
    const zone = init.headers.get('X-Time-Zone');
    const request: DeviceRequest = { method: 'GET', url, headers: zone ? { 'X-Time-Zone': zone } : {} };
    const asked = new AbortController();
    const caller = init.signal;
    if (caller?.aborted) asked.abort();
    caller?.addEventListener('abort', () => asked.abort(), { once: true });

    let sent: Promise<Response> | null = null;
    if (!serverDown()) {
        sent = network(asked.signal);
        /** True once the computer has answered, false once it has not. */
        const answered = sent.then(answeredByServer, () => false);
        const soon = await Promise.race([answered, after(SILENCE_MS, null)]);
        if (soon || caller?.aborted) return sent;
        const gone = await Promise.race([confirmUnreachable(), answered.then(yes => (yes ? false : new Promise<never>(() => { }))), after(SILENCE_MS, true)]);
        if (!gone || caller?.aborted) return sent;
        noteSilence();
    }
    const here = await unlessBack(request);
    if (here) {
        // A request nobody waits for would hold one of the few connections a browser opens.
        asked.abort();
        return asResponse(here);
    }
    if (!sent) return network(asked.signal);
    // What failed while the computer was away is asked again now that it is back.
    return serverDown() ? sent : sent.catch(() => network(asked.signal));
}

// A kept page asks at once, and what it can open is known for sure a moment later.
let known: Promise<void> | null = fromCopy ? listKnown().then(() => {
    known = null;
    if (!coursesOpen()) return;
    noteSilence();
    void confirmUnreachable();
}) : null;

setDeviceReplies((url, init, network) => {
    if (!/^GET$/i.test(init.method ?? 'GET') || !isRead(new URL(url, window.location.origin).pathname)) return null;
    if (known) return known.then(() => (coursesOpen() ? reply(url, init, network) : network()));
    return coursesOpen() ? reply(url, init, network) : null;
});
