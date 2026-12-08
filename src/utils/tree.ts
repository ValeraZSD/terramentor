import { Node, TreeNode } from '../types';

/**
 * A node's *structural* children — the ones that represent work.
 *
 * Notes are material attached to a topic, not sub-work: they're never
 * scheduled, never carry a status, and the feed teaches a node's note children
 * as that node's own lesson material. So a topic whose only children are notes
 * is still a leaf, and it is the topic — not its notes — that gets proven.
 *
 * Mirrors LEAF_NODE in server/today.js. Both sides must agree, or the UI hides
 * work the feed keeps serving.
 */
export function structuralChildren(node: TreeNode): TreeNode[] {
    return node.children.filter(c => !c.is_note);
}

/** Leaf = a real (non-note) node with no structural children. */
export function isLeafNode(node: TreeNode): boolean {
    return !node.is_note && structuralChildren(node).length === 0;
}

/**
 * A leaf that is a unit of WORK — something the learner can finish.
 *
 * A stage the Anki importer cut out of card order is a container for cards:
 * it is taught by nothing, proven by nothing and completed by nobody, so
 * counting one made a taught import's progress read 0 / 57 when it had 32 real
 * topics. Mirrors WORK_LEAF in server/today.js.
 */
export function isWorkLeaf(node: TreeNode): boolean {
    return isLeafNode(node) && node.role !== 'pagination';
}

/**
 * A course with no phases: every row at its top is a topic. A short course is
 * one, and so is any course whose topics all sit at the top. Its top rows are
 * topics, so nothing may draw them as phases (the sidebar's course badge and
 * tint, the dashboard's Phase progress). A course written in phases is not
 * one while it is written, nor after a run that stopped before its sections
 * (`creation_finished` 0): its phases start out empty. Mirrors `oneLevel` in
 * server/routes/studyDashboard.js.
 */
export function isOneLevelCourse(
    tree: TreeNode[],
    project?: { creation_finished?: number | null } | null,
): boolean {
    const tops = tree.filter(n => !n.is_note);
    if (tops.length === 0) return false;
    if (isWrittenInPhases(project)) return false;
    return tops.every(isLeafNode);
}

/**
 * A course whose run in phases has not finished: being written now, or
 * stopped before its sections. Its top rows are phases. `creation_finished`
 * is the one record of that run (0 from its start, 1 when it completes);
 * `ai_generating` only says a run of some kind is writing now. Mirrors
 * server/creationState.js.
 */
export function isWrittenInPhases(project: { creation_finished?: number | null } | null | undefined): boolean {
    return project?.creation_finished === 0;
}

/**
 * How much of one topic is done, 0–1. Mirrors `topicFraction` in
 * server/progress.js, and must keep mirroring it: a closed topic is 1, a topic
 * whose content is cards is the share of them met, anything else is 0.
 *
 * A topic is only *completed* when somebody says so — this is the other
 * question, the one a deck-shaped topic can actually answer.
 */
export function topicDone(node: Pick<Node, 'status' | 'cards' | 'seen'>): number {
    if (node.status === 'completed' || node.status === 'skipped') return 1;
    const cards = node.cards ?? 0;
    if (cards <= 0) return 0;
    return Math.min(1, (node.seen ?? 0) / cards);
}

/**
 * What a topic contributes to the percentage above it: its cards, or 1 when it
 * has none. Mirrors `topicWeight` in server/progress.js — a 2,004-card subdeck
 * is more of its deck than an 86-card one, and a written course, where every
 * topic weighs 1, is exactly the count it always was.
 */
export function topicWeight(node: Pick<Node, 'cards' | 'taught' | 'lesson_cards'>): number {
    // A TAUGHT topic is one unit of its course, whatever it carries: a language
    // course's listening topic with sixty clips is not sixty times the topic
    // beside it. Only a topic that is nothing but its cards weighs its cards.
    if (node.taught) return 1;
    // Cards a lesson wrote (server/lessonCards.js) add no weight: they arrive
    // with the lesson, and twelve of them must not make one topic twelve.
    return Math.max(1, (node.cards ?? 0) - (node.lesson_cards ?? 0));
}

