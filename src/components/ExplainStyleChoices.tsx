import { useLayoutEffect, useRef, useState } from 'react';
import { Check, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { k } from '../i18n';
import { useElementWidth } from '../hooks/useElementWidth';
import { useRootFontSize } from '../hooks/useRootFontSize';
import { Button } from './ui/Button';
import { cx } from './ui/vocabulary';

/**
 * Ready-made answers to "How do you like things explained?", for a learner who
 * knows it when they see it but would not have put it into words.
 *
 * Each choice is a LINE of the text it edits, written in the interface
 * language: pressing one adds that line, pressing it again takes it out, and a
 * line typed by hand with the same words counts as chosen. The profile stays one
 * free text (what the model reads, and what Settings shows), so nothing is
 * stored twice and the learner sees exactly what is sent.
 *
 * The choices are presentation preferences with support in the teaching
 * research (worked examples, steps, concrete comparisons, words with pictures,
 * plain language, length), never "visual or auditory learner" types, which do
 * not hold up. None of them names something the app decides on its own: a
 * question in the feed already meets a wrong first try with a hint rather than
 * the answer, and the profile only pitches depth and tone, so "Hints before
 * answers" asked for nothing a learner would see change.
 */
export const EXPLAIN_STYLES = [
    k("Examples first, then the rule"),
    k("Step by step"),
    k("Short and to the point"),
    k("Everyday comparisons"),
    k("Diagrams and pictures"),
    k("Plain words, no jargon"),
] as const;

const PRESSED = '!border-accent !bg-accent/10 !text-accent-fg';

/** The width a choice is given before its words are measured, and the gap
 *  between two (`gap-2`), in rem. */
const CHOICE_FALLBACK_REM = 13;
const GAP_REM = 0.5;
const MOST_PER_ROW = 3;

/**
 * How many choices go on each row of a group `widthPx` wide, given the width
 * each needs on one line (`choicePx`, in order): the most, up to three, that
 * divide the choices evenly and let every row's chips sit side by side on one
 * line each (six: three and three, three rows of two, or one a line). A count
 * that left a row part-empty (four and two) is never chosen, however much
 * room there is. A group not measured yet (width 0) is one a line.
 */
export function choicesPerRow(widthPx: number, choicePx: readonly number[], gapPx: number): number {
    const n = choicePx.length;
    for (let per = MOST_PER_ROW; per > 1; per--) {
        if (n % per !== 0) continue;
        let fits = true;
        for (let i = 0; i < n && fits; i += per) {
            const row = choicePx.slice(i, i + per).reduce((a, b) => a + b, 0) + (per - 1) * gapPx;
            fits = row <= widthPx;
        }
        if (fits) return per;
    }
    return 1;
}

/**
 * The width each choice needs on one line, in px, or an empty list where text
 * cannot be measured. The chips wrap their words, so their laid-out width says
 * nothing about this: each label is measured with the chip's own font, and the
 * chip's borders, padding, icon and the gap beside it are added from the real
 * one.
 */
function choiceWidthsPx(group: HTMLElement | null): number[] {
    const chip = group?.querySelector('button');
    if (!chip || typeof OffscreenCanvas === 'undefined') return [];
    const ctx = new OffscreenCanvas(1, 1).getContext('2d');
    if (!ctx) return [];
    const cs = getComputedStyle(chip);
    // Built from its parts: the computed `font` shorthand is empty in some
    // browsers, and the canvas then measures at its own 10px.
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const px = (v: string) => parseFloat(v) || 0;
    // The icon's styled width, not its box: a group in a tab not shown yet
    // has boxes of 0, and the icon read 16px short.
    const svg = chip.querySelector('svg');
    const icon = svg ? px(getComputedStyle(svg).width) : 0;
    const chrome = px(cs.paddingLeft) + px(cs.paddingRight) + px(cs.borderLeftWidth) + px(cs.borderRightWidth)
        + icon + px(cs.columnGap);
    return [...group!.querySelectorAll('button')]
        .map(b => Math.ceil(chrome + ctx.measureText(b.textContent ?? '').width) + 1);
}

/** Whether `text` already holds `line` as a line of its own. */
export function hasStyleLine(text: string, line: string): boolean {
    return text.split('\n').some(l => l.trim() === line);
}

/** `text` with `line` added as its last line, or taken out if it is there.
 *  Taking it out touches nothing else: the other lines, their blank lines and
 *  indents stay as the learner wrote them, only the ends lose empty lines. */
export function toggleStyleLine(text: string, line: string): string {
    if (hasStyleLine(text, line)) {
        return text.split('\n').filter(l => l.trim() !== line).join('\n')
            .replace(/^(?:[ \t]*\r?\n)+/, '').replace(/\s+$/, '');
    }
    const kept = text.replace(/\s+$/, '');
    return kept ? `${kept}\n${line}` : line;
}

/**
 * The same choices under a whole learner profile (Settings, or a library that
 * already had one): the question as a heading of its own, since the box above
 * holds more than the answer to it.
 */
export function StyleChoicesBlock({ value, onChange, disabled, max }: {
    value: string;
    onChange: (next: string) => void;
    disabled?: boolean;
    max?: number;
}) {
    const { t } = useTranslation();
    const question = t("How do you like things explained?");
    return (
        <div>
            <p className="text-sm font-medium text-slate-900 dark:text-white mb-2">{question}</p>
            <ExplainStyleChoices label={question} value={value} onChange={onChange} disabled={disabled} max={max} />
        </div>
    );
}

export default function ExplainStyleChoices({ value, onChange, disabled, label, max }: {
    value: string;
    onChange: (next: string) => void;
    disabled?: boolean;
    /** The question these choices answer, read out for the group. */
    label: string;
    /** The longest text allowed: a choice whose line would not fit is greyed
     *  out rather than added in part. Taking a line out is always allowed. */
    max?: number;
}) {
    const { t } = useTranslation();
    const ref = useRef<HTMLDivElement>(null);
    const remPx = useRootFontSize();
    const width = useElementWidth(ref);
    const shown = width > 0;
    // Measured again when the words or the type size change, when the group
    // is first shown, and once the web font has loaded (a fallback font
    // measures differently).
    const words = EXPLAIN_STYLES.map(key => t(key)).join('\n');
    const [measured, setMeasured] = useState<number[]>([]);
    useLayoutEffect(() => {
        let live = true;
        const measure = () => { if (live) setMeasured(choiceWidthsPx(ref.current)); };
        measure();
        document.fonts?.ready.then(measure, () => { });
        return () => { live = false; };
    }, [words, remPx, shown]);
    const choicePx = measured.length === EXPLAIN_STYLES.length
        ? measured : EXPLAIN_STYLES.map(() => CHOICE_FALLBACK_REM * remPx);
    const per = choicesPerRow(width, choicePx, GAP_REM * remPx);
    return (
        // Rows of the same number of chips, each chip starting at its own
        // words' width and growing to fill the row. Chips sized to their words
        // alone stopped wherever each row's last one ended, leaving an empty
        // strip beside the block; equal columns needed the widest label's room
        // in every column, so three across did not fit where three rows of
        // words did. The count per row comes from the group's own width and
        // every label measured on one line (`choicesPerRow`): three and three
        // where both rows fit, three rows of two where not, one a line on a
        // phone. Every row runs to the right edge; the columns need not line up.
        //
        // One wrapping line of chips with a full-width break after each row,
        // not a box per row: a chip that moved to another row's box would be
        // a new element, and the one a keyboard user had focused would lose
        // focus when a resize changed the count. The break is the row gap.
        <div ref={ref} role="group" aria-label={label} className="flex flex-wrap gap-x-2">
            {EXPLAIN_STYLES.flatMap((key, i) => {
                const line = t(key);
                const on = hasStyleLine(value, line);
                const next = toggleStyleLine(value, line);
                const full = !on && max !== undefined && next.length > max;
                const Icon = on ? Check : Plus;
                const chip = (
                    <Button key={key} size="sm" wrap aria-pressed={on} disabled={disabled || full}
                        className={cx('flex-auto', on && PRESSED)}
                        icon={<Icon aria-hidden="true" className="w-4 h-4" />}
                        onClick={() => onChange(next)}>
                        {line}
                    </Button>
                );
                const last = i === EXPLAIN_STYLES.length - 1;
                return (i + 1) % per === 0 && !last
                    ? [chip, <div key={`row-end-${i}`} data-row-end aria-hidden="true" className="basis-full h-2" />]
                    : [chip];
            })}
        </div>
    );
}
