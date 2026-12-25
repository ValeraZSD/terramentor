// Installing an update, from "Restart now" to the updated app.
//
// The restart ends the server this page came from, and the page has to be
// loaded once more to run the new version. While that happens the person looks
// at one full-screen film (public/update-moment.js) instead of an app losing
// its connection. This file decides; the film only draws:
//
//   1. the restart is agreed: cover the page (`runUpdate`),
//   2. ask until the server answers as another version, or says it stayed,
//   3. fetch the new version's files while the film still plays, and let its
//      service worker take over, so the page has nothing left to wait for,
//   4. load the page ONCE; the film goes on where it was,
//   5. the new page's first screen is whole: the film says so and leaves
//      (`finishUpdateMoment`).
//
// While it runs, nothing else reloads the page: UpdatePrompt asks
// `afterUpdateMoment` first. Two roads to one reload are how a page loads twice.

import i18n from '../i18n';
import { ownBuildId } from './freshness';
import { takeOverNow } from '../sw-register';
import { pingNow } from '../hooks/useDesktop';
import type { UpdateResult } from '../types';

/** What public/update-moment.js puts on the window. */
interface UpdateFilm {
    active: boolean;
    record: { version: string; from: string | null; before: string | null; started: number; phase: 'installing' | 'reloading' } | null;
    ready(on?: boolean, simple?: boolean): void;
    start(o: { version: string; from: string | null; before: string | null; title: string; line: string; simple: boolean }): void;
    say(line: string, label?: string, press?: () => void): void;
    carry(): void;
    finish?(title: string, line: string): void;
    leave(quiet?: boolean): Promise<void>;
    drop(): void;
}
declare global { interface Window { terramentorMoment?: UpdateFilm } }

const SCRIPT = '/update-moment.js';
/** Between two questions to a server that is away or not finished. */
const ASK_MS = 700;
const ANSWER_MS = 4_000;
/** The old version, back and answering for this long with nothing said about
 *  why, is an update that did not happen. */
const STAYED_MS = 15_000;
const SLOW_MS = 30_000;
const STUCK_MS = 180_000;
/** The longest the new version's files are waited for before the page loads
 *  anyway and fetches the rest itself. */
const FETCH_MS = 20_000;
/** The film is never shorter than this: a restart can take two seconds, and a
 *  picture that comes and goes at once reads as a glitch. */
const LEAST_MS = 3_200;
/** How long "it worked" stands before the wave: two short lines, read once. */
const DONE_MS = 1_500;

/** Resolves when someone can see the page. */
const looking = () => new Promise<void>((r) => {
    const seen = () => {
        if (document.visibilityState === 'hidden') return;
        document.removeEventListener('visibilitychange', seen);
        r();
    };
    document.addEventListener('visibilitychange', seen);
    seen();
});
export const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const within = <T>(ms: number, work: Promise<T>): Promise<T | null> =>
    Promise.race([work.catch(() => null), pause(ms).then(() => null)]);

let loading: Promise<UpdateFilm | null> | null = null;
/** What the film is to be built with once its file is here; null when the
 *  dialog that asked for it has closed since. */
let wanted: { simple: boolean } | null = null;

/** Have the film ready before it is needed: the server it comes from is about
 *  to go away. `simple`: the logo in it is the Simple cut, as the app icon is
 *  set. `null` when it cannot be had; the update runs without it. */
export function loadUpdateMoment(simple: boolean): Promise<UpdateFilm | null> {
    wanted = { simple };
    if (window.terramentorMoment) { window.terramentorMoment.ready(true, simple); return Promise.resolve(window.terramentorMoment); }
    loading ??= new Promise((resolve) => {
        const script = document.createElement('script');
        script.src = SCRIPT;
        script.onload = () => { if (wanted) window.terramentorMoment?.ready(true, wanted.simple); resolve(window.terramentorMoment ?? null); };
        script.onerror = () => { loading = null; script.remove(); resolve(null); };
        document.head.appendChild(script);
    });
    return loading;
}

/** The dialog was closed without a press: give the graphics memory back. */
export function putUpdateMomentAway(): void { wanted = null; window.terramentorMoment?.ready(false); }

let running = false;
/** The person closed a film that waited too long. */
let gaveUp = false;
const waiting = new Set<() => void>();

/** Run `then` once no update is being installed in this page, and it is not
 *  behind the water of a reload (utils/reloadWater.ts): at once, usually. */
export function afterUpdateMoment(then: () => void): void {
    if (running || window.terramentorMoment?.active || window.terramentorReload?.active) waiting.add(then);
    else then();
}
function over(): void {
    running = false;
    runWaiting();
}
/** What came in meanwhile, now. */
export function runWaiting(): void {
    const all = [...waiting];
    dropWaiting();
    all.forEach((then) => then());
}

