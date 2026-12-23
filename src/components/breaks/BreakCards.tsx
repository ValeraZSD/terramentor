import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Coffee } from 'lucide-react';
import GlobalFlashcardReview from '../GlobalFlashcardReview';
import { Button } from '../ui/Button';
import SegmentedControl from '../ui/SegmentedControl';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { dayAfter, longDay, type CatchUp, type DaysOff } from './breakData';
import type { useBreaks } from './useBreaks';

const CARD = 'rounded-2xl border border-line bg-surface px-4 py-6 sm:py-8 shadow-sm';
const COLUMN = 'mx-auto flex max-w-sm flex-col items-center text-center';
const TEXT = 'text-body sm:text-sm text-secondary text-balance';

/**
 * Today, after days away: the reviews that piled up, shared out over the coming
 * days. One switch for how many days, one number for what a day then costs. No
 * due date is changed: the plan only decides how many of the cards owed are
 * asked for today.
 */
export function CatchUpCard({ plan, onSpread, onReview }: {
    plan: CatchUp;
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
                <div className={COLUMN}>
                    <Check className="h-8 w-8 text-success" aria-hidden="true" />
                    <h2 id={id} className="mt-2 text-heading font-semibold text-strong text-balance">{t("Today's reviews are done")}</h2>
                    <p className={`mt-1 ${TEXT}`}>{t("{{count}} more tomorrow. You will be caught up on {{day}}.", { count: chosen.perDay, day: longDay(chosen.until) })}</p>
                    <Button variant="quiet" className="mt-3" onClick={() => onSpread(1)}>{t("Do more today")}</Button>
                </div>
            </section>
        );
    }
    return (
        <section aria-labelledby={id} data-break="catch-up" className={CARD}>
            <div className={COLUMN}>
                <h2 id={id} className="text-heading font-semibold text-strong text-balance">{t("Welcome back")}</h2>
                <p className={`mt-1 ${TEXT}`}>{t("{{count}} cards are waiting. How fast do you want to catch up?", { count: plan.total })}</p>
                <div className="mt-5 w-full">
                    <SegmentedControl
                        block
                        label={t("How fast to catch up")}
                        value={chosen.days}
                        onChange={onSpread}
                        options={plan.options.map(o => ({ value: o.days, label: o.days === 1 ? t("Today") : t("{{count}} days", { count: o.days }) }))}
                    />
                </div>
                <p className="mt-6" aria-live="polite">
                    <span className="block text-4xl font-semibold tabular-nums text-strong">{num(chosen.perDay)}</span>
                    <span className="mt-1 block text-body text-strong">{chosen.days === 1 ? t("cards, all today") : t("cards a day until {{day}}", { day: longDay(chosen.until) })}</span>
                    <span className="mt-1 block text-sm text-muted text-balance">{chosen.days === 1
                        ? t("New cards start again tomorrow.")
                        : t("That includes the cards that come due meanwhile. New cards wait until then.")}</span>
                </p>
                <Button variant="primary" size="lg" onClick={onReview} className="mt-6 w-full">{t("Start with {{count}} cards", { count: plan.todayLeft })}</Button>
            </div>
        </section>
    );
}

/** Today, on a day off: only this, in the middle of the page, until the learner wants to study anyway. */
export function DayOffCard({ off, onBack, onStudy }: { off: DaysOff; onBack: () => void; onStudy: (() => void) | null }) {
    const { t } = useTranslation();
    const id = useId();
    return (
        <section aria-labelledby={id} data-break="day-off" className={COLUMN}>
            <span className="flex h-16 w-16 items-center justify-center rounded-full bg-accent/10 text-accent-fg" aria-hidden="true"><Coffee className="h-8 w-8" /></span>
            <h2 id={id} className="mt-4 text-title text-strong text-balance">{t("Enjoy your days off")}</h2>
            <p className={`mt-2 ${TEXT}`}>{t("Nothing is planned and your reviews wait. You are back on {{day}}.", { day: longDay(dayAfter(off.last)) })}</p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
                <Button onClick={onBack}>{t("End days off")}</Button>
                {onStudy && <Button onClick={onStudy}>{t("Study today")}</Button>}
            </div>
        </section>
    );
}

/** The one card of Today about being away: on a day off, or while catching up. Nothing otherwise. */
export default function BreakCard({ breaks: { data, write, load }, resting, onStudy }: { breaks: ReturnType<typeof useBreaks>; resting: boolean; onStudy: () => void }) {
    const [reviewing, setReviewing] = useState(false);
    if (data?.current) return resting ? <DayOffCard off={data.current} onStudy={onStudy} onBack={() => { void write(`/breaks/${data.current!.id}/end`, 'POST'); }} /> : null;
    if (data?.catchUp) return (
        <>
            <CatchUpCard plan={data.catchUp} onReview={() => setReviewing(true)}
                onSpread={days => { void write('/breaks/spread', 'POST', { days }); }} />
            {reviewing && <GlobalFlashcardReview onClose={() => { setReviewing(false); load(); }} onComplete={load} />}
        </>
    );
    return null;
}
