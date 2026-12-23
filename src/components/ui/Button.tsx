import { forwardRef, ButtonHTMLAttributes, AnchorHTMLAttributes, ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { useSettingHint } from './settingHint';
import { CONTROL_BASE, CONTROL_SIZE, CONTROL_SIZE_ICON, CONTROL_VARIANT, ControlSize, ControlVariant, cx } from './vocabulary';

interface Common {
    variant?: ControlVariant;
    size?: ControlSize;
    /** Icon before the label. Sized here so no call site picks its own. */
    icon?: ReactNode;
    /** Icon after the label (a chevron, an external-link arrow). */
    trailing?: ReactNode;
    /** Swaps the leading icon for a spinner and disables the button. */
    busy?: boolean;
    /** Stretches to the container — a phone-width primary action. */
    block?: boolean;
    /** May take more than one line: a long label in a narrow place (or a long
     *  language). The height becomes a FLOOR and, with an icon, the label
     *  reads from the left beside it: at a fixed height a second line pressed
     *  against both edges, and centred it drifted away from the icon. With no
     *  icon there is nothing to stay beside, and the label is centred: read
     *  from the left in a full-width button it looked misplaced. */
    wrap?: boolean;
    className?: string;
    children?: ReactNode;
}

type ButtonProps = Common & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'className'>;
type LinkProps = Common & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'children' | 'className'> & { href: string };

/** A wrapping button's height floor and the room around its lines, per size. */
const WRAP_SIZE: Record<ControlSize, string> = { sm: 'min-h-8 py-1', md: 'min-h-10 py-2', lg: 'min-h-11 py-2' };

const shape = ({ variant = 'neutral', size = 'md', block, wrap, icon, trailing }: Common) => wrap
    ? cx(
        // A full-width one centres its lines, icon and all, as a full-width
        // button without wrap does; a hugging one with an icon reads from the start.
        (icon || trailing) && !block ? CONTROL_BASE.replace('justify-center', 'justify-start text-start') : `${CONTROL_BASE} text-center`,
        CONTROL_SIZE[size].replace(/(^|\s)h-\S+/, ''), WRAP_SIZE[size],
        CONTROL_VARIANT[variant], block && 'w-full',
    )
    : cx(CONTROL_BASE, CONTROL_SIZE[size], CONTROL_VARIANT[variant], block && 'w-full');

/**
 * The app's button. Every `<button>` outside a purpose-built widget goes
 * through this, so that height, radius, focus ring and hover state are decided
 * once instead of 186 times. See `vocabulary.ts` for what the sizes mean.
 *
 * A `busy` button keeps its label and swaps its icon for a spinner: replacing
 * the text with "Loading…" makes the row change width mid-press, and the label
 * is the only thing that says what is loading.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
    { variant, size, icon, trailing, busy, block, wrap, className, children, disabled, type = 'button', ...rest }, ref,
) {
    return (
        <button
            ref={ref}
            type={type}
            disabled={disabled || busy}
            aria-busy={busy || undefined}
            className={cx(shape({ variant, size, block, wrap, icon, trailing }), className)}
            {...rest}
        >
            {busy ? <Loader2 className="w-4 h-4 shrink-0 animate-spin" aria-hidden="true" /> : icon}
            {children}
            {trailing}
        </button>
    );
});

/** Same shape, rendered as a link. `<a>` for navigation, `<button>` for actions. */
export const ButtonLink = forwardRef<HTMLAnchorElement, LinkProps>(function ButtonLink(
    // `busy` is a <button>'s state (it disables); a link has none, and an
    // unread prop would reach the DOM as an attribute.
    { variant, size, icon, trailing, block, wrap, busy: _busy, className, children, ...rest }, ref,
) {
    // Two rows of one card may each say "Open": the row's hint tells them apart to a screen reader.
    const rowHint = useSettingHint();
    return (
        <a ref={ref} aria-describedby={rowHint} className={cx(shape({ variant, size, block, wrap, icon, trailing }), 'no-underline', className)} {...rest}>
            {icon}{children}{trailing}
        </a>
    );
});

interface IconButtonProps extends Omit<ButtonProps, 'icon' | 'trailing' | 'block' | 'wrap' | 'children'> {
    /** Required: an icon-only control is invisible to a screen reader without it. */
    label: string;
    icon: ReactNode;
    /** Show the label as a tooltip too (default on — the icon is rarely obvious). */
    tooltip?: boolean;
}

/**
 * A square control that is only an icon. `label` is mandatory and becomes both
 * the accessible name and the tooltip: an icon-only button with neither is a
 * mystery to everyone, not only to a screen reader.
 */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
    { variant = 'quiet', size = 'md', label, icon, tooltip = true, busy, className, disabled, type = 'button', ...rest }, ref,
) {
    return (
        <button
            ref={ref}
            type={type}
            aria-label={label}
            title={tooltip ? label : undefined}
            disabled={disabled || busy}
            aria-busy={busy || undefined}
            className={cx(CONTROL_BASE, CONTROL_SIZE_ICON[size], CONTROL_VARIANT[variant], 'shrink-0', className)}
            {...rest}
        >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : icon}
        </button>
    );
});

interface IconLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'children' | 'className'> {
    href: string;
    label: string;
    icon: ReactNode;
    variant?: ControlVariant;
    size?: ControlSize;
    className?: string;
}

/** `IconButton`'s shape as a link: an icon-only control that goes somewhere. */
export const IconLink = forwardRef<HTMLAnchorElement, IconLinkProps>(function IconLink(
    { variant = 'quiet', size = 'md', label, icon, className, title, ...rest }, ref,
) {
    return (
        <a
            ref={ref}
            aria-label={label}
            title={title ?? label}
            className={cx(CONTROL_BASE, CONTROL_SIZE_ICON[size], CONTROL_VARIANT[variant], 'shrink-0 no-underline', className)}
            {...rest}
        >
            {icon}
        </a>
    );
});
