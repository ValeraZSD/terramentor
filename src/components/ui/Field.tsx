import { FocusEvent, forwardRef, InputHTMLAttributes, TextareaHTMLAttributes, ReactNode, useId, useImperativeHandle, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, EyeOff } from 'lucide-react';
import { useAutoGrow } from '../../hooks/useAutoGrow';
import { IconButton } from './Button';
import { FIELD_BASE, FIELD_SIZE, ControlSize, cx } from './vocabulary';
import { SettingHelp } from './SettingRow';

interface FieldShellProps {
    /** The visible label. Wired to the control by a generated id. */
    label?: ReactNode;
    /** One line under the label, before the control — say what the value means. */
    help?: ReactNode;
    /** One line under the control — say what happens after you change it. */
    hint?: ReactNode;
    /** Rendered right of the label (a status dot, a "connected" badge). */
    aside?: ReactNode;
    className?: string;
    children: (id: string) => ReactNode;
}

/**
 * Label / help / control / hint, in that order, always.
 *
 * Settings had every permutation of these four: help above the control in one
 * place and below it in the next, labels that were `<p>` and so clicked
 * nothing, and hints that repeated the label. The order is fixed here so a
 * reader learns it once: what this is, what it means, the control, what happens
 * next.
 */
export function Field({ label, help, hint, aside, className, children }: FieldShellProps) {
    const id = useId();
    return (
        <div className={cx('min-w-0', className)}>
            {(label || aside) && (
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 mb-1">
                    {label && (
                        <label htmlFor={id} className="text-help font-medium text-strong cursor-pointer">
                            {label}
                        </label>
                    )}
                    {aside}
                </div>
            )}
            {/* Help and hint are PROSE, so they are read at the reading size
                (14px) and separated from the label by weight and colour, not by
                being shrunk to 12px. 12px is for badges, counters and code. */}
            {/* A short help is a line; a long one is a "More". The threshold is
                counted on the translated string, because how much screen a
                sentence takes is a fact about the language being read, not about
                the English it came from. A ReactNode help (one with a <code> in
                it) cannot be counted, so it stays inline as it always was. */}
            {help && (typeof help === 'string'
                ? <div className="mb-2"><SettingHelp text={help} /></div>
                : <p className="text-help text-muted mb-2">{help}</p>)}
            {children(id)}
            {hint && <p className="mt-1.5 text-help text-muted">{hint}</p>}
        </div>
    );
}

interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size' | 'className'> {
    size?: ControlSize;
    /** Icon inside the field's left edge (search, url). Decorative only. */
    icon?: ReactNode;
    className?: string;
}

/**
 * The last day a date field takes. Without a `max`, Chromium's date field lets
 * the year run to six digits (275760), so "01.01.222225" could be typed; a
 * four-digit last year keeps the year segment to four digits. The year is the
 * last the server saves (`isScheduleDate`, server/scheduling.js: 1900 to 2199).
 */
export const LAST_DATE = '2199-12-31';

/**
 * A text field on the app's field scale. It goes DOWN the surface ladder
 * (`bg-white dark:bg-slate-900`), which is what separates it from a button of
 * the same height sitting beside it. A date field without its own `max` gets
 * `LAST_DATE`.
 */
export const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
    { size = 'md', icon, className, max, ...rest }, ref,
) {
    // `||`: an empty `max=""` (no end date yet) still gets the cap.
    const last = max || (rest.type === 'date' ? LAST_DATE : undefined);
    const field = <input ref={ref} className={cx('w-full', FIELD_BASE, FIELD_SIZE[size], icon ? 'ps-9' : '', className)} max={last} {...rest} />;
    if (!icon) return field;
    return (
        <div className="relative min-w-0">
            <span className="absolute start-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none" aria-hidden="true">
                {icon}
            </span>
            {field}
        </div>
    );
});

