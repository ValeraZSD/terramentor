import { useState, useEffect, useRef } from 'react';
import { useStore } from '../store';
import { AlertTriangle, CheckCircle, Info, X } from 'lucide-react';
import type { Toast } from '../types';
import Modal from './Modal';
import { useTranslation } from 'react-i18next';
import { Button, IconButton } from './ui/Button';
import ActionLine from './ui/ActionLine';
import { cx } from './ui/vocabulary';
import { isSentence, plainReason } from '../utils/failureText';
import { useMediaQuery } from '../hooks/useMediaQuery';

/** A reason this short is said on the toast itself. Longer, or a list of
 *  lines, it waits behind a press. */
const REASON_MAX = 180;

/** What a toast says under its line, and whether there is more behind a press. */
function secondLine(toast: Toast): { reason: string | null; more: boolean } {
    if (!toast.details?.trim()) return { reason: null, more: false };
    const plain = plainReason(toast.details);
    if (plain && plain.length <= REASON_MAX && !plain.includes('\n')) return { reason: plain, more: false };
    return { reason: null, more: true };
}

const getIcon = (type: string) => {
    switch (type) {
        case 'success': return <CheckCircle className="w-5 h-5 shrink-0 text-green-500" />;
        case 'error': return <AlertTriangle className="w-5 h-5 shrink-0 text-warning" />;
        default: return <Info className="w-5 h-5 shrink-0 text-blue-500" />;
    }
};

const getBgColor = (type: string) => {
    switch (type) {
        case 'success': return 'bg-green-50 dark:bg-green-900/30 border-green-200 dark:border-green-800';
        case 'error': return 'bg-warning-soft border-warning-line';
        default: return 'bg-blue-50 dark:bg-blue-900/30 border-blue-200 dark:border-blue-800';
    }
};

function ToastItem({ toast, onShowDetails, onDismiss, onHold, onRelease }: {
    toast: Toast;
    onShowDetails: (t: Toast) => void;
    onDismiss: (id: string) => void;
    /** The countdown stops while the pointer is over the toast or focus is inside it. */
    onHold: (id: string) => void;
    onRelease: (id: string) => void;
}) {
    const { t: tr } = useTranslation();
    const { reason, more } = secondLine(toast);
    const phone = useMediaQuery('(max-width: 639px)');
    // It came with a reason nobody could read: the way on is said instead,
    // unless the title is a whole sentence, which says it already.
    const unread = toast.type === 'error' && more && !plainReason(toast.details) && !isSentence(toast.message);
    const hover = useRef(false);
    const focus = useRef(false);
    // Whatever had the focus before a button in here took it has it again when that button closes the toast.
    const before = useRef<Element | null>(null);
    const dismiss = () => {
        if (before.current instanceof HTMLElement && before.current.isConnected) before.current.focus({ preventScroll: true });
        onDismiss(toast.id);
    };
    const sync = () => (hover.current || focus.current ? onHold : onRelease)(toast.id);
    // Re-trigger the "blip" whenever the collapsed count ticks up (a duplicate arrived).
    const [blip, setBlip] = useState(false);
    const firstRender = useRef(true);
    useEffect(() => {
        if (firstRender.current) { firstRender.current = false; return; }
        setBlip(true);
        const t = setTimeout(() => setBlip(false), 400);
        return () => clearTimeout(t);
    }, [toast.count]);

    return (
        // Outer wrapper owns the one-shot entry animation; inner card owns the repeatable blip.
        // It is also the live region: an error is an alert (announced at once), anything
        // else a status (announced when the reader is idle). The card is NOT the button —
        // a `role="button"` around the dismiss button nested one control in another — so
        // the text is the details button and the dismiss button is its sibling.
        // The opaque base under the card: the dark tints are translucent, and a toast sits
        // over the header, whose labels would otherwise show through it.
        // With an action it is at least 20rem wide: at the width of two short words, the
        // action would not fit beside them. A success's second line keeps to 19rem: in a
        // 1280 px window the card stays clear of an open dialog's close button. On a phone
        // no width does, so it stands above the dialog's Save row instead. In a `style`:
        // every page load would fetch classes that only this card uses.
        <div
            className={cx('animate-slide-in rounded-xl bg-white dark:bg-slate-900', toast.action && 'min-w-[min(20rem,calc(100vw-2rem))]')}
            style={toast.action || toast.type !== 'success' || !reason ? undefined
                : phone ? { position: 'fixed', insetInline: '1.5rem', bottom: 'calc(8rem + var(--safe-bottom))' }
                    : { maxWidth: '19rem', marginInlineStart: 'auto' }}
            role={toast.type === 'error' ? 'alert' : 'status'}
        >
            <div
                onMouseEnter={() => { hover.current = true; sync(); }}
                onMouseLeave={() => { hover.current = false; sync(); }}
                onFocus={(e) => {
                    // None when the details close and give it back: what had it first still counts.
                    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) before.current = e.relatedTarget;
                    focus.current = true; sync();
                }}
                onBlur={(e) => {
                    // Focus moving between this card's own buttons is not leaving it.
                    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                    focus.current = false; sync();
                }}
                className={`flex items-start gap-3 p-4 rounded-xl border shadow-lg transition-all ${blip ? 'animate-toast-blip' : ''} ${getBgColor(toast.type)}`}
            >
                {getIcon(toast.type)}
                {/* The action goes under the message where there is no room beside it: at a larger
                    text size on a phone it left the message one letter a line. */}
                <div className="flex flex-1 min-w-0 flex-wrap items-start gap-x-3 gap-y-3.5">
                    {more ? (
                        <button
                            type="button"
                            data-toast-body
                            onClick={() => onShowDetails(toast)}
                            className="flex-[999_1_7rem] min-w-0 text-start cursor-pointer rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                            <span className="block break-words text-sm font-medium text-slate-900 dark:text-white">{toast.message}</span>
                            {unread && <span className="block text-sm text-normal mt-0.5">{tr("Try again in a moment.")}</span>}
                            <span className="block text-sm text-muted mt-1 underline underline-offset-2">
                                {tr("Details")}
                            </span>
                        </button>
                    ) : (
                        <div className="flex-[999_1_7rem] min-w-0">
                            <p className="break-words text-sm font-medium text-slate-900 dark:text-white">{toast.message}</p>
                            {reason && <p className="mt-0.5 break-words text-sm text-normal">{reason}</p>}
                        </div>
                    )}
                    {toast.action && (
                        // Closed first, so a second press cannot run it twice.
                        <ActionLine className="-my-1.5">
                            <Button
                                size="sm"
                                onClick={(e) => { e.stopPropagation(); const { run } = toast.action!; dismiss(); void run(); }}
                            >
                                {toast.action.label}
                            </Button>
                        </ActionLine>
                    )}
                </div>
                {toast.count > 1 && (
                    <span
                        aria-label={tr("{{count}} occurrences", { count: toast.count })}
                        className="shrink-0 min-w-[1.25rem] h-5 px-1.5 inline-flex items-center justify-center rounded-full bg-slate-900/80 dark:bg-white/20 text-white text-xs font-semibold tabular-nums"
                    >
                        {toast.count}
                    </span>
                )}
                <IconButton
                    size="sm"
                    onClick={(e) => { e.stopPropagation(); dismiss(); }}
                    label={tr("Dismiss notification")}
                    tooltip={false}
                    icon={<X className="w-4 h-4" />}
                    className="-m-1.5"
                />
            </div>
        </div>
    );
}

