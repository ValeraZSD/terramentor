// In a file of its own: the water of a reload (src/reloadWater/film.ts) is one
// plain script that nothing else of the app may come into.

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
        setTimeout(() => { if (!signal?.aborted) window.location.reload(); }, LOST_MS);
    }, { once: true, signal });
    window.location.reload();
}
