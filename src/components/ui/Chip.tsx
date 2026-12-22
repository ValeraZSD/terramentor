import { forwardRef, AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from 'react';
import { DISABLED_FILL, FOCUS_RING, cx } from './vocabulary';

/**
 * A pressable PILL in a strip of pills: the feed header's counts and its
 * deadline, a "cards due" count beside two status pills, a suggested question
 * under the assistant's composer. Not a button on the control scale: its height
 * is one line of 12px text, because a strip of these must stay one line tall on
 * a phone, and the touch target is the row's own padding. `rounded-full`,
 * because a pill is not a box (see `vocabulary.ts`).
 *
 * Spelling the pill by hand in each place — a `CHIP` string in one file,
 * `px-2.5 py-1 rounded-full` in the next, `px-2.5 py-1.5` in a third — gives the
 * same kind of thing three heights. One component, one height.
 */
export type ChipTone = 'neutral' | 'amber' | 'red' | 'accent';

const TONE: Record<ChipTone, string> = {
    neutral: 'bg-surface border-line text-secondary can-hover:hover:border-control can-hover:hover:text-strong',
    amber: 'bg-warning-soft border-warning-line text-warning ' +
        'can-hover:hover:brightness-95 dark:can-hover:hover:brightness-125',
    red: 'bg-danger-soft border-danger-line text-danger ' +
        'can-hover:hover:brightness-95 dark:can-hover:hover:brightness-125',
    accent: 'bg-accent/10 border-accent/25 dark:border-accent/50 text-accent-fg can-hover:hover:bg-accent/15',
};

interface ChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'> {
    tone?: ChipTone;
    icon?: ReactNode;
    /** May shrink and truncate its text (a name of any length) rather than
     *  hold its width. A prop, not a class: `shrink` beside the chip's own
     *  `shrink-0` would be settled by stylesheet order, not by the caller. */
    shrink?: boolean;
    className?: string;
}

const shape = (tone: ChipTone, shrink: boolean, className?: string) => cx(
    'inline-flex min-h-6 items-center gap-1 px-2.5 py-0.5 rounded-full border text-xs font-medium',
    shrink ? 'min-w-0 shrink' : 'shrink-0',
    'whitespace-nowrap transition [touch-action:manipulation]',
    TONE[tone], DISABLED_FILL, 'disabled:cursor-default', FOCUS_RING, className,
);

export const Chip = forwardRef<HTMLButtonElement, ChipProps>(function Chip(
    { tone = 'neutral', icon, shrink = false, className, children, type = 'button', ...rest }, ref,
) {
    return (
        <button ref={ref} type={type} className={shape(tone, shrink, className)} {...rest}>
            {icon}
            {children}
        </button>
    );
});

interface ChipLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'className'> {
    tone?: ChipTone;
    icon?: ReactNode;
    shrink?: boolean;
    className?: string;
}

/** The same pill when pressing it goes somewhere (a cited file, a web page): a real link. */
export const ChipLink = forwardRef<HTMLAnchorElement, ChipLinkProps>(function ChipLink(
    { tone = 'neutral', icon, shrink = false, className, children, ...rest }, ref,
) {
    return (
        <a ref={ref} className={shape(tone, shrink, className)} {...rest}>
            {icon}
            {children}
        </a>
    );
});
