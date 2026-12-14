import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { scrolledFromStart } from '../../utils/direction';
import { meterShare } from './meterShare';

/**
 * A bar along the foot of a drawing wider than its stage: it says the drawing
 * scrolls sideways, how much of it is in view and where. A phone's (and a
 * Mac's) scrollbar shows only while a finger moves it, so a drawing cut off at
 * the card's edge gave no sign that a swipe would show the rest, least of all
 * a still one waiting under Play.
 *
 * Drawn only while the stage overflows AND the browser's own scrollbar takes
 * no room: a mouse on Windows already shows one, and two bars would be one too
 * many. Drawn, it hides the browser's overlay bar on the stage (`data-meter`),
 * which a swipe would flash over it. It sits in the stage's bottom padding, outside the drawing, so the
 * held dim does not fade it, and takes no pointer, so a swipe on it scrolls
 * the stage. Hidden from screen readers: the stage is what they meet, and
 * what scrolls. The thumb moves by a custom property written on each scroll,
 * not by a render, and from the inline start, so right to left it starts at
 * the right.
 */
export default function ScrollMeter({ stageRef, on }: { stageRef: RefObject<HTMLElement | null>; on: boolean }) {
    // The share of the drawing in view; 0 = no bar.
    const [share, setShare] = useState(0);
    const barRef = useRef<HTMLDivElement>(null);
    const at = useRef(0);
    const place = () => barRef.current?.style.setProperty('--meter-at', String(at.current));

    useLayoutEffect(() => {
        const st = stageRef.current;
        if (!st || !on) { setShare(0); return; }
        // Measured when the stage or its drawing changes size; a scroll only
        // moves the thumb, from the room measured then.
        let room = 0;
        const follow = () => {
            at.current = room > 0 ? Math.min(1, Math.max(0, scrolledFromStart(st) / room)) : 0;
            place();
        };
        const read = () => {
            room = st.scrollWidth - st.clientWidth;
            const cs = getComputedStyle(st);
            const next = meterShare(st, (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0));
            setShare(next);
            // Drawn, it stands in for the browser's own overlay bar, which a
            // swipe would otherwise flash in the same place (index.css).
            // An attribute, not a class: React writes the stage's classes.
            if ((next > 0) !== st.hasAttribute('data-meter')) st.toggleAttribute('data-meter', next > 0);
            follow();
        };
        read();
        st.addEventListener('scroll', follow, { passive: true });
        // A drawing's width is its renderer's direct child's (renderAnimation
        // sizes its own stage in px), so the stage and those children are watched,
        // and a new drawing swapped in is watched in turn.
        const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
        const watch = () => { sizes?.disconnect(); sizes?.observe(st); for (const child of Array.from(st.children)) sizes?.observe(child); };
        watch();
        const swaps = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => { watch(); read(); });
        swaps?.observe(st, { childList: true });
        return () => { st.removeEventListener('scroll', follow); sizes?.disconnect(); swaps?.disconnect(); st.removeAttribute('data-meter'); };
    }, [stageRef, on]);
    // The bar is new after a render that showed it: place its thumb at once.
    useLayoutEffect(place);

    if (share <= 0) return null;
    return (
        <div
            ref={barRef}
            data-scroll-meter=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-2 bottom-0.5 h-1 rounded-full bg-slate-200 sm:inset-x-3 sm:bottom-1 dark:bg-slate-800 forced-colors:forced-color-adjust-none forced-colors:bg-[Canvas]"
        >
            <div
                className="absolute inset-y-0 rounded-full bg-slate-500 dark:bg-slate-400 forced-colors:bg-[CanvasText]"
                style={{ width: `${share * 100}%`, insetInlineStart: `calc((100% - ${share * 100}%) * var(--meter-at, 0))` }}
            />
        </div>
    );
}
