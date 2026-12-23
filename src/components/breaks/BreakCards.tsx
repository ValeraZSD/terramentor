import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import GlobalFlashcardReview from '../GlobalFlashcardReview';
import { Button } from '../ui/Button';
import Radio from '../ui/Radio';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { todayStr } from '../../utils/tree';
import { shortDay } from '../plan/verdict';
import { dayAfter, longDay, type CatchUp, type DaysOff } from './breakData';
import type { useBreaks } from './useBreaks';

const CARD = 'rounded-2xl border border-line bg-surface p-4 sm:p-5 shadow-sm';
const TEXT = 'mt-1 text-body sm:text-sm text-secondary text-pretty';

/**
 * Today, after days away: the reviews that piled up, shared out over the coming
 * days. Each choice says what a day costs and when it ends, all of them for
 * today among them, so nothing has to be tried to be compared. No due date is
 * changed: the plan only decides how many of the cards owed are asked for today.
 */
export function CatchUpCard({ plan, today, onSpread, onReview }: {
    plan: CatchUp;
    today: string;
    onSpread: (days: number) => void;
    /** Open today's share, every course's cards in one session. */
    onReview: () => void;
}) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const id = useId();
    const chosen = plan.options.find(o => o.days === plan.days) ?? plan.options[0];
    if (plan.todayLeft === 0) {
        return (
            <section aria-labelledby={id} data-break="catch-up" className={CARD}>
                <h2 id={id} className="text-heading font-semibold text-strong text-balance">{t("Today's reviews are done")}</h2>
                <p className={TEXT}>{t("Tomorrow brings {{count}} cards, and you will be caught up on {{day}}.", { count: chosen.perDay, day: longDay(chosen.until) })}</p>
                <div className="mt-3 flex justify-end">
                    <Button variant="quiet" onClick={() => onSpread(1)}>{t("Do more today")}</Button>
                </div>
            </section>
        );
    }
    return (
        <section aria-labelledby={id} data-break="catch-up" className={CARD}>
            <h2 id={id} className="text-heading font-semibold text-strong text-balance">
                {chosen.days === 1 ? t("Catch up today") : t("Catch up by {{day}}", { day: longDay(chosen.until) })}
            </h2>
            <p className={TEXT}>
                {t("{{total}} cards piled up in the {{away}} days you were away. The number a day includes the cards that come due meanwhile. No new cards until you are caught up.", { total: num(plan.total), away: num(plan.awayDays) })}
            </p>
            <div role="radiogroup" aria-label={t("How to share them out")} className="mt-3 rounded-xl border border-line divide-y divide-hairline">
                {plan.options.map(o => (
                    <label key={o.days} className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 text-body sm:text-sm">
                        <Radio name={`${id}-days`} value={String(o.days)} checked={o.days === chosen.days} onChange={() => onSpread(o.days)} />
                        <span className="min-w-0 flex-1 text-strong">
                            {o.days === 1 ? t("All today") : t("{{count}} days", { count: o.days })}
                            {o.days > 1 && <span className="text-muted"> · {t("until {{date}}", { date: shortDay(o.until, today) })}</span>}
                        </span>
                        <span className="shrink-0 tabular-nums text-secondary">{o.days === 1 ? t("{{count}} cards", { count: o.perDay }) : t("{{count}} a day", { count: o.perDay })}</span>
                    </label>
                ))}
            </div>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                <p className="min-w-0 text-sm text-muted">{chosen.days > 1 && t("If you miss a day, the end moves and the number a day stays.")}</p>
                <Button variant="primary" onClick={onReview} className="ms-auto max-sm:w-full">{t("Review {{count}} now", { count: plan.todayLeft })}</Button>
            </div>
        </section>
    );
}

/** Today, on a day off: only this, until the learner wants to study anyway. */
export function DayOffCard({ off, onBack, onStudy }: { off: DaysOff; onBack: () => void; onStudy: (() => void) | null }) {
    const { t } = useTranslation();
    const id = useId();
    return (
        <section aria-labelledby={id} data-break="day-off" className={CARD}>
            <h2 id={id} className="text-heading font-semibold text-strong text-balance">{t("Days off. Back on {{day}}", { day: longDay(dayAfter(off.last)) })}</h2>
            <p className={TEXT}>{t("No topics are planned, and reviews wait. When you are back, they are shared out over a few days.")}</p>
            <div className="mt-4 flex flex-wrap justify-end gap-3 max-sm:[&>*]:flex-1">
                <Button onClick={onBack}>{t("End days off")}</Button>
                {onStudy && <Button onClick={onStudy}>{t("Study today")}</Button>}
            </div>
        </section>
    );
}

/** The one card of Today about being away: on a day off, or while catching up. Nothing otherwise. */
export default function BreakCard({ breaks: { data, write, load }, onStudy }: { breaks: ReturnType<typeof useBreaks>; onStudy: (() => void) | null }) {
    const [reviewing, setReviewing] = useState(false);
    if (data?.current) return <DayOffCard off={data.current} onStudy={onStudy} onBack={() => { void write(`/breaks/${data.current!.id}/end`, 'POST'); }} />;
    if (data?.catchUp) return (
        <>
            <CatchUpCard plan={data.catchUp} today={todayStr()} onReview={() => setReviewing(true)}
                onSpread={days => { void write('/breaks/spread', 'POST', { days }); }} />
            {reviewing && <GlobalFlashcardReview onClose={() => { setReviewing(false); load(); }} onComplete={load} />}
        </>
    );
    return null;
}
