// Service-worker lifecycle — the imperative half of the "new version available"
// flow. Kept out of React so it runs once at startup; the UI half is
// `components/UpdatePrompt.tsx`, which subscribes via `onUpdateReady`.
//
// Behaviour:
//  - DEV: never keep a SW registered. It only causes stale-asset confusion while
//    Vite HMR already does live updates, so we proactively unregister any SW left
//    over from a previous standalone run on this origin.
//  - PROD (the standalone build): register, then watch for an updated worker. When
//    one finishes installing *and* an app is already running (i.e. this is an
//    upgrade, not the first install), surface it. The user taps "Reload" →
//    `applyUpdate` tells the waiting worker to take over → `controllerchange` →
//    one clean reload onto the new build. The one exception: a waiting worker of the build this page ALREADY runs
//    (`isOwnBuild`) takes over with no reload and no banner, through the same
//    handover (`handOver`).

//  - The phone app: none at all. It answers its own files, and a worker would keep
//    older ones over them; one that is there is removed with what it stored.

import { phoneApp } from './phoneApp';

let waitingWorker: ServiceWorker | null = null;
let updateCb: (() => void) | null = null;
let reloading = false;

/**
 * A tab-scoped note that we have already asked a waiting worker to hand over.
 *
 * It has to survive a reload, because that is exactly what it is for: a plain
 * reload does NOT activate a waiting worker — only `skipWaiting()` or closing
 * every tab does — so a page that reloads without asking for the handover comes
 * back to find the same worker still waiting, decides it is out of date again,
 * and reloads again: an app reloading itself every few seconds, purging its
 * cache and re-downloading the whole bundle each time round.
 *
 * Cleared the moment a load finds nothing waiting, so the ordinary
 * rebuild → reload → rebuild cycle keeps reloading automatically; it only latches
 * when a handover was asked for and did not happen.
 */
const HANDOVER_KEY = 'terramentor:sw-handover';

function noteHandoverAsked(): void {
    try { sessionStorage.setItem(HANDOVER_KEY, '1'); } catch { /* private mode */ }
}

function forgetHandover(): void {
    try { sessionStorage.removeItem(HANDOVER_KEY); } catch { /* private mode */ }
}

/** Did a previous load in this tab ask for a handover that still has not
 *  happened? Then reloading is not the cure and the banner is: it puts the
 *  decision back with the person, instead of spending their bandwidth on the
 *  same reload forever. */
export function updateStalled(): boolean {
    try { return sessionStorage.getItem(HANDOVER_KEY) === '1'; } catch { return false; }
}

/** Subscribe to "a new version is ready". Fires immediately if one already is.
 *  Returns an unsubscribe fn. */
export function onUpdateReady(cb: () => void): () => void {
    updateCb = cb;
    if (waitingWorker) cb();
    return () => { if (updateCb === cb) updateCb = null; };
}

/**
 * Activate the waiting worker and reload onto it (called from the prompt).
 *
 * Returns whether there was anything to hand over to: `true` means the reload is
 * now the controllerchange handler's job and the caller must NOT navigate on its
 * own — a reload that races the handover is a reload the handover loses, and the
 * loop described at `HANDOVER_KEY` is what that looks like from the outside.
 */
export function applyUpdate(): boolean {
    if (!waitingWorker) return false;
    handOver(waitingWorker, { reload: true });
    // The actual reload happens in the controllerchange handler below, once the
    // new worker has taken control.
    return true;
}

/**
 * The one way a waiting worker is told to take over. `reload: true` is an
 * update the page still has to load (the controllerchange handler reloads);
 * `reload: false` is the page already running that build, where there is
 * nothing to load and nothing to guard against looping.
 */
function handOver(worker: ServiceWorker, { reload }: { reload: boolean }): void {
    if (reload) {
        reloading = true;                      // this reload is intentional
        noteHandoverAsked();
    }
    worker.postMessage({ type: 'SKIP_WAITING' });
}

/** How long to let the browser look for a new worker before giving up and
 *  reloading without one. A local `/sw.js` answers in milliseconds. */
