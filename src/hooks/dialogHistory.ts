/**
 * The phone's Back button, the browser's Back (a mouse's back key, Alt+Left,
 * an iPhone's edge swipe) closes the topmost open dialog, and never leaves the
 * page behind it.
 *
 * Back is a history traversal, so a dialog that wants it needs an entry of its
 * own: every open dialog owns one entry above the page's, at the same address,
 * marked with its depth (`tmDialog: 1, 2, …`). Back pops the top one, and the
 * dialog that owned it is asked to close, the way Escape asks it. This is the
 * pattern Android's own web apps and the "back stack overlay" hooks use; the
 * platform's `CloseWatcher` hears a phone's Back but not the browser's, and
 * Safari has none.
 *
 * The entries are not tied to dialogs one by one. There is ONE rule, applied
 * after every change (a dialog opened or closed, a Back, a route change): the
 * entry the browser is on carries as many marks as there are open dialogs.
 *  - Fewer: push the missing ones (a dialog opened, or one refused a Back:
 *    a form that asks before discarding stays open, so it gets its entry back).
 *  - More: go back over the extra ones (a dialog closed by its ✕, a button,
 *    Escape or a tap outside). Those entries share the page's address, so the
 *    page does not move.
 * A dialog whose action navigates (Go to project) leaves its entry under the
 * new page; Back from that page lands on it, finds no dialog to own it and
 * steps over it, so one press still reaches the page the dialog was opened
 * on. Forward cannot get past such an entry.
 * A `navigate(…, { replace: true })` while a dialog is open writes over its
 * mark; the rule pushes a new one, and the entry the replace meant to drop
 * stays under it, so leaving that page takes one more Back.
 */

import { useEffect, useRef } from 'react';

/** `back` returns true only when it is sure the overlay closed; anything else
 *  (a refusal, an ask, a step back, or not known) stops a Back that jumped
 *  over several entries at that overlay. */
type Open = { back: () => boolean | void };

const KEY = 'tmDialog';
const open: Open[] = [];
/** The depth of the entry the browser was on when we last looked. */
let known = 0;
/** A `history.go` of ours is under way: its popstate is not a Back, and until
 *  it lands nothing else moves the history. It cannot be called back, and it
 *  counts from wherever the browser is when it runs: a second step would add
 *  up with it and leave the page, a new entry would be stepped back from. */
let traversing = false;
/** A busy device takes seconds to land one. One that never reports (out of
 *  range) must not stop the rule for good. */
const STEP_DROPPED_MS = 10_000;
let traverseTimer: ReturnType<typeof setTimeout> | null = null;
/** The last move asked for meanwhile; it runs once the step has landed. */
let nextMove: { run: () => void; rewrites: boolean } | null = null;
let scheduled = false;
let listening = false;

function depthOf(state: unknown): number {
    const d = (state as Record<string, unknown> | null)?.[KEY];
    return typeof d === 'number' && d > 0 ? d : 0;
}

/** How many dialogs, menus and full-screen sessions are open over the page. */
export const openOverlays = (): number => open.length;

/** How many dialog marks an entry's state carries; 0 = the page itself. */
export const dialogDepthOf = depthOf;

function withoutMark(state: unknown): Record<string, unknown> {
    if (!state || typeof state !== 'object') return {};
    const { [KEY]: _mark, ...rest } = state as Record<string, unknown>;
    return rest;
}

function endTraversal() {
    traversing = false;
    if (traverseTimer) clearTimeout(traverseTimer);
    traverseTimer = null;
}

function startTraversal(dropped?: () => void) {
    endTraversal();
    traversing = true;
    traverseTimer = setTimeout(() => { endTraversal(); dropped?.(); schedule(); }, STEP_DROPPED_MS);
}

function reconcile() {
    if (traversing || typeof window === 'undefined') return;
    matchMarks();
    // That may have asked for a step of its own: then the move waits for it too.
    if (traversing) return;
    const move = nextMove;
    nextMove = null;
    move?.run();
}

