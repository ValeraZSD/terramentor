/**
 * Turns a flat pile of cards into topics the engine can teach.
 *
 * Imported as ONE node, a deck gets none of the per-node engine (feed focus
 * nodes, mastery, checkpoints, progress).
 *
 * Order is the structure a flat deck carries. A deck is written to be studied
 * front to back, so its order is a difficulty gradient, while its topical
 * structure is usually flat. Grouping by meaning is the wrong instinct: 'the
 * first fifty cards' of a frequency deck is a unit, 'fifty similar words' is not.
 *
 * Structure sources, in the order they are trusted:
 *   1. Subdecks (`A::B::C`): explicit, untouched here.
 *   2. Tags, when a deck uses them consistently (`level-2`, `chapter-3`).
 *   3. The deck's own order: `cards.due` on a new card is its position in the
 *      new-card queue; note id is the fallback for a studied deck.
 *
 * Nothing here calls a model or reads the database; it is arithmetic over a list,
 * which is what lets `tools/deck-gates.mjs` assert it.
 */

/**
 * A group smaller than this stays whole: splitting it invents ceremony, not
 * structure.
 */
export const MIN_SPLIT = 60;

/**
 * Candidate stage sizes, smallest first. Round numbers on purpose — "Stage 3,
 * cards 101–150" is a sentence a learner can hold, "cards 97–144" is not.
 */
export const STAGE_SIZES = [25, 50, 100, 200, 500];

/**
 * The band a deck's stage COUNT should land in: too few and a stage is no unit
 * of progress, too many and the tree is a wall to scroll past.
 */
export const TARGET_STAGES = { min: 12, max: 40 };

/**
 * How many cards a stage should hold: the smallest round size whose count is at
 * or under `max`. If even the largest overshoots, it is used and the deck has
 * many stages (capping the count would make huge stages). Returns null below
 * MIN_SPLIT.
 */
export function chooseStageSize(total) {
    if (total < MIN_SPLIT) return null;
    for (const size of STAGE_SIZES) {
        const count = Math.ceil(total / size);
        if (count <= TARGET_STAGES.max) {
            return size;
        }
    }
    return STAGE_SIZES[STAGE_SIZES.length - 1];
}

/**
 * Sort key for one imported card within its deck.
 *
 * `order` is Anki's new-card position. A studied card has none (Anki reuses
 * `due` as a date), so it falls back to note id, which is creation order.
 *
 * Studied cards sort BEFORE unstudied ones: they belong to the part of the deck
 * already reached.
 */
export function compareCards(a, b) {
    const ao = Number.isFinite(a?.order) ? a.order : null;
    const bo = Number.isFinite(b?.order) ? b.order : null;
    if (ao !== null && bo !== null && ao !== bo) return ao - bo;
    if (ao !== null && bo === null) return 1;
    if (ao === null && bo !== null) return -1;
    const an = Number(a?.noteId ?? 0), bn = Number(b?.noteId ?? 0);
    if (an !== bn) return an < bn ? -1 : 1;
    return 0;
}

/** Tags that carry no structure: Anki's own markers and note-type noise. */
const NOISE_TAGS = new Set(['marked', 'leech', 'duplicate', 'anki']);

/**
 * Does this group of cards carry a usable tag structure?
 *
 * A tag scheme is only worth preferring over the deck's order when it actually
 * partitions the deck: it has to cover most of the cards, name a handful of
 * groups rather than one per card, and not be a single tag every card shares
 * (which is a label, not a structure).
 */
