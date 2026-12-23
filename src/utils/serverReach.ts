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

/**
 * Tag an error as "no answer from the server" and return it. `background`: a
 * request no screen waits on (the task feed's reconnect), whose failures must
 * not keep `seemsNoAnswer`'s window open for a whole outage.
 */
export function markUnreached<E>(err: E, background = false): E {
    if (err && typeof err === 'object') {
        try { (err as { unreached?: boolean }).unreached = true; } catch { /* a frozen error stays as it is */ }
    }
    rememberNoAnswer(err, background);
    return err;
}

/**
 * The messages requests that got no answer failed with ("Failed to fetch",
 * "Load failed", our own timeout's), as an error toast's details carry them:
 * a toast is handed `e.message`, not the error, so its text is how it is known.
 */
const noAnswerTexts = new Set<string>();
/** When a request last got no answer. */
let lastNoAnswerAt = Number.NEGATIVE_INFINITY;
/** A toast with no details this soon after a request got no answer may be that
 *  request's: a screen toasts in the same catch, so a second is ample. */
const NO_ANSWER_WINDOW_MS = 1_000;

function rememberNoAnswer(err: unknown, background = false): void {
    if (!background) lastNoAnswerAt = Date.now();
    const message = (err as { message?: unknown } | null)?.message;
    if (typeof message === 'string' && message.trim() && noAnswerTexts.size < 50) noAnswerTexts.add(message.trim());
}

/**
 * Might an error toast with these details be a request that got no answer?
 * Its details or its title are text such a request failed with (some screens
 * put `e.message` in the title), or it has no details (a screen that keeps the
 * browser's wording off the screen passes '') and a request got no answer a
 * moment ago. A local error with no details at any other time is shown at
 * once, line or no line. The probe then decides (store's `addToast`): only a
 * false "yes" costs a probe's wait.
 */
export function seemsNoAnswer(details?: string, message?: string): boolean {
    const text = details?.trim();
    if (message?.trim() && noAnswerTexts.has(message.trim())) return true;
    if (text) return noAnswerTexts.has(text);
    return Date.now() - lastNoAnswerAt < NO_ANSWER_WINDOW_MS;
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
/** While the line is up, one that has been silent this long is not waited for. */
const SILENT_PROBE_MS = 2_000;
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
/** When the probe now out was sent, and what ends it. */
let probeSentAt = 0;
let dropProbe = () => { };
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
export function noteNoAnswer(err?: unknown, background = false): void {
    if (!background) lastNoAnswerAt = Date.now();
    if (err !== undefined) rememberNoAnswer(err, background);
    if (down) return;
    void confirmUnreachable();
}

/**
 * Neither a request nor the probe has been answered in the time a screen
 * waits, and a course kept on this device answers from here
 * (src/offline/deviceReplies.ts): the line goes up, and the asking goes on.
 */
export function noteSilence(): void {
    if (down) return;
    publish(true);
    scheduleRetry();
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
    return sendProbe();
}

/**
 * Is it back? A probe that has been silent as long as a screen waits went out
 * on a connection that is gone, so its answer may never come: a new one is
 * sent in its place.
 */
function askAgain(): void {
    if (!down) return;
    if (!probing) { void sendProbe(); return; }
    const left = SILENT_PROBE_MS - (Date.now() - probeSentAt);
    if (left > 0) { askIn(left); return; }
    const drop = dropProbe;
    void sendProbe();
    drop();
}

function sendProbe(): Promise<boolean> {
    watch();
    const answersBefore = answers;
    answersAtProbe = answers;
    const epochBefore = epoch;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    dropProbe = () => controller?.abort();
    probeSentAt = Date.now();
    const mine: Promise<boolean> = probe(controller).then((answered) => {
        if (epoch !== epochBefore) return !answered;
        const newest = probing === mine;
        if (newest) probing = null;
        if (answered) { noteAnswered(); return false; }
        // Another request was answered while this probe waited: the server is there.
        if (answers !== answersBefore) return false;
        // Dropped for a newer one, which says how it is.
        if (!newest) return probing ?? down;
        publish(true);
        scheduleRetry();
        return true;
    });
    probing = mine;
    return mine;
}

async function probe(controller: AbortController | null): Promise<boolean> {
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
    const wait = RETRY_MS[Math.min(retries, RETRY_MS.length - 1)];
    retries++;
    askIn(wait);
}

function askIn(ms: number) {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { retryTimer = null; askAgain(); }, ms);
}

/** Probe at once when the device says it is back online or the page is shown again. */
function watch() {
    if (watching || typeof window === 'undefined') return;
    watching = true;
    window.addEventListener('online', askAgain);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') askAgain(); });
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
    noAnswerTexts.clear();
    lastNoAnswerAt = Number.NEGATIVE_INFINITY;
    for (const l of listeners) l();
}
