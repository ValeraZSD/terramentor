// The New course form's Size row: Auto (the model decides, as every course was
// made before the row existed) or the learner's own Short, Medium or Long ('full' on the wire).
// What each size means is said in topics, from the ranges the server holds a
// course to (server/courseSize.js), so the line and the course cannot drift.
import { useTranslation } from 'react-i18next';
import SegmentedControl from '../ui/SegmentedControl';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import type { SizeChoice } from '../../api';
import { oneStop, shortDay } from '../plan/verdict';
import { COURSE_SIZES, SHORT_TOPICS, topicRange } from '../../../server/courseSize.js';
import { fewestTopics, onlyShortFits, topicsByDate, type CourseTime } from '../../../server/courseTime.js';

export default function CourseSizeField({ size, setSize, time = null }: {
    size: SizeChoice;
    setSize: (s: SizeChoice) => void;
    /** What the picked deadline leaves room for; null without one. */
    time?: CourseTime | null;
}) {
    const { t } = useTranslation();
    const fmt = useNumberFormat();
    // With a deadline the line says what fits before it, by the numbers the
    // course is then held to (server/courseTime.js). A size the date does not
    // cut keeps its usual line.
    const byDate = (choice: SizeChoice): string | null => {
        if (!time) return null;
        const date = shortDay(time.deadline, time.from);
        const count = topicsByDate(choice, time);
        if (choice === 'auto') return onlyShortFits(time)
            ? t("About {{n}} topics fit by {{date}}: the course will cover what matters most.", { count, n: fmt(count), date })
            : t("About {{n}} topics fit by {{date}}. The AI keeps the course within that.", { count, n: fmt(count), date });
        const fewest = fewestTopics(choice);
        if (fewest > time.fit) return t("About {{n}} topics fit by {{date}}. This size starts at {{min}}, so the course will have about {{min}}.", { count: time.fit, n: fmt(time.fit), date, min: fmt(fewest) });
        return count < topicsByDate(choice, { ...time, fit: Infinity }) ? t("Up to {{n}} topics, to fit by {{date}}.", { count, n: fmt(count), date }) : null;
    };
    const [mediumMin, mediumMax] = topicRange('medium');
    const meaning: Record<SizeChoice, string> = {
        auto: t("The AI picks the size from your name, goal and material."),
        short: t("{{min}} to {{max}} topics on one level, no phases.", { min: fmt(SHORT_TOPICS[0]), max: fmt(SHORT_TOPICS[1]) }),
        medium: t("About {{min}} to {{max}} topics, in {{phasesMin}} or {{phasesMax}} phases.", {
            min: fmt(mediumMin), max: fmt(mediumMax),
            phasesMin: fmt(COURSE_SIZES.medium.phases[0]), phasesMax: fmt(COURSE_SIZES.medium.phases[1]),
        }),
        // Said from Medium's top so the sizes meet with no gap ("what about
        // 25?"); true because Long's fewest is above it (empty-phase-gates 7).
        full: t("More than {{max}} topics, in phases.", { max: fmt(mediumMax) }),
    };
    const order: SizeChoice[] = ['auto', 'short', 'medium', 'full'];
    return (
        <div className="min-w-0">
            <p className="mb-1 text-sm font-medium text-slate-900 dark:text-white">{t("Size")}</p>
            <SegmentedControl<SizeChoice>
                label={t("Size")}
                value={size}
                onChange={setSize}
                block
                options={[
                    { value: 'auto', label: t("Auto") },
                    { value: 'short', label: t("Short") },
                    { value: 'medium', label: t("Medium") },
                    { value: 'full', label: t("Long") },
                ]}
            />
            {/* Every line in one cell, all but the chosen one hidden: the row
                is as tall as the longest, so picking a size never moves the
                fields under it. */}
            <div className="mt-1.5 grid text-sm text-slate-500 dark:text-slate-400">
                {order.map(s => (
                    <p key={s} aria-hidden={s !== size}
                        className={`col-start-1 row-start-1 ${s === size ? '' : 'invisible'}`}>
                        {oneStop(byDate(s) ?? meaning[s])}
                    </p>
                ))}
            </div>
        </div>
    );
}
