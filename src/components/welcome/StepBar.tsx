import { useEffect, useRef, type ReactNode } from 'react';

/** Between a problem brought into view and the row, or the window's edge. */
const SAID_GAP = 24;

/**
 * Why a press did nothing, brought into view: a step says it in its own text,
 * which can lie under the row or out of the window. The ref goes on the
 * message; a new `problem` moves the page to it. Set it to nothing before a
 * retry, or the same failure twice moves the page only once.
 */
export function useSaidInView<T extends HTMLElement>(problem: unknown) {
    const said = useRef<T>(null);
    useEffect(() => {
        const row = document.querySelector('[data-step-bar]');
        if (!problem || !said.current || !row) return;
        const at = said.current.getBoundingClientRect();
        if (!at.height) return;
        const under = at.bottom + SAID_GAP - row.getBoundingClientRect().top;
        const above = at.top - SAID_GAP;
        // One too tall for the space starts at its first line.
        if (under > 0) window.scrollBy({ top: Math.min(under, above) });
        else if (at.top < 0) window.scrollBy({ top: above });
    }, [problem]);
    return said;
}

/**
 * The welcome's way on: the last row of a step's card, always on screen.
 *
 * On a small phone the text of a step is taller than the screen, and the
 * button that goes on was under the fold: in German at 130% the only thing to
 * press was "Set up later". So the row holds to the bottom of the window while
 * the card runs on under it, and rests at the card's foot where the card fits,
 * as it did before (a phone with a home bar adds its inset there too).
 *
 * The line on its top edge says that more text runs under it, also where the
 * cut falls in an empty gap. At rest there is nothing under it, and the first
 * element here, which stays in the text, lies over the line.
 *
 * A window too short to give up a row (a phone on its side, a page zoomed far
 * in, one that shrinks for the on-screen keyboard) leaves it at the card's
 * foot. `index.css` keeps a focused field clear of it, at the same window
 * height.
 *
 * The negative margins are the card's own padding: the row covers the card
 * from edge to edge (`!`: the step's `space-y` sets a bottom margin of its own).
 */
export default function StepBar({ children }: { children: ReactNode }) {
    return (
        <>
            <div aria-hidden="true" className="relative z-20 -mx-5 !mt-4 !-mb-0.5 h-0.5 bg-surface sm:-mx-8" />
            <div
                data-step-bar=""
                className="sticky bottom-0 z-10 -mx-5 !mt-0 !-mb-5 flex flex-wrap items-center justify-between gap-2 rounded-b-2xl bg-surface px-5 pt-3 safe-pb-5 sm:-mx-8 sm:!-mb-8 sm:px-8 sm:safe-pb-8 [@media(max-height:30rem)]:relative before:absolute before:inset-x-0 before:top-0 before:border-t before:border-line"
            >
                {children}
            </div>
        </>
    );
}