export function tagStructure(cards, { minCoverage = 0.8, maxGroups = 60 } = {}) {
    const counts = new Map();
    let covered = 0;
    for (const c of cards) {
        const tags = (c.tags ?? []).filter(t => t && !NOISE_TAGS.has(t.toLowerCase()));
        if (!tags.length) continue;
        covered++;
        // One card, one group: the FIRST tag decides, so a card carrying three
        // tags cannot be taught three times. Sorted so the choice does not
        // depend on the order Anki happened to write them in.
        const key = [...tags].sort()[0];
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    if (!cards.length) return null;
    if (covered / cards.length < minCoverage) return null;
    if (counts.size < 2 || counts.size > maxGroups) return null;
    return [...counts.keys()].sort();
}

/**
 * Split one deck's cards into the child topics it should become.
 *
 * Returns `[]` when the group should stay whole; the caller then hangs the
 * cards on the deck node itself. Every card ends up in exactly one group,
 * returned in study order.
 */
export function planStages(cards, { deckName = '' } = {}) {
    const sorted = [...cards].sort(compareCards);
    if (sorted.length < MIN_SPLIT) return [];

    const tags = tagStructure(sorted);
    if (tags) {
        const byTag = new Map(tags.map(t => [t, []]));
        const untagged = [];
        for (const c of sorted) {
            const usable = (c.tags ?? []).filter(t => t && !NOISE_TAGS.has(t.toLowerCase()));
            const key = usable.length ? [...usable].sort()[0] : null;
            if (key && byTag.has(key)) byTag.get(key).push(c);
            else untagged.push(c);
        }
        const groups = tags.map(t => ({
            title: prettyTag(t),
            kind: 'tag',
            cards: byTag.get(t),
        })).filter(g => g.cards.length);
        // Whatever the tag scheme missed still has to be taught. It goes last
        // and says what it is, rather than being silently absent from the tree.
        if (untagged.length) groups.push({ title: 'Untagged', kind: 'tag', cards: untagged });
        return groups.map((g, i) => ({ ...g, position: i, description: tagDescription(g, deckName) }));
    }

    const size = chooseStageSize(sorted.length);
    if (!size) return [];

    // A trailing runt is folded into the stage before it: a last stage of one
    // card reads as a bug and gives a one-question checkpoint. The threshold is
    // generous, since an over-full last stage is invisible.
    const boundaries = [];
    for (let start = 0; start < sorted.length; start += size) boundaries.push(start);
    const tail = sorted.length - boundaries[boundaries.length - 1];
    if (boundaries.length > 1 && tail < size * 0.4) boundaries.pop();

    const groups = [];
    for (let b = 0; b < boundaries.length; b++) {
        const start = boundaries[b];
        const end = b + 1 < boundaries.length ? boundaries[b + 1] : sorted.length;
        const slice = sorted.slice(start, end);
        const from = start + 1, to = start + slice.length;
        groups.push({
            title: `Stage ${groups.length + 1}`,
            kind: 'order',
            position: groups.length,
            from, to,
            description: `Cards ${from}–${to}${deckName ? ` of ${deckName}` : ''}, in the order the deck introduces them.`,
            cards: slice,
        });
    }
    return groups;
}

/**
 * A tag as a title. `level-2::core` and `unit_07` were written to be typed, not read.
 */
export function prettyTag(tag) {
    const last = String(tag).split('::').filter(Boolean).pop() ?? String(tag);
    const spaced = last.replace(/[_-]+/g, ' ').trim();
    if (!spaced) return String(tag);
    return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function tagDescription(group, deckName) {
    const n = group.cards.length;
    return `${n} card${n === 1 ? '' : 's'} the deck tagged “${group.title}”${deckName ? ` in ${deckName}` : ''}.`;
}

/**
 * Anki's four card states: the vocabulary a learner arriving with a deck already
 * thinks in, each true of a specific card.
 *
 * `MATURE_DAYS` is Anki's own threshold: two screens must not show different
 * numbers of mature cards.
 */
export const MATURE_DAYS = 21;

export function cardState(card) {
    const reps = Number(card?.review_count ?? 0);
    if (!reps || !card?.last_reviewed) return 'new';
    const interval = Number(card?.last_interval ?? 0);
    if (interval >= MATURE_DAYS) return 'mature';
    if (interval >= 1) return 'young';
    return 'learning';
}
