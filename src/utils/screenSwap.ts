/**
 * Moving from one screen to the next in ONE step.
 *
 * A route drawn the moment the address changes, before anything it shows has
 * arrived, turns one click into several screens: the old one, an empty page,
 * then the new one arriving piece by piece (the tree, the dashboard's
 * sections, the pace pill), each piece moving the ones below it. Filmed frame
 * by frame, opening a course from the Projects grid that way is six states in
 * half a second, 300 ms of them a blank page.
 *
 * So a move keeps the OLD screen on view while the new one is drawn and its
 * first reads come in, and swaps when the new screen is whole: no read it
 * started still open, no route still downloading. The browser's view
 * transition does the holding (it shows a picture of the old screen while the
 * page underneath changes) and a short cross-fade does the swap. A screen
 * that is not whole by `HOLD_CAP_MS` is shown as it is: a page that looks
 * frozen is worse than one still filling in.
 *
 * Where the browser has no view transitions, or the page is hidden, the new
 * screen is drawn at once.
 */

/** The longest the old screen is held for a new one. Nothing on screen
 *  answers the click while it is held, and much past half a second that
 *  reads as a click that was missed. A local read takes 10-300 ms. */
export const HOLD_CAP_MS = 600;
/** Checks in a row with nothing open before the new screen counts as whole:
 *  one more than the first, since a read that finishes often starts the next
 *  (the tree, then the dashboard that reads it). */
const QUIET_CHECKS = 2;
const CHECK_MS = 16;

/** Reads in flight, by when each started (`performance.now()`). */
const reads = new Map<number, number>();
let readSeq = 0;
/** Every read in flight, those no screen waits on (below) as well. */
let openReads = 0;

/**
 * Reads no screen waits on to look whole: anything that may go to a model
 * provider over the network (health probes, model lists, thinking levels,
 * serving endpoints: hundreds of ms to seconds), the update and build checks,
 * the list of computers that sync, asked of the sync server, and the report
 * marks on items, which add a small badge. Waiting on these
 * held every visit to the home page and to Settings to the cap.
 */
const BACKGROUND_READ = /^\/api\/(?:ai\/(?:status|generation-status|models|endpoints|efforts|model-facts|connections\/\d+\/models)|embeddings\/(?:status|models)|media-descriptions\/status|updates|build|version|item-reports|sync-client\/computers)(?:[/?]|$)/;

/** Count a read while it is open. Only GETs: a screen waits on what it reads. */
export function trackRead<T>(work: Promise<T>, method?: string, url?: string): Promise<T> {
    if (method && !/^get$/i.test(method)) return work;
    openReads++;
    const over = () => { openReads--; };
    work.then(over, over);
    if (url && BACKGROUND_READ.test(url)) return work;
    const id = ++readSeq;
    reads.set(id, performance.now());
    const done = () => { reads.delete(id); };
    work.then(done, done);
    return work;
}

/** Reads started at or after `since` that have not finished. */
export function readsOpenSince(since: number): number {
    let n = 0;
    for (const at of reads.values()) if (at >= since) n++;
    return n;
}

/** Checks in a row with nothing open (about 200 ms) before the first screen
 *  counts as answered: a card drawn by one answer asks for the next once it is
 *  on the page. Counted, not timed: drawing it can keep a slow phone busy for
 *  longer than that, and the first check after it would find nothing open. */
const READS_OVER_CHECKS = 13;
/** The longest `afterReads` waits: as long as Today's first card waits for the
 *  model's status (StartHereCard). */
export const AFTER_READS_CAP_MS = 6000;

/** Run `then` once no read is open, the background ones included, or at the
 *  cap. For the code of screens nobody has opened yet: a browser asks one
 *  server only a few things at a time, and a hundred files asked for first
 *  kept a card of the first screen waiting for seconds. Returns a way to call
 *  it off. */
export function afterReads(then: () => void): () => void {
    const since = performance.now();
    let quiet = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
        quiet = openReads > 0 ? 0 : quiet + 1;
        if (quiet >= READS_OVER_CHECKS || performance.now() - since >= AFTER_READS_CAP_MS) return then();
        timer = setTimeout(check, CHECK_MS);
    };
    check();
    return () => clearTimeout(timer);
}

/** A route still downloading, or a part of the screen saying it is not ready.
 *  A move looks inside `main`; start-up looks at the whole app, since the
 *  welcome's code loads, and the sign-in is drawn, outside the layout's
 *  `main`. */
