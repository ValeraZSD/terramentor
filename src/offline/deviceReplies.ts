// Answers a page's reads from a course this device keeps, when the computer
// does not. `apiFetch` (src/api.ts) asks here before it sends one.
//
// The computer comes first: as long as it answers, its answer is the one shown.
// Only its silence is cut short. A request that fails at once is checked by the
// probe; one that is silent gets what a screen waits (2.5 s), and the probe the
// same. Then the line under the header goes up and this device answers. A page
// that is itself the kept copy was opened after such a silence, and starts there.
import { setDeviceReplies } from '../api';
import { answeredByServer, confirmUnreachable, noteSilence, serverDown } from '../utils/serverReach';
import { coursesOpen, fromCopy, listKnown } from './courses';
import { isRead } from './engine/reads.js';
import { asResponse, askDevice, type DeviceRequest } from './engineClient';

const SILENCE_MS = 2_500;
const after = <T>(ms: number, value: T): Promise<T> => new Promise(ok => setTimeout(() => ok(value), ms));

async function reply(url: string, init: RequestInit & { headers: Headers }, network: (signal: AbortSignal) => Promise<Response>): Promise<Response> {
    const zone = init.headers.get('X-Time-Zone');
    const request: DeviceRequest = { method: 'GET', url, headers: zone ? { 'X-Time-Zone': zone } : {} };
    const asked = new AbortController();
    const caller = init.signal;
    if (caller?.aborted) asked.abort();
    caller?.addEventListener('abort', () => asked.abort(), { once: true });

    if (serverDown()) {
        const here = await askDevice(request);
        return here ? asResponse(here) : network(asked.signal);
    }
    const sent = network(asked.signal);
    /** True once the computer has answered, false once it has not. */
    const answered = sent.then(answeredByServer, () => false);
    const soon = await Promise.race([answered, after(SILENCE_MS, null)]);
    if (soon || caller?.aborted) return sent;
    const gone = await Promise.race([confirmUnreachable(), answered.then(yes => (yes ? false : new Promise<never>(() => { }))), after(SILENCE_MS, true)]);
    if (!gone || caller?.aborted) return sent;
    noteSilence();
    const here = await askDevice(request);
    if (!here) return sent;
    // A request nobody waits for would hold one of the few connections a browser opens.
    asked.abort();
    return asResponse(here);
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