const LOOKUP_MS = 1_500;

/**
 * Ask the browser to check for a new worker NOW, and say whether one ended up
 * waiting.
 *
 * The freshness watcher usually gets there first: it asks the server directly,
 * while the browser only re-fetches `/sw.js` on a navigation. Without this the
 * page reloads once to make the browser notice the worker and then again to hand
 * over to it — two reloads, and because the first purges the cache, the whole
 * bundle downloaded twice.
 */
export async function findWaitingWorker(): Promise<boolean> {
    if (waitingWorker) return true;
    if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) return false;
    try {
        const reg = await navigator.serviceWorker.getRegistration();
        if (!reg) return false;
        await reg.update();                    // fetch /sw.js and install if it moved
        const deadline = Date.now() + LOOKUP_MS;
        while (!reg.waiting && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 100));
        }
        if (reg.waiting) waitingWorker = reg.waiting;
    } catch { /* offline, or the registration went away: reload without it */ }
    return waitingWorker !== null;
}

/**
 * Fetch the build the server has now and let its worker take over, WITHOUT a
 * reload: the caller loads the page itself (utils/updateMoment.ts). The
 * worker's install stores that build's shell, so the load that follows comes
 * from this machine. False when there is no worker to do it, or it did not
 * finish within `ms`.
 */
export async function takeOverNow(ms: number): Promise<boolean> {
    if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) return false;
    const until = Date.now() + ms;
    const wait = () => new Promise((r) => setTimeout(r, 100));
    try {
        const reg = await navigator.serviceWorker.getRegistration();
        if (!reg) return false;
        await Promise.race([reg.update(), new Promise((r) => setTimeout(r, ms))]);
        while (reg.installing && Date.now() < until) await wait();
        const next = reg.waiting;
        if (!next) return false;
        handOver(next, { reload: false });
        const claimed = Date.now() + HANDOVER_MS;
        while (navigator.serviceWorker.controller !== next && Date.now() < claimed) await wait();
        return navigator.serviceWorker.controller === next;
    } catch { return false; }
}
const HANDOVER_MS = 3_000;

/** How long a waiting worker gets to say which build it belongs to. It answers
 *  from memory; silence means a worker from before the question existed. */
const HOLDS_MS = 1_000;

/**
 * Is the waiting worker the build this page is ALREADY running?
 *
 * A navigation goes to the network first, so after "Restart to update" (and in
 * the window the desktop launcher opens on the new version) the page has loaded
 * the new build while the new build's worker is still waiting behind the old
 * one. Handing over to it then needs no reload — the page is already what the
 * reload would show. Reloading anyway is a second load of the same page, which
 * shows as two white flashes about a second apart.
 *
 * Asked of the worker itself: this document has either loaded EVERY script and
 * stylesheet a page of that build starts with or it has not. The entry script alone is not
 * enough — a change to the stylesheet only can leave the entry's name as it was.
 */
function isOwnBuild(worker: ServiceWorker): Promise<boolean> {
    const urls = documentShell(document);
    return urls.length ? askWorker(worker, { type: 'HOLDS', urls }, HOLDS_MS) : Promise.resolve(false);
}

/** A worker's yes or no; no answer within `ms` is a no. One that says first that it is at work gets `longer`. */
function askWorker(worker: ServiceWorker, question: { type: string; urls: string[]; shell?: string[]; engine?: string[] }, ms: number, longer = ms): Promise<boolean> {
    if (typeof MessageChannel === 'undefined') return Promise.resolve(false);
    return new Promise((resolve) => {
        const channel = new MessageChannel();
        const done = (answer: boolean) => { clearTimeout(timer); channel.port1.close(); resolve(answer); };
        let timer = setTimeout(() => done(false), ms);
        channel.port1.onmessage = (e) => {
            if (typeof e.data === 'boolean') { done(e.data); return; }
            clearTimeout(timer);
            timer = setTimeout(() => done(false), longer);
        };
        try { worker.postMessage(question, [channel.port2]); } catch { done(false); }
    });
}

