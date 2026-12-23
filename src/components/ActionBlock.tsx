import type { ReactNode } from 'react';
import { AlertTriangle, Check, CircleDashed, Loader2, RotateCcw, RotateCw, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from './ui/Button';
import { cx } from './ui/vocabulary';

/**
 * One box for everything the assistant does or prepares: what it is, what it
 * changes, where that stands, and one control to do it, take it back and do it
 * again.
 *
 * The settings it changes by itself and the changes that wait for a press are
 * the same box, so "it did this" and "it would do this" differ by their words
 * and their button, never by their shape.
 */
export function ActionBlock({ icon: Icon, heading, otherHeading, children, ...data }: {
    icon: LucideIcon;
    heading: ReactNode;
    /** What the heading says in its other state. The box keeps room for the longer one, so the button stays under the finger. */
    otherHeading?: string;
    children: ReactNode;
    [data: `data-${string}`]: string | undefined;
}) {
    return (
        <div data-action-block {...data} className="isolate rounded-xl border border-line bg-surface">
            {/* Wraps, never cut: the course or topic it names is what the change is about. */}
            <div className="flex items-start gap-2 border-b border-line px-3 py-2.5 text-help text-muted">
                <Icon className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                <span
                    dir="auto" data-other={otherHeading}
                    className={cx('min-w-0 break-words', otherHeading && 'grid after:invisible after:min-w-0 after:content-[attr(data-other)] after:[grid-area:1/1]')}
                >
                    {otherHeading ? <span className="min-w-0 [grid-area:1/1]">{heading}</span> : heading}
                </span>
            </div>
            {children}
        </div>
    );
}

/**
 * Where an action stands, in words with a mark: `done` happened, `calm` needs
 * nothing, `waiting` is theirs to press, `warning` did not go through, `unsure`
 * could not be told, `busy` is on its way.
 */
export function ActionState({ tone = 'calm', plain = false, children }: {
    tone?: 'done' | 'calm' | 'waiting' | 'warning' | 'unsure' | 'busy';
    /** No mark: a note, not an outcome. */
    plain?: boolean;
    children: ReactNode;
}) {
    const Mark = tone === 'warning' || tone === 'unsure' ? AlertTriangle : tone === 'busy' ? Loader2 : tone === 'waiting' ? CircleDashed : Check;
    return (
        <span className={cx('flex items-start gap-1.5 text-help leading-5', tone === 'warning' ? 'text-warning' : tone === 'done' ? 'text-secondary' : tone === 'waiting' ? 'font-medium text-strong' : 'text-muted')}>
            {!plain && <Mark className={cx('w-4 h-4 mt-0.5 shrink-0', tone === 'done' && 'text-accent-fg', tone === 'busy' && 'animate-spin')} aria-hidden="true" />}
            <span className="min-w-0">{children}</span>
        </span>
    );
}

/**
 * The state at the start, the control at the end. Where both do not fit on one
 * line the words go ABOVE the button: under it, they read as what pressing did.
 * The control keeps the end edge in every state, so pressing Undo and Apply
 * again is the same spot each time.
 */
export function ActionFoot({ state, children, inset = true }: { state?: ReactNode; children?: ReactNode; inset?: boolean }) {
    return (
        <div data-action-foot className={cx('relative flex flex-wrap items-center gap-x-3 gap-y-2', inset && 'px-3 pb-3')}>
            {/* Always here and never display:none, so a screen reader hears its words change. */}
            <div role="status" className="min-w-0 flex-[1_1_7rem] empty:sr-only">{state}</div>
            {children && <div className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-2">{children}</div>}
        </div>
    );
}

/**
 * The one control: do it, Undo, do it again.
 *
 * ONE button whose label changes, never two taking turns: the pointer and the
 * keyboard's focus stay on it, so it can be pressed back and forth. For the
 * same reason a press on its way does not disable it (a disabled button drops
 * the focus); the second press is ignored instead.
 */
export function ActionToggle({ done, again = false, busy = false, disabled, icon: Icon, label, againLabel, onDo, onUndo, describe, steady = false }: {
    done: boolean;
    /** It was done and taken back. */
    again?: boolean;
    busy?: boolean;
    disabled?: boolean;
    icon: LucideIcon;
    label: string;
    againLabel?: string;
    onDo: () => void;
    onUndo: () => void;
    /** What the button acts on, for a screen reader, where several stand in one block. */
    describe?: string;
    /** As wide as its widest words, where text beside it would wrap differently at each press. */
    steady?: boolean;
}) {
    const { t } = useTranslation();
    const redo = againLabel ?? t("Apply again");
    const words = done ? t("Undo") : again ? redo : label;
    // Undo and its way back mirror each other; a tick on "Apply again" would
    // be the tick that says "Applied".
    const Mark = busy ? Loader2 : done ? RotateCcw : again ? RotateCw : Icon;
    const mark = <Mark className={cx('w-3.5 h-3.5 shrink-0', busy && 'animate-spin')} aria-hidden="true" />;
    const said = <>{words}{describe && <span className="sr-only"> · {describe}</span>}</>;
    return (
        <Button
            size="sm" variant="neutral" wrap
            icon={steady ? undefined : mark}
            disabled={disabled && !busy}
            aria-busy={busy || undefined}
            aria-disabled={busy || undefined}
            // The second press of a double-click lands on the button's other
            // job: it would undo what the first one did. A key press counts 0.
            onClick={e => { if (!busy && e.detail < 2) (done ? onUndo : onDo)(); }}
        >
            {/* The other words as generated content of no height: they hold the
                width, and nothing reads them out or copies them. Their padding
                is the icon and its gap, so icon and word sit centred together. */}
            {steady ? (
                <span
                    data-redo={t("Apply again")} data-undo={t("Undo")}
                    className="before:invisible before:block before:h-0 before:overflow-hidden before:ps-5 before:content-[attr(data-redo)] after:invisible after:block after:h-0 after:overflow-hidden after:ps-5 after:content-[attr(data-undo)]"
                >
                    <span className="inline-flex max-w-full items-center gap-1.5 align-middle">{mark}<span className="min-w-0">{said}</span></span>
                </span>
            ) : said}
        </Button>
    );
}