interface PasswordInputProps extends Omit<TextInputProps, 'type' | 'icon' | 'onBlur'> {
    /** Focus left the field AND its eye. Tabbing from the box to the eye is
     *  still inside the field, so a screen that saves on blur does not save
     *  (and test) a key the learner only wanted to look at first. */
    onBlur?: (e: FocusEvent<HTMLElement>) => void;
    /** What the field holds, which is what its toggle says: "Show password"
     *  for the app's own password, "Show the key" for a provider's API key. */
    kind?: 'password' | 'key';
    /** Controlled visibility, for a screen that reveals the secret itself (a
     *  key just generated). Left out, the field keeps its own, hidden at first. */
    shown?: boolean;
    onShownChange?: (shown: boolean) => void;
}

/**
 * A secret field with ONE show/hide control, inside its right edge.
 *
 * Edge draws its own eye inside every `type="password"` input and Chrome and
 * Firefox draw none, so a bare password field has an eye on one browser and
 * nothing on the others, and a field that adds its own toggle beside the box
 * shows TWO on Edge.
 * The browser's is switched off in `index.css` (`::-ms-reveal`); this is the
 * one every browser gets.
 */
export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(function PasswordInput(
    { kind = 'password', size = 'md', className, shown: shownProp, onShownChange, onBlur, ...rest }, ref,
) {
    const { t } = useTranslation();
    const [shownOwn, setShownOwn] = useState(false);
    const shown = shownProp ?? shownOwn;
    const setShown = (v: boolean) => { setShownOwn(v); onShownChange?.(v); };
    const label = kind === 'key'
        ? (shown ? t("Hide the key") : t("Show the key"))
        : (shown ? t("Hide password") : t("Show password"));
    return (
        <div
            className={cx('relative min-w-0', className)}
            onBlur={onBlur && (e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onBlur(e); })}
        >
            <TextInput ref={ref} size={size} type={shown ? 'text' : 'password'} className="pe-10 touch:pe-12" data-reveal-field="" {...rest} />
            <IconButton
                size="sm"
                className="absolute end-1 top-1/2 -translate-y-1/2"
                // Pressing the eye must not take the caret out of the field.
                onMouseDown={e => e.preventDefault()}
                onClick={() => setShown(!shown)}
                disabled={rest.disabled}
                label={label}
                icon={shown ? <EyeOff className="w-4 h-4" aria-hidden="true" /> : <Eye className="w-4 h-4" aria-hidden="true" />}
            />
        </div>
    );
});

interface TextAreaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'className'> {
    className?: string;
}

/**
 * The same field, several lines tall.
 *
 * It takes its padding from the `md` field rather than a height — a textarea is
 * sized in `rows` — so a name input and the description under it line up at the
 * left edge and share one radius, which two hand-written class strings in the
 * project dialog did not.
 */
export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
    { className, ...rest }, ref,
) {
    return <textarea ref={ref} className={cx('block w-full px-3 py-2 text-sm', FIELD_BASE, className)} {...rest} />;
});

/**
 * A one-line value that is never cut off: the field takes as many lines as the
 * text needs. For a name in a narrow list, where the end of a long one has to be
 * read. Enter is the caller's, and a pasted line break becomes a space.
 */
export const GrowingInput = forwardRef<HTMLTextAreaElement, Omit<TextAreaProps, 'rows'> & { value: string }>(function GrowingInput(
    { className, value, onChange, ...rest }, ref,
) {
    const own = useAutoGrow(value);
    useImperativeHandle(ref, () => own.current!);
    return (
        <textarea
            ref={own}
            rows={1}
            value={value}
            onChange={e => { if (/[\r\n]/.test(e.target.value)) e.target.value = e.target.value.replace(/\s*[\r\n]+\s*/g, ' '); onChange?.(e); }}
            className={cx('block w-full min-w-0 resize-none px-3 py-[0.5625rem] text-sm [overflow-wrap:anywhere] touch:py-[0.6875rem]', FIELD_BASE, className)}
            {...rest}
        />
    );
});

/** A choice of one value from a short list — see `./Select` for why it is no
 *  longer a native `<select>`. Re-exported so call sites keep one import. */
export { Select } from './Select';
