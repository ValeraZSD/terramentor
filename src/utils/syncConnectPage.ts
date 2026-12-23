// The page a computer opens on a server of the person's own to connect to it
// (`/connect?return=…&state=…&challenge=…&name=…&v=1`, server/syncDriver.js
// `beginConnect`). The server checks all of it again when Connect is pressed
// (server/routes/sync.js `/api/sync/connect/offer`); the page checks the return
// address first so that it never sends the browser anywhere but back to a
// computer on the person's own machine, Cancel included.

export const SYNC_CONNECT_PATH = '/connect';
/** The computer's own return address (server/syncConnect.js `RETURN_PATH`). */
const RETURN_PATH = '/api/sync-client/return';
// As the server takes them: a state of 16 to 128 characters (server/routes/sync.js),
// a challenge of 32 to 128 (server/syncConnect.js).
const STATE = /^[A-Za-z0-9_-]{16,128}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{32,128}$/;

export interface ConnectAsk {
    return: string;
    state: string;
    challenge: string;
    name: string;
}

export function isSyncConnectPage(): boolean {
    return window.location.pathname === SYNC_CONNECT_PATH;
}

/** As server/syncConnect.js `returnAddressOk`: plain http to this machine, the return path, nothing else. */
export function returnAddressOk(address: string): boolean {
    let u: URL;
    try { u = new URL(address); } catch { return false; }
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname) && !!u.port
        && u.pathname === RETURN_PATH && !u.search && !u.hash && !u.username && !u.password;
}

/** What the link asks, or null when any part is missing or wrong. */
export function readConnectAsk(search: string): ConnectAsk | null {
    const q = new URLSearchParams(search);
    const back = q.get('return') ?? '';
    const state = q.get('state') ?? '';
    const challenge = q.get('challenge') ?? '';
    if (!returnAddressOk(back) || !STATE.test(state) || !CHALLENGE.test(challenge)) return null;
    // A name only the page shows; the server cleans it again before keeping it.
    const name = (q.get('name') ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
    return { return: back, state, challenge, name };
}

/** Back to the computer, which stops waiting (RFC 6749 §4.1.2.1). */
export function cancelAddress(ask: Pick<ConnectAsk, 'return' | 'state'>): string {
    const to = new URL(ask.return);
    to.searchParams.set('error', 'access_denied');
    to.searchParams.set('state', ask.state);
    return to.href;
}

/** Where the page sends the browser; an object so a test can watch it. */
export const go = { to: (url: string) => window.location.assign(url), reload: () => window.location.reload() };
