// server/comparisonTopics.js — a topic that sets other topics of its course side
// by side, so the learner can tell them apart.
//
// A course whose goal is to tell several things apart ("the differences between
// Vietnamese, Japanese, Chinese and Korean architecture") used to come back as
// one topic per thing and nothing else: no place where they are compared,
// though the differences are what such a course is for. Now its outline ends
// with a comparison topic (`topic_comparisons`: one row per topic it compares,
// in course order), and three things follow from that row:
//
//   1. OUTLINE. The short course writer marks the topic (`"compares"`, the
//      numbers of the topics it compares); `placeComparison` puts it LAST,
//      whatever place the model gave it, keeps one comparison per course, and
//      keeps it when the course is cut to its size.
//   2. MATERIAL. Every writer and checker of the topic reads the topics it
//      compares, their titles and Overviews, as part of its Overview
//      (`comparisonMaterial`, promptContext.js): the lesson sets them side by
//      side in a table of telling features, and its questions and their check
//      read the same text.
//   3. CHECK. Its mastery check is the mixed practice (`interleave`,
//      questionLog.js `drawForCheck`): questions from its own bank and every
//      compared topic's, in turn, so never two from one topic in a row while
//      another still has one. Their answers are proof for the comparison topic
//      (`checkNodeIds`, masteryCheck.js), and a question reported later leaves
//      that check's evidence too (itemReports.js).
//
// Interleaving is how look-alike categories are learned apart (Kornell and
// Bjork 2008; Carvalho and Goldstone 2014): the mix is the point, not a
// shuffle for its own sake.

import db from './database.js';

/** The fewest other topics a comparison sets side by side. */
export const MIN_COMPARED = 2;

/** The characters of each compared topic's Overview the writers read. */
const OVERVIEW_CHARS = 400;

const once = (sql) => { let stmt; return () => (stmt ??= db.prepare(sql)); };
const comparedStmt = once(`SELECT n.id, n.title, n.description FROM topic_comparisons c
    JOIN live_nodes n ON n.id = c.compared_id
    WHERE c.node_id = ? ORDER BY c.position, n.id`);
// Deleted comparison topics too: one in Recently Deleted can come back, and
// its check must not come back holding a question reported meanwhile.
const comparingStmt = once('SELECT node_id AS id FROM topic_comparisons WHERE compared_id = ? ORDER BY node_id');
const insertStmt = once('INSERT OR IGNORE INTO topic_comparisons (node_id, compared_id, position) VALUES (?, ?, ?)');

/** A topic number as the model wrote it (`3` or `"3"`), else NaN: never `true` or `[1]`. */
export function topicNumber(raw) {
    if (typeof raw === 'number') return raw;
    return typeof raw === 'string' && /^\s*\d+\s*$/.test(raw) ? Number(raw) : NaN;
}

/** The numbers an outline item compares: other items of the same answer, each once. */
function comparedNumbers(item, items) {
    if (!Array.isArray(item?.compares)) return [];
    const nums = new Set();
    for (const raw of item.compares) {
        const n = topicNumber(raw);
        if (Number.isInteger(n) && n !== item.n && items.some(o => o.n === n)) nums.add(n);
    }
    return [...nums];
}

const plainItem = ({ n, compares, ...rest }) => rest;

/**
 * An outline as the course will be written: `items` in the model's order, each
 * `{ n, compares?, ...topic }` where `n` is its number in the model's answer
 * (the number `compares` cites) and `compares` the model's mark. The first item
 * comparing at least MIN_COMPARED others is the comparison: it goes LAST and
 * carries `compares`, the indexes of the topics it compares in the returned
 * list. The other topics are cut to `max - 1`, so the comparison is never the
 * one cut; one left comparing fewer than MIN_COMPARED is an ordinary topic. A
 * second marked item is an ordinary topic. No item comes back with `n`.
 */
export function placeComparison(items, max) {
    const list = Array.isArray(items) ? items : [];
    const at = list.findIndex(t => comparedNumbers(t, list).length >= MIN_COMPARED);
    if (at < 0 || max < MIN_COMPARED + 1) return list.slice(0, max).map(plainItem);
    const comparison = list[at];
    const wanted = new Set(comparedNumbers(comparison, list));
    const kept = list.filter((_, i) => i !== at).slice(0, max - 1);
    const compares = kept.map((t, i) => (wanted.has(t.n) ? i : -1)).filter(i => i >= 0);
    if (compares.length < MIN_COMPARED) return list.slice(0, max).map(plainItem);
    return [...kept.map(plainItem), { ...plainItem(comparison), compares }];
}

/** Record that `nodeId` compares `comparedIds`, in that order. Inside the caller's transaction. */
export function saveComparison(nodeId, comparedIds) {
    comparedIds.forEach((id, position) => insertStmt().run(nodeId, id, position));
}

/** The live topics `nodeId` compares, in course order: `[{ id, title, description }]`. */
export function comparedTopics(nodeId) {
    return comparedStmt().all(Number(nodeId));
}

/** The comparison topics that compare `nodeId`, deleted ones included: their ids. */
export function comparingTopics(nodeId) {
    return comparingStmt().all(Number(nodeId)).map(r => r.id);
}

/** The topics whose questions are proof in `nodeId`'s mastery check: itself, then what it compares. */
export function checkNodeIds(nodeId) {
    return [Number(nodeId), ...comparedTopics(nodeId).map(t => t.id)];
}

const oneLine = (s, max) => {
    const text = String(s ?? '').replace(/\s+/g, ' ').trim();
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/**
 * What a comparison topic's writers and checkers read beside its Overview: the
 * topics it compares and how the topic teaches and tests them. '' for any
 * other topic, so an ordinary topic's prompts do not change.
 */
export function comparisonMaterial(nodeId) {
    const compared = comparedTopics(nodeId);
    if (compared.length < MIN_COMPARED) return '';
    const lines = compared.map(t => `- ${oneLine(t.title, 200)}${t.description ? `: ${oneLine(t.description, OVERVIEW_CHARS)}` : ''}`);
    return `This topic compares these topics of the course, so the learner can tell them apart:\n${lines.join('\n')}\n`
        + 'It sets them side by side: a table of the features that tell them apart (a row per feature, a column for each of them), '
        + 'then how to tell apart the ones most easily confused. Its questions ask which of them a feature, a description or an example belongs to, '
        + 'spread over all of them.\n';
}

/**
 * Lists of drawn questions, one per topic (the comparison's own first), taken
 * in turn until `size`: never two from one list in a row while another list
 * still has one.
 */
export function interleave(lists, size) {
    const queues = lists.map(l => [...l]);
    const out = [];
    while (out.length < size && queues.some(q => q.length)) {
        for (const q of queues) {
            if (out.length >= size) break;
            if (q.length) out.push(q.shift());
        }
    }
    return out;
}
