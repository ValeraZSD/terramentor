import { Check, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { k } from '../i18n';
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
    return (
        // A grid of equal columns, not a wrapping row: chips sized to their
        // words stopped wherever each row's last one ended, leaving an empty
        // strip beside the block and a chip alone on a line. Here every row
        // runs to the block's right edge and the chips in a column share
        // both edges: as many columns as 13rem chips fit (two in Settings,
        // one on a phone).
        <div role="group" aria-label={label} className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-2">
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
