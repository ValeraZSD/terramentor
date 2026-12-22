import type { PaceVerdict, Project, ScheduleOverviewRow } from '../../types';
import { MISSES } from '../plan/verdict';

/**
 * Which active courses the Projects page names in its one "behind schedule"
 * line, and why. The page says it once, above the cards, instead of a pill and
 * a warning on every card.
 *
 * A course is behind when its pace verdict says the date does not fit
 * (`MISSES`), when the date has passed with work left (`passed`), or when
 * some of its open topics are planned past its deadline. Topics planned before
 * its start are early, not behind: the plan panel's Save lays them out again. Only a course with both
 * dates counts, and only against the verdict for the deadline it has now
 * (a verdict for an older date is stale until the overview reloads).
 */
export interface BehindCourse {
    project: Project;
    /** The verdict to name, when it is one that misses the date. */
    verdict: PaceVerdict | null;
    /** Its topics are planned from `from` to `to`, outside its own dates. */
    drift: { from: string; to: string } | null;
}

export function behindCourses(projects: Project[], schedule: ReadonlyMap<number, ScheduleOverviewRow>): BehindCourse[] {
    const out: BehindCourse[] = [];
    for (const project of projects) {
        if ((project.status ?? 'active') !== 'active') continue;
        const start = project.start_date, end = project.deadline;
        if (!start || !end) continue;
        const row = schedule.get(project.id);
        if (!row) continue;
        const v = row.verdict;
        const verdict = v && v.deadline === end && (MISSES.has(v.band) || v.band === 'passed') ? v : null;
        const a = row.firstScheduledStart, b = row.lastScheduledEnd;
        // Only open topics are laid out again: with none left, the old dates of
        // done topics are history, not a plan to fix. Only a plan that ends past
        // the deadline is behind; one that starts early is not.
        const drift = row.openLeaves > 0 && a && b && b > end ? { from: a, to: b } : null;
        if (verdict || drift) out.push({ project, verdict, drift });
    }
    return out;
}
