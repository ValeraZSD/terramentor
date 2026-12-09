import type { TreeNode } from '../types';
import { isLeafNode, isWrittenInPhases, leafStatus } from './tree';

type CourseFlags = Parameters<typeof isWrittenInPhases>[0];

/**
 * How the Outline draws a course's top level, read from the tree as it is:
 * - `topics`: no phases, every top row is a topic, drawn as one list (an empty
 *   course too, so its list's last row adds the first topic);
 * - `phases`: every top row holds rows, drawn as phase cards;
 * - `mixed`: both, in position order: runs of topic rows and runs of cards.
 * A course the model writes in phases (`isWrittenInPhases`) is `phases` while
 * its phases are still empty, as the sidebar and the dashboard read it.
 */
export type OutlineShape = 'topics' | 'phases' | 'mixed';

export function outlineShape(tree: TreeNode[], project?: CourseFlags): OutlineShape {
    if (isWrittenInPhases(project)) return 'phases';
    const tops = tree.filter(n => !n.is_note);
    const loose = tops.filter(isLeafNode).length;
    if (loose === tops.length) return 'topics';
    return loose === 0 ? 'phases' : 'mixed';
}

/** A top row drawn as a row of the list: a topic, or a note with nothing under it. Never on a board of phases. */
export function drawnAsRow(node: TreeNode, shape: OutlineShape): boolean {
    if (shape === 'phases') return false;
    return node.is_note ? node.children.length === 0 : isLeafNode(node);
}

export interface OutlineRun {
    kind: 'rows' | 'cards';
    nodes: TreeNode[];
}

/** The top rows in position order, cut into runs of list rows and runs of cards. */
export function outlineRuns(tree: TreeNode[], shape: OutlineShape): OutlineRun[] {
    const runs: OutlineRun[] = [];
    for (const node of tree) {
        const kind = drawnAsRow(node, shape) ? 'rows' : 'cards';
        const last = runs[runs.length - 1];
        if (last?.kind === kind) last.nodes.push(node);
        else runs.push({ kind, nodes: [node] });
    }
    return runs;
}

/**
 * The topic the list's one primary Study button goes on: the first under way,
 * else the first not begun; none when every topic is closed. Read across every
 * run, so a mixed board has one primary too.
 */
export function nextTopicId(rows: TreeNode[]): number | null {
    const topics = rows.filter(n => !n.is_note);
    const next = topics.find(n => leafStatus(n) === 'in_progress') ?? topics.find(n => leafStatus(n) === 'not_started');
    return next?.id ?? null;
}
