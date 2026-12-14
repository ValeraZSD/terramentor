import { useEffect, useRef } from 'react';
import { cx } from './vocabulary';

/**
 * The Play button over a drawing that arrived still (an animation, a p5
 * sketch: VisualBlock's `STILL_KINDS`).
 *
 * One button the size of the picture, with one mark in the middle that says
 * what a tap anywhere on it does. The tap itself is the stage's: the button
 * takes no pointer, so a swipe on a drawing wider than the card scrolls it
 * before it plays (VisualBlock `playByPress`). The mark: a play sign in a ring, drawn
 * in lines, the outline play of Apple's SF Symbols (`play.circle`), Material
 * Symbols (`play_circle`, outlined) and lucide (`CirclePlay`). The drawing
 * under it waits at 70% strength, 85% on dark paper (index.css `.vb-held`), so the mark reads
 * first and the picture is plainly not running yet. The same button comes
 * back when the reader pauses the drawing, and plays it on from there. A
 * labelled button rather than an icon alone for assistive tech (Polaris
 * VideoThumbnail), and obvious, because learners miss a simulation's small
 * play control (PhET's design research on its simulations).
 *
 * The mark is in the theme's ink (near black on light paper, near white on
 * dark), never the accent: a drawing is mostly accent lines, and an accent
 * mark merged with them. It sits on a disc of the stage's own paper a little
 * wider than its ring, so it stays whole where a line of the picture crosses
 * it and nothing of the picture runs through it, at full strength too
 * (Higher contrast and forced colours do not dim). Sized in rem (4rem, 64px
 * at 100%), so the interface scale grows it with the text. It never moves
 * unless motion is on and the pointer can hover.
 */
export default function PlayOverlay({ label, onPlay, arriving = false, entering = false, takeFocus = false }: {
    /** What the press plays ("Play the animation"): the button's whole name. */
    label: string;
    /** `hovered`: a pointer rested on it at the press, so its mark had grown. */
    onPlay: (hovered: boolean) => void;
    /** Arrives with the stage it covers (the stage's first paint). */
    arriving?: boolean;
    /** Comes back over a drawing the reader just paused: the mark fades in (`.vb-play-enter`). */
    entering?: boolean;
    /** The pause was pressed with focus in the drawing: focus moves here, so a key plays it on. */
    takeFocus?: boolean;
}) {
    const ref = useRef<HTMLButtonElement>(null);
    // On mount only: the pause that brought it back took focus with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => { if (takeFocus) ref.current?.focus({ preventScroll: true }); }, []);
    return (
        <button
            ref={ref}
            type="button"
            aria-label={label}
            // A key with a mouse resting on the drawing: its mark had grown.
            onClick={(e) => onPlay(e.currentTarget.parentElement?.matches(':hover') === true)}
            // No outline of its own, forced colours included (Tailwind's
            // outline-none is a transparent one, which they paint): the card
            // clips it to a stray line along the toolbar, and the mark's ring
            // already shows the focus. No pointer either: a finger or a wheel
            // on it reaches the stage under it, which scrolls a drawing wider
            // than the card and plays on a tap (VisualBlock `playByPress`).
            // Still a button for Tab, keys and assistive tech; its tooltip is
            // the stage's (VisualBlock `stillLabel`).
            className={cx(OVER, 'group pointer-events-none outline-none forced-colors:outline-0', arriving && 'vb-arrive', entering && 'vb-play-enter')}
        >
            <Mark />
        </button>
    );
}

/**
 * The mark after Play, fading out while the drawing starts and comes back to
 * full strength under it: the arrival's ease reversed and shorter (index.css
 * `.vb-play-leave`), as a video's play button fades rather than blinks out
 * (lite-youtube-embed). A picture of the mark, not the button: the button is
 * gone at the press, so focus, Tab and a screen reader are already past it,
 * and a press or a drag in the drawing's first moment passes through to the
 * drawing. It keeps the size the press left it, so nothing shrinks as it
 * fades. Ends itself on its own animation's end, or after a moment if that
 * never fires (a hidden tab).
 */
export function PlayLeaving({ lifted, onDone }: {
    /** The pointer rested on the button at the press: its mark was grown. */
    lifted: boolean;
    /** Takes it off the stage; kept stable by the caller (a fresh one restarts the wait). */
    onDone: () => void;
}) {
    useEffect(() => {
        const t = window.setTimeout(onDone, 400);
        return () => window.clearTimeout(t);
    }, [onDone]);
    return (
        <div
            aria-hidden="true"
            className={cx(OVER, 'pointer-events-none vb-play-leave')}
            onAnimationEnd={(e) => { if (e.target === e.currentTarget) onDone(); }}
        >
            <Mark lifted={lifted} />
        </div>
    );
}

const OVER = 'vb-play absolute inset-0 flex items-center justify-center';

/**
 * The Play mark. Without `lifted` it is the button's own and answers hover
 * and focus; with it, the fading copy's, held at the size the press left it.
 */
function Mark({ lifted }: { lifted?: boolean }) {
    const live = lifted === undefined;
    return (
        <span
            aria-hidden="true"
            className={cx(
                // On a disc of the stage's own paper, a little wider than the
                // ring, so no line of the drawing runs through or touches it.
                'block h-16 w-16 rounded-full bg-white text-slate-800 dark:bg-slate-900 dark:text-slate-100',
                // The button's system colours, in the fading copy too: under
                // forced colours a plain element would take the page's.
                // Important, or the dark theme's paper and ink above (one
                // more class, `.dark`) outrank them.
                'forced-colors:!bg-[ButtonFace] forced-colors:!text-[ButtonText]',
                live && 'group-focus-visible:ring-2 group-focus-visible:ring-accent group-focus-visible:ring-offset-2 ring-offset-white dark:ring-offset-slate-900',
                // Grows under a pointer resting on the stage (VisualBlock's
                // `group/still`): the button itself takes no pointer.
                live && 'motion-on:transition-transform motion-on:duration-150 can-hover:motion-on:group-hover/still:scale-105',
                // Forced colours drop the ring (a shadow): focus is an outline there.
                live && 'forced-colors:group-focus-visible:outline forced-colors:group-focus-visible:outline-2 forced-colors:group-focus-visible:outline-offset-2 forced-colors:group-focus-visible:outline-[Highlight]',
                lifted && 'can-hover:motion-on:scale-105',
            )}
        >
            <svg viewBox="0 0 24 24" className="h-full w-full" fill="none" stroke="currentColor" strokeWidth={1.25} strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                {/* Its centroid on the ring's centre, so it LOOKS centred (a
                    triangle's weight sits on its flat side). Not mirrored in
                    right to left: media play points right there too. */}
                <polygon points="9.5 7.5 17 12 9.5 16.5" />
            </svg>
        </span>
    );
}
