import { useLayoutEffect, useState } from 'react';
import type { RefObject } from 'react';

/**
 * Whether every `[data-word]` inside `ghost` fits its box on one line, whole.
 *
 * For a row of equal cells, each an icon with its word under it (the phone's
 * places, a course's views): the row draws the words only when all of them
 * fit, and the icons alone (the words kept for a screen reader) when one does
 * not. A word broken mid-way ("Dash/boar/d" at the largest text size) reads as
 * a fault, and one cell without its word beside three with theirs reads as a
 * missing label.
 *
 * `ghost` is an unseen copy of the row with the words always laid out, so the
 * answer does not depend on which form is drawn now. It must clip
 * (`overflow-hidden`): a word that does not fit spills out of its box, and
 * even unseen, that spill widens the page and lets it scroll sideways. `key` changes when the
 * words do (a language, a cell more or less) or the row is drawn again.
 */
export function useWordsFit(ghost: RefObject<HTMLElement | null>, key: string): boolean {
    const [fit, setFit] = useState(true);
    useLayoutEffect(() => {
        const el = ghost.current;
        if (!el) return;
        const measure = () => {
            const words = [...el.querySelectorAll<HTMLElement>('[data-word]')];
            setFit(words.every(w => w.scrollWidth <= w.clientWidth + 1));
        };
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        for (const w of el.querySelectorAll('[data-word]')) ro.observe(w);
        return () => ro.disconnect();
    }, [ghost, key]);
    return fit;
}