/**
 * A topic's status as the learner reads it: what is stored, except that a
 * stored `not_started` is not true over the learner's own work. Nobody sets a
 * deck section's status, and it read "Not started" beside 86 of 86 cards met;
 * a topic at mastery 0.98 after seven answers read "Not started" and overdue.
 * So cards met, or answers of its own (`attempts` — a seeded prior has none),
 * make it in_progress. Never promoted to completed here: a topic is completed
 * only when somebody says so (`topicDone` is the other question).
 *
 * Mirrors LEAF_STATUS in server/today.js, which Today, search and the assistant
 * read; tools/topic-status-gates.mjs holds every surface to the same answer.
 */
export function leafStatus(node: Pick<Node, 'status' | 'seen' | 'attempts'>): Node['status'] {
    const status = node.status ?? 'not_started';
    if (status !== 'not_started') return status;
    return (node.seen ?? 0) > 0 || (node.attempts ?? 0) > 0 ? 'in_progress' : 'not_started';
}

/**
 * A late topic the learner already knows: open, its end date before today,
 * and `provable` — the mastery gate would pass it now, which only the server
 * can answer (`canProve`, server/readyToProve.js). Such a topic says "ready to
 * prove" with the mastery check beside it instead of "Overdue"; it stays
 * open and still counts as behind schedule everywhere that counts.
 *
 * Mirrors `isReadyToProve` in server/readyToProve.js; held to it by
 * tools/ready-to-prove-gates.mjs. Asked of topics only: a section has no check.
 */
export function isReadyToProve(
    node: { status?: string | null; scheduled_end?: string | null; provable?: boolean },
    today: string = todayStr(),
): boolean {
    if (node.status === 'completed' || node.status === 'skipped') return false;
    return !!node.scheduled_end && node.scheduled_end < today && !!node.provable;
}

const NEXT_STATUS = {
    not_started: 'in_progress',
    in_progress: 'completed',
    completed: 'not_started',
    skipped: 'not_started',
} as const;

/**
 * What a press on a topic's status icon stores: the step after what the row
 * SHOWS, and never a `not_started` the learner's own work would read straight
 * back as in progress — a completed topic with answers goes back to in progress.
 */
export function nextLeafStatus(node: Pick<Node, 'status' | 'seen' | 'attempts'>): Node['status'] {
    return leafStatus({ ...node, status: NEXT_STATUS[leafStatus(node)] });
}

/**
 * Derive the effective status of a node.
 * For leaf nodes, `leafStatus`.
 * For parent nodes, derives from children's progress:
 * - 100% → 'completed'
 * - >0%, or anything under it under way → 'in_progress'
 * - otherwise → 'not_started'
 */
export function getEffectiveStatus(node: TreeNode): 'not_started' | 'in_progress' | 'completed' | 'skipped' {
    if (node.is_note) return 'not_started';
    if (isLeafNode(node)) return leafStatus(node);

    const percentage = node.progress?.percentage ?? 0;
    if (percentage === 100) return 'completed';
    if (percentage > 0) return 'in_progress';
    // Nothing closed yet is not nothing begun: a section whose one topic has
    // seven answers on it is under way, as that topic is.
    return node.children.some(c => !c.is_note && (c.effectiveStatus ?? getEffectiveStatus(c)) !== 'not_started')
        ? 'in_progress' : 'not_started';
}

// CORE TREE BUILDING

/**
 * Convert a flat list of nodes (as stored in the DB) into a hierarchical
 * tree structure. Also computes depth, progress, and effective status
 * for every node in a single pass.
 *
 * Side effects: each TreeNode is mutated to add `children`, `depth`,
 * `progress`, and `effectiveStatus` fields.
 *
 * @timeComplexity O(n) where n is the number of nodes
 */
