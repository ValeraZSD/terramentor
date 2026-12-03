import { k } from '../i18n';
import type { TreeNode } from '../types';
import { isOneLevelCourse, isWrittenInPhases } from './tree';

/**
 * What the Outline board calls the rows at the top of a course: its phases,
 * the name course creation, the plan and the dashboard give them, or its
 * topics in a course with no phases (`isOneLevelCourse`, the rule the sidebar
 * and the dashboard follow). Each entry is a key; the render site does `t()`.
 */
const PHASE_WORDS = {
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

/**
 * The toast for a new row, read from the course as it was before the row went
 * in: a row at the top is named as the board's Add button named it.
 */
export function createdToast(tree: TreeNode[], project: CourseShape, parentId: number | null | undefined): string {
    return parentId == null ? topLevelWords(tree, project).created : k('Item created');
}