function matchMarks() {
    const cur = depthOf(window.history.state);
    const want = open.length;
    if (cur < want) {
        // The router's own fields (its key and index) are copied, so it reads
        // these entries as the page they sit on.
        const base = withoutMark(window.history.state);
        try {
            for (let d = cur + 1; d <= want; d++) window.history.pushState({ ...base, [KEY]: d }, '');
        } catch {
            // A browser that rate-limits history calls (Safari refuses past
            // ~100 in 30 s) throws: the dialogs stay open as they are, and Back
            // over them acts as it did before this rule.
        }
        known = depthOf(window.history.state);
    } else if (cur > want) {
        startTraversal();
        try {
            window.history.go(want - cur);
        } catch {
            endTraversal();
            known = cur;
        }
    } else {
        known = cur;
    }
}

/** After the current task: a close and the dialog it reveals settle first, so
 *  a refused Back and a ConfirmDialog it opened are counted together. */
function schedule() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => { scheduled = false; reconcile(); }, 0);
}

function onPop(e: PopStateEvent) {
    const now = depthOf(e.state);
    if (traversing) {
        endTraversal();
        known = now;
        schedule();
        return;
    }
    const dropped = known - now;
    known = now;
    // Back over N marks asks the top N overlays to close, top first, and stops
    // at the first one that is not sure it closed: a dialog that refuses or
    // asks keeps the ones under it open, and the rule gives their entries back.
    // Landing on a mark from below (Back from a page a dialog navigated to, or
    // Forward) closes nothing: the rule then steps over the stale entry.
    // A close that throws must not leave the rest of the rule undone.
    try {
        if (dropped > 0) {
            for (const d of open.slice(-dropped).reverse()) if (d.back() !== true) break;
        }
    } finally {
        schedule();
    }
}

function listen() {
    if (listening || typeof window === 'undefined') return;
    listening = true;
    window.addEventListener('popstate', onPop);
    // A reload while a dialog was open comes back on a marked entry with no
    // dialog: step off it, or the first Back would seem to do nothing.
    known = depthOf(window.history.state);
    if (known) schedule();
}

listen();

/**
 * A dialog is open: Back calls `back` while it is the topmost. Returns the
 * close: call it when the dialog goes away by any route.
 */
export function holdBackEntry(back: () => boolean | void): () => void {
    listen();
    const entry: Open = { back };
    open.push(entry);
    schedule();
    return () => {
        const i = open.indexOf(entry);
        if (i >= 0) open.splice(i, 1);
        schedule();
    };
}

/**
 * A floating list or menu (Select, MenuPopover, the model picker) that is not
 * a `useDialogFocus` overlay: while it is open, Back closes it, as Escape
 * does, and not the dialog it sits in.
 */
export function useBackClose(isOpen: boolean, close: () => void) {
    const closeRef = useRef(close);
    closeRef.current = close;
    useEffect(() => {
        if (!isOpen) return;
        // A list or menu always closes on Back, so a jump may go on past it.
        return holdBackEntry(() => { closeRef.current(); return true; });
    }, [isOpen]);
}

/** The route changed: a dialog that stayed open over the new page needs its
 *  entry above that page, not under it, and the new entry's depth is the one
 *  the next Back is measured from. */
export function dialogHistoryRouteChanged() {
    schedule();
}

/**
 * Someone else's `history.go` is about to run (`placeHistory.ts` stepping
 * back to a page already behind): its popstate is a move, not a Back, and
 * until it lands the entry the browser reports is the one being left. A
 * dialog closed in the same tick (its button went to that page) must not
 * step back over its mark as well: the two traversals would add up and land
 * one entry short. The rule runs again once the move lands; `dropped` is
 * called when it never does.
 */
export function dialogHistoryTraversing(dropped: () => void) {
    startTraversal(dropped);
}

/** While a step back is under way, keeps `run` until it has landed and returns
 *  true; false when nothing is under way. The last move asked for wins, but one
 *  that only `rewrites` the page's own address never takes a page's place. */
export function afterHistoryStep(run: () => void, rewrites: boolean): boolean {
    if (!traversing) {
        // The step has landed, and what waited for it has yet to run: this is
        // newer, but a rewritten address still leaves the page asked for.
        if (!rewrites || nextMove?.rewrites) nextMove = null;
        return false;
    }
    if (!rewrites || nextMove?.rewrites !== false) nextMove = { run, rewrites };
    return true;
}
