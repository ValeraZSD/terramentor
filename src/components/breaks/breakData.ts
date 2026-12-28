// Days off and the plan for coming back, as `GET /api/breaks` answers them.
import { uiLocale } from '../../utils/locale';
import { parseDate } from '../../utils/tree';

/** Days off the learner set, both ends included. They hold for every course. */
export interface DaysOff { id: number; first: string; last: string }

/** New days off, not saved yet: empty until its dates are picked. */
export interface DaysOffDraft { first: string; last: string }

/** What days off do to one dated course, worked out before they are saved. */
export interface DaysOffEffect {
    projectId: number;
    name: string;
    /** What the course is counted in: its topics, or for a deck its new cards. */
    unit: 'topics' | 'cards';
    /** How many a week the date asks for, now and with the days off. */
    before: number | null;
    after: number | null;
    /** How many in the learner's best weeks, what `fits` is judged by. */
    best: number | null;
    /** Does the learner's own pace still reach the date? Null: too early to tell. */
    fits: boolean | null;
    deadline: string;
    /** The date itself is one of the days off: the day its last topic is planned for. */
    lastDay?: string;
}

/**
 * One speed: `perDay` cards a day until `until`, `coming` of them not due yet.
 * `days` is how long that takes, `studyDays` the same without the days off in between.
 */
export interface CatchUpChoice { days: number; studyDays: number; perDay: number; until: string; coming: number }

/** Reviews that piled up while the learner was away, shared out over the days after. */
export interface CatchUp {
    /** Cards waiting now. */
    total: number;
    /** Studied since coming back: not the first look any more. */
    begun: boolean;
    /** The choice in force, in days; 1 is all of them today. Null: days off keep it open for longer than a year. */
    days: number | null;
    /** The plan as the server keeps it: what Undo gives back, never read here. */
    stored: string;
    options: CatchUpChoice[];
    /** Of today's share, not reviewed yet. */
    todayLeft: number;
}

/** The cards that will be waiting after days off, counted before they are saved. */
export interface Waiting { back: string; cards: number; days: number }
export interface DaysOffPreview { effects: DaysOffEffect[]; waiting: Waiting | null }

/** The days off today is in. `back`: the first day of study, after any set right behind them too. */
export interface CurrentDaysOff extends DaysOff { back: string }
export interface BreaksData { breaks: DaysOff[]; current: CurrentDaysOff | null; catchUp: CatchUp | null }

/** "Sat, Dec 26 – Mon, Jan 4". No year: days off are never set far enough ahead to need one. */
export function dayRange(first: string, last: string): string {
    const one = (d: string) => parseDate(d).toLocaleDateString(uiLocale(), { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
    return first === last ? one(first) : `${one(first)} – ${one(last)}`;
}
export function longDay(day: string): string {
    return parseDate(day).toLocaleDateString(uiLocale(), { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
}
export const dayCount = (first: string, last: string) => Math.round((parseDate(last).getTime() - parseDate(first).getTime()) / 864e5) + 1;
