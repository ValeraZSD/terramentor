// The live tree an AI project creation draws while it writes, and the pure
// helpers that fold the run's frames into it. Several runs may be live at
// once; each run holds its own tree.
// INCREMENTAL LIVE NODE TREE
export interface LiveNode {
    key: string;
    title: string;
    description: string;
    depth: number;
    status: 'pending' | 'generating' | 'created' | 'cancelled' | 'error';
    resourceCount: number;
    children: LiveNode[];
}

export function addCategories(
    tree: LiveNode[],
    categories: Array<{ index?: number; title: string; description?: string }>
): LiveNode[] {
    return [
        ...tree,
        ...categories.map((c, i) => ({
            key: `cat-${c.index ?? i}`,
            title: c.title,
            description: c.description || '',
            depth: 0,
            status: 'pending' as const,
            resourceCount: 0,
            children: [],
        })),
    ];
}

export function addElements(
    tree: LiveNode[],
    categoryIndex: number,
    elements: Array<{ index?: number; title: string; description?: string }>
): LiveNode[] {
    return tree.map((node, i) => {
        if (i !== categoryIndex) return node;
        return {
            ...node,
            status: 'generating' as const,
            children: [
                ...node.children,
                ...elements.map((e, ei) => ({
                    key: `${node.key}-el-${e.index ?? ei}`,
                    title: e.title,
                    description: e.description || '',
                    depth: 1,
                    status: 'pending' as const,
                    resourceCount: 0,
                    children: [],
                })),
            ],
        };
    });
}

export function addSubElements(
    tree: LiveNode[],
    categoryIndex: number,
    elementIndex: number,
    subElements: Array<{ index?: number; title: string; description?: string }>
): LiveNode[] {
    return tree.map((catNode, ci) => {
        if (ci !== categoryIndex) return catNode;
        return {
            ...catNode,
            children: catNode.children.map((elNode, ei) => {
                if (ei !== elementIndex) return elNode;
                return {
                    ...elNode,
                    status: 'generating' as const,
                    children: [
                        ...elNode.children,
                        ...subElements.map((se, sei) => ({
                            key: `${elNode.key}-se-${se.index ?? sei}`,
                            title: se.title,
                            description: se.description || '',
                            depth: 2,
                            status: 'pending' as const,
                            resourceCount: 0,
                            children: [],
                        })),
                    ],
                };
            }),
        };
    });
}

export function allCreated(nodes: LiveNode[]): boolean {
    return nodes.length > 0 && nodes.every(n => n.status === 'created');
}

/**
 * A detail is done once its resource pass has run — whether or not the search
 * found anything, because the node itself was written to the database before
 * that search started. Parents roll up from it: a topic is created once every
 * one of its details is, a phase once every one of its topics is.
 *
 * Addressed by index, not by title: the server sends the coordinates it
 * generated from, and two topics in different phases are free to share a name.
 */
export function markSubElementDone(
    tree: LiveNode[],
    categoryIndex: number,
    elementIndex: number,
    subElementIndex: number,
    resourceCount: number
): LiveNode[] {
    return tree.map((catNode, ci) => {
        if (ci !== categoryIndex) return catNode;
        const elements = catNode.children.map((elNode, ei) => {
            if (ei !== elementIndex) return elNode;
            const subElements = elNode.children.map((seNode, sei) => {
                if (sei !== subElementIndex) return seNode;
                return {
                    ...seNode,
                    status: 'created' as const,
                    resourceCount: seNode.resourceCount + resourceCount,
                };
            });
            return {
                ...elNode,
                status: allCreated(subElements) ? ('created' as const) : elNode.status,
                resourceCount: elNode.resourceCount + resourceCount,
                children: subElements,
            };
        });
        return {
            ...catNode,
            status: allCreated(elements) ? ('created' as const) : catNode.status,
            resourceCount: catNode.resourceCount + resourceCount,
            children: elements,
        };
    });
}

/**
 * The server only emits `complete` once every node is in the database, so
 * anything still reading as pending or generating at that point is an event the
 * client failed to match, never unfinished work — settle the tree so the final
 * counters state what was actually created. Cancelled/errored nodes keep their
 * status; those are outcomes, not gaps.
 */
export function markAllCreated(tree: LiveNode[]): LiveNode[] {
    return tree.map(node => ({
        ...node,
        status:
            node.status === 'cancelled' || node.status === 'error'
                ? node.status
                : ('created' as const),
        children: markAllCreated(node.children),
    }));
}

export function markCategoryGenerating(tree: LiveNode[], categoryIndex: number): LiveNode[] {
    return tree.map((node, i) => {
        if (i !== categoryIndex) return node;
        return { ...node, status: 'generating' as const };
    });
}

export function markElementGenerating(
    tree: LiveNode[],
    categoryIndex: number,
    elementIndex: number
): LiveNode[] {
    return tree.map((catNode, ci) => {
        if (ci !== categoryIndex) return catNode;
        return {
            ...catNode,
            children: catNode.children.map((elNode, ei) => {
                if (ei !== elementIndex) return elNode;
                return { ...elNode, status: 'generating' as const };
            }),
        };
    });
}

