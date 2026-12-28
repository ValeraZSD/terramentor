import { CalendarDays, CalendarPlus, Dumbbell, RefreshCw, TrendingUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../../store';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import type { PaceVerdict, WeakestTopics } from '../../types';
import { isolate } from '../../utils/direction';
import { listFormat } from '../../utils/locale';
import { todayStr } from '../../utils/tree';
import { VerdictPill, finishBy, shortDay, verdictLine } from '../plan/verdict';
import ActionLine, { ACTION_LINE_TEXT } from '../ui/ActionLine';
import { Button, IconButton } from '../ui/Button';
import { ListRow } from '../ui/List';
import ProgressBar from '../ui/ProgressBar';
import { DashboardSection } from './DashboardSection';

/**
 * "How am I doing?", in words, under the one next step: how much of the
 * course is finished, and whether its date can be met. The date is a row that
 * opens the plan, because that is where a reader who wants another date goes.
 *
 * Nothing finished yet is one sentence, not an empty bar here and a stack of
 * empty phase bars below (`PhaseProgress` stays away until a topic is done).
 */
export function CourseStanding({ projectId, done, total, percent, verdict, deadline, weakest, onRefresh }: {
    projectId: number;
    done: number;
    total: number;
    /** The course's own share, which also credits cards met: so no "5 of 12"
     *  beside it, a pair that reads as an arithmetic error (`PhaseProgress`). */
    percent: number;
    /** Null until it is read; `band: 'no_date'` for a course with no date. */
    verdict: PaceVerdict | null;
    deadline: string | null | undefined;
    /** The topics to practise first; null while the answers name none. */
    weakest: WeakestTopics | null | undefined;
    onRefresh: () => void;
}) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const openPlan = useStore(s => s.setShowScheduleModal);
    const practiseWeakest = useStore(s => s.practiseWeakest);
    // The verdict and the counts are read apart. One for another date, or one the counts
    // contradict about being finished, is from before the change and is not said.
    const allDone = percent === 100 && done >= total;
    const judged = verdict && verdict.band !== 'no_date' && verdict.deadline === deadline
        && (verdict.band === 'done' ? done >= total : !allDone) ? verdict : null;
    const line = judged && (judged.band === 'learning' && !judged.early
        ? t("After two weeks of study the app compares this date with your own pace.")
        : verdictLine(judged, t, num));

    const today = todayStr();
    // The share is rounded: the verdict says whether every topic is done, or the count without one.
    const finished = judged ? judged.band === 'done' : allDone;
    // "Finish by" a day already gone is no plan: the date is said as passed, once.
    const passed = !!deadline && deadline < today && !finished;

    return (
        <DashboardSection
            icon={TrendingUp}
            title={t("How you're doing")}
            action={<IconButton size="sm" onClick={onRefresh} label={t("Refresh")} icon={<RefreshCw className="w-4 h-4" />} />}
        >
            {/* Two halves side by side where each has its 18rem, else one above the other. */}
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] items-center gap-x-section gap-y-stack">
            {percent > 0 || done > 0 ? (
                <div>
                    <p className="mb-stack text-body font-medium text-strong">{t("{{progressPercent}}% complete", { progressPercent: percent })}</p>
                    <ProgressBar value={percent} tone={percent === 100 ? 'success' : 'accent'} size="lg" decorative />
                </div>
            ) : (
                <p className="text-body text-secondary">{t("Nothing finished yet. Your progress shows here after your first finished topic.")}</p>
            )}
            {/* A finished course has no date left to meet. The row's own padding stands on the card's, so its words start where the bar does. */}
            {!finished && <div data-pace-here="" className="-mx-gutter">
                <ListRow
                    data-row="finish-date"
                    icon={deadline ? <CalendarDays aria-hidden="true" /> : <CalendarPlus aria-hidden="true" />}
                    label={!deadline ? t("Set a finish date")
                        : passed ? t("{{date}} has passed", { date: shortDay(deadline, today) })
                            : finishBy(deadline, t, today)}
                    hint={!deadline
                        ? t("The app then tells you whether you are on track.")
                        : judged && (
                            <span className="mt-1 flex flex-col items-start gap-1">
                                {!passed && <VerdictPill verdict={judged} t={t} />}
                                {line && <span>{line}</span>}
                            </span>
                        )}
                    onOpen={() => openPlan(true, projectId)}
                />
            </div>}
            </div>
            {weakest && (
                <div data-weakest="" className="mt-gutter flex flex-wrap items-center gap-x-section gap-y-stack border-t border-line pt-gutter">
                    <div className={ACTION_LINE_TEXT}>
                        <p className="text-body font-medium text-strong">{weakest.title ? t("Weakest so far: {{section}}", { section: isolate(weakest.title) }) : t("Weakest so far")}</p>
                        <p className="text-help text-secondary">{listFormat(weakest.topics.map(topic => isolate(topic.title)))}</p>
                    </div>
                    <ActionLine>
                        <Button icon={<Dumbbell className="w-4 h-4" aria-hidden="true" />} onClick={() => practiseWeakest(projectId, weakest.section)}>
                            {t("Practise these topics")}
                        </Button>
                    </ActionLine>
                </div>
            )}
        </DashboardSection>
    );
}
