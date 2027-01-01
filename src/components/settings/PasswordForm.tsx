import { useEffect, useRef, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import ActionLine from '../ui/ActionLine';
import { Button } from '../ui/Button';
import { PasswordInput } from '../ui/Field';
import { NOTE_TEXT } from '../ui/List';
import { cx, FIELD_SIZE } from '../ui/vocabulary';

/** Closes the form that is open now, on whichever card it stands. */
let closeOpenForm: (() => void) | null = null;

/** What a settings row's button opens in the row's place: what it does, the
 *  fields side by side, then Cancel and the press that does it. Enter in a
 *  field sends it, Escape closes it. One is open at a time: a second one
 *  closes the first, and what was typed there goes with it. */
export default function PasswordForm({ id, title, hint, action, danger = false, busy, disabled, onCancel, onSubmit, children }: {
    /** The row's own target, so a link to the setting finds it open or closed. */
    id?: string;
    title: string;
    hint: string;
    action: string;
    danger?: boolean;
    busy: boolean;
    disabled: boolean;
    onCancel: () => void;
    onSubmit: () => void;
    children: ReactNode;
}) {
    const { t } = useTranslation();
    const form = useRef<HTMLFormElement>(null);
    // Opened by a press, so the caret goes to the first field. Escape is the
    // keyboard's way to Cancel, from anywhere in the form.
    useEffect(() => { form.current?.querySelector('input')?.focus(); }, []);
    const cancel = useRef(onCancel);
    useEffect(() => { cancel.current = onCancel; }, [onCancel]);
    useEffect(() => {
        const close = () => cancel.current();
        closeOpenForm?.();
        closeOpenForm = close;
        return () => { if (closeOpenForm === close) closeOpenForm = null; };
    }, []);
    useEffect(() => {
        const at = form.current;
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || busy || e.isComposing) return;
            e.stopPropagation();
            onCancel();
        };
        at?.addEventListener('keydown', onKey);
        return () => at?.removeEventListener('keydown', onKey);
    }, [busy, onCancel]);
    // The pressed button is disabled while it works, which takes the focus from
    // it. Still open when the answer is in, the form was refused: back to its
    // first field, to type it again.
    const wasBusy = useRef(busy);
    useEffect(() => {
        const at = document.activeElement;
        if (wasBusy.current && !busy && (!at || at === document.body)) form.current?.querySelector('input')?.focus();
        wasBusy.current = busy;
    }, [busy]);
    return (
        <form
            ref={form}
            id={id}
            noValidate
            className="px-gutter py-row"
            onSubmit={(e: FormEvent) => { e.preventDefault(); if (!disabled) onSubmit(); }}
        >
            <p className="font-medium text-strong">{title}</p>
            <p className={cx('mt-0.5', NOTE_TEXT)}>{hint}</p>
            <div className="mt-3 flex flex-wrap items-center gap-3">{children}</div>
            <ActionLine end className="mt-3">
                <Button variant="quiet" disabled={busy} onClick={onCancel}>{t("Cancel")}</Button>
                <Button type="submit" variant={danger ? 'confirmDanger' : 'primary'} busy={busy} disabled={disabled}>{action}</Button>
            </ActionLine>
        </form>
    );
}

/** What the last press in a row came to, said in that row. Always in the page,
 *  so a screen reader hears the text arrive. */
export function RowResult({ msg }: { msg?: { kind: 'ok' | 'err'; text: string } | null }) {
    return (
        <div role="status">
            {msg && (
                <p className={cx('mx-gutter mb-gutter rounded-lg px-4 py-2.5 text-help', msg.kind === 'ok' ? 'bg-success-soft text-success' : 'bg-danger-soft text-danger')}>
                    {msg.text}
                </p>
            )}
        </div>
    );
}

/** A password field. The placeholder is the only visible name here, so it is
 *  also given as the accessible one — a placeholder is not a label and some
 *  screen readers skip it. */
export function SecretField({ label, value, onChange, autoComplete }: {
    label: string;
    value: string;
    onChange: (v: string) => void;
    autoComplete: string;
}) {
    return (
        <NameFloor name={label} eye>
            <PasswordInput
                autoComplete={autoComplete}
                aria-label={label}
                placeholder={label}
                value={value}
                onChange={e => onChange(e.target.value)}
            />
        </NameFloor>
    );
}

/** How narrow a field in the form may get: an invisible copy of its name,
 *  in the field's own box, holds the space and the field sits over it. The
 *  fields share ONE line wherever the card holds them (stacked, a change of
 *  password was three full-width rows for two short secrets) and the line
 *  breaks exactly where a placeholder would otherwise be cut, in every
 *  language. A fixed floor could not: 12rem cut the French "Confirmer le mot
 *  de passe", and 14rem pushed the English button under its two fields. The
 *  field over it never changes the floor, so typing never reflows the row. A
 *  name longer than the whole card stops at the card (`max-w-full`). */
export function NameFloor({ name, eye = false, children }: { name: string; eye?: boolean; children: ReactNode }) {
    return (
        <div className="relative max-w-full flex-1">
            <span aria-hidden="true" className={cx('invisible block overflow-hidden whitespace-nowrap border', FIELD_SIZE.md, eye && 'pe-10 touch:pe-12')}>{name}</span>
            <div className="absolute inset-0">{children}</div>
        </div>
    );
}
