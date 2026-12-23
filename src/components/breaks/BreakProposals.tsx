import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, CalendarOff, Layers, RotateCcw } from 'lucide-react';
import { api } from '../../api';
import { todayStr } from '../../utils/tree';
import { Button } from '../ui/Button';
import BreakSummary from './BreakSummary';
import { dayCount, dayRange, longDay, type BreaksData, type CatchUpChoice, type DaysOffPreview } from './breakData';
import { useBreaks } from './useBreaks';

export interface BreakProposal { first: string; last: string }

/** Days off, and a speed for catching up, that the assistant prepared: what they do, and the press that sets them. */
export function BreakProposals({ breaks, catchUps }: { breaks: BreakProposal[]; catchUps: number[] }) {
    return (
        <>
            {breaks.map(b => <DaysOffBox key={b.first + b.last} first={b.first} last={b.last} />)}
            {catchUps.map(days => <CatchUpBox key={days} days={days} />)}
        </>
    );
}

function Box({ icon, title, detail, children, action, done, onAct, onUndo }: {
    icon: ReactNode; title: string; detail: string; children?: ReactNode;
    /** The press, and what stands in its place once it is done. No action: only what it was. */
    action: string | null; done: string | null;
    onAct: () => Promise<boolean>; onUndo: () => Promise<boolean>;
}) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const run = async (p: Promise<boolean>) => { setBusy(true); await p; setBusy(false); };
    return (
        <div className="rounded-xl border border-line bg-surface p-4">
            <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent-fg" aria-hidden="true">{icon}</span>
                <div className="min-w-0">
                    <p className="text-body font-semibold text-strong">{title}</p>
                    <p className="text-sm text-muted">{detail}</p>
                </div>
            </div>
            {children && <div className="mt-4">{children}</div>}
            {(done || action) && (
                <div className="mt-4 flex min-h-11 items-center">
                    {done ? (
                        <>
                            <span className="inline-flex flex-1 items-center gap-1.5 text-body sm:text-sm text-strong"><Check className="h-4 w-4 text-success" aria-hidden="true" />{done}</span>
                            <Button variant="quiet" className="-me-3" icon={<RotateCcw className="h-4 w-4" aria-hidden="true" />} busy={busy} onClick={() => run(onUndo())}>{t("Undo")}</Button>
                        </>
                    ) : <Button variant="primary" className="w-full" busy={busy} onClick={() => run(onAct())}>{action}</Button>}
                </div>
            )}
        </div>
    );
}

function DaysOffBox({ first, last }: BreakProposal) {
    const { t } = useTranslation();
    const { data, write } = useBreaks();
    const [seen, setSeen] = useState<DaysOffPreview | null>(null);
    const saved = data?.breaks.find(b => b.first === first && b.last === last);
    // An old conversation: these days are over, or were never real.
    const over = last < first || last < todayStr();
    useEffect(() => { if (!over) api.previewDaysOff(first, last).then(setSeen, () => setSeen(null)); }, [first, last, over]);
    if (last < first) return null;
    return (
        <Box icon={<CalendarOff className="h-5 w-5" />} title={dayRange(first, last)} detail={t("{{count}} days off", { count: dayCount(first, last) })}
            action={over ? null : t("Add days off")} done={saved ? t("Added") : null}
            onAct={() => write(api.addDaysOff(first, last))} onUndo={() => write(api.removeDaysOff(saved!.id))}>
            {seen && !over ? <BreakSummary preview={seen} today={todayStr()} /> : null}
        </Box>
    );
}

function CatchUpBox({ days }: { days: number }) {
    const { t } = useTranslation();
    const { data, write } = useBreaks();
    const plan = data?.catchUp;
    const [choice, setChoice] = useState<CatchUpChoice | null>(null);
    /** The speed before the press, for Undo. */
    const [before, setBefore] = useState<number | null>(null);
    const waiting = !!plan;
    useEffect(() => { if (waiting) api.previewSpread(days).then(setChoice, () => setChoice(null)); }, [days, waiting]);
    if (!plan || !choice) return null;
    const spread = (n: number, next: number | null) => write(api.spreadReviews(n) as Promise<BreaksData>).then(ok => { if (ok) setBefore(next); return ok; });
    return (
        <Box icon={<Layers className="h-5 w-5" />}
            title={choice.days === 1 ? t("Catch up today") : t("Catch up in {{count}} days", { count: choice.days })}
            detail={choice.days === 1 ? t("{{count}} cards, all today", { count: choice.perDay }) : t("{{count}} cards a day until {{day}}", { count: choice.perDay, day: longDay(choice.until) })}
            action={t("Set this pace")} done={before != null ? t("Pace set") : null}
            onAct={() => spread(days, plan.days)} onUndo={() => spread(before!, null)} />
    );
}
