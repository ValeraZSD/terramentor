import { useEffect, useRef, type ReactNode } from 'react';

/** Between a problem brought into view and the row, or the window's edge: clear of the fade. */
const SAID_GAP = 24;

/**
 * The welcome's way on: the last row of a step's card, always on screen.
 *
 * On a small phone the text of a step is taller than the screen, and the
 * button that goes on was under the fold: in German at 130% the only thing to
 * press was "Set up later". So the row holds to the bottom of the window while
 * the card runs on under it, and rests at the card's foot where the card fits,
 * as it did before.
 *
 * The fade above it lies over the empty gap at rest, so it is only seen while
 * there is more text to scroll to. A window too short to give up a row (a
 * phone on its side, a page zoomed far in, one that shrinks for the on-screen
 * keyboard) leaves it at the card's foot. `index.css` keeps a focused field
 * clear of it, at the same window height.
 *
 * `problem`: why the press on this row did nothing. The step says it above the
 * row's place at the card's foot, so with the row held up here it could be out
 * of sight; it is brought into view.
 *
 * The negative margins are the card's own padding: the row covers the card
 * from edge to edge (`!`: the step's `space-y` sets a bottom margin of its own).
 */
export default function StepBar({ children, problem }: { children: ReactNode; problem?: unknown }) {
    const row = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const said = problem ? row.current?.parentElement?.querySelector('[role="alert"], [role="status"]') : null;
        if (!said || !row.current) return;
        const at = said.getBoundingClientRect();
        const under = at.bottom + SAID_GAP - row.current.getBoundingClientRect().top;
        if (under > 0) window.scrollBy({ top: under });
        else if (at.top < 0) window.scrollBy({ top: at.top - SAID_GAP });
    }, [problem]);
    return (
        <div
            ref={row}
            data-step-bar=""
            className="sticky bottom-0 z-10 -mx-5 !-mb-5 flex flex-wrap items-center justify-between gap-2 rounded-b-2xl bg-surface px-5 pt-2 safe-pb-5 sm:-mx-8 sm:!-mb-8 sm:px-8 sm:safe-pb-8 [@media(max-height:30rem)]:relative before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-5 before:bg-gradient-to-t before:from-surface before:to-transparent"
        >
            {children}
        </div>
    );
}
