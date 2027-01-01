// The flash that shows where a dragged item landed. A drop updates the list at
// once, so the item is simply somewhere else on the next frame and the eye has
// to hunt for it. The ring in the accent the item carried while dragged stays
// on it where it now sits, holds a moment and fades. Drawn by `.drop-flash` in
// `index.css`, requested by each drag surface on a drop that changed the order.
//
// Kept outside React because the item may not be the element that was dragged:
// a row carried into another category card REMOUNTS there, a project moved
// to another section is a new card, and in the Projects grid the flash starts
// on the overlay flying home and carries on on the card it lands on (dnd-kit
// hides that card until then). The request is keyed by what moved
// (`node:<id>`, `project:<id>`) and stamped with when the flash starts, so a
// card mounted mid-flash resumes it (a negative animation delay) instead of
// replaying it, and a re-render changes nothing. One key per item, not per
// surface: a topic moved on the Outline board also flashes in the Navigation
// list, since both show it.

export const DROP_FLASH_MS = 900;

type Clock = { now: () => number; schedule: (run: () => void, ms: number) => void };

export function createDropFlash(clock: Clock) {
    const starts = new Map<string, number>();
    // The last start each key was given, kept when its flash is ended early: a
    // start names one drop, and a coarse clock can return the same instant
    // twice. Let go once the flash's own time is up, when no later reading of
    // the clock can match it, so a long session holds only recent drops.
    const lastStart = new Map<string, number>();
    const listeners = new Set<() => void>();
    const notify = () => listeners.forEach((l) => l());
    return {
        /** Flash `key` where it lands, starting now. Returns the flash's start, which names this drop's flash. */
        request(key: string): number {
            const at = Math.max(clock.now(), (lastStart.get(key) ?? -Infinity) + 1);
            lastStart.set(key, at);
            starts.set(key, at);
            notify();
            clock.schedule(() => {
                // A newer drop of the same item owns the entries now.
                if (lastStart.get(key) === at) lastStart.delete(key);
                if (starts.get(key) !== at) return;
                starts.delete(key);
                notify();
            }, DROP_FLASH_MS);
            return at;
        },
        /**
         * Stop `key`'s flash: it is picked up again. The class comes off while
         * it is dragged, so the next drop starts a fresh animation instead of
         * shifting the one still running (same name, so CSS would not restart it).
         */
        end(key: string): void {
            if (starts.delete(key)) notify();
        },
        /**
         * Stop `key`'s flash only if it is still the one that started at
         * `start`: the server refused that drop, so the item goes back and the
         * flash would point where it never went. A refusal can arrive after a
         * slow queue, when the same item has been dropped again and flashes
         * for a write that may well land; that flash is left alone.
         */
        endIf(key: string, start: number | undefined): void {
            if (start === undefined || starts.get(key) !== start) return;
            starts.delete(key);
            notify();
        },
        /** When `key`'s flash starts, or undefined when it is not flashing. */
        startOf(key: string): number | undefined {
            return starts.get(key);
        },
        subscribe(listener: () => void): () => void {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        /** How many items the store still holds anything for (the gate's leak check). */
        held(): number {
            return new Set([...starts.keys(), ...lastStart.keys()]).size;
        },
        /** The animation delay an element mounted now gives a flash starting at `start`: negative once it is under way. */
        delayFor(start: number): number {
            return Math.round(start - clock.now());
        },
    };
}

const dropFlash = createDropFlash({
    now: () => performance.now(),
    schedule: (run, ms) => { setTimeout(run, ms); },
});

export const flashAfterDrop = dropFlash.request;
export const endDropFlash = dropFlash.end;
export const endDropFlashIf = dropFlash.endIf;
export const dropFlashStart = dropFlash.startOf;
export const subscribeDropFlash = dropFlash.subscribe;
export const dropFlashDelay = dropFlash.delayFor;

/**
 * The same ring on a topic just added, once the dialog it was typed in is gone:
 * that dialog gives focus back to the button that opened it, and the browser
 * scrolls a focused button back into view.
 */
export const flashAdded = (id: number) => { requestAnimationFrame(() => requestAnimationFrame(() => flashAfterDrop(`node:${id}`))); };
