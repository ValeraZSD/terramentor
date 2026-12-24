// The server's clock as this page last read it, off the `Date` of a reply.
//
// An answer sent later says how long ago it was given, by this device's clock.
// When that clock was changed in between, the last reading before the answer is
// what puts it right (`givenMs` in server/answerTime.js). It is kept across
// page loads: a page opened with no connection has heard from no server yet.

export interface ClockReading {
    /** The server's clock then. */
    contact: number;
    /** How far it was ahead of this device's. */
    offset: number;
}

const KEY = 'terramentor.serverClock';
/** A reading this much like the stored one is not written again. */
const SAME_MS = 2_000;
const WRITE_EVERY_MS = 60_000;

let last: ClockReading | null = null;
let written: ClockReading | null = null;

function stored(): ClockReading | null {
    try {
        const v = JSON.parse(window.localStorage.getItem(KEY) ?? 'null') as ClockReading | null;
        return v && Number.isFinite(v.contact) && Number.isFinite(v.offset) ? { contact: v.contact, offset: v.offset } : null;
    } catch { return null; }
}

/**
 * Called for every reply of the server. A read may be answered from the
 * browser's own copy, whose `Date` is of the day it was kept: of those only
 * `no-store` counts. A write is always answered by the server.
 */
export function readServerClock(res: Pick<Response, 'headers'>, method = 'GET'): void {
    if (/^(GET|HEAD)$/i.test(method) && !/no-store/i.test(res.headers.get('cache-control') ?? '')) return;
    const contact = Date.parse(res.headers.get('date') ?? '');
    if (!Number.isFinite(contact)) return;
    last = { contact, offset: contact - Date.now() };
    if (written && Math.abs(written.offset - last.offset) < SAME_MS && contact - written.contact < WRITE_EVERY_MS) return;
    written = last;
    try { window.localStorage.setItem(KEY, JSON.stringify(last)); } catch { /* this page still knows it */ }
}

/** The last reading, if there ever was one on this device. */
export const lastClockReading = (): ClockReading | null => (last ??= stored());