export function buildTree(nodes: Node[]): TreeNode[] {
    const map = new Map<number, TreeNode>();
    const roots: TreeNode[] = [];

    nodes.forEach(n => {
        map.set(n.id, { ...n, children: [], depth: 0 });
    });

    nodes.forEach(n => {
        const node = map.get(n.id)!;
        if (n.parent_id === null) {
            roots.push(node);
        } else {
            const parent = map.get(n.parent_id);
            if (parent) {
                parent.children.push(node);
            }
        }
    });

    const setDepthAndSort = (items: TreeNode[], depth: number) => {
        items.sort((a, b) => a.position - b.position);
        items.forEach(item => {
            item.depth = depth;
            setDepthAndSort(item.children, depth + 1);
        });
    };
    setDepthAndSort(roots, 0);

    type Rollup = { total: number; completed: number; done: number; weight: number; cards: number; seen: number };
    const calcProgress = (node: TreeNode): Rollup => {
        if (node.is_note) {
            node.progress = { total: 0, completed: 0, percentage: 0, cards: 0, seen: 0 };
            node.children.forEach(calcProgress);
            return { total: 0, completed: 0, done: 0, weight: 0, cards: 0, seen: 0 };
        }
        const ownCards = node.cards ?? 0;
        const ownSeen = Math.min(ownCards, node.seen ?? 0);

        if (isLeafNode(node)) {
            // Any children here are notes — material, not sub-work. Still walk
            // them so every node in the tree ends up with a progress object.
            node.children.forEach(calcProgress);
            // A slice of card order contributes nothing to a WEIGHTED rollup,
            // the same way a note does: its cards are rationed by the queue, and
            // it is not a thing that gets finished (isWorkLeaf). Its own
            // percentage is still its cards met, and its cards still count
            // toward a subtree that has nothing else (see below).
            if (node.role === 'pagination') {
                const pct = ownCards > 0 ? Math.round((ownSeen / ownCards) * 100) : 0;
                node.progress = { total: 0, completed: 0, percentage: pct, cards: ownCards, seen: ownSeen };
                return { total: 0, completed: 0, done: 0, weight: 0, cards: ownCards, seen: ownSeen };
            }
            // Skipped counts as closed for rollup, so parents/pace can advance;
            // the distinct icon (not the percentage) carries the honesty signal.
            const completed = (node.status === 'completed' || node.status === 'skipped') ? 1 : 0;
            // …and how much of it is DONE, which is not the same question once
            // a topic's content is cards: mirrors `topicFraction` in
            // server/progress.js, the one rule the card, the dashboard, the
            // phase bars and pace all read.
            const done = topicDone(node);
            const weight = topicWeight(node);
            node.progress = { total: 1, completed, percentage: Math.round(done * 100), cards: ownCards, seen: ownSeen };
            return { total: 1, completed, done: done * weight, weight, cards: ownCards, seen: ownSeen };
        }

        let total = 0;
        let completed = 0;
        let done = 0;
        let weight = 0;
        let cards = ownCards;
        let seen = ownSeen;
        for (const child of node.children) {
            const childProgress = calcProgress(child);
            total += childProgress.total;
            completed += childProgress.completed;
            done += childProgress.done;
            weight += childProgress.weight;
            cards += childProgress.cards;
            seen += childProgress.seen;
        }

        // No topics under it, only slices of card order: its share is the cards
        // met, as `cardsOnlyProgress` (server/progress.js) says of a whole
        // project like that — or the root of a 1,501-card deck reads 0%.
        const percentage = weight > 0
            ? Math.round((done / weight) * 100)
            : cards > 0 ? Math.round((seen / cards) * 100) : 0;
        node.progress = { total, completed, percentage, cards, seen };
        return { total, completed, done, weight, cards, seen };
    };

    // Children first: a section reads its children's statuses.
    const setEffectiveStatus = (node: TreeNode) => {
        node.children.forEach(setEffectiveStatus);
        node.effectiveStatus = getEffectiveStatus(node);
    };

    roots.forEach(root => {
        calcProgress(root);
        setEffectiveStatus(root);
    });
    return roots;
}

/**
 * Flatten a tree into a depth-first array (preserves order).
 * Each entry includes its depth relative to the root.
 */
export function flattenTree(tree: TreeNode[]): TreeNode[] {
    const result: TreeNode[] = [];
    const walk = (nodes: TreeNode[], depth: number) => {
        nodes.forEach(node => {
            result.push({ ...node, depth });
            walk(node.children, depth + 1);
        });
    };
    walk(tree, 0);
    return result;
}

