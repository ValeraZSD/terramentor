// How much of a course fits before the day the learner needs it by.
//
// The New course form asks for an optional date (`projects.deadline`, the one
// the plan and the pace already read). It bounds the course's size: a CEILING,
// never a target, so a year asked for one chapter is still one chapter. No
// date, no bound: the course and every prompt are as they were.
//
// Pure (no database, no clock), so the form counts with the same code the
// server sizes the course with. `pace.js newCoursePace` reads the two facts
// about the learner that it needs.

import { COURSE_SIZES, PLAN_SIZES, SHORT_TOPICS, sizeFromChoice, topicRange } from './courseSize.js';
import { countStudyDays, DEFAULT_STUDY_DAYS, isScheduleDate } from './studyWeek.js';

/** One topic a study day, until the learner's own record says otherwise. */
export const TOPICS_PER_STUDY_DAY = 1;

/**
 * How far the learner's record may move that: a slow month must not turn a
 * two-month course into five topics, nor a week of cramming into two hundred.
 */
const PER_DAY_BOUNDS = [0.5, 3];

/** @import { CourseSize, SizeRanges } from './courseSize.js' */
/**
 * @typedef {{ from: string, deadline: string, studyDays: number[], days: number, fit: number }} CourseTime
 */

/**
 * The time a new course has, or null without a usable date. `fit` is how many
 * topics there is room for, both end days counted.
 *
 * @param {{ from: string, deadline?: string|null, studyDays?: number[], perWeek?: number|null, daysOff?: { first: string, last: string }[] }} input
 *   `from`: the first day of study. `perWeek`: topics a week from the
 *   learner's record, null while there is too little of one. `daysOff`: the
 *   learner's days off, which hold no topic.
 * @returns {CourseTime | null}
 */
export function courseTime({ from, deadline, studyDays = DEFAULT_STUDY_DAYS, perWeek = null, daysOff = [] }) {
    if (!isScheduleDate(from) || !isScheduleDate(deadline) || deadline < from) return null;
    // At least one day, also when no day before the date is one of the week's.
    const days = Math.max(1, countStudyDays(from, deadline, studyDays, daysOff));
    const [low, high] = PER_DAY_BOUNDS;
    const perDay = perWeek && perWeek > 0 ? Math.min(high, Math.max(low, perWeek / studyDays.length)) : TOPICS_PER_STUDY_DAY;
    return { from, deadline, studyDays, days, fit: Math.max(1, Math.floor(days * perDay)) };
}

/**
 * `start_date`, `deadline` and `study_days` as a new course's row stores them; no date leaves the column defaults' values.
 * @param {CourseTime | null} [time]
 */
export function windowOf(time) {
    return [time?.from ?? null, time?.deadline ?? null, JSON.stringify(time?.studyDays ?? DEFAULT_STUDY_DAYS)];
}

/**
 * Topics a short course keeps to: what was planned, or what fits, never under its floor.
 * @param {number} planned @param {CourseTime | null} [time]
 */
export function shortTopicsWithin(planned, time) {
    return time ? Math.max(SHORT_TOPICS[0], Math.min(planned, time.fit)) : planned;
}

/**
 * A size's ranges cut so the whole course holds no more topics than fit. The
 * fewest the size can come to is its floor: a size the learner picked, or
 * material too long for less, is never refused for a near date.
 *
 * Cut by trying every count each level may have and keeping the largest course
 * under the cap; among equals, the one nearest its size's own proportions.
 *
 * `made`: how many phases are already written, for a course continued after a
 * stop. They are all filled, so they are what the room is shared between.
 * @param {CourseSize} size @param {number} fit
 * @returns {Readonly<SizeRanges>}
 */
export function rangesWithin(size, fit, made = 0) {
    const base = made ? { ...COURSE_SIZES[size], phases: [made, made] } : COURSE_SIZES[size];
    const [fewest, most] = [0, 1].map(i => base.phases[i] * base.sections[i] * base.topics[i]);
    const cap = Math.max(fit, fewest);
    if (most <= cap) return base;
    /** @param {readonly number[]} range */
    const upTo = ([lo, hi]) => Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
    /** @type {{ total: number, skew: number, phases: number, sections: number, topics: number } | null} */
    let best = null;
    for (const phases of upTo(base.phases)) for (const sections of upTo(base.sections)) for (const topics of upTo(base.topics)) {
        const total = phases * sections * topics;
        if (total > cap) continue;
        const shares = [phases / base.phases[1], sections / base.sections[1], topics / base.topics[1]];
        const skew = Math.max(...shares) - Math.min(...shares);
        if (!best || total > best.total || (total === best.total && skew < best.skew)) best = { total, skew, phases, sections, topics };
    }
    // Always one: the fewest of every level comes to `fewest`, which the cap allows.
    const kept = /** @type {{ phases: number, sections: number, topics: number }} */ (best);
    return {
        phases: [base.phases[0], kept.phases],
        sections: [base.sections[0], kept.sections],
        topics: [base.topics[0], kept.topics],
    };
}

/**
 * The sizes the phase plan may choose between: those whose fewest topics fit, the smallest always.
 * @param {CourseTime | null} time @param {readonly CourseSize[]} [among]
 */
export function planSizesWithin(time, among = PLAN_SIZES) {
    if (!time) return among;
    const fitting = among.filter(size => topicRange(size)[0] <= time.fit);
    return fitting.length ? fitting : among.slice(0, 1);
}

/**
 * The sizes a learner's choice leaves open, by the date when there is one.
 * @param {string} choice @param {CourseTime | null} [time]
 * @returns {readonly CourseSize[]}
 */
export function sizesFor(choice, time = null) {
    if (choice === 'medium') return ['medium'];
    if (choice === 'short') return ['small'];
    return planSizesWithin(time, choice === 'full' ? ['standard', 'full'] : PLAN_SIZES);
}

/**
 * The size the run keeps to: the plan's answer under the learner's choice, or the largest that fits when it answered with one that does not.
 * @param {string} choice @param {CourseSize} planned @param {CourseTime | null} time
 * @returns {CourseSize}
 */
export function sizeByDate(choice, planned, time) {
    const size = sizeFromChoice(choice, planned);
    const open = sizesFor(choice, time);
    return open.includes(size) ? size : open[open.length - 1];
}

/**
 * Auto settles the shape itself when only a short course fits; a size the
 * learner picked stands. Material too long for one level is still in phases
 * (courseShape.js).
 * @param {CourseTime | null} time
 */
export function onlyShortFits(time) {
    return !!time && time.fit < topicRange(PLAN_SIZES[0])[0];
}

/**
 * The fewest topics a course of this choice has, whatever its date.
 * @param {string} choice
 */
export function fewestTopics(choice) {
    return choice === 'short' || choice === 'auto' ? SHORT_TOPICS[0] : topicRange(sizesFor(choice)[0])[0];
}

/**
 * What the form says beside a picked date: the most topics a course of this choice will hold by then.
 * @param {string} choice @param {CourseTime} time
 */
export function topicsByDate(choice, time) {
    if (choice === 'short') return shortTopicsWithin(SHORT_TOPICS[1], time);
    if (choice === 'auto') return Math.max(SHORT_TOPICS[0], time.fit);
    return Math.max(...sizesFor(choice, time).map(size => {
        const r = rangesWithin(size, time.fit);
        return r.phases[1] * r.sections[1] * r.topics[1];
    }));
}
