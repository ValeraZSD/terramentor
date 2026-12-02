import { k } from '../i18n';
import type { TreeNode } from '../types';
import { isOneLevelCourse, isWrittenInPhases } from './tree';

/**
 * What the Outline board calls the rows at the top of a course: its phases,
 * the name course creation, the plan and the dashboard give them, or its
 * topics in a course with no phases (`isOneLevelCourse`, the rule the sidebar
 * and the dashboard follow). Each entry is a key; the render site does `t()`.
 * The board's Add button always adds a phase: a topic is added by the list's
 * own last row.
 */
export const PHASE_WORDS = {
    heading: k('Phases'),
    add: k('Add phase'),
    create: k('Create phase'),
    name: k('Phase name'),
    example: k('e.g., The basics'),
    remove: k('Delete phase'),
    created: k('Phase created'),
    empty: k('No phases yet'),
    emptyHint: k('Add your first phase to get started'),
    start: k('Add your first phase in the Outline to start this course.'),
};

export type TopLevelWords = typeof PHASE_WORDS;

const TOPIC_WORDS: TopLevelWords = {
    heading: k('Topics'),
    add: k('Add topic'),
    create: k('Create topic'),
    name: k('Topic name'),
    example: k('e.g., Fractions'),
    remove: k('Delete topic'),
    created: k('Topic created'),
    empty: k('No topics yet'),
    emptyHint: k('Add your first topic to get started'),
    start: k('Add your first topic in the Outline to start this course.'),
};

type CourseShape = Parameters<typeof isOneLevelCourse>[1];

/** The board adds phases: each one is made with its first topic, so none starts empty. */
export function addsPhases(words: TopLevelWords): boolean {
    return words === PHASE_WORDS;
}

/**
 * The board's words for this course's top rows. A course with no rows at its
 * top yet is named by what its first row will be: a phase while the model
 * writes a full course (`isWrittenInPhases`), otherwise a topic, since a row
 * added by hand to an empty course is a topic until something goes inside it.
 * So the board does not rename the row its own Add button just made.
 */
export function topLevelWords(tree: TreeNode[], project?: CourseShape): TopLevelWords {
    if (!tree.some(n => !n.is_note)) return isWrittenInPhases(project) ? PHASE_WORDS : TOPIC_WORDS;
    return isOneLevelCourse(tree, project) ? TOPIC_WORDS : PHASE_WORDS;
}

/** The heading over a board holding phases and topics at its top, side by side. */
export const MIXED_HEADING = k('Phases and topics');

/**
 * The toast for a new row: a phase is made with its first topic, so a row
 * that comes with one is a phase; any other row added is a topic, whichever
 * door added it (the list's last row, a phase card, a section's menu).
 */
export function createdToast(nodeData: { first_topic?: string | null }): string {
    return nodeData.first_topic != null ? PHASE_WORDS.created : TOPIC_WORDS.created;
}
