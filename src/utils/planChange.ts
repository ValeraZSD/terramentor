import type { TFunction } from 'i18next';
import type { Node } from '../types';
import { oneStop, shortDay } from './locale';

export interface PlanChange {
    /** Open topics whose planned day is another one than before. */
    topics: number;
    /** None of them had a day before: a first plan. */
    first: boolean;
    /** The day the last open topic is planned for. */
    last: string;
}

/**
 * What saving a plan did to the days of a course's open topics, read from its
 * rows before and after (topic days are worked out on every read). Null when no
 * day changed, or when the course has no days any more.
 */
export function planChange(before: readonly Node[], after: readonly Node[]): PlanChange | null {
    const parents = new Set(before.filter(n => !n.is_note).map(n => n.parent_id));
    const now = new Map(after.map(n => [n.id, n]));
    let topics = 0, had = 0, last = '';
    for (const n of before) {
        if (n.is_note || n.role === 'pagination' || parents.has(n.id)) continue;
        const row = now.get(n.id);
        const day = row?.scheduled_end;
        if (!day || row.status === 'completed' || row.status === 'skipped') continue;
        if (day > last) last = day;
        if (day === n.scheduled_end) continue;
        topics++;
        if (n.scheduled_end) had++;
    }
    return topics ? { topics, first: had === 0, last } : null;
}

/** How long a save waits for the rows this line is made from: past it, the plan is saved without the line. */
export const PLAN_ROWS_MS = 4000;

/** The same in one line, for under "Plan saved". `daysOff`: days off were saved, which move every course's topics; these are one's. */
export function planChangeLine({ topics, first, last }: PlanChange, t: TFunction, today: string, daysOff = false): string {
    // With its weekday: the last study day is often a day or two before the date asked for.
    const date = shortDay(last, today, true);
    return oneStop(first
        ? t("{{count}} topics planned. The last topic is planned for {{date}}.", { count: topics, date })
        : daysOff ? t("{{count}} topics moved in this course. The last topic is planned for {{date}}.", { count: topics, date })
        : t("{{count}} topics moved. The last topic is planned for {{date}}.", { count: topics, date }));
}
