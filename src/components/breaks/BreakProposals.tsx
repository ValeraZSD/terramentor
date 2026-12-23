import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, CalendarOff, RotateCcw } from 'lucide-react';
import { Button } from '../ui/Button';
import { todayStr } from '../../utils/tree';
import BreakSummary from './BreakSummary';
import { dayCount, dayRange, type DaysOffPreview } from './breakData';
import { useBreaks } from './useBreaks';

export interface BreakProposal { first: string; last: string }

/** Days off the assistant prepared: the dates, what they do, and the press that adds them. */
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
        <div className="rounded-xl border border-line bg-surface p-4">
            <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent-fg" aria-hidden="true"><CalendarOff className="h-5 w-5" /></span>
                <div className="min-w-0">
                    <p className="text-body font-semibold text-strong">{dayRange(first, last)}</p>
                    <p className="text-sm text-muted">{t("{{count}} days off", { count: dayCount(first, last) })}</p>
                </div>
            </div>
            {seen && <div className="mt-4"><BreakSummary preview={seen} today={todayStr()} /></div>}
            <div className="mt-4 flex min-h-11 items-center">
                {saved ? (
                    <>
                        <span className="inline-flex flex-1 items-center gap-1.5 text-body sm:text-sm text-strong"><Check className="h-4 w-4 text-success" aria-hidden="true" />{t("Added")}</span>
                        <Button variant="quiet" icon={<RotateCcw className="h-4 w-4" aria-hidden="true" />} busy={busy} onClick={() => run(write(`/breaks/${saved.id}`, 'DELETE'))}>{t("Undo")}</Button>
                    </>
                ) : (
                    <Button variant="primary" className="w-full" busy={busy} onClick={() => run(write('/breaks', 'POST', { first, last }))}>{t("Add days off")}</Button>
                )}
            </div>
        </div>
    );
}
