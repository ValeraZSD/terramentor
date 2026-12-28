// How big an AI-created course may be, decided once from what the learner asked
// for and held at every level of the outline.
//
// The phase plan names a SIZE (the model judges scope from the name, description
// and notes); the size fixes a range per level, every prompt states its range,
// and the code trims what still comes back over it. The ranges keep a phase's
// sections at or under BATCH_MAX, so a phase's topics are written by the batched
// call, which also sees every sibling.

/** @typedef {'small' | 'standard' | 'full' | 'medium'} CourseSize */
/** @typedef {{ phases: number[], sections: number[], topics: number[] }} SizeRanges  each [fewest, most] */

/**
 * Each size's range per level: [fewest asked for, most kept]. `small`, not
 * 'short': a short course is the one with no phases (SHORT_TOPICS).
 * @type {Readonly<Record<CourseSize, Readonly<SizeRanges>>>}
 */
export const COURSE_SIZES = Object.freeze({
    small: Object.freeze({ phases: [2, 4], sections: [2, 4], topics: [3, 5] }),
    standard: Object.freeze({ phases: [3, 6], sections: [3, 5], topics: [3, 5] }),
    full: Object.freeze({ phases: [5, 10], sections: [3, 6], topics: [3, 6] }),
    // Asked for only by a learner who picked Medium; the plan never chooses it.
    // It sits between a short course (SHORT_TOPICS) and the smallest standard
    // course, so the form's sizes climb.
    medium: Object.freeze({ phases: [2, 3], sections: [2, 2], topics: [3, 4] }),
});

/**
 * A short course's topics, fewest and most: one level, no phases
 * (shortCourses.js SHORT). Kept here so the form reads every size from one
 * place. Ends where Medium starts, so no count falls between sizes.
 */
export const SHORT_TOPICS = Object.freeze([3, topicRange('medium')[0]]);

/**
 * The sizes the phase plan chooses between; `medium` is the learner's alone.
 * @type {readonly CourseSize[]}
 */
export const PLAN_SIZES = Object.freeze(['small', 'standard', 'full']);

/** A plan that names no size, or one we do not know, is a standard course. */
export const DEFAULT_COURSE_SIZE = 'standard';

/**
 * The size a reply named, or the default. 'short' reads as `small`: a model
 * answering it judged the course small, and the default would make it larger.
 * @param {unknown} value
 * @returns {CourseSize}
 */
export function readCourseSize(value) {
    const key = String(value ?? '').trim().toLowerCase();
    if (key === 'short') return 'small';
    return PLAN_SIZES.find(size => size === key) ?? DEFAULT_COURSE_SIZE;
}

/**
 * What the form offers. `auto` leaves the shape and size to the model; the rest
 * are the learner's word.
 */
export const SIZE_CHOICES = Object.freeze(['auto', 'short', 'medium', 'full']);

/** @param {unknown} value */
export function readSizeChoice(value) {
    const key = String(value ?? '').trim().toLowerCase();
    return SIZE_CHOICES.includes(key) ? key : 'auto';
}

/**
 * The plan size a learner's choice holds the phases to, given what the plan
 * judged: Medium is always medium; Full is a course of weeks or more, so the
 * plan's own "small" is raised to standard; Short reaches the phases only when
 * its material was too long for one level (or the short answer failed), and
 * is then the smallest phased size; Auto keeps the plan's call.
 * @param {string} choice @param {CourseSize} planned
 * @returns {CourseSize}
 */
export function sizeFromChoice(choice, planned) {
    if (choice === 'medium') return 'medium';
    if (choice === 'short') return 'small';
    if (choice === 'full') return planned === 'full' ? 'full' : 'standard';
    return planned;
}

/**
 * Fewest and most topics a phased size can come to.
 * @param {CourseSize} size
 */
export function topicRange(size) {
    const s = COURSE_SIZES[size];
    return [s.phases[0] * s.sections[0] * s.topics[0], s.phases[1] * s.sections[1] * s.topics[1]];
}

/**
 * The size of a course whose phases already exist (a continued creation): the
 * smallest whose phase range holds them. Only for a run that left no size of
 * its own (creationContext.js), or whose phases have changed since.
 * @param {number} n
 */
export function sizeForPhaseCount(n) {
    for (const key of PLAN_SIZES) {
        if (n <= COURSE_SIZES[key].phases[1]) return key;
    }
    return 'full';
}

/**
 * "2 to 4": a level's range as a prompt states it.
 * @param {readonly number[]} range
 */
export const rangeText = ([lo, hi]) => `${lo} to ${hi}`;

// Sentence punctuation a model adds or drops at the ends of a title. Only
// these, only at the ends: a sign inside or ending a title can be the whole
// difference ("C#" and "C", "Na+" and "Na", "e^x" and "e^-x").
const END_PUNCTUATION = /^[\s.,;:!?…'"«»“”„‘’()[\]]+|[\s.,;:!?…'"«»“”„‘’()[\]]+$/gu;

/**
 * A key for 'the same title': case, spacing, composed form and end punctuation
 * do not count; every letter, mark, digit and symbol does, in any script (a
 * mark separates two Devanagari or Thai words).
 * @param {unknown} title
 */
export function titleKey(title) {
    return String(title ?? '').normalize('NFKC').toLowerCase()
        .replace(/\s+/gu, ' ').replace(END_PUNCTUATION, '');
}

/**
 * A title specific enough that meeting it again elsewhere in the course is a
 * repeat: three words or more. A short label ("Grammar", "Review",
 * "Vocabulary") may rightly head a part in every unit, and dropping one of
 * those would lose a part the course needs. A script written without spaces
 * reads as one word, so its titles are only compared between siblings.
 * @param {string} key
 */
function specific(key) {
    return (key.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) || []).length >= 3;
}

/**
 * `items` without a repeat, then at most `max`. A repeat is a title met earlier
 * in `items`, or a specific title already in `seen`. Kept titles are added to
 * `seen`. A list where every item repeats is kept whole: an empty level is
 * reported as a failure, a repeated part is the smaller harm.
 * @template {{ title?: unknown }} T
 * @param {T[]} items @param {Set<string>} seen @param {number} max
 * @returns {T[]}
 */
export function keepNew(items, seen, max) {
    const fresh = [];
    const keys = new Set();
    for (const it of items) {
        const k = titleKey(it.title);
        if (k && (keys.has(k) || (seen.has(k) && specific(k)))) continue;
        if (k) keys.add(k);
        fresh.push(it);
    }
    // The whole-list fallback still keeps one of each sibling title.
    const firstOfEach = items.filter((it, i) => {
        const k = titleKey(it.title);
        return !k || items.findIndex(o => titleKey(o.title) === k) === i;
    });
    const kept = (fresh.length ? fresh : firstOfEach).slice(0, max);
    for (const it of kept) {
        const k = titleKey(it.title);
        if (k) seen.add(k);
    }
    return kept;
}
