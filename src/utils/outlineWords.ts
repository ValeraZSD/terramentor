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
};

export type TopLevelWords = typeof PHASE_WORDS;

const TOPIC_WORDS: TopLevelWords = {
    heading: k('Topics'),
    add: k('Add topic'),
    create: k('Create topic'),
    name: k('Topic name'),
    remove: k('Delete topic'),
    created: k('Topic created'),
};

/** The board's words for this course's top rows. An empty course is not one level, so it is offered phases. */
export function topLevelWords(
    tree: TreeNode[],
    project?: Parameters<typeof isOneLevelCourse>[1],
): TopLevelWords {
    return isOneLevelCourse(tree, project) ? TOPIC_WORDS : PHASE_WORDS;
}