/**
 * Links are looked for one topic at a time: that topic is the one in hand. A
 * continued run also looks for the links of a topic written before it: the topic
 * stays written, and its section and phase say where the run is.
 */
export function markSubElementGenerating(tree: LiveNode[], categoryIndex: number, elementIndex: number, subElementIndex: number): LiveNode[] {
    const at = (nodes: LiveNode[], [i, ...rest]: number[]): LiveNode[] => nodes.map((n, ni) => ni !== i || (!rest.length && n.status === 'created') ? n
        : { ...n, status: 'generating' as const, children: rest.length ? at(n.children, rest) : n.children });
    return at(tree, [categoryIndex, elementIndex, subElementIndex]);
}

/**
 * A run that was stopped: whatever was being written when it stopped reads as
 * stopped. Topics it never started stay pending, so only the one it stopped on
 * carries the warning, not every row after it.
 */
export function markStoppedAsCancelled(tree: LiveNode[]): LiveNode[] {
    return tree.map(node => ({
        ...node,
        status: node.status === 'generating' ? ('cancelled' as const) : node.status,
        children: markStoppedAsCancelled(node.children),
    }));
}

/**
 * A run that failed: whatever was being written when it stopped is where it
 * failed, so it stops spinning and reads as failed. A phase whose sections never
 * parsed is one such node. Written and unstarted nodes keep their status.
 */
export function markStoppedAsFailed(tree: LiveNode[]): LiveNode[] {
    return tree.map(node => ({
        ...node,
        status: node.status === 'generating' ? ('error' as const) : node.status,
        children: markStoppedAsFailed(node.children),
    }));
}

export function countNodes(tree: LiveNode[]): { created: number; total: number } {
    let created = 0, total = 0;
    const walk = (nodes: LiveNode[]) => {
        for (const n of nodes) {
            total++;
            if (n.status === 'created') created++;
            walk(n.children);
        }
    };
    walk(tree);
    return { created, total };
}

/** Topics written, as the outline ticks them. */
export const topicsWritten = (tree: LiveNode[]): number =>
    tree.reduce((n, node) => n + (node.depth === 2 ? Number(node.status === 'created') : topicsWritten(node.children)), 0);

/** The deepest node being written: the topic, not the phase that holds it. */
export function activeLeaf(nodes: LiveNode[]): LiveNode | null {
    for (const node of nodes) {
        if (node.status !== 'generating') {
            const inner = activeLeaf(node.children);
            if (inner) return inner;
            continue;
        }
        return activeLeaf(node.children) ?? node;
    }
    return null;
}

/**
 * The deepest node a stopped run stopped on: the topic, not the phase that
 * holds it. `settle` turns the node that was being written into `error` or
 * `cancelled`, so `activeLeaf` no longer finds it; the screen opens there.
 */
export function stoppedLeaf(nodes: LiveNode[]): LiveNode | null {
    for (const node of nodes) {
        if (node.status !== 'error' && node.status !== 'cancelled') {
            const inner = stoppedLeaf(node.children);
            if (inner) return inner;
            continue;
        }
        return stoppedLeaf(node.children) ?? node;
    }
    return null;
}

/**
 * The topic the run screen opens its outline on: the one being written while
 * the run is live, the one it stopped on once it is over.
 */
export function openingLeaf(nodes: LiveNode[], live: boolean): LiveNode | null {
    return activeLeaf(nodes) ?? (live ? null : stoppedLeaf(nodes));
}

/** Is `key` this node or one under it? */
export function containsKey(node: LiveNode, key: string): boolean {
    return node.key === key || node.children.some(c => containsKey(c, key));
}

export function isCategoryComplete(cat: LiveNode): boolean {
    if (cat.status !== 'created') return false;
    return cat.children.every(c => c.status === 'created');
}

export function isCategoryActive(cat: LiveNode): boolean {
    if (cat.status === 'generating') return true;
    return cat.children.some(c => c.status === 'generating' || isCategoryActive(c));
}

/**
 * Rebuild the live tree from the database for a reattach: a page reload mid-run
 * has no SSE frames to replay, so the tree is rebuilt from the nodes that
 * really exist, then the current activity front is painted on top from the
 * creation-status snapshot. Positions ARE the coordinates the stream used (the
 * pipeline inserts nodes at their loop index), so `currentCategoryIndex` etc.
 * map straight onto positions.
 *
 * Rules, mirroring what the live stream would have shown at this moment:
 *  - a category before the front is fully created;
 *  - the front category is generating; its topics before the front topic are
 *    created, the front topic is generating;
 *  - inside the front topic, details before the front detail are created
 *    (their resource pass ran), the front detail is generating (it is in its
 *    resource pass), details after it are written but pending;
 *  - after the front, what has topics is created: the build goes in order, so
 *    an earlier attempt wrote them. What has none is pending;
 *  - with no activity front (shell/phases stages) everything that exists is
 *    pending.
 *
 * The front is the category index alone, never the phase name: a model that
 * reasons sends `thinking` frames between two topics, and the snapshot then
 * names that as its phase while the front stands where it was.
 */
