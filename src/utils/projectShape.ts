/**
 * What a project is counted IN — the Projects grid card's rule, written once.
 *
 * A project nothing teaches (its teaching switch is off, or it has no topics at
 * all) and that holds cards is measured in CARDS MET: nobody will ever tick its
 * stages or sections off, so a count of closed topics would describe a
 * 1,500-card import as "0 / 1" and 0%. Every screen that asks "is this a deck"
 * asks this instead — the card's count line and ring, the schedule card, the
 * workspace's tabs, a section's count on the tree, and which surface Study opens.
 *
 * Kept in one place so no copy can drift and count one project two ways on two
 * screens. The server's mirror is
 * `countsInCards` in server/progress.js, and tools/deck-gates.mjs holds the two
 * to one table.
 */
export function countsInCards({ teaches, topics, cards }: {
    teaches?: boolean | null;
    topics?: number | null;
    cards?: number | null;
}): boolean {
    return (teaches === false || !((topics ?? 0) > 0)) && (cards ?? 0) > 0;
}

/**
 * The cards `countsInCards` is asked about. A deck whose word list has no card
 * yet is a deck already: judged by its zero cards, it opened as a course that
 * offers to set a finish date, and the page that says what it waits for was
 * out of reach.
 */
export function cardsOrWaiting(project: { card_count?: number; list_waiting?: number }): number {
    return project.card_count || (project.list_waiting ? 1 : 0);
}

/**
 * Whether a project's whole tree is ONE row: a single node with nothing under
 * it, no sections and no notes. A deck made from one word list or one small
 * Anki deck is that shape, and its tree column would list only the deck's own
 * name, which the deck page already shows as its one section.
 *
 * The store clears the tree while a project opens, so until it arrives the
 * project's leaf count stands in for it (`node_count`, leaves only): a
 * one-part deck then never draws the column for a frame and takes it away.
 * One leaf can still sit under a container or beside a note; the loaded tree
 * decides that.
 */
export function treeIsOneRow(
    tree: readonly { children: readonly unknown[] }[],
    leafCount?: number | null,
): boolean {
    if (tree.length === 0) return leafCount === 1;
    return tree.length === 1 && tree[0].children.length === 0;
}
