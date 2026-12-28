import { useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Coffee, Layers } from 'lucide-react';
import { api } from '../../api';
import { useStore } from '../../store';
import { ReviewSession, cardCode } from '../feed/feedCards';
import { useOnDemand } from '../onDemand';
import { ChunkFailure } from '../RouteChunk';
import { Button } from '../ui/Button';
import SegmentedControl from '../ui/SegmentedControl';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { longDay, type CatchUp, type CurrentDaysOff } from './breakData';
import type { useBreaks } from './useBreaks';

/** The one shape of Today's three cards about being away: a round icon, what is so, and what to do. */
function Card({ id, icon, title, framed, state, children }: {
    id: string; icon: ReactNode; title: string; framed: boolean; state: string; children: ReactNode;
}) {
    return (
        <section aria-labelledby={id} data-break={state} className={framed ? 'rounded-2xl border border-line bg-surface px-4 py-6 sm:py-8 shadow-sm' : undefined}>
            <div className="mx-auto flex max-w-sm flex-col items-center text-center">
                <span className="flex h-14 w-14 items-center justify-center rounded-full bg-accent/10 text-accent-fg [&>svg]:h-7 [&>svg]:w-7" aria-hidden="true">{icon}</span>
                <h2 id={id} className="mt-4 text-title text-strong text-balance">{title}</h2>
                {children}
            </div>
        </section>
    );
}
const TEXT = 'text-body sm:text-sm text-secondary text-balance';

/**
 * Today, after days away: the reviews that piled up, shared out over the coming
 * days. One switch for how many days, each with what a day then costs. No due
 * date is changed: the plan only decides how many of the cards owed are asked
 * for today.
 */
export function CatchUpCard({ plan, onSpread, onMore, onReview, busy }: {
    plan: CatchUp;
    onSpread: (days: number) => Promise<void>;
    /** Another day's share, today. */
    onMore: () => void;
    /** Open today's share, every course's cards in one session. */
    onReview: () => void;
    busy: boolean;
}) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const id = useId();
    // The press shows at once, and the keyboard's focus goes with it: the plan answers a moment later.
    const [picked, setPicked] = useState<number | null>(null);
    // One write at a time, the last press last: arrow keys pass over the speeds in between.
    const next = useRef<number | null>(null);
    const sending = useRef(false);
    const spread = async (days: number) => {
        setPicked(days);
        next.current = days;
        if (sending.current) return;
        sending.current = true;
        for (let d; (d = next.current) != null;) { next.current = null; await onSpread(d); }
        sending.current = false;
        setPicked(null);
    };
    // None: days off keep the speed in force from ending within a year.
    const chosen = plan.options.find(o => o.days === (picked ?? plan.days));
    if (plan.todayLeft === 0) {
        return (
            <Card id={id} framed state="catch-up" icon={<Check />} title={t("Today's reviews are done")}>
                <p className={`mt-2 ${TEXT}`}>
                    <span className="block">{t("{{count}} cards are still waiting.", { count: plan.total })}</span>
                    {chosen && <span className="block">{t("Caught up by {{day}}", { day: longDay(chosen.until) })}</span>}
                </p>
                <Button className="mt-5" busy={busy} onClick={onMore}>{t("Do more today")}</Button>
            </Card>
        );
    }
    return (
        <Card id={id} framed state="catch-up" icon={<Layers />} title={plan.begun ? t("Catching up") : t("Welcome back")}>
            <p className={`mt-2 ${TEXT}`}>
                <span className="block">{plan.begun ? t("{{count}} cards are still waiting.", { count: plan.total }) : t("{{count}} cards are waiting.", { count: plan.total })}</span>
                {!plan.begun && <span className="block">{t("How fast do you want to catch up?")}</span>}
            </p>
            <div className="mt-5 w-full">
                <SegmentedControl
                    block
                    label={t("How fast to catch up")}
                    value={chosen?.days ?? 0}
                    onChange={days => { void spread(days); }}
                    options={plan.options.map(o => ({
                        value: o.days,
                        label: o.days === 1 ? t("Today") : t("{{count}} days", { count: o.studyDays }),
                        detail: o.days === 1 ? num(o.perDay) : t("{{cards}} a day", { cards: num(o.perDay) }),
                    }))}
                />
            </div>
            {/* The height of the longest answer: the button under it stays where it is. */}
            <div className="mt-4 flex min-h-[4.75rem] flex-col gap-1" aria-live="polite">
                {chosen && (
                    <>
                        <p className="text-body font-medium text-strong text-balance">{chosen.days === 1 ? t("Caught up by tonight") : t("Caught up by {{day}}", { day: longDay(chosen.until) })}</p>
                        <p className="text-sm text-muted text-balance">
                            {chosen.coming > 0 && <span className="block">{t("With about {{count}} more cards that come up on the way.", { count: chosen.coming })}</span>}
                            {chosen.studyDays < chosen.days && <span className="block">{t("Your days off are not counted.")}</span>}
                            <span className="block">{chosen.days === 1 ? t("New cards wait until then.") : t("New cards wait. If you miss a day, the date moves.")}</span>
                        </p>
                    </>
                )}
            </div>
            <Button variant="primary" size="lg" onClick={onReview} className="mt-4 w-full">{t("Start with {{count}} cards", { count: plan.todayLeft })}</Button>
        </Card>
    );
}

/** Today, on a day off: only this, in the middle of the page, until the learner wants to study anyway. */
export function DayOffCard({ off, onBack, onStudy, busy }: { off: CurrentDaysOff; onBack: () => void; onStudy: () => void; busy: boolean }) {
    const { t } = useTranslation();
    const id = useId();
    return (
        <Card id={id} framed={false} state="day-off" icon={<Coffee />} title={t("Enjoy your days off")}>
            <p className={`mt-2 ${TEXT}`}>
                <span className="block">{t("Nothing is planned and your reviews wait.")}</span>
                <span className="block">{t("You are back on {{day}}.", { day: longDay(off.back) })}</span>
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
                <Button disabled={busy} onClick={onStudy}>{t("Study just today")}</Button>
                <Button variant="quiet" disabled={busy} onClick={onBack}>{t("End my days off")}</Button>
            </div>
        </Card>
    );
}

/** The one card of Today about being away: on a day off, or while catching up. Nothing otherwise. */
export default function BreakCard({ breaks: { data, write, load } }: { breaks: ReturnType<typeof useBreaks> }) {
    const [reviewing, setReviewing] = useState(false);
    const [busy, setBusy] = useState(false);
    // The session draws Markdown and maths: not in the app's first download.
    const { error } = useOnDemand(cardCode, reviewing);
    const run = async (call: Parameters<typeof write>[0]) => { setBusy(true); await write(call); setBusy(false); };
    // The stream under it may hold cards this session reviewed: it is read again.
    const close = () => { setReviewing(false); load(); useStore.getState().planMoved(true).catch(() => { }); };
    const off = data?.current;
    if (off) return <DayOffCard off={off} busy={busy} onStudy={() => { void run(api.studyOnDayOff(off.id)); }} onBack={() => { void run(api.endDaysOff(off.id)); }} />;
    // The session stays open over its last card: the plan it came from may be over by then.
    return (
        <>
            {data?.catchUp && (
                <CatchUpCard plan={data.catchUp} busy={busy} onReview={() => setReviewing(true)}
                    onMore={() => { void run(api.reviewMoreToday()); }}
                    onSpread={days => run(api.spreadReviews(days))} />
            )}
            {reviewing && error ? <ChunkFailure error={error} /> : reviewing && <ReviewSession onClose={close} onComplete={close} />}
        </>
    );
}