/**
 * Find a node by id anywhere in the tree.
 * @timeComplexity O(n) worst case
 */
export function findNode(tree: TreeNode[], id: number): TreeNode | null {
    for (const node of tree) {
        if (node.id === id) return node;
        const found = findNode(node.children, id);
        if (found) return found;
    }
    return null;
}

/**
 * Check whether a node has any children.
 */
export function hasChildren(tree: TreeNode[], id: number): boolean {
    const node = findNode(tree, id);
    return node ? node.children.length > 0 : false;
}

/**
 * Get the ancestor chain of a node, from the root down to the node itself.
 * Returns empty array if the node is not found.
 */
export function getNodePath(tree: TreeNode[], id: number): TreeNode[] {
    const path: TreeNode[] = [];
    const findPath = (nodes: TreeNode[], targetId: number): boolean => {
        for (const node of nodes) {
            if (node.id === targetId) {
                path.push(node);
                return true;
            }
            if (findPath(node.children, targetId)) {
                path.unshift(node);
                return true;
            }
        }
        return false;
    };
    findPath(tree, id);
    return path;
}

/**
 * Get all nodes that should be visible in the sidebar,
 * honoring the `expanded` map (collapsed parents hide their children).
 */
export function getVisibleNodes(tree: TreeNode[], expanded: Record<number, boolean>): TreeNode[] {
    const result: TreeNode[] = [];
    const walk = (nodes: TreeNode[]) => {
        nodes.forEach(node => {
            result.push(node);
            if (expanded[node.id] !== false && node.children.length > 0) {
                walk(node.children);
            }
        });
    };
    walk(tree);
    return result;
}

/**
 * Collect every leaf node (non-note with no structural children) from a tree.
 *
 * STRUCTURAL: a slice of an imported deck's card order is a leaf here, because
 * the tree and the sidebar are about shape. Anything that counts,
 * plans or schedules WORK wants `getWorkLeaves` instead.
 */
export function getLeafNodes(tree: TreeNode[]): TreeNode[] {
    const leaves: TreeNode[] = [];
    const walk = (nodes: TreeNode[]) => {
        for (const node of nodes) {
            if (node.is_note) continue;
            if (isLeafNode(node)) {
                leaves.push(node);
            } else {
                walk(node.children);
            }
        }
    };
    walk(tree);
    return leaves;
}

/**
 * Collect every leaf that is a unit of WORK — the set the server dates.
 *
 * `server/scheduling.js` gives a date only to a leaf that is not pagination
 * (`isWork`, the fourth copy of this rule), so anything that tells a learner how
 * much there is to schedule must count the same nodes. Counting the structural
 * set instead is a promise the scheduler does not keep: on an imported deck the
 * schedule dialog priced 57 topics, the server dated 32, and every deadline it
 * recommended was too long. Mirrors `workLeaves` in server/today.js.
 */
export function getWorkLeaves(tree: TreeNode[]): TreeNode[] {
    return getLeafNodes(tree).filter(isWorkLeaf);
}

// DATE UTILITIES

export function parseDate(dateStr: string): Date {
    if (!dateStr) return new Date();
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d));
}

export function formatDate(date: Date): string {
    const y = date.getUTCFullYear();
    const m = String(date.getUTCMonth() + 1).padStart(2, '0');
    const d = String(date.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

/**
 * The learner's own date, on this device's wall calendar: the day the server
 * reads from the `X-Time-Zone` every request carries (src/api.ts,
 * server/studyDay.js). A stored date stays a UTC-midnight date (`parseDate`,
 * `formatDate`, `addDays`); only TODAY is local, so "due today" turns over at
 * the learner's midnight rather than at 19:00 in New York.
 */
export function todayStr(now: Date = new Date()): string {
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${now.getFullYear()}-${m}-${d}`;
}

export function addDays(dateStr: string, days: number): string {
    const d = parseDate(dateStr);
    d.setUTCDate(d.getUTCDate() + days);
    return formatDate(d);
}
