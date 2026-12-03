// Can this page reach the server it was loaded from?
//
// A phone on the Home Screen keeps its page after the computer behind it went
// to sleep or dropped off the network: the screen still works, every request
// fails, and before this nothing said why. Saves failed with a bare toast,
// lists came back empty, and the answer checker's fallback marked right
// answers wrong.
//
// Every call to the app's own API goes through `apiFetch` (api.ts), which
// reports here: an answer from the server (any status, an AI provider's
// failure included, because that is the server answering) means reachable; a
// request that got no answer (the fetch rejected, our own timeout fired, or a
// proxy in between answered 502/503/504 without the server's JSON) asks for a
// confirmation. One request alone never raises the line: a slow model call can
// time out on a server that is fine. The confirmation is a probe of
// `/api/build`, which answers in milliseconds without touching the library;
// only when that also gets no answer is the server called unreachable. From
// then on the probe repeats on a short back-off, and on the browser's `online`
// event and whenever the page is looked at again, until any request is
// answered.

/** A request that got no answer from the server, as `apiFetch` marks it. */
export interface UnreachedError extends Error { unreached: true }

/** True for an error thrown because the server could not be reached (`markUnreached`). */
export function isUnreached(err: unknown): err is UnreachedError {
    return !!err && typeof err === 'object' && (err as { unreached?: unknown }).unreached === true;
}

/** Tag an error as "no answer from the server" and return it. */
export function markUnreached<E>(err: E): E {
    if (err && typeof err === 'object') {
        try { (err as { unreached?: boolean }).unreached = true; } catch { /* a frozen error stays as it is */ }
    }
    return err;
}

/**
 * Did this failed request get no answer from the computer? A rejected fetch
 * did not; a timeout (`sendRequest` marks it `timedOut`) may be a slow model
 * on a server that is fine, so the probe decides.
 */
export async function gotNoAnswer(err: unknown): Promise<boolean> {
    if (isUnreached(err)) return true;
    if ((err as { timedOut?: unknown } | null)?.timedOut !== true) return false;
    return confirmUnreachable();
}

/**
 * No answer from the computer, and the probe agrees it is gone: the line under
 * the header already says so, so a load or save that failed this way adds no
 * error of its own.
 */
export async function lostWithServer(err: unknown): Promise<boolean> {
    return await gotNoAnswer(err) && (serverDown() || await confirmUnreachable());
}

/**
 * A check the server is there for but did not finish in time (our own timeout,
 * the probe answered). The server gave no verdict, so there is none to show:
 * a letter-by-letter guess in its place marked right answers wrong.
 */
export interface SlowCheckError extends Error { slowCheck: true }

/** True for an error thrown because a check took too long on a server that is there. */
export function isSlowCheck(err: unknown): err is SlowCheckError {
    return !!err && typeof err === 'object' && (err as { slowCheck?: unknown }).slowCheck === true;
}

/** An error for a check that timed out on a server that is there. */
export function slowCheckError(): SlowCheckError {
    return Object.assign(new Error('The check took too long'), { slowCheck: true as const });
}

/** An error made for a request that got no answer at all. */
export function unreachedError(message = 'The server could not be reached'): UnreachedError {
    return markUnreached(new Error(message)) as UnreachedError;
}

/**
 * Did the server itself write this response? Every `/api` route answers JSON,
 * its 5xx refusals included (an AI provider's failure is a 502 with a keyed
 * body). A gateway status with anything else is a proxy in front of it (the
 * tailnet's, Vite's in development) saying the server behind it is gone.
 */
export function answeredByServer(res: Pick<Response, 'status' | 'headers'>): boolean {
    if (res.status !== 502 && res.status !== 503 && res.status !== 504) return true;
    return /json/i.test(res.headers.get('content-type') ?? '');
}

const PROBE_URL = '/api/build';
/** A probe that has not been answered in this long counts as no answer. */
const PROBE_TIMEOUT_MS = 8_000;
/** Seconds between probes while the server is unreachable: quick at first, for
 *  a laptop lid opened again, then a calm steady pace. */
const RETRY_MS = [2_000, 4_000, 8_000, 15_000];

let down = false;
let probing: Promise<boolean> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retries = 0;
let watching = false;
/** Counts answered responses, so a probe can tell an answer came while it was out. */
let answers = 0;
/** `answers` when the probe now out was sent. */
let answersAtProbe = 0;
/** Bumped by `resetServerReach`: a probe sent before it publishes nothing after it. */
let epoch = 0;
const listeners = new Set<() => void>();

function publish(next: boolean) {
    if (next === down) return;
    down = next;
    for (const l of listeners) l();
}

/** Is the server unreachable right now (confirmed by a probe)? */
export function serverDown(): boolean {
    return down;
}

/** Called for every response the server itself wrote. */
export function noteAnswered(): void {
    answers++;
    retries = 0;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    publish(false);
}

/**
 * Called for every request that got no answer. Starts (or joins) a probe;
 * while the line is already up the retry timer does the asking, at its own pace.
 */
export function noteNoAnswer(): void {
    if (down) return;
    void confirmUnreachable();
}

/**
 * Ask the server directly whether it is there. Resolves true when it is NOT
 * (and the line goes up), false when it answered. Calls made while a probe is
 * out share that probe, unless a request was answered after it was sent: its
 * silence is then set aside, so a failure that came after that answer gets a
 * probe of its own once it ends (else the line stayed hidden while the
 * computer was gone).
 */
export function confirmUnreachable(): Promise<boolean> {
    if (probing) {
        if (answers === answersAtProbe) return probing;
        const joined = answers;
        const epochJoined = epoch;
        return probing.then((gone) => (gone || answers !== joined || epoch !== epochJoined ? gone : confirmUnreachable()));
    }
    watch();
    const answersBefore = answers;
    answersAtProbe = answers;
    const epochBefore = epoch;
    const mine: Promise<boolean> = probe().then((answered) => {
        if (epoch !== epochBefore) return !answered;
        probing = null;
        if (answered) { noteAnswered(); return false; }
        // Another request was answered while this probe waited: the server is there.
        if (answers !== answersBefore) return false;
        publish(true);
        scheduleRetry();
        return true;
    });
    probing = mine;
    return mine;
}

async function probe(): Promise<boolean> {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => controller?.abort(), PROBE_TIMEOUT_MS);
    try {
        const res = await fetch(PROBE_URL, { cache: 'no-store', credentials: 'include', signal: controller?.signal });
        return answeredByServer(res);
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
}

function scheduleRetry() {
    if (retryTimer) clearTimeout(retryTimer);
    const wait = RETRY_MS[Math.min(retries, RETRY_MS.length - 1)];
    retries++;
    retryTimer = setTimeout(() => { retryTimer = null; if (down) void confirmUnreachable(); }, wait);
}

/** Probe at once when the device says it is back online or the page is shown again. */
function watch() {
    if (watching || typeof window === 'undefined') return;
    watching = true;
    const again = () => { if (down) void confirmUnreachable(); };
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') again(); });
}

/** Subscribe to changes of `serverDown()`; returns the unsubscribe. */
export function onServerReachChange(fn: () => void): () => void {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
}

/** Back to the start state: for a suite that drives several cases in one page. */
export function resetServerReach(): void {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    retries = 0;
    probing = null;
    epoch++;
    down = false;
    for (const l of listeners) l();
}
