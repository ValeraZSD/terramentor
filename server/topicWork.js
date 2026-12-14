// server/topicWork.js — whether a topic holds the learner's study, and which
// phase or section a move or delete leaves empty.
// A row with no rows under it is a topic (`LEAF_NODE`, server/today.js); a row
// with rows under it is a phase or section.
// Nesting under a studied topic would turn it into a phase and strand its study,
// so the doors refuse with a 409 (`nestRefusal`). The wrap route puts the topic
// in a new phase or section instead, keeping its id.
// An emptied phase would count as a topic of its own, so a move or delete removes
// it (`emptiedAbove`) unless it holds something of its own.

import db from './database.js';
import { hasExplainBack } from './lessonPrompts.js';
import { k, keyed } from './clientError.js';
import { MATERIAL_MIN_CHARS } from './curriculumSchema.js';

const statements = new Map();
const prep = (sql) => {
    let st = statements.get(sql);
    if (!st) { st = db.prepare(sql); statements.set(sql, st); }
    return st;
};

// What counts as the learner's study on a topic. Not counted: a `ready` feed
// item (prefetched for every topic it may serve) or a head start from other
// topics (`transferred_prior`). A placement answer about this topic is.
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
 * Whether the learner has studied this node itself; its children are not asked.
 * @param {number} nodeId
 */
export function hasTopicWork(nodeId) {
    // Explain-backs: lessonPrompts.js owns that table.
    return !!prep(WORK_SQL).get({ id: nodeId })?.work || hasExplainBack(nodeId);
}

// What a phase or section can hold besides its rows: material (note rows, or an
// overview of reading length as `TAUGHT_SQL` counts it), the learner's notes,
// links, files, a question bank, own study. Any keeps it when its last topic
// goes.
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
 * The highest phase or section left empty once `leavingId` leaves `parentId`:
 * the parent when that was its last row (notes do not count) and it holds
 * nothing of its own, then each row above that held only the one below. Returns
 * `{ id, title, parent_id }` or null.
 * Call before a delete or after a move; the leaving row is not counted.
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
 * anything. A non-note may not go under a studied topic: it would become a
 * phase and its study would stop counting. A parent that already has rows is a
 * phase or section and is not asked. Returns the 409 body, or null.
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
