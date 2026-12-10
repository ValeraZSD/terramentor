import { useLayoutEffect, useRef, useState } from 'react';
import { Check, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { k } from '../i18n';
import { useElementWidth } from '../hooks/useElementWidth';
import { useRootFontSize } from '../hooks/useRootFontSize';
import { Button } from './ui/Button';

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
const COLUMNS = ['grid-cols-1', 'grid-cols-2', 'grid-cols-3'] as const;

/**
 * How many columns `count` choices take in a group `widthPx` wide when the
 * widest needs `choicePx` to stay on one line: the most, up to three, that fit
 * and divide the choices evenly, so every row is full to the right edge (six:
 * three and three, two by three, or one a line). A count that left a row
 * part-empty (four and two) is never chosen, however much room there is. A
 * group not measured yet (width 0) is one column.
 */
export function styleColumns(widthPx: number, choicePx: number, gapPx: number, count: number): number {
    for (let cols = COLUMNS.length; cols > 1; cols--) {
        if (count % cols === 0 && widthPx >= cols * choicePx + (cols - 1) * gapPx) return cols;
    }
    return 1;
}

/**
 * The width the widest choice needs on one line, in px, or 0 where text cannot
 * be measured. The chips wrap their words, so their laid-out width says nothing
 * about this: the label is measured with the chip's own font, and the chip's
 * borders, padding, icon and the gap beside it are added from the real one.
 */
function widestChoicePx(group: HTMLElement | null): number {
    const chip = group?.querySelector('button');
    if (!chip || typeof OffscreenCanvas === 'undefined') return 0;
    const ctx = new OffscreenCanvas(1, 1).getContext('2d');
    if (!ctx) return 0;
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
    const words = [...group!.querySelectorAll('button')].map(b => ctx.measureText(b.textContent ?? '').width);
    return Math.ceil(chrome + Math.max(...words)) + 1;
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
    const [choicePx, setChoicePx] = useState(0);
    useLayoutEffect(() => {
        let live = true;
        const measure = () => { if (live) setChoicePx(widestChoicePx(ref.current)); };
        measure();
        document.fonts?.ready.then(measure, () => { });
        return () => { live = false; };
    }, [words, remPx, shown]);
    const cols = styleColumns(width, choicePx || CHOICE_FALLBACK_REM * remPx, GAP_REM * remPx, EXPLAIN_STYLES.length);
    return (
        // A grid of equal columns, not a wrapping row: chips sized to their
        // words stopped wherever each row's last one ended, leaving an empty
        // strip beside the block and a chip alone on a line. The column count
        // comes from the group's own width and the widest label
        // (`styleColumns`): three and three where every label fits on one
        // line, two by three where not, one a line on a phone. Every row runs
        // to the right edge and the chips in a column share both edges.
        <div ref={ref} role="group" aria-label={label} className={`grid ${COLUMNS[cols - 1]} gap-2`}>
            {EXPLAIN_STYLES.map(key => {
                const line = t(key);
                const on = hasStyleLine(value, line);
                const next = toggleStyleLine(value, line);
                const full = !on && max !== undefined && next.length > max;
                const Icon = on ? Check : Plus;
                return (
                    <Button key={key} size="sm" wrap aria-pressed={on} disabled={disabled || full}
                        className={on ? PRESSED : undefined}
                        icon={<Icon aria-hidden="true" className="w-4 h-4" />}
                        onClick={() => onChange(next)}>
                        {line}
                    </Button>
                );
            })}
        </div>
    );
}
