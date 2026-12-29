import { useTranslation } from 'react-i18next';
import { Button } from '../ui/Button';
import type { NumberReading } from './numberReading';
import { num } from '../../utils/numberFormat';

/**
 * Beside a number box: how the number was read, which of two numbers is meant,
 * or that it cannot be read. Draws nothing for a number that is plainly what
 * was typed. `onPick` gets the text the box should hold; without it (an answer
 * already marked) nothing is asked.
 */
export default function NumberNote({ reading, onPick }: { reading: NumberReading; onPick?: (text: string) => void }) {
    const { t } = useTranslation();
    if (reading.state === 'plain') return null;
    if (reading.state === 'ask') {
        if (!onPick) return null;
        return (
            <div className="flex flex-wrap items-center gap-2" data-number-note="ask">
                <span className="text-help text-secondary">{t("Which number do you mean?")}</span>
                <span className="flex gap-2">
                    {reading.options.map(o => (
                        <Button key={o.shown} size="sm" className="tabular-nums" onClick={() => onPick(o.text)}>
                            <bdi dir="ltr">{o.shown}</bdi>
                        </Button>
                    ))}
                </span>
            </div>
        );
    }
    if (reading.state === 'unreadable') {
        return (
            <p className={`text-help ${onPick ? 'text-warning' : 'text-secondary'}`} data-number-note="unreadable">
                {onPick
                    ? t("This can't be read as one number. Write only the number, like {{example}} or 7/2.", { example: num(3.5, { decimals: 1 }) })
                    : t("This can't be read as one number.")}
            </p>
        );
    }
    // The number stands apart from the sentence, so a right-to-left line keeps it whole.
    const [before, after = ''] = t("Read as {{number}}", { number: '\u0000' }).split('\u0000');
    return (
        <p className="text-help text-secondary" data-number-note="read">
            {before}<bdi dir="ltr" className="font-medium text-strong tabular-nums whitespace-nowrap">{reading.shown}</bdi>{after}
        </p>
    );
}
