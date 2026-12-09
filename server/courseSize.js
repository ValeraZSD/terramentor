// How big an AI-created course is allowed to be, decided once from what the
// learner asked for and held at every level of the outline.
//
// Nothing used to budget a creation. The phase plan named no phase count, a
// phase's sections no section count, and the per-section topic prompt no topic
// count at all, so a course grew with the model's enthusiasm rather than the
// learner's request: a course on one calculus topic, with the goal "I want to
// understand it", came back as 8 phases, 89 sections and 811
// topics. The batched topic prompt did say "3 to 6", and the phases that went
// through it held 4 to 6; phases of 11 or 12 sections are wider than
// BATCH_MAX, fell to the per-section prompt, and wrote 9 to 14 each.
//
// So the phase plan now names a SIZE (the model judges the scope from the name,
// the description and its notes), the size fixes a range for each level, every
// prompt states its range, and the code trims what still comes back over it.
// The ranges keep a phase's sections at or under BATCH_MAX, so a phase's topics
// are written by the batched call, which also sees every sibling.

/**
 * Each size's range per level: [fewest asked for, most kept]. The smallest is
 * `small`, never "short": a short course is the one with no phases
 * (SHORT_TOPICS below), and the word means that one thing everywhere.
 */
export const COURSE_SIZES = Object.freeze({
    small: Object.freeze({ phases: [2, 4], sections: [2, 4], topics: [3, 5] }),
    standard: Object.freeze({ phases: [3, 6], sections: [3, 5], topics: [3, 5] }),
    full: Object.freeze({ phases: [5, 10], sections: [3, 6], topics: [3, 6] }),
    // Asked for only by a learner who picked Medium in the New course form; the
    // plan never chooses it. It fills the gap between a short course (one level,
    // SHORT_TOPICS) and the smallest course Long can be (a standard course,
    // 27 topics or more), and stays under that, so the form's three sizes climb.
    medium: Object.freeze({ phases: [2, 3], sections: [2, 2], topics: [3, 4] }),
});

/**
 * A short course's topics, fewest and most: one level, no phases
 * (shortCourses.js SHORT). Here, beside the phased sizes, so the New course
 * form states every size from one place; this module imports nothing. It ends
 * where Medium starts, so no number of topics falls between the form's sizes.
 */
export const SHORT_TOPICS = Object.freeze([3, topicRange('medium')[0]]);

/** The sizes the phase plan chooses between; `medium` is the learner's alone. */
export const PLAN_SIZES = Object.freeze(['small', 'standard', 'full']);

/** A plan that names no size, or one we do not know, is a standard course. */
export const DEFAULT_COURSE_SIZE = 'standard';

/**
 * The size a reply named, or the default. "short", the smallest size's old
 * name, is still read as `small`: a model that answers with it judged the
 * course small, and the default would make it larger than it judged.
 */
export function readCourseSize(value) {
    const key = String(value ?? '').trim().toLowerCase();
    if (key === 'short') return 'small';
    return PLAN_SIZES.includes(key) ? key : DEFAULT_COURSE_SIZE;
}

// ---- the size the learner picks (the New course form's Size row) ----------------

/**
 * What the form offers. `auto` leaves the shape and the size to the model, as
 * every course was made before the row existed; the rest are the learner's word.
 */
export const SIZE_CHOICES = Object.freeze(['auto', 'short', 'medium', 'full']);

/** The choice a request named, or `auto`. */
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
 */
export function sizeFromChoice(choice, planned) {
    if (choice === 'medium') return 'medium';
    if (choice === 'short') return 'small';
    if (choice === 'full') return planned === 'full' ? 'full' : 'standard';
    return planned;
}

/** Fewest and most topics a phased size can come to. */
export function topicRange(size) {
    const s = COURSE_SIZES[size];
    return [s.phases[0] * s.sections[0] * s.topics[0], s.phases[1] * s.sections[1] * s.topics[1]];
}

/**
 * The size of a course whose phases already exist (a continued creation): the
 * smallest size whose phase range holds them. The size itself is not stored;
 * the phase count it produced is, and it is the only part of the plan a run
 * that stopped early is sure to have written.
 */
export function sizeForPhaseCount(n) {
    for (const key of PLAN_SIZES) {
        if (n <= COURSE_SIZES[key].phases[1]) return key;
    }
    return 'full';
}

/** "2 to 4": a level's range as a prompt states it. */
export const rangeText = ([lo, hi]) => `${lo} to ${hi}`;

// Sentence punctuation a model adds or drops at the ends of a title. Only
// these, only at the ends: a sign inside or ending a title can be the whole
// difference ("C#" and "C", "Na+" and "Na", "e^x" and "e^-x").
const END_PUNCTUATION = /^[\s.,;:!?…'"«»“”„‘’()[\]]+|[\s.,;:!?…'"«»“”„‘’()[\]]+$/gu;

/**
 * A key for "the same title", for dropping a repeat: case, spacing, the
 * composed form of a character and sentence punctuation at the ends do not
 * count; every letter, mark, digit and symbol does, in any script (a mark is
 * the difference between two Devanagari or Thai words).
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
 */
function specific(key) {
    return (key.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) || []).length >= 3;
}

/**
 * `items` without a repeat, then at most `max` of them. A repeat is a title
 * met earlier in `items` (siblings), or a specific title already in `seen`
 * (the rest of the course). The kept titles are added to `seen`. A list
 * every item of which repeats is kept whole rather than emptied: an empty
 * level is a gap the run reports as a failure, and a repeated part is the
 * smaller harm.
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