export default function ToastContainer() {
    const { t: tr } = useTranslation();
    const toasts = useStore(s => s.toasts);
    const removeToast = useStore(s => s.removeToast);
    const pauseToast = useStore(s => s.pauseToast);
    const resumeToast = useStore(s => s.resumeToast);
    const [detailToast, setDetailToast] = useState<Toast | null>(null);

    return (
        <>
            {/* `--assistant-w` is the width of the docked assistant panel (0 when
                it is closed or overlaying). Fixed positioning is relative to the
                viewport, which knows nothing about that column, so toasts would
                otherwise stack underneath it.

                `z-[60]`, not `z-50`: the assistant drawer and every Modal are
                also `fixed z-50`, and both render AFTER ToastContainer in
                Layout — so at equal z the later element wins and the toast was
                painted over completely. On a phone, where the drawer covers the
                whole screen, that meant a failed question reported its error
                behind the panel the learner was looking at: the send appeared to
                do nothing at all. It stays below ConfirmDialog (`z-[100]`),
                which is modal and must not be talked over. */}
            <div
                className="fixed safe-top-4 z-[60] flex flex-col gap-2"
                // At most 24rem, and never wider than the screen less a 1rem
                // margin each side: on a phone a long toast ran off the left edge.
                style={{
                    insetInlineEnd: 'calc(1rem + var(--assistant-w, 0px) + var(--safe-end))',
                    maxWidth: 'min(24rem, calc(100vw - 2rem - var(--safe-start) - var(--safe-end)))',
                }}
            >
                {toasts.map(toast => (
                    <ToastItem
                        key={toast.id}
                        toast={toast}
                        onShowDetails={setDetailToast}
                        onDismiss={removeToast}
                        onHold={pauseToast}
                        onRelease={resumeToast}
                    />
                ))}
            </div>

            <Modal
                isOpen={!!detailToast}
                onClose={() => setDetailToast(null)}
                title={tr("Details")}
                footer={(
                    <Button onClick={() => setDetailToast(null)}>
                        {tr("Close")}
                    </Button>
                )}
            >
                <div className="flex items-start gap-3">
                    {detailToast && getIcon(detailToast.type)}
                    <div>
                        <p className="font-medium text-slate-900 dark:text-white">{detailToast?.message}</p>
                        {detailToast?.details && (
                            <pre className="mt-3 p-3 bg-slate-100 dark:bg-slate-800 rounded-lg text-sm text-slate-600 dark:text-slate-300 whitespace-pre-wrap break-words">
                                {detailToast.details}
                            </pre>
                        )}
                    </div>
                </div>
            </Modal>
        </>
    );
}