export function buildLiveTreeFromDB(
    rows: Array<{ id: number; parent_id: number | null; title: string; description?: string; is_note?: number }>,
    status: {
        currentCategoryIndex?: number | null;
        currentElementIndex?: number | null;
        currentSubElementIndex?: number | null;
        resourceCounts?: Record<string, number>;
    }
): LiveNode[] {
    const tops = rows.filter(r => (r.parent_id === null || r.parent_id === 0) && !r.is_note);
    // Grouped once, in the rows' order: a filter per parent read every row
    // for every row, at every step of a long course's creation.
    const kids = new Map<number, typeof rows>();
    for (const r of rows) {
        if (r.parent_id == null || r.is_note) continue;
        const list = kids.get(r.parent_id);
        if (list) list.push(r); else kids.set(r.parent_id, [r]);
    }
    const kidsOf = (parentId: number) => kids.get(parentId) ?? [];

    const catIdx = status.currentCategoryIndex ?? null;
    const inBuild = catIdx !== null;
    const elIdx = inBuild ? (status.currentElementIndex ?? null) : null;
    const seIdx = inBuild ? (status.currentSubElementIndex ?? null) : null;
    const counts = status.resourceCounts || {};

    const toNode = (
        row: { id: number; title: string; description?: string },
        depth: number,
        ci: number | null,
        ei: number | null,
        sei: number | null
    ): LiveNode => {
        const against = (at: number, front: number | null): LiveNode['status'] =>
            front === null || at > front ? 'pending' : at < front ? 'created' : 'generating';
        let nodeStatus: LiveNode['status'] = 'pending';
        if (inBuild && ci !== null) {
            if (depth === 0) nodeStatus = against(ci, catIdx);
            else if (depth === 1) nodeStatus = ci === catIdx ? against(ei!, elIdx) : against(ci, catIdx);
            else nodeStatus = ci === catIdx && ei === elIdx ? against(sei!, seIdx) : 'created';
        }
        return {
            key: depth === 0 ? `cat-${ci}` : depth === 1 ? `cat-${ci}-el-${ei}` : `cat-${ci}-el-${ei}-se-${sei}`,
            title: row.title,
            description: row.description || '',
            depth,
            status: nodeStatus,
            resourceCount: counts[row.id] || 0,
            children: [],
        };
    };

    // Walk the rows in pipeline coordinates: category index, then topic index
    // within it, then detail index within that.
    const tree: LiveNode[] = [];
    tops.forEach((cat, ci) => {
        const catNode = toNode(cat, 0, ci, null, null);
        kidsOf(cat.id).forEach((el, ei) => {
            const elNode = toNode(el, 1, ci, ei, null);
            kidsOf(el.id).forEach((se, sei) => {
                elNode.children.push(toNode(se, 2, ci, ei, sei));
            });
            if (inBuild && elNode.status === 'pending' && allCreated(elNode.children)) elNode.status = 'created';
            catNode.children.push(elNode);
        });
        if (inBuild && catNode.status === 'pending' && allCreated(catNode.children)) catNode.status = 'created';
        tree.push(catNode);
    });
    return tree;
}

/**
 * The outline a continued creation starts from: what the database holds, with
 * the gaps the continuation will fill left pending — a phase with no sections,
 * a section with no topics, and every node above one. A leaf is written, so it
 * is created; a link pass still owed to it arrives as `resources_saved` and
 * changes nothing but its count. The frames that follow address the same
 * positions, so new sections and topics land where they belong.
 */
export function resumeTreeFromDB(rows: Parameters<typeof buildLiveTreeFromDB>[0], resourceCounts?: Record<string, number>): LiveNode[] {
    const settle = (node: LiveNode): LiveNode => {
        const children = node.children.map(settle);
        const done = node.depth === 2 || allCreated(children);
        return { ...node, children, status: done ? 'created' : 'pending' };
    };
    return buildLiveTreeFromDB(rows, { resourceCounts }).map(settle);
}

/**
 * The outline of a run that ended while this page was away, or only polled it:
 * what is in the database is written, and the place the run had reached is where
 * it stopped. A topic that is there stays written, also when the run stopped while
 * it looked for its links: then its section and its phase carry the mark. The
 * snapshot of such a run names no phase of the build any more, only the front it
 * ended on.
 */
export function stoppedTreeFromDB(
    rows: Parameters<typeof buildLiveTreeFromDB>[0],
    status: Parameters<typeof buildLiveTreeFromDB>[1],
    as: 'cancelled' | 'error',
): LiveNode[] {
    const join = (kept: LiveNode, front: LiveNode): LiveNode => ({
        ...kept,
        status: front.status === 'generating' && (kept.status !== 'created' || kept.children.length > 0) ? as : kept.status,
        children: kept.children.map((c, i) => join(c, front.children[i])),
    });
    const front = buildLiveTreeFromDB(rows, status);
    return resumeTreeFromDB(rows, status.resourceCounts).map((n, i) => join(n, front[i]));
}
