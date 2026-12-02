import { k } from '../i18n';
import type { TreeNode } from '../types';
import { isOneLevelCourse } from './tree';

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
    remove: k('Delete topic'),
    created: k('Topic created'),
    empty: k('No topics yet'),
    emptyHint: k('Add your first topic to get started'),
    start: k('Add your first topic in the Outline to start this course.'),
};

type CourseShape = Parameters<typeof isOneLevelCourse>[1];

/**
 * The board's words for this course's top rows. A course with no rows at its
 * top yet is named by how it is written: a short course (`made_from`) as one
 * level of topics (server/shortCourses.js), any other in phases.
 */
export function topLevelWords(tree: TreeNode[], project?: CourseShape): TopLevelWords {
    if (!tree.some(n => !n.is_note)) return project?.made_from != null ? TOPIC_WORDS : PHASE_WORDS;
    return isOneLevelCourse(tree, project) ? TOPIC_WORDS : PHASE_WORDS;
}

/**
 * The toast for a new row, read from the course as it was before the row went
 * in: a row at the top is named as the board's Add button named it, though the
 * first row of an empty course makes it one level on its own.
 */
export function createdToast(tree: TreeNode[], project: CourseShape, parentId: number | null | undefined): string {
    return parentId == null ? topLevelWords(tree, project).created : k('Item created');
}