function screenBusy(within = 'main'): boolean {
    return !!document.querySelector(`${within} [aria-busy="true"]:not(button)`);
}

let swapSeq = 0;
/** The move whose old screen is on view now, or 0. */
let holding = 0;
export const holdingScreen = () => holding > 0;

/** The move made now is drawn at once, holding nothing: it leaves the welcome,
 *  which is not one of the app's screens. What would be held is Today, drawn
 *  for a moment under the old address, or a picture of the water that covers
 *  the page. For that one move, and only if it comes within the second. */
let atOnceUntil = 0;
export function moveAtOnce(): void { atOnceUntil = performance.now() + 1000; }

/** The screen on view changed without a swap (a move back to it, or within
 *  it): a swap still waiting must not hold the page for a screen it no longer
 *  draws. */
export function endHold(): void { swapSeq++; }

/** Resolves once the screen drawn after `since` is whole, or at the cap, or
 *  when a newer move takes over. */
function whole(since: number, seq: number): Promise<void> {
    return new Promise((resolve) => {
        let quiet = 0;
        // setTimeout, never requestAnimationFrame: while the old screen is
        // held the page does not paint, so a frame callback would never run.
        const check = () => {
            if (seq !== swapSeq || performance.now() - since >= HOLD_CAP_MS) return resolve();
            quiet = readsOpenSince(since) > 0 || screenBusy() ? 0 : quiet + 1;
            if (quiet >= QUIET_CHECKS) return resolve();
            setTimeout(check, CHECK_MS);
        };
        setTimeout(check, CHECK_MS);
    });
}

/** How long a first screen that is drawn waits for its reads and its busy
 *  parts: one that hangs must not keep a usable screen from the learner. */
export const FIRST_SCREEN_READS_MS = 1500;
/** The longest the app is kept out of sight while there is nothing to see:
 *  nothing drawn, or a screen whose code still downloads (`data-code-loading`,
 *  on its placeholder), never one that is here and waits for data. The start
 *  screen (index.html) is on view meanwhile, and leaving it for an empty page
 *  is worse than waiting. */
export const FIRST_SCREEN_CAP_MS = 8000;
/** How long the app fades in: when the drawing was on view (which first
 *  leaves, index.css), and when the app was here before it began to show. */
const LEAVE_MS = 280;
const LEAVE_QUICK_MS = 160;
/** Frames the browser gets to draw the app before the fade's clock starts. */
const PAINT_FRAMES = 3;
/** Added to it when no animation ever reports its end, and the longest wait
 *  for those frames: a hidden tab has neither. */
const LEAVE_SLACK_MS = 1000;
/** Frames the first screen is drawn under the phone app's start-up mark before
 *  that goes. Counted, not timed: the next frame waits for a slow drawing. */
const FRAMES_UNDER_MARK = 4;

/**
 * Show the app once its first screen is whole. Until then `#root` is hidden
 * (`html[data-first-screen]`, index.css) and the page shows only its
 * background and, on a slower start, the drawing in index.html, so opening the
 * app is one step from that to the screen, not a header over an empty page,
 * then cards, then each card's dates. "Whole" is the move's test plus
 * something drawn at all: before the app knows whether a password or the
 * welcome comes first it draws nothing. Then the drawing fades out and the app
 * in.
 *
 * In the phone app the mark of its start-up screen stands instead of that
 * drawing (`html[data-starting]`), also past the cap: with nothing drawn yet
 * there is nothing to show in its place. It covers the first screen until the
 * phone has drawn that, then goes in one step: taken away together with
 * `data-first-screen`, it left an empty page for as long as the drawing took,
 * seconds on a slow phone.
 *
 * Resolves when it is shown. `covered`: something opaque is over the whole page
 * meanwhile (the film of an update, utils/updateMoment.ts, or the water of a
 * reload, utils/reloadWater.ts). Then every read is waited for up to the cap,
 * and nothing fades, since what covers the page reveals it. `cards`: the
 * stream's cards too, so that a film never leaves to show a spinner; a reload
 * does not keep anyone for a model that is writing them.
 */
