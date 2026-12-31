import { useEffect, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { Minus, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { usePhysicalKeyboard } from '../../utils/platform';
import { cx, FOCUS_RING } from './vocabulary';

interface Props {
    value: number;
    min: number;
    max: number;
    step?: number;
    onChange: (next: number) => void;
    /** Accessible name for the number field and both arrows. */
    label: string;
    /** Rendered after the number (e.g. "%"). Part of the display, not the value. */
    suffix?: string;
    id?: string;
    className?: string;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * − value + on the app's 40px control scale.
 *
 * Replaces two steppers that agreed about nothing: the feed's (44px, bordered,
 * arrows outside a shared box) and the interface-size one (a 48px pill track of
 * two 40px white buttons). It is one bordered field with two arrow ends, so it
 * reads as a FIELD you can nudge rather than as two buttons that happen to sit
 * beside a number.
 *
 * The native spinner is hidden on purpose: its arrows are 6px, invisible until
 * hover, and drawn by the OS so they ignore the theme. Typing still works, and
 * ↑/↓ in the field step by `step` because it is still a number input.
 *
 * While the field is being typed in it shows what was typed, empty or partial
 * ("4" on the way to 45 under a minimum of 5), and only a number already inside
 * min..max is passed on. Clamping every keystroke rewrote the digit as it was
 * typed. Leaving the field or pressing Enter clamps; an empty field goes back
 * to the last value.
 */
export default function Stepper({ value, min, max, step = 1, onChange, label, suffix, id, className }: Props) {
    const set = (n: number) => onChange(clamp(n, min, max));
    // What is typed in the field, null while it just shows `value`.
    const [draft, setDraft] = useState<string | null>(null);
    // A value that came from anywhere but the typing (the arrows, the parent)
    // replaces what was typed.
    useEffect(() => { setDraft(d => (d !== null && d.trim() !== '' && Number(d) === value ? d : null)); }, [value]);
    const nudge = (n: number) => { setDraft(null); set(n); };
    const commit = () => {
        const n = draft === null || draft.trim() === '' ? NaN : Number(draft);
        setDraft(null);
        if (!Number.isNaN(n) && clamp(n, min, max) !== value) set(n);
    };
    return (
        <StepperFrame label={label} className={className}
            onLess={() => nudge(value - step)} onMore={() => nudge(value + step)}
            lessDisabled={value <= min} moreDisabled={value >= max}>
            <input
                id={id}
                type="number"
                inputMode="numeric"
                aria-label={label}
                min={min} max={max} step={step}
                value={draft ?? value}
                onChange={e => {
                    const text = e.target.value;
                    setDraft(text);
                    const n = Number(text);
                    if (text.trim() !== '' && n >= min && n <= max) onChange(n);
                }}
                onBlur={commit}
                onKeyDown={e => { if (e.key === 'Enter') commit(); }}
                className={cx(
                    'w-14', STEPPER_INPUT,
                    '[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none',
                    suffix && 'pe-3',
                )}
            />
            {suffix && (
                <span className="pointer-events-none absolute end-2 text-caption text-muted" aria-hidden="true">
                    {suffix}
                </span>
            )}
        </StepperFrame>
    );
}

const STEPPER_INPUT = 'flex-1 h-full bg-transparent border-0 text-center text-sm font-medium tabular-nums text-strong outline-none';

/** The − + ends and the one frame round them and the field between. */
function StepperFrame({ label, onLess, onMore, lessDisabled, moreDisabled, invalid, dir, className, children }: {
    label: string;
    onLess: () => void;
    onMore: () => void;
    lessDisabled?: boolean;
    moreDisabled?: boolean;
    invalid?: boolean;
    dir?: 'ltr';
    className?: string;
    children: ReactNode;
}) {
    const { t } = useTranslation();
    const arrow = cx(
        'grid w-9 shrink-0 place-items-center text-muted transition-colors',
        'can-hover:hover:bg-fill can-hover:hover:text-strong',
        'disabled:opacity-30 disabled:cursor-default [touch-action:manipulation]', FOCUS_RING,
    );
    return (
        <div
            data-stepper=""
            dir={dir}
            className={cx(
                'inline-flex shrink-0 items-stretch h-10 touch:h-11 overflow-hidden rounded-lg',
                // The frame is an outline drawn inside the box: a border would
                // take its 2px off the height of the buttons it holds.
                'outline outline-1 -outline-offset-1 bg-field', invalid ? 'outline-danger' : 'outline-control',
                'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus',
                className,
            )}
        >
            <button type="button" onClick={onLess} disabled={lessDisabled}
                aria-label={t("Less: {{setting}}", { setting: label })} className={cx(arrow, 'border-e border-line')}>
                <Minus className="w-4 h-4" aria-hidden="true" />
            </button>
            {/* A number reads left to right in every language: "100%", never "%100". */}
            <div dir="ltr" className="relative flex flex-1 items-center">{children}</div>
            <button type="button" onClick={onMore} disabled={moreDisabled}
                aria-label={t("More: {{setting}}", { setting: label })} className={cx(arrow, 'border-s border-line')}>
                <Plus className="w-4 h-4" aria-hidden="true" />
            </button>
        </div>
    );
}

interface TextStepperProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'className' | 'type'> {
    /** What the field holds, as typed: "pi/2" stays "pi/2". */
    value: string;
    onChange: (text: string) => void;
    /** − or + pressed, or ↓ / ↑ in the field: the caller knows what the text is worth and what comes next. */
    onStep: (dir: 1 | -1) => void;
    label: string;
    invalid?: boolean;
    /** The field's own width class. */
    width?: string;
}

/**
 * The same − value + for a value that is written, not only counted: a
 * coordinate a learner may type as 2.5, 2,5 or pi/2. A number input refuses
 * all but the first, so the field is text and the caller reads it.
 */
export function TextStepper({ value, onChange, onStep, label, invalid, width = 'w-16', onKeyDown, ...rest }: TextStepperProps) {
    const keyboard = usePhysicalKeyboard();
    // A finger on the box it has just typed in means the next number: the
    // whole value is chosen, once. Every tap after that is the browser's own,
    // which puts the caret where it lands.
    const typed = useRef(false), again = useRef(false);
    return (
        // A number reads left to right in every interface, so − stays on its low side.
        <StepperFrame label={label} invalid={invalid} dir="ltr" onLess={() => onStep(-1)} onMore={() => onStep(1)}>
            <input
                type="text"
                aria-label={label}
                aria-invalid={invalid || undefined}
                autoComplete="off"
                spellCheck={false}
                enterKeyHint="done"
                {...rest}
                value={value}
                onPointerDown={e => {
                    const field = e.currentTarget;
                    again.current = typed.current && e.pointerType !== 'mouse' && document.activeElement === field
                        && !(field.selectionStart === 0 && field.selectionEnd === field.value.length);
                    typed.current = false;
                }}
                onClick={e => { if (again.current) e.currentTarget.select(); again.current = false; }}
                onChange={e => { typed.current = true; onChange(e.target.value); }}
                onKeyDown={e => {
                    onKeyDown?.(e);
                    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
                    // An input method's own Enter and arrows pick its candidates.
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === 'Enter') {
                        // Done: a phone's keyboard goes, and either way the
                        // next number typed replaces this one, never joins it.
                        if (keyboard) e.currentTarget.select(); else e.currentTarget.blur();
                        return;
                    }
                    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
                    e.preventDefault();
                    onStep(e.key === 'ArrowUp' ? 1 : -1);
                    // The new value stays chosen, so a number typed next replaces it.
                    const field = e.currentTarget;
                    requestAnimationFrame(() => { if (document.activeElement === field) field.select(); });
                }}
                className={cx(width, 'px-1', STEPPER_INPUT)}
            />
        </StepperFrame>
    );
}
