// server/topicWork.js — whether a topic holds the learner's study, and which
// phase or section a move or a delete leaves with nothing in it.
//
// A course is one tree at any depth: a row with no rows under it is a topic
// (`LEAF_NODE`, server/today.js), a row with rows under it is a phase at the top
// and a section below. Two writes used to change that shape behind the
// learner's back:
//
//   - adding a row under a topic, or dropping one onto it, made the topic a
//     phase. A studied topic stopped being work, and its lessons, cards and
//     answers sat on a row the plan, the feed and the counts no longer serve.
//     The doors now refuse that with a 409 (`nestRefusal`), and the wrap route
//     puts the topic in a new phase or section instead, keeping its id.
//   - taking the last topic out of a phase left an empty phase, which the leaf
//     rule then counts and schedules as a topic of its own. The doors now remove
//     such a phase with the move or the delete (`emptiedAbove`), and only one
//     that holds nothing of its own: a phase with its own cards, material, links
//     or study is a topic again, and stays.

import db from './database.js';
import { hasExplainBack } from './lessonPrompts.js';
import { k, keyed } from './clientError.js';
import { MATERIAL_MIN_CHARS } from './curriculumSchema.js';

// Every statement here runs once per request, on a handful of rows.
const statements = new Map();
const prep = (sql) => {
    let st = statements.get(sql);
    if (!st) { st = db.prepare(sql); statements.set(sql, st); }
    return st;
};

// What counts as the learner's study on a topic: each kind on its own makes
// the topic hold work. A lesson or a question written ahead of the learner
// (a `ready` feed item) is not on the list: the feed prefetches them for every
// topic it may serve, and a topic no one opened has nothing to keep. Nor is a
// head start carried over from other topics (`transferred_prior`); a placement
// answer about this topic is.
const WORK_SQL = `
    SELECT
        COALESCE((SELECT status FROM live_nodes WHERE id = @id), 'not_started') <> 'not_started'
        OR EXISTS (SELECT 1 FROM live_flashcards WHERE node_id = @id)
        OR EXISTS (SELECT 1 FROM feed_items WHERE node_id = @id AND status = 'consumed')
        OR EXISTS (SELECT 1 FROM question_log WHERE node_id = @id)
        OR EXISTS (SELECT 1 FROM question_log l JOIN live_quizzes q ON q.id = l.quiz_id WHERE q.node_id = @id)
        OR EXISTS (SELECT 1 FROM mastery_evidence WHERE node_id = @id)
        OR EXISTS (SELECT 1 FROM mastery_claims WHERE node_id = @id)
        OR EXISTS (SELECT 1 FROM node_mastery WHERE node_id = @id AND (total_attempts > 0 OR placement_prior IS NOT NULL))
        OR EXISTS (SELECT 1 FROM study_time WHERE node_id = @id AND active_ms > 0)
        OR EXISTS (SELECT 1 FROM paper_attempts WHERE node_id = @id)
    AS work`;

/**
 * Whether the learner has studied this node itself: lessons read, cards,
 * questions answered, mastery evidence or claims, study time, a status other
 * than not started. Its children are not asked.
 * @param {number} nodeId
 */
export function hasTopicWork(nodeId) {
    // Explain-backs are read through lessonPrompts.js, the one module that
    // owns that table.
    return !!prep(WORK_SQL).get({ id: nodeId })?.work || hasExplainBack(nodeId);
}

// What a phase or section can hold besides the rows under it: material (note
// rows, or an overview of reading length, as `TAUGHT_SQL` counts it), the
// learner's own notes, saved links, attached files, a question bank, and study
// of its own (`hasTopicWork`: cards, a deck's stage, a topic that was studied
// before rows went under it). Any of these keeps it when its last topic goes,
// as the topic the leaf rule then makes it.
const OWN_SQL = `
    SELECT
        (SELECT LENGTH(COALESCE(description, '')) >= ${MATERIAL_MIN_CHARS}
             OR LENGTH(TRIM(COALESCE(notes, ''))) > 0
         FROM live_nodes WHERE id = @id)
        OR EXISTS (SELECT 1 FROM live_nodes WHERE parent_id = @id AND is_note = 1)
        OR EXISTS (SELECT 1 FROM live_resources WHERE node_id = @id)
        OR EXISTS (SELECT 1 FROM live_documents WHERE node_id = @id)
        OR EXISTS (SELECT 1 FROM live_quizzes WHERE node_id = @id)
    AS own`;

/** Whether a node holds anything of its own besides the rows under it. */
export function holdsOwn(nodeId) {
    return !!prep(OWN_SQL).get({ id: nodeId })?.own || hasTopicWork(nodeId);
}

const nodeRow = (id) => prep('SELECT id, project_id, parent_id, title, is_note, position, uuid FROM live_nodes WHERE id = ?').get(id);
const otherRows = (parentId, besideId) => prep(
    'SELECT COUNT(*) AS n FROM live_nodes WHERE parent_id = ? AND is_note = 0 AND id IS NOT ?').get(parentId, besideId).n;

/** The node and every row above it, as a set of ids. */
export function lineOf(nodeId) {
    const ids = new Set();
    let cur = nodeId == null ? null : nodeRow(nodeId);
    while (cur && !ids.has(cur.id)) {
        ids.add(cur.id);
        cur = cur.parent_id == null ? null : nodeRow(cur.parent_id);
    }
    return ids;
}

/**
 * The highest phase or section left with nothing in it once a topic or section
 * (`leavingId`) is out of `parentId`: the parent, when that was its last row
 * (notes do not count) and it holds nothing of its own, then each row above it
 * that held only the one below. Returns `{ id, title, parent_id }` or null.
 * Asked before a delete (the leaving row is still there) or after a move (it
 * is gone, and the row it landed in holds it); either way it is not counted.
 * Never asked for a note: a topic whose note leaves was never a phase.
 * @param {number | null} parentId
 * @param {number | null} leavingId
 */
export function emptiedAbove(parentId, leavingId) {
    let below = leavingId;
    let top = null;
    let cur = parentId == null ? null : nodeRow(parentId);
    const seen = new Set();
    while (cur && !cur.is_note && !seen.has(cur.id)) {
        seen.add(cur.id);
        if (otherRows(cur.id, below) > 0) break;
        if (holdsOwn(cur.id)) break;
        top = cur;
        below = cur.id;
        cur = cur.parent_id == null ? null : nodeRow(cur.parent_id);
    }
    return top && { id: top.id, title: top.title, parent_id: top.parent_id };
}

/** The 409 body a door answers when a row would go under a studied topic. */
export const TOPIC_HAS_WORK = k('"{{title}}" holds your study, so nothing goes under it. Put it in a new phase or section first.');

/**
 * Whether a new or moved row may go under `parentId`. A note may go under
 * anything that is not refused elsewhere (material on a topic is still a
 * topic). A row that is not a note may not go under a topic the learner has
 * studied: the topic would become a phase and its study would stop counting.
 * A parent that already has rows under it is a phase or section, and is
 * asked nothing here. Returns the 409 body, or null.
 * @param {number | null} parentId
 * @param {number | boolean | undefined} isNote
 */
export function nestRefusal(parentId, isNote) {
    if (parentId == null || isNote) return null;
    const parent = nodeRow(parentId);
    if (!parent || parent.is_note) return null;
    if (otherRows(parent.id, null) > 0) return null;
    if (!hasTopicWork(parent.id)) return null;
    return {
        ...keyed(TOPIC_HAS_WORK, { title: parent.title }),
        code: 'topic_has_work',
        topic: { id: parent.id, title: parent.title, parent_id: parent.parent_id },
    };
}
