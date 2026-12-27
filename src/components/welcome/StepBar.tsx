import type { ReactNode } from 'react';

/**
 * The welcome's way on: the last row of a step's card, always on screen.
 *
 * On a small phone the text of a step is taller than the screen, and the
 * button that goes on was under the fold: in German at 130% the only thing to
 * press was "Set up later". So the row holds to the bottom of the window while
 * the card runs on under it, and rests at the card's foot where the card fits,
 * which looks exactly as it did.
 *
 * The fade above it lies over the empty gap at rest, so it is only seen while
 * there is more text to scroll to. A window too short to give up a row (a
 * phone on its side, a page zoomed far in) leaves it at the card's foot.
 * `index.css` keeps a focused field clear of it.
 *
 * The negative margins are the card's own padding: the row covers the card
 * from edge to edge (`!`: the step's `space-y` sets a bottom margin of its own).
 */
export default function StepBar({ children }: { children: ReactNode }) {
    return (
        <div
            data-step-bar=""
            className="sticky bottom-0 z-10 -mx-5 !-mb-5 flex flex-wrap items-center justify-between gap-2 rounded-b-2xl bg-surface px-5 pt-2 safe-pb-5 sm:-mx-8 sm:!-mb-8 sm:px-8 sm:safe-pb-8 [@media(max-height:22rem)]:static before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-5 before:bg-gradient-to-t before:from-surface before:to-transparent"
        >
            {children}
        </div>
    );
}
