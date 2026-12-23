import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, CalendarOff, RotateCcw } from 'lucide-react';
import { Button } from '../ui/Button';
import { todayStr } from '../../utils/tree';
import { PreviewLines } from './DaysOffSection';
import { dayCount, dayRange, type DaysOffPreview } from './breakData';
import { useBreaks } from './useBreaks';

export interface BreakProposal { first: string; last: string }

/** Days off the assistant prepared: the dates and what they do to each dated course. The press is the learner's. */
export function BreakProposals({ breaks }: { breaks: BreakProposal[] }) {
    return <>{breaks.map(b => <BreakPreview key={b.first + b.last} first={b.first} last={b.last} />)}</>;
}

function BreakPreview({ first, last }: BreakProposal) {
    const { t } = useTranslation();
    const { data, preview, write } = useBreaks();
    const [seen, setSeen] = useState<DaysOffPreview | null>(null);
    const [busy, setBusy] = useState(false);
    useEffect(() => { preview(first, last).then(setSeen, () => setSeen(null)); }, [first, last, preview]);
    const saved = data?.breaks.find(b => b.first === first && b.last === last);
    const run = async (p: Promise<boolean>) => { setBusy(true); await p; setBusy(false); };
    return (
        <div className="rounded-xl border border-line bg-surface">
            <div className="flex items-center gap-2 px-3 pt-2.5 text-sm text-muted">
                <CalendarOff className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{saved ? t("Days off") : t("Days off, not added yet")}</span>
            </div>
            <div className="space-y-1 px-3 py-2">
                <p className="text-sm font-medium text-strong">{dayRange(first, last)} · {t("{{count}} days", { count: dayCount(first, last) })}</p>
                {seen && <PreviewLines preview={seen} today={todayStr()} />}
            </div>
            <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
                {saved ? (
                    <>
                        <span className="inline-flex items-center gap-1.5 text-sm text-secondary"><Check className="w-4 h-4 text-accent-fg" aria-hidden="true" />{t("Added")}</span>
                        <Button size="sm" variant="quiet" icon={<RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />} busy={busy} onClick={() => run(write(`/breaks/${saved.id}`, 'DELETE'))}>{t("Undo")}</Button>
                    </>
                ) : (
                    <Button size="sm" busy={busy} onClick={() => run(write('/breaks', 'POST', { first, last }))}>{t("Add days off")}</Button>
                )}
            </div>
        </div>
    );
}
