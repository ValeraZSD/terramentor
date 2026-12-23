import { ReactNode, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTapGuard } from '../hooks/useTapGuard';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { usePortalAccent } from '../hooks/usePortalAccent';
import { useStudyClock } from '../hooks/useStudyClock';
import { ArrowLeft, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton } from './ui/Button';
import { CONTROL_SIZE_ICON } from './ui/vocabulary';
import { DIALOG_BODY, DIALOG_SHELL, DialogFooter } from './ui/Dialog';

interface Props {
    isOpen: boolean;
    onClose: () => void;
    title: string;
    /** A mark before the title and one quiet line under it: what the dialog
     *  is about, when its title is one word (a rating, and how many cards). */
    icon?: ReactNode;
    note?: ReactNode;
    children: ReactNode;
    maxWidth?: string;
    className?: string;
    /**
     * The content lays itself out and scrolls itself: the dialog is a column
     * (title, then the content filling the rest), with no padding and no
     * scrollbar of its own. For a dialog with a footer that must stay on screen
     * — one scroll region between a fixed head and foot, never a scrollbar inside
     * a scrollbar.
     */
    fill?: boolean;
    /**
     * The dialog's action row (Cancel, Save…), drawn under the body and outside
     * its scroll, so a long form or a short window never hides it. A row of
     * buttons at the end of `children` scrolls away with them:
     * `dialog-footer-gates.mjs` fails it.
     */
    footer?: ReactNode;
    /** False for a dialog nothing can be done about but wait (an update being
     *  installed): no ✕, and Escape and the backdrop do nothing, rather than a
     *  close button that closes nothing. */
    closable?: boolean;
    /** False while the dialog's own foot holds a Close button that says more
     *  (a creation run: "Close — creation carries on"): no ✕ beside it, but
     *  Escape and the backdrop still close. */
    closeButton?: boolean;
    /** The stacking class. `z-50` sits under the drill (`z-[60]`) and the
     *  mastery check (`z-[55]`); a dialog opened from inside one of those
     *  passes a layer above it. */
    layer?: string;
    /** A dialog of steps, past its first: a ← before the title goes back one
     *  step. In the head, not a row of its own in the body: one small button
     *  took a whole line there. */
    onBack?: () => void;
}

export default function Modal({ isOpen, onClose, title, icon, note, children, maxWidth = 'max-w-3xl', className = '', fill = false, footer, closable = true, closeButton = true, layer = 'z-50', onBack }: Props) {
    const { t } = useTranslation();
    // The dialog's name, focus, Tab containment, Escape (topmost only), the
    // counted scroll lock and the focus hand-back: `useDialogFocus`, shared with
    // ConfirmDialog so the two cannot drift.
    const titleId = useId();
    const dialogRef = useRef<HTMLDivElement>(null);
    // The system's Back is the title's ← while there is one, and Escape after:
    // a dialog of steps walks back through them before it closes.
    useDialogFocus(isOpen, dialogRef, {
        onEscape: () => { if (closable) onClose(); },
        onBack: () => { if (onBack) onBack(); else if (closable) onClose(); },
    });

    // Dismiss on a backdrop TAP, not on any click that happens to land there —
    // dragging a selection out of the dialog (a quiz explanation, a flashcard
    // being edited) very often lifts over the backdrop, and that closed the
    // dialog and threw the selection away.
    const backdrop = useTapGuard(closable ? onClose : () => {}, true);

    // A dialog is rendered at the end of the BODY, never where it was written.
    // `opacity`, `transform` and `filter` on ANY ancestor make that ancestor the
    // stacking context (and the last two the containing block) of a
    // `position: fixed` child, so the dialog stops being a full-screen overlay
    // and starts being part of whatever it was written inside. The archived and
    // completed project grids dim themselves with `opacity-70`: every dialog
    // opened from a card there — Edit Project, Export, Add material — was drawn
    // at 70% alpha with the cards behind bleeding through it.
    // The portal leaves the subtree the workspace themes with the project's
    // colour (`Layout` sets these two vars on a descendant of <html>), so read
    // them where the dialog was WRITTEN and carry them across.
    const { anchor, accent } = usePortalAccent(isOpen);

    // A dialog over a lesson is not the lesson: the day's ledger, Edit project,
    // a confirm. It covers the page's claim on the study clock and claims
    // nothing itself; a learning SESSION that opens one keeps the clock.
    useStudyClock(null, { enabled: isOpen, layer: 'dialog' });

    if (!isOpen) return null;

    const heading = <h2 id={titleId} className="min-w-0 break-words text-lg font-semibold text-slate-900 dark:text-white">{title}</h2>;
    return (
        <>
            <span ref={anchor} className="hidden" aria-hidden="true" />
            {createPortal((
                <div className={`fixed inset-0 ${layer} flex items-center justify-center safe-p-4`} style={accent}>
                    <div className="absolute inset-0 bg-black/50" {...backdrop} aria-hidden="true" />
                    <div
                        ref={dialogRef}
                        tabIndex={-1}
                        className={`relative ${DIALOG_SHELL} bg-white dark:bg-slate-800 rounded-2xl shadow-xl w-full ${maxWidth} outline-none ${className}`}
                        role="dialog" aria-modal="true" aria-labelledby={title ? titleId : undefined}
                    >
                        <div className="flex shrink-0 items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-700">
                            <div className="flex min-w-0 items-center gap-2">
                                {/* The ✕'s twin at the other end: the same size,
                                    pulled out by the same margin. */}
                                {onBack && (
                                    <IconButton
                                        size="sm"
                                        onClick={onBack}
                                        label={t("Back")}
                                        tooltip={false}
                                        icon={<ArrowLeft className="w-5 h-5" />}
                                        className="-ms-1.5"
                                    />
                                )}
                                {icon && <span aria-hidden="true" className="me-1 shrink-0">{icon}</span>}
                                {note ? <div className="min-w-0">{heading}<p className="text-help text-muted">{note}</p></div> : heading}
                            </div>
                            {closable && closeButton && (
                                <IconButton
                                    size="sm"
                                    onClick={onClose}
                                    label={t("Close dialog")}
                                    tooltip={false}
                                    icon={<X className="w-5 h-5" />}
                                    className="-me-1.5"
                                />
                            )}
                            {/* The ✕'s box without it (the same size class and
                                margin), so neither the head's height nor the
                                title's width changes when the ✕ comes and goes. */}
                            {closable && !closeButton && <span aria-hidden="true" className={`${CONTROL_SIZE_ICON.sm} -me-1.5 shrink-0`} />}
                        </div>
                        <div className={fill ? 'flex min-h-0 flex-1 flex-col' : `${DIALOG_BODY} px-6 py-4`}>
                            {children}
                        </div>
                        {footer && <DialogFooter inset="px-6">{footer}</DialogFooter>}
                    </div>
                </div>
            ), document.body)}
        </>
    );
}