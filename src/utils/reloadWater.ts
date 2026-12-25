// "Reload" on the update card, behind water.
//
// The press covers the page with water that wells up in the button, the page is
// loaded once behind it, and the water runs off over the new version. This file
// decides; the water only shows (src/reloadWater/film.ts, `/reload-water.js`):
//
//   1. cover the page, and meanwhile ask whether the server is there,
//   2. fetch the new version's files and let its service worker take over,
//   3. ask once more, and load the page ONCE (again only if that load was lost to
//      the worker taking over); the water goes on where it was,
//   4. the new page's first screen is whole: the water leaves (`finishReloadWater`).
//
// A server that is away is asked again under the water, and nothing is loaded
// or handed over meanwhile: a reload then would end on the browser's own error
// page, or on the version this page already is. After `GIVE_UP_MS` the water
// leaves this page as it was, with the card still up. Without the water (motion
// switched off, a graphics card too slow for it) the press reloads as before.

import i18n from '../i18n';
import type { ReloadFilm } from '../reloadWater/film';
import { motionReduced } from './accessibility';
import { installNewBuild } from './installUpdate';
import { ask, dropWaiting, fetchNewVersion, pause, runWaiting } from './updateMoment';

const SCRIPT = '/reload-water.js';
/** Between two questions to a server that is away. */
const ASK_MS = 700;
/** How long after the last press nobody is kept under water any longer. */
export const GIVE_UP_MS = 30_000;
/** What a page that was asked for gets at least, however late it was asked for. */
const LOAD_MS = 10_000;
/** After a worker has taken over, how soon a page whose load went through would have gone. */
const LOST_MS = 300;

let loading: Promise<ReloadFilm | null> | null = null;
/** What the water is to be made with; null once the card has gone. */
let wanted: { detailedMark: boolean } | null = null;

/** The card is up: have the water made, for a press that may come. */
export async function loadReloadWater(detailedMark: boolean): Promise<void> {
    wanted = { detailedMark };
    if (stillOnly()) return;
    loading ??= window.terramentorReload ? Promise.resolve(window.terramentorReload) : new Promise((resolve) => {
        const script = document.createElement('script');
        script.src = SCRIPT;
        script.onload = () => resolve(window.terramentorReload ?? null);
        script.onerror = () => { loading = null; script.remove(); resolve(null); };
        document.head.appendChild(script);
    });
    const film = await loading;
    if (wanted) film?.ready(true, wanted.detailedMark);
}

/** The card has gone without a press: give the graphics memory back. */
export function putReloadWaterAway(): void {
    wanted = null;
    window.terramentorReload?.ready(false);
}

/** The system or the learner asks for a page without moving pictures. */
const stillOnly = () => motionReduced() || window.matchMedia('(forced-colors: active)').matches;

/** The Reload button was pressed. */
export function reloadThroughWater(button: HTMLElement): void {
    const film = window.terramentorReload;
    if (film?.active) return;
    if (!film?.able || stillOnly() || document.visibilityState !== 'visible') { void installNewBuild(); return; }
    void behindWater(film, button);
}

async function behindWater(film: ReloadFilm, button: HTMLElement): Promise<void> {
    let asked = Date.now(), stopped = false, pressed = () => { };
    /** Resolves at the next press: Try again, or Escape. */
    let press = new Promise<void>((r) => { pressed = r; });
    const heard = () => { const now = pressed; press = new Promise<void>((r) => { pressed = r; }); now(); };
    let covered: Promise<void>;
    try {
        covered = film.start({
            button,
            lines: {
                label: i18n.t("Loading the new version"), again: i18n.t("Try again"),
                still: i18n.t("Still updating"), long: i18n.t("The new version is taking longer than usual."),
            },
            again: () => { asked = Date.now(); heard(); },
            stop: () => { stopped = true; heard(); },
        });
    } catch { film.drop(); void installNewBuild(); return; }
    while (!stopped && Date.now() - asked < GIVE_UP_MS) {
        const again = press;
        const go = await Promise.race([again.then(() => false), (async () => {
            if (!await ask('/api/build')) return false;
            await fetchNewVersion();
            await covered;
            // it can have gone since: a page is only loaded from a server that is there
            return !!await ask('/api/build');
        })()]);
        if (stopped) break;
        if (go) {
            await film.carry();
            if (stopped) break;
            // The new version's worker can take its time to take over, and then
            // does so the moment this page is being left. The old worker goes,
            // and with it the load it was carrying: nothing would ever come. A
            // page that is still here after that asks once more.
            const waiting = new AbortController();
            navigator.serviceWorker?.addEventListener('controllerchange', () => {
                void pause(LOST_MS).then(() => { if (!waiting.signal.aborted) window.location.reload(); });
            }, { once: true, signal: waiting.signal });
            window.location.reload();
            // The page ends here. A server that takes the request and never
            // answers it leaves this one up: the next press is heard, and the
            // wait has the same end as any other.
            await Promise.race([again, pause(Math.max(LOAD_MS, asked + GIVE_UP_MS - Date.now()))]);
            waiting.abort();
            window.stop();
        } else await Promise.race([again, pause(ASK_MS)]);
    }
    await film.leave();
    // The card is still up, and can be pressed again. That there is a new
    // version, which came in meanwhile, is what it says; heard now, it would
    // load the page by itself, of a server that may be gone.
    dropWaiting();
    if (wanted) film.ready(true, wanted.detailedMark);
}

/** Whether this page came up behind the water of a reload. */
export const reloadWaterShowing = (): boolean => window.terramentorReload?.active === true;

/** The page after the reload: `shown` is the moment its first screen is whole. */
export function finishReloadWater(shown: Promise<void>): void {
    const film = window.terramentorReload;
    if (!film?.active) return;
    void shown
        // The app's own start is over: the water does not share its last moments.
        .then(() => new Promise<void>((r) => { if ('requestIdleCallback' in window) requestIdleCallback(() => r(), { timeout: 500 }); else setTimeout(r, 100); }))
        .then(() => film.leave())
        .then(runWaiting);
}
