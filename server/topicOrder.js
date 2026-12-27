// server/topicOrder.js — the order of a set that mixes topics.
//
// Mixing kinds of problem makes the learner work out which kind each one is: it
// raised scores in 54 maths classes (Rohrer et al. 2020, Journal of Educational
// Psychology 112(1)). Two in a row on one topic give that away, and a plain
// shuffle of ten questions from four topics holds such a pair about five times
// in six. So the order is random, but only among the orders with the fewest
// such neighbours. With two topics that would be strict turns, and the first
// question would give away the topic of every other one: there, up to three in a
// row may come up. The same goes when the others are too few to break up the
// turns of the two largest: fewer than half the second one.
//
// Two choices made on purpose. A topic too large to keep apart may run one longer
// than the set needs (8 and 2: four, where three would do), because the shortest
// runs alone leave a handful of orders with a fixed beat (at 9 and 1 there are
// few orders either way). And with three topics or more the fewest neighbours win
// even where that leaves the largest topic every other place (5, 2 and 2): which
// of the others comes between stays open.
//
// Used by the look back and a mock drawn from the course (mockExams.js) and by
// photo rounds (photoPractice.js). Never by a mastery check, nor by a real past
// paper, which keeps its own order.

/**
 * Lay out one list per topic (in a photo round, per kind shown) as one random
 * order. Three topics or more: two neighbours come from one list only when that
 * cannot be avoided, max(0, largest - rest - 1) times. Two topics, or two with
 * fewer others than half the second one: up to three in a row are fine. A list
 * that must repeat is spread: no run is more than one longer than the set needs
 * (the shortest runs alone would fall into a fixed beat). Each list keeps its
 * own order.
 * @template T
 * @param {T[][]} groups
 * @returns {T[]}
 */
export function spreadTopics(groups) {
    const lists = groups.map(g => [...g]).filter(g => g.length);
    let left = lists.reduce((n, l) => n + l.length, 0);
    const [largest = 0, second = 0] = lists.map(l => l.length).sort((a, b) => b - a);
    const two = 2 * (left - largest - second) < second;
    // The others leave `left - largest + 1` places for the largest topic.
    const needed = Math.ceil(largest / (left - largest + 1));
    const longest = Math.max(two ? 3 : 1, needed > 1 ? needed + 1 : 1);
    /** @type {T[]} */
    const out = [];
    /** @type {T[] | null} */
    let last = null;
    let run = 0;
    // Once `next` is placed, a topic with c of the n still to come has the n - c
    // others to stand between and around, which makes n - c + 1 places, one
    // fewer when it was the last one placed. So many neighbours are unavoidable:
    /** @param {T[]} next */
    const unavoidable = (next) => lists.reduce((worst, l) => {
        const c = l.length - (l === next ? 1 : 0);
        return Math.max(worst, 2 * c - (left - 1) - (l === next ? 0 : 1));
    }, 0);
    // ...and every topic must still fit in its places, `longest` in each.
    /** @param {T[]} next */
    const fits = (next) => {
        const now = next === last ? run + 1 : 1;
        return now <= longest && lists.every((l) => {
            const c = l.length - (l === next ? 1 : 0);
            return c <= (left - 1 - c) * longest + (l === next ? longest - now : longest);
        });
    };
    while (left > 0) {
        const open = lists.filter(l => l.length && fits(l));
        const costs = open.map(l => (two ? 0 : (l === last ? 1 : 0) + unavoidable(l)));
        const least = Math.min(...costs);
        const fit = open.filter((_, i) => costs[i] === least);
        // Weighted by how much each topic has left; the allowed orders are not all
        // equally likely.
        let at = Math.random() * fit.reduce((n, l) => n + l.length, 0);
        const next = fit.find(l => (at -= l.length) < 0) ?? fit[fit.length - 1];
        out.push(...next.splice(0, 1));
        run = next === last ? run + 1 : 1;
        last = next;
        left--;
    }
    return out;
}
