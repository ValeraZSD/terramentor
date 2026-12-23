// Days off and the plan for coming back, as `GET /api/breaks` answers them.
import { uiLocale } from '../../utils/locale';
import { parseDate } from '../../utils/tree';

/** Days off the learner set, both ends included. They hold for every course. */
export interface DaysOff { id: number; first: string; last: string }

/** A row of days off in the plan: no id until it is saved, empty until its dates are picked. */
export interface DaysOffDraft { id?: number; first: string; last: string }

/** What days off do to one dated course, worked out before they are saved. */
export interface DaysOffEffect {
    projectId: number;
    name: string;
    /** Topics (or new cards) a week the date asks for, now and with the days off. */
    before: number;
    after: number;
    /** Topics in the learner's best weeks, what `fits` is judged by. */
    best: number;
    /** Does the learner's own pace still reach the date? */
    fits: boolean;
    deadline: string;
    /** The date itself is one of the days off: the day its last topic is planned for. */
    lastDay?: string;
}

/** Reviews that piled up while the learner was away, shared out over the days after. */
export interface CatchUp {
    /** Cards that piled up while away. */
    total: number;
    /** Days since the last one studied. */
    awayDays: number;
    /** The choice in force, in days; 1 is all of them today. */
    days: number;
    /** What each choice asks a day, the cards that come due meanwhile among them. */
    options: { days: number; perDay: number; until: string }[];
    /** Of today's share, not reviewed yet. */
    todayLeft: number;
}

/** The cards that will be waiting after days off, counted before they are saved. */
export interface Waiting { back: string; cards: number; days: number }
export interface DaysOffPreview { effects: DaysOffEffect[]; waiting: Waiting | null }

export interface BreaksData { breaks: DaysOff[]; current: DaysOff | null; catchUp: CatchUp | null }

/** "Sat, Dec 26 – Mon, Jan 4". No year: days off are never set far enough ahead to need one. */
export function dayRange(first: string, last: string): string {
    const one = (d: string) => parseDate(d).toLocaleDateString(uiLocale(), { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
    return first === last ? one(first) : `${one(first)} – ${one(last)}`;
}
export function longDay(day: string): string {
    return parseDate(day).toLocaleDateString(uiLocale(), { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
}
export const dayAfter = (day: string) => new Date(parseDate(day).getTime() + 864e5).toISOString().slice(0, 10);
export const dayCount = (first: string, last: string) => Math.round((parseDate(last).getTime() - parseDate(first).getTime()) / 864e5) + 1;