/** What came in meanwhile is not wanted any more. */
export const dropWaiting = (): void => waiting.clear();

type Answer = 'away' | 'locked' | { version: string };

/** An answer, or null when there is no server to give one. */
export async function ask(path: string): Promise<Response | null> {
    try {
        const res = await fetch(path, { cache: 'no-store', credentials: 'include', signal: AbortSignal.timeout(ANSWER_MS) });
        // A 5xx is a proxy in front answering for a server that is not there.
        return res.status >= 500 ? null : res;
    } catch { return null; }
}
async function whoAnswers(): Promise<Answer> {
    const res = await ask('/api/version');
    if (!res) return 'away';
    if (res.status === 401) return 'locked';
    // Anything else with no version in it (a refusal, a proxy's page) says
    // nothing about which one is running.
    try {
        const { version } = await res.json();
        return res.ok && typeof version === 'string' ? { version } : 'away';
    } catch { return 'away'; }
}
async function lastResult(): Promise<UpdateResult | null> {
    try { return (await (await ask('/api/updates'))!.json()).install?.result ?? null; } catch { return null; }
}

/** Is this page the build the server has? `null`: nobody could say. */
async function pageBuild(): Promise<'same' | 'old' | null> {
    const build = await ask('/api/build').then((r) => (r?.ok ? r.json() : null)).catch(() => null);
    if (!build?.buildId) return null;
    return build.buildId === ownBuildId() ? 'same' : 'old';
}

type Outcome = { arrived: true } | { arrived: false; result: UpdateResult | null; stuck?: true };

/** Ask until the new version answers, the old one says it stayed, or
 *  `givenUp` says the person stopped waiting. */
async function follow({ version, from, before, started, givenUp }: { version: string; from: string | null; before: string | null; started: number; givenUp: () => boolean }): Promise<Outcome> {
    // The old server still answers for a moment after the press, so the same
    // version means "it stayed" only with a word about it, or once it has been
    // away and has settled again. A page loaded by hand can miss that: there
    // it is still the one answering when the wait has become too long.
    let wentAway = false;
    let sameSince = 0;
    while (!givenUp()) {
        const who = await whoAnswers();
        const waited = Date.now() - started;
        if (who === 'away') { wentAway = true; sameSince = 0; }
        // Locked, and saying no more until someone signs in: the page behind
        // has the sign-in, so the film does not stay over it.
        else if (who === 'locked') { if (wentAway || Date.now() - started > STAYED_MS) return { arrived: true }; }
        else if (who.version === version) return { arrived: true };
        else {
            // Back as it was: its launcher waits to hear from this window too.
            if (wentAway && !sameSince) pingNow();
            const result = await lastResult();
            if (result && (result.at ?? null) !== before) return result.ok === false ? { arrived: false, result } : { arrived: true };
            if (wentAway || waited > STUCK_MS) {
                sameSince ||= Date.now();
                // Neither the version asked for nor this page's: a tab left
                // open since an earlier update. It has a newer one to load.
                if (Date.now() - sameSince > STAYED_MS) return from !== null && who.version !== from ? { arrived: true } : { arrived: false, result: null };
            }
        }
        const film = window.terramentorMoment;
        // No film, no Close button: the wait ends by itself, and the app's own
        // check for a new version takes over from here.
        if (waited > STUCK_MS && !film?.active) return { arrived: false, result: null, stuck: true };
        if (waited > STUCK_MS) film?.say(stuckLine(), i18n.t("Close"), () => { gaveUp = true; });
        else if (waited > SLOW_MS) film?.say(i18n.t("Still working on it. This can take a few minutes. Your progress is safe."));
        await pause(ASK_MS);
    }
    return { arrived: false, result: null };
}