/** The hashed files this page has fetched so far, as the worker names them. */
const loadedFiles = (): string[] => performance.getEntriesByType('resource')
    .map(({ name }) => new URL(name, document.baseURI))
    .filter(({ origin, pathname }) => origin === window.location.origin && pathname.startsWith('/assets/'))
    .map(({ pathname }) => pathname);

/** The study engine's worker and SQLite, where this page's build put them (tools/vite-plugin-engine.mjs). */
export function engineFiles(): [code: string, wasm: string] | null {
    const [code, wasm] = document.querySelector<HTMLMetaElement>('meta[name="study-engine"]')?.content.split(' ') ?? [];
    return code && wasm ? [code, wasm] : null;
}

/** A worker says at once that it is fetching what an install left out... */
const FIRST_WORD_MS = 5_000;
/** ...and over a phone's connection that may take this long. */
const KEEP_MS = 60_000;

/** Is all of the app kept by this worker? `null`: it was replaced meanwhile, and opens nothing any more. */
function keptBy(worker: ServiceWorker): Promise<boolean | null> {
    return new Promise((resolve) => {
        const look = () => { if (worker.state === 'redundant') resolve(null); };
        worker.addEventListener('statechange', look);
        look();
        void askWorker(worker, { type: 'KEEP', urls: loadedFiles(), shell: documentShell(document), engine: engineFiles() ?? [] }, FIRST_WORD_MS, KEEP_MS)
            .then(resolve).finally(() => worker.removeEventListener('statechange', look));
    });
}

/** Until a worker that is being installed has fetched the app: asked for it before, it would fetch it twice. */
const installed = (worker: ServiceWorker | null) => new Promise<void>((resolve) => {
    if (worker?.state !== 'installing') { resolve(); return; }
    setTimeout(resolve, KEEP_MS);
    worker.addEventListener('statechange', () => resolve(), { once: true });
});

/** The registration with a worker in it. One that has none yet is there while the browser fetches it, and `register` answers once it has come. */
async function withWorker(): Promise<ServiceWorkerRegistration> {
    const there = await navigator.serviceWorker.getRegistration();
    if (there && (there.active || there.waiting || there.installing)) return there;
    const late = new Promise<never>((_, reject) => { setTimeout(() => reject(new DOMException('no service worker came', 'TimeoutError')), KEEP_MS); });
    return Promise.race([register(), late]);
}

/** Does this browser allow no worker here? It uses the same word for a page that came instead of ours: one to sign in on, from a proxy or a network. */
async function forbidden(e: unknown): Promise<boolean> {
    if (!(e instanceof DOMException)) return false;
    if (e.name !== 'SecurityError') return e.name === 'NotSupportedError';
    const res = await fetch('/sw.js', { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(FIRST_WORD_MS) });
    return res.ok && /javascript/i.test(res.headers.get('content-type') ?? '');
}

/**
 * Have the app kept whole for when the network is gone, with what this page has
 * loaded of it besides the shell: the interface language above all, without
 * which the app does not paint. True once all of it is kept, by every worker
 * there is: the next start may be the waiting one's. Where there is none (this
 * page has not registered it yet, its install failed, the boot guard dropped
 * it), one is registered: `null` when the browser allows none, so that the app
 * opens from nothing. Rejects when none came: the computer did not answer, or
 * something else did. Development has none, and no need of one.
 */
export async function keepApp(): Promise<boolean | null> {
    if (import.meta.env.DEV) return true;
    if (!navigator.serviceWorker) return null;
    let reg: ServiceWorkerRegistration;
    try {
        reg = await withWorker();
    } catch (e) {
        if (await forbidden(e)) return null;
        throw e;
    }
    if (!reg.active) await installed(reg.installing);
    const workers = [reg.active, reg.waiting, reg.installing].filter((w) => w !== null);
    const kept = await Promise.all(workers.map(keptBy));
    return kept.includes(true) && !kept.includes(false);
}

/** The shell a document was loaded with, as same-origin paths — the form the
 *  worker's precache list is written in (`tools/vite-plugin-sw.mjs`). */
