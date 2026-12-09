import { useEffect } from 'react';
import { cx } from './vocabulary';

/**
 * The Play button over a drawing that arrived still (an animation, a p5
 * sketch: VisualBlock's `STILL_KINDS`).
 *
 * One button the size of the picture, so a tap anywhere on it plays, under a
 * see-through veil of the stage's own paper (light or dark, tinted with
 * the theme), with one round accent disc in the middle that says what the tap
 * does. The shape is the one video players settled on: a play button always
 * over the still poster, on a scrim that keeps it readable whatever the
 * picture is (eBay Playbook's video player, YouTube's lite embed); a labelled
 * button rather than an icon alone for assistive tech (Polaris
 * VideoThumbnail); and obvious, because learners miss a simulation's small
 * play control (PhET's design research on its simulations).
 *
 * The disc is sized in rem (3.5rem, 56px at 100%), so the interface scale
 * grows it with the text. Under forced colours the accent fill is dropped by
 * the browser, so the disc keeps an edge of its own. It never moves unless
 * motion is on and the pointer can hover.
 */
export default function PlayOverlay({ label, onPlay, arriving = false }: {
    /** What the press plays ("Play the animation"): the button's whole name. */
    label: string;
    /** `hovered`: a pointer rested on it at the press, so its disc had grown. */
    onPlay: (hovered: boolean) => void;
    /** Arrives with the stage it covers (the stage's first paint). */
    arriving?: boolean;
}) {
    return (
        <button
            type="button"
            aria-label={label}
            title={label}
            onClick={(e) => onPlay(e.currentTarget.matches(':hover'))}
            // No outline of its own, forced colours included (Tailwind's
            // outline-none is a transparent one, which they paint): the card
            // clips it to a stray line along the toolbar, and the disc's ring
            // already shows the focus.
            className={cx(VEIL, 'group cursor-pointer outline-none forced-colors:outline-0', arriving && 'vb-arrive')}
        >
            <Disc />
        </button>
    );
}

/**
 * The veil after Play, fading out while the drawing starts under it: the
 * arrival's ease reversed and shorter (index.css `.vb-veil-leave`), as a
 * video's play button fades rather than blinks out (lite-youtube-embed). A
 * picture of the veil, not the button: the button is gone at the press, so
 * focus, Tab and a screen reader are already past it, and a press or a drag
 * in the drawing's first moment passes through to the drawing. Its disc keeps
 * the size the press left it, so nothing shrinks as it fades. Ends itself on
 * its own animation's end, or after a moment if that never fires (a hidden tab).
 */
export function PlayVeilLeaving({ lifted, onDone }: {
    /** The pointer rested on the button at the press: its disc was grown. */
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
            className={cx(VEIL, 'pointer-events-none vb-veil-leave')}
            onAnimationEnd={(e) => { if (e.target === e.currentTarget) onDone(); }}
        >
            <Disc lifted={lifted} />
        </div>
    );
}

const VEIL = cx(
    'vb-veil absolute inset-0 flex items-center justify-center',
    // 40% in light: the picture reads as waiting and stays legible. 25% in
    // dark, where a drawing has less contrast to lose: the accent wave is
    // 3.35:1 on the dark stage (5.36:1 on white), 40% left it at 2.0:1 and
    // 25% keeps it at 2.4:1, near the light theme's 2.5:1. Higher contrast and
    // forced colours draw no veil at all (index.css `.vb-veil`).
    'bg-white/40 dark:bg-slate-900/25',
);

/**
 * The round Play mark. Without `lifted` it is the button's own disc and
 * answers hover and focus; with it, the fading copy's, held at the size the
 * press left it.
 */
function Disc({ lifted }: { lifted?: boolean }) {
    const live = lifted === undefined;
    return (
        <span
            aria-hidden="true"
            className={cx(
                'flex h-14 w-14 items-center justify-center rounded-full bg-accent text-white shadow-lg shadow-slate-900/25',
                // The button's system colours, in the fading copy too: under
                // forced colours a plain element would take the page's.
                'forced-colors:border-2 forced-colors:border-[ButtonText] forced-colors:bg-[ButtonFace] forced-colors:text-[ButtonText]',
                // A 3px rim of the stage's own paper all round, so the disc
                // stays a disc where it crosses a line of its colour (an
                // accent stroke touched it and merged, most of all with no
                // veil under Higher contrast). It vanishes on empty paper;
                // focus turns its outer 2px to the accent ring. Forced
                // colours drop it with the shadow; the border above is there.
                'ring-1 ring-white dark:ring-slate-900 ring-offset-2 ring-offset-white dark:ring-offset-slate-900',
                live && 'group-focus-visible:ring-2 group-focus-visible:ring-accent',
                live && 'motion-on:transition-transform motion-on:duration-150 can-hover:motion-on:group-hover:scale-105',
                // Forced colours drop the ring (a shadow): focus is an outline there.
                live && 'forced-colors:group-focus-visible:outline forced-colors:group-focus-visible:outline-2 forced-colors:group-focus-visible:outline-offset-2 forced-colors:group-focus-visible:outline-[Highlight]',
                lifted && 'can-hover:motion-on:scale-105',
            )}
        >
            {/* Drawn here rather than lucide's outline: a filled triangle,
                its corners rounded by a stroke of the same colour, and set
                a little right of the box's centre so it LOOKS centred in
                the disc (a triangle's weight sits on its flat side). Not
                mirrored in right to left: media play points right there too. */}
            <svg viewBox="0 0 24 24" className="h-6 w-6" fill="currentColor" stroke="currentColor" strokeWidth={2} strokeLinejoin="round">
                <polygon points="9 5.5 19 12 9 18.5" />
            </svg>
        </span>
    );
}
