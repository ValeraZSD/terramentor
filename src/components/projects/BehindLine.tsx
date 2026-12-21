// The Projects page's one line about courses that are behind schedule, above
// the cards. It replaces a warning and a pace pill on every card: the page says
// it once, names the courses when opened, and each name opens that course's
// plan, where the dates, the pace and the offers to fix it are.
//
// One fix lives here and not in the plan: topics planned outside a course's
// dates ("drift") are laid out again across them by "Reschedule topics", the
// action the card's dates strip carried. The plan's offers come from the pace
// verdict, which knows nothing of drift, so a course on pace with drifted
// topics would otherwise have no way to put them back.
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { TrendingDown } from 'lucide-react';
import { useStore } from '../../store';
import { Explain } from '../ui/Disclosure';
import { Button } from '../ui/Button';
import { VerdictPill, verdictLine } from '../plan/verdict';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { cx, FOCUS_RING } from '../ui/vocabulary';
import type { BehindCourse } from './behind';

export function BehindLine({ items, onRescheduled, className }: {
    items: BehindCourse[];
    /** After a reschedule wrote: the page reads the schedule again. */
    onRescheduled?: () => void;
    className?: string;
}) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const openPlan = useStore(s => s.setShowScheduleModal);
    const scheduleProject = useStore(s => s.scheduleProject);
    const [busy, setBusy] = useState<number | null>(null);
    const idBase = useId();
    if (!items.length) return null;

    const reschedule = async ({ project }: BehindCourse) => {
        if (!project.start_date || !project.deadline) return;
        let studyDays: number[] = [1, 2, 3, 4, 5];
        // As the plan panel reads them: a stored empty or broken list means the default.
        try {
            const d = JSON.parse(project.study_days || '[1,2,3,4,5]');
            if (Array.isArray(d) && d.length) studyDays = d as number[];
        } catch { /* the default */ }
        setBusy(project.id);
        try {
            // A refused write has already said why (the store's toast).
            const ok = await scheduleProject(project.id, { startDate: project.start_date, deadline: project.deadline, studyDays });
            if (ok) onRescheduled?.();
        } finally {
            setBusy(null);
        }
    };

    return (
        <div data-behind-line="" className={className}>
            <Explain
                summary={(
                    <span className="inline-flex items-center gap-1.5">
                        <TrendingDown className="w-4 h-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
                        {t("{{count}} courses are behind schedule", { count: items.length })}
                    </span>
                )}
            >
                <ul className="mt-1 flex flex-col">
                    {items.map(item => {
                        const { project, verdict, drift } = item;
                        const line = verdict ? verdictLine(verdict, t, num) : null;
                        // The label names the action and the course, and a label
                        // replaces a button's content: the pill and the sentence
                        // reach a screen reader as its description instead.
                        const pillId = `${idBase}-${project.id}-pill`, lineId = `${idBase}-${project.id}-line`;
                        const describedBy = [verdict && pillId, line && lineId].filter(Boolean).join(' ') || undefined;
                        return (
                            <li key={project.id} className="py-1 border-t border-slate-200 dark:border-slate-700 first:border-t-0">
                                <button
                                    type="button"
                                    data-row="behind"
                                    onClick={() => openPlan(true, project.id)}
                                    aria-label={t("Open plan: {{name}}", { name: project.name })}
                                    aria-describedby={describedBy}
                                    className={cx('w-full py-1 text-start rounded flex flex-col gap-0.5 can-hover:hover:text-accent-fg', FOCUS_RING)}
                                >
                                    {/* Up to two lines: this list's job is to name the
                                        courses, and one line on a phone cut every name. */}
                                    <span className="flex items-start gap-2 min-w-0">
                                        <bdi className="min-w-0 flex-1 line-clamp-2 break-words font-medium leading-snug text-slate-800 dark:text-slate-100" title={project.name}>{project.name}</bdi>
                                        {verdict && <VerdictPill verdict={verdict} t={t} id={pillId} />}
                                    </span>
                                    {line && <span id={lineId} className="text-pretty text-sm text-slate-500 dark:text-slate-400">{line}</span>}
                                </button>
                                {drift && (
                                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-1">
                                        <span className="text-pretty text-sm text-slate-500 dark:text-slate-400">{t("Some topics are planned outside the course's dates.")}</span>
                                        <Button
                                            variant="neutral"
                                            size="sm"
                                            busy={busy === project.id}
                                            disabled={busy !== null && busy !== project.id}
                                            onClick={() => { void reschedule(item); }}
                                        >
                                            {t("Reschedule topics")}
                                        </Button>
                                    </div>
                                )}
                            </li>
                        );
                    })}
                </ul>
            </Explain>
        </div>
    );
}
