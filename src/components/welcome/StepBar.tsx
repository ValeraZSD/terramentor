import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ChevronDown } from 'lucide-react';
import ActionLine from '../ui/ActionLine';
import { Button, IconButton } from '../ui/Button';
import { motionReduced } from '../../utils/accessibility';

/**
 * Between a problem brought into view and the row, or the window's edge, in rem:
 * clear of the arrow's strip, which "Larger text and buttons" makes 2.75rem tall.
 */
const SAID_GAP = 3.5;

/** Where the header takes a phone's Back. */
export const BACK_CORNER = 'welcome-back';

const BOX = {
    marginInline: 'calc(-1 * var(--pad))',
    marginBottom: 'calc(-1 * var(--pad))',
    padding: '0.5rem var(--pad) max(var(--pad), var(--safe-bottom))',
};

/**
 * Why a press did nothing, brought into view: a step says it in its own text,
 * which can lie under the row or out of the window. The ref goes on the
 * message; a new `problem` moves the page to it. Set it to nothing before a
 * retry, or the same failure twice moves the page only once.
 */
export function useSaidInView<T extends HTMLElement>(problem: unknown) {
    const said = useRef<T>(null);
    useEffect(() => {
        const row = document.querySelector('.step-bar');
        if (!problem || !said.current || !row) return;
        const at = said.current.getBoundingClientRect();
        if (!at.height) return;
        const gap = SAID_GAP * parseFloat(getComputedStyle(document.documentElement).fontSize);
        // Not pinned, the row can be further down than the window goes.
        const floor = Math.min(row.getBoundingClientRect().top, window.innerHeight);
        const under = at.bottom + gap - floor;
        const above = at.top - gap;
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
 * The strip with an arrow on its top edge says that more text runs under it.
 * A fade or a bare line was missed: at large text the cut often falls in an
 * empty gap, and the page looked finished. A press on it scrolls on; it is for
 * a pointer only, a keyboard reaches what is below by itself. The empty
 * element after the row stays at the card's foot, one card padding above its
 * edge: out of sight, the row is held over text; in sight, over the gap above
 * it (on a wide card up to 0.75rem more, its padding is larger than the gap).
 *
 * A window too short to give up a row (a phone on its side, a page zoomed far
 * in, a browser whose keyboard shrinks the page) leaves it at the card's
 * foot. `index.css` (.step-bar) holds it and keeps a focused field clear of it, at
 * the same window height.
 *
 * On a phone Back is an arrow in the header's corner, where phone apps have it,
 * and the buttons here fill the row (`ActionLine`). Side by side, Back and a
 * long label did not fit in large text: they took two rows, one at each side,
 * with a hole beside both.
 *
 * The box is a style of its own, not classes: first-load CSS has a budget. The
 * negative margins are the card's padding, so the row covers it from edge to
 * edge, and they win over the bottom margin the step's `space-y` sets.
 */
export default function StepBar({ onBack, backDisabled = false, children }: {
    onBack?: () => void;
    backDisabled?: boolean;
    children: ReactNode;
}) {
    const { t } = useTranslation();
    const [corner, setCorner] = useState<HTMLElement | null>(null);
    useLayoutEffect(() => setCorner(document.getElementById(BACK_CORNER)), []);
    const foot = useRef<HTMLDivElement>(null);
    const [lifted, setLifted] = useState(false);
    useEffect(() => {
        const sight = new IntersectionObserver(all => {
            const at = all[all.length - 1];
            setLifted(!at.isIntersecting && at.boundingClientRect.top > 0);
        });
        sight.observe(foot.current!);
        return () => sight.disconnect();
    }, []);
    return (
        <>
            <div
                style={BOX}
                className="step-bar bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-b-2xl bg-surface"
            >
                {lifted && (
                    <button
                        type="button"
                        tabIndex={-1}
                        aria-hidden="true"
                        onMouseDown={e => e.preventDefault()}
                        onClick={() => window.scrollBy({ top: window.innerHeight / 2, behavior: motionReduced() ? 'auto' : 'smooth' })}
                        className="absolute inset-x-0 bottom-full flex items-center justify-center border-t border-control bg-surface text-secondary [@media(max-height:30rem)]:hidden"
                    >
                        <ChevronDown className="h-5 w-5" />
                    </button>
                )}
                <ActionLine stack className="justify-end">
                    {/* Inside the line: it measures its own width, and beside Back it would
                        take a desktop card for a phone's and stretch the button. */}
                    {onBack && (
                        <span className="hidden sm:block me-auto"><Button variant="quiet" edge onClick={onBack} disabled={backDisabled} icon={<ArrowLeft className="h-4 w-4" aria-hidden="true" />}>{t("Back")}</Button></span>
                    )}
                    {children}
                </ActionLine>
            </div>
            {onBack && corner && createPortal(
                <IconButton label={t("Back")} onClick={onBack} disabled={backDisabled} icon={<ArrowLeft className="h-5 w-5" aria-hidden="true" />} />,
                corner,
            )}
            <div ref={foot} aria-hidden="true" className="!mt-0" />
        </>
    );
}