function stuckLine(): string {
    return /^(localhost|127\.|\[?::1)/.test(location.hostname)
        ? i18n.t("This is taking longer than usual. Your progress is safe. If Terramentor does not reopen, start it again from the Start menu or its folder.")
        : i18n.t("This is taking longer than usual. Your progress is safe. If Terramentor is not open on your computer, start it there.");
}

/** Everything the new version's first screen needs, fetched behind the film. */
export async function fetchNewVersion(): Promise<void> {
    if (await takeOverNow(FETCH_MS)) return;
    // No service worker here (plain http on the network, or switched off): the
    // files go into the browser's own cache, where the page finds them.
    await within(FETCH_MS, (async () => {
        const page = new DOMParser().parseFromString(await (await fetch('/', { cache: 'no-cache', credentials: 'include' })).text(), 'text/html');
        const files = [...page.querySelectorAll('script[src], link[rel="modulepreload"], link[rel="stylesheet"]')]
            .map((el) => el.getAttribute('src') ?? el.getAttribute('href') ?? '')
            .filter((url) => url.startsWith('/'));
        await Promise.all(files.map((url) => fetch(url).then((res) => res.blob()).catch(() => null)));
    })());
}

/** How long after a worker took over a page that is still here asks again. */
const LOST_MS = 300;

/**
 * Load this page again, and once more if a worker takes over meanwhile. The new
 * version's worker can take its time to, and then does so the moment the page is
 * being left: the old worker goes, and with it the load it was carrying, and
 * nothing would ever come. A load that was still coming only starts again.
 * `signal`: nobody waits for the page any longer.
 */
export function loadPage(signal?: AbortSignal): void {
    navigator.serviceWorker?.addEventListener('controllerchange', () => {
        void pause(LOST_MS).then(() => { if (!signal?.aborted) window.location.reload(); });
    }, { once: true, signal });
    window.location.reload();
}

/** Load the page on the new version. Never resolves: the page ends. */
async function goToNewVersion(): Promise<never> {
    pingNow();
    const film = window.terramentorMoment;
    if (film?.active) film.say(i18n.t("Almost there."));
    await fetchNewVersion();
    if (film?.active) film.carry();
    loadPage();
    return new Promise<never>(() => { });
}

/**
 * The restart has been agreed by the server. Shows the film and ends this page when the new version is there. Resolves
 * only when the update did NOT happen: with what the updater said, or null
 * when it said nothing or the person stopped waiting. `stayed` runs first, with
 * the film still over the page: what is under it is brought up to date there,
 * so the film never leaves to show a window that then changes. `closed`: the
 * person stopped waiting, so whether it failed is not known. `stuck`: the wait
 * ended with no film to say so, and this is what to tell them.
 */
export async function runUpdate({ version, shownVersion, from, before, simple, stayed }: {
    version: string; shownVersion: string; from: string | null; before: string | null; simple: boolean;
    stayed?: (result: UpdateResult | null, closed: boolean, stuck: string | null) => Promise<void>;
}): Promise<UpdateResult | null> {
    running = true;
    gaveUp = false;
    const film = await within(1_500, loadUpdateMoment(simple));
    film?.start({
        version, from, before, simple,
        title: i18n.t("Installing Terramentor {{version}}", { version: shownVersion }),
        line: i18n.t("Your progress is safe. Terramentor restarts by itself and opens right here."),
    });
    const outcome = await follow({ version, from, before, started: Date.now(), givenUp: () => gaveUp });
    if (outcome.arrived) return goToNewVersion();
    const stuck = outcome.stuck ? stuckLine() : null;
    if (stayed) await within(ANSWER_MS, stayed(outcome.result, gaveUp, stuck));
    if (film) await film.leave(true);
    over();
    return outcome.result;
}

/**
 * The page that comes after. The film is already up (public/theme-boot.js
 * loads it before the first paint); `shown` is the moment the first screen is
 * whole behind it. A page loaded in the middle of an update, by hand, goes on
 * waiting instead.
 */
export function finishUpdateMoment(shown: Promise<void>): void {
    const film = window.terramentorMoment;
    if (!film?.active || !film.record) return;
    running = true;
    gaveUp = false;
    const { phase, version, from, before, started } = film.record;
    let quiet = false;
    void (async () => {
        if (phase === 'installing') {
            const outcome = await follow({ version, from, before, started, givenUp: () => gaveUp });
            if (outcome.arrived) {
                if (await pageBuild() === 'old') return goToNewVersion();
            } else quiet = true;
        }
        await shown;
        // The app's own start is over: the wave does not share the first
        // second with it.
        await new Promise<void>((r) => { if ('requestIdleCallback' in window) requestIdleCallback(() => r(), { timeout: 1_500 }); else setTimeout(r, 300); });
        // Said only when the server that answers IS the version asked for, and
        // this page is that version's own, not one kept from before.
        const who = quiet ? 'away' : await within(ANSWER_MS, whoAnswers());
        const done = typeof who === 'object' && who?.version === version && await pageBuild() === 'same';
        await looking();
        // `?.`: a page can be given the film of the version before.
        if (done) film.finish?.(i18n.t("Updated"), `Terramentor ${version}`);
        await pause(Math.max(done ? DONE_MS : 0, started + LEAST_MS - Date.now()));
    })().catch(() => { /* the film still leaves */ }).then(() => film.leave(quiet)).then(over);
}

/** Whether this page is the one after an update, still behind its film. */
export const updateMomentShowing = (): boolean => window.terramentorMoment?.active === true;
