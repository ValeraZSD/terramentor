/**
 * The page changing its background in ONE step.
 *
 * Changing the theme, a colour or the background used to paint the new
 * colours at once and name a picture the browser did not have yet, so the page
 * went plain, then the picture came in, then the cards in Settings one by one
 * (filmed on a photo background: 330-400 ms of plain page, up to seven
 * separate changes).
 *
 * So a repaint names its pictures first. The page on view stays as it is while
 * they load and decode, and changes when they are ready: colours, picture and
 * the cards showing the choices together, in a short cross-fade. What the
 * learner pressed answers at once; only the page waits, and never past
 * `PAGE_CAP_MS`.
 *
 * A colour being dragged is followed as fast as pictures can be drawn: one is
 * asked for at a time, and when it lands the newest colour is asked for next.
 */

import { holdingScreen } from './screenSwap';

/** The longest the page keeps its old look for a new picture. A computer draws
 *  one in 0.05-0.4 s; past this the new colours show without it. */
const PAGE_CAP_MS = 1500;
/** How much longer the page waits for the cards, once its own picture is
 *  here. Cards that take longer change after it, together. */
const CARDS_WAIT_MS = 120;
/** The same for a step of a drag, whose next picture is asked for only once
 *  this one is here. */
const DRAG_CAP_MS = 5000;

/** Pictures decoded and held, so the browser paints them in the frame that
 *  names them. The oldest are let go. */
const held = new Map<string, HTMLImageElement>();
const MAX_HELD = 60;
const loading = new Map<string, Promise<boolean>>();

const addressOf = (css: string) => /^url\("([^"]*)"\)$/.exec(css)?.[1] ?? null;
/** False where pictures cannot be decoded ahead (a test's document). */
const canDecode = () => typeof Image === 'function' && typeof Image.prototype.decode === 'function';

/** Whether a CSS `url()` can be painted now without a gap. */
export function pictureReady(css: string | null): boolean {
    return !css || held.has(css) || !canDecode();
}

/** Load and decode a CSS `url()`. False when it cannot be had. */
export function loadPicture(css: string): Promise<boolean> {
    const have = held.get(css);
    if (have) {
        // Used again: the last to be let go.
        held.delete(css);
        held.set(css, have);
        return Promise.resolve(true);
    }
    const src = addressOf(css);
    if (!src || !canDecode()) return Promise.resolve(true);
    let work = loading.get(css);
    if (!work) {
        const img = new Image();
        img.src = src;
        work = img.decode().then(() => {
            held.set(css, img);
            if (held.size > MAX_HELD) held.delete(held.keys().next().value as string);
            return true;
        }, () => false).finally(() => loading.delete(css));
        loading.set(css, work);
    }
    return work;
}

const after = (ms: number) => new Promise<false>(resolve => setTimeout(() => resolve(false), ms));

export interface Repaint {
    /** The page's picture, as CSS, or null for none. */
    page: string | null;
    /** The pictures of the cards on view that change with it. */
    cards: string[];
    /** The page, painted. `cards` says whether theirs are ready too. */
    paint: (cards: boolean) => void;
    /** The cards alone, when theirs came later. */
    paintCards: () => void;
    /** One of a run of changes (a drag): painted straight, no cross-fade, and
     *  painted even when a newer one is already waiting. */
    quick: boolean;
}

let newest: Repaint | null = null;
let busy = false;
/** The repaint on view: late cards, or a transition not begun yet, never
 *  replace a newer one's. */
let last: Repaint | null = null;
/** Ends the wait for a picture nobody wants any more. */
let stopWaiting = () => {};

/** Ask for a repaint. With every picture ready it happens now; otherwise when
 *  they are, unless a newer one has been asked for by then. */
export function repaint(job: Repaint): void {
    newest = job;
    if (busy) {
        // A step of a drag lets the one before it land, so the page follows.
        if (!job.quick) stopWaiting();
        return;
    }
    if (pictureReady(job.page) && job.cards.every(pictureReady)) {
        newest = null;
        inOneStep(job, true);
        return;
    }
    void run();
}

/** Forget a repaint still waiting: the page is being painted from fresh settings. */
export function dropRepaint(): void { newest = null; last = null; }

async function run(): Promise<void> {
    busy = true;
    try {
        while (newest) {
            const job = newest;
            // The page's first: the server draws one picture at a time.
            const page = job.page ? loadPicture(job.page) : Promise.resolve(true);
            const cards = Promise.all(job.cards.map(loadPicture)).then(() => true);
            const stopped = new Promise<false>(resolve => { stopWaiting = () => resolve(false); });
            const here = await Promise.race([page, stopped, after(job.quick ? DRAG_CAP_MS : PAGE_CAP_MS)]);
            if (newest !== job) {
                if (here && job.quick && newest?.quick) inOneStep(job, false);
                continue;
            }
            const together = await Promise.race([cards, stopped, after(CARDS_WAIT_MS)]);
            if (newest !== job) continue;
            newest = null;
            inOneStep(job, together);
            if (!together) void cards.then(() => { if (!newest && last === job) job.paintCards(); });
        }
    } finally {
        busy = false;
    }
}

type ViewTransitionStart = (update: () => Promise<void>) => { ready: Promise<void>; finished: Promise<void>; updateCallbackDone: Promise<void> };

/** Paint with the browser's cross-fade between the two looks (index.css gives
 *  its length), or straight where there is none, or while a move to another
 *  screen holds the page: a second transition would cut that one short. */
function inOneStep(job: Repaint, cards: boolean): void {
    last = job;
    const draw = () => { if (last === job) job.paint(cards); };
    const start = typeof document === 'undefined' ? undefined
        : (document as Document & { startViewTransition?: ViewTransitionStart }).startViewTransition;
    if (job.quick || holdingScreen() || typeof start !== 'function' || document.visibilityState !== 'visible'
        || document.documentElement.getAttribute('data-motion') === 'reduce') { draw(); return; }
    let drawn = false;
    const once = () => { if (!drawn) { drawn = true; draw(); } };
    try {
        const transition = start.call(document, async () => {
            once();
            // React draws the store's change in a microtask of its own.
            await Promise.resolve();
        });
        transition.ready.catch(() => {});
        transition.finished.catch(() => {});
        transition.updateCallbackDone.catch(() => {});
    } catch {
        once();
    }
}