export function documentShell(doc: Document): string[] {
    const base = doc.baseURI || 'http://localhost/';
    const origin = new URL(base).origin;
    const refs = [
        ...Array.from(doc.querySelectorAll('script[type="module"][src]'), (el) => el.getAttribute('src')),
        ...Array.from(doc.querySelectorAll('link[rel="modulepreload"][href], link[rel="stylesheet"][href]'), (el) => el.getAttribute('href')),
    ];
    const out: string[] = [];
    for (const ref of refs) {
        if (!ref) continue;
        try {
            const url = new URL(ref, base);
            if (url.origin === origin) out.push(url.pathname);
        } catch { /* not a URL: not part of the shell */ }
    }
    return out;
}

export function registerSW(): void {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;

    if (phoneApp()) {
        navigator.serviceWorker.getRegistrations()
            .then((regs) => Promise.all(regs.map((r) => r.unregister())))
            .then(() => caches.keys())
            .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
            .catch(() => { /* best-effort */ });
        return;
    }

    if (import.meta.env.DEV) {
        navigator.serviceWorker.getRegistrations()
            .then(regs => regs.forEach(r => r.unregister()))
            .catch(() => { /* best-effort */ });
        return;
    }

    // Reload only when WE triggered the update (applyUpdate set `reloading`). The
    // first-ever install also fires controllerchange via clients.claim(); that
    // one must NOT reload, or a fresh install would bounce on load. What a first
    // visit loaded before it, no worker has seen.
    let seen = navigator.serviceWorker.controller !== null;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
        forgetHandover();                       // it happened: nothing to guard
        if (reloading) window.location.reload();
        else if (!seen) keepIfPossible();
        seen = true;
    });

    window.addEventListener('load', () => { register().catch(() => { /* a download asks again */ }); });
    // The boot guard dropped the worker and the saved pages while this page came
    // up, and leaves it running (public/boot-guard.js).
    window.addEventListener('terramentor:repaired', keepIfPossible);
}

/** Where nobody waits for it. Downloading a course asks again, and says when it fails. */
function keepIfPossible(): void {
    keepApp().catch(() => { /* the computer did not answer, or something else did */ });
}

/** The registration this page hears about updates from. */
let followed: ServiceWorkerRegistration | null = null;

/** The browser answers with the registration there is, or makes one. */
async function register(): Promise<ServiceWorkerRegistration> {
    const reg = await navigator.serviceWorker.register('/sw.js');
    if (reg !== followed) follow(reg);
    followed = reg;
    return reg;
}

function follow(reg: ServiceWorkerRegistration): void {
    // Nothing waiting: whatever handover was asked for last time has
    // happened (or there never was one), so the note goes away and the
    // next update is free to install itself again.
    if (!reg.waiting) forgetHandover();

    // A worker gets the pages that are open as it takes over, and those asked
    // for from then on. One that was on its way has none: it would not open
    // its other screens without the network, though the worker has them.
    // (One that was reloaded past the worker has none either, and gets it too.)
    if (!navigator.serviceWorker.controller) reg.active?.postMessage({ type: 'CLAIM' });

    const promote = async () => {
        // Only an *upgrade* of an already-controlled page counts as an
        // update to surface; a first install has no controller yet.
        const waiting = reg.waiting;
        if (!waiting || !navigator.serviceWorker.controller) return;
        const own = await isOwnBuild(waiting);
        // A newer worker arrived while this one was being asked: its own
        // install calls promote again, so this answer is about nothing.
        if (reg.waiting !== waiting) return;
        if (own) {
            // Already showing this build: take over quietly, and the
            // controllerchange that follows reloads nothing.
            handOver(waiting, { reload: false });
            return;
        }
        waitingWorker = waiting;
        updateCb?.();
    };
    promote();   // a worker may already be waiting from a previous visit
    reg.addEventListener('updatefound', () => {
        const installing = reg.installing;
        installing?.addEventListener('statechange', () => {
            if (installing.state === 'installed') promote();
        });
    });
}