export function revealFirstScreen({ covered = false, cards = covered }: { covered?: boolean; cards?: boolean } = {}): Promise<void> {
    const root = document.documentElement;
    const marked = root.hasAttribute('data-starting');
    let shown = () => {};
    const promise = new Promise<void>((resolve) => { shown = resolve; });
    let leaving = false;
    const done = () => {
        leaving = false;
        document.getElementById('root')?.removeEventListener('animationend', ended);
        document.getElementById('start')?.remove();
        root.removeAttribute('data-first-screen');
        root.style.removeProperty('--start-from');
        root.style.removeProperty('--first-screen-ms');
        shown();
    };
    // The fade's own end, not a timer of its length: a slow phone draws its
    // first frame late, and a timer would cut the fade short there.
    const ended = (e: Event) => { if (e.target === e.currentTarget) done(); };
    const uncover = (frames: number) => {
        if (frames > 0) window.requestAnimationFrame(() => uncover(frames - 1));
        else root.removeAttribute('data-starting');
    };
    const reveal = () => {
        if (marked) {
            done();
            return uncover(FRAMES_UNDER_MARK);
        }
        if (covered || root.getAttribute('data-motion') === 'reduce') return done();
        // An app at opacity 0 has never been painted, and on a slow device its
        // first paint can take half the fade's length: a fade started now would
        // be seen from its middle. So it is painted first, too faint to see.
        root.setAttribute('data-first-screen', 'painting');
        let frames = 0;
        const next = () => window.requestAnimationFrame(() => { if (++frames < PAINT_FRAMES) next(); else leave(); });
        next();
        setTimeout(leave, LEAVE_SLACK_MS);
    };
    const leave = () => {
        if (root.getAttribute('data-first-screen') !== 'painting') return;
        const start = document.getElementById('start');
        // It may be part-way through its own fade in: it leaves from there.
        const from = start ? getComputedStyle(start).opacity || '0' : '0';
        const ms = Number(from) > 0 ? LEAVE_MS : LEAVE_QUICK_MS;
        root.style.setProperty('--start-from', from);
        root.style.setProperty('--first-screen-ms', `${ms}ms`);
        root.setAttribute('data-first-screen', 'leaving');
        leaving = true;
        document.getElementById('root')?.addEventListener('animationend', ended);
        setTimeout(() => { if (leaving) done(); }, ms + LEAVE_SLACK_MS);
    };
    const started = performance.now();
    let quiet = 0;
    const check = () => {
        const waited = performance.now() - started;
        const drawn = (document.getElementById('root')?.childElementCount ?? 0) > 0;
        if (waited >= FIRST_SCREEN_CAP_MS && (drawn || !marked)) return reveal();
        const unfinished = covered || waited < FIRST_SCREEN_READS_MS
            ? readsOpenSince(0) > 0 || screenBusy('#root') || (cards && !!document.querySelector('#root [data-feed-building]'))
            : !!document.querySelector('#root [data-code-loading]');
        quiet = !drawn || unfinished ? 0 : quiet + 1;
        if (quiet >= QUIET_CHECKS) return reveal();
        setTimeout(check, CHECK_MS);
    };
    root.setAttribute('data-first-screen', 'pending');
    setTimeout(check, CHECK_MS);
    return promise;
}

type ViewTransitionStart = (update: () => Promise<void>) => {
    ready: Promise<void>; finished: Promise<void>; updateCallbackDone: Promise<void>;
};

/**
 * Draw the next screen with `draw` (which must render it synchronously, e.g.
 * through `flushSync`), keeping the current one on view until the new one is
 * whole. `draw` always runs, exactly once, whatever the browser supports; at
 * once when the move asked for that (`moveAtOnce`).
 */
export function swapScreen(draw: () => void): void {
    const seq = ++swapSeq;
    const start = (document as Document & { startViewTransition?: ViewTransitionStart }).startViewTransition;
    const atOnce = performance.now() < atOnceUntil;
    atOnceUntil = 0;
    if (atOnce || typeof start !== 'function' || document.visibilityState !== 'visible') { draw(); return; }
    let drawn = false;
    holding = seq;
    try {
        const transition = start.call(document, async () => {
            const since = performance.now();
            drawn = true;
            draw();
            await whole(since, seq);
        });
        // A transition skipped by a newer one, or by the page being hidden,
        // rejects these; the screen is drawn either way.
        transition.ready.catch(() => {});
        transition.finished.catch(() => {});
        const release = () => { if (holding === seq) holding = 0; };
        transition.updateCallbackDone.then(release, release);
    } catch {
        holding = 0;
        if (!drawn) draw();
    }
}
