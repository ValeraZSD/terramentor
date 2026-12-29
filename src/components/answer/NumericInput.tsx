import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FIELD_BASE, cx } from '../ui/vocabulary';
import { prettyUnit, submitOnEnter } from './formats';
import type { AnswerInputProps } from './AnswerInput';
import { isRtl } from '../../utils/direction';
import { scrollIntoViewWithin } from '../../utils/scrollWithin';
import NumberNote from './NumberNote';
import { markedReading, readingOf, settleAsTyped, useDecimalMarks } from './numberReading';

/**
 * One number, typed.
 *
 * Three decisions worth keeping:
 *
 *  * **The unit is furniture, not an answer.** It sits at the right edge of the
 *    field, greyed, outside the tab order and outside the value. A learner who
 *    can work out 9.81 m/s² should not lose the mark to a superscript, and no
 *    string comparison can agree that "m/s^2" and "m/s²" are the same unit. The
 *    server never grades it either (`answerFormats.js`).
 *  * **`inputMode="decimal"`, not `type="number"`.** A number input silently
 *    discards what it cannot parse, so a decimal comma — which is how half this
 *    library's material writes it — vanishes as the learner types, and the
 *    spinner arrows invite nudging an answer rather than computing one. This
 *    is a text field that summons a numeric keypad on a phone; the parser
 *    decides what the text means.
 *  * **One line, not the prose box.** A short answer grows because a
 *    derivation is several lines; a number is never more than one, and a
 *    five-line box asking for "9.81" tells the learner to write an essay.
 */
export default function NumericInput({ question, value, onChange, disabled, result, onSubmit, projectId }: AnswerInputProps) {
    const { t } = useTranslation();
    const shown = result ? result.answer : value;
    const unit = prettyUnit(question.unit).trim();
    const noteId = useId();
    const box = useRef<HTMLInputElement>(null);
    // The box itself is left to right, so its start is not the page's.
    const rtl = isRtl();
    const marks = useDecimalMarks(projectId);
    const reading = result ? markedReading(question, shown, result.correct, marks) : readingOf(question, shown, marks);
    // Said once the typing rests, or at once on Enter: "3 1/" on the way to
    // "3 1/2" is not a mistake. An answer the box opens with has rested.
    const [rested, setRested] = useState(shown);
    useEffect(() => {
        const id = window.setTimeout(() => setRested(shown), 600);
        return () => window.clearTimeout(id);
    }, [shown]);
    const note = result || rested === shown ? reading : null;
    const open = reading.state === 'ask' || reading.state === 'unreadable';
    // On a phone with large text the question can open below the fold: Check is
    // grey, and nothing on screen says why.
    const noteBox = useRef<HTMLDivElement>(null);
    const told = open && !!note;
    useEffect(() => {
        if (told && document.activeElement === box.current) scrollIntoViewWithin(noteBox.current, { boundary: document.body, padding: 8 });
    }, [told]);
    const pick = (text: string) => {
        // What is written for them is settled too: "2,625" would be asked about again.
        settleAsTyped(question, text);
        if (text !== shown) onChange(text);
        // The pressed button leaves the page: back to the box, for Enter.
        box.current?.focus();
    };
    return (
        // The note stands beside the box; where there is no room, it goes under it.
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="relative w-full max-w-xs">
                <input
                    ref={box}
                    type="text"
                    // A number reads left to right in every language: in a
                    // right-to-left page "3 1/2" was drawn as "1/2 3". The box
                    // keeps its text at the page's own start.
                    dir="ltr"
                    inputMode="decimal"
                    autoComplete="off"
                    value={shown}
                    onChange={e => onChange(e.target.value)}
                    onKeyDown={result ? undefined : open
                        ? submitOnEnter(() => setRested(shown))
                        : submitOnEnter(onSubmit)}
                    // A graded answer is READ-ONLY, not DISABLED. `disabled` dims the
                    // field to 45% (FIELD_BASE), and what it dims is the number the
                    // learner typed — sitting right beside the key they are being
                    // asked to compare it against. Read-only keeps it legible and
                    // selectable, and still accepts nothing.
                    disabled={disabled && !result}
                    readOnly={!!result}
                    placeholder={t("Your answer")}
                    aria-label={unit ? t("Your answer, in {{unit}}", { unit }) : t("Your answer")}
                    aria-describedby={noteId}
                    aria-invalid={(!result && note?.state === 'unreadable') || undefined}
                    className={cx(
                        FIELD_BASE,
                        'w-full h-11 text-base tabular-nums', rtl && 'text-end',
                        // Room for the unit, so a long answer scrolls under it
                        // rather than running through it.
                        unit && !rtl ? 'ps-3.5 pe-20' : 'ps-3.5 pe-3.5',
                        // Settled: the field stops inviting a caret, but stays read.
                        result && 'cursor-default',
                    )}
                    // The unit is on the other side there. Not a class: no other box needs it, and each one adds to the first load.
                    style={unit && rtl ? { paddingInlineStart: '5rem' } : undefined}
                />
                {unit && (
                    <span
                        aria-hidden="true"
                        className="pointer-events-none absolute end-3.5 top-1/2 -translate-y-1/2 max-w-[4.5rem] truncate text-sm text-slate-500 dark:text-slate-400"
                    >
                        {unit}
                    </span>
                )}
            </div>
            <div ref={noteBox} id={noteId} aria-live={result ? undefined : 'polite'} className={note && note.state !== 'plain' ? 'min-w-[min(100%,12rem)] flex-1' : ''}>
                {note && <NumberNote reading={note} onPick={result || disabled ? undefined : pick} />}
            </div>
        </div>
    );
}
