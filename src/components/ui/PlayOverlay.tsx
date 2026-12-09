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
    onPlay: () => void;
    /** Arrives with the stage it covers (the stage's first paint). */
    arriving?: boolean;
}) {
    return (
        <button
            type="button"
            aria-label={label}
            title={label}
            onClick={onPlay}
            className={cx(VEIL, 'cursor-pointer outline-none', arriving && 'vb-arrive')}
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
 * focus, Tab and a screen reader are already past it. Ends itself on its
 * animation's end, or after a moment if that never fires (a hidden tab).
 */
export function PlayVeilLeaving({ onDone }: {
    /** Takes it off the stage; kept stable by the caller (a fresh one restarts the wait). */
    onDone: () => void;
}) {
    useEffect(() => {
        const t = window.setTimeout(onDone, 400);
        return () => window.clearTimeout(t);
    }, [onDone]);
    return (
        <div aria-hidden="true" className={cx(VEIL, 'vb-veil-leave')} onAnimationEnd={onDone}>
            <Disc />
        </div>
    );
}

const VEIL = cx(
    'vb-veil group absolute inset-0 flex items-center justify-center',
    // 40%: the picture reads as waiting and stays legible; at 55% a
    // dark theme's drawing all but vanished. Higher contrast thins
    // it further (index.css `.vb-veil`).
    'bg-white/40 dark:bg-slate-900/40',
);

function Disc() {
    return (
        <span
            aria-hidden="true"
            className={cx(
                'flex h-14 w-14 items-center justify-center rounded-full bg-accent text-white shadow-lg shadow-slate-900/25',
                'ring-offset-2 ring-offset-white dark:ring-offset-slate-900 group-focus-visible:ring-2 group-focus-visible:ring-accent',
                'motion-on:transition-transform motion-on:duration-150 can-hover:motion-on:group-hover:scale-105',
                // Forced colours drop the ring (a shadow): focus is an outline there.
                'forced-colors:border-2 forced-colors:border-[ButtonText]',
                'forced-colors:group-focus-visible:outline forced-colors:group-focus-visible:outline-2 forced-colors:group-focus-visible:outline-offset-2 forced-colors:group-focus-visible:outline-[Highlight]',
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
